import { Injectable } from '@nestjs/common';
import { createServiceClient, TypedSupabaseClient } from '@playverzus/db';
import { Leaderboard as CoreLeaderboard, type GameType } from '@playverzus/core';
import {
  OFFICIAL_SEED_BY_UUID,
  OFFICIAL_SLUG_TO_UUID,
} from '../game-profile/game-profile.service';
import { computeIsolatedGameStandings } from '../rating/per-game-elo.util';

@Injectable()
export class LeaderboardService {
  private supabase: TypedSupabaseClient;
  private coreLeaderboard: CoreLeaderboard;
  private readonly topCache = new Map<string, { data: any[]; expiresAt: number }>();

  constructor() {
    const url = process.env.SUPABASE_URL || 'https://placeholder.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || 'placeholder-key';
    this.supabase = createServiceClient(url, key);
    this.coreLeaderboard = new CoreLeaderboard(this.supabase);
  }

  async getTop(gameType: GameType, limit = 50) {
    const cacheKey = `${gameType}:${limit}`;
    const cached = this.topCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.data;
    }

    const records = await this.coreLeaderboard.getTop(gameType, limit);
    if (!records || records.length === 0) return [];

    const userIds = Array.from(new Set(records.map((r) => r.userId).filter(Boolean)));
    if (userIds.length === 0) return records;

    const { data: profiles } = await this.supabase
      .from('profiles')
      .select('id, username, display_name, region')
      .in('id', userIds);

    const profileMap = new Map(
      (profiles || []).map((p) => [
        p.id,
        {
          username: p.username,
          countryCode: (p as Record<string, unknown>).country_code || p.region || undefined,
        },
      ]),
    );

    const result = records.map((r) => {
      const prof = profileMap.get(r.userId);
      return {
        ...r,
        username: prof?.username,
        countryCode: prof?.countryCode,
      };
    });

    this.topCache.set(cacheKey, { data: result, expiresAt: Date.now() + 30_000 }); // 30s TTL
    return result;
  }

  async getRank(userId: string, gameType: GameType) {
    const rank = await this.coreLeaderboard.getRank(userId, gameType);
    return { userId, gameType, rank };
  }

  private resolveGameProfileId(profileIdOrSlug: string): string {
    const normalized = (profileIdOrSlug || '').trim().toLowerCase();
    return OFFICIAL_SLUG_TO_UUID[normalized] || profileIdOrSlug;
  }

  private async buildIsolatedGameStandings(profileIdOrSlug: string) {
    const profileId = this.resolveGameProfileId(profileIdOrSlug);
    const cacheKey = `game:${profileId}`;
    const cached = this.topCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) {
      return { profileId, entries: cached.data };
    }

    const { data: matches } = await this.supabase
      .from('matches')
      .select('id, profile_id, player_a, player_b, winner, settled_at, created_at')
      .eq('profile_id', profileId)
      .eq('status', 'SETTLED')
      .order('created_at', { ascending: true })
      .limit(4000);

    if (!matches || matches.length === 0) {
      this.topCache.set(cacheKey, { data: [], expiresAt: Date.now() + 20_000 });
      return { profileId, entries: [] };
    }

    const unrankedIds = new Set<string>();
    try {
      const matchIds = matches.map((m) => m.id);
      const { data: configs } = await this.supabase
        .from('audit_log')
        .select('entity_id, metadata')
        .eq('action', 'MATCH_ESCROW_CONFIG')
        .in('entity_id', matchIds);
      for (const row of configs || []) {
        const meta = row.metadata as Record<string, unknown> | null;
        if (meta && meta.isRanked === false && row.entity_id) {
          unrankedIds.add(String(row.entity_id));
        }
      }
    } catch {}

    const computed =
      computeIsolatedGameStandings(
        matches.map((m) => ({
          id: m.id,
          profileId: m.profile_id,
          playerA: m.player_a,
          playerB: m.player_b,
          winner: m.winner,
          settledAt: m.settled_at,
          createdAt: m.created_at,
        })),
        unrankedIds,
        profileId,
      ).get(profileId) || [];

    const userIds = Array.from(new Set(computed.map((r) => r.userId).filter(Boolean)));
    const profileMap = new Map<string, { username?: string; countryCode?: string }>();
    if (userIds.length > 0) {
      const { data: profiles } = await this.supabase
        .from('profiles')
        .select('id, username, display_name, region')
        .in('id', userIds);
      for (const p of profiles || []) {
        profileMap.set(p.id, {
          username: p.username,
          countryCode: ((p as Record<string, unknown>).country_code as string) || p.region || undefined,
        });
      }
    }

    const gameSeed = OFFICIAL_SEED_BY_UUID[profileId];
    const enriched = computed.map((row, index) => {
      const prof = profileMap.get(row.userId);
      return {
        rank: index + 1,
        userId: row.userId,
        user_id: row.userId,
        profileId,
        gameName: gameSeed?.display_name || 'Verified Arena Title',
        gameType: gameSeed?.game_type || 'HEAD_TO_HEAD',
        elo: row.elo,
        wins: row.wins,
        losses: row.losses,
        matchesPlayed: row.matchesPlayed,
        matches_played: row.matchesPlayed,
        winRate: row.winRate,
        streak: row.streak,
        bestStreak: row.bestStreak,
        username: prof?.username,
        countryCode: prof?.countryCode,
        isolated: true,
        antiBoostActive: true,
      };
    });

    this.topCache.set(cacheKey, { data: enriched, expiresAt: Date.now() + 30_000 });
    return { profileId, entries: enriched };
  }

  /**
   * Returns isolated per-title leaderboard standings (e.g. pvz_chess separate from pvz_checkers),
   * automatically excluding custom unranked video challenges and applying repeat-opponent Elo decay.
   */
  async getTopByGame(profileIdOrSlug: string, limit = 100) {
    const safeLimit = Math.max(1, Math.min(200, Number.isFinite(limit) ? limit : 100));
    const { entries } = await this.buildIsolatedGameStandings(profileIdOrSlug);
    return entries.slice(0, safeLimit);
  }

  async getRankByGame(userId: string, profileIdOrSlug: string) {
    const { profileId, entries } = await this.buildIsolatedGameStandings(profileIdOrSlug);
    const found = entries.find((e) => e.userId === userId);
    return {
      userId,
      profileId,
      rank: found?.rank ?? null,
      elo: found?.elo ?? 1200,
      wins: found?.wins ?? 0,
      losses: found?.losses ?? 0,
      isolated: true,
    };
  }
}

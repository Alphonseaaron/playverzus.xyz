import { Injectable } from '@nestjs/common';
import { createServiceClient, TypedSupabaseClient } from '@playverzus/db';
import { RatingService as CoreRatingService, type GameType } from '@playverzus/core';
import { OFFICIAL_SEED_BY_UUID } from '../game-profile/game-profile.service';
import { computeIsolatedGameStandings } from './per-game-elo.util';

@Injectable()
export class RatingService {
  private supabase: TypedSupabaseClient;
  private coreRating: CoreRatingService;

  constructor() {
    const url = process.env.SUPABASE_URL || 'https://placeholder.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || 'placeholder-key';
    this.supabase = createServiceClient(url, key);
    this.coreRating = new CoreRatingService({ client: this.supabase });
  }

  async getUserRatings(userId: string) {
    const { data, error } = await this.supabase
      .from('ratings')
      .select('*')
      .eq('user_id', userId);

    if (error) throw new Error(error.message);
    return data;
  }

  /**
   * Computes true isolated per-title (`profile_id`) ratings for a user across every
   * game they have played, excluding custom unranked challenges and applying
   * 24h repeat-opponent Elo decay.
   */
  async getUserRatingsByGame(userId: string) {
    const { data: userMatches } = await this.supabase
      .from('matches')
      .select('id, profile_id, player_a, player_b, winner, settled_at, created_at')
      .eq('status', 'SETTLED')
      .or(`player_a.eq.${userId},player_b.eq.${userId}`)
      .order('created_at', { ascending: true })
      .limit(2000);

    if (!userMatches || userMatches.length === 0) return [];

    const matchIds = userMatches.map((m) => m.id);
    const unrankedIds = new Set<string>();
    try {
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

    const standingsByGame = computeIsolatedGameStandings(
      userMatches.map((m) => ({
        id: m.id,
        profileId: m.profile_id,
        playerA: m.player_a,
        playerB: m.player_b,
        winner: m.winner,
        settledAt: m.settled_at,
        createdAt: m.created_at,
      })),
      unrankedIds,
    );

    const results: Array<Record<string, unknown>> = [];
    for (const [profileId, entries] of standingsByGame.entries()) {
      const mine = entries.find((e) => e.userId === userId);
      if (!mine) continue;
      const seed = OFFICIAL_SEED_BY_UUID[profileId];
      results.push({
        user_id: userId,
        userId,
        profile_id: profileId,
        profileId,
        game_name: seed?.display_name || 'Verified Arena Title',
        gameName: seed?.display_name || 'Verified Arena Title',
        game_type: seed?.game_type || 'HEAD_TO_HEAD',
        gameType: seed?.game_type || 'HEAD_TO_HEAD',
        elo: mine.elo,
        wins: mine.wins,
        losses: mine.losses,
        matches_played: mine.matchesPlayed,
        matchesPlayed: mine.matchesPlayed,
        winRate: mine.winRate,
        streak: mine.streak,
        bestStreak: mine.bestStreak,
        isolated: true,
      });
    }

    return results.sort((a, b) => Number(b.elo) - Number(a.elo));
  }

  async getRating(userId: string, gameType: GameType) {
    return this.coreRating.get(userId, gameType);
  }

  async recordResult(userId: string, gameType: GameType, won: boolean) {
    return this.coreRating.recordResult(userId, gameType, won);
  }
}

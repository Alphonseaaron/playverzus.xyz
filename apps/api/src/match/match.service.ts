import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { createServiceClient, TypedSupabaseClient } from '@playverzus/db';
import {
  MatchService as CoreMatchService,
  generateRoomCode,
  getDuelRakeRate,
  type MatchFormat,
  type ScoreFrame,
} from '@playverzus/core';
import { resolveAndEnsureGameProfileId } from '../game-profile/game-profile.service';
import { globalGameAccountsCache, resolveGamertagForProfile } from '../profile/profile.service';
import { RedisService } from '../redis/redis.service';
import { SecurityService } from '../security/security.service';
import { WalletService } from '../wallet/wallet.service';
import { OCRService } from '../ocr/ocr.service';
import { OfficialGameApiService } from './official-game-api.service';
import { VisionService } from '../vision/vision.service';
import type { VisionScoringMode } from '../vision/vision.types';

export const CUSTOM_UNRANKED_MAX_STAKE_USDC = 25;

export interface MatchEscrowConfig {
  isRealCash: boolean;
  stakeUsdc: number;
  mode?: string;
  squadSize?: string;
  isRanked?: boolean;
  challengeRule?: string;
  verificationMode?: 'GAME_HUD' | 'VIDEO_CHALLENGE' | 'BOARD_ENGINE';
  scoringMode?: VisionScoringMode;
}

@Injectable()
export class MatchService {
  private supabase: TypedSupabaseClient;
  private coreMatchService: CoreMatchService;
  private readyMap = new Map<string, { readyA: boolean; readyB: boolean }>();
  private readonly redis: RedisService;

  constructor(
    @Optional() redis?: RedisService,
    @Optional() private readonly securityService?: SecurityService,
    @Optional() private readonly walletService?: WalletService,
    @Optional() private readonly officialGameApi?: OfficialGameApiService,
    @Optional() private readonly ocrService?: OCRService,
    @Optional() private readonly visionService?: VisionService,
  ) {
    this.redis =
      redis ??
      ({
        get: async () => null,
        set: async () => {},
        del: async () => {},
        checkCooldown: async () => 0,
        withLock: async <T>(_k: string, _t: number, fn: () => Promise<T>) => fn(),
      } as unknown as RedisService);
    const url = process.env.SUPABASE_URL || 'https://placeholder.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || 'placeholder-key';
    this.supabase = createServiceClient(url, key);
    this.coreMatchService = new CoreMatchService({ client: this.supabase });
  }

  private async saveMatchEscrowConfig(
    matchId: string,
    cfg: MatchEscrowConfig,
    actorId: string,
  ): Promise<void> {
    try {
      await this.redis.set(
        `match:escrow:${matchId}`,
        JSON.stringify(cfg),
        60 * 60 * 24 * 60,
      );
    } catch {}

    try {
      await this.supabase.from('audit_log').insert({
        actor_id: actorId,
        action: 'MATCH_ESCROW_CONFIG',
        entity_type: 'match',
        entity_id: matchId,
        metadata: cfg as any,
      });
    } catch {}
  }

  private async getMatchEscrowConfig(
    matchId: string,
    fallbackDbEntryFee = 0,
  ): Promise<MatchEscrowConfig> {
    try {
      const raw = await this.redis.get(`match:escrow:${matchId}`);
      if (raw) {
        const parsed = JSON.parse(raw) as MatchEscrowConfig;
        if (typeof parsed?.stakeUsdc === 'number') {
          return parsed;
        }
      }
    } catch {}

    try {
      const { data } = await this.supabase
        .from('audit_log')
        .select('metadata')
        .eq('action', 'MATCH_ESCROW_CONFIG')
        .eq('entity_id', matchId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      const meta = data?.metadata as Record<string, any> | null;
      if (meta && typeof meta.stakeUsdc === 'number') {
        const cfg: MatchEscrowConfig = {
          isRealCash: meta.isRealCash !== false && meta.stakeUsdc > 0,
          stakeUsdc: meta.stakeUsdc,
          mode: typeof meta.mode === 'string' ? meta.mode : undefined,
          squadSize: typeof meta.squadSize === 'string' ? meta.squadSize : undefined,
          isRanked: typeof meta.isRanked === 'boolean' ? meta.isRanked : true,
          challengeRule: typeof meta.challengeRule === 'string' ? meta.challengeRule : undefined,
          verificationMode:
            meta.verificationMode === 'VIDEO_CHALLENGE' ||
            meta.verificationMode === 'BOARD_ENGINE' ||
            meta.verificationMode === 'GAME_HUD'
              ? meta.verificationMode
              : undefined,
          scoringMode: typeof meta.scoringMode === 'string' ? (meta.scoringMode as VisionScoringMode) : undefined,
        };
        await this.redis.set(`match:escrow:${matchId}`, JSON.stringify(cfg), 60 * 60 * 24 * 60);
        return cfg;
      }
    } catch {}

    const dbFee = Number(fallbackDbEntryFee || 0);
    return {
      isRealCash: false,
      stakeUsdc: dbFee,
    };
  }

  private async enrichMatchesWithProfiles(matches: any[]) {
    if (!matches || matches.length === 0) return [];
    const userIds = Array.from(
      new Set(
        matches
          .flatMap((m) => [m.player_a, m.player_b, m.created_by, m.playerA, m.playerB])
          .filter(Boolean),
      ),
    );

    const profileMap = new Map<
      string,
      { username: string; countryCode?: string; gameAccounts: Record<string, string> }
    >();

    if (userIds.length > 0) {
      const { data: profiles } = await this.supabase
        .from('profiles')
        .select('id, username, region')
        .in('id', userIds);

      for (const p of profiles || []) {
        const dbAccounts = ((p as Record<string, unknown>).game_accounts as Record<string, string>) || {};
        const cachedAccounts = globalGameAccountsCache.get(p.id) || {};
        profileMap.set(p.id, {
          username: p.username,
          countryCode: ((p as Record<string, unknown>).country_code as string) || p.region || undefined,
          gameAccounts: { ...cachedAccounts, ...dbAccounts },
        });
      }
    }

    const escrows = await Promise.all(
      matches.map((m) =>
        this.getMatchEscrowConfig(
          String(m.id || m.matchId || ''),
          Number(m.entry_fee ?? m.entryFee ?? 0),
        ),
      ),
    );

    return matches.map((m, idx) => {
      const creatorId = m.player_a || m.created_by || m.playerA;
      const opponentId = m.player_b || m.playerB;
      const gameId = m.profile_id || m.profileId;
      const creator = creatorId ? profileMap.get(creatorId) : undefined;
      const opponent = opponentId ? profileMap.get(opponentId) : undefined;
      const creatorTag =
        (creatorId ? resolveGamertagForProfile(creator?.gameAccounts || globalGameAccountsCache.get(creatorId), gameId) : undefined) ||
        undefined;
      const opponentTag =
        (opponentId ? resolveGamertagForProfile(opponent?.gameAccounts || globalGameAccountsCache.get(opponentId), gameId) : undefined) ||
        undefined;
      const mId = m.id || m.matchId;
      const readyState = this.readyMap.get(mId) || {
        readyA: m.status === 'LIVE' || m.status === 'CAPTURING' || m.status === 'SETTLED',
        readyB: m.status === 'LIVE' || m.status === 'CAPTURING' || m.status === 'SETTLED',
      };
      const escrow = escrows[idx] || { isRealCash: false, stakeUsdc: 0 };
      const stakeUsdc = escrow.stakeUsdc > 0 ? escrow.stakeUsdc : Number(m.entry_fee ?? m.entryFee ?? 0);
      const rakeRate = getDuelRakeRate(stakeUsdc);
      const prizePool =
        escrow.isRealCash && stakeUsdc > 0
          ? Math.round(stakeUsdc * 2 * (1 - rakeRate) * 100) / 100
          : Number(m.prize_pool ?? m.prizePool ?? stakeUsdc * 2);

      return {
        ...m,
        entry_fee: stakeUsdc,
        entryFee: stakeUsdc,
        prize_pool: prizePool,
        prizePool,
        isCash: escrow.isRealCash,
        isRanked: escrow.isRanked !== false,
        ...(escrow.challengeRule ? { challengeRule: escrow.challengeRule } : {}),
        ...(escrow.verificationMode ? { verificationMode: escrow.verificationMode } : {}),
        ...(escrow.scoringMode ? { scoringMode: escrow.scoringMode } : {}),
        ...(escrow.mode ? { mode: escrow.mode } : {}),
        ...(escrow.squadSize ? { squadSize: escrow.squadSize } : {}),
        readyA: readyState.readyA,
        readyB: readyState.readyB,
        allReady: readyState.readyA && readyState.readyB,
        created_by: m.created_by || creatorId,
        creator_username: creator?.username,
        creator_country_code: creator?.countryCode,
        playerAUsername: creator?.username,
        playerACountry: creator?.countryCode,
        playerAGamertag: creatorTag,
        playerBUsername: opponent?.username,
        playerBCountry: opponent?.countryCode,
        playerBGamertag: opponentTag,
      };
    });
  }

  async getMyMatches(userId: string) {
    const { data, error } = await this.supabase
      .from('matches')
      .select('*, game_profiles(display_name, game_type)')
      .or(`player_a.eq.${userId},player_b.eq.${userId}`)
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) {
      const fallback = await this.supabase
        .from('matches')
        .select('*')
        .or(`player_a.eq.${userId},player_b.eq.${userId}`)
        .order('created_at', { ascending: false })
        .limit(50);
      return this.enrichMatchesWithProfiles(fallback.data || []);
    }
    return this.enrichMatchesWithProfiles(data || []);
  }

  async getOpenMatches(profileId?: string) {
    const resolvedProfileId = profileId
      ? await resolveAndEnsureGameProfileId(this.supabase, profileId)
      : undefined;

    let query = this.supabase
      .from('matches')
      .select('*, game_profiles(display_name, game_type)')
      .eq('status', 'OPEN')
      .is('player_b', null)
      .order('created_at', { ascending: false })
      .limit(50);

    if (resolvedProfileId) {
      query = query.eq('profile_id', resolvedProfileId);
    }

    const { data, error } = await query;
    if (error) {
      const fallback = await this.supabase
        .from('matches')
        .select('*')
        .eq('status', 'OPEN')
        .order('created_at', { ascending: false })
        .limit(50);
      return this.enrichMatchesWithProfiles(fallback.data || []);
    }
    return this.enrichMatchesWithProfiles(data || []);
  }

  async createMatch(
    creatorId: string,
    profileId: string,
    opponentId: string | null,
    format: MatchFormat = 'BO1',
    entryFee?: number,
    isCash?: boolean,
    mode?: string,
    squadSize?: string,
    options?: {
      isRanked?: boolean;
      challengeRule?: string;
      verificationMode?: 'GAME_HUD' | 'VIDEO_CHALLENGE' | 'BOARD_ENGINE';
      scoringMode?: VisionScoringMode;
    },
  ) {
    const stakeUsdc = Math.max(0, Math.round(Number(entryFee || 0) * 100) / 100);
    const useRealCash =
      stakeUsdc > 0 && (isCash === true || (isCash !== false && Boolean(this.walletService)));
    const isRanked = options?.isRanked !== false;
    const challengeRule = options?.challengeRule?.trim()
      ? options.challengeRule.trim().slice(0, 240)
      : undefined;
    const verificationMode =
      options?.verificationMode ||
      (!isRanked || Boolean(challengeRule) ? 'VIDEO_CHALLENGE' : undefined);
    const scoringMode = options?.scoringMode;

    if (!isRanked && useRealCash && stakeUsdc > CUSTOM_UNRANKED_MAX_STAKE_USDC) {
      throw new BadRequestException(
        `Custom unranked challenges are capped at $${CUSTOM_UNRANKED_MAX_STAKE_USDC.toFixed(2)} USDC maximum stake per player.`,
      );
    }

    const resolvedProfileId = await resolveAndEnsureGameProfileId(this.supabase, profileId);
    let resolvedOpponentId = opponentId ? opponentId.trim() : null;
    if (
      resolvedOpponentId &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(resolvedOpponentId)
    ) {
      let matchedId: string | null = null;
      try {
        const { data: oppByUsername } = await this.supabase
          .from('profiles')
          .select('id')
          .ilike('username', resolvedOpponentId.replace(/^@/, '').toLowerCase())
          .maybeSingle();
        matchedId = oppByUsername?.id || null;
      } catch {}

      if (!matchedId && !resolvedOpponentId.startsWith('@')) {
        try {
          const { data: oppById } = await this.supabase
            .from('profiles')
            .select('id')
            .eq('id', resolvedOpponentId)
            .maybeSingle();
          matchedId = oppById?.id || null;
        } catch {}
      }

      if (!matchedId) {
        throw new NotFoundException(`Could not find rival player "@${resolvedOpponentId}".`);
      }
      resolvedOpponentId = matchedId;
    }

    // Pre-check creator funds before creating DB match row
    if (useRealCash && this.walletService) {
      const cash = await this.walletService.getRealCash(creatorId);
      const available = Math.max(0, Math.round((cash.balance - cash.locked) * 100) / 100);
      if (available + 0.001 < stakeUsdc) {
        throw new BadRequestException(
          `Insufficient Real Cash balance: available $${available.toFixed(2)} USDC, required $${stakeUsdc.toFixed(2)} USDC`,
        );
      }
    }

    const roomCode = generateRoomCode();
    const match = await this.coreMatchService.create({
      creatorId,
      profileId: resolvedProfileId,
      playerA: creatorId,
      playerB: resolvedOpponentId,
      format,
      roomCode,
    });

    if (useRealCash && match?.id) {
      try {
        if (this.walletService) {
          await this.walletService.lockMatchStake(creatorId, stakeUsdc, match.id, true);
        }
        await this.saveMatchEscrowConfig(
          match.id,
          {
            isRealCash: true,
            stakeUsdc,
            mode,
            squadSize,
            isRanked,
            challengeRule,
            verificationMode,
            scoringMode,
          },
          creatorId,
        );
      } catch (err) {
        await this.supabase.from('matches').delete().eq('id', match.id);
        throw err;
      }
    } else if (!useRealCash && stakeUsdc > 0 && match?.id) {
      const ptsFee = Math.round(stakeUsdc);
      await this.supabase
        .from('matches')
        .update({ entry_fee: ptsFee, prize_pool: ptsFee * 2 })
        .eq('id', match.id);
      await this.saveMatchEscrowConfig(
        match.id,
        {
          isRealCash: false,
          stakeUsdc: ptsFee,
          mode,
          squadSize,
          isRanked,
          challengeRule,
          verificationMode,
          scoringMode,
        },
        creatorId,
      );
    } else if (match?.id && (!isRanked || challengeRule || verificationMode || scoringMode || mode || squadSize)) {
      await this.saveMatchEscrowConfig(
        match.id,
        {
          isRealCash: false,
          stakeUsdc: 0,
          mode,
          squadSize,
          isRanked,
          challengeRule,
          verificationMode,
          scoringMode,
        },
        creatorId,
      );
    }

    const [enriched] = await this.enrichMatchesWithProfiles([match]);
    return enriched || match;
  }

  async getMatch(matchId: string) {
    const match = await this.coreMatchService.get(matchId);
    if (!match) throw new NotFoundException('Match not found');
    const [enriched] = await this.enrichMatchesWithProfiles([match]);
    return enriched || match;
  }

  async acceptMatch(matchId: string, userId: string) {
    const match = await this.coreMatchService.get(matchId);
    if (!match) throw new NotFoundException('Match not found');

    const escrow = await this.getMatchEscrowConfig(matchId, match.entryFee);
    if (escrow.isRealCash && escrow.stakeUsdc > 0 && this.walletService) {
      // Ensure Player A + Player B both hold real USDC escrow cleanly
      await this.walletService.lockMatchStake(match.playerA, escrow.stakeUsdc, matchId, true);
      await this.walletService.lockMatchStake(userId, escrow.stakeUsdc, matchId, true);
    }

    try {
      const accepted = await this.coreMatchService.accept(matchId, userId);
      const [enriched] = await this.enrichMatchesWithProfiles([accepted]);
      return enriched || accepted;
    } catch (err) {
      if (escrow.isRealCash && escrow.stakeUsdc > 0 && this.walletService) {
        await this.walletService.unlockMatchStake(
          matchId,
          null,
          userId,
          escrow.stakeUsdc,
          true,
        );
      }
      throw err;
    }
  }

  async startMatch(matchId: string) {
    return this.coreMatchService.start(matchId);
  }

  async setPlayerReady(matchId: string, userId: string, isReady: boolean) {
    const match = await this.coreMatchService.get(matchId);
    if (!match) throw new NotFoundException('Match not found');

    const current = this.readyMap.get(matchId) || { readyA: false, readyB: false };
    if (match.playerA === userId) {
      current.readyA = isReady;
    } else if (match.playerB === userId) {
      current.readyB = isReady;
    } else {
      throw new ForbiddenException('Only match participants can declare readiness');
    }

    this.readyMap.set(matchId, current);

    let updatedMatch = match;
    if (current.readyA && current.readyB && (match.status === 'ACCEPTED' || match.status === 'OPEN')) {
      try {
        updatedMatch = await this.startMatch(matchId);
      } catch {
        await this.supabase
          .from('matches')
          .update({ status: 'LIVE', started_at: new Date().toISOString() })
          .eq('id', matchId);
      }
    }

    const [enriched] = await this.enrichMatchesWithProfiles([updatedMatch]);
    return {
      match: enriched || updatedMatch,
      readyA: current.readyA,
      readyB: current.readyB,
      allReady: current.readyA && current.readyB,
    };
  }

  async submitScore(
    matchId: string,
    playerId: string,
    rawText: string,
    confidence: number,
    isFinal: boolean,
    imageHash?: string,
    source?: ScoreFrame['source'],
    gamertag?: string,
  ) {
    let effectiveGamertag = gamertag?.trim() || undefined;
    try {
      const m = await this.coreMatchService.get(matchId);
      if (m?.profileId) {
        if (effectiveGamertag) {
          const current = globalGameAccountsCache.get(playerId) || {};
          globalGameAccountsCache.set(playerId, {
            ...current,
            [m.profileId.toLowerCase()]: effectiveGamertag,
          });
        } else {
          effectiveGamertag = resolveGamertagForProfile(
            globalGameAccountsCache.get(playerId),
            m.profileId,
          );
        }
      }
    } catch {}

    const frame = await this.coreMatchService.submitScore({
      matchId,
      playerId,
      rawText,
      confidence,
      isFinal,
      imageHash,
      source,
      gamertag: effectiveGamertag,
    });

    await this.reconcileMatchPayouts(matchId);
    return frame;
  }

  async handleCs2Gsi(matchId: string, playerId: string, payload: any) {
    if (!payload || typeof payload !== 'object') {
      throw new BadRequestException('Invalid CS2 GSI payload');
    }

    const ctScore = payload.map?.team_ct?.score ?? payload.round?.team_ct_score ?? 0;
    const tScore = payload.map?.team_t?.score ?? payload.round?.team_t_score ?? 0;
    const isGameOver = payload.map?.phase === 'gameover' || payload.round?.phase === 'over';

    const rawScoreText = `${ctScore} - ${tScore}`;

    return this.submitScore(
      matchId,
      playerId,
      rawScoreText,
      1.0,
      Boolean(isGameOver),
      undefined,
      'CLIENT_OCR',
    );
  }

  async settleMatch(matchId: string) {
    if (this.securityService?.isSettlementHalted()) {
      throw new BadRequestException('Match settlements are temporarily halted by Security Operations');
    }

    try {
      const settled = await this.redis.withLock(`settle-core:${matchId}`, 15_000, async () => {
        return this.coreMatchService.settle(matchId);
      });
      await this.reconcileMatchPayouts(matchId);
      return settled;
    } catch (err: any) {
      if (err.message && err.message.includes('financial transaction is currently in progress')) {
        this.securityService?.logEvent({
          severity: 'CRITICAL',
          category: 'SETTLEMENT_LOCK',
          matchId,
          description: `Concurrent duplicate settlement race condition prevented by distributed lock on match #${matchId}. Payout executed exactly once.`,
          metadata: { lockKey: `settle:${matchId}` },
        });
      }
      throw err;
    }
  }

  async disputeMatch(matchId: string, userId: string, reason: string) {
    const { data, error } = await this.supabase
      .from('disputes')
      .upsert(
        {
          match_id: matchId,
          raised_by: userId,
          reason,
          status: 'OPEN',
        },
        { onConflict: 'match_id' },
      )
      .select('*')
      .single();

    if (error) throw new Error(error.message);

    await this.supabase.from('matches').update({ status: 'DISPUTED' }).eq('id', matchId);

    try {
      const settled = await this.coreMatchService.settle(matchId);
      await this.reconcileMatchPayouts(matchId);
      if (settled && settled.status === 'SETTLED' && settled.winner) {
        const resolutionText = `Automatically verified and resolved by Autonomous AI Arbiter (${settled.verifiedBy || 'AI_ARBITER'}). Winner: ${settled.winner}`;
        const { data: resolvedDispute } = await this.supabase
          .from('disputes')
          .update({
            status: 'RESOLVED',
            resolution: resolutionText,
            resolved_at: new Date().toISOString(),
          })
          .eq('id', data.id)
          .select('*')
          .single();
        return resolvedDispute || { ...data, status: 'RESOLVED', resolution: resolutionText };
      }
    } catch {}

    return data;
  }

  async cancelMatch(matchId: string, userId: string) {
    const match = await this.getMatch(matchId);
    if (match.playerA !== userId && match.playerB !== userId) {
      throw new ForbiddenException('Only participants can cancel this match');
    }
    if (match.status === 'SETTLED' || match.status === 'CANCELLED') {
      throw new BadRequestException(`Cannot cancel a match with status ${match.status}`);
    }

    const { data, error } = await this.supabase
      .from('matches')
      .update({ status: 'CANCELLED' })
      .eq('id', matchId)
      .select()
      .single();

    if (error) throw new Error(error.message);

    const escrow = await this.getMatchEscrowConfig(matchId, match.entryFee);
    if (escrow.isRealCash && escrow.stakeUsdc > 0 && this.walletService) {
      await this.walletService.unlockMatchStake(
        matchId,
        match.playerA,
        match.playerB ?? null,
        escrow.stakeUsdc,
        true,
      );
    } else {
      try {
        await this.supabase.rpc('wallet_refund', { p_match_id: matchId });
      } catch {}
    }

    return data;
  }

  async joinByRoomCode(code: string, userId: string) {
    const { data: match, error } = await this.supabase
      .from('matches')
      .select('*')
      .eq('room_code', code.toUpperCase().trim())
      .eq('status', 'OPEN')
      .maybeSingle();

    if (error || !match) throw new NotFoundException('Open match with this room code not found');

    if (match.player_a === userId) {
      throw new BadRequestException('You cannot join your own duel as an opponent');
    }

    return this.acceptMatch(match.id, userId);
  }

  async reconcileSettledMatch(matchId: string): Promise<void> {
    await this.reconcileMatchPayouts(matchId);
  }

  async syncOfficialMatch(matchId: string) {
    const match = await this.getMatch(matchId);
    if (['SETTLED', 'CANCELLED', 'VOIDED'].includes(match.status)) {
      return {
        supported: true,
        verified: match.status === 'SETTLED',
        synced: false,
        settled: match.status === 'SETTLED',
        match,
        reason: `Match already ${match.status}`,
      };
    }

    if (!this.officialGameApi) {
      return {
        supported: false,
        verified: false,
        synced: false,
        settled: false,
        reason: 'OfficialGameApiService not initialized',
      };
    }

    const profile = await this.coreMatchService.getProfile(match.profileId);
    const apiRes = await this.officialGameApi.syncMatchResult({
      profileId: match.profileId,
      gameDisplayName: profile?.displayName,
      playerAGamertag: match.playerAGamertag,
      playerBGamertag: match.playerBGamertag,
      matchStartedAtIso: (match as Record<string, any>).started_at || (match as Record<string, any>).created_at,
    });

    if (!apiRes.verified || !apiRes.winnerSide || apiRes.winnerSide === 'DRAW') {
      return { ...apiRes, synced: false, settled: false };
    }

    let rawTextA: string;
    let rawTextB: string;
    if (profile?.gameType === 'BINARY_RESULT') {
      rawTextA = apiRes.winnerSide === 'A' ? 'VICTORY' : 'DEFEAT';
      rawTextB = apiRes.winnerSide === 'B' ? 'VICTORY' : 'DEFEAT';
    } else {
      let sA = Number(apiRes.scoreA ?? (apiRes.winnerSide === 'A' ? 1 : 0));
      let sB = Number(apiRes.scoreB ?? (apiRes.winnerSide === 'B' ? 1 : 0));
      if (
        !Number.isFinite(sA) ||
        !Number.isFinite(sB) ||
        sA === sB ||
        (apiRes.winnerSide === 'A' && sA < sB) ||
        (apiRes.winnerSide === 'B' && sB < sA)
      ) {
        sA = apiRes.winnerSide === 'A' ? 1 : 0;
        sB = apiRes.winnerSide === 'B' ? 1 : 0;
      }
      rawTextA = `${sA} - ${sB}`;
      rawTextB = `${sA} - ${sB}`;
    }

    const hashBase = `official:${apiRes.provider}:${apiRes.externalMatchId || matchId}`;
    if (match.playerB) {
      await this.submitScore(
        matchId,
        match.playerA,
        rawTextA,
        1.0,
        false,
        `${hashBase}:a`,
        'SERVER_OCR',
      );
      await this.submitScore(
        matchId,
        match.playerB,
        rawTextB,
        1.0,
        true,
        `${hashBase}:b`,
        'SERVER_OCR',
      );
    } else {
      await this.submitScore(
        matchId,
        match.playerA,
        rawTextA,
        1.0,
        true,
        `${hashBase}:a`,
        'SERVER_OCR',
      );
    }

    const updated = await this.getMatch(matchId);
    return {
      ...apiRes,
      synced: true,
      settled: updated.status === 'SETTLED',
      match: updated,
    };
  }

  /**
   * Settles a server-authoritative in-platform board match (Blitz Chess / Checkers Draft).
   * - Decisive winner: writes dual consensus frames (`VICTORY` / `DEFEAT`) and settles via
   *   `settleMatch`, updating Elo ratings, Tournament brackets, and USDC escrow payout.
   * - Draw in 1v1: marks `SETTLED` (`winner = null`) and refunds 100% of both players' stakes.
   */
  async settleAuthoritativeBoardOutcome(params: {
    matchId: string;
    result: 'WHITE_WIN' | 'BLACK_WIN' | 'DRAW';
    winnerUserId?: string | null;
    reason: string;
  }) {
    const match = await this.getMatch(params.matchId);
    if (!match || ['SETTLED', 'CANCELLED', 'VOIDED'].includes(match.status)) {
      return match;
    }

    if (params.result === 'DRAW' || !params.winnerUserId) {
      await this.supabase
        .from('matches')
        .update({
          status: 'SETTLED',
          winner: null,
          confidence: 1.0,
          verified_by: `BOARD_ENGINE_DRAW:${params.reason}`,
          settled_at: new Date().toISOString(),
        })
        .eq('id', params.matchId);

      const escrow = await this.getMatchEscrowConfig(params.matchId, match.entryFee);
      if (escrow.isRealCash && escrow.stakeUsdc > 0 && this.walletService) {
        await this.walletService.unlockMatchStake(
          params.matchId,
          match.playerA,
          match.playerB ?? null,
          escrow.stakeUsdc,
          true,
        );
      } else {
        try {
          await this.supabase.rpc('wallet_refund', { p_match_id: params.matchId });
        } catch {}
      }
      return this.getMatch(params.matchId);
    }

    const isWinnerA = params.winnerUserId === match.playerA;
    const rawTextA = isWinnerA ? 'VICTORY' : 'DEFEAT';
    const rawTextB = isWinnerA ? 'DEFEAT' : 'VICTORY';
    const hashBase = `board:${params.matchId}:${params.reason}`;

    if (match.playerB) {
      await this.submitScore(
        params.matchId,
        match.playerA,
        rawTextA,
        1.0,
        false,
        `${hashBase}:a`,
        'SERVER_OCR',
      );
      await this.submitScore(
        params.matchId,
        match.playerB,
        rawTextB,
        1.0,
        true,
        `${hashBase}:b`,
        'SERVER_OCR',
      );
    } else {
      await this.submitScore(
        params.matchId,
        match.playerA,
        rawTextA,
        1.0,
        true,
        `${hashBase}:a`,
        'SERVER_OCR',
      );
    }

    return this.getMatch(params.matchId);
  }

  async submitFrameOcr(
    matchId: string,
    userId: string,
    body: { image: string; isFinal?: boolean },
  ) {
    if (!body || typeof body.image !== 'string' || !body.image.trim()) {
      throw new BadRequestException('Base64 frame image is required');
    }

    const match = await this.getMatch(matchId);
    if (match.playerA !== userId && match.playerB !== userId) {
      throw new ForbiddenException('Only match participants can submit frame captures');
    }
    if (['SETTLED', 'CANCELLED', 'VOIDED'].includes(match.status)) {
      return {
        matched: false,
        settled: match.status === 'SETTLED',
        match,
        reason: `Match already ${match.status}`,
      };
    }
    if (!this.ocrService) {
      throw new BadRequestException('Server OCR service is unavailable');
    }

    const profile = await this.coreMatchService.getProfile(match.profileId);
    const ocr = await this.ocrService.verifyServerOCR(body.image, profile?.roi);
    const cleanedText = (ocr.text || '').trim();
    if (!cleanedText) {
      return {
        matched: false,
        settled: false,
        text: '',
        confidence: ocr.confidence,
        imageHash: ocr.imageHash,
        reason: 'No HUD text detected in captured frame',
      };
    }

    const textLower = cleanedText.toLowerCase();
    const hasEndKeyword = (profile?.endKeywords || []).some((kw) =>
      textLower.includes(kw.toLowerCase()),
    );
    const isFinal = Boolean(body.isFinal || hasEndKeyword);

    try {
      const frame = await this.submitScore(
        matchId,
        userId,
        cleanedText,
        ocr.confidence,
        isFinal,
        ocr.imageHash,
        'SERVER_OCR',
      );
      const updated = await this.getMatch(matchId);
      return {
        matched: true,
        settled: updated.status === 'SETTLED',
        text: cleanedText,
        confidence: ocr.confidence,
        imageHash: ocr.imageHash,
        isFinal,
        frame,
        match: updated,
      };
    } catch (err) {
      const message = (err as Error)?.message || '';
      if (message.toLowerCase().includes('parse')) {
        return {
          matched: false,
          settled: false,
          text: cleanedText,
          confidence: ocr.confidence,
          imageHash: ocr.imageHash,
          isFinal,
          reason: 'No scoreboard pattern matched in captured frame yet',
        };
      }
      throw err;
    }
  }

  /**
   * Generates a unique per-attempt live verification code (`PVZ-XXXX`) for a match
   * so uploaded game clips or real-world video challenges cannot be recycled.
   */
  async createVisionSession(
    matchId: string,
    userId: string,
    body?: { challengeRule?: string; scoringMode?: VisionScoringMode },
  ) {
    if (!this.visionService) {
      throw new BadRequestException('AI computer vision referee service is unavailable.');
    }
    const match = await this.getMatch(matchId);
    if (match.playerA !== userId && match.playerB !== userId) {
      throw new ForbiddenException('Only match participants can request a live verification code.');
    }
    if (['SETTLED', 'CANCELLED', 'VOIDED'].includes(match.status)) {
      throw new BadRequestException(`This match is already ${match.status}.`);
    }

    const escrow = await this.getMatchEscrowConfig(matchId, match.entryFee);
    const profile = await this.coreMatchService.getProfile(match.profileId);
    const inferredMode: VisionScoringMode =
      body?.scoringMode ||
      escrow.scoringMode ||
      (profile?.gameType === 'HIGH_SCORE'
        ? 'HIGH_SCORE'
        : profile?.gameType === 'LOW_TIME'
          ? 'LOW_TIME'
          : profile?.gameType === 'PHYSICAL'
            ? 'REP_COUNT'
            : profile?.gameType === 'BINARY_RESULT'
              ? 'BINARY'
              : 'SCOREBOARD');

    const rule =
      body?.challengeRule?.trim() ||
      escrow.challengeRule ||
      `${profile?.displayName || 'Playverzus Duel'} — Verified Match Score`;

    return this.visionService.createSessionNonce({
      userId,
      entityType: 'match',
      entityId: matchId,
      challengeRule: rule,
      scoringMode: inferredMode,
    });
  }

  /**
   * Evaluates submitted keyframes or short challenge video via multimodal Vision
   * (with local OCR fallback), validates the live verification code & continuity,
   * and feeds verified match scores directly into MatchService settlement.
   */
  async submitVisionProof(
    matchId: string,
    userId: string,
    body: {
      frames?: string[];
      videoBase64?: string;
      videoMimeType?: string;
      expectedNonce?: string;
      challengeRule?: string;
      scoringMode?: VisionScoringMode;
      isFinal?: boolean;
    },
  ) {
    if (!this.visionService) {
      throw new BadRequestException('AI computer vision referee service is unavailable.');
    }
    const match = await this.getMatch(matchId);
    if (match.playerA !== userId && match.playerB !== userId) {
      throw new ForbiddenException('Only match participants can submit verification media.');
    }
    if (['SETTLED', 'CANCELLED', 'VOIDED'].includes(match.status)) {
      return {
        submitted: false,
        settled: match.status === 'SETTLED',
        match,
        reason: `Match already ${match.status}`,
      };
    }

    const escrow = await this.getMatchEscrowConfig(matchId, match.entryFee);
    const profile = await this.coreMatchService.getProfile(match.profileId);
    const storedNonce = await this.visionService.getSessionNonce('match', matchId, userId);

    const scoringMode: VisionScoringMode =
      body.scoringMode ||
      escrow.scoringMode ||
      storedNonce?.scoringMode ||
      (profile?.gameType === 'HIGH_SCORE'
        ? 'HIGH_SCORE'
        : profile?.gameType === 'LOW_TIME'
          ? 'LOW_TIME'
          : profile?.gameType === 'PHYSICAL'
            ? 'REP_COUNT'
            : profile?.gameType === 'BINARY_RESULT'
              ? 'BINARY'
              : 'SCOREBOARD');

    const challengeRule =
      body.challengeRule?.trim() ||
      escrow.challengeRule ||
      storedNonce?.challengeRule ||
      `${profile?.displayName || 'Playverzus Duel'} — Verified Match Score`;

    const vision = await this.visionService.judgeMedia({
      userId,
      entityType: 'match',
      entityId: matchId,
      challengeRule,
      scoringMode,
      frames: body.frames,
      videoBase64: body.videoBase64,
      videoMimeType: body.videoMimeType,
      expectedNonce: body.expectedNonce || storedNonce?.nonce,
      requireNonce: Boolean(body.expectedNonce || storedNonce?.nonce),
      isPaidContest: Boolean(escrow.isRealCash && escrow.stakeUsdc > 0),
      roi: profile?.roi,
    });

    let submitted = false;
    let frame: unknown = null;
    if (vision.verified && vision.metricValue !== null) {
      let rawText: string;
      if (scoringMode === 'SCOREBOARD') {
        rawText = `${vision.metricValue} - ${vision.secondaryValue ?? 0}`;
      } else if (scoringMode === 'BINARY') {
        rawText = vision.metricValue >= 1 ? 'VICTORY' : 'DEFEAT';
      } else {
        rawText = String(vision.metricValue);
      }

      try {
        frame = await this.submitScore(
          matchId,
          userId,
          rawText,
          vision.confidence,
          Boolean(body.isFinal ?? true),
          vision.mediaDigest,
          'SERVER_OCR',
        );
        submitted = true;
      } catch {
        // Non-fatal if custom challenge text does not match legacy strict game regex;
        // full verified Vision result is still recorded in audit_log & returned to client.
        submitted = false;
      }
    }

    const updated = await this.getMatch(matchId);
    return {
      vision,
      submitted,
      settled: updated.status === 'SETTLED',
      frame,
      match: updated,
    };
  }

  /**
   * Reconciles Real Cash (`USDC`) settlement for settled 1v1 duels and completed
   * cash tournaments. Idempotent via WalletService locks & DB keys.
   */
  private async reconcileMatchPayouts(matchId: string): Promise<void> {
    if (!this.walletService) return;

    const { data: row } = await this.supabase
      .from('matches')
      .select('id, status, winner, player_a, player_b, tournament_id, entry_fee')
      .eq('id', matchId)
      .maybeSingle();

    if (!row || row.status !== 'SETTLED' || !row.winner) return;

    if (!row.tournament_id) {
      const escrow = await this.getMatchEscrowConfig(matchId, Number(row.entry_fee || 0));
      if (escrow.isRealCash && escrow.stakeUsdc > 0 && row.player_a && row.player_b) {
        await this.walletService.settleMatchStake(
          matchId,
          row.player_a,
          row.player_b,
          row.winner,
          escrow.stakeUsdc,
          true,
        );
      }
      return;
    }

    // Check if parent cash tournament has completed & distribute real USDC prizes
    const { data: t } = await this.supabase
      .from('tournaments')
      .select('id, status, entry_fee, prize_pool, prize_distribution, currency')
      .eq('id', row.tournament_id)
      .maybeSingle();

    if (!t || t.status !== 'COMPLETED') return;
    const isUsdcCash = String((t as any).currency || '').toUpperCase() === 'USDC';
    if (!isUsdcCash) return;

    const { data: allEntries } = await this.supabase
      .from('tournament_entries')
      .select('user_id, final_placement')
      .eq('tournament_id', t.id);

    const prizePool = Number(t.prize_pool || 0);
    const entryFee = Number(t.entry_fee || 0);
    const dist = (t.prize_distribution || {}) as Record<string, number>;
    const placed = (allEntries || []).filter((e) => e.final_placement != null);

    let totalAwarded = 0;
    const winners: Array<{ userId: string; placement: number; prizeUsdc: number }> = [];
    for (const e of placed) {
      const placement = Number(e.final_placement);
      const frac = Number(dist[String(placement)] || 0);
      let amt = Math.round(prizePool * frac * 100) / 100;
      if (amt <= 0) continue;
      if (totalAwarded + amt > prizePool) {
        amt = Math.max(0, Math.round((prizePool - totalAwarded) * 100) / 100);
      }
      if (amt <= 0) break;
      totalAwarded = Math.round((totalAwarded + amt) * 100) / 100;
      winners.push({ userId: e.user_id, placement, prizeUsdc: amt });
    }

    const grossPoolUsdc = entryFee * Math.max(placed.length, (allEntries || []).length);
    await this.walletService.settleTournamentRealCash(t.id, winners, grossPoolUsdc);
  }
}

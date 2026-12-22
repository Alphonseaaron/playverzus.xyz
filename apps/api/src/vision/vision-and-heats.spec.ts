import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { VisionService } from './vision.service';
import {
  computeIsolatedGameStandings,
  getRepeatOpponentDecayMultiplier,
} from '../rating/per-game-elo.util';
import { ShowdownHeatsService } from '../tournament/showdown-heats.service';
import { MatchService, CUSTOM_UNRANKED_MAX_STAKE_USDC } from '../match/match.service';

describe('Computer Vision Referee, Isolated Leaderboards & Showdown Heats', () => {
  beforeEach(() => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.VISION_FREE_DAILY_LIMIT;
  });

  it('mints unique PVZ-XXXX live session codes, detects scores + nonce via OCR fallback, and enforces 5/day free quota', async () => {
    const fakeOcr = {
      verifyServerOCR: vi.fn(async (frame: string) => ({
        text: frame,
        confidence: 0.91,
        imageHash: `hash_${frame}`,
      })),
    } as any;

    const vision = new VisionService(fakeOcr);

    const session = await vision.createSessionNonce({
      userId: 'user-1',
      entityType: 'match',
      entityId: 'match-1',
      challengeRule: 'Subway Surfers High Score',
      scoringMode: 'HIGH_SCORE',
    });

    expect(session.nonce).toMatch(/^PVZ-[A-Z2-9]{4}$/);

    // Missing nonce fails when requireNonce = true
    const missingNonce = await vision.judgeMedia({
      userId: 'user-1',
      entityType: 'match',
      entityId: 'match-1',
      challengeRule: 'Subway Surfers High Score',
      scoringMode: 'HIGH_SCORE',
      frames: ['SCORE 42500'],
      expectedNonce: session.nonce,
      requireNonce: true,
      isPaidContest: false,
    });
    expect(missingNonce.verified).toBe(false);
    expect(missingNonce.nonceDetected).toBe(false);
    expect(missingNonce.flags.length).toBeGreaterThan(0);

    // Matching nonce + distinct frames passes cleanly
    const valid = await vision.judgeMedia({
      userId: 'user-1',
      entityType: 'match',
      entityId: 'match-1',
      challengeRule: 'Subway Surfers High Score',
      scoringMode: 'HIGH_SCORE',
      frames: [`LIVE CODE ${session.nonce}`, 'FINAL SCORE 128,450'],
      expectedNonce: session.nonce,
      requireNonce: true,
      isPaidContest: false,
    });
    expect(valid.verified).toBe(true);
    expect(valid.provider).toBe('LOCAL_OCR_FALLBACK');
    expect(valid.metricValue).toBe(128450);
    expect(valid.nonceDetected).toBe(true);
    expect(valid.continuityPassed).toBe(true);

    // Frozen repeated frames (3 identical hashes) fail continuity check
    const frozen = await vision.judgeMedia({
      userId: 'user-1',
      entityType: 'standalone',
      entityId: 'solo-frozen',
      challengeRule: 'Subway Surfers High Score',
      scoringMode: 'HIGH_SCORE',
      frames: ['SCORE 999', 'SCORE 999', 'SCORE 999'],
      isPaidContest: false,
    });
    expect(frozen.continuityPassed).toBe(false);
    expect(frozen.verified).toBe(false);

    // Quota: user-1 already used 3 free checks; 2 more allowed, 6th blocked for free contests
    await vision.judgeMedia({
      userId: 'user-1',
      challengeRule: 'Test 4',
      scoringMode: 'HIGH_SCORE',
      frames: ['100'],
      isPaidContest: false,
    });
    await vision.judgeMedia({
      userId: 'user-1',
      challengeRule: 'Test 5',
      scoringMode: 'HIGH_SCORE',
      frames: ['200'],
      isPaidContest: false,
    });
    await expect(
      vision.judgeMedia({
        userId: 'user-1',
        challengeRule: 'Test 6 blocked',
        scoringMode: 'HIGH_SCORE',
        frames: ['300'],
        isPaidContest: false,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Paid contest bypasses free 5/day limit cleanly
    const paidRes = await vision.judgeMedia({
      userId: 'user-1',
      challengeRule: 'Paid Heat Run',
      scoringMode: 'HIGH_SCORE',
      frames: ['55000'],
      isPaidContest: true,
    });
    expect(paidRes.verified).toBe(true);
    expect(paidRes.metricValue).toBe(55000);
  });

  it('isolates leaderboards per game profile, excludes custom unranked matches, and applies 24h repeat-opponent Elo decay', () => {
    expect(getRepeatOpponentDecayMultiplier(0)).toBe(1.0);
    expect(getRepeatOpponentDecayMultiplier(1)).toBe(1.0);
    expect(getRepeatOpponentDecayMultiplier(2)).toBe(0.5);
    expect(getRepeatOpponentDecayMultiplier(3)).toBe(0.1);
    expect(getRepeatOpponentDecayMultiplier(8)).toBe(0.1);

    const chessId = '00000000-0000-0000-0000-000000000022';
    const checkersId = '00000000-0000-0000-0000-000000000023';
    const baseMs = Date.parse('2026-12-20T10:00:00.000Z');

    const matches = [
      // 4 consecutive chess games between Alice and Bob within 1 hour -> decay triggers on #3 and #4
      { id: 'c1', profileId: chessId, playerA: 'alice', playerB: 'bob', winner: 'alice', settledAt: new Date(baseMs + 1000).toISOString() },
      { id: 'c2', profileId: chessId, playerA: 'alice', playerB: 'bob', winner: 'alice', settledAt: new Date(baseMs + 2000).toISOString() },
      { id: 'c3', profileId: chessId, playerA: 'alice', playerB: 'bob', winner: 'alice', settledAt: new Date(baseMs + 3000).toISOString() },
      { id: 'c4', profileId: chessId, playerA: 'alice', playerB: 'bob', winner: 'alice', settledAt: new Date(baseMs + 4000).toISOString() },
      // Unranked custom video challenge in Chess -> MUST NOT move Elo or wins
      { id: 'c_unranked', profileId: chessId, playerA: 'alice', playerB: 'charlie', winner: 'charlie', settledAt: new Date(baseMs + 5000).toISOString() },
      // Separate Checkers match where Bob beats Alice -> MUST NOT leak into Chess Elo!
      { id: 'k1', profileId: checkersId, playerA: 'alice', playerB: 'bob', winner: 'bob', settledAt: new Date(baseMs + 6000).toISOString() },
    ];

    const standings = computeIsolatedGameStandings(matches, new Set(['c_unranked']));

    const chessBoard = standings.get(chessId)!;
    const checkersBoard = standings.get(checkersId)!;

    // Charlie's unranked win is excluded from ranked Chess ladder
    expect(chessBoard.find((r) => r.userId === 'charlie')).toBeUndefined();

    const aliceChess = chessBoard.find((r) => r.userId === 'alice')!;
    const bobChess = chessBoard.find((r) => r.userId === 'bob')!;
    expect(aliceChess.wins).toBe(4);
    expect(aliceChess.decayedMatches).toBe(2); // Match #3 (50%) and Match #4 (10%)
    // Without decay, 4 straight wins would add ~+58 Elo; with decay it is strictly bounded (< 1245)
    expect(aliceChess.elo).toBeGreaterThan(1230);
    expect(aliceChess.elo).toBeLessThan(1245);
    expect(bobChess.losses).toBe(4);

    // Checkers ladder is 100% isolated from Chess
    const bobCheckers = checkersBoard.find((r) => r.userId === 'bob')!;
    const aliceCheckers = checkersBoard.find((r) => r.userId === 'alice')!;
    expect(bobCheckers.wins).toBe(1);
    expect(bobCheckers.elo).toBe(1216);
    expect(aliceCheckers.losses).toBe(1);
    expect(aliceCheckers.elo).toBe(1184);
  });

  it('caps custom unranked cash challenges at $25 USDC max stake', async () => {
    const matchService = new MatchService();
    await expect(
      matchService.createMatch(
        'user-a',
        'pvz_chess',
        null,
        'BO1',
        CUSTOM_UNRANKED_MAX_STAKE_USDC + 5,
        true,
        undefined,
        undefined,
        { isRanked: false, challengeRule: 'Custom trickshot duel' },
      ),
    ).rejects.toThrow(/capped at \$25\.00 USDC/i);
  });

  it('runs a complete 5-player Async Showdown Heat: join -> PVZ nonce -> Vision submit -> #1/#2 70/30 payout -> respawn', async () => {
    const fakeOcr = {
      verifyServerOCR: vi.fn(async (frame: string) => ({
        text: frame,
        confidence: 0.94,
        imageHash: `h_${frame}_${Math.random()}`,
      })),
    } as any;
    const vision = new VisionService(fakeOcr);

    const locked: Array<{ userId: string; amount: number; heatId: string }> = [];
    const settledPayouts: Array<{
      heatId: string;
      winners: Array<{ userId: string; placement: number; prizeUsdc: number }>;
      grossPoolUsdc: number;
    }> = [];

    const fakeWallet = {
      lockTournamentEntry: vi.fn(async (userId: string, amount: number, heatId: string) => {
        locked.push({ userId, amount, heatId });
      }),
      settleShowdownHeatRealCash: vi.fn(
        async (
          heatId: string,
          _entrants: any[],
          winners: Array<{ userId: string; placement: number; prizeUsdc: number }>,
          grossPoolUsdc: number,
        ) => {
          settledPayouts.push({ heatId, winners, grossPoolUsdc });
        },
      ),
    } as any;

    const heatsService = new ShowdownHeatsService(undefined, fakeWallet, vision);
    const noopSupabase = {
      from: () => ({
        select: () => ({
          eq: () => ({
            order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: null }) }) }),
            maybeSingle: async () => ({ data: null }),
          }),
        }),
        insert: async () => ({ data: null, error: null }),
      }),
    };
    (vision as any).supabase = noopSupabase;
    (heatsService as any).supabase = noopSupabase;
    const initial = await heatsService.listHeats();
    expect(initial.length).toBeGreaterThanOrEqual(4);

    // Pick the $5 Push-Up Showdown Heat
    const pushupHeat = initial.find((h) => h.templateKey === 'pushups_60s_5')!;
    expect(pushupHeat.maxPlayers).toBe(5);
    expect(pushupHeat.entryFeeUsdc).toBe(5);

    const players = [
      { id: 'p1', reps: 42 },
      { id: 'p2', reps: 68 }, // #1 -> 70% of $20.00 (20% rake on $25) = $14.00
      { id: 'p3', reps: 55 }, // #2 -> 30% of $20.00 = $6.00
      { id: 'p4', reps: 31 },
      { id: 'p5', reps: 49 },
    ];

    const nonces = new Map<string, string>();
    for (const p of players) {
      const joined = await heatsService.joinHeat(pushupHeat.id, p.id);
      expect(joined.session?.nonce).toMatch(/^PVZ-[A-Z2-9]{4}$/);
      nonces.set(p.id, joined.session!.nonce);
    }
    expect(locked.length).toBe(5);

    let lastSubmit: any = null;
    for (const p of players) {
      lastSubmit = await heatsService.submitHeatRun(pushupHeat.id, p.id, {
        frames: [`CODE ${nonces.get(p.id)}`, `${p.reps} REPS`],
      });
      expect(lastSubmit.accepted).toBe(true);
    }

    expect(lastSubmit.settled).toBe(true);
    expect(settledPayouts.length).toBe(1);
    expect(settledPayouts[0]!.grossPoolUsdc).toBe(25);
    expect(settledPayouts[0]!.winners).toEqual([
      { userId: 'p2', placement: 1, prizeUsdc: 14 },
      { userId: 'p3', placement: 2, prizeUsdc: 6 },
    ]);

    // Verify replacement OPEN heat automatically spawned for pushups_60s_5
    const afterList = await heatsService.listHeats();
    const freshOpen = afterList.find(
      (h) => h.templateKey === 'pushups_60s_5' && h.status === 'OPEN',
    );
    expect(freshOpen).toBeDefined();
    expect(freshOpen!.id).not.toBe(pushupHeat.id);
  });
});

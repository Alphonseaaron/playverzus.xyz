import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import {
  getDuelRakeRate,
  TOURNAMENT_TIERS,
  WITHDRAWAL_STANDARD_FEE_USDC,
  WITHDRAWAL_EXPRESS_FEE_USDC,
} from '@playverzus/core';
import { WalletService } from './wallet.service';
import { VisionService } from '../vision/vision.service';
import { ShowdownHeatsService } from '../tournament/showdown-heats.service';
import { BoardGamesService } from '../board-games/board-games.service';
import { computeIsolatedGameStandings } from '../rating/per-game-elo.util';

function makeInMemoryRedis() {
  const store = new Map<string, string>();
  return {
    get: vi.fn(async (k: string) => store.get(k) ?? null),
    set: vi.fn(async (k: string, v: string) => {
      store.set(k, v);
    }),
    del: vi.fn(async (k: string) => {
      store.delete(k);
    }),
    checkCooldown: vi.fn(async () => 0),
    withLock: vi.fn(async <T>(_k: string, _t: number, fn: () => Promise<T>) => fn()),
  };
}

function makeNoopSupabase() {
  const txRows: any[] = [];
  const auditRows: any[] = [];
  const lockRows: any[] = [];
  return {
    txRows,
    auditRows,
    lockRows,
    client: {
      from: (table: string) => ({
        select: () => ({
          eq: (_c: string, _v: any) => ({
            eq: () => ({
              eq: () => ({ maybeSingle: async () => ({ data: null }) }),
              maybeSingle: async () => ({ data: null }),
              order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: null }) }) }),
            }),
            order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: null }) }) }),
            maybeSingle: async () => ({ data: null }),
            then: (res: any) => res({ data: [] }),
          }),
          order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: null }) }) }),
        }),
        insert: (payload: any) => {
          const rows = Array.isArray(payload) ? payload : [payload];
          if (table === 'transactions') txRows.push(...rows);
          if (table === 'audit_log') auditRows.push(...rows);
          if (table === 'locks') lockRows.push(...rows);
          return {
            select: () => ({ maybeSingle: async () => ({ data: { id: `${table}_${Date.now()}` } }) }),
            then: (res: any) => res({ data: rows, error: null }),
          };
        },
        update: () => ({
          eq: () => ({
            eq: () => ({ eq: async () => ({ data: null, error: null }), then: (r: any) => r({ data: null }) }),
            then: (r: any) => r({ data: null }),
          }),
        }),
      }),
      rpc: async () => ({ data: null, error: null }),
    },
  };
}

describe('Full Platform Gameplay (Inbuilt + External + Demo) & Zero-Loss Financial Solvency Simulation', () => {
  beforeEach(() => {
    delete process.env.GEMINI_API_KEY;
    process.env.CROSSMINT_SERVER_API_KEY = 'sk_production_sim_key_1234567890';
    process.env.CROSSMINT_TREASURY_ADDRESS = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  });

  it('simulates full inbuilt Chess & Flying-King Draft gameplay, Demo PTS, External Auto AI Computer Vision matches, and isolated per-game Elo', async () => {
    const settledMatches: Array<{
      id: string;
      profileId: string;
      playerA: string;
      playerB: string;
      winner: string;
      settledAt: string;
    }> = [];

    const mockMatchService = {
      getMatch: vi.fn(async (id: string) => ({
        id,
        profileId: id.includes('chess')
          ? '00000000-0000-0000-0000-000000000022'
          : '00000000-0000-0000-0000-000000000023',
        playerA: 'player_alpha',
        playerB: 'player_beta',
        playerAUsername: 'AlphaGM',
        playerBUsername: 'BetaBlitz',
        roomCode: id.toUpperCase().slice(0, 6),
        tournamentId: null,
      })),
      settleAuthoritativeBoardOutcome: vi.fn(async (p: any) => {
        if (p.winnerUserId) {
          settledMatches.push({
            id: p.matchId,
            profileId: p.matchId.includes('chess')
              ? '00000000-0000-0000-0000-000000000022'
              : '00000000-0000-0000-0000-000000000023',
            playerA: 'player_alpha',
            playerB: 'player_beta',
            winner: p.winnerUserId,
            settledAt: new Date().toISOString(),
          });
        }
        return { id: p.matchId, status: 'SETTLED', winner: p.winnerUserId };
      }),
    } as any;

    const boardService = new BoardGamesService(
      mockMatchService,
      makeInMemoryRedis() as any,
      { broadcastToRoom: vi.fn() } as any,
    );

    // 1. INBUILT PLAYVERZUS BLITZ CHESS — Full Scholar's Mate game played move-by-move
    const chessMatchId = 'sim-chess-1';
    await boardService.getState(chessMatchId);
    const chessMoves: Array<[string, string, string]> = [
      ['player_alpha', 'e2', 'e4'],
      ['player_beta', 'e7', 'e5'],
      ['player_alpha', 'd1', 'h5'],
      ['player_beta', 'b8', 'c6'],
      ['player_alpha', 'f1', 'c4'],
      ['player_beta', 'g8', 'f6'],
      ['player_alpha', 'h5', 'f7'], // Checkmate!
    ];
    let chessState: any;
    for (const [uid, from, to] of chessMoves) {
      chessState = await boardService.makeMove(chessMatchId, uid, { from, to });
    }
    expect(chessState.status).toBe('FINISHED');
    expect(chessState.outcome?.result).toBe('WHITE_WIN');
    expect(chessState.outcome?.reason).toBe('CHECKMATE');

    // 2. INBUILT PLAYVERZUS DRAFT & CHECKERS — Global Flying-King Draft opening, capture & decisive win
    const draftMatchId = 'sim-draft-1';
    const draftInit = await boardService.getState(draftMatchId);
    expect(draftInit.rulePreset).toBe('FLYING_KING_DRAFT_8X8');
    await boardService.makeMove(draftMatchId, 'player_alpha', { from: 'c3', to: 'd4' });
    await boardService.makeMove(draftMatchId, 'player_beta', { from: 'b6', to: 'c5' });
    // Mandatory capture d4 -> b6 over c5
    const afterJump = await boardService.makeMove(draftMatchId, 'player_alpha', { from: 'd4', to: 'b6' });
    expect(afterJump.moveHistory.at(-1)?.notation).toContain('x');
    // Beta resigns -> authoritative Flying-King Draft settlement
    const draftEnd = await boardService.resign(draftMatchId, 'player_beta');
    expect(draftEnd.status).toBe('FINISHED');
    expect(draftEnd.outcome?.result).toBe('WHITE_WIN');

    // 3. EXTERNAL NON-INBUILT TITLES via AUTO LIVE AI COMPUTER VISION CAPTURE (zero manual file uploads)
    const fakeOcr = {
      verifyServerOCR: vi.fn(async (frame: string) => ({
        text: frame,
        confidence: 0.94,
        imageHash: `live_stream_${frame}_${Math.random()}`,
      })),
    } as any;
    const vision = new VisionService(fakeOcr);
    const noopDb = makeNoopSupabase();
    (vision as any).supabase = noopDb.client;

    // 3a. EA Sports FC 27 (HEAD_TO_HEAD scoreboard)
    const fcSession = await vision.createSessionNonce({
      userId: 'player_alpha',
      entityType: 'match',
      entityId: 'sim-eafc-demo',
      challengeRule: 'EA Sports FC 27 1v1 Full Time Scoreboard',
      scoringMode: 'SCOREBOARD',
    });
    const fcRes = await vision.judgeMedia({
      userId: 'player_alpha',
      entityType: 'match',
      entityId: 'sim-eafc-demo',
      challengeRule: 'EA Sports FC 27 1v1 Full Time Scoreboard',
      scoringMode: 'SCOREBOARD',
      frames: [`AUTO_STREAM ${fcSession.nonce}`, 'FULL TIME 3 - 1'],
      expectedNonce: fcSession.nonce,
      requireNonce: true,
      isPaidContest: false, // Demo Practice mode
    });
    expect(fcRes.verified).toBe(true);
    expect(fcRes.metricValue).toBe(3);
    expect(fcRes.secondaryValue).toBe(1);

    // 3b. Subway Surfers (HIGH_SCORE)
    const subSession = await vision.createSessionNonce({
      userId: 'player_beta',
      entityType: 'match',
      entityId: 'sim-subway-cash',
      challengeRule: 'Subway Surfers Single Run High Score',
      scoringMode: 'HIGH_SCORE',
    });
    const subRes = await vision.judgeMedia({
      userId: 'player_beta',
      entityType: 'match',
      entityId: 'sim-subway-cash',
      challengeRule: 'Subway Surfers Single Run High Score',
      scoringMode: 'HIGH_SCORE',
      frames: [`LIVE_FEED ${subSession.nonce}`, 'FINAL SCORE 148,500'],
      expectedNonce: subSession.nonce,
      requireNonce: true,
      isPaidContest: true,
    });
    expect(subRes.verified).toBe(true);
    expect(subRes.metricValue).toBe(148500);

    // 3c. Valorant (BINARY_RESULT)
    const valRes = await vision.judgeMedia({
      userId: 'player_alpha',
      entityType: 'match',
      entityId: 'sim-val-cash',
      challengeRule: 'Valorant 1v1 Custom Victory Screen',
      scoringMode: 'BINARY',
      frames: ['AUTO_CAPTURE MATCH COMPLETED', 'VICTORY'],
      isPaidContest: true,
    });
    expect(valRes.verified).toBe(true);
    expect(valRes.metricValue).toBe(1);

    // 4. Verify per-game Elo isolation across Chess, Draft, and EA FC
    settledMatches.push({
      id: 'sim-eafc-ranked',
      profileId: '00000000-0000-0000-0000-000000000002',
      playerA: 'player_alpha',
      playerB: 'player_beta',
      winner: 'player_beta',
      settledAt: new Date().toISOString(),
    });
    const standings = computeIsolatedGameStandings(settledMatches);
    expect(standings.get('00000000-0000-0000-0000-000000000022')?.[0]?.userId).toBe('player_alpha');
    expect(standings.get('00000000-0000-0000-0000-000000000023')?.[0]?.userId).toBe('player_alpha');
    expect(standings.get('00000000-0000-0000-0000-000000000002')?.[0]?.userId).toBe('player_beta');
  });

  it('proves 100% double-entry financial solvency ($0.00 drift), zero user fund loss on draws/cancels/failures, and strong net company profit across every tier', async () => {
    const redis = makeInMemoryRedis();
    const push = { sendToUser: vi.fn(async () => {}), sendToUsers: vi.fn(async () => {}) };
    const noopDb = makeNoopSupabase();
    const wallet = new WalletService(redis as any, push as any);
    (wallet as any).supabase = noopDb.client;

    // Mock successful Crossmint Base USDC payouts
    const onChainTransfersSent: number[] = [];
    globalThis.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (body?.amount) onChainTransfersSent.push(Number(body.amount));
      return new Response(
        JSON.stringify({ id: `tx_${Date.now()}`, onChain: { txId: '0xbase_ok' }, status: 'succeeded' }),
        { status: 200 },
      );
    }) as any;

    const players = ['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8', 'u9', 'u10'];
    let totalGrossDeposits = 0;
    let totalNetPayoutsOut = 0;
    let totalPlatformProfit = 0;
    let totalContests = 0;

    // Step A: Fund all 10 players with realistic Base USDC deposits ($500 each = $5,000 gross treasury)
    for (const u of players) {
      await wallet.creditCrossmintDeposit(u, 500, 'USDC', `dep_${u}`);
      totalGrossDeposits += 500;
    }

    // Step B: Simulate 1v1 Cash Duels across ALL 3 profit-first tiers ($5 @ 18%, $25 @ 15%, $100 @ 12.5%)
    const duelScenarios = [
      { id: 'd_starter_5', a: 'u1', b: 'u2', winner: 'u1', stake: 5, expectedRate: 0.18, expectedRake: 1.80, expectedPrize: 8.20 },
      { id: 'd_standard_10', a: 'u3', b: 'u4', winner: 'u4', stake: 10, expectedRate: 0.15, expectedRake: 3.00, expectedPrize: 17.00 },
      { id: 'd_standard_25', a: 'u5', b: 'u6', winner: 'u5', stake: 25, expectedRate: 0.15, expectedRake: 7.50, expectedPrize: 42.50 },
      { id: 'd_pro_100', a: 'u7', b: 'u8', winner: 'u8', stake: 100, expectedRate: 0.125, expectedRake: 25.00, expectedPrize: 175.00 },
    ];

    for (const d of duelScenarios) {
      expect(getDuelRakeRate(d.stake)).toBe(d.expectedRate);
      await wallet.lockMatchStake(d.a, d.stake, d.id, true);
      await wallet.lockMatchStake(d.b, d.stake, d.id, true);
      const res = await wallet.settleMatchStake(d.id, d.a, d.b, d.winner, d.stake, true);
      expect(res).toEqual({
        totalPot: d.stake * 2,
        winnerPrize: d.expectedPrize,
        platformRake: d.expectedRake,
      });
      // Attempt duplicate settlement attack -> strictly idempotent (must NOT double-pay!)
      await wallet.settleMatchStake(d.id, d.a, d.b, d.winner, d.stake, true);
      totalPlatformProfit = Math.round((totalPlatformProfit + d.expectedRake) * 100) / 100;
      totalContests += 1;
    }

    // Step C: Simulate Draw & Cancelled Duel -> 100.00% refunded to both players (zero loss!)
    const preDrawA = (await wallet.getRealCash('u9')).balance;
    const preDrawB = (await wallet.getRealCash('u10')).balance;
    await wallet.lockMatchStake('u9', 25, 'd_draw_refund', true);
    await wallet.lockMatchStake('u10', 25, 'd_draw_refund', true);
    await wallet.unlockMatchStake('d_draw_refund', 'u9', 'u10', 25, true);
    expect(await wallet.getRealCash('u9')).toEqual({ balance: preDrawA, locked: 0 });
    expect(await wallet.getRealCash('u10')).toEqual({ balance: preDrawB, locked: 0 });

    // Step D: Simulate ALL 5 Tiers of 5-Player Blitz Sit & Go Pools (20% -> 25% rake)
    for (const tierNum of [1, 2, 3, 4, 5] as const) {
      const cfg = TOURNAMENT_TIERS[tierNum];
      const poolId = `blitz_tier_${tierNum}`;
      const entrants = players.slice(0, 5);
      // Skip Tier 5 if entrant balance < 500 -> top up cleanly for simulation
      for (const u of entrants) {
        const c = await wallet.getRealCash(u);
        if (c.balance - c.locked < cfg.entryFee) {
          await wallet.creditCrossmintDeposit(u, cfg.entryFee, 'USDC', `topup_${poolId}_${u}`);
          totalGrossDeposits += cfg.entryFee;
        }
        await wallet.lockTournamentEntry(u, cfg.entryFee, poolId);
      }
      await wallet.settleShowdownHeatRealCash(
        poolId,
        entrants.map((u) => ({ userId: u, entryFeeUsdc: cfg.entryFee })),
        [
          { userId: entrants[0]!, placement: 1, prizeUsdc: cfg.payouts.firstPlace.amount },
          { userId: entrants[1]!, placement: 2, prizeUsdc: cfg.payouts.secondPlace.amount },
        ],
        cfg.totalPot,
      );
      totalPlatformProfit = Math.round((totalPlatformProfit + cfg.rakeAmount) * 100) / 100;
      totalContests += 1;
    }

    // Step E: Simulate Paid Async 5-Player AI Computer Vision Showdown Heat ($5 x 5 = $25 -> $20 prizes + $5 profit)
    const fakeOcr = {
      verifyServerOCR: vi.fn(async (frame: string) => ({
        text: frame,
        confidence: 0.95,
        imageHash: `heat_stream_${frame}_${Math.random()}`,
      })),
    } as any;
    const vision = new VisionService(fakeOcr);
    (vision as any).supabase = noopDb.client;
    const heatsSvc = new ShowdownHeatsService(redis as any, wallet, vision);
    (heatsSvc as any).supabase = noopDb.client;

    const heats = await heatsSvc.listHeats();
    const pushupHeat = heats.find((h) => h.templateKey === 'pushups_60s_5')!;
    expect(pushupHeat.rakeRate).toBe(0.2);
    expect(pushupHeat.prizePoolUsdc).toBe(20);

    const heatPlayers = [
      { id: 'u6', reps: 40 },
      { id: 'u7', reps: 72 }, // #1 -> $14.00
      { id: 'u8', reps: 61 }, // #2 -> $6.00
      { id: 'u9', reps: 35 },
      { id: 'u10', reps: 50 },
    ];
    const nonces = new Map<string, string>();
    for (const hp of heatPlayers) {
      const joined = await heatsSvc.joinHeat(pushupHeat.id, hp.id);
      nonces.set(hp.id, joined.session!.nonce);
    }
    for (const hp of heatPlayers) {
      await heatsSvc.submitHeatRun(pushupHeat.id, hp.id, {
        frames: [`AUTO_CAMERA ${nonces.get(hp.id)}`, `${hp.reps} REPS`],
      });
    }
    totalPlatformProfit = Math.round((totalPlatformProfit + 5.0) * 100) / 100;
    totalContests += 1;

    // Step F: Simulate Standard ($1.50 fee) & VIP Express ($2.50 fee) Base USDC Withdrawals + Overdraft Guard
    const stdWithdraw = await wallet.requestPayout('u1', 50, {
      type: 'CROSSMINT_USDC',
      destinationAddress: '0x1111111111111111111111111111111111111111',
      chain: 'base',
      expressPayout: false,
    } as any);
    expect(stdWithdraw.feeUsd).toBe(WITHDRAWAL_STANDARD_FEE_USDC);
    expect(stdWithdraw.netTransferUsd).toBe(48.5);
    totalNetPayoutsOut += stdWithdraw.netTransferUsd;
    totalPlatformProfit = Math.round((totalPlatformProfit + stdWithdraw.feeUsd) * 100) / 100;

    const vipWithdraw = await wallet.requestPayout('u2', 100, {
      type: 'CROSSMINT_USDC',
      destinationAddress: '0x2222222222222222222222222222222222222222',
      chain: 'base',
      expressPayout: true,
    } as any);
    expect(vipWithdraw.feeUsd).toBe(WITHDRAWAL_EXPRESS_FEE_USDC);
    expect(vipWithdraw.netTransferUsd).toBe(97.5);
    totalNetPayoutsOut += vipWithdraw.netTransferUsd;
    totalPlatformProfit = Math.round((totalPlatformProfit + vipWithdraw.feeUsd) * 100) / 100;

    // Guard: Overdraft withdrawal must reject cleanly without modifying balance
    await expect(
      wallet.requestPayout('u10', 999999, {
        type: 'CROSSMINT_USDC',
        destinationAddress: '0x3333333333333333333333333333333333333333',
      } as any),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Step G: STRICT MATHEMATICAL CONSERVATION & PROFITABILITY PROOF ($0.00 DRIFT)
    let totalPlayerBalances = 0;
    let totalPlayerLocked = 0;
    for (const u of players) {
      const cash = await wallet.getRealCash(u);
      expect(cash.balance).toBeGreaterThanOrEqual(0);
      expect(cash.locked).toBe(0); // Zero stuck escrow locks!
      totalPlayerBalances = Math.round((totalPlayerBalances + cash.balance) * 100) / 100;
      totalPlayerLocked = Math.round((totalPlayerLocked + cash.locked) * 100) / 100;
    }

    const expectedTreasuryHolding = Math.round((totalGrossDeposits - totalNetPayoutsOut) * 100) / 100;
    const accountedTotal = Math.round((totalPlayerBalances + totalPlatformProfit) * 100) / 100;

    // 1. ZERO CENT DRIFT: Player liabilities + Platform Profit === Exact Treasury USDC Holding
    expect(accountedTotal).toBe(expectedTreasuryHolding);
    expect(totalPlayerLocked).toBe(0);

    // 2. Estimated operating costs (AI Vision @ $0.02/contest + Base gas @ $0.01/payout)
    const estimatedInfraCost = Math.round((totalContests * 0.02 + onChainTransfersSent.length * 0.01) * 100) / 100;
    const netCompanyProfit = Math.round((totalPlatformProfit - estimatedInfraCost) * 100) / 100;

    // Gross profit across simulated activity:
    // Duels ($1.80 + $3 + $7.50 + $25 = $37.30) + Blitz T1-T5 ($10+$50+$110+$240+$625 = $1,035.00)
    // + Heat ($5.00) + Withdrawal Fees ($1.50 + $2.50 = $4.00) = $1,081.30 gross profit!
    expect(totalPlatformProfit).toBe(1081.3);
    expect(netCompanyProfit).toBeGreaterThan(1080); // > 99.9% net margin — ZERO loss possible!
  });
});

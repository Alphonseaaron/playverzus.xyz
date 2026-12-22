import { describe, it, expect, vi } from 'vitest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { BoardGamesService } from './board-games.service';
import {
  applyDraftMove,
  computeDraftLegalMoves,
  createInitialDraftSnapshot,
  type DraftEngineSnapshot,
} from './checkers.engine';
import { applyChessMove, hasChessMatingMaterial } from './chess.engine';
import { Chess } from 'chess.js';

function makeMockRedis() {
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
    withLock: vi.fn(async (_k: string, _t: number, fn: () => Promise<any>) => fn()),
  };
}

describe('Playverzus Authoritative Chess & Checkers/Draft Engines', () => {
  it('enforces complete Chess.js FIDE rules, Scholar Mate settlement, and broadcast sync', async () => {
    const settleSpy = vi.fn(async () => ({ status: 'SETTLED' }));
    const broadcastSpy = vi.fn();
    const matchSvc = {
      getMatch: vi.fn(async () => ({
        id: 'match-chess-1',
        profileId: '00000000-0000-0000-0000-000000000022',
        playerA: 'user-white',
        playerB: 'user-black',
        playerAUsername: 'Grandmaster_A',
        playerBUsername: 'Tactician_B',
        roomCode: 'CHS01',
        tournamentId: null,
      })),
      settleAuthoritativeBoardOutcome: settleSpy,
    } as any;

    const svc = new BoardGamesService(
      matchSvc,
      makeMockRedis() as any,
      { broadcastToRoom: broadcastSpy } as any,
    );

    const init = await svc.getState('match-chess-1');
    expect(init.variant).toBe('CHESS');
    expect(init.status).toBe('ACTIVE');
    expect(init.legalMoves.e2?.some((m) => m.to === 'e4')).toBe(true);

    // Spectator blocked from moving
    await expect(
      svc.makeMove('match-chess-1', 'random-stranger', { from: 'e2', to: 'e4' }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Illegal chess move blocked
    await expect(
      svc.makeMove('match-chess-1', 'user-white', { from: 'e2', to: 'e5' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Play 4-move Scholar's Mate
    await svc.makeMove('match-chess-1', 'user-white', { from: 'e2', to: 'e4' });
    await svc.makeMove('match-chess-1', 'user-black', { from: 'e7', to: 'e5' });
    await svc.makeMove('match-chess-1', 'user-white', { from: 'f1', to: 'c4' });
    await svc.makeMove('match-chess-1', 'user-black', { from: 'b8', to: 'c6' });
    await svc.makeMove('match-chess-1', 'user-white', { from: 'd1', to: 'h5' });
    await svc.makeMove('match-chess-1', 'user-black', { from: 'g8', to: 'f6' });
    const mate = await svc.makeMove('match-chess-1', 'user-white', { from: 'h5', to: 'f7' });

    expect(mate.status).toBe('FINISHED');
    expect(mate.inCheck).toBe(true);
    expect(mate.kingInCheckSquare).toBe('e8');
    expect(mate.outcome?.result).toBe('WHITE_WIN');
    expect(mate.outcome?.reason).toBe('CHECKMATE');
    expect(mate.outcome?.winnerUserId).toBe('user-white');
    expect(settleSpy).toHaveBeenCalledWith({
      matchId: 'match-chess-1',
      result: 'WHITE_WIN',
      winnerUserId: 'user-white',
      reason: 'CHECKMATE',
    });
    expect(broadcastSpy).toHaveBeenCalledWith(
      'match:match-chess-1',
      'board:state',
      expect.objectContaining({ status: 'FINISHED' }),
    );
  });

  it('tracks Chess threefold repetition and timeout vs insufficient material draws', () => {
    let san: string[] = [];
    const sequence: Array<[string, string]> = [
      ['g1', 'f3'], ['g8', 'f6'],
      ['f3', 'g1'], ['f6', 'g8'],
      ['g1', 'f3'], ['g8', 'f6'],
      ['f3', 'g1'], ['f6', 'g8'],
    ];
    let lastEval: any;
    for (const [from, to] of sequence) {
      const res = applyChessMove({ sanHistory: san, from, to });
      san = res.sanHistory;
      lastEval = res.evalState;
    }
    expect(lastEval.outcome).toEqual({
      result: 'DRAW',
      reason: 'THREEFOLD_REPETITION',
    });

    // Lone King vs King+Knight cannot mate on timeout -> Draw
    const loneBishop = new Chess('4k3/8/8/8/8/8/8/4K1N1 w - - 0 1');
    expect(hasChessMatingMaterial(loneBishop, 'w')).toBe(false);
    const rookEndgame = new Chess('4k3/8/8/8/8/8/8/4K2R w - - 0 1');
    expect(hasChessMatingMaterial(rookEndgame, 'w')).toBe(true);
  });

  it('enforces Flying-King Draft mandatory captures, multi-jump chains, Flying Kings, and settlement', async () => {
    // 1. Initial setup has 12 vs 12 pieces and legal quiet moves from row 5 (rank 3)
    const initSnap = createInitialDraftSnapshot();
    const initLegal = computeDraftLegalMoves(initSnap);
    expect(initLegal.mustCapture).toBe(false);
    expect(Object.keys(initLegal.legalMoves).length).toBeGreaterThan(0);

    // 2. Mandatory multi-jump capture chain
    const chainBoard = [
      '........', // 8
      '....b...', // 7 -> e7
      '........', // 6
      '..b.....', // 5 -> c5
      '........', // 4
      'w.......', // 3 -> a3
      '........', // 2
      '........', // 1
    ];
    // Fix exact jump coordinates: a3=(row5,col0), b4=(row4,col1) empty? Let's place b at b4 (row4,col1) -> lands c5 (row3,col2), then b at d6 (row2,col3) -> lands e7 (row1,col4)
    const jumpSnap: DraftEngineSnapshot = {
      board: [
        '........', // 8
        '........', // 7
        '...b....', // 6 (d6)
        '........', // 5
        '.b......', // 4 (b4)
        'w.......', // 3 (a3)
        '........', // 2
        '........', // 1
      ],
      turn: 'w',
      mustContinueFrom: null,
      reversiblePlyCount: 0,
      capturedByWhite: [],
      capturedByBlack: [],
    };
    const legal1 = computeDraftLegalMoves(jumpSnap);
    expect(legal1.mustCapture).toBe(true);
    expect(legal1.legalMoves.a3?.map((m) => m.to)).toEqual(['c5']);

    // Quiet move rejected when capture exists
    expect(() =>
      applyDraftMove({ ...jumpSnap, board: ['........', '........', '...b....', '........', '.b......', 'w.w.....', '........', '........'] }, 'c3', 'd4'),
    ).toThrow(/Illegal Draft move/);

    const firstJump = applyDraftMove(jumpSnap, 'a3', 'c5');
    expect(firstJump.move.turnEnded).toBe(false);
    expect(firstJump.snapshot.mustContinueFrom).toBe('c5');
    expect(firstJump.snapshot.turn).toBe('w');

    const secondJump = applyDraftMove(firstJump.snapshot, 'c5', 'e7');
    expect(secondJump.move.turnEnded).toBe(true);
    expect(secondJump.snapshot.capturedByWhite.length).toBe(2);
    expect(secondJump.outcome).toEqual({
      result: 'WHITE_WIN',
      reason: 'ALL_CAPTURED',
    });

    // 3. Flying King diagonal range capture test
    const flyingKingSnap: DraftEngineSnapshot = {
      board: [
        '........', // 8
        '........', // 7
        '........', // 6
        '....b...', // 5 (e5)
        '........', // 4
        '........', // 3
        '.W......', // 2 (b2)
        '........', // 1
      ],
      turn: 'w',
      mustContinueFrom: null,
      reversiblePlyCount: 0,
      capturedByWhite: [],
      capturedByBlack: [],
    };
    const fkLegal = computeDraftLegalMoves(flyingKingSnap);
    expect(fkLegal.mustCapture).toBe(true);
    // From b2 over e5, Flying King can land on f6, g7, OR h8
    expect(fkLegal.legalMoves.b2?.map((m) => m.to)).toEqual(['f6', 'g7', 'h8']);

    // 4. Service settlement test on Checkers/Draft resignation
    const settleSpy = vi.fn(async () => ({ status: 'SETTLED' }));
    const svc = new BoardGamesService(
      {
        getMatch: vi.fn(async () => ({
          id: 'match-draft-1',
          profileId: '00000000-0000-0000-0000-000000000023',
          playerA: 'user-a',
          playerB: 'user-b',
          playerAUsername: 'GlobalKing',
          playerBUsername: 'LagosQueen',
          tournamentId: null,
        })),
        settleAuthoritativeBoardOutcome: settleSpy,
      } as any,
      makeMockRedis() as any,
    );

    const draftState = await svc.getState('match-draft-1');
    expect(draftState.variant).toBe('CHECKERS_DRAFT');
    expect(draftState.rulePreset).toBe('FLYING_KING_DRAFT_8X8');

    const resigned = await svc.resign('match-draft-1', 'user-a');
    expect(resigned.status).toBe('FINISHED');
    expect(resigned.outcome?.winnerUserId).toBe('user-b');
    expect(settleSpy).toHaveBeenCalledWith({
      matchId: 'match-draft-1',
      result: 'BLACK_WIN',
      winnerUserId: 'user-b',
      reason: 'RESIGNATION',
    });
  });

  it('automatically triggers swapped-color tiebreak on tournament match draws', async () => {
    const settleSpy = vi.fn(async () => ({ status: 'SETTLED' }));
    const svc = new BoardGamesService(
      {
        getMatch: vi.fn(async () => ({
          id: 'match-tourney-1',
          profileId: '00000000-0000-0000-0000-000000000022',
          playerA: 'user-a',
          playerB: 'user-b',
          playerAUsername: 'Alice',
          playerBUsername: 'Bob',
          tournamentId: 'tourney-cup-1',
        })),
        settleAuthoritativeBoardOutcome: settleSpy,
      } as any,
      makeMockRedis() as any,
    );

    const initial = await svc.getState('match-tourney-1');
    expect(initial.whiteUserId).toBe('user-a');

    await svc.offerOrRespondDraw('match-tourney-1', 'user-a', 'offer');
    const accepted = await svc.offerOrRespondDraw('match-tourney-1', 'user-b', 'accept');

    // Tournament match does not settle as a draw — spins up immediate swapped-color tiebreak!
    expect(accepted.status).toBe('ACTIVE');
    expect(accepted.whiteUserId).toBe('user-b');
    expect(accepted.blackUserId).toBe('user-a');
    expect(settleSpy).not.toHaveBeenCalled();
  });
});

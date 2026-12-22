import {
  Injectable,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { MatchService } from '../match/match.service';
import { RedisService } from '../redis/redis.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import {
  applyChessMove,
  evaluateChessState,
  hasChessMatingMaterial,
  loadChessInstance,
} from './chess.engine';
import {
  applyDraftMove,
  computeDraftLegalMoves,
  computeDraftMaterialDiff,
  createInitialDraftSnapshot,
  type DraftEngineSnapshot,
} from './checkers.engine';
import type {
  BoardGameVariant,
  BoardMatchState,
  BoardOutcome,
  BoardSide,
} from './board-games.types';

interface StoredBoardRecord {
  state: BoardMatchState;
  sanHistory: string[];
  roomCode?: string;
  isTournamentMatch?: boolean;
}

const DEFAULT_TIME_CONTROL_MS = 180_000; // 3+2 Blitz
const DEFAULT_INCREMENT_MS = 2_000;
const BOARD_REDIS_TTL_SEC = 60 * 60 * 24 * 7;

@Injectable()
export class BoardGamesService {
  private readonly memStore = new Map<string, StoredBoardRecord>();
  private readonly redis: RedisService;

  constructor(
    @Optional() private readonly matchService?: MatchService,
    @Optional() redis?: RedisService,
    @Optional() private readonly realtimeGateway?: RealtimeGateway,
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
  }

  private resolveVariant(profileId?: string | null, displayName?: string | null, explicit?: string): BoardGameVariant {
    const rawExplicit = (explicit || '').trim().toUpperCase();
    if (rawExplicit === 'CHECKERS' || rawExplicit === 'CHECKERS_DRAFT' || rawExplicit === 'DRAFT') {
      return 'CHECKERS_DRAFT';
    }
    if (rawExplicit === 'CHESS') {
      return 'CHESS';
    }
    const idLower = (profileId || '').toLowerCase();
    const nameLower = (displayName || '').toLowerCase();
    if (
      idLower === '00000000-0000-0000-0000-000000000023' ||
      /checkers|draft|draughts/.test(nameLower)
    ) {
      return 'CHECKERS_DRAFT';
    }
    return 'CHESS';
  }

  private async loadRecord(matchId: string): Promise<StoredBoardRecord | null> {
    try {
      const raw = await this.redis.get(`board:state:${matchId}`);
      if (raw) {
        const parsed = JSON.parse(raw) as StoredBoardRecord;
        if (parsed?.state) {
          this.memStore.set(matchId, parsed);
          return parsed;
        }
      }
    } catch {}
    return this.memStore.get(matchId) ?? null;
  }

  private async saveRecord(record: StoredBoardRecord): Promise<void> {
    this.memStore.set(record.state.matchId, record);
    try {
      await this.redis.set(
        `board:state:${record.state.matchId}`,
        JSON.stringify(record),
        BOARD_REDIS_TTL_SEC,
      );
    } catch {}
    try {
      this.realtimeGateway?.broadcastToRoom(
        `match:${record.state.matchId}`,
        'board:state',
        record.state,
      );
      if (record.roomCode) {
        this.realtimeGateway?.broadcastToRoom(
          `match:${record.roomCode}`,
          'board:state',
          record.state,
        );
      }
    } catch {}
  }

  private createFreshRecord(params: {
    matchId: string;
    variant: BoardGameVariant;
    sideAUserId: string;
    sideBUserId: string;
    sideAName: string;
    sideBName: string;
    whiteUserId?: string;
    blackUserId?: string;
    timeControlMs?: number;
    incrementMs?: number;
    roomCode?: string;
    isTournamentMatch?: boolean;
  }): StoredBoardRecord {
    const timeMs = Math.max(30_000, Math.min(3_600_000, params.timeControlMs ?? DEFAULT_TIME_CONTROL_MS));
    const incMs = Math.max(0, Math.min(60_000, params.incrementMs ?? DEFAULT_INCREMENT_MS));
    const whiteUserId = params.whiteUserId ?? params.sideAUserId;
    const blackUserId = params.blackUserId ?? params.sideBUserId;
    const nowMs = Date.now();
    const status = whiteUserId && blackUserId ? 'ACTIVE' : 'WAITING';

    if (params.variant === 'CHESS') {
      const chess = loadChessInstance([]);
      const evalState = evaluateChessState(chess);
      return {
        sanHistory: [],
        roomCode: params.roomCode,
        isTournamentMatch: params.isTournamentMatch,
        state: {
          matchId: params.matchId,
          variant: 'CHESS',
          rulePreset: 'FIDE_BLITZ',
          status,
          version: 1,
          turn: evalState.turn,
          sideAUserId: params.sideAUserId,
          sideBUserId: params.sideBUserId,
          sideAName: params.sideAName,
          sideBName: params.sideBName,
          whiteUserId,
          blackUserId,
          timeControlMs: timeMs,
          incrementMs: incMs,
          whiteTimeMs: timeMs,
          blackTimeMs: timeMs,
          lastTickAtMs: nowMs,
          fen: evalState.fen,
          inCheck: evalState.inCheck,
          kingInCheckSquare: evalState.kingInCheckSquare,
          legalMoves: status === 'ACTIVE' ? evalState.legalMoves : {},
          mustCapture: false,
          lastMove: null,
          capturedByWhite: [],
          capturedByBlack: [],
          materialDiff: 0,
          moveHistory: [],
          drawOfferBy: null,
          outcome: null,
        },
      };
    }

    const snap = createInitialDraftSnapshot();
    const legal = computeDraftLegalMoves(snap);
    return {
      sanHistory: [],
      roomCode: params.roomCode,
      isTournamentMatch: params.isTournamentMatch,
      state: {
        matchId: params.matchId,
        variant: 'CHECKERS_DRAFT',
        rulePreset: 'FLYING_KING_DRAFT_8X8',
        status,
        version: 1,
        turn: snap.turn,
        sideAUserId: params.sideAUserId,
        sideBUserId: params.sideBUserId,
        sideAName: params.sideAName,
        sideBName: params.sideBName,
        whiteUserId,
        blackUserId,
        timeControlMs: timeMs,
        incrementMs: incMs,
        whiteTimeMs: timeMs,
        blackTimeMs: timeMs,
        lastTickAtMs: nowMs,
        board: snap.board,
        mustContinueFrom: null,
        reversiblePlyCount: 0,
        inCheck: false,
        kingInCheckSquare: null,
        legalMoves: status === 'ACTIVE' ? legal.legalMoves : {},
        mustCapture: legal.mustCapture,
        lastMove: null,
        capturedByWhite: [],
        capturedByBlack: [],
        materialDiff: 0,
        moveHistory: [],
        drawOfferBy: null,
        outcome: null,
      },
    };
  }

  private async ensureRecord(
    matchId: string,
    explicitVariant?: string,
    timeControlSec?: number,
    incrementSec?: number,
  ): Promise<StoredBoardRecord> {
    let existing = await this.loadRecord(matchId);
    let match: Record<string, any> | null = null;
    if (this.matchService) {
      match = await this.matchService.getMatch(matchId).catch(() => null);
    }

    if (existing) {
      // Sync opponent seat once Player B accepts an open duel
      if (match && !existing.state.sideBUserId && match.playerB) {
        existing.state.sideBUserId = match.playerB;
        existing.state.blackUserId = match.playerB;
        existing.state.sideBName = match.playerBUsername || existing.state.sideBName || 'Opponent';
        existing.state.status = 'ACTIVE';
        existing.state.lastTickAtMs = Date.now();
        if (existing.state.variant === 'CHESS') {
          const chess = loadChessInstance(existing.sanHistory, existing.state.fen);
          existing.state.legalMoves = evaluateChessState(chess).legalMoves;
        } else {
          const snap: DraftEngineSnapshot = {
            board: existing.state.board!,
            turn: existing.state.turn,
            mustContinueFrom: existing.state.mustContinueFrom ?? null,
            reversiblePlyCount: existing.state.reversiblePlyCount ?? 0,
            capturedByWhite: existing.state.capturedByWhite,
            capturedByBlack: existing.state.capturedByBlack,
          };
          existing.state.legalMoves = computeDraftLegalMoves(snap).legalMoves;
        }
        existing.state.version++;
        await this.saveRecord(existing);
      }
      return existing;
    }

    if (!match) {
      throw new NotFoundException('Match not found for board initialization.');
    }

    const gp = match.game_profiles as Record<string, any> | undefined;
    const variant = this.resolveVariant(
      match.profileId || match.profile_id,
      gp?.display_name || gp?.displayName,
      explicitVariant,
    );
    const created = this.createFreshRecord({
      matchId,
      variant,
      sideAUserId: match.playerA,
      sideBUserId: match.playerB || '',
      sideAName: match.playerAUsername || 'Host',
      sideBName: match.playerBUsername || 'Waiting Rival...',
      timeControlMs: timeControlSec ? timeControlSec * 1000 : DEFAULT_TIME_CONTROL_MS,
      incrementMs: incrementSec !== undefined ? incrementSec * 1000 : DEFAULT_INCREMENT_MS,
      roomCode: match.roomCode || match.room_code,
      isTournamentMatch: Boolean(match.tournamentId || match.tournament_id),
    });
    await this.saveRecord(created);
    return created;
  }

  private resolveActorSide(state: BoardMatchState, userId: string): BoardSide {
    if (state.whiteUserId === userId) return 'w';
    if (state.blackUserId === userId) return 'b';
    throw new ForbiddenException('Only active players seated in this duel can control pieces.');
  }

  private sideToWinnerInfo(
    state: BoardMatchState,
    result: 'WHITE_WIN' | 'BLACK_WIN' | 'DRAW',
  ): { winnerSide?: 'A' | 'B'; winnerUserId?: string | null } {
    if (result === 'DRAW') return { winnerUserId: null };
    const winnerUserId = result === 'WHITE_WIN' ? state.whiteUserId : state.blackUserId;
    const winnerSide = winnerUserId === state.sideAUserId ? 'A' : 'B';
    return { winnerSide, winnerUserId };
  }

  /** Updates live server clock; closes game cleanly on timeout. */
  private applyServerClockTick(record: StoredBoardRecord, nowMs: number): boolean {
    const { state } = record;
    if (state.status !== 'ACTIVE') return false;
    // Standard Chess.com fairness: start running clocks after White plays move #1
    if (state.moveHistory.length === 0) {
      state.lastTickAtMs = nowMs;
      return false;
    }

    const elapsed = Math.max(0, nowMs - state.lastTickAtMs);
    state.lastTickAtMs = nowMs;

    if (state.turn === 'w') {
      state.whiteTimeMs = Math.max(0, state.whiteTimeMs - elapsed);
      if (state.whiteTimeMs <= 0) {
        return this.finishOnTimeout(record, 'w', nowMs);
      }
    } else {
      state.blackTimeMs = Math.max(0, state.blackTimeMs - elapsed);
      if (state.blackTimeMs <= 0) {
        return this.finishOnTimeout(record, 'b', nowMs);
      }
    }
    return false;
  }

  private finishOnTimeout(
    record: StoredBoardRecord,
    flaggedSide: BoardSide,
    nowMs: number,
  ): boolean {
    const { state } = record;
    const opponentSide: BoardSide = flaggedSide === 'w' ? 'b' : 'w';
    let result: 'WHITE_WIN' | 'BLACK_WIN' | 'DRAW' =
      opponentSide === 'w' ? 'WHITE_WIN' : 'BLACK_WIN';
    let reason = 'TIMEOUT';

    if (state.variant === 'CHESS') {
      const chess = loadChessInstance(record.sanHistory, state.fen);
      if (!hasChessMatingMaterial(chess, opponentSide)) {
        result = 'DRAW';
        reason = 'TIMEOUT_VS_INSUFFICIENT_MATERIAL';
      }
    }

    const winnerInfo = this.sideToWinnerInfo(state, result);
    state.status = 'FINISHED';
    state.legalMoves = {};
    state.outcome = {
      result,
      reason,
      ...winnerInfo,
      endedAt: new Date(nowMs).toISOString(),
    };
    state.version++;
    return true;
  }

  private async finalizeIfEnded(record: StoredBoardRecord): Promise<StoredBoardRecord> {
    const { state } = record;
    if (state.status !== 'FINISHED' || !state.outcome) return record;

    // Tournament matches cannot stall on a draw — spin up immediate swapped-color tiebreak
    if (state.outcome.result === 'DRAW' && record.isTournamentMatch) {
      const nextRecord = this.createFreshRecord({
        matchId: state.matchId,
        variant: state.variant,
        sideAUserId: state.sideAUserId,
        sideBUserId: state.sideBUserId,
        sideAName: state.sideAName,
        sideBName: state.sideBName,
        whiteUserId: state.blackUserId,
        blackUserId: state.whiteUserId,
        timeControlMs: state.timeControlMs,
        incrementMs: state.incrementMs,
        roomCode: record.roomCode,
        isTournamentMatch: true,
      });
      nextRecord.state.version = state.version + 1;
      await this.saveRecord(nextRecord);
      return nextRecord;
    }

    if (this.matchService) {
      await this.matchService
        .settleAuthoritativeBoardOutcome({
          matchId: state.matchId,
          result: state.outcome.result,
          winnerUserId: state.outcome.winnerUserId,
          reason: state.outcome.reason,
        })
        .catch(() => null);
    }
    return record;
  }

  async getState(
    matchId: string,
    opts?: { variant?: string; timeControlSec?: number; incrementSec?: number },
  ): Promise<BoardMatchState> {
    return this.redis.withLock(`board:${matchId}`, 5000, async () => {
      const rec = await this.ensureRecord(
        matchId,
        opts?.variant,
        opts?.timeControlSec,
        opts?.incrementSec,
      );
      const timedOut = this.applyServerClockTick(rec, Date.now());
      if (timedOut) {
        await this.saveRecord(rec);
        const finalized = await this.finalizeIfEnded(rec);
        return finalized.state;
      }
      return rec.state;
    });
  }

  async makeMove(
    matchId: string,
    userId: string,
    body: { from: string; to: string; promotion?: string },
  ): Promise<BoardMatchState> {
    if (!body?.from || !body?.to) {
      throw new BadRequestException('Both source square and destination square are required.');
    }

    return this.redis.withLock(`board:${matchId}`, 5000, async () => {
      const rec = await this.ensureRecord(matchId);
      const nowMs = Date.now();
      const timedOut = this.applyServerClockTick(rec, nowMs);
      if (timedOut) {
        await this.saveRecord(rec);
        const finalized = await this.finalizeIfEnded(rec);
        return finalized.state;
      }

      const { state } = rec;
      if (state.status !== 'ACTIVE') {
        throw new BadRequestException(
          state.status === 'WAITING'
            ? 'Waiting for your opponent to join Side B before making the first move.'
            : 'This match has already finished.',
        );
      }

      const actorSide = this.resolveActorSide(state, userId);
      if (state.turn !== actorSide) {
        throw new BadRequestException('Wait for your opponent to complete their move.');
      }

      // Clear any unanswered draw offer once a move is played
      state.drawOfferBy = null;

      let finishedOutcome: BoardOutcome | null = null;
      if (state.variant === 'CHESS') {
        let applied;
        try {
          applied = applyChessMove({
            sanHistory: rec.sanHistory,
            fallbackFen: state.fen,
            from: body.from,
            to: body.to,
            promotion: body.promotion,
          });
        } catch (err: any) {
          throw new BadRequestException(err?.message || 'Illegal chess move.');
        }

        rec.sanHistory = applied.sanHistory;
        state.fen = applied.evalState.fen;
        state.turn = applied.evalState.turn;
        state.inCheck = applied.evalState.inCheck;
        state.kingInCheckSquare = applied.evalState.kingInCheckSquare;
        state.legalMoves = applied.evalState.legalMoves;
        state.capturedByWhite = applied.evalState.capturedByWhite;
        state.capturedByBlack = applied.evalState.capturedByBlack;
        state.materialDiff = applied.evalState.materialDiff;
        state.lastMove = {
          from: applied.move.from,
          to: applied.move.to,
          notation: applied.move.san,
          ...(applied.move.promotion ? { promotion: applied.move.promotion } : {}),
        };
        state.moveHistory.push({
          ply: state.moveHistory.length + 1,
          side: actorSide,
          from: applied.move.from,
          to: applied.move.to,
          notation: applied.move.san,
          captured: applied.move.captured,
          isCheck: applied.evalState.inCheck,
          isPromotion: applied.move.isPromotion,
        });

        // Apply increment to mover once move succeeds (after move #1 so clocks stay symmetrical)
        if (state.moveHistory.length > 1) {
          if (actorSide === 'w') state.whiteTimeMs += state.incrementMs;
          else state.blackTimeMs += state.incrementMs;
        }
        state.lastTickAtMs = nowMs;

        if (applied.evalState.outcome) {
          const info = this.sideToWinnerInfo(state, applied.evalState.outcome.result);
          finishedOutcome = {
            result: applied.evalState.outcome.result,
            reason: applied.evalState.outcome.reason,
            ...info,
            endedAt: new Date(nowMs).toISOString(),
          };
        }
      } else {
        const snap: DraftEngineSnapshot = {
          board: state.board!,
          turn: state.turn,
          mustContinueFrom: state.mustContinueFrom ?? null,
          reversiblePlyCount: state.reversiblePlyCount ?? 0,
          capturedByWhite: state.capturedByWhite,
          capturedByBlack: state.capturedByBlack,
        };
        let applied;
        try {
          applied = applyDraftMove(snap, body.from, body.to);
        } catch (err: any) {
          throw new BadRequestException(err?.message || 'Illegal Draft move.');
        }

        const nextLegal = computeDraftLegalMoves(applied.snapshot);
        state.board = applied.snapshot.board;
        state.turn = applied.snapshot.turn;
        state.mustContinueFrom = applied.snapshot.mustContinueFrom;
        state.reversiblePlyCount = applied.snapshot.reversiblePlyCount;
        state.capturedByWhite = applied.snapshot.capturedByWhite;
        state.capturedByBlack = applied.snapshot.capturedByBlack;
        state.materialDiff = computeDraftMaterialDiff(applied.snapshot.board);
        state.legalMoves = applied.outcome ? {} : nextLegal.legalMoves;
        state.mustCapture = applied.outcome ? false : nextLegal.mustCapture;
        state.lastMove = {
          from: applied.move.from,
          to: applied.move.to,
          captured: applied.move.captured,
          notation: applied.move.notation,
        };
        state.moveHistory.push({
          ply: state.moveHistory.length + 1,
          side: actorSide,
          from: applied.move.from,
          to: applied.move.to,
          notation: applied.move.notation,
          captured: applied.move.captured.length > 0,
          isPromotion: applied.move.promoted,
        });

        if (applied.move.turnEnded && state.moveHistory.length > 1) {
          if (actorSide === 'w') state.whiteTimeMs += state.incrementMs;
          else state.blackTimeMs += state.incrementMs;
        }
        state.lastTickAtMs = nowMs;

        if (applied.outcome) {
          const info = this.sideToWinnerInfo(state, applied.outcome.result);
          finishedOutcome = {
            result: applied.outcome.result,
            reason: applied.outcome.reason,
            ...info,
            endedAt: new Date(nowMs).toISOString(),
          };
        }
      }

      if (finishedOutcome) {
        state.status = 'FINISHED';
        state.legalMoves = {};
        state.outcome = finishedOutcome;
      }
      state.version++;
      await this.saveRecord(rec);
      const finalized = await this.finalizeIfEnded(rec);
      return finalized.state;
    });
  }

  async resign(matchId: string, userId: string): Promise<BoardMatchState> {
    return this.redis.withLock(`board:${matchId}`, 5000, async () => {
      const rec = await this.ensureRecord(matchId);
      const { state } = rec;
      if (state.status !== 'ACTIVE') return state;
      const actorSide = this.resolveActorSide(state, userId);
      const result = actorSide === 'w' ? 'BLACK_WIN' : 'WHITE_WIN';
      const info = this.sideToWinnerInfo(state, result);
      state.status = 'FINISHED';
      state.legalMoves = {};
      state.outcome = {
        result,
        reason: 'RESIGNATION',
        ...info,
        endedAt: new Date().toISOString(),
      };
      state.version++;
      await this.saveRecord(rec);
      const finalized = await this.finalizeIfEnded(rec);
      return finalized.state;
    });
  }

  async offerOrRespondDraw(
    matchId: string,
    userId: string,
    action: 'offer' | 'accept' | 'decline',
  ): Promise<BoardMatchState> {
    return this.redis.withLock(`board:${matchId}`, 5000, async () => {
      const rec = await this.ensureRecord(matchId);
      const { state } = rec;
      if (state.status !== 'ACTIVE') return state;
      const actorSide = this.resolveActorSide(state, userId);
      const otherSide: BoardSide = actorSide === 'w' ? 'b' : 'w';

      if (action === 'decline') {
        state.drawOfferBy = null;
        state.version++;
        await this.saveRecord(rec);
        return state;
      }

      if (action === 'accept' || state.drawOfferBy === otherSide) {
        if (state.drawOfferBy !== otherSide) {
          throw new BadRequestException('No active draw offer from your opponent.');
        }
        state.status = 'FINISHED';
        state.legalMoves = {};
        state.drawOfferBy = null;
        state.outcome = {
          result: 'DRAW',
          reason: 'DRAW_AGREED',
          winnerUserId: null,
          endedAt: new Date().toISOString(),
        };
        state.version++;
        await this.saveRecord(rec);
        const finalized = await this.finalizeIfEnded(rec);
        return finalized.state;
      }

      state.drawOfferBy = actorSide;
      state.version++;
      await this.saveRecord(rec);
      return state;
    });
  }

  async claimTimeout(matchId: string): Promise<BoardMatchState> {
    return this.getState(matchId);
  }
}

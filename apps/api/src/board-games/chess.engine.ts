import { Chess, type Color, type Move, type PieceSymbol, type Square } from 'chess.js';
import type { BoardLegalMove, BoardSide } from './board-games.types';

const PIECE_VALUES: Record<PieceSymbol, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 0,
};

const START_COUNTS: Record<Exclude<PieceSymbol, 'k'>, number> = {
  q: 1,
  r: 2,
  b: 2,
  n: 2,
  p: 8,
};

export interface ChessMoveOutcome {
  result: 'WHITE_WIN' | 'BLACK_WIN' | 'DRAW';
  reason: string;
}

export interface ChessEvalState {
  fen: string;
  turn: BoardSide;
  inCheck: boolean;
  kingInCheckSquare: string | null;
  legalMoves: Record<string, BoardLegalMove[]>;
  capturedByWhite: string[];
  capturedByBlack: string[];
  materialDiff: number;
  outcome: ChessMoveOutcome | null;
}

/** Rebuilds a `Chess` instance from SAN history so threefold repetition stays exact. */
export function loadChessInstance(sanHistory: string[] = [], fallbackFen?: string): Chess {
  if (sanHistory.length > 0) {
    const chess = new Chess();
    try {
      for (const san of sanHistory) {
        chess.move(san);
      }
      return chess;
    } catch {
      // Fallback cleanly if history could not replay
    }
  }
  return fallbackFen ? new Chess(fallbackFen) : new Chess();
}

export function computeChessMaterialAndCaptures(chess: Chess): {
  capturedByWhite: string[];
  capturedByBlack: string[];
  materialDiff: number;
} {
  const onBoard: Record<Color, Record<PieceSymbol, number>> = {
    w: { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 },
    b: { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 },
  };
  let whitePts = 0;
  let blackPts = 0;

  for (const row of chess.board()) {
    for (const cell of row) {
      if (!cell) continue;
      onBoard[cell.color][cell.type]++;
      if (cell.color === 'w') whitePts += PIECE_VALUES[cell.type];
      else blackPts += PIECE_VALUES[cell.type];
    }
  }

  const order: Array<Exclude<PieceSymbol, 'k'>> = ['q', 'r', 'b', 'n', 'p'];
  const capturedByWhite: string[] = [];
  const capturedByBlack: string[] = [];
  for (const sym of order) {
    const missingBlack = Math.max(0, START_COUNTS[sym] - onBoard.b[sym]);
    for (let i = 0; i < missingBlack; i++) capturedByWhite.push(sym);
    const missingWhite = Math.max(0, START_COUNTS[sym] - onBoard.w[sym]);
    for (let i = 0; i < missingWhite; i++) capturedByBlack.push(sym);
  }

  return {
    capturedByWhite,
    capturedByBlack,
    materialDiff: whitePts - blackPts,
  };
}

export function buildChessLegalMoves(chess: Chess): Record<string, BoardLegalMove[]> {
  const verboseMoves = chess.moves({ verbose: true }) as Move[];
  const byFrom: Record<string, Record<string, BoardLegalMove>> = {};

  for (const m of verboseMoves) {
    const fromBucket = (byFrom[m.from] ??= {});
    const existing = fromBucket[m.to];
    if (existing) {
      if (m.promotion) {
        existing.promotions ??= [];
        if (!existing.promotions.includes(m.promotion)) {
          existing.promotions.push(m.promotion);
        }
      }
      continue;
    }

    const isCastle = m.isKingsideCastle() || m.isQueensideCastle();
    const isEnPassant = m.isEnPassant();
    const isCapture = m.isCapture();
    const entry: BoardLegalMove = {
      from: m.from,
      to: m.to,
      isCapture,
      ...(isCastle ? { isCastle: true } : {}),
      ...(isEnPassant ? { isEnPassant: true } : {}),
      ...(m.promotion ? { promotions: [m.promotion] } : {}),
    };
    fromBucket[m.to] = entry;
  }

  const out: Record<string, BoardLegalMove[]> = {};
  for (const [fromSq, targetMap] of Object.entries(byFrom)) {
    out[fromSq] = Object.values(targetMap);
  }
  return out;
}

export function evaluateChessState(chess: Chess): ChessEvalState {
  const inCheck = chess.inCheck();
  const turn: BoardSide = chess.turn();
  let kingInCheckSquare: string | null = null;
  if (inCheck) {
    const kings = chess.findPiece({ type: 'k', color: turn });
    kingInCheckSquare = kings[0] || null;
  }

  let outcome: ChessMoveOutcome | null = null;
  if (chess.isCheckmate()) {
    outcome = {
      result: turn === 'w' ? 'BLACK_WIN' : 'WHITE_WIN',
      reason: 'CHECKMATE',
    };
  } else if (chess.isStalemate()) {
    outcome = { result: 'DRAW', reason: 'STALEMATE' };
  } else if (chess.isThreefoldRepetition()) {
    outcome = { result: 'DRAW', reason: 'THREEFOLD_REPETITION' };
  } else if (chess.isDrawByFiftyMoves()) {
    outcome = { result: 'DRAW', reason: 'FIFTY_MOVE_RULE' };
  } else if (chess.isInsufficientMaterial()) {
    outcome = { result: 'DRAW', reason: 'INSUFFICIENT_MATERIAL' };
  }

  const { capturedByWhite, capturedByBlack, materialDiff } =
    computeChessMaterialAndCaptures(chess);

  return {
    fen: chess.fen(),
    turn,
    inCheck,
    kingInCheckSquare,
    legalMoves: outcome ? {} : buildChessLegalMoves(chess),
    capturedByWhite,
    capturedByBlack,
    materialDiff,
    outcome,
  };
}

/** Checks FIDE / Chess.com mating material on timeout (`timeout vs insufficient material`). */
export function hasChessMatingMaterial(chess: Chess, side: BoardSide): boolean {
  let bishopsLight = 0;
  let bishopsDark = 0;
  let knights = 0;

  for (const row of chess.board()) {
    for (const cell of row) {
      if (!cell || cell.color !== side || cell.type === 'k') continue;
      if (cell.type === 'p' || cell.type === 'r' || cell.type === 'q') {
        return true;
      }
      if (cell.type === 'b') {
        if (chess.squareColor(cell.square) === 'light') bishopsLight++;
        else bishopsDark++;
      } else if (cell.type === 'n') {
        knights++;
      }
    }
  }

  if (bishopsLight > 0 && bishopsDark > 0) return true;
  if ((bishopsLight > 0 || bishopsDark > 0) && knights > 0) return true;
  if (knights >= 2) return true;
  return false;
}

export function applyChessMove(params: {
  sanHistory: string[];
  fallbackFen?: string;
  from: string;
  to: string;
  promotion?: string;
}): {
  move: {
    from: Square;
    to: Square;
    san: string;
    captured: boolean;
    isPromotion: boolean;
    promotion?: string;
    isCastle: boolean;
    isEnPassant: boolean;
  };
  sanHistory: string[];
  evalState: ChessEvalState;
} {
  const chess = loadChessInstance(params.sanHistory, params.fallbackFen);
  const fromSq = params.from.trim().toLowerCase() as Square;
  const toSq = params.to.trim().toLowerCase() as Square;

  const verbose = (chess.moves({ square: fromSq, verbose: true }) as Move[]).filter(
    (m) => m.to === toSq,
  );
  if (verbose.length === 0) {
    throw new Error(`Illegal chess move: ${fromSq} -> ${toSq}`);
  }

  const requiresPromo = verbose.some((m) => Boolean(m.promotion));
  const promoChar = requiresPromo
    ? ((params.promotion || 'q').trim().toLowerCase() as Exclude<PieceSymbol, 'p' | 'k'>)
    : undefined;

  const played = chess.move({
    from: fromSq,
    to: toSq,
    ...(promoChar ? { promotion: promoChar } : {}),
  });
  if (!played) {
    throw new Error(`Illegal chess move: ${fromSq} -> ${toSq}`);
  }

  return {
    move: {
      from: played.from,
      to: played.to,
      san: played.san,
      captured: played.isCapture(),
      isPromotion: played.isPromotion(),
      ...(played.promotion ? { promotion: played.promotion } : {}),
      isCastle: played.isKingsideCastle() || played.isQueensideCastle(),
      isEnPassant: played.isEnPassant(),
    },
    sanHistory: [...params.sanHistory, played.san],
    evalState: evaluateChessState(chess),
  };
}

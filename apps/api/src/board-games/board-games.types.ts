export type BoardGameVariant = 'CHESS' | 'CHECKERS_DRAFT';

export type BoardSide = 'w' | 'b';

export type BoardMatchStatus = 'WAITING' | 'ACTIVE' | 'FINISHED';

export interface BoardMoveRecord {
  ply: number;
  side: BoardSide;
  from: string;
  to: string;
  notation: string;
  captured?: boolean;
  isCheck?: boolean;
  isPromotion?: boolean;
}

export interface BoardLegalMove {
  from: string;
  to: string;
  capturedSquares?: string[];
  promotions?: string[];
  isCapture?: boolean;
  isCastle?: boolean;
  isEnPassant?: boolean;
}

export interface BoardOutcome {
  result: 'WHITE_WIN' | 'BLACK_WIN' | 'DRAW';
  reason: string;
  winnerSide?: 'A' | 'B';
  winnerUserId?: string | null;
  endedAt: string;
}

export interface BoardMatchState {
  matchId: string;
  variant: BoardGameVariant;
  rulePreset: string;
  status: BoardMatchStatus;
  version: number;
  turn: BoardSide;
  sideAUserId: string;
  sideBUserId: string;
  sideAName: string;
  sideBName: string;
  /** Matches Player A (`'w'` always starts first as Player A / White unless swapped). */
  whiteUserId: string;
  blackUserId: string;
  timeControlMs: number;
  incrementMs: number;
  whiteTimeMs: number;
  blackTimeMs: number;
  lastTickAtMs: number;
  /** Chess FEN (when variant === 'CHESS') */
  fen?: string;
  /** Checkers/Draft 8x8 rows top-to-bottom (`'8'` down to `'1'`), chars: `. w W b B` */
  board?: string[];
  /** Non-null during multi-jump capture chain in Checkers/Draft */
  mustContinueFrom?: string | null;
  reversiblePlyCount?: number;
  inCheck: boolean;
  kingInCheckSquare?: string | null;
  /** Map from source square (e.g. `'e2'`) to legal moves from that square */
  legalMoves: Record<string, BoardLegalMove[]>;
  mustCapture: boolean;
  lastMove?: {
    from: string;
    to: string;
    captured?: string[];
    promotion?: string;
    notation: string;
  } | null;
  capturedByWhite: string[];
  capturedByBlack: string[];
  materialDiff: number;
  moveHistory: BoardMoveRecord[];
  drawOfferBy?: BoardSide | null;
  outcome?: BoardOutcome | null;
}

import type { BoardLegalMove, BoardSide } from './board-games.types';

export type DraftPiece = '.' | 'w' | 'W' | 'b' | 'B';

export interface DraftEngineSnapshot {
  board: string[];
  turn: BoardSide;
  mustContinueFrom: string | null;
  reversiblePlyCount: number;
  capturedByWhite: string[];
  capturedByBlack: string[];
}

export interface DraftMoveResult {
  snapshot: DraftEngineSnapshot;
  move: {
    from: string;
    to: string;
    captured: string[];
    promoted: boolean;
    notation: string;
    turnEnded: boolean;
  };
  outcome: {
    result: 'WHITE_WIN' | 'BLACK_WIN' | 'DRAW';
    reason: string;
  } | null;
}

const FILES = 'abcdefgh';

export function squareToCoords(sq: string): [number, number] | null {
  const s = sq.trim().toLowerCase();
  if (s.length !== 2) return null;
  const col = FILES.indexOf(s.charAt(0));
  const rank = Number(s.charAt(1));
  if (col < 0 || col > 7 || !Number.isInteger(rank) || rank < 1 || rank > 8) {
    return null;
  }
  return [8 - rank, col];
}

export function coordsToSquare(row: number, col: number): string {
  const file = FILES.charAt(col) || 'a';
  return `${file}${8 - row}`;
}

function cellAt(grid: string[][], r: number, c: number): string {
  return grid[r]?.[c] ?? '.';
}

function setCell(grid: string[][], r: number, c: number, ch: string): void {
  const row = grid[r];
  if (row && c >= 0 && c < row.length) {
    row[c] = ch;
  }
}

export function createInitialDraftSnapshot(): DraftEngineSnapshot {
  const grid: string[] = [];
  for (let r = 0; r < 8; r++) {
    let row = '';
    for (let c = 0; c < 8; c++) {
      const isDark = (r + c) % 2 === 1;
      if (!isDark) {
        row += '.';
      } else if (r < 3) {
        row += 'b';
      } else if (r > 4) {
        row += 'w';
      } else {
        row += '.';
      }
    }
    grid.push(row);
  }
  return {
    board: grid,
    turn: 'w',
    mustContinueFrom: null,
    reversiblePlyCount: 0,
    capturedByWhite: [],
    capturedByBlack: [],
  };
}

function pieceOwner(ch: string): BoardSide | null {
  if (ch === 'w' || ch === 'W') return 'w';
  if (ch === 'b' || ch === 'B') return 'b';
  return null;
}

function isKing(ch: string): boolean {
  return ch === 'W' || ch === 'B';
}

function cloneGrid(board: string[]): string[][] {
  return board.map((row) => row.split(''));
}

function exportGrid(grid: string[][]): string[] {
  return grid.map((row) => row.join(''));
}

function inBounds(r: number, c: number): boolean {
  return r >= 0 && r < 8 && c >= 0 && c < 8;
}

const ALL_DIAGS: ReadonlyArray<[number, number]> = [
  [-1, -1],
  [-1, 1],
  [1, -1],
  [1, 1],
];

/**
 * Generates legal single-step moves or captures for the active side under
 * Kenyan / African Flying-King 8x8 Draft rules:
 * - Men step forward 1 diagonal square, capture diagonally forward OR backward.
 * - Kings slide any distance along empty diagonals and capture at range,
 *   landing on any unobstructed empty square beyond the jumped enemy piece.
 * - Capturing is mandatory whenever any capture exists on the board.
 */
export function computeDraftLegalMoves(
  snap: DraftEngineSnapshot,
): { legalMoves: Record<string, BoardLegalMove[]>; mustCapture: boolean } {
  const grid = cloneGrid(snap.board);
  const captureMoves: Record<string, BoardLegalMove[]> = {};
  const quietMoves: Record<string, BoardLegalMove[]> = {};
  let hasAnyCapture = false;

  const examineSquare = (r: number, c: number) => {
    const ch = cellAt(grid, r, c);
    if (pieceOwner(ch) !== snap.turn) return;
    const sq = coordsToSquare(r, c);
    const king = isKing(ch);

    // 1. Capture checks
    const pieceCaptures: BoardLegalMove[] = [];
    for (const [dr, dc] of ALL_DIAGS) {
      if (!king) {
        const er = r + dr;
        const ec = c + dc;
        const lr = r + dr * 2;
        const lc = c + dc * 2;
        if (!inBounds(lr, lc)) continue;
        const enemy = cellAt(grid, er, ec);
        if (pieceOwner(enemy) === (snap.turn === 'w' ? 'b' : 'w') && cellAt(grid, lr, lc) === '.') {
          hasAnyCapture = true;
          pieceCaptures.push({
            from: sq,
            to: coordsToSquare(lr, lc),
            capturedSquares: [coordsToSquare(er, ec)],
            isCapture: true,
          });
        }
      } else {
        // Flying King capture: scan until hitting a piece
        let sr = r + dr;
        let sc = c + dc;
        let jumpedSquare: string | null = null;
        while (inBounds(sr, sc)) {
          const cell = cellAt(grid, sr, sc);
          if (cell === '.') {
            if (jumpedSquare) {
              hasAnyCapture = true;
              pieceCaptures.push({
                from: sq,
                to: coordsToSquare(sr, sc),
                capturedSquares: [jumpedSquare],
                isCapture: true,
              });
            }
            sr += dr;
            sc += dc;
            continue;
          }
          if (jumpedSquare) {
            // Second piece encountered along ray stops the slide
            break;
          }
          if (pieceOwner(cell) === snap.turn) {
            break;
          }
          jumpedSquare = coordsToSquare(sr, sc);
          sr += dr;
          sc += dc;
        }
      }
    }
    if (pieceCaptures.length > 0) {
      captureMoves[sq] = pieceCaptures;
    }

    // 2. Quiet checks (only when not chained from a capture)
    if (snap.mustContinueFrom) return;
    const pieceQuiets: BoardLegalMove[] = [];
    const dirs: ReadonlyArray<[number, number]> = king
      ? ALL_DIAGS
      : snap.turn === 'w'
        ? [
            [-1, -1],
            [-1, 1],
          ]
        : [
            [1, -1],
            [1, 1],
          ];

    for (const [dr, dc] of dirs) {
      let sr = r + dr;
      let sc = c + dc;
      while (inBounds(sr, sc)) {
        if (cellAt(grid, sr, sc) !== '.') break;
        pieceQuiets.push({
          from: sq,
          to: coordsToSquare(sr, sc),
          isCapture: false,
        });
        if (!king) break;
        sr += dr;
        sc += dc;
      }
    }
    if (pieceQuiets.length > 0) {
      quietMoves[sq] = pieceQuiets;
    }
  };

  if (snap.mustContinueFrom) {
    const coords = squareToCoords(snap.mustContinueFrom);
    if (coords) {
      examineSquare(coords[0], coords[1]);
    }
    return { legalMoves: captureMoves, mustCapture: true };
  }

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      examineSquare(r, c);
    }
  }

  return hasAnyCapture
    ? { legalMoves: captureMoves, mustCapture: true }
    : { legalMoves: quietMoves, mustCapture: false };
}

export function countDraftPieces(board: string[]): {
  wMen: number;
  wKings: number;
  bMen: number;
  bKings: number;
} {
  let wMen = 0;
  let wKings = 0;
  let bMen = 0;
  let bKings = 0;
  for (const row of board) {
    for (const ch of row) {
      if (ch === 'w') wMen++;
      else if (ch === 'W') wKings++;
      else if (ch === 'b') bMen++;
      else if (ch === 'B') bKings++;
    }
  }
  return { wMen, wKings, bMen, bKings };
}

export function computeDraftMaterialDiff(board: string[]): number {
  const counts = countDraftPieces(board);
  return counts.wMen + counts.wKings * 3 - (counts.bMen + counts.bKings * 3);
}

export function applyDraftMove(
  snap: DraftEngineSnapshot,
  fromSq: string,
  toSq: string,
): DraftMoveResult {
  const fromNorm = fromSq.trim().toLowerCase();
  const toNorm = toSq.trim().toLowerCase();

  const { legalMoves } = computeDraftLegalMoves(snap);
  const candidates = legalMoves[fromNorm] || [];
  const chosen = candidates.find((m) => m.to === toNorm);
  if (!chosen) {
    throw new Error(`Illegal Draft move from ${fromNorm} to ${toNorm}`);
  }

  const fromCoords = squareToCoords(fromNorm)!;
  const toCoords = squareToCoords(toNorm)!;
  const grid = cloneGrid(snap.board);
  let movingPiece = cellAt(grid, fromCoords[0], fromCoords[1]);
  const wasKing = isKing(movingPiece);

  setCell(grid, fromCoords[0], fromCoords[1], '.');
  const captured = chosen.capturedSquares ? [...chosen.capturedSquares] : [];
  const newlyCapturedWhite: string[] = [...snap.capturedByWhite];
  const newlyCapturedBlack: string[] = [...snap.capturedByBlack];

  for (const capSq of captured) {
    const cc = squareToCoords(capSq);
    if (!cc) continue;
    const victim = cellAt(grid, cc[0], cc[1]);
    if (victim !== '.') {
      if (snap.turn === 'w') newlyCapturedWhite.push(victim);
      else newlyCapturedBlack.push(victim);
    }
    setCell(grid, cc[0], cc[1], '.');
  }

  let promoted = false;
  if (!wasKing) {
    if (snap.turn === 'w' && toCoords[0] === 0) {
      movingPiece = 'W';
      promoted = true;
    } else if (snap.turn === 'b' && toCoords[0] === 7) {
      movingPiece = 'B';
      promoted = true;
    }
  }
  setCell(grid, toCoords[0], toCoords[1], movingPiece);

  const updatedBoard = exportGrid(grid);
  const nextReversible =
    wasKing && captured.length === 0 ? snap.reversiblePlyCount + 1 : 0;

  // Check for additional chain captures from landing square (only if piece wasn't just crowned a King or even if continued)
  let nextTurn: BoardSide = snap.turn;
  let mustContinueFrom: string | null = null;
  let turnEnded = true;

  if (captured.length > 0 && !promoted) {
    const followProbe: DraftEngineSnapshot = {
      board: updatedBoard,
      turn: snap.turn,
      mustContinueFrom: toNorm,
      reversiblePlyCount: nextReversible,
      capturedByWhite: newlyCapturedWhite,
      capturedByBlack: newlyCapturedBlack,
    };
    const follow = computeDraftLegalMoves(followProbe);
    if ((follow.legalMoves[toNorm] || []).length > 0) {
      mustContinueFrom = toNorm;
      turnEnded = false;
    }
  }

  if (turnEnded) {
    nextTurn = snap.turn === 'w' ? 'b' : 'w';
  }

  const nextSnap: DraftEngineSnapshot = {
    board: updatedBoard,
    turn: nextTurn,
    mustContinueFrom,
    reversiblePlyCount: nextReversible,
    capturedByWhite: newlyCapturedWhite,
    capturedByBlack: newlyCapturedBlack,
  };

  // Evaluate match completion
  let outcome: DraftMoveResult['outcome'] = null;
  if (turnEnded) {
    const counts = countDraftPieces(updatedBoard);
    if (counts.wMen + counts.wKings === 0) {
      outcome = { result: 'BLACK_WIN', reason: 'ALL_CAPTURED' };
    } else if (counts.bMen + counts.bKings === 0) {
      outcome = { result: 'WHITE_WIN', reason: 'ALL_CAPTURED' };
    } else {
      const nextLegal = computeDraftLegalMoves(nextSnap);
      if (Object.keys(nextLegal.legalMoves).length === 0) {
        outcome = {
          result: nextTurn === 'w' ? 'BLACK_WIN' : 'WHITE_WIN',
          reason: 'NO_LEGAL_MOVES',
        };
      } else if (nextReversible >= 40) {
        outcome = { result: 'DRAW', reason: 'FORTY_MOVE_RULE' };
      } else if (
        counts.wMen === 0 &&
        counts.bMen === 0 &&
        counts.wKings === 1 &&
        counts.bKings === 1 &&
        nextReversible >= 10
      ) {
        outcome = { result: 'DRAW', reason: 'INSUFFICIENT_MATERIAL' };
      }
    }
  }

  const sep = captured.length > 0 ? 'x' : '-';
  const notation = `${fromNorm}${sep}${toNorm}${promoted ? '=K' : ''}`;

  return {
    snapshot: nextSnap,
    move: {
      from: fromNorm,
      to: toNorm,
      captured,
      promoted,
      notation,
      turnEnded,
    },
    outcome,
  };
}

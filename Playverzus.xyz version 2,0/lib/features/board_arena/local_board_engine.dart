import 'dart:math';
import 'board_models.dart';

/// Complete client-side FIDE Chess & Kenyan Flying-King Draft engine used for
/// instant Practice AI Sparring AND local optimistic previewing/testing.
class LocalBoardArenaSession {
  BoardVariant variant;
  BoardMatchState state;

  // Chess internal trackers
  List<List<String?>> _chessGrid = List.generate(8, (_) => List.filled(8, null));
  BoardSide _turn = BoardSide.white;
  Map<String, bool> _castling = {'K': true, 'Q': true, 'k': true, 'q': true};
  String? _enPassant;
  int _halfMoveClock = 0;
  int _fullMoveNumber = 1;
  final Map<String, int> _positionCounts = {};

  // Draft internal trackers
  List<String> _draftRows = [];
  String? _mustContinueFrom;
  int _draftReversible = 0;

  List<String> _capturedByWhite = [];
  List<String> _capturedByBlack = [];
  List<BoardMoveRecord> _history = [];
  BoardLastMove? _lastMove;
  int _version = 1;
  int _whiteTimeMs;
  int _blackTimeMs;
  final int _timeControlMs;
  final int _incrementMs;
  int _lastTickAtMs;

  LocalBoardArenaSession({
    required this.variant,
    int timeControlMs = 180000,
    int incrementMs = 2000,
    String playerName = 'You',
    String botName = 'Playverzus Arena Bot',
  })  : _timeControlMs = timeControlMs,
        _incrementMs = incrementMs,
        _whiteTimeMs = timeControlMs,
        _blackTimeMs = timeControlMs,
        _lastTickAtMs = DateTime.now().millisecondsSinceEpoch,
        state = BoardMatchState(
          matchId: 'practice-${variant.name}',
          variant: variant,
          status: 'ACTIVE',
          version: 1,
          turn: BoardSide.white,
          sideAUserId: 'local_player',
          sideBUserId: 'practice_bot',
          sideAName: playerName,
          sideBName: botName,
          whiteUserId: 'local_player',
          blackUserId: 'practice_bot',
          timeControlMs: timeControlMs,
          incrementMs: incrementMs,
          whiteTimeMs: timeControlMs,
          blackTimeMs: timeControlMs,
          lastTickAtMs: DateTime.now().millisecondsSinceEpoch,
        ) {
    reset();
  }

  void reset() {
    _turn = BoardSide.white;
    _capturedByWhite = [];
    _capturedByBlack = [];
    _history = [];
    _lastMove = null;
    _version = 1;
    _whiteTimeMs = _timeControlMs;
    _blackTimeMs = _timeControlMs;
    _lastTickAtMs = DateTime.now().millisecondsSinceEpoch;

    if (variant == BoardVariant.chess) {
      _loadChessFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
      _positionCounts.clear();
      _positionCounts[_repetitionKey()] = 1;
    } else {
      _draftRows = [
        '.b.b.b.b',
        'b.b.b.b.',
        '.b.b.b.b',
        '........',
        '........',
        'w.w.w.w.',
        '.w.w.w.w',
        'w.w.w.w.',
      ];
      _mustContinueFrom = null;
      _draftReversible = 0;
    }
    state = _rebuildState();
  }

  void _loadChessFen(String fen) {
    final parts = fen.split(' ');
    final ranks = parts[0].split('/');
    _chessGrid = List.generate(8, (_) => List.filled(8, null));
    for (int r = 0; r < 8 && r < ranks.length; r++) {
      int c = 0;
      for (int i = 0; i < ranks[r].length && c < 8; i++) {
        final ch = ranks[r][i];
        final empty = int.tryParse(ch);
        if (empty != null) {
          c += empty;
        } else {
          _chessGrid[r][c] = ch;
          c++;
        }
      }
    }
    _turn = parts.length > 1 && parts[1] == 'b' ? BoardSide.black : BoardSide.white;
    final castlingStr = parts.length > 2 ? parts[2] : '-';
    _castling = {
      'K': castlingStr.contains('K'),
      'Q': castlingStr.contains('Q'),
      'k': castlingStr.contains('k'),
      'q': castlingStr.contains('q'),
    };
    _enPassant = parts.length > 3 && parts[3] != '-' ? parts[3] : null;
    _halfMoveClock = parts.length > 4 ? (int.tryParse(parts[4]) ?? 0) : 0;
    _fullMoveNumber = parts.length > 5 ? (int.tryParse(parts[5]) ?? 1) : 1;
  }

  String _exportChessFen() {
    final sb = StringBuffer();
    for (int r = 0; r < 8; r++) {
      int empty = 0;
      for (int c = 0; c < 8; c++) {
        final p = _chessGrid[r][c];
        if (p == null) {
          empty++;
        } else {
          if (empty > 0) {
            sb.write(empty);
            empty = 0;
          }
          sb.write(p);
        }
      }
      if (empty > 0) sb.write(empty);
      if (r < 7) sb.write('/');
    }
    final castlingStr = [
      if (_castling['K'] == true) 'K',
      if (_castling['Q'] == true) 'Q',
      if (_castling['k'] == true) 'k',
      if (_castling['q'] == true) 'q',
    ].join();
    return '$sb ${_turn == BoardSide.white ? 'w' : 'b'} ${castlingStr.isEmpty ? '-' : castlingStr} ${_enPassant ?? '-'} $_halfMoveClock $_fullMoveNumber';
  }

  String _repetitionKey() {
    final f = _exportChessFen().split(' ');
    return '${f[0]} ${f[1]} ${f[2]} ${f[3]}';
  }

  BoardMatchState makeMove(String from, String to, {String promotion = 'q'}) {
    if (state.status != 'ACTIVE') return state;
    final fromNorm = from.trim().toLowerCase();
    final toNorm = to.trim().toLowerCase();
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    if (_history.isNotEmpty) {
      final elapsed = max(0, nowMs - _lastTickAtMs);
      if (_turn == BoardSide.white) {
        _whiteTimeMs = max(0, _whiteTimeMs - elapsed);
      } else {
        _blackTimeMs = max(0, _blackTimeMs - elapsed);
      }
    }
    _lastTickAtMs = nowMs;

    if (variant == BoardVariant.chess) {
      _applyChessMoveLocal(fromNorm, toNorm, promotion);
    } else {
      _applyDraftMoveLocal(fromNorm, toNorm);
    }
    state = _rebuildState();
    return state;
  }

  BoardMatchState resign(BoardSide losingSide) {
    if (state.status != 'ACTIVE') return state;
    _version++;
    final res = losingSide == BoardSide.white ? 'BLACK_WIN' : 'WHITE_WIN';
    final winUid = losingSide == BoardSide.white ? state.blackUserId : state.whiteUserId;
    state = BoardMatchState(
      matchId: state.matchId,
      variant: state.variant,
      rulePreset: state.rulePreset,
      status: 'FINISHED',
      version: _version,
      turn: _turn,
      sideAUserId: state.sideAUserId,
      sideBUserId: state.sideBUserId,
      sideAName: state.sideAName,
      sideBName: state.sideBName,
      whiteUserId: state.whiteUserId,
      blackUserId: state.blackUserId,
      timeControlMs: _timeControlMs,
      incrementMs: _incrementMs,
      whiteTimeMs: _whiteTimeMs,
      blackTimeMs: _blackTimeMs,
      lastTickAtMs: _lastTickAtMs,
      fen: state.fen,
      draftBoard: state.draftBoard,
      capturedByWhite: _capturedByWhite,
      capturedByBlack: _capturedByBlack,
      materialDiff: state.materialDiff,
      moveHistory: _history,
      lastMove: _lastMove,
      outcome: BoardOutcome(
        result: res,
        reason: 'RESIGNATION',
        winnerSide: losingSide == BoardSide.white ? 'B' : 'A',
        winnerUserId: winUid,
      ),
    );
    return state;
  }

  /// Plays a smart tactical bot move for Practice mode.
  BoardMatchState? playBotMove() {
    if (state.status != 'ACTIVE') return null;
    final legalEntries = state.legalMoves.values.expand((e) => e).toList();
    if (legalEntries.isEmpty) return state;

    if (variant == BoardVariant.checkersDraft) {
      // Capture-first, advancement & King-safety scoring
      legalEntries.sort((a, b) {
        int score(BoardLegalMove m) {
          int sc = m.isCapture ? 100 : 0;
          final to = squareToRowCol(m.to)!;
          if (_turn == BoardSide.black && to.$1 == 7) sc += 60;
          if (_turn == BoardSide.white && to.$1 == 0) sc += 60;
          sc += (3.5 - (to.$2 - 3.5).abs()).round() * 3;
          return sc;
        }
        return score(b).compareTo(score(a));
      });
      final best = legalEntries.first;
      return makeMove(best.from, best.to);
    }

    // Tactical Chess evaluation (captures by MVV-LVA, checks, center control)
    const val = {'p': 10, 'n': 32, 'b': 33, 'r': 50, 'q': 90, 'k': 0};
    final rnd = Random();
    BoardLegalMove chosen = legalEntries[rnd.nextInt(legalEntries.length)];
    int bestScore = -999999;
    final pieceMap = state.buildPieceMap();

    for (final m in legalEntries) {
      int sc = rnd.nextInt(4);
      final targetPiece = pieceMap[m.to];
      final movingPiece = pieceMap[m.from] ?? 'P';
      if (targetPiece != null) {
        sc += (val[targetPiece.toLowerCase()] ?? 10) * 12 -
            (val[movingPiece.toLowerCase()] ?? 10);
      } else if (m.isEnPassant) {
        sc += 110;
      }
      if (m.promotions.isNotEmpty) sc += 800;
      if (m.isCastle) sc += 45;
      final rc = squareToRowCol(m.to)!;
      if (rc.$1 >= 3 && rc.$1 <= 4 && rc.$2 >= 2 && rc.$2 <= 5) sc += 12;
      if (sc > bestScore) {
        bestScore = sc;
        chosen = m;
      }
    }
    return makeMove(chosen.from, chosen.to, promotion: 'q');
  }

  void _applyChessMoveLocal(String fromSq, String toSq, String promo) {
    final legal = _computeChessLegalMovesFor(_turn);
    final opts = legal[fromSq] ?? const [];
    final chosen = opts.where((m) => m.to == toSq).firstOrNull;
    if (chosen == null) {
      throw StateError('Illegal chess move $fromSq -> $toSq');
    }

    final fc = squareToRowCol(fromSq)!;
    final tc = squareToRowCol(toSq)!;
    final moving = _chessGrid[fc.$1][fc.$2]!;
    final lower = moving.toLowerCase();
    String? victim = _chessGrid[tc.$1][tc.$2];

    if (chosen.isEnPassant) {
      final capRow = _turn == BoardSide.white ? tc.$1 + 1 : tc.$1 - 1;
      victim = _chessGrid[capRow][tc.$2];
      _chessGrid[capRow][tc.$2] = null;
    }

    _chessGrid[fc.$1][fc.$2] = null;
    String placed = moving;
    String? usedPromo;
    if (chosen.promotions.isNotEmpty) {
      final cleanPromo =
          ['q', 'r', 'b', 'n'].contains(promo.toLowerCase()) ? promo.toLowerCase() : 'q';
      placed = _turn == BoardSide.white ? cleanPromo.toUpperCase() : cleanPromo;
      usedPromo = cleanPromo;
    }
    _chessGrid[tc.$1][tc.$2] = placed;

    // Castling rook shift
    if (chosen.isCastle) {
      final r = fc.$1;
      if (tc.$2 == 6) {
        _chessGrid[r][5] = _chessGrid[r][7];
        _chessGrid[r][7] = null;
      } else if (tc.$2 == 2) {
        _chessGrid[r][3] = _chessGrid[r][0];
        _chessGrid[r][0] = null;
      }
    }

    // Castling rights update
    if (lower == 'k') {
      if (_turn == BoardSide.white) {
        _castling['K'] = false;
        _castling['Q'] = false;
      } else {
        _castling['k'] = false;
        _castling['q'] = false;
      }
    }
    if (fromSq == 'h1' || toSq == 'h1') _castling['K'] = false;
    if (fromSq == 'a1' || toSq == 'a1') _castling['Q'] = false;
    if (fromSq == 'h8' || toSq == 'h8') _castling['k'] = false;
    if (fromSq == 'a8' || toSq == 'a8') _castling['q'] = false;

    // En passant square
    if (lower == 'p' && (fc.$1 - tc.$1).abs() == 2) {
      final midRow = (fc.$1 + tc.$1) ~/ 2;
      _enPassant = rowColToSquare(midRow, fc.$2);
    } else {
      _enPassant = null;
    }

    if (lower == 'p' || victim != null) {
      _halfMoveClock = 0;
    } else {
      _halfMoveClock++;
    }

    if (_history.isNotEmpty) {
      if (_turn == BoardSide.white) {
        _whiteTimeMs += _incrementMs;
      } else {
        _blackTimeMs += _incrementMs;
      }
    }

    final notation = chosen.isCastle
        ? (tc.$2 == 6 ? 'O-O' : 'O-O-O')
        : '${lower == 'p' ? '' : lower.toUpperCase()}${victim != null ? 'x' : ''}$toSq${usedPromo != null ? '=${usedPromo.toUpperCase()}' : ''}';

    _lastMove = BoardLastMove(
      from: fromSq,
      to: toSq,
      notation: notation,
      promotion: usedPromo,
    );
    _history = [
      ..._history,
      BoardMoveRecord(
        ply: _history.length + 1,
        side: _turn,
        from: fromSq,
        to: toSq,
        notation: notation,
        captured: victim != null,
        isPromotion: usedPromo != null,
      ),
    ];

    if (_turn == BoardSide.black) _fullMoveNumber++;
    _turn = _turn == BoardSide.white ? BoardSide.black : BoardSide.white;
    _version++;

    final repKey = _repetitionKey();
    _positionCounts[repKey] = (_positionCounts[repKey] ?? 0) + 1;
  }

  void _applyDraftMoveLocal(String fromSq, String toSq) {
    final (legal, _) = _computeDraftLegalMoves();
    final opts = legal[fromSq] ?? const [];
    final chosen = opts.where((m) => m.to == toSq).firstOrNull;
    if (chosen == null) {
      throw StateError('Illegal Draft move $fromSq -> $toSq');
    }

    final fc = squareToRowCol(fromSq)!;
    final tc = squareToRowCol(toSq)!;
    final grid = _draftRows.map((r) => r.split('')).toList();
    String piece = grid[fc.$1][fc.$2];
    final wasKing = piece == 'W' || piece == 'B';
    grid[fc.$1][fc.$2] = '.';

    for (final cap in chosen.capturedSquares) {
      final cc = squareToRowCol(cap);
      if (cc != null) {
        final victim = grid[cc.$1][cc.$2];
        if (victim != '.') {
          if (_turn == BoardSide.white) {
            _capturedByWhite.add(victim);
          } else {
            _capturedByBlack.add(victim);
          }
        }
        grid[cc.$1][cc.$2] = '.';
      }
    }

    bool promoted = false;
    if (!wasKing) {
      if (_turn == BoardSide.white && tc.$1 == 0) {
        piece = 'W';
        promoted = true;
      } else if (_turn == BoardSide.black && tc.$1 == 7) {
        piece = 'B';
        promoted = true;
      }
    }
    grid[tc.$1][tc.$2] = piece;
    _draftRows = grid.map((r) => r.join()).toList();
    _draftReversible = (wasKing && chosen.capturedSquares.isEmpty) ? _draftReversible + 1 : 0;

    bool turnEnded = true;
    _mustContinueFrom = null;
    if (chosen.capturedSquares.isNotEmpty && !promoted) {
      _mustContinueFrom = toSq;
      final (nextJumps, _) = _computeDraftLegalMoves();
      if ((nextJumps[toSq] ?? const []).isNotEmpty) {
        turnEnded = false;
      } else {
        _mustContinueFrom = null;
      }
    }

    final sep = chosen.capturedSquares.isNotEmpty ? 'x' : '-';
    final notation = '$fromSq$sep$toSq${promoted ? '=K' : ''}';
    _lastMove = BoardLastMove(
      from: fromSq,
      to: toSq,
      notation: notation,
      captured: chosen.capturedSquares,
    );
    _history = [
      ..._history,
      BoardMoveRecord(
        ply: _history.length + 1,
        side: _turn,
        from: fromSq,
        to: toSq,
        notation: notation,
        captured: chosen.capturedSquares.isNotEmpty,
        isPromotion: promoted,
      ),
    ];

    if (turnEnded) {
      if (_history.length > 1) {
        if (_turn == BoardSide.white) {
          _whiteTimeMs += _incrementMs;
        } else {
          _blackTimeMs += _incrementMs;
        }
      }
      _turn = _turn == BoardSide.white ? BoardSide.black : BoardSide.white;
    }
    _version++;
  }

  BoardMatchState _rebuildState() {
    if (variant == BoardVariant.chess) {
      final fen = _exportChessFen();
      final inCheck = _isKingAttacked(_turn);
      final kingSq = _findKingSquare(_turn);
      final legal = _computeChessLegalMovesFor(_turn);
      final hasMoves = legal.isNotEmpty;

      BoardOutcome? outcome;
      if (!hasMoves) {
        if (inCheck) {
          final winnerWhite = _turn == BoardSide.black;
          outcome = BoardOutcome(
            result: winnerWhite ? 'WHITE_WIN' : 'BLACK_WIN',
            reason: 'CHECKMATE',
            winnerSide: winnerWhite ? 'A' : 'B',
            winnerUserId: winnerWhite ? state.whiteUserId : state.blackUserId,
          );
        } else {
          outcome = const BoardOutcome(result: 'DRAW', reason: 'STALEMATE');
        }
      } else if ((_positionCounts[_repetitionKey()] ?? 0) >= 3) {
        outcome = const BoardOutcome(result: 'DRAW', reason: 'THREEFOLD_REPETITION');
      } else if (_halfMoveClock >= 100) {
        outcome = const BoardOutcome(result: 'DRAW', reason: 'FIFTY_MOVE_RULE');
      } else if (_isChessInsufficientMaterial()) {
        outcome = const BoardOutcome(result: 'DRAW', reason: 'INSUFFICIENT_MATERIAL');
      }

      // Compute captures & material difference
      const startCounts = {'q': 1, 'r': 2, 'b': 2, 'n': 2, 'p': 8};
      const vals = {'p': 1, 'n': 3, 'b': 3, 'r': 5, 'q': 9, 'k': 0};
      final onW = <String, int>{};
      final onB = <String, int>{};
      int wPts = 0, bPts = 0;
      for (int r = 0; r < 8; r++) {
        for (int c = 0; c < 8; c++) {
          final p = _chessGrid[r][c];
          if (p == null) continue;
          final sym = p.toLowerCase();
          if (p == p.toUpperCase()) {
            onW[sym] = (onW[sym] ?? 0) + 1;
            wPts += vals[sym] ?? 0;
          } else {
            onB[sym] = (onB[sym] ?? 0) + 1;
            bPts += vals[sym] ?? 0;
          }
        }
      }
      final capW = <String>[];
      final capB = <String>[];
      for (final e in startCounts.entries) {
        for (int i = 0; i < max(0, e.value - (onB[e.key] ?? 0)); i++) {
          capW.add(e.key);
        }
        for (int i = 0; i < max(0, e.value - (onW[e.key] ?? 0)); i++) {
          capB.add(e.key);
        }
      }

      return BoardMatchState(
        matchId: state.matchId,
        variant: BoardVariant.chess,
        rulePreset: 'FIDE_BLITZ',
        status: outcome != null ? 'FINISHED' : 'ACTIVE',
        version: _version,
        turn: _turn,
        sideAUserId: state.sideAUserId,
        sideBUserId: state.sideBUserId,
        sideAName: state.sideAName,
        sideBName: state.sideBName,
        whiteUserId: state.whiteUserId,
        blackUserId: state.blackUserId,
        timeControlMs: _timeControlMs,
        incrementMs: _incrementMs,
        whiteTimeMs: _whiteTimeMs,
        blackTimeMs: _blackTimeMs,
        lastTickAtMs: _lastTickAtMs,
        fen: fen,
        inCheck: inCheck,
        kingInCheckSquare: inCheck ? kingSq : null,
        legalMoves: outcome != null ? const {} : legal,
        capturedByWhite: capW,
        capturedByBlack: capB,
        materialDiff: wPts - bPts,
        moveHistory: _history,
        lastMove: _lastMove,
        outcome: outcome,
      );
    }

    // Checkers / Draft state rebuild
    final (legal, mustCap) = _computeDraftLegalMoves();
    int wCnt = 0, bCnt = 0, wPts = 0, bPts = 0;
    for (final row in _draftRows) {
      for (int i = 0; i < 8; i++) {
        final ch = row[i];
        if (ch == 'w') {
          wCnt++;
          wPts += 1;
        } else if (ch == 'W') {
          wCnt++;
          wPts += 3;
        } else if (ch == 'b') {
          bCnt++;
          bPts += 1;
        } else if (ch == 'B') {
          bCnt++;
          bPts += 3;
        }
      }
    }

    BoardOutcome? outcome;
    if (wCnt == 0) {
      outcome = BoardOutcome(
        result: 'BLACK_WIN',
        reason: 'ALL_CAPTURED',
        winnerSide: 'B',
        winnerUserId: state.blackUserId,
      );
    } else if (bCnt == 0) {
      outcome = BoardOutcome(
        result: 'WHITE_WIN',
        reason: 'ALL_CAPTURED',
        winnerSide: 'A',
        winnerUserId: state.whiteUserId,
      );
    } else if (legal.isEmpty) {
      final winnerWhite = _turn == BoardSide.black;
      outcome = BoardOutcome(
        result: winnerWhite ? 'WHITE_WIN' : 'BLACK_WIN',
        reason: 'NO_LEGAL_MOVES',
        winnerSide: winnerWhite ? 'A' : 'B',
        winnerUserId: winnerWhite ? state.whiteUserId : state.blackUserId,
      );
    } else if (_draftReversible >= 40) {
      outcome = const BoardOutcome(result: 'DRAW', reason: 'FORTY_MOVE_RULE');
    }

    return BoardMatchState(
      matchId: state.matchId,
      variant: BoardVariant.checkersDraft,
      rulePreset: 'FLYING_KING_DRAFT_8X8',
      status: outcome != null ? 'FINISHED' : 'ACTIVE',
      version: _version,
      turn: _turn,
      sideAUserId: state.sideAUserId,
      sideBUserId: state.sideBUserId,
      sideAName: state.sideAName,
      sideBName: state.sideBName,
      whiteUserId: state.whiteUserId,
      blackUserId: state.blackUserId,
      timeControlMs: _timeControlMs,
      incrementMs: _incrementMs,
      whiteTimeMs: _whiteTimeMs,
      blackTimeMs: _blackTimeMs,
      lastTickAtMs: _lastTickAtMs,
      draftBoard: List.unmodifiable(_draftRows),
      mustContinueFrom: _mustContinueFrom,
      legalMoves: outcome != null ? const {} : legal,
      mustCapture: outcome == null && mustCap,
      capturedByWhite: List.unmodifiable(_capturedByWhite),
      capturedByBlack: List.unmodifiable(_capturedByBlack),
      materialDiff: wPts - bPts,
      moveHistory: _history,
      lastMove: _lastMove,
      outcome: outcome,
    );
  }

  // ── Chess Helpers ────────────────────────────────────────────────────────
  bool _isWhiteChar(String p) => p == p.toUpperCase();

  bool _isSideChar(String p, BoardSide side) =>
      side == BoardSide.white ? _isWhiteChar(p) : !_isWhiteChar(p);

  String? _findKingSquare(BoardSide side) {
    final target = side == BoardSide.white ? 'K' : 'k';
    for (int r = 0; r < 8; r++) {
      for (int c = 0; c < 8; c++) {
        if (_chessGrid[r][c] == target) return rowColToSquare(r, c);
      }
    }
    return null;
  }

  bool _isSquareAttackedBy(int tr, int tc, BoardSide attacker) {
    // Pawns
    final pawnRow = attacker == BoardSide.white ? tr + 1 : tr - 1;
    final pawnChar = attacker == BoardSide.white ? 'P' : 'p';
    if (pawnRow >= 0 && pawnRow < 8) {
      if (tc - 1 >= 0 && _chessGrid[pawnRow][tc - 1] == pawnChar) return true;
      if (tc + 1 < 8 && _chessGrid[pawnRow][tc + 1] == pawnChar) return true;
    }
    // Knights
    const knightDeltas = [
      (-2, -1), (-2, 1), (-1, -2), (-1, 2),
      (1, -2), (1, 2), (2, -1), (2, 1),
    ];
    final knightChar = attacker == BoardSide.white ? 'N' : 'n';
    for (final (dr, dc) in knightDeltas) {
      final nr = tr + dr, nc = tc + dc;
      if (nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && _chessGrid[nr][nc] == knightChar) {
        return true;
      }
    }
    // Kings
    final kingChar = attacker == BoardSide.white ? 'K' : 'k';
    for (int dr = -1; dr <= 1; dr++) {
      for (int dc = -1; dc <= 1; dc++) {
        if (dr == 0 && dc == 0) continue;
        final kr = tr + dr, kc = tc + dc;
        if (kr >= 0 && kr < 8 && kc >= 0 && kc < 8 && _chessGrid[kr][kc] == kingChar) {
          return true;
        }
      }
    }
    // Diagonals (Bishop / Queen)
    for (final (dr, dc) in const [(-1, -1), (-1, 1), (1, -1), (1, 1)]) {
      int r = tr + dr, c = tc + dc;
      while (r >= 0 && r < 8 && c >= 0 && c < 8) {
        final cell = _chessGrid[r][c];
        if (cell != null) {
          final low = cell.toLowerCase();
          if (_isSideChar(cell, attacker) && (low == 'b' || low == 'q')) return true;
          break;
        }
        r += dr;
        c += dc;
      }
    }
    // Orthogonals (Rook / Queen)
    for (final (dr, dc) in const [(-1, 0), (1, 0), (0, -1), (0, 1)]) {
      int r = tr + dr, c = tc + dc;
      while (r >= 0 && r < 8 && c >= 0 && c < 8) {
        final cell = _chessGrid[r][c];
        if (cell != null) {
          final low = cell.toLowerCase();
          if (_isSideChar(cell, attacker) && (low == 'r' || low == 'q')) return true;
          break;
        }
        r += dr;
        c += dc;
      }
    }
    return false;
  }

  bool _isKingAttacked(BoardSide side) {
    final kSq = _findKingSquare(side);
    if (kSq == null) return false;
    final rc = squareToRowCol(kSq)!;
    return _isSquareAttackedBy(
      rc.$1,
      rc.$2,
      side == BoardSide.white ? BoardSide.black : BoardSide.white,
    );
  }

  bool _isChessInsufficientMaterial() {
    final pieces = <(String sym, int r, int c)>[];
    for (int r = 0; r < 8; r++) {
      for (int c = 0; c < 8; c++) {
        final p = _chessGrid[r][c];
        if (p != null && p.toLowerCase() != 'k') {
          pieces.add((p.toLowerCase(), r, c));
        }
      }
    }
    if (pieces.isEmpty) return true;
    if (pieces.length == 1 && (pieces[0].$1 == 'b' || pieces[0].$1 == 'n')) {
      return true;
    }
    if (pieces.length == 2 && pieces[0].$1 == 'b' && pieces[1].$1 == 'b') {
      final sameColor =
          isDarkBoardSquare(pieces[0].$2, pieces[0].$3) ==
          isDarkBoardSquare(pieces[1].$2, pieces[1].$3);
      return sameColor;
    }
    return false;
  }

  Map<String, List<BoardLegalMove>> _computeChessLegalMovesFor(BoardSide side) {
    final out = <String, List<BoardLegalMove>>{};
    final enemy = side == BoardSide.white ? BoardSide.black : BoardSide.white;

    void tryAdd(int fr, int fc, int tr, int tc, {bool ep = false, bool castle = false}) {
      final moving = _chessGrid[fr][fc]!;
      final savedDest = _chessGrid[tr][tc];
      String? savedEp;
      if (ep) {
        final capR = side == BoardSide.white ? tr + 1 : tr - 1;
        savedEp = _chessGrid[capR][tc];
        _chessGrid[capR][tc] = null;
      }
      _chessGrid[fr][fc] = null;
      _chessGrid[tr][tc] = moving;
      final legal = !_isKingAttacked(side);
      _chessGrid[fr][fc] = moving;
      _chessGrid[tr][tc] = savedDest;
      if (ep) {
        final capR = side == BoardSide.white ? tr + 1 : tr - 1;
        _chessGrid[capR][tc] = savedEp;
      }
      if (!legal) return;

      final fromSq = rowColToSquare(fr, fc);
      final toSq = rowColToSquare(tr, tc);
      final isPromo = moving.toLowerCase() == 'p' && (tr == 0 || tr == 7);
      out.putIfAbsent(fromSq, () => []).add(
            BoardLegalMove(
              from: fromSq,
              to: toSq,
              isCapture: savedDest != null || ep,
              isCastle: castle,
              isEnPassant: ep,
              promotions: isPromo ? const ['q', 'r', 'b', 'n'] : const [],
            ),
          );
    }

    for (int r = 0; r < 8; r++) {
      for (int c = 0; c < 8; c++) {
        final p = _chessGrid[r][c];
        if (p == null || !_isSideChar(p, side)) continue;
        final low = p.toLowerCase();

        if (low == 'p') {
          final dir = side == BoardSide.white ? -1 : 1;
          final startRow = side == BoardSide.white ? 6 : 1;
          if (r + dir >= 0 && r + dir < 8 && _chessGrid[r + dir][c] == null) {
            tryAdd(r, c, r + dir, c);
            if (r == startRow && _chessGrid[r + dir * 2][c] == null) {
              tryAdd(r, c, r + dir * 2, c);
            }
          }
          for (final dc in const [-1, 1]) {
            final nr = r + dir, nc = c + dc;
            if (nr < 0 || nr > 7 || nc < 0 || nc > 7) continue;
            final target = _chessGrid[nr][nc];
            if (target != null && _isSideChar(target, enemy)) {
              tryAdd(r, c, nr, nc);
            } else if (_enPassant == rowColToSquare(nr, nc)) {
              tryAdd(r, c, nr, nc, ep: true);
            }
          }
        } else if (low == 'n') {
          for (final (dr, dc) in const [
            (-2, -1), (-2, 1), (-1, -2), (-1, 2),
            (1, -2), (1, 2), (2, -1), (2, 1),
          ]) {
            final nr = r + dr, nc = c + dc;
            if (nr < 0 || nr > 7 || nc < 0 || nc > 7) continue;
            final t = _chessGrid[nr][nc];
            if (t == null || _isSideChar(t, enemy)) tryAdd(r, c, nr, nc);
          }
        } else if (low == 'b' || low == 'r' || low == 'q') {
          final dirs = <(int, int)>[
            if (low == 'b' || low == 'q') ...const [(-1, -1), (-1, 1), (1, -1), (1, 1)],
            if (low == 'r' || low == 'q') ...const [(-1, 0), (1, 0), (0, -1), (0, 1)],
          ];
          for (final (dr, dc) in dirs) {
            int nr = r + dr, nc = c + dc;
            while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
              final t = _chessGrid[nr][nc];
              if (t == null) {
                tryAdd(r, c, nr, nc);
              } else {
                if (_isSideChar(t, enemy)) tryAdd(r, c, nr, nc);
                break;
              }
              nr += dr;
              nc += dc;
            }
          }
        } else if (low == 'k') {
          for (int dr = -1; dr <= 1; dr++) {
            for (int dc = -1; dc <= 1; dc++) {
              if (dr == 0 && dc == 0) continue;
              final nr = r + dr, nc = c + dc;
              if (nr < 0 || nr > 7 || nc < 0 || nc > 7) continue;
              final t = _chessGrid[nr][nc];
              if (t == null || _isSideChar(t, enemy)) tryAdd(r, c, nr, nc);
            }
          }
          // Castling
          final backRow = side == BoardSide.white ? 7 : 0;
          if (r == backRow && c == 4 && !_isSquareAttackedBy(backRow, 4, enemy)) {
            final kRight = side == BoardSide.white ? _castling['K'] == true : _castling['k'] == true;
            final qRight = side == BoardSide.white ? _castling['Q'] == true : _castling['q'] == true;
            if (kRight &&
                _chessGrid[backRow][5] == null &&
                _chessGrid[backRow][6] == null &&
                !_isSquareAttackedBy(backRow, 5, enemy) &&
                !_isSquareAttackedBy(backRow, 6, enemy)) {
              tryAdd(backRow, 4, backRow, 6, castle: true);
            }
            if (qRight &&
                _chessGrid[backRow][3] == null &&
                _chessGrid[backRow][2] == null &&
                _chessGrid[backRow][1] == null &&
                !_isSquareAttackedBy(backRow, 3, enemy) &&
                !_isSquareAttackedBy(backRow, 2, enemy)) {
              tryAdd(backRow, 4, backRow, 2, castle: true);
            }
          }
        }
      }
    }
    return out;
  }

  // ── Kenyan Draft / Checkers Helpers ──────────────────────────────────────
  (Map<String, List<BoardLegalMove>>, bool) _computeDraftLegalMoves() {
    final capMap = <String, List<BoardLegalMove>>{};
    final quietMap = <String, List<BoardLegalMove>>{};
    bool hasCapture = false;
    final enemy = _turn == BoardSide.white ? BoardSide.black : BoardSide.white;

    bool isOwner(String ch, BoardSide s) =>
        s == BoardSide.white ? (ch == 'w' || ch == 'W') : (ch == 'b' || ch == 'B');

    void inspectSq(int r, int c) {
      final ch = _draftRows[r][c];
      if (!isOwner(ch, _turn)) return;
      final king = ch == 'W' || ch == 'B';
      final sq = rowColToSquare(r, c);
      final caps = <BoardLegalMove>[];

      for (final (dr, dc) in const [(-1, -1), (-1, 1), (1, -1), (1, 1)]) {
        if (!king) {
          final er = r + dr, ec = c + dc;
          final lr = r + dr * 2, lc = c + dc * 2;
          if (lr >= 0 && lr < 8 && lc >= 0 && lc < 8) {
            if (isOwner(_draftRows[er][ec], enemy) && _draftRows[lr][lc] == '.') {
              hasCapture = true;
              caps.add(BoardLegalMove(
                from: sq,
                to: rowColToSquare(lr, lc),
                capturedSquares: [rowColToSquare(er, ec)],
                isCapture: true,
              ));
            }
          }
        } else {
          int sr = r + dr, sc = c + dc;
          String? jumped;
          while (sr >= 0 && sr < 8 && sc >= 0 && sc < 8) {
            final cell = _draftRows[sr][sc];
            if (cell == '.') {
              if (jumped != null) {
                hasCapture = true;
                caps.add(BoardLegalMove(
                  from: sq,
                  to: rowColToSquare(sr, sc),
                  capturedSquares: [jumped],
                  isCapture: true,
                ));
              }
              sr += dr;
              sc += dc;
              continue;
            }
            if (jumped != null || isOwner(cell, _turn)) break;
            jumped = rowColToSquare(sr, sc);
            sr += dr;
            sc += dc;
          }
        }
      }
      if (caps.isNotEmpty) capMap[sq] = caps;

      if (_mustContinueFrom != null) return;
      final quiets = <BoardLegalMove>[];
      final dirs = king
          ? const [(-1, -1), (-1, 1), (1, -1), (1, 1)]
          : (_turn == BoardSide.white ? const [(-1, -1), (-1, 1)] : const [(1, -1), (1, 1)]);
      for (final (dr, dc) in dirs) {
        int sr = r + dr, sc = c + dc;
        while (sr >= 0 && sr < 8 && sc >= 0 && sc < 8) {
          if (_draftRows[sr][sc] != '.') break;
          quiets.add(BoardLegalMove(from: sq, to: rowColToSquare(sr, sc)));
          if (!king) break;
          sr += dr;
          sc += dc;
        }
      }
      if (quiets.isNotEmpty) quietMap[sq] = quiets;
    }

    if (_mustContinueFrom != null) {
      final rc = squareToRowCol(_mustContinueFrom!);
      if (rc != null) inspectSq(rc.$1, rc.$2);
      return (capMap, true);
    }

    for (int r = 0; r < 8; r++) {
      for (int c = 0; c < 8; c++) {
        inspectSq(r, c);
      }
    }
    return hasCapture ? (capMap, true) : (quietMap, false);
  }
}

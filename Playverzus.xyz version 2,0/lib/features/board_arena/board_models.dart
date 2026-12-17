import 'package:flutter/foundation.dart';

enum BoardVariant { chess, checkersDraft }

enum BoardSide { white, black }

@immutable
class BoardLegalMove {
  final String from;
  final String to;
  final List<String> capturedSquares;
  final List<String> promotions;
  final bool isCapture;
  final bool isCastle;
  final bool isEnPassant;

  const BoardLegalMove({
    required this.from,
    required this.to,
    this.capturedSquares = const [],
    this.promotions = const [],
    this.isCapture = false,
    this.isCastle = false,
    this.isEnPassant = false,
  });

  factory BoardLegalMove.fromJson(Map<String, dynamic> json) {
    return BoardLegalMove(
      from: (json['from'] ?? '').toString(),
      to: (json['to'] ?? '').toString(),
      capturedSquares: (json['capturedSquares'] as List<dynamic>?)
              ?.map((e) => e.toString())
              .toList() ??
          const [],
      promotions: (json['promotions'] as List<dynamic>?)
              ?.map((e) => e.toString())
              .toList() ??
          const [],
      isCapture: json['isCapture'] == true,
      isCastle: json['isCastle'] == true,
      isEnPassant: json['isEnPassant'] == true,
    );
  }
}

@immutable
class BoardMoveRecord {
  final int ply;
  final BoardSide side;
  final String from;
  final String to;
  final String notation;
  final bool captured;
  final bool isCheck;
  final bool isPromotion;

  const BoardMoveRecord({
    required this.ply,
    required this.side,
    required this.from,
    required this.to,
    required this.notation,
    this.captured = false,
    this.isCheck = false,
    this.isPromotion = false,
  });

  factory BoardMoveRecord.fromJson(Map<String, dynamic> json) {
    return BoardMoveRecord(
      ply: (json['ply'] as num?)?.toInt() ?? 0,
      side: json['side'] == 'b' ? BoardSide.black : BoardSide.white,
      from: (json['from'] ?? '').toString(),
      to: (json['to'] ?? '').toString(),
      notation: (json['notation'] ?? '').toString(),
      captured: json['captured'] == true,
      isCheck: json['isCheck'] == true,
      isPromotion: json['isPromotion'] == true,
    );
  }
}

@immutable
class BoardLastMove {
  final String from;
  final String to;
  final String notation;
  final String? promotion;
  final List<String> captured;

  const BoardLastMove({
    required this.from,
    required this.to,
    required this.notation,
    this.promotion,
    this.captured = const [],
  });

  factory BoardLastMove.fromJson(Map<String, dynamic> json) {
    return BoardLastMove(
      from: (json['from'] ?? '').toString(),
      to: (json['to'] ?? '').toString(),
      notation: (json['notation'] ?? '').toString(),
      promotion: json['promotion']?.toString(),
      captured: (json['captured'] as List<dynamic>?)
              ?.map((e) => e.toString())
              .toList() ??
          const [],
    );
  }
}

@immutable
class BoardOutcome {
  final String result; // WHITE_WIN | BLACK_WIN | DRAW
  final String reason;
  final String? winnerSide;
  final String? winnerUserId;

  const BoardOutcome({
    required this.result,
    required this.reason,
    this.winnerSide,
    this.winnerUserId,
  });

  factory BoardOutcome.fromJson(Map<String, dynamic> json) {
    return BoardOutcome(
      result: (json['result'] ?? 'DRAW').toString(),
      reason: (json['reason'] ?? '').toString(),
      winnerSide: json['winnerSide']?.toString(),
      winnerUserId: json['winnerUserId']?.toString(),
    );
  }
}

@immutable
class BoardMatchState {
  final String matchId;
  final BoardVariant variant;
  final String rulePreset;
  final String status; // WAITING | ACTIVE | FINISHED
  final int version;
  final BoardSide turn;
  final String sideAUserId;
  final String sideBUserId;
  final String sideAName;
  final String sideBName;
  final String whiteUserId;
  final String blackUserId;
  final int timeControlMs;
  final int incrementMs;
  final int whiteTimeMs;
  final int blackTimeMs;
  final int lastTickAtMs;
  final String? fen;
  final List<String>? draftBoard;
  final String? mustContinueFrom;
  final bool inCheck;
  final String? kingInCheckSquare;
  final Map<String, List<BoardLegalMove>> legalMoves;
  final bool mustCapture;
  final BoardLastMove? lastMove;
  final List<String> capturedByWhite;
  final List<String> capturedByBlack;
  final int materialDiff;
  final List<BoardMoveRecord> moveHistory;
  final BoardSide? drawOfferBy;
  final BoardOutcome? outcome;

  const BoardMatchState({
    required this.matchId,
    required this.variant,
    this.rulePreset = 'FIDE_BLITZ',
    required this.status,
    required this.version,
    required this.turn,
    required this.sideAUserId,
    required this.sideBUserId,
    required this.sideAName,
    required this.sideBName,
    required this.whiteUserId,
    required this.blackUserId,
    required this.timeControlMs,
    required this.incrementMs,
    required this.whiteTimeMs,
    required this.blackTimeMs,
    required this.lastTickAtMs,
    this.fen,
    this.draftBoard,
    this.mustContinueFrom,
    this.inCheck = false,
    this.kingInCheckSquare,
    this.legalMoves = const {},
    this.mustCapture = false,
    this.lastMove,
    this.capturedByWhite = const [],
    this.capturedByBlack = const [],
    this.materialDiff = 0,
    this.moveHistory = const [],
    this.drawOfferBy,
    this.outcome,
  });

  String get whiteDisplayName =>
      whiteUserId == sideAUserId ? sideAName : sideBName;
  String get blackDisplayName =>
      blackUserId == sideAUserId ? sideAName : sideBName;

  /// Parses active pieces into `{square: pieceCode}` (`K,Q,R,B,N,P` White, `k,q,r,b,n,p` Black, or Draft `w,W,b,B`).
  Map<String, String> buildPieceMap() {
    final map = <String, String>{};
    if (variant == BoardVariant.chess) {
      final boardPart = (fen ?? 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR')
          .split(' ')
          .first;
      final ranks = boardPart.split('/');
      for (int r = 0; r < 8 && r < ranks.length; r++) {
        int col = 0;
        for (int i = 0; i < ranks[r].length && col < 8; i++) {
          final ch = ranks[r][i];
          final empty = int.tryParse(ch);
          if (empty != null) {
            col += empty;
          } else {
            map[rowColToSquare(r, col)] = ch;
            col++;
          }
        }
      }
      return map;
    }

    final rows = draftBoard ?? const [];
    for (int r = 0; r < 8 && r < rows.length; r++) {
      for (int c = 0; c < 8 && c < rows[r].length; c++) {
        final ch = rows[r][c];
        if (ch != '.') {
          map[rowColToSquare(r, c)] = ch;
        }
      }
    }
    return map;
  }

  factory BoardMatchState.fromJson(Map<String, dynamic> json) {
    final rawLegal = json['legalMoves'] as Map<String, dynamic>? ?? const {};
    final parsedLegal = <String, List<BoardLegalMove>>{};
    for (final entry in rawLegal.entries) {
      final list = entry.value as List<dynamic>? ?? const [];
      parsedLegal[entry.key] = list
          .whereType<Map>()
          .map((m) => BoardLegalMove.fromJson(Map<String, dynamic>.from(m)))
          .toList();
    }

    return BoardMatchState(
      matchId: (json['matchId'] ?? '').toString(),
      variant: json['variant'] == 'CHECKERS_DRAFT'
          ? BoardVariant.checkersDraft
          : BoardVariant.chess,
      rulePreset: (json['rulePreset'] ?? 'FIDE_BLITZ').toString(),
      status: (json['status'] ?? 'WAITING').toString(),
      version: (json['version'] as num?)?.toInt() ?? 1,
      turn: json['turn'] == 'b' ? BoardSide.black : BoardSide.white,
      sideAUserId: (json['sideAUserId'] ?? '').toString(),
      sideBUserId: (json['sideBUserId'] ?? '').toString(),
      sideAName: (json['sideAName'] ?? 'White').toString(),
      sideBName: (json['sideBName'] ?? 'Black').toString(),
      whiteUserId: (json['whiteUserId'] ?? '').toString(),
      blackUserId: (json['blackUserId'] ?? '').toString(),
      timeControlMs: (json['timeControlMs'] as num?)?.toInt() ?? 180000,
      incrementMs: (json['incrementMs'] as num?)?.toInt() ?? 2000,
      whiteTimeMs: (json['whiteTimeMs'] as num?)?.toInt() ?? 180000,
      blackTimeMs: (json['blackTimeMs'] as num?)?.toInt() ?? 180000,
      lastTickAtMs: (json['lastTickAtMs'] as num?)?.toInt() ??
          DateTime.now().millisecondsSinceEpoch,
      fen: json['fen']?.toString(),
      draftBoard: (json['board'] as List<dynamic>?)
          ?.map((e) => e.toString())
          .toList(),
      mustContinueFrom: json['mustContinueFrom']?.toString(),
      inCheck: json['inCheck'] == true,
      kingInCheckSquare: json['kingInCheckSquare']?.toString(),
      legalMoves: parsedLegal,
      mustCapture: json['mustCapture'] == true,
      lastMove: json['lastMove'] is Map
          ? BoardLastMove.fromJson(
              Map<String, dynamic>.from(json['lastMove'] as Map))
          : null,
      capturedByWhite: (json['capturedByWhite'] as List<dynamic>?)
              ?.map((e) => e.toString())
              .toList() ??
          const [],
      capturedByBlack: (json['capturedByBlack'] as List<dynamic>?)
              ?.map((e) => e.toString())
              .toList() ??
          const [],
      materialDiff: (json['materialDiff'] as num?)?.toInt() ?? 0,
      moveHistory: (json['moveHistory'] as List<dynamic>?)
              ?.whereType<Map>()
              .map(
                  (m) => BoardMoveRecord.fromJson(Map<String, dynamic>.from(m)))
              .toList() ??
          const [],
      drawOfferBy: json['drawOfferBy'] == 'w'
          ? BoardSide.white
          : json['drawOfferBy'] == 'b'
              ? BoardSide.black
              : null,
      outcome: json['outcome'] is Map
          ? BoardOutcome.fromJson(
              Map<String, dynamic>.from(json['outcome'] as Map))
          : null,
    );
  }
}

const String _files = 'abcdefgh';

String rowColToSquare(int row, int col) {
  final f = _files[col.clamp(0, 7)];
  final r = 8 - row.clamp(0, 7);
  return '$f$r';
}

(int row, int col)? squareToRowCol(String sq) {
  final s = sq.trim().toLowerCase();
  if (s.length != 2) return null;
  final col = _files.indexOf(s[0]);
  final rank = int.tryParse(s[1]);
  if (col < 0 || col > 7 || rank == null || rank < 1 || rank > 8) return null;
  return (8 - rank, col);
}

bool isDarkBoardSquare(int row, int col) => (row + col) % 2 == 1;

bool isWhitePieceCode(String code) {
  if (code == 'w' || code == 'W') return true;
  if (code == 'b' || code == 'B') return false;
  return code == code.toUpperCase();
}

import 'dart:async';
import 'dart:math' as math;
import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import '../../design_system/tokens/hig_tokens.dart';
import '../../design_system/widgets/hig_primitives.dart';
import 'board_audio.dart';
import 'board_models.dart';
import 'board_pieces_painter.dart';
import 'board_sync_client.dart';
import 'local_board_engine.dart';

/// Shared Playverzus Interactive Board Arena supporting both:
/// - **Playverzus Blitz Chess** (FIDE rules, Chess.com-grade drag/tap/premove/promotion UX)
/// - **Playverzus Kenyan Draft / Checkers** (8x8 Flying Kings, mandatory & chain captures)
///
/// Can run either in:
/// 1) Authoritative Online Duel Mode (`matchId` backed by `/api/board-games/:id` + Socket.IO)
/// 2) Instant Practice Sparring Mode (`practiceMode: true` backed by local rules + Bot)
class PlayverzusBoardArena extends StatefulWidget {
  final String? matchId;
  final BoardVariant variant;
  final String currentUserId;
  final String currentUsername;
  final bool practiceMode;
  final void Function(BoardMatchState state)? onMatchFinished;
  final VoidCallback? onChallengePressed;

  const PlayverzusBoardArena({
    super.key,
    this.matchId,
    required this.variant,
    required this.currentUserId,
    this.currentUsername = 'You',
    this.practiceMode = false,
    this.onMatchFinished,
    this.onChallengePressed,
  });

  @override
  State<PlayverzusBoardArena> createState() => _PlayverzusBoardArenaState();
}

class _PlayverzusBoardArenaState extends State<PlayverzusBoardArena> {
  BoardSyncClient? _syncClient;
  LocalBoardArenaSession? _localSession;
  BoardMatchState? _state;

  Timer? _clockTimer;
  Timer? _botTimer;
  final ScrollController _moveScrollCtrl = ScrollController();

  bool _loading = true;
  String? _error;
  bool _submitting = false;
  bool _muted = BoardAudio.muted;
  bool _flippedManually = false;
  bool _confirmResign = false;
  bool _notifiedFinished = false;

  // Selection, Premove & Pointer Drag state
  String? _selectedSquare;
  String? _premoveFrom;
  String? _premoveTo;
  ({String from, String to})? _pendingPromotion;

  String? _dragFromSquare;
  String? _dragPieceCode;
  Offset? _dragPointerLocal;
  String? _dragHoverSquare;
  Offset? _pointerDownPos;
  bool _isDragging = false;
  String? _lastAnimatedKey;
  bool _claimTimeoutFired = false;

  @override
  void initState() {
    super.initState();
    _initArena();
  }

  @override
  void didUpdateWidget(covariant PlayverzusBoardArena oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.matchId != widget.matchId ||
        oldWidget.variant != widget.variant ||
        oldWidget.practiceMode != widget.practiceMode) {
      _disposeTransports();
      _initArena();
    }
  }

  void _initArena() {
    _selectedSquare = null;
    _premoveFrom = null;
    _premoveTo = null;
    _pendingPromotion = null;
    _notifiedFinished = false;
    _claimTimeoutFired = false;
    _error = null;

    if (widget.practiceMode || widget.matchId == null || widget.matchId!.isEmpty) {
      _localSession = LocalBoardArenaSession(
        variant: widget.variant,
        playerName: widget.currentUsername.isNotEmpty ? widget.currentUsername : 'You',
        botName: widget.variant == BoardVariant.chess
            ? 'Playverzus Blitz Bot'
            : 'Nairobi Draft Bot',
      );
      _state = _localSession!.state;
      _loading = false;
    } else {
      _loading = true;
      final variantParam = widget.variant == BoardVariant.checkersDraft
          ? 'CHECKERS_DRAFT'
          : 'CHESS';
      _syncClient = BoardSyncClient(
        matchId: widget.matchId!,
        variantParam: variantParam,
        onState: _handleIncomingState,
      );
      _syncClient!.fetchInitial().catchError((e) {
        if (!mounted) return _fallbackWaitingState();
        setState(() {
          _loading = false;
          _error = e.toString();
        });
        return _fallbackWaitingState();
      });
      _syncClient!.startListening();
    }

    _clockTimer = Timer.periodic(const Duration(milliseconds: 200), (_) {
      if (!mounted || _state == null) return;
      final s = _state!;
      if (s.status != 'ACTIVE' || s.moveHistory.isEmpty) return;
      setState(() {});
      final rem = _displayRemainingMs(s, s.turn);
      if (rem <= 0) {
        if (widget.practiceMode && _localSession != null) {
          _finishPracticeOnTimeout(s.turn);
        } else if (!_claimTimeoutFired && _syncClient != null) {
          _claimTimeoutFired = true;
          _syncClient!.claimTimeout().catchError((_) => s);
        }
      }
    });
  }

  BoardMatchState _fallbackWaitingState() {
    return BoardMatchState(
      matchId: widget.matchId ?? '',
      variant: widget.variant,
      status: 'WAITING',
      version: 0,
      turn: BoardSide.white,
      sideAUserId: widget.currentUserId,
      sideBUserId: '',
      sideAName: widget.currentUsername,
      sideBName: 'Waiting...',
      whiteUserId: widget.currentUserId,
      blackUserId: '',
      timeControlMs: 180000,
      incrementMs: 2000,
      whiteTimeMs: 180000,
      blackTimeMs: 180000,
      lastTickAtMs: DateTime.now().millisecondsSinceEpoch,
    );
  }

  void _finishPracticeOnTimeout(BoardSide flagged) {
    final s = _localSession!.state;
    final winSide = flagged == BoardSide.white ? 'B' : 'A';
    final winId = flagged == BoardSide.white ? s.blackUserId : s.whiteUserId;
    final next = BoardMatchState(
      matchId: s.matchId,
      variant: s.variant,
      rulePreset: s.rulePreset,
      status: 'FINISHED',
      version: s.version + 1,
      turn: s.turn,
      sideAUserId: s.sideAUserId,
      sideBUserId: s.sideBUserId,
      sideAName: s.sideAName,
      sideBName: s.sideBName,
      whiteUserId: s.whiteUserId,
      blackUserId: s.blackUserId,
      timeControlMs: s.timeControlMs,
      incrementMs: s.incrementMs,
      whiteTimeMs: flagged == BoardSide.white ? 0 : s.whiteTimeMs,
      blackTimeMs: flagged == BoardSide.black ? 0 : s.blackTimeMs,
      lastTickAtMs: DateTime.now().millisecondsSinceEpoch,
      fen: s.fen,
      draftBoard: s.draftBoard,
      capturedByWhite: s.capturedByWhite,
      capturedByBlack: s.capturedByBlack,
      materialDiff: s.materialDiff,
      moveHistory: s.moveHistory,
      lastMove: s.lastMove,
      outcome: BoardOutcome(
        result: flagged == BoardSide.white ? 'BLACK_WIN' : 'WHITE_WIN',
        reason: 'TIMEOUT',
        winnerSide: winSide,
        winnerUserId: winId,
      ),
    );
    _localSession!.state = next;
    _handleIncomingState(next);
  }

  void _handleIncomingState(BoardMatchState next) {
    if (!mounted) return;
    final prev = _state;
    final plyIncreased = next.moveHistory.length > (prev?.moveHistory.length ?? 0);

    setState(() {
      _loading = false;
      _error = null;
      _state = next;
      _claimTimeoutFired = false;
      // In Checkers/Draft chain jumps, auto-select the continuing piece
      if (next.mustContinueFrom != null) {
        _selectedSquare = next.mustContinueFrom;
      } else if (plyIncreased) {
        _selectedSquare = null;
      }
      if (next.moveHistory.isNotEmpty) {
        _lastAnimatedKey = '${next.version}:${next.lastMove?.from}->${next.lastMove?.to}';
      }
    });

    if (plyIncreased) {
      final last = next.moveHistory.last;
      if (next.status == 'FINISHED') {
        BoardAudio.play(BoardSoundCue.end);
      } else if (next.inCheck) {
        BoardAudio.play(BoardSoundCue.check);
      } else if (last.isPromotion) {
        BoardAudio.play(BoardSoundCue.promote);
      } else if (last.captured) {
        BoardAudio.play(BoardSoundCue.capture);
      } else {
        BoardAudio.play(BoardSoundCue.move);
      }
      _scrollMovesToEnd();
    } else if (next.status == 'FINISHED' && prev?.status != 'FINISHED') {
      BoardAudio.play(BoardSoundCue.end);
    }

    if (next.status == 'FINISHED' && !_notifiedFinished) {
      _notifiedFinished = true;
      widget.onMatchFinished?.call(next);
      return;
    }

    // Auto-execute queued Chess Premove if it just became player's turn
    if (next.status == 'ACTIVE' &&
        _isMyTurn(next) &&
        _premoveFrom != null &&
        _premoveTo != null) {
      final pf = _premoveFrom!;
      final pt = _premoveTo!;
      _premoveFrom = null;
      _premoveTo = null;
      final legalOpts = next.legalMoves[pf] ?? const [];
      final valid = legalOpts.where((m) => m.to == pt).firstOrNull;
      if (valid != null) {
        Future.microtask(() {
          if (!mounted) return;
          _executeMove(
            pf,
            pt,
            promotion: valid.promotions.isNotEmpty ? 'q' : null,
          );
        });
      }
    }
  }

  void _scrollMovesToEnd() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_moveScrollCtrl.hasClients) {
        _moveScrollCtrl.animateTo(
          _moveScrollCtrl.position.maxScrollExtent,
          duration: const Duration(milliseconds: 180),
          curve: Curves.easeOut,
        );
      }
    });
  }

  void _disposeTransports() {
    _clockTimer?.cancel();
    _botTimer?.cancel();
    _syncClient?.dispose();
    _syncClient = null;
    _localSession = null;
  }

  @override
  void dispose() {
    _disposeTransports();
    _moveScrollCtrl.dispose();
    super.dispose();
  }

  BoardSide? _mySide(BoardMatchState s) {
    if (widget.practiceMode) return BoardSide.white;
    if (widget.currentUserId.isNotEmpty) {
      if (s.whiteUserId == widget.currentUserId) return BoardSide.white;
      if (s.blackUserId == widget.currentUserId) return BoardSide.black;
    }
    return null;
  }

  bool _isMyTurn(BoardMatchState s) => _mySide(s) == s.turn;

  bool _isBoardFlipped(BoardMatchState s) {
    final mine = _mySide(s);
    final baseFlip = mine == BoardSide.black;
    return _flippedManually ? !baseFlip : baseFlip;
  }

  int _displayRemainingMs(BoardMatchState s, BoardSide side) {
    int base = side == BoardSide.white ? s.whiteTimeMs : s.blackTimeMs;
    if (s.status == 'ACTIVE' && s.moveHistory.isNotEmpty && s.turn == side) {
      final elapsed = math.max(0, DateTime.now().millisecondsSinceEpoch - s.lastTickAtMs);
      base = math.max(0, base - elapsed);
    }
    return base;
  }

  Future<void> _executeMove(String fromSq, String toSq, {String? promotion}) async {
    final s = _state;
    if (s == null || _submitting || s.status != 'ACTIVE') return;

    if (widget.practiceMode && _localSession != null) {
      try {
        final next = _localSession!.makeMove(
          fromSq,
          toSq,
          promotion: promotion ?? 'q',
        );
        _handleIncomingState(next);
        if (next.status == 'ACTIVE' && next.turn == BoardSide.black) {
          _scheduleBotReply();
        }
      } catch (_) {}
      return;
    }

    if (_syncClient == null) return;
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      final next = await _syncClient!.sendMove(fromSq, toSq, promotion: promotion);
      _handleIncomingState(next);
    } catch (e) {
      if (mounted) {
        setState(() => _error = e.toString().replaceFirst('ApiException: ', ''));
      }
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  void _scheduleBotReply() {
    _botTimer?.cancel();
    _botTimer = Timer(const Duration(milliseconds: 360), () {
      if (!mounted || _localSession == null) return;
      final botState = _localSession!.playBotMove();
      if (botState != null) {
        _handleIncomingState(botState);
        if (botState.status == 'ACTIVE' && botState.turn == BoardSide.black) {
          // Bot continues multi-jump chain in Kenyan Draft automatically!
          _scheduleBotReply();
        }
      }
    });
  }

  Future<void> _handleResign() async {
    if (!_confirmResign) {
      setState(() => _confirmResign = true);
      Future.delayed(const Duration(seconds: 3), () {
        if (mounted) setState(() => _confirmResign = false);
      });
      return;
    }
    setState(() => _confirmResign = false);

    if (widget.practiceMode && _localSession != null) {
      final next = _localSession!.resign(BoardSide.white);
      _handleIncomingState(next);
      return;
    }
    if (_syncClient != null) {
      final next = await _syncClient!.sendResign();
      _handleIncomingState(next);
    }
  }

  Future<void> _handleDrawAction(String action) async {
    if (widget.practiceMode || _syncClient == null) return;
    final next = await _syncClient!.sendDrawAction(action);
    _handleIncomingState(next);
  }

  void _resetPractice() {
    if (_localSession == null) return;
    _botTimer?.cancel();
    _notifiedFinished = false;
    _selectedSquare = null;
    _premoveFrom = null;
    _premoveTo = null;
    _pendingPromotion = null;
    _localSession!.reset();
    setState(() => _state = _localSession!.state);
  }

  String _coordsToBoardSquare(Offset localPos, double boardSize, bool flipped) {
    final sqSize = boardSize / 8.0;
    final visCol = (localPos.dx / sqSize).floor().clamp(0, 7);
    final visRow = (localPos.dy / sqSize).floor().clamp(0, 7);
    final row = flipped ? 7 - visRow : visRow;
    final col = flipped ? 7 - visCol : visCol;
    return rowColToSquare(row, col);
  }

  void _onSquareTappedOrDropped(String targetSq, BoardMatchState s, Map<String, String> pieces) {
    if (s.status != 'ACTIVE') return;
    final mySide = _mySide(s);
    if (mySide == null) return;

    final myTurn = s.turn == mySide;
    final pieceAtTarget = pieces[targetSq];
    final targetIsMine =
        pieceAtTarget != null &&
        ((mySide == BoardSide.white && isWhitePieceCode(pieceAtTarget)) ||
            (mySide == BoardSide.black && !isWhitePieceCode(pieceAtTarget)));

    // 1. Premove queuing during opponent's turn (Chess only)
    if (!myTurn) {
      if (s.variant != BoardVariant.chess) return;
      if (_selectedSquare != null && _selectedSquare != targetSq) {
        setState(() {
          _premoveFrom = _selectedSquare;
          _premoveTo = targetSq;
          _selectedSquare = null;
        });
        return;
      }
      if (targetIsMine) {
        setState(() {
          _selectedSquare = _selectedSquare == targetSq ? null : targetSq;
          _premoveFrom = null;
          _premoveTo = null;
        });
      } else {
        setState(() {
          _selectedSquare = null;
          _premoveFrom = null;
          _premoveTo = null;
        });
      }
      return;
    }

    // 2. Attempting move from currently selected piece to target square
    if (_selectedSquare != null && _selectedSquare != targetSq) {
      final legalOpts = s.legalMoves[_selectedSquare!] ?? const [];
      final chosen = legalOpts.where((m) => m.to == targetSq).firstOrNull;
      if (chosen != null) {
        if (chosen.promotions.isNotEmpty) {
          setState(() => _pendingPromotion = (from: _selectedSquare!, to: targetSq));
          return;
        }
        final from = _selectedSquare!;
        setState(() => _selectedSquare = null);
        _executeMove(from, targetSq);
        return;
      }
    }

    // 3. Selecting / toggling own movable piece
    if (targetIsMine && (s.legalMoves[targetSq] ?? const []).isNotEmpty) {
      setState(() => _selectedSquare = _selectedSquare == targetSq ? null : targetSq);
    } else if (s.mustContinueFrom == null) {
      setState(() => _selectedSquare = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = _state;
    if (_loading && s == null) {
      return const HigLoadingCard(message: 'Syncing arena board...');
    }
    if (s == null) {
      return HigErrorBanner(
        message: _error ?? 'Could not open arena board.',
        onRetry: _initArena,
      );
    }

    final flipped = _isBoardFlipped(s);
    final pieces = s.buildPieceMap();
    final mySide = _mySide(s);
    final topSide = flipped ? BoardSide.white : BoardSide.black;
    final bottomSide = flipped ? BoardSide.black : BoardSide.white;
    final opponentOffer =
        s.drawOfferBy != null && mySide != null && s.drawOfferBy != mySide;

    return GlassCard(
      radius: 20,
      padding: const EdgeInsets.all(14),
      borderColor: HigColors.brand.withValues(alpha: 0.35),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // Header strip: Game title + rules badge + controls
          Wrap(
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: 8,
            runSpacing: 6,
            children: [
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                    decoration: BoxDecoration(
                      color: HigColors.brand.withValues(alpha: 0.16),
                      borderRadius: BorderRadius.circular(8),
                      border: Border.all(
                        color: HigColors.brand.withValues(alpha: 0.45),
                      ),
                    ),
                    child: Text(
                      s.variant == BoardVariant.chess
                          ? 'BLITZ CHESS · FIDE'
                          : 'KENYAN DRAFT · FLYING KING',
                      style: HigTypography.caption(color: HigColors.brandBright)
                          .copyWith(fontWeight: FontWeight.w700, fontSize: 10.5),
                    ),
                  ),
                  if (s.mustContinueFrom != null) ...[
                    const SizedBox(width: 6),
                    const HigBadge(
                      label: 'CHAIN JUMP!',
                      tone: HigBadgeTone.copper,
                    ),
                  ] else if (s.mustCapture && _isMyTurn(s)) ...[
                    const SizedBox(width: 6),
                    const HigBadge(
                      label: 'CAPTURE REQUIRED',
                      tone: HigBadgeTone.copper,
                    ),
                  ],
                ],
              ),
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  _TinyIconBtn(
                    icon: _muted
                        ? CupertinoIcons.speaker_slash_fill
                        : CupertinoIcons.speaker_2_fill,
                    tooltip: _muted ? 'Unmute Sound' : 'Mute Sound',
                    onTap: () => setState(() {
                      _muted = !_muted;
                      BoardAudio.muted = _muted;
                    }),
                  ),
                  const SizedBox(width: 6),
                  _TinyIconBtn(
                    icon: CupertinoIcons.arrow_up_arrow_down,
                    tooltip: 'Flip Board',
                    onTap: () => setState(() => _flippedManually = !_flippedManually),
                  ),
                ],
              ),
            ],
          ),

          if (_error != null) ...[
            const SizedBox(height: 8),
            Text(
              _error!,
              style: HigTypography.caption(color: HigColors.crimson),
            ),
          ],

          const SizedBox(height: 10),

          // Top Player HUD Card
          _BoardPlayerHud(
            variant: s.variant,
            side: topSide,
            name: topSide == BoardSide.white ? s.whiteDisplayName : s.blackDisplayName,
            isActiveTurn: s.status == 'ACTIVE' && s.turn == topSide,
            remainingMs: _displayRemainingMs(s, topSide),
            capturedCodes: topSide == BoardSide.white
                ? s.capturedByWhite
                : s.capturedByBlack,
            materialAdvantage: topSide == BoardSide.white
                ? math.max(0, s.materialDiff)
                : math.max(0, -s.materialDiff),
            isYou: mySide == topSide,
          ),

          const SizedBox(height: 8),

          // Interactive 8x8 Board
          Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 520),
              child: AspectRatio(
                aspectRatio: 1,
                child: LayoutBuilder(
                  builder: (context, constraints) {
                    final boardSize = constraints.biggest.shortestSide;
                    final sqSize = boardSize / 8.0;
                    final selectedLegal = _selectedSquare != null
                        ? (s.legalMoves[_selectedSquare!] ?? const <BoardLegalMove>[])
                        : const <BoardLegalMove>[];
                    final legalTargets = {for (final m in selectedLegal) m.to: m};

                    return Container(
                      decoration: BoxDecoration(
                        color: HigColors.canvas,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(
                          color: HigColors.brand.withValues(alpha: 0.45),
                          width: 1.5,
                        ),
                        boxShadow: [
                          BoxShadow(
                            color: Colors.black.withValues(alpha: 0.5),
                            blurRadius: 18,
                            offset: const Offset(0, 8),
                          ),
                        ],
                      ),
                      clipBehavior: Clip.antiAlias,
                      child: Stack(
                        children: [
                          // Main interactive Listener grid
                          Listener(
                            behavior: HitTestBehavior.opaque,
                            onPointerDown: (ev) {
                              if (s.status != 'ACTIVE' || _pendingPromotion != null) return;
                              final sq = _coordsToBoardSquare(ev.localPosition, boardSize, flipped);
                              _pointerDownPos = ev.localPosition;
                              _isDragging = false;
                              final piece = pieces[sq];
                              final mine = mySide != null &&
                                  piece != null &&
                                  ((mySide == BoardSide.white && isWhitePieceCode(piece)) ||
                                      (mySide == BoardSide.black && !isWhitePieceCode(piece)));
                              final canMoveNow = !_isMyTurn(s)
                                  ? s.variant == BoardVariant.chess && mine
                                  : (s.legalMoves[sq] ?? const []).isNotEmpty;
                              if (mine && canMoveNow) {
                                _dragFromSquare = sq;
                                _dragPieceCode = piece;
                              } else {
                                _dragFromSquare = null;
                                _dragPieceCode = null;
                              }
                            },
                            onPointerMove: (ev) {
                              if (_dragFromSquare == null || _pointerDownPos == null) return;
                              if (!_isDragging &&
                                  (ev.localPosition - _pointerDownPos!).distance > 6) {
                                setState(() {
                                  _isDragging = true;
                                  _selectedSquare = _dragFromSquare;
                                });
                              }
                              if (_isDragging) {
                                final hoverSq = _coordsToBoardSquare(
                                  ev.localPosition,
                                  boardSize,
                                  flipped,
                                );
                                setState(() {
                                  _dragPointerLocal = ev.localPosition;
                                  _dragHoverSquare = hoverSq;
                                });
                              }
                            },
                            onPointerUp: (ev) {
                              if (s.status != 'ACTIVE' || _pendingPromotion != null) {
                                _resetDrag();
                                return;
                              }
                              final targetSq = _coordsToBoardSquare(
                                ev.localPosition,
                                boardSize,
                                flipped,
                              );
                              if (_isDragging && _dragFromSquare != null) {
                                final from = _dragFromSquare!;
                                _resetDrag();
                                if (targetSq != from) {
                                  setState(() => _selectedSquare = from);
                                  _onSquareTappedOrDropped(targetSq, s, pieces);
                                }
                              } else {
                                _resetDrag();
                                _onSquareTappedOrDropped(targetSq, s, pieces);
                              }
                            },
                            onPointerCancel: (_) => _resetDrag(),
                            child: GridView.builder(
                              physics: const NeverScrollableScrollPhysics(),
                              padding: EdgeInsets.zero,
                              gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                                crossAxisCount: 8,
                              ),
                              itemCount: 64,
                              itemBuilder: (context, idx) {
                                final visRow = idx ~/ 8;
                                final visCol = idx % 8;
                                final row = flipped ? 7 - visRow : visRow;
                                final col = flipped ? 7 - visCol : visCol;
                                final sq = rowColToSquare(row, col);
                                final isDark = isDarkBoardSquare(row, col);

                                final isLastFrom = s.lastMove?.from == sq;
                                final isLastTo = s.lastMove?.to == sq;
                                final isSelected = _selectedSquare == sq;
                                final isPremove = _premoveFrom == sq || _premoveTo == sq;
                                final isCheckKing =
                                    s.inCheck && s.kingInCheckSquare == sq;
                                final legalMove = legalTargets[sq];
                                final isHover = _isDragging && _dragHoverSquare == sq;

                                final baseColor = isDark
                                    ? const Color(0xFF232038)
                                    : const Color(0xFFEDEAF8);

                                Color? tint;
                                if (isSelected) {
                                  tint = HigColors.brand.withValues(alpha: 0.48);
                                } else if (isPremove) {
                                  tint = HigColors.brandBright.withValues(alpha: 0.36);
                                } else if (isLastFrom || isLastTo) {
                                  tint = HigColors.brand.withValues(alpha: 0.27);
                                }

                                final pieceCode = pieces[sq];
                                final hideDuringDrag = _isDragging && _dragFromSquare == sq;
                                final hideDuringSlide = s.lastMove?.to == sq && _lastAnimatedKey != null;

                                return Container(
                                  key: ValueKey('board_sq_$sq'),
                                  decoration: BoxDecoration(
                                    color: tint != null
                                        ? Color.alphaBlend(tint, baseColor)
                                        : baseColor,
                                    border: isHover
                                        ? Border.all(
                                            color: HigColors.brandBright,
                                            width: 2.4,
                                          )
                                        : null,
                                  ),
                                  child: Stack(
                                    fit: StackFit.expand,
                                    children: [
                                      if (isCheckKing)
                                        DecoratedBox(
                                          decoration: BoxDecoration(
                                            gradient: RadialGradient(
                                              colors: [
                                                HigColors.crimson.withValues(alpha: 0.92),
                                                HigColors.crimson.withValues(alpha: 0.0),
                                              ],
                                            ),
                                          ),
                                        ),

                                      // Rank & File Edge Coordinates (Chess.com style)
                                      if (visCol == 0)
                                        Positioned(
                                          top: 2,
                                          left: 3,
                                          child: Text(
                                            '${8 - row}',
                                            style: TextStyle(
                                              fontSize: math.max(8, sqSize * 0.17),
                                              fontWeight: FontWeight.w700,
                                              color: isDark
                                                  ? const Color(0xFFBDB4E6)
                                                  : const Color(0xFF514B73),
                                            ),
                                          ),
                                        ),
                                      if (visRow == 7)
                                        Positioned(
                                          bottom: 1,
                                          right: 3,
                                          child: Text(
                                            String.fromCharCode('a'.codeUnitAt(0) + col),
                                            style: TextStyle(
                                              fontSize: math.max(8, sqSize * 0.17),
                                              fontWeight: FontWeight.w700,
                                              color: isDark
                                                  ? const Color(0xFFBDB4E6)
                                                  : const Color(0xFF514B73),
                                            ),
                                          ),
                                        ),

                                      // Piece Render (or smooth animated arrival)
                                      if (pieceCode != null && !hideDuringDrag)
                                        hideDuringSlide && s.lastMove != null
                                            ? _AnimatedSlidePiece(
                                                key: ValueKey(_lastAnimatedKey),
                                                variant: s.variant,
                                                pieceCode: pieceCode,
                                                fromSq: s.lastMove!.from,
                                                toSq: s.lastMove!.to,
                                                sqSize: sqSize,
                                                flipped: flipped,
                                              )
                                            : Center(
                                                child: BoardPieceWidget(
                                                  variant: s.variant,
                                                  pieceCode: pieceCode,
                                                  size: sqSize * 0.88,
                                                ),
                                              ),

                                      // Legal Move Indicator Overlay
                                      if (legalMove != null)
                                        Center(
                                          child: legalMove.isCapture ||
                                                  (pieceCode != null)
                                              ? Container(
                                                  width: sqSize * 0.84,
                                                  height: sqSize * 0.84,
                                                  decoration: BoxDecoration(
                                                    shape: BoxShape.circle,
                                                    border: Border.all(
                                                      color: s.mustCapture
                                                          ? HigColors.crimson.withValues(alpha: 0.78)
                                                          : HigColors.brand.withValues(alpha: 0.72),
                                                      width: math.max(2.5, sqSize * 0.09),
                                                    ),
                                                  ),
                                                )
                                              : Container(
                                                  width: sqSize * 0.30,
                                                  height: sqSize * 0.30,
                                                  decoration: BoxDecoration(
                                                    shape: BoxShape.circle,
                                                    color: HigColors.brand.withValues(
                                                      alpha: isDark ? 0.58 : 0.45,
                                                    ),
                                                  ),
                                                ),
                                        ),
                                    ],
                                  ),
                                );
                              },
                            ),
                          ),

                          // Lifted Floating Drag Piece (Chess.com thumb-lift UX!)
                          if (_isDragging &&
                              _dragPieceCode != null &&
                              _dragPointerLocal != null)
                            Positioned(
                              left: (_dragPointerLocal!.dx - sqSize * 0.56)
                                  .clamp(-sqSize * 0.3, boardSize - sqSize * 0.8),
                              top: (_dragPointerLocal!.dy - sqSize * 0.78)
                                  .clamp(-sqSize * 0.4, boardSize - sqSize * 0.8),
                              child: IgnorePointer(
                                child: BoardPieceWidget(
                                  variant: s.variant,
                                  pieceCode: _dragPieceCode!,
                                  size: sqSize * 1.12,
                                  elevated: true,
                                ),
                              ),
                            ),

                          // Pawn Promotion Selector Overlay
                          if (_pendingPromotion != null)
                            Positioned.fill(
                              child: ColoredBox(
                                color: Colors.black.withValues(alpha: 0.65),
                                child: Center(
                                  child: Container(
                                    padding: const EdgeInsets.all(14),
                                    decoration: BoxDecoration(
                                      color: HigColors.surfacePrimary,
                                      borderRadius: BorderRadius.circular(16),
                                      border: Border.all(
                                        color: HigColors.brand,
                                        width: 1.2,
                                      ),
                                    ),
                                    child: Column(
                                      mainAxisSize: MainAxisSize.min,
                                      children: [
                                        Text(
                                          'Promote Pawn',
                                          style: HigTypography.headline(),
                                        ),
                                        const SizedBox(height: 10),
                                        Row(
                                          mainAxisSize: MainAxisSize.min,
                                          children: ['q', 'r', 'b', 'n'].map((sym) {
                                            final code = mySide == BoardSide.white
                                                ? sym.toUpperCase()
                                                : sym;
                                            return Padding(
                                              padding: const EdgeInsets.symmetric(horizontal: 5),
                                              child: GestureDetector(
                                                onTap: () {
                                                  final req = _pendingPromotion!;
                                                  setState(() {
                                                    _pendingPromotion = null;
                                                    _selectedSquare = null;
                                                  });
                                                  _executeMove(req.from, req.to, promotion: sym);
                                                },
                                                child: Container(
                                                  width: 52,
                                                  height: 52,
                                                  decoration: BoxDecoration(
                                                    color: HigColors.surfaceGrouped,
                                                    borderRadius: BorderRadius.circular(12),
                                                    border: Border.all(
                                                      color: HigColors.glassBorderBright,
                                                    ),
                                                  ),
                                                  alignment: Alignment.center,
                                                  child: BoardPieceWidget(
                                                    variant: BoardVariant.chess,
                                                    pieceCode: code,
                                                    size: 42,
                                                  ),
                                                ),
                                              ),
                                            );
                                          }).toList(),
                                        ),
                                      ],
                                    ),
                                  ),
                                ),
                              ),
                            ),

                          // Waiting Rival Overlay
                          if (s.status == 'WAITING')
                            Positioned.fill(
                              child: IgnorePointer(
                                child: Container(
                                  color: Colors.black.withValues(alpha: 0.45),
                                  alignment: Alignment.center,
                                  child: Container(
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 16,
                                      vertical: 10,
                                    ),
                                    decoration: BoxDecoration(
                                      color: HigColors.glassStrong,
                                      borderRadius: BorderRadius.circular(12),
                                      border: Border.all(color: HigColors.brand),
                                    ),
                                    child: Text(
                                      'Waiting for opponent to join Side B...',
                                      style: HigTypography.footnote(
                                        color: HigColors.labelPrimary,
                                      ),
                                    ),
                                  ),
                                ),
                              ),
                            ),
                        ],
                      ),
                    );
                  },
                ),
              ),
            ),
          ),

          const SizedBox(height: 8),

          // Bottom Player HUD Card
          _BoardPlayerHud(
            variant: s.variant,
            side: bottomSide,
            name: bottomSide == BoardSide.white
                ? s.whiteDisplayName
                : s.blackDisplayName,
            isActiveTurn: s.status == 'ACTIVE' && s.turn == bottomSide,
            remainingMs: _displayRemainingMs(s, bottomSide),
            capturedCodes: bottomSide == BoardSide.white
                ? s.capturedByWhite
                : s.capturedByBlack,
            materialAdvantage: bottomSide == BoardSide.white
                ? math.max(0, s.materialDiff)
                : math.max(0, -s.materialDiff),
            isYou: mySide == bottomSide,
          ),

          // Incoming Draw Offer Banner
          if (opponentOffer) ...[
            const SizedBox(height: 10),
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: HigColors.brand.withValues(alpha: 0.14),
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: HigColors.brand),
              ),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      'Opponent offered a Draw.',
                      style: HigTypography.footnote(color: HigColors.labelPrimary),
                    ),
                  ),
                  HigButton(
                    label: 'Accept',
                    size: HigButtonSize.small,
                    variant: HigButtonVariant.emerald,
                    onPressed: () => _handleDrawAction('accept'),
                  ),
                  const SizedBox(width: 6),
                  HigButton(
                    label: 'Decline',
                    size: HigButtonSize.small,
                    variant: HigButtonVariant.secondary,
                    onPressed: () => _handleDrawAction('decline'),
                  ),
                ],
              ),
            ),
          ],

          // Move Notation History Ribbon
          if (s.moveHistory.isNotEmpty) ...[
            const SizedBox(height: 10),
            SizedBox(
              height: 28,
              child: ListView.separated(
                controller: _moveScrollCtrl,
                scrollDirection: Axis.horizontal,
                itemCount: s.moveHistory.length,
                separatorBuilder: (_, __) => const SizedBox(width: 6),
                itemBuilder: (context, idx) {
                  final mv = s.moveHistory[idx];
                  final moveNum = (idx ~/ 2) + 1;
                  final label = mv.side == BoardSide.white
                      ? '$moveNum. ${mv.notation}'
                      : mv.notation;
                  return Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                    decoration: BoxDecoration(
                      color: idx == s.moveHistory.length - 1
                          ? HigColors.brand.withValues(alpha: 0.24)
                          : HigColors.surfaceGrouped,
                      borderRadius: BorderRadius.circular(8),
                    ),
                    alignment: Alignment.center,
                    child: Text(
                      label,
                      style: HigTypography.mono(
                        size: 11,
                        color: idx == s.moveHistory.length - 1
                            ? HigColors.brandBright
                            : HigColors.labelSecondary,
                      ),
                    ),
                  );
                },
              ),
            ),
          ],

          const SizedBox(height: 10),

          // Arena Action Toolbar
          if (s.status == 'ACTIVE' && mySide != null)
            Wrap(
              spacing: 8,
              runSpacing: 8,
              alignment: WrapAlignment.spaceBetween,
              children: [
                if (!widget.practiceMode)
                  HigButton(
                    label: s.drawOfferBy == mySide ? 'Draw Offered' : 'Offer Draw',
                    size: HigButtonSize.small,
                    variant: HigButtonVariant.secondary,
                    onPressed: s.drawOfferBy == mySide
                        ? null
                        : () => _handleDrawAction('offer'),
                  ),
                HigButton(
                  label: _confirmResign ? 'Confirm Resign?' : 'Resign',
                  size: HigButtonSize.small,
                  variant: HigButtonVariant.destructive,
                  onPressed: _handleResign,
                ),
                if (widget.practiceMode && widget.onChallengePressed != null)
                  HigButton(
                    label: 'Challenge for USDC',
                    icon: CupertinoIcons.bolt_fill,
                    size: HigButtonSize.small,
                    onPressed: widget.onChallengePressed,
                  ),
              ],
            ),

          // Finished Match Outcome Card
          if (s.status == 'FINISHED' && s.outcome != null) ...[
            const SizedBox(height: 10),
            Container(
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: HigColors.surfaceGrouped,
                borderRadius: BorderRadius.circular(14),
                border: Border.all(
                  color: s.outcome!.result == 'DRAW'
                      ? HigColors.amber
                      : HigColors.emerald,
                ),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    _formatOutcomeHeadline(s.outcome!, mySide),
                    style: HigTypography.headline(
                      color: s.outcome!.result == 'DRAW'
                          ? HigColors.amber
                          : HigColors.emerald,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    widget.practiceMode
                        ? 'Ended via ${_humanReason(s.outcome!.reason)}. Challenge a live player for USDC anytime!'
                        : s.outcome!.result == 'DRAW'
                            ? 'Ended via ${_humanReason(s.outcome!.reason)}. Stakes returned cleanly.'
                            : 'Verified by Playverzus Server Engine (${_humanReason(s.outcome!.reason)}). Escrow settlement triggered automatically.',
                    style: HigTypography.caption(),
                  ),
                  if (widget.practiceMode) ...[
                    const SizedBox(height: 10),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        HigButton(
                          label: 'Play Again',
                          size: HigButtonSize.small,
                          variant: HigButtonVariant.secondary,
                          onPressed: _resetPractice,
                        ),
                        if (widget.onChallengePressed != null)
                          HigButton(
                            label: 'Play for Real USDC',
                            icon: CupertinoIcons.bolt_fill,
                            size: HigButtonSize.small,
                            onPressed: widget.onChallengePressed,
                          ),
                      ],
                    ),
                  ],
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }

  void _resetDrag() {
    if (_isDragging || _dragFromSquare != null) {
      setState(() {
        _isDragging = false;
        _dragFromSquare = null;
        _dragPieceCode = null;
        _dragPointerLocal = null;
        _dragHoverSquare = null;
      });
    }
    _pointerDownPos = null;
  }

  String _formatOutcomeHeadline(BoardOutcome outcome, BoardSide? mySide) {
    if (outcome.result == 'DRAW') return 'Match Drawn · ${_humanReason(outcome.reason)}';
    final whiteWon = outcome.result == 'WHITE_WIN';
    if (mySide != null) {
      final iWon = (whiteWon && mySide == BoardSide.white) ||
          (!whiteWon && mySide == BoardSide.black);
      return iWon ? 'Victory! (${_humanReason(outcome.reason)})' : 'Defeat (${_humanReason(outcome.reason)})';
    }
    return '${whiteWon ? 'White' : 'Black'} Wins · ${_humanReason(outcome.reason)}';
  }

  String _humanReason(String raw) {
    switch (raw.toUpperCase()) {
      case 'CHECKMATE':
        return 'Checkmate';
      case 'STALEMATE':
        return 'Stalemate';
      case 'THREEFOLD_REPETITION':
        return 'Threefold Repetition';
      case 'FIFTY_MOVE_RULE':
        return '50-Move Rule';
      case 'INSUFFICIENT_MATERIAL':
        return 'Insufficient Material';
      case 'TIMEOUT_VS_INSUFFICIENT_MATERIAL':
        return 'Timeout vs Insufficient Material';
      case 'TIMEOUT':
        return 'Time Out';
      case 'RESIGNATION':
        return 'Resignation';
      case 'DRAW_AGREED':
        return 'Mutual Draw';
      case 'ALL_CAPTURED':
        return 'All Pieces Captured';
      case 'NO_LEGAL_MOVES':
        return 'Opponent Blocked (No Moves)';
      case 'FORTY_MOVE_RULE':
        return '40-Move Rule';
      default:
        return raw.replaceAll('_', ' ');
    }
  }
}

class _AnimatedSlidePiece extends StatelessWidget {
  final BoardVariant variant;
  final String pieceCode;
  final String fromSq;
  final String toSq;
  final double sqSize;
  final bool flipped;

  const _AnimatedSlidePiece({
    super.key,
    required this.variant,
    required this.pieceCode,
    required this.fromSq,
    required this.toSq,
    required this.sqSize,
    required this.flipped,
  });

  @override
  Widget build(BuildContext context) {
    final fc = squareToRowCol(fromSq);
    final tc = squareToRowCol(toSq);
    if (fc == null || tc == null) {
      return Center(
        child: BoardPieceWidget(
          variant: variant,
          pieceCode: pieceCode,
          size: sqSize * 0.88,
        ),
      );
    }

    final fromVisCol = flipped ? 7 - fc.$2 : fc.$2;
    final fromVisRow = flipped ? 7 - fc.$1 : fc.$1;
    final toVisCol = flipped ? 7 - tc.$2 : tc.$2;
    final toVisRow = flipped ? 7 - tc.$1 : tc.$1;
    final dx = (fromVisCol - toVisCol) * sqSize;
    final dy = (fromVisRow - toVisRow) * sqSize;

    return TweenAnimationBuilder<Offset>(
      tween: Tween(begin: Offset(dx, dy), end: Offset.zero),
      duration: const Duration(milliseconds: 145),
      curve: Curves.easeOutCubic,
      builder: (_, offset, child) => Transform.translate(offset: offset, child: child),
      child: Center(
        child: BoardPieceWidget(
          variant: variant,
          pieceCode: pieceCode,
          size: sqSize * 0.88,
        ),
      ),
    );
  }
}

class _BoardPlayerHud extends StatelessWidget {
  final BoardVariant variant;
  final BoardSide side;
  final String name;
  final bool isActiveTurn;
  final int remainingMs;
  final List<String> capturedCodes;
  final int materialAdvantage;
  final bool isYou;

  const _BoardPlayerHud({
    required this.variant,
    required this.side,
    required this.name,
    required this.isActiveTurn,
    required this.remainingMs,
    required this.capturedCodes,
    required this.materialAdvantage,
    required this.isYou,
  });

  String _formatClock(int ms) {
    final clamped = math.max(0, ms);
    if (clamped < 10000) {
      final sec = clamped ~/ 1000;
      final tenths = (clamped % 1000) ~/ 100;
      return '0:0$sec.$tenths';
    }
    final totalSec = (clamped / 1000).ceil();
    final mins = totalSec ~/ 60;
    final secs = totalSec % 60;
    return '${mins.toString().padLeft(2, '0')}:${secs.toString().padLeft(2, '0')}';
  }

  @override
  Widget build(BuildContext context) {
    final isLow = remainingMs < 10000 && remainingMs > 0;
    final isWhiteSide = side == BoardSide.white;
    final initial = name.isNotEmpty ? name[0].toUpperCase() : '?';

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
      decoration: BoxDecoration(
        color: isActiveTurn
            ? HigColors.brand.withValues(alpha: 0.14)
            : HigColors.surfaceGrouped,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(
          color: isActiveTurn
              ? HigColors.brand.withValues(alpha: 0.65)
              : HigColors.glassBorder,
        ),
      ),
      child: Row(
        children: [
          Container(
            width: 32,
            height: 32,
            decoration: BoxDecoration(
              color: isWhiteSide ? const Color(0xFFEDEAF8) : HigColors.canvas,
              borderRadius: BorderRadius.circular(9),
              border: Border.all(
                color: isWhiteSide ? const Color(0xFF4C446E) : HigColors.brand,
                width: 1.4,
              ),
            ),
            alignment: Alignment.center,
            child: Text(
              initial,
              style: TextStyle(
                fontWeight: FontWeight.w800,
                fontSize: 13,
                color: isWhiteSide ? HigColors.canvas : HigColors.labelPrimary,
              ),
            ),
          ),
          const SizedBox(width: 9),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Flexible(
                      child: Text(
                        isYou ? '$name (You)' : name,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: HigTypography.footnote(
                          color: HigColors.labelPrimary,
                        ),
                      ),
                    ),
                    const SizedBox(width: 6),
                    Text(
                      isWhiteSide ? 'WHITE' : 'BLACK',
                      style: HigTypography.caption(
                        color: HigColors.labelTertiary,
                      ).copyWith(fontWeight: FontWeight.w700, fontSize: 10),
                    ),
                  ],
                ),
                if (capturedCodes.isNotEmpty || materialAdvantage > 0)
                  Padding(
                    padding: const EdgeInsets.only(top: 2),
                    child: Wrap(
                      spacing: 1,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        ...capturedCodes.take(8).map((c) {
                          final code = variant == BoardVariant.chess
                              ? (isWhiteSide ? c.toLowerCase() : c.toUpperCase())
                              : c;
                          return BoardPieceWidget(
                            variant: variant,
                            pieceCode: code,
                            size: 14,
                          );
                        }),
                        if (capturedCodes.length > 8)
                          Text(
                            '+${capturedCodes.length - 8}',
                            style: HigTypography.caption()
                                .copyWith(fontSize: 10.5),
                          ),
                        if (materialAdvantage > 0)
                          Padding(
                            padding: const EdgeInsets.only(left: 4),
                            child: Text(
                              '+$materialAdvantage',
                              style: HigTypography.mono(
                                size: 11,
                                color: HigColors.emerald,
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
              ],
            ),
          ),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
            decoration: BoxDecoration(
              color: isLow
                  ? HigColors.crimson.withValues(alpha: 0.22)
                  : (isActiveTurn ? HigColors.canvas : HigColors.surfacePrimary),
              borderRadius: BorderRadius.circular(9),
              border: Border.all(
                color: isLow
                    ? HigColors.crimson
                    : (isActiveTurn
                        ? HigColors.brand
                        : HigColors.glassBorder),
              ),
            ),
            child: Text(
              _formatClock(remainingMs),
              style: HigTypography.mono(
                size: 14,
                color: isLow
                    ? HigColors.crimson
                    : (isActiveTurn
                        ? HigColors.labelPrimary
                        : HigColors.labelSecondary),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _TinyIconBtn extends StatelessWidget {
  final IconData icon;
  final String tooltip;
  final VoidCallback onTap;

  const _TinyIconBtn({
    required this.icon,
    required this.tooltip,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return Tooltip(
      message: tooltip,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(8),
        child: Container(
          padding: const EdgeInsets.all(6),
          decoration: BoxDecoration(
            color: HigColors.surfaceGrouped,
            borderRadius: BorderRadius.circular(8),
            border: Border.all(color: HigColors.glassBorder),
          ),
          child: Icon(icon, size: 15, color: HigColors.labelSecondary),
        ),
      ),
    );
  }
}

import 'package:flutter/material.dart';
import '../../design_system/tokens/hig_tokens.dart';
import 'board_models.dart';

/// Vector-sharp tournament Staunton Chess & Kenyan Draft piece renderer
/// calibrated strictly to the Playverzus Obsidian & Electric Purple palette.
class BoardPieceWidget extends StatelessWidget {
  final BoardVariant variant;
  final String pieceCode;
  final double size;
  final bool elevated;

  const BoardPieceWidget({
    super.key,
    required this.variant,
    required this.pieceCode,
    required this.size,
    this.elevated = false,
  });

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: size,
      height: size,
      child: CustomPaint(
        painter: variant == BoardVariant.chess
            ? _StauntonChessPiecePainter(
                pieceCode: pieceCode,
                elevated: elevated,
              )
            : _PlayverzusDraftPiecePainter(
                pieceCode: pieceCode,
                elevated: elevated,
              ),
      ),
    );
  }
}

class _PiecePalette {
  final Paint fill;
  final Paint outline;
  final Paint detail;
  final Paint highlight;
  final Paint shadow;

  _PiecePalette._({
    required this.fill,
    required this.outline,
    required this.detail,
    required this.highlight,
    required this.shadow,
  });

  factory _PiecePalette.forSide(bool isWhite, Rect bounds, bool elevated) {
    final fill = Paint()
      ..style = PaintingStyle.fill
      ..shader = LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        colors: isWhite
            ? const [Color(0xFFFFFFFF), Color(0xFFE7E2FA), Color(0xFFC4BCE3)]
            : const [Color(0xFF2E3348), Color(0xFF181B26), Color(0xFF0C0E14)],
      ).createShader(bounds);

    final outline = Paint()
      ..style = PaintingStyle.stroke
      ..strokeJoin = StrokeJoin.round
      ..strokeCap = StrokeCap.round
      ..strokeWidth = bounds.width * 0.032
      ..color = isWhite ? const Color(0xFF1B1D2B) : HigColors.brand;

    final detail = Paint()
      ..style = PaintingStyle.stroke
      ..strokeJoin = StrokeJoin.round
      ..strokeCap = StrokeCap.round
      ..strokeWidth = bounds.width * 0.025
      ..color = isWhite
          ? const Color(0xFF4C446E)
          : HigColors.brandBright.withValues(alpha: 0.92);

    final highlight = Paint()
      ..style = PaintingStyle.stroke
      ..strokeCap = StrokeCap.round
      ..strokeWidth = bounds.width * 0.02
      ..color = isWhite
          ? Colors.white.withValues(alpha: 0.85)
          : HigColors.brandBright.withValues(alpha: 0.45);

    final shadow = Paint()
      ..style = PaintingStyle.fill
      ..color = Colors.black.withValues(alpha: elevated ? 0.55 : 0.36);

    return _PiecePalette._(
      fill: fill,
      outline: outline,
      detail: detail,
      highlight: highlight,
      shadow: shadow,
    );
  }
}

class _StauntonChessPiecePainter extends CustomPainter {
  final String pieceCode;
  final bool elevated;

  const _StauntonChessPiecePainter({
    required this.pieceCode,
    this.elevated = false,
  });

  @override
  void paint(Canvas canvas, Size size) {
    final s = size.shortestSide;
    if (s <= 2) return;

    final isWhite = pieceCode == pieceCode.toUpperCase();
    final kind = pieceCode.toLowerCase();
    final bounds = Offset.zero & Size.square(s);
    final pal = _PiecePalette.forSide(isWhite, bounds, elevated);

    // Scale normalized 0..100 coordinates cleanly to canvas size
    canvas.save();
    canvas.scale(s / 100.0, s / 100.0);

    // Soft tournament ground shadow
    canvas.drawOval(
      Rect.fromCenter(
        center: Offset(50, elevated ? 93 : 89),
        width: elevated ? 66 : 60,
        height: elevated ? 13 : 10,
      ),
      pal.shadow,
    );

    switch (kind) {
      case 'p':
        _drawPawn(canvas, pal);
        break;
      case 'r':
        _drawRook(canvas, pal);
        break;
      case 'n':
        _drawKnight(canvas, pal);
        break;
      case 'b':
        _drawBishop(canvas, pal);
        break;
      case 'q':
        _drawQueen(canvas, pal);
        break;
      case 'k':
        _drawKing(canvas, pal);
        break;
    }

    canvas.restore();
  }

  void _paintShape(Canvas canvas, Path path, _PiecePalette pal) {
    canvas.drawPath(path, pal.fill);
    canvas.drawPath(path, pal.outline);
  }

  void _drawBasePlinth(Canvas canvas, _PiecePalette pal, {double wTop = 36, double wBot = 62}) {
    final leftTop = 50 - wTop / 2;
    final rightTop = 50 + wTop / 2;
    final leftBot = 50 - wBot / 2;
    final rightBot = 50 + wBot / 2;

    final base = Path()
      ..moveTo(leftTop, 74)
      ..lineTo(rightTop, 74)
      ..quadraticBezierTo(rightBot - 2, 79, rightBot, 84)
      ..lineTo(rightBot, 88)
      ..lineTo(leftBot, 88)
      ..lineTo(leftBot, 84)
      ..quadraticBezierTo(leftBot + 2, 79, leftTop, 74)
      ..close();
    _paintShape(canvas, base, pal);
    canvas.drawLine(Offset(leftBot + 4, 83), Offset(rightBot - 4, 83), pal.detail);
  }

  void _drawPawn(Canvas canvas, _PiecePalette pal) {
    // Stem
    final body = Path()
      ..moveTo(41, 46)
      ..quadraticBezierTo(37, 63, 33, 74)
      ..lineTo(67, 74)
      ..quadraticBezierTo(63, 63, 59, 46)
      ..close();
    _paintShape(canvas, body, pal);

    // Collar disc
    final collar = Path()
      ..addRRect(RRect.fromRectAndRadius(
        const Rect.fromLTWH(35, 41, 30, 7),
        const Radius.circular(3.5),
      ));
    _paintShape(canvas, collar, pal);

    // Head orb
    const center = Offset(50, 29);
    canvas.drawCircle(center, 13.5, pal.fill);
    canvas.drawCircle(center, 13.5, pal.outline);
    canvas.drawArc(
      Rect.fromCircle(center: const Offset(48, 27), radius: 9),
      3.4,
      1.6,
      false,
      pal.highlight,
    );

    _drawBasePlinth(canvas, pal, wTop: 36, wBot: 58);
  }

  void _drawRook(Canvas canvas, _PiecePalette pal) {
    final tower = Path()
      ..moveTo(31, 20)
      ..lineTo(39, 20)
      ..lineTo(39, 27)
      ..lineTo(45, 27)
      ..lineTo(45, 20)
      ..lineTo(55, 20)
      ..lineTo(55, 27)
      ..lineTo(61, 27)
      ..lineTo(61, 20)
      ..lineTo(69, 20)
      ..lineTo(69, 34)
      ..lineTo(63, 39)
      ..lineTo(65, 74)
      ..lineTo(35, 74)
      ..lineTo(37, 39)
      ..lineTo(31, 34)
      ..close();
    _paintShape(canvas, tower, pal);
    canvas.drawLine(const Offset(37, 39), const Offset(63, 39), pal.detail);
    canvas.drawLine(const Offset(36, 68), const Offset(64, 68), pal.detail);
    _drawBasePlinth(canvas, pal, wTop: 38, wBot: 64);
  }

  void _drawBishop(Canvas canvas, _PiecePalette pal) {
    // Stem
    final body = Path()
      ..moveTo(38, 53)
      ..quadraticBezierTo(36, 65, 33, 74)
      ..lineTo(67, 74)
      ..quadraticBezierTo(64, 65, 62, 53)
      ..close();
    _paintShape(canvas, body, pal);

    // Mitre dome
    final mitre = Path()
      ..moveTo(50, 21)
      ..cubicTo(65, 29, 67, 45, 60, 52)
      ..lineTo(40, 52)
      ..cubicTo(33, 45, 35, 29, 50, 21)
      ..close();
    _paintShape(canvas, mitre, pal);

    // Diagonal bishop cleft slash + center cross notch
    canvas.drawLine(const Offset(43, 33), const Offset(55, 44), pal.detail);
    canvas.drawLine(const Offset(44, 41), const Offset(50, 35), pal.detail);

    // Collar + finial orb
    final collar = Path()
      ..addRRect(RRect.fromRectAndRadius(
        const Rect.fromLTWH(36, 50, 28, 6.5),
        const Radius.circular(3.2),
      ));
    _paintShape(canvas, collar, pal);
    canvas.drawCircle(const Offset(50, 17), 5.5, pal.fill);
    canvas.drawCircle(const Offset(50, 17), 5.5, pal.outline);

    _drawBasePlinth(canvas, pal, wTop: 38, wBot: 62);
  }

  void _drawKnight(Canvas canvas, _PiecePalette pal) {
    final horse = Path()
      ..moveTo(34, 74)
      ..cubicTo(34, 62, 37, 56, 44, 51)
      ..quadraticBezierTo(37, 48, 30, 50)
      ..quadraticBezierTo(23, 52, 21, 46)
      ..quadraticBezierTo(21, 39, 31, 30)
      ..lineTo(39, 23)
      ..lineTo(41, 14)
      ..lineTo(48, 21)
      ..lineTo(54, 14)
      ..lineTo(57, 22)
      ..cubicTo(71, 27, 77, 44, 71, 74)
      ..close();
    _paintShape(canvas, horse, pal);

    // Mane crest curve & eye/nostril accent
    final mane = Path()
      ..moveTo(57, 26)
      ..quadraticBezierTo(69, 38, 65, 68);
    canvas.drawPath(mane, pal.detail);
    canvas.drawCircle(const Offset(39, 32), 2.3, pal.detail..style = PaintingStyle.fill);
    pal.detail.style = PaintingStyle.stroke;
    canvas.drawCircle(const Offset(26, 44), 1.6, pal.detail);

    _drawBasePlinth(canvas, pal, wTop: 40, wBot: 64);
  }

  void _drawQueen(Canvas canvas, _PiecePalette pal) {
    final crown = Path()
      ..moveTo(34, 74)
      ..lineTo(29, 54)
      ..lineTo(22, 28)
      ..lineTo(36, 44)
      ..lineTo(37, 21)
      ..lineTo(46, 41)
      ..lineTo(50, 17)
      ..lineTo(54, 41)
      ..lineTo(63, 21)
      ..lineTo(64, 44)
      ..lineTo(78, 28)
      ..lineTo(71, 54)
      ..lineTo(66, 74)
      ..close();
    _paintShape(canvas, crown, pal);

    // Crown tip pearls
    const tips = [
      Offset(22, 26),
      Offset(37, 19),
      Offset(50, 15),
      Offset(63, 19),
      Offset(78, 26),
    ];
    for (final tip in tips) {
      canvas.drawCircle(tip, 3.6, pal.fill);
      canvas.drawCircle(tip, 3.6, pal.outline);
    }

    canvas.drawArc(
      const Rect.fromLTWH(31, 61, 38, 12),
      3.3,
      2.8,
      false,
      pal.detail,
    );
    _drawBasePlinth(canvas, pal, wTop: 40, wBot: 66);
  }

  void _drawKing(Canvas canvas, _PiecePalette pal) {
    // Top cross finial
    final crossV = RRect.fromRectAndRadius(
      const Rect.fromLTWH(47.2, 10, 5.6, 17),
      const Radius.circular(1.5),
    );
    final crossH = RRect.fromRectAndRadius(
      const Rect.fromLTWH(41.5, 14.2, 17, 5.2),
      const Radius.circular(1.5),
    );
    final crossPath = Path()
      ..addRRect(crossV)
      ..addRRect(crossH);
    _paintShape(canvas, crossPath, pal);

    // Regal Staunton double-lobed crown body
    final body = Path()
      ..moveTo(34, 74)
      ..lineTo(29, 55)
      ..cubicTo(20, 42, 26, 28, 41, 32)
      ..quadraticBezierTo(50, 35, 50, 27)
      ..quadraticBezierTo(50, 35, 59, 32)
      ..cubicTo(74, 28, 80, 42, 71, 55)
      ..lineTo(66, 74)
      ..close();
    _paintShape(canvas, body, pal);

    // Center pillar rib & curved waist detail
    canvas.drawLine(const Offset(50, 31), const Offset(50, 62), pal.detail);
    canvas.drawArc(
      const Rect.fromLTWH(32, 60, 36, 10),
      3.25,
      2.9,
      false,
      pal.detail,
    );

    _drawBasePlinth(canvas, pal, wTop: 40, wBot: 66);
  }

  @override
  bool shouldRepaint(covariant _StauntonChessPiecePainter oldDelegate) =>
      oldDelegate.pieceCode != pieceCode || oldDelegate.elevated != elevated;
}

class _PlayverzusDraftPiecePainter extends CustomPainter {
  final String pieceCode;
  final bool elevated;

  const _PlayverzusDraftPiecePainter({
    required this.pieceCode,
    this.elevated = false,
  });

  @override
  void paint(Canvas canvas, Size size) {
    final s = size.shortestSide;
    if (s <= 2) return;

    final isWhite = pieceCode == 'w' || pieceCode == 'W';
    final isKing = pieceCode == 'W' || pieceCode == 'B';
    final cx = s / 2;
    final cy = s / 2;
    final radius = s * 0.38;

    // Ground drop shadow
    canvas.drawCircle(
      Offset(cx, cy + s * (elevated ? 0.08 : 0.05)),
      radius * 1.03,
      Paint()..color = Colors.black.withValues(alpha: elevated ? 0.52 : 0.36),
    );

    // 3D base cylinder depth edge
    final rimCenter = Offset(cx, cy + s * 0.045);
    canvas.drawCircle(
      rimCenter,
      radius,
      Paint()
        ..color = isWhite ? const Color(0xFFA79FD1) : const Color(0xFF4C2899),
    );

    // Top disc face matching Chess piece gradient palette
    final rect = Rect.fromCircle(center: Offset(cx, cy), radius: radius);
    final facePaint = Paint()
      ..shader = LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        colors: isWhite
            ? const [Color(0xFFFFFFFF), Color(0xFFE7E2FA), Color(0xFFC4BCE3)]
            : const [Color(0xFF2E3348), Color(0xFF181B26), Color(0xFF0C0E14)],
      ).createShader(rect);
    canvas.drawCircle(Offset(cx, cy), radius, facePaint);

    // Crisp rim outline
    canvas.drawCircle(
      Offset(cx, cy),
      radius,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = s * 0.032
        ..color = isWhite ? const Color(0xFF1B1D2B) : HigColors.brand,
    );

    // Concentric tournament ridge
    canvas.drawCircle(
      Offset(cx, cy),
      radius * 0.72,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = s * 0.025
        ..color = isWhite
            ? const Color(0xFF4C446E).withValues(alpha: 0.45)
            : HigColors.brandBright.withValues(alpha: 0.65),
    );

    if (isKing) {
      // Glowing crown emblem for Kenyan/International Flying King
      final cw = radius * 0.92;
      final ch = radius * 0.72;
      final left = cx - cw / 2;
      final top = cy - ch * 0.48;
      final crown = Path()
        ..moveTo(left + cw * 0.14, top + ch * 0.85)
        ..lineTo(left, top + ch * 0.22)
        ..lineTo(left + cw * 0.28, top + ch * 0.52)
        ..lineTo(cx, top)
        ..lineTo(left + cw * 0.72, top + ch * 0.52)
        ..lineTo(left + cw, top + ch * 0.22)
        ..lineTo(left + cw * 0.86, top + ch * 0.85)
        ..close();

      canvas.drawPath(
        crown,
        Paint()
          ..style = PaintingStyle.fill
          ..color = isWhite ? HigColors.brandPressed : HigColors.amber,
      );
      canvas.drawPath(
        crown,
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = s * 0.022
          ..color = isWhite ? const Color(0xFF1B1D2B) : Colors.white.withValues(alpha: 0.85),
      );
    }
  }

  @override
  bool shouldRepaint(covariant _PlayverzusDraftPiecePainter oldDelegate) =>
      oldDelegate.pieceCode != pieceCode || oldDelegate.elevated != elevated;
}

import 'package:flutter/services.dart';

enum BoardSoundCue { move, capture, check, promote, end }

Future<void> playPlatformBoardSound(BoardSoundCue cue) async {
  try {
    switch (cue) {
      case BoardSoundCue.move:
        await HapticFeedback.selectionClick();
        await SystemSound.play(SystemSoundType.click);
        break;
      case BoardSoundCue.capture:
        await HapticFeedback.mediumImpact();
        await SystemSound.play(SystemSoundType.click);
        break;
      case BoardSoundCue.check:
      case BoardSoundCue.promote:
      case BoardSoundCue.end:
        await HapticFeedback.heavyImpact();
        await SystemSound.play(SystemSoundType.click);
        break;
    }
  } catch (_) {}
}

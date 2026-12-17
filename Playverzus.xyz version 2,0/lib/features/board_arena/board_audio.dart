import 'board_audio_stub.dart'
    if (dart.library.js_interop) 'board_audio_web.dart' as impl;
import 'board_audio_stub.dart' show BoardSoundCue;

export 'board_audio_stub.dart' show BoardSoundCue;

class BoardAudio {
  static bool muted = false;

  static Future<void> play(BoardSoundCue cue) async {
    if (muted) return;
    await impl.playPlatformBoardSound(cue);
  }
}

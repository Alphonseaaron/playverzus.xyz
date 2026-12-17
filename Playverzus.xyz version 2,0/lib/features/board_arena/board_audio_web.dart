// ignore: depend_on_referenced_packages
import 'package:web/web.dart' as web;
import 'board_audio_stub.dart';

web.AudioContext? _ctx;

Future<void> playPlatformBoardSound(BoardSoundCue cue) async {
  try {
    _ctx ??= web.AudioContext();
    final ctx = _ctx!;
    if (ctx.state == 'suspended') {
      ctx.resume();
    }

    final now = ctx.currentTime;
    switch (cue) {
      case BoardSoundCue.move:
        _tone(ctx, start: now, freqStart: 320, freqEnd: 145, duration: 0.065, gain: 0.16, type: 'triangle');
        break;
      case BoardSoundCue.capture:
        _tone(ctx, start: now, freqStart: 240, freqEnd: 78, duration: 0.105, gain: 0.24, type: 'triangle');
        _tone(ctx, start: now + 0.012, freqStart: 480, freqEnd: 190, duration: 0.045, gain: 0.10, type: 'sine');
        break;
      case BoardSoundCue.check:
        _tone(ctx, start: now, freqStart: 540, freqEnd: 720, duration: 0.13, gain: 0.18, type: 'sine');
        break;
      case BoardSoundCue.promote:
        _tone(ctx, start: now, freqStart: 523.25, freqEnd: 659.25, duration: 0.10, gain: 0.15, type: 'sine');
        _tone(ctx, start: now + 0.08, freqStart: 783.99, freqEnd: 1046.5, duration: 0.14, gain: 0.15, type: 'sine');
        break;
      case BoardSoundCue.end:
        _tone(ctx, start: now, freqStart: 440, freqEnd: 440, duration: 0.10, gain: 0.16, type: 'triangle');
        _tone(ctx, start: now + 0.09, freqStart: 554.37, freqEnd: 554.37, duration: 0.10, gain: 0.16, type: 'triangle');
        _tone(ctx, start: now + 0.18, freqStart: 659.25, freqEnd: 659.25, duration: 0.22, gain: 0.18, type: 'triangle');
        break;
    }
  } catch (_) {}
}

void _tone(
  web.AudioContext ctx, {
  required num start,
  required num freqStart,
  required num freqEnd,
  required num duration,
  required num gain,
  required String type,
}) {
  final osc = ctx.createOscillator();
  final amp = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freqStart, start);
  osc.frequency.exponentialRampToValueAtTime(freqEnd, start + duration);
  amp.gain.setValueAtTime(gain, start);
  amp.gain.exponentialRampToValueAtTime(0.001, start + duration);
  osc.connect(amp);
  amp.connect(ctx.destination);
  osc.start(start);
  osc.stop(start + duration + 0.01);
}

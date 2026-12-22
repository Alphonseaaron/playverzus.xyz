import 'dart:async';
import 'dart:js_interop';
// ignore: depend_on_referenced_packages
import 'package:web/web.dart' as web;
import 'vision_capture_stub.dart';

/// 100% Automatic Live AI Computer Vision Stream Capture (Zero manual file uploads).
/// Captures live keyframes directly from the player's active screen/window share
/// (`getDisplayMedia`) or live hardware camera (`getUserMedia`) and closes the
/// stream automatically once the live verification frames are sampled.
Future<VisionCaptureResult?> captureAutoLiveVisionPlatform({
  required AutoVisionSource source,
  int frameCount = 3,
  int intervalMs = 900,
}) async {
  final mediaDevices = web.window.navigator.mediaDevices;
  web.MediaStream? stream;

  try {
    if (source == AutoVisionSource.liveScreen) {
      stream = await mediaDevices
          .getDisplayMedia(web.DisplayMediaStreamOptions(video: true.toJS))
          .toDart;
    } else {
      stream = await mediaDevices
          .getUserMedia(web.MediaStreamConstraints(video: true.toJS))
          .toDart;
    }
  } catch (_) {
    return null;
  }

  final video = web.HTMLVideoElement()
    ..srcObject = stream
    ..muted = true
    ..playsInline = true;

  try {
    final ready = Completer<void>();
    video.addEventListener(
      'loadedmetadata',
      ((web.Event _) {
        if (!ready.isCompleted) ready.complete();
      }).toJS,
    );
    unawaited(video.play().toDart.then((_) {}, onError: (_) {}));
    await ready.future.timeout(const Duration(seconds: 6));

    final srcW = video.videoWidth > 0 ? video.videoWidth : 640;
    final srcH = video.videoHeight > 0 ? video.videoHeight : 360;
    final scale = srcW > 640 ? 640.0 / srcW : 1.0;
    final canvas = web.HTMLCanvasElement()
      ..width = (srcW * scale).round()
      ..height = (srcH * scale).round();
    final ctx = canvas.getContext('2d') as web.CanvasRenderingContext2D?;
    if (ctx == null) return null;

    final frames = <String>[];
    final safeCount = frameCount.clamp(1, 5);
    for (var i = 0; i < safeCount; i++) {
      if (i > 0) {
        await Future<void>.delayed(Duration(milliseconds: intervalMs));
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      final jpeg = canvas.toDataURL('image/jpeg', 0.78.toJS);
      if (jpeg.isNotEmpty) frames.add(jpeg);
    }

    if (frames.isEmpty) return null;
    return VisionCaptureResult(frames: frames, source: source);
  } catch (_) {
    return null;
  } finally {
    try {
      final tracks = stream.getTracks().toDart;
      for (final track in tracks) {
        track.stop();
      }
    } catch (_) {}
    video.srcObject = null;
  }
}

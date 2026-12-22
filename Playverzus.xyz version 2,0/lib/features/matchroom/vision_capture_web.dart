import 'dart:async';
import 'dart:js_interop';
// ignore: depend_on_referenced_packages
import 'package:web/web.dart' as web;
import 'vision_capture_stub.dart';

/// HTML5 camera / video / screenshot picker that samples 3 compressed JPEG
/// keyframes directly on-device when a video clip is chosen, keeping mobile
/// uploads fast (< 200KB) while feeding multi-frame computer vision analysis.
Future<VisionCaptureResult?> pickVisionMediaPlatform() async {
  final completer = Completer<VisionCaptureResult?>();
  final input = web.HTMLInputElement()
    ..type = 'file'
    ..accept = 'image/*,video/*';

  void finish(VisionCaptureResult? value) {
    if (!completer.isCompleted) {
      completer.complete(value);
    }
  }

  input.addEventListener(
    'change',
    ((web.Event _) {
      unawaited(_handleSelectedFile(input, finish));
    }).toJS,
  );

  input.addEventListener(
    'cancel',
    ((web.Event _) {
      finish(null);
    }).toJS,
  );

  input.click();
  return completer.future.timeout(
    const Duration(minutes: 2),
    onTimeout: () => null,
  );
}

Future<void> _handleSelectedFile(
  web.HTMLInputElement input,
  void Function(VisionCaptureResult?) finish,
) async {
  final files = input.files;
  if (files == null || files.length == 0) {
    finish(null);
    return;
  }
  final file = files.item(0);
  if (file == null) {
    finish(null);
    return;
  }

  final mime = file.type.toLowerCase();
  if (mime.startsWith('video/')) {
    try {
      final frames = await _extractVideoKeyframes(file);
      if (frames.isNotEmpty) {
        finish(VisionCaptureResult(
          frames: frames,
          fileName: file.name,
          isVideo: true,
        ));
        return;
      }
    } catch (_) {}

    // Fallback to direct video base64 if file is compact (< 10MB)
    if (file.size <= 10 * 1024 * 1024) {
      final dataUrl = await _readFileAsDataUrl(file);
      if (dataUrl != null) {
        finish(VisionCaptureResult(
          videoBase64: dataUrl,
          videoMimeType: mime.isNotEmpty ? mime : 'video/mp4',
          fileName: file.name,
          isVideo: true,
        ));
        return;
      }
    }
    finish(null);
    return;
  }

  final dataUrl = await _readFileAsDataUrl(file);
  if (dataUrl == null) {
    finish(null);
    return;
  }
  finish(VisionCaptureResult(
    frames: [dataUrl],
    fileName: file.name,
    isVideo: false,
  ));
}

Future<String?> _readFileAsDataUrl(web.File file) {
  final c = Completer<String?>();
  final reader = web.FileReader();
  reader.addEventListener(
    'load',
    ((web.Event _) {
      final result = reader.result;
      if (!c.isCompleted) {
        c.complete(
          result != null && result.isA<JSString>()
              ? (result as JSString).toDart
              : null,
        );
      }
    }).toJS,
  );
  reader.addEventListener(
    'error',
    ((web.Event _) {
      if (!c.isCompleted) c.complete(null);
    }).toJS,
  );
  reader.readAsDataURL(file);
  return c.future;
}

Future<List<String>> _extractVideoKeyframes(web.File file) async {
  final url = web.URL.createObjectURL(file);
  final video = web.HTMLVideoElement()
    ..src = url
    ..muted = true
    ..playsInline = true
    ..preload = 'auto';

  try {
    final metaReady = Completer<void>();
    video.addEventListener(
      'loadedmetadata',
      ((web.Event _) {
        if (!metaReady.isCompleted) metaReady.complete();
      }).toJS,
    );
    video.addEventListener(
      'error',
      ((web.Event _) {
        if (!metaReady.isCompleted) metaReady.completeError('video_load_error');
      }).toJS,
    );
    video.load();
    await metaReady.future.timeout(const Duration(seconds: 8));

    final duration = video.duration;
    if (duration.isNaN || duration.isInfinite || duration <= 0) {
      return const [];
    }

    final srcW = video.videoWidth > 0 ? video.videoWidth : 640;
    final srcH = video.videoHeight > 0 ? video.videoHeight : 360;
    final scale = srcW > 640 ? 640.0 / srcW : 1.0;
    final canvas = web.HTMLCanvasElement()
      ..width = (srcW * scale).round()
      ..height = (srcH * scale).round();
    final ctx = canvas.getContext('2d') as web.CanvasRenderingContext2D?;
    if (ctx == null) return const [];

    final stamps = <double>[
      (duration * 0.10).clamp(0.05, duration),
      (duration * 0.50).clamp(0.10, duration),
      (duration * 0.90).clamp(0.15, duration),
    ];

    final frames = <String>[];
    for (final ts in stamps) {
      final seeked = Completer<void>();
      video.addEventListener(
        'seeked',
        ((web.Event _) {
          if (!seeked.isCompleted) seeked.complete();
        }).toJS,
      );
      video.currentTime = ts;
      await seeked.future.timeout(const Duration(seconds: 4));
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      final jpeg = canvas.toDataURL('image/jpeg', 0.78.toJS);
      if (jpeg.isNotEmpty) frames.add(jpeg);
    }
    return frames;
  } finally {
    web.URL.revokeObjectURL(url);
  }
}

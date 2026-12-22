import 'vision_capture_stub.dart';
import 'vision_capture_stub.dart'
    if (dart.library.js_interop) 'vision_capture_web.dart' as platform;

export 'vision_capture_stub.dart' show AutoVisionSource, VisionCaptureResult;

/// Automatic Live AI Computer Vision stream sampler (never opens a file picker
/// or accepts manual video/image uploads).
class VisionCapture {
  static Future<VisionCaptureResult?> captureLiveScreen({
    int frameCount = 3,
    int intervalMs = 800,
  }) {
    return platform.captureAutoLiveVisionPlatform(
      source: AutoVisionSource.liveScreen,
      frameCount: frameCount,
      intervalMs: intervalMs,
    );
  }

  static Future<VisionCaptureResult?> captureLiveCamera({
    int frameCount = 3,
    int intervalMs = 1200,
  }) {
    return platform.captureAutoLiveVisionPlatform(
      source: AutoVisionSource.liveCamera,
      frameCount: frameCount,
      intervalMs: intervalMs,
    );
  }
}

import 'vision_capture_stub.dart';
import 'vision_capture_stub.dart'
    if (dart.library.js_interop) 'vision_capture_web.dart' as platform;

export 'vision_capture_stub.dart' show VisionCaptureResult;

class VisionCapture {
  static Future<VisionCaptureResult?> pickMedia() {
    return platform.pickVisionMediaPlatform();
  }
}

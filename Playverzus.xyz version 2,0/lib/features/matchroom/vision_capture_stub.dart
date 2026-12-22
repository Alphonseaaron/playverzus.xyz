enum AutoVisionSource { liveScreen, liveCamera }

class VisionCaptureResult {
  final List<String> frames;
  final AutoVisionSource source;

  const VisionCaptureResult({
    this.frames = const [],
    this.source = AutoVisionSource.liveScreen,
  });
}

Future<VisionCaptureResult?> captureAutoLiveVisionPlatform({
  required AutoVisionSource source,
  int frameCount = 3,
  int intervalMs = 900,
}) async {
  return null;
}

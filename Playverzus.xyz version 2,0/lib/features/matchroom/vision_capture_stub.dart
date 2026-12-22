class VisionCaptureResult {
  final List<String> frames;
  final String? videoBase64;
  final String? videoMimeType;
  final String fileName;
  final bool isVideo;

  const VisionCaptureResult({
    this.frames = const [],
    this.videoBase64,
    this.videoMimeType,
    required this.fileName,
    required this.isVideo,
  });
}

Future<VisionCaptureResult?> pickVisionMediaPlatform() async {
  return null;
}

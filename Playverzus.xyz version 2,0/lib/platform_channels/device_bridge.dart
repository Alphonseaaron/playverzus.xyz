import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';
import '../core/catalog/official_games.dart';
import 'web_bridge.dart';

enum DeviceCaptureMode {
  nativeAndroidService,
  nativeIosReplayKit,
  nativeDesktopWindowLock,
  webMonitorAutoLock,
  mobileWebSnapshot,
  consoleStreamSync,
}

class DeviceCapabilities {
  final String osLabel;
  final String platformKey;
  final bool supportsNativeGameScan;
  final bool isWeb;
  final DeviceCaptureMode recommendedMode;
  final String modeTitle;
  final String modeDescription;

  const DeviceCapabilities({
    required this.osLabel,
    required this.platformKey,
    required this.supportsNativeGameScan,
    required this.isWeb,
    required this.recommendedMode,
    required this.modeTitle,
    required this.modeDescription,
  });
}

class DeviceFingerprint {
  final String fingerprintId;
  final String deviceModel;
  final String osVersion;
  final bool hardwareAttested;
  final DateTime capturedAt;

  const DeviceFingerprint({
    required this.fingerprintId,
    required this.deviceModel,
    required this.osVersion,
    required this.hardwareAttested,
    required this.capturedAt,
  });

  String get shortCode => fingerprintId.length > 18
      ? fingerprintId.substring(0, 18)
      : fingerprintId;
}

class AutoLaunchResult {
  final bool launched;
  final String channelLabel;
  final String? targetUri;

  const AutoLaunchResult({
    required this.launched,
    required this.channelLabel,
    this.targetUri,
  });
}

class DetectedDeviceApp {
  final String name;
  final String source;
  final String identifier;
  final String? matchedGameId;

  const DetectedDeviceApp({
    required this.name,
    required this.source,
    this.identifier = '',
    this.matchedGameId,
  });

  bool get isMatchedOnPlatform =>
      matchedGameId != null && matchedGameId!.isNotEmpty;

  Map<String, dynamic> toJson() => {
        'name': name,
        'source': source,
        if (identifier.isNotEmpty) 'identifier': identifier,
        if (matchedGameId != null) 'matchedGameId': matchedGameId,
      };

  factory DetectedDeviceApp.fromJson(Map<String, dynamic> json) {
    return DetectedDeviceApp(
      name: (json['name'] ?? '').toString(),
      source: (json['source'] ?? 'Device').toString(),
      identifier: (json['identifier'] ?? '').toString(),
      matchedGameId: json['matchedGameId']?.toString(),
    );
  }
}

class DeviceGameScanResult {
  final List<DetectedDeviceApp> detectedOnDevice;
  final List<String> matchedPlatformGameIds;
  final String scanMethodLabel;
  final bool supportedOnRuntime;
  final bool wasCancelled;

  const DeviceGameScanResult({
    required this.detectedOnDevice,
    required this.matchedPlatformGameIds,
    required this.scanMethodLabel,
    this.supportedOnRuntime = true,
    this.wasCancelled = false,
  });
}

/// Unified Cross-Platform Native & Web Bridge for:
/// - Deterministic Device Fingerprinting on first registration / sign-in
/// - Android PackageManager / Desktop installed-game scanning against 21 featured games
/// - Synchronized Force Auto-Launch when both sides are Ready (last button pressed)
/// - Background HUD Verification & High-Priority Live Match OS Notifications
class DeviceBridge {
  static const MethodChannel _channel =
      MethodChannel('xyz.playverzus.v2/device_bridge');

  /// Identifies the visitor's real operating system key across Web & Native:
  /// `'windows'`, `'macos'`, `'android'`, `'ios'`, or `'linux'`.
  static String detectVisitorPlatformKey() {
    if (kIsWeb) {
      return detectWebOsKey();
    }
    switch (defaultTargetPlatform) {
      case TargetPlatform.android:
        return 'android';
      case TargetPlatform.iOS:
        return 'ios';
      case TargetPlatform.macOS:
        return 'macos';
      case TargetPlatform.linux:
        return 'linux';
      default:
        return 'windows';
    }
  }

  /// True when the user is running a native mobile/desktop build OR an installed standalone PWA.
  static bool isRunningInstalledApp() {
    if (!kIsWeb) return true;
    return isRunningStandaloneApp();
  }

  /// Concise, device-tailored companion download button label.
  static String recommendedAppActionLabel() {
    switch (detectVisitorPlatformKey()) {
      case 'android':
        return 'Download Android App (.apk)';
      case 'ios':
        return 'Get iOS App';
      case 'macos':
        return 'Download macOS App (.dmg)';
      case 'linux':
        return 'Download Linux App';
      default:
        return 'Download Windows PC App';
    }
  }

  static DeviceCapabilities detectCapabilities() {
    if (kIsWeb) {
      final osKey = detectWebOsKey();
      final isMobileTarget = osKey == 'android' || osKey == 'ios';
      if (isMobileTarget) {
        return DeviceCapabilities(
          osLabel: osKey == 'ios' ? 'iOS Mobile Web' : 'Android Mobile Web',
          platformKey: osKey,
          supportsNativeGameScan: false,
          isWeb: true,
          recommendedMode: DeviceCaptureMode.mobileWebSnapshot,
          modeTitle: 'Mobile Web Match Sync',
          modeDescription:
              'Quick match confirmation in mobile browser, or install the mobile app for instant launches.',
        );
      }
      final desktopLabel = switch (osKey) {
        'macos' => 'macOS Desktop Browser',
        'linux' => 'Linux Desktop Browser',
        _ => 'Windows PC Browser',
      };
      return DeviceCapabilities(
        osLabel: desktopLabel,
        platformKey: osKey,
        supportsNativeGameScan: false,
        isWeb: true,
        recommendedMode: DeviceCaptureMode.webMonitorAutoLock,
        modeTitle: 'Browser Match Sync',
        modeDescription:
            'Automatic match verification and instant Ready & winner settlement directly in your browser.',
      );
    }

    switch (defaultTargetPlatform) {
      case TargetPlatform.android:
        return const DeviceCapabilities(
          osLabel: 'Android Native App',
          platformKey: 'android',
          supportsNativeGameScan: true,
          isWeb: false,
          recommendedMode: DeviceCaptureMode.nativeAndroidService,
          modeTitle: 'Android Auto-Sync',
          modeDescription:
              'Auto-detects installed mobile games, launches on Ready, and pushes live match alerts.',
        );
      case TargetPlatform.iOS:
        return const DeviceCapabilities(
          osLabel: 'iPhone / iPad Native App',
          platformKey: 'ios',
          supportsNativeGameScan: true,
          isWeb: false,
          recommendedMode: DeviceCaptureMode.nativeIosReplayKit,
          modeTitle: 'iOS Auto-Sync',
          modeDescription:
              'Seamless iOS match verification and instant payout alerts.',
        );
      case TargetPlatform.windows:
      case TargetPlatform.macOS:
      case TargetPlatform.linux:
        return DeviceCapabilities(
          osLabel: defaultTargetPlatform == TargetPlatform.macOS
              ? 'macOS Desktop App'
              : 'Windows Gaming PC',
          platformKey: defaultTargetPlatform == TargetPlatform.macOS
              ? 'macos'
              : 'windows',
          supportsNativeGameScan: true,
          isWeb: false,
          recommendedMode: DeviceCaptureMode.nativeDesktopWindowLock,
          modeTitle: 'Desktop Companion Sync',
          modeDescription:
              'Launches supported matches on Ready and confirms final results automatically.',
        );
      default:
        return const DeviceCapabilities(
          osLabel: 'Universal Client',
          platformKey: 'other',
          supportsNativeGameScan: false,
          isWeb: false,
          recommendedMode: DeviceCaptureMode.consoleStreamSync,
          modeTitle: 'Console Match Sync',
          modeDescription:
              'Play console matches and track your results and payouts directly from your account.',
        );
    }
  }

  /// Collects a deterministic hardware/browser Device Fingerprint on registration.
  static Future<DeviceFingerprint> collectDeviceFingerprint() async {
    final caps = detectCapabilities();
    if (!kIsWeb) {
      try {
        final raw = await _channel
            .invokeMapMethod<String, dynamic>('getDeviceFingerprint');
        if (raw != null && (raw['fingerprint'] as String?)?.isNotEmpty == true) {
          return DeviceFingerprint(
            fingerprintId: raw['fingerprint'] as String,
            deviceModel: (raw['deviceModel'] as String?) ?? caps.osLabel,
            osVersion: (raw['osVersion'] as String?) ?? caps.platformKey,
            hardwareAttested: (raw['hardwareAttested'] as bool?) ?? true,
            capturedAt: DateTime.now(),
          );
        }
      } catch (_) {}
    }

    // Deterministic cross-platform fingerprint digest (Web / Desktop / iOS)
    final signals = kIsWeb
        ? collectWebFingerprintSignals()
        : '${caps.platformKey}|${caps.osLabel}|${DateTime.now().timeZoneOffset.inMinutes}';
    final digest = _deterministicHex16('playverzus-v2|$signals');
    final prefix = kIsWeb ? 'PVZ-WEB' : 'PVZ-${caps.platformKey.toUpperCase()}';

    return DeviceFingerprint(
      fingerprintId: '$prefix-$digest',
      deviceModel: caps.osLabel,
      osVersion: kIsWeb ? 'Browser Runtime' : caps.platformKey.toUpperCase(),
      hardwareAttested: !kIsWeb,
      capturedAt: DateTime.now(),
    );
  }

  /// Inspects live browser Notification permission state (`'granted'`, `'denied'`, `'default'`).
  static String getNotificationPermissionState() {
    if (kIsWeb) {
      return getWebNotificationPermissionState();
    }
    return 'default';
  }

  /// Queries real OS notification authorization asynchronously across Web & native builds.
  static Future<String> fetchNotificationPermissionState() async {
    if (kIsWeb) {
      return getWebNotificationPermissionState();
    }
    try {
      final state = await _channel.invokeMethod<String>(
        'getNotificationPermissionState',
      );
      if (state != null && state.isNotEmpty) return state;
    } catch (_) {}
    return 'default';
  }

  /// Whether this runtime supports real screen/window sharing for live match verification.
  static bool supportsLiveScreenShare() {
    if (!kIsWeb) return true;
    final osKey = detectWebOsKey();
    return osKey != 'android' && osKey != 'ios';
  }

  /// Requests real OS notification permission without silently faking approval.
  static Future<bool> requestNotificationPermission() async {
    if (kIsWeb) {
      return requestWebNotificationPermission();
    }
    try {
      final ok = await _channel.invokeMethod<bool>(
        'requestNotificationPermission',
      );
      return ok ?? false;
    } catch (_) {
      return false;
    }
  }

  /// Requests real OS Screen/Window Share permission (`getDisplayMedia` on Web
  /// or native OS MediaProjection/ScreenCapture). Returns true ONLY if user grants access.
  static Future<bool> requestScreenCapturePermission() async {
    if (kIsWeb) {
      return requestWebDisplayCapturePermission();
    }
    try {
      final ok =
          await _channel.invokeMethod<bool>('requestCapturePermission');
      return ok ?? false;
    } catch (_) {
      return false;
    }
  }

  static bool get hasWebFolderScanner => kIsWeb && hasWebDirectoryScanner();

  static const Map<String, List<String>> _aliasKeywordsByGameId = {
    'cs2': ['counter-strike 2', 'counter strike 2', 'counter-strike global offensive', 'cs2'],
    'eafc': ['ea sports fc 27', 'ea sports fc 26', 'ea sports fc 25', 'ea sports fc 24', 'fc 27', 'fc 26', 'fc 25'],
    'eafcm': ['fc mobile', 'ea sports fc mobile', 'fifa mobile', 'com.ea.gp.fifamobile'],
    'rl': ['rocket league', 'rocketleague'],
    'val': ['valorant'],
    'dota2': ['dota 2', 'dota2'],
    'cod': ['call of duty', 'warzone', 'modern warfare'],
    'fortnite': ['fortnite', 'com.epicgames.fortnite'],
    'tekken8': ['tekken 8', 'tekken8', 'polaris-win64'],
    'mk11': ['mortal kombat 11', 'mk11'],
    'chess': ['chess.com', 'com.chess'],
    'apex': ['apex legends', 'r5apex'],
    'marvelrivals': ['marvel rivals', 'marvelrivals'],
    'lol': ['league of legends', 'leagueoflegends'],
    'mlbb': ['mobile legends', 'bang bang', 'com.mobile.legends'],
    'subway': ['subway surfers', 'subwaysurf', 'com.kiloo.subwaysurf'],
    'pubgm': ['pubg mobile', 'com.tencent.ig'],
    'pubgpc': ['pubg: battlegrounds', 'pubg battlegrounds', 'playerunknown', 'tslgame'],
    'efootballm': ['efootball mobile', 'pes mobile', 'jp.konami.pesam'],
    'efootball': ['efootball'],
    '8ballpool': ['8 ball pool', 'eightballpool', 'com.miniclip.eightballpool'],
  };

  static String _normalizeForMatch(String raw) {
    return raw
        .toLowerCase()
        .replaceAll(RegExp(r'\.(exe|app|acf|apk)$'), '')
        .replaceAll(RegExp(r'[^a-z0-9]+'), ' ')
        .trim();
  }

  static String? _matchAppToPlatformGame(
    String rawName,
    String rawId,
    String? preMatchedId,
    List<OfficialGame> platformGames,
  ) {
    final validIds = platformGames.map((g) => g.id).toSet();
    if (preMatchedId != null && validIds.contains(preMatchedId)) {
      return preMatchedId;
    }

    final normName = _normalizeForMatch(rawName);
    final rawLower = rawName.toLowerCase().trim();
    final idLower = rawId.toLowerCase().trim();
    final normId = _normalizeForMatch(rawId);

    for (final g in platformGames) {
      final pkg = g.androidPackageId?.toLowerCase().trim();
      if (pkg != null && pkg.isNotEmpty && (idLower == pkg || rawLower == pkg)) {
        return g.id;
      }

      final proc = g.windowsProcessName?.toLowerCase().trim();
      if (proc != null && proc.isNotEmpty) {
        final procStem = proc.replaceAll(RegExp(r'\.exe$'), '');
        if (rawLower == proc ||
            rawLower == procStem ||
            idLower == proc ||
            normName == _normalizeForMatch(procStem)) {
          return g.id;
        }
      }

      final gDisplay = _normalizeForMatch(g.displayName);
      final gShort = _normalizeForMatch(g.shortName);
      if (gDisplay.isNotEmpty &&
          (normName == gDisplay ||
              normName.contains(gDisplay) ||
              (normName.length >= 4 && gDisplay == normName))) {
        return g.id;
      }
      if (gShort.length >= 3 && (normName == gShort || normId == gShort)) {
        return g.id;
      }

      // Skip false positive matching "efootball" against "efootball mobile" unless platform matches
      final aliases = _aliasKeywordsByGameId[g.id];
      if (aliases != null) {
        for (final kw in aliases) {
          if (kw == 'efootball' && normName.contains('mobile')) continue;
          final kwNorm = _normalizeForMatch(kw);
          if (rawLower == kw ||
              idLower == kw ||
              (kwNorm.isNotEmpty &&
                  (normName == kwNorm ||
                      (kwNorm.length >= 5 && normName.contains(kwNorm))))) {
            return g.id;
          }
        }
      }

      // Check developer launch URIs or package schemes
      final uri = g.effectiveLaunchUri?.toLowerCase() ?? '';
      if (idLower.isNotEmpty && uri.contains(idLower)) {
        return g.id;
      }
    }
    return null;
  }

  /// Cross-matches an arbitrary list of device-detected games against the platform catalog,
  /// returning annotated device apps plus the unique matched platform game IDs (`Device ∩ Platform`).
  static ({
    List<DetectedDeviceApp> annotatedApps,
    List<String> matchedPlatformIds,
  }) crossMatchDeviceApps(
    List<DetectedDeviceApp> rawApps,
    List<OfficialGame> platformGames,
  ) {
    final annotated = <DetectedDeviceApp>[];
    final matchedSet = <String>{};

    for (final app in rawApps) {
      final matchedId = _matchAppToPlatformGame(
        app.name,
        app.identifier,
        app.matchedGameId,
        platformGames,
      );
      if (matchedId != null) {
        matchedSet.add(matchedId);
      }
      annotated.add(
        DetectedDeviceApp(
          name: app.name,
          source: app.source,
          identifier: app.identifier,
          matchedGameId: matchedId,
        ),
      );
    }

    // Put cross-matched titles first inside the detected-on-device list
    annotated.sort((a, b) {
      final am = a.isMatchedOnPlatform ? 0 : 1;
      final bm = b.isMatchedOnPlatform ? 0 : 1;
      if (am != bm) return am.compareTo(bm);
      return a.name.toLowerCase().compareTo(b.name.toLowerCase());
    });

    return (
      annotatedApps: annotated,
      matchedPlatformIds: matchedSet.toList(),
    );
  }

  static Map<String, String> _buildTargetPackageMap(List<OfficialGame> games) {
    final packageMap = <String, String>{};
    for (final game in games) {
      if (!kIsWeb &&
          defaultTargetPlatform == TargetPlatform.android &&
          game.androidPackageId != null) {
        packageMap[game.id] = game.androidPackageId!;
      } else if (!kIsWeb && defaultTargetPlatform == TargetPlatform.iOS) {
        final uri = game.effectiveLaunchUri;
        if (uri != null) {
          packageMap[game.id] = uri;
        }
      } else if (game.windowsProcessName != null) {
        packageMap[game.id] = game.windowsProcessName!;
      } else if (game.effectiveLaunchUri != null) {
        packageMap[game.id] = game.effectiveLaunchUri!;
      }
    }
    return packageMap;
  }

  /// Scans installed games on the device FIRST, then cross-matches against [platformGames]
  /// so ONLY games installed on BOTH the device and Playverzus remain in [matchedPlatformGameIds].
  static Future<DeviceGameScanResult> scanDeviceAndCrossMatch(
    List<OfficialGame> platformGames,
  ) async {
    final caps = detectCapabilities();
    if (kIsWeb) {
      return DeviceGameScanResult(
        detectedOnDevice: const [],
        matchedPlatformGameIds: const [],
        scanMethodLabel: hasWebFolderScanner
            ? 'Browser Game Folder Scan'
            : 'Browser Session',
        supportedOnRuntime: hasWebFolderScanner,
      );
    }

    final targets = _buildTargetPackageMap(platformGames);
    final rawApps = <DetectedDeviceApp>[];

    try {
      final detailed = await _channel.invokeListMethod<dynamic>(
        'scanInstalledAppsDetailed',
        {'targets': targets},
      );
      if (detailed != null) {
        for (final entry in detailed) {
          if (entry is Map) {
            final name = (entry['name'] ?? '').toString().trim();
            if (name.isEmpty) continue;
            rawApps.add(
              DetectedDeviceApp(
                name: name,
                source: (entry['source'] ?? caps.osLabel).toString(),
                identifier: (entry['identifier'] ?? '').toString(),
                matchedGameId: entry['matchedGameId']?.toString(),
              ),
            );
          }
        }
      }
    } catch (_) {}

    // Fallback to legacy scanInstalledGames if detailed channel returned nothing
    if (rawApps.isEmpty) {
      final legacyIds = await scanInstalledGames();
      for (final id in legacyIds) {
        final game = platformGames.cast<OfficialGame?>().firstWhere(
              (g) => g?.id == id,
              orElse: () => null,
            );
        rawApps.add(
          DetectedDeviceApp(
            name: game?.displayName ?? id.toUpperCase(),
            source: caps.osLabel,
            identifier: game?.androidPackageId ?? game?.windowsProcessName ?? id,
            matchedGameId: id,
          ),
        );
      }
    }

    final matched = crossMatchDeviceApps(rawApps, platformGames);
    return DeviceGameScanResult(
      detectedOnDevice: matched.annotatedApps,
      matchedPlatformGameIds: matched.matchedPlatformIds,
      scanMethodLabel: '${caps.osLabel} Auto-Scan',
      supportedOnRuntime: true,
    );
  }

  /// Desktop Browser Game Folder Scan (`showDirectoryPicker`) followed by cross-matching
  /// against [platformGames].
  static Future<DeviceGameScanResult> pickWebFolderAndCrossMatch(
    List<OfficialGame> platformGames,
  ) async {
    if (!kIsWeb || !hasWebDirectoryScanner()) {
      return const DeviceGameScanResult(
        detectedOnDevice: [],
        matchedPlatformGameIds: [],
        scanMethodLabel: 'Browser Folder Picker Unavailable',
        supportedOnRuntime: false,
      );
    }
    try {
      final rawJson = await pickAndScanWebGameDirectory();
      final decoded = jsonDecode(rawJson) as Map<String, dynamic>;
      if (decoded['ok'] != true) {
        final reason = (decoded['reason'] ?? '').toString();
        return DeviceGameScanResult(
          detectedOnDevice: const [],
          matchedPlatformGameIds: const [],
          scanMethodLabel: 'Selected Folder Scan',
          supportedOnRuntime: reason != 'unsupported',
          wasCancelled: reason == 'cancelled',
        );
      }

      final rawItems = (decoded['items'] as List<dynamic>? ?? const []);
      final rawApps = rawItems
          .whereType<Map>()
          .map(
            (m) => DetectedDeviceApp(
              name: (m['name'] ?? '').toString(),
              source: (m['source'] ?? 'Selected Folder').toString(),
            ),
          )
          .where((a) => a.name.trim().isNotEmpty)
          .toList();

      final matched = crossMatchDeviceApps(rawApps, platformGames);
      final folderName = (decoded['folderName'] ?? 'Game Folder').toString();
      return DeviceGameScanResult(
        detectedOnDevice: matched.annotatedApps,
        matchedPlatformGameIds: matched.matchedPlatformIds,
        scanMethodLabel: 'Folder: $folderName',
        supportedOnRuntime: true,
      );
    } catch (_) {
      return const DeviceGameScanResult(
        detectedOnDevice: [],
        matchedPlatformGameIds: [],
        scanMethodLabel: 'Selected Folder Scan',
        supportedOnRuntime: true,
      );
    }
  }

  /// Queries native OS for installed Playverzus-supported featured games.
  /// Returns matching canonical game IDs (e.g., ['eafcm', 'pubgm', '8ballpool']).
  static Future<List<String>> scanInstalledGames() async {
    if (kIsWeb) return const [];
    try {
      final packageMap = _buildTargetPackageMap(officialGames);
      final result = await _channel.invokeMethod<List<dynamic>>(
        'scanInstalledGames',
        {'targets': packageMap},
      );
      if (result != null) {
        return result.map((e) => e.toString()).toList();
      }
    } catch (_) {
      // Graceful fallback when running in dev harness before native build
    }
    return const [];
  }

  /// Arms native background verification & persistent live status notification.
  static Future<bool> startNativeCapture({
    required String matchId,
    required String gameId,
    String? gameTitle,
    String? roomCode,
  }) async {
    if (kIsWeb) return true;
    try {
      final ok = await _channel.invokeMethod<bool>('startNativeCapture', {
        'matchId': matchId,
        'gameId': gameId,
        'gameTitle': gameTitle ?? findOfficialGameById(gameId).displayName,
        'roomCode': roomCode ?? 'LIVE',
      });
      return ok ?? true;
    } catch (_) {
      return true;
    }
  }

  /// Fetches the latest compressed JPEG base64 viewport snapshot from native Android
  /// MediaProjection or Web getDisplayMedia without re-prompting.
  static Future<String?> captureLatestFrameBase64() async {
    if (kIsWeb) {
      return captureWebDisplayFrameBase64();
    }
    try {
      final raw = await _channel.invokeMethod<String>('getLatestCapturedFrame');
      if (raw != null && raw.trim().isNotEmpty) {
        return raw.trim();
      }
    } catch (_) {}
    return null;
  }

  static Future<void> stopNativeCapture() async {
    if (kIsWeb) {
      stopWebDisplayCapture();
      return;
    }
    try {
      await _channel.invokeMethod<void>('stopNativeCapture');
    } catch (_) {}
  }

  /// Sends a high-priority OS background notification while the player is inside the game.
  static Future<bool> sendLiveMatchNotification({
    required String title,
    required String body,
    bool ongoing = false,
  }) async {
    if (kIsWeb) {
      return sendWebOsNotification(title: title, body: body);
    }
    try {
      final ok = await _channel.invokeMethod<bool>('sendMatchNotification', {
        'title': title,
        'body': body,
        'ongoing': ongoing,
      });
      return ok ?? false;
    } catch (_) {
      return false;
    }
  }

  /// Force auto-launches the featured game immediately when both sides press Ready.
  static Future<AutoLaunchResult> forceAutoLaunchGame(
    OfficialGame game, {
    required String matchId,
  }) async {
    final uriStr = game.effectiveLaunchUri;

    // 1. Native Android PackageManager / Desktop MethodChannel launch
    if (!kIsWeb) {
      try {
        final ok = await _channel.invokeMethod<bool>('launchGame', {
          'gameId': game.id,
          'matchId': matchId,
          'androidPackageId': game.androidPackageId,
          'windowsProcessName': game.windowsProcessName,
          'launchUri': uriStr,
        });
        if (ok == true) {
          return AutoLaunchResult(
            launched: true,
            channelLabel: defaultTargetPlatform == TargetPlatform.android
                ? 'Android PackageManager Auto-Launch'
                : 'Native Desktop Auto-Launch',
            targetUri: game.androidPackageId ?? uriStr,
          );
        }
      } catch (_) {}
    }

    // 2. Cross-platform deep-link / Steam / Epic / Riot / Mobile / Web Arena launch
    if (uriStr != null && uriStr.isNotEmpty) {
      String targetLaunch = uriStr;
      if (uriStr.startsWith('android-app://') &&
          kIsWeb &&
          detectVisitorPlatformKey() == 'android' &&
          game.androidPackageId != null) {
        targetLaunch =
            'intent://#Intent;package=${game.androidPackageId};end';
      }
      if (!targetLaunch.startsWith('android-app://')) {
        try {
          final uri = Uri.parse(targetLaunch);
          if (await canLaunchUrl(uri)) {
            final launched = await launchUrl(
              uri,
              mode: LaunchMode.externalApplication,
            );
            if (launched) {
              return AutoLaunchResult(
                launched: true,
                channelLabel: 'Launcher Protocol Deep-Link',
                targetUri: targetLaunch,
              );
            }
          }
        } catch (_) {}
      }
    }

    // 3. Fallback: Background Watch Mode armed cleanly while user switches into game
    return AutoLaunchResult(
      launched: false,
      channelLabel: 'Background Auto-Watch Armed',
      targetUri: uriStr ?? game.androidPackageId,
    );
  }

  /// Backward-compatible single-tap manual launcher wrapper.
  static Future<bool> launchInstalledGame(OfficialGame game) async {
    final res = await forceAutoLaunchGame(game, matchId: 'manual_launch');
    return res.launched;
  }

  /// Pure-Dart 64-bit FNV-1a + Murmur-style avalanche hex digest (16 uppercase hex chars).
  static String _deterministicHex16(String input) {
    int h1 = 0x811c9dc5;
    int h2 = 0x9e3779b9;
    for (final code in input.codeUnits) {
      h1 ^= code;
      h1 = (h1 * 0x01000193) & 0xFFFFFFFF;
      h2 ^= (code + (h1 >> 3));
      h2 = (h2 * 0x85ebca6b) & 0xFFFFFFFF;
    }
    final p1 = h1.toRadixString(16).padLeft(8, '0').toUpperCase();
    final p2 = h2.toRadixString(16).padLeft(8, '0').toUpperCase();
    return '${p1.substring(0, 4)}-${p1.substring(4, 8)}-${p2.substring(0, 4)}-${p2.substring(4, 8)}';
  }
}

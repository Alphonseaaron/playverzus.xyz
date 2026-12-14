import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import '../catalog/official_games.dart';
import '../network/api_client.dart';
import '../network/friendly_errors.dart';
import '../../platform_channels/device_bridge.dart';

enum WalletPlayMode { realCash, demoPoints }

enum PaymentGatewayMode { kopokopo, crossmint }

enum ToastTone { info, success, matchEvent, warning, error }

class FrostedToast {
  final String id;
  final String title;
  final String? body;
  final ToastTone tone;
  final DateTime createdAt;

  FrostedToast({
    required this.id,
    required this.title,
    this.body,
    this.tone = ToastTone.info,
    DateTime? createdAt,
  }) : createdAt = createdAt ?? DateTime.now();
}

class ToastNotifier extends StateNotifier<List<FrostedToast>> {
  ToastNotifier() : super(const []);

  void show(
    String title, {
    String? body,
    ToastTone tone = ToastTone.info,
    Duration duration = const Duration(seconds: 4),
  }) {
    HapticFeedback.lightImpact();
    final safeTitle = (tone == ToastTone.error || tone == ToastTone.warning)
        ? FriendlyError.fromText(title, fallback: title)
        : title;
    final safeBody = (body != null &&
            (tone == ToastTone.error || tone == ToastTone.warning))
        ? FriendlyError.fromText(body, fallback: body)
        : body;
    final id = '${DateTime.now().microsecondsSinceEpoch}';
    final toast = FrostedToast(
      id: id,
      title: safeTitle,
      body: safeBody,
      tone: tone,
    );
    state = [toast, ...state].take(3).toList();
    Future.delayed(duration, () => dismiss(id));
  }

  void dismiss(String id) {
    state = state.where((t) => t.id != id).toList();
  }
}

final toastProvider =
    StateNotifierProvider<ToastNotifier, List<FrostedToast>>((ref) {
  return ToastNotifier();
});

/// Global Active Game State (Scoped per logged-in userId — never bleeds across accounts)
class ActiveGameNotifier extends StateNotifier<OfficialGame> {
  ActiveGameNotifier() : super(findOfficialGameById('eafc'));

  String _userId = '';

  String get _storageKey => 'playverzus_v2_active_game_$_userId';

  Future<void> bindToUser(String userId) async {
    _userId = userId;
    if (userId.isEmpty) {
      state = findOfficialGameById('eafc');
      return;
    }
    try {
      final prefs = await SharedPreferences.getInstance();
      final saved = prefs.getString(_storageKey);
      if (saved != null && saved.isNotEmpty) {
        state = findOfficialGameById(saved);
      } else {
        state = findOfficialGameById('eafc');
      }
    } catch (_) {}
  }

  Future<void> selectGame(OfficialGame game) async {
    HapticFeedback.selectionClick();
    state = game;
    if (_userId.isEmpty) return;
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_storageKey, game.id);
    } catch (_) {}
  }
}

final activeGameProvider =
    StateNotifierProvider<ActiveGameNotifier, OfficialGame>((ref) {
  return ActiveGameNotifier();
});

/// Wallet Mode (Real Cash vs Practice PTS)
class WalletModeNotifier extends StateNotifier<WalletPlayMode> {
  WalletModeNotifier() : super(WalletPlayMode.realCash);

  void toggle() {
    HapticFeedback.selectionClick();
    state = state == WalletPlayMode.realCash
        ? WalletPlayMode.demoPoints
        : WalletPlayMode.realCash;
  }

  void setMode(WalletPlayMode mode) {
    HapticFeedback.selectionClick();
    state = mode;
  }

  void reset() => state = WalletPlayMode.realCash;
}

final walletModeProvider =
    StateNotifierProvider<WalletModeNotifier, WalletPlayMode>((ref) {
  return WalletModeNotifier();
});

/// Admin-Controlled Payment Gateway Switch: Kopo Kopo (M-PESA / KES) <-> Crossmint (USD / USDC)
/// Synchronized with both local SharedPreferences AND the live backend `/api/mpesa/gateway` endpoint
/// so flipping the switch in Admin Treasury immediately updates the active payment rail platform-wide.
class PaymentGatewayNotifier extends StateNotifier<PaymentGatewayMode> {
  PaymentGatewayNotifier() : super(PaymentGatewayMode.kopokopo) {
    _hydrate();
  }

  static const _key = 'playverzus_v2_payment_gateway';

  Future<void> _hydrate() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_key);
      if (raw == 'crossmint') {
        state = PaymentGatewayMode.crossmint;
      } else if (raw == 'kopokopo') {
        state = PaymentGatewayMode.kopokopo;
      }
    } catch (_) {}

    // Also pull the canonical server-side active payment rail
    await syncFromServer();
  }

  Future<Map<String, dynamic>?> syncFromServer({bool verifyOAuth = false}) async {
    try {
      final path = verifyOAuth ? '/mpesa/gateway?verify=1' : '/mpesa/gateway';
      final res = await ApiClient.get(path);
      if (res is Map) {
        final map = Map<String, dynamic>.from(res);
        final serverGw = (map['activeGateway'] ?? '').toString().toLowerCase();
        if (serverGw == 'crossmint' || serverGw == 'kopokopo') {
          final target = serverGw == 'crossmint'
              ? PaymentGatewayMode.crossmint
              : PaymentGatewayMode.kopokopo;
          if (state != target) {
            state = target;
          }
          try {
            final prefs = await SharedPreferences.getInstance();
            await prefs.setString(_key, serverGw);
          } catch (_) {}
        }
        return map;
      }
    } catch (_) {}
    return null;
  }

  Future<Map<String, dynamic>?> setGateway(PaymentGatewayMode mode) async {
    HapticFeedback.mediumImpact();
    state = mode;
    final wire = mode == PaymentGatewayMode.crossmint ? 'crossmint' : 'kopokopo';
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_key, wire);
    } catch (_) {}

    try {
      final res = await ApiClient.post(
        '/mpesa/gateway',
        data: {'activeGateway': wire},
      );
      if (res is Map) {
        return Map<String, dynamic>.from(res);
      }
    } catch (_) {}
    return null;
  }
}

final paymentGatewayProvider =
    StateNotifierProvider<PaymentGatewayNotifier, PaymentGatewayMode>((ref) {
  return PaymentGatewayNotifier();
});

/// Device-Honest, User-Scoped Machine Binding:
/// - Android APK: hardware fingerprint + real PackageManager installed-game scan
/// - Windows/macOS Desktop: machine fingerprint + PC launcher scan
/// - Web Browser: browser fingerprint only (never fakes OS-installed games!)
class MachineAuthState {
  final String boundUserId;
  final String machineId;
  final String deviceFingerprint;
  final String deviceModel;
  final bool hardwareAttested;
  final bool fingerprintSynced;
  final bool osNotificationsGranted;
  final DateTime? lastGameScanAt;
  final DeviceCapabilities capabilities;
  final bool alertsAuthorized;
  final bool captureAuthorized;
  final bool autoEscrowEnabled;
  final List<String> installedGameIds;
  final List<DetectedDeviceApp> lastDeviceApps;
  final String lastScanSourceLabel;
  final bool autoSyncGamesEnabled;
  final bool permissionsCompleted;
  final bool unsupportedAlertsAcknowledged;
  final bool gamesConfirmed;
  final bool dismissedDownloadBanner;
  final bool onboardingDismissed;
  final String consoleStreamPlatform; // 'TWITCH' | 'YOUTUBE'
  final String consoleStreamChannel;

  const MachineAuthState({
    required this.boundUserId,
    required this.machineId,
    required this.deviceFingerprint,
    required this.deviceModel,
    required this.hardwareAttested,
    required this.fingerprintSynced,
    required this.osNotificationsGranted,
    this.lastGameScanAt,
    required this.capabilities,
    required this.alertsAuthorized,
    required this.captureAuthorized,
    required this.autoEscrowEnabled,
    required this.installedGameIds,
    this.lastDeviceApps = const [],
    this.lastScanSourceLabel = '',
    this.autoSyncGamesEnabled = true,
    this.permissionsCompleted = false,
    this.unsupportedAlertsAcknowledged = false,
    this.gamesConfirmed = false,
    this.dismissedDownloadBanner = false,
    this.onboardingDismissed = false,
    required this.consoleStreamPlatform,
    required this.consoleStreamChannel,
  });

  bool get canAutoScanGames =>
      capabilities.supportsNativeGameScan || DeviceBridge.hasWebFolderScanner;

  bool get isRunningInstalledApp =>
      !capabilities.isWeb || DeviceBridge.isRunningInstalledApp();

  bool get needsAppDownloadPrompt =>
      !isRunningInstalledApp && !dismissedDownloadBanner;

  bool get hasNotificationClearance =>
      alertsAuthorized || (capabilities.isWeb && unsupportedAlertsAcknowledged);

  bool get needsPriorityPermissions =>
      !permissionsCompleted || !hasNotificationClearance;

  bool get needsFirstTimePermissions => !alertsAuthorized || !captureAuthorized;

  bool get needsGameSetup => !gamesConfirmed;

  bool get isFirstTimeOnboardingComplete =>
      !needsPriorityPermissions && gamesConfirmed;

  int get onboardingStepsDone =>
      (!needsAppDownloadPrompt ? 1 : 0) +
      (!needsPriorityPermissions ? 1 : 0) +
      (!needsGameSetup ? 1 : 0);

  bool get needsOnboardingGuide =>
      !onboardingDismissed && onboardingStepsDone < 3;

  bool get isFullyReady =>
      boundUserId.isNotEmpty &&
      deviceFingerprint.isNotEmpty &&
      deviceFingerprint != 'UNBOUND' &&
      alertsAuthorized &&
      captureAuthorized;

  /// Only returns installed games that belong to the official catalog.
  List<OfficialGame> get featuredInstalledGames =>
      officialGames.where((g) => installedGameIds.contains(g.id)).toList();

  String get deviceBindingSummary {
    if (!isRunningInstalledApp) {
      return 'Browser session active ($deviceFingerprint). Install the playverzus.xyz App for one-tap game launches and live alerts.';
    }
    if (capabilities.isWeb) {
      return 'Installed App session active ($deviceFingerprint). ${featuredInstalledGames.length} featured titles synced.';
    }
    return 'Native ${capabilities.osLabel} bound ($deviceFingerprint). ${featuredInstalledGames.length} featured titles detected on this device.';
  }

  MachineAuthState copyWith({
    String? boundUserId,
    String? machineId,
    String? deviceFingerprint,
    String? deviceModel,
    bool? hardwareAttested,
    bool? fingerprintSynced,
    bool? osNotificationsGranted,
    DateTime? lastGameScanAt,
    bool? alertsAuthorized,
    bool? captureAuthorized,
    bool? autoEscrowEnabled,
    List<String>? installedGameIds,
    List<DetectedDeviceApp>? lastDeviceApps,
    String? lastScanSourceLabel,
    bool? autoSyncGamesEnabled,
    bool? permissionsCompleted,
    bool? unsupportedAlertsAcknowledged,
    bool? gamesConfirmed,
    bool? dismissedDownloadBanner,
    bool? onboardingDismissed,
    String? consoleStreamPlatform,
    String? consoleStreamChannel,
  }) {
    return MachineAuthState(
      boundUserId: boundUserId ?? this.boundUserId,
      machineId: machineId ?? this.machineId,
      deviceFingerprint: deviceFingerprint ?? this.deviceFingerprint,
      deviceModel: deviceModel ?? this.deviceModel,
      hardwareAttested: hardwareAttested ?? this.hardwareAttested,
      fingerprintSynced: fingerprintSynced ?? this.fingerprintSynced,
      osNotificationsGranted:
          osNotificationsGranted ?? this.osNotificationsGranted,
      lastGameScanAt: lastGameScanAt ?? this.lastGameScanAt,
      capabilities: capabilities,
      alertsAuthorized: alertsAuthorized ?? this.alertsAuthorized,
      captureAuthorized: captureAuthorized ?? this.captureAuthorized,
      autoEscrowEnabled: autoEscrowEnabled ?? this.autoEscrowEnabled,
      installedGameIds: installedGameIds ?? this.installedGameIds,
      lastDeviceApps: lastDeviceApps ?? this.lastDeviceApps,
      lastScanSourceLabel: lastScanSourceLabel ?? this.lastScanSourceLabel,
      autoSyncGamesEnabled: autoSyncGamesEnabled ?? this.autoSyncGamesEnabled,
      permissionsCompleted: permissionsCompleted ?? this.permissionsCompleted,
      unsupportedAlertsAcknowledged:
          unsupportedAlertsAcknowledged ?? this.unsupportedAlertsAcknowledged,
      gamesConfirmed: gamesConfirmed ?? this.gamesConfirmed,
      dismissedDownloadBanner:
          dismissedDownloadBanner ?? this.dismissedDownloadBanner,
      onboardingDismissed: onboardingDismissed ?? this.onboardingDismissed,
      consoleStreamPlatform:
          consoleStreamPlatform ?? this.consoleStreamPlatform,
      consoleStreamChannel: consoleStreamChannel ?? this.consoleStreamChannel,
    );
  }
}

class MachineAuthNotifier extends StateNotifier<MachineAuthState> {
  MachineAuthNotifier() : super(_emptyState());

  static MachineAuthState _emptyState() {
    final caps = DeviceBridge.detectCapabilities();
    return MachineAuthState(
      boundUserId: '',
      machineId: '',
      deviceFingerprint: 'UNBOUND',
      deviceModel: caps.osLabel,
      hardwareAttested: false,
      fingerprintSynced: false,
      osNotificationsGranted: false,
      capabilities: caps,
      alertsAuthorized: false,
      captureAuthorized: false,
      autoEscrowEnabled: true,
      installedGameIds: const [],
      lastDeviceApps: const [],
      lastScanSourceLabel: '',
      autoSyncGamesEnabled: true,
      permissionsCompleted: false,
      unsupportedAlertsAcknowledged: false,
      gamesConfirmed: false,
      dismissedDownloadBanner: false,
      onboardingDismissed: false,
      consoleStreamPlatform: 'TWITCH',
      consoleStreamChannel: '',
    );
  }

  String _storageKeyFor(String userId) => 'playverzus_v2_machine_$userId';

  /// Wipes machine binding from memory on sign-out so User B never inherits User A's state.
  void clearForSignOut() {
    state = _emptyState();
  }

  /// Device-dependent automatic binding run whenever a user signs in or registers:
  /// - Web Browser: binds browser fingerprint + checks standalone app state + Web Notification permission.
  /// - Android APK / Desktop Native: captures hardware fingerprint + runs real OS installed-game scan against 21 featured games.
  Future<MachineAuthState> bootstrapOnRegistration({
    required String userId,
    required String username,
  }) async {
    if (userId.isEmpty) return state;

    // 1. Hydrate any prior device settings specifically for THIS userId
    List<String> userPinnedGames = const [];
    List<DetectedDeviceApp> savedDeviceApps = const [];
    String savedScanSourceLabel = '';
    bool savedAutoSyncGames = true;
    bool savedPermissionsCompleted = false;
    bool savedUnsupportedAcknowledged = false;
    String savedStreamPlatform = 'TWITCH';
    String savedStreamChannel = '';
    bool savedGamesConfirmed = false;
    bool savedDismissedDownload = false;
    bool savedOnboardingDismissed = false;
    bool savedCaptureAuthorized = false;
    bool hasExplicitPermissionsKey = false;
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_storageKeyFor(userId));
      if (raw != null) {
        final map = jsonDecode(raw) as Map<String, dynamic>;
        userPinnedGames = (map['installedGameIds'] as List<dynamic>?)
                ?.map((e) => e.toString())
                .toList() ??
            const [];
        savedDeviceApps = (map['lastDeviceApps'] as List<dynamic>?)
                ?.whereType<Map>()
                .map((e) => DetectedDeviceApp.fromJson(
                      Map<String, dynamic>.from(e),
                    ))
                .toList() ??
            const [];
        savedScanSourceLabel = (map['lastScanSourceLabel'] as String?) ?? '';
        savedAutoSyncGames = map['autoSyncGamesEnabled'] != false;
        hasExplicitPermissionsKey = map.containsKey('permissionsCompleted');
        savedPermissionsCompleted = map['permissionsCompleted'] == true;
        savedUnsupportedAcknowledged =
            map['unsupportedAlertsAcknowledged'] == true;
        savedStreamPlatform =
            (map['consoleStreamPlatform'] as String?) ?? 'TWITCH';
        savedStreamChannel =
            (map['consoleStreamChannel'] as String?) ?? '';
        savedGamesConfirmed = map['gamesConfirmed'] == true;
        savedDismissedDownload = map['dismissedDownloadBanner'] == true;
        savedOnboardingDismissed = map['onboardingDismissed'] == true;
        savedCaptureAuthorized = map['captureAuthorized'] == true;
      }
    } catch (_) {}

    // 2. Collect real device fingerprint & inspect actual Notification permission state
    final fp = await DeviceBridge.collectDeviceFingerprint();
    final notifState = await DeviceBridge.fetchNotificationPermissionState();
    final osNotifOk = notifState == 'granted';
    final effectivePermissionsCompleted = savedPermissionsCompleted ||
        (!hasExplicitPermissionsKey && osNotifOk && savedGamesConfirmed);
    final runningInstalledApp =
        !state.capabilities.isWeb || DeviceBridge.isRunningInstalledApp();

    // 3. Scan installed games automatically on native builds when Auto-Sync is enabled
    final officialIds = officialGames.map((g) => g.id).toSet();
    List<String> verifiedGames = [...userPinnedGames];
    List<DetectedDeviceApp> scannedApps = savedDeviceApps;
    String scanLabel = savedScanSourceLabel;
    if (!kIsWeb &&
        savedAutoSyncGames &&
        state.capabilities.supportsNativeGameScan) {
      final scan = await DeviceBridge.scanDeviceAndCrossMatch(officialGames);
      scannedApps = scan.detectedOnDevice;
      scanLabel = scan.scanMethodLabel;
      verifiedGames = {
        ...scan.matchedPlatformGameIds,
        ...verifiedGames,
      }.toList();
    } else if (verifiedGames.isNotEmpty) {
      verifiedGames = verifiedGames
          .where((id) => officialIds.contains(id) || id.isNotEmpty)
          .toList();
    }

    state = state.copyWith(
      boundUserId: userId,
      machineId: fp.fingerprintId,
      deviceFingerprint: fp.fingerprintId,
      deviceModel: fp.deviceModel,
      hardwareAttested: fp.hardwareAttested,
      osNotificationsGranted: osNotifOk,
      alertsAuthorized: osNotifOk,
      captureAuthorized: savedStreamChannel.isNotEmpty ||
          (savedCaptureAuthorized && !DeviceBridge.supportsLiveScreenShare()),
      autoEscrowEnabled: true,
      installedGameIds: verifiedGames,
      lastDeviceApps: scannedApps,
      lastScanSourceLabel: scanLabel,
      autoSyncGamesEnabled: savedAutoSyncGames,
      permissionsCompleted: effectivePermissionsCompleted,
      unsupportedAlertsAcknowledged:
          notifState == 'unsupported' && savedUnsupportedAcknowledged,
      gamesConfirmed: savedGamesConfirmed,
      dismissedDownloadBanner: runningInstalledApp || savedDismissedDownload,
      onboardingDismissed: savedOnboardingDismissed,
      consoleStreamPlatform: savedStreamPlatform,
      consoleStreamChannel: savedStreamChannel,
      lastGameScanAt: DateTime.now(),
      fingerprintSynced: true,
    );

    await _persist();
    return state;
  }

  /// Scans installed games on the device FIRST, then cross-matches against [platformGames].
  Future<DeviceGameScanResult> syncDeviceGamesWithPlatform(
    List<OfficialGame> platformGames, {
    bool mergeExisting = true,
  }) async {
    HapticFeedback.selectionClick();
    if (kIsWeb || !state.capabilities.supportsNativeGameScan) {
      // On web, re-evaluate any already-detected folder apps against updated platform catalog
      final reMatched = state.lastDeviceApps.isNotEmpty
          ? DeviceBridge.crossMatchDeviceApps(state.lastDeviceApps, platformGames)
          : null;
      final mergedIds = reMatched != null
          ? {
              if (mergeExisting) ...state.installedGameIds,
              ...reMatched.matchedPlatformIds,
            }.toList()
          : state.installedGameIds;
      state = state.copyWith(
        installedGameIds: mergedIds,
        lastDeviceApps: reMatched?.annotatedApps ?? state.lastDeviceApps,
        lastGameScanAt: DateTime.now(),
      );
      await _persist();
      return DeviceGameScanResult(
        detectedOnDevice: state.lastDeviceApps,
        matchedPlatformGameIds: mergedIds,
        scanMethodLabel: state.lastScanSourceLabel.isNotEmpty
            ? state.lastScanSourceLabel
            : (DeviceBridge.hasWebFolderScanner
                ? 'Browser Game Folder Scan'
                : 'Browser Session'),
        supportedOnRuntime: DeviceBridge.hasWebFolderScanner,
      );
    }

    final result = await DeviceBridge.scanDeviceAndCrossMatch(platformGames);
    final merged = {
      ...result.matchedPlatformGameIds,
      if (mergeExisting) ...state.installedGameIds,
    }.toList();
    state = state.copyWith(
      installedGameIds: merged,
      lastDeviceApps: result.detectedOnDevice,
      lastScanSourceLabel: result.scanMethodLabel,
      lastGameScanAt: DateTime.now(),
    );
    await _persist();
    return DeviceGameScanResult(
      detectedOnDevice: result.detectedOnDevice,
      matchedPlatformGameIds: result.matchedPlatformGameIds,
      scanMethodLabel: result.scanMethodLabel,
      supportedOnRuntime: result.supportedOnRuntime,
    );
  }

  /// Opens browser Game Folder picker (Chrome/Edge) and cross-matches found folders against [platformGames].
  Future<DeviceGameScanResult> scanWebGameFolderWithPlatform(
    List<OfficialGame> platformGames,
  ) async {
    HapticFeedback.selectionClick();
    final result = await DeviceBridge.pickWebFolderAndCrossMatch(platformGames);
    if (!result.wasCancelled && result.supportedOnRuntime) {
      final merged = {
        ...result.matchedPlatformGameIds,
        ...state.installedGameIds,
      }.toList();
      state = state.copyWith(
        installedGameIds: merged,
        lastDeviceApps: result.detectedOnDevice,
        lastScanSourceLabel: result.scanMethodLabel,
        lastGameScanAt: DateTime.now(),
      );
      await _persist();
    }
    return result;
  }

  /// Re-scans installed games on native Android / Desktop.
  /// On Web, returns current user-confirmed games honestly without faking OS detection.
  Future<int> rescanInstalledGames({List<OfficialGame>? platformGames}) async {
    final res = await syncDeviceGamesWithPlatform(
      platformGames ?? officialGames,
    );
    return res.matchedPlatformGameIds.isNotEmpty
        ? state.installedGameIds.length
        : state.installedGameIds.length;
  }

  Future<void> _persist() async {
    if (state.boundUserId.isEmpty) return;
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(
        _storageKeyFor(state.boundUserId),
        jsonEncode({
          'machineId': state.machineId,
          'deviceFingerprint': state.deviceFingerprint,
          'deviceModel': state.deviceModel,
          'hardwareAttested': state.hardwareAttested,
          'fingerprintSynced': state.fingerprintSynced,
          'osNotificationsGranted': state.osNotificationsGranted,
          'alertsAuthorized': state.alertsAuthorized,
          'captureAuthorized': state.captureAuthorized,
          'autoEscrowEnabled': state.autoEscrowEnabled,
          'installedGameIds': state.installedGameIds,
          'lastDeviceApps':
              state.lastDeviceApps.map((e) => e.toJson()).toList(),
          'lastScanSourceLabel': state.lastScanSourceLabel,
          'autoSyncGamesEnabled': state.autoSyncGamesEnabled,
          'permissionsCompleted': state.permissionsCompleted,
          'unsupportedAlertsAcknowledged': state.unsupportedAlertsAcknowledged,
          'gamesConfirmed': state.gamesConfirmed,
          'dismissedDownloadBanner': state.dismissedDownloadBanner,
          'onboardingDismissed': state.onboardingDismissed,
          'consoleStreamPlatform': state.consoleStreamPlatform,
          'consoleStreamChannel': state.consoleStreamChannel,
        }),
      );
    } catch (_) {}
  }

  Future<void> dismissDownloadPrompt() async {
    state = state.copyWith(dismissedDownloadBanner: true);
    await _persist();
  }

  Future<void> dismissOnboarding() async {
    state = state.copyWith(onboardingDismissed: true);
    await _persist();
  }

  Future<void> setAutoSyncGamesEnabled(bool enabled) async {
    HapticFeedback.selectionClick();
    state = state.copyWith(autoSyncGamesEnabled: enabled);
    await _persist();
  }

  Future<void> completePriorityPermissions({
    bool unsupportedAcknowledged = false,
  }) async {
    state = state.copyWith(
      permissionsCompleted: true,
      unsupportedAlertsAcknowledged:
          unsupportedAcknowledged || state.unsupportedAlertsAcknowledged,
    );
    await _persist();
  }

  Future<void> markGamesSetupConfirmed({
    List<String>? gameIds,
    bool? autoSyncEnabled,
  }) async {
    state = state.copyWith(
      installedGameIds: gameIds ?? state.installedGameIds,
      autoSyncGamesEnabled: autoSyncEnabled ?? state.autoSyncGamesEnabled,
      gamesConfirmed: true,
    );
    await _persist();
  }

  /// Syncs live OS/browser permission state (reflecting any external Accept/Block change).
  Future<void> syncLivePermissionStates() async {
    final notifState = await DeviceBridge.fetchNotificationPermissionState();
    final granted = notifState == 'granted';
    final resetUnsupported =
        notifState != 'unsupported' && state.unsupportedAlertsAcknowledged;
    if (granted != state.osNotificationsGranted ||
        granted != state.alertsAuthorized ||
        resetUnsupported) {
      state = state.copyWith(
        osNotificationsGranted: granted,
        alertsAuthorized: granted,
        unsupportedAlertsAcknowledged:
            resetUnsupported ? false : state.unsupportedAlertsAcknowledged,
      );
      await _persist();
    }
  }

  /// Explicitly prompts the user for live match OS/Web notification permission.
  Future<bool> promptNotificationPermission() async {
    HapticFeedback.selectionClick();
    final granted = await DeviceBridge.requestNotificationPermission();
    state = state.copyWith(
      osNotificationsGranted: granted,
      alertsAuthorized: granted,
      permissionsCompleted: granted ? true : state.permissionsCompleted,
    );
    await _persist();
    return granted;
  }

  /// Explicitly prompts the user for real OS Screen/Window Share permission
  /// (`getDisplayMedia` on Web or native OS screen capture), or records explicit
  /// mobile-browser fallback consent when browser screen capture is unsupported.
  Future<bool> promptScreenCapturePermission() async {
    HapticFeedback.selectionClick();
    final granted = DeviceBridge.supportsLiveScreenShare()
        ? await DeviceBridge.requestScreenCapturePermission()
        : true;
    state = state.copyWith(captureAuthorized: granted);
    await _persist();
    return granted;
  }

  Future<bool> authorizeAllOnce() async {
    HapticFeedback.mediumImpact();
    final fp = (state.deviceFingerprint.isEmpty ||
            state.deviceFingerprint == 'UNBOUND')
        ? await DeviceBridge.collectDeviceFingerprint()
        : null;
    final osNotif = await DeviceBridge.requestNotificationPermission();
    final captureOk = state.captureAuthorized
        ? true
        : await DeviceBridge.requestScreenCapturePermission();
    state = state.copyWith(
      machineId: fp?.fingerprintId ?? state.machineId,
      deviceFingerprint: fp?.fingerprintId ?? state.deviceFingerprint,
      deviceModel: fp?.deviceModel ?? state.deviceModel,
      hardwareAttested: fp?.hardwareAttested ?? state.hardwareAttested,
      fingerprintSynced: true,
      osNotificationsGranted: osNotif,
      alertsAuthorized: osNotif,
      captureAuthorized: captureOk,
      autoEscrowEnabled: true,
    );
    await _persist();
    return osNotif && captureOk;
  }

  Future<void> toggleInstalledGame(String gameId) async {
    HapticFeedback.selectionClick();
    final current = [...state.installedGameIds];
    if (current.contains(gameId)) {
      current.remove(gameId);
    } else {
      current.add(gameId);
    }
    state = state.copyWith(
      installedGameIds: current,
      gamesConfirmed: true,
    );
    await _persist();
  }

  Future<void> setConsoleStream(String platform, String channel) async {
    state = state.copyWith(
      consoleStreamPlatform: platform,
      consoleStreamChannel: channel.trim(),
      captureAuthorized:
          channel.trim().isNotEmpty ? true : state.captureAuthorized,
    );
    await _persist();
  }
}

final machineAuthProvider =
    StateNotifierProvider<MachineAuthNotifier, MachineAuthState>((ref) {
  return MachineAuthNotifier();
});

/// Strictly User-Scoped Linked In-Game Handles (Empty by default; wiped on sign-out!)
class GameAccountsNotifier extends StateNotifier<Map<String, String>> {
  GameAccountsNotifier() : super(const {});

  String _userId = '';

  String get _storageKey => 'playverzus_v2_handles_$_userId';

  void clearForSignOut() {
    _userId = '';
    state = const {};
  }

  Future<void> loadForUser(
    String userId, {
    Map<String, String>? serverHandles,
  }) async {
    _userId = userId;
    if (userId.isEmpty) {
      state = const {};
      return;
    }
    Map<String, String> merged = {};
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_storageKey);
      if (raw != null) {
        final decoded = Map<String, dynamic>.from(jsonDecode(raw) as Map);
        merged.addAll(decoded.map((k, v) => MapEntry(k, v.toString())));
      }
    } catch (_) {}

    if (serverHandles != null) {
      merged.addAll(serverHandles);
    }
    state = merged;
  }

  Future<String?> setHandle(String gameId, String handle) async {
    final trimmed = handle.trim();
    if (trimmed.isEmpty) return 'Enter a valid handle.';
    HapticFeedback.lightImpact();

    // Persist locally for this user AND sync to backend profile
    state = {...state, gameId: trimmed};
    if (_userId.isNotEmpty) {
      try {
        final prefs = await SharedPreferences.getInstance();
        await prefs.setString(_storageKey, jsonEncode(state));
      } catch (_) {}
    }

    try {
      await ApiClient.post('/profile/me/gamertag', data: {
        'gameId': gameId,
        'gamertag': trimmed,
      });
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (_) {
      return null;
    }
  }
}

final gameAccountsProvider =
    StateNotifierProvider<GameAccountsNotifier, Map<String, String>>((ref) {
  return GameAccountsNotifier();
});

/// Authenticated Session State with Strict RBAC (Guest / Player / Game Developer / Admin)
class PlayerSession {
  final bool isAuthenticated;
  final bool isHydrating;
  final String userId;
  final String username;
  final String email;
  final String countryCode;
  final String role;
  final String studioName;
  final int elo;
  final int wins;
  final int losses;
  final double cashUsd;
  final int demoPoints;
  final String? accessToken;
  final String? syncError;

  const PlayerSession({
    required this.isAuthenticated,
    this.isHydrating = false,
    required this.userId,
    required this.username,
    required this.email,
    required this.countryCode,
    required this.role,
    this.studioName = '',
    required this.elo,
    required this.wins,
    required this.losses,
    required this.cashUsd,
    required this.demoPoints,
    this.accessToken,
    this.syncError,
  });

  static const PlayerSession guest = PlayerSession(
    isAuthenticated: false,
    isHydrating: false,
    userId: '',
    username: '',
    email: '',
    countryCode: 'KE',
    role: 'GUEST',
    studioName: '',
    elo: 1200,
    wins: 0,
    losses: 0,
    cashUsd: 0.0,
    demoPoints: 0,
  );

  bool get isAdmin => const [
        'ADMIN',
        'SUPER_ADMIN',
        'TOURNAMENT_ADMIN',
        'FINANCE_AUDITOR',
        'REVIEWER',
        'SUPPORT',
        'COMMUNITY_MANAGER',
        'SECURITY_ENGINEER',
      ].contains(role.toUpperCase());

  bool get isStaff => isAdmin;

  bool get isDeveloper => isAuthenticated && role.toUpperCase() == 'GAME_DEVELOPER';

  bool get isPlayer => isAuthenticated && !isAdmin;

  double get cashKes => cashUsd * 130.0;

  PlayerSession copyWith({
    bool? isAuthenticated,
    bool? isHydrating,
    String? userId,
    String? username,
    String? email,
    String? countryCode,
    String? role,
    String? studioName,
    int? elo,
    int? wins,
    int? losses,
    double? cashUsd,
    int? demoPoints,
    String? accessToken,
    String? syncError,
    bool clearSyncError = false,
  }) {
    return PlayerSession(
      isAuthenticated: isAuthenticated ?? this.isAuthenticated,
      isHydrating: isHydrating ?? this.isHydrating,
      userId: userId ?? this.userId,
      username: username ?? this.username,
      email: email ?? this.email,
      countryCode: countryCode ?? this.countryCode,
      role: role ?? this.role,
      studioName: studioName ?? this.studioName,
      elo: elo ?? this.elo,
      wins: wins ?? this.wins,
      losses: losses ?? this.losses,
      cashUsd: cashUsd ?? this.cashUsd,
      demoPoints: demoPoints ?? this.demoPoints,
      accessToken: accessToken ?? this.accessToken,
      syncError: clearSyncError ? null : (syncError ?? this.syncError),
    );
  }
}

class PlayerSessionNotifier extends StateNotifier<PlayerSession> {
  final Ref _ref;

  PlayerSessionNotifier(this._ref) : super(PlayerSession.guest) {
    ApiClient.onUnauthorized = () {
      if (state.isAuthenticated) {
        signOut();
      }
    };
    _hydrateSession();
  }

  static const _sessionKey = 'playverzus_v2_session_v3';

  Future<void> _hydrateSession() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_sessionKey);
      if (state.isAuthenticated) return;
      if (raw == null || raw.isEmpty) {
        state = PlayerSession.guest;
        return;
      }
      final map = jsonDecode(raw) as Map<String, dynamic>;
      final auth = map['isAuthenticated'] == true;
      final userId = (map['userId'] as String?) ?? '';
      if (!auth || userId.isEmpty) {
        state = PlayerSession.guest;
        return;
      }

      final token = map['accessToken'] as String?;
      ApiClient.setAccessToken(token);

      state = PlayerSession(
        isAuthenticated: true,
        userId: userId,
        username: (map['username'] as String?) ?? '',
        email: (map['email'] as String?) ?? '',
        countryCode: (map['countryCode'] as String?) ?? 'KE',
        role: (map['role'] as String?) ?? 'PLAYER',
        studioName: (map['studioName'] as String?) ?? '',
        elo: (map['elo'] as num?)?.toInt() ?? 1200,
        wins: (map['wins'] as num?)?.toInt() ?? 0,
        losses: (map['losses'] as num?)?.toInt() ?? 0,
        cashUsd: (map['cashUsd'] as num?)?.toDouble() ?? 0.0,
        demoPoints: (map['demoPoints'] as num?)?.toInt() ?? 0,
        accessToken: token,
      );

      // Bind per-user state cleanly
      await _bindPerUserSubsystems(state);
      // Silently refresh live profile & balance from backend if token exists
      if (token != null && token.isNotEmpty) {
        await refreshFromBackend();
      }
    } catch (_) {
      state = PlayerSession.guest;
    }
  }

  Future<void> _persistSession() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      if (!state.isAuthenticated || state.userId.isEmpty) {
        await prefs.remove(_sessionKey);
        return;
      }
      await prefs.setString(
        _sessionKey,
        jsonEncode({
          'isAuthenticated': state.isAuthenticated,
          'userId': state.userId,
          'username': state.username,
          'email': state.email,
          'countryCode': state.countryCode,
          'role': state.role,
          'studioName': state.studioName,
          'elo': state.elo,
          'wins': state.wins,
          'losses': state.losses,
          'cashUsd': state.cashUsd,
          'demoPoints': state.demoPoints,
          'accessToken': state.accessToken,
        }),
      );
    } catch (_) {}
  }

  Future<void> _bindPerUserSubsystems(PlayerSession session) async {
    await _ref.read(activeGameProvider.notifier).bindToUser(session.userId);
    await _ref.read(gameAccountsProvider.notifier).loadForUser(session.userId);
    await _ref.read(machineAuthProvider.notifier).bootstrapOnRegistration(
          userId: session.userId,
          username: session.username,
        );
  }

  /// Syncs live user profile, role, handles, and wallet balances directly from NestJS backend.
  Future<void> refreshFromBackend() async {
    if (!state.isAuthenticated) return;
    try {
      final profileFuture = ApiClient.get('/profile/me');
      final devFuture = state.isAdmin
          ? Future<dynamic>.value(null)
          : ApiClient.get(
              '/developer/role-check',
              queryParameters: {
                'email': state.email,
                'userId': state.userId,
              },
            ).catchError((_) => null);
      final walletFuture = state.isAdmin
          ? Future<dynamic>.value(null)
          : ApiClient.get('/wallet/balance').catchError((_) => null);

      final results = await Future.wait([profileFuture, devFuture, walletFuture]);
      final profile = results[0];
      final devRes = results[1];
      final wallet = results[2];

      if (profile is Map<String, dynamic>) {
        final rawHandles = profile['game_accounts'];
        Map<String, String>? serverHandles;
        if (rawHandles is Map) {
          serverHandles = rawHandles
              .map((k, v) => MapEntry(k.toString(), v.toString()));
        }
        final dbRole = (profile['role'] as String?) ?? state.role;
        String effectiveRole = dbRole;
        String effectiveStudio = state.studioName;

        // Check Game Developer registry for non-admin accounts
        final tempCheck = state.copyWith(role: dbRole);
        if (!tempCheck.isAdmin && devRes is Map && devRes['isDeveloper'] == true) {
          effectiveRole = 'GAME_DEVELOPER';
          effectiveStudio =
              (devRes['studioName'] as String?) ?? effectiveStudio;
        }

        state = state.copyWith(
          userId: (profile['id'] as String?) ?? state.userId,
          username: (profile['username'] as String?) ?? state.username,
          email: (profile['email'] as String?) ?? state.email,
          countryCode: (profile['country_code'] as String?) ?? state.countryCode,
          role: effectiveRole,
          studioName: effectiveStudio,
          elo: (profile['elo_rating'] as num?)?.toInt() ?? state.elo,
          wins: (profile['wins'] as num?)?.toInt() ?? state.wins,
          losses: (profile['losses'] as num?)?.toInt() ?? state.losses,
          clearSyncError: true,
        );
        if (serverHandles != null) {
          await _ref.read(gameAccountsProvider.notifier).loadForUser(
                state.userId,
                serverHandles: serverHandles,
              );
        }
      }

      if (state.isPlayer && wallet is Map<String, dynamic>) {
        // IMPORTANT: In `wallet.service.ts`, `cashUsdc` / `withdrawableUsdc` / `cashEur`
        // is the user's true Real Cash balance, whereas `balance` is Demo Practice Points (PTS).
        // Never map `wallet['balance']` into `cashUsd`!
        state = state.copyWith(
          cashUsd: (wallet['cashUsdc'] as num?)?.toDouble() ??
              (wallet['withdrawableUsdc'] as num?)?.toDouble() ??
              (wallet['cashEur'] as num?)?.toDouble() ??
              (wallet['available'] as num?)?.toDouble() ??
              0.0,
          demoPoints: (wallet['balance'] as num?)?.toInt() ??
              (wallet['demo_tokens'] as num?)?.toInt() ??
              (wallet['demoBalance'] as num?)?.toInt() ??
              state.demoPoints,
        );
      }
      await _persistSession();
    } on ApiException catch (e) {
      state = state.copyWith(syncError: e.message);
    } catch (_) {}
  }

  /// Real backend sign-in accepting Email Address OR Username.
  /// Resolves username -> email via `/auth/resolve-username`, authenticates via
  /// `/auth/login` (or Supabase), auto-confirms if pending, and loads the user's
  /// authoritative role (`PLAYER`, `ADMIN`, `SUPER_ADMIN`, etc.) strictly from the database.
  Future<String?> signInWithBackend(String identifier, String password) async {
    final cleanId = identifier.trim();
    if (cleanId.isEmpty || password.isEmpty) {
      return 'Please enter your email address or username and password.';
    }

    try {
      String targetEmail = cleanId.toLowerCase();
      if (!cleanId.contains('@')) {
        final resolved = await ApiClient.post('/auth/resolve-username', data: {
          'username': cleanId,
        });
        if (resolved is Map && resolved['email'] != null) {
          targetEmail = resolved['email'].toString().toLowerCase();
        } else {
          return 'Could not find an account with username "$cleanId".';
        }
      }

      String? token;
      String userId = '';
      String username = targetEmail.split('@').first;
      String role = 'PLAYER';

      // 1. Authenticate via NestJS `/auth/login` or Supabase Auth
      try {
        final res = await ApiClient.post('/auth/login', data: {
          'email': targetEmail,
          'password': password,
        });
        if (res is Map<String, dynamic>) {
          final sess = res['session'] as Map<String, dynamic>?;
          final usr = res['user'] as Map<String, dynamic>?;
          token = (sess?['access_token'] ?? res['access_token'])?.toString();
          userId = (usr?['id'] ?? res['id'] ?? '').toString();
          username = (usr?['username'] ??
                  usr?['user_metadata']?['username'] ??
                  username)
              .toString();
          role = (usr?['role'] ?? res['role'] ?? 'PLAYER').toString();
        }
      } on ApiException catch (e) {
        if (e.message.toLowerCase().contains('email not confirmed')) {
          try {
            await ApiClient.post('/auth/confirm', data: {'email': targetEmail});
            final retry = await ApiClient.post('/auth/login', data: {
              'email': targetEmail,
              'password': password,
            });
            if (retry is Map<String, dynamic>) {
              final sess = retry['session'] as Map<String, dynamic>?;
              final usr = retry['user'] as Map<String, dynamic>?;
              token = (sess?['access_token'] ?? retry['access_token'])?.toString();
              userId = (usr?['id'] ?? retry['id'] ?? '').toString();
              role = (usr?['role'] ?? retry['role'] ?? 'PLAYER').toString();
            }
          } catch (_) {
            return FriendlyError.fromText(e.message, statusCode: e.statusCode);
          }
        } else if (e.statusCode != null &&
            e.statusCode! >= 400 &&
            e.statusCode! < 500) {
          return FriendlyError.fromText(e.message, statusCode: e.statusCode);
        } else {
          final supa = await Supabase.instance.client.auth.signInWithPassword(
            email: targetEmail,
            password: password,
          );
          token = supa.session?.accessToken;
          userId = supa.user?.id ?? '';
          username =
              (supa.user?.userMetadata?['username'] as String?) ?? username;
        }
      }

      if (userId.isEmpty && (token == null || token.isEmpty)) {
        return 'Your email, username, or password does not match. Double-check your details and try again.';
      }

      ApiClient.setAccessToken(token);
      state = PlayerSession(
        isAuthenticated: true,
        userId: userId.isNotEmpty ? userId : 'usr_${targetEmail.hashCode}',
        username: username,
        email: targetEmail,
        countryCode: 'KE',
        role: role,
        elo: 1200,
        wins: 0,
        losses: 0,
        cashUsd: 0.0,
        demoPoints: 0,
        accessToken: token,
      );

      // Database profile is the single source of truth for role (ADMIN/STAFF vs PLAYER)
      await refreshFromBackend();
      await _bindPerUserSubsystems(state);
      await _persistSession();
      return null;
    } on ApiException catch (e) {
      return FriendlyError.fromText(e.message, statusCode: e.statusCode);
    } on AuthException catch (e) {
      return FriendlyError.fromText(e.message);
    } catch (e) {
      return FriendlyError.humanize(
        e,
        fallback: 'We could not sign you in right now. Please try again.',
      );
    }
  }

  /// Real backend account registration supporting Player & Game Developer accounts.
  /// Admin/Staff roles are NEVER selectable here — recognized exclusively from DB on sign-in.
  Future<String?> registerWithBackend({
    required String email,
    required String password,
    required String username,
    String? fullName,
    String? dateOfBirth,
    String? phone,
    required String countryCode,
    bool asDeveloper = false,
    String? studioName,
    String? referralCode,
  }) async {
    final cleanEmail = email.trim().toLowerCase();
    final cleanUser = username.trim();
    final cleanRef = (referralCode ?? '').trim().toUpperCase();
    if (cleanUser.length < 3) {
      return 'Gamer tag / username must be at least 3 characters.';
    }
    if (!cleanEmail.contains('@')) {
      return 'Enter a valid email address.';
    }
    if (password.length < 6) {
      return 'Password must be at least 6 characters.';
    }
    if (countryCode.trim().isEmpty) {
      return 'Please select your country / nationality.';
    }
    if (asDeveloper && (studioName == null || studioName.trim().length < 2)) {
      return 'Enter your Studio or Developer Name (at least 2 characters).';
    }

    try {
      final regRes = await ApiClient.post('/auth/register', data: {
        'email': cleanEmail,
        'password': password,
        'username': cleanUser,
        if (fullName != null && fullName.trim().isNotEmpty)
          'fullName': fullName.trim(),
        if (dateOfBirth != null && dateOfBirth.trim().isNotEmpty)
          'dateOfBirth': dateOfBirth.trim(),
        if (phone != null && phone.trim().isNotEmpty) 'phone': phone.trim(),
        'countryCode': countryCode.trim().toUpperCase(),
        if (cleanRef.isNotEmpty) 'referralCode': cleanRef,
      });

      final sideTasks = <Future<dynamic>>[];
      if (cleanRef.isNotEmpty) {
        sideTasks.add(
          ApiClient.post('/agents/attribute', data: {
            'referralCode': cleanRef,
            'playerUsername': cleanUser,
            'firstDepositKes': 0,
            'matchPotKes': 0,
          }).catchError((_) => null),
        );
      }
      if (asDeveloper) {
        sideTasks.add(
          ApiClient.post('/developer/register-role', data: {
            'email': cleanEmail,
            'username': cleanUser,
            'studioName': studioName!.trim(),
          }),
        );
      }
      if (sideTasks.isNotEmpty) {
        await Future.wait(sideTasks);
      }

      // Fast-path: use session issued directly by /auth/register to avoid an extra /auth/login hop
      if (regRes is Map<String, dynamic> && regRes['session'] is Map) {
        final sess = Map<String, dynamic>.from(regRes['session'] as Map);
        final usr = regRes['user'] is Map
            ? Map<String, dynamic>.from(regRes['user'] as Map)
            : const <String, dynamic>{};
        final token = (sess['access_token'] ?? '')?.toString() ?? '';
        final userId =
            (usr['id'] ?? regRes['userId'] ?? '').toString().trim();
        if (token.isNotEmpty && userId.isNotEmpty) {
          ApiClient.setAccessToken(token);
          state = PlayerSession(
            isAuthenticated: true,
            userId: userId,
            username: cleanUser.toLowerCase(),
            email: cleanEmail,
            countryCode: countryCode.trim().toUpperCase(),
            role: asDeveloper ? 'GAME_DEVELOPER' : 'PLAYER',
            studioName: asDeveloper ? (studioName ?? '').trim() : '',
            elo: 1200,
            wins: 0,
            losses: 0,
            cashUsd: 0.0,
            demoPoints: 10000,
            accessToken: token,
          );
          await Future.wait([
            refreshFromBackend(),
            _bindPerUserSubsystems(state),
          ]);
          await _persistSession();
          return null;
        }
      }

      return await signInWithBackend(cleanEmail, password);
    } on ApiException catch (e) {
      return FriendlyError.fromText(e.message, statusCode: e.statusCode);
    } catch (e) {
      return FriendlyError.humanize(
        e,
        fallback:
            'We could not finish creating your account right now. Please try again.',
      );
    }
  }

  /// Activates Game Developer Studio access for an already signed-in player account.
  Future<String?> enableDeveloperPortal({required String studioName}) async {
    if (!state.isAuthenticated || state.isAdmin) {
      return 'Sign in with a player account first to open Game Developer Studio.';
    }
    final cleanStudio = studioName.trim();
    if (cleanStudio.length < 2) {
      return 'Enter your Studio or Developer Name (at least 2 letters).';
    }
    try {
      await ApiClient.post('/developer/register-role', data: {
        'userId': state.userId,
        'email': state.email,
        'username': state.username,
        'studioName': cleanStudio,
      });
      state = state.copyWith(
        role: 'GAME_DEVELOPER',
        studioName: cleanStudio,
      );
      await _persistSession();
      return null;
    } on ApiException catch (e) {
      return FriendlyError.fromText(e.message, statusCode: e.statusCode);
    } catch (e) {
      return FriendlyError.humanize(
        e,
        fallback: 'Could not turn on Game Developer Studio right now. Please try again.',
      );
    }
  }

  /// Isolated local sandbox login for testing RBAC roles cleanly (Player vs Admin).
  Future<void> signInSandboxRole({required bool asAdmin}) async {
    HapticFeedback.mediumImpact();
    ApiClient.setAccessToken(null);

    // Wipe any previous user's scoped state first so zero data leaks across roles
    _ref.read(gameAccountsProvider.notifier).clearForSignOut();
    _ref.read(machineAuthProvider.notifier).clearForSignOut();
    _ref.read(walletModeProvider.notifier).reset();

    state = asAdmin
        ? const PlayerSession(
            isAuthenticated: true,
            userId: 'staff_admin_01',
            username: 'ops_admin',
            email: 'admin@playverzus.xyz',
            countryCode: 'KE',
            role: 'ADMIN',
            elo: 0,
            wins: 0,
            losses: 0,
            cashUsd: 0.0,
            demoPoints: 0,
          )
        : const PlayerSession(
            isAuthenticated: true,
            userId: 'player_member_01',
            username: 'kofi_play',
            email: 'kofi@playverzus.xyz',
            countryCode: 'KE',
            role: 'PLAYER',
            elo: 1200,
            wins: 0,
            losses: 0,
            cashUsd: 0.0,
            demoPoints: 10000,
          );

    await _bindPerUserSubsystems(state);
    await _persistSession();
  }

  /// Complete clean sign-out: revokes token and wipes ALL user-scoped providers from memory.
  Future<void> signOut() async {
    HapticFeedback.mediumImpact();
    try {
      if (state.accessToken != null) {
        await ApiClient.post('/auth/logout');
      }
    } catch (_) {}
    try {
      await Supabase.instance.client.auth.signOut();
    } catch (_) {}

    ApiClient.setAccessToken(null);
    state = PlayerSession.guest;
    _ref.read(gameAccountsProvider.notifier).clearForSignOut();
    _ref.read(machineAuthProvider.notifier).clearForSignOut();
    _ref.read(walletModeProvider.notifier).reset();
    await _ref.read(activeGameProvider.notifier).bindToUser('');
    await _persistSession();
  }

  Future<String?> updateProfile({String? username, String? email, String? phone}) async {
    final nextName = username?.trim().isNotEmpty == true
        ? username!.trim()
        : state.username;
    state = state.copyWith(
      username: nextName,
      email: email?.trim().isNotEmpty == true ? email!.trim() : state.email,
    );
    await _persistSession();

    try {
      await ApiClient.patch('/profile/me', data: {
        'displayName': nextName,
        if (phone != null && phone.trim().isNotEmpty) 'phone': phone.trim(),
      });
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (_) {
      return null;
    }
  }

  Future<String?> claimDailyPracticeCoins() async {
    HapticFeedback.mediumImpact();
    try {
      await ApiClient.post('/wallet/claim-demo');
      await refreshFromBackend();
      return null;
    } on ApiException catch (e) {
      if (state.accessToken == null) {
        state = state.copyWith(demoPoints: state.demoPoints + 1000);
        await _persistSession();
        return null;
      }
      return e.message;
    } catch (_) {
      state = state.copyWith(demoPoints: state.demoPoints + 1000);
      await _persistSession();
      return null;
    }
  }

  void addDepositUsd(double amountUsd) {
    HapticFeedback.mediumImpact();
    state = state.copyWith(cashUsd: state.cashUsd + amountUsd);
    _persistSession();
  }

  bool withdrawUsd(double amountUsd) {
    if (amountUsd <= 0 || amountUsd > state.cashUsd) return false;
    HapticFeedback.mediumImpact();
    state = state.copyWith(cashUsd: state.cashUsd - amountUsd);
    _persistSession();
    return true;
  }
}

final playerSessionProvider =
    StateNotifierProvider<PlayerSessionNotifier, PlayerSession>((ref) {
  return PlayerSessionNotifier(ref);
});

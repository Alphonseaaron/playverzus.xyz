import 'package:flutter/cupertino.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../core/catalog/official_games.dart';
import '../../core/storage/app_state.dart';
import '../../design_system/layout/responsive.dart';
import '../../design_system/tokens/hig_tokens.dart';
import '../../design_system/widgets/brand_logo.dart';
import '../../design_system/widgets/hig_primitives.dart';
import '../../platform_channels/device_bridge.dart';
import '../developer/developer_repository.dart';

/// Priority First-Time Onboarding Flow (`/onboarding`).
/// Runs BEFORE Home (`/dashboard`) on first sign-in / whenever required device
/// permissions are missing:
///   Phase 1: Non-dismissable Priority Permissions Popup (Web, Mobile, Desktop)
///   Phase 2: Installed Games Detection -> Cross-Match (`Device ∩ Platform`)
///            with Sync + Auto-Sync toggle (never dumps the full 21-game list).
class OnboardingSetupScreen extends ConsumerStatefulWidget {
  const OnboardingSetupScreen({super.key});

  @override
  ConsumerState<OnboardingSetupScreen> createState() =>
      _OnboardingSetupScreenState();
}

class _OnboardingSetupScreenState extends ConsumerState<OnboardingSetupScreen> {
  static String? _autoPromptedUserId;

  bool _requestingPermission = false;
  bool _scanningGames = false;
  bool _savingGames = false;
  bool _initialScanTriggered = false;
  String _notifState = DeviceBridge.getNotificationPermissionState();
  String _searchQuery = '';
  final TextEditingController _searchCtrl = TextEditingController();
  final Set<String> _selectedIds = {};

  @override
  void dispose() {
    _searchCtrl.dispose();
    super.dispose();
  }

  @override
  void initState() {
    super.initState();
    final machine = ref.read(machineAuthProvider);
    _selectedIds.addAll(machine.installedGameIds);
    WidgetsBinding.instance.addPostFrameCallback((_) => _initializePhase());
  }

  Future<void> _initializePhase() async {
    if (!mounted) return;
    await ref.read(machineAuthProvider.notifier).syncLivePermissionStates();
    final liveState = await DeviceBridge.fetchNotificationPermissionState();
    if (!mounted) return;
    setState(() => _notifState = liveState);

    final session = ref.read(playerSessionProvider);
    final machine = ref.read(machineAuthProvider);

    // Phase 1: Immediately prompt native/browser permission on first entry
    if (machine.needsPriorityPermissions) {
      if (_autoPromptedUserId != session.userId &&
          liveState != 'denied' &&
          liveState != 'unsupported') {
        _autoPromptedUserId = session.userId;
        await _promptRequiredPermissions(silentOnDismiss: true);
      }
      return;
    }

    // Phase 2: Immediately run device-first installed-game detection
    if (!machine.gamesConfirmed && !_initialScanTriggered) {
      _initialScanTriggered = true;
      await _runDeviceScanAndCrossMatch();
    }
  }

  Future<void> _promptRequiredPermissions({bool silentOnDismiss = false}) async {
    if (_requestingPermission) return;
    setState(() => _requestingPermission = true);
    try {
      await ref.read(machineAuthProvider.notifier).syncLivePermissionStates();
      final currentNotif = await DeviceBridge.fetchNotificationPermissionState();
      if (!mounted) return;
      setState(() => _notifState = currentNotif);

      bool alertsOk = currentNotif == 'granted';
      if (!alertsOk && currentNotif != 'denied' && currentNotif != 'unsupported') {
        alertsOk = await ref
            .read(machineAuthProvider.notifier)
            .promptNotificationPermission();
      }

      // On macOS native desktop, also request persistent Screen Recording access cleanly.
      if (!kIsWeb && defaultTargetPlatform == TargetPlatform.macOS) {
        final m = ref.read(machineAuthProvider);
        if (!m.captureAuthorized) {
          await ref
              .read(machineAuthProvider.notifier)
              .promptScreenCapturePermission();
        }
      }

      final liveAfter = await DeviceBridge.fetchNotificationPermissionState();
      if (!mounted) return;
      setState(() => _notifState = liveAfter);

      if (alertsOk || liveAfter == 'granted') {
        await ref
            .read(machineAuthProvider.notifier)
            .completePriorityPermissions();
        if (!mounted) return;
        ref.read(toastProvider.notifier).show(
              'Notifications enabled — scanning your installed games next',
              tone: ToastTone.success,
            );
        if (!ref.read(machineAuthProvider).gamesConfirmed &&
            !_initialScanTriggered) {
          _initialScanTriggered = true;
          await _runDeviceScanAndCrossMatch();
        }
      } else if (!silentOnDismiss) {
        final msg = liveAfter == 'denied'
            ? 'Notifications are currently blocked for playverzus.xyz. Open browser or device Settings to allow them, then tap Verify Access Again.'
            : 'Tap Allow on your device prompt so playverzus.xyz can deliver match & payout alerts.';
        ref.read(toastProvider.notifier).show(
              liveAfter == 'denied'
                  ? 'Permission Blocked in Settings'
                  : 'Permission Required to Continue',
              body: msg,
              tone: ToastTone.warning,
            );
      }
    } finally {
      if (mounted) setState(() => _requestingPermission = false);
    }
  }

  Future<void> _continueOnUnsupportedSafari() async {
    await ref
        .read(machineAuthProvider.notifier)
        .completePriorityPermissions(unsupportedAcknowledged: true);
    if (!mounted) return;
    if (!ref.read(machineAuthProvider).gamesConfirmed &&
        !_initialScanTriggered) {
      _initialScanTriggered = true;
      await _runDeviceScanAndCrossMatch();
    }
  }

  Future<void> _runDeviceScanAndCrossMatch() async {
    if (_scanningGames) return;
    setState(() => _scanningGames = true);
    try {
      final platformGames = ref.read(allCatalogGamesProvider);
      final res = await ref
          .read(machineAuthProvider.notifier)
          .syncDeviceGamesWithPlatform(platformGames);
      if (!mounted) return;
      setState(() {
        _selectedIds
          ..clear()
          ..addAll(ref.read(machineAuthProvider).installedGameIds);
      });
      if (!kIsWeb && res.detectedOnDevice.isNotEmpty) {
        ref.read(toastProvider.notifier).show(
              res.matchedPlatformGameIds.isNotEmpty
                  ? 'Detected ${res.detectedOnDevice.length} device app(s) · ${res.matchedPlatformGameIds.length} matched playverzus.xyz'
                  : 'Scanned ${res.detectedOnDevice.length} device app(s) — 0 matched playverzus.xyz yet',
              tone: res.matchedPlatformGameIds.isNotEmpty
                  ? ToastTone.success
                  : ToastTone.info,
            );
      }
    } finally {
      if (mounted) setState(() => _scanningGames = false);
    }
  }

  Future<void> _scanBrowserGameFolder() async {
    if (_scanningGames) return;
    setState(() => _scanningGames = true);
    try {
      final platformGames = ref.read(allCatalogGamesProvider);
      final res = await ref
          .read(machineAuthProvider.notifier)
          .scanWebGameFolderWithPlatform(platformGames);
      if (!mounted) return;
      if (res.wasCancelled) return;
      setState(() {
        _selectedIds
          ..clear()
          ..addAll(ref.read(machineAuthProvider).installedGameIds);
      });
      ref.read(toastProvider.notifier).show(
            res.matchedPlatformGameIds.isNotEmpty
                ? 'Scanned ${res.detectedOnDevice.length} folder items · ${res.matchedPlatformGameIds.length} matched playverzus.xyz'
                : 'Scanned ${res.detectedOnDevice.length} items — select your Steam/Riot/Epic/Games folder to match titles',
            tone: res.matchedPlatformGameIds.isNotEmpty
                ? ToastTone.success
                : ToastTone.info,
          );
    } finally {
      if (mounted) setState(() => _scanningGames = false);
    }
  }

  Future<void> _finishGameOnboarding() async {
    setState(() => _savingGames = true);
    try {
      final chosen = _selectedIds.toList();
      if (chosen.isNotEmpty) {
        final platformGames = ref.read(allCatalogGamesProvider);
        final firstMatch = platformGames.cast<OfficialGame?>().firstWhere(
              (g) => g?.id == chosen.first,
              orElse: () => null,
            );
        if (firstMatch != null) {
          await ref.read(activeGameProvider.notifier).selectGame(firstMatch);
        }
      }
      await ref
          .read(machineAuthProvider.notifier)
          .markGamesSetupConfirmed(gameIds: chosen);
      if (!mounted) return;
      context.go('/dashboard');
    } finally {
      if (mounted) setState(() => _savingGames = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final machine = ref.watch(machineAuthProvider);
    final isStepOne = machine.needsPriorityPermissions;
    final width = MediaQuery.sizeOf(context).width;
    final isCompact = width < 640;

    return PopScope(
      canPop: false,
      child: Scaffold(
        backgroundColor: HigColors.canvas,
        body: Stack(
          children: [
            Column(
              children: [
                // Minimal Priority Setup Top Bar (Isolated from Home Dashboard)
                Container(
                  decoration: const BoxDecoration(
                    color: HigColors.surfacePrimary,
                    border: Border(
                      bottom: BorderSide(color: HigColors.separator, width: 1),
                    ),
                  ),
                  child: SafeArea(
                    bottom: false,
                    child: SizedBox(
                      height: 60,
                      child: Padding(
                        padding: EdgeInsets.symmetric(
                          horizontal: isCompact ? 12 : 20,
                        ),
                        child: Row(
                          children: [
                            isCompact
                                ? const BrandLogo.mark(height: 24)
                                : const BrandLogo.full(height: 22),
                            const SizedBox(width: 10),
                            Expanded(
                              child: SingleChildScrollView(
                                scrollDirection: Axis.horizontal,
                                child: Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    _StepPill(
                                      step: '1',
                                      label: isCompact
                                          ? 'Access'
                                          : 'Permissions',
                                      active: isStepOne,
                                      done: !isStepOne,
                                    ),
                                    const SizedBox(width: 6),
                                    const Icon(
                                      CupertinoIcons.chevron_right,
                                      size: 12,
                                      color: HigColors.labelTertiary,
                                    ),
                                    const SizedBox(width: 6),
                                    _StepPill(
                                      step: '2',
                                      label: isCompact
                                          ? 'Games'
                                          : 'Installed Games',
                                      active: !isStepOne,
                                      done: machine.gamesConfirmed,
                                    ),
                                  ],
                                ),
                              ),
                            ),
                            const SizedBox(width: 8),
                            HigButton(
                              label: 'Sign Out',
                              size: HigButtonSize.small,
                              variant: HigButtonVariant.ghost,
                              onPressed: () async {
                                await ref
                                    .read(playerSessionProvider.notifier)
                                    .signOut();
                                if (context.mounted) context.go('/login');
                              },
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                ),

                Expanded(
                  child: isStepOne
                      ? _buildPhaseOneBackdrop()
                      : _buildPhaseTwoInstalledGames(context, machine),
                ),
              ],
            ),

            // Non-dismissable blocking permission popup overlay for Phase 1
            if (isStepOne)
              Positioned.fill(
                child: ColoredBox(
                  color: Colors.black.withValues(alpha: 0.78),
                  child: Center(
                    child: SingleChildScrollView(
                      padding: const EdgeInsets.all(20),
                      child: ConstrainedBox(
                        constraints: const BoxConstraints(maxWidth: 480),
                        child: _buildPriorityPermissionPopup(context, machine),
                      ),
                    ),
                  ),
                ),
              ),

            const FrostedToastOverlay(),
          ],
        ),
      ),
    );
  }

  Widget _buildPhaseOneBackdrop() {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const BrandLogo.mark(height: 44),
            const SizedBox(height: 16),
            Text(
              'Completing First-Time Device Setup...',
              style: HigTypography.title3(),
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 8),
            Text(
              'Enable essential device permissions before opening your arena.',
              style: HigTypography.footnote(color: HigColors.labelSecondary),
              textAlign: TextAlign.center,
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildPriorityPermissionPopup(
    BuildContext context,
    MachineAuthState machine,
  ) {
    final blocked = _notifState == 'denied';
    final unsupportedSafari =
        kIsWeb && _notifState == 'unsupported' && !machine.alertsAuthorized;
    final osLabel = machine.capabilities.osLabel;

    return Container(
      padding: const EdgeInsets.all(24),
      decoration: BoxDecoration(
        color: HigColors.surfacePrimary,
        borderRadius: BorderRadius.circular(22),
        border: Border.all(
          color: blocked
              ? HigColors.amber.withValues(alpha: 0.65)
              : HigColors.brand.withValues(alpha: 0.55),
          width: 1.2,
        ),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.55),
            blurRadius: 36,
            offset: const Offset(0, 18),
          ),
        ],
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Container(
                width: 42,
                height: 42,
                decoration: BoxDecoration(
                  color: (blocked ? HigColors.amber : HigColors.brand)
                      .withValues(alpha: 0.16),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Icon(
                  blocked
                      ? CupertinoIcons.bell_slash_fill
                      : CupertinoIcons.shield_lefthalf_fill,
                  color: blocked ? HigColors.amber : HigColors.brandBright,
                  size: 22,
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Required Device Access',
                      style: HigTypography.title3(),
                    ),
                    Text(
                      osLabel,
                      style: HigTypography.caption(
                        color: HigColors.brandBright,
                      ),
                    ),
                  ],
                ),
              ),
              const HigBadge(
                label: 'REQUIRED',
                tone: HigBadgeTone.copper,
              ),
            ],
          ),
          const SizedBox(height: 16),
          Text(
            'playverzus.xyz needs essential permissions on this device before loading your arena so opponent Ready checks, kickoffs, and payouts are never missed.',
            style: HigTypography.footnote(color: HigColors.labelSecondary),
          ),
          const SizedBox(height: 16),

          // Permission 1: Notifications (Strict Mandatory)
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: machine.alertsAuthorized
                  ? HigColors.emerald.withValues(alpha: 0.08)
                  : blocked
                      ? HigColors.amber.withValues(alpha: 0.08)
                      : HigColors.surfaceGrouped,
              borderRadius: BorderRadius.circular(14),
              border: Border.all(
                color: machine.alertsAuthorized
                    ? HigColors.emerald.withValues(alpha: 0.45)
                    : blocked
                        ? HigColors.amber.withValues(alpha: 0.5)
                        : HigColors.separator,
              ),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(
                  machine.alertsAuthorized
                      ? CupertinoIcons.checkmark_circle_fill
                      : CupertinoIcons.bell_fill,
                  size: 18,
                  color: machine.alertsAuthorized
                      ? HigColors.emerald
                      : blocked
                          ? HigColors.amber
                          : HigColors.brandBright,
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Live Match & Payout Notifications',
                        style: HigTypography.headline().copyWith(fontSize: 14),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        blocked
                            ? 'Blocked in your browser or OS settings. Enable Notifications for playverzus.xyz in site/device Settings, then tap Verify Access Again.'
                            : unsupportedSafari
                                ? 'Safari requires adding this site to your Home Screen or installing the iOS app for lock-screen push alerts.'
                                : 'Triggers your device permission prompt for Ready checks, kickoffs, and prize settlements.',
                        style: HigTypography.caption(
                          color: blocked
                              ? HigColors.amber
                              : HigColors.labelSecondary,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 10),

          // Permission 2: Device Integrity & Game Scan Access
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: HigColors.surfaceGrouped,
              borderRadius: BorderRadius.circular(14),
              border: Border.all(color: HigColors.separator),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Icon(
                  CupertinoIcons.game_controller_solid,
                  size: 18,
                  color: HigColors.emerald,
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Device Binding & Game Sync Access',
                        style: HigTypography.headline().copyWith(fontSize: 14),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        kIsWeb
                            ? 'Confirms this browser session and lets you sync installed games on the next step.'
                            : 'Allows playverzus.xyz to detect supported installed games on your device and arm 1-tap launch.',
                        style: HigTypography.caption(
                          color: HigColors.labelSecondary,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 20),

          if (unsupportedSafari) ...[
            HigButton(
              label: 'Get App / Add to Home Screen',
              icon: CupertinoIcons.arrow_down_circle_fill,
              variant: HigButtonVariant.primary,
              size: HigButtonSize.large,
              fullWidth: true,
              onPressed: () => context.push('/download'),
            ),
            const SizedBox(height: 10),
            HigButton(
              label: 'Continue in Safari Browser',
              variant: HigButtonVariant.secondary,
              size: HigButtonSize.medium,
              fullWidth: true,
              onPressed: _continueOnUnsupportedSafari,
            ),
          ] else ...[
            HigButton(
              label: blocked
                  ? 'Verify Access Again'
                  : 'Allow Required Access',
              icon: blocked
                  ? CupertinoIcons.refresh
                  : CupertinoIcons.checkmark_shield_fill,
              variant: blocked
                  ? HigButtonVariant.secondary
                  : HigButtonVariant.emerald,
              size: HigButtonSize.large,
              fullWidth: true,
              loading: _requestingPermission,
              onPressed:
                  _requestingPermission ? null : _promptRequiredPermissions,
            ),
          ],
          const SizedBox(height: 10),
          Text(
            'Required step — cannot be skipped.',
            style: HigTypography.caption(color: HigColors.labelTertiary),
            textAlign: TextAlign.center,
          ),
        ],
      ),
    );
  }

  Widget _buildPhaseTwoInstalledGames(
    BuildContext context,
    MachineAuthState machine,
  ) {
    final allPlatformGames = ref.watch(allCatalogGamesProvider);
    final handles = ref.watch(gameAccountsProvider);
    final deviceApps = machine.lastDeviceApps;

    // Cross-matched titles = ONLY games appearing in BOTH device scan AND platform catalog
    // (plus any title the player explicitly synced via search on Console/Web).
    final matchedIdSet = {
      ...deviceApps
          .map((e) => e.matchedGameId)
          .whereType<String>()
          .where((id) => id.isNotEmpty),
      ..._selectedIds,
    };

    final matchedGames = allPlatformGames
        .where((g) => matchedIdSet.contains(g.id))
        .toList()
      ..sort((a, b) {
        final aSel = _selectedIds.contains(a.id) ? 0 : 1;
        final bSel = _selectedIds.contains(b.id) ? 0 : 1;
        if (aSel != bSel) return aSel.compareTo(bSel);
        return a.displayName.compareTo(b.displayName);
      });

    // Optional manual search results ONLY when user explicitly types >= 2 chars
    // so we NEVER dump the whole platform list upfront.
    final q = _searchQuery.trim().toLowerCase();
    final searchMatches = q.length >= 2
        ? allPlatformGames
            .where((g) =>
                !matchedIdSet.contains(g.id) &&
                (g.displayName.toLowerCase().contains(q) ||
                    g.shortName.toLowerCase().contains(q) ||
                    g.platformSummary.toLowerCase().contains(q)))
            .toList()
        : const <OfficialGame>[];

    final isNative = !kIsWeb && machine.capabilities.supportsNativeGameScan;
    final hasWebFolderPicker = DeviceBridge.hasWebFolderScanner;

    return Column(
      children: [
        Expanded(
          child: ListView(
            padding: const EdgeInsets.fromLTRB(0, 20, 0, 24),
            children: [
              HigMaxWidthContainer(
                maxWidth: 820,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
              // Step 2 Header & Sync Controls
              GlassCard(
                radius: 20,
                padding: const EdgeInsets.all(20),
                borderColor: HigColors.brand.withValues(alpha: 0.4),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Container(
                          width: 44,
                          height: 44,
                          decoration: BoxDecoration(
                            color: HigColors.brand.withValues(alpha: 0.14),
                            borderRadius: BorderRadius.circular(13),
                          ),
                          child: const Icon(
                            CupertinoIcons.arrow_2_circlepath_circle_fill,
                            color: HigColors.brandBright,
                            size: 24,
                          ),
                        ),
                        const SizedBox(width: 14),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                'Detect & Cross-Match Installed Games',
                                style: HigTypography.title2(),
                              ),
                              const SizedBox(height: 4),
                              Text(
                                'Step 1 checks what is installed on ${machine.capabilities.osLabel}. Step 2 cross-matches against playverzus.xyz so only titles on BOTH remain.',
                                style: HigTypography.footnote(
                                  color: HigColors.labelSecondary,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 16),

                    // Sync Button + Auto-Sync Toggle Bar
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: HigColors.surfaceGrouped,
                        borderRadius: BorderRadius.circular(14),
                        border: Border.all(color: HigColors.separator),
                      ),
                      child: LayoutBuilder(
                        builder: (ctx, constraints) {
                          final syncControls = Wrap(
                            spacing: 8,
                            runSpacing: 8,
                            children: [
                              HigButton(
                                label: _scanningGames
                                    ? 'Scanning...'
                                    : (isNative ? 'Sync Games' : 'Re-Sync'),
                                icon: CupertinoIcons.arrow_2_circlepath,
                                size: HigButtonSize.small,
                                variant: HigButtonVariant.emerald,
                                loading: _scanningGames,
                                onPressed: _scanningGames
                                    ? null
                                    : _runDeviceScanAndCrossMatch,
                              ),
                              if (hasWebFolderPicker)
                                HigButton(
                                  label: 'Scan Game Folder',
                                  icon: CupertinoIcons.folder_fill,
                                  size: HigButtonSize.small,
                                  variant: HigButtonVariant.primary,
                                  loading: _scanningGames,
                                  onPressed: _scanningGames
                                      ? null
                                      : _scanBrowserGameFolder,
                                ),
                              if (kIsWeb)
                                HigButton(
                                  label: 'Get Auto-Sync App',
                                  icon: CupertinoIcons.arrow_down_circle,
                                  size: HigButtonSize.small,
                                  variant: HigButtonVariant.secondary,
                                  onPressed: () => context.push('/download'),
                                ),
                            ],
                          );

                          final autoSyncRow = Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Column(
                                crossAxisAlignment: CrossAxisAlignment.end,
                                children: [
                                  Text(
                                    'Auto-Sync',
                                    style: HigTypography.headline()
                                        .copyWith(fontSize: 13.5),
                                  ),
                                  Text(
                                    machine.autoSyncGamesEnabled
                                        ? 'Active on launch'
                                        : 'Manual sync only',
                                    style: HigTypography.caption(
                                      color: machine.autoSyncGamesEnabled
                                          ? HigColors.emerald
                                          : HigColors.labelTertiary,
                                    ),
                                  ),
                                ],
                              ),
                              const SizedBox(width: 8),
                              CupertinoSwitch(
                                value: machine.autoSyncGamesEnabled,
                                activeTrackColor: HigColors.emerald,
                                onChanged: (val) {
                                  ref
                                      .read(machineAuthProvider.notifier)
                                      .setAutoSyncGamesEnabled(val);
                                  if (val) {
                                    _runDeviceScanAndCrossMatch();
                                  }
                                },
                              ),
                            ],
                          );

                          if (constraints.maxWidth < 560) {
                            return Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                syncControls,
                                const SizedBox(height: 12),
                                const Divider(height: 1),
                                const SizedBox(height: 10),
                                Row(
                                  mainAxisAlignment:
                                      MainAxisAlignment.spaceBetween,
                                  children: [
                                    Expanded(
                                      child: Text(
                                        'Auto-Sync Installed Games',
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: HigTypography.footnote(
                                          color: HigColors.labelPrimary,
                                        ),
                                      ),
                                    ),
                                    const SizedBox(width: 8),
                                    CupertinoSwitch(
                                      value: machine.autoSyncGamesEnabled,
                                      activeTrackColor: HigColors.emerald,
                                      onChanged: (val) {
                                        ref
                                            .read(machineAuthProvider.notifier)
                                            .setAutoSyncGamesEnabled(val);
                                        if (val) {
                                          _runDeviceScanAndCrossMatch();
                                        }
                                      },
                                    ),
                                  ],
                                ),
                              ],
                            );
                          }

                          return Row(
                            children: [
                              Expanded(child: syncControls),
                              const SizedBox(width: 12),
                              autoSyncRow,
                            ],
                          );
                        },
                      ),
                    ),
                  ],
                ),
              ),

              const SizedBox(height: 16),

              // 1. INSTALLED ON THIS DEVICE FIRST (Raw detected device apps)
              GlassCard(
                radius: 18,
                padding: const EdgeInsets.all(18),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Expanded(
                          child: Row(
                            children: [
                              const Icon(
                                CupertinoIcons.device_laptop,
                                size: 18,
                                color: HigColors.brandBright,
                              ),
                              const SizedBox(width: 8),
                              Flexible(
                                child: Text(
                                  '1. Detected on This Device',
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: HigTypography.headline(),
                                ),
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(width: 8),
                        HigBadge(
                          label: '${deviceApps.length} FOUND',
                          tone: deviceApps.isEmpty
                              ? HigBadgeTone.neutral
                              : HigBadgeTone.copper,
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    if (_scanningGames)
                      const Padding(
                        padding: EdgeInsets.symmetric(vertical: 14),
                        child: Row(
                          children: [
                            CupertinoActivityIndicator(),
                            SizedBox(width: 10),
                            Text(
                              'Scanning installed games on your device...',
                              style: TextStyle(color: HigColors.labelSecondary),
                            ),
                          ],
                        ),
                      )
                    else if (deviceApps.isEmpty)
                      Text(
                        hasWebFolderPicker
                            ? 'Browsers cannot read your disk without permission. Tap "Scan Game Folder" above and select your Steam, Riot, Epic, or Games folder — or install the native app for automatic detection.'
                            : isNative
                                ? 'No supported game installers were found in default folders yet. Tap Sync Games after installing a title or search a Console game below.'
                                : 'Mobile browsers block direct reading of installed phone apps. Install the native playverzus.xyz app for automatic detection, or search a title below.',
                        style: HigTypography.footnote(
                          color: HigColors.labelSecondary,
                        ),
                      )
                    else ...[
                      Text(
                        'Showing apps/games found on your device${machine.lastScanSourceLabel.isNotEmpty ? ' via ${machine.lastScanSourceLabel}' : ''} before filtering:',
                        style: HigTypography.caption(
                          color: HigColors.labelTertiary,
                        ),
                      ),
                      const SizedBox(height: 10),
                      Wrap(
                        spacing: 8,
                        runSpacing: 8,
                        children: deviceApps.take(24).map((app) {
                          final matched = app.isMatchedOnPlatform;
                          return Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 10,
                              vertical: 6,
                            ),
                            decoration: BoxDecoration(
                              color: matched
                                  ? HigColors.emerald.withValues(alpha: 0.14)
                                  : HigColors.surfaceGrouped,
                              borderRadius: BorderRadius.circular(999),
                              border: Border.all(
                                color: matched
                                    ? HigColors.emerald.withValues(alpha: 0.5)
                                    : HigColors.separator,
                              ),
                            ),
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Icon(
                                  matched
                                      ? CupertinoIcons.checkmark_circle_fill
                                      : CupertinoIcons.minus_circle,
                                  size: 13,
                                  color: matched
                                      ? HigColors.emerald
                                      : HigColors.labelTertiary,
                                ),
                                const SizedBox(width: 6),
                                Text(
                                  app.name,
                                  style: HigTypography.caption(
                                    color: matched
                                        ? HigColors.labelPrimary
                                        : HigColors.labelTertiary,
                                  ).copyWith(
                                    fontWeight: matched
                                        ? FontWeight.w700
                                        : FontWeight.w500,
                                  ),
                                ),
                              ],
                            ),
                          );
                        }).toList(),
                      ),
                    ],
                  ],
                ),
              ),

              const SizedBox(height: 16),

              // 2. CROSS-MATCHED GAMES (Appearing in BOTH Device AND Platform)
              GlassCard(
                radius: 18,
                padding: const EdgeInsets.all(18),
                borderColor: matchedGames.isNotEmpty
                    ? HigColors.emerald.withValues(alpha: 0.38)
                    : HigColors.separator,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Expanded(
                          child: Row(
                            children: [
                              const Icon(
                                CupertinoIcons.checkmark_seal_fill,
                                size: 18,
                                color: HigColors.emerald,
                              ),
                              const SizedBox(width: 8),
                              Flexible(
                                child: Text(
                                  '2. Cross-Matched on playverzus.xyz',
                                  style: HigTypography.headline(),
                                  overflow: TextOverflow.ellipsis,
                                ),
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(width: 8),
                        HigBadge(
                          label: '${matchedGames.length} MATCHED',
                          tone: matchedGames.isNotEmpty
                              ? HigBadgeTone.emerald
                              : HigBadgeTone.neutral,
                        ),
                      ],
                    ),
                    const SizedBox(height: 4),
                    Text(
                      'Only titles present on BOTH your device and the platform catalog appear here.',
                      style: HigTypography.caption(
                        color: HigColors.labelSecondary,
                      ),
                    ),
                    const SizedBox(height: 14),
                    if (matchedGames.isEmpty)
                      Container(
                        padding: const EdgeInsets.all(18),
                        decoration: BoxDecoration(
                          color: HigColors.surfaceGrouped,
                          borderRadius: BorderRadius.circular(14),
                          border: Border.all(color: HigColors.separator),
                        ),
                        child: Column(
                          children: [
                            const Icon(
                              CupertinoIcons.game_controller,
                              size: 28,
                              color: HigColors.labelTertiary,
                            ),
                            const SizedBox(height: 8),
                            Text(
                              'No cross-matched games yet',
                              style: HigTypography.headline()
                                  .copyWith(fontSize: 14.5),
                            ),
                            const SizedBox(height: 4),
                            Text(
                              hasWebFolderPicker
                                  ? 'Tap "Scan Game Folder" above to detect local PC titles, or search a console/PC game below if you play on another machine.'
                                  : 'Tap Sync Games above once a supported title is installed, or search a console/external game below.',
                              style: HigTypography.caption(
                                color: HigColors.labelSecondary,
                              ),
                              textAlign: TextAlign.center,
                            ),
                          ],
                        ),
                      )
                    else
                      Column(
                        children: matchedGames.map((g) {
                          final selected = _selectedIds.contains(g.id);
                          final handle = handles[g.id];
                          return Padding(
                            padding: const EdgeInsets.only(bottom: 10),
                            child: GestureDetector(
                              onTap: () {
                                HapticFeedback.selectionClick();
                                setState(() {
                                  if (selected) {
                                    _selectedIds.remove(g.id);
                                  } else {
                                    _selectedIds.add(g.id);
                                  }
                                });
                              },
                              child: AnimatedContainer(
                                duration: const Duration(milliseconds: 140),
                                padding: const EdgeInsets.all(10),
                                decoration: BoxDecoration(
                                  color: selected
                                      ? HigColors.emerald
                                          .withValues(alpha: 0.09)
                                      : HigColors.surfaceGrouped,
                                  borderRadius: BorderRadius.circular(14),
                                  border: Border.all(
                                    color: selected
                                        ? HigColors.emerald
                                            .withValues(alpha: 0.5)
                                        : HigColors.separator,
                                  ),
                                ),
                                child: Row(
                                  children: [
                                    SizedBox(
                                      width: 44,
                                      height: 56,
                                      child: GamePosterView(
                                        game: g,
                                        borderRadius: 10,
                                      ),
                                    ),
                                    const SizedBox(width: 12),
                                    Expanded(
                                      child: Column(
                                        crossAxisAlignment:
                                            CrossAxisAlignment.start,
                                        children: [
                                          Text(
                                            g.displayName,
                                            maxLines: 1,
                                            overflow: TextOverflow.ellipsis,
                                            style: HigTypography.headline()
                                                .copyWith(fontSize: 14.5),
                                          ),
                                          const SizedBox(height: 3),
                                          Text(
                                            handle != null && handle.isNotEmpty
                                                ? '${g.platformSummary} · Handle: $handle'
                                                : '${g.platformSummary} · Matched for 1-tap launch',
                                            maxLines: 1,
                                            overflow: TextOverflow.ellipsis,
                                            style: HigTypography.caption(),
                                          ),
                                        ],
                                      ),
                                    ),
                                    const SizedBox(width: 8),
                                    HigBadge(
                                      label: selected ? 'SYNCED' : 'PAUSED',
                                      tone: selected
                                          ? HigBadgeTone.emerald
                                          : HigBadgeTone.neutral,
                                    ),
                                  ],
                                ),
                              ),
                            ),
                          );
                        }).toList(),
                      ),

                    const SizedBox(height: 14),
                    const Divider(height: 1),
                    const SizedBox(height: 12),
                    Text(
                      'Play on Console (PS5 / Xbox / Switch) or Another Device?',
                      style: HigTypography.caption(
                        color: HigColors.labelSecondary,
                      ),
                    ),
                    const SizedBox(height: 8),
                    HigTextField(
                      controller: _searchCtrl,
                      placeholder:
                          'Type a game name to add without showing all titles...',
                      prefixIcon: CupertinoIcons.search,
                      onChanged: (v) => setState(() => _searchQuery = v),
                    ),
                    if (searchMatches.isNotEmpty) ...[
                      const SizedBox(height: 10),
                      Column(
                        children: searchMatches.take(5).map((g) {
                          return Padding(
                            padding: const EdgeInsets.only(bottom: 8),
                            child: Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 12,
                                vertical: 8,
                              ),
                              decoration: BoxDecoration(
                                color: HigColors.surfaceGrouped,
                                borderRadius: BorderRadius.circular(12),
                                border: Border.all(color: HigColors.separator),
                              ),
                              child: Row(
                                children: [
                                  Expanded(
                                    child: Text(
                                      '${g.displayName} (${g.platformSummary})',
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: HigTypography.footnote(
                                        color: HigColors.labelPrimary,
                                      ),
                                    ),
                                  ),
                                  const SizedBox(width: 8),
                                  HigButton(
                                    label: 'Add Game',
                                    size: HigButtonSize.small,
                                    variant: HigButtonVariant.secondary,
                                    onPressed: () {
                                      setState(() {
                                        _selectedIds.add(g.id);
                                        _searchQuery = '';
                                        _searchCtrl.clear();
                                      });
                                    },
                                  ),
                                ],
                              ),
                            ),
                          );
                        }).toList(),
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ),
        ),
      ],
    ),
        ),
        Container(
          decoration: const BoxDecoration(
            color: HigColors.surfacePrimary,
            border: Border(
              top: BorderSide(color: HigColors.separator, width: 1),
            ),
          ),
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
          child: SafeArea(
            top: false,
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 820),
              child: SizedBox(
                width: double.infinity,
                child: HigButton(
                  label: _selectedIds.isNotEmpty
                      ? 'Enter Arena (${_selectedIds.length} Synced)'
                      : 'Continue to Arena',
                  icon: CupertinoIcons.arrow_right_circle_fill,
                  variant: HigButtonVariant.emerald,
                  size: HigButtonSize.large,
                  fullWidth: true,
                  loading: _savingGames,
                  onPressed: _savingGames ? null : _finishGameOnboarding,
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }
}

class _StepPill extends StatelessWidget {
  final String step;
  final String label;
  final bool active;
  final bool done;

  const _StepPill({
    required this.step,
    required this.label,
    required this.active,
    required this.done,
  });

  @override
  Widget build(BuildContext context) {
    final color = done
        ? HigColors.emerald
        : active
            ? HigColors.brandBright
            : HigColors.labelTertiary;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(
        color: color.withValues(alpha: active || done ? 0.14 : 0.06),
        borderRadius: BorderRadius.circular(999),
        border: Border.all(
          color: color.withValues(alpha: active || done ? 0.45 : 0.2),
        ),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(
            done
                ? CupertinoIcons.checkmark_circle_fill
                : CupertinoIcons.circle_fill,
            size: done ? 13 : 8,
            color: color,
          ),
          const SizedBox(width: 6),
          Text(
            '$step. $label',
            style: HigTypography.caption(color: color).copyWith(
              fontWeight: FontWeight.w700,
              fontSize: 11.5,
            ),
          ),
        ],
      ),
    );
  }
}

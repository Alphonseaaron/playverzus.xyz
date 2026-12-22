import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../core/catalog/official_games.dart';
import '../../core/config/app_config.dart';
import '../../core/data/arena_repository.dart';
import '../../core/network/api_client.dart';
import '../../core/network/friendly_errors.dart';
import '../../core/storage/app_state.dart';
import '../../design_system/layout/responsive.dart';
import '../../design_system/tokens/hig_tokens.dart';
import '../../design_system/widgets/hig_primitives.dart';
import '../matchroom/vision_capture.dart';

class TournamentsScreen extends ConsumerStatefulWidget {
  const TournamentsScreen({super.key});

  @override
  ConsumerState<TournamentsScreen> createState() => _TournamentsScreenState();
}

class _TournamentsScreenState extends ConsumerState<TournamentsScreen> {
  bool _onlyActiveGame = true; // Individually scoped per selected game by default
  int _blitzTier = 0; // 0 = All, 1..5
  int _feeFilter = 0; // 0 = All, 1 = Free, 2 = Cash
  String? _joiningId;
  bool _heatsLoading = false;
  List<Map<String, dynamic>> _heats = const [];
  String? _heatBusyId;
  final Map<String, String> _heatNonces = {};
  final Map<String, String> _heatResults = {};

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _loadHeats());
  }

  Future<void> _loadHeats() async {
    if (!mounted) return;
    setState(() => _heatsLoading = true);
    try {
      final res = await ApiClient.get('/tournaments/heats');
      if (res is List) {
        _heats = res.whereType<Map<String, dynamic>>().toList();
      }
    } catch (_) {}
    if (mounted) setState(() => _heatsLoading = false);
  }

  Future<void> _joinShowdownHeat(Map<String, dynamic> heat) async {
    final heatId = (heat['id'] ?? '').toString();
    if (heatId.isEmpty) return;
    setState(() => _heatBusyId = heatId);
    try {
      final res = await ApiClient.post('/tournaments/heats/$heatId/join');
      if (res is Map<String, dynamic>) {
        final session = res['session'] as Map<String, dynamic>?;
        final nonce = session?['nonce']?.toString();
        if (nonce != null && nonce.isNotEmpty) {
          _heatNonces[heatId] = nonce;
        }
      }
      await _loadHeats();
      if (!mounted) return;
      final code = _heatNonces[heatId];
      ref.read(toastProvider.notifier).show(
            'Joined Showdown Heat!',
            body: code != null
                ? 'Your live verification code is $code. Show or speak it in your capture.'
                : 'Complete your automatic live AI computer vision run before the heat closes.',
            tone: ToastTone.success,
          );
    } on ApiException catch (e) {
      if (!mounted) return;
      ref.read(toastProvider.notifier).show(e.message, tone: ToastTone.error);
    } finally {
      if (mounted) setState(() => _heatBusyId = null);
    }
  }

  Future<void> _refreshHeatCode(String heatId) async {
    setState(() => _heatBusyId = heatId);
    try {
      final res = await ApiClient.post('/tournaments/heats/$heatId/session');
      if (res is Map<String, dynamic> && res['nonce'] != null) {
        _heatNonces[heatId] = res['nonce'].toString();
        if (!mounted) return;
        ref.read(toastProvider.notifier).show(
              'Live Code Ready: ${_heatNonces[heatId]}',
              body: 'Include this code at the start of your video or screen capture.',
              tone: ToastTone.info,
            );
      }
    } on ApiException catch (e) {
      if (!mounted) return;
      ref.read(toastProvider.notifier).show(e.message, tone: ToastTone.error);
    } finally {
      if (mounted) setState(() => _heatBusyId = null);
    }
  }

  Future<void> _startAutoHeatCapture(Map<String, dynamic> heat) async {
    final heatId = (heat['id'] ?? '').toString();
    if (heatId.isEmpty) return;
    final category = (heat['category'] ?? 'MOBILE_GAME').toString();
    final useCamera = category == 'FITNESS_VIDEO' || category == 'SPORTS_VIDEO';

    setState(() => _heatBusyId = heatId);
    try {
      final captured = useCamera
          ? await VisionCapture.captureLiveCamera()
          : await VisionCapture.captureLiveScreen();
      if (captured == null || captured.frames.isEmpty) {
        if (!mounted) return;
        ref.read(toastProvider.notifier).show(
              'Auto AI Computer Vision Capture Cancelled',
              body: useCamera
                  ? 'Allow live camera access to verify your live attempt automatically (no manual file uploads).'
                  : 'Allow live screen capture to verify your live run automatically (no manual file uploads).',
              tone: ToastTone.info,
            );
        return;
      }

      final res = await ApiClient.post('/tournaments/heats/$heatId/submit', data: {
        'frames': captured.frames,
        if (_heatNonces[heatId] != null) 'expectedNonce': _heatNonces[heatId],
      });
      if (res is Map<String, dynamic>) {
        final vision = res['vision'] as Map<String, dynamic>?;
        final accepted = res['accepted'] == true;
        final metric = vision?['metricValue'];
        final unit = (vision?['unit'] ?? heat['unit'] ?? 'pts').toString();
        final flags = (vision?['flags'] as List?)?.join(' ') ?? '';
        _heatResults[heatId] = accepted
            ? 'AI Vision Verified: $metric $unit (Rank #${res['rank'] ?? '-'})'
            : (flags.isNotEmpty ? flags : 'Could not verify score from live feed.');
        if (!mounted) return;
        ref.read(toastProvider.notifier).show(
              accepted ? 'Showdown Run Verified!' : 'Live Capture Needs Retry',
              body: _heatResults[heatId],
              tone: accepted ? ToastTone.success : ToastTone.warning,
            );
      }
      await _loadHeats();
    } on ApiException catch (e) {
      if (!mounted) return;
      ref.read(toastProvider.notifier).show(e.message, tone: ToastTone.error);
    } finally {
      if (mounted) setState(() => _heatBusyId = null);
    }
  }

  String _fmt(PaymentGatewayMode gw, double usd) {
    if (usd == 0) return 'FREE';
    return AppConfig.formatUsdc(usd);
  }

  Color _tierColor(int tier) {
    return switch (tier) {
      1 => HigColors.emerald,
      2 => HigColors.blue,
      3 => HigColors.indigo,
      4 => HigColors.amber,
      _ => HigColors.crimson,
    };
  }

  String _tierLabel(int tier, PaymentGatewayMode gw, double feeUsd) {
    final name = switch (tier) {
      1 => 'TIER 1 · STARTER',
      2 => 'TIER 2 · CHALLENGER',
      3 => 'TIER 3 · CHAMPION',
      4 => 'TIER 4 · MASTER',
      _ => 'TIER 5 · GRANDMASTER',
    };
    return '$name (${_fmt(gw, feeUsd)})';
  }

  Future<void> _joinPool(TournamentModel pool) async {
    final session = ref.read(playerSessionProvider);
    setState(() => _joiningId = pool.id);
    try {
      final updated = await ref
          .read(arenaDataProvider.notifier)
          .joinTournament(pool.id, session.username, session.countryCode);
      if (!mounted) return;

      if (updated != null) {
        final filled = updated.isFull;
        ref.read(toastProvider.notifier).show(
              filled ? 'Blitz Pool Full · Bracket Live!' : 'Joined Blitz Pool!',
              body: filled
                  ? '${updated.name} filled 5/5! Matchrooms are live and a new pool auto-opened.'
                  : '${updated.enrolledCount}/5 Players seated (${updated.slotsLeft} left).',
              tone: ToastTone.success,
            );
        context.push('/tournaments/${updated.id}');
      }
    } on ApiException catch (e) {
      if (!mounted) return;
      ref.read(toastProvider.notifier).show(e.message, tone: ToastTone.error);
    } catch (e) {
      if (!mounted) return;
      ref.read(toastProvider.notifier).show(
            FriendlyError.humanize(e),
            tone: ToastTone.error,
          );
    } finally {
      if (mounted) setState(() => _joiningId = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final activeGame = ref.watch(activeGameProvider);
    final machine = ref.watch(machineAuthProvider);
    final gateway = ref.watch(paymentGatewayProvider);
    final arena = ref.watch(arenaDataProvider);
    final session = ref.watch(playerSessionProvider);
    final isCompact = Responsive.isCompact(context);

    final visibleBlitz = arena.blitzPools.where((p) {
      if (_blitzTier != 0 && p.tier != _blitzTier) return false;
      if (_onlyActiveGame && p.gameId != activeGame.id) return false;
      return true;
    }).toList();

    final visibleCups = arena.tournaments.where((t) {
      if (_onlyActiveGame && t.gameId != activeGame.id) return false;
      if (_feeFilter == 1 && t.entryFeeUsd > 0) return false;
      if (_feeFilter == 2 && t.entryFeeUsd == 0) return false;
      return true;
    }).toList();

    return ListView(
      padding: const EdgeInsets.only(bottom: 100),
      children: [
        HigMaxWidthContainer(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // 1. TOURNAMENTS & CHAMPIONSHIPS HERO
              if (arena.errorMessage != null) ...[
                HigErrorBanner(
                  message: arena.errorMessage!,
                  onRetry: () =>
                      ref.read(arenaDataProvider.notifier).refreshFromApi(),
                ),
                const SizedBox(height: 14),
              ],
              if (arena.loading &&
                  arena.blitzPools.isEmpty &&
                  arena.tournaments.isEmpty) ...[
                const HigLoadingCard(message: 'Loading brackets and Blitz pools...'),
                const SizedBox(height: 14),
              ],
              GlassCard(
                radius: 20,
                padding: const EdgeInsets.all(20),
                child: Column(
                  children: [
                    Row(
                      children: [
                        SizedBox(
                          width: 48,
                          height: 64,
                          child: GamePosterView(game: activeGame, borderRadius: 10),
                        ),
                        const SizedBox(width: 14),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Wrap(
                                spacing: 6,
                                runSpacing: 6,
                                children: [
                                  const HigBadge(
                                    label: 'OFFICIAL & COMMUNITY CUPS',
                                    tone: HigBadgeTone.copper,
                                  ),
                                  if (arena.syncedWithApi)
                                    const HigBadge(
                                      label: 'LIVE API SYNCED',
                                      tone: HigBadgeTone.emerald,
                                    ),
                                ],
                              ),
                              const SizedBox(height: 6),
                              Text('Tournaments & Blitz Sit & Go',
                                  style: HigTypography.title2()),
                              Text(
                                '5-Player Auto-Firing Blitz Pools, Single & Double Elimination, Swiss & Round Robin.',
                                style: HigTypography.footnote(),
                              ),
                            ],
                          ),
                        ),
                        if (!isCompact) ...[
                          HigButton(
                            label: 'Create Tournament',
                            icon: CupertinoIcons.add,
                            onPressed: () => context.push('/tournaments/new'),
                          ),
                        ],
                      ],
                    ),
                    if (isCompact) ...[
                      const SizedBox(height: 14),
                      HigButton(
                        label: 'Create Tournament',
                        icon: CupertinoIcons.add,
                        size: HigButtonSize.small,
                        fullWidth: true,
                        onPressed: () => context.push('/tournaments/new'),
                      ),
                    ],
                  ],
                ),
              ),

              const SizedBox(height: 14),

              // Active Game vs All Games Filter (Lag-free HigSegmentedControl)
              LayoutBuilder(
                builder: (context, constraints) {
                  final seg = HigSegmentedControl<bool>(
                    groupValue: _onlyActiveGame,
                    onChanged: (v) => setState(() => _onlyActiveGame = v),
                    segments: {
                      true: '${activeGame.shortName} Only',
                      false:
                          'All Arenas (${arena.blitzPools.length + arena.tournaments.length})',
                    },
                  );
                  final refreshBtn = HigButton(
                    label: 'Refresh Queues',
                    icon: CupertinoIcons.refresh,
                    size: HigButtonSize.small,
                    variant: HigButtonVariant.secondary,
                    loading: arena.loading || _heatsLoading,
                    fullWidth: constraints.maxWidth < 520,
                    onPressed: () {
                      ref.read(arenaDataProvider.notifier).refreshFromApi();
                      _loadHeats();
                    },
                  );
                  if (constraints.maxWidth < 520) {
                    return Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        seg,
                        const SizedBox(height: 10),
                        refreshBtn,
                      ],
                    );
                  }
                  return Row(
                    children: [
                      Expanded(child: seg),
                      const SizedBox(width: 12),
                      refreshBtn,
                    ],
                  );
                },
              ),

              const SizedBox(height: 22),

              // ===============================================================
              // 1B. COMPUTER VISION SHOWDOWN HEATS (ASYNC 5-PLAYER)
              // ===============================================================
              if (_heats.isNotEmpty) ...[
                Wrap(
                  spacing: 8,
                  runSpacing: 6,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const Icon(
                          CupertinoIcons.videocam_fill,
                          color: HigColors.brandBright,
                          size: 18,
                        ),
                        const SizedBox(width: 6),
                        Flexible(
                          child: Text(
                            'AI Computer Vision Showdown Heats',
                            style: HigTypography.title3(),
                          ),
                        ),
                      ],
                    ),
                    const HigBadge(
                      label: 'AUTO LIVE CAPTURE · 70/30 SPLIT',
                      tone: HigBadgeTone.indigo,
                    ),
                  ],
                ),
                const SizedBox(height: 4),
                Text(
                  'Compete anytime inside the heat window. Mint your PVZ-XXXX live code, start automatic live AI computer vision capture (zero manual file uploads), and rank #1–#5 automatically.',
                  style: HigTypography.footnote(),
                ),
                const SizedBox(height: 12),
                LayoutBuilder(
                  builder: (context, constraints) {
                    final cols = constraints.maxWidth >= 980
                        ? 2
                        : 1;
                    final cardWidth =
                        (constraints.maxWidth - (cols - 1) * 14) / cols;
                    final openHeats = _heats
                        .where((h) => h['status'] != 'COMPLETED')
                        .take(4)
                        .toList();
                    return Wrap(
                      spacing: 14,
                      runSpacing: 14,
                      children: openHeats.map((heat) {
                        final heatId = (heat['id'] ?? '').toString();
                        final name = (heat['name'] ?? 'Showdown Heat').toString();
                        final rule = (heat['challengeRule'] ?? '').toString();
                        final cat = (heat['category'] ?? 'MOBILE_GAME')
                            .toString()
                            .replaceAll('_', ' ');
                        final fee = (heat['entryFeeUsdc'] as num?)?.toDouble() ?? 0.0;
                        final prize = (heat['prizePoolUsdc'] as num?)?.toDouble() ?? 0.0;
                        final count = (heat['entrantsCount'] as num?)?.toInt() ?? 0;
                        final maxP = (heat['maxPlayers'] as num?)?.toInt() ?? 5;
                        final unit = (heat['unit'] ?? 'pts').toString();
                        final leaderboard = (heat['leaderboard'] as List?)
                                ?.whereType<Map<String, dynamic>>()
                                .toList() ??
                            const [];
                        final alreadyIn = leaderboard.any((e) =>
                            (e['userId'] ?? '').toString() == session.userId &&
                            session.userId.isNotEmpty);
                        final nonce = _heatNonces[heatId];
                        final resultNote = _heatResults[heatId];

                        return SizedBox(
                          width: cardWidth,
                          child: GlassCard(
                            radius: 18,
                            padding: const EdgeInsets.all(16),
                            borderColor: HigColors.brand.withValues(alpha: 0.42),
                            backgroundColor:
                                HigColors.brand.withValues(alpha: 0.05),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Wrap(
                                  spacing: 6,
                                  runSpacing: 6,
                                  alignment: WrapAlignment.spaceBetween,
                                  children: [
                                    HigBadge(
                                      label: cat,
                                      tone: HigBadgeTone.indigo,
                                    ),
                                    HigBadge(
                                      label: fee > 0
                                          ? 'ENTRY ${_fmt(gateway, fee)} · PRIZE ${_fmt(gateway, prize)}'
                                          : 'FREE PRACTICE HEAT',
                                      tone: fee > 0
                                          ? HigBadgeTone.emerald
                                          : HigBadgeTone.copper,
                                    ),
                                    Text(
                                      '$count/$maxP',
                                      style: HigTypography.mono(
                                        size: 12,
                                        color: HigColors.labelPrimary,
                                      ),
                                    ),
                                  ],
                                ),
                                const SizedBox(height: 10),
                                Text(name, style: HigTypography.headline()),
                                const SizedBox(height: 4),
                                Text(
                                  rule,
                                  maxLines: 2,
                                  overflow: TextOverflow.ellipsis,
                                  style: HigTypography.caption(),
                                ),
                                if (leaderboard.isNotEmpty) ...[
                                  const SizedBox(height: 10),
                                  Container(
                                    padding: const EdgeInsets.all(10),
                                    decoration: BoxDecoration(
                                      color: HigColors.surfaceGrouped,
                                      borderRadius: BorderRadius.circular(10),
                                    ),
                                    child: Column(
                                      children: leaderboard.take(3).map((row) {
                                        final pl = row['placement'];
                                        final uname = (row['username'] ?? 'player').toString();
                                        final score = row['bestScore'];
                                        return Padding(
                                          padding: const EdgeInsets.symmetric(vertical: 2),
                                          child: Row(
                                            mainAxisAlignment:
                                                MainAxisAlignment.spaceBetween,
                                            children: [
                                              Text(
                                                '${pl != null ? '#$pl' : '•'} @$uname',
                                                style: HigTypography.caption(
                                                  color: HigColors.labelPrimary,
                                                ),
                                              ),
                                              Text(
                                                score != null
                                                    ? '$score $unit'
                                                    : 'Awaiting clip',
                                                style: HigTypography.mono(
                                                  size: 11,
                                                  color: score != null
                                                      ? HigColors.emerald
                                                      : HigColors.labelTertiary,
                                                ),
                                              ),
                                            ],
                                          ),
                                        );
                                      }).toList(),
                                    ),
                                  ),
                                ],
                                if (nonce != null) ...[
                                  const SizedBox(height: 8),
                                  GestureDetector(
                                    onTap: () {
                                      Clipboard.setData(ClipboardData(text: nonce));
                                      ref.read(toastProvider.notifier).show(
                                            'Live Code Copied: $nonce',
                                            tone: ToastTone.info,
                                          );
                                    },
                                    child: Container(
                                      padding: const EdgeInsets.symmetric(
                                          horizontal: 10, vertical: 6),
                                      decoration: BoxDecoration(
                                        color: HigColors.emerald
                                            .withValues(alpha: 0.14),
                                        borderRadius: BorderRadius.circular(8),
                                        border: Border.all(
                                          color: HigColors.emerald
                                              .withValues(alpha: 0.45),
                                        ),
                                      ),
                                      child: Text(
                                        'LIVE CODE: $nonce (tap to copy)',
                                        style: HigTypography.mono(
                                          size: 11.5,
                                          color: HigColors.emerald,
                                        ),
                                      ),
                                    ),
                                  ),
                                ],
                                if (resultNote != null) ...[
                                  const SizedBox(height: 6),
                                  Text(
                                    resultNote,
                                    style: HigTypography.caption(
                                      color: HigColors.brandBright,
                                    ),
                                  ),
                                ],
                                const SizedBox(height: 12),
                                Wrap(
                                  spacing: 8,
                                  runSpacing: 8,
                                  children: [
                                    if (!alreadyIn)
                                      HigButton(
                                        label: fee > 0
                                            ? 'Join Heat (${_fmt(gateway, fee)})'
                                            : 'Join Free Heat',
                                        icon: CupertinoIcons.videocam_fill,
                                        size: HigButtonSize.small,
                                        loading: _heatBusyId == heatId,
                                        onPressed: () => _joinShowdownHeat(heat),
                                      )
                                    else ...[
                                      HigButton(
                                        label: nonce == null
                                            ? 'Get Live Code'
                                            : 'New Code',
                                        icon: CupertinoIcons.qrcode,
                                        size: HigButtonSize.small,
                                        variant: HigButtonVariant.secondary,
                                        loading: _heatBusyId == heatId,
                                        onPressed: () => _refreshHeatCode(heatId),
                                      ),
                                      HigButton(
                                        label: (heat['category'] == 'FITNESS_VIDEO' ||
                                                heat['category'] == 'SPORTS_VIDEO')
                                            ? 'Start Live AI Camera'
                                            : 'Start Auto AI Screen Verify',
                                        icon: CupertinoIcons.viewfinder,
                                        size: HigButtonSize.small,
                                        variant: HigButtonVariant.emerald,
                                        loading: _heatBusyId == heatId,
                                        onPressed: () => _startAutoHeatCapture(heat),
                                      ),
                                    ],
                                  ],
                                ),
                              ],
                            ),
                          ),
                        );
                      }).toList(),
                    );
                  },
                ),
                const SizedBox(height: 24),
                const Divider(height: 1),
                const SizedBox(height: 20),
              ],

              // ===============================================================
              // 2. 5-PLAYER BLITZ SIT & GO SECTION (TIERS 1-5 + AUTO-CLONE)
              // ===============================================================
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Wrap(
                          spacing: 8,
                          runSpacing: 6,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: [
                            Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                const Icon(
                                  CupertinoIcons.bolt_fill,
                                  color: HigColors.emerald,
                                  size: 18,
                                ),
                                const SizedBox(width: 6),
                                Text('5-Player Blitz Sit & Go',
                                    style: HigTypography.title3()),
                              ],
                            ),
                            const HigBadge(
                              label: 'LIVE QUEUES',
                              tone: HigBadgeTone.emerald,
                            ),
                          ],
                        ),
                        const SizedBox(height: 4),
                        Text(
                          'Fast 5-player knockout pools. Net prize pool splits 1st (70%) & 2nd (30%). Auto-clones a new pool the second 5/5 fills!',
                          style: HigTypography.footnote(),
                        ),
                      ],
                    ),
                  ),
                ],
              ),

              const SizedBox(height: 12),

              // Tier 1-5 Filter Strip (Wrap — zero right-edge clipping)
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  _tierChip(0, 'All Tiers', HigColors.brand),
                  _tierChip(1, 'T1 · ${_fmt(gateway, 10)}', HigColors.emerald),
                  _tierChip(2, 'T2 · ${_fmt(gateway, 50)}', HigColors.blue),
                  _tierChip(3, 'T3 · ${_fmt(gateway, 100)}', HigColors.indigo),
                  _tierChip(4, 'T4 · ${_fmt(gateway, 200)}', HigColors.amber),
                  _tierChip(5, 'T5 · ${_fmt(gateway, 500)}', HigColors.crimson),
                ],
              ),

              const SizedBox(height: 14),

              if (visibleBlitz.isEmpty)
                GlassCard(
                  radius: 18,
                  padding: const EdgeInsets.all(22),
                  child: Column(
                    children: [
                      Text(
                        'No Blitz Pools match this filter',
                        style: HigTypography.headline(),
                      ),
                      const SizedBox(height: 8),
                      HigButton(
                        label: 'Show All Blitz Tiers & Games',
                        size: HigButtonSize.small,
                        variant: HigButtonVariant.secondary,
                        onPressed: () => setState(() {
                          _blitzTier = 0;
                          _onlyActiveGame = false;
                        }),
                      ),
                    ],
                  ),
                )
              else
                LayoutBuilder(
                  builder: (context, constraints) {
                    final cols = constraints.maxWidth >= 980
                        ? 3
                        : constraints.maxWidth >= 600
                            ? 2
                            : 1;
                    final cardWidth =
                        (constraints.maxWidth - (cols - 1) * 14) / cols;
                    return Wrap(
                      spacing: 14,
                      runSpacing: 14,
                      children: visibleBlitz.map((pool) {
                        final g = findOfficialGameById(pool.gameId);
                        final accent = _tierColor(pool.tier);
                        final rake = PlatformRakeSchedule.blitzRakeRate(pool.tier);
                        final netPool = pool.entryFeeUsd * 5 * (1.0 - rake);
                        final firstPrize = netPool * 0.70;
                        final secondPrize = netPool * 0.30;
                        final alreadyIn = pool.entrants
                            .any((e) => e.username == session.username);

                        return SizedBox(
                          width: cardWidth,
                          child: GlassCard(
                            radius: 18,
                            padding: const EdgeInsets.all(16),
                            borderColor: accent.withValues(alpha: 0.45),
                            backgroundColor: accent.withValues(alpha: 0.05),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Row(
                                  mainAxisAlignment:
                                      MainAxisAlignment.spaceBetween,
                                  children: [
                                    Flexible(
                                      child: HigBadge(
                                        label: _tierLabel(
                                          pool.tier,
                                          gateway,
                                          pool.entryFeeUsd,
                                        ),
                                        tone: pool.tier == 1
                                            ? HigBadgeTone.emerald
                                            : pool.tier == 3
                                                ? HigBadgeTone.indigo
                                                : pool.tier == 5
                                                    ? HigBadgeTone.crimson
                                                    : HigBadgeTone.copper,
                                      ),
                                    ),
                                    const SizedBox(width: 8),
                                    Text(
                                      '${pool.enrolledCount}/5',
                                      style: HigTypography.mono(
                                        size: 13,
                                        color: HigColors.labelPrimary,
                                      ),
                                    ),
                                  ],
                                ),
                                const SizedBox(height: 12),
                                Row(
                                  children: [
                                    SizedBox(
                                      width: 38,
                                      height: 50,
                                      child: GamePosterView(
                                          game: g, borderRadius: 8),
                                    ),
                                    const SizedBox(width: 10),
                                    Expanded(
                                      child: Column(
                                        crossAxisAlignment:
                                            CrossAxisAlignment.start,
                                        children: [
                                          Text(
                                            g.displayName,
                                            maxLines: 1,
                                            overflow: TextOverflow.ellipsis,
                                            style: HigTypography.headline(),
                                          ),
                                          const SizedBox(height: 2),
                                          Text(
                                            '1st: ${_fmt(gateway, firstPrize)} · 2nd: ${_fmt(gateway, secondPrize)}',
                                            maxLines: 1,
                                            overflow: TextOverflow.ellipsis,
                                            style: HigTypography.mono(
                                              size: 10.5,
                                              color: HigColors.emerald,
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                  ],
                                ),
                                const SizedBox(height: 12),
                                Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Row(
                                      mainAxisAlignment:
                                          MainAxisAlignment.spaceBetween,
                                      children: [
                                        Text('Queue Fill',
                                            style: HigTypography.caption()),
                                        Text(
                                          pool.isFull
                                              ? 'BRACKET LIVE'
                                              : '${pool.slotsLeft} Slots Left',
                                          style: HigTypography.mono(
                                            size: 10.5,
                                            color: pool.isFull
                                                ? HigColors.copperBright
                                                : HigColors.emerald,
                                          ),
                                        ),
                                      ],
                                    ),
                                    const SizedBox(height: 6),
                                    ClipRRect(
                                      borderRadius: BorderRadius.circular(999),
                                      child: LinearProgressIndicator(
                                        value: pool.enrolledCount / 5.0,
                                        minHeight: 6,
                                        backgroundColor:
                                            HigColors.surfaceElevated,
                                        valueColor:
                                            AlwaysStoppedAnimation(accent),
                                      ),
                                    ),
                                  ],
                                ),
                                const SizedBox(height: 14),
                                Row(
                                  children: [
                                    Expanded(
                                      child: HigButton(
                                        label: alreadyIn
                                            ? 'View Bracket'
                                            : pool.isFull
                                                ? 'Watch Bracket'
                                                : 'Join (${_fmt(gateway, pool.entryFeeUsd)})',
                                        icon: alreadyIn
                                            ? CupertinoIcons.checkmark_alt
                                            : CupertinoIcons.bolt_fill,
                                        size: HigButtonSize.small,
                                        variant: alreadyIn || pool.isFull
                                            ? HigButtonVariant.secondary
                                            : HigButtonVariant.primary,
                                        fullWidth: true,
                                        loading: _joiningId == pool.id,
                                        onPressed: () {
                                          if (alreadyIn || pool.isFull) {
                                            context.push(
                                                '/tournaments/${pool.id}');
                                          } else {
                                            _joinPool(pool);
                                          }
                                        },
                                      ),
                                    ),
                                    const SizedBox(width: 8),
                                    HigButton(
                                      label: 'Invite',
                                      icon: CupertinoIcons.share,
                                      size: HigButtonSize.small,
                                      variant: HigButtonVariant.secondary,
                                      onPressed: () {
                                        Clipboard.setData(
                                          ClipboardData(
                                            text:
                                                'https://playverzus.xyz/#/tournaments/${pool.id}',
                                          ),
                                        );
                                        ref.read(toastProvider.notifier).show(
                                              'Blitz Invite Link Copied',
                                              body:
                                                  'Share with opponents to fill the ${pool.slotsLeft} remaining slots!',
                                              tone: ToastTone.info,
                                            );
                                      },
                                    ),
                                  ],
                                ),
                              ],
                            ),
                          ),
                        );
                      }).toList(),
                    );
                  },
                ),

              const SizedBox(height: 28),
              const Divider(height: 1),
              const SizedBox(height: 22),

              // ===============================================================
              // 3. OFFICIAL & COMMUNITY CHAMPIONSHIP CUPS
              // ===============================================================
              Wrap(
                alignment: WrapAlignment.spaceBetween,
                crossAxisAlignment: WrapCrossAlignment.center,
                spacing: 12,
                runSpacing: 12,
                children: [
                  ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 520),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('Official & Community Cups',
                            style: HigTypography.title3()),
                        const SizedBox(height: 2),
                        Text(
                          'Single Elimination, Double Elimination, Round Robin & Swiss Brackets.',
                          style: HigTypography.footnote(),
                        ),
                      ],
                    ),
                  ),
                  SizedBox(
                    width: isCompact ? double.infinity : 260,
                    child: HigSegmentedControl<int>(
                      groupValue: _feeFilter,
                      onChanged: (v) => setState(() => _feeFilter = v),
                      segments: const {
                        0: 'All',
                        1: 'Free',
                        2: 'Cash',
                      },
                    ),
                  ),
                ],
              ),

              const SizedBox(height: 14),

              if (visibleCups.isEmpty)
                HigEmptyState(
                  icon: CupertinoIcons.rosette,
                  title: 'No Open Cups Right Now',
                  subtitle: _onlyActiveGame
                      ? 'No community brackets are open for ${activeGame.displayName} right now — create one or switch to All Arenas.'
                      : 'No scheduled cups match this filter yet. Launch a custom Single/Double Elim, Swiss, or Round Robin bracket.',
                  actionLabel: 'Create Tournament',
                  onAction: () => context.push('/tournaments/new'),
                )
              else
                LayoutBuilder(
                builder: (context, constraints) {
                  final cols = constraints.maxWidth >= 980
                      ? 3
                      : constraints.maxWidth >= 600
                          ? 2
                          : 1;
                  final cardWidth =
                      (constraints.maxWidth - (cols - 1) * 14) / cols;
                  return Wrap(
                    spacing: 14,
                    runSpacing: 14,
                    children: visibleCups.map((cup) {
                      final g = findOfficialGameById(cup.gameId);
                      return SizedBox(
                        width: cardWidth,
                        child: GlassCard(
                          radius: 18,
                          padding: const EdgeInsets.all(16),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Wrap(
                                spacing: 6,
                                runSpacing: 6,
                                alignment: WrapAlignment.spaceBetween,
                                children: [
                                  HigBadge(
                                    label: cup.format.replaceAll('_', ' '),
                                    tone: HigBadgeTone.indigo,
                                  ),
                                  HigBadge(
                                    label:
                                        'PRIZE ${_fmt(gateway, cup.prizePoolUsd)}',
                                    tone: HigBadgeTone.emerald,
                                  ),
                                  if (g.isBuiltInBoardGame)
                                    const HigBadge(
                                      label: 'BUILT-IN',
                                      tone: HigBadgeTone.emerald,
                                    )
                                  else if (machine.installedGameIds
                                      .contains(cup.gameId))
                                    const HigBadge(
                                      label: 'INSTALLED',
                                      tone: HigBadgeTone.emerald,
                                    ),
                                ],
                              ),
                              const SizedBox(height: 12),
                              Row(
                                children: [
                                  SizedBox(
                                    width: 40,
                                    height: 52,
                                    child: GamePosterView(
                                        game: g, borderRadius: 8),
                                  ),
                                  const SizedBox(width: 12),
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.start,
                                      children: [
                                        Text(
                                          cup.name,
                                          maxLines: 2,
                                          overflow: TextOverflow.ellipsis,
                                          style: HigTypography.headline(),
                                        ),
                                        const SizedBox(height: 2),
                                        Text(
                                          '${g.displayName} · ${cup.enrolledCount}/${cup.size} Players · Entry ${_fmt(gateway, cup.entryFeeUsd)}',
                                          maxLines: 2,
                                          overflow: TextOverflow.ellipsis,
                                          style: HigTypography.footnote(),
                                        ),
                                      ],
                                    ),
                                  ),
                                ],
                              ),
                              const SizedBox(height: 14),
                              Row(
                                children: [
                                  Expanded(
                                    child: HigButton(
                                      label: 'Open Bracket',
                                      icon: CupertinoIcons.rosette,
                                      size: HigButtonSize.small,
                                      fullWidth: true,
                                      onPressed: () =>
                                          context.push('/tournaments/${cup.id}'),
                                    ),
                                  ),
                                  const SizedBox(width: 8),
                                  HigButton(
                                    label: 'Share',
                                    icon: CupertinoIcons.share,
                                    size: HigButtonSize.small,
                                    variant: HigButtonVariant.secondary,
                                    onPressed: () {
                                      Clipboard.setData(
                                        ClipboardData(
                                          text:
                                              'https://playverzus.xyz/tournaments/${cup.id}',
                                        ),
                                      );
                                      ref.read(toastProvider.notifier).show(
                                            'Tournament Link Copied',
                                            body:
                                                'Send link so opponents can register directly.',
                                            tone: ToastTone.info,
                                          );
                                    },
                                  ),
                                ],
                              ),
                            ],
                          ),
                        ),
                      );
                    }).toList(),
                  );
                },
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _tierChip(int tier, String label, Color accent) {
    final sel = _blitzTier == tier;
    return GestureDetector(
      onTap: () {
        HapticFeedback.selectionClick();
        setState(() => _blitzTier = tier);
      },
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 7),
        decoration: BoxDecoration(
          color: sel ? accent : HigColors.surfacePrimary,
          borderRadius: BorderRadius.circular(11),
          border: Border.all(
            color: sel ? accent : HigColors.glassBorder,
            width: 0.75,
          ),
        ),
        child: Text(
          label,
          style: HigTypography.mono(
            size: 11,
            color: sel ? Colors.white : HigColors.labelSecondary,
          ),
        ),
      ),
    );
  }
}

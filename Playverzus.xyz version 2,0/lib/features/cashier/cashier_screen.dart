import 'dart:async';
import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:qr_flutter/qr_flutter.dart';
import '../../core/config/app_config.dart';
import '../../core/network/api_client.dart';
import '../../core/storage/app_state.dart';
import '../../design_system/layout/responsive.dart';
import '../../design_system/tokens/hig_tokens.dart';
import '../../design_system/widgets/brand_logo.dart';
import '../../design_system/widgets/hig_primitives.dart';

class CashierScreen extends ConsumerStatefulWidget {
  const CashierScreen({super.key});

  @override
  ConsumerState<CashierScreen> createState() => _CashierScreenState();
}

class _CashierScreenState extends ConsumerState<CashierScreen> {
  int _tab = 0; // 0 = Deposit, 1 = Withdraw, 2 = History
  bool _faucetLoading = false;
  bool _faucetClaimed = false;
  bool _submitting = false;
  bool _loadingHistory = false;
  bool _loadingDepositWallet = false;
  bool _syncingDepositWallet = false;
  bool _copiedDepositAddr = false;
  bool _expressPayout = false;
  String? _error;
  String? _walletLoadErr;
  String? _depositSyncNote;
  bool _depositSyncSuccess = false;
  Map<String, dynamic>? _depositWallet;
  String? _amountErr;
  String? _destErr;
  List<Map<String, dynamic>> _transactions = const [];

  final TextEditingController _usdcCtrl = TextEditingController();
  final TextEditingController _walletAddrCtrl = TextEditingController();
  Timer? _copyResetTimer;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _loadWalletData();
      _loadDepositWallet();
    });
  }

  @override
  void dispose() {
    _copyResetTimer?.cancel();
    _usdcCtrl.dispose();
    _walletAddrCtrl.dispose();
    super.dispose();
  }

  Future<void> _loadWalletData() async {
    final session = ref.read(playerSessionProvider);
    setState(() {
      _loadingHistory = true;
      _error = null;
    });

    await ref.read(playerSessionProvider.notifier).refreshFromBackend();

    if (session.accessToken == null || session.accessToken!.isEmpty) {
      if (!mounted) return;
      setState(() => _loadingHistory = false);
      return;
    }

    try {
      final res = await ApiClient.get('/wallet/history?limit=50');
      if (res is List) {
        _transactions = res.whereType<Map<String, dynamic>>().toList();
      } else if (res is Map && res['transactions'] is List) {
        _transactions = (res['transactions'] as List)
            .whereType<Map<String, dynamic>>()
            .toList();
      }
    } on ApiException catch (e) {
      _error = e.message;
    } catch (_) {}

    if (!mounted) return;
    setState(() => _loadingHistory = false);
  }

  Future<void> _loadDepositWallet({bool force = false}) async {
    if (!force && _depositWallet != null) return;
    final session = ref.read(playerSessionProvider);
    if (session.accessToken == null || session.accessToken!.isEmpty) {
      if (!mounted) return;
      setState(() {
        _walletLoadErr =
            'Sign in to generate your dedicated Base USDC deposit address.';
      });
      return;
    }

    setState(() {
      _loadingDepositWallet = true;
      _walletLoadErr = null;
    });
    try {
      final res = await ApiClient.get('/crossmint/wallet');
      if (!mounted) return;
      if (res is Map) {
        setState(() {
          _depositWallet = Map<String, dynamic>.from(res);
          _walletLoadErr = null;
        });
      }
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() => _walletLoadErr = e.message);
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _walletLoadErr =
            'Could not load your Base USDC deposit address right now.';
      });
    } finally {
      if (mounted) setState(() => _loadingDepositWallet = false);
    }
  }

  Future<void> _syncDepositWallet() async {
    final session = ref.read(playerSessionProvider);
    if (session.accessToken == null || session.accessToken!.isEmpty) {
      ref.read(toastProvider.notifier).show(
            'Sign in required to check deposits.',
            tone: ToastTone.error,
          );
      return;
    }

    setState(() {
      _syncingDepositWallet = true;
      _error = null;
    });
    try {
      final res = await ApiClient.post('/crossmint/wallet/sync');
      await _loadWalletData();
      if (!mounted) return;
      final credited = res is Map ? ((res['newlyCreditedCount'] as num?)?.toInt() ?? 0) : 0;
      final totalCredited =
          res is Map ? ((res['totalCreditedUsdc'] as num?)?.toDouble() ?? 0.0) : 0.0;
      final msg = res is Map && res['message'] != null
          ? res['message'].toString()
          : 'Deposit check completed.';
      setState(() {
        _depositSyncSuccess = credited > 0;
        _depositSyncNote = credited > 0
            ? 'Credited USDC ${totalCredited.toStringAsFixed(2)} — $msg'
            : msg;
      });
      ref.read(toastProvider.notifier).show(
            credited > 0 ? 'Base USDC deposit credited' : 'Blockchain check complete',
            body: msg,
            tone: credited > 0 ? ToastTone.success : ToastTone.info,
          );
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() => _error = e.message);
      ref.read(toastProvider.notifier).show(e.message, tone: ToastTone.error);
    } finally {
      if (mounted) setState(() => _syncingDepositWallet = false);
    }
  }

  double? _parsedAmountUsdc() {
    final rawUsdc = _usdcCtrl.text.trim().replaceAll(',', '');
    final val = double.tryParse(rawUsdc);
    if (val != null && val > 0) return val;
    return null;
  }

  void _setAmountUsdc(double usdc) {
    _usdcCtrl.text = (usdc - usdc.roundToDouble()).abs() < 0.005
        ? usdc.round().toString()
        : usdc.toStringAsFixed(2);
    if (_amountErr != null) {
      setState(() => _amountErr = null);
    } else {
      setState(() {});
    }
  }

  void _onUsdcTextChanged(String text) {
    if (_amountErr != null) {
      setState(() => _amountErr = null);
    } else {
      setState(() {});
    }
  }

  Future<void> _handleWithdraw() async {
    setState(() {
      _amountErr = null;
      _destErr = null;
      _error = null;
    });
    final amountUsdc = _parsedAmountUsdc();
    if (amountUsdc == null) {
      setState(() => _amountErr =
          'Enter how much you want to withdraw in USDC (suggested: USDC 20+).');
      return;
    }

    final exactUsdc = ((amountUsdc * 100).roundToDouble()) / 100.0;
    final minWithdrawUsd = _expressPayout
        ? PaymentFeeSchedule.crossmintMinWithdrawalUsd +
            PaymentFeeSchedule.crossmintExpressPrioritySurchargeUsd
        : PaymentFeeSchedule.crossmintMinWithdrawalUsd;
    if (exactUsdc < minWithdrawUsd) {
      setState(() => _amountErr =
          'Minimum withdrawal is ${AppConfig.formatUsdc(minWithdrawUsd, alwaysDecimals: true)}.');
      return;
    }
    if (exactUsdc > PaymentFeeSchedule.crossmintMaxSingleWithdrawalUsd) {
      setState(() => _amountErr =
          'Maximum single withdrawal is ${AppConfig.formatUsdc(PaymentFeeSchedule.crossmintMaxSingleWithdrawalUsd)}.');
      return;
    }

    final session = ref.read(playerSessionProvider);
    if (exactUsdc > session.cashUsd + 0.001) {
      setState(() => _amountErr =
          'That amount is higher than your available cash balance (${AppConfig.formatUsdc(session.cashUsd, alwaysDecimals: true)}).');
      return;
    }

    final dest = _walletAddrCtrl.text.trim();
    if (dest.isEmpty) {
      setState(() => _destErr =
          'Paste the Base wallet address where you want to receive USDC (starts with 0x).');
      return;
    }
    if (!RegExp(r'^0x[a-fA-F0-9]{40}$').hasMatch(dest)) {
      setState(() => _destErr =
          'That wallet address looks incomplete. Open your wallet app, copy your full Base address (starts with 0x), and paste it again.');
      return;
    }

    setState(() {
      _submitting = true;
      _error = null;
    });

    final cmOut = PaymentFeeSchedule.crossmintWithdrawalBreakdown(
      exactUsdc,
      expressPayout: _expressPayout,
    );

    try {
      if (session.accessToken != null && session.accessToken!.isNotEmpty) {
        await ApiClient.post('/wallet/payout', data: {
          'amount': exactUsdc,
          'method': {
            'type': 'CROSSMINT_USDC',
            'destinationAddress': dest,
            'chain': 'base',
            'expressPayout': _expressPayout,
          },
        });
        await _loadWalletData();
      } else {
        throw const ApiException('Sign in required to withdraw funds.');
      }

      if (!mounted) return;
      _usdcCtrl.clear();
      ref.read(toastProvider.notifier).show(
            'Withdrawal initiated',
            body:
                '${AppConfig.formatUsdc(cmOut.netToWalletUsd, alwaysDecimals: true)} net sent to $dest (${AppConfig.formatUsdc(cmOut.feeUsd, alwaysDecimals: true)} payout fee)',
            tone: ToastTone.success,
          );
    } on ApiException catch (e) {
      setState(() => _error = e.message);
      ref.read(toastProvider.notifier).show(e.message, tone: ToastTone.error);
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final session = ref.watch(playerSessionProvider);
    final formattedBalance =
        AppConfig.formatUsdc(session.cashUsd, alwaysDecimals: true);

    return RefreshIndicator(
      onRefresh: _loadWalletData,
      child: ListView(
        padding: const EdgeInsets.only(bottom: 100),
        children: [
          HigMaxWidthContainer(
            maxWidth: 920,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                GlassCard(
                  radius: 16,
                  padding: const EdgeInsets.all(20),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const SizedBox(
                        width: double.infinity,
                        child: Wrap(
                          alignment: WrapAlignment.spaceBetween,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          spacing: 10,
                          runSpacing: 8,
                          children: [
                            BrandLogo.crossmint(height: 22),
                            HigBadge(
                              label: 'BASE USDC · NO KYC',
                              tone: HigBadgeTone.emerald,
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 18),
                      Wrap(
                        spacing: 28,
                        runSpacing: 14,
                        children: [
                          Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text('AVAILABLE CASH',
                                  style: HigTypography.caption()),
                              const SizedBox(height: 4),
                              Text(
                                formattedBalance,
                                style: HigTypography.mono(
                                  size: 30,
                                  weight: FontWeight.w800,
                                  color: HigColors.emerald,
                                ),
                              ),
                              const SizedBox(height: 2),
                              Text(
                                'Base Mainnet · USD Coin (USDC)',
                                style: HigTypography.caption(
                                  color: HigColors.labelSecondary,
                                ),
                              ),
                            ],
                          ),
                          Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text('PRACTICE COINS',
                                  style: HigTypography.caption()),
                              const SizedBox(height: 4),
                              Text(
                                '${session.demoPoints} PTS',
                                style: HigTypography.mono(
                                  size: 30,
                                  weight: FontWeight.w800,
                                  color: HigColors.brandBright,
                                ),
                              ),
                            ],
                          ),
                        ],
                      ),
                      const SizedBox(height: 16),
                      HigButton(
                        label: _faucetClaimed
                            ? 'Daily Practice Coins Claimed'
                            : 'Claim 1,000 Free Practice Coins',
                        icon: CupertinoIcons.gift,
                        variant: HigButtonVariant.secondary,
                        size: HigButtonSize.small,
                        loading: _faucetLoading,
                        onPressed: _faucetClaimed
                            ? null
                            : () async {
                                setState(() => _faucetLoading = true);
                                final err = await ref
                                    .read(playerSessionProvider.notifier)
                                    .claimDailyPracticeCoins();
                                if (!mounted) return;
                                setState(() => _faucetLoading = false);
                                if (err != null) {
                                  ref
                                      .read(toastProvider.notifier)
                                      .show(err, tone: ToastTone.error);
                                } else {
                                  setState(() => _faucetClaimed = true);
                                  ref.read(toastProvider.notifier).show(
                                        '+1,000 Practice Coins credited',
                                        tone: ToastTone.success,
                                      );
                                }
                              },
                      ),
                    ],
                  ),
                ),

                if (_error != null) ...[
                  const SizedBox(height: 12),
                  HigErrorBanner(message: _error!, onRetry: _loadWalletData),
                ],

                const SizedBox(height: 14),

                HigSegmentedControl<int>(
                  groupValue: _tab,
                  onChanged: (v) {
                    setState(() {
                      _tab = v;
                      _amountErr = null;
                      _destErr = null;
                      _error = null;
                    });
                    if (v == 0) _loadDepositWallet();
                  },
                  segments: const {
                    0: 'Deposit',
                    1: 'Withdraw',
                    2: 'Ledger History',
                  },
                ),

                const SizedBox(height: 14),

                if (_tab == 0 || _tab == 1)
                  GlassCard(
                    radius: 16,
                    padding: const EdgeInsets.all(20),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Text(
                          _tab == 0
                              ? 'Deposit USDC Directly on Base'
                              : 'Withdraw USDC on Base',
                          style: HigTypography.title3(),
                        ),
                        const SizedBox(height: 4),
                        BrandInlineText(
                          _tab == 0
                              ? 'Send USDC (Base network) directly to your dedicated playverzus.xyz deposit address — 0% platform deposit fee, No KYC/KYB required.'
                              : 'Send USDC from your balance directly to any Base / EVM wallet (0x...). Flat USDC 1.50 network & payout fee — we suggest USDC 25+ for best value.',
                          style: HigTypography.caption(),
                        ),
                        const SizedBox(height: 14),

                        if (_tab == 0) ...[
                          _buildDirectUsdcDepositPanel(
                            session.accessToken != null &&
                                session.accessToken!.isNotEmpty,
                          ),
                          const SizedBox(height: 14),
                          _buildLiveFeeBreakdownBox(true, ''),
                        ] else ...[
                          // Quick Preset / Suggested Value Chips
                          Wrap(
                            spacing: 8,
                            runSpacing: 8,
                            children: [
                              (
                                usdc: 5.0,
                                label: 'USDC 5 (Min)',
                                sub: '30% fee · \$3.50 net',
                                recommended: false,
                              ),
                              (
                                usdc: 10.0,
                                label: 'USDC 10',
                                sub: '15% fee · \$8.50 net',
                                recommended: false,
                              ),
                              (
                                usdc: 25.0,
                                label: 'USDC 25 · Best Value',
                                sub: '6% fee · \$23.50 net',
                                recommended: true,
                              ),
                              (
                                usdc: 50.0,
                                label: 'USDC 50 · Optimal',
                                sub: '3% fee · \$48.50 net',
                                recommended: true,
                              ),
                            ]
                                .map(
                                  (opt) => _presetAmountChip(
                                    label: opt.label,
                                    subLabel: opt.sub,
                                    highlighted: opt.recommended,
                                    selected:
                                        (_parsedAmountUsdc() ?? 0) == opt.usdc,
                                    onTap: () => _setAmountUsdc(opt.usdc),
                                  ),
                                )
                                .toList(),
                          ),
                          const SizedBox(height: 12),

                          Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Expanded(
                                child: HigTextField(
                                  controller: _usdcCtrl,
                                  placeholder: 'Amount in USDC (e.g. 20)',
                                  prefixIcon: CupertinoIcons.money_dollar_circle,
                                  keyboardType:
                                      const TextInputType.numberWithOptions(
                                    decimal: true,
                                  ),
                                  errorText: _amountErr,
                                  onChanged: _onUsdcTextChanged,
                                ),
                              ),
                              const SizedBox(width: 8),
                              HigButton(
                                label: 'Max',
                                size: HigButtonSize.small,
                                variant: HigButtonVariant.secondary,
                                onPressed: () =>
                                    _setAmountUsdc(session.cashUsd),
                              ),
                            ],
                          ),
                          const SizedBox(height: 12),

                          HigSegmentedControl<bool>(
                            backgroundColor: HigColors.surfaceGrouped,
                            groupValue: _expressPayout,
                            onChanged: (v) => setState(() => _expressPayout = v),
                            segments: const {
                              false: 'Standard (USDC 1.50)',
                              true: 'VIP (+USDC 1.00)',
                            },
                          ),
                          const SizedBox(height: 12),

                          ValueListenableBuilder<TextEditingValue>(
                            valueListenable: _usdcCtrl,
                            builder: (_, value, __) => _buildLiveFeeBreakdownBox(
                              false,
                              value.text,
                            ),
                          ),
                          const SizedBox(height: 12),

                          HigTextField(
                            controller: _walletAddrCtrl,
                            placeholder: 'Base / EVM USDC address (0x...)',
                            prefixIcon: CupertinoIcons.creditcard,
                            errorText: _destErr,
                            onChanged: (_) {
                              if (_destErr != null) {
                                setState(() => _destErr = null);
                              }
                            },
                          ),
                          const SizedBox(height: 16),
                          HigButton(
                            label: 'Withdraw USDC',
                            size: HigButtonSize.large,
                            fullWidth: true,
                            loading: _submitting,
                            onPressed: _handleWithdraw,
                          ),
                        ],
                      ],
                    ),
                  )
                else if (_loadingHistory)
                  const HigLoadingCard(message: 'Loading ledger history...')
                else if (_transactions.isEmpty)
                  const HigEmptyState(
                    icon: CupertinoIcons.doc_text,
                    title: 'No transactions yet',
                    subtitle:
                        'Deposits, match escrow locks, payouts, and withdrawals appear here.',
                  )
                else
                  GlassCard(
                    radius: 16,
                    padding: EdgeInsets.zero,
                    child: Column(
                      children: List.generate(_transactions.length, (i) {
                        final tx = _transactions[i];
                        final meta = tx['metadata'] is Map
                            ? Map<String, dynamic>.from(tx['metadata'] as Map)
                            : const <String, dynamic>{};
                        final rawReason = (tx['reason'] ??
                                meta['type'] ??
                                tx['type'] ??
                                'Wallet Transaction')
                            .toString()
                            .trim();
                        final label = rawReason.isEmpty
                            ? 'Wallet Transaction'
                            : rawReason.replaceAll('_', ' ');
                        final rawCurr = (tx['currency'] ??
                                meta['currency'] ??
                                'USDC')
                            .toString()
                            .toUpperCase();
                        final isPoints = rawCurr == 'POINTS' ||
                            rawCurr == 'PTS' ||
                            meta['type'] == 'DEMO_CLAIM';
                        final amt = (tx['amount'] as num?)?.toDouble() ?? 0.0;
                        final rawCreated =
                            (tx['createdAt'] ?? tx['created_at'] ?? '')
                                .toString();
                        final dateStr = rawCreated.isNotEmpty
                            ? rawCreated.replaceFirst('T', ' ').split('.').first
                            : '';
                        final status = (tx['status'] ?? 'COMPLETED')
                            .toString()
                            .toUpperCase();
                        final positive = amt >= 0 &&
                            !label.toUpperCase().contains('WITHDRAW') &&
                            !label.toUpperCase().contains('LOCK');

                        final formattedAmt = isPoints
                            ? '${positive ? '+' : '-'}${amt.abs().round()} PTS'
                            : '${positive ? '+' : '-'}${AppConfig.formatUsdc(amt.abs(), alwaysDecimals: true)}';

                        return Column(
                          children: [
                            ListTile(
                              title: Text(
                                label,
                                style: HigTypography.headline()
                                    .copyWith(fontSize: 14),
                              ),
                              subtitle: Text(
                                dateStr.isNotEmpty
                                    ? '$status · $dateStr'
                                    : status,
                                style: HigTypography.caption(),
                              ),
                              trailing: Text(
                                formattedAmt,
                                style: HigTypography.mono(
                                  size: 13.5,
                                  color: positive
                                      ? HigColors.emerald
                                      : HigColors.labelPrimary,
                                ),
                              ),
                            ),
                            if (i < _transactions.length - 1)
                              const Divider(height: 1),
                          ],
                        );
                      }),
                    ),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _presetAmountChip({
    required String label,
    required String subLabel,
    required VoidCallback onTap,
    bool highlighted = false,
    bool selected = false,
  }) {
    final borderColor = selected
        ? HigColors.emerald
        : highlighted
            ? HigColors.emerald.withValues(alpha: 0.55)
            : HigColors.separator;
    final bgColor = selected
        ? HigColors.emerald.withValues(alpha: 0.16)
        : highlighted
            ? HigColors.emerald.withValues(alpha: 0.08)
            : HigColors.surfaceElevated;
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 8),
        decoration: BoxDecoration(
          color: bgColor,
          borderRadius: BorderRadius.circular(11),
          border: Border.all(color: borderColor, width: selected ? 1.4 : 0.9),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              label,
              style: HigTypography.mono(
                size: 11.5,
                weight: FontWeight.w700,
                color: selected || highlighted
                    ? HigColors.emerald
                    : HigColors.labelPrimary,
              ),
            ),
            const SizedBox(height: 1),
            Text(
              subLabel,
              style: HigTypography.caption(
                color: HigColors.labelSecondary,
              ).copyWith(fontSize: 10),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildLiveFeeBreakdownBox(
    bool isDeposit,
    String rawUsdcText,
  ) {
    final parsed =
        double.tryParse(rawUsdcText.trim().replaceAll(',', '')) ?? 0.0;
    final hasTyped = parsed > 0;

    if (isDeposit) {
      return Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: HigColors.surfaceGrouped,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: HigColors.separator),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            _feeLine(
              'Platform Deposit Fee (Direct Base USDC)',
              'USDC 0.00 (0%)',
              HigColors.emerald,
            ),
            const SizedBox(height: 5),
            _feeLine(
              'Minimum Deposit (Base Mainnet)',
              'USDC ${PaymentFeeSchedule.crossmintMinDepositUsd.toStringAsFixed(2)}',
              HigColors.labelPrimary,
            ),
            const Divider(height: 14),
            _feeLine(
              'Net Credited to Wallet',
              '100% of Confirmed USDC Transfer',
              HigColors.emerald,
              bold: true,
            ),
            const SizedBox(height: 6),
            Text(
              'Send USDC on Base network only. Transfers typically confirm in 10–30 seconds with zero KYB/KYC required.',
              style: HigTypography.caption(),
            ),
          ],
        ),
      );
    }

    final usd = hasTyped ? parsed : 25.0;
    final b = PaymentFeeSchedule.crossmintWithdrawalBreakdown(
      usd,
      expressPayout: _expressPayout,
    );
    final pct = usd > 0 ? (b.feeUsd / usd) * 100.0 : 0.0;
    final isEfficient = usd >= 25.0;
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: HigColors.surfaceGrouped,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: HigColors.separator),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (!hasTyped)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: Text(
                'SUGGESTED BEST WITHDRAWAL PREVIEW (USDC 25.00)',
                style: HigTypography.caption(color: HigColors.emerald)
                    .copyWith(fontWeight: FontWeight.w700, fontSize: 10.5),
              ),
            ),
          _feeLine(
            'Wallet Deduction',
            AppConfig.formatUsdc(b.walletDeductionUsd, alwaysDecimals: true),
            HigColors.labelPrimary,
          ),
          const SizedBox(height: 5),
          _feeLine(
            _expressPayout
                ? 'On-Chain Payout + Instant VIP Fee (${pct.toStringAsFixed(1)}%)'
                : 'On-Chain Payout Fee (${pct.toStringAsFixed(1)}% · Flat)',
            '-${AppConfig.formatUsdc(b.feeUsd, alwaysDecimals: true)}',
            HigColors.amber,
          ),
          const Divider(height: 14),
          _feeLine(
            'Net Disbursed to Your Wallet',
            AppConfig.formatUsdc(b.netToWalletUsd, alwaysDecimals: true),
            HigColors.emerald,
            bold: true,
          ),
          const SizedBox(height: 10),
          Container(
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(
              color: (isEfficient ? HigColors.emerald : HigColors.copper)
                  .withValues(alpha: 0.10),
              borderRadius: BorderRadius.circular(10),
              border: Border.all(
                color: (isEfficient ? HigColors.emerald : HigColors.copper)
                    .withValues(alpha: 0.40),
              ),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(
                  isEfficient
                      ? CupertinoIcons.checkmark_seal_fill
                      : CupertinoIcons.lightbulb_fill,
                  size: 16,
                  color: isEfficient ? HigColors.emerald : HigColors.copper,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    isEfficient
                        ? 'Best value withdrawal (${pct.toStringAsFixed(1)}% fee impact): Withdrawing USDC 25+ keeps ${(100 - pct).clamp(0, 100).toStringAsFixed(1)}% of your payout after the flat \$1.50 payout fee.'
                        : 'On-chain payout fee is a flat USDC 1.50 per transfer. Suggested best withdrawal: USDC 25+ to keep the fee at 6% or less.',
                    style: HigTypography.caption(
                      color: HigColors.labelPrimary,
                    ),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 8),
          Text(
            'Limits: Min USDC ${PaymentFeeSchedule.crossmintMinWithdrawalUsd.toStringAsFixed(2)} · Max USDC ${PaymentFeeSchedule.crossmintMaxSingleWithdrawalUsd.toStringAsFixed(0)}/tx · Daily limit USDC ${PaymentFeeSchedule.crossmintMaxDailyWithdrawalUsd.toStringAsFixed(0)}.',
            style: HigTypography.caption(),
          ),
        ],
      ),
    );
  }

  Widget _buildDirectUsdcDepositPanel(bool isSignedIn) {
    final address = (_depositWallet?['address'] ?? '').toString().trim();
    final netLabel =
        (_depositWallet?['networkLabel'] ?? 'Base Mainnet (USDC)').toString();
    final contract = (_depositWallet?['tokenContract'] ?? '').toString();
    final qrData = (_depositWallet?['qrPayload'] ?? address).toString().trim();

    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: HigColors.surfaceElevated,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: HigColors.emerald.withValues(alpha: 0.40)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Wrap(
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: 8,
            runSpacing: 6,
            children: [
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(
                    CupertinoIcons.link_circle_fill,
                    size: 16,
                    color: HigColors.emerald,
                  ),
                  const SizedBox(width: 6),
                  Flexible(
                    child: Text(
                      netLabel,
                      style: HigTypography.headline().copyWith(fontSize: 13.5),
                    ),
                  ),
                ],
              ),
              const HigBadge(
                label: 'NO KYC / NO KYB · 0% FEE',
                tone: HigBadgeTone.emerald,
              ),
            ],
          ),
          const SizedBox(height: 10),
          if (!isSignedIn)
            HigErrorBanner(
              message:
                  'Sign in to generate your dedicated Base USDC deposit address.',
            )
          else if (_loadingDepositWallet)
            const HigLoadingCard(
              message: 'Loading Base USDC address...',
            )
          else if (_walletLoadErr != null)
            HigErrorBanner(
              message: _walletLoadErr!,
              onRetry: () => _loadDepositWallet(force: true),
            )
          else if (address.isEmpty)
            HigButton(
              label: 'Load My Base USDC Deposit Address',
              icon: CupertinoIcons.qrcode,
              size: HigButtonSize.medium,
              variant: HigButtonVariant.secondary,
              fullWidth: true,
              onPressed: () => _loadDepositWallet(force: true),
            )
          else ...[
            if (qrData.isNotEmpty) ...[
              Center(
                child: Column(
                  children: [
                    Container(
                      padding: const EdgeInsets.all(10),
                      decoration: BoxDecoration(
                        color: Colors.white,
                        borderRadius: BorderRadius.circular(14),
                      ),
                      child: QrImageView(
                        data: qrData,
                        version: QrVersions.auto,
                        size: 144,
                        backgroundColor: Colors.white,
                        gapless: true,
                      ),
                    ),
                    const SizedBox(height: 6),
                    Text(
                      'Scan with Coinbase Wallet, MetaMask or any Base wallet',
                      textAlign: TextAlign.center,
                      style: HigTypography.caption(
                        color: HigColors.labelTertiary,
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 12),
            ],
            Text(
              'YOUR DEDICATED BASE DEPOSIT ADDRESS',
              style: HigTypography.caption(color: HigColors.labelSecondary)
                  .copyWith(fontWeight: FontWeight.w700, fontSize: 10.5),
            ),
            const SizedBox(height: 6),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              decoration: BoxDecoration(
                color: HigColors.canvas,
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: HigColors.separator),
              ),
              child: Row(
                children: [
                  Expanded(
                    child: SelectableText(
                      address,
                      style: HigTypography.mono(
                        size: 12,
                        color: HigColors.labelPrimary,
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  HigButton(
                    label: _copiedDepositAddr ? 'Copied' : 'Copy',
                    icon: _copiedDepositAddr
                        ? CupertinoIcons.checkmark
                        : CupertinoIcons.doc_on_doc,
                    size: HigButtonSize.small,
                    variant: _copiedDepositAddr
                        ? HigButtonVariant.primary
                        : HigButtonVariant.secondary,
                    onPressed: () async {
                      await Clipboard.setData(ClipboardData(text: address));
                      if (!mounted) return;
                      setState(() => _copiedDepositAddr = true);
                      ref.read(toastProvider.notifier).show(
                            'Base deposit address copied',
                            body: 'Send >= 5.00 USDC on Base network.',
                            tone: ToastTone.success,
                          );
                      _copyResetTimer?.cancel();
                      _copyResetTimer = Timer(const Duration(seconds: 3), () {
                        if (mounted) {
                          setState(() => _copiedDepositAddr = false);
                        }
                      });
                    },
                  ),
                ],
              ),
            ),
            const SizedBox(height: 10),
            Text(
              '1. Send at least 5.00 USDC on Base network (do not send on unsupported chains).\n'
              '2. Your balance credits automatically once confirmed on Base (~10–30 sec).\n'
              '3. Tap below anytime to check for incoming transfers immediately.',
              style: HigTypography.caption(color: HigColors.labelSecondary),
            ),
            if (contract.isNotEmpty) ...[
              const SizedBox(height: 6),
              Text(
                'USDC Contract (Base): $contract',
                style: HigTypography.mono(
                  size: 10,
                  color: HigColors.labelTertiary,
                ),
              ),
            ],
            const SizedBox(height: 12),
            HigButton(
              label: 'Verify USDC Deposit',
              icon: CupertinoIcons.refresh,
              size: HigButtonSize.large,
              fullWidth: true,
              loading: _syncingDepositWallet,
              onPressed: _syncDepositWallet,
            ),
            if (_depositSyncNote != null && _depositSyncNote!.isNotEmpty) ...[
              const SizedBox(height: 10),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                decoration: BoxDecoration(
                  color: (_depositSyncSuccess
                          ? HigColors.emerald
                          : HigColors.brand)
                      .withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(
                    color: (_depositSyncSuccess
                            ? HigColors.emerald
                            : HigColors.brand)
                        .withValues(alpha: 0.32),
                  ),
                ),
                child: Text(
                  _depositSyncNote!,
                  style: HigTypography.caption(
                    color: _depositSyncSuccess
                        ? HigColors.emerald
                        : HigColors.labelPrimary,
                  ),
                ),
              ),
            ],
          ],
        ],
      ),
    );
  }

  Widget _feeLine(String label, String value, Color valueColor,
      {bool bold = false}) {
    return Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Expanded(
          flex: 3,
          child: BrandInlineText(
            label,
            style: HigTypography.caption(
              color: bold ? HigColors.labelPrimary : HigColors.labelSecondary,
            ).copyWith(fontWeight: bold ? FontWeight.w700 : FontWeight.w500),
          ),
        ),
        const SizedBox(width: 10),
        Flexible(
          flex: 3,
          child: Text(
            value,
            textAlign: TextAlign.end,
            style: HigTypography.mono(
              size: bold ? 13 : 11.5,
              color: valueColor,
            ).copyWith(fontWeight: bold ? FontWeight.w800 : FontWeight.w600),
          ),
        ),
      ],
    );
  }
}

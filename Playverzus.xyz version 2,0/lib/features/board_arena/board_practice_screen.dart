import 'package:flutter/cupertino.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../core/catalog/official_games.dart';
import '../../core/storage/app_state.dart';
import '../../design_system/layout/responsive.dart';
import '../../design_system/tokens/hig_tokens.dart';
import '../../design_system/widgets/hig_primitives.dart';
import 'board_models.dart';
import 'playverzus_board_arena.dart';

/// Instant Practice & Live Preview screen (`/play/:variant`) where players
/// can immediately play Built-In Playverzus Blitz Chess or Kenyan Draft vs AI,
/// or launch a live USDC 1v1 Duel directly inside Playverzus.
class BoardArenaPracticeScreen extends ConsumerWidget {
  final String rawVariant;
  const BoardArenaPracticeScreen({super.key, required this.rawVariant});

  BoardVariant get _variant {
    final lower = rawVariant.toLowerCase();
    if (lower.contains('checkers') || lower.contains('draft')) {
      return BoardVariant.checkersDraft;
    }
    return BoardVariant.chess;
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final session = ref.watch(playerSessionProvider);
    final isDraft = _variant == BoardVariant.checkersDraft;
    final catalogId = isDraft ? 'pvz_checkers' : 'pvz_chess';

    return ListView(
      padding: const EdgeInsets.only(bottom: 100),
      children: [
        HigMaxWidthContainer(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              GlassCard(
                radius: 18,
                padding: const EdgeInsets.all(16),
                child: Wrap(
                  spacing: 10,
                  runSpacing: 8,
                  alignment: WrapAlignment.spaceBetween,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        HigButton(
                          label: 'Back',
                          icon: CupertinoIcons.chevron_left,
                          size: HigButtonSize.small,
                          variant: HigButtonVariant.secondary,
                          onPressed: () => context.canPop()
                              ? context.pop()
                              : context.go('/games/$catalogId'),
                        ),
                        const SizedBox(width: 10),
                        Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              isDraft
                                  ? 'Playverzus Kenyan Draft & Checkers'
                                  : 'Playverzus Blitz Chess',
                              style: HigTypography.headline(),
                            ),
                            Text(
                              isDraft
                                  ? '8×8 Flying Kings · Server-authoritative rules & practice bot'
                                  : '3+2 FIDE Blitz · Tournament Staunton vectors & server clock',
                              style: HigTypography.caption(),
                            ),
                          ],
                        ),
                      ],
                    ),
                    Wrap(
                      spacing: 8,
                      children: [
                        HigButton(
                          label: isDraft ? 'Switch to Chess' : 'Switch to Draft',
                          size: HigButtonSize.small,
                          variant: HigButtonVariant.secondary,
                          onPressed: () => context.go(
                            isDraft ? '/play/chess' : '/play/checkers',
                          ),
                        ),
                        HigButton(
                          label: 'Create Cash Duel',
                          icon: CupertinoIcons.bolt_fill,
                          size: HigButtonSize.small,
                          onPressed: () {
                            final game = findOfficialGameById(catalogId);
                            ref.read(activeGameProvider.notifier).selectGame(game);
                            context.go('/matches/new');
                          },
                        ),
                      ],
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 14),
              PlayverzusBoardArena(
                variant: _variant,
                practiceMode: true,
                currentUserId: session.userId,
                currentUsername:
                    session.username.isNotEmpty ? session.username : 'Challenger',
                onChallengePressed: () {
                  final game = findOfficialGameById(catalogId);
                  ref.read(activeGameProvider.notifier).selectGame(game);
                  context.go('/matches/new');
                },
              ),
            ],
          ),
        ),
      ],
    );
  }
}

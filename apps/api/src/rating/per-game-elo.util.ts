export const BASE_ELO = 1200;
export const BASE_K_FACTOR = 32;
export const REPEAT_OPPONENT_WINDOW_MS = 24 * 60 * 60 * 1000; // 24 hours

export interface SettledMatchRecord {
  id: string;
  profileId: string;
  playerA: string | null;
  playerB: string | null;
  winner: string | null;
  settledAt?: string | null;
  createdAt?: string | null;
}

export interface PerGameStanding {
  userId: string;
  profileId: string;
  elo: number;
  wins: number;
  losses: number;
  matchesPlayed: number;
  winRate: number;
  streak: number;
  bestStreak: number;
  decayedMatches: number;
  lastMatchAt: string | null;
}

/**
 * Anti-boosting repeat-opponent Elo decay over a rolling 24h window:
 * - Matches 1 & 2 against the same rival in 24h: 100% Elo weight (1.0)
 * - Match 3 against the same rival in 24h:       50% Elo weight (0.5)
 * - Match 4+ against the same rival in 24h:      10% Elo weight (0.1)
 */
export function getRepeatOpponentDecayMultiplier(priorRecentMatches: number): number {
  if (priorRecentMatches <= 1) return 1.0;
  if (priorRecentMatches === 2) return 0.5;
  return 0.1;
}

function pairKey(profileId: string, a: string, b: string): string {
  return a < b ? `${profileId}:${a}:${b}` : `${profileId}:${b}:${a}`;
}

function parseTimestamp(m: SettledMatchRecord): number {
  const raw = m.settledAt || m.createdAt;
  if (!raw) return 0;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Computes completely isolated per-title (`profileId`) Elo standings from
 * chronological settled matches while excluding unranked custom challenges
 * and dampening repeated same-opponent farming within a 24h rolling window.
 */
export function computeIsolatedGameStandings(
  matches: SettledMatchRecord[],
  unrankedMatchIds: ReadonlySet<string> = new Set(),
  targetProfileId?: string,
): Map<string, PerGameStanding[]> {
  const filtered = matches
    .filter((m) => {
      if (!m.profileId || !m.playerA || !m.playerB || !m.winner) return false;
      if (m.playerA === m.playerB) return false;
      if (m.winner !== m.playerA && m.winner !== m.playerB) return false;
      if (unrankedMatchIds.has(m.id)) return false;
      if (targetProfileId && m.profileId !== targetProfileId) return false;
      return true;
    })
    .slice()
    .sort((a, b) => parseTimestamp(a) - parseTimestamp(b));

  const perGameUsers = new Map<string, Map<string, PerGameStanding>>();
  const recentPairHistory = new Map<string, number[]>();

  const getOrCreate = (profileId: string, userId: string): PerGameStanding => {
    let byUser = perGameUsers.get(profileId);
    if (!byUser) {
      byUser = new Map<string, PerGameStanding>();
      perGameUsers.set(profileId, byUser);
    }
    let row = byUser.get(userId);
    if (!row) {
      row = {
        userId,
        profileId,
        elo: BASE_ELO,
        wins: 0,
        losses: 0,
        matchesPlayed: 0,
        winRate: 0,
        streak: 0,
        bestStreak: 0,
        decayedMatches: 0,
        lastMatchAt: null,
      };
      byUser.set(userId, row);
    }
    return row;
  };

  for (const m of filtered) {
    const winnerId = m.winner!;
    const loserId = winnerId === m.playerA ? m.playerB! : m.playerA!;
    const winner = getOrCreate(m.profileId, winnerId);
    const loser = getOrCreate(m.profileId, loserId);

    const ts = parseTimestamp(m);
    const pKey = pairKey(m.profileId, winnerId, loserId);
    const prevTimestamps = (recentPairHistory.get(pKey) || []).filter(
      (t) => ts === 0 || ts - t <= REPEAT_OPPONENT_WINDOW_MS,
    );
    const decayMultiplier = getRepeatOpponentDecayMultiplier(prevTimestamps.length);
    prevTimestamps.push(ts || Date.now());
    recentPairHistory.set(pKey, prevTimestamps);

    const expectedWin = 1 / (1 + Math.pow(10, (loser.elo - winner.elo) / 400));
    const effectiveK = BASE_K_FACTOR * decayMultiplier;
    const rawDelta = effectiveK * (1 - expectedWin);
    const delta = Math.max(1, Math.round(rawDelta));

    winner.elo = Math.round(winner.elo + delta);
    loser.elo = Math.max(100, Math.round(loser.elo - delta));

    winner.wins += 1;
    winner.matchesPlayed += 1;
    winner.streak = winner.streak >= 0 ? winner.streak + 1 : 1;
    if (winner.streak > winner.bestStreak) winner.bestStreak = winner.streak;

    loser.losses += 1;
    loser.matchesPlayed += 1;
    loser.streak = loser.streak <= 0 ? loser.streak - 1 : -1;

    if (decayMultiplier < 1.0) {
      winner.decayedMatches += 1;
      loser.decayedMatches += 1;
    }

    const iso = m.settledAt || m.createdAt || null;
    if (iso) {
      winner.lastMatchAt = iso;
      loser.lastMatchAt = iso;
    }
  }

  const standingsByGame = new Map<string, PerGameStanding[]>();
  for (const [profileId, byUser] of perGameUsers.entries()) {
    const sorted = Array.from(byUser.values())
      .map((row) => ({
        ...row,
        winRate:
          row.matchesPlayed > 0
            ? Math.round((row.wins / row.matchesPlayed) * 1000) / 10
            : 0,
      }))
      .sort((a, b) => {
        if (b.elo !== a.elo) return b.elo - a.elo;
        if (b.wins !== a.wins) return b.wins - a.wins;
        return b.matchesPlayed - a.matchesPlayed;
      });
    standingsByGame.set(profileId, sorted);
  }

  return standingsByGame;
}

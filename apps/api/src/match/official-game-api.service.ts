import { Injectable, Logger } from '@nestjs/common';

export type OfficialApiProvider = 'CHESS_COM' | 'OPENDOTA' | 'PUBG_API' | 'UNSUPPORTED';

export interface OfficialSyncResult {
  supported: boolean;
  verified: boolean;
  provider: OfficialApiProvider;
  winnerSide?: 'A' | 'B' | 'DRAW';
  scoreA?: number;
  scoreB?: number;
  externalMatchId?: string;
  rawSummary?: string;
  reason?: string;
}

export interface ChessComGame {
  url?: string;
  end_time?: number;
  white?: { username?: string; result?: string };
  black?: { username?: string; result?: string };
}

export interface OpenDotaMatchPlayer {
  account_id?: number | null;
  player_slot?: number;
  isRadiant?: boolean;
  win?: number;
  kills?: number;
}

export interface OpenDotaMatchDetail {
  match_id?: number;
  start_time?: number;
  duration?: number;
  radiant_win?: boolean;
  radiant_score?: number;
  dire_score?: number;
  players?: OpenDotaMatchPlayer[];
}

const STEAM64_BASE = 76561197960265728n;
const CHESS_USER_AGENT = 'Playverzus/2.0 (+https://playverzus.xyz)';

const CHESS_PROFILE_UUID = '00000000-0000-0000-0000-000000000009';
const DOTA2_PROFILE_UUID = '00000000-0000-0000-0000-000000000005';
const PUBG_PC_PROFILE_UUID = '00000000-0000-0000-0000-000000000015';

export function resolveOfficialProvider(
  profileId?: string | null,
  displayName?: string | null,
): OfficialApiProvider {
  const id = (profileId || '').toLowerCase();
  const name = (displayName || '').toLowerCase();

  if (id === CHESS_PROFILE_UUID || /\bchess\b/i.test(name)) return 'CHESS_COM';
  if (id === DOTA2_PROFILE_UUID || /\bdota\s*2?\b/i.test(name)) return 'OPENDOTA';
  if (id === PUBG_PC_PROFILE_UUID || (/\bpubg\b/i.test(name) && !/mobile/i.test(name))) {
    return 'PUBG_API';
  }
  return 'UNSUPPORTED';
}

/** Converts Steam64 IDs (7656119...) or Steam32 numeric strings into Steam32 account_id numbers. */
export function steamIdToAccount32(rawTag: string): number | null {
  const trimmed = rawTag.trim();
  if (/^\d{1,12}$/.test(trimmed)) {
    const n = Number(trimmed);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  if (/^7656\d{13}$/.test(trimmed)) {
    try {
      const acc32 = BigInt(trimmed) - STEAM64_BASE;
      const n = Number(acc32);
      return Number.isSafeInteger(n) && n > 0 ? n : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function findMatchingChessGame(
  games: ChessComGame[],
  tagA: string,
  tagB: string,
  minEndTimeSec: number,
): OfficialSyncResult | null {
  const normA = tagA.trim().toLowerCase();
  const normB = tagB.trim().toLowerCase();
  if (!normA || !normB || normA === normB) return null;

  const matching = games
    .filter((g) => {
      const endSec = Number(g.end_time || 0);
      if (endSec < minEndTimeSec) return false;
      const w = (g.white?.username || '').toLowerCase();
      const b = (g.black?.username || '').toLowerCase();
      return (w === normA && b === normB) || (w === normB && b === normA);
    })
    .sort((x, y) => Number(y.end_time || 0) - Number(x.end_time || 0));

  const latest = matching[0];
  if (!latest) return null;

  const wUser = (latest.white?.username || '').toLowerCase();
  const wRes = (latest.white?.result || '').toLowerCase();
  const bRes = (latest.black?.result || '').toLowerCase();

  let winnerSide: 'A' | 'B' | 'DRAW' = 'DRAW';
  if (wRes === 'win') {
    winnerSide = wUser === normA ? 'A' : 'B';
  } else if (bRes === 'win') {
    winnerSide = wUser === normA ? 'B' : 'A';
  }

  return {
    supported: true,
    verified: winnerSide !== 'DRAW',
    provider: 'CHESS_COM',
    winnerSide,
    scoreA: winnerSide === 'A' ? 1 : winnerSide === 'B' ? 0 : 0,
    scoreB: winnerSide === 'B' ? 1 : winnerSide === 'A' ? 0 : 0,
    externalMatchId: latest.url || undefined,
    rawSummary: `Chess.com ${latest.white?.username ?? 'white'} (${wRes}) vs ${latest.black?.username ?? 'black'} (${bRes})`,
    reason: winnerSide === 'DRAW' ? 'Chess.com game finished in a draw.' : undefined,
  };
}

export function evaluateOpenDotaMatch(
  detail: OpenDotaMatchDetail,
  accountIdA: number,
  accountIdB: number,
): OfficialSyncResult | null {
  const players = detail.players || [];
  const pA = players.find((p) => Number(p.account_id) === accountIdA);
  const pB = players.find((p) => Number(p.account_id) === accountIdB);
  if (!pA || !pB) return null;

  const isRadA = pA.isRadiant ?? Number(pA.player_slot ?? 0) < 128;
  const isRadB = pB.isRadiant ?? Number(pB.player_slot ?? 0) < 128;
  if (isRadA === isRadB) {
    return null;
  }

  const radWon = Boolean(detail.radiant_win);
  const aWon = isRadA ? radWon : !radWon;
  const radScore = Number(detail.radiant_score ?? 0);
  const direScore = Number(detail.dire_score ?? 0);

  return {
    supported: true,
    verified: true,
    provider: 'OPENDOTA',
    winnerSide: aWon ? 'A' : 'B',
    scoreA: isRadA ? radScore : direScore,
    scoreB: isRadB ? radScore : direScore,
    externalMatchId: detail.match_id ? String(detail.match_id) : undefined,
    rawSummary: `Dota 2 #${detail.match_id ?? '?'} (${isRadA ? 'Radiant' : 'Dire'} ${isRadA ? radScore : direScore} - ${isRadB ? radScore : direScore})`,
  };
}

export function evaluatePubgMatch(
  participants: Array<{ name?: string; winPlace?: number; kills?: number }>,
  tagA: string,
  tagB: string,
  externalMatchId?: string,
): OfficialSyncResult | null {
  const pA = participants.find((p) => (p.name || '').toLowerCase() === tagA.trim().toLowerCase());
  const pB = participants.find((p) => (p.name || '').toLowerCase() === tagB.trim().toLowerCase());
  if (!pA || !pB || pA.winPlace == null || pB.winPlace == null) return null;

  if (pA.winPlace === pB.winPlace) {
    const kA = Number(pA.kills ?? 0);
    const kB = Number(pB.kills ?? 0);
    if (kA === kB) {
      return {
        supported: true,
        verified: false,
        provider: 'PUBG_API',
        winnerSide: 'DRAW',
        externalMatchId,
        reason: 'Equal placement and kills in PUBG match.',
      };
    }
    return {
      supported: true,
      verified: true,
      provider: 'PUBG_API',
      winnerSide: kA > kB ? 'A' : 'B',
      scoreA: kA,
      scoreB: kB,
      externalMatchId,
      rawSummary: `PUBG tiebreak kills ${kA} vs ${kB}`,
    };
  }

  // Lower winPlace = higher survival finish (#1 wins)
  const winnerSide = pA.winPlace < pB.winPlace ? 'A' : 'B';
  return {
    supported: true,
    verified: true,
    provider: 'PUBG_API',
    winnerSide,
    scoreA: Number(pA.kills ?? 0),
    scoreB: Number(pB.kills ?? 0),
    externalMatchId,
    rawSummary: `PUBG #${pA.winPlace} (${pA.kills ?? 0}K) vs #${pB.winPlace} (${pB.kills ?? 0}K)`,
  };
}

@Injectable()
export class OfficialGameApiService {
  private readonly logger = new Logger(OfficialGameApiService.name);

  async syncMatchResult(params: {
    profileId?: string | null;
    gameDisplayName?: string | null;
    playerAGamertag?: string | null;
    playerBGamertag?: string | null;
    matchStartedAtIso?: string | null;
  }): Promise<OfficialSyncResult> {
    const provider = resolveOfficialProvider(params.profileId, params.gameDisplayName);
    if (provider === 'UNSUPPORTED') {
      return {
        supported: false,
        verified: false,
        provider: 'UNSUPPORTED',
        reason: 'No free official REST stats API for this title; use Screen Capture or Stream Ingest.',
      };
    }

    const tagA = (params.playerAGamertag || '').trim();
    const tagB = (params.playerBGamertag || '').trim();
    if (!tagA || !tagB) {
      return {
        supported: true,
        verified: false,
        provider,
        reason: 'Both players must link their in-game IDs in Profile -> Linked Accounts first.',
      };
    }

    const startMs = params.matchStartedAtIso ? Date.parse(params.matchStartedAtIso) : Date.now() - 3_600_000;
    const minStartSec = Number.isFinite(startMs) ? Math.floor((startMs - 120_000) / 1000) : 0;

    if (provider === 'CHESS_COM') {
      return this.syncChessCom(tagA, tagB, minStartSec);
    }
    if (provider === 'OPENDOTA') {
      return this.syncOpenDota(tagA, tagB, minStartSec);
    }
    return this.syncPubg(tagA, tagB);
  }

  private async fetchJson<T>(url: string, headers: Record<string, string> = {}): Promise<T | null> {
    try {
      const res = await fetch(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': CHESS_USER_AGENT,
          ...headers,
        },
        signal: AbortSignal.timeout(7000),
      });
      if (!res.ok) return null;
      return (await res.json()) as T;
    } catch (err) {
      this.logger.warn(`Official API request failed (${url}): ${(err as Error).message}`);
      return null;
    }
  }

  private async syncChessCom(
    tagA: string,
    tagB: string,
    minEndTimeSec: number,
  ): Promise<OfficialSyncResult> {
    const archivesData = await this.fetchJson<{ archives?: string[] }>(
      `https://api.chess.com/pub/player/${encodeURIComponent(tagA.toLowerCase())}/games/archives`,
    );
    const archives = archivesData?.archives ?? [];
    if (archives.length === 0) {
      return {
        supported: true,
        verified: false,
        provider: 'CHESS_COM',
        reason: `No public Chess.com archives found for "${tagA}".`,
      };
    }

    const latestUrl = archives[archives.length - 1]!;
    const archiveGames = await this.fetchJson<{ games?: ChessComGame[] }>(latestUrl);
    const found = findMatchingChessGame(archiveGames?.games ?? [], tagA, tagB, minEndTimeSec);
    if (!found) {
      return {
        supported: true,
        verified: false,
        provider: 'CHESS_COM',
        reason: `Waiting for finished Chess.com game between ${tagA} and ${tagB}.`,
      };
    }
    return found;
  }

  private async resolveOpenDotaAccount32(tag: string): Promise<number | null> {
    const direct = steamIdToAccount32(tag);
    if (direct) return direct;

    const search = await this.fetchJson<Array<{ account_id?: number; personaname?: string }>>(
      `https://api.opendota.com/api/search?q=${encodeURIComponent(tag)}`,
    );
    if (!Array.isArray(search) || search.length === 0) return null;
    const exact = search.find(
      (r) => (r.personaname || '').trim().toLowerCase() === tag.toLowerCase(),
    );
    return exact?.account_id ?? search[0]?.account_id ?? null;
  }

  private async syncOpenDota(
    tagA: string,
    tagB: string,
    minStartSec: number,
  ): Promise<OfficialSyncResult> {
    const [accA, accB] = await Promise.all([
      this.resolveOpenDotaAccount32(tagA),
      this.resolveOpenDotaAccount32(tagB),
    ]);
    if (!accA || !accB) {
      return {
        supported: true,
        verified: false,
        provider: 'OPENDOTA',
        reason: 'Link valid Steam64 or Steam32 IDs (with public match data enabled) for both players.',
      };
    }

    const recentA = await this.fetchJson<Array<{ match_id?: number; start_time?: number }>>(
      `https://api.opendota.com/api/players/${accA}/recentMatches`,
    );
    const candidates = (Array.isArray(recentA) ? recentA : [])
      .filter((m) => m.match_id && Number(m.start_time || 0) >= minStartSec - 3600)
      .slice(0, 5);

    for (const c of candidates) {
      const detail = await this.fetchJson<OpenDotaMatchDetail>(
        `https://api.opendota.com/api/matches/${c.match_id}`,
      );
      if (!detail) continue;
      const evaluated = evaluateOpenDotaMatch(detail, accA, accB);
      if (evaluated) return evaluated;
    }

    return {
      supported: true,
      verified: false,
      provider: 'OPENDOTA',
      reason: `No opposing Dota 2 custom/lobby match found yet for accounts ${accA} vs ${accB}.`,
    };
  }

  private async syncPubg(tagA: string, tagB: string): Promise<OfficialSyncResult> {
    const apiKey = (process.env.PUBG_API_KEY || '').trim();
    if (!apiKey) {
      return {
        supported: false,
        verified: false,
        provider: 'PUBG_API',
        reason: 'PUBG_API_KEY not configured on server; use live screen/stream capture instead.',
      };
    }

    const headers = {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/vnd.api+json',
    };
    const playersData = await this.fetchJson<{
      data?: Array<{
        attributes?: { name?: string };
        relationships?: { matches?: { data?: Array<{ id?: string }> } };
      }>;
    }>(
      `https://api.pubg.com/shards/steam/players?filter[playerNames]=${encodeURIComponent(`${tagA},${tagB}`)}`,
      headers,
    );

    const matchIds = (playersData?.data?.[0]?.relationships?.matches?.data ?? [])
      .map((m) => m.id)
      .filter((id): id is string => Boolean(id))
      .slice(0, 3);

    for (const matchId of matchIds) {
      const detail = await this.fetchJson<{
        included?: Array<{
          type?: string;
          attributes?: { stats?: { name?: string; winPlace?: number; kills?: number } };
        }>;
      }>(`https://api.pubg.com/shards/steam/matches/${encodeURIComponent(matchId)}`, headers);

      const participants = (detail?.included ?? [])
        .filter((i) => i.type === 'participant')
        .map((i) => ({
          name: i.attributes?.stats?.name,
          winPlace: i.attributes?.stats?.winPlace,
          kills: i.attributes?.stats?.kills,
        }));

      const evaluated = evaluatePubgMatch(participants, tagA, tagB, matchId);
      if (evaluated) return evaluated;
    }

    return {
      supported: true,
      verified: false,
      provider: 'PUBG_API',
      reason: `Waiting for shared PUBG match completion between ${tagA} and ${tagB}.`,
    };
  }
}

import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { createServiceClient, TypedSupabaseClient } from '@playverzus/db';
import type { GameType, Platform, ROI } from '@playverzus/core';

export const OFFICIAL_SLUG_TO_UUID: Record<string, string> = {
  cs2: '00000000-0000-0000-0000-000000000001',
  'counter-strike-2': '00000000-0000-0000-0000-000000000001',
  eafc: '00000000-0000-0000-0000-000000000002',
  eafc24: '00000000-0000-0000-0000-000000000002',
  'ea-fc-25': '00000000-0000-0000-0000-000000000002',
  eafc27: '00000000-0000-0000-0000-000000000002',
  'ea-fc-27': '00000000-0000-0000-0000-000000000002',
  fc27: '00000000-0000-0000-0000-000000000002',
  fifa27: '00000000-0000-0000-0000-000000000002',
  fc25: '00000000-0000-0000-0000-000000000002',
  rl: '00000000-0000-0000-0000-000000000003',
  'rocket-league': '00000000-0000-0000-0000-000000000003',
  val: '00000000-0000-0000-0000-000000000004',
  valorant: '00000000-0000-0000-0000-000000000004',
  dota2: '00000000-0000-0000-0000-000000000005',
  dota: '00000000-0000-0000-0000-000000000005',
  cod: '00000000-0000-0000-0000-000000000006',
  'cod-warzone': '00000000-0000-0000-0000-000000000006',
  warzone: '00000000-0000-0000-0000-000000000006',
  fortnite: '00000000-0000-0000-0000-000000000007',
  tekken8: '00000000-0000-0000-0000-000000000008',
  'tekken-8': '00000000-0000-0000-0000-000000000008',
  tekken: '00000000-0000-0000-0000-000000000008',
  chess: '00000000-0000-0000-0000-000000000009',
  apex: '00000000-0000-0000-0000-000000000010',
  'apex-legends': '00000000-0000-0000-0000-000000000010',
  marvelrivals: '00000000-0000-0000-0000-000000000011',
  'marvel-rivals': '00000000-0000-0000-0000-000000000011',
  mr: '00000000-0000-0000-0000-000000000011',
  lol: '00000000-0000-0000-0000-000000000012',
  'league-of-legends': '00000000-0000-0000-0000-000000000012',
  league: '00000000-0000-0000-0000-000000000012',
  mlbb: '00000000-0000-0000-0000-000000000013',
  'mobile-legends': '00000000-0000-0000-0000-000000000013',
  subway: '11111111-1111-1111-1111-111111111111',
  'subway-surfers': '11111111-1111-1111-1111-111111111111',
  'high-score': '11111111-1111-1111-1111-111111111111',
  'time-trial': '22222222-2222-2222-2222-222222222222',
  'win-loss': '33333333-3333-3333-3333-333333333333',
  pubgm: '00000000-0000-0000-0000-000000000014',
  'pubg-mobile': '00000000-0000-0000-0000-000000000014',
  pubgpc: '00000000-0000-0000-0000-000000000015',
  pubg: '00000000-0000-0000-0000-000000000015',
  'pubg-battlegrounds': '00000000-0000-0000-0000-000000000015',
  efootballm: '00000000-0000-0000-0000-000000000017',
  'efootball-mobile': '00000000-0000-0000-0000-000000000017',
  efootball: '00000000-0000-0000-0000-000000000018',
  'efootball-console': '00000000-0000-0000-0000-000000000018',
  eafcm: '00000000-0000-0000-0000-000000000019',
  'fc-mobile': '00000000-0000-0000-0000-000000000019',
  'fifa-mobile': '00000000-0000-0000-0000-000000000019',
  '8ballpool': '00000000-0000-0000-0000-000000000020',
  '8-ball-pool': '00000000-0000-0000-0000-000000000020',
  mk11: '00000000-0000-0000-0000-000000000021',
  'mortal-kombat': '00000000-0000-0000-0000-000000000021',
  'mortal-kombat-11': '00000000-0000-0000-0000-000000000021',
  pvz_chess: '00000000-0000-0000-0000-000000000022',
  'playverzus-chess': '00000000-0000-0000-0000-000000000022',
  'blitz-chess': '00000000-0000-0000-0000-000000000022',
  'chess-arena': '00000000-0000-0000-0000-000000000022',
  pvz_checkers: '00000000-0000-0000-0000-000000000023',
  checkers: '00000000-0000-0000-0000-000000000023',
  draft: '00000000-0000-0000-0000-000000000023',
  draughts: '00000000-0000-0000-0000-000000000023',
  'kenyan-draft': '00000000-0000-0000-0000-000000000023',
  'playverzus-checkers': '00000000-0000-0000-0000-000000000023',
};

export const OFFICIAL_SEED_BY_UUID: Record<
  string,
  {
    id: string;
    display_name: string;
    game_type: GameType;
    platform: Platform;
    roi: ROI;
    constraints: Record<string, unknown>;
    end_keywords: string[];
    regex_pattern: string | null;
    approved: boolean;
    is_official: boolean;
  }
> = {
  '00000000-0000-0000-0000-000000000001': {
    id: '00000000-0000-0000-0000-000000000001',
    display_name: 'Counter-Strike 2',
    game_type: 'HEAD_TO_HEAD',
    platform: 'PC',
    roi: { x: 0.4, y: 0.02, w: 0.2, h: 0.08 },
    constraints: { min: 0, max: 30 },
    end_keywords: ['MATCH POINT', 'VICTORY', 'DEFEAT', 'TERRORISTS WIN', 'COUNTER-TERRORISTS WIN'],
    regex_pattern: '(?:[A-Z0-9]{2,4}\\s*)?(\\d{1,2})\\s*[-:]\\s*(\\d{1,2})',
    approved: true,
    is_official: true,
  },
  '00000000-0000-0000-0000-000000000002': {
    id: '00000000-0000-0000-0000-000000000002',
    display_name: 'EA Sports FC 27',
    game_type: 'HEAD_TO_HEAD',
    platform: 'CONSOLE',
    roi: { x: 0.042, y: 0.042, w: 0.177, h: 0.060 },
    constraints: { min: 0, max: 20 },
    end_keywords: ['FULL TIME', 'FT', 'MATCH OVER', 'FINAL SCORE', 'OPPONENT HAS LEFT', 'FORFEITED'],
    regex_pattern: '(?:[A-Z0-9]{2,4}\\s*)?(\\d{1,2})\\s*[-:]\\s*(\\d{1,2})',
    approved: true,
    is_official: true,
  },
  '00000000-0000-0000-0000-000000000003': {
    id: '00000000-0000-0000-0000-000000000003',
    display_name: 'Rocket League',
    game_type: 'HEAD_TO_HEAD',
    platform: 'PC',
    roi: { x: 0.42, y: 0.02, w: 0.16, h: 0.08 },
    constraints: { min: 0, max: 25 },
    end_keywords: ['WINNER', 'GAME OVER', 'FINAL'],
    regex_pattern: '(?:[A-Z0-9]{2,4}\\s*)?(\\d{1,2})\\s*[-:]\\s*(\\d{1,2})',
    approved: true,
    is_official: true,
  },
  '00000000-0000-0000-0000-000000000004': {
    id: '00000000-0000-0000-0000-000000000004',
    display_name: 'Valorant',
    game_type: 'BINARY_RESULT',
    platform: 'PC',
    roi: { x: 0.35, y: 0.2, w: 0.3, h: 0.15 },
    constraints: {},
    end_keywords: ['VICTORY', 'DEFEAT', 'MATCH COMPLETED'],
    regex_pattern: null,
    approved: true,
    is_official: true,
  },
  '00000000-0000-0000-0000-000000000005': {
    id: '00000000-0000-0000-0000-000000000005',
    display_name: 'Dota 2',
    game_type: 'BINARY_RESULT',
    platform: 'PC',
    roi: { x: 0.3, y: 0.25, w: 0.4, h: 0.2 },
    constraints: {},
    end_keywords: ['VICTORY', 'DEFEAT', 'RADIANT VICTORY', 'DIRE VICTORY'],
    regex_pattern: null,
    approved: true,
    is_official: true,
  },
  '00000000-0000-0000-0000-000000000006': {
    id: '00000000-0000-0000-0000-000000000006',
    display_name: 'Call of Duty: Warzone',
    game_type: 'HEAD_TO_HEAD',
    platform: 'PC',
    roi: { x: 0.05, y: 0.02, w: 0.25, h: 0.08 },
    constraints: { min: 0, max: 100 },
    end_keywords: ['VICTORY', 'ELIMINATED', 'WARZONE VICTORY'],
    regex_pattern: '(?:[A-Z0-9]{2,4}\\s*)?(\\d{1,2})\\s*[-:]\\s*(\\d{1,2})',
    approved: true,
    is_official: true,
  },
  '00000000-0000-0000-0000-000000000007': {
    id: '00000000-0000-0000-0000-000000000007',
    display_name: 'Fortnite',
    game_type: 'BINARY_RESULT',
    platform: 'PC',
    roi: { x: 0.3, y: 0.1, w: 0.4, h: 0.2 },
    constraints: {},
    end_keywords: ['VICTORY ROYALE', 'MATCH COMPLETED', 'ELIMINATED'],
    regex_pattern: null,
    approved: true,
    is_official: true,
  },
  '00000000-0000-0000-0000-000000000008': {
    id: '00000000-0000-0000-0000-000000000008',
    display_name: 'Tekken 8',
    game_type: 'BINARY_RESULT',
    platform: 'CONSOLE',
    roi: { x: 0.3, y: 0.3, w: 0.4, h: 0.2 },
    constraints: {},
    end_keywords: ['K.O.', 'PERFECT', 'GREAT', 'WINNER', 'YOU WIN', 'YOU LOSE'],
    regex_pattern: null,
    approved: true,
    is_official: true,
  },
  '00000000-0000-0000-0000-000000000009': {
    id: '00000000-0000-0000-0000-000000000009',
    display_name: 'Chess',
    game_type: 'BINARY_RESULT',
    platform: 'PC',
    roi: { x: 0.3, y: 0.3, w: 0.4, h: 0.2 },
    constraints: {},
    end_keywords: ['CHECKMATE', 'RESIGNATION', 'VICTORY', 'DEFEAT', 'DRAW', 'STALEMATE'],
    regex_pattern: null,
    approved: true,
    is_official: true,
  },
  '00000000-0000-0000-0000-000000000010': {
    id: '00000000-0000-0000-0000-000000000010',
    display_name: 'Apex Legends',
    game_type: 'HEAD_TO_HEAD',
    platform: 'PC',
    roi: { x: 0.75, y: 0.02, w: 0.22, h: 0.08 },
    constraints: { min: 0, max: 50 },
    end_keywords: ['CHAMPION', 'YOU ARE THE APEX CHAMPIONS', 'VICTORY', 'ELIMINATED', 'SQUAD PLACED'],
    regex_pattern: '(\\d{1,2})\\s*KILLS',
    approved: true,
    is_official: true,
  },
  '00000000-0000-0000-0000-000000000011': {
    id: '00000000-0000-0000-0000-000000000011',
    display_name: 'Marvel Rivals',
    game_type: 'BINARY_RESULT',
    platform: 'PC',
    roi: { x: 0.35, y: 0.25, w: 0.3, h: 0.15 },
    constraints: {},
    end_keywords: ['VICTORY', 'DEFEAT', 'MATCH COMPLETED', 'HEROES WIN'],
    regex_pattern: null,
    approved: true,
    is_official: true,
  },
  '00000000-0000-0000-0000-000000000012': {
    id: '00000000-0000-0000-0000-000000000012',
    display_name: 'League of Legends',
    game_type: 'BINARY_RESULT',
    platform: 'PC',
    roi: { x: 0.35, y: 0.2, w: 0.3, h: 0.15 },
    constraints: {},
    end_keywords: ['VICTORY', 'DEFEAT'],
    regex_pattern: null,
    approved: true,
    is_official: true,
  },
  '00000000-0000-0000-0000-000000000013': {
    id: '00000000-0000-0000-0000-000000000013',
    display_name: 'Mobile Legends: Bang Bang',
    game_type: 'BINARY_RESULT',
    platform: 'MOBILE',
    roi: { x: 0.35, y: 0.2, w: 0.3, h: 0.15 },
    constraints: {},
    end_keywords: ['VICTORY', 'DEFEAT'],
    regex_pattern: null,
    approved: true,
    is_official: true,
  },
  '11111111-1111-1111-1111-111111111111': {
    id: '11111111-1111-1111-1111-111111111111',
    display_name: 'Subway Surfers',
    game_type: 'HIGH_SCORE',
    platform: 'MOBILE',
    roi: { x: 0.65, y: 0.05, w: 0.3, h: 0.08 },
    constraints: { min: 0, max: 100000000, maxJumpPerSec: 5000 },
    end_keywords: ['Game Over', 'Try Again', 'High Score'],
    regex_pattern: '([0-9][0-9,\\.]*)',
    approved: true,
    is_official: true,
  },
  '00000000-0000-0000-0000-000000000014': {
    id: '00000000-0000-0000-0000-000000000014',
    display_name: 'PUBG Mobile',
    game_type: 'HEAD_TO_HEAD',
    platform: 'MOBILE',
    roi: { x: 0.35, y: 0.02, w: 0.3, h: 0.08 },
    constraints: { min: 0, max: 100 },
    end_keywords: ['WINNER WINNER CHICKEN DINNER', 'VICTORY', 'MATCH OVER', 'DEFEAT'],
    regex_pattern: '(?:[A-Z0-9]{2,4}\\s*)?(\\d{1,2})\\s*[-:]\\s*(\\d{1,2})',
    approved: true,
    is_official: true,
  },
  '00000000-0000-0000-0000-000000000015': {
    id: '00000000-0000-0000-0000-000000000015',
    display_name: 'PUBG: BATTLEGROUNDS',
    game_type: 'HEAD_TO_HEAD',
    platform: 'PC',
    roi: { x: 0.35, y: 0.02, w: 0.3, h: 0.08 },
    constraints: { min: 0, max: 100 },
    end_keywords: ['WINNER WINNER CHICKEN DINNER', 'MATCH COMPLETED', 'VICTORY'],
    regex_pattern: '(?:[A-Z0-9]{2,4}\\s*)?(\\d{1,2})\\s*[-:]\\s*(\\d{1,2})',
    approved: true,
    is_official: true,
  },
  '00000000-0000-0000-0000-000000000016': {
    id: '00000000-0000-0000-0000-000000000016',
    display_name: 'Subway Surfers',
    game_type: 'HIGH_SCORE',
    platform: 'MOBILE',
    roi: { x: 0.65, y: 0.05, w: 0.3, h: 0.08 },
    constraints: { min: 0, max: 100000000, maxJumpPerSec: 5000 },
    end_keywords: ['Game Over', 'Try Again', 'High Score'],
    regex_pattern: '([0-9][0-9,\\.]*)',
    approved: true,
    is_official: true,
  },
  '00000000-0000-0000-0000-000000000017': {
    id: '00000000-0000-0000-0000-000000000017',
    display_name: 'eFootball Mobile',
    game_type: 'HEAD_TO_HEAD',
    platform: 'MOBILE',
    roi: { x: 0.177, y: 0.111, w: 0.083, h: 0.054 },
    constraints: { min: 0, max: 20 },
    end_keywords: ['FULL TIME', 'MATCH OVER', 'FINAL SCORE'],
    regex_pattern: '(?:[A-Z0-9]{2,4}\\s*)?(\\d{1,2})\\s*[-:]\\s*(\\d{1,2})',
    approved: true,
    is_official: true,
  },
  '00000000-0000-0000-0000-000000000018': {
    id: '00000000-0000-0000-0000-000000000018',
    display_name: 'eFootball (Console & PC)',
    game_type: 'HEAD_TO_HEAD',
    platform: 'CONSOLE',
    roi: { x: 0.042, y: 0.042, w: 0.177, h: 0.060 },
    constraints: { min: 0, max: 20 },
    end_keywords: ['FULL TIME', 'MATCH OVER', 'FINAL SCORE'],
    regex_pattern: '(?:[A-Z0-9]{2,4}\\s*)?(\\d{1,2})\\s*[-:]\\s*(\\d{1,2})',
    approved: true,
    is_official: true,
  },
  '00000000-0000-0000-0000-000000000019': {
    id: '00000000-0000-0000-0000-000000000019',
    display_name: 'EA Sports FC Mobile',
    game_type: 'HEAD_TO_HEAD',
    platform: 'MOBILE',
    roi: { x: 0.177, y: 0.111, w: 0.083, h: 0.054 },
    constraints: { min: 0, max: 20 },
    end_keywords: ['FULL TIME', 'FT', 'MATCH OVER', 'FINAL SCORE', 'CONTINUE'],
    regex_pattern: '(?:[A-Z0-9]{2,4}\\s*)?(\\d{1,2})\\s*[-:]\\s*(\\d{1,2})',
    approved: true,
    is_official: true,
  },
  '00000000-0000-0000-0000-000000000020': {
    id: '00000000-0000-0000-0000-000000000020',
    display_name: '8 Ball Pool',
    game_type: 'BINARY_RESULT',
    platform: 'MOBILE',
    roi: { x: 0.35, y: 0.25, w: 0.3, h: 0.15 },
    constraints: {},
    end_keywords: ['YOU WON', 'YOU LOST', 'MATCH OVER', 'VICTORY'],
    regex_pattern: null,
    approved: true,
    is_official: true,
  },
  '00000000-0000-0000-0000-000000000021': {
    id: '00000000-0000-0000-0000-000000000021',
    display_name: 'Mortal Kombat 11',
    game_type: 'BINARY_RESULT',
    platform: 'CONSOLE',
    roi: { x: 0.3, y: 0.3, w: 0.4, h: 0.2 },
    constraints: {},
    end_keywords: ['FATALITY', 'BRUTALITY', 'FLAWLESS VICTORY', 'FINISH HIM', 'FINISH HER', 'YOU WIN', 'YOU LOSE'],
    regex_pattern: null,
    approved: true,
    is_official: true,
  },
  '00000000-0000-0000-0000-000000000022': {
    id: '00000000-0000-0000-0000-000000000022',
    display_name: 'Playverzus Blitz Chess',
    game_type: 'BINARY_RESULT',
    platform: 'PC',
    roi: { x: 0.25, y: 0.25, w: 0.5, h: 0.3 },
    constraints: {},
    end_keywords: ['CHECKMATE', 'RESIGNATION', 'TIMEOUT', 'STALEMATE', 'VICTORY', 'DEFEAT'],
    regex_pattern: null,
    approved: true,
    is_official: true,
  },
  '00000000-0000-0000-0000-000000000023': {
    id: '00000000-0000-0000-0000-000000000023',
    display_name: 'Playverzus Draft & Checkers',
    game_type: 'BINARY_RESULT',
    platform: 'MOBILE',
    roi: { x: 0.25, y: 0.25, w: 0.5, h: 0.3 },
    constraints: {},
    end_keywords: ['ALL_CAPTURED', 'NO_LEGAL_MOVES', 'RESIGNATION', 'TIMEOUT', 'VICTORY', 'DEFEAT'],
    regex_pattern: null,
    approved: true,
    is_official: true,
  },
};

export async function resolveAndEnsureGameProfileId(
  supabase: TypedSupabaseClient,
  idOrSlug: string,
): Promise<string> {
  if (!idOrSlug) return idOrSlug;

  // 1. Check if this exact ID already exists in game_profiles (supports custom UUIDs & test IDs)
  let unapprovedFound = false;
  try {
    const { data: existing } = await supabase
      .from('game_profiles')
      .select('id, approved')
      .eq('id', idOrSlug)
      .maybeSingle();
    if (existing?.id) {
      if (existing.approved === false) {
        unapprovedFound = true;
      } else {
        return existing.id;
      }
    }
  } catch {
    // Ignore if non-UUID on Postgres and fall through to slug lookup
  }
  if (unapprovedFound) {
    throw new BadRequestException('This game profile has not been approved by an administrator yet.');
  }

  // 2. Translate official catalog slug to canonical UUID and ensure it is seeded
  const targetUuid = OFFICIAL_SLUG_TO_UUID[idOrSlug.toLowerCase()] || idOrSlug;
  const seed = OFFICIAL_SEED_BY_UUID[targetUuid];
  if (seed) {
    try {
      await supabase.from('game_profiles').upsert(seed as never, { onConflict: 'id' });
    } catch {
      // Non-fatal if already present
    }
    return targetUuid;
  }

  const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!UUID_REGEX.test(targetUuid)) {
    throw new BadRequestException(
      `Unsupported game identifier "${idOrSlug}". Must be a valid official game slug (e.g., cs2, rl, val, eafc, cod, chess, etc.) or a registered game UUID.`,
    );
  }

  return targetUuid;
}

@Injectable()
export class GameProfileService {
  private supabase: TypedSupabaseClient;
  private cachedApprovedGames: { data: any[]; expiresAt: number } | null = null;

  constructor() {
    const url = process.env.SUPABASE_URL || 'https://placeholder.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || 'placeholder-key';
    this.supabase = createServiceClient(url, key);
  }

  private mapProfile(p: any) {
    if (!p) return null;
    return {
      ...p,
      creatorId: p.submitted_by ?? p.creatorId ?? null,
      displayName: p.display_name ?? p.displayName,
      gameType: p.game_type ?? p.gameType,
      isOfficial: p.is_official ?? p.isOfficial ?? false,
      playCount: p.play_count ?? p.playCount ?? 0,
      endKeywords: p.end_keywords ?? p.endKeywords ?? [],
      regexPattern: p.regex_pattern ?? p.regexPattern,
    };
  }

  async listApproved() {
    if (this.cachedApprovedGames && Date.now() < this.cachedApprovedGames.expiresAt) {
      return this.cachedApprovedGames.data;
    }

    let dbProfiles: any[] = [];
    try {
      const { data, error } = await this.supabase
        .from('game_profiles')
        .select('*')
        .eq('approved', true)
        .order('play_count', { ascending: false });

      if (!error && data) {
        dbProfiles = data.map((p) => this.mapProfile(p));
      }
    } catch {
      // Non-fatal if Supabase is offline; official seeds will be served
    }

    const seenUuids = new Set(dbProfiles.map((p) => p.id));
    const seenNames = new Set(dbProfiles.map((p) => p.displayName?.toLowerCase()));

    // Merge static official seeds so all 21 games are always available from the API
    const officialSeedProfiles = Object.values(OFFICIAL_SEED_BY_UUID).map((s) => this.mapProfile(s));
    for (const seed of officialSeedProfiles) {
      if (!seenUuids.has(seed.id) && !seenNames.has(seed.displayName?.toLowerCase())) {
        dbProfiles.push(seed);
        seenUuids.add(seed.id);
        seenNames.add(seed.displayName?.toLowerCase());
      }
    }

    this.cachedApprovedGames = { data: dbProfiles, expiresAt: Date.now() + 300_000 };
    return dbProfiles;
  }

  async getById(id: string) {
    const resolvedId = await resolveAndEnsureGameProfileId(this.supabase, id);

    try {
      const { data } = await this.supabase
        .from('game_profiles')
        .select('*')
        .eq('id', resolvedId)
        .maybeSingle();

      if (data) return this.mapProfile(data);
    } catch {
      // Fall back to static seed if DB query failed
    }

    const staticSeed = OFFICIAL_SEED_BY_UUID[resolvedId];
    if (staticSeed) {
      return this.mapProfile(staticSeed);
    }

    // Fallback: search by display_name
    const { data: nameMatches } = await this.supabase
      .from('game_profiles')
      .select('*')
      .ilike('display_name', `%${id}%`)
      .limit(1);

    if (nameMatches && nameMatches.length > 0) {
      return this.mapProfile(nameMatches[0]);
    }

    throw new NotFoundException(`Game profile '${id}' not found`);
  }

  async submitProfile(
    userId: string,
    profile: {
      displayName: string;
      gameType: GameType;
      platform: Platform;
      roi: ROI;
      constraints?: Record<string, unknown>;
      endKeywords?: string[];
      regexPattern?: string;
    },
  ) {
    // Autonomous AI validation of ROI geometry & regex syntax -> auto-approve valid calibrations immediately
    const roiValid =
      profile.roi &&
      typeof profile.roi.x === 'number' &&
      typeof profile.roi.y === 'number' &&
      typeof profile.roi.w === 'number' &&
      typeof profile.roi.h === 'number' &&
      profile.roi.w > 0 &&
      profile.roi.h > 0 &&
      profile.roi.x >= 0 &&
      profile.roi.y >= 0 &&
      profile.roi.x + profile.roi.w <= 1.05 &&
      profile.roi.y + profile.roi.h <= 1.05;

    let regexValid = true;
    if (profile.regexPattern) {
      try {
        new RegExp(profile.regexPattern);
      } catch {
        regexValid = false;
      }
    }

    const isAutoApproved = Boolean(profile.displayName?.trim() && roiValid && regexValid);

    const { data, error } = await this.supabase
      .from('game_profiles')
      .insert({
        display_name: profile.displayName,
        game_type: profile.gameType,
        platform: profile.platform,
        roi: profile.roi as never,
        constraints: (profile.constraints ?? {}) as never,
        end_keywords: profile.endKeywords ?? [],
        regex_pattern: profile.regexPattern ?? null,
        submitted_by: userId,
        approved: isAutoApproved,
      })
      .select('*')
      .single();

    if (error) throw new Error(error.message);
    return data;
  }

  async approveProfile(id: string, adminId: string) {
    this.cachedApprovedGames = null;
    const { data, error } = await this.supabase
      .from('game_profiles')
      .update({ approved: true, approved_by: adminId })
      .eq('id', id)
      .select('*')
      .single();

    if (error) throw new Error(error.message);
    return data;
  }

  async calibrateProfile(id: string, roi: ROI, constraints?: Record<string, unknown>) {
    const updatePayload: Record<string, unknown> = { roi: roi as never };
    if (constraints !== undefined) {
      updatePayload.constraints = constraints as never;
    }
    const { data, error } = await this.supabase
      .from('game_profiles')
      .update(updatePayload as never)
      .eq('id', id)
      .select('*')
      .single();

    if (error) throw new Error(error.message);
    return this.mapProfile(data);
  }

  async updateCalibration(id: string, roi: ROI) {
    return this.calibrateProfile(id, roi);
  }
}

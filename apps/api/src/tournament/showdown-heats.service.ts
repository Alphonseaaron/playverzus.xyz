import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { createServiceClient, TypedSupabaseClient } from '@playverzus/db';
import { RedisService } from '../redis/redis.service';
import { WalletService } from '../wallet/wallet.service';
import { VisionService } from '../vision/vision.service';
import type { VisionScoringMode } from '../vision/vision.types';

export interface ShowdownHeatEntrant {
  userId: string;
  username: string;
  joinedAt: string;
  bestScore: number | null;
  unit: string;
  confidence: number | null;
  verified: boolean;
  provider?: string;
  rawSummary?: string;
  submittedAt: string | null;
  placement?: number | null;
  prizeUsdc?: number;
}

export interface ShowdownHeat {
  id: string;
  templateKey: string;
  name: string;
  category: 'MOBILE_GAME' | 'FITNESS_VIDEO' | 'SPORTS_VIDEO';
  profileId: string;
  challengeRule: string;
  scoringMode: VisionScoringMode;
  unit: string;
  maxPlayers: number;
  entryFeeUsdc: number;
  prizePoolUsdc: number;
  rakeRate: number;
  payoutSplit: Record<string, number>;
  status: 'OPEN' | 'ACTIVE' | 'COMPLETED';
  createdAt: string;
  closesAt: string;
  settledAt?: string | null;
  entrants: ShowdownHeatEntrant[];
}

interface HeatTemplate {
  templateKey: string;
  name: string;
  category: ShowdownHeat['category'];
  profileId: string;
  challengeRule: string;
  scoringMode: VisionScoringMode;
  unit: string;
  entryFeeUsdc: number;
  durationMinutes: number;
}

const HEAT_TEMPLATES: HeatTemplate[] = [
  {
    templateKey: 'subway_free_heat',
    name: 'Subway Surfers · 5-Player High Score Heat',
    category: 'MOBILE_GAME',
    profileId: '11111111-1111-1111-1111-111111111111',
    challengeRule:
      'Highest single continuous Subway Surfers run score. Show your PVZ-XXXX live verification code on screen before finishing.',
    scoringMode: 'HIGH_SCORE',
    unit: 'pts',
    entryFeeUsdc: 0,
    durationMinutes: 60,
  },
  {
    templateKey: 'subway_micro_2',
    name: 'Subway Surfers · $2 USDC Blitz Heat',
    category: 'MOBILE_GAME',
    profileId: '11111111-1111-1111-1111-111111111111',
    challengeRule:
      'Highest verified Subway Surfers run within the heat window. Include your PVZ-XXXX live code in the capture.',
    scoringMode: 'HIGH_SCORE',
    unit: 'pts',
    entryFeeUsdc: 2,
    durationMinutes: 60,
  },
  {
    templateKey: 'pushups_60s_5',
    name: '60-Second Push-Up Showdown · $5 USDC Heat',
    category: 'FITNESS_VIDEO',
    profileId: '11111111-1111-1111-1111-111111111111',
    challengeRule:
      'Most strict full-depth push-ups in one uncut 60-second video clip. Display or speak your PVZ-XXXX live code at the start.',
    scoringMode: 'REP_COUNT',
    unit: 'reps',
    entryFeeUsdc: 5,
    durationMinutes: 90,
  },
  {
    templateKey: 'freethrows_15_5',
    name: 'Basketball Free-Throw Streak · $5 USDC Heat',
    category: 'SPORTS_VIDEO',
    profileId: '11111111-1111-1111-1111-111111111111',
    challengeRule:
      'Most made basketball free throws out of 15 consecutive shots in one continuous clip. Show or speak your PVZ-XXXX live code at the start.',
    scoringMode: 'REP_COUNT',
    unit: 'made',
    entryFeeUsdc: 5,
    durationMinutes: 120,
  },
];

const REDIS_HEATS_KEY = 'showdown:heats:v1';
const HEAT_MAX_PLAYERS = 5;
const HEAT_RAKE_RATE = 0.2; // 20% automated AI Computer Vision Showdown Heat fee

@Injectable()
export class ShowdownHeatsService {
  private readonly supabase: TypedSupabaseClient;
  private memHeats: ShowdownHeat[] = [];
  private loaded = false;

  constructor(
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly walletService?: WalletService,
    @Optional() private readonly visionService?: VisionService,
  ) {
    const url = process.env.SUPABASE_URL || 'https://placeholder.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || 'placeholder-key';
    this.supabase = createServiceClient(url, key);
  }

  private buildHeatFromTemplate(tpl: HeatTemplate, seq = 1): ShowdownHeat {
    const now = Date.now();
    const grossPool = Math.round(tpl.entryFeeUsdc * HEAT_MAX_PLAYERS * 100) / 100;
    const netPrize =
      grossPool > 0
        ? Math.round(grossPool * (1 - HEAT_RAKE_RATE) * 100) / 100
        : 0;
    return {
      id: `heat_${tpl.templateKey}_${seq}_${now.toString(36)}`,
      templateKey: tpl.templateKey,
      name: tpl.name,
      category: tpl.category,
      profileId: tpl.profileId,
      challengeRule: tpl.challengeRule,
      scoringMode: tpl.scoringMode,
      unit: tpl.unit,
      maxPlayers: HEAT_MAX_PLAYERS,
      entryFeeUsdc: tpl.entryFeeUsdc,
      prizePoolUsdc: netPrize,
      rakeRate: HEAT_RAKE_RATE,
      payoutSplit: { '1': 0.7, '2': 0.3 },
      status: 'OPEN',
      createdAt: new Date(now).toISOString(),
      closesAt: new Date(now + tpl.durationMinutes * 60_000).toISOString(),
      settledAt: null,
      entrants: [],
    };
  }

  private async loadHeats(): Promise<ShowdownHeat[]> {
    if (!this.loaded) {
      try {
        const cached = await this.redis?.get(REDIS_HEATS_KEY);
        if (cached) {
          const parsed = JSON.parse(cached) as ShowdownHeat[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            this.memHeats = parsed;
          }
        }
      } catch {}

      if (this.memHeats.length === 0) {
        try {
          const { data } = await this.supabase
            .from('audit_log')
            .select('metadata')
            .eq('action', 'SHOWDOWN_HEATS_SNAPSHOT')
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();
          const snap = (data?.metadata as any)?.heats;
          if (Array.isArray(snap) && snap.length > 0) {
            this.memHeats = snap as ShowdownHeat[];
          }
        } catch {}
      }
      this.loaded = true;
    }

    let dirty = false;
    const now = Date.now();

    // Settle or roll expired heats automatically
    for (const heat of this.memHeats) {
      if (heat.status !== 'COMPLETED' && new Date(heat.closesAt).getTime() <= now) {
        const submitted = heat.entrants.filter((e) => e.verified && e.bestScore !== null);
        if (submitted.length >= 2) {
          await this.finalizeHeat(heat);
          dirty = true;
        } else {
          // Extend window when under-populated so lobby remains playable
          const tpl = HEAT_TEMPLATES.find((t) => t.templateKey === heat.templateKey);
          const mins = tpl?.durationMinutes ?? 60;
          heat.closesAt = new Date(now + mins * 60_000).toISOString();
          dirty = true;
        }
      }
    }

    // Ensure at least one OPEN/ACTIVE heat exists for every official template
    for (const tpl of HEAT_TEMPLATES) {
      const hasLive = this.memHeats.some(
        (h) => h.templateKey === tpl.templateKey && h.status !== 'COMPLETED',
      );
      if (!hasLive) {
        const count = this.memHeats.filter((h) => h.templateKey === tpl.templateKey).length + 1;
        this.memHeats.unshift(this.buildHeatFromTemplate(tpl, count));
        dirty = true;
      }
    }

    // Retain at most 24 heats (all active + recent completed)
    if (this.memHeats.length > 24) {
      const live = this.memHeats.filter((h) => h.status !== 'COMPLETED');
      const done = this.memHeats.filter((h) => h.status === 'COMPLETED').slice(0, 8);
      this.memHeats = [...live, ...done];
      dirty = true;
    }

    if (dirty) {
      await this.saveHeats();
    }
    return this.memHeats;
  }

  private async saveHeats(): Promise<void> {
    try {
      await this.redis?.set(REDIS_HEATS_KEY, JSON.stringify(this.memHeats), 60 * 60 * 24 * 14);
    } catch {}
    try {
      await this.supabase.from('audit_log').insert({
        actor_id: null,
        action: 'SHOWDOWN_HEATS_SNAPSHOT',
        entity_type: 'heat',
        entity_id: 'all',
        metadata: { heats: this.memHeats } as any,
      });
    } catch {}
  }

  private isBetterScore(mode: VisionScoringMode, candidate: number, current: number): boolean {
    if (mode === 'LOW_TIME' || mode === 'PLACEMENT') {
      return candidate < current;
    }
    return candidate > current;
  }

  private rankEntrants(heat: ShowdownHeat): ShowdownHeatEntrant[] {
    const sorted = heat.entrants.slice().sort((a, b) => {
      const aHas = a.verified && a.bestScore !== null;
      const bHas = b.verified && b.bestScore !== null;
      if (aHas && !bHas) return -1;
      if (!aHas && bHas) return 1;
      if (!aHas && !bHas) {
        return Date.parse(a.joinedAt) - Date.parse(b.joinedAt);
      }
      if (a.bestScore !== b.bestScore) {
        return this.isBetterScore(heat.scoringMode, a.bestScore!, b.bestScore!) ? -1 : 1;
      }
      return Date.parse(a.submittedAt || a.joinedAt) - Date.parse(b.submittedAt || b.joinedAt);
    });

    return sorted.map((entrant, idx) => ({
      ...entrant,
      placement: entrant.verified && entrant.bestScore !== null ? idx + 1 : null,
    }));
  }

  private serializeHeat(heat: ShowdownHeat) {
    const ranked = this.rankEntrants(heat);
    const submittedCount = ranked.filter((e) => e.verified && e.bestScore !== null).length;
    return {
      ...heat,
      entrants: ranked,
      leaderboard: ranked,
      entrantsCount: ranked.length,
      submittedCount,
      spotsRemaining: Math.max(0, heat.maxPlayers - ranked.length),
      isPaid: heat.entryFeeUsdc > 0,
    };
  }

  private async resolveUsername(userId: string): Promise<string> {
    try {
      const { data } = await this.supabase
        .from('profiles')
        .select('username')
        .eq('id', userId)
        .maybeSingle();
      if (data?.username) return data.username;
    } catch {}
    return `Player_${userId.slice(0, 6)}`;
  }

  private async finalizeHeat(heat: ShowdownHeat): Promise<void> {
    if (heat.status === 'COMPLETED') return;

    const ranked = this.rankEntrants(heat);
    const grossPoolUsdc = Math.round(heat.entryFeeUsdc * heat.entrants.length * 100) / 100;
    const netPrizeUsdc =
      grossPoolUsdc > 0
        ? Math.round(grossPoolUsdc * (1 - heat.rakeRate) * 100) / 100
        : 0;
    heat.prizePoolUsdc = netPrizeUsdc;

    const winners: Array<{ userId: string; placement: number; prizeUsdc: number }> = [];
    for (const entrant of ranked) {
      if (!entrant.placement) continue;
      const pct = Number(heat.payoutSplit[String(entrant.placement)] || 0);
      const prizeUsdc =
        netPrizeUsdc > 0 && pct > 0
          ? Math.round(netPrizeUsdc * pct * 100) / 100
          : 0;
      entrant.prizeUsdc = prizeUsdc;
      if (prizeUsdc > 0) {
        winners.push({
          userId: entrant.userId,
          placement: entrant.placement,
          prizeUsdc,
        });
      }
    }

    heat.entrants = ranked;
    heat.status = 'COMPLETED';
    heat.settledAt = new Date().toISOString();

    if (heat.entryFeeUsdc > 0 && this.walletService) {
      await this.walletService.settleShowdownHeatRealCash(
        heat.id,
        heat.entrants.map((e) => ({ userId: e.userId, entryFeeUsdc: heat.entryFeeUsdc })),
        winners,
        grossPoolUsdc,
      );
    }

    // Immediately spawn a replacement open heat of the same template
    const tpl = HEAT_TEMPLATES.find((t) => t.templateKey === heat.templateKey);
    if (tpl) {
      const seq = this.memHeats.filter((h) => h.templateKey === tpl.templateKey).length + 1;
      this.memHeats.unshift(this.buildHeatFromTemplate(tpl, seq));
    }
  }

  async listHeats() {
    const heats = await this.loadHeats();
    return heats.map((h) => this.serializeHeat(h));
  }

  async joinHeat(heatId: string, userId: string) {
    const heats = await this.loadHeats();
    const heat = heats.find((h) => h.id === heatId);
    if (!heat) {
      throw new NotFoundException('Showdown Heat not found.');
    }
    if (heat.status === 'COMPLETED') {
      throw new BadRequestException('This Showdown Heat has already finished. Join the next live heat.');
    }

    const existing = heat.entrants.find((e) => e.userId === userId);
    if (existing) {
      const session = this.visionService
        ? (await this.visionService.getSessionNonce('heat', heat.id, userId)) ||
          (await this.visionService.createSessionNonce({
            userId,
            entityType: 'heat',
            entityId: heat.id,
            challengeRule: heat.challengeRule,
            scoringMode: heat.scoringMode,
          }))
        : null;
      return { alreadyJoined: true, heat: this.serializeHeat(heat), session };
    }

    if (heat.entrants.length >= heat.maxPlayers) {
      throw new BadRequestException('This 5-player Showdown Heat is already full.');
    }

    if (heat.entryFeeUsdc > 0 && this.walletService) {
      await this.walletService.lockTournamentEntry(userId, heat.entryFeeUsdc, heat.id);
    }

    const username = await this.resolveUsername(userId);
    heat.entrants.push({
      userId,
      username,
      joinedAt: new Date().toISOString(),
      bestScore: null,
      unit: heat.unit,
      confidence: null,
      verified: false,
      submittedAt: null,
      placement: null,
      prizeUsdc: 0,
    });

    if (heat.entrants.length >= heat.maxPlayers) {
      heat.status = 'ACTIVE';
    }

    const session = this.visionService
      ? await this.visionService.createSessionNonce({
          userId,
          entityType: 'heat',
          entityId: heat.id,
          challengeRule: heat.challengeRule,
          scoringMode: heat.scoringMode,
        })
      : null;

    await this.saveHeats();
    return { alreadyJoined: false, heat: this.serializeHeat(heat), session };
  }

  async createHeatSession(heatId: string, userId: string) {
    if (!this.visionService) {
      throw new BadRequestException('AI computer vision referee service is unavailable.');
    }
    const heats = await this.loadHeats();
    const heat = heats.find((h) => h.id === heatId);
    if (!heat) throw new NotFoundException('Showdown Heat not found.');
    if (heat.status === 'COMPLETED') {
      throw new BadRequestException('This Showdown Heat has already settled.');
    }
    const entrant = heat.entrants.find((e) => e.userId === userId);
    if (!entrant) {
      throw new ForbiddenException('Join this Showdown Heat first before generating your live code.');
    }
    return this.visionService.createSessionNonce({
      userId,
      entityType: 'heat',
      entityId: heat.id,
      challengeRule: heat.challengeRule,
      scoringMode: heat.scoringMode,
    });
  }

  async submitHeatRun(
    heatId: string,
    userId: string,
    body: {
      frames?: string[];
      videoBase64?: string;
      videoMimeType?: string;
      expectedNonce?: string;
    },
  ) {
    if (!this.visionService) {
      throw new BadRequestException('AI computer vision referee service is unavailable.');
    }
    const heats = await this.loadHeats();
    const heat = heats.find((h) => h.id === heatId);
    if (!heat) throw new NotFoundException('Showdown Heat not found.');
    if (heat.status === 'COMPLETED') {
      throw new BadRequestException('This Showdown Heat has already finished.');
    }

    const entrant = heat.entrants.find((e) => e.userId === userId);
    if (!entrant) {
      throw new ForbiddenException('Join this Showdown Heat before submitting a run.');
    }

    const storedNonce = await this.visionService.getSessionNonce('heat', heat.id, userId);
    const expectedNonce = body.expectedNonce || storedNonce?.nonce;

    const vision = await this.visionService.judgeMedia({
      userId,
      entityType: 'heat',
      entityId: heat.id,
      challengeRule: heat.challengeRule,
      scoringMode: heat.scoringMode,
      frames: body.frames,
      videoBase64: body.videoBase64,
      videoMimeType: body.videoMimeType,
      expectedNonce,
      requireNonce: Boolean(expectedNonce),
      isPaidContest: heat.entryFeeUsdc > 0,
    });

    let accepted = false;
    if (vision.verified && vision.metricValue !== null) {
      const shouldUpdate =
        entrant.bestScore === null ||
        this.isBetterScore(heat.scoringMode, vision.metricValue, entrant.bestScore);
      if (shouldUpdate) {
        entrant.bestScore = vision.metricValue;
        entrant.confidence = vision.confidence;
        entrant.verified = true;
        entrant.provider = vision.provider;
        entrant.rawSummary = vision.rawSummary;
        entrant.submittedAt = new Date().toISOString();
      }
      accepted = true;
    }

    // Settle immediately once all 5 seats are filled and every player has a verified run
    const allSubmitted =
      heat.entrants.length >= heat.maxPlayers &&
      heat.entrants.every((e) => e.verified && e.bestScore !== null);

    let settled = false;
    if (allSubmitted) {
      await this.finalizeHeat(heat);
      settled = true;
    }

    await this.saveHeats();
    const serialized = this.serializeHeat(heat);
    const mine = serialized.entrants.find((e) => e.userId === userId);
    return {
      vision,
      accepted,
      rank: mine?.placement ?? null,
      settled,
      heat: serialized,
    };
  }
}

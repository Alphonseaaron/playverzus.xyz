import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
  PayloadTooLargeException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { createServiceClient, TypedSupabaseClient } from '@playverzus/db';
import { OCRService } from '../ocr/ocr.service';
import { RedisService } from '../redis/redis.service';
import type {
  VisionEventStamp,
  VisionJudgeInput,
  VisionJudgeResult,
  VisionQuotaStatus,
  VisionScoringMode,
  VisionSessionNonce,
} from './vision.types';

const NONCE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const NONCE_TTL_SEC = 60 * 30; // 30 minutes per live attempt window
const PROOF_RETENTION_DAYS = 7;
const MAX_FRAMES = 8;
const MAX_TOTAL_PAYLOAD_CHARS = 20 * 1024 * 1024; // ~15MB decoded media cap
const DEFAULT_FREE_DAILY_LIMIT = 5;

@Injectable()
export class VisionService {
  private readonly logger = new Logger(VisionService.name);
  private readonly supabase: TypedSupabaseClient;
  private readonly memNonces = new Map<string, VisionSessionNonce>();
  private readonly memQuotas = new Map<string, number>();

  constructor(
    @Optional() private readonly ocrService?: OCRService,
    @Optional() private readonly redis?: RedisService,
  ) {
    const url = process.env.SUPABASE_URL || 'https://placeholder.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || 'placeholder-key';
    this.supabase = createServiceClient(url, key);
  }

  private get freeDailyLimit(): number {
    const raw = Number(process.env.VISION_FREE_DAILY_LIMIT ?? DEFAULT_FREE_DAILY_LIMIT);
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_FREE_DAILY_LIMIT;
  }

  private isGeminiConfigured(): boolean {
    return Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 10);
  }

  private todayBucket(): string {
    return new Date().toISOString().slice(0, 10);
  }

  private nonceKey(entityType: string, entityId: string, userId: string): string {
    return `vision:nonce:${entityType}:${entityId}:${userId}`;
  }

  private generateCode(): string {
    const bytes = randomBytes(4);
    let suffix = '';
    for (let i = 0; i < 4; i++) {
      suffix += NONCE_ALPHABET[bytes[i]! % NONCE_ALPHABET.length];
    }
    return `PVZ-${suffix}`;
  }

  /**
   * Issues a unique, time-limited per-attempt live verification code (`PVZ-XXXX`)
   * to prevent recycled YouTube videos, old gallery clips, or spliced replays.
   */
  async createSessionNonce(params: {
    userId: string;
    entityType: 'match' | 'heat' | 'standalone';
    entityId: string;
    challengeRule: string;
    scoringMode: VisionScoringMode;
  }): Promise<VisionSessionNonce> {
    const now = Date.now();
    const record: VisionSessionNonce = {
      nonce: this.generateCode(),
      entityType: params.entityType,
      entityId: params.entityId,
      userId: params.userId,
      challengeRule: params.challengeRule.trim() || 'Verified Skill Challenge',
      scoringMode: params.scoringMode,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + NONCE_TTL_SEC * 1000).toISOString(),
      used: false,
    };

    const key = this.nonceKey(params.entityType, params.entityId, params.userId);
    this.memNonces.set(key, record);
    try {
      await this.redis?.set(key, JSON.stringify(record), NONCE_TTL_SEC);
    } catch {}
    return record;
  }

  async getSessionNonce(
    entityType: 'match' | 'heat' | 'standalone',
    entityId: string,
    userId: string,
  ): Promise<VisionSessionNonce | null> {
    const key = this.nonceKey(entityType, entityId, userId);
    try {
      const cached = await this.redis?.get(key);
      if (cached) {
        const parsed = JSON.parse(cached) as VisionSessionNonce;
        if (parsed?.nonce && new Date(parsed.expiresAt).getTime() > Date.now()) {
          this.memNonces.set(key, parsed);
          return parsed;
        }
      }
    } catch {}
    const local = this.memNonces.get(key);
    if (local && new Date(local.expiresAt).getTime() > Date.now()) {
      return local;
    }
    return null;
  }

  async getQuotaStatus(userId: string): Promise<VisionQuotaStatus> {
    const key = `vision:quota:${userId}:${this.todayBucket()}`;
    let used = this.memQuotas.get(key) ?? 0;
    try {
      const raw = await this.redis?.get(key);
      if (raw !== null && raw !== undefined) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) used = Math.max(used, parsed);
      }
    } catch {}
    const limit = this.freeDailyLimit;
    return {
      userId,
      usedToday: used,
      freeDailyLimit: limit,
      remainingFreeToday: Math.max(0, limit - used),
      geminiConfigured: this.isGeminiConfigured(),
    };
  }

  private async incrementQuota(userId: string, isPaidContest: boolean): Promise<number> {
    const key = `vision:quota:${userId}:${this.todayBucket()}`;
    const current = (await this.getQuotaStatus(userId)).usedToday;
    const limit = isPaidContest ? 200 : this.freeDailyLimit;
    if (current >= limit) {
      throw new BadRequestException(
        isPaidContest
          ? 'Daily computer-vision verification limit reached. Please contact support if you need higher limits.'
          : `You have used all ${this.freeDailyLimit} free daily AI computer-vision checks. Paid USDC matches and Blitz Heats include priority verification.`,
      );
    }
    const next = current + 1;
    this.memQuotas.set(key, next);
    try {
      await this.redis?.set(key, String(next), 60 * 60 * 24);
    } catch {}
    return Math.max(0, this.freeDailyLimit - next);
  }

  /**
   * Judges a live game capture or submitted video/keyframe challenge using
   * Gemini Flash Multimodal Vision (when `GEMINI_API_KEY` is configured) with
   * a seamless multi-frame local OCR + continuity fallback.
   */
  async judgeMedia(input: VisionJudgeInput): Promise<VisionJudgeResult> {
    const frames = (input.frames ?? []).filter((f) => typeof f === 'string' && f.trim().length > 0);
    const hasVideo = Boolean(input.videoBase64 && input.videoBase64.trim().length > 0);

    if (frames.length === 0 && !hasVideo) {
      throw new BadRequestException(
        'Provide at least one captured frame or a short challenge video for computer-vision verification.',
      );
    }
    if (frames.length > MAX_FRAMES) {
      throw new BadRequestException(`Submit at most ${MAX_FRAMES} keyframes per verification check.`);
    }

    const totalSize =
      frames.reduce((acc, f) => acc + f.length, 0) + (input.videoBase64?.length ?? 0);
    if (totalSize > MAX_TOTAL_PAYLOAD_CHARS) {
      throw new PayloadTooLargeException(
        'Submitted media exceeds the 15MB verification limit. Compress to 720p or trim clip length.',
      );
    }

    const quotaRemaining = await this.incrementQuota(
      input.userId,
      Boolean(input.isPaidContest),
    );

    const entityType = input.entityType ?? 'standalone';
    const entityId = input.entityId ?? `solo_${Date.now()}`;
    const storedNonce = await this.getSessionNonce(entityType, entityId, input.userId);
    const expectedNonce = (input.expectedNonce || storedNonce?.nonce || '').trim().toUpperCase();

    const digestHash = createHash('sha256');
    for (const f of frames) digestHash.update(f.slice(0, 4096));
    if (input.videoBase64) digestHash.update(input.videoBase64.slice(0, 8192));
    const mediaDigest = digestHash.digest('hex');

    const expiresAt = new Date(
      Date.now() + PROOF_RETENTION_DAYS * 24 * 60 * 60 * 1000,
    ).toISOString();

    let result: VisionJudgeResult | null = null;
    if (this.isGeminiConfigured()) {
      try {
        result = await this.judgeWithGemini({
          ...input,
          frames,
          expectedNonce,
          mediaDigest,
          expiresAt,
          quotaRemaining,
        });
      } catch (err) {
        this.logger.warn(
          `Gemini Vision unavailable, falling back to multi-frame local OCR: ${(err as Error).message}`,
        );
      }
    }

    if (!result) {
      result = await this.judgeWithLocalFallback({
        ...input,
        frames,
        expectedNonce,
        mediaDigest,
        expiresAt,
        quotaRemaining,
      });
    }

    // Mark nonce consumed when detected cleanly
    if (storedNonce && result.nonceDetected) {
      storedNonce.used = true;
      const key = this.nonceKey(entityType, entityId, input.userId);
      this.memNonces.set(key, storedNonce);
      try {
        await this.redis?.set(key, JSON.stringify(storedNonce), NONCE_TTL_SEC);
      } catch {}
    }

    // Persist minimal-retention proof summary (never storing raw media in Postgres)
    try {
      await this.supabase.from('audit_log').insert({
        actor_id: input.userId,
        action: 'VISION_CHALLENGE_PROOF',
        entity_type: entityType,
        entity_id: entityId,
        metadata: {
          provider: result.provider,
          scoringMode: input.scoringMode,
          challengeRule: input.challengeRule,
          metricValue: result.metricValue,
          secondaryValue: result.secondaryValue ?? null,
          unit: result.unit,
          rawSummary: result.rawSummary,
          confidence: result.confidence,
          nonceDetected: result.nonceDetected,
          continuityPassed: result.continuityPassed,
          flags: result.flags,
          mediaDigest: result.mediaDigest,
          expiresAt: result.expiresAt,
        },
      });
    } catch {}

    return result;
  }

  private async judgeWithGemini(
    params: VisionJudgeInput & {
      frames: string[];
      expectedNonce: string;
      mediaDigest: string;
      expiresAt: string;
      quotaRemaining: number;
    },
  ): Promise<VisionJudgeResult> {
    const apiKey = process.env.GEMINI_API_KEY!.trim();
    const model = (process.env.VISION_GEMINI_MODEL || 'gemini-2.5-flash').trim();
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const parts: Array<Record<string, unknown>> = [
      {
        text: [
          'You are the Playverzus AI Computer Vision Referee judging a skill challenge.',
          `Challenge Rule: ${params.challengeRule}`,
          `Scoring Mode: ${params.scoringMode}`,
          params.expectedNonce
            ? `Expected Live Session Verification Code (must appear visibly or audibly if required): ${params.expectedNonce}`
            : 'No specific session code required.',
          'Carefully inspect all frames/video for:',
          '1) Exact primary numeric metric (score, valid rep count, seconds for LOW_TIME, placement rank, or 1=WIN / 0=LOSS for BINARY).',
          '2) Optional secondaryValue (opponent score for A vs B scoreboards).',
          '3) Continuity & Anti-Cheat: flag jump cuts, frozen video loops, spliced overlays, sped-up footage, or AI-generated video.',
          '4) Whether the expected session code appears clearly.',
          'Respond strictly as JSON with keys:',
          '{ "metricValue": number|null, "secondaryValue": number|null, "unit": string, "rawSummary": string, "confidence": number (0..1), "nonceDetected": boolean, "continuityPassed": boolean, "events": [{"timestampSec": number, "label": string, "value": number}], "flags": string[] }',
        ].join('\n'),
      },
    ];

    if (params.videoBase64) {
      const clean = params.videoBase64.replace(/^data:[^;]+;base64,/, '');
      parts.push({
        inline_data: {
          mime_type: params.videoMimeType || 'video/mp4',
          data: clean,
        },
      });
    } else {
      for (const frame of params.frames) {
        const mimeMatch = /^data:(image\/[a-zA-Z0-9+.-]+);base64,/.exec(frame);
        const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
        const clean = frame.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
        parts.push({
          inline_data: {
            mime_type: mime,
            data: clean,
          },
        });
      }
    }

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (!res.ok) {
      throw new Error(`Gemini API HTTP ${res.status}`);
    }

    const payload = (await res.json()) as any;
    const rawText = payload?.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
    const parsed = JSON.parse(rawText) as Record<string, any>;

    const confidence = Math.max(0, Math.min(1, Number(parsed.confidence ?? 0.5)));
    const continuityPassed = parsed.continuityPassed !== false;
    const nonceDetected = params.expectedNonce ? parsed.nonceDetected === true : true;
    const flags: string[] = Array.isArray(parsed.flags)
      ? parsed.flags.map((f: unknown) => String(f))
      : [];
    if (params.requireNonce && params.expectedNonce && !nonceDetected) {
      flags.push(`Live session code ${params.expectedNonce} was not detected in capture.`);
    }
    if (!continuityPassed) {
      flags.push('Video continuity check flagged potential edit, splice, or loop.');
    }

    const metricValue =
      typeof parsed.metricValue === 'number' && Number.isFinite(parsed.metricValue)
        ? parsed.metricValue
        : null;
    const secondaryValue =
      typeof parsed.secondaryValue === 'number' && Number.isFinite(parsed.secondaryValue)
        ? parsed.secondaryValue
        : null;

    const events: VisionEventStamp[] = Array.isArray(parsed.events)
      ? parsed.events
          .filter((e: any) => e && typeof e.label === 'string')
          .map((e: any) => ({
            timestampSec: Number(e.timestampSec ?? 0),
            label: String(e.label),
            ...(typeof e.value === 'number' ? { value: e.value } : {}),
          }))
      : [];

    const verified =
      metricValue !== null &&
      confidence >= 0.78 &&
      continuityPassed &&
      (!params.requireNonce || nonceDetected) &&
      flags.length === 0;

    return {
      verified,
      provider: 'GEMINI_VISION',
      metricValue,
      secondaryValue,
      unit: String(parsed.unit || this.defaultUnitFor(params.scoringMode)),
      rawSummary: String(parsed.rawSummary || `${metricValue ?? 'Unverified'}`),
      confidence,
      nonceDetected,
      continuityPassed,
      events,
      flags,
      mediaDigest: params.mediaDigest,
      expiresAt: params.expiresAt,
      quotaRemainingToday: params.quotaRemaining,
    };
  }

  private async judgeWithLocalFallback(
    params: VisionJudgeInput & {
      frames: string[];
      expectedNonce: string;
      mediaDigest: string;
      expiresAt: string;
      quotaRemaining: number;
    },
  ): Promise<VisionJudgeResult> {
    const flags: string[] = [];
    const ocrTexts: string[] = [];
    const frameHashes = new Set<string>();
    const events: VisionEventStamp[] = [];
    let bestConfidence = 0.0;

    if (this.ocrService && params.frames.length > 0) {
      for (let i = 0; i < params.frames.length; i++) {
        try {
          const ocr = await this.ocrService.verifyServerOCR(params.frames[i]!, params.roi);
          frameHashes.add(ocr.imageHash);
          if (ocr.text?.trim()) {
            ocrTexts.push(ocr.text.trim());
            bestConfidence = Math.max(bestConfidence, Number(ocr.confidence ?? 0.6));
            events.push({
              timestampSec: i * 5,
              label: `Keyframe ${i + 1}: ${ocr.text.trim().slice(0, 60)}`,
            });
          }
        } catch {
          // Ignore malformed individual frame if other frames succeed
        }
      }
    }

    const continuityPassed = params.frames.length <= 2 || frameHashes.size > 1;
    if (!continuityPassed) {
      flags.push('Identical repeated frames detected — possible frozen-frame replay.');
    }

    const combinedText = ocrTexts.join(' | ');
    const nonceDetected = params.expectedNonce
      ? combinedText.toUpperCase().includes(params.expectedNonce)
      : true;

    if (params.requireNonce && params.expectedNonce && !nonceDetected) {
      flags.push(
        `Live session code ${params.expectedNonce} not detected in frame text. Include code clearly at start of attempt.`,
      );
    }

    const extracted = this.parseMetricFromText(combinedText, params.scoringMode);
    if (extracted.metricValue === null && params.videoBase64 && params.frames.length === 0) {
      flags.push(
        'Full video action analysis requires GEMINI_API_KEY on server or submitting extracted scoreboard keyframes.',
      );
    }

    const confidence =
      extracted.metricValue !== null ? Math.max(0.72, Math.min(0.95, bestConfidence || 0.8)) : 0.35;

    const verified =
      extracted.metricValue !== null &&
      confidence >= 0.72 &&
      continuityPassed &&
      (!params.requireNonce || nonceDetected) &&
      flags.length === 0;

    return {
      verified,
      provider: 'LOCAL_OCR_FALLBACK',
      metricValue: extracted.metricValue,
      secondaryValue: extracted.secondaryValue,
      unit: this.defaultUnitFor(params.scoringMode),
      rawSummary:
        extracted.summary ||
        (combinedText ? combinedText.slice(0, 120) : 'No measurable score detected in frames'),
      confidence,
      nonceDetected,
      continuityPassed,
      events,
      flags,
      mediaDigest: params.mediaDigest,
      expiresAt: params.expiresAt,
      quotaRemainingToday: params.quotaRemaining,
    };
  }

  private defaultUnitFor(mode: VisionScoringMode): string {
    switch (mode) {
      case 'REP_COUNT':
        return 'reps';
      case 'LOW_TIME':
        return 'sec';
      case 'PLACEMENT':
        return 'rank';
      case 'BINARY':
        return 'result';
      case 'SCOREBOARD':
        return 'goals/pts';
      default:
        return 'pts';
    }
  }

  parseMetricFromText(
    raw: string,
    mode: VisionScoringMode,
  ): { metricValue: number | null; secondaryValue?: number | null; summary: string } {
    // Strip live session verification tokens (e.g. PVZ-97AB) so digits inside the nonce never skew scores
    const text = (raw || '').replace(/\bPVZ-[A-Z0-9]{4,8}\b/gi, ' ').trim();
    if (!text) return { metricValue: null, summary: '' };

    if (mode === 'SCOREBOARD') {
      const match = text.match(/(\d{1,3})\s*[-:]\s*(\d{1,3})/);
      if (match) {
        const a = Number(match[1]);
        const b = Number(match[2]);
        return { metricValue: a, secondaryValue: b, summary: `${a} - ${b}` };
      }
    }

    if (mode === 'LOW_TIME') {
      const mmss = text.match(/(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?/);
      if (mmss) {
        const mins = Number(mmss[1]);
        const secs = Number(mmss[2]);
        const ms = mmss[3] ? Number(`0.${mmss[3]}`) : 0;
        const total = Math.round((mins * 60 + secs + ms) * 1000) / 1000;
        return { metricValue: total, summary: `${mmss[0]} (${total}s)` };
      }
    }

    if (mode === 'PLACEMENT') {
      const rank = text.match(/#\s*(\d{1,3})|rank\s*(\d{1,3})/i);
      if (rank) {
        const v = Number(rank[1] ?? rank[2]);
        return { metricValue: v, summary: `Rank #${v}` };
      }
    }

    if (mode === 'BINARY') {
      if (/\b(victory|winner|win|checkmate|passed|success)\b/i.test(text)) {
        return { metricValue: 1, summary: 'VICTORY' };
      }
      if (/\b(defeat|loss|lost|failed)\b/i.test(text)) {
        return { metricValue: 0, summary: 'DEFEAT' };
      }
    }

    const nums = text.match(/\d[\d,]*(?:\.\d+)?/g);
    if (nums && nums.length > 0) {
      const parsedNums = nums
        .map((n) => Number(n.replace(/,/g, '')))
        .filter((n) => Number.isFinite(n));
      if (parsedNums.length > 0) {
        const best = Math.max(...parsedNums);
        return {
          metricValue: best,
          summary: `${best} ${this.defaultUnitFor(mode)}`,
        };
      }
    }

    return { metricValue: null, summary: '' };
  }
}

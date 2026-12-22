import type { ROI } from '@playverzus/core';

export type VisionScoringMode =
  | 'SCOREBOARD'
  | 'HIGH_SCORE'
  | 'REP_COUNT'
  | 'LOW_TIME'
  | 'PLACEMENT'
  | 'BINARY';

export interface VisionSessionNonce {
  nonce: string;
  entityType: 'match' | 'heat' | 'standalone';
  entityId: string;
  userId: string;
  challengeRule: string;
  scoringMode: VisionScoringMode;
  createdAt: string;
  expiresAt: string;
  used: boolean;
}

export interface VisionEventStamp {
  timestampSec: number;
  label: string;
  value?: number;
}

export interface VisionJudgeInput {
  userId: string;
  entityType?: 'match' | 'heat' | 'standalone';
  entityId?: string;
  challengeRule: string;
  scoringMode: VisionScoringMode;
  frames?: string[];
  videoBase64?: string;
  videoMimeType?: string;
  expectedNonce?: string;
  requireNonce?: boolean;
  isPaidContest?: boolean;
  roi?: ROI;
}

export interface VisionJudgeResult {
  verified: boolean;
  provider: 'GEMINI_VISION' | 'LOCAL_OCR_FALLBACK';
  metricValue: number | null;
  secondaryValue?: number | null;
  unit: string;
  rawSummary: string;
  confidence: number;
  nonceDetected: boolean;
  continuityPassed: boolean;
  events: VisionEventStamp[];
  flags: string[];
  mediaDigest: string;
  expiresAt: string;
  quotaRemainingToday?: number;
}

export interface VisionQuotaStatus {
  userId: string;
  usedToday: number;
  freeDailyLimit: number;
  remainingFreeToday: number;
  geminiConfigured: boolean;
}

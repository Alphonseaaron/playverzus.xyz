import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import type { ROI } from '@playverzus/core';
import { SupabaseAuthGuard } from '../common/guards/supabase-auth.guard';
import { CurrentUser, type AuthUser } from '../common/decorators/current-user.decorator';
import { VisionService } from './vision.service';
import type { VisionScoringMode } from './vision.types';

@Controller('vision')
@UseGuards(SupabaseAuthGuard)
export class VisionController {
  constructor(private readonly visionService: VisionService) {}

  @Get('quota')
  async getQuota(@CurrentUser() user: AuthUser) {
    return this.visionService.getQuotaStatus(user.id);
  }

  @Post('session')
  async createSession(
    @CurrentUser() user: AuthUser,
    @Body()
    body: {
      entityType?: 'match' | 'heat' | 'standalone';
      entityId?: string;
      challengeRule?: string;
      scoringMode?: VisionScoringMode;
    },
  ) {
    return this.visionService.createSessionNonce({
      userId: user.id,
      entityType: body.entityType ?? 'standalone',
      entityId: body.entityId ?? `solo_${Date.now()}`,
      challengeRule: body.challengeRule || 'Verified Skill Challenge',
      scoringMode: body.scoringMode ?? 'HIGH_SCORE',
    });
  }

  @Post('judge')
  async judge(
    @CurrentUser() user: AuthUser,
    @Body()
    body: {
      entityType?: 'match' | 'heat' | 'standalone';
      entityId?: string;
      challengeRule?: string;
      scoringMode?: VisionScoringMode;
      frames?: string[];
      videoBase64?: string;
      videoMimeType?: string;
      expectedNonce?: string;
      requireNonce?: boolean;
      isPaidContest?: boolean;
      roi?: ROI;
    },
  ) {
    return this.visionService.judgeMedia({
      userId: user.id,
      entityType: body.entityType ?? 'standalone',
      entityId: body.entityId,
      challengeRule: body.challengeRule || 'Verified Skill Challenge',
      scoringMode: body.scoringMode ?? 'HIGH_SCORE',
      frames: body.frames,
      videoBase64: body.videoBase64,
      videoMimeType: body.videoMimeType,
      expectedNonce: body.expectedNonce,
      requireNonce: Boolean(body.requireNonce),
      isPaidContest: Boolean(body.isPaidContest),
      roi: body.roi,
    });
  }
}

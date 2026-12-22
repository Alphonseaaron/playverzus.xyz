import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
  BadRequestException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { MatchService } from './match.service';
import { SecurityService } from '../security/security.service';
import { SupabaseAuthGuard } from '../common/guards/supabase-auth.guard';
import { CurrentUser, type AuthUser } from '../common/decorators/current-user.decorator';
import type { MatchFormat, ScoreFrame } from '@playverzus/core';
import type { VisionScoringMode } from '../vision/vision.types';

@Controller('matches')
@UseGuards(SupabaseAuthGuard)
export class MatchController {
  constructor(
    private readonly matchService: MatchService,
    @Optional() private readonly securityService?: SecurityService,
  ) {}

  @Get('mine')
  async getMine(@CurrentUser() user: AuthUser) {
    return this.matchService.getMyMatches(user.id);
  }

  @Get('open')
  async getOpen(@Query('profileId') profileId?: string) {
    return this.matchService.getOpenMatches(profileId);
  }

  @Post()
  async create(
    @CurrentUser() user: AuthUser,
    @Body()
    body: {
      profileId: string;
      opponentId?: string;
      format?: MatchFormat;
      entryFee?: number;
      isCash?: boolean;
      mode?: string;
      squadSize?: string;
      isRanked?: boolean;
      challengeRule?: string;
      verificationMode?: 'GAME_HUD' | 'VIDEO_CHALLENGE' | 'BOARD_ENGINE';
      scoringMode?: VisionScoringMode;
    },
  ) {
    return this.matchService.createMatch(
      user.id,
      body.profileId,
      body.opponentId ?? null,
      body.format,
      body.entryFee,
      body.isCash,
      body.mode,
      body.squadSize,
      {
        isRanked: body.isRanked,
        challengeRule: body.challengeRule,
        verificationMode: body.verificationMode,
        scoringMode: body.scoringMode,
      },
    );
  }

  @Get(':id')
  async getOne(@Param('id') id: string) {
    return this.matchService.getMatch(id);
  }

  @Post(':id/accept')
  async accept(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const match = await this.matchService.getMatch(id);
    if (match.playerA === user.id) {
      throw new BadRequestException('You cannot accept your own duel');
    }
    return this.matchService.acceptMatch(id, user.id);
  }

  @Post(':id/start')
  async start(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const match = await this.matchService.getMatch(id);
    if (match.playerA !== user.id && match.playerB !== user.id && user.role !== 'ADMIN' && user.role !== 'SUPER_ADMIN') {
      throw new ForbiddenException('Only match participants or administrators can start this match');
    }
    return this.matchService.startMatch(id);
  }

  @Post(':id/ready')
  async setReady(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body() body: { ready?: boolean },
  ) {
    return this.matchService.setPlayerReady(id, user.id, body.ready ?? true);
  }

  @Post(':id/score')
  async score(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body()
    body: {
      rawText: string;
      confidence: number;
      isFinal?: boolean;
      imageHash?: string;
      source?: ScoreFrame['source'];
      gamertag?: string;
    },
  ) {
    if (!body || typeof body.rawText !== 'string' || body.rawText.trim() === '') {
      throw new BadRequestException('Enter or capture your final match score before submitting.');
    }
    if (body.rawText.length > 2000) {
      this.securityService?.logEvent({
        severity: 'MEDIUM',
        category: 'OCR_TAMPER',
        actorId: user.id,
        matchId: id,
        description: `Blocked oversized OCR rawText payload (${body.rawText.length} chars)`,
      });
      throw new BadRequestException('That match score note is too long. Enter only the final scoreline and winner.');
    }

    const match = await this.matchService.getMatch(id);
    if (match.playerA !== user.id && match.playerB !== user.id) {
      this.securityService?.logEvent({
        severity: 'HIGH',
        category: 'ANTI_CHEAT',
        actorId: user.id,
        matchId: id,
        description: `Unauthorized score submission: non-participant user attempted to submit score for match #${id}`,
      });
      throw new ForbiddenException('Only players competing in this match can submit score proofs.');
    }
    if (['CANCELLED', 'VOIDED'].includes(match.status)) {
      throw new BadRequestException('This match is closed and can no longer accept score updates.');
    }

    const clampedConfidence = typeof body.confidence === 'number'
      ? Math.max(0, Math.min(1.0, body.confidence))
      : 0.5;

    return this.matchService.submitScore(
      id,
      user.id,
      body.rawText.trim(),
      clampedConfidence,
      Boolean(body.isFinal),
      body.imageHash,
      body.source,
      body.gamertag,
    );
  }

  @Post(':id/gsi')
  async handleCs2Gsi(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body() payload: any,
  ) {
    if (!payload || typeof payload !== 'object') {
      throw new BadRequestException('Live game updates could not be read. Re-check your match integration setup and try again.');
    }

    const match = await this.matchService.getMatch(id);
    const isParticipant = match.playerA === user.id || match.playerB === user.id;
    const isValidMatchToken = payload.auth?.token && (payload.auth.token === match.room_code || payload.auth.token === match.id);

    if (!isParticipant && !isValidMatchToken) {
      this.securityService?.logEvent({
        severity: 'HIGH',
        category: 'GSI_AUTH',
        actorId: user.id,
        matchId: id,
        description: `Rejected unauthorized CS2 GSI telemetry submission: invalid token and non-participant`,
        metadata: { tokenProvided: Boolean(payload.auth?.token) },
      });
      throw new ForbiddenException('Only players competing in this match can send live updates for it.');
    }

    if (['SETTLED', 'CANCELLED', 'VOIDED'].includes(match.status)) {
      throw new BadRequestException('This match is finished and is no longer recording live updates.');
    }

    return this.matchService.handleCs2Gsi(id, user.id, payload);
  }

  @Post(':id/sync-official')
  async syncOfficial(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const match = await this.matchService.getMatch(id);
    if (
      match.playerA !== user.id &&
      match.playerB !== user.id &&
      user.role !== 'ADMIN' &&
      user.role !== 'SUPER_ADMIN'
    ) {
      throw new ForbiddenException('Only match participants or administrators can sync official stats');
    }
    return this.matchService.syncOfficialMatch(id);
  }

  @Post(':id/frame-ocr')
  async frameOcr(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body() body: { image: string; isFinal?: boolean },
  ) {
    return this.matchService.submitFrameOcr(id, user.id, body);
  }

  @Post(':id/vision-session')
  async createVisionSession(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body() body?: { challengeRule?: string; scoringMode?: VisionScoringMode },
  ) {
    return this.matchService.createVisionSession(id, user.id, body);
  }

  @Post(':id/vision-submit')
  async submitVisionProof(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body()
    body: {
      frames?: string[];
      videoBase64?: string;
      videoMimeType?: string;
      expectedNonce?: string;
      challengeRule?: string;
      scoringMode?: VisionScoringMode;
      isFinal?: boolean;
    },
  ) {
    return this.matchService.submitVisionProof(id, user.id, body);
  }

  @Post(':id/settle')
  async settle(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const match = await this.matchService.getMatch(id);
    if (match.playerA !== user.id && match.playerB !== user.id && user.role !== 'ADMIN' && user.role !== 'SUPER_ADMIN') {
      throw new ForbiddenException('Only match participants or administrators can trigger settlement');
    }
    return this.matchService.settleMatch(id);
  }

  @Post(':id/dispute')
  async dispute(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body() body: { reason: string },
  ) {
    const match = await this.matchService.getMatch(id);
    if (match.playerA !== user.id && match.playerB !== user.id) {
      throw new ForbiddenException('Only match participants can raise a dispute for this match');
    }
    return this.matchService.disputeMatch(id, user.id, body.reason);
  }

  @Post(':id/cancel')
  async cancel(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.matchService.cancelMatch(id, user.id);
  }

  @Post('room/:code/join')
  async joinByRoom(@Param('code') code: string, @CurrentUser() user: AuthUser) {
    return this.matchService.joinByRoomCode(code, user.id);
  }
}

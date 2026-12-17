import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { SupabaseAuthGuard } from '../common/guards/supabase-auth.guard';
import { CurrentUser, type AuthUser } from '../common/decorators/current-user.decorator';
import { BoardGamesService } from './board-games.service';

@Controller('board-games')
@UseGuards(SupabaseAuthGuard)
export class BoardGamesController {
  constructor(private readonly boardGamesService: BoardGamesService) {}

  @Get(':matchId')
  async getState(
    @Param('matchId') matchId: string,
    @Query('variant') variant?: string,
    @Query('timeControlSec') timeControlSec?: string,
    @Query('incrementSec') incrementSec?: string,
  ) {
    return this.boardGamesService.getState(matchId, {
      variant,
      timeControlSec: timeControlSec ? Number(timeControlSec) : undefined,
      incrementSec: incrementSec ? Number(incrementSec) : undefined,
    });
  }

  @Post(':matchId/move')
  async makeMove(
    @Param('matchId') matchId: string,
    @CurrentUser() user: AuthUser,
    @Body() body: { from: string; to: string; promotion?: string },
  ) {
    return this.boardGamesService.makeMove(matchId, user.id, body);
  }

  @Post(':matchId/resign')
  async resign(@Param('matchId') matchId: string, @CurrentUser() user: AuthUser) {
    return this.boardGamesService.resign(matchId, user.id);
  }

  @Post(':matchId/draw')
  async draw(
    @Param('matchId') matchId: string,
    @CurrentUser() user: AuthUser,
    @Body() body: { action?: 'offer' | 'accept' | 'decline' },
  ) {
    return this.boardGamesService.offerOrRespondDraw(
      matchId,
      user.id,
      body?.action || 'offer',
    );
  }

  @Post(':matchId/claim-timeout')
  async claimTimeout(@Param('matchId') matchId: string) {
    return this.boardGamesService.claimTimeout(matchId);
  }
}

import { Body, Controller, Get, Param, Post, UseGuards, ForbiddenException, Optional } from '@nestjs/common';
import { TournamentService } from './tournament.service';
import { ShowdownHeatsService } from './showdown-heats.service';
import { SupabaseAuthGuard } from '../common/guards/supabase-auth.guard';
import { CurrentUser, type AuthUser } from '../common/decorators/current-user.decorator';
import type { TournamentFormat } from '@playverzus/core';

@Controller('tournaments')
export class TournamentController {
  constructor(
    private readonly tournamentService: TournamentService,
    @Optional() private readonly showdownHeats?: ShowdownHeatsService,
  ) {}

  @Get()
  async list() {
    return this.tournamentService.listTournaments();
  }

  @UseGuards(SupabaseAuthGuard)
  @Post()
  async create(
    @CurrentUser() user: AuthUser,
    @Body()
    body: {
      name: string;
      profileId: string;
      format: TournamentFormat;
      size: number;
      entryFee?: number;
      prizePool?: number;
      startsAt?: string;
    },
  ) {
    return this.tournamentService.createTournament(user.id, body);
  }

  @Get('blitz-pools')
  async listBlitzPools() {
    return this.tournamentService.listBlitzPools();
  }

  @Get('heats')
  async listShowdownHeats() {
    return this.showdownHeats ? this.showdownHeats.listHeats() : [];
  }

  @UseGuards(SupabaseAuthGuard)
  @Post('heats/:id/join')
  async joinShowdownHeat(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.showdownHeats!.joinHeat(id, user.id);
  }

  @UseGuards(SupabaseAuthGuard)
  @Post('heats/:id/session')
  async createHeatSession(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.showdownHeats!.createHeatSession(id, user.id);
  }

  @UseGuards(SupabaseAuthGuard)
  @Post('heats/:id/submit')
  async submitHeatRun(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Body()
    body: {
      frames?: string[];
      videoBase64?: string;
      videoMimeType?: string;
      expectedNonce?: string;
    },
  ) {
    return this.showdownHeats!.submitHeatRun(id, user.id, body);
  }

  @Post('auto-seed')
  async autoSeed() {
    return this.tournamentService.ensureAutomatedTournaments();
  }

  @Get(':id')
  async getOne(@Param('id') id: string) {
    return this.tournamentService.getTournament(id);
  }

  @UseGuards(SupabaseAuthGuard)
  @Post(':id/join')
  async join(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.tournamentService.joinTournament(id, user.id);
  }

  @UseGuards(SupabaseAuthGuard)
  @Post(':id/checkin')
  async checkin(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.tournamentService.checkinTournament(id, user.id);
  }

  @UseGuards(SupabaseAuthGuard)
  @Post(':id/start')
  async start(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const tournament = await this.tournamentService.getTournament(id);
    const organizerId = (tournament as any).created_by || (tournament as any).creator_id;
    if (organizerId !== user.id && user.role !== 'ADMIN' && user.role !== 'SUPER_ADMIN') {
      throw new ForbiddenException('Only the tournament organizer or an administrator can launch this tournament');
    }
    return this.tournamentService.startTournament(id);
  }

  @Get(':id/bracket')
  async getBracket(@Param('id') id: string) {
    return this.tournamentService.getBracket(id);
  }
}

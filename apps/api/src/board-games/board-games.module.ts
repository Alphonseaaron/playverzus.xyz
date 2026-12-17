import { Module } from '@nestjs/common';
import { MatchModule } from '../match/match.module';
import { BoardGamesController } from './board-games.controller';
import { BoardGamesService } from './board-games.service';

@Module({
  imports: [MatchModule],
  controllers: [BoardGamesController],
  providers: [BoardGamesService],
  exports: [BoardGamesService],
})
export class BoardGamesModule {}

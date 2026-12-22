import { Module } from '@nestjs/common';
import { TournamentController } from './tournament.controller';
import { TournamentService } from './tournament.service';
import { ShowdownHeatsService } from './showdown-heats.service';
import { WalletModule } from '../wallet/wallet.module';

@Module({
  imports: [WalletModule],
  controllers: [TournamentController],
  providers: [TournamentService, ShowdownHeatsService],
  exports: [TournamentService, ShowdownHeatsService],
})
export class TournamentModule {}

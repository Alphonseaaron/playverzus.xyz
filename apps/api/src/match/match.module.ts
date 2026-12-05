import { Module } from '@nestjs/common';
import { MatchController } from './match.controller';
import { MatchService } from './match.service';
import { OfficialGameApiService } from './official-game-api.service';
import { WalletModule } from '../wallet/wallet.module';
import { OCRModule } from '../ocr/ocr.module';

@Module({
  imports: [WalletModule, OCRModule],
  controllers: [MatchController],
  providers: [MatchService, OfficialGameApiService],
  exports: [MatchService, OfficialGameApiService],
})
export class MatchModule {}

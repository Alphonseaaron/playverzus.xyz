import { Module } from '@nestjs/common';
import { WorkersService } from './workers.service';
import { PushModule } from '../push/push.module';
import { MatchModule } from '../match/match.module';

@Module({
  imports: [PushModule, MatchModule],
  providers: [WorkersService],
  exports: [WorkersService],
})
export class WorkersModule {}

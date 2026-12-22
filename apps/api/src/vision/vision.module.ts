import { Global, Module } from '@nestjs/common';
import { OCRModule } from '../ocr/ocr.module';
import { VisionController } from './vision.controller';
import { VisionService } from './vision.service';

@Global()
@Module({
  imports: [OCRModule],
  controllers: [VisionController],
  providers: [VisionService],
  exports: [VisionService],
})
export class VisionModule {}

import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import type { ROI } from '@playverzus/core';
import { OCRService } from './ocr.service';
import { SupabaseAuthGuard } from '../common/guards/supabase-auth.guard';

@Controller('ocr')
export class OCRController {
  constructor(private readonly ocrService: OCRService) {}

  @UseGuards(SupabaseAuthGuard)
  @Post('verify')
  async verify(@Body() body: { image: string; roi?: ROI }) {
    return this.ocrService.verifyServerOCR(body.image, body.roi);
  }
}

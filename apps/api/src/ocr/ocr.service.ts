import {
  Injectable,
  BadRequestException,
  PayloadTooLargeException,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import {
  OCRClient,
  OCRServer,
  ImagePreprocessor,
  hashFrame,
  type ROI,
} from '@playverzus/core';

@Injectable()
export class OCRService implements OnModuleDestroy {
  private readonly logger = new Logger(OCRService.name);
  private readonly ocrServer: OCRServer;
  private readonly ocrClient: OCRClient;

  constructor() {
    this.ocrServer = new OCRServer();
    this.ocrClient = new OCRClient();
  }

  async onModuleDestroy() {
    try {
      await this.ocrClient.terminate();
    } catch {}
  }

  async verifyServerOCR(
    base64Image: string,
    roi?: ROI,
  ): Promise<{ text: string; confidence: number; imageHash: string }> {
    if (!base64Image || typeof base64Image !== 'string') {
      throw new BadRequestException('A valid base64 image string is required');
    }

    // 15MB base64 string corresponds to ~11MB decoded file
    if (base64Image.length > 15 * 1024 * 1024) {
      throw new PayloadTooLargeException('Image upload exceeds 10MB maximum size threshold');
    }

    const cleanBase64 = base64Image.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
    const buffer = Buffer.from(cleanBase64, 'base64');
    if (buffer.length === 0) {
      throw new BadRequestException('Invalid base64 image payload');
    }

    const imageHash = hashFrame(buffer);
    let targetBuffer: Buffer = Buffer.from(buffer);
    if (roi && roi.w > 0 && roi.h > 0) {
      try {
        targetBuffer = Buffer.from(await new ImagePreprocessor(roi).process(buffer));
      } catch (err) {
        this.logger.warn(`ROI crop fallback to raw image: ${(err as Error).message}`);
      }
    }

    if (process.env.OPTIIC_API_KEY) {
      try {
        const optiicRes = await this.ocrServer.recognize(targetBuffer);
        if (optiicRes.text?.trim()) {
          return { ...optiicRes, imageHash };
        }
      } catch (err) {
        this.logger.warn(`Optiic fallback to local Tesseract: ${(err as Error).message}`);
      }
    }

    const localRes = await this.ocrClient.recognize(targetBuffer);
    return { ...localRes, imageHash };
  }
}

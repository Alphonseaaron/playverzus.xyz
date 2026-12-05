import { Controller, Get } from '@nestjs/common';

@Controller('health')
export class HealthController {
  @Get()
  check() {
    return {
      status: 'ok',
      service: 'playverzus-api',
      latestAppVersion: process.env.LATEST_APP_VERSION || '2.0.7',
      latestBuildNumber: Number(process.env.LATEST_BUILD_NUMBER || 8),
      minSupportedVersion: process.env.MIN_APP_VERSION || '2.0.0',
      releaseNotes:
        process.env.APP_RELEASE_NOTES ||
        'Zero-cost automatic match verification via Official Game APIs (Chess.com, OpenDota), live screen OCR (Android MediaProjection & Web capture), and Twitch/YouTube HLS ingestion.',
      downloadPath: '/download',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
    };
  }
}

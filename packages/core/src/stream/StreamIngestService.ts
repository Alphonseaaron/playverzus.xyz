import { namedLogger } from '../logger';
import { ImagePreprocessor } from '../ocr/ImagePreprocessor';
import { OCRClient } from '../ocr/OCRClient';
import { hashFrame } from '../ocr/FrameHasher';
import type { MatchService } from '../matching/MatchService';
import type { GameProfile } from '../types';

import { TwitchClient } from './TwitchClient';
import { YouTubeClient } from './YouTubeClient';
import { FrameGrabber } from './FrameGrabber';

const log = namedLogger('StreamIngestService');

export interface StreamIngestConfig {
  matchService: MatchService;
  twitchClient?: TwitchClient;
  youtubeClient?: YouTubeClient;
  frameGrabber?: FrameGrabber;
  onMatchSettled?: (matchId: string) => Promise<void>;
}

export interface LinkedStream {
  matchId: string;
  userId: string;
  platform: 'TWITCH' | 'YOUTUBE';
  channelIdentifier: string;
}

const MAX_STREAM_LIFETIME_MS = 60 * 60 * 1000;
const STREAM_POLL_INTERVAL_MS = 5000;

export class StreamIngestService {
  private readonly matchService: MatchService;
  private readonly twitch: TwitchClient;
  private readonly youtube: YouTubeClient;
  private readonly grabber: FrameGrabber;
  private readonly ocrClient: OCRClient;
  private readonly onMatchSettled?: (matchId: string) => Promise<void>;
  private readonly activePollers = new Map<string, NodeJS.Timeout>();
  private readonly inFlightKeys = new Set<string>();
  private readonly lastHashes = new Map<string, string>();

  constructor(config: StreamIngestConfig) {
    this.matchService = config.matchService;
    this.twitch = config.twitchClient ?? new TwitchClient();
    this.youtube = config.youtubeClient ?? new YouTubeClient();
    this.grabber = config.frameGrabber ?? new FrameGrabber();
    this.ocrClient = new OCRClient();
    this.onMatchSettled = config.onMatchSettled;
  }

  /**
   * Start polling frames from a linked Twitch/YouTube stream and submit scores.
   */
  async startIngest(stream: LinkedStream, profile: GameProfile): Promise<void> {
    const key = `${stream.matchId}:${stream.userId}`;
    if (this.activePollers.has(key)) return;

    log.info({ stream }, 'starting stream ingest');
    const startedAt = Date.now();

    const poller = setInterval(async () => {
      if (Date.now() - startedAt > MAX_STREAM_LIFETIME_MS) {
        this.stopIngest(stream.matchId, stream.userId);
        return;
      }
      if (this.inFlightKeys.has(key)) return;
      this.inFlightKeys.add(key);

      try {
        let streamUrl: string | null = null;
        if (stream.platform === 'TWITCH') {
          streamUrl = await this.twitch.getHlsUrl(stream.channelIdentifier);
        } else if (stream.platform === 'YOUTUBE') {
          streamUrl = await this.youtube.getLiveVideoUrl(stream.channelIdentifier);
        }

        if (!streamUrl) return;

        const rawFrame = await this.grabber.grabFrame(streamUrl);
        const preprocessor = new ImagePreprocessor(profile.roi);
        const processedFrame = await preprocessor.process(rawFrame);
        const frameHash = hashFrame(processedFrame);
        if (this.lastHashes.get(key) === frameHash) return;
        this.lastHashes.set(key, frameHash);

        const ocrResult = await this.ocrClient.recognize(processedFrame);
        if (!ocrResult.text) return;

        const isFinal = profile.endKeywords.some((kw) =>
          ocrResult.text.toLowerCase().includes(kw.toLowerCase()),
        );

        await this.matchService.submitScore({
          matchId: stream.matchId,
          playerId: stream.userId,
          rawText: ocrResult.text,
          confidence: ocrResult.confidence,
          isFinal,
          imageHash: frameHash,
          source: 'STREAM_INGEST',
        });

        if (isFinal) {
          // Wait 15s stream latency buffer, then trigger match settlement + escrow payout
          setTimeout(async () => {
            try {
              await this.matchService.settle(stream.matchId);
              if (this.onMatchSettled) {
                await this.onMatchSettled(stream.matchId);
              }
            } finally {
              this.stopIngest(stream.matchId, stream.userId);
            }
          }, 15000);
        }
      } catch (err) {
        log.warn({ err, matchId: stream.matchId }, 'error during stream ingest cycle');
      } finally {
        this.inFlightKeys.delete(key);
      }
    }, STREAM_POLL_INTERVAL_MS);

    this.activePollers.set(key, poller);
  }

  isActive(matchId: string): boolean {
    for (const key of this.activePollers.keys()) {
      if (key.startsWith(`${matchId}:`)) return true;
    }
    return false;
  }

  stopIngest(matchId: string, userId: string): void {
    const key = `${matchId}:${userId}`;
    const timer = this.activePollers.get(key);
    if (timer) {
      clearInterval(timer);
      this.activePollers.delete(key);
      this.inFlightKeys.delete(key);
      this.lastHashes.delete(key);
      log.info({ matchId, userId }, 'stopped stream ingest');
    }
  }
}

import { describe, it, expect, vi, afterEach } from 'vitest';
import sharp from 'sharp';
import {
  TwitchClient,
  normalizeTwitchLogin,
  selectLowestVariantPlaylist,
} from '../src/stream/TwitchClient';
import {
  YouTubeClient,
  extractYoutubeLivePageUrl,
  parseHlsManifestFromHtml,
} from '../src/stream/YouTubeClient';
import { StreamIngestService } from '../src/stream/StreamIngestService';
import type { GameProfile } from '../src/types';

vi.mock('../src/ocr/OCRClient', () => ({
  OCRClient: class MockOCRClient {
    async recognize() {
      return { text: 'VICTORY 3 - 1', confidence: 0.94 };
    }
    async terminate() {}
  },
}));

describe('Zero-key Stream HLS Resolution & Ingest', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('normalizes Twitch logins and picks lowest-bandwidth HLS variant', () => {
    expect(normalizeTwitchLogin('@Ninja')).toBe('ninja');
    expect(normalizeTwitchLogin('https://www.twitch.tv/Shroud/videos')).toBe('shroud');

    const master = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080',
      'https://edge.ttvnw.net/1080p.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=852x480',
      'https://edge.ttvnw.net/480p.m3u8',
    ].join('\n');
    expect(selectLowestVariantPlaylist(master)).toBe('https://edge.ttvnw.net/480p.m3u8');
  });

  it('resolves Twitch live .m3u8 without API credentials via GQL PlaybackAccessToken', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: {
            streamPlaybackAccessToken: {
              value: '{"channel":"testcaster"}',
              signature: 'sig123',
            },
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        text: async () =>
          '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2500000\nhttps://video-weaver.ttvnw.net/v1/playlist/low.m3u8\n',
      });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const client = new TwitchClient('', '');
    const hlsUrl = await client.getHlsUrl('https://twitch.tv/TestCaster');

    expect(hlsUrl).toBe('https://video-weaver.ttvnw.net/v1/playlist/low.m3u8');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('https://gql.twitch.tv/gql');
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain(
      'https://usher.ttvnw.net/api/channel/hls/testcaster.m3u8',
    );
  });

  it('extracts YouTube live URLs and decodes embedded hlsManifestUrl with zero API key', async () => {
    expect(extractYoutubeLivePageUrl('playverzus')).toBe('https://www.youtube.com/%40playverzus/live');
    expect(extractYoutubeLivePageUrl('@esportschan')).toBe('https://www.youtube.com/%40esportschan/live');
    expect(extractYoutubeLivePageUrl('UC1234567890')).toBe(
      'https://www.youtube.com/channel/UC1234567890/live',
    );
    expect(extractYoutubeLivePageUrl('dQw4w9WgXcQ')).toBe(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    );

    const sampleHtml =
      '<html>"hlsManifestUrl":"https:\\/\\/manifest.googlevideo.com\\/api\\/manifest\\/hls_variant\\/id\\/1\\u0026aitags=1.m3u8"</html>';
    expect(parseHlsManifestFromHtml(sampleHtml)).toBe(
      'https://manifest.googlevideo.com/api/manifest/hls_variant/id/1&aitags=1.m3u8',
    );

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      text: async () => sampleHtml,
    }) as unknown as typeof fetch;

    const yt = new YouTubeClient('');
    const hls = await yt.getLiveVideoUrl('@esportschan');
    expect(hls).toBe('https://manifest.googlevideo.com/api/manifest/hls_variant/id/1&aitags=1.m3u8');
  });

  it('runs StreamIngestService frame capture, submits STREAM_INGEST score, and fires onMatchSettled', async () => {
    vi.useFakeTimers();

    const submitScore = vi
      .fn()
      .mockResolvedValueOnce({ id: 'f1' });
    const get = vi
      .fn()
      .mockResolvedValue({ id: 'm1', status: 'SETTLED' });
    const settle = vi.fn();

    const validPng = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 24, g: 24, b: 32 } },
    })
      .png()
      .toBuffer();

    const onMatchSettled = vi.fn().mockResolvedValue(undefined);
    const grabFrame = vi.fn().mockResolvedValue(validPng);

    const ingest = new StreamIngestService({
      matchService: { submitScore, get, settle } as unknown as never,
      twitchClient: {
        getHlsUrl: vi.fn().mockResolvedValue('https://edge.ttvnw.net/live.m3u8'),
      } as unknown as TwitchClient,
      frameGrabber: { grabFrame } as unknown as never,
      onMatchSettled,
    });

    const profile: GameProfile = {
      id: '00000000-0000-0000-0000-000000000009',
      displayName: 'Chess',
      gameType: 'HEAD_TO_HEAD',
      platform: 'PC',
      roi: { x: 0, y: 0, w: 1, h: 1 },
      constraints: {},
      endKeywords: ['VICTORY'],
      regexPattern: null,
      approved: true,
      isOfficial: true,
      submittedBy: null,
    };

    await ingest.startIngest(
      {
        matchId: 'm1',
        userId: 'u1',
        platform: 'TWITCH',
        channelIdentifier: 'testcaster',
      },
      profile,
    );

    expect(ingest.isActive('m1')).toBe(true);

    // Advance one 5s tick and await native sharp preprocessing + OCR + submitScore
    await vi.advanceTimersByTimeAsync(5100);
    await vi.waitFor(() => {
      expect(grabFrame).toHaveBeenCalledTimes(1);
      expect(submitScore).toHaveBeenCalledWith(
        expect.objectContaining({
          matchId: 'm1',
          playerId: 'u1',
          source: 'STREAM_INGEST',
          isFinal: true,
        }),
      );
    });

    // Advance past the 15s stream-latency settlement buffer
    await vi.advanceTimersByTimeAsync(15100);
    await vi.waitFor(() => {
      expect(settle).toHaveBeenCalledWith('m1');
      expect(onMatchSettled).toHaveBeenCalledWith('m1');
    });
    expect(ingest.isActive('m1')).toBe(false);
  });
});

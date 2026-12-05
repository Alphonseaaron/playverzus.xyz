import { namedLogger } from '../logger';

const log = namedLogger('YouTubeClient');

interface SearchItem {
  id?: { videoId?: string };
  snippet?: { liveBroadcastContent?: string };
}

interface SearchResponse {
  items?: SearchItem[];
}

export function extractYoutubeLivePageUrl(identifier: string): string {
  const clean = identifier.trim();
  if (/^https?:\/\//i.test(clean)) return clean;
  if (/^[a-zA-Z0-9_-]{11}$/.test(clean) && !clean.startsWith('UC')) {
    return `https://www.youtube.com/watch?v=${clean}`;
  }
  if (clean.startsWith('UC')) {
    return `https://www.youtube.com/channel/${encodeURIComponent(clean)}/live`;
  }
  const handle = clean.startsWith('@') ? clean : `@${clean}`;
  return `https://www.youtube.com/${encodeURIComponent(handle)}/live`;
}

export function parseHlsManifestFromHtml(html: string): string | null {
  const match = html.match(/"hlsManifestUrl":"(https:[^"]*?\.m3u8[^"]*)"/);
  const raw = match?.[1];
  if (!raw) return null;
  return raw.replace(/\\u0026/g, '&').replace(/\\\//g, '/');
}

/** YouTube Live HLS client supporting zero-key public channel pages + optional API search. */
export class YouTubeClient {
  constructor(private readonly apiKey = process.env.YOUTUBE_API_KEY ?? '') {}

  async getLiveVideoUrl(channelId: string): Promise<string | null> {
    const clean = channelId.trim();
    if (!clean) return null;

    try {
      let targetUrl = extractYoutubeLivePageUrl(clean);

      if (this.apiKey && clean.startsWith('UC')) {
        const apiRes = await fetch(
          `https://www.googleapis.com/youtube/v3/search?part=snippet&channelId=${encodeURIComponent(
            clean,
          )}&eventType=live&type=video&key=${this.apiKey}`,
          { signal: AbortSignal.timeout(5000) },
        );
        if (apiRes.ok) {
          const json = (await apiRes.json()) as SearchResponse;
          const videoId = json.items?.[0]?.id?.videoId;
          if (videoId) {
            targetUrl = `https://www.youtube.com/watch?v=${videoId}`;
          }
        }
      }

      const pageRes = await fetch(targetUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; PlayverzusIngest/2.0)',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        signal: AbortSignal.timeout(6000),
      });
      if (!pageRes.ok) return null;
      const html = await pageRes.text();
      return parseHlsManifestFromHtml(html);
    } catch (err) {
      log.warn({ err }, 'YouTube HLS lookup failed');
      return null;
    }
  }
}

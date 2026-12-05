import { namedLogger } from '../logger';

const log = namedLogger('TwitchClient');

interface TokenResponse {
  access_token: string;
  expires_in: number;
}

interface StreamsResponse {
  data: Array<{ id: string; user_login: string; type: string; title: string }>;
}

const TWITCH_GQL_PUBLIC_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';

export function normalizeTwitchLogin(channelInput: string): string {
  const cleaned = channelInput.trim().replace(/^@/, '');
  const urlMatch = cleaned.match(/twitch\.tv\/([a-zA-Z0-9_]+)/i);
  return (urlMatch?.[1] ?? cleaned).toLowerCase();
}

/** Pick a lightweight 480p/720p media playlist from a master HLS manifest when available. */
export function selectLowestVariantPlaylist(masterM3u8: string): string | null {
  const lines = masterM3u8.split(/\r?\n/).map((l) => l.trim());
  const urls = lines.filter((l) => l.startsWith('http://') || l.startsWith('https://'));
  return urls[urls.length - 1] ?? null;
}

/** Minimal Twitch Helix + public Usher HLS resolver for live `.m3u8` stream ingestion. */
export class TwitchClient {
  private token: string | null = null;
  private tokenExpiresAt = 0;

  constructor(
    private readonly clientId = process.env.TWITCH_CLIENT_ID ?? '',
    private readonly clientSecret = process.env.TWITCH_CLIENT_SECRET ?? '',
  ) {}

  async getAccessToken(): Promise<string | null> {
    if (this.token && Date.now() < this.tokenExpiresAt - 60_000) return this.token;
    if (!this.clientId || !this.clientSecret) {
      return null;
    }

    const res = await fetch('https://id.twitch.tv/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        grant_type: 'client_credentials',
      }),
    });

    if (!res.ok) return null;
    const json = (await res.json()) as TokenResponse;
    this.token = json.access_token;
    this.tokenExpiresAt = Date.now() + json.expires_in * 1000;
    return this.token;
  }

  /** Returns a direct playable HLS `.m3u8` URL if the channel is live, otherwise null. */
  async getHlsUrl(channelLogin: string): Promise<string | null> {
    const login = normalizeTwitchLogin(channelLogin);
    if (!login || !/^[a-z0-9_]{2,32}$/.test(login)) return null;

    try {
      // Optional Helix pre-check when developer credentials are present
      if (this.clientId && this.clientSecret) {
        const token = await this.getAccessToken();
        if (token) {
          const res = await fetch(
            `https://api.twitch.tv/helix/streams?user_login=${encodeURIComponent(login)}`,
            { headers: { 'Client-Id': this.clientId, Authorization: `Bearer ${token}` } },
          );
          if (res.ok) {
            const json = (await res.json()) as StreamsResponse;
            if (!json.data || json.data.length === 0) return null;
          }
        }
      }

      // Resolve public Usher HLS `.m3u8` via PlaybackAccessToken (works with zero paid keys)
      const gqlRes = await fetch('https://gql.twitch.tv/gql', {
        method: 'POST',
        headers: {
          'Client-Id': TWITCH_GQL_PUBLIC_CLIENT_ID,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          query: `query { streamPlaybackAccessToken(channelName: "${login}", params: { platform: "web", playerBackend: "mediaplayer", playerType: "site" }) { value signature } }`,
        }),
        signal: AbortSignal.timeout(6000),
      });
      if (!gqlRes.ok) return null;

      const gqlJson = (await gqlRes.json()) as any;
      const access = gqlJson?.data?.streamPlaybackAccessToken;
      if (!access?.value || !access?.signature) return null;

      const usherUrl =
        `https://usher.ttvnw.net/api/channel/hls/${encodeURIComponent(login)}.m3u8` +
        `?allow_source=true&allow_audio_only=false&sig=${encodeURIComponent(access.signature)}` +
        `&token=${encodeURIComponent(access.value)}`;

      const m3u8Res = await fetch(usherUrl, { signal: AbortSignal.timeout(6000) });
      if (!m3u8Res.ok) return null;
      const manifest = await m3u8Res.text();
      return selectLowestVariantPlaylist(manifest) ?? usherUrl;
    } catch (err) {
      log.warn({ err, login }, 'Twitch HLS resolution failed');
      return null;
    }
  }
}

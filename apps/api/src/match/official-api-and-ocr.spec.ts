import { describe, it, expect, vi, afterEach } from 'vitest';
import { deflateSync } from 'node:zlib';
import {
  OfficialGameApiService,
  resolveOfficialProvider,
  steamIdToAccount32,
  findMatchingChessGame,
  evaluateOpenDotaMatch,
  evaluatePubgMatch,
} from './official-game-api.service';
import { OCRService } from '../ocr/ocr.service';
import { MatchService } from './match.service';

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function createSolidTestPng(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rowSize = 1 + width * 3;
  const raw = Buffer.alloc(rowSize * height, 24);
  for (let y = 0; y < height; y++) raw[y * rowSize] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('Free Official Game Stats API & Free Local Server OCR', () => {
  const originalFetch = globalThis.fetch;
  const originalOptiicKey = process.env.OPTIIC_API_KEY;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalOptiicKey === undefined) {
      delete process.env.OPTIIC_API_KEY;
    } else {
      process.env.OPTIIC_API_KEY = originalOptiicKey;
    }
    vi.restoreAllMocks();
  });

  it('maps official game UUIDs and Steam64 -> Steam32 IDs accurately', () => {
    expect(resolveOfficialProvider('00000000-0000-0000-0000-000000000009')).toBe('CHESS_COM');
    expect(resolveOfficialProvider('00000000-0000-0000-0000-000000000005')).toBe('OPENDOTA');
    expect(resolveOfficialProvider('00000000-0000-0000-0000-000000000015')).toBe('PUBG_API');
    expect(resolveOfficialProvider('00000000-0000-0000-0000-000000000002')).toBe('UNSUPPORTED');

    expect(steamIdToAccount32('76561198049499830')).toBe(89234102);
    expect(steamIdToAccount32('89234102')).toBe(89234102);
    expect(steamIdToAccount32('MagnusC')).toBeNull();
  });

  it('evaluates Chess.com archive games cleanly (win, inverse color, draw, old game filter)', () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const games = [
      {
        url: 'https://www.chess.com/game/live/100',
        end_time: nowSec - 3600,
        white: { username: 'MagnusC', result: 'lose' },
        black: { username: 'HikaruN', result: 'win' },
      },
      {
        url: 'https://www.chess.com/game/live/200',
        end_time: nowSec + 10,
        white: { username: 'HikaruN', result: 'checkmated' },
        black: { username: 'MagnusC', result: 'win' },
      },
    ];

    const res = findMatchingChessGame(games, 'magnusc', 'HIKARUN', nowSec - 60);
    expect(res).toMatchObject({
      verified: true,
      provider: 'CHESS_COM',
      winnerSide: 'A',
      externalMatchId: 'https://www.chess.com/game/live/200',
    });

    const drawRes = findMatchingChessGame(
      [
        {
          url: 'https://www.chess.com/game/live/201',
          end_time: nowSec + 10,
          white: { username: 'MagnusC', result: 'agreed' },
          black: { username: 'HikaruN', result: 'agreed' },
        },
      ],
      'MagnusC',
      'HikaruN',
      nowSec - 60,
    );
    expect(drawRes).toMatchObject({ verified: false, winnerSide: 'DRAW' });
  });

  it('evaluates OpenDota Radiant vs Dire match outcomes and rejects same-team lobbies', () => {
    const oppRes = evaluateOpenDotaMatch(
      {
        match_id: 777123456,
        radiant_win: false,
        radiant_score: 18,
        dire_score: 34,
        players: [
          { account_id: 11111, isRadiant: true },
          { account_id: 22222, isRadiant: false },
        ],
      },
      11111,
      22222,
    );
    expect(oppRes).toMatchObject({
      verified: true,
      provider: 'OPENDOTA',
      winnerSide: 'B',
      scoreA: 18,
      scoreB: 34,
      externalMatchId: '777123456',
    });

    const sameTeam = evaluateOpenDotaMatch(
      {
        match_id: 777123457,
        radiant_win: true,
        players: [
          { account_id: 11111, isRadiant: true },
          { account_id: 22222, isRadiant: true },
        ],
      },
      11111,
      22222,
    );
    expect(sameTeam).toBeNull();
  });

  it('evaluates PUBG placement and tiebreak kills correctly', () => {
    const res = evaluatePubgMatch(
      [
        { name: 'PlayerOne', winPlace: 3, kills: 5 },
        { name: 'RivalTwo', winPlace: 1, kills: 4 },
      ],
      'playerone',
      'rivaltwo',
      'pubg-m1',
    );
    expect(res).toMatchObject({
      verified: true,
      provider: 'PUBG_API',
      winnerSide: 'B',
      scoreA: 5,
      scoreB: 4,
    });
  });

  it('queries live Chess.com archives HTTP JSON with zero API key', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          archives: ['https://api.chess.com/pub/player/magnusc/games/2026/12'],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          games: [
            {
              url: 'https://www.chess.com/game/live/999',
              end_time: nowSec + 30,
              white: { username: 'MagnusC', result: 'win' },
              black: { username: 'Rival99', result: 'resigned' },
            },
          ],
        }),
      }) as unknown as typeof fetch;

    const svc = new OfficialGameApiService();
    const out = await svc.syncMatchResult({
      profileId: '00000000-0000-0000-0000-000000000009',
      gameDisplayName: 'Chess.com',
      playerAGamertag: 'MagnusC',
      playerBGamertag: 'Rival99',
      matchStartedAtIso: new Date((nowSec - 120) * 1000).toISOString(),
    });

    expect(out.verified).toBe(true);
    expect(out.winnerSide).toBe('A');
    expect(out.externalMatchId).toBe('https://www.chess.com/game/live/999');
  });

  it('falls back cleanly to free local Tesseract OCR with ROI crop + SHA-256 hash when OPTIIC_API_KEY is unset', async () => {
    delete process.env.OPTIIC_API_KEY;

    const ocrService = new OCRService();
    const recognizeSpy = vi
      .spyOn((ocrService as unknown as { ocrClient: { recognize: () => Promise<any> } }).ocrClient, 'recognize')
      .mockResolvedValue({ text: 'VICTORY', confidence: 0.91 });

    const png = createSolidTestPng(160, 90);

    const result = await ocrService.verifyServerOCR(
      `data:image/png;base64,${png.toString('base64')}`,
      { x: 0.1, y: 0.1, w: 0.5, h: 0.5 },
    );

    expect(recognizeSpy).toHaveBeenCalledTimes(1);
    expect(result.text).toBe('VICTORY');
    expect(result.confidence).toBe(0.91);
    expect(result.imageHash).toMatch(/^[a-f0-9]{64}$/);

    // Malformed image bytes must throw 400 BadRequestException BEFORE invoking WASM OCR
    await expect(ocrService.verifyServerOCR('data:image/png;base64,bm90LWEtcG5n')).rejects.toThrow(
      /Invalid or corrupted image payload/,
    );
    expect(recognizeSpy).toHaveBeenCalledTimes(1);
  });

  it('syncOfficialMatch settles Chess.com matches using DUAL SERVER_OCR scores and handles blank mid-game frames gracefully', async () => {
    const matchState: any = {
      id: 'm-chess-1',
      profileId: '00000000-0000-0000-0000-000000000009',
      status: 'LIVE',
      playerA: 'user-a',
      playerB: 'user-b',
      playerAGamertag: 'MagnusC',
      playerBGamertag: 'Rival99',
      created_at: new Date().toISOString(),
    };

    const ocrSvc = {
      verifyServerOCR: vi.fn().mockResolvedValueOnce({
        text: 'Loading arena...',
        confidence: 0.55,
        imageHash: 'hash1',
      }),
    } as unknown as OCRService;

    const officialApi = {
      syncMatchResult: vi.fn().mockResolvedValue({
        supported: true,
        verified: true,
        provider: 'CHESS_COM',
        winnerSide: 'A',
        scoreA: 1,
        scoreB: 0,
        externalMatchId: 'https://www.chess.com/game/live/777',
      }),
    } as unknown as OfficialGameApiService;

    const svc = new MatchService(undefined, undefined, undefined, officialApi, ocrSvc);
    vi.spyOn(svc, 'getMatch').mockImplementation(async () => ({ ...matchState }));
    vi.spyOn((svc as any).coreMatchService, 'getProfile').mockResolvedValue({
      id: '00000000-0000-0000-0000-000000000009',
      displayName: 'Chess.com',
      gameType: 'BINARY_RESULT',
      roi: { x: 0, y: 0, w: 1, h: 1 },
      endKeywords: ['VICTORY', 'CHECKMATE'],
    });
    const submitSpy = vi.spyOn(svc, 'submitScore').mockImplementation(async (...args) => {
      const [id, playerId, rawText, , isFinal] = args;
      if (isFinal) {
        matchState.status = 'SETTLED';
        matchState.winner = 'user-a';
      }
      return {
        id: `f-${playerId}`,
        matchId: id,
        playerId,
        rawText,
        isFinal,
      } as any;
    });

    // Mid-game non-scoreboard frame should NOT throw when CoreMatchService rejects unparsed HUD text
    submitSpy.mockRejectedValueOnce(new Error('Could not parse score from OCR text'));
    const frameAttempt = await svc.submitFrameOcr('m-chess-1', 'user-a', {
      image: 'AAAA',
    });
    expect(frameAttempt).toMatchObject({
      matched: false,
      settled: false,
      reason: 'No scoreboard pattern matched in captured frame yet',
    });

    // Sync official Chess.com win -> submits A=VICTORY (non-final), B=DEFEAT (final)
    submitSpy.mockClear();
    const syncRes = await svc.syncOfficialMatch('m-chess-1');
    expect(syncRes.synced).toBe(true);
    expect(syncRes.settled).toBe(true);
    expect(submitSpy).toHaveBeenNthCalledWith(
      1,
      'm-chess-1',
      'user-a',
      'VICTORY',
      1.0,
      false,
      'official:CHESS_COM:https://www.chess.com/game/live/777:a',
      'SERVER_OCR',
    );
    expect(submitSpy).toHaveBeenNthCalledWith(
      2,
      'm-chess-1',
      'user-b',
      'DEFEAT',
      1.0,
      true,
      'official:CHESS_COM:https://www.chess.com/game/live/777:b',
      'SERVER_OCR',
    );
  });
});

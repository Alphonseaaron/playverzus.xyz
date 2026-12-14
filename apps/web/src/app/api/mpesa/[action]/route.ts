import { NextResponse } from 'next/server';
import { createServiceClient } from '@playverzus/db';
import { kvGetJson, kvSetJson } from '@/lib/upstash-kv';
import { toUserFriendlyErrorMessage } from '@/lib/walletErrors';
import { ACTIVE_SUPABASE_URL, ACTIVE_SUPABASE_ANON_KEY } from '@/lib/supabase';

async function verifyAuthenticatedUser(req: Request): Promise<{
  id: string;
  email?: string;
  role: string;
} | null> {
  const auth = req.headers.get('authorization') || '';
  if (!auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  if (!token) return null;
  const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const isDead = !rawUrl || rawUrl.includes('placeholder') || rawUrl.includes('sekbqpekqcmhzxhcqjvu');
  const url = isDead ? ACTIVE_SUPABASE_URL : rawUrl;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || ACTIVE_SUPABASE_ANON_KEY;
  try {
    const supabase = createServiceClient(url, key);
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data?.user) return null;
    const { data: profile } = await supabase
      .from('profiles')
      .select('role, is_banned')
      .eq('id', data.user.id)
      .maybeSingle();
    if (profile?.is_banned) return null;
    return {
      id: data.user.id,
      email: data.user.email,
      role: String(profile?.role || 'PLAYER'),
    };
  } catch {
    return null;
  }
}

const GATEWAY_KV_KEY = 'platform:payment_gateway';
let cachedOAuthToken: string | null = null;
let cachedOAuthExpiry = 0;
let activePlatformGateway: 'kopokopo' | 'crossmint' =
  process.env.DEFAULT_PAYMENT_GATEWAY === 'crossmint' ? 'crossmint' : 'kopokopo';

async function getPersistedGateway(): Promise<'kopokopo' | 'crossmint'> {
  const saved = await kvGetJson<{ activeGateway?: string }>(GATEWAY_KV_KEY);
  if (saved?.activeGateway === 'crossmint' || saved?.activeGateway === 'kopokopo') {
    activePlatformGateway = saved.activeGateway;
  }
  return activePlatformGateway;
}

async function setPersistedGateway(mode: unknown): Promise<'kopokopo' | 'crossmint'> {
  activePlatformGateway = mode === 'crossmint' ? 'crossmint' : 'kopokopo';
  await kvSetJson(GATEWAY_KV_KEY, {
    activeGateway: activePlatformGateway,
    updatedAt: new Date().toISOString(),
  });
  return activePlatformGateway;
}

function getCrossmintReadiness() {
  const sk = process.env.CROSSMINT_SERVER_API_KEY || '';
  const ck = process.env.NEXT_PUBLIC_CROSSMINT_CLIENT_API_KEY || '';
  const wh = process.env.CROSSMINT_WEBHOOK_SECRET || '';
  const serverKeyLive = sk.startsWith('sk_production_');
  const clientKeyLive = ck.startsWith('ck_production_');
  const isProd =
    serverKeyLive ||
    clientKeyLive ||
    process.env.CROSSMINT_ENVIRONMENT === 'production' ||
    process.env.NODE_ENV === 'production';
  return {
    configured: Boolean(sk && ck),
    mode: isProd ? 'production' : 'staging',
    serverKeyLive,
    clientKeyLive,
    webhookSecretConfigured: Boolean(wh),
  };
}

function getKopoConfig() {
  const env = (process.env.KOPOKOPO_ENV || 'live').toLowerCase();
  const baseUrl =
    process.env.KOPOKOPO_BASE_URL ||
    (env === 'sandbox' ? 'https://sandbox.kopokopo.com' : 'https://api.kopokopo.com');
  return {
    baseUrl,
    clientId: process.env.KOPOKOPO_CLIENT_ID || '',
    clientSecret: process.env.KOPOKOPO_CLIENT_SECRET || '',
    apiKey: process.env.KOPOKOPO_API_KEY || '',
    tillNumber: process.env.KOPOKOPO_TILL_NUMBER || '',
    callbackUrl:
      process.env.KOPOKOPO_CALLBACK_URL ||
      'https://playverzus-api.onrender.com/api/webhooks/mpesa',
  };
}

function normalizeKenyaPhone(raw: unknown): string {
  let digits = String(raw || '').replace(/[^\d+]/g, '');
  if (digits.startsWith('0') && digits.length === 10) {
    digits = '+254' + digits.slice(1);
  } else if (digits.startsWith('254') && digits.length === 12) {
    digits = '+' + digits;
  } else if ((digits.startsWith('7') || digits.startsWith('1')) && digits.length === 9) {
    digits = '+254' + digits;
  }
  return digits;
}

async function getKopoAccessToken(cfg: ReturnType<typeof getKopoConfig>): Promise<string> {
  if (cachedOAuthToken && Date.now() < cachedOAuthExpiry - 60_000) {
    return cachedOAuthToken;
  }
  const form = new URLSearchParams({
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    grant_type: 'client_credentials',
  });
  const res = await fetch(`${cfg.baseUrl}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || !data.access_token) {
    throw new Error(
      String(data.error_description || data.error || 'Mobile money OAuth failed'),
    );
  }
  cachedOAuthToken = String(data.access_token);
  cachedOAuthExpiry = Date.now() + Number(data.expires_in || 3600) * 1000;
  return cachedOAuthToken;
}

const RENDER_API_URL = 'https://playverzus-api.onrender.com/api';

async function proxyMpesaToRender(
  req: Request,
  action: string,
  bodyText?: string,
): Promise<Response | null> {
  const url = new URL(req.url);
  const targetUrl = `${RENDER_API_URL}/mpesa/${action}${url.search}`;
  const method = req.method.toUpperCase();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  const auth = req.headers.get('authorization');
  if (auth) headers['Authorization'] = auth;
  try {
    const res = await fetch(targetUrl, {
      method,
      headers,
      body: bodyText && bodyText.length > 0 ? bodyText : undefined,
      signal: AbortSignal.timeout(25_000),
    });
    if (res.status !== 404 && res.status !== 502 && res.status !== 503) {
      return res;
    }
  } catch {}
  return null;
}

export async function GET(
  req: Request,
  context: { params: Promise<{ action: string }> },
) {
  const resolved = await context.params;
  const action = String(resolved?.action || '');
  const upstream = await proxyMpesaToRender(req, action);
  if (upstream) {
    const json = await upstream.json().catch(() => ({}));
    return NextResponse.json(json, { status: upstream.status });
  }
  const cfg = getKopoConfig();
  const url = new URL(req.url);

  if (action === 'status' || action === 'gateway') {
    const configured = Boolean(cfg.clientId && cfg.clientSecret && cfg.tillNumber);
    const verify = url.searchParams.get('verify') === '1';
    let oauthLive = false;
    let oauthError: string | null = null;
    if (configured && verify) {
      try {
        await getKopoAccessToken(cfg);
        oauthLive = true;
      } catch (e) {
        oauthError = e instanceof Error ? e.message : 'OAuth error';
      }
    }
    const currentGateway = await getPersistedGateway();
    const crossmint = getCrossmintReadiness();
    return NextResponse.json({
      activeGateway: currentGateway,
      configured,
      mode: cfg.baseUrl.includes('sandbox') ? 'sandbox' : 'live',
      tillConfigured: Boolean(cfg.tillNumber),
      ...(verify ? { oauthLive, ...(oauthError ? { oauthError } : {}) } : {}),
      kopokopo: {
        configured,
        mode: cfg.baseUrl.includes('sandbox') ? 'sandbox' : 'live',
        tillConfigured: Boolean(cfg.tillNumber),
        ...(verify ? { oauthLive, ...(oauthError ? { oauthError } : {}) } : {}),
      },
      crossmint,
    });
  }

  if (action === 'check-status') {
    const loc = url.searchParams.get('location') || '';
    if (!loc) {
      return NextResponse.json(
        { message: 'Missing payment location or id.' },
        { status: 400 },
      );
    }
    try {
      const token = await getKopoAccessToken(cfg);
      const targetUrl = loc.startsWith('http')
        ? loc
        : `${cfg.baseUrl}/api/v1/incoming_payments/${loc}`;
      const statusRes = await fetch(targetUrl, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      });
      const json = (await statusRes.json().catch(() => ({}))) as Record<string, any>;
      const attrs = json?.data?.attributes || {};
      return NextResponse.json(
        {
          status: attrs.status || 'Pending',
          event: attrs.event || null,
          metadata: attrs.metadata || {},
        },
        { status: statusRes.ok ? 200 : statusRes.status },
      );
    } catch (e) {
      return NextResponse.json(
        {
          message: toUserFriendlyErrorMessage(
            e,
            'We could not verify that M-PESA payment status right now. Try refreshing in a moment.',
          ),
        },
        { status: 502 },
      );
    }
  }

  return NextResponse.json({ message: 'Not found' }, { status: 404 });
}

export async function POST(
  req: Request,
  context: { params: Promise<{ action: string }> },
) {
  const resolved = await context.params;
  const action = String(resolved?.action || '');
  const rawBody = await req.text().catch(() => '');
  const upstream = await proxyMpesaToRender(req, action, rawBody);
  if (upstream) {
    const json = await upstream.json().catch(() => ({}));
    return NextResponse.json(json, { status: upstream.status });
  }
  let parsedBody: Record<string, unknown> = {};
  if (rawBody) {
    try {
      parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {}
  }
  const cfg = getKopoConfig();

  if (action === 'gateway') {
    const actor = await verifyAuthenticatedUser(req);
    if (!actor || !['ADMIN', 'SUPER_ADMIN', 'FINANCE_AUDITOR'].includes(actor.role)) {
      return NextResponse.json(
        { message: 'Administrator authorization is required to change payment rails.' },
        { status: actor ? 403 : 401 },
      );
    }
    const body = parsedBody;
    const updatedGateway = await setPersistedGateway(body.activeGateway);
    const configured = Boolean(cfg.clientId && cfg.clientSecret && cfg.tillNumber);
    return NextResponse.json({
      ok: true,
      activeGateway: updatedGateway,
      kopokopo: {
        configured,
        mode: cfg.baseUrl.includes('sandbox') ? 'sandbox' : 'live',
        tillConfigured: Boolean(cfg.tillNumber),
      },
      crossmint: getCrossmintReadiness(),
    });
  }

function computeMpesaDepositFeeKes(netKes: number): number {
  if (netKes <= 200) return 0;
  const grossed = Math.ceil(netKes / (1.0 - 0.0055));
  return Math.min(200, Math.max(1, grossed - netKes));
}

const dailyWithdrawalTracker = new Map<string, Array<{ ts: number; amountKes: number }>>();
function checkAndRecordDailyWithdrawal(userKey: string, amountKes: number) {
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;
  const recent = (dailyWithdrawalTracker.get(userKey) || []).filter((e) => now - e.ts < dayMs);
  const usedKes = recent.reduce((sum, e) => sum + e.amountKes, 0);
  if (recent.length >= 3) {
    throw new Error('Daily withdrawal limit reached (maximum 3 M-PESA payouts per 24 hours).');
  }
  if (usedKes + amountKes > 150000) {
    throw new Error(
      `Daily withdrawal limit exceeded (KES 150,000/day max; remaining today: KES ${Math.max(0, 150000 - usedKes)}).`,
    );
  }
  return () => {
    recent.push({ ts: now, amountKes });
    dailyWithdrawalTracker.set(userKey, recent);
  };
}

  if (action === 'stk-push') {
    try {
      const actor = await verifyAuthenticatedUser(req);
      if (!actor) {
        return NextResponse.json(
          { message: 'Please sign in to initiate an M-PESA deposit.' },
          { status: 401 },
        );
      }
      const body = parsedBody;
      const rawUsdc = Number(body.amountUsdc || 0);
      const netCreditKes = Math.round(Number(body.amountKes || (rawUsdc > 0 ? rawUsdc * 130 : 0)));
      const netCreditUsdc =
        rawUsdc > 0 ? Math.round(rawUsdc * 100) / 100 : Math.round((netCreditKes / 130) * 100) / 100;
      const phone = normalizeKenyaPhone(body.phone);
      if (!netCreditKes || netCreditKes < 650 || netCreditUsdc < 5) {
        return NextResponse.json(
          { message: 'Minimum M-PESA deposit is USDC 5.00 (KES 650).' },
          { status: 400 },
        );
      }
      if (netCreditKes > 250000) {
        return NextResponse.json(
          { message: 'Maximum single M-PESA deposit is KES 250,000.' },
          { status: 400 },
        );
      }
      if (!/^\+254\d{9}$/.test(phone)) {
        return NextResponse.json(
          { message: 'Enter a valid Safaricom M-PESA number (for example, 0712345678 or +254712345678).' },
          { status: 400 },
        );
      }
      if (!cfg.clientId || !cfg.clientSecret || !cfg.tillNumber) {
        return NextResponse.json(
          {
            message:
              'M-PESA deposits are temporarily unavailable while mobile-money checkout finishes connecting on the server. Try Card / USDC or check back shortly.',
          },
          { status: 503 },
        );
      }
      const feeKes = computeMpesaDepositFeeKes(netCreditKes);
      const totalChargeKes = netCreditKes + feeKes;

      const token = await getKopoAccessToken(cfg);
      const payload = {
        payment_channel: 'M-PESA STK Push',
        till_number: cfg.tillNumber,
        subscriber: {
          first_name: String(body.firstName || 'Player').slice(0, 40),
          last_name: String(body.lastName || 'Playverzus').slice(0, 40),
          phone_number: phone,
          email: body.email || undefined,
        },
        amount: { currency: 'KES', value: totalChargeKes },
        metadata: {
          customer_id: actor.id,
          net_credit_usdc: String(netCreditUsdc),
          net_credit_kes: String(netCreditKes),
          fee_kes: String(feeKes),
          total_charge_kes: String(totalChargeKes),
          reference: `PVZ-${Date.now()}`,
        },
        _links: { callback_url: cfg.callbackUrl },
      };

      const stkRes = await fetch(`${cfg.baseUrl}/api/v1/incoming_payments`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
      });

      if (stkRes.status === 201 || stkRes.ok) {
        const location = stkRes.headers.get('location') || '';
        return NextResponse.json(
          {
            ok: true,
            status: 'STK_PUSH_SENT',
            location,
            amountKes: netCreditKes,
            netCreditUsdc,
            netCreditKes,
            feeKes,
            totalChargeKes,
            phone,
            message: `M-PESA STK prompt sent to ${phone} for KES ${totalChargeKes} (${netCreditUsdc.toFixed(2)} USDC / KES ${netCreditKes} credit + KES ${feeKes} fee).`,
          },
          { status: 201 },
        );
      }

      const errBody = (await stkRes.json().catch(() => ({}))) as Record<string, unknown>;
      return NextResponse.json(
        {
          message:
            String(errBody.error_message || errBody.message || 'M-PESA STK Push request was declined.'),
        },
        { status: stkRes.status },
      );
    } catch (e) {
      return NextResponse.json(
        {
          message: toUserFriendlyErrorMessage(
            e,
            'We could not reach M-PESA right now. Check your Safaricom phone number and try again shortly.',
          ),
        },
        { status: 502 },
      );
    }
  }

  if (action === 'payout') {
    return NextResponse.json(
      {
        message:
          'M-PESA payout settlement is reconnecting. Your wallet balance was not deducted — try again shortly.',
      },
      { status: 503 },
    );
  }

  return NextResponse.json({ message: 'Not found' }, { status: 404 });
}

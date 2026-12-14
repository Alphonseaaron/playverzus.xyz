import { NextResponse } from 'next/server';
import { createServiceClient } from '@playverzus/db';
import { kvSetJson } from '@/lib/upstash-kv';
import { ACTIVE_SUPABASE_URL, ACTIVE_SUPABASE_ANON_KEY } from '@/lib/supabase';

const RENDER_API_URL = 'https://playverzus-api.onrender.com/api';
const GATEWAY_KV_KEY = 'platform:payment_gateway';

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
  const isDead =
    !rawUrl ||
    rawUrl.includes('placeholder') ||
    rawUrl.includes('sekbqpekqcmhzxhcqjvu');
  const url = isDead ? ACTIVE_SUPABASE_URL : rawUrl;
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    ACTIVE_SUPABASE_ANON_KEY;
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

async function proxyToRender(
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
  const upstream = await proxyToRender(req, action);
  if (upstream) {
    const json = await upstream.json().catch(() => ({}));
    return NextResponse.json(json, { status: upstream.status });
  }

  if (action === 'status' || action === 'gateway') {
    const crossmint = getCrossmintReadiness();
    return NextResponse.json({
      activeGateway: 'crossmint',
      configured: crossmint.configured,
      mode: crossmint.mode,
      crossmint,
    });
  }

  if (action === 'check-status') {
    return NextResponse.json(
      { message: 'M-PESA is retired. Use Direct Base USDC deposits via Crossmint in Cashier.' },
      { status: 410 },
    );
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
  const upstream = await proxyToRender(req, action, rawBody);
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

  if (action === 'gateway') {
    const actor = await verifyAuthenticatedUser(req);
    if (!actor || !['ADMIN', 'SUPER_ADMIN', 'FINANCE_AUDITOR'].includes(actor.role)) {
      return NextResponse.json(
        { message: 'Administrator authorization is required to manage payment rails.' },
        { status: actor ? 403 : 401 },
      );
    }
    if (parsedBody.activeGateway && parsedBody.activeGateway !== 'crossmint') {
      return NextResponse.json(
        { message: 'M-PESA is retired. playverzus.xyz runs exclusively on Crossmint Base USDC.' },
        { status: 400 },
      );
    }
    await kvSetJson(GATEWAY_KV_KEY, {
      activeGateway: 'crossmint',
      updatedAt: new Date().toISOString(),
    });
    return NextResponse.json({
      ok: true,
      activeGateway: 'crossmint',
      crossmint: getCrossmintReadiness(),
    });
  }

  if (action === 'stk-push' || action === 'payout') {
    return NextResponse.json(
      { message: 'M-PESA has been retired. Use Crossmint Base USDC in Cashier.' },
      { status: 410 },
    );
  }

  return NextResponse.json({ message: 'Not found' }, { status: 404 });
}

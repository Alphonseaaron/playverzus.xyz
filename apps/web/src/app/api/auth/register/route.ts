import { NextResponse } from 'next/server';
import { createServiceClient } from '@playverzus/db';
import { ACTIVE_SUPABASE_URL } from '../../../../lib/supabase';
import { toUserFriendlyErrorMessage } from '../../../../lib/walletErrors';

const RENDER_API_URL = 'https://playverzus-api.onrender.com/api';

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const {
      email,
      password,
      username,
      fullName,
      dateOfBirth,
      phone,
      countryCode,
    } = body as {
      email?: string;
      password?: string;
      username?: string;
      fullName?: string;
      dateOfBirth?: string;
      phone?: string;
      countryCode?: string;
    };

    if (!email || !password || !username) {
      return NextResponse.json(
        { error: 'Email, username, and password are required.' },
        { status: 400 }
      );
    }

    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
    const isDeadUrl = !rawUrl || rawUrl.includes('placeholder') || rawUrl.includes('sekbqpekqcmhzxhcqjvu');
    const supabaseUrl = isDeadUrl ? ACTIVE_SUPABASE_URL : rawUrl;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || serviceKey;

    // If service role key is not present in Vercel environment, delegate to the Render API
    if (!serviceKey || serviceKey.includes('placeholder')) {
      const apiRes = await fetch(`${RENDER_API_URL}/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const apiData = (await apiRes.json().catch(() => ({}))) as {
        ok?: boolean;
        userId?: string;
        session?: unknown;
        user?: unknown;
        message?: string;
        error?: string;
      };
      if (!apiRes.ok) {
        return NextResponse.json(
          {
            error: apiData.message || apiData.error || 'Registration failed.',
            message: apiData.message || apiData.error || 'Registration failed.',
          },
          { status: apiRes.status }
        );
      }
      return NextResponse.json(apiData);
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanUsername = username.trim().toLowerCase();
    const cleanCountry = (countryCode || 'US').trim().toUpperCase();
    const cleanPhone = (phone || '').trim();
    const supabaseAdmin = createServiceClient(supabaseUrl, serviceKey);

    const findAuthUserByEmail = async (targetEmail: string) => {
      let page = 1;
      const perPage = 200;
      while (page <= 25) {
        const { data: listData, error: listErr } = await supabaseAdmin.auth.admin.listUsers({ page, perPage });
        if (listErr || !listData?.users?.length) break;
        const found = listData.users.find((u) => u.email?.toLowerCase() === targetEmail);
        if (found) return found;
        if (listData.users.length < perPage) break;
        page++;
      }
      return null;
    };

    const { data: existingProfile } = await supabaseAdmin
      .from('profiles')
      .select('id, username')
      .ilike('username', cleanUsername)
      .maybeSingle();

    if (existingProfile) {
      return NextResponse.json(
        { error: 'That competitor username is already taken. Please choose another.' },
        { status: 409 }
      );
    }

    const userMetadata: Record<string, string> = {
      username: cleanUsername,
      display_name: username.trim(),
      country_code: cleanCountry,
      region: cleanCountry,
    };
    if (fullName && fullName.trim()) userMetadata.full_name = fullName.trim();
    if (dateOfBirth && dateOfBirth.trim()) userMetadata.date_of_birth = dateOfBirth.trim();
    if (cleanPhone) userMetadata.phone = cleanPhone;

    let userId: string | undefined;
    let confirmedExisting = false;

    const { data: created, error: createError } = await supabaseAdmin.auth.admin.createUser({
      email: cleanEmail,
      password,
      email_confirm: true,
      user_metadata: userMetadata,
    });

    if (createError) {
      const errMsg = createError.message || '';
      if (
        errMsg.toLowerCase().includes('already') ||
        errMsg.toLowerCase().includes('registered') ||
        errMsg.toLowerCase().includes('exists')
      ) {
        const existingUser = await findAuthUserByEmail(cleanEmail);
        if (existingUser && !existingUser.email_confirmed_at) {
          await supabaseAdmin.auth.admin.updateUserById(existingUser.id, {
            email_confirm: true,
            password,
            user_metadata: userMetadata,
          });
          userId = existingUser.id;
          confirmedExisting = true;
        } else {
          return NextResponse.json(
            { error: 'An account with this email already exists. Please sign in instead.' },
            { status: 409 }
          );
        }
      } else {
        return NextResponse.json(
          { error: toUserFriendlyErrorMessage(errMsg, 'Could not create your account right now. Check your details and try again.') },
          { status: 400 },
        );
      }
    } else {
      userId = created.user?.id;
    }

    if (userId && cleanCountry) {
      await supabaseAdmin
        .from('profiles')
        .update({ region: cleanCountry })
        .eq('id', userId);
    }

    let session: unknown = null;
    let user: unknown = null;
    try {
      const supabaseClient = createServiceClient(supabaseUrl, supabaseAnonKey || serviceKey);
      const { data: signInData } = await supabaseClient.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });
      if (signInData?.session) {
        session = signInData.session;
        user = signInData.user;
      }
    } catch {}

    return NextResponse.json({
      ok: true,
      userId,
      ...(confirmedExisting ? { confirmedExisting: true } : {}),
      ...(session ? { session, user } : {}),
    });
  } catch (err: unknown) {
    const message = toUserFriendlyErrorMessage(
      err,
      'We could not complete your sign-up right now. Please try again.',
    );
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

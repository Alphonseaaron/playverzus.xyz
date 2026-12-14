import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createServiceClient, TypedSupabaseClient } from '@playverzus/db';

@Injectable()
export class AuthService {
  private supabase: TypedSupabaseClient;
  private supabaseAnon: TypedSupabaseClient;

  constructor() {
    const url = process.env.SUPABASE_URL || 'https://vebpkkjerwaaupuahomz.supabase.co';
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || 'placeholder-key';
    const anonKey =
      process.env.SUPABASE_ANON_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      serviceKey;
    this.supabase = createServiceClient(url, serviceKey);
    this.supabaseAnon = createServiceClient(url, anonKey);
  }

  /**
   * Finds a Supabase Auth user by email across pages (never stops at user #200).
   */
  private async findAuthUserByEmail(cleanEmail: string) {
    let page = 1;
    const perPage = 200;
    while (page <= 25) {
      const { data, error } = await this.supabase.auth.admin.listUsers({ page, perPage });
      if (error || !data?.users?.length) break;
      const match = data.users.find((u) => u.email?.toLowerCase() === cleanEmail);
      if (match) return match;
      if (data.users.length < perPage) break;
      page++;
    }
    return null;
  }

  async register(body: {
    email: string;
    password: string;
    username: string;
    fullName?: string;
    dateOfBirth?: string;
    phone?: string;
    countryCode?: string;
    referralCode?: string;
  }) {
    const { email, password, username, fullName, dateOfBirth, phone, countryCode, referralCode } = body;
    if (!email || !password || !username) {
      throw new BadRequestException('Email, username, and password are required.');
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanUsername = username.trim().toLowerCase();
    const cleanCountry = (countryCode || 'US').trim().toUpperCase();
    const cleanPhone = (phone || '').trim();

    // Fail fast on taken username BEFORE calling auth.admin.createUser
    const { data: existingProfile } = await this.supabase
      .from('profiles')
      .select('id, username')
      .ilike('username', cleanUsername)
      .maybeSingle();

    if (existingProfile) {
      throw new ConflictException('That competitor username is already taken. Please choose another.');
    }

    const userMetadata: Record<string, string> = {
      username: cleanUsername,
      display_name: username.trim(),
      country_code: cleanCountry,
      region: cleanCountry,
    };
    if (fullName && fullName.trim()) userMetadata.full_name = fullName.trim();
    if (dateOfBirth && dateOfBirth.trim()) userMetadata.date_of_birth = dateOfBirth.trim();
    // Never store empty string '' into unique profiles.phone column
    if (cleanPhone) userMetadata.phone = cleanPhone;
    if (referralCode && referralCode.trim()) {
      userMetadata.referred_by_code = referralCode.trim().toUpperCase();
    }

    let userId: string | undefined;
    let confirmedExisting = false;

    const { data: created, error: createError } = await this.supabase.auth.admin.createUser({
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
        const existingUser = await this.findAuthUserByEmail(cleanEmail);
        if (existingUser && !existingUser.email_confirmed_at) {
          await this.supabase.auth.admin.updateUserById(existingUser.id, {
            email_confirm: true,
            password,
            user_metadata: userMetadata,
          });
          userId = existingUser.id;
          confirmedExisting = true;
        } else {
          throw new ConflictException('An account with this email already exists. Please sign in instead.');
        }
      } else {
        throw new BadRequestException(errMsg || 'Registration failed.');
      }
    } else {
      userId = created.user?.id;
    }

    if (userId && cleanCountry) {
      await this.supabase
        .from('profiles')
        .update({ region: cleanCountry })
        .eq('id', userId);
    }

    // Issue immediate session right inside /auth/register so clients don't need a second /auth/login round-trip
    let session: unknown = null;
    let user: unknown = null;
    try {
      const { data: signInData } = await this.supabaseAnon.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });
      if (signInData?.session) {
        session = signInData.session;
        user = signInData.user;
      }
    } catch {
      // Non-fatal: client can still fall back to /auth/login
    }

    return {
      ok: true,
      userId,
      ...(confirmedExisting ? { confirmedExisting: true } : {}),
      ...(session ? { session, user } : {}),
    };
  }

  async confirmEmail(email: string) {
    if (!email) {
      throw new BadRequestException('Email is required.');
    }
    const cleanEmail = email.trim().toLowerCase();
    const targetUser = await this.findAuthUserByEmail(cleanEmail);
    if (!targetUser) {
      throw new BadRequestException('User not found.');
    }
    if (!targetUser.email_confirmed_at) {
      await this.supabase.auth.admin.updateUserById(targetUser.id, {
        email_confirm: true,
      });
    }
    return { ok: true, userId: targetUser.id };
  }

  async resolveUsername(username: string) {
    if (!username) {
      throw new BadRequestException('Username is required.');
    }
    const cleanUsername = username.trim().toLowerCase();
    const { data: profile } = await this.supabase
      .from('profiles')
      .select('id, username')
      .ilike('username', cleanUsername)
      .maybeSingle();

    if (!profile) {
      throw new NotFoundException(`No competitor account found with username "${username}".`);
    }

    const { data: userData, error: userError } = await this.supabase.auth.admin.getUserById(profile.id);
    if (userError || !userData?.user?.email) {
      throw new NotFoundException('Could not resolve email for this username.');
    }

    return { email: userData.user.email, userId: profile.id };
  }

  async login(email: string, password?: string) {
    if (!password) {
      // Magic link OTP
      const { data, error } = await this.supabaseAnon.auth.signInWithOtp({ email });
      if (error) throw new UnauthorizedException(error.message);
      return { message: 'OTP sent to email', data };
    }

    const { data, error } = await this.supabaseAnon.auth.signInWithPassword({ email, password });
    if (error && error.message?.toLowerCase().includes('email not confirmed')) {
      const targetUser = await this.findAuthUserByEmail(email.trim().toLowerCase());
      if (targetUser && !targetUser.email_confirmed_at) {
        await this.supabase.auth.admin.updateUserById(targetUser.id, { email_confirm: true });
        const retry = await this.supabaseAnon.auth.signInWithPassword({ email, password });
        if (!retry.error) return retry.data;
        throw new UnauthorizedException(retry.error.message);
      }
    }
    if (error) throw new UnauthorizedException(error.message);
    return data;
  }

  async refresh(refreshToken: string) {
    const { data, error } = await this.supabase.auth.refreshSession({ refresh_token: refreshToken });
    if (error) throw new UnauthorizedException(error.message);
    return data;
  }

  async logout(token: string) {
    await this.supabase.auth.admin.signOut(token);
    return { message: 'Logged out successfully' };
  }
}

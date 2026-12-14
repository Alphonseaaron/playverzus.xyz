import {
  Body,
  Controller,
  Get,
  GoneException,
  Optional,
  Post,
  Query,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { RedisService } from '../redis/redis.service';
import { WalletService } from '../wallet/wallet.service';
import { SupabaseAuthGuard } from '../common/guards/supabase-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser, type AuthUser } from '../common/decorators/current-user.decorator';

@Controller('mpesa')
export class V2MpesaController {
  private readonly activeGateway: 'crossmint' = 'crossmint';

  constructor(
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly walletService?: WalletService,
  ) {}

  private getCrossmintReadiness() {
    const sk = process.env.CROSSMINT_SERVER_API_KEY || '';
    const ck = process.env.NEXT_PUBLIC_CROSSMINT_CLIENT_API_KEY || '';
    const wh = process.env.CROSSMINT_WEBHOOK_SECRET || '';
    const treasury = (process.env.CROSSMINT_TREASURY_ADDRESS || '').trim();
    const explicitEnv = (process.env.CROSSMINT_ENVIRONMENT || '').trim().toLowerCase();
    const serverKeyLive = sk.startsWith('sk_production_');
    const clientKeyLive = ck.startsWith('ck_production_');
    const isStagingForced =
      explicitEnv === 'staging' ||
      sk.startsWith('sk_staging_') ||
      ck.startsWith('ck_staging_');
    const isProd = isStagingForced
      ? false
      : Boolean(
          serverKeyLive ||
            clientKeyLive ||
            explicitEnv === 'production' ||
            process.env.NODE_ENV === 'production',
        );
    const treasuryConfigured = Boolean(
      treasury && treasury !== 'playverzus_master_treasury',
    );
    return {
      configured: Boolean(sk),
      mode: isProd ? 'production' : 'staging',
      serverKeyLive,
      clientKeyLive,
      webhookSecretConfigured: Boolean(wh),
      treasuryConfigured,
      walletRailsReady: Boolean(sk && treasuryConfigured),
    };
  }

  @Get('status')
  async getStatus(@Query('verify') _verify?: string) {
    const crossmint = this.getCrossmintReadiness();
    return {
      activeGateway: 'crossmint',
      configured: crossmint.configured,
      mode: crossmint.mode,
      crossmint,
    };
  }

  @Get('gateway')
  async getGateway(@Query('verify') verify?: string) {
    return this.getStatus(verify);
  }

  @Post('gateway')
  @UseGuards(SupabaseAuthGuard, RolesGuard)
  @Roles('ADMIN', 'SUPER_ADMIN', 'FINANCE_AUDITOR')
  async setGateway(@Body() body: { activeGateway?: string }) {
    if (body?.activeGateway && body.activeGateway !== 'crossmint') {
      throw new BadRequestException(
        'M-PESA is retired. playverzus.xyz runs exclusively on Crossmint Base USDC.',
      );
    }
    try {
      await this.redis?.set('platform:payment_gateway', 'crossmint', 60 * 60 * 24 * 365);
    } catch {}
    return {
      ok: true,
      activeGateway: 'crossmint',
      crossmint: this.getCrossmintReadiness(),
    };
  }

  @Get('check-status')
  async checkStatus() {
    throw new GoneException(
      'M-PESA is retired. Use Direct Base USDC deposits via Crossmint in Cashier.',
    );
  }

  @Post('stk-push')
  @UseGuards(SupabaseAuthGuard)
  async stkPush(@CurrentUser() _user: AuthUser, @Body() _body: any) {
    throw new GoneException(
      'M-PESA deposits are retired. Use your Base USDC deposit address in Cashier.',
    );
  }

  @Post('payout')
  @UseGuards(SupabaseAuthGuard)
  async payout(@CurrentUser() _user: AuthUser, @Body() _body: any) {
    throw new GoneException(
      'M-PESA payouts are retired. Withdraw USDC directly to your Base wallet address in Cashier.',
    );
  }
}

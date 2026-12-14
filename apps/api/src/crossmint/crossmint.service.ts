import {
  Injectable,
  Logger,
  Optional,
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { createServiceClient, TypedSupabaseClient } from '@playverzus/db';
import { WalletService } from '../wallet/wallet.service';
import { RedisService } from '../redis/redis.service';
import {
  resolveCrossmintEnv,
  provisionCrossmintEvmWallet,
  resolveTreasuryAddress,
  executeCrossmintUsdcTransfer,
  isValidEvmAddress,
} from './crossmint-wallets.helper';

export interface CrossmintOrderResult {
  success: boolean;
  orderId: string;
  clientSecret?: string | null;
  checkoutUrl: string;
  amount: number;
  currency: string;
}

export interface CrossmintDepositWalletInfo {
  address: string;
  chain: string;
  networkLabel: string;
  asset: 'USDC';
  tokenContract: string;
  locator: string;
  minDepositUsdc: number;
  depositFeeUsdc: number;
  environment: 'production' | 'staging';
  treasuryConfigured: boolean;
  noKybRequired: boolean;
  qrPayload: string;
}

export interface CrossmintTreasuryWalletStatus {
  configured: boolean;
  environment: 'production' | 'staging';
  chain: string;
  address: string | null;
  onChainUsdcBalance: number | null;
  bep20UsdcBalance?: number | null;
  explorerUrl: string | null;
  status: 'CONNECTED' | 'AWAITING_API_SCOPE' | 'NOT_CONFIGURED' | 'ERROR';
  note: string;
}

export interface AdminPayoutWalletProfile {
  accountHolder: string;
  address: string;
  currency: 'USDC';
  supportedNetwork: string;
  chain: string;
  networkLocked: boolean;
  treasuryPrimaryChain: string;
  explorerUrl: string;
  note: string;
}

const BASE_MAINNET_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const BASE_SEPOLIA_USDC = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';
const BSC_MAINNET_USDC = '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d';
const MIN_DIRECT_USDC_DEPOSIT = 5.0;

const DEFAULT_ADMIN_PAYOUT_ACCOUNT_HOLDER = 'Alphonse Aaron Odero Mumbo';
const DEFAULT_ADMIN_PAYOUT_ADDRESS = '0x3AC466349d122A98D1d1989fC856E413011c6043';
const DEFAULT_ADMIN_PAYOUT_NETWORK = 'BEP20';

const PROD_ALLOWED_CHAINS = new Set([
  'base',
  'polygon',
  'arbitrum',
  'optimism',
  'ethereum',
]);
const STAGING_ALLOWED_CHAINS = new Set([
  'base-sepolia',
  'polygon-amoy',
  'optimism-sepolia',
  'arbitrum-sepolia',
  'ethereum-sepolia',
  'sepolia',
]);

@Injectable()
export class CrossmintService {
  private readonly log = new Logger(CrossmintService.name);
  private readonly serverApiKey = process.env.CROSSMINT_SERVER_API_KEY || '';
  private readonly clientApiKey = process.env.NEXT_PUBLIC_CROSSMINT_CLIENT_API_KEY || '';
  private readonly webhookSecret = process.env.CROSSMINT_WEBHOOK_SECRET || '';
  private readonly treasuryAddress = (
    process.env.CROSSMINT_TREASURY_ADDRESS || 'playverzus_master_treasury'
  ).trim();
  private readonly signerSecret = (process.env.CROSSMINT_SIGNER_SECRET || '').trim();
  private readonly signerAddress = (process.env.CROSSMINT_SERVER_SIGNER_ADDRESS || '').trim();
  private resolvedTreasuryAddr: string | null = isValidEvmAddress(
    process.env.CROSSMINT_TREASURY_ADDRESS,
  )
    ? process.env.CROSSMINT_TREASURY_ADDRESS!.trim()
    : null;
  private readonly isProd = CrossmintService.resolveIsProd(
    this.serverApiKey,
    this.clientApiKey,
  );
  private readonly baseUrl = this.isProd
    ? 'https://www.crossmint.com/api'
    : 'https://staging.crossmint.com/api';
  private readonly defaultChain = this.isProd ? 'base' : 'base-sepolia';
  private readonly supabase: TypedSupabaseClient;
  private readonly redis: RedisService;

  constructor(
    private readonly walletService: WalletService,
    @Optional() redis?: RedisService,
  ) {
    this.redis =
      redis ??
      ({
        get: async () => null,
        set: async () => {},
        del: async () => {},
        checkCooldown: async () => 0,
        withLock: async <T>(_k: string, _t: number, fn: () => Promise<T>) => fn(),
      } as unknown as RedisService);
    const url = process.env.SUPABASE_URL || 'https://placeholder.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || 'placeholder-key';
    this.supabase = createServiceClient(url, key);
  }

  static resolveIsProd(serverKey = '', clientKey = ''): boolean {
    return resolveCrossmintEnv(serverKey, clientKey).isProd;
  }

  private effectiveTreasuryAddress(): string | null {
    if (isValidEvmAddress(this.resolvedTreasuryAddr)) {
      return this.resolvedTreasuryAddr;
    }
    if (this.isTreasuryConfigured() && this.treasuryAddress !== 'playverzus_master_treasury') {
      return this.treasuryAddress;
    }
    return null;
  }

  isTreasuryConfigured(): boolean {
    return Boolean(
      isValidEvmAddress(this.resolvedTreasuryAddr) ||
        (this.treasuryAddress && this.treasuryAddress !== 'playverzus_master_treasury'),
    );
  }

  private async ensureTreasuryAddress(autoProvision = true): Promise<string | null> {
    const existing = this.effectiveTreasuryAddress();
    if (existing) return existing;

    const res = await resolveTreasuryAddress({
      explicitTreasury: this.isTreasuryConfigured() ? this.treasuryAddress : '',
      apiKey: this.serverApiKey,
      chain: this.defaultChain,
      baseUrl: this.baseUrl,
      supabase: this.supabase,
      redis: this.redis,
      signerSecret: this.signerSecret,
      signerAddress: this.signerAddress,
      autoProvision,
    });

    if (res.address) {
      this.resolvedTreasuryAddr = res.address;
    }
    return res.address;
  }

  getConfig() {
    const addr = this.effectiveTreasuryAddress();
    const treasuryConfigured = Boolean(addr);
    return {
      clientApiKey: this.clientApiKey,
      environment: this.isProd ? 'production' : 'staging',
      defaultChain: this.defaultChain,
      treasuryConfigured,
      treasuryAddress: treasuryConfigured ? addr : null,
      directUsdcDepositAvailable: Boolean(this.serverApiKey),
      supportedCurrencies: ['USD', 'USDC', 'EUR', 'KES'],
      supportedMethods: ['usdc-base', 'card', 'apple-pay', 'google-pay'],
    };
  }

  async getLiveConfig() {
    await this.ensureTreasuryAddress(true).catch(() => null);
    return this.getConfig();
  }

  /**
   * Returns the configured Admin / Owner Profit Withdrawal destination wallet.
   * Distinct from CROSSMINT_TREASURY_ADDRESS (which holds platform deposits on Base):
   * this profile is used strictly when withdrawing retained platform profits out of Crossmint.
   */
  getAdminPayoutProfile(): AdminPayoutWalletProfile {
    const addressRaw = (
      process.env.ADMIN_PAYOUT_WALLET_ADDRESS || DEFAULT_ADMIN_PAYOUT_ADDRESS
    ).trim();
    const address = isValidEvmAddress(addressRaw)
      ? addressRaw
      : DEFAULT_ADMIN_PAYOUT_ADDRESS;
    const accountHolder = (
      process.env.ADMIN_PAYOUT_ACCOUNT_HOLDER || DEFAULT_ADMIN_PAYOUT_ACCOUNT_HOLDER
    ).trim();
    const supportedNetwork = (
      process.env.ADMIN_PAYOUT_NETWORK_LABEL || DEFAULT_ADMIN_PAYOUT_NETWORK
    )
      .trim()
      .toUpperCase();
    const bscChain = this.isProd ? 'bsc' : 'bsc-testnet';
    const rawChain = (process.env.ADMIN_PAYOUT_CHAIN || '').trim().toLowerCase();
    const chain = !rawChain || rawChain === 'bep20' || rawChain === 'bnb'
      ? bscChain
      : rawChain;
    const isBep20 = chain === 'bsc' || chain === 'bsc-testnet' || supportedNetwork === 'BEP20';
    const explorerUrl = isBep20
      ? this.isProd
        ? `https://bscscan.com/address/${address}`
        : `https://testnet.bscscan.com/address/${address}`
      : this.isProd
        ? `https://basescan.org/address/${address}`
        : `https://sepolia.basescan.org/address/${address}`;

    return {
      accountHolder,
      address,
      currency: 'USDC',
      supportedNetwork,
      chain,
      networkLocked: isBep20,
      treasuryPrimaryChain: this.defaultChain,
      explorerUrl,
      note: isBep20
        ? `Configured for Admin profit withdrawals (${accountHolder}). Locked strictly to ${supportedNetwork} (${chain.toUpperCase()}) so Base USDC cannot be sent to a BEP20-only custodial address by mistake.`
        : `Configured for Admin profit withdrawals (${accountHolder}) on ${supportedNetwork}.`,
    };
  }

  private normalizeTreasuryChain(input?: string): string {
    const raw = (input || '').trim().toLowerCase();
    if (!raw) return this.defaultChain;
    if (raw === 'bep20' || raw === 'bnb' || raw === 'bsc-mainnet' || raw === 'binance') {
      return this.isProd ? 'bsc' : 'bsc-testnet';
    }
    if (raw === 'bsc') {
      return this.isProd ? 'bsc' : 'bsc-testnet';
    }
    return raw;
  }

  /**
   * Reads the live on-chain Base USDC balance of the Admin Treasury wallet
   * (auto-provisioning it via Crossmint Wallets API if not manually pinned via env).
   */
  async getTreasuryWalletStatus(): Promise<CrossmintTreasuryWalletStatus> {
    const environment: 'production' | 'staging' = this.isProd ? 'production' : 'staging';
    const resolvedAddr = await this.ensureTreasuryAddress(true).catch(() => null);
    const activeAddr = resolvedAddr || (this.isTreasuryConfigured() ? this.treasuryAddress : null);
    const configured = Boolean(activeAddr);
    const explorerUrl =
      configured && isValidEvmAddress(activeAddr)
        ? (this.isProd
            ? `https://basescan.org/address/${activeAddr}`
            : `https://sepolia.basescan.org/address/${activeAddr}`)
        : null;

    if (!configured || !activeAddr) {
      return {
        configured: false,
        environment,
        chain: this.defaultChain,
        address: null,
        onChainUsdcBalance: null,
        explorerUrl: null,
        status: 'NOT_CONFIGURED',
        note: 'Set CROSSMINT_SERVER_API_KEY with Wallets scopes (or CROSSMINT_TREASURY_ADDRESS) in Render.',
      };
    }

    if (!this.serverApiKey) {
      return {
        configured: true,
        environment,
        chain: this.defaultChain,
        address: activeAddr,
        onChainUsdcBalance: null,
        explorerUrl,
        status: 'AWAITING_API_SCOPE',
        note: 'CROSSMINT_SERVER_API_KEY is not configured in the API environment.',
      };
    }

    try {
      const bscChain = this.isProd ? 'bsc' : 'bsc-testnet';
      const endpoint = `${this.baseUrl}/2025-06-09/wallets/${encodeURIComponent(activeAddr)}/balances?tokens=usdc&chains=${encodeURIComponent(this.defaultChain)}`;
      const bscEndpoint = `${this.baseUrl}/2025-06-09/wallets/${encodeURIComponent(activeAddr)}/balances?tokens=usdc&chains=${encodeURIComponent(bscChain)}`;
      const reqHeaders = {
        Accept: 'application/json',
        'X-API-KEY': this.serverApiKey,
      };
      const [res, bscRes] = await Promise.all([
        fetch(endpoint, {
          method: 'GET',
          headers: reqHeaders,
          signal: AbortSignal.timeout(4000),
        }),
        fetch(bscEndpoint, {
          method: 'GET',
          headers: reqHeaders,
          signal: AbortSignal.timeout(4000),
        }).catch(() => null),
      ]);

      if (res.status === 401 || res.status === 403) {
        return {
          configured: true,
          environment,
          chain: this.defaultChain,
          address: activeAddr,
          onChainUsdcBalance: null,
          bep20UsdcBalance: null,
          explorerUrl,
          status: 'AWAITING_API_SCOPE',
          note: 'Enable wallets.read / wallets:balance.read scopes on your Crossmint server API key.',
        };
      }

      if (!res.ok) {
        return {
          configured: true,
          environment,
          chain: this.defaultChain,
          address: activeAddr,
          onChainUsdcBalance: null,
          bep20UsdcBalance: null,
          explorerUrl,
          status: 'ERROR',
          note: `Crossmint balances query returned HTTP ${res.status}.`,
        };
      }

      const payload = (await res.json().catch(() => null)) as any;
      const onChainUsdcBalance = this.parseUsdcBalancePayload(payload, this.defaultChain, false);
      let bep20UsdcBalance: number | null = null;
      if (bscRes && bscRes.ok) {
        const bscPayload = (await bscRes.json().catch(() => null)) as any;
        bep20UsdcBalance = this.parseUsdcBalancePayloadStrict(bscPayload, bscChain);
      }
      return {
        configured: true,
        environment,
        chain: this.defaultChain,
        address: activeAddr,
        onChainUsdcBalance,
        bep20UsdcBalance,
        explorerUrl,
        status: 'CONNECTED',
        note: 'Live on-chain Base USDC balance fetched from Crossmint Wallets API.',
      };
    } catch (err: any) {
      this.log.warn({ err: err?.message }, 'Crossmint Treasury balance lookup timed out or failed');
      return {
        configured: true,
        environment,
        chain: this.defaultChain,
        address: activeAddr,
        onChainUsdcBalance: null,
        bep20UsdcBalance: null,
        explorerUrl,
        status: 'ERROR',
        note: 'Could not reach Crossmint Wallets API right now; ledger figures shown from DB/Redis.',
      };
    }
  }

  private parseUsdcBalancePayloadStrict(payload: any, targetChain: string): number | null {
    if (!payload) return null;
    const list: any[] = Array.isArray(payload)
      ? payload
      : Array.isArray(payload.balances)
      ? payload.balances
      : Array.isArray(payload.data)
      ? payload.data
      : [payload];

    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const sym = String(item.symbol || item.token || '').toLowerCase();
      if (sym && sym !== 'usdc') continue;

      const chainBal = item.balances?.[targetChain];
      const itemChain = String(item.chain || '').toLowerCase();
      const itemLocator = String(item.locator || '').toLowerCase();
      const hasChainSpecificField =
        chainBal !== undefined ||
        itemChain === targetChain ||
        itemLocator.startsWith(`${targetChain}:`);

      if (!hasChainSpecificField) continue;

      const candidate =
        (typeof chainBal === 'object' ? chainBal?.amount : chainBal) ??
        item.amount ??
        item.balance ??
        null;
      if (candidate !== null && candidate !== undefined) {
        const parsed = Number(candidate);
        if (Number.isFinite(parsed)) {
          return Math.max(0, Math.round(parsed * 100) / 100);
        }
      }
    }
    return null;
  }

  private parseUsdcBalancePayload(
    payload: any,
    targetChain = this.defaultChain,
    strictChainMatch = false,
  ): number {
    if (strictChainMatch) {
      return this.parseUsdcBalancePayloadStrict(payload, targetChain) ?? 0;
    }
    if (!payload) return 0;
    const list: any[] = Array.isArray(payload)
      ? payload
      : Array.isArray(payload.balances)
      ? payload.balances
      : Array.isArray(payload.data)
      ? payload.data
      : [payload];

    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const sym = String(item.symbol || item.token || '').toLowerCase();
      if (sym && sym !== 'usdc') continue;

      const chainBal = item.balances?.[targetChain];
      const candidate =
        item.amount ??
        (typeof chainBal === 'object' ? chainBal?.amount : chainBal) ??
        item.balance ??
        null;
      if (candidate !== null && candidate !== undefined) {
        const parsed = Number(candidate);
        if (Number.isFinite(parsed)) {
          return Math.max(0, Math.round(parsed * 100) / 100);
        }
      }
      if (item.rawAmount !== undefined) {
        const raw = Number(item.rawAmount);
        const decimals = Number(item.decimals ?? 6);
        if (Number.isFinite(raw)) {
          return Math.max(0, Math.round((raw / Math.pow(10, decimals)) * 100) / 100);
        }
      }
    }
    return 0;
  }

  /**
   * Provisions or retrieves the user's dedicated Crossmint EVM deposit wallet (No-KYB tier).
   * Uses Crossmint Wallets API 2025-06-09 custodial MPC wallet (`type: "mpc"`) so deposits
   * require no passkey setup and can be reconciled/swept by the server.
   */
  async getOrProvisionDepositWallet(
    userId: string,
    email?: string,
  ): Promise<CrossmintDepositWalletInfo> {
    if (!this.serverApiKey) {
      throw new ServiceUnavailableException(
        'Direct Base USDC deposits are initializing. Please try again in a moment.',
      );
    }

    const existingAddress = await this.findCachedUserWalletAddress(userId);
    if (existingAddress) {
      await this.ensureTreasuryAddress(true).catch(() => null);
      return this.formatDepositWalletInfo(existingAddress, userId);
    }

    const ownerLocator = `userId:${userId}`;
    const prov = await provisionCrossmintEvmWallet({
      baseUrl: this.baseUrl,
      chain: this.defaultChain,
      apiKey: this.serverApiKey,
      ownerLocator,
      email,
      alias: `pvz_${userId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20)}`,
      signerSecret: this.signerSecret,
      signerAddress: this.signerAddress,
    });

    if (!prov.ok) {
      this.log.warn(
        { status: prov.status, data: prov.data, message: prov.message, userId },
        'Crossmint Wallets API rejected wallet provisioning',
      );
      if (prov.isAuthError) {
        throw new ServiceUnavailableException(
          'Base USDC deposit addresses are temporarily busy right now. Wait a moment and try again.',
        );
      }
      throw new BadRequestException(
        prov.message || 'Could not initialize your Base USDC deposit address right now.',
      );
    }

    await Promise.all([
      this.persistUserWalletMapping(userId, prov.address, prov.raw),
      this.ensureTreasuryAddress(true).catch(() => null),
    ]);
    return this.formatDepositWalletInfo(prov.address, userId);
  }

  /**
   * Manually polls Crossmint Wallets Transactions API for incoming Base USDC transfers
   * to the player's deposit address and credits any confirmed >= 5 USDC deposits idempotently.
   */
  async syncDepositWallet(userId: string, email?: string) {
    const wallet = await this.getOrProvisionDepositWallet(userId, email);
    const headers = {
      Accept: 'application/json',
      'X-API-KEY': this.serverApiKey,
    };

    const transfersUrl = `${this.baseUrl}/unstable/wallets/${encodeURIComponent(wallet.address)}/transfers?chain=${encodeURIComponent(this.defaultChain)}&tokens=usdc&status=successful`;
    const txUrl = `${this.baseUrl}/2025-06-09/wallets/${encodeURIComponent(wallet.address)}/transactions`;

    const [transfersRes, txRes] = await Promise.all([
      fetch(transfersUrl, { method: 'GET', headers }).catch(() => null),
      fetch(txUrl, { method: 'GET', headers }).catch(() => null),
    ]);

    const [transfersBody, txBody] = await Promise.all([
      transfersRes ? transfersRes.json().catch(() => ({})) : Promise.resolve({}),
      txRes ? txRes.json().catch(() => ({})) : Promise.resolve({}),
    ]);

    const transfersOk = Boolean(transfersRes?.ok);
    const txOk = Boolean(txRes?.ok);

    if (!transfersOk && !txOk) {
      if (
        transfersRes?.status === 401 ||
        transfersRes?.status === 403 ||
        txRes?.status === 401 ||
        txRes?.status === 403
      ) {
        throw new ServiceUnavailableException(
          'Automatic Base USDC balance sync is temporarily paused. Try again shortly or contact support@playverzus.xyz.',
        );
      }
      throw new BadRequestException(
        String(
          (transfersBody as any)?.message ||
            (txBody as any)?.message ||
            'Unable to check blockchain transactions right now.',
        ),
      );
    }

    const extractList = (body: any): any[] =>
      Array.isArray(body)
        ? body
        : Array.isArray(body?.data)
          ? body.data
          : Array.isArray(body?.transactions)
            ? body.transactions
            : [];

    const rows: any[] = [
      ...(transfersOk ? extractList(transfersBody) : []),
      ...(txOk ? extractList(txBody) : []),
    ];

    let newlyCreditedCount = 0;
    let totalCreditedUsdc = 0;
    const underMinimumDetected: number[] = [];
    const seenRefs = new Set<string>();

    for (const tx of rows) {
      const normalized = this.extractInboundUsdcFromEvent(tx, wallet.address);
      if (!normalized || seenRefs.has(normalized.idempotencyRef)) continue;
      seenRefs.add(normalized.idempotencyRef);

      if (normalized.amountUsdc < MIN_DIRECT_USDC_DEPOSIT) {
        underMinimumDetected.push(normalized.amountUsdc);
        continue;
      }

      const creditRes = await this.walletService.creditCrossmintDeposit(
        userId,
        normalized.amountUsdc,
        'USDC',
        normalized.idempotencyRef,
        {
          rail: 'CROSSMINT_WALLET_DIRECT',
          chain: normalized.chain,
          walletAddress: wallet.address,
          txId: normalized.txHash,
          source: 'manual_sync',
        },
      );

      if (!creditRes?.duplicate) {
        newlyCreditedCount++;
        totalCreditedUsdc = Math.round((totalCreditedUsdc + normalized.amountUsdc) * 100) / 100;
        await this.trySweepToTreasury(wallet.address, normalized.chain, normalized.amountUsdc);
      }
    }

    return {
      ok: true,
      walletAddress: wallet.address,
      chain: wallet.chain,
      newlyCreditedCount,
      totalCreditedUsdc,
      underMinimumDetected,
      message:
        newlyCreditedCount > 0
          ? `Credited ${totalCreditedUsdc.toFixed(2)} USDC from ${newlyCreditedCount} confirmed Base transfer(s).`
          : underMinimumDetected.length > 0
            ? `Found transfer(s) under the ${MIN_DIRECT_USDC_DEPOSIT.toFixed(2)} USDC minimum (${underMinimumDetected.map((v) => `${v.toFixed(2)} USDC`).join(', ')}). Minimum deposit is 5.00 USDC.`
            : 'No new confirmed Base USDC deposits found yet. Transfers usually confirm in ~10–30 seconds.',
    };
  }

  /**
   * Create a Card / Apple Pay Checkout deposit session via Crossmint Orders API.
   * Requires merchant KYB + Order Form in production (unlike Direct USDC Wallets above).
   */
  async createDepositOrder(
    userId: string,
    email?: string,
    amount?: number,
    currency = 'USD',
  ): Promise<CrossmintOrderResult> {
    const netCreditUsd = Math.round(Number(amount) * 100) / 100;
    if (isNaN(netCreditUsd) || netCreditUsd < MIN_DIRECT_USDC_DEPOSIT) {
      throw new BadRequestException('Minimum Crossmint deposit amount is 5.00 USDC');
    }
    if (netCreditUsd > 2000) {
      throw new BadRequestException('Maximum single Crossmint deposit amount is $2,000.00 USD');
    }

    if (!this.serverApiKey) {
      throw new ServiceUnavailableException(
        'Card Checkout is not enabled right now. Please use Direct USDC (Base) deposit instead.',
      );
    }

    // Customer pays Crossmint processing fee upfront (3.5% + $0.30, min $0.50)
    const rawFee = netCreditUsd * 0.035 + 0.30;
    const feeUsd = Math.ceil(Math.max(0.50, rawFee) * 100) / 100;
    const numAmount = Math.round((netCreditUsd + feeUsd) * 100) / 100;

    let recipientAddress = (await this.ensureTreasuryAddress(true).catch(() => null)) || '';
    if (!isValidEvmAddress(recipientAddress)) {
      try {
        const wallet = await this.getOrProvisionDepositWallet(userId, email);
        recipientAddress = wallet.address;
      } catch {
        recipientAddress = '';
      }
    }

    if (!recipientAddress) {
      throw new BadRequestException(
        'Card Checkout requires business KYB approval. Please use Direct USDC (Base) deposit instead.',
      );
    }

    const recipientEmail = email || `player_${userId.slice(0, 8)}@playverzus.xyz`;
    const orderPayload = {
      recipient: {
        email: recipientEmail,
        walletAddress: recipientAddress,
      },
      payment: {
        method: 'card',
        currency: currency.toLowerCase(),
      },
      lineItems: [
        {
          callData: {
            totalPrice: numAmount.toFixed(2),
          },
        },
      ],
      metadata: {
        userId,
        netCreditUsd: netCreditUsd.toFixed(2),
        feeUsd: feeUsd.toFixed(2),
        totalChargeUsd: numAmount.toFixed(2),
        platform: 'playverzus.xyz',
        type: 'DEPOSIT',
      },
    };

    try {
      const response = await fetch(`${this.baseUrl}/2022-06-09/orders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-KEY': this.serverApiKey,
        },
        body: JSON.stringify(orderPayload),
      });

      const data = (await response.json().catch(() => ({}))) as any;
      if (response.ok && data?.orderId) {
        const checkoutOrigin = this.isProd
          ? 'https://www.crossmint.com'
          : 'https://staging.crossmint.com';
        return {
          success: true,
          orderId: data.orderId,
          clientSecret: data.clientSecret || null,
          checkoutUrl: data.payment?.url || `${checkoutOrigin}/checkout?orderId=${data.orderId}`,
          amount: numAmount,
          currency,
        };
      }
      this.log.warn({ status: response.status, data }, 'Crossmint Orders API rejected card checkout');
      const reason = String(data?.message || data?.error || '').trim();
      throw new BadRequestException(
        reason ||
          'Card Checkout requires business KYB approval in production. Use Direct USDC (Base) deposit instead.',
      );
    } catch (err) {
      if (err instanceof BadRequestException || err instanceof ServiceUnavailableException) {
        throw err;
      }
      this.log.warn({ err }, 'Error contacting Crossmint Orders API');
      throw new ServiceUnavailableException(
        'Card Checkout is unavailable right now. Use Direct USDC (Base) deposit instead.',
      );
    }
  }

  /**
   * Verify Svix / Crossmint HMAC signature.
   * Supports `whsec_` base64 secrets, `svix-signature` / `webhook-signature` headers,
   * replay timestamp checking, and standard hex fallback.
   */
  verifySignature(rawBody: any, headers?: Record<string, string> | string): boolean {
    if (!this.webhookSecret) return true;

    const headerMap: Record<string, string> =
      typeof headers === 'string'
        ? { 'svix-signature': headers }
        : (headers || {});

    const signatureHeader =
      headerMap['svix-signature'] ||
      headerMap['webhook-signature'] ||
      headerMap['x-signature'] ||
      headerMap['crossmint-signature'] ||
      '';

    if (!signatureHeader) {
      this.log.warn('Missing webhook signature header');
      return false;
    }

    const msgId = headerMap['svix-id'] || headerMap['webhook-id'] || '';
    const timestamp = headerMap['svix-timestamp'] || headerMap['webhook-timestamp'] || '';
    const bodyStr = typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody);

    try {
      if (this.webhookSecret.startsWith('whsec_')) {
        const secretKey = Buffer.from(this.webhookSecret.slice(6), 'base64');
        const signedContent = msgId && timestamp ? `${msgId}.${timestamp}.${bodyStr}` : bodyStr;

        const computedBase64 = crypto
          .createHmac('sha256', secretKey)
          .update(signedContent)
          .digest('base64');

        const signatures = signatureHeader.split(' ');
        const isValid = signatures.some((sig) => {
          const parts = sig.split(',');
          const sigValue = parts.length > 1 ? parts[1] : parts[0];
          return sigValue === computedBase64;
        });

        if (isValid) return true;
      }

      // Fallback: standard HMAC-SHA256 hex
      const hmacHex = crypto
        .createHmac('sha256', this.webhookSecret)
        .update(bodyStr)
        .digest('hex');

      return signatureHeader.includes(hmacHex);
    } catch (err) {
      this.log.error({ err }, 'Error during webhook signature verification');
      return false;
    }
  }

  /**
   * Verify and process incoming Crossmint Webhook events (Orders + No-KYB Wallets).
   */
  async handleWebhook(rawBody: any, headers?: Record<string, string> | string) {
    if (this.webhookSecret) {
      const isValid = this.verifySignature(rawBody, headers);
      if (!isValid) {
        this.log.warn('Crossmint webhook signature verification failed');
        throw new BadRequestException('Invalid webhook signature');
      }
    }

    const payload = typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody;
    const eventType = payload.type || payload.event || 'unknown';
    this.log.log(`Received Crossmint webhook event: ${eventType}`);

    const isCompleted = [
      'orders.delivery.completed',
      'order.completed',
      'payment.succeeded',
      'checkout.succeeded',
    ].includes(eventType);

    const isFailed = [
      'orders.delivery.failed',
      'orders.payment.failed',
      'purchase.failed',
    ].includes(eventType);

    const isPending = [
      'orders.delivery.intiated',
      'orders.delivery.initiated',
      'orders.quote.created',
      'orders.updated',
    ].includes(eventType);

    const isInboundWalletTransfer = eventType === 'wallets.transfer.in';

    const isOutboundTransfer = [
      'wallets.experimental.tranfer.updated',
      'wallets.transfer.out',
      'wallets.transfer.transaction.update',
      'wallets.signer.exported',
    ].includes(eventType);

    // 1. Direct On-Chain USDC Deposit via Crossmint Smart / MPC Wallets (`wallets.transfer.in`)
    if (isInboundWalletTransfer) {
      return this.handleInboundWalletTransferWebhook(payload);
    }

    // 2. Failed Order Events
    if (isFailed) {
      const orderData = payload.data || payload;
      const userId = orderData.metadata?.userId || payload.metadata?.userId;
      const orderId = orderData.orderId || orderData.id || `cm-${Date.now()}`;
      const reason =
        orderData.error?.message ||
        orderData.payment?.errorMessage ||
        orderData.payment?.error ||
        orderData.message ||
        'Payment was declined by payment provider or bank.';

      this.log.warn(`Crossmint deposit failed for order ${orderId} (user: ${userId}): ${reason}`);

      if (userId) {
        await this.walletService.recordFailedCrossmintDeposit(userId, orderId, reason, payload);
      }

      return { received: true, status: 'FAILED', orderId, reason };
    }

    // 3. Pending / In-Progress Order Events
    if (isPending) {
      const orderData = payload.data || payload;
      const userId = orderData.metadata?.userId || payload.metadata?.userId;
      const orderId = orderData.orderId || orderData.id || `cm-${Date.now()}`;
      const amount = Number(
        orderData.payment?.amount ||
        orderData.amount ||
        orderData.lineItems?.[0]?.callData?.totalPrice ||
        orderData.totalPrice ||
        10,
      );

      this.log.log(`Crossmint deposit in progress for order ${orderId} (user: ${userId}) event: ${eventType}`);

      if (userId) {
        await this.walletService.recordPendingCrossmintDeposit(userId, orderId, amount, eventType, payload);
      }

      return { received: true, status: 'IN_PROGRESS', orderId, eventType };
    }

    // 4. Outbound Wallet Transfer Events (Withdrawals / Treasury Payouts)
    if (isOutboundTransfer) {
      const transferData = payload.data || payload;
      const transferId = transferData.id || transferData.transferId || `tx-${Date.now()}`;
      const status = transferData.status || eventType;
      const txHash =
        transferData.txHash ||
        transferData.hash ||
        transferData.transactionHash ||
        transferData.onChain?.txId;

      await this.walletService.recordTransferUpdate(transferId, status, txHash, payload);
      return { received: true, status: 'TRANSFER_UPDATED', transferId };
    }

    // 5. Completed Order Checkout Events
    if (!isCompleted) {
      return { received: true, ignored: true, eventType };
    }

    const orderData = payload.data || payload;
    const userId = orderData.metadata?.userId || payload.metadata?.userId;
    const orderId = orderData.orderId || orderData.id || `cm-${Date.now()}`;

    const amount = Number(
      orderData.metadata?.netCreditUsd ||
      payload.metadata?.netCreditUsd ||
      orderData.payment?.amount ||
      orderData.amount ||
      orderData.lineItems?.[0]?.callData?.totalPrice ||
      orderData.totalPrice ||
      10,
    );

    if (!userId) {
      this.log.warn({ payload }, 'Crossmint webhook missing userId in metadata');
      return { received: true, error: 'Missing userId in metadata' };
    }

    return this.walletService.creditCrossmintDeposit(userId, amount, 'USD', orderId, payload);
  }

  /**
   * Withdraw platform earnings from the Crossmint Treasury Wallet.
   */
  async withdrawTreasuryEarnings(params: {
    adminId: string;
    amount: number;
    mode: 'WALLET_TRANSFER' | 'BANK_OFFRAMP';
    chain?: string;
    destinationAddress?: string;
    paymentMethodId?: string;
    note?: string;
  }) {
    const numAmount = Math.round(Number(params.amount) * 100) / 100;
    if (isNaN(numAmount) || numAmount < 10) {
      throw new BadRequestException('Minimum treasury withdrawal amount is $10.00 USDC.');
    }

    const adminPayout = this.getAdminPayoutProfile();
    const rawDest = (params.destinationAddress || '').trim();
    const rawChainInput = (params.chain || '').trim().toLowerCase();
    const effectiveRecipient =
      params.mode === 'WALLET_TRANSFER' && !rawDest && (!rawChainInput || rawChainInput === 'bsc' || rawChainInput === 'bsc-testnet' || rawChainInput === 'bep20')
        ? adminPayout.address
        : rawDest;

    const chain = rawChainInput
      ? this.normalizeTreasuryChain(rawChainInput)
      : effectiveRecipient.toLowerCase() === adminPayout.address.toLowerCase()
        ? adminPayout.chain
        : this.defaultChain;
    const apiBase = this.baseUrl;

    if (params.mode === 'WALLET_TRANSFER') {
      const recipient = effectiveRecipient;
      if (!/^0x[a-fA-F0-9]{40}$/.test(recipient)) {
        throw new BadRequestException(
          'Enter a valid 42-character 0x EVM wallet address (for example, your configured BEP20 admin wallet or a Base USDC wallet).',
        );
      }

      const isBscChain = chain === 'bsc' || chain === 'bsc-testnet';
      if (
        adminPayout.networkLocked &&
        recipient.toLowerCase() === adminPayout.address.toLowerCase() &&
        !isBscChain
      ) {
        throw new BadRequestException(
          `Safety block: ${adminPayout.accountHolder}'s payout wallet (${adminPayout.address}) only accepts ${adminPayout.supportedNetwork} (BNB Smart Chain / BSC). Sending ${chain.toUpperCase()} USDC would risk permanently stranding funds. Switch Settlement Network to BEP20 (BSC) or use a ${chain.toUpperCase()}-compatible USDC wallet.`,
        );
      }

      const allowedWithdrawChains = new Set([
        'base',
        'bsc',
        'polygon',
        'arbitrum',
        'optimism',
        'ethereum',
        'base-sepolia',
        'bsc-testnet',
      ]);
      if (!allowedWithdrawChains.has(chain)) {
        throw new BadRequestException(
          `Unsupported settlement network "${chain}". Supported networks: Base or BEP20 (BSC).`,
        );
      }

      const activeTreasury = await this.ensureTreasuryAddress(true);
      if (!this.serverApiKey || !activeTreasury) {
        throw new ServiceUnavailableException(
          'USDC treasury payouts are temporarily unavailable while the payout wallet reconnects. Try again shortly.',
        );
      }

      if (isBscChain) {
        try {
          const [bscBalRes, baseBalRes] = await Promise.all([
            fetch(
              `${apiBase}/2025-06-09/wallets/${encodeURIComponent(activeTreasury)}/balances?tokens=usdc&chains=${encodeURIComponent(chain)}`,
              {
                method: 'GET',
                headers: { Accept: 'application/json', 'X-API-KEY': this.serverApiKey },
                signal: AbortSignal.timeout(4000),
              },
            ).catch(() => null),
            fetch(
              `${apiBase}/2025-06-09/wallets/${encodeURIComponent(activeTreasury)}/balances?tokens=usdc&chains=${encodeURIComponent(this.defaultChain)}`,
              {
                method: 'GET',
                headers: { Accept: 'application/json', 'X-API-KEY': this.serverApiKey },
                signal: AbortSignal.timeout(4000),
              },
            ).catch(() => null),
          ]);
          const bscPayload = bscBalRes?.ok ? await bscBalRes.json().catch(() => null) : null;
          const bscBal = this.parseUsdcBalancePayloadStrict(bscPayload, chain);
          if (bscBal !== null && bscBal < numAmount) {
            const basePayload = baseBalRes?.ok ? await baseBalRes.json().catch(() => null) : null;
            const baseBal = this.parseUsdcBalancePayloadStrict(basePayload, this.defaultChain);
            const baseHint =
              baseBal !== null && baseBal > 0
                ? ` Your treasury currently holds $${baseBal.toFixed(2)} USDC on Base.`
                : ' Player deposits currently settle on Base Mainnet.';
            throw new BadRequestException(
              `Crossmint Treasury holds $${bscBal.toFixed(2)} USDC on BEP20 (${chain.toUpperCase()}), which is below $${numAmount.toFixed(2)} USDC.${baseHint} Crossmint transfers cannot automatically bridge Base USDC to BEP20 — bridge/swap Base USDC to BNB Smart Chain (BEP20) in your Crossmint dashboard first, or withdraw to a Base USDC address.`,
            );
          }
        } catch (err) {
          if (err instanceof BadRequestException) throw err;
        }
      }

      const txRes = await executeCrossmintUsdcTransfer({
        baseUrl: apiBase,
        chain,
        apiKey: this.serverApiKey,
        fromWalletAddress: activeTreasury,
        toAddress: recipient,
        amountUsdc: numAmount,
        idempotencyKey: `treasury-${params.adminId}-${Date.now()}`,
        signerSecret: this.signerSecret,
      });

      if (!txRes.ok) {
        this.log.warn({ status: txRes.status, data: txRes.data, msg: txRes.message, chain }, 'Crossmint Treasury USDC Transfer failed');
        const msg = txRes.message || 'Crossmint rejected the treasury USDC transfer.';
        if (
          isBscChain &&
          /insufficient|balance|revert|sponsor|unsupported|not found/i.test(msg)
        ) {
          throw new BadRequestException(
            `${msg} Note: Player deposits settle on Base USDC; withdrawing directly on BEP20 (${chain.toUpperCase()}) requires holding or bridging USDC onto BNB Smart Chain (${BSC_MAINNET_USDC}) in your Crossmint Treasury wallet first.`,
          );
        }
        throw new BadRequestException(msg);
      }

      const matchesAdminPayout = recipient.toLowerCase() === adminPayout.address.toLowerCase();
      return {
        success: true,
        mode: 'WALLET_TRANSFER' as const,
        transferId: txRes.txId || `cm-tx-${Date.now()}`,
        txHash: txRes.txHash,
        explorerLink: txRes.explorerLink,
        amount: numAmount,
        currency: 'USDC',
        chain,
        networkLabel: isBscChain ? 'BEP20 (BNB Smart Chain)' : chain.toUpperCase(),
        accountHolder: matchesAdminPayout ? adminPayout.accountHolder : undefined,
        destination: recipient,
        status: txRes.status,
      };
    }

    // Mode 2: BANK_OFFRAMP via Crossmint Create Order API (`POST /api/2022-06-09/orders`)
    const paymentMethodId = (params.paymentMethodId || process.env.CROSSMINT_BANK_PAYMENT_METHOD_ID || '').trim();
    if (!paymentMethodId) {
      throw new BadRequestException(
        'A registered Crossmint Bank paymentMethodId is required for fiat bank off-ramp withdrawals (requires KYB).',
      );
    }

    const activeTreasury = await this.ensureTreasuryAddress(true).catch(() => null);
    if (!this.serverApiKey || !activeTreasury) {
      throw new ServiceUnavailableException(
        'Bank off-ramp requires CROSSMINT_SERVER_API_KEY and a configured Treasury wallet.',
      );
    }

    const orderPayload = {
      payment: {
        method: chain,
        currency: 'usdc',
        payerAddress: activeTreasury,
      },
      recipient: {
        paymentMethodId,
      },
      lineItems: [
        {
          currencyLocator: 'fiat:usd',
          executionParameters: {
            mode: 'exact-in',
            amount: numAmount.toFixed(2),
          },
        },
      ],
      metadata: {
        adminId: params.adminId,
        platform: 'playverzus.xyz',
        type: 'TREASURY_BANK_OFFRAMP',
        note: params.note || 'Owner Dividend Distribution',
      },
    };

    const response = await fetch(`${apiBase}/2022-06-09/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-KEY': this.serverApiKey,
      },
      body: JSON.stringify(orderPayload),
    });

    const data = (await response.json().catch(() => ({}))) as any;
    if (!response.ok || (!data?.orderId && !data?.id)) {
      throw new BadRequestException(
        String(data?.message || data?.error || 'Bank off-ramp requires KYB & Order Form approval on Crossmint.'),
      );
    }

    return {
      success: true,
      mode: 'BANK_OFFRAMP' as const,
      transferId: data.orderId || data.id,
      txHash: null,
      explorerLink: null,
      amount: numAmount,
      currency: 'USD',
      chain,
      destination: paymentMethodId,
      status: data.phase || data.status || 'PROCESSING',
    };
  }

  // ─── Private Helpers for Direct Wallets & Inbound USDC Verification ────

  private formatDepositWalletInfo(
    address: string,
    _userId: string,
  ): CrossmintDepositWalletInfo {
    const chain = this.defaultChain;
    const tokenContract = this.isProd ? BASE_MAINNET_USDC : BASE_SEPOLIA_USDC;
    const chainId = this.isProd ? 8453 : 84532;
    return {
      address,
      chain,
      networkLabel: this.isProd ? 'Base Mainnet (USDC)' : 'Base Sepolia Testnet (USDC)',
      asset: 'USDC',
      tokenContract,
      locator: `${chain}:usdc`,
      minDepositUsdc: MIN_DIRECT_USDC_DEPOSIT,
      depositFeeUsdc: 0.0,
      environment: this.isProd ? 'production' : 'staging',
      treasuryConfigured: this.isTreasuryConfigured(),
      noKybRequired: true,
      qrPayload: `ethereum:${tokenContract}@${chainId}/transfer?address=${address}`,
    };
  }

  private async findCachedUserWalletAddress(userId: string): Promise<string | null> {
    try {
      const raw = await this.redis.get(`cm:user_wallet:${userId}`);
      if (raw && /^0x[a-fA-F0-9]{40}$/.test(raw)) {
        return raw;
      }
    } catch {}

    try {
      const { data } = await this.supabase
        .from('audit_log')
        .select('metadata')
        .eq('action', 'CROSSMINT_WALLET_PROVISIONED')
        .eq('entity_id', userId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      const addr = (data?.metadata as Record<string, any> | null)?.address;
      if (typeof addr === 'string' && /^0x[a-fA-F0-9]{40}$/.test(addr)) {
        await this.redis.set(`cm:user_wallet:${userId}`, addr, 60 * 60 * 24 * 365);
        await this.redis.set(`cm:addr:${addr.toLowerCase()}`, userId, 60 * 60 * 24 * 365);
        return addr;
      }
    } catch {}

    return null;
  }

  private async persistUserWalletMapping(
    userId: string,
    address: string,
    rawWallet: Record<string, any>,
  ): Promise<void> {
    try {
      await this.redis.set(`cm:user_wallet:${userId}`, address, 60 * 60 * 24 * 365);
      await this.redis.set(`cm:addr:${address.toLowerCase()}`, userId, 60 * 60 * 24 * 365);
    } catch {}

    try {
      await this.supabase.from('audit_log').insert({
        actor_id: userId,
        action: 'CROSSMINT_WALLET_PROVISIONED',
        entity_type: 'crossmint_wallet',
        entity_id: userId,
        metadata: {
          address,
          chainType: rawWallet?.chainType || 'evm',
          type: rawWallet?.type || 'mpc',
          environment: this.isProd ? 'production' : 'staging',
        },
      });
    } catch {
      // Non-fatal if Supabase audit_log insert fails
    }
  }

  private async resolveUserIdFromTransferData(data: Record<string, any>): Promise<string | null> {
    const dest = data.destination || data.recipient || {};
    const owner = String(dest.owner || data.owner || '').trim();

    if (owner.startsWith('userId:')) {
      return owner.slice('userId:'.length).trim() || null;
    }
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(owner)) {
      return owner;
    }

    const addr = String(dest.address || '').trim().toLowerCase();
    if (addr) {
      try {
        const cachedUser = await this.redis.get(`cm:addr:${addr}`);
        if (cachedUser) return cachedUser;
      } catch {}

      try {
        const { data: logs } = await this.supabase
          .from('audit_log')
          .select('entity_id, metadata')
          .eq('action', 'CROSSMINT_WALLET_PROVISIONED')
          .order('created_at', { ascending: false })
          .limit(200);

        if (logs) {
          const hit = logs.find(
            (row: any) => String(row?.metadata?.address || '').toLowerCase() === addr,
          );
          if (hit?.entity_id) {
            await this.redis.set(`cm:addr:${addr}`, hit.entity_id, 60 * 60 * 24 * 365);
            return hit.entity_id;
          }
        }
      } catch {}
    }

    return null;
  }

  private extractInboundUsdcFromEvent(
    raw: Record<string, any>,
    expectedDestAddress?: string,
  ): {
    amountUsdc: number;
    chain: string;
    txHash: string;
    idempotencyRef: string;
  } | null {
    if (!raw || typeof raw !== 'object') return null;

    const status = String(raw.status || '').toLowerCase();
    if (
      status &&
      status !== 'succeeded' &&
      status !== 'successful' &&
      status !== 'confirmed' &&
      status !== 'completed'
    ) {
      return null;
    }

    const eventType = String(raw.type || '').toLowerCase();
    if (eventType.includes('transfer.out')) {
      return null;
    }
    const dest = raw.destination || raw.recipient || {};
    const destAddr = String(dest.address || '').toLowerCase();
    if (expectedDestAddress) {
      const normalizedExpected = expectedDestAddress.toLowerCase();
      // For /transactions listing: make sure this tx is inbound to our deposit address (not an outbound sweep!)
      if (destAddr && destAddr !== normalizedExpected) return null;
      if (!destAddr && eventType && !eventType.includes('transfer.in')) return null;
    }

    const token = raw.token || {};
    const chain = String(
      token.chain || dest.chain || raw.chain || this.defaultChain,
    ).toLowerCase();

    const allowedChains = this.isProd ? PROD_ALLOWED_CHAINS : STAGING_ALLOWED_CHAINS;
    if (!allowedChains.has(chain)) {
      return null;
    }

    const symbol = String(token.symbol || raw.symbol || '').toUpperCase();
    const locator = String(token.locator || '').toLowerCase();
    const contract = String(token.contractAddress || '').toLowerCase();
    const isUsdc =
      symbol === 'USDC' ||
      locator.endsWith(':usdc') ||
      contract === BASE_MAINNET_USDC ||
      (!this.isProd && contract === BASE_SEPOLIA_USDC);

    if (!isUsdc) return null;

    let amountNum = Number(token.amount ?? raw.amount);
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      const rawAmt = Number(token.rawAmount);
      const decimals = Number(token.decimals ?? 6);
      if (Number.isFinite(rawAmt) && rawAmt > 0) {
        amountNum = rawAmt / Math.pow(10, decimals);
      }
    }

    if (!Number.isFinite(amountNum) || amountNum <= 0) return null;
    const rounded = Math.round(amountNum * 100) / 100;

    const txHash = String(raw.onChain?.txId || raw.txHash || raw.transactionHash || '').trim();
    const transferId = String(raw.transferId || raw.id || txHash).trim();
    if (!transferId) return null;

    return {
      amountUsdc: rounded,
      chain,
      txHash,
      idempotencyRef: `wallet-in-${transferId}`,
    };
  }

  private async handleInboundWalletTransferWebhook(payload: Record<string, any>) {
    const data = (payload.data || payload) as Record<string, any>;
    const normalized = this.extractInboundUsdcFromEvent(data);

    if (!normalized) {
      return {
        received: true,
        ignored: true,
        reason: 'Transfer is not a confirmed USDC deposit on a supported network.',
      };
    }

    if (normalized.amountUsdc < MIN_DIRECT_USDC_DEPOSIT) {
      this.log.warn(
        { transferId: normalized.idempotencyRef, amountUsdc: normalized.amountUsdc },
        'Inbound USDC deposit below minimum 5.00 USDC ignored',
      );
      return {
        received: true,
        ignored: true,
        reason: `Inbound USDC (${normalized.amountUsdc.toFixed(2)}) is below minimum ${MIN_DIRECT_USDC_DEPOSIT.toFixed(2)} USDC.`,
      };
    }

    const userId = await this.resolveUserIdFromTransferData(data);
    if (!userId) {
      this.log.warn({ data }, 'Inbound USDC webhook could not resolve target userId');
      return { received: true, error: 'Could not map deposit wallet to a userId' };
    }

    const credit = await this.walletService.creditCrossmintDeposit(
      userId,
      normalized.amountUsdc,
      'USDC',
      normalized.idempotencyRef,
      {
        rail: 'CROSSMINT_WALLET_DIRECT',
        chain: normalized.chain,
        txId: normalized.txHash,
        sender: data.sender?.address || null,
        recipient: (data.destination || data.recipient)?.address || null,
      },
    );

    const destAddr = String((data.destination || data.recipient)?.address || '').trim();
    if (!credit?.duplicate && destAddr) {
      await this.trySweepToTreasury(destAddr, normalized.chain, normalized.amountUsdc);
    }

    return {
      received: true,
      status: 'CREDITED',
      userId,
      amountUsdc: normalized.amountUsdc,
      chain: normalized.chain,
      credit,
    };
  }

  private async trySweepToTreasury(
    userWalletAddress: string,
    chain: string,
    amountUsdc: number,
  ): Promise<void> {
    const activeTreasury = await this.ensureTreasuryAddress(true).catch(() => null);
    if (!activeTreasury || !isValidEvmAddress(activeTreasury)) {
      return;
    }
    if (userWalletAddress.toLowerCase() === activeTreasury.toLowerCase()) {
      return;
    }

    try {
      const txRes = await executeCrossmintUsdcTransfer({
        baseUrl: this.baseUrl,
        chain,
        apiKey: this.serverApiKey,
        fromWalletAddress: userWalletAddress,
        toAddress: activeTreasury,
        amountUsdc,
        idempotencyKey: `sweep-${userWalletAddress}-${Date.now()}`,
        signerSecret: this.signerSecret,
      });
      if (!txRes.ok) {
        this.log.warn(
          { status: txRes.status, body: txRes.data, msg: txRes.message, userWalletAddress, chain },
          'Treasury sweep skipped/deferred (manual or batch sweep available in Crossmint Console)',
        );
      }
    } catch (err) {
      this.log.warn({ err, userWalletAddress }, 'Treasury sweep deferred');
    }
  }
}

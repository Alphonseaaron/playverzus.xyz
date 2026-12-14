import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { CrossmintService } from '../crossmint/crossmint.service';
import { WalletService } from '../wallet/wallet.service';

@Injectable()
export class WebhooksService {
  constructor(
    private readonly crossmintService: CrossmintService,
    private readonly walletService: WalletService,
  ) {}

  handleCrossmint(body: any, headers?: Record<string, string> | string) {
    return this.crossmintService.handleWebhook(body, headers);
  }

  handleMpesa() {
    throw new HttpException(
      'M-PESA webhooks have been retired. playverzus.xyz uses Crossmint Base USDC webhooks.',
      HttpStatus.GONE,
    );
  }

  handlePaystack() {
    throw new HttpException(
      'Paystack webhook integration requires WALLET_MODE=real. Stubbed in demo mode.',
      HttpStatus.NOT_IMPLEMENTED,
    );
  }

  handleMoonpay() {
    throw new HttpException(
      'Moonpay webhook integration requires WALLET_MODE=real. Stubbed in demo mode.',
      HttpStatus.NOT_IMPLEMENTED,
    );
  }
}


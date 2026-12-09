import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

const FIELD_LABELS: Record<string, string> = {
  email: 'email address',
  password: 'password',
  username: 'username',
  displayName: 'display name',
  fullName: 'full name',
  firstName: 'first name',
  lastName: 'last name',
  dateOfBirth: 'date of birth',
  countryCode: 'country',
  phone: 'phone number',
  amount: 'amount',
  amountUsdc: 'USDC amount',
  amountKes: 'KES amount',
  stakeUsd: 'match stake',
  destinationAddress: 'wallet address',
  walletAddress: 'wallet address',
  gameId: 'game',
  gamertag: 'in-game username',
  roomCode: 'room code',
  subject: 'subject',
  message: 'message',
  rawText: 'match score',
};

function humanizeField(rawField?: string): string {
  const cleaned = (rawField ?? '').trim();
  if (FIELD_LABELS[cleaned]) return FIELD_LABELS[cleaned];
  const spaced = cleaned
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_.-]+/g, ' ')
    .trim()
    .toLowerCase();
  return spaced || 'this field';
}

function hasTechnicalSyntax(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    text.includes('TypeError') ||
    text.includes('ReferenceError') ||
    text.includes('SyntaxError') ||
    text.includes('RangeError') ||
    text.includes('UnhandledPromiseRejection') ||
    lower.includes('stack trace') ||
    lower.includes('unexpected token') ||
    lower.includes('is not valid json') ||
    lower.includes('cannot read propert') ||
    lower.includes('invalid input syntax') ||
    lower.includes('violates ') ||
    lower.includes('pgrst') ||
    lower.includes('ocr rawtext') ||
    lower.includes('cs2 gsi') ||
    lower.includes('gsi security token') ||
    lower.includes('base64') ||
    lower.includes('crossmint_server_api_key') ||
    lower.includes('wallets:transactions') ||
    lower.includes('wallets.create') ||
    lower.includes('server api key') ||
    lower.includes('+2547xxxxxxxx') ||
    /\b[a-z]+[A-Z][a-zA-Z]*\b\s+(?:must|should)\b/.test(text) ||
    text.startsWith('{') ||
    text.startsWith('[') ||
    text.length > 260
  );
}

/**
 * Translates validation syntax, SQL/Postgres codes, third-party gateway jargon,
 * and unexpected runtime exceptions into clear guidance explaining what failed
 * and what the user should do next.
 */
export function humanizeApiErrorMessage(raw: unknown, statusCode?: number): string {
  const msg = (
    Array.isArray(raw)
      ? raw.map((item) => String(item ?? '')).filter(Boolean).join('; ')
      : typeof raw === 'string'
        ? raw
        : raw instanceof Error
          ? raw.message
          : String(raw ?? '')
  ).trim();

  const lower = msg.toLowerCase();

  if (!msg) {
    return fallbackMessageForStatus(statusCode);
  }

  // 1. JSON / Request Syntax (including Node 22 V8 phrasing)
  if (
    lower.includes('unexpected token') ||
    lower.includes('is not valid json') ||
    lower.includes('unexpected end of json') ||
    lower.includes('in json at position') ||
    lower.includes('expected property name') ||
    lower.includes('unterminated string in json') ||
    lower.includes('syntaxerror')
  ) {
    return 'Some details in that request could not be read. Refresh the page and try again.';
  }

  // 2. Database / Postgres / Supabase internal codes
  if (lower.includes('invalid input syntax') || lower.includes('22p02')) {
    return 'That link or item ID looks incomplete. Go back and select it again.';
  }
  if (lower.includes('duplicate key') || lower.includes('23505') || lower.includes('unique constraint')) {
    if (lower.includes('username')) {
      return 'That username is already taken. Pick a different username and try again.';
    }
    if (lower.includes('email')) {
      return 'An account with that email already exists. Sign in instead or use a different email.';
    }
    return 'An entry with those details already exists. Check your details and try another one.';
  }
  if (lower.includes('foreign key') || lower.includes('23503')) {
    return 'One of the selected items is no longer available. Refresh the page and try again.';
  }
  if (lower.includes('not-null constraint') || lower.includes('23502')) {
    return 'Some required details were missing. Fill in every required field and try again.';
  }
  if (lower.includes('row-level security') || lower.includes('42501')) {
    return 'You do not have permission to change that item.';
  }
  if (lower.includes('pgrst')) {
    return 'We could not load or save those details right now. Refresh and try again.';
  }

  // 3. Auth & Sessions
  if (
    lower.includes('invalid login credentials') ||
    lower.includes('invalid email or password') ||
    lower.includes('wrong password')
  ) {
    return 'Your email, username, or password does not match. Double-check your details and try again.';
  }
  if (lower.includes('email not confirmed')) {
    return 'Please confirm your email address from your inbox first, then sign in again.';
  }
  if (lower.includes('weak password') || lower.includes('password should be at least')) {
    return 'Use a stronger password with at least 6 characters.';
  }
  if (lower.includes('over_email_send_rate_limit') || lower.includes('rate limit') || statusCode === 429) {
    return 'Too many attempts in a short time. Wait about a minute and try again.';
  }
  if (
    statusCode === 401 ||
    lower.includes('jwt expired') ||
    lower.includes('invalid token') ||
    lower.includes('missing bearer') ||
    lower.includes('unauthorized')
  ) {
    if (lower.includes('gsi')) {
      return 'Only players competing in this match can send live updates for it.';
    }
    return 'Your login timed out for security. Please sign in again.';
  }

  // 4. class-validator syntax cleanup
  const notEmptyMatch = msg.match(/^([a-zA-Z0-9_.-]+)\s+should not be empty/i);
  if (notEmptyMatch) {
    return `Please fill in your ${humanizeField(notEmptyMatch[1])} before continuing.`;
  }
  const minMatch = msg.match(/^([a-zA-Z0-9_.-]+)\s+must not be less than\s+([0-9.]+)/i);
  if (minMatch) {
    return `Enter a ${humanizeField(minMatch[1])} of at least ${minMatch[2]}.`;
  }
  const maxMatch = msg.match(/^([a-zA-Z0-9_.-]+)\s+must not be greater than\s+([0-9.]+)/i);
  if (maxMatch) {
    return `Enter a ${humanizeField(maxMatch[1])} no higher than ${maxMatch[2]}.`;
  }
  const minLenMatch = msg.match(/^([a-zA-Z0-9_.-]+)\s+must be longer than or equal to\s+(\d+)\s+characters/i);
  if (minLenMatch) {
    return `Use at least ${minLenMatch[2]} characters for your ${humanizeField(minLenMatch[1])}.`;
  }
  const maxLenMatch = msg.match(/^([a-zA-Z0-9_.-]+)\s+must be shorter than or equal to\s+(\d+)\s+characters/i);
  if (maxLenMatch) {
    return `Keep your ${humanizeField(maxLenMatch[1])} under ${maxLenMatch[2]} characters.`;
  }
  if (lower.includes('must be an email')) {
    return 'Enter a valid email address (for example, name@example.com).';
  }
  if (/property\s+[a-zA-Z0-9_.-]+\s+should not exist/i.test(msg)) {
    return 'Some form fields were not recognized. Refresh the page and try again.';
  }
  const typeMatch = msg.match(/^([a-zA-Z0-9_.-]+)\s+must be (?:a|an)\s+/i);
  if (typeMatch) {
    return `Check your ${humanizeField(typeMatch[1])} and enter a valid value.`;
  }
  if (lower.includes('boolean parameter') || lower.includes('string parameter')) {
    return 'One of the selected options looks invalid. Refresh the page and try again.';
  }

  // 5. Internal SDK, Capture, Phone & Wallet Syntax Cleanup
  if (lower.includes('gameid and gamertag')) {
    return 'Choose a game and enter your in-game username first.';
  }
  if (
    lower.includes('ocr') ||
    lower.includes('cs2 gsi') ||
    lower.includes('base64') ||
    lower.includes('invalid or corrupted image payload')
  ) {
    return 'We could not read that scoreboard update or screenshot. Capture the final match screen clearly and try again.';
  }
  if (lower.includes('+2547xxxxxxxx') || lower.includes('kenyan m-pesa phone number')) {
    return 'Enter a valid Safaricom M-PESA number (for example, 0712345678 or +254712345678).';
  }
  if (lower.includes('destination wallet address') || lower.includes('(0x...)') || lower.includes('ethereum address')) {
    return 'Enter your 42-character Base wallet address starting with 0x (copy it directly from your wallet app).';
  }
  if (
    lower.includes('crossmint wallets permissions') ||
    lower.includes('wallets:transactions') ||
    lower.includes('wallets.create') ||
    lower.includes('server api key') ||
    lower.includes('crossmint treasury wallet')
  ) {
    return 'Card and wallet checkout is temporarily unavailable right now. Use Direct USDC on Base or M-PESA instead, or try again shortly.';
  }
  if (lower.includes('kopo kopo') || lower.includes('kopokopo') || lower.includes('stk push request was declined')) {
    return 'We could not complete that M-PESA request right now. Check your Safaricom phone number and M-PESA PIN prompt, then try again.';
  }

  // 6. Never expose generic unhandled code/stack strings
  if ((statusCode !== undefined && statusCode >= 500) || hasTechnicalSyntax(msg)) {
    return fallbackMessageForStatus(statusCode);
  }

  return msg;
}

function fallbackMessageForStatus(statusCode?: number): string {
  switch (statusCode) {
    case 400:
    case 422:
      return 'Please check what you entered and try again.';
    case 401:
      return 'Your login timed out for security. Please sign in again.';
    case 403:
      return 'You do not have permission to perform that action.';
    case 404:
      return 'We could not find that item — it may have moved or already closed.';
    case 409:
      return 'That entry conflicts with an existing record. Refresh and try again.';
    case 413:
      return 'That upload is too large. Choose a smaller screenshot or file and try again.';
    case 429:
      return 'Too many attempts in a short time. Wait a minute and try again.';
    default:
      return 'Something went wrong on our side. Wait a moment and try again.';
  }
}

@Catch()
export class UserFriendlyExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(UserFriendlyExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let rawMessage: unknown = '';
    let errorLabel = 'Request Error';

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') {
        rawMessage = body;
      } else if (body && typeof body === 'object') {
        const record = body as Record<string, unknown>;
        rawMessage = record.message ?? record.error ?? exception.message;
        if (typeof record.error === 'string') errorLabel = record.error;
      } else {
        rawMessage = exception.message;
      }
    } else if (exception instanceof SyntaxError) {
      status = HttpStatus.BAD_REQUEST;
      rawMessage = exception.message;
      errorLabel = 'Bad Request';
    } else if (exception instanceof Error) {
      const lower = exception.message.toLowerCase();
      if (lower.includes('invalid input syntax') || lower.includes('22p02')) {
        status = HttpStatus.BAD_REQUEST;
        errorLabel = 'Bad Request';
      } else if (lower.includes('duplicate key') || lower.includes('23505')) {
        status = HttpStatus.CONFLICT;
        errorLabel = 'Conflict';
      } else {
        const httpLike = exception as Error & { status?: number; statusCode?: number };
        const candidate = httpLike.status ?? httpLike.statusCode;
        if (typeof candidate === 'number' && candidate >= 400 && candidate < 600) {
          status = candidate;
        }
      }
      rawMessage = exception.message;
    }

    if (status >= 500) {
      this.logger.error(
        `[${req?.method} ${req?.url}] ${exception instanceof Error ? exception.stack || exception.message : String(exception)}`,
      );
    }

    const friendly = humanizeApiErrorMessage(rawMessage, status);

    res.status(status).json({
      statusCode: status,
      error: errorLabel,
      message: friendly,
    });
  }
}

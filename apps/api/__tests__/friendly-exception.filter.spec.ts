import { describe, it, expect, vi } from 'vitest';
import { BadRequestException, HttpStatus } from '@nestjs/common';
import {
  UserFriendlyExceptionFilter,
  humanizeApiErrorMessage,
} from '../src/common/filters/user-friendly-exception.filter';

describe('UserFriendlyExceptionFilter & Error Humanizer', () => {
  it('translates class-validator property syntax into direct human actions', () => {
    expect(humanizeApiErrorMessage(['email must be an email'], 400)).toBe(
      'Enter a valid email address (for example, name@example.com).',
    );
    expect(humanizeApiErrorMessage(['stakeUsd must not be less than 5'], 400)).toBe(
      'Enter a match stake of at least 5.',
    );
    expect(humanizeApiErrorMessage(['property fooBar should not exist'], 400)).toBe(
      'Some form fields were not recognized. Refresh the page and try again.',
    );
    expect(humanizeApiErrorMessage(['gamertag should not be empty'], 400)).toBe(
      'Please fill in your in-game username before continuing.',
    );
  });

  it('hides Postgres, JSON syntax, OCR/GSI, and SDK key internals', () => {
    expect(
      humanizeApiErrorMessage('invalid input syntax for type uuid: "not-uuid"', 400),
    ).toContain('Go back and select it again');
    expect(
      humanizeApiErrorMessage('Crossmint Wallets permissions are not enabled on server API key', 503),
    ).toContain('Direct Base USDC wallet checkout is temporarily reconnecting');
    expect(humanizeApiErrorMessage('Valid OCR rawText is required', 400)).toContain(
      'Capture the final match screen clearly',
    );
    expect(
      humanizeApiErrorMessage('Enter a valid Kenyan M-PESA phone number (+2547XXXXXXXX).', 400),
    ).toContain('0712345678');
  });

  it('catches unhandled TypeErrors and Postgres SQL errors cleanly via filter', () => {
    const filter = new UserFriendlyExceptionFilter();
    const jsonSpy = vi.fn();
    const statusSpy = vi.fn().mockReturnValue({ json: jsonSpy });
    const mockHost = {
      switchToHttp: () => ({
        getResponse: () => ({ status: statusSpy }),
        getRequest: () => ({ method: 'POST', url: '/api/matches' }),
      }),
    } as any;

    filter.catch(new SyntaxError('Unexpected token } in JSON at position 4'), mockHost);
    expect(statusSpy).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(jsonSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 400,
        message: 'Some details in that request could not be read. Refresh the page and try again.',
      }),
    );

    expect(
      humanizeApiErrorMessage(
        "Expected property name or '}' in JSON at position 1 (line 1 column 2)",
        400,
      ),
    ).toBe('Some details in that request could not be read. Refresh the page and try again.');

    jsonSpy.mockClear();
    statusSpy.mockClear();
    filter.catch(new Error('duplicate key value violates unique constraint "profiles_username_key"'), mockHost);
    expect(statusSpy).toHaveBeenCalledWith(HttpStatus.CONFLICT);
    expect(jsonSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'That username is already taken. Pick a different username and try again.',
      }),
    );

    jsonSpy.mockClear();
    statusSpy.mockClear();
    filter.catch(new BadRequestException(['destinationAddress should not be empty']), mockHost);
    expect(statusSpy).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(jsonSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Please fill in your wallet address before continuing.',
      }),
    );
  });
});

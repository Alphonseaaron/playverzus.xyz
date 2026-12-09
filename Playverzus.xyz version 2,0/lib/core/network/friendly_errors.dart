/// Translates technical API, network, SQL, validation, authentication, payment,
/// permission, and runtime error strings into clear, everyday guidance that tells
/// users directly what happened and what to do next — with zero syntax jargon.
class FriendlyError {
  FriendlyError._();

  static const Map<String, String> _fieldLabels = {
    'email': 'email address',
    'password': 'password',
    'username': 'username',
    'displayname': 'display name',
    'fullname': 'full name',
    'firstname': 'first name',
    'lastname': 'last name',
    'dateofbirth': 'date of birth',
    'countrycode': 'country',
    'phone': 'phone number',
    'amount': 'amount',
    'amountusdc': 'USDC amount',
    'amountkes': 'KES amount',
    'stakeusd': 'match stake',
    'destinationaddress': 'wallet address',
    'walletaddress': 'wallet address',
    'gameid': 'game',
    'gamertag': 'in-game username',
    'roomcode': 'room code',
    'subject': 'subject',
    'message': 'message',
    'rawtext': 'match score',
  };

  static String _humanizeField(String rawField) {
    final cleaned = rawField.trim();
    final key = cleaned.toLowerCase();
    if (_fieldLabels.containsKey(key)) return _fieldLabels[key]!;
    final spaced = cleaned
        .replaceAllMapped(RegExp(r'([a-z0-9])([A-Z])'), (m) => '${m[1]} ${m[2]}')
        .replaceAll(RegExp(r'[_.-]+'), ' ')
        .trim()
        .toLowerCase();
    return spaced.isEmpty ? 'this field' : spaced;
  }

  static String humanize(
    Object? error, {
    String fallback = 'Something went wrong. Please try again.',
  }) {
    if (error == null) return fallback;
    return fromText(error.toString(), fallback: fallback);
  }

  static String fromText(
    String raw, {
    int? statusCode,
    String fallback = 'Something went wrong. Please try again.',
  }) {
    final trimmed = raw.trim();
    if (trimmed.isEmpty) return _fallbackForCode(statusCode, fallback);

    final lower = trimmed.toLowerCase();

    // 1. Network / Connectivity / Timeouts / TLS
    if (_matchesAny(lower, [
      'socketexception',
      'failed host lookup',
      'connection refused',
      'econnrefused',
      'econnreset',
      'enotfound',
      'connectionerror',
      'unable to connect',
      'xmlhttprequest',
      'network error',
      'err_internet_disconnected',
      'clientexception',
      'handshakeexception',
      'broken pipe',
    ])) {
      return 'We could not connect right now. Check your internet connection and try again.';
    }
    if (_matchesAny(lower, ['timed out', 'timeout', 'etimedout', 'took too long'])) {
      return 'That took a bit too long. Check your connection and try again.';
    }

    // 2. Authentication & Session
    if (_matchesAny(lower, [
      'invalid login credentials',
      'invalid credentials',
      'wrong password',
      'incorrect password',
      'invalid email or password',
    ])) {
      return 'Your email, username, or password does not match. Double-check your details and try again.';
    }
    if (_matchesAny(lower, ['email not confirmed', 'email_not_confirmed', 'not confirmed'])) {
      return 'Please confirm your email address from your inbox first, then try signing in again.';
    }
    if (_matchesAny(lower, ['weak password', 'password should be at least'])) {
      return 'Use a stronger password with at least 6 characters.';
    }
    if (_matchesAny(lower, [
      'over_email_send_rate_limit',
      'rate limit',
      'too many requests',
    ]) ||
        statusCode == 429) {
      return 'You tried that a little too fast. Wait about a minute and try again.';
    }
    if (_matchesAny(lower, ['username']) &&
        _matchesAny(lower, ['taken', 'already', 'exists', 'duplicate'])) {
      return 'That gamer tag is already taken. Pick a different username and try again.';
    }
    if (_matchesAny(lower, [
      'already registered',
      'email already',
      'already exists',
      'unique constraint',
      'duplicate key',
      '23505',
      'email_exists',
    ])) {
      return 'An account or entry with those details already exists. Sign in instead or use another one.';
    }
    if (_matchesAny(lower, ['otp_expired', 'token has expired', 'invalid_grant'])) {
      return 'That verification link or code expired. Request a new one and try again.';
    }
    if (statusCode == 401 ||
        _matchesAny(lower, [
          'jwt expired',
          'session expired',
          'unauthorized',
          'invalid token',
          'missing bearer',
        ])) {
      if (lower.contains('gsi')) {
        return 'Only players competing in this match can send live updates for it.';
      }
      return 'Your login timed out for security. Please sign in again.';
    }
    if (statusCode == 403 ||
        _matchesAny(lower, ['forbidden', 'do not have permission', 'row-level security', '42501'])) {
      return 'You do not have permission to do that right now.';
    }

    // 3. Database / JSON / Input Syntax Leaks
    if (_matchesAny(lower, [
      'invalid input syntax',
      '22p02',
      'type uuid',
      'foreign key',
      '23503',
    ])) {
      return 'That link or item looks incomplete or no longer available. Go back and select it again.';
    }
    if (_matchesAny(lower, ['not-null constraint', '23502'])) {
      return 'Some required details were missing. Fill in every required box and try again.';
    }
    if (_matchesAny(lower, [
      'unexpected token',
      'is not valid json',
      'unexpected end of json',
      'in json at position',
      'expected property name',
      'unterminated string in json',
      'syntaxerror',
      'formatexception',
      'invalid regex',
      'pgrst',
    ])) {
      return 'Some details entered could not be read cleanly. Check for unsupported characters and try again.';
    }
    if (_matchesAny(lower, [
      'null check operator',
      'nosuchmethoderror',
      'lateinitializationerror',
      'rangeerror',
      'typeerror',
      'referenceerror',
      'cannot read propert',
      'bad state',
    ])) {
      return 'Something unexpected interrupted that action. Refresh or go back and try again.';
    }

    // 4. API Validation Syntax (class-validator / DTO strings)
    final notEmptyMatch = RegExp(
      r'^([a-zA-Z0-9_.-]+)\s+should not be empty',
      caseSensitive: false,
    ).firstMatch(trimmed);
    if (notEmptyMatch != null) {
      return 'Please fill in your ${_humanizeField(notEmptyMatch.group(1)!)} before continuing.';
    }
    final minMatch = RegExp(
      r'^([a-zA-Z0-9_.-]+)\s+must not be less than\s+([0-9.]+)',
      caseSensitive: false,
    ).firstMatch(trimmed);
    if (minMatch != null) {
      return 'Enter a ${_humanizeField(minMatch.group(1)!)} of at least ${minMatch.group(2)}.';
    }
    final maxMatch = RegExp(
      r'^([a-zA-Z0-9_.-]+)\s+must not be greater than\s+([0-9.]+)',
      caseSensitive: false,
    ).firstMatch(trimmed);
    if (maxMatch != null) {
      return 'Enter a ${_humanizeField(maxMatch.group(1)!)} no higher than ${maxMatch.group(2)}.';
    }
    final minLenMatch = RegExp(
      r'^([a-zA-Z0-9_.-]+)\s+must be longer than or equal to\s+(\d+)\s+characters',
      caseSensitive: false,
    ).firstMatch(trimmed);
    if (minLenMatch != null) {
      return 'Use at least ${minLenMatch.group(2)} characters for your ${_humanizeField(minLenMatch.group(1)!)}.';
    }
    if (lower.contains('must be an email')) {
      return 'Enter a valid email address (for example, name@example.com).';
    }
    if (RegExp(r'property\s+[a-zA-Z0-9_.-]+\s+should not exist', caseSensitive: false)
        .hasMatch(trimmed)) {
      return 'Some form fields were not recognized. Refresh the page and try again.';
    }
    final typeMatch = RegExp(
      r'^([a-zA-Z0-9_.-]+)\s+must be (?:a|an)\s+',
      caseSensitive: false,
    ).firstMatch(trimmed);
    if (typeMatch != null) {
      return 'Check your ${_humanizeField(typeMatch.group(1)!)} and enter a valid value.';
    }
    if (_matchesAny(lower, ['boolean parameter', 'string parameter'])) {
      return 'One of the selected options looks invalid. Refresh the page and try again.';
    }

    // 5. Not Found / Missing Items
    if (_matchesAny(lower, [
      'player not found',
      'no player found',
      'no competitor account found',
      'could not find rival',
      'could not find a player',
      'could not find a competitor',
    ])) {
      return trimmed;
    }
    if (statusCode == 404 ||
        _matchesAny(lower, [
          'cannot get ',
          'cannot post ',
          'cannot patch ',
          'cannot delete ',
          'not found',
        ])) {
      return 'We could not find that item — it may have moved or already closed.';
    }

    // 6. Payments, Escrow, Phone & Wallet Syntax Cleanup
    if (_matchesAny(lower, ['insufficient', 'exceeds your available'])) {
      return 'Your available cash balance is not enough for that amount. Add funds or try a smaller amount.';
    }
    if (_matchesAny(lower, ['play-through', 'playthrough', 'wager requirement'])) {
      return 'To protect accounts from payment fraud, please enter at least one match with newly deposited cash before withdrawing it.';
    }
    if (_matchesAny(lower, ['+2547xxxxxxxx', 'kenyan m-pesa phone number'])) {
      return 'Enter a valid Safaricom M-PESA number (for example, 0712 345 678 or +254 712 345 678).';
    }
    if (_matchesAny(lower, ['(0x...)', 'destination wallet address', 'ethereum address'])) {
      return 'Enter your 42-character Base wallet address starting with 0x (copy it directly from your wallet app).';
    }
    if (_matchesAny(lower, ['stk', 'kopokopo', 'kopo kopo', 'b2c'])) {
      return 'We could not reach M-PESA right now. Check your Safaricom phone number and try again.';
    }
    if (_matchesAny(lower, [
      'crossmint wallets permissions',
      'wallets:transactions',
      'wallets.create',
      'server api key',
      'crossmint treasury wallet',
    ])) {
      return 'Card and wallet checkout is temporarily unavailable right now. Use Direct USDC on Base or M-PESA instead, or try again later.';
    }
    if (_matchesAny(lower, ['escrow'])) {
      return 'We could not lock match funds right now. Make sure you have enough balance and try again.';
    }

    // 7. Permissions & Match Capture
    if (_matchesAny(lower, ['notallowederror', 'permission denied', 'getdisplaymedia'])) {
      return 'Your browser blocked permission. Click the lock icon next to the website address to allow access, then try again.';
    }
    if (_matchesAny(lower, ['gameid and gamertag'])) {
      return 'Choose a game and enter your in-game username first.';
    }
    if (_matchesAny(lower, ['impossible velocity', 'value ']) &&
        lower.contains('outside allowed')) {
      return 'Those match numbers do not look right compared to the live match. Double-check the final score on your screen and try again.';
    }
    if (_matchesAny(lower, [
      'frozen video frame',
      'static video feed',
      'overlay spoofing',
      'sequence regression',
      'timestamp skew',
      'hmac-sha256',
      'telemetry signature',
      'oversized ocr payload',
      'non-finite score',
      'ocr rawtext',
      'ocr payload',
      'server ocr',
      'cs2 gsi',
      'base64',
      'corrupted image payload',
    ])) {
      return 'We could not verify that scoreboard update or screenshot. Make sure the final match screen is clearly visible and try again.';
    }

    // 8. Server errors (never expose HTTP codes or provider internals)
    if (statusCode == 503 &&
        _matchesAny(lower, [
          'temporarily unavailable',
          'm-pesa deposits',
          'm-pesa payouts',
          'base usdc',
          'direct usdc',
          'card and wallet',
        ])) {
      return trimmed;
    }
    if ((statusCode != null && statusCode >= 500) ||
        _matchesAny(lower, [
          'internal server error',
          'bad gateway',
          'service unavailable',
          'gateway timeout',
        ])) {
      return 'Something went wrong on our side. Wait a moment and try again.';
    }

    // 9. Clean stray Dart/HTTP/camelCase wrappers before returning
    var cleaned = trimmed
        .replaceAll(
          RegExp(
            r'^(ApiException|AuthException|FormatException|Exception|Error|DioException):\s*',
            caseSensitive: false,
          ),
          '',
        )
        .replaceAll(RegExp(r'DioException\s*\[[^\]]*\]:?\s*', caseSensitive: false), '')
        .replaceAll(
          RegExp(r'\s*\(?(?:HTTP|status code|code)\s*\d{3}\)?', caseSensitive: false),
          '',
        )
        .trim();

    if (cleaned.isEmpty ||
        cleaned.startsWith('{') ||
        cleaned.startsWith('[') ||
        cleaned.contains('Instance of ') ||
        cleaned.contains('StackTrace') ||
        RegExp(r'\b[a-z]+[A-Z][a-zA-Z]*\b\s+(?:must|should)\b').hasMatch(cleaned) ||
        cleaned.length > 220) {
      return _fallbackForCode(statusCode, fallback);
    }

    return cleaned;
  }

  /// Identifies which input area a message refers to so forms can highlight the
  /// right box directly for the user (`'email'`, `'password'`, `'username'`,
  /// `'phone'`, `'amount'`, `'wallet'`, `'country'`, `'studio'`, `'terms'`).
  static String? detectTargetField(String raw) {
    final lower = raw.toLowerCase();
    if (_matchesAny(lower, [
      'does not match',
      'invalid login',
      'wrong password',
      'incorrect password',
      'invalid email or password',
    ])) {
      return 'credentials';
    }
    if (lower.contains('email')) return 'email';
    if (lower.contains('password')) return 'password';
    if (_matchesAny(lower, ['username', 'gamer tag', 'gamertag', 'rival', '@'])) {
      return 'username';
    }
    if (_matchesAny(lower, ['phone', 'm-pesa number', 'safaricom'])) return 'phone';
    if (_matchesAny(lower, ['wallet address', 'usdc address'])) return 'wallet';
    if (_matchesAny(lower, [
      'amount',
      'deposit',
      'withdraw',
      'balance',
      'stake',
      'minimum',
      'maximum',
    ])) {
      return 'amount';
    }
    if (lower.contains('country') || lower.contains('nationality')) return 'country';
    if (lower.contains('studio')) return 'studio';
    if (lower.contains('terms') || lower.contains('age')) return 'terms';
    if (lower.contains('subject')) return 'subject';
    if (lower.contains('scoreboard') || lower.contains('score')) return 'score';
    return null;
  }

  static String _fallbackForCode(int? statusCode, String fallback) {
    if (statusCode == null) return fallback;
    if (statusCode == 400 || statusCode == 422) {
      return 'Please check the details you entered and try again.';
    }
    if (statusCode == 401) {
      return 'Your login timed out for security. Please sign in again.';
    }
    if (statusCode == 403) {
      return 'You do not have permission to do that right now.';
    }
    if (statusCode == 404) {
      return 'We could not find what you were looking for — it may have moved or closed.';
    }
    if (statusCode == 413) {
      return 'That file or image is too large. Choose a smaller one and try again.';
    }
    if (statusCode == 429) {
      return 'You tried that a little too fast. Wait about a minute and try again.';
    }
    if (statusCode >= 500) {
      return 'Something went wrong on our side. Wait a moment and try again.';
    }
    return fallback;
  }

  static bool _matchesAny(String input, List<String> needles) {
    for (final n in needles) {
      if (input.contains(n)) return true;
    }
    return false;
  }
}

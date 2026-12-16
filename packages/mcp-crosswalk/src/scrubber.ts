/**
 * Linear `O(N)` / non-backtracking public write scanner & redactor for secrets and PII.
 *
 * Detects API keys (`sk-`, `ghp_`, `github_pat_`, `xoxb-`, `xoxp-`, `AIza`, `AKIA`),
 * PEM private key blocks (`-----BEGIN`), JWTs, high-entropy bearer secrets, email
 * addresses, and phone numbers without catastrophic regex backtracking.
 */

export type PublicWriteBlockReason =
  | 'API_KEY'
  | 'PEM_PRIVATE_KEY'
  | 'JWT_TOKEN'
  | 'BEARER_SECRET'
  | 'HIGH_ENTROPY_SECRET'
  | 'EMAIL_PII'
  | 'PHONE_PII';

export interface PublicWriteScanResult {
  safe: boolean;
  reasons: string[];
  sanitizedText: string;
}

interface RedactionSpan {
  start: number;
  end: number;
  reason: PublicWriteBlockReason;
}

const UUID_EXACT_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GITHUB_CLASSIC_RE = /^gh[pousr]_[A-Za-z0-9]{16,}$/;
const GITHUB_PAT_RE = /^github_pat_[A-Za-z0-9_]{16,}$/;
const SLACK_TOKEN_RE = /^xox[bpars]-[A-Za-z0-9-]{10,}$/;
const GOOGLE_API_KEY_RE = /^AIza[A-Za-z0-9_-]{16,}$/;
const AWS_ACCESS_KEY_RE = /^(?:AKIA|ASIA)[0-9A-Z]{12,24}$/;
const STRIPE_KEY_RE = /^(?:rk|pk|sk)_(?:live|test)_[A-Za-z0-9]{12,}$/;
const BASE64URL_SEGMENT_RE = /^[A-Za-z0-9_-]+$/;
const HEX_SECRET_RE = /^[0-9a-fA-F]{40,128}$/;
const SLASH_BASE64_SECRET_RE = /^(?!\/)(?!.*\/\/)[A-Za-z0-9+/]{32,512}={0,2}$/;

const SECRET_ASSIGNMENT_KEYS = new Set([
  'api_key',
  'apikey',
  'secret',
  'secret_key',
  'client_secret',
  'password',
  'passwd',
  'access_token',
  'auth_token',
  'private_key',
  'aws_secret_access_key',
  'refresh_token',
  'webhook_secret',
  'token',
  'signing_secret',
  'bearer_token',
  'session_token',
]);

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isAsciiUpper(code: number): boolean {
  return code >= 65 && code <= 90;
}

function isAsciiLower(code: number): boolean {
  return code >= 97 && code <= 122;
}

function isAsciiAlpha(code: number): boolean {
  return isAsciiUpper(code) || isAsciiLower(code);
}

function isAsciiAlnum(code: number): boolean {
  return isAsciiAlpha(code) || isAsciiDigit(code);
}

function isSecretTokenCoreChar(code: number): boolean {
  return (
    isAsciiAlnum(code) ||
    code === 95 || // _
    code === 45 || // -
    code === 46 || // .
    code === 47 || // /
    code === 43 || // +
    code === 126 // ~
  );
}

function isEmailLocalChar(code: number): boolean {
  return (
    isAsciiAlnum(code) ||
    code === 46 || // .
    code === 95 || // _
    code === 37 || // %
    code === 43 || // +
    code === 45 // -
  );
}

function isEmailDomainChar(code: number): boolean {
  return isAsciiAlnum(code) || code === 46 || code === 45;
}

function shannonEntropy(token: string): number {
  const len = token.length;
  if (len <= 1) {
    return 0;
  }
  const counts = new Map<number, number>();
  for (let i = 0; i < len; i++) {
    const code = token.charCodeAt(i);
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function analyzeCharClasses(token: string): {
  hasUpper: boolean;
  hasLower: boolean;
  hasDigit: boolean;
  hasSymbol: boolean;
} {
  let hasUpper = false;
  let hasLower = false;
  let hasDigit = false;
  let hasSymbol = false;

  for (let i = 0; i < token.length; i++) {
    const c = token.charCodeAt(i);
    if (isAsciiUpper(c)) {
      hasUpper = true;
    } else if (isAsciiLower(c)) {
      hasLower = true;
    } else if (isAsciiDigit(c)) {
      hasDigit = true;
    } else {
      hasSymbol = true;
    }
  }
  return { hasUpper, hasLower, hasDigit, hasSymbol };
}

function isJwtToken(token: string): boolean {
  if (!token.startsWith('eyJ') || token.length < 24 || token.length > 4096) {
    return false;
  }
  const parts = token.split('.');
  if (parts.length !== 3 && parts.length !== 5) {
    return false;
  }
  return (
    parts[0].length >= 8 &&
    parts[1].length >= 8 &&
    parts[2].length >= 6 &&
    parts.every((part) => part.length > 0 && BASE64URL_SEGMENT_RE.test(part))
  );
}

function isKnownApiKeyPrefix(token: string): boolean {
  if (token.length < 16 || token.length > 512) {
    return false;
  }
  if (token.startsWith('sk-')) {
    // Require mixed digits/uppercase or >= 20 chars after sk- to avoid prose false positives
    const classes = analyzeCharClasses(token.slice(3));
    return (
      token.length >= 16 &&
      !token.includes('/') &&
      (classes.hasDigit || classes.hasUpper || token.length >= 24)
    );
  }
  return (
    GITHUB_CLASSIC_RE.test(token) ||
    GITHUB_PAT_RE.test(token) ||
    SLACK_TOKEN_RE.test(token) ||
    GOOGLE_API_KEY_RE.test(token) ||
    AWS_ACCESS_KEY_RE.test(token) ||
    STRIPE_KEY_RE.test(token)
  );
}

/**
 * Pass 1: Scans for PEM blocks (`-----BEGIN ...`) using guaranteed linear `indexOf`.
 */
function scanPemBlocksLinear(text: string, spans: RedactionSpan[]): void {
  const marker = '-----BEGIN';
  let pos = 0;

  while (pos < text.length) {
    const beginIdx = text.indexOf(marker, pos);
    if (beginIdx === -1) {
      break;
    }

    const afterBegin = beginIdx + marker.length;
    const nextCode = afterBegin < text.length ? text.charCodeAt(afterBegin) : -1;
    const looksLikeArmorHeader =
      nextCode === 32 || // ' '
      nextCode === 45 || // '-'
      isAsciiUpper(nextCode);

    if (!looksLikeArmorHeader) {
      pos = afterBegin;
      continue;
    }

    const endMarker = '-----END';
    const endIdx = text.indexOf(endMarker, afterBegin);
    if (endIdx !== -1) {
      const lineEnd = text.indexOf('\n', endIdx + endMarker.length);
      const searchBound = lineEnd === -1 ? text.length : lineEnd;
      const closingDashes = text.indexOf('-----', endIdx + endMarker.length);
      const spanEnd =
        closingDashes !== -1 && closingDashes < searchBound
          ? closingDashes + 5
          : searchBound;
      spans.push({
        start: beginIdx,
        end: spanEnd,
        reason: 'PEM_PRIVATE_KEY',
      });
      pos = spanEnd;
      continue;
    }

    // Unclosed PEM block: consume header line and any contiguous armored base64 lines
    let cursor = text.indexOf('\n', afterBegin);
    if (cursor === -1) {
      cursor = text.length;
    } else {
      cursor += 1;
      while (cursor < text.length) {
        const nextNl = text.indexOf('\n', cursor);
        const lineSliceEnd = nextNl === -1 ? text.length : nextNl;
        const trimmedLine = text.slice(cursor, lineSliceEnd).trim();
        if (
          trimmedLine.length === 0 ||
          !/^[A-Za-z0-9+/=:-]{8,}$/.test(trimmedLine)
        ) {
          break;
        }
        cursor = nextNl === -1 ? text.length : nextNl + 1;
      }
    }

    spans.push({
      start: beginIdx,
      end: cursor,
      reason: 'PEM_PRIVATE_KEY',
    });
    pos = cursor;
  }
}

/**
 * Pass 2: Single linear pass over candidate token runs for API keys, JWTs,
 * Bearer credentials, and standalone high-entropy secrets.
 */
function scanSecretTokensLinear(
  text: string,
  spans: RedactionSpan[],
  extraReasons: Set<PublicWriteBlockReason>,
): void {
  let i = 0;
  let prevWordLower = '';
  let prevWordEnd = -1;
  let sawAssignmentDelimiter = false;

  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (!isSecretTokenCoreChar(code)) {
      if (code === 61 || code === 58) {
        // '=' or ':'
        sawAssignmentDelimiter = true;
      } else if (
        code !== 32 && // space
        code !== 9 && // tab
        code !== 34 && // "
        code !== 39 // '
      ) {
        prevWordLower = '';
        sawAssignmentDelimiter = false;
      }
      i++;
      continue;
    }

    const start = i;
    while (i < text.length && isSecretTokenCoreChar(text.charCodeAt(i))) {
      i++;
    }
    const coreEnd = i;
    const coreLower =
      coreEnd - start >= 3 && coreEnd - start <= 48
        ? text.slice(start, coreEnd).toLowerCase()
        : '';
    const isAssignmentKeyName =
      coreLower.length > 0 &&
      SECRET_ASSIGNMENT_KEYS.has(coreLower.replace(/-/g, '_'));

    // Include up to 2 trailing '=' base64 padding chars on non-key tokens
    if (!isAssignmentKeyName && coreEnd - start >= 14) {
      let eqCount = 0;
      while (i < text.length && text.charCodeAt(i) === 61 && eqCount < 2) {
        const afterEq = i + 1 < text.length ? text.charCodeAt(i + 1) : -1;
        if (
          afterEq !== -1 &&
          (isSecretTokenCoreChar(afterEq) || afterEq === 34 || afterEq === 39)
        ) {
          // '=' is an assignment separator between key=value, not trailing base64 padding
          break;
        }
        i++;
        eqCount++;
      }
    }

    const end = i;
    const rawToken = text.slice(start, end);
    // Trim trailing punctuation '.' or '-' that ends a sentence
    let cleanEnd = end;
    while (
      cleanEnd > start &&
      (text.charCodeAt(cleanEnd - 1) === 46 || text.charCodeAt(cleanEnd - 1) === 45)
    ) {
      cleanEnd--;
    }
    const token = cleanEnd === end ? rawToken : text.slice(start, cleanEnd);
    const tokenLen = token.length;

    const precededByBearer =
      prevWordLower === 'bearer' &&
      !sawAssignmentDelimiter &&
      prevWordEnd !== -1 &&
      start - prevWordEnd <= 8 &&
      /^[ \t]+['"]?$/.test(text.slice(prevWordEnd, start));

    const precededBySecretKeyAssignment =
      sawAssignmentDelimiter &&
      SECRET_ASSIGNMENT_KEYS.has(prevWordLower.replace(/-/g, '_')) &&
      prevWordEnd !== -1 &&
      start - prevWordEnd <= 12;

    if (tokenLen >= 12 && tokenLen <= 4096) {
      const jwt = isJwtToken(token);
      const apiKey = !jwt && isKnownApiKeyPrefix(token);

      if (precededByBearer && tokenLen >= 16) {
        const classes = analyzeCharClasses(token);
        const looksLikeSecretBearer =
          jwt ||
          apiKey ||
          classes.hasDigit ||
          (classes.hasUpper && classes.hasLower) ||
          classes.hasSymbol ||
          shannonEntropy(token) >= 3.2;

        if (looksLikeSecretBearer) {
          if (jwt) extraReasons.add('JWT_TOKEN');
          if (apiKey) extraReasons.add('API_KEY');
          spans.push({
            start,
            end: cleanEnd,
            reason: 'BEARER_SECRET',
          });
        }
      } else if (jwt) {
        spans.push({
          start,
          end: cleanEnd,
          reason: 'JWT_TOKEN',
        });
      } else if (apiKey) {
        spans.push({
          start,
          end: cleanEnd,
          reason: 'API_KEY',
        });
      } else if (precededBySecretKeyAssignment) {
        spans.push({
          start,
          end: cleanEnd,
          reason: 'HIGH_ENTROPY_SECRET',
        });
      } else if (token.includes('/')) {
        // Inspect slash-delimited URL/path segments so keys embedded in URLs cannot slip past
        let segCursor = 0;
        let matchedSegment = false;
        for (const seg of token.split('/')) {
          const segStart = start + segCursor;
          const segEnd = segStart + seg.length;
          segCursor += seg.length + 1;
          if (seg.length >= 16) {
            if (isJwtToken(seg)) {
              spans.push({ start: segStart, end: segEnd, reason: 'JWT_TOKEN' });
              matchedSegment = true;
            } else if (isKnownApiKeyPrefix(seg)) {
              spans.push({ start: segStart, end: segEnd, reason: 'API_KEY' });
              matchedSegment = true;
            } else if (
              seg.length >= 32 &&
              seg.length <= 512 &&
              !UUID_EXACT_RE.test(seg)
            ) {
              if (HEX_SECRET_RE.test(seg) && shannonEntropy(seg) >= 3.3) {
                spans.push({
                  start: segStart,
                  end: segEnd,
                  reason: 'HIGH_ENTROPY_SECRET',
                });
                matchedSegment = true;
              } else {
                const segClasses = analyzeCharClasses(seg);
                if (
                  segClasses.hasDigit &&
                  segClasses.hasUpper &&
                  segClasses.hasLower &&
                  shannonEntropy(seg) >= 3.85
                ) {
                  spans.push({
                    start: segStart,
                    end: segEnd,
                    reason: 'HIGH_ENTROPY_SECRET',
                  });
                  matchedSegment = true;
                }
              }
            }
          }
        }

        // Full-token check for slash-containing Base64 secrets (e.g. 40-char AWS Secret Access Keys)
        if (
          !matchedSegment &&
          !token.endsWith('/') &&
          !token.startsWith('http') &&
          SLASH_BASE64_SECRET_RE.test(token)
        ) {
          const classes = analyzeCharClasses(token);
          if (
            classes.hasDigit &&
            classes.hasUpper &&
            classes.hasLower &&
            shannonEntropy(token) >= 3.85
          ) {
            spans.push({
              start,
              end: cleanEnd,
              reason: 'HIGH_ENTROPY_SECRET',
            });
          }
        }
      } else if (
        tokenLen >= 32 &&
        tokenLen <= 512 &&
        !UUID_EXACT_RE.test(token) &&
        !token.startsWith('http')
      ) {
        if (HEX_SECRET_RE.test(token) && shannonEntropy(token) >= 3.3) {
          spans.push({
            start,
            end: cleanEnd,
            reason: 'HIGH_ENTROPY_SECRET',
          });
        } else {
          const classes = analyzeCharClasses(token);
          if (
            classes.hasDigit &&
            classes.hasUpper &&
            classes.hasLower &&
            shannonEntropy(token) >= 3.85
          ) {
            spans.push({
              start,
              end: cleanEnd,
              reason: 'HIGH_ENTROPY_SECRET',
            });
          }
        }
      }
    }

    if (tokenLen >= 3 && tokenLen <= 48) {
      prevWordLower = token.toLowerCase();
      prevWordEnd = cleanEnd;
    } else {
      prevWordLower = '';
      prevWordEnd = -1;
    }
    sawAssignmentDelimiter = false;
  }
}

function isValidEmailDomain(domain: string): boolean {
  if (domain.length < 4 || domain.length > 253 || !domain.includes('.')) {
    return false;
  }
  if (domain.includes('..')) {
    return false;
  }
  const labels = domain.split('.');
  if (labels.length < 2) {
    return false;
  }
  for (const label of labels) {
    if (
      label.length === 0 ||
      label.length > 63 ||
      label.startsWith('-') ||
      label.endsWith('-')
    ) {
      return false;
    }
  }
  const tld = labels[labels.length - 1]!;
  if (tld.length < 2 || tld.length > 24) {
    return false;
  }
  for (let i = 0; i < tld.length; i++) {
    if (!isAsciiAlpha(tld.charCodeAt(i))) {
      return false;
    }
  }
  return true;
}

/**
 * Pass 3: Linear `O(N)` email address scanner anchored on `@` via `indexOf`.
 * Bounded RFC 5321 local/domain lookaround prevents quadratic backtracking on `'a'.repeat(N) + '@'`.
 */
function scanEmailsLinear(text: string, spans: RedactionSpan[]): void {
  let pos = 0;

  while (pos < text.length) {
    const atIdx = text.indexOf('@', pos);
    if (atIdx === -1) {
      break;
    }

    const minLocalStart = Math.max(0, atIdx - 64);
    let left = atIdx;
    while (left > minLocalStart && isEmailLocalChar(text.charCodeAt(left - 1))) {
      left--;
    }
    while (
      left < atIdx &&
      (text.charCodeAt(left) === 46 || text.charCodeAt(left) === 45)
    ) {
      left++;
    }

    const local = text.slice(left, atIdx);
    let localHasAlnum = false;
    for (let k = 0; k < local.length; k++) {
      if (isAsciiAlnum(local.charCodeAt(k))) {
        localHasAlnum = true;
        break;
      }
    }

    const validLocal =
      local.length >= 1 &&
      localHasAlnum &&
      !local.endsWith('.') &&
      !local.includes('..');

    if (!validLocal) {
      pos = atIdx + 1;
      continue;
    }

    const maxDomainEnd = Math.min(text.length, atIdx + 1 + 253);
    let right = atIdx + 1;
    while (right < maxDomainEnd && isEmailDomainChar(text.charCodeAt(right))) {
      right++;
    }
    while (
      right > atIdx + 1 &&
      (text.charCodeAt(right - 1) === 46 || text.charCodeAt(right - 1) === 45)
    ) {
      right--;
    }

    const domain = text.slice(atIdx + 1, right);
    const followedByAt = right < text.length && text.charCodeAt(right) === 64;

    if (!followedByAt && isValidEmailDomain(domain)) {
      spans.push({
        start: left,
        end: right,
        reason: 'EMAIL_PII',
      });
      pos = right;
    } else {
      pos = atIdx + 1;
    }
  }
}

function isPhoneBoundaryBefore(text: string, idx: number): boolean {
  if (idx === 0) {
    return true;
  }
  const prev = text.charCodeAt(idx - 1);
  return (
    !isAsciiAlnum(prev) &&
    prev !== 95 && // _
    prev !== 45 && // -
    prev !== 43 // +
  );
}

function isPhoneBoundaryAfter(text: string, idx: number): boolean {
  if (idx >= text.length) {
    return true;
  }
  const next = text.charCodeAt(idx);
  return !isAsciiAlnum(next) && next !== 95 && next !== 45;
}

function isValidPhoneCandidate(
  candidate: string,
  hasPlus: boolean,
  digitGroups: number[],
  firstDigitCode: number,
): boolean {
  const totalDigits = digitGroups.reduce((sum, g) => sum + g, 0);

  // Verify parentheses balance
  let openParens = 0;
  for (let i = 0; i < candidate.length; i++) {
    const c = candidate.charCodeAt(i);
    if (c === 40) {
      openParens++;
    } else if (c === 41) {
      openParens--;
      if (openParens < 0) {
        return false;
      }
    }
  }
  if (openParens !== 0) {
    return false;
  }

  if (hasPlus) {
    return totalDigits >= 8 && totalDigits <= 15 && firstDigitCode !== 48; // '+' + 1..9...
  }

  // NANP formatted 3-3-4 or 1-3-3-4
  if (
    digitGroups.length === 3 &&
    digitGroups[0] === 3 &&
    digitGroups[1] === 3 &&
    digitGroups[2] === 4
  ) {
    return true;
  }
  if (
    digitGroups.length === 4 &&
    digitGroups[0] === 1 &&
    firstDigitCode === 49 && // '1'
    digitGroups[1] === 3 &&
    digitGroups[2] === 3 &&
    digitGroups[3] === 4
  ) {
    return true;
  }

  // Unbroken 10-digit NANP phone starting with 2..9 (excludes 13-digit epoch timestamps)
  if (
    digitGroups.length === 1 &&
    digitGroups[0] === 10 &&
    firstDigitCode >= 50 &&
    firstDigitCode <= 57
  ) {
    return true;
  }

  return false;
}

/**
 * Pass 4: Single left-to-right `O(N)` phone number scanner.
 * Fast-forwards past oversized numeric/UUID tokens so `'1'.repeat(100_000)` scans in one pass.
 */
function scanPhonesLinear(text: string, spans: RedactionSpan[]): void {
  let i = 0;

  while (i < text.length) {
    const c = text.charCodeAt(i);
    const isStartChar =
      c === 43 || // '+'
      c === 40 || // '('
      isAsciiDigit(c);

    if (!isStartChar) {
      i++;
      continue;
    }

    if (!isPhoneBoundaryBefore(text, i)) {
      // Fast-forward past current alphanumeric/hyphen run
      i++;
      while (
        i < text.length &&
        (isAsciiAlnum(text.charCodeAt(i)) || text.charCodeAt(i) === 45)
      ) {
        i++;
      }
      continue;
    }

    const hasPlus = c === 43;
    let j = i + (hasPlus ? 1 : 0);
    const digitGroups: number[] = [];
    let currentGroup = 0;
    let firstDigitCode = -1;
    let totalDigits = 0;
    let openParens = 0;
    let overflowed = false;

    while (j < text.length) {
      const ch = text.charCodeAt(j);
      if (isAsciiDigit(ch)) {
        if (firstDigitCode === -1) {
          firstDigitCode = ch;
        }
        currentGroup++;
        totalDigits++;
        j++;
        if (totalDigits > 16) {
          overflowed = true;
          break;
        }
        continue;
      }

      if (ch === 40) {
        // '(' allowed before digits only when no '(' is currently open inside this candidate
        if (
          openParens === 0 &&
          j + 1 < text.length &&
          isAsciiDigit(text.charCodeAt(j + 1))
        ) {
          if (currentGroup > 0) {
            digitGroups.push(currentGroup);
            currentGroup = 0;
          }
          openParens++;
          j++;
          continue;
        }
        break;
      }

      if (ch === 41) {
        // ')' allowed only when matching an '(' opened inside this candidate
        if (openParens > 0 && currentGroup > 0) {
          openParens--;
          digitGroups.push(currentGroup);
          currentGroup = 0;
          j++;
          continue;
        }
        break;
      }

      if (ch === 32 || ch === 45 || ch === 46) {
        // ' ', '-', '.' allowed only when immediately followed by '(' or a digit
        const nextCh = j + 1 < text.length ? text.charCodeAt(j + 1) : -1;
        if (nextCh === 40 || (nextCh !== -1 && isAsciiDigit(nextCh))) {
          if (currentGroup > 0) {
            digitGroups.push(currentGroup);
            currentGroup = 0;
          }
          j++;
          continue;
        }
        break;
      }

      break;
    }

    if (overflowed) {
      while (
        j < text.length &&
        (isAsciiAlnum(text.charCodeAt(j)) || text.charCodeAt(j) === 45)
      ) {
        j++;
      }
      i = j;
      continue;
    }

    if (currentGroup > 0) {
      digitGroups.push(currentGroup);
    }

    if (!isPhoneBoundaryAfter(text, j)) {
      while (
        j < text.length &&
        (isAsciiAlnum(text.charCodeAt(j)) || text.charCodeAt(j) === 45)
      ) {
        j++;
      }
      i = j;
      continue;
    }

    const candidate = text.slice(i, j);
    if (
      openParens === 0 &&
      firstDigitCode !== -1 &&
      isValidPhoneCandidate(candidate, hasPlus, digitGroups, firstDigitCode)
    ) {
      spans.push({
        start: i,
        end: j,
        reason: 'PHONE_PII',
      });
      i = j;
    } else if (isAsciiDigit(c)) {
      i++;
      while (i < text.length && isAsciiDigit(text.charCodeAt(i))) {
        i++;
      }
    } else {
      i += 1;
    }
  }
}

/**
 * Scans untrusted public write text for secrets (API keys, PEM blocks, JWTs,
 * high-entropy bearer strings) and PII (emails, phone numbers) in linear `O(N)` time.
 */
export function scanPublicWriteForSecretsOrPii(text: string): PublicWriteScanResult {
  if (typeof text !== 'string' || text.length === 0) {
    return {
      safe: true,
      reasons: [],
      sanitizedText: '',
    };
  }

  const spans: RedactionSpan[] = [];
  const extraReasons = new Set<PublicWriteBlockReason>();

  scanPemBlocksLinear(text, spans);
  scanSecretTokensLinear(text, spans, extraReasons);
  scanEmailsLinear(text, spans);
  scanPhonesLinear(text, spans);

  if (spans.length === 0) {
    return {
      safe: true,
      reasons: [],
      sanitizedText: text,
    };
  }

  spans.sort((a, b) => a.start - b.start || b.end - a.end);

  const reasons: PublicWriteBlockReason[] = [];
  const seenReasons = new Set<PublicWriteBlockReason>();
  const recordReason = (r: PublicWriteBlockReason): void => {
    if (!seenReasons.has(r)) {
      seenReasons.add(r);
      reasons.push(r);
    }
  };

  const merged: RedactionSpan[] = [];
  for (const span of spans) {
    recordReason(span.reason);
    const last = merged[merged.length - 1];
    if (!last || span.start >= last.end) {
      merged.push({ ...span });
    } else if (span.end > last.end) {
      last.end = span.end;
    }
  }

  for (const extra of extraReasons) {
    recordReason(extra);
  }

  const parts: string[] = [];
  let cursor = 0;
  for (const span of merged) {
    if (span.start > cursor) {
      parts.push(text.slice(cursor, span.start));
    }
    parts.push(`[REDACTED:${span.reason}]`);
    cursor = span.end;
  }
  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }

  return {
    safe: false,
    reasons,
    sanitizedText: parts.join(''),
  };
}

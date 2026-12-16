import dns from 'node:dns/promises';
import {
  DncRegistryService,
  tryCanonicalizeEmailAndDomain,
} from './dnc-normalizer.js';

export type EmailVerificationStatus =
  | 'VALID'
  | 'INVALID_SYNTAX'
  | 'SUPPRESSED_DNC'
  | 'DISPOSABLE'
  | 'NO_MX'
  | 'BYOK_INVALID'
  | 'RISKY_CATCH_ALL'
  | 'UNKNOWN';

export type ByokEmailVerifier =
  | 'zerobounce'
  | 'hunter'
  | 'neverbounce'
  | 'sandbox';

export interface MxRecord {
  exchange: string;
  priority: number;
}

export interface VerifyEmailInput {
  workspaceId: string;
  email: string;
  byokVerifier?: ByokEmailVerifier;
  apiKey?: string;
}

export interface EmailVerificationResult {
  workspaceId: string;
  rawEmail: string;
  canonicalEmail: string | null;
  domainAscii: string | null;
  status: EmailVerificationStatus;
  verified: boolean;
  reasons: string[];
  mxRecords: MxRecord[];
  dncMatchedRule?: string;
  providerUsed:
    | 'dns_mx_dnc'
    | 'zerobounce'
    | 'hunter'
    | 'neverbounce'
    | 'sandbox';
}

export interface EmailVerificationServiceDeps {
  dnc?: DncRegistryService;
  resolveMx?: (domain: string) => Promise<MxRecord[]>;
  disposableDomains?: Iterable<string>;
  fetchImpl?: typeof fetch;
  apiKeys?: Record<string, string>;
  sandboxMode?: boolean;
}

export const BUILT_IN_DISPOSABLE_DOMAINS = new Set<string>([
  'mailinator.com',
  'guerrillamail.com',
  'tempmail.com',
  '10minutemail.com',
  'yopmail.com',
  'trashmail.com',
  'sharklasers.com',
  'getnada.com',
  'temp-mail.org',
  'dispostable.com',
  'maildrop.cc',
  'throwawaymail.com',
]);

async function defaultResolveMx(domain: string): Promise<MxRecord[]> {
  try {
    const records = await dns.resolveMx(domain);
    return records.map((r) => ({
      exchange: r.exchange,
      priority: r.priority,
    }));
  } catch {
    return [];
  }
}

/**
 * Clean-room Email Verification Service combining NFKC + IDNA email/DNC checks,
 * built-in disposable domain filtering, DNS MX record lookup, and optional
 * HTTPS BYOK verification (ZeroBounce, Hunter, NeverBounce) or Sandbox mode.
 *
 * Strictly zero raw TCP SMTP probing (never opens port twenty-five sockets).
 */
export class EmailVerificationService {
  private readonly dnc: DncRegistryService;
  private readonly resolveMxFn: (domain: string) => Promise<MxRecord[]>;
  private readonly disposableDomains: Set<string>;
  private readonly fetchImpl: typeof fetch;
  private readonly apiKeys: Record<string, string>;
  private readonly sandboxMode: boolean;

  constructor(deps: EmailVerificationServiceDeps = {}) {
    this.dnc = deps.dnc ?? new DncRegistryService();
    this.resolveMxFn = deps.resolveMx ?? defaultResolveMx;
    this.disposableDomains = new Set<string>(BUILT_IN_DISPOSABLE_DOMAINS);
    if (deps.disposableDomains) {
      for (const domain of deps.disposableDomains) {
        const trimmed = domain.trim().toLowerCase();
        if (trimmed) {
          this.disposableDomains.add(trimmed);
        }
      }
    }
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.apiKeys = deps.apiKeys ?? {};
    this.sandboxMode = deps.sandboxMode ?? false;
  }

  private async verifyWithByokHttps(
    verifier: Exclude<ByokEmailVerifier, 'sandbox'>,
    canonicalEmail: string,
    apiKey: string,
  ): Promise<{ status: EmailVerificationStatus; reason?: string }> {
    if (verifier === 'zerobounce') {
      const url = `https://api.zerobounce.net/v2/validate?api_key=${encodeURIComponent(apiKey)}&email=${encodeURIComponent(canonicalEmail)}`;
      const res = await this.fetchImpl(url, {
        method: 'GET',
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        return { status: 'UNKNOWN', reason: `BYOK_HTTP_${res.status}` };
      }
      const data = (await res.json()) as { status?: string };
      const st = (data.status ?? '').toLowerCase();
      if (st === 'valid') return { status: 'VALID' };
      if (st === 'disposable') {
        return { status: 'DISPOSABLE', reason: 'BYOK_DISPOSABLE' };
      }
      if (st === 'catch-all') {
        return { status: 'RISKY_CATCH_ALL', reason: 'BYOK_CATCH_ALL' };
      }
      if (
        st === 'invalid' ||
        st === 'spamtrap' ||
        st === 'abuse' ||
        st === 'do_not_mail'
      ) {
        return { status: 'BYOK_INVALID', reason: `ZEROBOUNCE_${st.toUpperCase()}` };
      }
      return { status: 'UNKNOWN', reason: `ZEROBOUNCE_${st.toUpperCase() || 'UNKNOWN'}` };
    }

    if (verifier === 'hunter') {
      const url = `https://api.hunter.io/v2/email-verifier?email=${encodeURIComponent(canonicalEmail)}&api_key=${encodeURIComponent(apiKey)}`;
      const res = await this.fetchImpl(url, {
        method: 'GET',
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        return { status: 'UNKNOWN', reason: `BYOK_HTTP_${res.status}` };
      }
      const data = (await res.json()) as { data?: { status?: string } };
      const st = (data.data?.status ?? '').toLowerCase();
      if (st === 'valid') return { status: 'VALID' };
      if (st === 'disposable') {
        return { status: 'DISPOSABLE', reason: 'BYOK_DISPOSABLE' };
      }
      if (st === 'accept_all') {
        return { status: 'RISKY_CATCH_ALL', reason: 'BYOK_CATCH_ALL' };
      }
      if (st === 'invalid') {
        return { status: 'BYOK_INVALID', reason: 'HUNTER_INVALID' };
      }
      return { status: 'UNKNOWN', reason: `HUNTER_${st.toUpperCase() || 'UNKNOWN'}` };
    }

    // NeverBounce v4 HTTPS single check
    const url = `https://api.neverbounce.com/v4/single/check?key=${encodeURIComponent(apiKey)}&email=${encodeURIComponent(canonicalEmail)}`;
    const res = await this.fetchImpl(url, {
      method: 'GET',
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      return { status: 'UNKNOWN', reason: `BYOK_HTTP_${res.status}` };
    }
    const data = (await res.json()) as { result?: string };
    const st = (data.result ?? '').toLowerCase();
    if (st === 'valid') return { status: 'VALID' };
    if (st === 'disposable') {
      return { status: 'DISPOSABLE', reason: 'BYOK_DISPOSABLE' };
    }
    if (st === 'catchall') {
      return { status: 'RISKY_CATCH_ALL', reason: 'BYOK_CATCH_ALL' };
    }
    if (st === 'invalid') {
      return { status: 'BYOK_INVALID', reason: 'NEVERBOUNCE_INVALID' };
    }
    return { status: 'UNKNOWN', reason: `NEVERBOUNCE_${st.toUpperCase() || 'UNKNOWN'}` };
  }

  async verifyEmail(input: VerifyEmailInput): Promise<EmailVerificationResult> {
    const cleanWs = input.workspaceId.trim();
    const parts = tryCanonicalizeEmailAndDomain(input.email);
    if (!parts) {
      return {
        workspaceId: cleanWs,
        rawEmail: input.email,
        canonicalEmail: null,
        domainAscii: null,
        status: 'INVALID_SYNTAX',
        verified: false,
        reasons: ['INVALID_EMAIL_SYNTAX'],
        mxRecords: [],
        providerUsed: 'dns_mx_dnc',
      };
    }

    const dncMatch = this.dnc.isSuppressed(cleanWs, parts.email);
    if (dncMatch.suppressed) {
      return {
        workspaceId: cleanWs,
        rawEmail: input.email,
        canonicalEmail: parts.email,
        domainAscii: parts.domainAscii,
        status: 'SUPPRESSED_DNC',
        verified: false,
        reasons: ['DNC_MATCH'],
        mxRecords: [],
        dncMatchedRule: dncMatch.matchedRule,
        providerUsed: 'dns_mx_dnc',
      };
    }

    if (this.disposableDomains.has(parts.domainAscii)) {
      return {
        workspaceId: cleanWs,
        rawEmail: input.email,
        canonicalEmail: parts.email,
        domainAscii: parts.domainAscii,
        status: 'DISPOSABLE',
        verified: false,
        reasons: ['DISPOSABLE_DOMAIN'],
        mxRecords: [],
        providerUsed: 'dns_mx_dnc',
      };
    }

    const rawMx = await this.resolveMxFn(parts.domainAscii);
    const validMx = rawMx
      .filter((r) => {
        const ex = r.exchange?.trim() ?? '';
        return ex.length > 0 && ex !== '.';
      })
      .sort((a, b) => a.priority - b.priority);

    if (validMx.length === 0) {
      return {
        workspaceId: cleanWs,
        rawEmail: input.email,
        canonicalEmail: parts.email,
        domainAscii: parts.domainAscii,
        status: 'NO_MX',
        verified: false,
        reasons: ['NO_MX_RECORDS'],
        mxRecords: [],
        providerUsed: 'dns_mx_dnc',
      };
    }

    const verifier = input.byokVerifier;
    if (!verifier || verifier === 'sandbox') {
      return {
        workspaceId: cleanWs,
        rawEmail: input.email,
        canonicalEmail: parts.email,
        domainAscii: parts.domainAscii,
        status: 'VALID',
        verified: true,
        reasons: [],
        mxRecords: validMx,
        providerUsed: verifier === 'sandbox' ? 'sandbox' : 'dns_mx_dnc',
      };
    }

    const apiKey = (input.apiKey ?? this.apiKeys[verifier] ?? '').trim();
    if (!apiKey) {
      return {
        workspaceId: cleanWs,
        rawEmail: input.email,
        canonicalEmail: parts.email,
        domainAscii: parts.domainAscii,
        status: 'VALID',
        verified: true,
        reasons: [],
        mxRecords: validMx,
        providerUsed: this.sandboxMode ? 'sandbox' : 'dns_mx_dnc',
      };
    }

    const byokResult = await this.verifyWithByokHttps(
      verifier,
      parts.email,
      apiKey,
    );
    return {
      workspaceId: cleanWs,
      rawEmail: input.email,
      canonicalEmail: parts.email,
      domainAscii: parts.domainAscii,
      status: byokResult.status,
      verified: byokResult.status === 'VALID',
      reasons: byokResult.reason ? [byokResult.reason] : [],
      mxRecords: validMx,
      providerUsed: verifier,
    };
  }
}

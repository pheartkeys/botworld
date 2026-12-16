import { randomUUID } from 'node:crypto';
import { domainToASCII } from 'node:url';

const ZERO_WIDTH_AND_INVISIBLE_RE =
  /[\u00ad\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g;
const IDEOGRAPHIC_DOT_RE = /[\u3002\uff61]/g;
const WHITESPACE_RE = /\s/;
const DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export class InvalidEmailError extends Error {
  readonly statusCode = 400;
  readonly code = 'INVALID_EMAIL';

  constructor(message: string) {
    super(message);
    this.name = 'InvalidEmailError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface CanonicalEmailParts {
  email: string;
  localPart: string;
  domainAscii: string;
}

export interface DncSuppressionRecord {
  id: string;
  workspaceId: string;
  kind: 'EMAIL' | 'DOMAIN';
  canonicalValue: string;
  reason: string;
  createdAtMs: number;
}

export interface DncCheckResult {
  suppressed: boolean;
  matchedRule?: string;
  reason?: string;
}

function stripInvisibleAndNormalizeNfkc(value: string): string {
  return value
    .replace(ZERO_WIDTH_AND_INVISIBLE_RE, '')
    .normalize('NFKC')
    .trim()
    .toLowerCase();
}

/**
 * Canonicalizes a domain name using Unicode NFKC normalization followed by
 * UTS-46 / IDNA Punycode (`domainToASCII`) conversion.
 */
export function canonicalizeDomain(rawDomain: string): string {
  if (typeof rawDomain !== 'string') {
    throw new InvalidEmailError('Domain must be a non-empty string');
  }

  let normalized = stripInvisibleAndNormalizeNfkc(rawDomain)
    .replace(IDEOGRAPHIC_DOT_RE, '.')
    .replace(/\.+$/, '');

  if (!normalized || normalized.includes('@') || WHITESPACE_RE.test(normalized)) {
    throw new InvalidEmailError(`Invalid domain "${rawDomain}"`);
  }

  const ascii = domainToASCII(normalized).toLowerCase();
  if (!ascii || ascii.length > 253 || !ascii.includes('.')) {
    throw new InvalidEmailError(`Invalid domain "${rawDomain}"`);
  }

  const labels = ascii.split('.');
  for (const label of labels) {
    if (!DOMAIN_LABEL_RE.test(label)) {
      throw new InvalidEmailError(`Invalid domain label in "${rawDomain}"`);
    }
  }

  return ascii;
}

/**
 * Canonicalizes an email address using Unicode NFKC normalization on both
 * local-part and domain plus IDNA Punycode (`domainToASCII`) on the domain,
 * neutralizing fullwidth/Unicode homoglyph and zero-width evasions.
 */
export function canonicalizeEmailAndDomain(
  rawEmail: string,
): CanonicalEmailParts {
  if (typeof rawEmail !== 'string') {
    throw new InvalidEmailError('Email must be a non-empty string');
  }

  const normalized = stripInvisibleAndNormalizeNfkc(rawEmail);
  const firstAt = normalized.indexOf('@');
  const lastAt = normalized.lastIndexOf('@');

  if (firstAt <= 0 || firstAt !== lastAt || firstAt === normalized.length - 1) {
    throw new InvalidEmailError(`Invalid email address "${rawEmail}"`);
  }

  const localPart = normalized.slice(0, firstAt);
  const rawDomain = normalized.slice(firstAt + 1);

  if (
    localPart.length === 0 ||
    localPart.length > 64 ||
    WHITESPACE_RE.test(localPart) ||
    /[\u0000-\u001f\u007f]/.test(localPart)
  ) {
    throw new InvalidEmailError(`Invalid email local-part in "${rawEmail}"`);
  }

  const domainAscii = canonicalizeDomain(rawDomain);
  return {
    email: `${localPart}@${domainAscii}`,
    localPart,
    domainAscii,
  };
}

export function tryCanonicalizeEmailAndDomain(
  rawEmail: string,
): CanonicalEmailParts | null {
  try {
    return canonicalizeEmailAndDomain(rawEmail);
  } catch {
    return null;
  }
}

export function tryCanonicalizeDomain(rawDomain: string): string | null {
  try {
    return canonicalizeDomain(rawDomain);
  } catch {
    return null;
  }
}

function canonicalizeDncTarget(emailOrDomain: string): {
  kind: 'EMAIL' | 'DOMAIN';
  canonical: string;
} {
  const preNormalized = stripInvisibleAndNormalizeNfkc(emailOrDomain);
  if (preNormalized.includes('@')) {
    const parts = canonicalizeEmailAndDomain(preNormalized);
    return { kind: 'EMAIL', canonical: parts.email };
  }
  const domainAscii = canonicalizeDomain(preNormalized);
  return { kind: 'DOMAIN', canonical: domainAscii };
}

function buildDncKey(kind: 'EMAIL' | 'DOMAIN', canonicalValue: string): string {
  return `${kind}:${canonicalValue}`;
}

export interface AddDncSuppressionInput {
  workspaceId: string;
  emailOrDomain: string;
  reason: string;
  nowMs?: number;
}

/**
 * Tenant-scoped Do-Not-Contact (DNC) suppression registry enforcing NFKC + IDNA
 * canonical matching for both exact emails and domains (including subdomains).
 */
export class DncRegistryService {
  private readonly recordsByWorkspace = new Map<
    string,
    Map<string, DncSuppressionRecord>
  >();

  private getWorkspaceMap(
    workspaceId: string,
  ): Map<string, DncSuppressionRecord> {
    const cleanWs = workspaceId.trim();
    if (!cleanWs) {
      throw new InvalidEmailError('workspaceId must be non-empty');
    }
    let map = this.recordsByWorkspace.get(cleanWs);
    if (!map) {
      map = new Map<string, DncSuppressionRecord>();
      this.recordsByWorkspace.set(cleanWs, map);
    }
    return map;
  }

  addSuppression(input: AddDncSuppressionInput): DncSuppressionRecord {
    const cleanWs = input.workspaceId.trim();
    const cleanReason = input.reason.trim() || 'UNSUBSCRIBED';
    const target = canonicalizeDncTarget(input.emailOrDomain);
    const key = buildDncKey(target.kind, target.canonical);
    const wsMap = this.getWorkspaceMap(cleanWs);

    const existing = wsMap.get(key);
    if (existing) {
      const updated: DncSuppressionRecord = {
        ...existing,
        reason: cleanReason,
      };
      wsMap.set(key, updated);
      return updated;
    }

    const record: DncSuppressionRecord = {
      id: randomUUID(),
      workspaceId: cleanWs,
      kind: target.kind,
      canonicalValue: target.canonical,
      reason: cleanReason,
      createdAtMs: input.nowMs ?? Date.now(),
    };
    wsMap.set(key, record);
    return record;
  }

  removeSuppression(workspaceId: string, emailOrDomain: string): boolean {
    const wsMap = this.recordsByWorkspace.get(workspaceId.trim());
    if (!wsMap) {
      return false;
    }
    try {
      const target = canonicalizeDncTarget(emailOrDomain);
      return wsMap.delete(buildDncKey(target.kind, target.canonical));
    } catch {
      return false;
    }
  }

  listSuppressions(workspaceId: string): DncSuppressionRecord[] {
    const wsMap = this.recordsByWorkspace.get(workspaceId.trim());
    if (!wsMap) {
      return [];
    }
    return Array.from(wsMap.values());
  }

  isSuppressed(workspaceId: string, rawEmailOrDomain: string): DncCheckResult {
    const wsMap = this.recordsByWorkspace.get(workspaceId.trim());
    if (!wsMap || wsMap.size === 0) {
      return { suppressed: false };
    }

    const emailParts = tryCanonicalizeEmailAndDomain(rawEmailOrDomain);
    if (emailParts) {
      const exactMatch = wsMap.get(buildDncKey('EMAIL', emailParts.email));
      if (exactMatch) {
        return {
          suppressed: true,
          matchedRule: exactMatch.canonicalValue,
          reason: exactMatch.reason,
        };
      }
      return this.checkDomainHierarchy(wsMap, emailParts.domainAscii);
    }

    const domainAscii = tryCanonicalizeDomain(rawEmailOrDomain);
    if (domainAscii) {
      return this.checkDomainHierarchy(wsMap, domainAscii);
    }

    return { suppressed: false };
  }

  private checkDomainHierarchy(
    wsMap: Map<string, DncSuppressionRecord>,
    domainAscii: string,
  ): DncCheckResult {
    let candidate = domainAscii;
    while (candidate.includes('.')) {
      const domainMatch = wsMap.get(buildDncKey('DOMAIN', candidate));
      if (domainMatch) {
        return {
          suppressed: true,
          matchedRule: domainMatch.canonicalValue,
          reason: domainMatch.reason,
        };
      }
      const dotIdx = candidate.indexOf('.');
      if (dotIdx === -1) {
        break;
      }
      candidate = candidate.slice(dotIdx + 1);
    }
    return { suppressed: false };
  }
}

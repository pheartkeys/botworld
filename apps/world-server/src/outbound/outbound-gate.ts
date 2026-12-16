import {
  DncRegistryService,
  tryCanonicalizeDomain,
  tryCanonicalizeEmailAndDomain,
} from './dnc-normalizer.js';
import type { EmailVerificationStatus } from './verification-service.js';

export const OUTBOUND_GATE_REJECTION_CODES = [
  'SUBJECT_TOO_LONG',
  'BODY_TOO_LONG',
  'TOO_MANY_LINKS',
  'UNRESOLVED_MERGE_TAG',
  'SPAM_OR_AI_TELL_DETECTED',
  'DNC_MATCH',
  'UNVERIFIED_RECIPIENT',
  'MISSING_UNSUBSCRIBE',
] as const;

export type OutboundGateRejectionCode =
  (typeof OUTBOUND_GATE_REJECTION_CODES)[number];

export const MAX_OUTBOUND_SUBJECT_CHARS = 90;
export const MAX_OUTBOUND_BODY_WORDS = 220;
export const MAX_OUTBOUND_LINKS = 1;

export const AI_TELL_AND_SPAM_PHRASES = [
  'i hope this email finds you well',
  'hope this email finds you well',
  'delve into',
  "in today's fast-paced world",
  'tapestry of',
  'synergize',
  '100% free',
  'act now',
  'wire transfer',
  'guaranteed results',
  'urgent action required',
] as const;

const ZERO_WIDTH_RE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g;
const UNSUBSCRIBE_TEXT_RE = /\b(unsubscribe|opt[\s-]?out|reply\s+stop)\b/i;

export interface OutboundGateInput {
  workspaceId: string;
  recipientEmail: string;
  subject: string;
  body: string;
  verificationStatus?: EmailVerificationStatus;
  hasUnsubscribeFooter?: boolean;
  dncDomains?: string[];
  dncEmails?: string[];
}

export interface OutboundGateResult {
  allowed: boolean;
  reasons: OutboundGateRejectionCode[];
  canonicalRecipient: string;
}

export interface OutboundGateValidatorDeps {
  dnc?: DncRegistryService;
  intelMediaBaseUrl?: string;
  internalToken?: string;
  fetchImpl?: typeof fetch;
}

interface TextSpan {
  start: number;
  end: number;
}

function normalizeForLexicalScan(raw: string): string {
  return raw
    .replace(ZERO_WIDTH_RE, '')
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function isAsciiWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

function isUrlChar(code: number): boolean {
  return (
    !isAsciiWhitespace(code) &&
    code !== 60 && // '<'
    code !== 62 && // '>'
    code !== 34 && // '"'
    code !== 39 && // '\''
    code !== 93 && // ']'
    code !== 41 // ')'
  );
}

/**
 * Counts distinct HTTP(S) URLs in linear O(N) time without double-counting
 * markdown `[label](url)` anchors (such as `[https://a.co](https://a.co)`).
 */
export function countUniqueOutboundLinks(text: string): number {
  const cleaned = text.replace(ZERO_WIDTH_RE, '');
  const coveredSpans: TextSpan[] = [];
  let linkCount = 0;

  // 1. Scan markdown links `[label](url)` linearly
  let i = 0;
  while (i < cleaned.length) {
    const openBracket = cleaned.indexOf('[', i);
    if (openBracket === -1) {
      break;
    }

    let b = openBracket + 1;
    while (
      b < cleaned.length &&
      cleaned.charCodeAt(b) !== 93 && // ']'
      cleaned.charCodeAt(b) !== 91 && // '['
      cleaned.charCodeAt(b) !== 10 // '\n'
    ) {
      b++;
    }

    if (
      b < cleaned.length &&
      cleaned.charCodeAt(b) === 93 &&
      b + 1 < cleaned.length &&
      cleaned.charCodeAt(b + 1) === 40 // '('
    ) {
      let p = b + 2;
      let depth = 1;
      while (p < cleaned.length && depth > 0) {
        const ch = cleaned.charCodeAt(p);
        if (ch === 10 || ch === 91) {
          break;
        }
        if (ch === 40) depth++;
        else if (ch === 41) depth--;
        p++;
      }

      if (depth === 0) {
        const target = cleaned.slice(b + 2, p - 1).trim();
        if (/^https?:\/\//i.test(target)) {
          linkCount++;
          coveredSpans.push({ start: openBracket, end: p });
        }
        i = p;
        continue;
      }
      i = p;
      continue;
    }

    i = b < cleaned.length && cleaned.charCodeAt(b) === 91 ? b : b + 1;
  }

  // 2. Scan raw `http://` / `https://` URLs outside already-covered markdown spans
  const lower = cleaned.toLowerCase();
  let spanIdx = 0;
  let pos = 0;

  while (pos < lower.length) {
    const nextHttp = lower.indexOf('http://', pos);
    const nextHttps = lower.indexOf('https://', pos);
    let hit = -1;
    if (nextHttp !== -1 && nextHttps !== -1) {
      hit = Math.min(nextHttp, nextHttps);
    } else {
      hit = nextHttp !== -1 ? nextHttp : nextHttps;
    }

    if (hit === -1) {
      break;
    }

    while (spanIdx < coveredSpans.length && coveredSpans[spanIdx].end <= hit) {
      spanIdx++;
    }

    if (
      spanIdx < coveredSpans.length &&
      hit >= coveredSpans[spanIdx].start &&
      hit < coveredSpans[spanIdx].end
    ) {
      pos = coveredSpans[spanIdx].end;
      continue;
    }

    let end = hit;
    while (end < cleaned.length && isUrlChar(cleaned.charCodeAt(end))) {
      end++;
    }

    linkCount++;
    pos = end > hit ? end : hit + 1;
  }

  return linkCount;
}

function hasUnresolvedMergeTag(text: string): boolean {
  const cleaned = text.replace(ZERO_WIDTH_RE, '');
  let pos = 0;
  while (pos < cleaned.length) {
    const open = cleaned.indexOf('{{', pos);
    if (open === -1) return false;
    const close = cleaned.indexOf('}}', open + 2);
    if (close === -1) return false;
    const inner = cleaned.slice(open + 2, close);
    if (!inner.includes('\n') && !inner.includes('{')) {
      return true;
    }
    pos = open + 2;
  }
  return false;
}

/**
 * Deterministic outbound compliance gate enforcing subject/body ceilings,
 * single-link limit, merge-tag completeness, zero-width-stripped AI-tell/spam
 * filtering, NFKC+IDNA DNC blocking, verification gating, and unsubscribe footer checks.
 */
export class OutboundGateValidator {
  private readonly dnc: DncRegistryService;
  private readonly intelMediaBaseUrl?: string;
  private readonly internalToken?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(deps: OutboundGateValidatorDeps = {}) {
    this.dnc = deps.dnc ?? new DncRegistryService();
    this.intelMediaBaseUrl = deps.intelMediaBaseUrl;
    this.internalToken = deps.internalToken;
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  validate(input: OutboundGateInput): OutboundGateResult {
    const reasons: OutboundGateRejectionCode[] = [];
    const recipientParts = tryCanonicalizeEmailAndDomain(input.recipientEmail);
    const canonicalRecipient =
      recipientParts?.email ?? input.recipientEmail.trim().toLowerCase();

    const cleanSubject = input.subject.replace(ZERO_WIDTH_RE, '').trim();
    if (cleanSubject.length > MAX_OUTBOUND_SUBJECT_CHARS) {
      reasons.push('SUBJECT_TOO_LONG');
    }

    const cleanBodyForWords = input.body.replace(ZERO_WIDTH_RE, '').trim();
    const words = cleanBodyForWords
      ? cleanBodyForWords.split(/\s+/).filter(Boolean)
      : [];
    if (words.length > MAX_OUTBOUND_BODY_WORDS) {
      reasons.push('BODY_TOO_LONG');
    }

    if (countUniqueOutboundLinks(input.body) > MAX_OUTBOUND_LINKS) {
      reasons.push('TOO_MANY_LINKS');
    }

    if (
      hasUnresolvedMergeTag(input.subject) ||
      hasUnresolvedMergeTag(input.body)
    ) {
      reasons.push('UNRESOLVED_MERGE_TAG');
    }

    const normalizedSubject = normalizeForLexicalScan(input.subject);
    const normalizedBody = normalizeForLexicalScan(input.body);
    const combinedLexical = `${normalizedSubject} ${normalizedBody}`;

    if (
      AI_TELL_AND_SPAM_PHRASES.some((phrase) => combinedLexical.includes(phrase))
    ) {
      reasons.push('SPAM_OR_AI_TELL_DETECTED');
    }

    // DNC check (workspace registry + optional per-call DNC lists)
    let isDncMatch = this.dnc.isSuppressed(
      input.workspaceId,
      input.recipientEmail,
    ).suppressed;

    if (!isDncMatch && recipientParts && input.dncDomains?.length) {
      for (const rawDom of input.dncDomains) {
        const domAscii = tryCanonicalizeDomain(rawDom);
        if (
          domAscii &&
          (recipientParts.domainAscii === domAscii ||
            recipientParts.domainAscii.endsWith(`.${domAscii}`))
        ) {
          isDncMatch = true;
          break;
        }
      }
    }

    if (!isDncMatch && recipientParts && input.dncEmails?.length) {
      for (const rawMail of input.dncEmails) {
        const parts = tryCanonicalizeEmailAndDomain(rawMail);
        if (parts && parts.email === recipientParts.email) {
          isDncMatch = true;
          break;
        }
      }
    }

    if (isDncMatch) {
      reasons.push('DNC_MATCH');
    }

    if (!recipientParts || input.verificationStatus !== 'VALID') {
      reasons.push('UNVERIFIED_RECIPIENT');
    }

    if (input.hasUnsubscribeFooter === false) {
      reasons.push('MISSING_UNSUBSCRIBE');
    } else if (
      input.hasUnsubscribeFooter === undefined &&
      !UNSUBSCRIBE_TEXT_RE.test(normalizedBody)
    ) {
      reasons.push('MISSING_UNSUBSCRIBE');
    }

    return {
      allowed: reasons.length === 0,
      reasons,
      canonicalRecipient,
    };
  }

  async validateWithWorkerParity(
    input: OutboundGateInput,
  ): Promise<OutboundGateResult> {
    const local = this.validate(input);
    if (!this.intelMediaBaseUrl || !this.internalToken) {
      return local;
    }

    try {
      const response = await this.fetchImpl(
        `${this.intelMediaBaseUrl.replace(/\/+$/, '')}/internal/outbound/validate`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-internal-token': this.internalToken,
          },
          body: JSON.stringify({
            recipient_email: input.recipientEmail,
            subject: input.subject,
            body: input.body,
            dnc_domains: input.dncDomains ?? [],
            verification_status: input.verificationStatus ?? 'UNKNOWN',
            has_unsubscribe_footer: input.hasUnsubscribeFooter ?? false,
          }),
          signal: AbortSignal.timeout(5_000),
        },
      );
      if (!response.ok) {
        return local;
      }
      const workerJson = (await response.json()) as {
        reasons?: OutboundGateRejectionCode[];
      };
      const merged = new Set<OutboundGateRejectionCode>(local.reasons);
      for (const r of workerJson.reasons ?? []) {
        if ((OUTBOUND_GATE_REJECTION_CODES as readonly string[]).includes(r)) {
          merged.add(r);
        }
      }
      const reasons = Array.from(merged);
      return {
        allowed: reasons.length === 0,
        reasons,
        canonicalRecipient: local.canonicalRecipient,
      };
    } catch {
      return local;
    }
  }
}

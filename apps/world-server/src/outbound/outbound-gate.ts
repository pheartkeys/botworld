import { stripHtmlMarkupLinearOnce } from '@botworld/a2ui';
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
  htmlBody?: string;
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

function decodeHtmlEntities(raw: string): string {
  return raw.replace(
    /&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos|nbsp|rsquo|lsquo|rdquo|ldquo);/gi,
    (full, entity: string) => {
      const lower = entity.toLowerCase();
      if (lower === 'amp') return '&';
      if (lower === 'lt') return '<';
      if (lower === 'gt') return '>';
      if (lower === 'quot' || lower === 'ldquo' || lower === 'rdquo') {
        return '"';
      }
      if (lower === 'apos' || lower === 'lsquo' || lower === 'rsquo') {
        return "'";
      }
      if (lower === 'nbsp') return ' ';
      if (lower.startsWith('#x')) {
        const cp = Number.parseInt(lower.slice(2), 16);
        return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
      }
      if (lower.startsWith('#')) {
        const cp = Number.parseInt(lower.slice(1), 10);
        return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
      }
      return full;
    },
  );
}

function extractPlainTextFromHtml(rawHtml: string): string {
  const stripped = stripHtmlMarkupLinearOnce(rawHtml);
  return decodeHtmlEntities(stripped)
    .replace(ZERO_WIDTH_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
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

function toAsciiLower(s: string): string {
  return s.replace(/[A-Z]+/g, (m) => m.toLowerCase());
}

function scanRawHttpUrlsOutsideSpans(
  cleaned: string,
  coveredSpans: TextSpan[],
): string[] {
  const urls: string[] = [];
  const lower = toAsciiLower(cleaned);
  const sortedSpans =
    coveredSpans.length > 1
      ? [...coveredSpans].sort((a, b) => a.start - b.start)
      : coveredSpans;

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

    while (spanIdx < sortedSpans.length && sortedSpans[spanIdx].end <= hit) {
      spanIdx++;
    }

    if (
      spanIdx < sortedSpans.length &&
      hit >= sortedSpans[spanIdx].start &&
      hit < sortedSpans[spanIdx].end
    ) {
      pos = sortedSpans[spanIdx].end;
      continue;
    }

    let end = hit;
    while (end < cleaned.length && isUrlChar(cleaned.charCodeAt(end))) {
      end++;
    }

    urls.push(cleaned.slice(hit, end));
    pos = end > hit ? end : hit + 1;
  }

  return urls;
}

/**
 * Extracts HTTP(S) URLs from plain/markdown copy in linear O(N) time.
 * Deduplicates a URL inside `[label](target)` ONLY when `label.trim()` equals
 * `target`; counts distinct `http(s)://` URLs inside `label` and `target`.
 */
export function extractOutboundLinks(text: string): string[] {
  const cleaned = text.replace(ZERO_WIDTH_RE, '');
  const coveredSpans: TextSpan[] = [];
  const extractedUrls: string[] = [];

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
        const label = cleaned.slice(openBracket + 1, b).trim();
        const target = cleaned.slice(b + 2, p - 1).trim();
        if (/^https?:\/\/\S+$/i.test(target)) {
          extractedUrls.push(target);
          if (label.toLowerCase() === target.toLowerCase()) {
            // Identical `[url](url)` counts once: cover the entire markdown link
            coveredSpans.push({ start: openBracket, end: p });
          } else {
            // Different label text (or multi-URL label): cover only `](target)` so label URLs still count
            coveredSpans.push({ start: b, end: p });
          }
        }
        i = p;
        continue;
      }
      i = p;
      continue;
    }

    i = b < cleaned.length && cleaned.charCodeAt(b) === 91 ? b : b + 1;
  }

  // 2. Scan raw `http://` / `https://` URLs outside covered spans
  extractedUrls.push(...scanRawHttpUrlsOutsideSpans(cleaned, coveredSpans));
  return extractedUrls;
}

export function countUniqueOutboundLinks(text: string): number {
  return extractOutboundLinks(text).length;
}

function isHtmlTagBoundary(code: number): boolean {
  return isAsciiWhitespace(code) || code === 62 || code === 47; // whitespace, '>', '/'
}

function isAttrNameStopChar(code: number): boolean {
  return (
    isAsciiWhitespace(code) ||
    code === 61 || // '='
    code === 62 || // '>'
    code === 47 || // '/'
    code === 60 // '<'
  );
}

/**
 * Extracts outbound HTTP(S) links from HTML `<a href="...">` / `<area href="...">`
 * attributes plus any raw HTTP(S) URLs in HTML text in strict linear O(N) time,
 * respecting quoted `>` in attributes (`title="->"`), exact `href` matching
 * (ignoring `data-href`), WHATWG `[\t\r\n]` stripping, and memoized `</a>` dedup.
 */
export function extractOutboundLinksFromHtml(rawHtml: string): string[] {
  const cleaned = rawHtml.replace(ZERO_WIDTH_RE, '');
  const lower = toAsciiLower(cleaned);
  const urls: string[] = [];
  const coveredSpans: TextSpan[] = [];

  let memoCloseA = -1;
  let noMoreCloseA = false;
  let memoNextOpenA = -1;
  let noMoreNextOpenA = false;

  let i = 0;
  while (i < cleaned.length) {
    const lt = cleaned.indexOf('<', i);
    if (lt === -1) {
      break;
    }

    if (cleaned.startsWith('<!--', lt)) {
      const endComment = cleaned.indexOf('-->', lt + 4);
      i = endComment === -1 ? cleaned.length : endComment + 3;
      continue;
    }

    const afterLt = lt + 1;
    if (afterLt >= cleaned.length) {
      break;
    }

    // Only parse actual opening tags `<name...`
    const firstChar = lower.charCodeAt(afterLt);
    const isAsciiAlpha = firstChar >= 97 && firstChar <= 122;
    if (!isAsciiAlpha) {
      i = afterLt;
      continue;
    }

    let tagKind: 'a' | 'area' | 'other' = 'other';
    let attrStartCursor = afterLt;

    if (
      lower.startsWith('area', afterLt) &&
      afterLt + 4 < cleaned.length &&
      isHtmlTagBoundary(cleaned.charCodeAt(afterLt + 4))
    ) {
      tagKind = 'area';
      attrStartCursor = afterLt + 4;
    } else if (
      lower.startsWith('a', afterLt) &&
      afterLt + 1 < cleaned.length &&
      isHtmlTagBoundary(cleaned.charCodeAt(afterLt + 1))
    ) {
      tagKind = 'a';
      attrStartCursor = afterLt + 1;
    } else {
      // Advance past non-anchor tag name
      while (
        attrStartCursor < cleaned.length &&
        !isHtmlTagBoundary(cleaned.charCodeAt(attrStartCursor))
      ) {
        attrStartCursor++;
      }
    }

    // Linearly scan tag attributes up to `>` while respecting single/double quotes
    let p = attrStartCursor;
    let tagEnd = cleaned.length;
    let foundHref: { rawValue: string; spanStart: number; spanEnd: number } | null =
      null;

    while (p < cleaned.length) {
      while (
        p < cleaned.length &&
        (isAsciiWhitespace(cleaned.charCodeAt(p)) || cleaned.charCodeAt(p) === 47)
      ) {
        p++;
      }
      if (p >= cleaned.length) {
        tagEnd = cleaned.length;
        break;
      }
      if (cleaned.charCodeAt(p) === 62) {
        tagEnd = p + 1;
        break;
      }
      if (cleaned.charCodeAt(p) === 60) {
        tagEnd = p;
        break;
      }

      const nameStart = p;
      while (
        p < cleaned.length &&
        !isAttrNameStopChar(cleaned.charCodeAt(p))
      ) {
        p++;
      }
      const attrName = lower.slice(nameStart, p);

      while (p < cleaned.length && isAsciiWhitespace(cleaned.charCodeAt(p))) {
        p++;
      }

      if (p < cleaned.length && cleaned.charCodeAt(p) === 61) {
        // '='
        p++;
        while (p < cleaned.length && isAsciiWhitespace(cleaned.charCodeAt(p))) {
          p++;
        }

        let rawValue = '';
        if (p < cleaned.length && (cleaned.charCodeAt(p) === 34 || cleaned.charCodeAt(p) === 39)) {
          const quoteChar = cleaned.charAt(p);
          const valStart = p + 1;
          const closeQ = cleaned.indexOf(quoteChar, valStart);
          if (closeQ === -1) {
            rawValue = cleaned.slice(valStart);
            p = cleaned.length;
          } else {
            rawValue = cleaned.slice(valStart, closeQ);
            p = closeQ + 1;
          }
        } else {
          const valStart = p;
          while (
            p < cleaned.length &&
            !isAsciiWhitespace(cleaned.charCodeAt(p)) &&
            cleaned.charCodeAt(p) !== 62
          ) {
            p++;
          }
          rawValue = cleaned.slice(valStart, p);
        }

        if (attrName === 'href' && foundHref === null) {
          foundHref = { rawValue, spanStart: nameStart, spanEnd: p };
        }
      } else if (p === nameStart) {
        // Unexpected punctuation (e.g. `<` inside malformed attribute); advance 1 byte
        p++;
      }
    }

    if (tagKind !== 'other' && foundHref !== null) {
      // Per WHATWG URL standard, strip ASCII tab/LF/CR before trimming & checking scheme
      const decodedHref = decodeHtmlEntities(foundHref.rawValue)
        .replace(/[\t\r\n]/g, '')
        .trim();

      if (/^https?:\/\/\S+$/i.test(decodedHref)) {
        urls.push(decodedHref);
        coveredSpans.push({
          start: foundHref.spanStart,
          end: foundHref.spanEnd,
        });

        if (tagKind === 'a') {
          if (!noMoreCloseA && memoCloseA < tagEnd) {
            const closeIdx = lower.indexOf('</a>', tagEnd);
            if (closeIdx === -1) {
              noMoreCloseA = true;
              memoCloseA = -1;
            } else {
              memoCloseA = closeIdx;
            }
          }
          if (!noMoreNextOpenA && memoNextOpenA < tagEnd) {
            const openIdx = lower.indexOf('<a', tagEnd);
            if (openIdx === -1) {
              noMoreNextOpenA = true;
              memoNextOpenA = -1;
            } else {
              memoNextOpenA = openIdx;
            }
          }

          if (
            memoCloseA !== -1 &&
            (memoNextOpenA === -1 || memoCloseA < memoNextOpenA)
          ) {
            const innerPlain = extractPlainTextFromHtml(
              cleaned.slice(tagEnd, memoCloseA),
            );
            if (innerPlain.toLowerCase() === decodedHref.toLowerCase()) {
              coveredSpans.push({ start: tagEnd, end: memoCloseA });
            }
          }
        }
      }
    }

    i = tagEnd;
  }

  // Strip remaining HTML tags outside covered `href` spans and scan visible text for raw URLs
  let cursor = 0;
  const uncoveredPieces: string[] = [];
  for (const span of coveredSpans) {
    if (span.start > cursor) {
      uncoveredPieces.push(cleaned.slice(cursor, span.start));
    }
    uncoveredPieces.push(' ');
    cursor = Math.max(cursor, span.end);
  }
  if (cursor < cleaned.length) {
    uncoveredPieces.push(cleaned.slice(cursor));
  }

  const remainingText = extractPlainTextFromHtml(uncoveredPieces.join(''));
  urls.push(...scanRawHttpUrlsOutsideSpans(remainingText, []));
  return urls;
}

function hasUnresolvedMergeTag(text: string): boolean {
  const cleaned = text.replace(ZERO_WIDTH_RE, '');
  let pos = 0;
  let lastScannedClose = -1;
  let nextNewline = -1;
  let nextOpenBrace = -1;
  let noMoreNewline = false;
  let noMoreOpenBrace = false;

  while (pos < cleaned.length) {
    const open = cleaned.indexOf('{{', pos);
    if (open === -1) return false;

    const searchFrom = open + 2;
    const close =
      lastScannedClose >= searchFrom
        ? lastScannedClose
        : cleaned.indexOf('}}', searchFrom);
    if (close === -1) return false;
    lastScannedClose = close;

    if (!noMoreNewline && nextNewline < searchFrom) {
      const nl = cleaned.indexOf('\n', searchFrom);
      if (nl === -1) {
        noMoreNewline = true;
        nextNewline = -1;
      } else {
        nextNewline = nl;
      }
    }

    if (!noMoreOpenBrace && nextOpenBrace < searchFrom) {
      const ob = cleaned.indexOf('{', searchFrom);
      if (ob === -1) {
        noMoreOpenBrace = true;
        nextOpenBrace = -1;
      } else {
        nextOpenBrace = ob;
      }
    }

    const hasNewlineInside =
      !noMoreNewline && nextNewline >= searchFrom && nextNewline < close;
    const hasOpenBraceInside =
      !noMoreOpenBrace && nextOpenBrace >= searchFrom && nextOpenBrace < close;

    if (!hasNewlineInside && !hasOpenBraceInside) {
      return true;
    }
    pos = open + 1;
  }
  return false;
}

function countWords(text: string): number {
  const cleaned = text.replace(ZERO_WIDTH_RE, '').trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

/**
 * Deterministic outbound compliance gate enforcing subject/body ceilings,
 * single-link limit (across `body` and `htmlBody`), merge-tag completeness,
 * zero-width-stripped AI-tell/spam filtering, NFKC+IDNA DNC blocking,
 * verification gating, and unsubscribe footer checks.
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

    const htmlPlainText =
      typeof input.htmlBody === 'string'
        ? extractPlainTextFromHtml(input.htmlBody)
        : undefined;

    if (
      countWords(input.body) > MAX_OUTBOUND_BODY_WORDS ||
      (htmlPlainText !== undefined &&
        countWords(htmlPlainText) > MAX_OUTBOUND_BODY_WORDS)
    ) {
      reasons.push('BODY_TOO_LONG');
    }

    const bodyLinks = extractOutboundLinks(input.body);
    const htmlLinks =
      typeof input.htmlBody === 'string'
        ? extractOutboundLinksFromHtml(input.htmlBody)
        : [];
    const distinctLinkSet = new Set(
      [...bodyLinks, ...htmlLinks].map((u) => u.toLowerCase()),
    );
    if (
      bodyLinks.length > MAX_OUTBOUND_LINKS ||
      htmlLinks.length > MAX_OUTBOUND_LINKS ||
      distinctLinkSet.size > MAX_OUTBOUND_LINKS
    ) {
      reasons.push('TOO_MANY_LINKS');
    }

    if (
      hasUnresolvedMergeTag(input.subject) ||
      hasUnresolvedMergeTag(input.body) ||
      (typeof input.htmlBody === 'string' &&
        (hasUnresolvedMergeTag(input.htmlBody) ||
          hasUnresolvedMergeTag(htmlPlainText ?? '')))
    ) {
      reasons.push('UNRESOLVED_MERGE_TAG');
    }

    const normalizedSubject = normalizeForLexicalScan(input.subject);
    const normalizedBody = normalizeForLexicalScan(input.body);
    const normalizedHtmlText =
      htmlPlainText !== undefined
        ? normalizeForLexicalScan(htmlPlainText)
        : '';
    const combinedLexical = `${normalizedSubject} ${normalizedBody} ${normalizedHtmlText}`;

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
    } else if (input.hasUnsubscribeFooter === undefined) {
      const bodyHasUnsub = UNSUBSCRIBE_TEXT_RE.test(normalizedBody);
      const hasNonEmptyHtmlBody =
        typeof input.htmlBody === 'string' && input.htmlBody.trim().length > 0;
      const htmlHasUnsub = UNSUBSCRIBE_TEXT_RE.test(normalizedHtmlText);

      if (!bodyHasUnsub || (hasNonEmptyHtmlBody && !htmlHasUnsub)) {
        reasons.push('MISSING_UNSUBSCRIBE');
      }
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
            has_unsubscribe_footer:
              input.hasUnsubscribeFooter ??
              !local.reasons.includes('MISSING_UNSUBSCRIBE'),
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

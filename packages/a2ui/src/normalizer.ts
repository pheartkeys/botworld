import {
  DELIVERABLE_STAGES,
  DeliverableCustodyEventSchema,
  DeliverableRecordSchema,
  type DeliverableCustodyEvent,
  type DeliverableRecord,
} from '@botworld/shared';
import { z } from 'zod';
import {
  A2UI_PROTOCOL_VERSION,
  BOTWORLD_OPS_CATALOG_ID,
  BotWorldCardPayloadSchema,
  MAX_INLINE_PROSE_CHARS,
  containsUnsafeMarkup,
  stripHtmlMarkupLinearOnce,
  type A2uiCardAction,
  type BotWorldCardPayload,
  type BriefingCardProps,
  type BriefingMetricItem,
  type DeliverablePassportCardProps,
  type DeliverableStageStep,
} from './catalog.js';
import { validateA2uiEnvelope, type A2uiEnvelope } from './v1-envelope.js';

export const DEFAULT_BOTTLENECK_WAIT_THRESHOLD_MS = 10 * 60_000;

const MAX_SANITIZER_PASSES = 32;

const GLOBAL_INLINE_HANDLER_REGEX =
  /\bon[a-z]{2,}\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>"']*)/gi;
const GLOBAL_JS_VBS_URI_REGEX = /\b(?:javascript|vbscript)\s*:/gi;
const GLOBAL_DANGEROUS_DATA_URI_REGEX =
  /\bdata\s*:\s*(?:text\/html|image\/svg\+xml|application\/xhtml\+xml|text\/xml|application\/xml|text\/javascript|application\/javascript)[^\s"'>)]*/gi;

function sanitizeHtmlAndXssOnce(input: string): string {
  return stripHtmlMarkupLinearOnce(input)
    .replace(GLOBAL_INLINE_HANDLER_REGEX, ' ')
    .replace(GLOBAL_JS_VBS_URI_REGEX, '')
    .replace(GLOBAL_DANGEROUS_DATA_URI_REGEX, '')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Strips executable blocks (`<script>`, `<style>`, `<iframe>`, `<object>`, `<svg>`),
 * HTML comments, HTML tags (including slash-delimited attributes, spaced `< b>`, and
 * `<` inside quoted attributes), inline DOM `on*=` attributes (including valueless/trailing),
 * and dangerous URI schemes (`javascript:`, `vbscript:`, `data:text/html`, `data:image/svg+xml`,
 * `data:application/xhtml+xml`) in a linear-time fixed-point loop until stable.
 * Preserves plain inequalities such as `"CPA < $61"`.
 */
export function sanitizeUntrustedText(raw: string): string {
  let current = raw;
  let converged = false;
  for (let i = 0; i < MAX_SANITIZER_PASSES; i++) {
    const next = sanitizeHtmlAndXssOnce(current);
    if (next === current) {
      converged = true;
      break;
    }
    current = next;
  }
  if (!converged && containsUnsafeMarkup(current)) {
    current = current.replace(/[<>=:]/g, ' ').replace(/[ \t\f\v]+/g, ' ').trim();
  }
  return current;
}

/**
 * Linear `O(N)` stripper for Markdown links `[label](url)` and images `![alt](url)`.
 * Supports single/nested balanced parentheses inside URLs (e.g. `[Click](javascript:alert(1))`)
 * while never backtracking on unclosed inputs like `'[a](' + 'a'.repeat(200)`.
 */
function stripMarkdownLinksLinear(text: string): string {
  if (!text.includes('[')) {
    return text;
  }
  const parts: string[] = [];
  let i = 0;

  while (i < text.length) {
    const isImage =
      text.charCodeAt(i) === 33 && // '!'
      i + 1 < text.length &&
      text.charCodeAt(i + 1) === 91; // '['
    const openBracket = isImage ? i + 1 : text.charCodeAt(i) === 91 ? i : -1;

    if (openBracket === -1) {
      const nextBracket = text.indexOf('[', i);
      if (nextBracket === -1) {
        parts.push(text.slice(i));
        break;
      }
      const stop =
        nextBracket > i && text.charCodeAt(nextBracket - 1) === 33
          ? nextBracket - 1
          : nextBracket;
      if (stop > i) {
        parts.push(text.slice(i, stop));
        i = stop;
        continue;
      }
    }

    // Scan forward for closing `]` without crossing another `[` or `\n`
    let b = openBracket + 1;
    while (
      b < text.length &&
      text.charCodeAt(b) !== 93 && // ']'
      text.charCodeAt(b) !== 91 && // '['
      text.charCodeAt(b) !== 10 // '\n'
    ) {
      b++;
    }

    if (
      b < text.length &&
      text.charCodeAt(b) === 93 &&
      b + 1 < text.length &&
      text.charCodeAt(b + 1) === 40 // '('
    ) {
      const label = text.slice(openBracket + 1, b);
      if (!isImage && label.length === 0) {
        parts.push(text.slice(i, b + 2));
        i = b + 2;
        continue;
      }

      let p = b + 2;
      let parenDepth = 1;
      while (p < text.length && parenDepth > 0) {
        const ch = text.charCodeAt(p);
        if (ch === 10 || ch === 91) {
          // '\n' or '['
          break;
        }
        if (ch === 40) {
          parenDepth++;
        } else if (ch === 41) {
          parenDepth--;
        }
        p++;
      }

      if (parenDepth === 0) {
        parts.push(label);
        i = p;
        continue;
      }

      // Unclosed `(`: emit scanned segment once and advance linearly past `p`
      parts.push(text.slice(i, p));
      i = p;
      continue;
    }

    // Not a valid `[label](...)`: advance linearly to `b` (or `b + 1` if `]`)
    const advanceTo =
      b < text.length && text.charCodeAt(b) === 91
        ? b > openBracket + 1 && text.charCodeAt(b - 1) === 33
          ? b - 1
          : b
        : Math.min(text.length, b + 1);
    parts.push(text.slice(i, advanceTo));
    i = advanceTo;
  }

  return parts.join('');
}

function stripFencedCodeBlocksLinear(text: string): string {
  const fence = '```';
  if (!text.includes(fence)) {
    return text;
  }
  const parts: string[] = [];
  let pos = 0;

  while (pos < text.length) {
    const open = text.indexOf(fence, pos);
    if (open === -1) {
      parts.push(text.slice(pos));
      break;
    }
    if (open > pos) {
      parts.push(text.slice(pos, open));
    }
    let bodyStart = open + 3;
    while (bodyStart < text.length) {
      const c = text.charCodeAt(bodyStart);
      const isLangChar =
        (c >= 65 && c <= 90) ||
        (c >= 97 && c <= 122) ||
        (c >= 48 && c <= 57) ||
        c === 45 ||
        c === 95;
      if (!isLangChar) break;
      bodyStart++;
    }
    if (bodyStart < text.length && text.charCodeAt(bodyStart) === 10) {
      bodyStart++;
    }
    const close = text.indexOf(fence, bodyStart);
    if (close === -1) {
      parts.push(text.slice(open));
      break;
    }
    parts.push(text.slice(bodyStart, close));
    pos = close + 3;
  }

  return parts.join('');
}

function stripPairedTokenLinear(text: string, token: '**' | '__'): string {
  if (!text.includes(token)) {
    return text;
  }
  const parts: string[] = [];
  let pos = 0;

  while (pos < text.length) {
    const open = text.indexOf(token, pos);
    if (open === -1) {
      parts.push(text.slice(pos));
      break;
    }
    const close = text.indexOf(token, open + token.length);
    if (close === -1) {
      parts.push(text.slice(pos));
      break;
    }
    const newlineBetween = text.indexOf('\n', open + token.length);
    if (newlineBetween !== -1 && newlineBetween < close) {
      parts.push(text.slice(pos, newlineBetween + 1));
      pos = newlineBetween + 1;
      continue;
    }
    if (open > pos) {
      parts.push(text.slice(pos, open));
    }
    parts.push(text.slice(open + token.length, close));
    pos = close + token.length;
  }

  return parts.join('');
}

function stripInlineBackticksLinear(text: string): string {
  if (!text.includes('`')) {
    return text;
  }
  const parts: string[] = [];
  let i = 0;
  let noClosingBacktick = false;

  while (i < text.length) {
    const tickStart = text.indexOf('`', i);
    if (tickStart === -1 || noClosingBacktick) {
      parts.push(text.slice(i));
      break;
    }
    if (tickStart > i) {
      parts.push(text.slice(i, tickStart));
    }
    let tickEnd = tickStart;
    while (tickEnd < text.length && text.charCodeAt(tickEnd) === 96) {
      tickEnd++;
    }
    const closeStart = text.indexOf('`', tickEnd);
    if (closeStart === -1) {
      noClosingBacktick = true;
      parts.push(text.slice(tickStart));
      break;
    }
    let closeEnd = closeStart;
    while (closeEnd < text.length && text.charCodeAt(closeEnd) === 96) {
      closeEnd++;
    }
    parts.push(text.slice(tickEnd, closeStart));
    i = closeEnd;
  }

  return parts.join('');
}

/**
 * Strips raw Markdown formatting tokens in guaranteed linear `O(N)` time so
 * primary card bullets and headlines render as crisp structured text instead
 * of unparsed Markdown walls.
 */
export function stripMarkdownFormatting(text: string): string {
  let out = stripFencedCodeBlocksLinear(text);
  out = stripMarkdownLinksLinear(out);
  out = out.replace(/^[ \t]*#{1,6}[ \t]+/gm, '');
  out = stripPairedTokenLinear(out, '**');
  out = stripPairedTokenLinear(out, '__');
  out = out.replace(/\*([^*\s\n][^*\n]*)\*/g, (full, inner: string) =>
    inner.endsWith(' ') || inner.endsWith('\t') ? full : inner,
  );
  out = stripInlineBackticksLinear(out);
  return out.replace(/[ \t]+/g, ' ').trim();
}

/**
 * Runs Markdown formatting removal followed by HTML/XSS sanitization inside a
 * fixed-point loop so split payloads like ``"`<b`>"``, `"on**click**=1"`, or
 * `"**java**script:alert(1)"` cannot re-assemble into unsafe markup after
 * Markdown delimiters are stripped.
 */
export function sanitizeMarkdownProse(raw: string): string {
  let current = raw;
  for (let i = 0; i < MAX_SANITIZER_PASSES; i++) {
    const strippedMd = stripMarkdownFormatting(current);
    if (i > 0 && strippedMd === current) {
      return current;
    }
    const sanitized = sanitizeUntrustedText(strippedMd);
    if (sanitized === current) {
      return sanitized;
    }
    current = sanitized;
  }
  return sanitizeUntrustedText(current);
}

/**
 * Deeply sanitizes all string values inside an arbitrary JSON payload.
 */
export function sanitizeJsonValue<T>(value: T): T {
  if (typeof value === 'string') {
    return sanitizeUntrustedText(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJsonValue(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = sanitizeJsonValue(v);
    }
    return out as T;
  }
  return value;
}

function truncatePlain(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) {
    return clean;
  }
  if (maxChars <= 1) {
    return '…';
  }
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

function extractInlineMetrics(text: string): BriefingMetricItem[] {
  const metrics: BriefingMetricItem[] = [];
  const seen = new Set<string>();

  const currencyWithLabel = /(\$[0-9][0-9,.]*[kKmMbB]?)\s+([A-Za-z]{2,16})\b/g;
  for (const match of text.matchAll(currencyWithLabel)) {
    const value = sanitizeUntrustedText(match[1]);
    const label = sanitizeUntrustedText(match[2]);
    if (!value || !label) continue;
    const key = `${label.toLowerCase()}:${value}`;
    if (!seen.has(key) && metrics.length < 4) {
      seen.add(key);
      metrics.push({ label, value });
    }
  }

  const pctPattern = /\b(?:by\s+)?([+-]?[0-9]+(?:\.[0-9]+)?%)/gi;
  for (const match of text.matchAll(pctPattern)) {
    const value = sanitizeUntrustedText(match[1]);
    if (!value) continue;
    const key = `pct:${value}`;
    if (!seen.has(key) && metrics.length < 4) {
      seen.add(key);
      metrics.push({ label: 'Delta', value });
    }
  }

  return metrics;
}

interface NormalizedBriefingResult {
  props: BriefingCardProps;
  dataModel: Record<string, unknown>;
}

function finalizeBriefingResult(
  rawHeadline: string,
  rawBullets: string[],
  metrics: BriefingMetricItem[],
  charCount: number,
  truncated: boolean,
  rawTranscript?: string,
): NormalizedBriefingResult {
  const headline =
    truncatePlain(sanitizeMarkdownProse(rawHeadline), 64) || 'Operational Briefing';

  const cleanedBullets: string[] = [];
  let remainingBudget = MAX_INLINE_PROSE_CHARS - headline.length;

  for (const b of rawBullets) {
    if (cleanedBullets.length >= 3) break;
    const sanitizedBullet = sanitizeMarkdownProse(b);
    if (!sanitizedBullet) continue;
    const spaceCost = cleanedBullets.length > 0 ? 1 : 0;
    const cap = Math.min(MAX_INLINE_PROSE_CHARS, remainingBudget - spaceCost);
    if (cap < 1) break;
    const finalBullet = sanitizeUntrustedText(truncatePlain(sanitizedBullet, cap));
    if (!finalBullet) continue;
    cleanedBullets.push(finalBullet);
    remainingBudget -= finalBullet.length + spaceCost;
  }

  if (cleanedBullets.length === 0) {
    const fallbackBullet =
      sanitizeUntrustedText(
        truncatePlain(headline, Math.max(1, MAX_INLINE_PROSE_CHARS - headline.length)),
      ) || 'Nominal';
    cleanedBullets.push(fallbackBullet);
  }

  const sanitizedMetrics = sanitizeJsonValue(metrics).filter(
    (m) =>
      m.label.length > 0 &&
      (typeof m.value === 'number' || m.value.length > 0),
  );

  const sanitizedTranscript =
    rawTranscript !== undefined ? sanitizeMarkdownProse(rawTranscript) : undefined;

  const props = sanitizeJsonValue<BriefingCardProps>({
    headline,
    bullets: cleanedBullets,
    charCount,
    truncated,
    rawTranscriptCollapsed: true,
    ...(sanitizedMetrics.length > 0 ? { metrics: sanitizedMetrics } : {}),
  });

  const dataModel = sanitizeJsonValue<Record<string, unknown>>({
    headline: props.headline,
    bullets: props.bullets,
    ...(props.metrics && props.metrics.length > 0 ? { metrics: props.metrics } : {}),
    charCount,
    truncated,
    ...(truncated && sanitizedTranscript !== undefined
      ? { rawTranscript: sanitizedTranscript }
      : {}),
    rawTranscriptCollapsed: true,
  });

  return { props, dataModel };
}

function normalizeProseToBriefing(rawInput: string): NormalizedBriefingResult {
  const sanitizedTranscript = sanitizeMarkdownProse(rawInput);
  const plainText = sanitizedTranscript || 'Operational Briefing';
  const wasOverThreshold =
    rawInput.trim().length > MAX_INLINE_PROSE_CHARS ||
    sanitizedTranscript.length > MAX_INLINE_PROSE_CHARS;

  let headline = 'Operational Briefing';
  let bodyText = plainText;

  const colonMatch = plainText.match(/^([^.!?:\n]{3,60}):\s+([\s\S]+)$/);
  if (colonMatch) {
    headline = truncatePlain(sanitizeMarkdownProse(colonMatch[1]), 64) || headline;
    bodyText = sanitizeMarkdownProse(colonMatch[2]);
  } else {
    const segments = plainText
      .split(/(?:\r?\n)+|(?<=[.!?])\s+/)
      .map((s) => s.replace(/^[-*•\d.)]+\s+/, '').trim())
      .filter((s) => s.length > 0);
    if (segments.length > 1 || wasOverThreshold) {
      headline =
        sanitizeMarkdownProse(truncatePlain(segments[0] ?? headline, 64)) || headline;
      const joinedRest =
        segments.length > 1 ? segments.slice(1).join(' ') : (segments[0] ?? plainText);
      bodyText =
        segments.length > 1 ? sanitizeMarkdownProse(joinedRest) : joinedRest;
    }
  }

  const metrics = extractInlineMetrics(plainText);

  if (
    !wasOverThreshold &&
    headline.length + bodyText.length <= MAX_INLINE_PROSE_CHARS
  ) {
    return finalizeBriefingResult(
      headline,
      [bodyText || headline],
      metrics,
      sanitizedTranscript.length,
      false,
    );
  }

  const rawSentences = bodyText
    .split(/(?:\r?\n)+|(?<=[.!?])\s+/)
    .map((s) => s.replace(/^[-*•\d.)]+\s+/, '').trim())
    .filter((s) => s.length > 0);

  const uniqueCandidates: string[] = [];
  const seenLower = new Set<string>();
  for (const sentence of rawSentences) {
    const norm = sentence.toLowerCase();
    if (!seenLower.has(norm)) {
      seenLower.add(norm);
      uniqueCandidates.push(sentence);
      if (uniqueCandidates.length >= 6) break;
    }
  }

  const bullets: string[] = [];
  let remainingBudget = MAX_INLINE_PROSE_CHARS - headline.length;

  for (const candidate of uniqueCandidates) {
    if (bullets.length >= 3) break;
    const joinSpaceCost = bullets.length > 0 ? 1 : 0;
    const perBulletCap = Math.min(110, remainingBudget - joinSpaceCost);
    if (perBulletCap < 20) break;
    const bullet = sanitizeMarkdownProse(truncatePlain(candidate, perBulletCap));
    if (!bullet) continue;
    bullets.push(bullet);
    remainingBudget -= bullet.length + joinSpaceCost;
  }

  if (bullets.length === 0 && bodyText.length > 0) {
    const single = sanitizeUntrustedText(
      truncatePlain(bodyText, Math.max(16, remainingBudget)),
    );
    if (single) {
      bullets.push(single);
    }
  }

  return finalizeBriefingResult(
    headline,
    bullets,
    metrics,
    sanitizedTranscript.length,
    true,
    sanitizedTranscript,
  );
}

export interface CompileAgentOutputInput {
  surfaceId: string;
  rawText?: string;
  cardPayload?: BotWorldCardPayload;
}

/**
 * Compiles untrusted agent/system output or typed `botworld-ops@2.0` card payloads
 * into a validated A2UI v1.0 3-message render stream (`surfaceUpdate`,
 * `dataModelUpdate`, `beginRendering`).
 *
 * Strips all HTML/script markup and automatically normalizes prose `> 280` chars
 * into a concise `BriefingCard` while collapsing full sanitized text into
 * `dataModel.rawTranscript`.
 */
export function compileAgentOutputToA2ui(
  input: CompileAgentOutputInput,
): A2uiEnvelope[] {
  const surfaceId = input.surfaceId?.trim();
  if (!surfaceId) {
    throw new Error('compileAgentOutputToA2ui requires a non-empty surfaceId');
  }

  if (input.cardPayload !== undefined) {
    const sanitizedCard = sanitizeJsonValue(input.cardPayload);
    let autoOverflowTranscript: string | undefined;

    if (sanitizedCard.component === 'BriefingCard') {
      const sanitizedHeadline = sanitizeMarkdownProse(sanitizedCard.props.headline);
      const sanitizedBullets = sanitizedCard.props.bullets
        .map((b) => sanitizeMarkdownProse(b))
        .filter((b) => b.length > 0);
      sanitizedCard.props = {
        ...sanitizedCard.props,
        headline: sanitizedHeadline || 'Operational Briefing',
        bullets:
          sanitizedBullets.length > 0
            ? sanitizedBullets
            : [sanitizedHeadline || 'Operational Briefing'],
      };

      const combinedLen =
        sanitizedCard.props.headline.length +
        sanitizedCard.props.bullets.join(' ').length;
      if (combinedLen > MAX_INLINE_PROSE_CHARS) {
        const joinedOverflow = sanitizeMarkdownProse(
          `${sanitizedCard.props.headline}: ${sanitizedCard.props.bullets.join(' ')}`,
        );
        autoOverflowTranscript = joinedOverflow;
        const normalized = normalizeProseToBriefing(joinedOverflow);
        sanitizedCard.props = {
          ...sanitizedCard.props,
          headline: normalized.props.headline,
          bullets: normalized.props.bullets,
          charCount: joinedOverflow.length,
          truncated: true,
          rawTranscriptCollapsed: true,
        };
      }
    }

    const finalCardPayload = BotWorldCardPayloadSchema.parse(
      sanitizeJsonValue(sanitizedCard),
    );
    const sanitizedRawText =
      typeof input.rawText === 'string'
        ? sanitizeMarkdownProse(input.rawText)
        : autoOverflowTranscript !== undefined
          ? sanitizeMarkdownProse(autoOverflowTranscript)
          : undefined;

    const finalProps = sanitizeJsonValue(
      finalCardPayload.props as Record<string, unknown>,
    );
    const finalDataModel = sanitizeJsonValue<Record<string, unknown>>({
      cardComponent: finalCardPayload.component,
      ...finalProps,
      ...(sanitizedRawText !== undefined && sanitizedRawText.length > 0
        ? {
            rawTranscript: sanitizedRawText,
            rawTranscriptCollapsed: true,
          }
        : {}),
    });

    const stream: A2uiEnvelope[] = [
      {
        type: 'surfaceUpdate',
        version: A2UI_PROTOCOL_VERSION,
        surfaceId,
        catalogId: BOTWORLD_OPS_CATALOG_ID,
        components: [
          {
            id: 'root',
            component: finalCardPayload.component,
            props: finalProps,
          },
        ],
      },
      {
        type: 'dataModelUpdate',
        version: A2UI_PROTOCOL_VERSION,
        surfaceId,
        path: '/',
        dataModel: finalDataModel,
      },
      {
        type: 'beginRendering',
        version: A2UI_PROTOCOL_VERSION,
        surfaceId,
        catalogId: BOTWORLD_OPS_CATALOG_ID,
        rootComponentId: 'root',
      },
    ];

    return stream.map((env) => validateA2uiEnvelope(env));
  }

  if (typeof input.rawText === 'string') {
    const { props, dataModel } = normalizeProseToBriefing(input.rawText);

    const stream: A2uiEnvelope[] = [
      {
        type: 'surfaceUpdate',
        version: A2UI_PROTOCOL_VERSION,
        surfaceId,
        catalogId: BOTWORLD_OPS_CATALOG_ID,
        components: [
          {
            id: 'root',
            component: 'BriefingCard',
            props: props as unknown as Record<string, unknown>,
          },
        ],
      },
      {
        type: 'dataModelUpdate',
        version: A2UI_PROTOCOL_VERSION,
        surfaceId,
        path: '/',
        dataModel,
      },
      {
        type: 'beginRendering',
        version: A2UI_PROTOCOL_VERSION,
        surfaceId,
        catalogId: BOTWORLD_OPS_CATALOG_ID,
        rootComponentId: 'root',
      },
    ];

    return stream.map((env) => validateA2uiEnvelope(env));
  }

  throw new Error('compileAgentOutputToA2ui requires either rawText or cardPayload');
}

const CustodyEventsListSchema = z.array(DeliverableCustodyEventSchema);

export interface BuildDeliverablePassportOptions {
  nowMs?: number;
  waitThresholdMs?: number;
  isBottlenecked?: boolean;
}

function resolvePassportBottleneckState(
  record: DeliverableRecord,
  sortedEvents: ReadonlyArray<DeliverableCustodyEvent>,
  options?: BuildDeliverablePassportOptions,
): boolean {
  if (record.stage === 'ITERATED_OR_ARCHIVED') {
    return false;
  }
  if (typeof options?.isBottlenecked === 'boolean') {
    return options.isBottlenecked;
  }
  if (typeof options?.nowMs === 'number') {
    const waitThresholdMs =
      options.waitThresholdMs ?? DEFAULT_BOTTLENECK_WAIT_THRESHOLD_MS;
    return options.nowMs - record.stageEnteredAtMs > waitThresholdMs;
  }
  return sortedEvents.some(
    (ev) => ev.queueWaitMs >= DEFAULT_BOTTLENECK_WAIT_THRESHOLD_MS,
  );
}

/**
 * Builds an 8-stage `DeliverablePassportCard` A2UI v1.0 stream (`surfaceUpdate`,
 * `dataModelUpdate`, `beginRendering`) from a `DeliverableRecord` and its
 * custody provenance ledger.
 */
export function buildDeliverablePassportSurface(
  surfaceId: string,
  record: DeliverableRecord,
  events: DeliverableCustodyEvent[],
  options?: BuildDeliverablePassportOptions,
): A2uiEnvelope[] {
  const cleanSurfaceId = surfaceId?.trim();
  if (!cleanSurfaceId) {
    throw new Error('buildDeliverablePassportSurface requires a non-empty surfaceId');
  }

  const parsedRecord = DeliverableRecordSchema.parse(record);
  const parsedEvents = CustodyEventsListSchema.parse(events);

  const sanitizedTitle =
    sanitizeUntrustedText(
      truncatePlain(
        sanitizeUntrustedText(parsedRecord.title) || parsedRecord.code,
        MAX_INLINE_PROSE_CHARS,
      ),
    ) || parsedRecord.code;

  const stageIndex = DELIVERABLE_STAGES.indexOf(parsedRecord.stage);
  const stages = [...DELIVERABLE_STAGES];
  const stageSteps: DeliverableStageStep[] = DELIVERABLE_STAGES.map((stage, index) => ({
    stage,
    index,
    status:
      index < stageIndex
        ? 'COMPLETED'
        : index === stageIndex
          ? 'CURRENT'
          : 'UPCOMING',
  }));

  const sortedEvents = [...parsedEvents]
    .sort((a, b) => a.createdAtMs - b.createdAtMs)
    .map((ev) => sanitizeJsonValue(ev));

  const totalActiveCycleMs = sortedEvents.reduce(
    (sum, ev) => sum + ev.activeCycleMs,
    0,
  );
  const totalQueueWaitMs = sortedEvents.reduce((sum, ev) => sum + ev.queueWaitMs, 0);
  const totalUtilityUnits = sortedEvents.reduce(
    (sum, ev) => sum + ev.utilityUnits,
    0,
  );
  const isBottlenecked = resolvePassportBottleneckState(
    parsedRecord,
    sortedEvents,
    options,
  );

  const actions: A2uiCardAction[] = [
    {
      actionId: 'approve_deliverable',
      label: 'Approve & Advance',
      variant: 'primary',
      requiresHumanSession: parsedRecord.stage === 'POLICY_OR_HUMAN_REVIEW',
      disabled: parsedRecord.stage === 'ITERATED_OR_ARCHIVED',
      payload: {
        deliverableId: parsedRecord.id,
        deliverableCode: parsedRecord.code,
        workspaceId: parsedRecord.workspaceId,
        stage: parsedRecord.stage,
      },
    },
  ];

  const passportProps = sanitizeJsonValue<DeliverablePassportCardProps>({
    deliverableId: parsedRecord.id,
    workspaceId: parsedRecord.workspaceId,
    code: parsedRecord.code,
    title: sanitizedTitle,
    stage: parsedRecord.stage,
    stageIndex,
    stages,
    stageSteps,
    stageEnteredAtMs: parsedRecord.stageEnteredAtMs,
    createdAtMs: parsedRecord.createdAtMs,
    totalActiveCycleMs,
    totalQueueWaitMs,
    totalUtilityUnits,
    isBottlenecked,
    custodyEvents: sortedEvents,
    actions,
  });

  const dataModel = sanitizeJsonValue<Record<string, unknown>>({
    deliverable: {
      ...parsedRecord,
      title: passportProps.title,
    },
    stages,
    stageSteps,
    custodyEvents: sortedEvents,
    metrics: {
      totalActiveCycleMs,
      totalQueueWaitMs,
      totalUtilityUnits,
      isBottlenecked,
    },
    actions,
  });

  const stream: A2uiEnvelope[] = [
    {
      type: 'surfaceUpdate',
      version: A2UI_PROTOCOL_VERSION,
      surfaceId: cleanSurfaceId,
      catalogId: BOTWORLD_OPS_CATALOG_ID,
      components: [
        {
          id: 'root',
          component: 'DeliverablePassportCard',
          props: passportProps as unknown as Record<string, unknown>,
        },
      ],
    },
    {
      type: 'dataModelUpdate',
      version: A2UI_PROTOCOL_VERSION,
      surfaceId: cleanSurfaceId,
      path: '/',
      dataModel,
    },
    {
      type: 'beginRendering',
      version: A2UI_PROTOCOL_VERSION,
      surfaceId: cleanSurfaceId,
      catalogId: BOTWORLD_OPS_CATALOG_ID,
      rootComponentId: 'root',
    },
  ];

  return stream.map((env) => validateA2uiEnvelope(env));
}

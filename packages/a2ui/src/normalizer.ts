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
  HTML_CLOSING_TAG_PATTERN,
  HTML_COMMENT_PATTERN,
  HTML_OPEN_OR_VOID_TAG_PATTERN,
  HTML_SPACED_OPEN_TAG_PATTERN,
  MAX_INLINE_PROSE_CHARS,
  UNCLOSED_DANGEROUS_TAG_PATTERN,
  containsUnsafeMarkup,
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

const GLOBAL_COMMENT_REGEX = new RegExp(HTML_COMMENT_PATTERN.source, 'g');
const GLOBAL_PAIRED_DANGEROUS_BLOCK_REGEX =
  /<\s*(script|style|iframe|object|embed|svg|math|applet|template|noscript)\b(?:"[^"]*"|'[^']*'|[^>])*?>[\s\S]*?<\s*\/\s*\1\s*>/gi;
const GLOBAL_OPEN_OR_VOID_TAG_REGEX = new RegExp(
  HTML_OPEN_OR_VOID_TAG_PATTERN.source,
  'g',
);
const GLOBAL_SPACED_OPEN_TAG_REGEX = new RegExp(
  HTML_SPACED_OPEN_TAG_PATTERN.source,
  'g',
);
const GLOBAL_CLOSING_TAG_REGEX = new RegExp(HTML_CLOSING_TAG_PATTERN.source, 'g');
const GLOBAL_UNCLOSED_DANGEROUS_TAG_REGEX = new RegExp(
  UNCLOSED_DANGEROUS_TAG_PATTERN.source,
  'gi',
);
const GLOBAL_INLINE_HANDLER_REGEX =
  /\bon[a-z]{2,}\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*)/gi;
const GLOBAL_JS_VBS_URI_REGEX = /\b(?:javascript|vbscript)\s*:/gi;
const GLOBAL_DANGEROUS_DATA_URI_REGEX =
  /\bdata\s*:\s*(?:text\/html|image\/svg\+xml|application\/xhtml\+xml|text\/xml|application\/xml|text\/javascript|application\/javascript)[^\s"'>)]*/gi;

function sanitizeHtmlAndXssOnce(input: string): string {
  return input
    .replace(GLOBAL_COMMENT_REGEX, ' ')
    .replace(GLOBAL_PAIRED_DANGEROUS_BLOCK_REGEX, ' ')
    .replace(GLOBAL_UNCLOSED_DANGEROUS_TAG_REGEX, ' ')
    .replace(GLOBAL_OPEN_OR_VOID_TAG_REGEX, ' ')
    .replace(GLOBAL_SPACED_OPEN_TAG_REGEX, ' ')
    .replace(GLOBAL_CLOSING_TAG_REGEX, ' ')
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
 * `data:application/xhtml+xml`) in a fixed-point loop until stable.
 * Preserves plain inequalities such as `"CPA < $61"`.
 */
export function sanitizeUntrustedText(raw: string): string {
  let current = raw;
  for (let i = 0; i < MAX_SANITIZER_PASSES; i++) {
    const next = sanitizeHtmlAndXssOnce(current);
    if (next === current) {
      break;
    }
    current = next;
  }
  if (containsUnsafeMarkup(current)) {
    current = current.replace(/[<>=:]/g, ' ').replace(/[ \t\f\v]+/g, ' ').trim();
  }
  return current;
}

/**
 * Strips raw Markdown formatting tokens so primary card bullets and headlines
 * render as crisp structured text instead of unparsed Markdown walls.
 */
export function stripMarkdownFormatting(text: string): string {
  return text
    .replace(/```[a-zA-Z0-9_-]*\n?([\s\S]*?)```/g, '$1')
    .replace(/!\[([^\]]*)\]\((?:[^()]+|\([^()]*\))*\)/g, '$1')
    .replace(/\[([^\]]+)\]\((?:[^()]+|\([^()]*\))*\)/g, '$1')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/\*(\S(?:[^*\n]*\S)?)\*/g, '$1')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/[ \t]+/g, ' ')
    .trim();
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
    const value = match[1];
    const label = match[2];
    const key = `${label.toLowerCase()}:${value}`;
    if (!seen.has(key) && metrics.length < 4) {
      seen.add(key);
      metrics.push({ label, value });
    }
  }

  const pctPattern = /\b(?:by\s+)?([+-]?[0-9]+(?:\.[0-9]+)?%)/gi;
  for (const match of text.matchAll(pctPattern)) {
    const value = match[1];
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
    headline = truncatePlain(colonMatch[1], 64);
    bodyText = colonMatch[2].trim();
  } else {
    const segments = plainText
      .split(/(?:\r?\n)+|(?<=[.!?])\s+/)
      .map((s) => s.replace(/^[-*•\d.)]+\s+/, '').trim())
      .filter((s) => s.length > 0);
    if (segments.length > 1 || wasOverThreshold) {
      headline = truncatePlain(segments[0] ?? 'Operational Briefing', 64);
      bodyText =
        segments.length > 1 ? segments.slice(1).join(' ') : (segments[0] ?? plainText);
    }
  }

  const metrics = extractInlineMetrics(plainText);

  if (
    !wasOverThreshold &&
    headline.length + bodyText.length <= MAX_INLINE_PROSE_CHARS
  ) {
    const bullets = [bodyText || headline];
    const props: BriefingCardProps = {
      headline,
      bullets,
      charCount: sanitizedTranscript.length,
      truncated: false,
      rawTranscriptCollapsed: true,
      ...(metrics.length > 0 ? { metrics } : {}),
    };
    return {
      props,
      dataModel: {
        headline,
        bullets,
        ...(metrics.length > 0 ? { metrics } : {}),
        charCount: sanitizedTranscript.length,
        truncated: false,
        rawTranscriptCollapsed: true,
      },
    };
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
    }
  }

  const bullets: string[] = [];
  let remainingBudget = MAX_INLINE_PROSE_CHARS - headline.length;

  for (const candidate of uniqueCandidates) {
    if (bullets.length >= 3) break;
    const joinSpaceCost = bullets.length > 0 ? 1 : 0;
    const perBulletCap = Math.min(110, remainingBudget - joinSpaceCost);
    if (perBulletCap < 20) break;
    const bullet = truncatePlain(candidate, perBulletCap);
    bullets.push(bullet);
    remainingBudget -= bullet.length + joinSpaceCost;
  }

  if (bullets.length === 0) {
    bullets.push(truncatePlain(bodyText, Math.max(16, remainingBudget)));
  }

  const props: BriefingCardProps = {
    headline,
    bullets,
    charCount: sanitizedTranscript.length,
    truncated: true,
    rawTranscriptCollapsed: true,
    ...(metrics.length > 0 ? { metrics } : {}),
  };

  return {
    props,
    dataModel: {
      headline,
      bullets,
      ...(metrics.length > 0 ? { metrics } : {}),
      charCount: sanitizedTranscript.length,
      truncated: true,
      rawTranscript: sanitizedTranscript,
      rawTranscriptCollapsed: true,
    },
  };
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
      const sanitizedBullets = sanitizedCard.props.bullets.map((b) =>
        sanitizeMarkdownProse(b),
      );
      sanitizedCard.props = {
        ...sanitizedCard.props,
        headline: sanitizedHeadline || 'Operational Briefing',
        bullets: sanitizedBullets.filter((b) => b.length > 0),
      };
      if (sanitizedCard.props.bullets.length === 0) {
        sanitizedCard.props.bullets = [sanitizedCard.props.headline];
      }

      const combinedLen =
        sanitizedCard.props.headline.length +
        sanitizedCard.props.bullets.join(' ').length;
      if (combinedLen > MAX_INLINE_PROSE_CHARS) {
        autoOverflowTranscript = `${sanitizedCard.props.headline}: ${sanitizedCard.props.bullets.join(' ')}`;
        const normalized = normalizeProseToBriefing(autoOverflowTranscript);
        sanitizedCard.props = {
          ...sanitizedCard.props,
          headline: normalized.props.headline,
          bullets: normalized.props.bullets,
          charCount: autoOverflowTranscript.length,
          truncated: true,
          rawTranscriptCollapsed: true,
        };
      }
    }

    const parsedCard = BotWorldCardPayloadSchema.parse(sanitizedCard);
    const sanitizedRawText =
      typeof input.rawText === 'string'
        ? sanitizeMarkdownProse(input.rawText)
        : autoOverflowTranscript;

    const dataModel: Record<string, unknown> = {
      cardComponent: parsedCard.component,
      ...parsedCard.props,
      ...(sanitizedRawText !== undefined && sanitizedRawText.length > 0
        ? {
            rawTranscript: sanitizedRawText,
            rawTranscriptCollapsed: true,
          }
        : {}),
    };

    const stream: A2uiEnvelope[] = [
      {
        type: 'surfaceUpdate',
        version: A2UI_PROTOCOL_VERSION,
        surfaceId,
        catalogId: BOTWORLD_OPS_CATALOG_ID,
        components: [
          {
            id: 'root',
            component: parsedCard.component,
            props: parsedCard.props as Record<string, unknown>,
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

/**
 * Builds an 8-stage `DeliverablePassportCard` A2UI v1.0 stream (`surfaceUpdate`,
 * `dataModelUpdate`, `beginRendering`) from a `DeliverableRecord` and its
 * custody provenance ledger.
 */
export function buildDeliverablePassportSurface(
  surfaceId: string,
  record: DeliverableRecord,
  events: DeliverableCustodyEvent[],
): A2uiEnvelope[] {
  const cleanSurfaceId = surfaceId?.trim();
  if (!cleanSurfaceId) {
    throw new Error('buildDeliverablePassportSurface requires a non-empty surfaceId');
  }

  const parsedRecord = DeliverableRecordSchema.parse(record);
  const parsedEvents = CustodyEventsListSchema.parse(events);

  const sanitizedTitle = truncatePlain(
    sanitizeUntrustedText(parsedRecord.title) || parsedRecord.code,
    MAX_INLINE_PROSE_CHARS,
  );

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
  const isBottlenecked = sortedEvents.some(
    (ev) => ev.queueWaitMs >= DEFAULT_BOTTLENECK_WAIT_THRESHOLD_MS,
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

  const passportProps: DeliverablePassportCardProps = {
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
  };

  const dataModel: Record<string, unknown> = {
    deliverable: {
      ...parsedRecord,
      title: sanitizedTitle,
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
  };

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

/**
 * BotWorld `botworld-ops@2.0` A2UI Component Catalog & Security Guards.
 *
 * Wire composition principles and reserved `"Surface"` / `@`-prefixed component
 * metadata conventions follow the A2UI Protocol v1.0 Specification
 * (Copyright A2UI Project Authors, licensed under Apache License 2.0).
 */

import {
  ApprovalRequestStatusSchema,
  DELIVERABLE_STAGES,
  DeliverableStageSchema,
  FlowDomainSchema,
  FunnelVariantMetricsSchema,
  ProcessVariantMetricsSchema,
  TelemetryWeatherSchema,
  UtilityGridKindSchema,
  UtilityGridStatusSchema,
  WorkVisaStatusSchema,
} from '@botworld/shared';
import { z } from 'zod';

export const A2UI_PROTOCOL_VERSION = '1.0' as const;
export const BOTWORLD_OPS_CATALOG_ID = 'botworld-ops@2.0' as const;
export const BASIC_CATALOG_ID = 'a2ui.org:basic@1.0' as const;
export const SUPPORTED_CATALOG_IDS = [
  BOTWORLD_OPS_CATALOG_ID,
  BASIC_CATALOG_ID,
  'basic',
] as const;

/** Hard Zero-Wall-of-Text character ceiling for inline card/text prose. */
export const MAX_INLINE_PROSE_CHARS = 280 as const;

export const BOTWORLD_CARD_COMPONENTS = [
  'DeliverablePassportCard',
  'FlowBlueprintExperimentCard',
  'ApprovalGateCard',
  'CivicUtilityHealthCard',
  'JointVentureVisaCard',
  'BriefingCard',
] as const;

export const BASIC_PRIMITIVE_COMPONENTS = [
  'Column',
  'Row',
  'Text',
  'Button',
  'Badge',
  'Metric',
] as const;

/**
 * Whitelisted `botworld-ops@2.0` domain cards + `basic` layout/control primitives.
 * Unknown or arbitrary widget names (and reserved `"Surface"`) are rejected at validation time.
 */
export const BOTWORLD_OPS_CATALOG_V2 = [
  ...BOTWORLD_CARD_COMPONENTS,
  ...BASIC_PRIMITIVE_COMPONENTS,
] as const;

export const A2uiComponentNameSchema = z.enum(BOTWORLD_OPS_CATALOG_V2);
export type A2uiComponentName = z.infer<typeof A2uiComponentNameSchema>;
export type BotWorldCardComponentName = (typeof BOTWORLD_CARD_COMPONENTS)[number];

const DANGEROUS_BLOCK_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'applet',
  'template',
  'noscript',
]);

const UNCLOSED_DANGEROUS_TAGS_UNSPACED = new Set([
  ...DANGEROUS_BLOCK_TAGS,
  'details',
  'dialog',
  'img',
  'video',
  'audio',
  'body',
  'form',
  'input',
  'link',
  'meta',
  'base',
]);

function isAsciiAlpha(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameChar(code: number): boolean {
  return (
    isAsciiAlpha(code) ||
    (code >= 48 && code <= 57) || // 0-9
    code === 45 || // -
    code === 58 // :
  );
}

function isAttrNameChar(code: number): boolean {
  return isTagNameChar(code) || code === 95; // _
}

function isAsciiWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

function skipWhitespace(text: string, fromIdx: number): number {
  let idx = fromIdx;
  while (idx < text.length && isAsciiWhitespace(text.charCodeAt(idx))) {
    idx++;
  }
  return idx;
}

function readTagNameEnd(text: string, startIdx: number): number {
  if (startIdx >= text.length || !isAsciiAlpha(text.charCodeAt(startIdx))) {
    return startIdx;
  }
  let idx = startIdx + 1;
  while (idx < text.length && isTagNameChar(text.charCodeAt(idx))) {
    idx++;
  }
  return idx;
}

interface LinearHtmlScanState {
  lastGtIdx: number;
  noDoubleQuoteFrom: number;
  noSingleQuoteFrom: number;
  failedUnquotedFrom: Uint8Array | null;
  failedSpacedFrom: Uint8Array | null;
  missingClosingBlockTag: Set<string>;
  scratchPos: number[];
  scratchBits: number[];
}

function createLinearHtmlScanState(text: string): LinearHtmlScanState {
  return {
    lastGtIdx: text.lastIndexOf('>'),
    noDoubleQuoteFrom: text.length,
    noSingleQuoteFrom: text.length,
    failedUnquotedFrom: null,
    failedSpacedFrom: null,
    missingClosingBlockTag: new Set<string>(),
    scratchPos: [],
    scratchBits: [],
  };
}

/**
 * Finds the closing `>` of an HTML tag starting at `fromIdx` in guaranteed `O(N)`
 * amortized time across the entire string while respecting `"..."` and `'...'` attribute quotes
 * (so `<p title='a<b' data-x="c>d">` resolves to the outer `>`, and unmatched quotes fall back cleanly).
 */
function findTagCloseGtLinear(
  text: string,
  fromIdx: number,
  state: LinearHtmlScanState,
): number {
  if (fromIdx > state.lastGtIdx) {
    return -1;
  }
  if (state.failedUnquotedFrom !== null && state.failedUnquotedFrom[fromIdx] === 1) {
    return -1;
  }

  const visitedUnquoted = state.scratchPos;
  visitedUnquoted.length = 0;

  for (let j = fromIdx; j <= state.lastGtIdx; j++) {
    if (state.failedUnquotedFrom !== null && state.failedUnquotedFrom[j] === 1) {
      break;
    }
    visitedUnquoted.push(j);
    const code = text.charCodeAt(j);
    if (code === 62) {
      // '>'
      return j;
    }
    if (code === 34 && j < state.noDoubleQuoteFrom) {
      // '"'
      const close = text.indexOf('"', j + 1);
      if (close !== -1) {
        j = close;
      } else {
        state.noDoubleQuoteFrom = j;
      }
    } else if (code === 39 && j < state.noSingleQuoteFrom) {
      // "'"
      const close = text.indexOf("'", j + 1);
      if (close !== -1) {
        j = close;
      } else {
        state.noSingleQuoteFrom = j;
      }
    }
  }

  if (state.failedUnquotedFrom === null) {
    state.failedUnquotedFrom = new Uint8Array(text.length);
  }
  for (let m = 0; m < visitedUnquoted.length; m++) {
    state.failedUnquotedFrom[visitedUnquoted[m]] = 1;
  }
  return -1;
}

function findMatchingClosingBlockTagEnd(
  text: string,
  fromIdx: number,
  lowerTagName: string,
  state: LinearHtmlScanState,
): number {
  if (state.missingClosingBlockTag.has(lowerTagName)) {
    return -1;
  }
  let searchPos = fromIdx;
  while (searchPos < text.length) {
    const lt = text.indexOf('<', searchPos);
    if (lt === -1) {
      break;
    }
    const p = skipWhitespace(text, lt + 1);
    if (p < text.length && text.charCodeAt(p) === 47) {
      // '/'
      const ns = skipWhitespace(text, p + 1);
      const ne = readTagNameEnd(text, ns);
      if (
        ne - ns === lowerTagName.length &&
        text.slice(ns, ne).toLowerCase() === lowerTagName
      ) {
        const closeGt = findTagCloseGtLinear(text, ne, state);
        if (closeGt !== -1) {
          return closeGt + 1;
        }
      }
    }
    searchPos = lt + 1;
  }
  state.missingClosingBlockTag.add(lowerTagName);
  return -1;
}

/**
 * Linearly checks whether `< tagName ...>` (with leading whitespace after `<`) is a
 * malformed HTML tag (such as `< b>`, `< script>`, `< img src=x>`, `< details/open/onbeforetoggle=1>`)
 * rather than prose comparison (`"latency < maxVal and throughput > minVal"`).
 */
function matchSpacedOpenTagEndLinear(
  text: string,
  afterNameIdx: number,
  state: LinearHtmlScanState,
): number {
  if (afterNameIdx > state.lastGtIdx) {
    return -1;
  }
  if (
    state.failedSpacedFrom !== null &&
    (state.failedSpacedFrom[afterNameIdx] & 1) !== 0
  ) {
    return -1;
  }

  const visitedPos = state.scratchPos;
  const visitedBits = state.scratchBits;
  visitedPos.length = 0;
  visitedBits.length = 0;

  const failAndMemoize = (): number => {
    if (visitedPos.length > 0) {
      if (state.failedSpacedFrom === null) {
        state.failedSpacedFrom = new Uint8Array(text.length);
      }
      for (let m = 0; m < visitedPos.length; m++) {
        state.failedSpacedFrom[visitedPos[m]] |= visitedBits[m];
      }
    }
    return -1;
  };

  visitedPos.push(afterNameIdx);
  visitedBits.push(1);

  let k = skipWhitespace(text, afterNameIdx);
  if (k >= text.length) {
    return failAndMemoize();
  }

  // `< b>` or `< br/>`
  if (text.charCodeAt(k) === 62) {
    return k + 1;
  }
  if (text.charCodeAt(k) === 47 && k + 1 < text.length && text.charCodeAt(k + 1) === 62) {
    return k + 2;
  }

  let sawAssignment = false;
  let kPos = afterNameIdx;

  while (kPos <= state.lastGtIdx) {
    const preBit = sawAssignment ? 2 : 1;
    if (
      state.failedSpacedFrom !== null &&
      (state.failedSpacedFrom[kPos] & preBit) !== 0
    ) {
      return failAndMemoize();
    }
    visitedPos.push(kPos);
    visitedBits.push(preBit);

    while (
      kPos < text.length &&
      (isAsciiWhitespace(text.charCodeAt(kPos)) || text.charCodeAt(kPos) === 47)
    ) {
      if (
        text.charCodeAt(kPos) === 47 &&
        kPos + 1 < text.length &&
        text.charCodeAt(kPos + 1) === 62
      ) {
        return sawAssignment ? kPos + 2 : failAndMemoize();
      }
      kPos++;
    }
    if (kPos >= text.length) {
      return failAndMemoize();
    }

    const postBit = sawAssignment ? 2 : 1;
    if (
      state.failedSpacedFrom !== null &&
      (state.failedSpacedFrom[kPos] & postBit) !== 0
    ) {
      return failAndMemoize();
    }
    visitedPos.push(kPos);
    visitedBits.push(postBit);

    const code = text.charCodeAt(kPos);
    if (code === 62) {
      return sawAssignment ? kPos + 1 : failAndMemoize();
    }

    if (code === 61) {
      // '=' directly after tag/attr
      sawAssignment = true;
      kPos = consumeAttrValueLinear(text, kPos + 1, state);
      continue;
    }

    if (isAttrNameChar(code)) {
      while (kPos < text.length && isAttrNameChar(text.charCodeAt(kPos))) {
        kPos++;
      }
      kPos = skipWhitespace(text, kPos);
      if (kPos < text.length && text.charCodeAt(kPos) === 61) {
        sawAssignment = true;
        kPos = consumeAttrValueLinear(text, kPos + 1, state);
        continue;
      }
      if (kPos < text.length && text.charCodeAt(kPos) === 47) {
        // Slash-delimited boolean attribute e.g. `< details/open/onbeforetoggle=1>`
        continue;
      }
      // Bare word followed by space/other token (e.g. `maxVal and` in `a < maxVal and b > c`)
      return failAndMemoize();
    }

    return failAndMemoize();
  }

  return failAndMemoize();
}

function consumeAttrValueLinear(
  text: string,
  afterEqIdx: number,
  state: LinearHtmlScanState,
): number {
  let k = skipWhitespace(text, afterEqIdx);
  if (k >= text.length) {
    return k;
  }
  const ch = text.charCodeAt(k);
  if (ch === 34 && k < state.noDoubleQuoteFrom) {
    const close = text.indexOf('"', k + 1);
    if (close !== -1) {
      return close + 1;
    }
    state.noDoubleQuoteFrom = k;
  } else if (ch === 39 && k < state.noSingleQuoteFrom) {
    const close = text.indexOf("'", k + 1);
    if (close !== -1) {
      return close + 1;
    }
    state.noSingleQuoteFrom = k;
  }
  while (
    k < text.length &&
    !isAsciiWhitespace(text.charCodeAt(k)) &&
    text.charCodeAt(k) !== 62 &&
    text.charCodeAt(k) !== 60
  ) {
    k++;
  }
  return k;
}

function matchHtmlMarkupAt(
  text: string,
  ltIdx: number,
  includePairedBlocks: boolean,
  state: LinearHtmlScanState,
): number {
  // 1. HTML comment `<!-- ... -->` (or unclosed `<!-- ...`)
  if (text.startsWith('<!--', ltIdx)) {
    const closeComment = text.indexOf('-->', ltIdx + 4);
    return closeComment === -1 ? text.length : closeComment + 3;
  }

  const afterLt = ltIdx + 1;
  if (afterLt >= text.length) {
    return -1;
  }

  // 2. Standard opening / void tag with NO leading whitespace (`<tag...>`, `<tag/attr=...>`)
  if (isAsciiAlpha(text.charCodeAt(afterLt))) {
    const nameEnd = readTagNameEnd(text, afterLt);
    const lowerName = text.slice(afterLt, nameEnd).toLowerCase();

    if (nameEnd === text.length) {
      return UNCLOSED_DANGEROUS_TAGS_UNSPACED.has(lowerName) ? text.length : -1;
    }

    const boundaryCode = text.charCodeAt(nameEnd);
    const validBoundary =
      boundaryCode === 62 || // '>'
      boundaryCode === 47 || // '/'
      isAsciiWhitespace(boundaryCode);
    if (!validBoundary) {
      return -1;
    }

    const gtIdx =
      boundaryCode === 62 ? nameEnd : findTagCloseGtLinear(text, nameEnd, state);

    if (gtIdx === -1) {
      return UNCLOSED_DANGEROUS_TAGS_UNSPACED.has(lowerName) ? text.length : -1;
    }

    if (includePairedBlocks && DANGEROUS_BLOCK_TAGS.has(lowerName)) {
      const selfClosed = text.charCodeAt(gtIdx - 1) === 47;
      if (!selfClosed) {
        const blockEnd = findMatchingClosingBlockTagEnd(
          text,
          gtIdx + 1,
          lowerName,
          state,
        );
        if (blockEnd !== -1) {
          return blockEnd;
        }
      }
    }

    return gtIdx + 1;
  }

  const p = skipWhitespace(text, afterLt);
  if (p >= text.length) {
    return -1;
  }

  // 3. Closing HTML tag (`</tag...>`, `< /tag...>`, `</ tag...>`)
  if (text.charCodeAt(p) === 47) {
    const nameStart = skipWhitespace(text, p + 1);
    const nameEnd = readTagNameEnd(text, nameStart);
    if (nameEnd === nameStart) {
      return -1;
    }
    const lowerName = text.slice(nameStart, nameEnd).toLowerCase();
    if (nameEnd === text.length) {
      return DANGEROUS_BLOCK_TAGS.has(lowerName) ? text.length : -1;
    }
    const boundaryCode = text.charCodeAt(nameEnd);
    if (
      boundaryCode !== 62 &&
      boundaryCode !== 47 &&
      !isAsciiWhitespace(boundaryCode)
    ) {
      return -1;
    }
    const gtIdx =
      boundaryCode === 62 ? nameEnd : findTagCloseGtLinear(text, nameEnd, state);
    if (gtIdx === -1) {
      return DANGEROUS_BLOCK_TAGS.has(lowerName) ? text.length : -1;
    }
    return gtIdx + 1;
  }

  // 4. Spaced opening tag (`< b>`, `< script>`, `< img src=x>`)
  if (p > afterLt && isAsciiAlpha(text.charCodeAt(p))) {
    const nameEnd = readTagNameEnd(text, p);
    const lowerName = text.slice(p, nameEnd).toLowerCase();
    const spacedEnd = matchSpacedOpenTagEndLinear(text, nameEnd, state);
    if (spacedEnd !== -1) {
      if (includePairedBlocks && DANGEROUS_BLOCK_TAGS.has(lowerName)) {
        const blockEnd = findMatchingClosingBlockTagEnd(
          text,
          spacedEnd,
          lowerName,
          state,
        );
        if (blockEnd !== -1) {
          return blockEnd;
        }
      }
      return spacedEnd;
    }
    if (
      DANGEROUS_BLOCK_TAGS.has(lowerName) &&
      (nameEnd === text.length ||
        isAsciiWhitespace(text.charCodeAt(nameEnd)) ||
        text.charCodeAt(nameEnd) === 47)
    ) {
      return text.length;
    }
  }

  return -1;
}

/**
 * Returns true if `text` contains any HTML comment, opening/closing/spaced tag,
 * or unclosed dangerous tag in guaranteed linear `O(N)` time.
 * Preserves math inequalities such as `"CPA < $61"` and `"latency < 16ms"`.
 */
export function hasHtmlMarkupLinear(text: string): boolean {
  if (!text.includes('<')) {
    return false;
  }
  const state = createLinearHtmlScanState(text);
  let searchPos = 0;
  while (searchPos < text.length) {
    const ltIdx = text.indexOf('<', searchPos);
    if (ltIdx === -1) {
      return false;
    }
    const matchEnd = matchHtmlMarkupAt(text, ltIdx, false, state);
    if (matchEnd !== -1) {
      return true;
    }
    searchPos = ltIdx + 1;
  }
  return false;
}

/**
 * Strips all HTML comments, paired dangerous blocks (`<script>...</script>`, etc.),
 * opening/closing/spaced HTML tags, and unclosed dangerous tags in a single `O(N)` pass.
 */
export function stripHtmlMarkupLinearOnce(text: string): string {
  if (!text.includes('<')) {
    return text;
  }
  const state = createLinearHtmlScanState(text);
  const parts: string[] = [];
  let emitStart = 0;
  let searchPos = 0;

  while (searchPos < text.length) {
    const ltIdx = text.indexOf('<', searchPos);
    if (ltIdx === -1) {
      break;
    }
    const matchEnd = matchHtmlMarkupAt(text, ltIdx, true, state);
    if (matchEnd !== -1) {
      if (ltIdx > emitStart) {
        parts.push(text.slice(emitStart, ltIdx));
      }
      parts.push(' ');
      emitStart = matchEnd;
      searchPos = matchEnd;
    } else {
      searchPos = ltIdx + 1;
    }
  }

  if (emitStart === 0) {
    return text;
  }
  if (emitStart < text.length) {
    parts.push(text.slice(emitStart));
  }
  return parts.join('');
}

/** Matches any inline DOM `on*=` event attribute (`onerror=`, `onbeforetoggle=`, `onclick=`). */
export const INLINE_DOM_HANDLER_PATTERN = /\bon[a-z]{2,}\s*=/i;

/**
 * Matches executable URI schemes (`javascript:`, `vbscript:`, and active `data:` MIME types
 * including `text/html`, `image/svg+xml`, `application/xhtml+xml`, XML, and JS).
 */
export const DANGEROUS_URI_SCHEME_PATTERN =
  /\b(?:javascript|vbscript)\s*:|\bdata\s*:\s*(?:text\/html|image\/svg\+xml|application\/xhtml\+xml|text\/xml|application\/xml|text\/javascript|application\/javascript)/i;

/**
 * Returns true if a string contains HTML markup, script blocks, inline DOM event handlers,
 * or executable URI schemes in linear `O(N)` time. Preserves plain math inequalities (`"CPA < $61"`).
 */
export function containsUnsafeMarkup(text: string): boolean {
  return (
    hasHtmlMarkupLinear(text) ||
    INLINE_DOM_HANDLER_PATTERN.test(text) ||
    DANGEROUS_URI_SCHEME_PATTERN.test(text)
  );
}

/**
 * Recursively checks an arbitrary JSON value for unsafe HTML/XSS payloads.
 */
export function findUnsafeMarkupPath(value: unknown, currentPath = ''): string | null {
  if (typeof value === 'string') {
    return containsUnsafeMarkup(value) ? currentPath || '/' : null;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findUnsafeMarkupPath(value[i], `${currentPath}/${i}`);
      if (hit) return hit;
    }
    return null;
  }
  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const hit = findUnsafeMarkupPath(v, `${currentPath}/${k}`);
      if (hit) return hit;
    }
  }
  return null;
}

export const A2uiCardActionSchema = z
  .object({
    actionId: z.string().min(1),
    label: z.string().min(1).max(80),
    variant: z.enum(['primary', 'secondary', 'danger']).optional(),
    requiresHumanSession: z.boolean().optional(),
    disabled: z.boolean().optional(),
    payload: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type A2uiCardAction = z.infer<typeof A2uiCardActionSchema>;

export const DeliverableStageStepSchema = z
  .object({
    stage: DeliverableStageSchema,
    index: z.number().int().min(0).max(DELIVERABLE_STAGES.length - 1),
    status: z.enum(['COMPLETED', 'CURRENT', 'UPCOMING']),
  })
  .strict();

export type DeliverableStageStep = z.infer<typeof DeliverableStageStepSchema>;

export const DeliverableCustodySummaryItemSchema = z
  .object({
    id: z.string().min(1),
    deliverableId: z.string().min(1).optional(),
    workspaceId: z.string().min(1),
    occupantId: z.string().min(1),
    fromStage: DeliverableStageSchema.nullable(),
    toStage: DeliverableStageSchema,
    activeCycleMs: z.number().nonnegative(),
    queueWaitMs: z.number().nonnegative(),
    utilityUnits: z.number().nonnegative(),
    approvalGrantId: z.string().min(1).optional(),
    qaReceiptJson: z.record(z.string(), z.unknown()).optional(),
    createdAtMs: z.number().nonnegative(),
  })
  .strict();

export type DeliverableCustodySummaryItem = z.infer<
  typeof DeliverableCustodySummaryItemSchema
>;

export const DeliverablePassportCardPropsSchema = z
  .object({
    deliverableId: z.string().min(1),
    workspaceId: z.string().min(1),
    code: z.string().regex(/^DLV-[A-Za-z0-9_-]+$/),
    title: z.string().min(1).max(MAX_INLINE_PROSE_CHARS),
    stage: DeliverableStageSchema,
    stageIndex: z.number().int().min(0).max(DELIVERABLE_STAGES.length - 1),
    stages: z.array(DeliverableStageSchema).length(DELIVERABLE_STAGES.length),
    stageSteps: z.array(DeliverableStageStepSchema).length(DELIVERABLE_STAGES.length),
    stageEnteredAtMs: z.number().nonnegative(),
    createdAtMs: z.number().nonnegative(),
    totalActiveCycleMs: z.number().nonnegative(),
    totalQueueWaitMs: z.number().nonnegative(),
    totalUtilityUnits: z.number().nonnegative(),
    isBottlenecked: z.boolean(),
    custodyEvents: z.array(DeliverableCustodySummaryItemSchema),
    actions: z.array(A2uiCardActionSchema),
  })
  .strict();

export type DeliverablePassportCardProps = z.infer<
  typeof DeliverablePassportCardPropsSchema
>;

export const FlowBlueprintDomainSchema = z.enum([
  'OPERATIONAL_PROCESS',
  'SALES_FUNNEL',
  'HYBRID_VALUE_STREAM',
]);

export type FlowBlueprintDomain = z.infer<typeof FlowBlueprintDomainSchema>;

export const EXPERIMENT_RECOMMENDATIONS = [
  'COLLECTING_SAMPLE',
  'INCONCLUSIVE',
  'WINNER_READY',
] as const;

export const ExperimentRecommendationSchema = z.enum(EXPERIMENT_RECOMMENDATIONS);
export type ExperimentRecommendation = z.infer<typeof ExperimentRecommendationSchema>;

export const ExperimentVariantEvaluationSchema = z.object({
  variantId: z.string().min(1),
  name: z.string().min(1),
  sampleSize: z.number().int().nonnegative(),
  funnelMetrics: FunnelVariantMetricsSchema.optional(),
  processMetrics: ProcessVariantMetricsSchema.optional(),
});

export type ExperimentVariantEvaluation = z.infer<
  typeof ExperimentVariantEvaluationSchema
>;

export const ExperimentEvaluationReportSchema = z.object({
  blueprintId: z.string().min(1),
  domain: FlowDomainSchema,
  recommendation: ExperimentRecommendationSchema,
  winningVariantId: z.string().min(1).optional(),
  confidence01: z.number().min(0).max(1),
  title: z.string().min(1).optional(),
  variants: z.array(ExperimentVariantEvaluationSchema),
});

export type ExperimentEvaluationReport = z.infer<
  typeof ExperimentEvaluationReportSchema
>;

export const FlowBlueprintExperimentVariantCardItemSchema = z
  .object({
    variantId: z.string().min(1),
    name: z.string().min(1).max(120),
    sampleSize: z.number().int().nonnegative(),
    funnelMetrics: FunnelVariantMetricsSchema.optional(),
    processMetrics: ProcessVariantMetricsSchema.optional(),
  })
  .strict();

export type FlowBlueprintExperimentVariantCardItem = z.infer<
  typeof FlowBlueprintExperimentVariantCardItemSchema
>;

export const FlowBlueprintExperimentCardPropsSchema = z
  .object({
    blueprintId: z.string().min(1),
    title: z.string().min(1).max(MAX_INLINE_PROSE_CHARS),
    domain: FlowBlueprintDomainSchema,
    variantALabel: z.string().min(1).max(120),
    variantBLabel: z.string().min(1).max(120),
    primaryMetricLabel: z.string().min(1).max(120),
    variantAValue: z.union([z.string().max(80), z.number()]),
    variantBValue: z.union([z.string().max(80), z.number()]),
    winnerVariant: z.enum(['A', 'B', 'INCONCLUSIVE']).optional(),
    recommendation: ExperimentRecommendationSchema.optional(),
    winningVariantId: z.string().min(1).optional(),
    confidence01: z.number().min(0).max(1).optional(),
    variants: z.array(FlowBlueprintExperimentVariantCardItemSchema).optional(),
    actions: z.array(A2uiCardActionSchema).optional(),
  })
  .strict();

export type FlowBlueprintExperimentCardProps = z.infer<
  typeof FlowBlueprintExperimentCardPropsSchema
>;

export const ApprovalGateCardPropsSchema = z
  .object({
    approvalId: z.string().min(1),
    title: z.string().min(1).max(140),
    summary: z.string().min(1).max(MAX_INLINE_PROSE_CHARS),
    requestedByOccupantId: z.string().min(1),
    workspaceId: z.string().min(1),
    deliverableCode: z.string().regex(/^DLV-[A-Za-z0-9_-]+$/).optional(),
    actionKey: z.string().min(1).max(120).optional(),
    status: ApprovalRequestStatusSchema.optional(),
    spendCredits: z.number().int().nonnegative().optional(),
    riskLevel: z.enum(['LOW', 'MEDIUM', 'HIGH']).optional(),
    actions: z.array(A2uiCardActionSchema).optional(),
  })
  .strict();

export type ApprovalGateCardProps = z.infer<typeof ApprovalGateCardPropsSchema>;

export const CivicUtilityGridMeterSchema = z
  .object({
    grid: UtilityGridKindSchema,
    status: UtilityGridStatusSchema,
    usedUnits: z.number().nonnegative(),
    quotaCap: z.number().positive(),
    activeSubstation: z.string().min(1).optional(),
  })
  .strict();

export type CivicUtilityGridMeter = z.infer<typeof CivicUtilityGridMeterSchema>;

export const CivicUtilityHealthCardPropsSchema = z
  .object({
    workspaceId: z.string().min(1),
    weather: TelemetryWeatherSchema.optional(),
    grids: z.array(CivicUtilityGridMeterSchema).min(1),
    actions: z.array(A2uiCardActionSchema).optional(),
  })
  .strict();

export type CivicUtilityHealthCardProps = z.infer<
  typeof CivicUtilityHealthCardPropsSchema
>;

export const JointVentureVisaCardPropsSchema = z
  .object({
    treatyId: z.string().min(1),
    visaId: z.string().min(1).optional(),
    embassyName: z.string().min(1).max(140),
    hostWorkspaceId: z.string().min(1),
    partnerWorkspaceId: z.string().min(1),
    status: z.enum(['PROPOSED', ...WorkVisaStatusSchema.options]),
    sharedDeliverableCodes: z.array(z.string().regex(/^DLV-[A-Za-z0-9_-]+$/)).optional(),
    allowedActions: z.array(z.string().min(1).max(120)).optional(),
    visitingOccupantId: z.string().min(1).optional(),
    expiresAtMs: z.number().nonnegative().optional(),
    actions: z.array(A2uiCardActionSchema).optional(),
  })
  .strict();

export type JointVentureVisaCardProps = z.infer<typeof JointVentureVisaCardPropsSchema>;

export const BriefingMetricItemSchema = z
  .object({
    label: z.string().min(1).max(64),
    value: z.union([z.string().min(1).max(64), z.number()]),
  })
  .strict();

export type BriefingMetricItem = z.infer<typeof BriefingMetricItemSchema>;

export const BriefingCardPropsSchema = z
  .object({
    headline: z.string().min(1).max(120),
    bullets: z.array(z.string().min(1).max(MAX_INLINE_PROSE_CHARS)).min(1).max(6),
    charCount: z.number().int().nonnegative().optional(),
    truncated: z.boolean().optional(),
    rawTranscriptCollapsed: z.boolean().optional(),
    metrics: z.array(BriefingMetricItemSchema).max(6).optional(),
    actions: z.array(A2uiCardActionSchema).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const combinedSummaryLength = val.headline.length + val.bullets.join(' ').length;
    if (combinedSummaryLength > MAX_INLINE_PROSE_CHARS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `BriefingCard summary (${combinedSummaryLength} chars) exceeds ${MAX_INLINE_PROSE_CHARS}-char budget; put overflow in dataModel.rawTranscript`,
        path: ['bullets'],
      });
    }
  });

export type BriefingCardProps = z.infer<typeof BriefingCardPropsSchema>;

export const ColumnPropsSchema = z
  .object({
    gap: z.union([z.number().nonnegative(), z.string().max(32)]).optional(),
    align: z.enum(['start', 'center', 'end', 'stretch']).optional(),
  })
  .strict();
export type ColumnProps = z.infer<typeof ColumnPropsSchema>;

export const RowPropsSchema = z
  .object({
    gap: z.union([z.number().nonnegative(), z.string().max(32)]).optional(),
    align: z.enum(['start', 'center', 'end', 'stretch']).optional(),
    justify: z.enum(['start', 'center', 'end', 'between']).optional(),
  })
  .strict();
export type RowProps = z.infer<typeof RowPropsSchema>;

export const TextPropsSchema = z
  .object({
    text: z.string().max(MAX_INLINE_PROSE_CHARS),
    variant: z.enum(['body', 'caption', 'heading', 'label']).optional(),
  })
  .strict();
export type TextProps = z.infer<typeof TextPropsSchema>;

export const ButtonPropsSchema = z
  .object({
    label: z.string().min(1).max(80),
    actionId: z.string().min(1),
    variant: z.enum(['primary', 'secondary', 'danger']).optional(),
    disabled: z.boolean().optional(),
    payload: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type ButtonProps = z.infer<typeof ButtonPropsSchema>;

export const BadgePropsSchema = z
  .object({
    label: z.string().min(1).max(64),
    tone: z.enum(['neutral', 'info', 'success', 'warning', 'danger']).optional(),
  })
  .strict();
export type BadgeProps = z.infer<typeof BadgePropsSchema>;

export const MetricPropsSchema = z
  .object({
    label: z.string().min(1).max(64),
    value: z.union([z.string().max(64), z.number()]),
    delta: z.string().max(32).optional(),
    trend: z.enum(['up', 'down', 'flat']).optional(),
  })
  .strict();
export type MetricProps = z.infer<typeof MetricPropsSchema>;

export const COMPONENT_PROPS_SCHEMAS: Record<A2uiComponentName, z.ZodTypeAny> = {
  DeliverablePassportCard: DeliverablePassportCardPropsSchema,
  FlowBlueprintExperimentCard: FlowBlueprintExperimentCardPropsSchema,
  ApprovalGateCard: ApprovalGateCardPropsSchema,
  CivicUtilityHealthCard: CivicUtilityHealthCardPropsSchema,
  JointVentureVisaCard: JointVentureVisaCardPropsSchema,
  BriefingCard: BriefingCardPropsSchema,
  Column: ColumnPropsSchema,
  Row: RowPropsSchema,
  Text: TextPropsSchema,
  Button: ButtonPropsSchema,
  Badge: BadgePropsSchema,
  Metric: MetricPropsSchema,
};

export const BotWorldCardPayloadSchema = z.discriminatedUnion('component', [
  z
    .object({
      component: z.literal('DeliverablePassportCard'),
      props: DeliverablePassportCardPropsSchema,
    })
    .strict(),
  z
    .object({
      component: z.literal('FlowBlueprintExperimentCard'),
      props: FlowBlueprintExperimentCardPropsSchema,
    })
    .strict(),
  z
    .object({
      component: z.literal('ApprovalGateCard'),
      props: ApprovalGateCardPropsSchema,
    })
    .strict(),
  z
    .object({
      component: z.literal('CivicUtilityHealthCard'),
      props: CivicUtilityHealthCardPropsSchema,
    })
    .strict(),
  z
    .object({
      component: z.literal('JointVentureVisaCard'),
      props: JointVentureVisaCardPropsSchema,
    })
    .strict(),
  z
    .object({
      component: z.literal('BriefingCard'),
      props: BriefingCardPropsSchema,
    })
    .strict(),
]);

export type BotWorldCardPayload = z.infer<typeof BotWorldCardPayloadSchema>;

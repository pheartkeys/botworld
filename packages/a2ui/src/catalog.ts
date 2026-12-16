/**
 * BotWorld `botworld-ops@2.0` A2UI Component Catalog & Security Guards.
 *
 * Wire composition principles and reserved `"Surface"` / `@`-prefixed component
 * metadata conventions follow the A2UI Protocol v1.0 Specification
 * (Copyright A2UI Project Authors, licensed under Apache License 2.0).
 */

import {
  DELIVERABLE_STAGES,
  DeliverableStageSchema,
  TelemetryWeatherSchema,
  UtilityGridKindSchema,
  UtilityGridStatusSchema,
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

export const HTML_COMMENT_PATTERN = /<!--[\s\S]*?(?:-->|$)/;

/**
 * Matches any HTML/XML opening or self-closing tag (`<tag>`, `<tag ...>`, `<tag/attr=...>`,
 * `<tag title='a<b'>`, `<tag/>`) where the tag name is followed by whitespace, `/`, or `>`,
 * while keeping math inequalities like `"CPA < $61"` and `"latency < 16ms"` valid.
 */
export const HTML_OPEN_OR_VOID_TAG_PATTERN =
  /<[a-zA-Z][a-zA-Z0-9:-]*(?:[\s/]+(?:"[^"]*"|'[^']*'|[^>])*)?\s*\/?>/;

/**
 * Matches malformed opening tags with leading whitespace after `<` (e.g. `< b>`, `< script>`,
 * `< img src=x>`) without matching prose comparisons like `"a < maxVal and b > minVal"`.
 */
export const HTML_SPACED_OPEN_TAG_PATTERN =
  /<\s+[a-zA-Z][a-zA-Z0-9:-]*(?:\s*\/?>|(?:[\s/]+[a-zA-Z0-9_:-]+)*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))+[\s/]*>)/;

/** Matches closing HTML/XML tags including spaced variants (`</b>`, `< /b>`, `</ b>`). */
export const HTML_CLOSING_TAG_PATTERN =
  /<\s*\/\s*[a-zA-Z][a-zA-Z0-9:-]*(?:[\s/]+(?:"[^"]*"|'[^']*'|[^>])*)?\s*>/;

/** Matches unclosed dangerous HTML tags at end-of-input (`<script`, `<svg/onload=1`). */
export const UNCLOSED_DANGEROUS_TAG_PATTERN =
  /<\s*\/?\s*(?:script|style|iframe|object|embed|svg|math|applet|template|noscript|details|dialog|img|video|audio|body|form|input|link|meta|base)\b(?:"[^"]*"|'[^']*'|[^>])*$/i;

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
 * or executable URI schemes. Preserves plain math inequalities such as `"CPA < $61"`.
 */
export function containsUnsafeMarkup(text: string): boolean {
  return (
    HTML_COMMENT_PATTERN.test(text) ||
    HTML_OPEN_OR_VOID_TAG_PATTERN.test(text) ||
    HTML_SPACED_OPEN_TAG_PATTERN.test(text) ||
    HTML_CLOSING_TAG_PATTERN.test(text) ||
    UNCLOSED_DANGEROUS_TAG_PATTERN.test(text) ||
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
    embassyName: z.string().min(1).max(140),
    hostWorkspaceId: z.string().min(1),
    partnerWorkspaceId: z.string().min(1),
    status: z.enum(['PROPOSED', 'ACTIVE', 'REVOKED']),
    sharedDeliverableCodes: z.array(z.string().regex(/^DLV-[A-Za-z0-9_-]+$/)).optional(),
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

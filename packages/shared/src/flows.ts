import { z } from 'zod';

/**
 * Symmetrical domains powered by the unified `FlowBlueprint` builder and runtime.
 */
export const FLOW_DOMAINS = [
  'OPERATIONAL_PROCESS',
  'SALES_FUNNEL',
  'HYBRID_VALUE_STREAM',
] as const;

export const FlowDomainSchema = z.enum(FLOW_DOMAINS);
export type FlowDomain = z.infer<typeof FlowDomainSchema>;

/**
 * Unified stage and Puck block node kinds across funnels and operational SOPs.
 */
export const FLOW_NODE_KINDS = [
  'LANDING_HERO',
  'OFFER_CHECKOUT',
  'UPSELL_STEP',
  'SOP_INTAKE_FORM',
  'BOT_EXECUTION_STEP',
  'DETERMINISTIC_QA_STEP',
  'SLA_TIMER_GATE',
  'DELIVERABLE_HANDOFF',
] as const;

export const FlowNodeKindSchema = z.enum(FLOW_NODE_KINDS);
export type FlowNodeKind = z.infer<typeof FlowNodeKindSchema>;

export const FLOW_BLUEPRINT_STATUSES = [
  'DRAFT',
  'ACTIVE',
  'PUBLISHED',
  'ARCHIVED',
] as const;

export const FlowBlueprintStatusSchema = z.enum(FLOW_BLUEPRINT_STATUSES);
export type FlowBlueprintStatus = z.infer<typeof FlowBlueprintStatusSchema>;

/**
 * Versioned visual/process DAG node requiring an explicit `@major.minor.patch` blockType.
 */
export const FlowNodeSchema = z.object({
  id: z.string().min(1),
  kind: FlowNodeKindSchema,
  blockType: z
    .string()
    .regex(
      /^[A-Za-z0-9_-]+@\d+\.\d+\.\d+$/,
      'blockType must include @semver suffix (e.g. HeroBlock@1.0.0)',
    ),
  label: z.string().min(1),
  props: z.record(z.string(), z.unknown()).default({}),
});

export type FlowNode = z.infer<typeof FlowNodeSchema>;

/**
 * Directed edge connecting two nodes inside a `FlowBlueprint` DAG.
 */
export const FlowEdgeSchema = z.object({
  fromNodeId: z.string().min(1),
  toNodeId: z.string().min(1),
  condition: z.string().min(1).optional(),
});

export type FlowEdge = z.infer<typeof FlowEdgeSchema>;

/**
 * Semver-versioned unified blueprint representing an Operational SOP, Sales Funnel, or Hybrid Value Stream.
 */
export const FlowBlueprintSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  domain: FlowDomainSchema,
  slug: z.string().min(1),
  title: z.string().min(1),
  semver: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/, 'semver must match <major>.<minor>.<patch>'),
  slaTargetMs: z.number().int().positive().optional(),
  nodes: z.array(FlowNodeSchema),
  edges: z.array(FlowEdgeSchema),
  status: FlowBlueprintStatusSchema,
  createdAtMs: z.number().nonnegative(),
  updatedAtMs: z.number().nonnegative().optional(),
});

export type FlowBlueprint = z.infer<typeof FlowBlueprintSchema>;

/**
 * Experiment variant overriding graph nodes/edges and holding traffic weight in basis points.
 */
export const FlowVariantSchema = z.object({
  id: z.string().min(1),
  blueprintId: z.string().min(1),
  name: z.string().min(1),
  nodesOverride: z.array(FlowNodeSchema),
  edgesOverride: z.array(FlowEdgeSchema),
  trafficWeightBps: z.number().int().min(0).max(10_000),
  createdAtMs: z.number().nonnegative(),
});

export type FlowVariant = z.infer<typeof FlowVariantSchema>;

/**
 * Measured execution trace for either a funnel visitor or an operational SOP run.
 */
export const FlowRunRecordSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  blueprintId: z.string().min(1),
  variantId: z.string().min(1),
  subjectKey: z.string().min(1),
  actorOccupantId: z.string().min(1),
  cycleTimeMs: z.number().int().nonnegative(),
  queueWaitMs: z.number().int().nonnegative(),
  reworkCount: z.number().int().nonnegative(),
  slaMet: z.boolean(),
  converted: z.boolean(),
  revenueCents: z.number().int().nonnegative(),
  deliverableCode: z
    .string()
    .regex(/^DLV-[A-Za-z0-9_-]+$/, 'Deliverable code must start with DLV-')
    .optional(),
  createdAtMs: z.number().nonnegative(),
});

export type FlowRunRecord = z.infer<typeof FlowRunRecordSchema>;

export const FunnelVariantMetricsSchema = z.object({
  cvr: z.number().min(0).max(1),
  aovCents: z.number().nonnegative(),
  conversions: z.number().int().nonnegative().optional(),
  totalRevenueCents: z.number().int().nonnegative().optional(),
});

export type FunnelVariantMetrics = z.infer<typeof FunnelVariantMetricsSchema>;

export const ProcessVariantMetricsSchema = z.object({
  meanCycleTimeMs: z.number().nonnegative(),
  meanQueueWaitMs: z.number().nonnegative(),
  reworkRate: z.number().min(0).max(1),
  slaHitRate: z.number().min(0).max(1),
});

export type ProcessVariantMetrics = z.infer<typeof ProcessVariantMetricsSchema>;

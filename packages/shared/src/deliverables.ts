import { z } from 'zod';

/**
 * Canonical ordered 8-stage Deliverable lifecycle.
 * Transitions advance strictly one stage at a time.
 */
export const DELIVERABLE_STAGES = [
  'BRIEFED',
  'IN_PRODUCTION',
  'ASSEMBLED',
  'DETERMINISTIC_QA_GATE',
  'POLICY_OR_HUMAN_REVIEW',
  'IN_TRANSIT_OR_LIVE',
  'FIELD_MEASURED',
  'ITERATED_OR_ARCHIVED',
] as const;

export const DeliverableStageSchema = z.enum(DELIVERABLE_STAGES);
export type DeliverableStage = z.infer<typeof DeliverableStageSchema>;

export const DeliverableRecordSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  code: z.string().regex(/^DLV-[A-Za-z0-9_-]+$/, 'Deliverable code must start with DLV-'),
  title: z.string().min(1),
  stage: DeliverableStageSchema,
  stageEnteredAtMs: z.number().nonnegative(),
  createdAtMs: z.number().nonnegative(),
});

export type DeliverableRecord = z.infer<typeof DeliverableRecordSchema>;

export const DeliverableCustodyEventSchema = z.object({
  id: z.string().min(1),
  deliverableId: z.string().min(1),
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
});

export type DeliverableCustodyEvent = z.infer<typeof DeliverableCustodyEventSchema>;

export const DeliverableBottleneckAlertSchema = z.object({
  deliverableCode: z.string().min(1),
  stage: DeliverableStageSchema,
  queueWaitMs: z.number().nonnegative(),
});

export type DeliverableBottleneckAlert = z.infer<typeof DeliverableBottleneckAlertSchema>;

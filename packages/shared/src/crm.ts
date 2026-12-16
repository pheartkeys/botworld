import { z } from 'zod';

/**
 * Six-stage closed-loop Kanban CRM opportunity lifecycle bridging sales checkouts to delivery.
 */
export const CRM_PIPELINE_STAGES = [
  'NEW_LEAD',
  'QUALIFIED',
  'CHECKOUT_STARTED',
  'WON',
  'FULFILLMENT_ACTIVE',
  'RETENTION_OR_LOST',
] as const;

export const CrmPipelineStageSchema = z.enum(CRM_PIPELINE_STAGES);
export type CrmPipelineStage = z.infer<typeof CrmPipelineStageSchema>;

/**
 * Tenant-isolated CRM contact record.
 */
export const CrmContactSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  email: z.string().min(1),
  displayName: z.string().min(1),
  createdAtMs: z.number().nonnegative(),
  updatedAtMs: z.number().nonnegative().optional(),
});

export type CrmContact = z.infer<typeof CrmContactSchema>;

/**
 * Optimistically locked CRM opportunity linked to blueprints, orders, and `DLV-*` capsules.
 */
export const CrmOpportunitySchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  contactId: z.string().min(1),
  title: z.string().min(1),
  stage: CrmPipelineStageSchema,
  valueCents: z.number().int().min(0),
  blueprintId: z.string().min(1).optional(),
  variantId: z.string().min(1).optional(),
  sourceOrderId: z.string().min(1).optional(),
  linkedDeliverableCode: z
    .string()
    .regex(/^DLV-[A-Za-z0-9_-]+$/, 'Deliverable code must start with DLV-')
    .optional(),
  version: z.number().int().min(1),
  createdAtMs: z.number().nonnegative().optional(),
  updatedAtMs: z.number().nonnegative(),
});

export type CrmOpportunity = z.infer<typeof CrmOpportunitySchema>;

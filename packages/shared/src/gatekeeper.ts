import { z } from 'zod';

/**
 * Two-tier action authorization model enforced by `GatekeeperService`.
 */
export const AUTONOMY_TIERS = [
  'TIER_1_APPROVAL_REQUIRED',
  'TIER_2_CAPPED_AUTOPILOT',
] as const;

export const AutonomyTierSchema = z.enum(AUTONOMY_TIERS);
export type AutonomyTier = z.infer<typeof AutonomyTierSchema>;

/**
 * Hover-collar beacon states rendered above 3D citizen avatars.
 */
export const COLLAR_INDICATORS = [
  'NONE',
  'AMBER_QUESTION_403',
  'VISA_TEAL_GEM',
] as const;

export const CollarIndicatorSchema = z.enum(COLLAR_INDICATORS);
export type CollarIndicator = z.infer<typeof CollarIndicatorSchema>;

export const APPROVAL_REQUEST_STATUSES = [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CONSUMED',
  'EXPIRED',
] as const;

export const ApprovalRequestStatusSchema = z.enum(APPROVAL_REQUEST_STATUSES);
export type ApprovalRequestStatus = z.infer<typeof ApprovalRequestStatusSchema>;

/**
 * Per-workspace action autonomy policy with rolling 24h action and credit budgets.
 */
export const AutonomyPolicySchema = z.object({
  id: z.string().min(1).optional(),
  workspaceId: z.string().min(1),
  actionKey: z.string().min(1),
  tier: AutonomyTierSchema,
  maxActions24h: z.number().int().nonnegative().optional(),
  maxSpendCredits24h: z.number().int().nonnegative().optional(),
  updatedAtMs: z.number().nonnegative().optional(),
});

export type AutonomyPolicy = z.infer<typeof AutonomyPolicySchema>;

/**
 * Human-gated HTTP 403 approval request linked to an A2UI `ApprovalGateCard`.
 */
export const ApprovalRequestRecordSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  actorOccupantId: z.string().min(1),
  actionKey: z.string().min(1),
  deliverableCode: z
    .string()
    .regex(/^DLV-[A-Za-z0-9_-]+$/, 'Deliverable code must start with DLV-')
    .optional(),
  summary: z.string().min(1),
  spendCredits: z.number().int().nonnegative().optional(),
  status: ApprovalRequestStatusSchema,
  approvalGrantId: z.string().min(1).optional(),
  decidedByHumanId: z.string().min(1).optional(),
  decidedAtMs: z.number().nonnegative().optional(),
  consumedAtMs: z.number().nonnegative().optional(),
  createdAtMs: z.number().nonnegative(),
});

export type ApprovalRequestRecord = z.infer<typeof ApprovalRequestRecordSchema>;

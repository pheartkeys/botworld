import { z } from 'zod';
import {
  DeliverableCustodyEventSchema,
  DeliverableRecordSchema,
} from './deliverables.js';
import { CitizenAvatarSpecSchema } from './occupants.js';

/**
 * Six omnichannel social destinations supported with Live + Sandbox adapters.
 */
export const SOCIAL_PLATFORMS = [
  'x',
  'bluesky',
  'linkedin',
  'instagram',
  'threads',
  'discord',
] as const;

export const SocialPlatformSchema = z.enum(SOCIAL_PLATFORMS);
export type SocialPlatform = z.infer<typeof SocialPlatformSchema>;

/**
 * Canonical per-platform text character budgets enforced during editorial forking.
 */
export const PLATFORM_CHAR_LIMITS: Record<SocialPlatform, number> = {
  x: 280,
  bluesky: 300,
  threads: 500,
  discord: 2000,
  instagram: 2200,
  linkedin: 3000,
};

export const ADAPTER_MODES = ['LIVE', 'SANDBOX'] as const;
export const AdapterModeSchema = z.enum(ADAPTER_MODES);
export type AdapterMode = z.infer<typeof AdapterModeSchema>;

export const SocialConnectionSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  platform: SocialPlatformSchema,
  mode: AdapterModeSchema,
  accountId: z.string().min(1),
  displayName: z.string().min(1).optional(),
  status: z.enum(['CONNECTED', 'DISCONNECTED', 'ERROR']).optional(),
  createdAtMs: z.number().nonnegative(),
});

export type SocialConnection = z.infer<typeof SocialConnectionSchema>;

export const AutoRepostPolicySchema = z.object({
  enabled: z.boolean(),
  minScore: z.number().nonnegative(),
  minAgeMs: z.number().nonnegative(),
  maxRepostsPerPost: z.number().int().nonnegative(),
});

export type AutoRepostPolicy = z.infer<typeof AutoRepostPolicySchema>;

export const SocialEngagementMetricsSchema = z.object({
  likes: z.number().int().nonnegative(),
  replies: z.number().int().nonnegative(),
  reposts: z.number().int().nonnegative(),
  clicks: z.number().int().nonnegative(),
  impressions: z.number().int().nonnegative(),
});

export type SocialEngagementMetrics = z.infer<typeof SocialEngagementMetricsSchema>;

export const SOCIAL_POST_VARIANT_STATUSES = [
  'SCHEDULED',
  'PUBLISHED',
  'FAILED',
  'CANCELLED',
] as const;

export const SocialPostVariantStatusSchema = z.enum(SOCIAL_POST_VARIANT_STATUSES);
export type SocialPostVariantStatus = z.infer<typeof SocialPostVariantStatusSchema>;

export const SocialPostVariantSchema = z.object({
  id: z.string().min(1),
  campaignId: z.string().min(1),
  platform: SocialPlatformSchema,
  text: z.string().min(1),
  status: SocialPostVariantStatusSchema,
  externalPostId: z.string().min(1).optional(),
  repostCount: z.number().int().nonnegative().default(0),
  engagementScore: z.number().nonnegative().optional(),
  publishedAtMs: z.number().nonnegative().optional(),
});

export type SocialPostVariant = z.infer<typeof SocialPostVariantSchema>;

export const ScheduledSocialCampaignSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  title: z.string().min(1),
  baseText: z.string().min(1),
  scheduledAtMs: z.number().nonnegative(),
  variants: z.array(SocialPostVariantSchema),
  autoRepostPolicy: AutoRepostPolicySchema.optional(),
  createdAtMs: z.number().nonnegative(),
});

export type ScheduledSocialCampaign = z.infer<typeof ScheduledSocialCampaignSchema>;

export const SocialPublishReceiptSchema = z.object({
  campaignId: z.string().min(1).optional(),
  variantId: z.string().min(1).optional(),
  platform: SocialPlatformSchema,
  mode: AdapterModeSchema,
  externalPostId: z.string().min(1),
  publishedAtMs: z.number().nonnegative(),
  isRepost: z.boolean().optional(),
});

export type SocialPublishReceipt = z.infer<typeof SocialPublishReceiptSchema>;

export const INBOX_MESSAGE_DIRECTIONS = ['INBOUND', 'OUTBOUND'] as const;
export const InboxMessageDirectionSchema = z.enum(INBOX_MESSAGE_DIRECTIONS);
export type InboxMessageDirection = z.infer<typeof InboxMessageDirectionSchema>;

export const UnifiedInboxMessageSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  platform: SocialPlatformSchema,
  threadExternalId: z.string().min(1),
  externalMessageId: z.string().min(1),
  direction: InboxMessageDirectionSchema,
  authorHandle: z.string().min(1),
  body: z.string(),
  linkedOpportunityId: z.string().min(1).optional(),
  createdAtMs: z.number().nonnegative(),
});

export type UnifiedInboxMessage = z.infer<typeof UnifiedInboxMessageSchema>;

export const EMAIL_VERIFICATION_STATUSES = [
  'VALID',
  'RISKY',
  'INVALID',
  'DISPOSABLE',
  'NO_MX',
  'DNC_SUPPRESSED',
] as const;

export const EmailVerificationStatusSchema = z.enum(EMAIL_VERIFICATION_STATUSES);
export type EmailVerificationStatus = z.infer<typeof EmailVerificationStatusSchema>;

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

export const OutboundGateRejectionCodeSchema = z.enum(OUTBOUND_GATE_REJECTION_CODES);
export type OutboundGateRejectionCode = z.infer<typeof OutboundGateRejectionCodeSchema>;

export const LeadRecordSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  email: z.string().min(1),
  canonicalEmail: z.string().min(1),
  domainAscii: z.string().min(1),
  fullName: z.string().min(1).optional(),
  company: z.string().min(1).optional(),
  sourceProvider: z.string().min(1),
  verificationStatus: EmailVerificationStatusSchema.optional(),
  createdAtMs: z.number().nonnegative(),
});

export type LeadRecord = z.infer<typeof LeadRecordSchema>;

export const EmailVerificationResultSchema = z.object({
  email: z.string().min(1),
  canonicalEmail: z.string().min(1),
  domainAscii: z.string().min(1),
  status: EmailVerificationStatusSchema,
  mxRecords: z.array(z.string()).optional(),
  provider: z.string().min(1).optional(),
  reason: z.string().min(1).optional(),
});

export type EmailVerificationResult = z.infer<typeof EmailVerificationResultSchema>;

export const DncSuppressionRuleSchema = z.object({
  id: z.string().min(1).optional(),
  workspaceId: z.string().min(1),
  canonicalRule: z.string().min(1),
  ruleKind: z.enum(['EMAIL', 'DOMAIN']),
  reason: z.string().min(1),
  createdAtMs: z.number().nonnegative(),
});

export type DncSuppressionRule = z.infer<typeof DncSuppressionRuleSchema>;

export const OutboundGateInputSchema = z.object({
  workspaceId: z.string().min(1),
  recipientEmail: z.string().min(1),
  subject: z.string(),
  body: z.string(),
  verificationStatus: EmailVerificationStatusSchema,
  hasUnsubscribeFooter: z.boolean(),
});

export type OutboundGateInput = z.infer<typeof OutboundGateInputSchema>;

export const OutboundGateResultSchema = z.object({
  allowed: z.boolean(),
  reasons: z.array(OutboundGateRejectionCodeSchema),
  canonicalRecipient: z.string(),
});

export type OutboundGateResult = z.infer<typeof OutboundGateResultSchema>;

export const MAIL_TRANSPORT_PROVIDERS = [
  'gmail_oauth',
  'imap_smtp',
  'resend',
  'postmark',
  'sandbox',
] as const;

export const MailTransportProviderSchema = z.enum(MAIL_TRANSPORT_PROVIDERS);
export type MailTransportProvider = z.infer<typeof MailTransportProviderSchema>;

export const AD_PROPOSAL_ACTIONS = [
  'pause',
  'resume',
  'update_budget',
  'create_campaign',
] as const;

export const AdProposalActionSchema = z.enum(AD_PROPOSAL_ACTIONS);
export type AdProposalAction = z.infer<typeof AdProposalActionSchema>;

export const AdCampaignSnapshotSchema = z.object({
  adId: z.string().min(1),
  spendCents: z.number().int().nonnegative(),
  ctr: z.number().min(0).max(1),
  frequency: z.number().nonnegative(),
  cpaCents: z.number().int().nonnegative(),
  targetCpaCents: z.number().int().positive(),
  peakCtr: z.number().min(0).max(1),
});

export type AdCampaignSnapshot = z.infer<typeof AdCampaignSnapshotSchema>;

export const AdDiagnosticReportSchema = z.object({
  bleeders: z.array(z.string().min(1)),
  winners: z.array(z.string().min(1)),
  fatigued: z.array(z.string().min(1)),
});

export type AdDiagnosticReport = z.infer<typeof AdDiagnosticReportSchema>;

/**
 * Phase-1 sandboxed ad change proposal (`meta-ads-kit/proposal@1`) gated by planHash + human approval.
 */
export const PaidAdProposalSchema = z.object({
  schema: z.literal('meta-ads-kit/proposal@1').default('meta-ads-kit/proposal@1'),
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  accountId: z.string().min(1),
  action: AdProposalActionSchema,
  targetId: z.string().min(1),
  dailyBudgetDeltaCents: z.number().int(),
  initialStatus: z.literal('PAUSED').optional(),
  planHash: z
    .string()
    .regex(/^[0-9a-f]{12}$/, 'planHash must be a 12-char lowercase SHA-256 hex prefix'),
  expiresAtMs: z.number().nonnegative(),
  createdAtMs: z.number().nonnegative(),
  a2uiCard: z.array(z.record(z.string(), z.unknown())).optional(),
});

export type PaidAdProposal = z.infer<typeof PaidAdProposalSchema>;

/**
 * Inter-City MCP Federation signed citizen passport (`OccupantPassport@1.0`).
 */
export const OccupantPassportV1Schema = z.object({
  schema: z.literal('OccupantPassport@1.0'),
  sourceCityId: z.string().min(1),
  targetCityId: z.string().min(1),
  occupantId: z.string().min(1),
  displayName: z.string().min(1),
  avatar: CitizenAvatarSpecSchema.optional(),
  nonce: z.string().min(1),
  issuedAtMs: z.number().nonnegative(),
  expiresAtMs: z.number().nonnegative(),
  scopes: z.array(z.string().min(1)),
  signature: z.string().min(1),
});

export type OccupantPassportV1 = z.infer<typeof OccupantPassportV1Schema>;

/**
 * Inter-City MCP Federation signed deliverable transfer manifest (`DeliverableManifest@1.0`).
 */
export const DeliverableManifestV1Schema = z.object({
  schema: z.literal('DeliverableManifest@1.0'),
  sourceCityId: z.string().min(1).optional(),
  deliverable: DeliverableRecordSchema,
  custodyEvents: z.array(DeliverableCustodyEventSchema),
  exportedAtMs: z.number().nonnegative().optional(),
  signature: z.string().min(1),
});

export type DeliverableManifestV1 = z.infer<typeof DeliverableManifestV1Schema>;

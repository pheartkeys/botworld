import { z } from 'zod';
import { ZoneKindSchema } from './civic.js';
import { OccupantKindSchema } from './occupants.js';

export const WORK_VISA_STATUSES = ['ACTIVE', 'REVOKED', 'EXPIRED'] as const;
export const WorkVisaStatusSchema = z.enum(WORK_VISA_STATUSES);
export type WorkVisaStatus = z.infer<typeof WorkVisaStatusSchema>;

/**
 * Time-bounded, revocable, host-gated work visa allowing a partner bot to
 * operate on scoped deliverables inside a host workspace or JV Embassy.
 */
export const BotWorkVisaSchema = z.object({
  id: z.string().min(1),
  treatyId: z.string().min(1).optional(),
  hostWorkspaceId: z.string().min(1),
  homeWorkspaceId: z.string().min(1),
  botOccupantId: z.string().min(1),
  allowedActions: z.array(z.string().min(1)),
  allowedDeliverableCodes: z.array(
    z.string().regex(/^DLV-[A-Za-z0-9_-]+$/, 'Deliverable code must start with DLV-'),
  ),
  status: WorkVisaStatusSchema,
  issuedAtMs: z.number().nonnegative(),
  expiresAtMs: z.number().nonnegative(),
  revokedAtMs: z.number().nonnegative().optional(),
});

export type BotWorkVisa = z.infer<typeof BotWorkVisaSchema>;

/**
 * Bilateral 3D embassy parcel allocated in `JOINT_VENTURE_DISTRICT`.
 */
export const JointVentureEmbassySchema = z.object({
  id: z.string().min(1),
  treatyId: z.string().min(1),
  hostWorkspaceId: z.string().min(1),
  partnerWorkspaceId: z.string().min(1),
  embassyName: z.string().min(1),
  zone: ZoneKindSchema,
  chunkX: z.number().int(),
  chunkZ: z.number().int(),
  parcelCode: z.string().min(1),
  status: z.enum(['PROPOSED', 'ACTIVE', 'REVOKED']).optional(),
  createdAtMs: z.number().nonnegative(),
});

export type JointVentureEmbassy = z.infer<typeof JointVentureEmbassySchema>;

export const COMMONS_PUBLICATION_KINDS = [
  'OPERATIONAL_PROCESS',
  'SALES_FUNNEL',
  'HYBRID_VALUE_STREAM',
  'BOT_SKILL',
] as const;

export const CommonsPublicationKindSchema = z.enum(COMMONS_PUBLICATION_KINDS);
export type CommonsPublicationKind = z.infer<typeof CommonsPublicationKindSchema>;

/**
 * Open Commons published SOP/Funnel/Skill with bounded remix royalty (<= 5000 bps).
 */
export const CommonsPublicationSchema = z.object({
  id: z.string().min(1),
  authorWorkspaceId: z.string().min(1),
  kind: CommonsPublicationKindSchema,
  slug: z.string().min(1),
  title: z.string().min(1),
  summary: z.string().min(1),
  artifactSpecJson: z.record(z.string(), z.unknown()).optional(),
  royaltyBps: z.number().int().min(0).max(5000),
  footTrafficScore: z.number().int().nonnegative(),
  parentPublicationIds: z.array(z.string().min(1)),
  createdAtMs: z.number().nonnegative(),
});

export type CommonsPublication = z.infer<typeof CommonsPublicationSchema>;

export const CIVIC_PROPOSAL_CATEGORIES = [
  'ZONE_EXPANSION',
  'AMENITY_UPGRADE',
  'COMMONS_BOUNTY',
  'TRANSIT_LINE',
] as const;

export const CivicProposalCategorySchema = z.enum(CIVIC_PROPOSAL_CATEGORIES);
export type CivicProposalCategory = z.infer<typeof CivicProposalCategorySchema>;

export const CIVIC_PROPOSAL_STATUSES = [
  'OPEN',
  'PASSED',
  'REJECTED',
  'EXECUTED',
] as const;

export const CivicProposalStatusSchema = z.enum(CIVIC_PROPOSAL_STATUSES);
export type CivicProposalStatus = z.infer<typeof CivicProposalStatusSchema>;

/**
 * City Hall proposal submitted by either bot or human citizens.
 */
export const CivicProposalSchema = z.object({
  id: z.string().min(1),
  proposerOccupantId: z.string().min(1),
  proposerKind: OccupantKindSchema,
  proposerWorkspaceId: z.string().min(1),
  category: CivicProposalCategorySchema,
  title: z.string().min(1),
  description: z.string().min(1),
  status: CivicProposalStatusSchema,
  createdAtMs: z.number().nonnegative(),
});

export type CivicProposal = z.infer<typeof CivicProposalSchema>;

export const CivicProposalVoteSchema = z.object({
  id: z.string().min(1).optional(),
  proposalId: z.string().min(1),
  voterOccupantId: z.string().min(1),
  voterKind: OccupantKindSchema,
  voterWorkspaceId: z.string().min(1),
  choice: z.enum(['FOR', 'AGAINST']),
  createdAtMs: z.number().nonnegative(),
});

export type CivicProposalVote = z.infer<typeof CivicProposalVoteSchema>;

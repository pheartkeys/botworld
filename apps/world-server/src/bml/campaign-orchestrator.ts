import {
  buildDeliverablePassportSurface,
  type A2uiEnvelope,
} from '@botworld/a2ui';
import {
  DeliverablesRepo,
  SocialOutboundRepo,
  TreatiesRepo,
  withTenantContext,
  type BmlCampaignRunRecord,
  type CollaborationTreatyRecord,
  type DbClient,
  type DbPool,
} from '@botworld/db';
import { scanPublicWriteForSecretsOrPii } from '@botworld/mcp-crosswalk';
import type {
  BrandDnaProfile,
  DeliverableRecord,
  FlowDomain,
  ResearchChannel,
  SocialEngagementMetrics,
  SocialPlatform,
  SocialPublishReceipt,
} from '@botworld/shared';
import { ByokStripeCheckoutService } from '../checkout/byok-stripe-checkout-service.js';
import type { UtilityGridService } from '../civic/utility-grid.js';
import type { DeliverableLifecycleService } from '../deliverables/lifecycle-service.js';
import {
  GatekeeperService,
  type AuthorizeOrThrowInput,
} from '../gatekeeper/gatekeeper-service.js';
import {
  TreatyAuthorizationService,
  VisaAuthorizationError,
  type AssertVisaScopeInput,
  type IssueVisitingBotWorkVisaInput,
} from '../intercompany/treaty-authorization-service.js';
import {
  SettlementLedgerService,
  type ReleaseEscrowInput,
  type RoyaltySplitInput,
} from '../ledger/settlement-ledger-service.js';
import type {
  MailProvider,
  MailSendReceipt,
  MailTransportRegistry,
} from '../outbound/mail-transport.js';
import type {
  OutboundGateRejectionCode,
  OutboundGateValidator,
} from '../outbound/outbound-gate.js';
import type { EmailVerificationService } from '../outbound/verification-service.js';
import type { SocialCalendarService } from '../social/calendar-service.js';
import { assertPlatformCharLimit } from '../social/connector-base.js';

const DEFAULT_UTILITY_QUOTA_CAP = 10_000;
const DEFAULT_SOCIAL_PLATFORMS: readonly SocialPlatform[] = [
  'x',
  'bluesky',
  'linkedin',
];
const DEFAULT_JV_VISA_ACTIONS = [
  'embassy.bml_campaign',
  'deliverables.advance',
  'social.publish',
  'outbound.send',
] as const;
const DEFAULT_JV_VISA_DURATION_MS = 3_600_000;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class BmlValidationError extends Error {
  override readonly name = 'BmlValidationError';
  readonly statusCode: number;
  readonly code: 'INVALID_ESCROW_HOLD_ID' | 'INVALID_BML_INPUT';

  constructor(
    code: 'INVALID_ESCROW_HOLD_ID' | 'INVALID_BML_INPUT',
    message: string,
    statusCode = 400,
  ) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class BmlQaGateError extends Error {
  override readonly name = 'BmlQaGateError';
  readonly statusCode: number;
  readonly code: 'SECRET_OR_PII_DETECTED' | 'OUTBOUND_GATE_REJECTED';
  readonly reasons: string[];

  constructor(
    code: 'SECRET_OR_PII_DETECTED' | 'OUTBOUND_GATE_REJECTED',
    message: string,
    reasons: readonly string[],
    statusCode = 422,
  ) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
    this.reasons = [...reasons];
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface BmlResearchItem {
  title: string;
  summary: string;
  url?: string;
}

export interface BmlIntelMediaPort {
  harvestResearch(input: {
    workspace_id: string;
    channel: ResearchChannel;
    query?: string;
    target_url?: string;
    limit?: number;
  }): Promise<{
    channel: string;
    items: BmlResearchItem[];
  }>;
  extractBrandDna(input: { workspace_id: string; url: string }): Promise<{
    url?: string;
    workspace_id?: string;
    brand_name: string;
    primary_colors: string[];
    secondary_colors?: string[];
    fonts: string[];
    tone_of_voice: string;
    key_messages?: string[];
    logo_url?: string;
    screenshot_url?: string;
  }>;
  renderCreative(input: {
    workspace_id: string;
    mode?: 'BRAND_CAMPAIGN' | 'PHOTO_STUDIO' | 'BRAND_CREATIVE';
    format_id:
      | 'instagram_feed'
      | 'instagram_story'
      | 'linkedin_post'
      | 'facebook_ad'
      | 'x_post'
      | 'web_banner'
      | 'email_header'
      | 'youtube_thumbnail';
    brand_dna: BrandDnaProfile;
    headline: string;
    cta?: string;
  }): Promise<{
    image_url: string;
    width: number;
    height: number;
  }>;
  clipAndScoreVideo(input: {
    workspace_id: string;
    source_video_url: string;
    start_sec?: number;
    end_sec?: number;
    caption_style?: string;
  }): Promise<{
    clip_video_url: string;
    overall_score: number;
  }>;
}

export interface EnsureBlueprintActiveInput {
  workspaceId: string;
  blueprintId: string;
  nowMs: number;
}

export interface BmlFlowBlueprintPort {
  ensureBlueprintActive:
    | ((
        input: EnsureBlueprintActiveInput,
      ) => Promise<{ blueprintId: string; domain: FlowDomain | string }>)
    | ((
        tx: DbClient,
        input: EnsureBlueprintActiveInput,
      ) => Promise<{ blueprintId: string; domain: FlowDomain | string }>);
}

export interface BmlExperimentOutcomeInput {
  workspaceId: string;
  blueprintId: string;
  deliverableCode: string;
  subjectKey: string;
  actorOccupantId: string;
  converted: boolean;
  revenueCents: number;
  socialEngagementScore: number;
  nowMs: number;
}

export interface BmlDeclareWinnerInput {
  workspaceId: string;
  blueprintId: string;
  deliverableCode: string;
  nowMs: number;
}

export interface BmlDeclareWinnerResponse {
  winningVariantId?: string;
  metricLiftPct?: number;
}

export interface BmlResolvedExperimentWinner {
  winningVariantId: string;
  metricLiftPct: number;
}

export interface BmlExperimentResolverPort {
  recordOutcome?:
    | ((input: BmlExperimentOutcomeInput) => Promise<unknown>)
    | ((tx: DbClient, input: BmlExperimentOutcomeInput) => Promise<unknown>);
  declareWinner?:
    | ((input: BmlDeclareWinnerInput) => Promise<BmlDeclareWinnerResponse>)
    | ((
        tx: DbClient,
        input: BmlDeclareWinnerInput,
      ) => Promise<BmlDeclareWinnerResponse>);
  evaluateExperiment?: (
    tx: DbClient,
    input: { blueprintId: string; minSampleSizePerVariant?: number },
  ) => Promise<{
    winningVariantId?: string;
    confidence01?: number;
  }>;
}

export interface BmlMeasuredConversionInput {
  workspaceId: string;
  blueprintId: string;
  orderId?: string;
  customerEmail?: string;
  revenueCents?: number;
  nowMs: number;
}

export interface BmlCheckoutPort {
  recordMeasuredConversion:
    | ((
        input: BmlMeasuredConversionInput,
      ) => Promise<{ revenueCents: number; orderId?: string }>)
    | ((
        tx: DbClient,
        input: BmlMeasuredConversionInput,
      ) => Promise<{ revenueCents: number; orderId?: string }>);
}

export interface BmlGatekeeperPort {
  authorizeOrThrow:
    | ((input: AuthorizeOrThrowInput) => Promise<unknown>)
    | ((tx: DbClient, input: AuthorizeOrThrowInput) => Promise<unknown>);
}

export interface BmlTreatyAuthorizationPort {
  assertVisaScopeOrThrow:
    | ((input: AssertVisaScopeInput) => Promise<unknown>)
    | ((tx: DbClient, input: AssertVisaScopeInput) => Promise<unknown>);
  issueVisitingBotWorkVisa?: (
    tx: DbClient,
    input: IssueVisitingBotWorkVisaInput,
  ) => Promise<{ id: string }>;
}

export interface BmlLedgerSettlementInput extends ReleaseEscrowInput {
  treatyId?: string;
  hostWorkspaceId?: string;
  partnerWorkspaceId?: string;
  deliverableCode?: string;
  measuredRevenueCents?: number;
}

export interface BmlLedgerSettlementResult {
  ledgerTxId: string;
  settledCredits: number;
}

export interface BmlSettlementLedgerPort {
  settleRoyaltyAndEscrow:
    | ((input: BmlLedgerSettlementInput) => Promise<BmlLedgerSettlementResult>)
    | ((
        tx: DbClient,
        input: ReleaseEscrowInput,
      ) => Promise<BmlLedgerSettlementResult>);
}

export interface BmlCampaignOrchestratorDeps {
  intelClient: BmlIntelMediaPort;
  flowService: BmlFlowBlueprintPort;
  experimentResolver: BmlExperimentResolverPort;
  checkoutService: BmlCheckoutPort;
  socialCalendar: SocialCalendarService;
  verifier: EmailVerificationService;
  outboundGate: OutboundGateValidator;
  mailRegistry: MailTransportRegistry;
  lifecycle: DeliverableLifecycleService;
  utilityGrid: UtilityGridService;
  gatekeeper: BmlGatekeeperPort;
  treatyService?: BmlTreatyAuthorizationPort;
  ledgerService?: BmlSettlementLedgerPort;
}

export interface IntraBmlCampaignInput {
  workspaceId: string;
  actorOccupantId: string;
  deliverableCode: string;
  nextDeliverableCode: string;
  blueprintId: string;
  brandUrl: string;
  recipientEmail: string;
  approvalGrantId?: string;
  socialApprovalGrantId?: string;
  subjectKey?: string;
  nowMs: number;
  researchChannel?: ResearchChannel;
  researchQuery?: string;
  sourceVideoUrl?: string;
  platforms?: SocialPlatform[];
  socialBaseText?: string;
  outboundSubject?: string;
  outboundBody?: string;
  mailProvider?: MailProvider;
  senderEmail?: string;
  orderId?: string;
  measuredRevenueCents?: number;
  observedSocialMetrics?: SocialEngagementMetrics;
}

export interface BmlCampaignRunResult {
  runRecord: BmlCampaignRunRecord;
  v1Deliverable: DeliverableRecord;
  v2Deliverable: DeliverableRecord;
  winningVariantId: string;
  metricLiftPct: number;
  measuredRevenueCents: number;
  socialReceipts: SocialPublishReceipt[];
  mailReceipt: MailSendReceipt;
  a2uiSummary: A2uiEnvelope[];
}

export interface InterCompanyBmlInput {
  hostWorkspaceId: string;
  partnerWorkspaceId: string;
  visitingBotId: string;
  deliverableCode: string;
  nextDeliverableCode: string;
  blueprintId: string;
  brandUrl: string;
  recipientEmail: string;
  approvalGrantId?: string;
  socialApprovalGrantId?: string;
  subjectKey?: string;
  nowMs: number;
  embassyName?: string;
  visaId?: string;
  visaAllowedActions?: string[];
  requestedActionScope?: string;
  escrowHoldId?: string;
  royaltySplits?: RoyaltySplitInput[];
  researchChannel?: ResearchChannel;
  researchQuery?: string;
  sourceVideoUrl?: string;
  platforms?: SocialPlatform[];
  socialBaseText?: string;
  outboundSubject?: string;
  outboundBody?: string;
  mailProvider?: MailProvider;
  senderEmail?: string;
  orderId?: string;
  measuredRevenueCents?: number;
  observedSocialMetrics?: SocialEngagementMetrics;
}

export interface InterCompanyBmlRunResult extends BmlCampaignRunResult {
  treaty: CollaborationTreatyRecord;
  visaId?: string;
  ledgerTxId: string;
  settledCredits: number;
}

interface InternalLoopHooks {
  custodyWorkspaceId?: string;
  partnerWorkspaceId?: string;
  treatyId?: string;
  onV1Spawned?: (tx: DbClient, v1: DeliverableRecord) => Promise<void>;
  onFieldMeasured?: (
    tx: DbClient,
    params: {
      deliverable: DeliverableRecord;
      measuredRevenueCents: number;
      nowMs: number;
    },
  ) => Promise<{ ledgerTxId: string; settledCredits: number }>;
  onV2Spawned?: (tx: DbClient, v2: DeliverableRecord) => Promise<void>;
}

function requireNonEmpty(value: string, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new BmlValidationError(
      'INVALID_BML_INPUT',
      `BmlCampaignOrchestrator: ${fieldName} must be non-empty`,
    );
  }
  return value.trim();
}

function truncateClean(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) {
    return clean;
  }
  return clean.slice(0, maxLen - 1).trimEnd() + '…';
}

function isTwoArgDbGatekeeper(gatekeeper: BmlGatekeeperPort): boolean {
  return (
    gatekeeper instanceof GatekeeperService ||
    gatekeeper.authorizeOrThrow.length >= 2
  );
}

function isTwoArgTreatyService(
  treatyService: BmlTreatyAuthorizationPort,
): boolean {
  return (
    treatyService instanceof TreatyAuthorizationService ||
    treatyService.assertVisaScopeOrThrow.length >= 2
  );
}

function isTwoArgLedgerService(
  ledgerService: BmlSettlementLedgerPort,
): boolean {
  return (
    ledgerService instanceof SettlementLedgerService ||
    ledgerService.settleRoyaltyAndEscrow.length >= 2
  );
}

function isTwoArgCheckoutService(checkoutService: BmlCheckoutPort): boolean {
  return (
    checkoutService instanceof ByokStripeCheckoutService ||
    checkoutService.recordMeasuredConversion.length >= 2
  );
}

function extractAuthorizedGrantId(outcome: unknown): string | undefined {
  if (
    outcome &&
    typeof outcome === 'object' &&
    'grantId' in outcome &&
    typeof (outcome as { grantId: unknown }).grantId === 'string'
  ) {
    const trimmed = (outcome as { grantId: string }).grantId.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return undefined;
}

function buildRequiredVisaChecks(
  primaryScope: string,
  deliverableCode: string,
  nextDeliverableCode: string,
): Array<{ scope: string; deliverableCode: string }> {
  const raw: Array<{ scope: string; deliverableCode: string }> = [
    { scope: primaryScope, deliverableCode },
    { scope: 'deliverables.advance', deliverableCode },
    { scope: 'deliverables.advance', deliverableCode: nextDeliverableCode },
    { scope: 'social.publish', deliverableCode },
    { scope: 'outbound.send', deliverableCode },
  ];
  const seen = new Set<string>();
  const deduped: Array<{ scope: string; deliverableCode: string }> = [];
  for (const item of raw) {
    const key = `${item.scope}::${item.deliverableCode}`;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(item);
    }
  }
  return deduped;
}

/**
 * Orchestrates deterministic 8-stage closed-loop Build-Measure-Learn (BML) campaigns
 * across Plans 1–5 for both single-company workspaces and bilateral inter-company
 * Joint Venture treaties under PostgreSQL `FORCE ROW LEVEL SECURITY`.
 */
export class BmlCampaignOrchestrator {
  constructor(private readonly deps: BmlCampaignOrchestratorDeps) {}

  async runIntraCompanyBmlLoop(
    tx: DbClient,
    input: IntraBmlCampaignInput,
  ): Promise<BmlCampaignRunResult> {
    const executed = await this.executeClosedLoop(tx, input);
    return executed.baseResult;
  }

  async runInterCompanyJvBmlLoop(
    pool: DbPool,
    input: InterCompanyBmlInput,
  ): Promise<InterCompanyBmlRunResult> {
    const hostWorkspaceId = requireNonEmpty(
      input.hostWorkspaceId,
      'hostWorkspaceId',
    );
    const partnerWorkspaceId = requireNonEmpty(
      input.partnerWorkspaceId,
      'partnerWorkspaceId',
    );
    const visitingBotId = requireNonEmpty(input.visitingBotId, 'visitingBotId');
    const deliverableCode = requireNonEmpty(
      input.deliverableCode,
      'deliverableCode',
    );
    const nextDeliverableCode = requireNonEmpty(
      input.nextDeliverableCode,
      'nextDeliverableCode',
    );

    if (hostWorkspaceId === partnerWorkspaceId) {
      throw new BmlValidationError(
        'INVALID_BML_INPUT',
        'Inter-company Joint Venture BML loop requires distinct hostWorkspaceId and partnerWorkspaceId',
      );
    }
    if (deliverableCode === nextDeliverableCode) {
      throw new BmlValidationError(
        'INVALID_BML_INPUT',
        `deliverableCode and nextDeliverableCode must be distinct (received "${deliverableCode}")`,
      );
    }
    if (!this.deps.treatyService) {
      throw new Error(
        'BmlCampaignOrchestrator.runInterCompanyJvBmlLoop requires treatyService',
      );
    }
    if (!this.deps.ledgerService) {
      throw new Error(
        'BmlCampaignOrchestrator.runInterCompanyJvBmlLoop requires ledgerService',
      );
    }

    const treatyService = this.deps.treatyService;
    const ledgerService = this.deps.ledgerService;
    const twoArgTreaty = isTwoArgTreatyService(treatyService);
    const twoArgLedger = isTwoArgLedgerService(ledgerService);
    const primaryScope = input.requestedActionScope ?? 'embassy.bml_campaign';
    const presuppliedVisaId = input.visaId?.trim() || undefined;
    const effectiveAllowedActions = input.visaAllowedActions ?? [
      ...DEFAULT_JV_VISA_ACTIONS,
    ];
    const requiredVisaChecks = buildRequiredVisaChecks(
      primaryScope,
      deliverableCode,
      nextDeliverableCode,
    );

    // Pre-flight validation 1: require valid UUID escrowHoldId for real 2-arg SettlementLedgerService
    const trimmedEscrowHoldId = input.escrowHoldId?.trim() || '';
    if (twoArgLedger && !UUID_RE.test(trimmedEscrowHoldId)) {
      throw new BmlValidationError(
        'INVALID_ESCROW_HOLD_ID',
        'Inter-company JV BML settlement with live SettlementLedgerService requires a valid UUID escrowHoldId',
        400,
      );
    }

    // Pre-flight validation 2: check visa scopes BEFORE committing any collaboration_treaties rows
    if (!twoArgTreaty) {
      const enforceSubActionsOnMock =
        presuppliedVisaId !== undefined || input.visaAllowedActions !== undefined;
      const checksToRun = enforceSubActionsOnMock
        ? requiredVisaChecks
        : [{ scope: primaryScope, deliverableCode }];

      for (const check of checksToRun) {
        await this.invokeAssertVisaScope(treatyService, undefined, {
          visaId: presuppliedVisaId ?? `visa-jv-${deliverableCode}`,
          botOccupantId: visitingBotId,
          hostWorkspaceId,
          scope: check.scope,
          deliverableCode: check.deliverableCode,
          nowMs: input.nowMs,
        });
      }
    } else if (presuppliedVisaId) {
      await withTenantContext(
        pool,
        { workspaceId: hostWorkspaceId, occupantId: visitingBotId },
        async (preTx) => {
          for (const check of requiredVisaChecks) {
            await this.invokeAssertVisaScope(treatyService, preTx, {
              visaId: presuppliedVisaId,
              botOccupantId: visitingBotId,
              hostWorkspaceId,
              scope: check.scope,
              deliverableCode: check.deliverableCode,
              nowMs: input.nowMs,
            });
          }
        },
      );
    } else {
      for (const check of requiredVisaChecks) {
        if (!effectiveAllowedActions.includes(check.scope)) {
          throw new VisaAuthorizationError(
            `Action "${check.scope}" is outside Work Visa allowedActions`,
            'VISA_SCOPE_DENIED',
            403,
          );
        }
      }
    }

    // 1. Bilateral two-party treaty handshake under FORCE RLS:
    //    Host wsA proposes ('PROPOSED') -> Partner wsB accepts ('ACTIVE')
    const embassyName =
      input.embassyName?.trim() || `JV BML Embassy (${deliverableCode})`;

    const proposedTreaty = await withTenantContext(
      pool,
      { workspaceId: hostWorkspaceId },
      (hostTx) =>
        TreatiesRepo.createJointVentureTreaty(hostTx, {
          hostWorkspaceId,
          partnerWorkspaceId,
          embassyName,
          status: 'PROPOSED',
          createdAtMs: input.nowMs,
        }),
    );

    const activeTreaty = await withTenantContext(
      pool,
      { workspaceId: partnerWorkspaceId, occupantId: visitingBotId },
      (partnerTx) =>
        TreatiesRepo.acceptJointVentureTreaty(partnerTx, proposedTreaty.id),
    );

    // 2. Execute host-scoped 8-stage BML loop; if any downstream gate/step aborts,
    //    revoke the newly created treaty so no orphaned ACTIVE treaty remains.
    try {
      return await withTenantContext(
        pool,
        { workspaceId: hostWorkspaceId, occupantId: visitingBotId },
        async (tx) => {
          let resolvedVisaId = presuppliedVisaId;

          if (twoArgTreaty) {
            if (!resolvedVisaId && treatyService.issueVisitingBotWorkVisa) {
              const issuedVisa = await treatyService.issueVisitingBotWorkVisa(
                tx,
                {
                  treatyId: activeTreaty.id,
                  hostWorkspaceId,
                  homeWorkspaceId: partnerWorkspaceId,
                  botOccupantId: visitingBotId,
                  allowedActions: [...effectiveAllowedActions],
                  allowedDeliverableCodes: [
                    deliverableCode,
                    nextDeliverableCode,
                  ],
                  durationMs: DEFAULT_JV_VISA_DURATION_MS,
                  nowMs: input.nowMs,
                },
              );
              resolvedVisaId = issuedVisa.id;
            }

            const targetVisaId =
              resolvedVisaId ?? `visa-jv-${activeTreaty.id}`;
            for (const check of requiredVisaChecks) {
              await this.invokeAssertVisaScope(treatyService, tx, {
                visaId: targetVisaId,
                botOccupantId: visitingBotId,
                hostWorkspaceId,
                scope: check.scope,
                deliverableCode: check.deliverableCode,
                nowMs: input.nowMs,
              });
            }
          }

          const executed = await this.executeClosedLoop(
            tx,
            {
              workspaceId: hostWorkspaceId,
              actorOccupantId: visitingBotId,
              deliverableCode,
              nextDeliverableCode,
              blueprintId: input.blueprintId,
              brandUrl: input.brandUrl,
              recipientEmail: input.recipientEmail,
              ...(input.approvalGrantId !== undefined
                ? { approvalGrantId: input.approvalGrantId }
                : {}),
              ...(input.socialApprovalGrantId !== undefined
                ? { socialApprovalGrantId: input.socialApprovalGrantId }
                : {}),
              ...(input.subjectKey !== undefined
                ? { subjectKey: input.subjectKey }
                : {}),
              nowMs: input.nowMs,
              ...(input.researchChannel
                ? { researchChannel: input.researchChannel }
                : {}),
              ...(input.researchQuery
                ? { researchQuery: input.researchQuery }
                : {}),
              ...(input.sourceVideoUrl
                ? { sourceVideoUrl: input.sourceVideoUrl }
                : {}),
              ...(input.platforms ? { platforms: input.platforms } : {}),
              ...(input.socialBaseText !== undefined
                ? { socialBaseText: input.socialBaseText }
                : {}),
              ...(input.outboundSubject !== undefined
                ? { outboundSubject: input.outboundSubject }
                : {}),
              ...(input.outboundBody !== undefined
                ? { outboundBody: input.outboundBody }
                : {}),
              ...(input.mailProvider
                ? { mailProvider: input.mailProvider }
                : {}),
              ...(input.senderEmail ? { senderEmail: input.senderEmail } : {}),
              ...(input.orderId ? { orderId: input.orderId } : {}),
              ...(input.measuredRevenueCents !== undefined
                ? { measuredRevenueCents: input.measuredRevenueCents }
                : {}),
              ...(input.observedSocialMetrics
                ? { observedSocialMetrics: input.observedSocialMetrics }
                : {}),
            },
            {
              custodyWorkspaceId: partnerWorkspaceId,
              partnerWorkspaceId,
              treatyId: activeTreaty.id,
              onV1Spawned: async (hostTx, v1) => {
                await TreatiesRepo.shareDeliverableWithTreaty(hostTx, {
                  treatyId: activeTreaty.id,
                  deliverableId: v1.id,
                  sharedAtMs: input.nowMs,
                });
              },
              onFieldMeasured: async (
                hostTx,
                { deliverable, measuredRevenueCents, nowMs },
              ) => {
                const idempotencyKey = `bml-jv-settle:${activeTreaty.id}:${deliverable.code}`;

                if (twoArgLedger) {
                  if (!UUID_RE.test(trimmedEscrowHoldId)) {
                    throw new BmlValidationError(
                      'INVALID_ESCROW_HOLD_ID',
                      'Inter-company JV BML settlement with live SettlementLedgerService requires a valid UUID escrowHoldId',
                      400,
                    );
                  }
                  return (
                    ledgerService.settleRoyaltyAndEscrow as (
                      client: DbClient,
                      arg: ReleaseEscrowInput,
                    ) => Promise<BmlLedgerSettlementResult>
                  ).call(ledgerService, hostTx, {
                    escrowHoldId: trimmedEscrowHoldId,
                    ...(input.royaltySplits
                      ? { royaltySplits: input.royaltySplits }
                      : {}),
                    idempotencyKey,
                    nowMs,
                  });
                }

                return (
                  ledgerService.settleRoyaltyAndEscrow as (
                    arg: BmlLedgerSettlementInput,
                  ) => Promise<BmlLedgerSettlementResult>
                ).call(ledgerService, {
                  escrowHoldId:
                    trimmedEscrowHoldId || `escrow-${activeTreaty.id}`,
                  ...(input.royaltySplits
                    ? { royaltySplits: input.royaltySplits }
                    : {}),
                  idempotencyKey,
                  nowMs,
                  treatyId: activeTreaty.id,
                  hostWorkspaceId,
                  partnerWorkspaceId,
                  deliverableCode: deliverable.code,
                  measuredRevenueCents,
                });
              },
              onV2Spawned: async (hostTx, v2) => {
                await TreatiesRepo.shareDeliverableWithTreaty(hostTx, {
                  treatyId: activeTreaty.id,
                  deliverableId: v2.id,
                  sharedAtMs: input.nowMs + 8_000,
                });
              },
            },
          );

          return {
            ...executed.baseResult,
            treaty: activeTreaty,
            ...(resolvedVisaId ? { visaId: resolvedVisaId } : {}),
            ledgerTxId: executed.ledgerTxId,
            settledCredits: executed.settledCredits,
          };
        },
      );
    } catch (err) {
      try {
        await withTenantContext(
          pool,
          { workspaceId: hostWorkspaceId },
          (cleanupTx) => TreatiesRepo.revokeTreaty(cleanupTx, activeTreaty.id),
        );
      } catch {
        // Preserve original failure if cleanup revocation encounters a secondary error
      }
      throw err;
    }
  }

  private async executeClosedLoop(
    tx: DbClient,
    input: IntraBmlCampaignInput,
    hooks: InternalLoopHooks = {},
  ): Promise<{
    baseResult: BmlCampaignRunResult;
    ledgerTxId: string;
    settledCredits: number;
  }> {
    const workspaceId = requireNonEmpty(input.workspaceId, 'workspaceId');
    const actorOccupantId = requireNonEmpty(
      input.actorOccupantId,
      'actorOccupantId',
    );
    const deliverableCode = requireNonEmpty(
      input.deliverableCode,
      'deliverableCode',
    );
    const nextDeliverableCode = requireNonEmpty(
      input.nextDeliverableCode,
      'nextDeliverableCode',
    );
    const blueprintId = requireNonEmpty(input.blueprintId, 'blueprintId');
    const brandUrl = requireNonEmpty(input.brandUrl, 'brandUrl');
    const recipientEmail = requireNonEmpty(
      input.recipientEmail,
      'recipientEmail',
    );

    if (deliverableCode === nextDeliverableCode) {
      throw new BmlValidationError(
        'INVALID_BML_INPUT',
        `deliverableCode and nextDeliverableCode must be distinct (received "${deliverableCode}")`,
      );
    }

    const t0 = input.nowMs;
    const custodyWorkspaceId = hooks.custodyWorkspaceId ?? workspaceId;
    const subjectKey =
      input.subjectKey?.trim() || `${deliverableCode}:${blueprintId}`;

    // 0. Ensure target FlowBlueprint is active and spawn v1 deliverable at BRIEFED
    await this.invokeEnsureBlueprintActive(tx, {
      workspaceId,
      blueprintId,
      nowMs: t0,
    });

    const initialTitle = `BML Campaign ${deliverableCode} (${blueprintId})`;
    const spawnedV1 = await this.deps.lifecycle.spawnDeliverable(tx, {
      code: deliverableCode,
      title: initialTitle,
      actorOccupantId,
      nowMs: t0,
    });

    if (hooks.onV1Spawned) {
      await hooks.onV1Spawned(tx, spawnedV1);
    }

    // 1. BRIEFED -> IN_PRODUCTION: Multi-source research harvest + Brand DNA extraction
    const t1 = t0 + 1_000;
    this.deps.utilityGrid.recordDraw({
      workspaceId,
      grid: 'CONTEXT_FIBER',
      units: 2,
      quotaCap: DEFAULT_UTILITY_QUOTA_CAP,
    });

    const [research, rawBrandDna] = await Promise.all([
      this.deps.intelClient.harvestResearch({
        workspace_id: workspaceId,
        channel: input.researchChannel ?? 'reddit',
        query:
          input.researchQuery ?? `${blueprintId} operational handoff bottlenecks`,
        target_url: brandUrl,
        limit: 5,
      }),
      this.deps.intelClient.extractBrandDna({
        workspace_id: workspaceId,
        url: brandUrl,
      }),
    ]);

    await this.deps.lifecycle.advanceStage(tx, {
      deliverableCode,
      toStage: 'IN_PRODUCTION',
      actorOccupantId,
      actorWorkspaceId: custodyWorkspaceId,
      activeCycleMs: 800,
      utilityUnits: 2,
      nowMs: t1,
    });

    // 2. IN_PRODUCTION -> ASSEMBLED: Creative card render, 9:16 video clip & score, social + outbound draft assembly
    const t2 = t0 + 2_000;
    this.deps.utilityGrid.recordDraw({
      workspaceId,
      grid: 'COMPUTE_POWER',
      units: 3,
      quotaCap: DEFAULT_UTILITY_QUOTA_CAP,
    });
    this.deps.utilityGrid.recordDraw({
      workspaceId,
      grid: 'MEMORY_WATERWORKS',
      units: 1,
      quotaCap: DEFAULT_UTILITY_QUOTA_CAP,
    });

    const primaryInsight =
      research.items[0]?.title?.trim() || 'Operational cycle efficiency';
    const brandName = rawBrandDna.brand_name?.trim() || 'BotWorld';
    const primaryColors =
      rawBrandDna.primary_colors.length > 0
        ? rawBrandDna.primary_colors
        : ['#0f172a'];
    const fonts = rawBrandDna.fonts.length > 0 ? rawBrandDna.fonts : ['Inter'];

    const normalizedBrandDna: BrandDnaProfile = {
      url: rawBrandDna.url ?? brandUrl,
      brand_name: brandName,
      primary_colors: primaryColors,
      fonts,
      tone_of_voice: rawBrandDna.tone_of_voice || 'Direct',
      ...(rawBrandDna.workspace_id
        ? { workspace_id: rawBrandDna.workspace_id }
        : {}),
      ...(rawBrandDna.secondary_colors
        ? { secondary_colors: rawBrandDna.secondary_colors }
        : {}),
      ...(rawBrandDna.key_messages
        ? { key_messages: rawBrandDna.key_messages }
        : {}),
      ...(rawBrandDna.logo_url ? { logo_url: rawBrandDna.logo_url } : {}),
      ...(rawBrandDna.screenshot_url
        ? { screenshot_url: rawBrandDna.screenshot_url }
        : {}),
    };

    const headline = truncateClean(`${brandName}: ${primaryInsight}`, 72);
    const [creative, videoClip] = await Promise.all([
      this.deps.intelClient.renderCreative({
        workspace_id: workspaceId,
        mode: 'BRAND_CAMPAIGN',
        format_id: 'instagram_feed',
        brand_dna: normalizedBrandDna,
        headline,
        cta: 'Inspect FlowBlueprint',
      }),
      this.deps.intelClient.clipAndScoreVideo({
        workspace_id: workspaceId,
        source_video_url:
          input.sourceVideoUrl ??
          `${brandUrl.replace(/\/+$/, '')}/clip-source.mp4`,
        start_sec: 0,
        end_sec: 30,
        caption_style: 'hormozi_bold',
      }),
    ]);

    const socialText =
      input.socialBaseText ??
      truncateClean(
        `${brandName} resolved "${primaryInsight}" via blueprint ${blueprintId} (clip score ${videoClip.overall_score}). Explore ${brandUrl}`,
        240,
      );

    const outboundSubject =
      input.outboundSubject ??
      truncateClean(`${brandName} workflow brief: ${primaryInsight}`, 80);

    const outboundBody =
      input.outboundBody ??
      `Hi team,\n\nWe benchmarked "${primaryInsight}" for ${brandName} using blueprint ${blueprintId} and published the walkthrough at ${brandUrl}.\n\nReply STOP or unsubscribe anytime.`;

    const targetPlatforms = input.platforms ?? [...DEFAULT_SOCIAL_PLATFORMS];

    await this.deps.lifecycle.advanceStage(tx, {
      deliverableCode,
      toStage: 'ASSEMBLED',
      actorOccupantId,
      actorWorkspaceId: custodyWorkspaceId,
      activeCycleMs: 900,
      utilityUnits: 4,
      qaReceiptJson: {
        creativeUrl: creative.image_url,
        clipVideoUrl: videoClip.clip_video_url,
        videoScore: videoClip.overall_score,
      },
      nowMs: t2,
    });

    // 3. ASSEMBLED -> DETERMINISTIC_QA_GATE: Public secret/PII scrub + platform char budget + NFKC/IDNA email verification + OutboundGateValidator
    const t3 = t0 + 3_000;
    this.deps.utilityGrid.recordDraw({
      workspaceId,
      grid: 'SAFETY_SCRUB_PLANT',
      units: 1,
      quotaCap: DEFAULT_UTILITY_QUOTA_CAP,
    });

    const scrubReasons = new Set<string>();
    for (const candidate of [socialText, outboundSubject, outboundBody]) {
      const scan = scanPublicWriteForSecretsOrPii(candidate);
      if (!scan.safe) {
        for (const reason of scan.reasons) {
          scrubReasons.add(reason);
        }
      }
    }
    if (scrubReasons.size > 0) {
      throw new BmlQaGateError(
        'SECRET_OR_PII_DETECTED',
        `BML deterministic QA gate blocked ${deliverableCode}: secrets or PII detected (${Array.from(scrubReasons).join(', ')})`,
        Array.from(scrubReasons),
      );
    }

    for (const platform of targetPlatforms) {
      assertPlatformCharLimit(platform, socialText);
    }

    const verification = await this.deps.verifier.verifyEmail({
      workspaceId,
      email: recipientEmail,
    });

    const outboundGateResult = this.deps.outboundGate.validate({
      workspaceId,
      recipientEmail,
      subject: outboundSubject,
      body: outboundBody,
      verificationStatus: verification.status,
    });

    if (!outboundGateResult.allowed) {
      throw new BmlQaGateError(
        'OUTBOUND_GATE_REJECTED',
        `BML deterministic outbound gate rejected ${deliverableCode}: ${outboundGateResult.reasons.join(', ')}`,
        outboundGateResult.reasons as readonly OutboundGateRejectionCode[],
      );
    }

    await this.deps.lifecycle.advanceStage(tx, {
      deliverableCode,
      toStage: 'DETERMINISTIC_QA_GATE',
      actorOccupantId,
      actorWorkspaceId: custodyWorkspaceId,
      activeCycleMs: 700,
      utilityUnits: 1,
      qaReceiptJson: {
        publicScrubSafe: true,
        emailVerificationStatus: verification.status,
        outboundGateAllowed: true,
        canonicalRecipient: outboundGateResult.canonicalRecipient,
      },
      nowMs: t3,
    });

    // 4. DETERMINISTIC_QA_GATE -> POLICY_OR_HUMAN_REVIEW
    const t4 = t0 + 4_000;
    await this.deps.lifecycle.advanceStage(tx, {
      deliverableCode,
      toStage: 'POLICY_OR_HUMAN_REVIEW',
      actorOccupantId,
      actorWorkspaceId: custodyWorkspaceId,
      activeCycleMs: 600,
      utilityUnits: 1,
      nowMs: t4,
    });

    // 5. POLICY_OR_HUMAN_REVIEW -> IN_TRANSIT_OR_LIVE: Gatekeeper authorization + human approvalGrantId + live dispatch
    const t5 = t0 + 5_000;
    const trimmedInputGrant = input.approvalGrantId?.trim();
    const trimmedSocialGrant = input.socialApprovalGrantId?.trim();
    const gateOutcome = await this.invokeGatekeeper(tx, {
      workspaceId,
      actorOccupantId,
      actionKey: 'Bml.LaunchCampaign',
      deliverableCode,
      summary: `Launch closed-loop BML campaign ${deliverableCode} for blueprint ${blueprintId}`,
      ...(trimmedInputGrant ? { approvalGrantId: trimmedInputGrant } : {}),
      nowMs: t5,
    });

    const effectiveApprovalGrantId =
      extractAuthorizedGrantId(gateOutcome) ?? trimmedInputGrant;

    await this.deps.lifecycle.advanceStage(tx, {
      deliverableCode,
      toStage: 'IN_TRANSIT_OR_LIVE',
      actorOccupantId,
      actorWorkspaceId: custodyWorkspaceId,
      activeCycleMs: 800,
      utilityUnits: 2,
      ...(effectiveApprovalGrantId
        ? { approvalGrantId: effectiveApprovalGrantId }
        : {}),
      nowMs: t5,
    });

    const createdCampaign = this.deps.socialCalendar.createCampaignWithVariants({
      workspaceId,
      title: `${brandName} ${deliverableCode}`,
      baseText: socialText,
      platforms: targetPlatforms,
      scheduledAtMs: t5,
      actorOccupantId,
      deliverableCode,
    });

    const twoArgGatekeeper = isTwoArgDbGatekeeper(this.deps.gatekeeper);
    let socialReceipts: SocialPublishReceipt[];
    try {
      socialReceipts = await this.deps.socialCalendar.publishDuePosts(t5, {
        workspaceId,
        actorOccupantId,
        ...(twoArgGatekeeper ? { tx } : {}),
        ...(trimmedSocialGrant ? { approvalGrantId: trimmedSocialGrant } : {}),
      });
    } catch (err) {
      for (const variant of createdCampaign.variants) {
        if (variant.status === 'SCHEDULED') {
          variant.status = 'CANCELLED';
        }
      }
      throw err;
    }

    const mailReceipt = await this.deps.mailRegistry.send(
      input.mailProvider ?? 'sandbox',
      {
        workspaceId,
        from: input.senderEmail ?? 'campaigns@botworld.local',
        to: outboundGateResult.canonicalRecipient,
        subject: outboundSubject,
        body: outboundBody,
        sandbox: true,
      },
    );

    // 6. IN_TRANSIT_OR_LIVE -> FIELD_MEASURED: Engagement scoring, conversion revenue measurement & JV escrow settlement
    const t6 = t0 + 6_000;
    const observedMetrics: SocialEngagementMetrics =
      input.observedSocialMetrics ?? {
        likes: 24,
        replies: 6,
        reposts: 5,
        clicks: 18,
        impressions: 640,
      };

    let totalEngagementScore = 0;
    for (const receipt of socialReceipts) {
      if (receipt.variantId) {
        totalEngagementScore += this.deps.socialCalendar.recordEngagement(
          receipt.variantId,
          observedMetrics,
        );
      }
    }

    const conversion = await this.invokeRecordMeasuredConversion(tx, {
      workspaceId,
      blueprintId,
      ...(input.orderId ? { orderId: input.orderId } : {}),
      customerEmail: outboundGateResult.canonicalRecipient,
      ...(input.measuredRevenueCents !== undefined
        ? { revenueCents: input.measuredRevenueCents }
        : {}),
      nowMs: t6,
    });

    await this.invokeRecordExperimentOutcome(tx, {
      workspaceId,
      blueprintId,
      deliverableCode,
      subjectKey,
      actorOccupantId,
      converted: conversion.revenueCents > 0,
      revenueCents: conversion.revenueCents,
      socialEngagementScore: totalEngagementScore,
      nowMs: t6,
    });

    const fieldMeasuredStep = await this.deps.lifecycle.advanceStage(tx, {
      deliverableCode,
      toStage: 'FIELD_MEASURED',
      actorOccupantId,
      actorWorkspaceId: custodyWorkspaceId,
      activeCycleMs: 750,
      utilityUnits: 1,
      qaReceiptJson: {
        socialPublishedCount: socialReceipts.length,
        totalEngagementScore,
        mailMessageId: mailReceipt.messageId,
        measuredRevenueCents: conversion.revenueCents,
      },
      nowMs: t6,
    });

    let ledgerTxId = '';
    let settledCredits = 0;
    if (hooks.onFieldMeasured) {
      const settlement = await hooks.onFieldMeasured(tx, {
        deliverable: fieldMeasuredStep.deliverable,
        measuredRevenueCents: conversion.revenueCents,
        nowMs: t6,
      });
      ledgerTxId = settlement.ledgerTxId;
      settledCredits = settlement.settledCredits;
    }

    // 7. FIELD_MEASURED -> ITERATED_OR_ARCHIVED + spawn iterated v2 deliverable (BRIEFED) + A2UI summary + bml_campaign_runs
    const t7 = t0 + 7_000;
    const winner = await this.invokeDeclareExperimentWinner(tx, {
      workspaceId,
      blueprintId,
      deliverableCode,
      nowMs: t7,
    });

    const archivedStep = await this.deps.lifecycle.advanceStage(tx, {
      deliverableCode,
      toStage: 'ITERATED_OR_ARCHIVED',
      actorOccupantId,
      actorWorkspaceId: custodyWorkspaceId,
      activeCycleMs: 500,
      utilityUnits: 1,
      qaReceiptJson: {
        winningVariantId: winner.winningVariantId,
        metricLiftPct: winner.metricLiftPct,
        ...(settledCredits > 0 ? { settledCredits, ledgerTxId } : {}),
      },
      nowMs: t7,
    });

    const t8 = t0 + 8_000;
    const v2Deliverable = await this.deps.lifecycle.spawnDeliverable(tx, {
      code: nextDeliverableCode,
      title: `Iterated BML Campaign ${nextDeliverableCode} (${winner.winningVariantId})`,
      actorOccupantId,
      nowMs: t8,
    });

    if (hooks.onV2Spawned) {
      await hooks.onV2Spawned(tx, v2Deliverable);
    }

    const custodyEvents = await DeliverablesRepo.listCustodyEvents(
      tx,
      archivedStep.deliverable.id,
    );
    const a2uiSummary = buildDeliverablePassportSurface(
      `passport:${archivedStep.deliverable.code}`,
      archivedStep.deliverable,
      custodyEvents,
      { nowMs: t8 },
    );

    const runRecord = await SocialOutboundRepo.insertBmlCampaignRun(tx, {
      workspaceId,
      ...(hooks.partnerWorkspaceId
        ? { partnerWorkspaceId: hooks.partnerWorkspaceId }
        : {}),
      ...(hooks.treatyId ? { treatyId: hooks.treatyId } : {}),
      deliverableId: archivedStep.deliverable.id,
      v1DeliverableCode: archivedStep.deliverable.code,
      v2DeliverableCode: v2Deliverable.code,
      blueprintId,
      winningVariantId: winner.winningVariantId,
      settledCredits,
      status: 'COMPLETED',
      createdAtMs: t8,
    });

    return {
      baseResult: {
        runRecord,
        v1Deliverable: archivedStep.deliverable,
        v2Deliverable,
        winningVariantId: winner.winningVariantId,
        metricLiftPct: winner.metricLiftPct,
        measuredRevenueCents: conversion.revenueCents,
        socialReceipts,
        mailReceipt,
        a2uiSummary,
      },
      ledgerTxId,
      settledCredits,
    };
  }

  private async invokeEnsureBlueprintActive(
    tx: DbClient,
    input: EnsureBlueprintActiveInput,
  ): Promise<{ blueprintId: string; domain: FlowDomain | string }> {
    const flowService = this.deps.flowService;
    if (flowService.ensureBlueprintActive.length >= 2) {
      return (
        flowService.ensureBlueprintActive as (
          client: DbClient,
          arg: EnsureBlueprintActiveInput,
        ) => Promise<{ blueprintId: string; domain: FlowDomain | string }>
      ).call(flowService, tx, input);
    }
    return (
      flowService.ensureBlueprintActive as (
        arg: EnsureBlueprintActiveInput,
      ) => Promise<{ blueprintId: string; domain: FlowDomain | string }>
    ).call(flowService, input);
  }

  private async invokeGatekeeper(
    tx: DbClient,
    input: AuthorizeOrThrowInput,
  ): Promise<unknown> {
    const gatekeeper = this.deps.gatekeeper;
    if (isTwoArgDbGatekeeper(gatekeeper)) {
      return (
        gatekeeper.authorizeOrThrow as (
          client: DbClient,
          arg: AuthorizeOrThrowInput,
        ) => Promise<unknown>
      ).call(gatekeeper, tx, input);
    }
    return (
      gatekeeper.authorizeOrThrow as (
        arg: AuthorizeOrThrowInput,
      ) => Promise<unknown>
    ).call(gatekeeper, input);
  }

  private async invokeAssertVisaScope(
    treatyService: BmlTreatyAuthorizationPort,
    tx: DbClient | undefined,
    input: AssertVisaScopeInput,
  ): Promise<unknown> {
    if (tx !== undefined && isTwoArgTreatyService(treatyService)) {
      return (
        treatyService.assertVisaScopeOrThrow as (
          client: DbClient,
          arg: AssertVisaScopeInput,
        ) => Promise<unknown>
      ).call(treatyService, tx, input);
    }
    return (
      treatyService.assertVisaScopeOrThrow as (
        arg: AssertVisaScopeInput,
      ) => Promise<unknown>
    ).call(treatyService, input);
  }

  private async invokeRecordMeasuredConversion(
    tx: DbClient,
    input: BmlMeasuredConversionInput,
  ): Promise<{ revenueCents: number; orderId?: string }> {
    const checkoutService = this.deps.checkoutService;
    if (isTwoArgCheckoutService(checkoutService)) {
      return (
        checkoutService.recordMeasuredConversion as (
          client: DbClient,
          arg: BmlMeasuredConversionInput,
        ) => Promise<{ revenueCents: number; orderId?: string }>
      ).call(checkoutService, tx, input);
    }
    return (
      checkoutService.recordMeasuredConversion as (
        arg: BmlMeasuredConversionInput,
      ) => Promise<{ revenueCents: number; orderId?: string }>
    ).call(checkoutService, input);
  }

  private async invokeRecordExperimentOutcome(
    tx: DbClient,
    input: BmlExperimentOutcomeInput,
  ): Promise<void> {
    const experimentResolver = this.deps.experimentResolver;
    if (!experimentResolver.recordOutcome) {
      return;
    }
    if (experimentResolver.recordOutcome.length >= 2) {
      await (
        experimentResolver.recordOutcome as (
          client: DbClient,
          arg: BmlExperimentOutcomeInput,
        ) => Promise<unknown>
      ).call(experimentResolver, tx, input);
      return;
    }
    await (
      experimentResolver.recordOutcome as (
        arg: BmlExperimentOutcomeInput,
      ) => Promise<unknown>
    ).call(experimentResolver, input);
  }

  private async invokeDeclareExperimentWinner(
    tx: DbClient,
    input: BmlDeclareWinnerInput,
  ): Promise<BmlResolvedExperimentWinner> {
    const experimentResolver = this.deps.experimentResolver;
    if (experimentResolver.declareWinner) {
      const res =
        experimentResolver.declareWinner.length >= 2
          ? await (
              experimentResolver.declareWinner as (
                client: DbClient,
                arg: BmlDeclareWinnerInput,
              ) => Promise<BmlDeclareWinnerResponse>
            ).call(experimentResolver, tx, input)
          : await (
              experimentResolver.declareWinner as (
                arg: BmlDeclareWinnerInput,
              ) => Promise<BmlDeclareWinnerResponse>
            ).call(experimentResolver, input);

      const resolvedWinner =
        typeof res?.winningVariantId === 'string' &&
        res.winningVariantId.trim().length > 0
          ? res.winningVariantId.trim()
          : 'control';
      const resolvedLift =
        typeof res?.metricLiftPct === 'number' &&
        Number.isFinite(res.metricLiftPct)
          ? res.metricLiftPct
          : 0;

      return {
        winningVariantId: resolvedWinner,
        metricLiftPct: resolvedLift,
      };
    }

    if (experimentResolver.evaluateExperiment) {
      const report = await experimentResolver.evaluateExperiment(tx, {
        blueprintId: input.blueprintId,
      });
      const resolvedWinner =
        typeof report?.winningVariantId === 'string' &&
        report.winningVariantId.trim().length > 0
          ? report.winningVariantId.trim()
          : 'control';
      return {
        winningVariantId: resolvedWinner,
        metricLiftPct: Math.round((report?.confidence01 ?? 0) * 100),
      };
    }

    return {
      winningVariantId: 'control',
      metricLiftPct: 0,
    };
  }
}

import crypto from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  createDbPool,
  DeliverablesRepo,
  runMigrations,
  SocialOutboundRepo,
  VisasCommonsRepo,
  withPublicCivicContext,
  withTenantContext,
  type DbClient,
  type DbPool,
} from '@botworld/db';
import {
  buildCrosswalkMcpTools,
  type CivicProposalRecord,
  type CrosswalkMcpRegistry,
  type PublicPlazaSignalRecord,
} from '@botworld/mcp-crosswalk';
import type { OccupantKind, ServerWorldFrame } from '@botworld/shared';
import {
  PaidAdsSandboxAdapter,
} from './ads/paid-ads-sandbox.js';
import {
  BmlCampaignOrchestrator,
} from './bml/campaign-orchestrator.js';
import {
  LiveByokStripeHttpAdapter,
  SandboxLoopbackByokStripeAdapter,
  type ByokStripeAdapter,
} from './checkout/byok-stripe-adapters.js';
import {
  ByokStripeCheckoutService,
} from './checkout/byok-stripe-checkout-service.js';
import {
  CivicProposalService,
} from './civic/civic-proposal-service.js';
import {
  CivicSimulationEngine,
  type TelemetrySignals,
} from './civic/simulation-engine.js';
import {
  UtilityGridService,
} from './civic/utility-grid.js';
import {
  CrmPipelineService,
} from './crm/crm-pipeline-service.js';
import {
  DeliverableLifecycleService,
} from './deliverables/lifecycle-service.js';
import {
  FederationGateway,
  type FederationNonceRepoLike,
} from './federation/federation-gateway.js';
import {
  FrontierExpansionService,
} from './federation/frontier-expansion.js';
import {
  FlowBlueprintService,
} from './flows/flow-blueprint-service.js';
import {
  registerIsolatedShowroomRoutes,
} from './flows/isolated-showroom-router.js';
import {
  VariantExperimentResolver,
} from './flows/variant-experiment-resolver.js';
import {
  GatekeeperService,
} from './gatekeeper/gatekeeper-service.js';
import {
  IntelMediaClient,
} from './intel-media/client.js';
import {
  FoundryDeliverablePipeline,
} from './intel-media/foundry-pipeline.js';
import {
  CommonsRegistryService,
} from './intercompany/commons-registry-service.js';
import {
  TreatyAuthorizationService,
} from './intercompany/treaty-authorization-service.js';
import {
  type ConnectPaymentAdapter,
} from './ledger/connect-adapters.js';
import {
  SettlementLedgerService,
} from './ledger/settlement-ledger-service.js';
import {
  LeadDiscoveryService,
} from './outbound/discovery-service.js';
import {
  DncRegistryService,
} from './outbound/dnc-normalizer.js';
import {
  createDefaultMailRegistry,
  type MailTransportRegistry,
} from './outbound/mail-transport.js';
import {
  OutboundGateValidator,
} from './outbound/outbound-gate.js';
import {
  EmailVerificationService,
  type MxRecord,
} from './outbound/verification-service.js';
import {
  PlazaShardRouter,
} from './presence/shard-router.js';
import {
  registerAdsRoutes,
} from './routes/ads.js';
import {
  assertStrongSigningSecret,
  issueAgentSessionToken,
  issueHumanSessionToken,
  registerApprovalRoutes,
  type ApprovalDecisionRecord,
  type AuthenticatedPrincipal,
  type IssueAgentSessionTokenInput,
  type IssueHumanSessionTokenInput,
  type RegisteredTestTokenPrincipal,
  type WorldAuthConfig,
  type WorldServerMode,
} from './routes/approvals.js';
import {
  registerByokCheckoutRoutes,
} from './routes/byok-checkout.js';
import {
  registerDeliverableRoutes,
} from './routes/deliverables.js';
import {
  registerFederationRoutes,
} from './routes/federation.js';
import {
  registerFlowsAndCrmRoutes,
} from './routes/flows-and-crm.js';
import {
  registerIntelMediaRoutes,
} from './routes/intel-media.js';
import {
  registerIntercompanyAndLedgerRoutes,
} from './routes/intercompany-and-ledger.js';
import {
  registerMcpRoutes,
} from './routes/mcp.js';
import {
  registerOutboundRoutes,
} from './routes/outbound.js';
import {
  registerSocialRoutes,
} from './routes/social.js';
import {
  registerStripeConnectWebhookRoutes,
} from './routes/stripe-connect-webhooks.js';
import {
  registerRunnerWsRoutes,
} from './routes/ws-runner.js';
import {
  registerWorldWsRoutes,
  type WorldWsBroadcaster,
} from './routes/ws-world.js';
import {
  RunnerDispatchService,
  type CloudFallbackHandler,
} from './runner/dispatch-service.js';
import {
  ProactiveBotTriggerScheduler,
} from './runner/proactive-triggers.js';
import {
  RunnerSessionHub,
} from './runner/runner-session-hub.js';
import {
  SocialCalendarService,
} from './social/calendar-service.js';
import {
  UnifiedInboxService,
} from './social/inbox-service.js';
import {
  createDefaultSocialRegistry,
  type SocialConnectorRegistry,
} from './social/registry.js';

// Plan 1 exports
export * from './civic/utility-grid.js';
export * from './civic/simulation-engine.js';
export * from './deliverables/lifecycle-service.js';
export * from './presence/shard-router.js';
export * from './routes/ws-world.js';
export * from './routes/mcp.js';
export * from './routes/approvals.js';
export * from './routes/deliverables.js';

// Plan 2 exports
export * from './runner/runner-session-hub.js';
export * from './runner/dispatch-service.js';
export * from './runner/proactive-triggers.js';
export * from './gatekeeper/gatekeeper-service.js';
export * from './ledger/connect-adapters.js';
export * from './ledger/settlement-ledger-service.js';
export * from './intercompany/treaty-authorization-service.js';
export * from './intercompany/commons-registry-service.js';
export * from './civic/civic-proposal-service.js';
export * from './routes/ws-runner.js';
export * from './routes/stripe-connect-webhooks.js';
export * from './routes/intercompany-and-ledger.js';

// Plan 3 exports
export * from './flows/flow-blueprint-service.js';
export * from './flows/variant-experiment-resolver.js';
export * from './flows/isolated-showroom-router.js';
export * from './checkout/byok-stripe-adapters.js';
export * from './checkout/byok-stripe-checkout-service.js';
export * from './crm/crm-pipeline-service.js';
export * from './routes/byok-checkout.js';
export * from './routes/flows-and-crm.js';

// Plan 4 exports
export * from './intel-media/client.js';
export * from './intel-media/foundry-pipeline.js';
export * from './routes/intel-media.js';

// Plan 5 exports
export * from './social/dpop.js';
export * from './social/connector-base.js';
export * from './social/adapters.js';
export * from './social/registry.js';
export * from './social/calendar-service.js';
export * from './social/inbox-service.js';
export * from './outbound/dnc-normalizer.js';
export * from './outbound/discovery-service.js';
export * from './outbound/verification-service.js';
export * from './outbound/outbound-gate.js';
export {
  ALLOWED_SMTP_PORTS,
  GmailOAuthTransport,
  ImapSmtpTransport,
  InvalidWebhookSignatureError as MailInvalidWebhookSignatureError,
  MAIL_PROVIDERS,
  MailTransportError,
  MailTransportRegistry,
  PostmarkTransport,
  ResendTransport,
  SandboxMailTransport,
  createDefaultMailRegistry,
  type ImapAdapterSeam,
  type InboundMailReply as MailTransportInboundReply,
  type MailProvider,
  type MailProviderCredentials,
  type MailSendInput,
  type MailSendReceipt,
  type MailTransportAdapter,
  type MailTransportRegistryDeps,
  type MailWebhookInput,
  type MailWebhookResult,
  type SmtpAdapterSeam,
} from './outbound/mail-transport.js';
export * from './ads/paid-ads-sandbox.js';
export * from './federation/frontier-expansion.js';
export * from './federation/federation-gateway.js';
export {
  BmlCampaignOrchestrator,
  BmlQaGateError,
  BmlValidationError,
  type BmlCampaignOrchestratorDeps,
  type BmlCampaignRunResult,
  type BmlCheckoutPort,
  type BmlDeclareWinnerInput,
  type BmlDeclareWinnerResponse,
  type BmlExperimentOutcomeInput,
  type BmlExperimentResolverPort,
  type BmlFlowBlueprintPort,
  type BmlGatekeeperPort,
  type BmlIntelMediaPort,
  type BmlLedgerSettlementInput,
  type BmlLedgerSettlementResult,
  type BmlMeasuredConversionInput,
  type BmlResearchItem,
  type BmlResolvedExperimentWinner,
  type BmlSettlementLedgerPort,
  type BmlTreatyAuthorizationPort,
  type EnsureBlueprintActiveInput as BmlEnsureBlueprintActiveInput,
  type InterCompanyBmlInput,
  type InterCompanyBmlRunResult,
  type IntraBmlCampaignInput,
} from './bml/campaign-orchestrator.js';
export * from './routes/social.js';
export * from './routes/outbound.js';
export * from './routes/ads.js';
export * from './routes/federation.js';

const MAX_SIGNALS_PER_SHARD = 100;
const MAX_PROPOSALS_BUFFER = 200;
const DEFAULT_UTILITY_QUOTA_CAP = 10_000;
const DEFAULT_SHOWROOM_PUBLIC_HOST = 'pages.botworld-showroom.local';
const DEFAULT_CONTROL_PLANE_HOST = 'app.botworld.local';
const DEFAULT_INTEL_MEDIA_BASE_URL = 'http://127.0.0.1:8100';
const DEFAULT_INTEL_MEDIA_INTERNAL_TOKEN = 'dev-internal-token';
const DEFAULT_FEDERATION_CITY_ID = 'botworld-local';
const FEDERATION_PUBLIC_NONCE_WORKSPACE_ID =
  '00000000-0000-4000-8000-000000000000';
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface WorldServerContext {
  // Plan 1
  readonly mode: WorldServerMode;
  readonly dbPool: DbPool;
  readonly utilityGrid: UtilityGridService;
  readonly simulationEngine: CivicSimulationEngine;
  readonly deliverableLifecycle: DeliverableLifecycleService;
  readonly shardRouter: PlazaShardRouter;
  readonly mcpRegistry: CrosswalkMcpRegistry;
  readonly approvalDecisions: Map<string, ApprovalDecisionRecord>;
  readonly civicProposals: CivicProposalRecord[];

  // Plan 2
  readonly runnerHub: RunnerSessionHub;
  readonly runnerDispatch: RunnerDispatchService;
  readonly proactiveTriggers: ProactiveBotTriggerScheduler;
  readonly gatekeeper: GatekeeperService;
  readonly settlementLedger: SettlementLedgerService;
  readonly treatyAuth: TreatyAuthorizationService;
  readonly commonsRegistry: CommonsRegistryService;
  readonly civicProposalService: CivicProposalService;

  // Plan 3
  readonly flowBlueprints: FlowBlueprintService;
  readonly variantExperiments: VariantExperimentResolver;
  readonly byokCheckout: ByokStripeCheckoutService;
  readonly crmPipeline: CrmPipelineService;

  // Plan 4
  readonly intelMediaClient: IntelMediaClient;
  readonly foundryPipeline: FoundryDeliverablePipeline;

  // Plan 5
  readonly socialRegistry: SocialConnectorRegistry;
  readonly socialCalendar: SocialCalendarService;
  readonly unifiedInbox: UnifiedInboxService;
  readonly dncRegistry: DncRegistryService;
  readonly leadDiscovery: LeadDiscoveryService;
  readonly emailVerification: EmailVerificationService;
  readonly outboundGate: OutboundGateValidator;
  readonly mailRegistry: MailTransportRegistry;
  readonly paidAds: PaidAdsSandboxAdapter;
  readonly frontierExpansion: FrontierExpansionService;
  readonly federationGateway: FederationGateway;
  readonly bmlOrchestrator: BmlCampaignOrchestrator;

  issueHumanSessionToken(input: IssueHumanSessionTokenInput): string;
  issueAgentSessionToken(input: IssueAgentSessionTokenInput): string;
  registerTestToken(
    token: string,
    principal: RegisteredTestTokenPrincipal,
  ): void;
  ensureDbMigrated(): Promise<void>;
  broadcastToShard(shardId: string, frame: ServerWorldFrame): void;
}

declare module 'fastify' {
  interface FastifyInstance {
    world: WorldServerContext;
  }
}

export interface WorldServerDeps {
  mode?: WorldServerMode;
  dbPool?: DbPool;
  closeDbPoolOnShutdown?: boolean;
  autoMigrate?: boolean;
  logger?: boolean;
  nowMs?: () => number;
  approvalSigningSecret?: string;
  resolvePrincipal?: (
    token: string,
  ) => Promise<AuthenticatedPrincipal | null> | AuthenticatedPrincipal | null;
  testTokens?: Record<string, RegisteredTestTokenPrincipal>;
  maxCitizensPerShard?: number;
  utilityGrid?: UtilityGridService;
  simulationEngine?: CivicSimulationEngine;
  deliverableLifecycle?: DeliverableLifecycleService;
  shardRouter?: PlazaShardRouter;
  civicTickIntervalMs?: number | null;
  telemetryProvider?: () => TelemetrySignals;

  // Plan 2 overrides & configuration
  runnerHub?: RunnerSessionHub;
  runnerDispatch?: RunnerDispatchService;
  proactiveTriggers?: ProactiveBotTriggerScheduler;
  cloudFallbackHandler?: CloudFallbackHandler;
  gatekeeper?: GatekeeperService;
  settlementLedger?: SettlementLedgerService;
  enableStripeConnectEscrow?: boolean;
  connectAdapter?: ConnectPaymentAdapter;
  stripeConnectWebhookSecret?: string;
  treatyAuth?: TreatyAuthorizationService;
  commonsRegistry?: CommonsRegistryService;
  civicProposalService?: CivicProposalService;

  // Plan 3 overrides & configuration
  flowBlueprints?: FlowBlueprintService;
  variantExperiments?: VariantExperimentResolver;
  byokCheckout?: ByokStripeCheckoutService;
  byokEncryptionKey?: string;
  byokStripeAdapter?: ByokStripeAdapter;
  crmPipeline?: CrmPipelineService;
  showroomPublicHost?: string;
  controlPlaneHost?: string;

  // Plan 4 overrides & configuration
  intelMediaBaseUrl?: string;
  intelMediaInternalToken?: string;
  intelMediaFetch?: typeof fetch;
  intelMediaClient?: IntelMediaClient;
  foundryPipeline?: FoundryDeliverablePipeline;
  allowedRunnerOrigins?: string[];

  // Plan 5 overrides & configuration
  socialRegistry?: SocialConnectorRegistry;
  socialFetch?: typeof fetch;
  socialCalendar?: SocialCalendarService;
  unifiedInbox?: UnifiedInboxService;
  dncRegistry?: DncRegistryService;
  leadDiscovery?: LeadDiscoveryService;
  emailVerification?: EmailVerificationService;
  resolveEmailMx?: (domain: string) => Promise<MxRecord[]>;
  outboundGate?: OutboundGateValidator;
  mailRegistry?: MailTransportRegistry;
  mailWebhookSecret?: string;
  paidAds?: PaidAdsSandboxAdapter;
  enableLiveAdsMutations?: boolean;
  frontierExpansion?: FrontierExpansionService;
  federationCityId?: string;
  federationTrustedPeerSecrets?: Record<string, string>;
  federationNonceRepo?: FederationNonceRepoLike;
  federationGateway?: FederationGateway;
  bmlOrchestrator?: BmlCampaignOrchestrator;
}

function resolveServerSigningSecret(explicitSecret?: string): string {
  if (explicitSecret !== undefined) {
    return assertStrongSigningSecret(explicitSecret, 'approvalSigningSecret');
  }
  const envSecret = process.env.BOTWORLD_APPROVAL_SECRET;
  if (envSecret !== undefined) {
    return assertStrongSigningSecret(envSecret, 'BOTWORLD_APPROVAL_SECRET');
  }
  return crypto.randomBytes(32).toString('hex');
}

function resolveAllowedRunnerOrigins(explicit?: string[]): string[] {
  if (explicit !== undefined) {
    return explicit;
  }
  const raw = process.env.ALLOWED_RUNNER_ORIGINS;
  if (!raw || raw.trim().length === 0) {
    return [];
  }
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function resolveTrustedPeerSecrets(
  explicit?: Record<string, string>,
): Record<string, string> {
  if (explicit !== undefined) {
    return { ...explicit };
  }
  const rawJson = process.env.FEDERATION_TRUSTED_PEERS_JSON;
  if (!rawJson || rawJson.trim().length === 0) {
    return {};
  }
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v.trim().length > 0) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Builds and wires the unified BotWorld Fastify instance across Plans 1-5:
 * - Plan 1: UtilityGrid, CivicSimulationEngine, DeliverableLifecycle, PlazaShardRouter, `/ws/world`, `/mcp`, `/api/approvals`, `/api/deliverables`
 * - Plan 2: RunnerSessionHub (`/ws/runner`), RunnerDispatchService, ProactiveBotTriggerScheduler, GatekeeperService, SettlementLedgerService, TreatyAuthorizationService, CommonsRegistryService, CivicProposalService, `/api/webhooks/stripe-connect`, `/api/{treaties,visas,commons,ledger,civic/proposals}/*`
 * - Plan 3: FlowBlueprintService, VariantExperimentResolver, ByokStripeCheckoutService, CrmPipelineService, Isolated Boulevard Showroom (`/showrooms/:slug`, `/api/showrooms/*`), `/api/checkout/*`, `/api/webhooks/byok-stripe/:workspaceId` (wired to CRM fulfillment handoff), `/api/flows/*`, `/api/crm/*`
 * - Plan 4: IntelMediaClient, FoundryDeliverablePipeline, `/api/intel/*`, `/api/avatars/*`
 * - Plan 5: SocialConnectorRegistry, SocialCalendarService, UnifiedInboxService, Outbound Compliance & MailTransportRegistry, PaidAdsSandboxAdapter, FrontierExpansionService, FederationGateway, BmlCampaignOrchestrator, `/api/social/*`, `/api/outbound/*`, `/webhooks/mail/:provider`, `/api/ads/*`, `/api/federation/*`
 */
export async function buildWorldServer(
  deps: WorldServerDeps = {},
): Promise<FastifyInstance> {
  const mode: WorldServerMode = deps.mode ?? 'live';
  const nowMs = deps.nowMs ?? Date.now;
  const approvalSigningSecret = resolveServerSigningSecret(
    deps.approvalSigningSecret,
  );

  const testTokens = new Map<string, RegisteredTestTokenPrincipal>();
  if (deps.testTokens) {
    if (mode !== 'memory-test') {
      throw new Error('testTokens can only be registered in memory-test mode');
    }
    for (const [tok, principal] of Object.entries(deps.testTokens)) {
      testTokens.set(tok, principal);
    }
  }

  const ownsDbPool = deps.dbPool === undefined;
  const dbPool =
    deps.dbPool ??
    createDbPool(mode === 'memory-test' ? 'pglite://memory' : undefined);
  const closeDbPoolOnShutdown = deps.closeDbPoolOnShutdown ?? ownsDbPool;
  const shouldAutoMigrate = deps.autoMigrate ?? true;

  let migrationPromise: Promise<void> | null = null;
  const ensureDbMigrated = async (): Promise<void> => {
    if (!shouldAutoMigrate) {
      return;
    }
    if (!migrationPromise) {
      migrationPromise = runMigrations(dbPool).catch((err) => {
        migrationPromise = null;
        throw err;
      });
    }
    return migrationPromise;
  };

  // --- Plan 1 Core Services ---
  const utilityGrid = deps.utilityGrid ?? new UtilityGridService(nowMs);
  const simulationEngine =
    deps.simulationEngine ??
    new CivicSimulationEngine({ initialTimeMs: Math.max(0, nowMs()) });
  const deliverableLifecycle =
    deps.deliverableLifecycle ?? new DeliverableLifecycleService();
  const shardRouter =
    deps.shardRouter ?? new PlazaShardRouter(deps.maxCitizensPerShard);

  // --- Plan 2 Services ---
  const runnerHub = deps.runnerHub ?? new RunnerSessionHub({ nowMs });
  const runnerDispatch =
    deps.runnerDispatch ??
    new RunnerDispatchService({
      hub: runnerHub,
      utilityGrid,
      cloudFallbackHandler: deps.cloudFallbackHandler,
      nowMs,
    });
  const proactiveTriggers =
    deps.proactiveTriggers ??
    new ProactiveBotTriggerScheduler(runnerDispatch);
  const gatekeeper =
    deps.gatekeeper ??
    new GatekeeperService(utilityGrid, {
      approvalSigningSecret,
      dbPool,
    });
  const enableStripeConnectEscrow =
    deps.enableStripeConnectEscrow ??
    process.env.ENABLE_STRIPE_CONNECT_ESCROW === 'true';
  const settlementLedger =
    deps.settlementLedger ??
    new SettlementLedgerService({
      enableStripeConnectEscrow,
      connectAdapter: deps.connectAdapter,
    });
  const treatyAuth =
    deps.treatyAuth ?? new TreatyAuthorizationService(gatekeeper);
  const commonsRegistry =
    deps.commonsRegistry ??
    new CommonsRegistryService(settlementLedger, { utilityGrid });
  const civicProposalService =
    deps.civicProposalService ?? new CivicProposalService({ utilityGrid });

  // --- Plan 3 Services ---
  const flowBlueprints =
    deps.flowBlueprints ??
    new FlowBlueprintService({
      gatekeeper,
      deliverables: deliverableLifecycle,
      commons: commonsRegistry,
      utilityGrid,
      dbPool,
    });
  const variantExperiments =
    deps.variantExperiments ??
    new VariantExperimentResolver(gatekeeper, { dbPool });
  const byokEncryptionKey =
    deps.byokEncryptionKey ??
    process.env.BOTWORLD_BYOK_ENCRYPTION_KEY ??
    approvalSigningSecret;
  const byokStripeAdapter =
    deps.byokStripeAdapter ??
    (process.env.BOTWORLD_LIVE_BYOK_STRIPE === 'true'
      ? new LiveByokStripeHttpAdapter({ encryptionKey: byokEncryptionKey })
      : new SandboxLoopbackByokStripeAdapter());
  const byokCheckout =
    deps.byokCheckout ??
    new ByokStripeCheckoutService(byokStripeAdapter, { dbPool });
  const crmPipeline =
    deps.crmPipeline ??
    new CrmPipelineService({
      deliverables: deliverableLifecycle,
      flowService: flowBlueprints,
      dbPool,
    });
  const showroomPublicHost =
    deps.showroomPublicHost ??
    process.env.SHOWROOM_PUBLIC_HOST ??
    DEFAULT_SHOWROOM_PUBLIC_HOST;
  const controlPlaneHost =
    deps.controlPlaneHost ??
    process.env.CONTROL_PLANE_HOST ??
    DEFAULT_CONTROL_PLANE_HOST;

  // --- Plan 4 Services ---
  const intelMediaBaseUrl =
    deps.intelMediaBaseUrl ??
    process.env.INTEL_MEDIA_BASE_URL ??
    DEFAULT_INTEL_MEDIA_BASE_URL;
  const intelMediaInternalToken =
    deps.intelMediaInternalToken ??
    process.env.INTEL_MEDIA_INTERNAL_TOKEN ??
    DEFAULT_INTEL_MEDIA_INTERNAL_TOKEN;
  const intelMediaClient =
    deps.intelMediaClient ??
    new IntelMediaClient({
      baseUrl: intelMediaBaseUrl,
      internalToken: intelMediaInternalToken,
      ...(deps.intelMediaFetch ? { fetchImpl: deps.intelMediaFetch } : {}),
    });
  const foundryPipeline =
    deps.foundryPipeline ??
    new FoundryDeliverablePipeline({
      intelClient: intelMediaClient,
      lifecycle: deliverableLifecycle,
      utilityGrid,
      gatekeeper,
    });
  const allowedRunnerOrigins = resolveAllowedRunnerOrigins(
    deps.allowedRunnerOrigins,
  );

  // --- Plan 5 Services ---
  const socialRegistry =
    deps.socialRegistry ??
    createDefaultSocialRegistry({
      ...(deps.socialFetch ? { fetchImpl: deps.socialFetch } : {}),
    });
  const socialCalendar =
    deps.socialCalendar ??
    new SocialCalendarService({
      registry: socialRegistry,
      gatekeeper,
      utilityGrid,
      nowMs,
    });
  const unifiedInbox =
    deps.unifiedInbox ??
    new UnifiedInboxService({
      registry: socialRegistry,
      gatekeeper,
      crm: crmPipeline,
      utilityGrid,
      nowMs,
    });
  const dncRegistry = deps.dncRegistry ?? new DncRegistryService();
  const leadDiscovery = deps.leadDiscovery ?? new LeadDiscoveryService();
  const emailVerification =
    deps.emailVerification ??
    new EmailVerificationService({
      dnc: dncRegistry,
      ...(deps.resolveEmailMx ? { resolveMx: deps.resolveEmailMx } : {}),
      sandboxMode:
        mode === 'memory-test' || process.env.BOTWORLD_SANDBOX_MODE === 'true',
    });
  const outboundGate =
    deps.outboundGate ??
    new OutboundGateValidator({
      dnc: dncRegistry,
      intelMediaBaseUrl,
      internalToken: intelMediaInternalToken,
    });
  const mailWebhookSecret =
    deps.mailWebhookSecret ??
    process.env.MAIL_WEBHOOK_SECRET ??
    (mode === 'memory-test' ? approvalSigningSecret : undefined);
  const mailRegistry =
    deps.mailRegistry ??
    createDefaultMailRegistry({
      dnc: dncRegistry,
      inbox: unifiedInbox,
      webhookSecret: mailWebhookSecret,
      nowMs,
    });
  const enableLiveAdsMutations =
    deps.enableLiveAdsMutations ??
    process.env.ENABLE_LIVE_ADS_MUTATIONS === 'true';
  const paidAds =
    deps.paidAds ??
    new PaidAdsSandboxAdapter({
      enableLiveMutations: enableLiveAdsMutations,
      nowMs,
    });
  const frontierExpansion =
    deps.frontierExpansion ?? new FrontierExpansionService();

  const federationNonceRepo: FederationNonceRepoLike =
    deps.federationNonceRepo ?? {
      async tryConsumeNonce(input, tx) {
        await ensureDbMigrated();
        const consumeInTx = async (client: DbClient): Promise<boolean> => {
          const ctxRes = await client.query<{ ws: string | null; occ: string | null }>(
            `
              SELECT
                NULLIF(current_setting('app.current_workspace_id', true), '') AS ws,
                NULLIF(current_setting('app.current_occupant_id', true), '') AS occ
            `,
          );
          const ws = ctxRes.rows[0]?.ws;
          const occ = ctxRes.rows[0]?.occ ?? 'federation-gateway';
          if (ws) {
            return SocialOutboundRepo.consumeFederationNonce(client, {
              sourceCityId: input.sourceCityId,
              nonce: input.nonce,
              workspaceId: ws,
              occupantId: occ,
              expiresAtMs: input.expiresAtMs,
              nowMs: input.nowMs,
            });
          }
          return withTenantContext(
            dbPool,
            { workspaceId: FEDERATION_PUBLIC_NONCE_WORKSPACE_ID, occupantId: occ },
            (tenantTx) =>
              SocialOutboundRepo.consumeFederationNonce(tenantTx, {
                sourceCityId: input.sourceCityId,
                nonce: input.nonce,
                workspaceId: FEDERATION_PUBLIC_NONCE_WORKSPACE_ID,
                occupantId: occ,
                expiresAtMs: input.expiresAtMs,
                nowMs: input.nowMs,
              }),
          );
        };

        if (tx) {
          return consumeInTx(tx);
        }
        return withTenantContext(
          dbPool,
          {
            workspaceId: FEDERATION_PUBLIC_NONCE_WORKSPACE_ID,
            occupantId: 'federation-gateway',
          },
          (tenantTx) =>
            SocialOutboundRepo.consumeFederationNonce(tenantTx, {
              sourceCityId: input.sourceCityId,
              nonce: input.nonce,
              workspaceId: FEDERATION_PUBLIC_NONCE_WORKSPACE_ID,
              occupantId: 'federation-gateway',
              expiresAtMs: input.expiresAtMs,
              nowMs: input.nowMs,
            }),
        );
      },
    };

  const federationGateway =
    deps.federationGateway ??
    new FederationGateway({
      cityId:
        deps.federationCityId ??
        process.env.FEDERATION_CITY_ID ??
        DEFAULT_FEDERATION_CITY_ID,
      trustedPeerSecrets: resolveTrustedPeerSecrets(
        deps.federationTrustedPeerSecrets,
      ),
      shardRouter,
      lifecycle: deliverableLifecycle,
      nonceRepo: federationNonceRepo,
    });

  const bmlOrchestrator =
    deps.bmlOrchestrator ??
    new BmlCampaignOrchestrator({
      intelClient: intelMediaClient,
      flowService: flowBlueprints,
      experimentResolver: variantExperiments,
      checkoutService: byokCheckout,
      socialCalendar,
      verifier: emailVerification,
      outboundGate,
      mailRegistry,
      lifecycle: deliverableLifecycle,
      utilityGrid,
      gatekeeper,
      treatyService: treatyAuth,
      ledgerService: settlementLedger,
    });

  const shardSignals = new Map<string, PublicPlazaSignalRecord[]>();
  const civicProposals: CivicProposalRecord[] = [];
  const approvalDecisions = new Map<string, ApprovalDecisionRecord>();
  let wsBroadcaster: WorldWsBroadcaster | null = null;

  const mcpRegistry = buildCrosswalkMcpTools({
    nowMs,
    getOccupantShard(occupantId: string) {
      return shardRouter.getOccupantShard(occupantId);
    },
    getShardOccupants(shardId: string) {
      return shardRouter.getShardOccupants(shardId);
    },
    listShardIds() {
      return shardRouter.listShardIds();
    },
    moveOrJoinOccupant(input) {
      const existing = shardRouter.getOccupant(input.occupantId);
      const currentShardId = shardRouter.getOccupantShard(input.occupantId);

      if (existing && currentShardId) {
        const nextShardId =
          input.shardId && input.shardId !== currentShardId
            ? shardRouter.teleportToShard(input.occupantId, input.shardId).shardId
            : currentShardId;
        shardRouter.updateTransform(input.occupantId, {
          x: input.x,
          y: input.y,
          z: input.z,
          rotY: input.rotY,
          stratum: input.stratum,
        });
        const citizen = shardRouter.getOccupant(input.occupantId);

        if (nextShardId !== currentShardId) {
          wsBroadcaster?.broadcastToShard(currentShardId, {
            type: 'citizen_left',
            shardId: currentShardId,
            occupantId: input.occupantId,
          });
          if (citizen) {
            wsBroadcaster?.broadcastToShard(nextShardId, {
              type: 'citizen_joined',
              shardId: nextShardId,
              citizen,
            });
          }
        } else {
          wsBroadcaster?.broadcastToShard(nextShardId, {
            type: 'citizen_moved',
            shardId: nextShardId,
            occupantId: input.occupantId,
            x: input.x,
            y: input.y,
            z: input.z,
            rotY: input.rotY,
            ...(input.stratum !== undefined ? { stratum: input.stratum } : {}),
          });
        }

        return {
          shardId: nextShardId,
          citizen,
        };
      }

      const joined = shardRouter.joinPlaza(
        {
          occupantId: input.occupantId,
          displayName: input.displayName ?? input.occupantId,
          kind: input.kind ?? 'FREE_AGENT_BOT',
          ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
          x: input.x,
          y: input.y,
          z: input.z,
          rotY: input.rotY,
          ...(input.stratum ? { stratum: input.stratum } : {}),
        },
        input.shardId,
      );

      const citizen = shardRouter.getOccupant(input.occupantId);
      if (citizen) {
        wsBroadcaster?.broadcastToShard(joined.shardId, {
          type: 'citizen_joined',
          shardId: joined.shardId,
          citizen,
        });
      }

      return {
        shardId: joined.shardId,
        citizen,
      };
    },
    listPublicSignals(shardId: string) {
      return shardSignals.get(shardId) ?? [];
    },
    recordPublicSignal(signal: PublicPlazaSignalRecord) {
      let bucket = shardSignals.get(signal.shardId);
      if (!bucket) {
        bucket = [];
        shardSignals.set(signal.shardId, bucket);
      }
      bucket.push(signal);
      if (bucket.length > MAX_SIGNALS_PER_SHARD) {
        bucket.splice(0, bucket.length - MAX_SIGNALS_PER_SHARD);
      }
    },
    onBlockedPublicWrite(event) {
      if (event.workspaceId) {
        utilityGrid.recordDraw({
          workspaceId: event.workspaceId,
          grid: 'SAFETY_SCRUB_PLANT',
          units: 1,
          quotaCap: DEFAULT_UTILITY_QUOTA_CAP,
        });
      }
    },
    async inspectDeliverable({ code, workspaceId, occupantId }) {
      await ensureDbMigrated();
      return withTenantContext(
        dbPool,
        { workspaceId, occupantId },
        async (tx) => {
          const deliverable = await DeliverablesRepo.getDeliverableByCode(tx, code);
          if (!deliverable) {
            return null;
          }
          const events = await DeliverablesRepo.listCustodyEvents(
            tx,
            deliverable.id,
          );
          return { deliverable, events };
        },
      );
    },
    async authorizeDeliverableVisa(input) {
      const visaId = input.visaId.trim();
      if (!UUID_RE.test(visaId)) {
        return {
          allowed: false,
          code: 'VISA_SCOPE_DENIED',
          reason: 'Invalid Visiting Bot Work Visa UUID.',
        };
      }

      const lookupWorkspaceId =
        input.callerWorkspaceId?.trim() || input.requestedWorkspaceId?.trim();
      if (!lookupWorkspaceId) {
        return {
          allowed: false,
          code: 'VISA_SCOPE_DENIED',
          reason: 'Work-visa deliverable inspection requires a workspace scope.',
        };
      }

      try {
        await ensureDbMigrated();
        const resolvedTargetWorkspaceId = await withTenantContext(
          dbPool,
          {
            workspaceId: lookupWorkspaceId,
            ...(input.occupantId ? { occupantId: input.occupantId } : {}),
          },
          async (tx) => {
            const visa = await VisasCommonsRepo.getWorkVisaById(tx, visaId);
            if (!visa) {
              return null;
            }
            return input.requestedWorkspaceId?.trim() || visa.hostWorkspaceId;
          },
        );

        if (!resolvedTargetWorkspaceId) {
          return {
            allowed: false,
            code: 'VISA_SCOPE_DENIED',
            reason: `Visiting Bot Work Visa ${visaId} was not found or is inaccessible.`,
          };
        }

        await withTenantContext(
          dbPool,
          {
            workspaceId: resolvedTargetWorkspaceId,
            ...(input.occupantId ? { occupantId: input.occupantId } : {}),
          },
          (tx) =>
            treatyAuth.assertVisaScopeOrThrow(tx, {
              visaId,
              botOccupantId: input.occupantId ?? '',
              hostWorkspaceId: resolvedTargetWorkspaceId,
              scope: 'deliverables.inspect',
              deliverableCode: input.code,
              nowMs: input.nowMs,
            }),
        );

        return {
          allowed: true,
          targetWorkspaceId: resolvedTargetWorkspaceId,
        };
      } catch (err) {
        const code =
          err && typeof err === 'object' && 'code' in err
            ? String((err as { code: unknown }).code)
            : 'VISA_SCOPE_DENIED';
        return {
          allowed: false,
          code,
          reason: err instanceof Error ? err.message : 'Visa denied',
        };
      }
    },
    async searchCommons(input) {
      await ensureDbMigrated();
      return withPublicCivicContext(dbPool, (tx) =>
        VisasCommonsRepo.listCommonsPublications(tx, {
          ...(input.kind ? { kind: input.kind } : {}),
          ...(input.query ? { search: input.query } : {}),
          limit: input.limit,
        }),
      );
    },
    async presentFederationPassport({ passport, preferredShardId, caller, nowMs: callNowMs }) {
      await ensureDbMigrated();
      const workspaceId =
        caller?.workspaceId?.trim() || FEDERATION_PUBLIC_NONCE_WORKSPACE_ID;
      const occupantId = caller?.occupantId?.trim() || passport.occupantId;
      return withTenantContext(
        dbPool,
        { workspaceId, occupantId },
        (tx) =>
          federationGateway.verifyAndAdmitPassport(passport, undefined, callNowMs, {
            tx,
            ...(preferredShardId ? { preferredShardId } : {}),
          }),
      );
    },
    async transferFederationDeliverable({
      manifest,
      targetWorkspaceId,
      occupantId,
      nowMs: callNowMs,
    }) {
      await ensureDbMigrated();
      return withTenantContext(
        dbPool,
        {
          workspaceId: targetWorkspaceId,
          ...(occupantId ? { occupantId } : {}),
        },
        async (tx) => {
          const imported = await federationGateway.importDeliverableManifest(
            tx,
            manifest,
            targetWorkspaceId,
            undefined,
            callNowMs,
            occupantId ? { actorOccupantId: occupantId } : undefined,
          );
          const custodyEvents = await DeliverablesRepo.listCustodyEvents(
            tx,
            imported.id,
          );
          return { deliverable: imported, custodyEvents };
        },
      );
    },
    recordCivicProposal(proposal: CivicProposalRecord) {
      civicProposals.push(proposal);
      if (civicProposals.length > MAX_PROPOSALS_BUFFER) {
        civicProposals.splice(0, civicProposals.length - MAX_PROPOSALS_BUFFER);
      }
    },
  });

  const authConfig: WorldAuthConfig = {
    mode,
    approvalSigningSecret,
    nowMs,
    resolvePrincipal: deps.resolvePrincipal,
    testTokens,
  };

  const app = Fastify({
    logger: deps.logger ?? false,
  });

  const worldContext: WorldServerContext = {
    mode,
    dbPool,
    utilityGrid,
    simulationEngine,
    deliverableLifecycle,
    shardRouter,
    mcpRegistry,
    approvalDecisions,
    civicProposals,

    runnerHub,
    runnerDispatch,
    proactiveTriggers,
    gatekeeper,
    settlementLedger,
    treatyAuth,
    commonsRegistry,
    civicProposalService,

    flowBlueprints,
    variantExperiments,
    byokCheckout,
    crmPipeline,

    intelMediaClient,
    foundryPipeline,

    socialRegistry,
    socialCalendar,
    unifiedInbox,
    dncRegistry,
    leadDiscovery,
    emailVerification,
    outboundGate,
    mailRegistry,
    paidAds,
    frontierExpansion,
    federationGateway,
    bmlOrchestrator,

    issueHumanSessionToken(input: IssueHumanSessionTokenInput): string {
      return issueHumanSessionToken(input, approvalSigningSecret);
    },
    issueAgentSessionToken(input: IssueAgentSessionTokenInput): string {
      return issueAgentSessionToken(input, approvalSigningSecret);
    },
    registerTestToken(
      token: string,
      principal: RegisteredTestTokenPrincipal,
    ): void {
      if (mode !== 'memory-test') {
        throw new Error('registerTestToken is only permitted in memory-test mode');
      }
      const trimmed = token.trim();
      if (!trimmed) {
        throw new Error('registerTestToken requires a non-empty token string');
      }
      testTokens.set(trimmed, principal);
    },
    ensureDbMigrated,
    broadcastToShard(shardId: string, frame: ServerWorldFrame): void {
      wsBroadcaster?.broadcastToShard(shardId, frame);
    },
  };

  app.decorate('world', worldContext);

  app.get('/healthz', async () => {
    const telemetry = deps.telemetryProvider
      ? deps.telemetryProvider()
      : { conversionVelocityRatio: 1.0, upstreamErrorRate: 0.0 };
    const tick = simulationEngine.stepTick(0, telemetry);
    return {
      status: 'ok',
      mode,
      weather: tick.weather,
      activeShards: shardRouter.listShardIds(),
    };
  });

  // --- Register WebSocket & MCP Gateways ---
  const broadcaster = await registerWorldWsRoutes(app, shardRouter);
  wsBroadcaster = broadcaster;
  await registerRunnerWsRoutes(app, runnerHub);
  await registerMcpRoutes(app, { registry: mcpRegistry, authConfig });

  // --- Register Plan 1 & Plan 2 REST / Webhook Routes ---
  await registerApprovalRoutes(app, {
    authConfig,
    decisions: approvalDecisions,
    gatekeeper,
    dbPool,
    ensureDbMigrated,
  });
  await registerDeliverableRoutes(app, {
    dbPool,
    ensureDbMigrated,
    authConfig,
  });
  await registerStripeConnectWebhookRoutes(app, {
    dbPool,
    ensureDbMigrated,
    webhookSecret: deps.stripeConnectWebhookSecret,
    nowSec: () => Math.floor(nowMs() / 1000),
  });
  await registerIntercompanyAndLedgerRoutes(app, {
    dbPool,
    ensureDbMigrated,
    authConfig,
    gatekeeper,
    ledger: settlementLedger,
    treaties: treatyAuth,
    commons: commonsRegistry,
    civicProposals: civicProposalService,
    nowMs,
  });

  // --- Register Plan 3 Routes (Isolated Showroom, BYOK Checkout -> CRM Handoff, Flows & CRM) ---
  await registerIsolatedShowroomRoutes(app, {
    dbPool,
    ensureDbMigrated,
    showroomPublicHost,
    controlPlaneHost,
    flowService: flowBlueprints,
    commons: commonsRegistry,
    ledger: settlementLedger,
    deliverables: deliverableLifecycle,
    authConfig,
    nowMs,
  });
  await registerByokCheckoutRoutes(app, {
    dbPool,
    ensureDbMigrated,
    authConfig,
    checkoutService: byokCheckout,
    byokEncryptionKey,
    nowMs,
    nowSec: () => Math.floor(nowMs() / 1000),
    onOrderPaid: async ({ workspaceId, orderId }) => {
      await ensureDbMigrated();
      await withTenantContext(
        dbPool,
        { workspaceId, occupantId: 'system-checkout-webhook' },
        (tx) =>
          crmPipeline.completeCheckoutToFulfillmentHandoff(tx, {
            workspaceId,
            orderId,
            actorOccupantId: 'system-checkout-webhook',
            nowMs: nowMs(),
          }),
      );
    },
  });
  await registerFlowsAndCrmRoutes(app, {
    dbPool,
    ensureDbMigrated,
    authConfig,
    flowService: flowBlueprints,
    experimentResolver: variantExperiments,
    crmService: crmPipeline,
    nowMs,
  });

  // --- Register Plan 4 Routes (Intel-Media & Avatar Depth Mesh) ---
  await registerIntelMediaRoutes(app, {
    authConfig,
    dbPool,
    ensureDbMigrated,
    intelClient: intelMediaClient,
    pipeline: foundryPipeline,
    gatekeeper,
    allowedRunnerOrigins,
    utilityGrid,
    nowMs,
  });

  // --- Register Plan 5 Routes (Social, Outbound, Paid Ads Sandbox, Federation) ---
  await registerSocialRoutes(app, {
    authConfig,
    calendarService: socialCalendar,
    inboxService: unifiedInbox,
    ensureDbMigrated,
    nowMs,
  });
  await registerOutboundRoutes(app, {
    authConfig,
    dnc: dncRegistry,
    discovery: leadDiscovery,
    verifier: emailVerification,
    outboundGate,
    mailRegistry,
    ensureDbMigrated,
    utilityGrid: {
      recordDraw(input) {
        utilityGrid.recordDraw({
          workspaceId: input.workspaceId,
          grid: input.grid,
          units: input.units,
          quotaCap: input.quotaCap ?? DEFAULT_UTILITY_QUOTA_CAP,
        });
      },
    },
    gatekeeper: {
      async authorizeOrThrow(input: {
        workspaceId: string;
        actorOccupantId: string;
        actorKind: OccupantKind;
        action: string;
        approvalGrantId?: string;
      }) {
        await ensureDbMigrated();
        await gatekeeper.authorizeOrThrow({
          workspaceId: input.workspaceId,
          actorOccupantId: input.actorOccupantId,
          actionKey: input.action,
          summary: `Authorize outbound action ${input.action}`,
          ...(input.approvalGrantId
            ? { approvalGrantId: input.approvalGrantId }
            : {}),
          nowMs: nowMs(),
        });
        return { allowed: true };
      },
    },
  });
  await registerAdsRoutes(app, {
    authConfig,
    adsAdapter: paidAds,
    gatekeeper,
    dbPool,
    ensureDbMigrated,
    enableLiveMutations: enableLiveAdsMutations,
  });
  await registerFederationRoutes(app, {
    authConfig,
    dbPool,
    ensureDbMigrated,
    frontierExpansion,
    federationGateway,
    nowMs,
  });

  let tickTimer: ReturnType<typeof setInterval> | null = null;
  if (deps.civicTickIntervalMs && deps.civicTickIntervalMs > 0) {
    const dtMs = deps.civicTickIntervalMs;
    const telemetryProvider =
      deps.telemetryProvider ??
      (() => ({ conversionVelocityRatio: 1.0, upstreamErrorRate: 0.0 }));
    tickTimer = setInterval(() => {
      const tick = simulationEngine.stepTick(dtMs, telemetryProvider());
      broadcaster.broadcastCivicTick(tick);
      void proactiveTriggers.evaluateTick({ nowMs: nowMs() }).catch(() => {});
    }, dtMs);
    tickTimer.unref?.();
  }

  app.addHook('onClose', async () => {
    if (tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    if (closeDbPoolOnShutdown) {
      await dbPool.end();
    }
  });

  return app;
}

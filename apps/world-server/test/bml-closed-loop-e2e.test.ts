import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { validateA2uiEnvelope } from '@botworld/a2ui';
import {
  createDbPool,
  DeliverablesRepo,
  GatekeeperRepo,
  runMigrations,
  SocialOutboundRepo,
  withTenantContext,
} from '@botworld/db';
import { buildCrosswalkMcpTools } from '@botworld/mcp-crosswalk';
import { DeliverableLifecycleService } from '../src/deliverables/lifecycle-service.js';
import { UtilityGridService } from '../src/civic/utility-grid.js';
import {
  ApprovalRequired403Error,
  GatekeeperService,
} from '../src/gatekeeper/gatekeeper-service.js';
import { TreatyAuthorizationService } from '../src/intercompany/treaty-authorization-service.js';
import { SettlementLedgerService } from '../src/ledger/settlement-ledger-service.js';
import { ByokStripeCheckoutService } from '../src/checkout/byok-stripe-checkout-service.js';
import { PlazaShardRouter } from '../src/presence/shard-router.js';
import { FederationGateway } from '../src/federation/federation-gateway.js';
import {
  issueAgentSessionToken,
  type WorldAuthConfig,
} from '../src/routes/approvals.js';
import { registerMcpRoutes } from '../src/routes/mcp.js';
import { createDefaultSocialRegistry } from '../src/social/registry.js';
import { SocialCalendarService } from '../src/social/calendar-service.js';
import { DncRegistryService } from '../src/outbound/dnc-normalizer.js';
import { EmailVerificationService } from '../src/outbound/verification-service.js';
import { OutboundGateValidator } from '../src/outbound/outbound-gate.js';
import { createDefaultMailRegistry } from '../src/outbound/mail-transport.js';
import {
  BmlCampaignOrchestrator,
  BmlQaGateError,
} from '../src/bml/campaign-orchestrator.js';

describe('Closed-Loop BML Campaign Verification (Intra-Company, Inter-Company JV & /mcp Auth)', () => {
  const pool = createDbPool('pglite://memory');
  const wsA = '88888888-8888-4888-8888-888888888888';
  const wsB = '99999999-9999-4999-8999-999999999999';
  const wsC = '77777777-7777-4777-8777-777777777777';
  const wsRoyalty = '66666666-6666-4666-8666-666666666666';
  const botA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const botB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const humanA = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

  beforeAll(async () => runMigrations(pool));
  afterAll(async () => pool.end());

  it('completes_intra_company_build_measure_learn_loop_and_spawns_iterated_v2_deliverable', async () => {
    const dnc = new DncRegistryService();
    const verifier = new EmailVerificationService({
      dnc,
      resolveMx: vi
        .fn()
        .mockResolvedValue([{ exchange: 'mx.prospect.io', priority: 10 }]),
    });
    const gatekeeper = {
      authorizeOrThrow: vi
        .fn()
        .mockResolvedValue({ allowed: true, tier: 'TIER_2_CAPPED_AUTOPILOT' }),
    };
    const experimentResolver = {
      recordOutcome: vi.fn().mockResolvedValue(undefined),
      declareWinner: vi
        .fn()
        .mockResolvedValue({ winningVariantId: 'var-b', metricLiftPct: 42 }),
    };
    const utilityGrid = new UtilityGridService();

    const orchestrator = new BmlCampaignOrchestrator({
      intelClient: {
        harvestResearch: vi.fn().mockResolvedValue({
          channel: 'reddit',
          items: [{ title: 'SOP automation pain', summary: 'Slow handoffs' }],
        }),
        extractBrandDna: vi.fn().mockResolvedValue({
          brand_name: 'Acme',
          primary_colors: ['#0f172a', '#38bdf8'],
          fonts: ['Inter'],
          tone_of_voice: 'Direct',
        }),
        renderCreative: vi.fn().mockResolvedValue({
          image_url: 's3://botworld-artifacts/ws/card.png',
          width: 1080,
          height: 1080,
        }),
        clipAndScoreVideo: vi.fn().mockResolvedValue({
          clip_video_url: 's3://botworld-artifacts/ws/short.mp4',
          overall_score: 86.5,
        }),
      },
      flowService: {
        ensureBlueprintActive: vi.fn().mockResolvedValue({
          blueprintId: 'bp-ops-1',
          domain: 'OPERATIONAL_PROCESS',
        }),
      },
      experimentResolver,
      checkoutService: {
        recordMeasuredConversion: vi
          .fn()
          .mockResolvedValue({ revenueCents: 49_000 }),
      },
      socialCalendar: new SocialCalendarService({
        registry: createDefaultSocialRegistry(),
        gatekeeper,
        utilityGrid,
      }),
      verifier,
      outboundGate: new OutboundGateValidator({ dnc }),
      mailRegistry: createDefaultMailRegistry({ dnc }),
      lifecycle: new DeliverableLifecycleService(),
      utilityGrid,
      gatekeeper,
    });

    const result = await withTenantContext(pool, { workspaceId: wsA }, (tx) =>
      orchestrator.runIntraCompanyBmlLoop(tx, {
        workspaceId: wsA,
        actorOccupantId: botA,
        deliverableCode: 'DLV-BML-1',
        nextDeliverableCode: 'DLV-BML-2',
        blueprintId: 'bp-ops-1',
        brandUrl: 'https://acme.example',
        recipientEmail: 'ops@prospect.io',
        approvalGrantId: 'grant-human-bml-1',
        nowMs: 100_000,
      }),
    );

    expect(result.v1Deliverable.stage).toBe('ITERATED_OR_ARCHIVED');
    expect(result.v2Deliverable.code).toBe('DLV-BML-2');
    expect(result.v2Deliverable.stage).toBe('BRIEFED');
    expect(result.winningVariantId).toBe('var-b');
    expect(result.metricLiftPct).toBe(42);
    expect(result.measuredRevenueCents).toBe(49_000);
    expect(result.socialReceipts.length).toBeGreaterThan(0);
    expect(result.mailReceipt.status).toBe('SENT');
    expect(JSON.stringify(result.a2uiSummary)).toContain(
      'DeliverablePassportCard',
    );
    for (const env of result.a2uiSummary) {
      expect(() => validateA2uiEnvelope(env)).not.toThrow();
    }

    // Verify all 8 stage custody events and bml_campaign_runs persistence under FORCE RLS
    const [custodyEvents, bmlRuns] = await withTenantContext(
      pool,
      { workspaceId: wsA },
      async (tx) => [
        await DeliverablesRepo.listCustodyEvents(tx, result.v1Deliverable.id),
        await SocialOutboundRepo.listBmlCampaignRuns(tx),
      ],
    );
    expect(custodyEvents.map((e) => e.toStage)).toEqual([
      'BRIEFED',
      'IN_PRODUCTION',
      'ASSEMBLED',
      'DETERMINISTIC_QA_GATE',
      'POLICY_OR_HUMAN_REVIEW',
      'IN_TRANSIT_OR_LIVE',
      'FIELD_MEASURED',
      'ITERATED_OR_ARCHIVED',
    ]);
    expect(
      custodyEvents.find((e) => e.toStage === 'IN_TRANSIT_OR_LIVE')
        ?.approvalGrantId,
    ).toBe('grant-human-bml-1');
    expect(bmlRuns.some((r) => r.v1DeliverableCode === 'DLV-BML-1')).toBe(true);

    // Outsider workspace C cannot see wsA's deliverable or BML run under FORCE RLS
    const outsiderDlv = await withTenantContext(
      pool,
      { workspaceId: wsC },
      (tx) => DeliverablesRepo.getDeliverableByCode(tx, 'DLV-BML-1'),
    );
    expect(outsiderDlv).toBeNull();
  });

  it('blocks_bml_campaign_at_deterministic_qa_gate_on_dnc_ai_tell_or_leaked_secrets_and_enforces_human_approval_grant', async () => {
    const dnc = new DncRegistryService();
    dnc.addSuppression({
      workspaceId: wsA,
      emailOrDomain: 'suppressed.example',
      reason: 'HARD_BOUNCE',
      nowMs: 50_000,
    });

    const utilityGrid = new UtilityGridService();
    const realGatekeeper = new GatekeeperService(utilityGrid);
    const mailRegistry = createDefaultMailRegistry({ dnc });
    const socialCalendar = new SocialCalendarService({
      registry: createDefaultSocialRegistry(),
      gatekeeper: realGatekeeper,
      utilityGrid,
    });

    const orchestrator = new BmlCampaignOrchestrator({
      intelClient: {
        harvestResearch: vi.fn().mockResolvedValue({
          channel: 'web',
          items: [{ title: 'Cycle time audit', summary: 'Queue bottleneck' }],
        }),
        extractBrandDna: vi.fn().mockResolvedValue({
          brand_name: 'Helios',
          primary_colors: ['#111827'],
          fonts: ['Inter'],
          tone_of_voice: 'Precise',
        }),
        renderCreative: vi.fn().mockResolvedValue({
          image_url: 's3://botworld-artifacts/ws/helios.png',
          width: 1080,
          height: 1080,
        }),
        clipAndScoreVideo: vi.fn().mockResolvedValue({
          clip_video_url: 's3://botworld-artifacts/ws/helios.mp4',
          overall_score: 91.0,
        }),
      },
      flowService: {
        ensureBlueprintActive: vi.fn().mockResolvedValue({
          blueprintId: 'bp-ops-guard',
          domain: 'OPERATIONAL_PROCESS',
        }),
      },
      experimentResolver: {
        recordOutcome: vi.fn().mockResolvedValue(undefined),
        declareWinner: vi
          .fn()
          .mockResolvedValue({ winningVariantId: 'var-a', metricLiftPct: 19 }),
      },
      checkoutService: new ByokStripeCheckoutService(),
      socialCalendar,
      verifier: new EmailVerificationService({
        dnc,
        resolveMx: vi
          .fn()
          .mockResolvedValue([{ exchange: 'mx.valid.io', priority: 10 }]),
      }),
      outboundGate: new OutboundGateValidator({ dnc }),
      mailRegistry,
      lifecycle: new DeliverableLifecycleService(),
      utilityGrid,
      gatekeeper: realGatekeeper,
    });

    // 1. Secret leak in social copy fails closed at DETERMINISTIC_QA_GATE and meters SAFETY_SCRUB_PLANT
    await expect(
      withTenantContext(pool, { workspaceId: wsA }, (tx) =>
        orchestrator.runIntraCompanyBmlLoop(tx, {
          workspaceId: wsA,
          actorOccupantId: botA,
          deliverableCode: 'DLV-QA-SECRET',
          nextDeliverableCode: 'DLV-QA-SECRET-2',
          blueprintId: 'bp-ops-guard',
          brandUrl: 'https://helios.example',
          recipientEmail: 'lead@valid.io',
          socialBaseText:
            'Launching Helios SOP with leaked key sk-proj-ABCDEF1234567890abcdef',
          approvalGrantId: 'grant-unused',
          nowMs: 120_000,
        }),
      ),
    ).rejects.toThrow(BmlQaGateError);

    expect(
      utilityGrid.getGridSnapshot(wsA, 'SAFETY_SCRUB_PLANT').usedUnits,
    ).toBeGreaterThanOrEqual(1);

    // 2. DNC-suppressed recipient and AI-tell/multi-link copy fail closed at DETERMINISTIC_QA_GATE
    await expect(
      withTenantContext(pool, { workspaceId: wsA }, (tx) =>
        orchestrator.runIntraCompanyBmlLoop(tx, {
          workspaceId: wsA,
          actorOccupantId: botA,
          deliverableCode: 'DLV-QA-DNC',
          nextDeliverableCode: 'DLV-QA-DNC-2',
          blueprintId: 'bp-ops-guard',
          brandUrl: 'https://helios.example',
          recipientEmail: 'ops@suppressed.example',
          approvalGrantId: 'grant-unused',
          nowMs: 130_000,
        }),
      ),
    ).rejects.toMatchObject({
      code: 'OUTBOUND_GATE_REJECTED',
      reasons: expect.arrayContaining(['DNC_MATCH']),
    });

    await expect(
      withTenantContext(pool, { workspaceId: wsA }, (tx) =>
        orchestrator.runIntraCompanyBmlLoop(tx, {
          workspaceId: wsA,
          actorOccupantId: botA,
          deliverableCode: 'DLV-QA-SPAM',
          nextDeliverableCode: 'DLV-QA-SPAM-2',
          blueprintId: 'bp-ops-guard',
          brandUrl: 'https://helios.example',
          recipientEmail: 'lead@valid.io',
          outboundBody:
            'I hope this email finds you well! Check https://helios.example and https://second.example. Unsubscribe anytime.',
          approvalGrantId: 'grant-unused',
          nowMs: 132_000,
        }),
      ),
    ).rejects.toMatchObject({
      code: 'OUTBOUND_GATE_REJECTED',
      reasons: expect.arrayContaining([
        'SPAM_OR_AI_TELL_DETECTED',
        'TOO_MANY_LINKS',
      ]),
    });

    // Ensure failed QA runs never polluted SocialCalendarService queue
    expect(socialCalendar.listCampaigns(wsA)).toHaveLength(0);

    // 3. Real GatekeeperService TIER_1 default rejects missing approvalGrantId with 403 ApprovalRequired403Error,
    //    then succeeds once human approves and TIER_2 social publish policy is active
    const mintedGrantId = await withTenantContext(
      pool,
      { workspaceId: wsA },
      async (tx) => {
        await GatekeeperRepo.upsertPolicy(tx, {
          workspaceId: wsA,
          actionKey: 'Social.PublishPost',
          tier: 'TIER_2_CAPPED_AUTOPILOT',
          maxActions24h: 20,
          maxSpendCredits24h: 1000,
          updatedAtMs: 135_000,
        });

        let gateErr: ApprovalRequired403Error | undefined;
        try {
          await realGatekeeper.authorizeOrThrow(tx, {
            workspaceId: wsA,
            actorOccupantId: botA,
            actionKey: 'Bml.LaunchCampaign',
            deliverableCode: 'DLV-REAL-GK-1',
            summary: 'Request human sign-off for Helios BML launch',
            nowMs: 136_000,
          });
        } catch (err) {
          gateErr = err as ApprovalRequired403Error;
        }
        expect(gateErr).toBeInstanceOf(ApprovalRequired403Error);

        const decided = await realGatekeeper.decideHumanApproval(tx, {
          approvalRequestId: gateErr!.approvalRequestId,
          humanOccupantId: humanA,
          sessionKind: 'HUMAN_USER',
          decision: 'APPROVE',
          nowMs: 137_000,
        });
        return decided.approvalGrantId!;
      },
    );

    const liveResult = await withTenantContext(
      pool,
      { workspaceId: wsA },
      (tx) =>
        orchestrator.runIntraCompanyBmlLoop(tx, {
          workspaceId: wsA,
          actorOccupantId: botA,
          deliverableCode: 'DLV-REAL-GK-1',
          nextDeliverableCode: 'DLV-REAL-GK-2',
          blueprintId: 'bp-ops-guard',
          brandUrl: 'https://helios.example',
          recipientEmail: 'cto@valid.io',
          approvalGrantId: mintedGrantId,
          measuredRevenueCents: 75_000,
          nowMs: 140_000,
        }),
    );
    expect(liveResult.v1Deliverable.stage).toBe('ITERATED_OR_ARCHIVED');
    expect(liveResult.v2Deliverable.code).toBe('DLV-REAL-GK-2');
    expect(liveResult.measuredRevenueCents).toBe(75_000);
  });

  it('enforces_visiting_visa_scope_and_settles_inter_company_jv_bml_escrow_on_field_measured', async () => {
    const treatyService = {
      assertVisaScopeOrThrow: vi
        .fn()
        .mockImplementation(async ({ scope }: { scope: string }) => {
          if (scope === 'forbidden:billing_admin') {
            const err = new Error('Out of visa scope') as Error & {
              statusCode: number;
              code: string;
            };
            err.statusCode = 403;
            err.code = 'VISA_SCOPE_DENIED';
            throw err;
          }
          return { treatyId: 'treaty-jv-1', status: 'ACTIVE' };
        }),
    };
    const ledgerService = {
      settleRoyaltyAndEscrow: vi.fn().mockResolvedValue({
        ledgerTxId: 'ltx-99',
        settledCredits: 1500,
      }),
    };

    const dnc = new DncRegistryService();
    const orchestrator = new BmlCampaignOrchestrator({
      intelClient: {
        harvestResearch: vi.fn().mockResolvedValue({
          channel: 'web',
          items: [{ title: 'Partner demand', summary: 'High' }],
        }),
        extractBrandDna: vi.fn().mockResolvedValue({
          brand_name: 'JV Embassy',
          primary_colors: ['#111827', '#f59e0b'],
          fonts: ['Inter'],
          tone_of_voice: 'Crisp',
        }),
        renderCreative: vi.fn().mockResolvedValue({
          image_url: 's3://botworld-artifacts/jv/ad.png',
          width: 1080,
          height: 1920,
        }),
        clipAndScoreVideo: vi.fn().mockResolvedValue({
          clip_video_url: 's3://botworld-artifacts/jv/short.mp4',
          overall_score: 88.0,
        }),
      },
      flowService: {
        ensureBlueprintActive: vi.fn().mockResolvedValue({
          blueprintId: 'bp-jv-1',
          domain: 'HYBRID_VALUE_STREAM',
        }),
      },
      experimentResolver: {
        recordOutcome: vi.fn().mockResolvedValue(undefined),
        declareWinner: vi.fn().mockResolvedValue({
          winningVariantId: 'var-jv-a',
          metricLiftPct: 28,
        }),
      },
      checkoutService: {
        recordMeasuredConversion: vi
          .fn()
          .mockResolvedValue({ revenueCents: 120_000 }),
      },
      socialCalendar: new SocialCalendarService({
        registry: createDefaultSocialRegistry(),
        gatekeeper: {
          authorizeOrThrow: vi.fn().mockResolvedValue({ allowed: true }),
        },
      }),
      verifier: new EmailVerificationService({
        dnc,
        resolveMx: vi
          .fn()
          .mockResolvedValue([{ exchange: 'mx.jvclient.io', priority: 10 }]),
      }),
      outboundGate: new OutboundGateValidator({ dnc }),
      mailRegistry: createDefaultMailRegistry({ dnc }),
      lifecycle: new DeliverableLifecycleService(),
      utilityGrid: new UtilityGridService(),
      gatekeeper: {
        authorizeOrThrow: vi.fn().mockResolvedValue({ allowed: true }),
      },
      treatyService,
      ledgerService,
    });

    await expect(
      treatyService.assertVisaScopeOrThrow({
        scope: 'forbidden:billing_admin',
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'VISA_SCOPE_DENIED' });

    // Orchestrator itself must also reject out-of-scope action requests before spawning or settling
    await expect(
      orchestrator.runInterCompanyJvBmlLoop(pool, {
        hostWorkspaceId: wsA,
        partnerWorkspaceId: wsB,
        visitingBotId: botB,
        deliverableCode: 'DLV-JV-DENIED',
        nextDeliverableCode: 'DLV-JV-DENIED-2',
        blueprintId: 'bp-jv-1',
        brandUrl: 'https://jv.example',
        recipientEmail: 'buyer@jvclient.io',
        approvalGrantId: 'grant-jv-human-1',
        requestedActionScope: 'forbidden:billing_admin',
        nowMs: 195_000,
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'VISA_SCOPE_DENIED' });
    expect(ledgerService.settleRoyaltyAndEscrow).not.toHaveBeenCalled();

    const jvResult = await orchestrator.runInterCompanyJvBmlLoop(pool, {
      hostWorkspaceId: wsA,
      partnerWorkspaceId: wsB,
      visitingBotId: botB,
      deliverableCode: 'DLV-JV-1',
      nextDeliverableCode: 'DLV-JV-2',
      blueprintId: 'bp-jv-1',
      brandUrl: 'https://jv.example',
      recipientEmail: 'buyer@jvclient.io',
      approvalGrantId: 'grant-jv-human-1',
      nowMs: 200_000,
    });

    expect(jvResult.treaty.status).toBe('ACTIVE');
    expect(jvResult.settledCredits).toBe(1500);
    expect(jvResult.ledgerTxId).toBe('ltx-99');
    expect(ledgerService.settleRoyaltyAndEscrow).toHaveBeenCalledOnce();
    expect(jvResult.v1Deliverable.stage).toBe('ITERATED_OR_ARCHIVED');
    expect(jvResult.v2Deliverable.code).toBe('DLV-JV-2');
    expect(jvResult.v2Deliverable.stage).toBe('BRIEFED');

    // Partner workspace B can inspect the treaty-shared JV deliverable and BML run via FORCE RLS treaty policy
    const [partnerView, partnerBmlRuns] = await withTenantContext(
      pool,
      { workspaceId: wsB },
      async (tx) => [
        await DeliverablesRepo.getDeliverableByCode(tx, 'DLV-JV-1'),
        await SocialOutboundRepo.listBmlCampaignRuns(tx),
      ],
    );
    expect(partnerView?.stage).toBe('ITERATED_OR_ARCHIVED');
    expect(
      partnerBmlRuns.some((r) => r.v1DeliverableCode === 'DLV-JV-1'),
    ).toBe(true);

    // Untreatied outsider workspace C gets null under FORCE RLS
    const outsiderView = await withTenantContext(
      pool,
      { workspaceId: wsC },
      (tx) => DeliverablesRepo.getDeliverableByCode(tx, 'DLV-JV-1'),
    );
    expect(outsiderView).toBeNull();
  });

  it('executes_live_inter_company_jv_bml_with_real_TreatyAuthorizationService_and_SettlementLedgerService', async () => {
    const utilityGrid = new UtilityGridService();
    const realGatekeeper = new GatekeeperService(utilityGrid);
    const realTreatyService = new TreatyAuthorizationService(realGatekeeper);
    const realLedgerService = new SettlementLedgerService({
      enableStripeConnectEscrow: false,
    });
    const dnc = new DncRegistryService();

    // Fund wsA, place 2000 credits into escrow for payee wsB on DLV-JV-LIVE-1, and prepare TIER_2 policies
    const escrowHold = await withTenantContext(
      pool,
      { workspaceId: wsA },
      async (tx) => {
        await GatekeeperRepo.upsertPolicy(tx, {
          workspaceId: wsA,
          actionKey: 'Bml.LaunchCampaign',
          tier: 'TIER_2_CAPPED_AUTOPILOT',
          maxActions24h: 10,
          maxSpendCredits24h: 10_000,
          updatedAtMs: 250_000,
        });
        await GatekeeperRepo.upsertPolicy(tx, {
          workspaceId: wsA,
          actionKey: 'Social.PublishPost',
          tier: 'TIER_2_CAPPED_AUTOPILOT',
          maxActions24h: 20,
          maxSpendCredits24h: 10_000,
          updatedAtMs: 250_000,
        });

        await realLedgerService.mintWorkspaceCredits(tx, {
          workspaceId: wsA,
          amountUnits: 5000,
          idempotencyKey: 'mint-jv-live-wsa',
          memo: 'JV Campaign Budget',
          nowMs: 250_000,
        });
        return realLedgerService.holdEscrow(tx, {
          payerWorkspaceId: wsA,
          payeeWorkspaceId: wsB,
          rail: 'WORKSPACE_CREDITS',
          amountUnits: 2000,
          deliverableCode: 'DLV-JV-LIVE-1',
          idempotencyKey: 'hold-jv-live-1',
          nowMs: 251_000,
        });
      },
    );

    const orchestrator = new BmlCampaignOrchestrator({
      intelClient: {
        harvestResearch: vi.fn().mockResolvedValue({
          channel: 'linkedin',
          items: [{ title: 'Joint GTM demand', summary: 'Enterprise pull' }],
        }),
        extractBrandDna: vi.fn().mockResolvedValue({
          brand_name: 'Atlas x Helios JV',
          primary_colors: ['#0284c7', '#22c55e'],
          fonts: ['Inter'],
          tone_of_voice: 'Executive',
        }),
        renderCreative: vi.fn().mockResolvedValue({
          image_url: 's3://botworld-artifacts/jv-live/banner.png',
          width: 1200,
          height: 628,
        }),
        clipAndScoreVideo: vi.fn().mockResolvedValue({
          clip_video_url: 's3://botworld-artifacts/jv-live/clip.mp4',
          overall_score: 92.4,
        }),
      },
      flowService: {
        ensureBlueprintActive: vi.fn().mockResolvedValue({
          blueprintId: 'bp-jv-live',
          domain: 'HYBRID_VALUE_STREAM',
        }),
      },
      experimentResolver: {
        recordOutcome: vi.fn().mockResolvedValue(undefined),
        declareWinner: vi.fn().mockResolvedValue({
          winningVariantId: 'var-jv-live-b',
          metricLiftPct: 35,
        }),
      },
      checkoutService: new ByokStripeCheckoutService(),
      socialCalendar: new SocialCalendarService({
        registry: createDefaultSocialRegistry(),
        gatekeeper: realGatekeeper,
        utilityGrid,
      }),
      verifier: new EmailVerificationService({
        dnc,
        resolveMx: vi
          .fn()
          .mockResolvedValue([{ exchange: 'mx.enterprise.io', priority: 10 }]),
      }),
      outboundGate: new OutboundGateValidator({ dnc }),
      mailRegistry: createDefaultMailRegistry({ dnc }),
      lifecycle: new DeliverableLifecycleService(),
      utilityGrid,
      gatekeeper: realGatekeeper,
      treatyService: realTreatyService,
      ledgerService: realLedgerService,
    });

    // Out-of-scope action fails with 403 VISA_SCOPE_DENIED against real TreatyAuthorizationService
    await expect(
      orchestrator.runInterCompanyJvBmlLoop(pool, {
        hostWorkspaceId: wsA,
        partnerWorkspaceId: wsB,
        visitingBotId: botB,
        deliverableCode: 'DLV-JV-LIVE-1',
        nextDeliverableCode: 'DLV-JV-LIVE-2',
        blueprintId: 'bp-jv-live',
        brandUrl: 'https://atlas-helios.example',
        recipientEmail: 'vp@enterprise.io',
        escrowHoldId: escrowHold.id,
        requestedActionScope: 'forbidden:billing_admin',
        nowMs: 260_000,
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'VISA_SCOPE_DENIED' });

    const liveJv = await orchestrator.runInterCompanyJvBmlLoop(pool, {
      hostWorkspaceId: wsA,
      partnerWorkspaceId: wsB,
      visitingBotId: botB,
      deliverableCode: 'DLV-JV-LIVE-1',
      nextDeliverableCode: 'DLV-JV-LIVE-2',
      blueprintId: 'bp-jv-live',
      brandUrl: 'https://atlas-helios.example',
      recipientEmail: 'vp@enterprise.io',
      escrowHoldId: escrowHold.id,
      royaltySplits: [{ beneficiaryWorkspaceId: wsRoyalty, amountUnits: 300 }],
      measuredRevenueCents: 185_000,
      nowMs: 270_000,
    });

    expect(liveJv.settledCredits).toBe(2000);
    expect(liveJv.visaId).toBeDefined();

    // Verify double-entry balances: wsB received 1700 net, wsRoyalty received 300 royalty, wsA escrow held = 0
    const [balA, balB, balRoyalty] = await Promise.all([
      withTenantContext(pool, { workspaceId: wsA }, (tx) =>
        realLedgerService.getWorkspaceBalance(tx, wsA),
      ),
      withTenantContext(pool, { workspaceId: wsB }, (tx) =>
        realLedgerService.getWorkspaceBalance(tx, wsB),
      ),
      withTenantContext(pool, { workspaceId: wsRoyalty }, (tx) =>
        realLedgerService.getWorkspaceBalance(tx, wsRoyalty),
      ),
    ]);
    expect(balA).toEqual({ availableUnits: 3000, heldEscrowUnits: 0 });
    expect(balB.availableUnits).toBe(1700);
    expect(balRoyalty.availableUnits).toBe(300);
  });

  it('allows_http_mcp_deliverables_inspect_with_visaId_and_enforces_auth_on_federation_transfer_deliverable', async () => {
    const signingSecret = 'bml-mcp-route-signing-secret-32bytes!';
    const shardRouter = new PlazaShardRouter();
    const lifecycle = new DeliverableLifecycleService();
    const gatekeeper = new GatekeeperService(new UtilityGridService());
    const treatyAuth = new TreatyAuthorizationService(gatekeeper);
    const federationGateway = new FederationGateway({
      cityId: 'city-alpha',
      trustedPeerSecrets: { 'city-beta': 'peer-city-beta-shared-secret-32b' },
      shardRouter,
      lifecycle,
    });

    // Spawn DLV-VISA-1 in wsA and issue a Visiting Bot Work Visa for botB (home wsB) allowing deliverables.inspect
    const visa = await withTenantContext(
      pool,
      { workspaceId: wsA },
      async (tx) => {
        await lifecycle.spawnDeliverable(tx, {
          code: 'DLV-VISA-1',
          title: 'Visa-Inspectable Host Deliverable',
          actorOccupantId: botA,
          nowMs: 300_000,
        });
        return treatyAuth.issueVisitingBotWorkVisa(tx, {
          hostWorkspaceId: wsA,
          homeWorkspaceId: wsB,
          botOccupantId: botB,
          allowedActions: ['deliverables.inspect'],
          allowedDeliverableCodes: ['DLV-VISA-1'],
          durationMs: 60_000,
          nowMs: 300_000,
        });
      },
    );

    const registry = buildCrosswalkMcpTools({
      nowMs: () => 305_000,
      getOccupantShard: (id) => shardRouter.getOccupantShard(id),
      getShardOccupants: (s) => shardRouter.getShardOccupants(s),
      listShardIds: () => shardRouter.listShardIds(),
      moveOrJoinOccupant: (input) =>
        shardRouter.joinPlaza(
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
        ),
      async authorizeDeliverableVisa(input) {
        const targetWs = input.requestedWorkspaceId ?? wsA;
        try {
          await withTenantContext(pool, { workspaceId: targetWs }, (tx) =>
            treatyAuth.assertVisaScopeOrThrow(tx, {
              visaId: input.visaId,
              botOccupantId: input.occupantId ?? '',
              hostWorkspaceId: targetWs,
              scope: 'deliverables.inspect',
              deliverableCode: input.code,
              nowMs: input.nowMs,
            }),
          );
          return { allowed: true, targetWorkspaceId: targetWs };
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
      async inspectDeliverable({ code, workspaceId, occupantId }) {
        return withTenantContext(
          pool,
          { workspaceId, occupantId },
          async (tx) => {
            const deliverable = await DeliverablesRepo.getDeliverableByCode(
              tx,
              code,
            );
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
      async transferFederationDeliverable({ manifest, targetWorkspaceId, nowMs }) {
        return withTenantContext(
          pool,
          { workspaceId: targetWorkspaceId },
          async (tx) => {
            const imported = await federationGateway.importDeliverableManifest(
              tx,
              manifest,
              targetWorkspaceId,
              undefined,
              nowMs,
            );
            const custodyEvents = await DeliverablesRepo.listCustodyEvents(
              tx,
              imported.id,
            );
            return { deliverable: imported, custodyEvents };
          },
        );
      },
    });

    const authConfig: WorldAuthConfig = {
      mode: 'live',
      approvalSigningSecret: signingSecret,
      nowMs: () => 305_000,
    };

    const app = Fastify({ logger: false });
    await registerMcpRoutes(app, { registry, authConfig });

    const visitingBotToken = issueAgentSessionToken(
      {
        occupantId: botB,
        kind: 'VISITING_VISA_BOT',
        workspaceId: wsB,
      },
      signingSecret,
    );
    const freeAgentToken = issueAgentSessionToken(
      {
        occupantId: 'bot-free-agent',
        kind: 'FREE_AGENT_BOT',
      },
      signingSecret,
    );
    const wsAToken = issueAgentSessionToken(
      {
        occupantId: botA,
        kind: 'WORKSPACE_BOT',
        workspaceId: wsA,
      },
      signingSecret,
    );

    try {
      // 1. Unauthenticated deliverables.inspect EVEN WITH visaId -> HTTP 401
      const unauthVisaInspect = await app.inject({
        method: 'POST',
        url: '/mcp',
        payload: {
          jsonrpc: '2.0',
          id: 'visa-unauth',
          method: 'tools/call',
          params: {
            name: 'deliverables.inspect',
            arguments: {
              code: 'DLV-VISA-1',
              workspaceId: wsA,
              visaId: visa.id,
            },
          },
        },
      });
      expect(unauthVisaInspect.statusCode).toBe(401);

      // 2. Cross-workspace deliverables.inspect WITHOUT visaId (or whitespace visaId) -> HTTP 403
      const noVisaCrossWs = await app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${visitingBotToken}` },
        payload: {
          jsonrpc: '2.0',
          id: 'visa-missing',
          method: 'tools/call',
          params: {
            name: 'deliverables.inspect',
            arguments: { code: 'DLV-VISA-1', workspaceId: wsA, visaId: '   ' },
          },
        },
      });
      expect(noVisaCrossWs.statusCode).toBe(403);

      // 3. Cross-workspace deliverables.inspect WITH valid visaId -> HTTP 200 + DeliverablePassportCard
      const validVisaInspect = await app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${visitingBotToken}` },
        payload: {
          jsonrpc: '2.0',
          id: 'visa-ok',
          method: 'tools/call',
          params: {
            name: 'deliverables.inspect',
            arguments: {
              code: 'DLV-VISA-1',
              workspaceId: wsA,
              visaId: visa.id,
            },
          },
        },
      });
      expect(validVisaInspect.statusCode).toBe(200);
      expect(validVisaInspect.json().result.isError).toBeFalsy();
      expect(
        validVisaInspect.json().result.structuredContent.deliverable.code,
      ).toBe('DLV-VISA-1');
      expect(
        JSON.stringify(
          validVisaInspect.json().result.structuredContent.envelopes,
        ),
      ).toContain('DeliverablePassportCard');

      // 4. Out-of-scope deliverable code with valid visaId -> reaches registry.callTool and returns VISA_SCOPE_DENIED
      const outOfScopeVisaInspect = await app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${visitingBotToken}` },
        payload: {
          jsonrpc: '2.0',
          id: 'visa-denied',
          method: 'tools/call',
          params: {
            name: 'deliverables.inspect',
            arguments: {
              code: 'DLV-OTHER-99',
              workspaceId: wsA,
              visaId: visa.id,
            },
          },
        },
      });
      expect(outOfScopeVisaInspect.statusCode).toBe(200);
      expect(outOfScopeVisaInspect.json().result.isError).toBe(true);
      expect(
        outOfScopeVisaInspect.json().result.structuredContent.code,
      ).toBe('VISA_SCOPE_DENIED');

      // 5. federation.transfer_deliverable HTTP auth guards (401 unauthenticated, 403 missing/mismatched workspace, 200 valid)
      const manifest = federationGateway.exportDeliverableManifest(
        {
          id: '11111111-2222-4333-8444-555555555555',
          workspaceId: wsB,
          code: 'DLV-FED-MCP-1',
          title: 'Federated BML Playbook',
          stage: 'IN_TRANSIT_OR_LIVE',
          stageEnteredAtMs: 295_000,
          createdAtMs: 290_000,
        },
        [],
        'peer-city-beta-shared-secret-32b',
        { sourceCityId: 'city-beta', exportedAtMs: 299_000 },
      );

      const unauthTransfer = await app.inject({
        method: 'POST',
        url: '/mcp',
        payload: {
          jsonrpc: '2.0',
          id: 'fed-unauth',
          method: 'tools/call',
          params: {
            name: 'federation.transfer_deliverable',
            arguments: { manifest },
          },
        },
      });
      expect(unauthTransfer.statusCode).toBe(401);

      const noWorkspaceTransfer = await app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${freeAgentToken}` },
        payload: {
          jsonrpc: '2.0',
          id: 'fed-no-ws',
          method: 'tools/call',
          params: {
            name: 'federation.transfer_deliverable',
            arguments: { manifest },
          },
        },
      });
      expect(noWorkspaceTransfer.statusCode).toBe(403);

      const mismatchedWorkspaceTransfer = await app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${wsAToken}` },
        payload: {
          jsonrpc: '2.0',
          id: 'fed-mismatch-ws',
          method: 'tools/call',
          params: {
            name: 'federation.transfer_deliverable',
            arguments: { manifest, targetWorkspaceId: wsB },
          },
        },
      });
      expect(mismatchedWorkspaceTransfer.statusCode).toBe(403);

      const validTransfer = await app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${wsAToken}` },
        payload: {
          jsonrpc: '2.0',
          id: 'fed-ok',
          method: 'tools/call',
          params: {
            name: 'federation.transfer_deliverable',
            arguments: { manifest, targetWorkspaceId: wsA },
          },
        },
      });
      expect(validTransfer.statusCode).toBe(200);
      expect(validTransfer.json().result.isError).toBeFalsy();
      expect(
        validTransfer.json().result.structuredContent.deliverable.code,
      ).toBe('DLV-FED-MCP-1');
      expect(
        validTransfer.json().result.structuredContent.deliverable.workspaceId,
      ).toBe(wsA);
    } finally {
      await app.close();
    }
  });
});

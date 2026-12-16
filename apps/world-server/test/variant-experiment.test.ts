import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDbPool,
  FlowsRepo,
  GatekeeperRepo,
  runMigrations,
  withTenantContext,
} from '@botworld/db';
import { buildFlowExperimentSurface } from '@botworld/a2ui';
import { UtilityGridService } from '../src/civic/utility-grid.js';
import { DeliverableLifecycleService } from '../src/deliverables/lifecycle-service.js';
import {
  ApprovalRequired403Error,
  GatekeeperService,
} from '../src/gatekeeper/gatekeeper-service.js';
import { SettlementLedgerService } from '../src/ledger/settlement-ledger-service.js';
import { CommonsRegistryService } from '../src/intercompany/commons-registry-service.js';
import { FlowBlueprintService } from '../src/flows/flow-blueprint-service.js';
import { VariantExperimentResolver } from '../src/flows/variant-experiment-resolver.js';

describe('Symmetrical VariantExperimentResolver (Funnel CVR/AOV + Operational SOP Cycle/SLA)', () => {
  const pool = createDbPool('pglite://memory');
  const gatekeeper = new GatekeeperService(new UtilityGridService());
  const flowService = new FlowBlueprintService({
    gatekeeper,
    deliverables: new DeliverableLifecycleService(),
    commons: new CommonsRegistryService(
      new SettlementLedgerService({ enableStripeConnectEscrow: false }),
    ),
  });
  const resolver = new VariantExperimentResolver(gatekeeper, { dbPool: pool });

  const wsId = '14141111-1111-4111-8111-111111111111';
  const botId = '14142222-2222-4222-8222-111111111111';
  const humanId = '14143333-3333-4333-8333-111111111111';

  beforeAll(async () => runMigrations(pool), 30_000);
  afterAll(async () => pool.end());

  it('assigns_deterministic_sticky_buckets_and_blocks_winner_declaration_on_small_sample_noise', async () => {
    const variants = [
      { id: 'var-a', trafficWeightBps: 5000 },
      { id: 'var-b', trafficWeightBps: 5000 },
    ];
    const first = resolver.assignStickyVariant({
      experimentId: 'exp-1',
      subjectKey: 'visitor-42',
      variants,
    });
    const second = resolver.assignStickyVariant({
      experimentId: 'exp-1',
      subjectKey: 'visitor-42',
      variants,
    });
    expect(first).toBe(second);

    // Check reasonable distribution across 200 subjects
    let countA = 0;
    for (let i = 0; i < 200; i++) {
      if (
        resolver.assignStickyVariant({
          experimentId: 'exp-1',
          subjectKey: `subj-${i}`,
          variants,
        }) === 'var-a'
      ) {
        countA++;
      }
    }
    expect(countA).toBeGreaterThan(60);
    expect(countA).toBeLessThan(140);

    await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      const { blueprint, controlVariant } = await flowService.createBlueprint(tx, {
        workspaceId: wsId,
        domain: 'SALES_FUNNEL',
        slug: 'saas-demo-funnel',
        title: 'SaaS Demo Funnel',
        semver: '1.0.0',
        nodes: [
          {
            id: 'h1',
            kind: 'LANDING_HERO',
            blockType: 'Hero@1.0.0',
            label: 'Hero',
            props: {},
          },
        ],
        edges: [],
        nowMs: 1_000,
      });
      const varB = await flowService.createExperimentVariant(tx, {
        blueprintId: blueprint.id,
        name: 'Variant B',
        nodesOverride: blueprint.nodes,
        edgesOverride: [],
        trafficWeightBps: 5000,
        nowMs: 1_100,
      });

      // Only 3 runs per variant (below minSampleSizePerVariant = 30) -> COLLECTING_SAMPLE
      for (let i = 0; i < 3; i++) {
        await flowService.executeFlowRun(tx, {
          workspaceId: wsId,
          blueprintId: blueprint.id,
          variantId: controlVariant.id,
          subjectKey: `a-${i}`,
          actorOccupantId: 'visitor',
          converted: false,
          revenueCents: 0,
          nowMs: 2_000 + i,
        });
        await flowService.executeFlowRun(tx, {
          workspaceId: wsId,
          blueprintId: blueprint.id,
          variantId: varB.id,
          subjectKey: `b-${i}`,
          actorOccupantId: 'visitor',
          converted: true,
          revenueCents: 9900,
          nowMs: 2_100 + i,
        });
      }

      const early = await resolver.evaluateExperiment(tx, {
        blueprintId: blueprint.id,
        minSampleSizePerVariant: 30,
      });
      expect(early.recommendation).toBe('COLLECTING_SAMPLE');
      expect(early.winningVariantId).toBeUndefined();

      // Reach 35 visitors per variant -> Variant B wins on CVR & AOV
      for (let i = 3; i < 35; i++) {
        await flowService.executeFlowRun(tx, {
          workspaceId: wsId,
          blueprintId: blueprint.id,
          variantId: controlVariant.id,
          subjectKey: `a-${i}`,
          actorOccupantId: 'visitor',
          converted: i % 10 === 0,
          revenueCents: i % 10 === 0 ? 4900 : 0,
          nowMs: 2_200 + i,
        });
        await flowService.executeFlowRun(tx, {
          workspaceId: wsId,
          blueprintId: blueprint.id,
          variantId: varB.id,
          subjectKey: `b-${i}`,
          actorOccupantId: 'visitor',
          converted: i % 2 === 0,
          revenueCents: i % 2 === 0 ? 9900 : 0,
          nowMs: 2_400 + i,
        });
      }
      const funnelReport = await resolver.evaluateExperiment(tx, {
        blueprintId: blueprint.id,
        minSampleSizePerVariant: 30,
      });
      expect(funnelReport.recommendation).toBe('WINNER_READY');
      expect(funnelReport.winningVariantId).toBe(varB.id);
      expect(funnelReport.confidence01).toBeGreaterThanOrEqual(0.95);
    });
  });

  it('identifies_statistically_significant_Operational_Process_SOP_winner_on_cycle_time_and_SLA_hit_rate', async () => {
    await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      const { blueprint, controlVariant } = await flowService.createBlueprint(tx, {
        workspaceId: wsId,
        domain: 'OPERATIONAL_PROCESS',
        slug: 'onboarding-sop-ab',
        title: 'Onboarding SOP A/B',
        semver: '1.0.0',
        slaTargetMs: 10_000,
        nodes: [
          {
            id: 's1',
            kind: 'BOT_EXECUTION_STEP',
            blockType: 'Exec@1.0.0',
            label: 'Exec',
            props: {},
          },
        ],
        edges: [],
        nowMs: 3_000,
      });
      const varB = await flowService.createExperimentVariant(tx, {
        blueprintId: blueprint.id,
        name: 'Parallel QA Variant B',
        nodesOverride: blueprint.nodes,
        edgesOverride: [],
        trafficWeightBps: 5000,
        nowMs: 3_100,
      });

      for (let i = 0; i < 35; i++) {
        await flowService.executeFlowRun(tx, {
          workspaceId: wsId,
          blueprintId: blueprint.id,
          variantId: controlVariant.id,
          subjectKey: `sop-a-${i}`,
          actorOccupantId: 'bot-1',
          stepTimingsMs: [
            { activeMs: 9_500, waitMs: 4_000, reworked: i % 3 === 0 },
          ],
          nowMs: 4_000 + i,
        });
        await flowService.executeFlowRun(tx, {
          workspaceId: wsId,
          blueprintId: blueprint.id,
          variantId: varB.id,
          subjectKey: `sop-b-${i}`,
          actorOccupantId: 'bot-1',
          stepTimingsMs: [{ activeMs: 3_200, waitMs: 600, reworked: false }],
          nowMs: 5_000 + i,
        });
      }

      const report = await resolver.evaluateExperiment(tx, {
        blueprintId: blueprint.id,
        minSampleSizePerVariant: 30,
        confidenceThreshold: 0.95,
      });
      expect(report.recommendation).toBe('WINNER_READY');
      expect(report.winningVariantId).toBe(varB.id);

      const envelopes = buildFlowExperimentSurface('surf-exp-1', report);
      expect(JSON.stringify(envelopes)).toContain('FlowBlueprintExperimentCard');

      // Promoting winning variant is gated by Gatekeeper (Blueprint.PromoteVariant)
      let gateErr: ApprovalRequired403Error | undefined;
      try {
        await resolver.promoteWinningVariant(tx, {
          workspaceId: wsId,
          actorOccupantId: botId,
          blueprintId: blueprint.id,
          winningVariantId: varB.id,
          nowMs: 6_000,
        });
      } catch (err) {
        gateErr = err as ApprovalRequired403Error;
      }
      expect(gateErr).toBeInstanceOf(ApprovalRequired403Error);
      expect(gateErr?.approvalRequest.actionKey).toBe('Blueprint.PromoteVariant');

      const grant = await gatekeeper.decideHumanApproval(tx, {
        approvalRequestId: gateErr!.approvalRequestId,
        humanOccupantId: humanId,
        sessionKind: 'HUMAN_USER',
        decision: 'APPROVE',
        nowMs: 6_100,
      });

      const promoted = await resolver.promoteWinningVariant(tx, {
        workspaceId: wsId,
        actorOccupantId: botId,
        blueprintId: blueprint.id,
        winningVariantId: varB.id,
        approvalGrantId: grant.approvalGrantId,
        nowMs: 6_200,
      });
      expect(promoted.promotedVariantId).toBe(varB.id);
      expect(promoted.shiftedTrafficWeightBps).toBe(10_000);

      const updatedVariants = await FlowsRepo.listVariants(tx, blueprint.id);
      const winnerRow = updatedVariants.find((v) => v.id === varB.id);
      const loserRow = updatedVariants.find((v) => v.id === controlVariant.id);
      expect(winnerRow?.trafficWeightBps).toBe(10_000);
      expect(loserRow?.trafficWeightBps).toBe(0);
    });
  });

  it('supports_HYBRID_VALUE_STREAM_inconclusive_results_and_Plan5_recordOutcome_declareWinner_wrappers', async () => {
    await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      const { blueprint, controlVariant } = await flowService.createBlueprint(tx, {
        workspaceId: wsId,
        domain: 'HYBRID_VALUE_STREAM',
        slug: 'hybrid-stream-inconclusive',
        title: 'Hybrid Stream Experiment',
        semver: '1.0.0',
        slaTargetMs: 10_000,
        nodes: [
          {
            id: 'h1',
            kind: 'OFFER_CHECKOUT',
            blockType: 'Checkout@1.0.0',
            label: 'Checkout',
            props: {},
          },
        ],
        edges: [],
        nowMs: 7_000,
      });
      const varB = await flowService.createExperimentVariant(tx, {
        blueprintId: blueprint.id,
        name: 'Variant B',
        nodesOverride: blueprint.nodes,
        edgesOverride: [],
        trafficWeightBps: 5000,
        nowMs: 7_100,
      });

      // Nearly identical conversion & SLA performance -> INCONCLUSIVE
      for (let i = 0; i < 32; i++) {
        await resolver.recordOutcome(tx, {
          workspaceId: wsId,
          blueprintId: blueprint.id,
          variantId: controlVariant.id,
          subjectKey: `hyb-a-${i}`,
          actorOccupantId: botId,
          cycleTimeMs: 4_000,
          queueWaitMs: 1_000,
          slaMet: true,
          converted: i % 4 === 0,
          revenueCents: i % 4 === 0 ? 10_000 : 0,
          nowMs: 8_000 + i,
        });
        await resolver.recordOutcome(tx, {
          workspaceId: wsId,
          blueprintId: blueprint.id,
          variantId: varB.id,
          subjectKey: `hyb-b-${i}`,
          actorOccupantId: botId,
          cycleTimeMs: 4_000,
          queueWaitMs: 1_000,
          slaMet: true,
          converted: i % 4 === 0,
          revenueCents: i % 4 === 0 ? 10_000 : 0,
          nowMs: 8_100 + i,
        });
      }

      const declared = await resolver.declareWinner(tx, {
        blueprintId: blueprint.id,
        minSampleSizePerVariant: 30,
      });
      expect(declared.report.recommendation).toBe('INCONCLUSIVE');
      expect(declared.winningVariantId).toBeUndefined();
      expect(declared.metricLiftPct).toBe(0);

      // Tied CVR (50% vs 50%) broken by significantly higher AOV on Variant B
      const { blueprint: aovBp, controlVariant: aovCtrl } =
        await flowService.createBlueprint(tx, {
          workspaceId: wsId,
          domain: 'SALES_FUNNEL',
          slug: 'aov-tiebreak-funnel',
          title: 'AOV Tiebreak Funnel',
          semver: '1.0.0',
          nodes: [
            {
              id: 'c1',
              kind: 'OFFER_CHECKOUT',
              blockType: 'OfferCheckout@1.0.0',
              label: 'Offer',
              props: {},
            },
          ],
          edges: [],
          nowMs: 9_000,
        });
      const aovVarB = await flowService.createExperimentVariant(tx, {
        blueprintId: aovBp.id,
        name: 'Order Bump Variant B',
        nodesOverride: aovBp.nodes,
        edgesOverride: [],
        trafficWeightBps: 5000,
        nowMs: 9_100,
      });
      for (let i = 0; i < 40; i++) {
        const converted = i % 2 === 0;
        await flowService.executeFlowRun(tx, {
          workspaceId: wsId,
          blueprintId: aovBp.id,
          variantId: aovCtrl.id,
          subjectKey: `aov-a-${i}`,
          actorOccupantId: 'visitor',
          converted,
          revenueCents: converted ? 4_900 : 0,
          nowMs: 9_200 + i,
        });
        await flowService.executeFlowRun(tx, {
          workspaceId: wsId,
          blueprintId: aovBp.id,
          variantId: aovVarB.id,
          subjectKey: `aov-b-${i}`,
          actorOccupantId: 'visitor',
          converted,
          revenueCents: converted ? 19_900 : 0,
          nowMs: 9_300 + i,
        });
      }
      const aovReport = await resolver.evaluateExperiment(tx, {
        blueprintId: aovBp.id,
        minSampleSizePerVariant: 30,
      });
      expect(aovReport.recommendation).toBe('WINNER_READY');
      expect(aovReport.winningVariantId).toBe(aovVarB.id);
    });
  });

  it('commits_PENDING_approval_requests_row_when_declareWinner_via_dbPool_throws_403_on_promoteIfReady', async () => {
    const bpId = await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      const { blueprint, controlVariant } = await flowService.createBlueprint(tx, {
        workspaceId: wsId,
        domain: 'SALES_FUNNEL',
        slug: 'declare-winner-403-commit',
        title: 'Declare Winner 403 Commit Test',
        semver: '1.0.0',
        nodes: [
          {
            id: 'h1',
            kind: 'LANDING_HERO',
            blockType: 'Hero@1.0.0',
            label: 'Hero',
            props: {},
          },
        ],
        edges: [],
        nowMs: 10_000,
      });
      const varB = await flowService.createExperimentVariant(tx, {
        blueprintId: blueprint.id,
        name: 'Winner Variant B',
        nodesOverride: blueprint.nodes,
        edgesOverride: [],
        trafficWeightBps: 5000,
        nowMs: 10_100,
      });

      for (let i = 0; i < 35; i++) {
        await resolver.recordOutcome(tx, {
          workspaceId: wsId,
          blueprintId: blueprint.id,
          variantId: controlVariant.id,
          subjectKey: `dw-a-${i}`,
          converted: i % 10 === 0,
          revenueCents: i % 10 === 0 ? 5000 : 0,
          nowMs: 10_200 + i,
        });
        await resolver.recordOutcome(tx, {
          workspaceId: wsId,
          blueprintId: blueprint.id,
          variantId: varB.id,
          subjectKey: `dw-b-${i}`,
          converted: i % 2 === 0,
          revenueCents: i % 2 === 0 ? 5000 : 0,
          nowMs: 10_300 + i,
        });
      }
      return blueprint.id;
    });

    // Call declareWinner WITHOUT external tx (using dbPool) and promoteIfReady: true -> must throw 403 AND persist PENDING approval_request
    let caughtErr: ApprovalRequired403Error | undefined;
    try {
      await resolver.declareWinner({
        blueprintId: bpId,
        workspaceId: wsId,
        actorOccupantId: botId,
        minSampleSizePerVariant: 30,
        promoteIfReady: true,
        nowMs: 11_000,
      });
    } catch (err) {
      caughtErr = err as ApprovalRequired403Error;
    }
    expect(caughtErr).toBeInstanceOf(ApprovalRequired403Error);

    const persistedApproval = await withTenantContext(
      pool,
      { workspaceId: wsId },
      (tx) => GatekeeperRepo.getApprovalRequest(tx, caughtErr!.approvalRequestId),
    );
    expect(persistedApproval).not.toBeNull();
    expect(persistedApproval?.status).toBe('PENDING');
    expect(persistedApproval?.actionKey).toBe('Blueprint.PromoteVariant');
  });
});

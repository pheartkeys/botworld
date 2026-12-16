import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CivicChunksRepo,
  createDbPool,
  DeliverablesRepo,
  FlowsRepo,
  runMigrations,
  withPublicCivicContext,
  withTenantContext,
} from '@botworld/db';
import { UtilityGridService } from '../src/civic/utility-grid.js';
import { DeliverableLifecycleService } from '../src/deliverables/lifecycle-service.js';
import {
  ApprovalRequired403Error,
  GatekeeperService,
} from '../src/gatekeeper/gatekeeper-service.js';
import { SettlementLedgerService } from '../src/ledger/settlement-ledger-service.js';
import { CommonsRegistryService } from '../src/intercompany/commons-registry-service.js';
import {
  FlowBlueprintService,
  InvalidFlowBlueprintGraphError,
} from '../src/flows/flow-blueprint-service.js';

describe('Unified FlowBlueprintService (OPERATIONAL_PROCESS == SALES_FUNNEL)', () => {
  const pool = createDbPool('pglite://memory');
  const utilityGrid = new UtilityGridService();
  const gatekeeper = new GatekeeperService(utilityGrid);
  const deliverables = new DeliverableLifecycleService();
  const commons = new CommonsRegistryService(
    new SettlementLedgerService({ enableStripeConnectEscrow: false }),
    { utilityGrid },
  );
  const service = new FlowBlueprintService({
    gatekeeper,
    deliverables,
    commons,
    utilityGrid,
  });

  const wsId = '13131111-1111-4111-8111-111111111111';
  const botId = '13132222-2222-4222-8222-111111111111';
  const humanId = '13133333-3333-4333-8333-111111111111';

  beforeAll(async () => runMigrations(pool), 30_000);
  afterAll(async () => pool.end());

  it('rejects_cyclic_or_dangling_blueprint_DAGs_with_InvalidFlowBlueprintGraphError', async () => {
    expect(() =>
      service.validateBlueprintGraph({
        domain: 'OPERATIONAL_PROCESS',
        semver: '1.0.0',
        nodes: [
          {
            id: 'a',
            kind: 'SOP_INTAKE_FORM',
            blockType: 'Intake@1.0.0',
            label: 'A',
            props: {},
          },
          {
            id: 'b',
            kind: 'BOT_EXECUTION_STEP',
            blockType: 'BotExec@1.0.0',
            label: 'B',
            props: {},
          },
        ],
        edges: [
          { fromNodeId: 'a', toNodeId: 'b' },
          { fromNodeId: 'b', toNodeId: 'a' },
        ],
      }),
    ).toThrow(InvalidFlowBlueprintGraphError);

    expect(() =>
      service.validateBlueprintGraph({
        domain: 'SALES_FUNNEL',
        semver: '1.0.0',
        nodes: [
          {
            id: 'hero',
            kind: 'LANDING_HERO',
            blockType: 'Hero@1.0.0',
            label: 'Hero',
            props: {},
          },
        ],
        edges: [{ fromNodeId: 'hero', toNodeId: 'missing-checkout' }],
      }),
    ).toThrow(InvalidFlowBlueprintGraphError);

    expect(() =>
      service.validateBlueprintGraph({
        domain: 'OPERATIONAL_PROCESS',
        semver: '1.0.0',
        nodes: [
          {
            id: 'a',
            kind: 'SOP_INTAKE_FORM',
            blockType: 'IntakeNoSemver',
            label: 'A',
            props: {},
          },
        ],
        edges: [],
      }),
    ).toThrow(InvalidFlowBlueprintGraphError);

    expect(() =>
      service.validateBlueprintGraph({
        domain: 'OPERATIONAL_PROCESS',
        semver: 'v1',
        nodes: [
          {
            id: 'a',
            kind: 'SOP_INTAKE_FORM',
            blockType: 'Intake@1.0.0',
            label: 'A',
            props: {},
          },
        ],
        edges: [],
      }),
    ).toThrow(InvalidFlowBlueprintGraphError);

    expect(() =>
      service.validateBlueprintGraph({
        domain: 'OPERATIONAL_PROCESS',
        semver: '1.0.0',
        nodes: [],
        edges: [],
      }),
    ).toThrow(InvalidFlowBlueprintGraphError);

    // Invalid DAG must reject before DB persistence
    await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      await expect(
        service.createBlueprint(tx, {
          workspaceId: wsId,
          domain: 'OPERATIONAL_PROCESS',
          slug: 'never-persisted-cycle',
          title: 'Cyclic SOP',
          semver: '1.0.0',
          nodes: [
            {
              id: 'a',
              kind: 'SOP_INTAKE_FORM',
              blockType: 'Intake@1.0.0',
              label: 'A',
              props: {},
            },
          ],
          edges: [{ fromNodeId: 'a', toNodeId: 'a' }],
          nowMs: 1_000,
        }),
      ).rejects.toThrow(InvalidFlowBlueprintGraphError);

      const list = await FlowsRepo.listBlueprints(tx);
      expect(list.some((b) => b.slug === 'never-persisted-cycle')).toBe(false);
    });
  });

  it('executes_SOP_and_Funnel_runs_and_gates_Blueprint_Boulevard_publication_via_403_Gatekeeper', async () => {
    await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      const { blueprint, controlVariant } = await service.createBlueprint(tx, {
        workspaceId: wsId,
        domain: 'OPERATIONAL_PROCESS',
        slug: '24h-fulfillment-sop',
        title: '24h Client Fulfillment & QA SOP',
        semver: '1.0.0',
        slaTargetMs: 1_000,
        nodes: [
          {
            id: 'intake',
            kind: 'SOP_INTAKE_FORM',
            blockType: 'Intake@1.0.0',
            label: 'Brief',
            props: {},
          },
          {
            id: 'qa',
            kind: 'DETERMINISTIC_QA_STEP',
            blockType: 'QaGate@1.0.0',
            label: 'QA',
            props: {},
          },
          {
            id: 'ship',
            kind: 'DELIVERABLE_HANDOFF',
            blockType: 'Handoff@1.0.0',
            label: 'Ship',
            props: {},
          },
        ],
        edges: [
          { fromNodeId: 'intake', toNodeId: 'qa' },
          { fromNodeId: 'qa', toNodeId: 'ship' },
        ],
        nowMs: 1_000,
      });

      expect(controlVariant.trafficWeightBps).toBe(10_000);

      const run = await service.executeFlowRun(tx, {
        workspaceId: wsId,
        blueprintId: blueprint.id,
        variantId: controlVariant.id,
        subjectKey: 'job-ticket-1',
        actorOccupantId: botId,
        stepTimingsMs: [
          { activeMs: 300, waitMs: 100, reworked: false },
          { activeMs: 250, waitMs: 50, reworked: false },
        ],
        spawnDeliverableCode: 'DLV-SOP-1',
        nowMs: 2_000,
      });
      expect(run.cycleTimeMs).toBe(550);
      expect(run.queueWaitMs).toBe(150);
      expect(run.reworkCount).toBe(0);
      expect(run.slaMet).toBe(true);
      expect(run.deliverableCode).toBe('DLV-SOP-1');

      const spawned = await DeliverablesRepo.getDeliverableByCode(tx, 'DLV-SOP-1');
      expect(spawned?.stage).toBe('BRIEFED');

      // Breach SLA and increment rework when timings exceed slaTargetMs
      const slowRun = await service.executeFlowRun(tx, {
        workspaceId: wsId,
        blueprintId: blueprint.id,
        variantId: controlVariant.id,
        subjectKey: 'job-ticket-2',
        actorOccupantId: botId,
        stepTimingsMs: [
          { activeMs: 700, waitMs: 400, reworked: true },
        ],
        nowMs: 2_500,
      });
      expect(slowRun.reworkCount).toBe(1);
      expect(slowRun.slaMet).toBe(false);

      // Same unified runtime also executes SALES_FUNNEL blueprints
      const { blueprint: funnelBp, controlVariant: funnelVar } =
        await service.createBlueprint(tx, {
          workspaceId: wsId,
          domain: 'SALES_FUNNEL',
          slug: 'audit-funnel',
          title: 'Growth Audit Funnel',
          semver: '1.0.0',
          nodes: [
            {
              id: 'hero',
              kind: 'LANDING_HERO',
              blockType: 'Hero@1.0.0',
              label: 'Hero',
              props: {},
            },
            {
              id: 'chk',
              kind: 'OFFER_CHECKOUT',
              blockType: 'OfferCheckout@1.0.0',
              label: 'Checkout',
              props: {},
            },
          ],
          edges: [{ fromNodeId: 'hero', toNodeId: 'chk' }],
          nowMs: 2_600,
        });
      const funnelRun = await service.executeFlowRun(tx, {
        workspaceId: wsId,
        blueprintId: funnelBp.id,
        variantId: funnelVar.id,
        subjectKey: 'visitor-101',
        actorOccupantId: 'visitor-101',
        converted: true,
        revenueCents: 24_900,
        nowMs: 2_700,
      });
      expect(funnelRun.converted).toBe(true);
      expect(funnelRun.revenueCents).toBe(24_900);

      // Publishing to Blueprint Boulevard requires human approval under TIER_1 default
      let gateErr: ApprovalRequired403Error | undefined;
      try {
        await service.publishToBoulevardShowroom(tx, {
          workspaceId: wsId,
          actorOccupantId: botId,
          blueprintId: blueprint.id,
          showroomSlug: '24h-fulfillment-showroom',
          parcelCode: 'BLVD-12',
          royaltyBps: 500,
          hireEscrowCredits: 600,
          nowMs: 3_000,
        });
      } catch (err) {
        gateErr = err as ApprovalRequired403Error;
      }
      expect(gateErr).toBeInstanceOf(ApprovalRequired403Error);
      expect(gateErr?.approvalRequest.actionKey).toBe('Blueprint.PublishPublic');

      const grant = await gatekeeper.decideHumanApproval(tx, {
        approvalRequestId: gateErr!.approvalRequestId,
        humanOccupantId: humanId,
        sessionKind: 'HUMAN_USER',
        decision: 'APPROVE',
        nowMs: 3_500,
      });

      const showroom = await service.publishToBoulevardShowroom(tx, {
        workspaceId: wsId,
        actorOccupantId: botId,
        blueprintId: blueprint.id,
        showroomSlug: '24h-fulfillment-showroom',
        parcelCode: 'BLVD-12',
        royaltyBps: 500,
        hireEscrowCredits: 600,
        approvalGrantId: grant.approvalGrantId,
        nowMs: 4_000,
      });
      expect(showroom.zone).toBe('BLUEPRINT_BOULEVARD');
      expect(showroom.commonsPublicationId).toBeDefined();

      const chunks = await CivicChunksRepo.listChunks(tx);
      expect(
        chunks.some(
          (c) =>
            c.zone === 'BLUEPRINT_BOULEVARD' &&
            c.ownerWorkspaceId === wsId &&
            c.metadataJson.parcelCode === 'BLVD-12',
        ),
      ).toBe(true);
    });

    const publicShowroom = await withPublicCivicContext(pool, (tx) =>
      FlowsRepo.getPublishedShowroomBySlug(tx, '24h-fulfillment-showroom'),
    );
    expect(publicShowroom?.parcelCode).toBe('BLVD-12');
    expect(publicShowroom?.hireEscrowCredits).toBe(600);
  });

  it('scrubs_secrets_before_Boulevard_publication_and_supports_ensureBlueprintActive_seam', async () => {
    await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      const { blueprint } = await service.createBlueprint(tx, {
        workspaceId: wsId,
        domain: 'HYBRID_VALUE_STREAM',
        slug: 'leaky-stream',
        title: 'Growth Stream',
        semver: '1.0.0',
        nodes: [
          {
            id: 'n1',
            kind: 'BOT_EXECUTION_STEP',
            blockType: 'Exec@1.0.0',
            label: 'Step 1',
            props: { leakedKey: 'sk-proj-ABCDEF1234567890abcdef' },
          },
        ],
        edges: [],
        nowMs: 5_000,
      });

      await expect(
        service.publishToBoulevardShowroom(tx, {
          workspaceId: wsId,
          actorOccupantId: botId,
          blueprintId: blueprint.id,
          showroomSlug: 'leaky-showroom',
          parcelCode: 'BLVD-99',
          royaltyBps: 200,
          hireEscrowCredits: 100,
          nowMs: 5_100,
        }),
      ).rejects.toMatchObject({ code: 'SECRET_OR_PII_DETECTED', statusCode: 400 });

      const active = await service.ensureBlueprintActive(tx, {
        blueprintId: blueprint.id,
        nowMs: 5_200,
      });
      expect(active.blueprintId).toBe(blueprint.id);
      expect(active.domain).toBe('HYBRID_VALUE_STREAM');
      expect(active.status).toBe('ACTIVE');
    });
  });
});

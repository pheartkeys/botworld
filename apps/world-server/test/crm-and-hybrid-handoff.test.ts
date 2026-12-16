import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import {
  CheckoutRepo,
  createDbPool,
  CrmRepo,
  DeliverablesRepo,
  FlowsRepo,
  runMigrations,
  withTenantContext,
} from '@botworld/db';
import { UtilityGridService } from '../src/civic/utility-grid.js';
import { DeliverableLifecycleService } from '../src/deliverables/lifecycle-service.js';
import { GatekeeperService } from '../src/gatekeeper/gatekeeper-service.js';
import { SettlementLedgerService } from '../src/ledger/settlement-ledger-service.js';
import { CommonsRegistryService } from '../src/intercompany/commons-registry-service.js';
import { FlowBlueprintService } from '../src/flows/flow-blueprint-service.js';
import { VariantExperimentResolver } from '../src/flows/variant-experiment-resolver.js';
import {
  CrmConcurrencyConflictError,
  CrmOrderNotPaidError,
  CrmPipelineService,
} from '../src/crm/crm-pipeline-service.js';
import { createDefaultSocialRegistry } from '../src/social/registry.js';
import { UnifiedInboxService } from '../src/social/inbox-service.js';
import {
  issueHumanSessionToken,
  registerApprovalRoutes,
  type WorldAuthConfig,
} from '../src/routes/approvals.js';
import { registerFlowsAndCrmRoutes } from '../src/routes/flows-and-crm.js';

describe('Kanban CrmPipelineService & Idempotent Checkout-to-Deliverable Handoff', () => {
  const pool = createDbPool('pglite://memory');
  const utilityGrid = new UtilityGridService();
  const gatekeeper = new GatekeeperService(utilityGrid);
  const deliverables = new DeliverableLifecycleService();
  const commons = new CommonsRegistryService(
    new SettlementLedgerService({ enableStripeConnectEscrow: false }),
    { utilityGrid },
  );
  const flowService = new FlowBlueprintService({
    gatekeeper,
    deliverables,
    commons,
    utilityGrid,
  });
  const experimentResolver = new VariantExperimentResolver(gatekeeper, { dbPool: pool });
  const crm = new CrmPipelineService({ deliverables, flowService, dbPool: pool });
  const wsId = '17171111-1111-4111-8111-111111111111';
  const wsOther = '17172222-2222-4222-8222-111111111111';
  const humanId = '17173333-3333-4333-8333-111111111111';

  beforeAll(async () => runMigrations(pool), 30_000);
  afterAll(async () => pool.end());

  it('idempotently_bridges_paid_checkout_into_CRM_opportunity_FlowRun_and_DLV_capsule_and_guards_stale_Kanban_moves', async () => {
    await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      const { blueprint, controlVariant } = await flowService.createBlueprint(tx, {
        workspaceId: wsId,
        domain: 'HYBRID_VALUE_STREAM',
        slug: 'video-shorts-retainer',
        title: 'Weekly Shorts Funnel + Fulfillment SOP',
        semver: '1.0.0',
        nodes: [
          {
            id: 'n1',
            kind: 'OFFER_CHECKOUT',
            blockType: 'Checkout@1.0.0',
            label: 'Buy',
            props: {},
          },
        ],
        edges: [],
        nowMs: 1_000,
      });
      const offer = await CheckoutRepo.insertOffer(tx, {
        workspaceId: wsId,
        blueprintId: blueprint.id,
        title: 'Retainer',
        currency: 'USD',
        priceCents: 150_000,
      });
      const order = await CheckoutRepo.insertCheckoutOrder(tx, {
        workspaceId: wsId,
        blueprintId: blueprint.id,
        variantId: controlVariant.id,
        offerId: offer.id,
        customerEmail: 'vp-growth@northstar.example',
        totalCents: 150_000,
        currency: 'USD',
        status: 'PAID',
        idempotencyKey: 'ord-handoff-1',
        nowMs: 2_000,
      });

      const pendingOrder = await CheckoutRepo.insertCheckoutOrder(tx, {
        workspaceId: wsId,
        blueprintId: blueprint.id,
        variantId: controlVariant.id,
        offerId: offer.id,
        customerEmail: 'unpaid@northstar.example',
        totalCents: 150_000,
        currency: 'USD',
        status: 'PENDING',
        idempotencyKey: 'ord-pending-1',
        nowMs: 2_050,
      });

      await expect(
        crm.completeCheckoutToFulfillmentHandoff(tx, {
          workspaceId: wsId,
          orderId: pendingOrder.id,
          actorOccupantId: 'bot-closer-1',
          nowMs: 2_100,
        }),
      ).rejects.toThrow(CrmOrderNotPaidError);

      const first = await crm.completeCheckoutToFulfillmentHandoff(tx, {
        workspaceId: wsId,
        orderId: order.id,
        actorOccupantId: 'bot-closer-1',
        nowMs: 2_500,
      });
      const retry = await crm.completeCheckoutToFulfillmentHandoff(tx, {
        workspaceId: wsId,
        orderId: order.id,
        actorOccupantId: 'bot-closer-1',
        nowMs: 2_600,
      });

      expect(first.opportunity.id).toBe(retry.opportunity.id);
      expect(first.deliverable.code).toBe(retry.deliverable.code);
      expect(first.flowRun.id).toBe(retry.flowRun.id);
      expect(first.opportunity.stage).toBe('FULFILLMENT_ACTIVE');
      expect(first.flowRun.converted).toBe(true);
      expect(first.flowRun.revenueCents).toBe(150_000);

      const runs = await FlowsRepo.listFlowRunsByBlueprint(tx, blueprint.id);
      expect(runs).toHaveLength(1);
      const dlv = await DeliverablesRepo.getDeliverableByCode(
        tx,
        first.deliverable.code,
      );
      expect(dlv?.code).toMatch(/^DLV-ORD-/);

      // Optimistic concurrency check on Kanban stage drag
      const updated = await crm.moveOpportunityStage(tx, {
        opportunityId: first.opportunity.id,
        toStage: 'RETENTION_OR_LOST',
        expectedVersion: first.opportunity.version,
        nowMs: 3_000,
      });
      expect(updated.version).toBe(first.opportunity.version + 1);

      await expect(
        crm.moveOpportunityStage(tx, {
          opportunityId: first.opportunity.id,
          toStage: 'WON',
          expectedVersion: first.opportunity.version, // stale version!
          nowMs: 3_100,
        }),
      ).rejects.toThrow(CrmConcurrencyConflictError);

      const board = await crm.listKanbanBoard(tx);
      expect(board.NEW_LEAD).toEqual([]);
      expect(board.RETENTION_OR_LOST).toHaveLength(1);

      // [POLISH] Existing CHECKOUT_STARTED opportunity without linkedDeliverableCode advances to FULFILLMENT_ACTIVE on paid handoff
      const preOrder = await CheckoutRepo.insertCheckoutOrder(tx, {
        workspaceId: wsId,
        blueprintId: blueprint.id,
        variantId: controlVariant.id,
        offerId: offer.id,
        customerEmail: 'early-lead@northstar.example',
        totalCents: 150_000,
        currency: 'USD',
        status: 'PAID',
        idempotencyKey: 'ord-pre-opp-1',
        nowMs: 4_000,
      });
      const preContact = await CrmRepo.upsertContact(tx, {
        workspaceId: wsId,
        email: 'early-lead@northstar.example',
        displayName: 'Early Lead',
        nowMs: 4_050,
      });
      const preOpp = await CrmRepo.insertOpportunity(tx, {
        workspaceId: wsId,
        contactId: preContact.id,
        title: 'Started Checkout Deal',
        stage: 'CHECKOUT_STARTED',
        valueCents: 150_000,
        blueprintId: blueprint.id,
        variantId: controlVariant.id,
        sourceOrderId: preOrder.id,
        nowMs: 4_100,
      });
      expect(preOpp.linkedDeliverableCode).toBeUndefined();

      const preHandoff = await crm.completeCheckoutToFulfillmentHandoff(tx, {
        workspaceId: wsId,
        orderId: preOrder.id,
        actorOccupantId: 'bot-closer-1',
        nowMs: 4_200,
      });
      expect(preHandoff.alreadyHandedOff).toBe(false);
      expect(preHandoff.opportunity.id).toBe(preOpp.id);
      expect(preHandoff.opportunity.stage).toBe('FULFILLMENT_ACTIVE');
      expect(preHandoff.opportunity.linkedDeliverableCode).toBe(
        preHandoff.deliverable.code,
      );
      expect(preHandoff.opportunity.version).toBe(preOpp.version + 1);

      const preRetry = await crm.completeCheckoutToFulfillmentHandoff(tx, {
        workspaceId: wsId,
        orderId: preOrder.id,
        actorOccupantId: 'bot-closer-1',
        nowMs: 4_300,
      });
      expect(preRetry.alreadyHandedOff).toBe(true);
      expect(preRetry.opportunity.id).toBe(preOpp.id);
    });
  });

  it('bridges_UnifiedInboxService_inbound_messages_into_NEW_LEAD_via_upsertLeadFromInbound', async () => {
    const registry = createDefaultSocialRegistry();
    const sandboxX = registry.get('x', 'SANDBOX');
    await sandboxX.sendReplyOrDm(
      { platform: 'x', accountId: 'acc-1', accessToken: 'sbx', workspaceId: wsId },
      {
        threadExternalId: 'thr-inbound-crm-1',
        text: 'Interested in your 24h SOP retainer!',
        authorHandle: '@founder_alex',
        externalMessageId: 'msg-inbound-crm-1',
      },
    );

    const inbox = new UnifiedInboxService({
      registry,
      gatekeeper: { authorizeOrThrow: vi.fn().mockResolvedValue({ allowed: true }) },
      crm,
    });
    const ingested = await inbox.syncAllPlatforms(wsId);
    expect(ingested.some((m) => m.linkedOpportunityId)).toBe(true);

    const board = await withTenantContext(pool, { workspaceId: wsId }, (tx) =>
      crm.listKanbanBoard(tx, wsId),
    );
    expect(
      board.NEW_LEAD.some((opp) => opp.title.includes('@founder_alex')),
    ).toBe(true);
  });

  it('routes_flows_and_crm_enforces_auth_RLS_403_gatekeeper_and_409_optimistic_locking', async () => {
    const signingSecret = 'flows-crm-routes-signing-secret-32b';
    let clock = 50_000;
    const authConfig: WorldAuthConfig = {
      mode: 'live',
      approvalSigningSecret: signingSecret,
      nowMs: () => clock,
    };

    const app = Fastify();
    await registerApprovalRoutes(app, {
      authConfig,
      gatekeeper,
      dbPool: pool,
    });
    await registerFlowsAndCrmRoutes(app, {
      dbPool: pool,
      authConfig,
      flowService,
      experimentResolver,
      crmService: crm,
      nowMs: () => clock,
    });

    const humanToken = issueHumanSessionToken(
      { occupantId: humanId, workspaceId: wsId },
      signingSecret,
    );
    const otherToken = issueHumanSessionToken(
      { occupantId: 'other-human', workspaceId: wsOther },
      signingSecret,
    );

    // Unauthenticated request blocked with 401
    const unauthRes = await app.inject({
      method: 'GET',
      url: '/api/crm/kanban',
    });
    expect(unauthRes.statusCode).toBe(401);

    // Create blueprint via POST /api/flows
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/flows',
      headers: { authorization: `Bearer ${humanToken}` },
      payload: {
        domain: 'OPERATIONAL_PROCESS',
        slug: 'route-test-sop',
        title: 'Route Test SOP',
        semver: '1.0.0',
        slaTargetMs: 10_000,
        nodes: [
          {
            id: 's1',
            kind: 'SOP_INTAKE_FORM',
            blockType: 'SopIntake@1.0.0',
            label: 'Intake',
            props: {},
          },
          {
            id: 's2',
            kind: 'DETERMINISTIC_QA_STEP',
            blockType: 'QaGate@1.0.0',
            label: 'QA',
            props: {},
          },
        ],
        edges: [{ fromNodeId: 's1', toNodeId: 's2' }],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const bpId = createRes.json().blueprint.id as string;

    // Cross-tenant GET returns 404 due to RLS
    const crossGet = await app.inject({
      method: 'GET',
      url: `/api/flows/${bpId}`,
      headers: { authorization: `Bearer ${otherToken}` },
    });
    expect(crossGet.statusCode).toBe(404);

    // Evaluate experiments returns A2UI FlowBlueprintExperimentCard
    const expRes = await app.inject({
      method: 'GET',
      url: `/api/flows/${bpId}/experiments`,
      headers: { authorization: `Bearer ${humanToken}` },
    });
    expect(expRes.statusCode).toBe(200);
    expect(JSON.stringify(expRes.json().envelopes)).toContain(
      'FlowBlueprintExperimentCard',
    );

    // Publish to showroom triggers 403 ApprovalRequired403Error AND persists approval request
    const pub403 = await app.inject({
      method: 'POST',
      url: `/api/flows/${bpId}/publish-showroom`,
      headers: { authorization: `Bearer ${humanToken}` },
      payload: {
        showroomSlug: 'route-test-showroom',
        parcelCode: 'BLVD-77',
        royaltyBps: 400,
        hireEscrowCredits: 250,
      },
    });
    expect(pub403.statusCode).toBe(403);
    const approvalRequestId = pub403.json().approvalRequestId as string;
    expect(approvalRequestId).toBeDefined();

    // Approve via /api/approvals/:id/decide then retry publish
    clock += 100;
    const decideRes = await app.inject({
      method: 'POST',
      url: `/api/approvals/${approvalRequestId}/decide`,
      headers: { authorization: `Bearer ${humanToken}` },
      payload: { decision: 'APPROVE' },
    });
    expect(decideRes.statusCode).toBe(200);
    const approvalGrantId = decideRes.json().approvalGrantId as string;

    clock += 100;
    const pub201 = await app.inject({
      method: 'POST',
      url: `/api/flows/${bpId}/publish-showroom`,
      headers: { authorization: `Bearer ${humanToken}` },
      payload: {
        showroomSlug: 'route-test-showroom',
        parcelCode: 'BLVD-77',
        royaltyBps: 400,
        hireEscrowCredits: 250,
        approvalGrantId,
      },
    });
    expect(pub201.statusCode).toBe(201);
    expect(pub201.json().zone).toBe('BLUEPRINT_BOULEVARD');

    // CRM create + optimistic versioned Kanban move
    const oppRes = await app.inject({
      method: 'POST',
      url: '/api/crm/opportunities',
      headers: { authorization: `Bearer ${humanToken}` },
      payload: {
        email: 'ceo@acme.example',
        displayName: 'Acme CEO',
        title: 'Acme Retainer',
        valueCents: 99_000,
        initialStage: 'QUALIFIED',
      },
    });
    expect(oppRes.statusCode).toBe(201);
    const opp = oppRes.json().opportunity;

    const moveOk = await app.inject({
      method: 'PATCH',
      url: `/api/crm/opportunities/${opp.id}/stage`,
      headers: { authorization: `Bearer ${humanToken}` },
      payload: { toStage: 'WON', expectedVersion: opp.version },
    });
    expect(moveOk.statusCode).toBe(200);
    expect(moveOk.json().opportunity.version).toBe(opp.version + 1);

    const moveConflict = await app.inject({
      method: 'PATCH',
      url: `/api/crm/opportunities/${opp.id}/stage`,
      headers: { authorization: `Bearer ${humanToken}` },
      payload: { toStage: 'FULFILLMENT_ACTIVE', expectedVersion: opp.version },
    });
    expect(moveConflict.statusCode).toBe(409);
    expect(moveConflict.json().code).toBe('CRM_CONCURRENCY_CONFLICT');

    await app.close();
  });
});

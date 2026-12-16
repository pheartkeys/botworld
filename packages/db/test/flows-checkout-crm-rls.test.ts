import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CheckoutOfferSchema,
  CheckoutOrderSchema,
  CouponRuleSchema,
  CrmContactSchema,
  CrmOpportunitySchema,
  FlowBlueprintSchema,
  FlowRunRecordSchema,
  FlowVariantSchema,
  OrderBumpSchema,
} from '@botworld/shared';
import {
  CheckoutRepo,
  createDbPool,
  CrmRepo,
  FlowsRepo,
  runMigrations,
  withPublicCivicContext,
  withTenantContext,
} from '../src/index.js';

describe('Plan 3 PostgreSQL FORCE RLS for FlowBlueprints, Showrooms, BYOK Stripe & CRM', () => {
  const pool = createDbPool('pglite://memory');
  const wsA = '12121111-1111-4111-8111-111111111111';
  const wsB = '12122222-2222-4222-8222-222222222222';

  beforeAll(async () => {
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('isolates draft blueprints, variants, runs, and BYOK Stripe secrets by tenant while exposing PUBLISHED Boulevard Showrooms publicly', async () => {
    const { bp, variant } = await withTenantContext(pool, { workspaceId: wsA }, async (tx) => {
      await CheckoutRepo.upsertByokStripeConfig(tx, {
        workspaceId: wsA,
        publishableKey: 'pk_test_wsA',
        encryptedSecretKey: 'enc:sk_test_wsA',
        webhookSigningSecret: 'whsec_wsA',
      });
      const createdBp = await FlowsRepo.insertBlueprint(tx, {
        workspaceId: wsA,
        domain: 'OPERATIONAL_PROCESS',
        slug: 'qa-sop-v1',
        title: 'Deterministic QA SOP',
        semver: '1.0.0',
        slaTargetMs: 3_600_000,
        nodes: [
          {
            id: 'n1',
            kind: 'SOP_INTAKE_FORM',
            blockType: 'SopIntake@1.0.0',
            label: 'Start',
            props: {},
          },
        ],
        edges: [],
        nowMs: 1_000,
      });
      expect(() => FlowBlueprintSchema.parse(createdBp)).not.toThrow();

      const varA = await FlowsRepo.insertVariant(tx, {
        blueprintId: createdBp.id,
        name: 'Control (Variant A)',
        nodesOverride: createdBp.nodes,
        edgesOverride: [],
        trafficWeightBps: 10_000,
        nowMs: 1_000,
      });
      expect(() => FlowVariantSchema.parse(varA)).not.toThrow();

      const run = await FlowsRepo.insertFlowRun(tx, {
        workspaceId: wsA,
        blueprintId: createdBp.id,
        variantId: varA.id,
        subjectKey: 'ticket-1',
        actorOccupantId: 'bot-qa-1',
        cycleTimeMs: 420,
        queueWaitMs: 80,
        reworkCount: 0,
        slaMet: true,
        converted: false,
        revenueCents: 0,
        deliverableCode: 'DLV-QA-1',
        nowMs: 1_500,
      });
      expect(() => FlowRunRecordSchema.parse(run)).not.toThrow();

      return { bp: createdBp, variant: varA };
    });

    // Neighboring tenant wsB cannot read wsA's BYOK Stripe secret config, private blueprint, variants, or runs
    const leakedStripe = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      CheckoutRepo.getByokStripeConfig(tx, wsA),
    );
    const leakedBp = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      FlowsRepo.getBlueprintById(tx, bp.id),
    );
    const leakedVariants = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      FlowsRepo.listVariants(tx, bp.id),
    );
    const leakedRuns = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      FlowsRepo.listFlowRunsByBlueprint(tx, bp.id),
    );
    expect(leakedStripe).toBeNull();
    expect(leakedBp).toBeNull();
    expect(leakedVariants).toEqual([]);
    expect(leakedRuns).toEqual([]);
    expect(variant.trafficWeightBps).toBe(10_000);

    // Once published to Boulevard Showroom, public visitors can inspect the showroom card metadata
    await withTenantContext(pool, { workspaceId: wsA }, (tx) =>
      FlowsRepo.upsertBoulevardShowroom(tx, {
        workspaceId: wsA,
        blueprintId: bp.id,
        commonsPublicationId: 'pub-sop-1',
        slug: 'deterministic-qa-sop-showroom',
        domain: 'OPERATIONAL_PROCESS',
        title: bp.title,
        parcelCode: 'BLVD-04',
        hireEscrowCredits: 500,
        publicSnapshotJson: { nodes: bp.nodes, edges: bp.edges },
        status: 'PUBLISHED',
        nowMs: 2_000,
      }),
    );

    const publicShowroom = await withPublicCivicContext(pool, (tx) =>
      FlowsRepo.getPublishedShowroomBySlug(tx, 'deterministic-qa-sop-showroom'),
    );
    expect(publicShowroom?.domain).toBe('OPERATIONAL_PROCESS');
    expect(publicShowroom?.hireEscrowCredits).toBe(500);

    const allPublished = await withPublicCivicContext(pool, (tx) =>
      FlowsRepo.listPublishedShowrooms(tx),
    );
    expect(allPublished).toHaveLength(1);

    // Neighboring tenant wsB cannot overwrite wsA's published showroom
    await expect(
      withTenantContext(pool, { workspaceId: wsB }, (tx) =>
        FlowsRepo.upsertBoulevardShowroom(tx, {
          workspaceId: wsB,
          blueprintId: bp.id,
          commonsPublicationId: 'hijack',
          slug: 'deterministic-qa-sop-showroom',
          domain: 'OPERATIONAL_PROCESS',
          title: 'Hijacked',
          parcelCode: 'BLVD-04',
          hireEscrowCredits: 1,
          publicSnapshotJson: {},
          status: 'PUBLISHED',
          nowMs: 3_000,
        }),
      ),
    ).rejects.toThrow();

    // [CRITICAL 2] Composite (parent_id, workspace_id) FKs prevent wsB from attaching wsA's blueprintId or variantId even on a brand-new slug/variant/run/offer
    await expect(
      withTenantContext(pool, { workspaceId: wsB }, (tx) =>
        FlowsRepo.insertVariant(tx, {
          workspaceId: wsB,
          blueprintId: bp.id,
          name: 'Cross-Tenant Hijack Variant',
          nodesOverride: [],
          edgesOverride: [],
          trafficWeightBps: 5_000,
        }),
      ),
    ).rejects.toThrow();

    await expect(
      withTenantContext(pool, { workspaceId: wsB }, (tx) =>
        FlowsRepo.upsertBoulevardShowroom(tx, {
          workspaceId: wsB,
          blueprintId: bp.id,
          slug: 'brand-new-stolen-bp-showroom',
          domain: 'OPERATIONAL_PROCESS',
          title: 'Stolen Blueprint Showroom',
          parcelCode: 'BLVD-99',
          hireEscrowCredits: 10,
          publicSnapshotJson: {},
        }),
      ),
    ).rejects.toThrow();

    await expect(
      withTenantContext(pool, { workspaceId: wsB }, (tx) =>
        CheckoutRepo.insertOffer(tx, {
          workspaceId: wsB,
          blueprintId: bp.id,
          title: 'Stolen Blueprint Offer',
          currency: 'USD',
          priceCents: 1_000,
        }),
      ),
    ).rejects.toThrow();
  });

  it('enforces tenant FORCE RLS on BYOK checkout offers, bumps, coupons, orders, and versioned CRM opportunities', async () => {
    const order = await withTenantContext(pool, { workspaceId: wsA }, async (tx) => {
      const bp = await FlowsRepo.insertBlueprint(tx, {
        workspaceId: wsA,
        domain: 'HYBRID_VALUE_STREAM',
        slug: 'retainer-stream',
        title: 'Growth Retainer Stream',
        semver: '1.0.0',
        nodes: [
          {
            id: 'c1',
            kind: 'OFFER_CHECKOUT',
            blockType: 'Checkout@1.0.0',
            label: 'Checkout',
            props: {},
          },
        ],
        edges: [],
        nowMs: 1_000,
      });
      const varA = await FlowsRepo.insertVariant(tx, {
        blueprintId: bp.id,
        name: 'Control',
        nodesOverride: bp.nodes,
        edgesOverride: [],
        trafficWeightBps: 10_000,
        nowMs: 1_000,
      });

      const offer = await CheckoutRepo.insertOffer(tx, {
        workspaceId: wsA,
        blueprintId: bp.id,
        title: 'Core Retainer',
        currency: 'USD',
        priceCents: 20_000,
      });
      expect(() => CheckoutOfferSchema.parse(offer)).not.toThrow();

      const bump = await CheckoutRepo.insertOrderBump(tx, {
        workspaceId: wsA,
        offerId: offer.id,
        title: '9:16 Video Pack',
        currency: 'USD',
        priceCents: 5_000,
      });
      expect(() => OrderBumpSchema.parse(bump)).not.toThrow();

      const bumps = await CheckoutRepo.listOrderBumpsByIds(tx, [bump.id]);
      expect(bumps).toHaveLength(1);

      const coupon = await CheckoutRepo.insertCoupon(tx, {
        workspaceId: wsA,
        code: 'LAUNCH20',
        kind: 'PERCENT_BPS',
        percentBps: 2_000,
        currency: 'USD',
        maxRedemptions: 1,
        expiresAtMs: 50_000,
      });
      expect(() => CouponRuleSchema.parse(coupon)).not.toThrow();

      const redeemedOnce = await CheckoutRepo.incrementCouponRedemption(tx, coupon.id);
      expect(redeemedOnce?.redemptionCount).toBe(1);
      // Second redemption exceeds maxRedemptions=1 and returns null
      const redeemedTwice = await CheckoutRepo.incrementCouponRedemption(tx, coupon.id);
      expect(redeemedTwice).toBeNull();

      const createdOrder = await CheckoutRepo.insertCheckoutOrder(tx, {
        workspaceId: wsA,
        blueprintId: bp.id,
        variantId: varA.id,
        offerId: offer.id,
        customerEmail: 'buyer@northstar.example',
        totalCents: 20_000,
        currency: 'USD',
        status: 'PENDING',
        idempotencyKey: 'ord-1',
        nowMs: 2_000,
      });
      expect(() => CheckoutOrderSchema.parse(createdOrder)).not.toThrow();

      const paidOrder = await CheckoutRepo.markCheckoutOrderPaid(tx, {
        orderId: createdOrder.id,
        stripeSessionId: 'cs_test_123',
        nowMs: 2_500,
      });
      expect(paidOrder.status).toBe('PAID');

      const contact = await CrmRepo.upsertContact(tx, {
        workspaceId: wsA,
        email: 'buyer@northstar.example',
        displayName: 'Northstar Buyer',
        nowMs: 2_500,
      });
      expect(() => CrmContactSchema.parse(contact)).not.toThrow();

      const opp = await CrmRepo.insertOpportunity(tx, {
        workspaceId: wsA,
        contactId: contact.id,
        title: 'Northstar Deal',
        stage: 'FULFILLMENT_ACTIVE',
        valueCents: 20_000,
        blueprintId: bp.id,
        variantId: varA.id,
        sourceOrderId: paidOrder.id,
        linkedDeliverableCode: 'DLV-ORD-1',
        nowMs: 2_500,
      });
      expect(() => CrmOpportunitySchema.parse(opp)).not.toThrow();
      expect(opp.version).toBe(1);

      const lookupByOrder = await CrmRepo.getOpportunityByOrderId(tx, paidOrder.id);
      expect(lookupByOrder?.id).toBe(opp.id);

      const moved = await CrmRepo.updateOpportunityStageVersioned(tx, {
        opportunityId: opp.id,
        toStage: 'RETENTION_OR_LOST',
        expectedVersion: 1,
        nowMs: 3_000,
      });
      expect(moved?.version).toBe(2);

      // Stale expectedVersion=1 returns null for optimistic concurrency lock
      const staleMove = await CrmRepo.updateOpportunityStageVersioned(tx, {
        opportunityId: opp.id,
        toStage: 'WON',
        expectedVersion: 1,
        nowMs: 3_100,
      });
      expect(staleMove).toBeNull();

      return paidOrder;
    });

    // wsB sees zero orders and zero CRM opportunities
    const leakedOrder = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      CheckoutRepo.getCheckoutOrderById(tx, order.id),
    );
    const leakedOpps = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      CrmRepo.listOpportunitiesByWorkspace(tx),
    );
    expect(leakedOrder).toBeNull();
    expect(leakedOpps).toEqual([]);
  });
});

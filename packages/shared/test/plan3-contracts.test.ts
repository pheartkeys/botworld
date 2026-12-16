import { describe, expect, it } from 'vitest';
import {
  CRM_PIPELINE_STAGES,
  CheckoutOfferSchema,
  CheckoutQuoteSchema,
  CouponRuleSchema,
  CrmContactSchema,
  CrmOpportunitySchema,
  FLOW_DOMAINS,
  FLOW_NODE_KINDS,
  FlowBlueprintSchema,
  FlowRunRecordSchema,
  FlowVariantSchema,
  FunnelVariantMetricsSchema,
  OrderBumpSchema,
  ProcessVariantMetricsSchema,
} from '../src/index.js';

describe('Plan 3 shared contracts (Unified FlowBlueprint, BYOK Checkout, Kanban CRM)', () => {
  it('locks symmetrical FlowBlueprint domains, @semver block specs, and 6 CRM stages', () => {
    expect(FLOW_DOMAINS).toEqual(['OPERATIONAL_PROCESS', 'SALES_FUNNEL', 'HYBRID_VALUE_STREAM']);
    expect(FLOW_NODE_KINDS).toContain('OFFER_CHECKOUT');
    expect(FLOW_NODE_KINDS).toContain('DETERMINISTIC_QA_STEP');
    expect(CRM_PIPELINE_STAGES).toEqual([
      'NEW_LEAD',
      'QUALIFIED',
      'CHECKOUT_STARTED',
      'WON',
      'FULFILLMENT_ACTIVE',
      'RETENTION_OR_LOST',
    ]);

    const sop = FlowBlueprintSchema.parse({
      id: 'bp-sop-1',
      workspaceId: 'ws-1',
      domain: 'OPERATIONAL_PROCESS',
      slug: 'client-onboarding-sop',
      title: '24h Client Fulfillment & QA SOP',
      semver: '1.2.0',
      slaTargetMs: 86_400_000,
      nodes: [
        { id: 'n1', kind: 'SOP_INTAKE_FORM', blockType: 'SopIntakeBlock@1.0.0', label: 'Brief Intake', props: {} },
        { id: 'n2', kind: 'DETERMINISTIC_QA_STEP', blockType: 'QaGateBlock@1.0.0', label: 'QA Gate', props: {} },
      ],
      edges: [{ fromNodeId: 'n1', toNodeId: 'n2' }],
      status: 'DRAFT',
      createdAtMs: 1_000,
    });
    expect(sop.domain).toBe('OPERATIONAL_PROCESS');

    const variant = FlowVariantSchema.parse({
      id: 'var-b',
      blueprintId: 'bp-sop-1',
      name: 'Variant B',
      nodesOverride: sop.nodes,
      edgesOverride: sop.edges,
      trafficWeightBps: 5000,
      createdAtMs: 1_100,
    });
    expect(variant.trafficWeightBps).toBe(5000);

    const run = FlowRunRecordSchema.parse({
      id: 'run-1',
      workspaceId: 'ws-1',
      blueprintId: 'bp-sop-1',
      variantId: 'var-b',
      subjectKey: 'ticket-1',
      actorOccupantId: 'bot-1',
      cycleTimeMs: 400,
      queueWaitMs: 50,
      reworkCount: 0,
      slaMet: true,
      converted: false,
      revenueCents: 0,
      deliverableCode: 'DLV-SOP-1',
      createdAtMs: 1_200,
    });
    expect(run.slaMet).toBe(true);

    const funnelMetrics = FunnelVariantMetricsSchema.parse({ cvr: 0.25, aovCents: 9900 });
    const processMetrics = ProcessVariantMetricsSchema.parse({
      meanCycleTimeMs: 3200,
      meanQueueWaitMs: 600,
      reworkRate: 0.02,
      slaHitRate: 0.97,
    });
    expect(funnelMetrics.cvr).toBe(0.25);
    expect(processMetrics.slaHitRate).toBe(0.97);
  });

  it('rejects unversioned blockType strings, invalid semver, negative checkout totals, and invalid CRM opportunity versions', () => {
    expect(() =>
      FlowBlueprintSchema.parse({
        id: 'bp-bad',
        workspaceId: 'ws-1',
        domain: 'SALES_FUNNEL',
        slug: 'bad-funnel',
        title: 'Unversioned Funnel',
        semver: '1.0.0',
        nodes: [{ id: 'n1', kind: 'LANDING_HERO', blockType: 'HeroWithoutSemver', label: 'Hero', props: {} }],
        edges: [],
        status: 'DRAFT',
        createdAtMs: 1_000,
      }),
    ).toThrow();

    expect(() =>
      FlowBlueprintSchema.parse({
        id: 'bp-bad-ver',
        workspaceId: 'ws-1',
        domain: 'SALES_FUNNEL',
        slug: 'bad-semver',
        title: 'Bad Semver',
        semver: 'v1',
        nodes: [],
        edges: [],
        status: 'DRAFT',
        createdAtMs: 1_000,
      }),
    ).toThrow();

    expect(() =>
      CheckoutQuoteSchema.parse({
        currency: 'USD',
        subtotalCents: 5000,
        bumpsTotalCents: 0,
        discountCents: 6000,
        totalCents: -1000,
      }),
    ).toThrow();

    const offer = CheckoutOfferSchema.parse({
      id: 'off-1',
      workspaceId: 'ws-1',
      blueprintId: 'bp-1',
      title: 'Core Audit',
      currency: 'USD',
      priceCents: 20_000,
    });
    const bump = OrderBumpSchema.parse({
      id: 'bump-1',
      workspaceId: 'ws-1',
      offerId: offer.id,
      title: 'Hook Pack',
      currency: 'USD',
      priceCents: 5_000,
    });
    const coupon = CouponRuleSchema.parse({
      id: 'coup-1',
      workspaceId: 'ws-1',
      code: 'LAUNCH20',
      kind: 'PERCENT_BPS',
      percentBps: 2000,
      currency: 'USD',
      maxRedemptions: 10,
      expiresAtMs: 50_000,
    });
    expect(bump.priceCents).toBe(5_000);
    expect(coupon.code).toBe('LAUNCH20');

    const contact = CrmContactSchema.parse({
      id: 'c-1',
      workspaceId: 'ws-1',
      email: 'buyer@acme.example',
      displayName: 'Alex Buyer',
      createdAtMs: 1_000,
    });
    expect(contact.email).toBe('buyer@acme.example');

    const opp = CrmOpportunitySchema.parse({
      id: 'opp-1',
      workspaceId: 'ws-1',
      contactId: 'c-1',
      title: 'Northstar Retainer',
      stage: 'WON',
      valueCents: 150_000,
      linkedDeliverableCode: 'DLV-ORD-101',
      version: 2,
      updatedAtMs: 1_000,
    });
    expect(opp.version).toBe(2);

    expect(() =>
      CrmOpportunitySchema.parse({
        id: 'opp-bad',
        workspaceId: 'ws-1',
        contactId: 'c-1',
        title: 'Bad Version',
        stage: 'NEW_LEAD',
        valueCents: 0,
        version: 0,
        updatedAtMs: 1_000,
      }),
    ).toThrow();
  });
});

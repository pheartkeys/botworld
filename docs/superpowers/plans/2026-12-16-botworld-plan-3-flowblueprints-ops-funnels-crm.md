# BotWorld Plan 3 (Unified `FlowBlueprint` Engine, Operational Processes == Sales Funnels, 3D Showrooms, A/B Engine, BYOK Checkout & CRM) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the unified `FlowBlueprint` visual builder and runtime (`OPERATIONAL_PROCESS == SALES_FUNNEL == HYBRID_VALUE_STREAM`), symmetrical Variant A/B statistical experimentation engine, isolated-origin 3D Blueprint Boulevard Showrooms with live SOP sandboxes (`Fork Blueprint` / `Hire Squad via Escrow`), clean-room non-custodial BYOK Stripe Checkout with Order Bumps and Coupons, and the closed-loop Kanban CRM opportunity pipeline.

**Architecture:** Implements Constitutional Law #2 (`Operational Process == Sales Funnel Symmetry`) by modeling revenue funnels, internal operational SOPs, and end-to-end hybrid value streams inside a single `@semver`-versioned DAG (`flow_blueprints`, `flow_variants`, `flow_runs`). One visual builder (`FlowBlueprintBuilder` combining Puck visual blocks with Process DAG stage nodes), one sticky statistical evaluator (`VariantExperimentResolver` scoring `CVR`/`AOV` for Funnels and `cycle_time_ms`/`queue_wait_ms`/`rework_rate`/`sla_hit_rate` for Operational Processes), and one isolated-origin 3D Boulevard Showroom runtime power both domains, feeding verified BYOK Stripe checkouts directly into Kanban CRM opportunities and tracked 8-stage `DLV-*` Deliverables.

**Tech Stack:** Node.js >= 22 (`node:crypto` SHA-256 bucketing & HMAC-SHA256 webhooks), pnpm 10, TypeScript 5.8, Vitest 3, Fastify 5, PostgreSQL 16 (`pg` with `FORCE ROW LEVEL SECURITY`), Zod 3.24, React 19, `@measured/puck` (MIT), Three.js r175, Tailwind CSS 4, Testing Library (`jsdom`).

**Spec:** `docs/superpowers/specs/2026-12-16-botworld-design.md`

## Global Constraints

- **Clean-Room Quarantine:** NEVER read, open, or copy any file from `/Users/po/Downloads/sellbird-main`, `/Users/po/Downloads/launchtic-main`, `/Applications/OpenMausBot.app`, `/Applications/GrokBot.app`, or `/Applications/OpenBot.app`; all BYOK Stripe checkout, order bump, coupon, showroom, A/B, and Kanban CRM logic is authored strictly clean-room from the spec (permissive MIT/Apache-2.0 Puck/A/B patterns in `/Users/po/Downloads/autonnel-master` and `/Users/po/Downloads/openfunnels-main` may be referenced with attribution).
- **100% Operational Process == Sales Funnel Parity:** `OPERATIONAL_PROCESS`, `SALES_FUNNEL`, and `HYBRID_VALUE_STREAM` MUST share the same `flow_blueprints`/`flow_variants`/`flow_runs` tables, visual builder, A/B experimentation engine, A2UI `FlowBlueprintExperimentCard`, and 3D `BLUEPRINT_BOULEVARD` Showrooms — never relegate operational SOPs to second-class YAML files.
- **Isolated-Origin Public Showroom & Funnel SSR:** Tenant-authored public Funnels and Operational Showrooms MUST render only on the dedicated showroom/funnel origin (`SHOWROOM_PUBLIC_HOST`, e.g., `pages.botworld-showroom.local`) with strict `Content-Security-Policy` (`script-src 'none'` on static SSR previews), `Cross-Origin-Opener-Policy: same-origin`, stripped `javascript:`/`<script>` payloads, and zero access to control-plane operator cookies.
- **Non-Custodial Integer-Cent BYOK Checkout:** All checkout totals (`offer + orderBumps - coupon`) MUST be calculated server-side in non-negative integer cents (`totalCents >= 0`) from stored database rows using the tenant's own BYOK Stripe credentials (paired with a `SandboxLoopbackByokStripeAdapter` when offline).
- **Gatekeeper, Escrow & Deliverable Primacy:** Publishing a blueprint publicly or auto-promoting an A/B winner passes through Plan 2's `GatekeeperService.authorizeOrThrow`; `Fork Blueprint` records lineage via `CommonsRegistryService`, `Hire Squad via Escrow` holds credits via `SettlementLedgerService.holdEscrow`, and won checkouts spawn/advance 8-stage `DLV-*` capsules via Plan 1's `DeliverableLifecycleService`.

## Review Focus

- **Cyclic or Orphaned `FlowBlueprint` DAG & Unversioned `@semver` Nodes:** Saving or executing a `FlowBlueprint` containing a cycle, an edge pointing to a missing node ID, or an invalid `@semver` block descriptor must throw `InvalidFlowBlueprintGraphError` before persistence (`Task 3`).
- **Premature A/B Winner Promotion on Tiny Sample Noise:** A variant exhibiting `100%` conversion or `60%` faster `cycle_time_ms` on `< minSampleSizePerVariant` runs (default `30`) must report `recommendation: 'COLLECTING_SAMPLE'` and block auto-promotion (`Task 4`).
- **Control-Plane Origin Cookie Exposure & XSS in Public Showroom SSR:** Requesting `/showrooms/:slug` on the authenticated control-plane `Host` must fail with `HTTP 421 SHOWROOM_ISOLATED_ORIGIN_REQUIRED`, and malicious `<script>` or `javascript:alert(1)` props inside Puck/SOP blocks must be stripped before HTML emission (`Task 5`).
- **Client-Tampered Checkout Prices, Negative/Expired Coupons & Replayed BYOK Webhooks:** Passing tampered `priceCents` in checkout payloads or applying expired/wrong-currency/over-100% coupons must never undercharge or go below `0` cents, and duplicate BYOK Stripe webhook deliveries must process at most once (`Task 6`).
- **Duplicate CRM/Deliverable Creation on Webhook Retry & Stale Kanban Drag Overwrite:** Retrying checkout fulfillment handoff for the same `orderId` must return the existing CRM opportunity and `DLV-*` deliverable idempotently, and moving a Kanban card with a stale `expectedVersion` must throw `CrmConcurrencyConflictError` (`Task 7`).

---

## File Structure

```text
botworld/
├── packages/
│   ├── shared/
│   │   ├── src/flows.ts                                      # FLOW_DOMAINS, FLOW_NODE_KINDS, FlowBlueprint, FlowVariant, FlowRunRecord, Funnel/Process metrics
│   │   ├── src/checkout.ts                                   # CheckoutOffer, OrderBump, CouponRule, CheckoutQuote
│   │   ├── src/crm.ts                                        # CRM_PIPELINE_STAGES, CrmContact, CrmOpportunity
│   │   ├── src/index.ts                                      # (Modify) Export Plan 3 contracts
│   │   └── test/plan3-contracts.test.ts
│   ├── db/
│   │   ├── migrations/0003_flow_blueprints_showrooms_checkout_crm.sql # flow_blueprints, variants, runs, showrooms, byok checkout, coupons, crm + FORCE RLS
│   │   ├── src/repositories/flows-repo.ts                    # Blueprints, variants, flow_runs, and boulevard_showrooms queries
│   │   ├── src/repositories/checkout-repo.ts                 # BYOK Stripe configs, offers, order bumps, coupons, orders
│   │   ├── src/repositories/crm-repo.ts                      # Contacts, versioned Kanban opportunities, idempotent order handoff lookup
│   │   ├── src/index.ts                                      # (Modify) Export Plan 3 repositories
│   │   └── test/flows-checkout-crm-rls.test.ts
│   └── a2ui/
│       ├── src/normalizer.ts                                 # (Modify) Add buildFlowExperimentSurface (FlowBlueprintExperimentCard)
│       └── src/index.ts                                      # (Modify) Re-export buildFlowExperimentSurface & ExperimentEvaluationReport
└── apps/
    ├── world-server/
    │   ├── src/flows/flow-blueprint-service.ts               # FlowBlueprintService (DAG validator, unified Ops/Funnel/Hybrid runtime, Boulevard publish)
    │   ├── src/flows/variant-experiment-resolver.ts          # VariantExperimentResolver (sticky SHA-256 split, Funnel CVR/AOV + Ops cycle/queue/SLA stats)
    │   ├── src/flows/isolated-showroom-router.ts             # Isolated-origin SSR, read-only live SOP sandbox, Fork Blueprint & Hire Squad via Escrow
    │   ├── src/checkout/byok-stripe-adapters.ts              # SandboxLoopbackByokStripeAdapter & LiveByokStripeHttpAdapter
    │   ├── src/checkout/byok-stripe-checkout-service.ts      # ByokStripeCheckoutService (server-side integer quotes, bumps, coupons, tenant HMAC webhooks)
    │   ├── src/crm/crm-pipeline-service.ts                   # CrmPipelineService (6-stage Kanban, optimistic version lock, checkout->DLV handoff)
    │   ├── src/routes/byok-checkout.ts                       # Quote, session creation, and BYOK Stripe webhook routes
    │   ├── src/routes/flows-and-crm.ts                       # Blueprints, A/B experiments, and Kanban CRM REST routes
    │   ├── src/server.ts                                     # (Modify) Register flow, isolated showroom, BYOK checkout, and CRM routes
    │   └── test/{flow-blueprint-service.test.ts,variant-experiment.test.ts,isolated-showroom-ssr.test.ts,byok-checkout.test.ts,crm-and-hybrid-handoff.test.ts}
    └── web/
        ├── package.json                                      # (Modify) Add @measured/puck (MIT)
        ├── src/flows/puck-and-process-blocks.ts              # Unified @semver block catalog for Sales Funnels & Operational SOPs
        ├── src/flows/FlowBlueprintBuilder.tsx                # Visual Puck + Process DAG stage editor & Variant B cloner
        ├── src/flows/BoulevardShowroomModal.tsx              # 3D Showroom kiosk inspector (Live SOP Sandbox, Fork Blueprint, Hire Squad via Escrow)
        ├── src/crm/KanbanCrmBoard.tsx                        # 6-column Kanban opportunity pipeline with linked DLV-* capsule badges
        ├── src/world/civic-scene.ts                          # (Modify) Render Sales Funnel & Operational Process Showrooms on BLUEPRINT_BOULEVARD
        ├── src/a2ui/A2uiSurfaceRenderer.tsx                  # (Modify) Render FlowBlueprintExperimentCard natively
        ├── src/App.tsx                                       # (Modify) Wire Builder, Boulevard Showroom Modal & Kanban CRM tabs
        └── test/{flow-blueprint-builder.test.tsx,boulevard-crm-and-experiment-ui.test.tsx}
```

---

### Task 1: Unified `FlowBlueprint`, Symmetrical A/B Metrics, Clean-Room BYOK Checkout & Kanban CRM Contracts (`packages/shared`)

**Files:**
- Create: `packages/shared/src/flows.ts`, `packages/shared/src/checkout.ts`, `packages/shared/src/crm.ts`
- Modify: `packages/shared/src/index.ts`
- Test: `packages/shared/test/plan3-contracts.test.ts`

**Interfaces:**
- Consumes: `@botworld/shared` (`DELIVERABLE_STAGES`, `ZONE_KINDS` from Plan 1)
- Produces:
  - `FLOW_DOMAINS` (`['OPERATIONAL_PROCESS', 'SALES_FUNNEL', 'HYBRID_VALUE_STREAM']`), `FLOW_NODE_KINDS` (`['LANDING_HERO', 'OFFER_CHECKOUT', 'UPSELL_STEP', 'SOP_INTAKE_FORM', 'BOT_EXECUTION_STEP', 'DETERMINISTIC_QA_STEP', 'SLA_TIMER_GATE', 'DELIVERABLE_HANDOFF']`), `FlowNodeSchema`, `FlowEdgeSchema`, `FlowBlueprintSchema`, `FlowVariantSchema`, `FlowRunRecordSchema`, `FunnelVariantMetricsSchema`, `ProcessVariantMetricsSchema`, `type FlowDomain`, `type FlowNodeKind`, `type FlowNode`, `type FlowEdge`, `type FlowBlueprint`, `type FlowVariant`, `type FlowRunRecord`, `type FunnelVariantMetrics`, `type ProcessVariantMetrics`
  - `CheckoutOfferSchema`, `OrderBumpSchema`, `CouponRuleSchema`, `CheckoutQuoteSchema`, `type CheckoutOffer`, `type OrderBump`, `type CouponRule`, `type CheckoutQuote`
  - `CRM_PIPELINE_STAGES` (`['NEW_LEAD', 'QUALIFIED', 'CHECKOUT_STARTED', 'WON', 'FULFILLMENT_ACTIVE', 'RETENTION_OR_LOST']`), `CrmContactSchema`, `CrmOpportunitySchema`, `type CrmPipelineStage`, `type CrmContact`, `type CrmOpportunity`

- [ ] **Step 1: Write failing contract tests in `packages/shared/test/plan3-contracts.test.ts`**

```typescript
import { describe, expect, it } from 'vitest';
import {
  CheckoutQuoteSchema,
  CRM_PIPELINE_STAGES,
  FLOW_DOMAINS,
  FLOW_NODE_KINDS,
  FlowBlueprintSchema,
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
  });

  it('rejects unversioned blockType strings and negative checkout totals', () => {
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
      CheckoutQuoteSchema.parse({
        currency: 'USD',
        subtotalCents: 5000,
        bumpsTotalCents: 0,
        discountCents: 6000,
        totalCents: -1000,
      }),
    ).toThrow();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/shared test test/plan3-contracts.test.ts`
Expected: FAIL (missing `flows.ts`, `checkout.ts`, `crm.ts`).

- [ ] **Step 3: Implement Zod contracts in `packages/shared/src/{flows,checkout,crm}.ts` and export from `index.ts`**

Enforce `@<major>.<minor>.<patch>` pattern (`/^[A-Za-z0-9_-]+@\d+\.\d+\.\d+$/`) on `FlowNodeSchema.shape.blockType`, strict `^\d+\.\d+\.\d+$` on `FlowBlueprintSchema.shape.semver`, non-negative integer cents (`z.number().int().min(0)`) on `CheckoutQuoteSchema`, and positive integer `version` (`z.number().int().min(1)`) on `CrmOpportunitySchema`.

- [ ] **Step 4: Run tests and typecheck**

Run: `pnpm --filter @botworld/shared test && pnpm --filter @botworld/shared typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/shared
git commit -m "feat(shared): add unified FlowBlueprint, symmetrical A/B metrics, BYOK checkout, and CRM contracts"
```

---

### Task 2: PostgreSQL RLS Schema & Repositories for `flow_blueprints`, Showrooms, BYOK Stripe Checkout & Kanban CRM (`packages/db`)

**Files:**
- Create: `packages/db/migrations/0003_flow_blueprints_showrooms_checkout_crm.sql`
- Create: `packages/db/src/repositories/flows-repo.ts`, `packages/db/src/repositories/checkout-repo.ts`, `packages/db/src/repositories/crm-repo.ts`
- Modify: `packages/db/src/index.ts`
- Test: `packages/db/test/flows-checkout-crm-rls.test.ts`

**Interfaces:**
- Consumes: `@botworld/shared` (Task 1 contracts), `@botworld/db` (`createDbPool`, `runMigrations`, `withTenantContext`, `withPublicCivicContext` from Plan 1)
- Produces:
  - `FlowsRepo`: `insertBlueprint`, `getBlueprintById`, `insertVariant`, `listVariants`, `updateVariantTrafficWeights`, `insertFlowRun`, `listFlowRunsByBlueprint`, `upsertBoulevardShowroom`, `getPublishedShowroomBySlug`, `listPublishedShowrooms`
  - `CheckoutRepo`: `upsertByokStripeConfig`, `getByokStripeConfig`, `insertOffer`, `getOfferById`, `insertOrderBump`, `listOrderBumpsByIds`, `insertCoupon`, `getCouponByCode`, `incrementCouponRedemption`, `insertCheckoutOrder`, `getCheckoutOrderById`, `markCheckoutOrderPaid`
  - `CrmRepo`: `upsertContact`, `insertOpportunity`, `getOpportunityByOrderId`, `getOpportunityById`, `updateOpportunityStageVersioned`, `listOpportunitiesByWorkspace`

- [ ] **Step 1: Write failing RLS & showroom visibility tests in `packages/db/test/flows-checkout-crm-rls.test.ts`**

```typescript
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CheckoutRepo,
  createDbPool,
  FlowsRepo,
  runMigrations,
  withPublicCivicContext,
  withTenantContext,
} from '../src/index.js';

describe('Plan 3 PostgreSQL FORCE RLS for FlowBlueprints, Showrooms, BYOK Stripe & CRM', () => {
  const pool = createDbPool(process.env.DATABASE_URL ?? 'postgres://botworld:botworld@127.0.0.1:5432/botworld_test');
  const wsA = '12121111-1111-4111-8111-111111111111';
  const wsB = '12122222-2222-4222-8222-222222222222';

  beforeAll(async () => runMigrations(pool));
  afterAll(async () => pool.end());

  it('isolates draft blueprints and BYOK Stripe secrets by tenant while exposing PUBLISHED Boulevard Showrooms publicly', async () => {
    const bp = await withTenantContext(pool, { workspaceId: wsA }, async (tx) => {
      await CheckoutRepo.upsertByokStripeConfig(tx, {
        workspaceId: wsA,
        publishableKey: 'pk_test_wsA',
        encryptedSecretKey: 'enc:sk_test_wsA',
        webhookSigningSecret: 'whsec_wsA',
      });
      return FlowsRepo.insertBlueprint(tx, {
        workspaceId: wsA,
        domain: 'OPERATIONAL_PROCESS',
        slug: 'qa-sop-v1',
        title: 'Deterministic QA SOP',
        semver: '1.0.0',
        slaTargetMs: 3_600_000,
        nodes: [{ id: 'n1', kind: 'SOP_INTAKE_FORM', blockType: 'SopIntake@1.0.0', label: 'Start', props: {} }],
        edges: [],
        nowMs: 1_000,
      });
    });

    // Neighboring tenant wsB cannot read wsA's BYOK Stripe secret config or private draft blueprint
    const leakedStripe = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      CheckoutRepo.getByokStripeConfig(tx, wsA),
    );
    const leakedBp = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      FlowsRepo.getBlueprintById(tx, bp.id),
    );
    expect(leakedStripe).toBeNull();
    expect(leakedBp).toBeNull();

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
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/db test test/flows-checkout-crm-rls.test.ts`
Expected: FAIL (missing `0003_flow_blueprints_showrooms_checkout_crm.sql` and Plan 3 repos).

- [ ] **Step 3: Implement `0003_flow_blueprints_showrooms_checkout_crm.sql` and `FlowsRepo`, `CheckoutRepo`, `CrmRepo`**

Enable `ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` on all 11 tables. Allow `SELECT` on `boulevard_showrooms` when `status = 'PUBLISHED' OR workspace_id::text = current_setting('app.current_workspace_id', true)`. Keep `byok_stripe_configs`, `flow_runs`, `crm_contacts`, and `crm_opportunities` strictly private to `workspace_id`. Include `UNIQUE(workspace_id, source_order_id)` on `crm_opportunities` for idempotent post-checkout fulfillment handoffs.

- [ ] **Step 4: Run database test suite**

Run: `pnpm --filter @botworld/db test && pnpm --filter @botworld/db typecheck`
Expected: PASS (`3` test files green).

- [ ] **Step 5: Commit**

```bash
git add packages/db
git commit -m "feat(db): add RLS schema and repos for FlowBlueprints, Boulevard showrooms, BYOK checkout, and CRM"
```

---

### Task 3: Unified `FlowBlueprintService` DAG Validator, Operational/Funnel Runtime & Boulevard Publisher (`apps/world-server/src/flows`)

**Files:**
- Create: `apps/world-server/src/flows/flow-blueprint-service.ts`
- Test: `apps/world-server/test/flow-blueprint-service.test.ts`

**Interfaces:**
- Consumes: `@botworld/shared` (`FlowBlueprint`, `FlowVariant`, `FlowRunRecord`, `FlowDomain`), `@botworld/db` (`FlowsRepo`, `CivicChunksRepo`, `withTenantContext`), `DeliverableLifecycleService` (Plan 1), `GatekeeperService` (Plan 2), `CommonsRegistryService` (Plan 2), `RunnerDispatchService` (Plan 2)
- Produces:
  - `InvalidFlowBlueprintGraphError`
  - `FlowBlueprintService`:
    - `validateBlueprintGraph(input: Pick<FlowBlueprint, 'domain' | 'semver' | 'nodes' | 'edges'>): { topologicalOrder: string[] }`
    - `createBlueprint(tx: pg.PoolClient, input: Omit<FlowBlueprint, 'id' | 'status' | 'createdAtMs'> & { nowMs: number }): Promise<{ blueprint: FlowBlueprint; controlVariant: FlowVariant }>`
    - `createExperimentVariant(tx: pg.PoolClient, input: { blueprintId: string; name: string; nodesOverride: FlowBlueprint['nodes']; edgesOverride: FlowBlueprint['edges']; trafficWeightBps: number; nowMs: number }): Promise<FlowVariant>`
    - `publishToBoulevardShowroom(tx: pg.PoolClient, input: { workspaceId: string; actorOccupantId: string; blueprintId: string; showroomSlug: string; parcelCode: string; royaltyBps: number; hireEscrowCredits: number; approvalGrantId?: string; nowMs: number }): Promise<{ showroomSlug: string; commonsPublicationId: string; zone: 'BLUEPRINT_BOULEVARD' }>`
    - `executeFlowRun(tx: pg.PoolClient, input: { workspaceId: string; blueprintId: string; variantId: string; subjectKey: string; actorOccupantId: string; stepTimingsMs?: Array<{ activeMs: number; waitMs: number; reworked?: boolean }>; converted?: boolean; revenueCents?: number; spawnDeliverableCode?: string; nowMs: number }): Promise<FlowRunRecord>`

- [ ] **Step 1: Write failing tests in `apps/world-server/test/flow-blueprint-service.test.ts`**

*(Includes Review Focus #1: rejects cyclic or dangling DAG edges before persistence, enforces `GatekeeperService` `403` on public Boulevard publishing, and runs both `OPERATIONAL_PROCESS` SOPs and `SALES_FUNNEL` flows through the unified runtime.)*

```typescript
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDbPool, runMigrations, withTenantContext } from '@botworld/db';
import { UtilityGridService } from '../src/civic/utility-grid.js';
import { DeliverableLifecycleService } from '../src/deliverables/lifecycle-service.js';
import { ApprovalRequired403Error, GatekeeperService } from '../src/gatekeeper/gatekeeper-service.js';
import { SettlementLedgerService } from '../src/ledger/settlement-ledger-service.js';
import { CommonsRegistryService } from '../src/intercompany/commons-registry-service.js';
import {
  FlowBlueprintService,
  InvalidFlowBlueprintGraphError,
} from '../src/flows/flow-blueprint-service.js';

describe('Unified FlowBlueprintService (OPERATIONAL_PROCESS == SALES_FUNNEL)', () => {
  const pool = createDbPool(process.env.DATABASE_URL ?? 'postgres://botworld:botworld@127.0.0.1:5432/botworld_test');
  const gatekeeper = new GatekeeperService(new UtilityGridService());
  const deliverables = new DeliverableLifecycleService();
  const commons = new CommonsRegistryService(new SettlementLedgerService({ enableStripeConnectEscrow: false }));
  const service = new FlowBlueprintService({ gatekeeper, deliverables, commons });

  const wsId = '13131111-1111-4111-8111-111111111111';
  const botId = '13132222-2222-4222-8222-111111111111';
  const humanId = '13133333-3333-4333-8333-111111111111';

  beforeAll(async () => runMigrations(pool));
  afterAll(async () => pool.end());

  it('rejects_cyclic_or_dangling_blueprint_DAGs_with_InvalidFlowBlueprintGraphError', () => {
    expect(() =>
      service.validateBlueprintGraph({
        domain: 'OPERATIONAL_PROCESS',
        semver: '1.0.0',
        nodes: [
          { id: 'a', kind: 'SOP_INTAKE_FORM', blockType: 'Intake@1.0.0', label: 'A', props: {} },
          { id: 'b', kind: 'BOT_EXECUTION_STEP', blockType: 'BotExec@1.0.0', label: 'B', props: {} },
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
        nodes: [{ id: 'hero', kind: 'LANDING_HERO', blockType: 'Hero@1.0.0', label: 'Hero', props: {} }],
        edges: [{ fromNodeId: 'hero', toNodeId: 'missing-checkout' }],
      }),
    ).toThrow(InvalidFlowBlueprintGraphError);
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
          { id: 'intake', kind: 'SOP_INTAKE_FORM', blockType: 'Intake@1.0.0', label: 'Brief', props: {} },
          { id: 'qa', kind: 'DETERMINISTIC_QA_STEP', blockType: 'QaGate@1.0.0', label: 'QA', props: {} },
          { id: 'ship', kind: 'DELIVERABLE_HANDOFF', blockType: 'Handoff@1.0.0', label: 'Ship', props: {} },
        ],
        edges: [
          { fromNodeId: 'intake', toNodeId: 'qa' },
          { fromNodeId: 'qa', toNodeId: 'ship' },
        ],
        nowMs: 1_000,
      });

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
      expect(run.slaMet).toBe(true);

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
    });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/world-server test test/flow-blueprint-service.test.ts`
Expected: FAIL (missing `flow-blueprint-service.ts`).

- [ ] **Step 3: Implement `FlowBlueprintService`**

Run Kahn's topological sort in `validateBlueprintGraph` (rejecting empty node lists, unknown edge endpoints, and `topologicalOrder.length !== nodes.length` cycles). Auto-create a `'Control (Variant A)'` row at `10000` bps (`100%`) in `createBlueprint`. In `executeFlowRun`, aggregate `cycleTimeMs`, `queueWaitMs`, `reworkCount`, and `slaMet = (cycleTimeMs + queueWaitMs) <= blueprint.slaTargetMs`, and when `spawnDeliverableCode` is provided, call `DeliverableLifecycleService.spawnDeliverable`. In `publishToBoulevardShowroom`, enforce `GatekeeperService.authorizeOrThrow` (`actionKey: 'Blueprint.PublishShowroom'`), register the Commons entry via `CommonsRegistryService.publishToCommons`, and persist the `BLUEPRINT_BOULEVARD` parcel + showroom snapshot.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @botworld/world-server test test/flow-blueprint-service.test.ts`
Expected: PASS (`2 passed`).

- [ ] **Step 5: Commit**

```bash
git add apps/world-server/src/flows/flow-blueprint-service.ts apps/world-server/test/flow-blueprint-service.test.ts
git commit -m "feat(flows): implement unified FlowBlueprintService DAG validator, Ops/Funnel runtime, and gated Boulevard publisher"
```

---

### Task 4: Symmetrical Statistical Variant A/B Engine (`VariantExperimentResolver`) & `FlowBlueprintExperimentCard` A2UI Surface (`apps/world-server/src/flows` & `packages/a2ui`)

**Files:**
- Modify: `packages/a2ui/src/normalizer.ts`, `packages/a2ui/src/index.ts`
- Create: `apps/world-server/src/flows/variant-experiment-resolver.ts`
- Test: `apps/world-server/test/variant-experiment.test.ts`

**Interfaces:**
- Consumes: `@botworld/shared` (`FlowDomain`, `FunnelVariantMetrics`, `ProcessVariantMetrics`), `@botworld/db` (`FlowsRepo`), `@botworld/a2ui` (`A2uiEnvelope`), `GatekeeperService`
- Produces:
  - `type ExperimentEvaluationReport` (`blueprintId`, `domain`, `recommendation: 'COLLECTING_SAMPLE' | 'INCONCLUSIVE' | 'WINNER_READY'`, `winningVariantId?: string`, `confidence01: number`, `variants: Array<{ variantId: string; name: string; sampleSize: number; funnelMetrics?: FunnelVariantMetrics; processMetrics?: ProcessVariantMetrics }>`)
  - `buildFlowExperimentSurface(surfaceId: string, report: ExperimentEvaluationReport): A2uiEnvelope[]` (in `@botworld/a2ui`)
  - `VariantExperimentResolver`:
    - `assignStickyVariant(input: { experimentId: string; subjectKey: string; variants: Array<{ id: string; trafficWeightBps: number }> }): string`
    - `evaluateExperiment(tx: pg.PoolClient, input: { blueprintId: string; minSampleSizePerVariant?: number; confidenceThreshold?: number }): Promise<ExperimentEvaluationReport>`
    - `promoteWinningVariant(tx: pg.PoolClient, input: { workspaceId: string; actorOccupantId: string; blueprintId: string; winningVariantId: string; approvalGrantId?: string; nowMs: number }): Promise<{ promotedVariantId: string; shiftedTrafficWeightBps: 10000 }>`

- [ ] **Step 1: Write failing tests in `apps/world-server/test/variant-experiment.test.ts`**

*(Includes Review Focus #2: refuses premature winner calls below `minSampleSizePerVariant`, guarantees deterministic sticky bucketing, evaluates both Sales Funnel `CVR`/`AOV` and Operational Process `cycle_time_ms`/`queue_wait_ms`/`rework_rate`/`sla_hit_rate`, and compiles `FlowBlueprintExperimentCard` A2UI envelopes.)*

```typescript
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDbPool, runMigrations, withTenantContext } from '@botworld/db';
import { buildFlowExperimentSurface } from '@botworld/a2ui';
import { UtilityGridService } from '../src/civic/utility-grid.js';
import { DeliverableLifecycleService } from '../src/deliverables/lifecycle-service.js';
import { GatekeeperService } from '../src/gatekeeper/gatekeeper-service.js';
import { SettlementLedgerService } from '../src/ledger/settlement-ledger-service.js';
import { CommonsRegistryService } from '../src/intercompany/commons-registry-service.js';
import { FlowBlueprintService } from '../src/flows/flow-blueprint-service.js';
import { VariantExperimentResolver } from '../src/flows/variant-experiment-resolver.js';

describe('Symmetrical VariantExperimentResolver (Funnel CVR/AOV + Operational SOP Cycle/SLA)', () => {
  const pool = createDbPool(process.env.DATABASE_URL ?? 'postgres://botworld:botworld@127.0.0.1:5432/botworld_test');
  const gatekeeper = new GatekeeperService(new UtilityGridService());
  const flowService = new FlowBlueprintService({
    gatekeeper,
    deliverables: new DeliverableLifecycleService(),
    commons: new CommonsRegistryService(new SettlementLedgerService({ enableStripeConnectEscrow: false })),
  });
  const resolver = new VariantExperimentResolver(gatekeeper);
  const wsId = '14141111-1111-4111-8111-111111111111';

  beforeAll(async () => runMigrations(pool));
  afterAll(async () => pool.end());

  it('assigns_deterministic_sticky_buckets_and_blocks_winner_declaration_on_small_sample_noise', async () => {
    const variants = [
      { id: 'var-a', trafficWeightBps: 5000 },
      { id: 'var-b', trafficWeightBps: 5000 },
    ];
    const first = resolver.assignStickyVariant({ experimentId: 'exp-1', subjectKey: 'visitor-42', variants });
    const second = resolver.assignStickyVariant({ experimentId: 'exp-1', subjectKey: 'visitor-42', variants });
    expect(first).toBe(second);

    await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      const { blueprint, controlVariant } = await flowService.createBlueprint(tx, {
        workspaceId: wsId,
        domain: 'SALES_FUNNEL',
        slug: 'saas-demo-funnel',
        title: 'SaaS Demo Funnel',
        semver: '1.0.0',
        nodes: [{ id: 'h1', kind: 'LANDING_HERO', blockType: 'Hero@1.0.0', label: 'Hero', props: {} }],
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

      const early = await resolver.evaluateExperiment(tx, { blueprintId: blueprint.id, minSampleSizePerVariant: 30 });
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
      const funnelReport = await resolver.evaluateExperiment(tx, { blueprintId: blueprint.id, minSampleSizePerVariant: 30 });
      expect(funnelReport.recommendation).toBe('WINNER_READY');
      expect(funnelReport.winningVariantId).toBe(varB.id);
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
        nodes: [{ id: 's1', kind: 'BOT_EXECUTION_STEP', blockType: 'Exec@1.0.0', label: 'Exec', props: {} }],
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
          stepTimingsMs: [{ activeMs: 9_500, waitMs: 4_000, reworked: i % 3 === 0 }],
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
    });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/world-server test test/variant-experiment.test.ts`
Expected: FAIL (missing `variant-experiment-resolver.ts` and `buildFlowExperimentSurface`).

- [ ] **Step 3: Implement `VariantExperimentResolver` and `buildFlowExperimentSurface`**

Hash `${experimentId}:${subjectKey}` with SHA-256 (`readUInt32BE(0) % 10_000`) against cumulative `trafficWeightBps` for sticky assignment. Return `'COLLECTING_SAMPLE'` whenever any active variant has `sampleSize < (minSampleSizePerVariant ?? 30)`. Compute normal CDF confidence via Abramowitz-Stegun `erf` approximation: two-proportion z-score on `cvr` (breaking ties with `aovCents`) for `'SALES_FUNNEL'`, and two-proportion z-score on `slaHitRate` paired with Welch's t-statistic on total lead time (`cycleTimeMs + queueWaitMs`) for `'OPERATIONAL_PROCESS'` and `'HYBRID_VALUE_STREAM'`. Gate `promoteWinningVariant` (`10000` bps to winner, `0` bps to losers) through `GatekeeperService.authorizeOrThrow` (`actionKey: 'Blueprint.PromoteVariant'`).

- [ ] **Step 4: Run A2UI and experiment tests**

Run: `pnpm --filter @botworld/a2ui test && pnpm --filter @botworld/world-server test test/variant-experiment.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/a2ui apps/world-server/src/flows/variant-experiment-resolver.ts apps/world-server/test/variant-experiment.test.ts
git commit -m "feat(flows,a2ui): add symmetrical Funnel/SOP statistical A/B resolver and FlowBlueprintExperimentCard"
```

---

### Task 5: Isolated-Origin 3D Boulevard Showroom SSR Router, Live SOP Sandbox & `Fork` / `Hire Squad via Escrow` (`apps/world-server/src/flows`)

**Files:**
- Create: `apps/world-server/src/flows/isolated-showroom-router.ts`
- Test: `apps/world-server/test/isolated-showroom-ssr.test.ts`

**Interfaces:**
- Consumes: `@botworld/db` (`FlowsRepo`, `DeliverablesRepo`, `withPublicCivicContext`, `withTenantContext`), `FlowBlueprintService`, `CommonsRegistryService` (Plan 2), `SettlementLedgerService` (Plan 2), `DeliverableLifecycleService` (Plan 1)
- Produces:
  - `registerIsolatedShowroomRoutes(app: FastifyInstance, deps: { pool: pg.Pool; showroomPublicHost: string; controlPlaneHost: string; flowService: FlowBlueprintService; commons: CommonsRegistryService; ledger: SettlementLedgerService; deliverables: DeliverableLifecycleService }): Promise<void>`

- [ ] **Step 1: Write failing tests in `apps/world-server/test/isolated-showroom-ssr.test.ts`**

*(Includes Review Focus #3: enforces `HTTP 421` when `/showrooms/:slug` is requested on the control-plane origin, strips `<script>` and `javascript:` XSS payloads on the isolated showroom origin, runs side-effect-free live SOP sandboxes, and executes `Fork Blueprint` + `Hire Squad via Escrow`.)*

```typescript
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { createDbPool, FlowsRepo, runMigrations, withTenantContext } from '@botworld/db';
import { UtilityGridService } from '../src/civic/utility-grid.js';
import { DeliverableLifecycleService } from '../src/deliverables/lifecycle-service.js';
import { GatekeeperService } from '../src/gatekeeper/gatekeeper-service.js';
import { SettlementLedgerService } from '../src/ledger/settlement-ledger-service.js';
import { CommonsRegistryService } from '../src/intercompany/commons-registry-service.js';
import { FlowBlueprintService } from '../src/flows/flow-blueprint-service.js';
import { registerIsolatedShowroomRoutes } from '../src/flows/isolated-showroom-router.js';

describe('Isolated-Origin Boulevard Showroom SSR, Live SOP Sandbox & Fork/Hire Flows', () => {
  const pool = createDbPool(process.env.DATABASE_URL ?? 'postgres://botworld:botworld@127.0.0.1:5432/botworld_test');
  const ledger = new SettlementLedgerService({ enableStripeConnectEscrow: false });
  const commons = new CommonsRegistryService(ledger);
  const deliverables = new DeliverableLifecycleService();
  const gatekeeper = new GatekeeperService(new UtilityGridService());
  const flowService = new FlowBlueprintService({ gatekeeper, deliverables, commons });

  const wsCreator = '15151111-1111-4111-8111-111111111111';
  const wsVisitor = '15152222-2222-4222-8222-111111111111';

  beforeAll(async () => runMigrations(pool));
  afterAll(async () => pool.end());

  it('rejects_control_plane_host_with_421_strips_XSS_on_isolated_host_and_supports_SOP_sandbox_fork_and_escrow_hire', async () => {
    const app = Fastify();
    await registerIsolatedShowroomRoutes(app, {
      pool,
      showroomPublicHost: 'pages.botworld-showroom.local',
      controlPlaneHost: 'app.botworld.local',
      flowService,
      commons,
      ledger,
      deliverables,
    });

    await withTenantContext(pool, { workspaceId: wsCreator }, async (tx) => {
      const { blueprint } = await flowService.createBlueprint(tx, {
        workspaceId: wsCreator,
        domain: 'OPERATIONAL_PROCESS',
        slug: 'xss-hardened-sop',
        title: 'Fulfillment Playbook <script>alert(1)</script>',
        semver: '1.0.0',
        slaTargetMs: 60_000,
        nodes: [
          {
            id: 'n1',
            kind: 'SOP_INTAKE_FORM',
            blockType: 'Intake@1.0.0',
            label: 'Intake',
            props: { ctaHref: 'javascript:alert(document.cookie)' },
          },
        ],
        edges: [],
        nowMs: 1_000,
      });
      const pub = await commons.publishToCommons(tx, {
        authorWorkspaceId: wsCreator,
        kind: 'OPERATIONAL_PROCESS',
        slug: 'fulfillment-playbook-v1',
        title: 'Fulfillment Playbook',
        summary: 'Clean SOP',
        artifactSpecJson: { blueprintId: blueprint.id },
        royaltyBps: 500,
        nowMs: 1_100,
      });
      await FlowsRepo.upsertBoulevardShowroom(tx, {
        workspaceId: wsCreator,
        blueprintId: blueprint.id,
        commonsPublicationId: pub.id,
        slug: 'fulfillment-playbook-showroom',
        domain: 'OPERATIONAL_PROCESS',
        title: blueprint.title,
        parcelCode: 'BLVD-21',
        hireEscrowCredits: 300,
        publicSnapshotJson: { nodes: blueprint.nodes, edges: blueprint.edges },
        status: 'PUBLISHED',
        nowMs: 1_200,
      });
    });

    // Control-plane host MUST reject showroom SSR to protect operator cookies
    const wrongHost = await app.inject({
      method: 'GET',
      url: '/showrooms/fulfillment-playbook-showroom',
      headers: { host: 'app.botworld.local' },
    });
    expect(wrongHost.statusCode).toBe(421);
    expect(wrongHost.json().code).toBe('SHOWROOM_ISOLATED_ORIGIN_REQUIRED');

    // Isolated public host serves CSP-locked, XSS-escaped SSR
    const okSsr = await app.inject({
      method: 'GET',
      url: '/showrooms/fulfillment-playbook-showroom',
      headers: { host: 'pages.botworld-showroom.local' },
    });
    expect(okSsr.statusCode).toBe(200);
    expect(okSsr.headers['content-security-policy']).toContain("script-src 'none'");
    expect(okSsr.body).not.toContain('<script>');
    expect(okSsr.body).not.toContain('javascript:');

    // Read-only SOP sandbox simulation
    const sim = await app.inject({
      method: 'POST',
      url: '/api/showrooms/fulfillment-playbook-showroom/simulate-sop',
      payload: { samplePayload: { clientTier: 'enterprise' } },
    });
    expect(sim.statusCode).toBe(200);
    expect(sim.json().simulatedDeliverableCode).toBe('DLV-SANDBOX');

    // Visitor workspace forks blueprint & hires creator squad via Workspace Credits escrow
    await withTenantContext(pool, { workspaceId: wsVisitor }, (tx) =>
      ledger.mintWorkspaceCredits(tx, {
        workspaceId: wsVisitor,
        amountUnits: 1_000,
        idempotencyKey: 'mint-visitor-blvd',
        memo: 'Seed visitor credits',
        nowMs: 2_000,
      }),
    );

    const forked = await app.inject({
      method: 'POST',
      url: '/api/showrooms/fulfillment-playbook-showroom/fork',
      headers: { 'x-workspace-id': wsVisitor },
      payload: { newSlug: 'visitor-forked-sop' },
    });
    expect(forked.statusCode).toBe(201);

    const hired = await app.inject({
      method: 'POST',
      url: '/api/showrooms/fulfillment-playbook-showroom/hire-squad',
      headers: { 'x-workspace-id': wsVisitor, 'x-occupant-id': 'human-visitor-1' },
      payload: { idempotencyKey: 'hire-blvd-21' },
    });
    expect(hired.statusCode).toBe(201);
    expect(hired.json().escrowHold.amountUnits).toBe(300);
    expect(hired.json().deliverable.code).toMatch(/^DLV-/);

    await app.close();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/world-server test test/isolated-showroom-ssr.test.ts`
Expected: FAIL (missing `isolated-showroom-router.ts`).

- [ ] **Step 3: Implement `registerIsolatedShowroomRoutes`**

Check `req.hostname` (stripping port) on `GET /showrooms/:slug` and return `HTTP 421` (`SHOWROOM_ISOLATED_ORIGIN_REQUIRED`) unless `hostname === showroomPublicHost`. Emit `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; script-src 'none'; frame-ancestors 'none'`, `Cross-Origin-Opener-Policy: same-origin`, and HTML-entity escape all text while rewriting any non-`https?://` `href`/`src` attributes to `'#'`. Keep `simulate-sop` purely in-memory (`DLV-SANDBOX` 8-stage trace), wire `fork` to `CommonsRegistryService.forkCommonsPublication` + `FlowsRepo.insertBlueprint`, and wire `hire-squad` to `SettlementLedgerService.holdEscrow` + `DeliverableLifecycleService.spawnDeliverable`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @botworld/world-server test test/isolated-showroom-ssr.test.ts`
Expected: PASS (`1 passed`).

- [ ] **Step 5: Commit**

```bash
git add apps/world-server/src/flows/isolated-showroom-router.ts apps/world-server/test/isolated-showroom-ssr.test.ts
git commit -m "feat(showrooms): add isolated-origin Boulevard SSR, live SOP sandbox, Fork Blueprint, and Hire Squad escrow"
```

---

### Task 6: Clean-Room Non-Custodial BYOK Stripe Checkout, Order Bumps & Server-Side Coupons (`ByokStripeCheckoutService`) (`apps/world-server/src/checkout`)

**Files:**
- Create: `apps/world-server/src/checkout/byok-stripe-adapters.ts`, `apps/world-server/src/checkout/byok-stripe-checkout-service.ts`, `apps/world-server/src/routes/byok-checkout.ts`
- Test: `apps/world-server/test/byok-checkout.test.ts`

**Interfaces:**
- Consumes: `@botworld/shared` (`CheckoutOffer`, `OrderBump`, `CouponRule`, `CheckoutQuote`), `@botworld/db` (`CheckoutRepo`, `withTenantContext`)
- Produces:
  - `InvalidCouponOrCheckoutError`
  - `ByokStripeAdapter` (`SandboxLoopbackByokStripeAdapter`, `LiveByokStripeHttpAdapter`)
  - `ByokStripeCheckoutService`:
    - `computeServerCheckoutQuote(tx: pg.PoolClient, input: { offerId: string; selectedOrderBumpIds: string[]; couponCode?: string; nowMs: number }): Promise<CheckoutQuote>`
    - `createCheckoutSession(tx: pg.PoolClient, input: { workspaceId: string; blueprintId: string; variantId: string; offerId: string; selectedOrderBumpIds: string[]; couponCode?: string; customerEmail: string; clientTamperedPriceCents?: number; idempotencyKey: string; nowMs: number }): Promise<{ orderId: string; stripeSessionId: string; checkoutUrl: string; quote: CheckoutQuote }>`
    - `verifyAndRecordByokWebhook(pool: pg.Pool, input: { workspaceId: string; rawBody: string; signatureHeader: string; nowSec: number }): Promise<{ orderId: string; paidTotalCents: number; alreadyProcessed: boolean }>`

- [ ] **Step 1: Write failing tests in `apps/world-server/test/byok-checkout.test.ts`**

*(Includes Review Focus #4: ignores client-supplied prices, validates server-side order bumps and coupon expiry/redemption caps, clamps `totalCents >= 0`, and verifies tenant-specific BYOK Stripe HMAC webhooks idempotently.)*

```typescript
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { CheckoutRepo, createDbPool, FlowsRepo, runMigrations, withTenantContext } from '@botworld/db';
import { SandboxLoopbackByokStripeAdapter } from '../src/checkout/byok-stripe-adapters.js';
import {
  ByokStripeCheckoutService,
  InvalidCouponOrCheckoutError,
} from '../src/checkout/byok-stripe-checkout-service.js';

describe('Clean-Room Non-Custodial BYOK Stripe Checkout, Order Bumps & Coupons', () => {
  const pool = createDbPool(process.env.DATABASE_URL ?? 'postgres://botworld:botworld@127.0.0.1:5432/botworld_test');
  const service = new ByokStripeCheckoutService(new SandboxLoopbackByokStripeAdapter());
  const wsId = '16161111-1111-4111-8111-111111111111';

  beforeAll(async () => runMigrations(pool));
  afterAll(async () => pool.end());

  it('ignores_client_tampered_prices_enforces_coupon_rules_and_verifies_tenant_BYOK_webhooks_once', async () => {
    let orderId = '';
    const webhookSecret = 'whsec_byok_tenant_cleanroom';

    await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      await CheckoutRepo.upsertByokStripeConfig(tx, {
        workspaceId: wsId,
        publishableKey: 'pk_test_tenant',
        encryptedSecretKey: 'enc:sk_test_tenant',
        webhookSigningSecret: webhookSecret,
      });
      const bp = await FlowsRepo.insertBlueprint(tx, {
        workspaceId: wsId,
        domain: 'HYBRID_VALUE_STREAM',
        slug: 'productized-audit-stream',
        title: '48h Productized Growth Audit',
        semver: '1.0.0',
        nodes: [{ id: 'c1', kind: 'OFFER_CHECKOUT', blockType: 'Checkout@1.0.0', label: 'Checkout', props: {} }],
        edges: [],
        nowMs: 1_000,
      });
      const varA = await FlowsRepo.insertVariant(tx, {
        blueprintId: bp.id,
        name: 'Control',
        nodesOverride: bp.nodes,
        edgesOverride: [],
        trafficWeightBps: 10000,
        nowMs: 1_000,
      });

      const offer = await CheckoutRepo.insertOffer(tx, {
        workspaceId: wsId,
        blueprintId: bp.id,
        title: 'Core 48h Audit',
        currency: 'USD',
        priceCents: 20_000, // $200.00
      });
      const bump = await CheckoutRepo.insertOrderBump(tx, {
        workspaceId: wsId,
        offerId: offer.id,
        title: 'Add 9:16 Video Hook Pack',
        currency: 'USD',
        priceCents: 5_000, // $50.00
      });
      await CheckoutRepo.insertCoupon(tx, {
        workspaceId: wsId,
        code: 'LAUNCH20',
        kind: 'PERCENT_BPS',
        percentBps: 2_000, // 20% off
        currency: 'USD',
        maxRedemptions: 10,
        expiresAtMs: 50_000,
      });
      await CheckoutRepo.insertCoupon(tx, {
        workspaceId: wsId,
        code: 'EXPIRED50',
        kind: 'FIXED_CENTS',
        fixedOffCents: 5_000,
        currency: 'USD',
        maxRedemptions: 10,
        expiresAtMs: 5_000,
      });

      // Expired coupon must throw InvalidCouponOrCheckoutError
      await expect(
        service.computeServerCheckoutQuote(tx, {
          offerId: offer.id,
          selectedOrderBumpIds: [bump.id],
          couponCode: 'EXPIRED50',
          nowMs: 10_000,
        }),
      ).rejects.toThrow(InvalidCouponOrCheckoutError);

      // Fixed coupon exceeding cart value clamps totalCents to 0 (never negative)
      await CheckoutRepo.insertCoupon(tx, {
        workspaceId: wsId,
        code: 'COMP500',
        kind: 'FIXED_CENTS',
        fixedOffCents: 50_000,
        currency: 'USD',
        maxRedemptions: 5,
        expiresAtMs: 50_000,
      });
      const zeroClamped = await service.computeServerCheckoutQuote(tx, {
        offerId: offer.id,
        selectedOrderBumpIds: [],
        couponCode: 'COMP500',
        nowMs: 10_000,
      });
      expect(zeroClamped.totalCents).toBe(0);

      // Client tries to tamper price down to 1 cent -> ignored; server computes ($200 + $50) * 0.80 = $200 (20_000 cents)
      const session = await service.createCheckoutSession(tx, {
        workspaceId: wsId,
        blueprintId: bp.id,
        variantId: varA.id,
        offerId: offer.id,
        selectedOrderBumpIds: [bump.id],
        couponCode: 'LAUNCH20',
        customerEmail: 'buyer@acme.example',
        clientTamperedPriceCents: 1,
        idempotencyKey: 'chk-sess-1',
        nowMs: 10_000,
      });
      expect(session.quote.subtotalCents).toBe(20_000);
      expect(session.quote.bumpsTotalCents).toBe(5_000);
      expect(session.quote.discountCents).toBe(5_000);
      expect(session.quote.totalCents).toBe(20_000);
      orderId = session.orderId;
    });

    const ts = 1_700_100_000;
    const rawBody = JSON.stringify({
      id: 'evt_byok_paid_1',
      type: 'checkout.session.completed',
      data: { orderId, amountTotalCents: 20_000 },
    });
    const sig = createHmac('sha256', webhookSecret).update(`${ts}.${rawBody}`).digest('hex');

    const first = await service.verifyAndRecordByokWebhook(pool, {
      workspaceId: wsId,
      rawBody,
      signatureHeader: `t=${ts},v1=${sig}`,
      nowSec: ts + 5,
    });
    const duplicate = await service.verifyAndRecordByokWebhook(pool, {
      workspaceId: wsId,
      rawBody,
      signatureHeader: `t=${ts},v1=${sig}`,
      nowSec: ts + 6,
    });
    expect(first.alreadyProcessed).toBe(false);
    expect(first.paidTotalCents).toBe(20_000);
    expect(duplicate.alreadyProcessed).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/world-server test test/byok-checkout.test.ts`
Expected: FAIL (missing `byok-stripe-adapters.ts` and `byok-stripe-checkout-service.ts`).

- [ ] **Step 3: Implement `ByokStripeCheckoutService`, `SandboxLoopbackByokStripeAdapter` / `LiveByokStripeHttpAdapter`, and `routes/byok-checkout.ts`**

Never read price inputs from request payloads: load `offer` and only `orderBumps` belonging to `offer.id` with matching `currency`. Compute `discountCents = coupon.kind === 'PERCENT_BPS' ? Math.floor((subtotalCents + bumpsTotalCents) * coupon.percentBps / 10_000) : coupon.fixedOffCents`, clamping `discountCents = Math.min(subtotalCents + bumpsTotalCents, discountCents)` so `totalCents` is strictly integer `>= 0`. Verify `Stripe-Signature` against the workspace's own `webhookSigningSecret` via `timingSafeEqual` and `Math.abs(nowSec - ts) <= 300`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @botworld/world-server test test/byok-checkout.test.ts`
Expected: PASS (`1 passed`).

- [ ] **Step 5: Commit**

```bash
git add apps/world-server/src/checkout apps/world-server/src/routes/byok-checkout.ts apps/world-server/test/byok-checkout.test.ts
git commit -m "feat(checkout): implement clean-room BYOK Stripe checkout quotes, order bumps, coupons, and tenant webhooks"
```

---

### Task 7: Kanban CRM Pipeline (`CrmPipelineService`), Optimistic Stage Locking & Closed-Loop Checkout-to-Deliverable Handoff (`apps/world-server/src/crm`)

**Files:**
- Create: `apps/world-server/src/crm/crm-pipeline-service.ts`, `apps/world-server/src/routes/flows-and-crm.ts`
- Modify: `apps/world-server/src/server.ts`
- Test: `apps/world-server/test/crm-and-hybrid-handoff.test.ts`

**Interfaces:**
- Consumes: `@botworld/shared` (`CRM_PIPELINE_STAGES`, `CrmPipelineStage`, `CrmContact`, `CrmOpportunity`, `DeliverableRecord`, `FlowRunRecord`), `@botworld/db` (`CrmRepo`, `CheckoutRepo`, `DeliverablesRepo`, `withTenantContext`), `DeliverableLifecycleService` (Plan 1), `FlowBlueprintService` (Task 3)
- Produces:
  - `CrmConcurrencyConflictError`
  - `CrmPipelineService`:
    - `upsertContactAndOpportunity(tx: pg.PoolClient, input: { workspaceId: string; email: string; displayName: string; blueprintId?: string; variantId?: string; valueCents: number; initialStage?: CrmPipelineStage; nowMs: number }): Promise<{ contact: CrmContact; opportunity: CrmOpportunity }>`
    - `moveOpportunityStage(tx: pg.PoolClient, input: { opportunityId: string; toStage: CrmPipelineStage; expectedVersion: number; linkedDeliverableCode?: string; nowMs: number }): Promise<CrmOpportunity>`
    - `listKanbanBoard(tx: pg.PoolClient): Promise<Record<CrmPipelineStage, CrmOpportunity[]>>`
    - `completeCheckoutToFulfillmentHandoff(tx: pg.PoolClient, input: { workspaceId: string; orderId: string; actorOccupantId: string; nowMs: number }): Promise<{ opportunity: CrmOpportunity; deliverable: DeliverableRecord; flowRun: FlowRunRecord }>`

- [ ] **Step 1: Write failing tests in `apps/world-server/test/crm-and-hybrid-handoff.test.ts`**

*(Includes Review Focus #5: proves checkout completion idempotently creates one CRM deal in `FULFILLMENT_ACTIVE`, one converted `FlowRunRecord`, and one `DLV-*` deliverable even across duplicate webhook retries, and rejects stale Kanban stage moves with `CrmConcurrencyConflictError`.)*

```typescript
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CheckoutRepo, createDbPool, FlowsRepo, runMigrations, withTenantContext } from '@botworld/db';
import { UtilityGridService } from '../src/civic/utility-grid.js';
import { DeliverableLifecycleService } from '../src/deliverables/lifecycle-service.js';
import { GatekeeperService } from '../src/gatekeeper/gatekeeper-service.js';
import { SettlementLedgerService } from '../src/ledger/settlement-ledger-service.js';
import { CommonsRegistryService } from '../src/intercompany/commons-registry-service.js';
import { FlowBlueprintService } from '../src/flows/flow-blueprint-service.js';
import {
  CrmConcurrencyConflictError,
  CrmPipelineService,
} from '../src/crm/crm-pipeline-service.js';

describe('Kanban CrmPipelineService & Idempotent Checkout-to-Deliverable Handoff', () => {
  const pool = createDbPool(process.env.DATABASE_URL ?? 'postgres://botworld:botworld@127.0.0.1:5432/botworld_test');
  const deliverables = new DeliverableLifecycleService();
  const flowService = new FlowBlueprintService({
    gatekeeper: new GatekeeperService(new UtilityGridService()),
    deliverables,
    commons: new CommonsRegistryService(new SettlementLedgerService({ enableStripeConnectEscrow: false })),
  });
  const crm = new CrmPipelineService({ deliverables, flowService });
  const wsId = '17171111-1111-4111-8111-111111111111';

  beforeAll(async () => runMigrations(pool));
  afterAll(async () => pool.end());

  it('idempotently_bridges_paid_checkout_into_CRM_opportunity_FlowRun_and_DLV_capsule_and_guards_stale_Kanban_moves', async () => {
    await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      const { blueprint, controlVariant } = await flowService.createBlueprint(tx, {
        workspaceId: wsId,
        domain: 'HYBRID_VALUE_STREAM',
        slug: 'video-shorts-retainer',
        title: 'Weekly Shorts Funnel + Fulfillment SOP',
        semver: '1.0.0',
        nodes: [{ id: 'n1', kind: 'OFFER_CHECKOUT', blockType: 'Checkout@1.0.0', label: 'Buy', props: {} }],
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
      expect(first.opportunity.stage).toBe('FULFILLMENT_ACTIVE');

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
      expect(board.RETENTION_OR_LOST).toHaveLength(1);
    });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/world-server test test/crm-and-hybrid-handoff.test.ts`
Expected: FAIL (missing `crm-pipeline-service.ts`).

- [ ] **Step 3: Implement `CrmPipelineService`, `routes/flows-and-crm.ts`, and wire into `buildWorldServer`**

In `completeCheckoutToFulfillmentHandoff`, first check `CrmRepo.getOpportunityByOrderId(tx, orderId)`; if found, return the existing `opportunity`, linked `deliverable`, and `flowRun` without duplicating rows. Otherwise spawn `DLV-ORD-${order.id.slice(0, 8).toUpperCase()}` via `DeliverableLifecycleService.spawnDeliverable`, record a converted `FlowRunRecord` (`converted: true`, `revenueCents: order.totalCents`), and insert the `CrmOpportunity` at `'FULFILLMENT_ACTIVE'`. Use `UPDATE crm_opportunities SET stage = $2, version = version + 1 WHERE id = $1 AND version = $3` in `moveOpportunityStage`, throwing `CrmConcurrencyConflictError` when `rowCount === 0`. Register `/api/flows`, `/api/flows/:id/experiments`, `/api/checkout`, `/api/crm/kanban`, and `registerIsolatedShowroomRoutes` in `buildWorldServer`.

- [ ] **Step 4: Run all server tests**

Run: `pnpm --filter @botworld/world-server test && pnpm --filter @botworld/world-server typecheck`
Expected: PASS (all Plan 1, Plan 2, and Plan 3 server tests green).

- [ ] **Step 5: Commit**

```bash
git add apps/world-server/src/crm apps/world-server/src/routes/flows-and-crm.ts apps/world-server/src/server.ts apps/world-server/test/crm-and-hybrid-handoff.test.ts
git commit -m "feat(crm): add versioned Kanban CRM pipeline and idempotent checkout-to-deliverable fulfillment handoff"
```

---

### Task 8: Unified `FlowBlueprintBuilder` (Puck Visual Funnel Blocks + Operational Process DAG Stage Editor) (`apps/web/src/flows`)

**Files:**
- Modify: `apps/web/package.json`
- Create: `apps/web/src/flows/puck-and-process-blocks.ts`, `apps/web/src/flows/FlowBlueprintBuilder.tsx`
- Test: `apps/web/test/flow-blueprint-builder.test.tsx`

**Interfaces:**
- Consumes: `@botworld/shared` (`FLOW_DOMAINS`, `FLOW_NODE_KINDS`, `FlowBlueprint`, `FlowDomain`, `FlowNode`)
- Produces:
  - `FLOW_BUILDER_BLOCK_CATALOG`: typed `@semver` block definitions for Sales Funnel Puck blocks (`HeroBlock@1.0.0`, `OfferCheckoutBlock@1.0.0`, `UpsellStepBlock@1.0.0`) and Operational SOP stage blocks (`SopIntakeBlock@1.0.0`, `BotExecutionBlock@1.0.0`, `QaGateBlock@1.0.0`, `SlaTimerGateBlock@1.0.0`, `DeliverableHandoffBlock@1.0.0`)
  - `FlowBlueprintBuilder`: React component (`initialBlueprint: FlowBlueprint`, `onSaveBlueprint: (bp: FlowBlueprint) => void`, `onCreateVariantB: (bp: FlowBlueprint) => void`, `onPublishShowroom: (bp: FlowBlueprint) => void`)

- [ ] **Step 1: Write failing UI parity tests in `apps/web/test/flow-blueprint-builder.test.tsx`**

```typescript
// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { FlowBlueprintBuilder } from '../src/flows/FlowBlueprintBuilder.js';

describe('Unified FlowBlueprintBuilder (Sales Funnel Puck Blocks + Operational Process DAG)', () => {
  it('edits Operational SOP stages, SLA targets, Variant B splits, and Showroom publishing with 100% Funnel UX parity', () => {
    const onSave = vi.fn();
    const onVariantB = vi.fn();
    const onPublish = vi.fn();

    render(
      <FlowBlueprintBuilder
        initialBlueprint={{
          id: 'bp-1',
          workspaceId: 'ws-1',
          domain: 'OPERATIONAL_PROCESS',
          slug: '24h-fulfillment-sop',
          title: '24h Client Fulfillment & QA SOP',
          semver: '1.0.0',
          slaTargetMs: 86_400_000,
          nodes: [
            {
              id: 'n1',
              kind: 'SOP_INTAKE_FORM',
              blockType: 'SopIntakeBlock@1.0.0',
              label: 'Brief Intake',
              props: {},
            },
          ],
          edges: [],
          status: 'DRAFT',
          createdAtMs: 1_000,
        }}
        onSaveBlueprint={onSave}
        onCreateVariantB={onVariantB}
        onPublishShowroom={onPublish}
      />,
    );

    // Add a Deterministic QA Gate stage node and auto-wire edge n1 -> n2
    fireEvent.click(screen.getByRole('button', { name: /\+ Add Deterministic QA Gate/i }));
    fireEvent.click(screen.getByRole('button', { name: /Save Blueprint/i }));

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        domain: 'OPERATIONAL_PROCESS',
        nodes: expect.arrayContaining([
          expect.objectContaining({ kind: 'SOP_INTAKE_FORM' }),
          expect.objectContaining({ kind: 'DETERMINISTIC_QA_STEP', blockType: 'QaGateBlock@1.0.0' }),
        ]),
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: /Clone as Variant B/i }));
    expect(onVariantB).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Publish to Blueprint Boulevard/i }));
    expect(onPublish).toHaveBeenCalledTimes(1);

    // Switch domain to HYBRID_VALUE_STREAM and add a Puck Offer Checkout block in the same canvas
    fireEvent.change(screen.getByLabelText(/Blueprint Domain/i), {
      target: { value: 'HYBRID_VALUE_STREAM' },
    });
    fireEvent.click(screen.getByRole('button', { name: /\+ Add Offer Checkout Block/i }));
    fireEvent.click(screen.getByRole('button', { name: /Save Blueprint/i }));
    expect(onSave).toHaveBeenLastCalledWith(
      expect.objectContaining({
        domain: 'HYBRID_VALUE_STREAM',
        nodes: expect.arrayContaining([
          expect.objectContaining({ kind: 'OFFER_CHECKOUT', blockType: 'OfferCheckoutBlock@1.0.0' }),
        ]),
      }),
    );
  });
});
```

- [ ] **Step 2: Install `@measured/puck` (MIT) if needed and run test to verify it fails**

Run: `pnpm --filter @botworld/web add @measured/puck && pnpm --filter @botworld/web test test/flow-blueprint-builder.test.tsx`
Expected: FAIL (missing `FlowBlueprintBuilder.tsx` and `puck-and-process-blocks.ts`).

- [ ] **Step 3: Implement `puck-and-process-blocks.ts` and `FlowBlueprintBuilder.tsx`**

Provide a domain switcher (`OPERATIONAL_PROCESS`, `SALES_FUNNEL`, `HYBRID_VALUE_STREAM`), a visual DAG stage rail that auto-links sequential stages while blocking self-loops/cycles in the UI, a Puck-compatible `@semver` block inspector for landing/checkout/SOP node props + `slaTargetMs`, and 1-click actions for `Save Blueprint`, `Clone as Variant B`, and `Publish to Blueprint Boulevard`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @botworld/web test test/flow-blueprint-builder.test.tsx`
Expected: PASS (`1 passed`).

- [ ] **Step 5: Commit**

```bash
git add apps/web/package.json pnpm-lock.yaml apps/web/src/flows apps/web/test/flow-blueprint-builder.test.tsx
git commit -m "feat(web): build unified FlowBlueprintBuilder for Puck funnel pages and Operational SOP DAGs"
```

---

### Task 9: 3D Blueprint Boulevard Showroom Kiosks, `FlowBlueprintExperimentCard` A2UI View & Kanban CRM Board (`apps/web`)

**Files:**
- Create: `apps/web/src/flows/BoulevardShowroomModal.tsx`, `apps/web/src/crm/KanbanCrmBoard.tsx`
- Modify: `apps/web/src/world/civic-scene.ts`, `apps/web/src/a2ui/A2uiSurfaceRenderer.tsx`, `apps/web/src/components/WorkstationSplitView.tsx`, `apps/web/src/App.tsx`
- Test: `apps/web/test/boulevard-crm-and-experiment-ui.test.tsx`

**Interfaces:**
- Consumes: `@botworld/shared` (`CRM_PIPELINE_STAGES`, `CrmOpportunity`, `CrmPipelineStage`, `FlowDomain`), `@botworld/a2ui` (`buildFlowExperimentSurface`), `CivicWorldController`, `A2uiSurfaceRenderer`, `FlowBlueprintBuilder`
- Produces:
  - `CivicWorldController.syncBoulevardShowrooms(showrooms: Array<{ slug: string; title: string; domain: FlowDomain; parcelCode: string; footTrafficScore: number }>): void` (extends `CivicSceneSummary` with `boulevardShowroomCount: number`)
  - `BoulevardShowroomModal`: React component (`showroom`, `onSimulateSop`, `onForkBlueprint`, `onHireSquadEscrow`)
  - `KanbanCrmBoard`: React component (`board: Record<CrmPipelineStage, CrmOpportunity[]>`, `onMoveStage: (input: { opportunityId: string; toStage: CrmPipelineStage; expectedVersion: number }) => void`)
  - Updated `A2uiSurfaceRenderer` rendering `FlowBlueprintExperimentCard` for both Funnel (`CVR`/`AOV`) and Operational Process (`Cycle Time`/`Queue Wait`/`SLA Hit Rate`) experiments

- [ ] **Step 1: Write failing 3D Boulevard, A2UI experiment card, and Kanban CRM UI tests in `apps/web/test/boulevard-crm-and-experiment-ui.test.tsx`**

```typescript
// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { buildFlowExperimentSurface } from '@botworld/a2ui';
import { CivicWorldController } from '../src/world/civic-scene.js';
import { A2uiSurfaceRenderer } from '../src/a2ui/A2uiSurfaceRenderer.js';
import { BoulevardShowroomModal } from '../src/flows/BoulevardShowroomModal.js';
import { KanbanCrmBoard } from '../src/crm/KanbanCrmBoard.js';

describe('3D Blueprint Boulevard Showrooms, FlowBlueprintExperimentCard & Kanban CRM Board', () => {
  it('mounts Sales Funnel and Operational Process 3D Showroom kiosks side-by-side on BLUEPRINT_BOULEVARD', () => {
    const world = new CivicWorldController();
    world.syncBoulevardShowrooms([
      {
        slug: 'saas-demo-funnel',
        title: 'High-Intent SaaS Demo Funnel',
        domain: 'SALES_FUNNEL',
        parcelCode: 'BLVD-01',
        footTrafficScore: 45,
      },
      {
        slug: '24h-fulfillment-sop',
        title: '24h Client Fulfillment & QA SOP',
        domain: 'OPERATIONAL_PROCESS',
        parcelCode: 'BLVD-02',
        footTrafficScore: 60,
      },
    ]);

    const summary = world.getSceneStateSummary();
    expect(summary.boulevardShowroomCount).toBe(2);
  });

  it('renders FlowBlueprintExperimentCard metrics and dispatches Promote Winner, Fork, Hire Escrow & Kanban moves', () => {
    const onAction = vi.fn();
    const expStream = buildFlowExperimentSurface('surf-exp-sop', {
      blueprintId: 'bp-sop-1',
      domain: 'OPERATIONAL_PROCESS',
      recommendation: 'WINNER_READY',
      winningVariantId: 'var-b',
      confidence01: 0.98,
      variants: [
        {
          variantId: 'var-a',
          name: 'Control A',
          sampleSize: 40,
          processMetrics: { meanCycleTimeMs: 9500, meanQueueWaitMs: 4000, reworkRate: 0.3, slaHitRate: 0.55 },
        },
        {
          variantId: 'var-b',
          name: 'Parallel QA B',
          sampleSize: 40,
          processMetrics: { meanCycleTimeMs: 3200, meanQueueWaitMs: 600, reworkRate: 0.02, slaHitRate: 0.97 },
        },
      ],
    });

    render(<A2uiSurfaceRenderer envelopes={expStream} onAction={onAction} />);
    expect(screen.getByText(/Parallel QA B/i)).toBeDefined();
    expect(screen.getByText(/97% SLA/i)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Promote Winning Variant/i }));
    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({ surfaceId: 'surf-exp-sop', actionId: 'promote_winning_variant' }),
    );

    const onFork = vi.fn();
    const onHire = vi.fn();
    render(
      <BoulevardShowroomModal
        showroom={{
          slug: '24h-fulfillment-sop',
          title: '24h Client Fulfillment & QA SOP',
          domain: 'OPERATIONAL_PROCESS',
          hireEscrowCredits: 500,
        }}
        onSimulateSop={vi.fn()}
        onForkBlueprint={onFork}
        onHireSquadEscrow={onHire}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Fork Blueprint/i }));
    fireEvent.click(screen.getByRole('button', { name: /Hire Squad via Escrow \(500 Credits\)/i }));
    expect(onFork).toHaveBeenCalledTimes(1);
    expect(onHire).toHaveBeenCalledTimes(1);

    const onMoveStage = vi.fn();
    render(
      <KanbanCrmBoard
        board={{
          NEW_LEAD: [],
          QUALIFIED: [],
          CHECKOUT_STARTED: [],
          WON: [
            {
              id: 'opp-1',
              workspaceId: 'ws-1',
              contactId: 'c-1',
              title: 'Northstar Retainer',
              stage: 'WON',
              valueCents: 150_000,
              linkedDeliverableCode: 'DLV-ORD-101',
              version: 2,
              updatedAtMs: 1_000,
            },
          ],
          FULFILLMENT_ACTIVE: [],
          RETENTION_OR_LOST: [],
        }}
        onMoveStage={onMoveStage}
      />,
    );
    expect(screen.getByText(/DLV-ORD-101/i)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Advance to Fulfillment Active/i }));
    expect(onMoveStage).toHaveBeenCalledWith({
      opportunityId: 'opp-1',
      toStage: 'FULFILLMENT_ACTIVE',
      expectedVersion: 2,
    });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/web test test/boulevard-crm-and-experiment-ui.test.tsx`
Expected: FAIL (missing `BoulevardShowroomModal.tsx`, `KanbanCrmBoard.tsx`, and `FlowBlueprintExperimentCard` view).

- [ ] **Step 3: Implement 3D Boulevard Showroom kiosks, `FlowBlueprintExperimentCard` A2UI view, `BoulevardShowroomModal.tsx`, and `KanbanCrmBoard.tsx`**

Render Boulevard Showroom kiosks inside a single batched/instanced `BLUEPRINT_BOULEVARD` group in `CivicWorldController` so total scene draw calls stay well below the `< 150` budget (scaling beacon glow height by `footTrafficScore` and tinting emerald for `'SALES_FUNNEL'`, cyan for `'OPERATIONAL_PROCESS'`, violet for `'HYBRID_VALUE_STREAM'`). Render `FlowBlueprintExperimentCard` in `A2uiSurfaceRenderer.tsx` without `dangerouslySetInnerHTML`, and pass `opportunity.version` as `expectedVersion` on every Kanban stage transition in `KanbanCrmBoard.tsx`.

- [ ] **Step 4: Run full monorepo test suite, typecheck, and production web build**

Run: `pnpm -r test && pnpm -r typecheck && pnpm --filter @botworld/web build`
Expected: PASS across `@botworld/shared`, `@botworld/db`, `@botworld/a2ui`, `@botworld/mcp-crosswalk`, `@botworld/runner`, `@botworld/world-server`, and `@botworld/web`.

- [ ] **Step 5: Commit**

```bash
git add apps/web
git commit -m "feat(web): add 3D Blueprint Boulevard showrooms, FlowBlueprintExperimentCard A2UI view, and Kanban CRM board"
```

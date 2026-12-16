# BotWorld Plan 1 (Civic World Spine, Floating-Head Citizens, Deliverable X-Ray & A2UI v1.0) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and verify the playable, multi-tenant BotWorld civic foundation — PostgreSQL RLS + inter-company treaty database, sharded 3D city with 4 utility grids, telemetry weather, bot transit, social amenities, limb-free 3D Floating-Head Citizens, 8-stage `Deliverable` (`DLV-*`) supply-chain X-Ray, wire-compatible A2UI v1.0 card runtime, `Tab` Workstation Mode, and Grand Central `/mcp` gateway.

**Architecture:** A `pnpm` TypeScript monorepo splitting shared Zod contracts (`packages/shared`), PostgreSQL RLS + treaty persistence (`packages/db`), wire-compatible A2UI v1.0 surface compilation (`packages/a2ui`), and Crosswalk MCP tools (`packages/mcp-crosswalk`) across an authoritative Fastify + WebSocket server (`apps/world-server`) and a React 19 + Three.js client (`apps/web`). Every citizen renders with zero skeletal bones over a standardized `HoverCollarRing`, and every unit of work moves through an 8-stage `Deliverable` lifecycle surfaced physically in pneumatic 3D tubes and analytically as A2UI `DeliverablePassportCard` surfaces.

**Tech Stack:** Node.js >= 22, pnpm 10, TypeScript 5.8, Vitest 3, Fastify 5, `@fastify/websocket`, PostgreSQL 16 (`pg`), Redis 7 (`ioredis`), Zod 3.24, React 19, Vite 6, Three.js r175, Tailwind CSS 4, Testing Library (`@testing-library/react`, `jsdom`).

**Spec:** `docs/superpowers/specs/2026-12-16-botworld-design.md`

## Global Constraints

- **Clean-Room Quarantine:** NEVER read, open, or copy any file from `/Users/po/Downloads/sellbird-main`, `/Users/po/Downloads/launchtic-main`, `/Applications/OpenMausBot.app`, `/Applications/GrokBot.app`, or `/Applications/OpenBot.app`.
- **Permissive Reference Attribution:** Builders may inspect `/Users/po/Downloads/a2ui-main/specification/v1_0` (Apache-2.0) and `/Users/po/Downloads/grokbot-office-main/src/pets.js` (MIT), preserving license headers in adapted files.
- **Multi-Tenant RLS + Treaties:** Every tenant-owned table requires `workspace_id UUID NOT NULL` with PostgreSQL `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` reading `current_setting('app.current_workspace_id', true)`, permitting cross-workspace reads only when linked via an active row in `collaboration_treaties`.
- **Canonical 8-Stage Deliverable Lifecycle:** `Deliverable` codes (`DLV-<seq>`) advance strictly through `BRIEFED -> IN_PRODUCTION -> ASSEMBLED -> DETERMINISTIC_QA_GATE -> POLICY_OR_HUMAN_REVIEW -> IN_TRANSIT_OR_LIVE -> FIELD_MEASURED -> ITERATED_OR_ARCHIVED`, recording `active_cycle_ms` and `queue_wait_ms` on every transition.
- **Zero-Wall-of-Text A2UI Rule:** Agent or system text outputs exceeding `280` characters must compile into typed A2UI v1.0 surfaces (`surfaceUpdate`, `dataModelUpdate`, `beginRendering`); raw markdown dumps inside card containers and unsafe HTML/script tags are forbidden.
- **Limb-Free Citizen & Scene Budget:** `0` `THREE.SkinnedMesh` bones per citizen (`26` procedural bot shapes + volumetric depth-relief human heads over `HoverCollarRing` + orbital `DLV-*` tether), `< 150` draw calls per view, `200` max concurrent citizens per Plaza shard, and adaptive `60 / 30 / 10` FPS governing.
- **Human-Only Approval & Public MCP Scrubber:** `POST /api/approvals/:id/decide` returns `HTTP 403` unless authenticated by a `HUMAN_USER` session token; all `crosswalk:public` writes on `/mcp` run server-side secret and PII scanning before persistence.

## Review Focus

- **Unset or Cross-Tenant `workspace_id` Context Leak:** Querying tenant tables when `app.current_workspace_id` is unset or belongs to an untreatied workspace must return zero rows / fail closed (`Task 2`).
- **Illegal Deliverable Stage Skip or Unapproved Review Exit:** Attempting to jump from `IN_PRODUCTION` directly to `IN_TRANSIT_OR_LIVE` (or exit `POLICY_OR_HUMAN_REVIEW` without a grant ID) must throw `IllegalDeliverableTransitionError` (`Task 4`).
- **Over-280-Char LLM Prose Dump & Script Injection in A2UI:** Passing `> 280` chars of prose or `<script>` payloads or unknown component names to the A2UI compiler must strip/reject unsafe markup and normalize prose into a structured `BriefingCard` (`Task 5`).
- **Plaza Shard Overflow Beyond 200 Citizens:** Citizen `#201` joining `plaza:1` must automatically spill to `plaza:2` while remaining reachable via explicit shard teleport (`Task 6`).
- **MCP Agent Token Self-Approval & Public Board Secret Leak:** An agent Bearer/OAuth token hitting `/api/approvals/:id/decide` must receive `HTTP 403 HUMAN_SESSION_REQUIRED`, and public MCP posts containing API keys (`sk-...`) or emails must be blocked/redacted (`Task 7`).
- **Background Tab Resume Delta Spike in 3D Loop:** Resuming a hidden browser tab after 30 seconds must clamp `dtMs <= 100` so physics/tram interpolation never explodes (`Task 8`).

---

## File Structure

```text
botworld/
├── package.json                                              # Root pnpm workspace scripts (build, test, typecheck)
├── pnpm-workspace.yaml                                       # Workspaces: packages/*, apps/*
├── tsconfig.base.json                                        # Strict TS 5.8 base config
├── docker-compose.yml                                        # PostgreSQL 16 (5432), Redis 7 (6379), MinIO (9000)
├── packages/
│   ├── shared/
│   │   ├── package.json
│   │   ├── src/occupants.ts                                  # OccupantKind, BOT_PET_SHAPES (26), CitizenAvatarSpec
│   │   ├── src/civic.ts                                      # ChunkCoord, VerticalStratum, ZoneKind, UtilityGridKind, TransitMode, TelemetryWeather, AmenityKind
│   │   ├── src/deliverables.ts                               # DELIVERABLE_STAGES (8), DeliverableRecord, DeliverableCustodyEvent, DeliverableBottleneckAlert
│   │   ├── src/ws-protocol.ts                                # ClientWorldFrame, ServerWorldFrame
│   │   ├── src/index.ts
│   │   └── test/contracts.test.ts
│   ├── db/
│   │   ├── package.json
│   │   ├── migrations/0001_civic_rls_deliverables.sql        # Workspaces, occupants, world_chunks, deliverables, custody_events, collaboration_treaties + FORCE RLS
│   │   ├── src/client.ts                                     # createDbPool, runMigrations, withTenantContext, withPublicCivicContext
│   │   ├── src/repositories/deliverables-repo.ts             # CRUD + custody ledger queries
│   │   ├── src/repositories/treaties-repo.ts                 # Joint venture treaty & shared deliverable attachment
│   │   ├── src/repositories/civic-chunks-repo.ts             # Chunk & parcel persistence
│   │   ├── src/index.ts
│   │   └── test/rls-and-treaties.test.ts
│   ├── a2ui/
│   │   ├── package.json
│   │   ├── src/v1-envelope.ts                                # Wire-compatible A2UI v1.0 message schemas
│   │   ├── src/catalog.ts                                    # botworld-ops@2.0 typed card schemas
│   │   ├── src/normalizer.ts                                 # compileAgentOutputToA2ui (>280-char guard + XSS rejection) & buildDeliverablePassportSurface
│   │   ├── src/index.ts
│   │   └── test/a2ui.test.ts
│   └── mcp-crosswalk/
│       ├── package.json
│       ├── src/scrubber.ts                                   # scanPublicWriteForSecretsOrPii
│       ├── src/tools.ts                                      # buildCrosswalkMcpTools (public plaza + civic proposals + deliverable inspect)
│       ├── src/index.ts
│       └── test/mcp-crosswalk.test.ts
└── apps/
    ├── world-server/
    │   ├── package.json
    │   ├── src/civic/utility-grid.ts                         # UtilityGridService (4 grids + brownout failover)
    │   ├── src/civic/simulation-engine.ts                    # CivicSimulationEngine (TelemetryWeather, Bot Metro trams, capsule interpolation)
    │   ├── src/deliverables/lifecycle-service.ts             # DeliverableLifecycleService (8-stage machine, wait vs cycle ms, bottleneck detector)
    │   ├── src/presence/shard-router.ts                      # PlazaShardRouter (200-citizen cap + cross-shard teleport)
    │   ├── src/routes/approvals.ts                           # Human-only POST /api/approvals/:id/decide (403 on agent tokens)
    │   ├── src/routes/mcp.ts                                 # Streamable HTTP POST /mcp + browser GET /mcp
    │   ├── src/routes/deliverables.ts                        # GET /api/deliverables/:code/passport
    │   ├── src/routes/ws-world.ts                            # WS /ws/world shard presence & capsule ticks
    │   ├── src/server.ts                                     # buildWorldServer
    │   └── test/{civic.test.ts,lifecycle.test.ts,shards.test.ts,server-routes.test.ts}
    └── web/
        ├── package.json
        ├── index.html
        ├── vite.config.ts
        ├── src/world/governor.ts                             # FrameQualityGovernor (60/30/10 FPS + dt clamp + <150 draw-call check)
        ├── src/world/pets-geometry.ts                        # 26 MIT procedural bot heads + volumetric depth human head + HoverCollarRing + OrbitalCapsuleTether
        ├── src/world/civic-scene.ts                          # CivicWorldController (4 strata, Metro, Pneumatic Tubes, X-Ray Lens, Dual Camera)
        ├── src/a2ui/A2uiSurfaceRenderer.tsx                  # Native React renderer for botworld-ops@2.0 surfaces
        ├── src/components/TransitPassPalette.tsx             # Cmd+K instant fast-travel across zones, citizens & DLV capsules
        ├── src/components/WorkstationSplitView.tsx           # Tab split view (30% 3D desk + 70% A2UI stream & 8-stage Metro tracker)
        ├── src/App.tsx
        └── test/{avatar-and-governor.test.ts,xray-and-transit.test.tsx,workstation-a2ui.test.tsx}
```

---

### Task 1: Monorepo Workspace & Core Civic, Occupant, and Deliverable Contracts (`packages/shared`)

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.gitignore`
- Create: `packages/shared/package.json`, `packages/shared/tsconfig.json`
- Create: `packages/shared/src/occupants.ts`, `packages/shared/src/civic.ts`, `packages/shared/src/deliverables.ts`, `packages/shared/src/ws-protocol.ts`, `packages/shared/src/index.ts`
- Test: `packages/shared/test/contracts.test.ts`

**Interfaces:**
- Consumes: none (foundation task)
- Produces:
  - `OCCUPANT_KINDS`, `OccupantKindSchema`, `type OccupantKind`
  - `BOT_PET_SHAPES` (`26` shapes), `CitizenAvatarSpecSchema`, `type CitizenAvatarSpec`, `type BotPetShape`
  - `VERTICAL_STRATA` (`['L-1', 'L0', 'L+1', 'L+2']`), `ZONE_KINDS`, `UTILITY_GRID_KINDS`, `TRANSIT_MODES`, `TELEMETRY_WEATHERS`, `AMENITY_KINDS`
  - `DELIVERABLE_STAGES` (`8` ordered stages), `DeliverableRecordSchema`, `DeliverableCustodyEventSchema`, `type DeliverableStage`, `type DeliverableRecord`, `type DeliverableCustodyEvent`, `type DeliverableBottleneckAlert`
  - `ClientWorldFrameSchema`, `ServerWorldFrameSchema`, `type ClientWorldFrame`, `type ServerWorldFrame`

- [ ] **Step 1: Scaffold workspace manifests and write failing contract tests in `packages/shared/test/contracts.test.ts`**

```typescript
import { describe, expect, it } from 'vitest';
import {
  BOT_PET_SHAPES,
  CitizenAvatarSpecSchema,
  DELIVERABLE_STAGES,
  OCCUPANT_KINDS,
  UTILITY_GRID_KINDS,
  VERTICAL_STRATA,
} from '../src/index.js';

describe('BotWorld shared contracts', () => {
  it('locks all 26 procedural bot shapes and 8 extensible occupant archetypes', () => {
    expect(BOT_PET_SHAPES).toHaveLength(26);
    expect(BOT_PET_SHAPES).toContain('squircle');
    expect(BOT_PET_SHAPES).toContain('pumpkin');
    expect(OCCUPANT_KINDS).toEqual([
      'HUMAN_USER',
      'WORKSPACE_BOT',
      'VISITING_VISA_BOT',
      'FREE_AGENT_BOT',
      'CIVIC_INFRA_BOT',
      'GUILD_COLLECTIVE',
      'EXTERNAL_CUSTOMER',
      'IOT_DIGITAL_TWIN',
    ]);
  });

  it('locks the 8 canonical deliverable lifecycle stages and 4 civic utility grids', () => {
    expect(DELIVERABLE_STAGES).toEqual([
      'BRIEFED',
      'IN_PRODUCTION',
      'ASSEMBLED',
      'DETERMINISTIC_QA_GATE',
      'POLICY_OR_HUMAN_REVIEW',
      'IN_TRANSIT_OR_LIVE',
      'FIELD_MEASURED',
      'ITERATED_OR_ARCHIVED',
    ]);
    expect(UTILITY_GRID_KINDS).toEqual([
      'COMPUTE_POWER',
      'CONTEXT_FIBER',
      'MEMORY_WATERWORKS',
      'SAFETY_SCRUB_PLANT',
    ]);
    expect(VERTICAL_STRATA).toEqual(['L-1', 'L0', 'L+1', 'L+2']);
  });

  it('requires a hover-collar color on both bot pet heads and volumetric human heads', () => {
    const parsed = CitizenAvatarSpecSchema.parse({
      kind: 'HUMAN_DEPTH_HEAD',
      depthMeshUrl: 's3://avatars/founder.mesh.json',
      primaryColorHex: '#d99b78',
      collarColorHex: '#38bdf8',
      accessory: 'snapback_cap',
    });
    expect(parsed.collarColorHex).toBe('#38bdf8');
  });
});
```

- [ ] **Step 2: Install dependencies and run test to verify it fails**

Run: `pnpm install && pnpm --filter @botworld/shared test`
Expected: FAIL with module resolution error on `../src/index.js`.

- [ ] **Step 3: Implement Zod schemas and types in `packages/shared/src/{occupants,civic,deliverables,ws-protocol,index}.ts`**

Pin all 26 shape names (`blob`, `pebble`, `bean`, `egg`, `squircle`, `tablet`, `capsule`, `cylinder`, `hex`, `gem`, `crystal`, `wedge`, `shield`, `dome`, `arch`, `cloud`, `teardrop`, `leaf`, `square`, `sparkle`, `clover`, `flower`, `heart`, `house`, `star`, `pumpkin`), 7 zone kinds (`CIVIC_TRANSIT_CORE`, `THIRD_PLACE_COMMONS`, `BLUEPRINT_BOULEVARD`, `COMPANY_CAMPUS`, `JOINT_VENTURE_DISTRICT`, `INDUSTRIAL_FOUNDRY`, `FRONTIER_RESERVE`), 5 transit modes (`WALKWAY_SKYBRIDGE`, `BOT_METRO_RAIL`, `PNEUMATIC_CAPSULE_TUBE`, `COURIER_DRONE`, `INTERCITY_MCP_EXPRESS`), 3 telemetry weathers (`GOLDEN_TRADE_WINDS`, `CLEAR`, `RATE_LIMIT_STORM`), and 4 social amenities (`AGORA_BOT_CAFE`, `SKILL_EVAL_ARENA`, `GUILD_HALL`, `DEMO_AMPHITHEATER`).

- [ ] **Step 4: Run test and typecheck to verify they pass**

Run: `pnpm --filter @botworld/shared test && pnpm --filter @botworld/shared typecheck`
Expected: PASS (`3 passed`).

- [ ] **Step 5: Commit**

```bash
git add .gitignore package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json packages/shared
git commit -m "feat(shared): define civic, occupant, floating-head avatar, and 8-stage deliverable contracts"
```

---

### Task 2: PostgreSQL Multi-Tenant RLS, Inter-Company Treaties & Repositories (`packages/db`)

**Files:**
- Create: `docker-compose.yml`
- Create: `packages/db/package.json`, `packages/db/tsconfig.json`
- Create: `packages/db/migrations/0001_civic_rls_deliverables.sql`
- Create: `packages/db/src/client.ts`, `packages/db/src/repositories/deliverables-repo.ts`, `packages/db/src/repositories/treaties-repo.ts`, `packages/db/src/repositories/civic-chunks-repo.ts`, `packages/db/src/index.ts`
- Test: `packages/db/test/rls-and-treaties.test.ts`

**Interfaces:**
- Consumes: `@botworld/shared` (`DeliverableRecord`, `DeliverableCustodyEvent`, `DeliverableStage`, `ChunkCoord`, `ZoneKind`)
- Produces:
  - `createDbPool(connectionString: string): pg.Pool`
  - `runMigrations(pool: pg.Pool): Promise<void>`
  - `withTenantContext<T>(pool: pg.Pool, ctx: { workspaceId: string; occupantId?: string }, fn: (tx: pg.PoolClient) => Promise<T>): Promise<T>`
  - `withPublicCivicContext<T>(pool: pg.Pool, fn: (tx: pg.PoolClient) => Promise<T>): Promise<T>`
  - `DeliverablesRepo`:
    - `insertDeliverable(tx: pg.PoolClient, input: { code: string; title: string; stage: DeliverableStage; stageEnteredAtMs?: number; createdAtMs?: number }): Promise<DeliverableRecord>`
    - `updateDeliverableStage(tx: pg.PoolClient, input: { id: string; toStage: DeliverableStage; stageEnteredAtMs: number }): Promise<DeliverableRecord>`
    - `getDeliverableByCode(tx: pg.PoolClient, code: string): Promise<DeliverableRecord | null>`
    - `insertCustodyEvent(tx: pg.PoolClient, input: Omit<DeliverableCustodyEvent, 'id'>): Promise<DeliverableCustodyEvent>`
    - `listCustodyEvents(tx: pg.PoolClient, deliverableId: string): Promise<DeliverableCustodyEvent[]>`
    - `listQueuedOverThreshold(tx: pg.PoolClient, input: { nowMs: number; waitThresholdMs: number }): Promise<DeliverableBottleneckAlert[]>`
  - `TreatiesRepo` (`createJointVentureTreaty`, `shareDeliverableWithTreaty`)
  - `CivicChunksRepo` (`upsertChunk`, `listChunks`)

- [ ] **Step 1: Write failing RLS & inter-company treaty tests in `packages/db/test/rls-and-treaties.test.ts`**

*(Includes Review Focus #1: unset/cross-tenant context fails closed until an explicit Joint Venture treaty shares the deliverable.)*

```typescript
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDbPool,
  DeliverablesRepo,
  runMigrations,
  TreatiesRepo,
  withPublicCivicContext,
  withTenantContext,
} from '../src/index.js';

describe('PostgreSQL FORCE RLS + Inter-Company Collaboration Treaties', () => {
  const pool = createDbPool(process.env.DATABASE_URL ?? 'postgres://botworld:botworld@127.0.0.1:5432/botworld_test');

  beforeAll(async () => {
    await runMigrations(pool);
  });
  afterAll(async () => {
    await pool.end();
  });

  it('rls_blocks_cross_tenant_and_unset_context_until_treaty_granted', async () => {
    const wsA = '11111111-1111-4111-8111-111111111111';
    const wsB = '22222222-2222-4222-8222-222222222222';

    const dlv = await withTenantContext(pool, { workspaceId: wsA }, (tx) =>
      DeliverablesRepo.insertDeliverable(tx, {
        code: 'DLV-101',
        title: '24h Client Fulfillment SOP v1',
        stage: 'BRIEFED',
      }),
    );

    // Unset tenant context sees 0 rows
    const leakedPublic = await withPublicCivicContext(pool, (tx) =>
      DeliverablesRepo.getDeliverableByCode(tx, dlv.code),
    );
    expect(leakedPublic).toBeNull();

    // Neighboring workspace B sees 0 rows before treaty
    const leakedBeforeTreaty = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      DeliverablesRepo.getDeliverableByCode(tx, dlv.code),
    );
    expect(leakedBeforeTreaty).toBeNull();

    // Establish Joint Venture treaty and attach DLV-101 explicitly
    const treaty = await withTenantContext(pool, { workspaceId: wsA }, async (tx) => {
      const t = await TreatiesRepo.createJointVentureTreaty(tx, {
        hostWorkspaceId: wsA,
        partnerWorkspaceId: wsB,
        embassyName: 'Acme x Northstar Embassy',
      });
      await TreatiesRepo.shareDeliverableWithTreaty(tx, { treatyId: t.id, deliverableId: dlv.id });
      return t;
    });
    expect(treaty.status).toBe('ACTIVE');

    // Now workspace B can inspect the shared deliverable while other wsA rows stay hidden
    const sharedView = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      DeliverablesRepo.getDeliverableByCode(tx, dlv.code),
    );
    expect(sharedView?.code).toBe('DLV-101');
  });
});
```

- [ ] **Step 2: Start Postgres via `docker-compose.yml` and run test to verify it fails**

Run: `docker compose up -d postgres redis && pnpm --filter @botworld/db test`
Expected: FAIL (missing `migrations/0001_civic_rls_deliverables.sql` and `src/index.ts`).

- [ ] **Step 3: Implement SQL migration (non-superuser `botworld_app` role or `FORCE ROW LEVEL SECURITY` policies) and repositories**

Ensure `0001_civic_rls_deliverables.sql` creates a dedicated non-BYPASSRLS role `botworld_app` used by `withTenantContext` / `withPublicCivicContext` (`SET LOCAL ROLE botworld_app; SET LOCAL app.current_workspace_id = $1;`), enabling `ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` on `deliverables`, `deliverable_custody_events`, and `occupants`, with a `SELECT` policy allowing `workspace_id::text = current_setting('app.current_workspace_id', true)` OR existence in `treaty_shared_deliverables` joined to an `'ACTIVE'` `collaboration_treaties` row involving `app.current_workspace_id`.

- [ ] **Step 4: Run test to verify RLS isolation and treaty sharing pass**

Run: `pnpm --filter @botworld/db test`
Expected: PASS (`1 passed`).

- [ ] **Step 5: Commit**

```bash
git add docker-compose.yml packages/db
git commit -m "feat(db): add postgres FORCE RLS tenant isolation, civic chunks, deliverables, and JV treaties"
```

---

### Task 3: Civic Utility Grids, Telemetry Weather & Multi-Modal Bot Transit Engine (`apps/world-server/src/civic`)

**Files:**
- Create: `apps/world-server/package.json`, `apps/world-server/tsconfig.json`
- Create: `apps/world-server/src/civic/utility-grid.ts`, `apps/world-server/src/civic/simulation-engine.ts`
- Test: `apps/world-server/test/civic.test.ts`

**Interfaces:**
- Consumes: `@botworld/shared` (`UtilityGridKind`, `TelemetryWeather`, `TransitMode`)
- Produces:
  - `UtilityGridService`: `recordDraw(input: { workspaceId: string; grid: UtilityGridKind; units: number; quotaCap: number }): UtilityGridSnapshot`
  - `CivicSimulationEngine`: `stepTick(dtMs: number, signals: { conversionVelocityRatio: number; upstreamErrorRate: number }): CivicTickState`

- [ ] **Step 1: Write failing tests for 4-grid brownout failover, telemetry weather, and Bot Metro loop advancement in `apps/world-server/test/civic.test.ts`**

```typescript
import { describe, expect, it } from 'vitest';
import { UtilityGridService } from '../src/civic/utility-grid.js';
import { CivicSimulationEngine } from '../src/civic/simulation-engine.js';

describe('Civic Utility Grids & Simulation Physics', () => {
  it('switches COMPUTE_POWER to backup substation on brownout when subscription quota reaches cap', () => {
    const grid = new UtilityGridService();
    const ok = grid.recordDraw({ workspaceId: 'ws-1', grid: 'COMPUTE_POWER', units: 60, quotaCap: 100 });
    expect(ok.status).toBe('NOMINAL');
    expect(ok.activeSubstation).toBe('PRIMARY_RUNNER_SUBSCRIPTIONS');

    const failover = grid.recordDraw({ workspaceId: 'ws-1', grid: 'COMPUTE_POWER', units: 45, quotaCap: 100 });
    expect(failover.status).toBe('BROWNOUT_FAILOVER');
    expect(failover.activeSubstation).toBe('OLLAMA_OR_BYOK_BACKUP');
  });

  it('derives TelemetryWeather from live platform signals and advances Bot Metro trams on L+1', () => {
    const sim = new CivicSimulationEngine();
    const surge = sim.stepTick(1000, { conversionVelocityRatio: 1.6, upstreamErrorRate: 0.01 });
    expect(surge.weather).toBe('GOLDEN_TRADE_WINDS');
    expect(surge.metroTrams[0].stratum).toBe('L+1');
    expect(surge.metroTrams[0].progress01).toBeGreaterThan(0);

    const storm = sim.stepTick(1000, { conversionVelocityRatio: 1.0, upstreamErrorRate: 0.30 });
    expect(storm.weather).toBe('RATE_LIMIT_STORM');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/world-server test test/civic.test.ts`
Expected: FAIL (missing civic modules).

- [ ] **Step 3: Implement `UtilityGridService` and `CivicSimulationEngine`**

Pin weather thresholds: `upstreamErrorRate >= 0.20` -> `'RATE_LIMIT_STORM'`, else `conversionVelocityRatio >= 1.35` -> `'GOLDEN_TRADE_WINDS'`, else `'CLEAR'`. Spawn 2 scheduled Bot Metro trams (`0.0` and `0.5` phase offset, 45-second loop period) on stratum `'L+1'`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @botworld/world-server test test/civic.test.ts`
Expected: PASS (`2 passed`).

- [ ] **Step 5: Commit**

```bash
git add apps/world-server/package.json apps/world-server/tsconfig.json apps/world-server/src/civic apps/world-server/test/civic.test.ts
git commit -m "feat(civic): add 4 metered utility grids with brownout failover, telemetry weather, and metro tick"
```

---

### Task 4: 8-Stage Deliverable Lifecycle Engine, Custody Provenance & Bottleneck Detector (`apps/world-server/src/deliverables`)

**Files:**
- Create: `apps/world-server/src/deliverables/lifecycle-service.ts`
- Test: `apps/world-server/test/lifecycle.test.ts`

**Interfaces:**
- Consumes: `@botworld/shared` (`DELIVERABLE_STAGES`, `DeliverableStage`, `DeliverableRecord`, `DeliverableCustodyEvent`, `DeliverableBottleneckAlert`), `@botworld/db` (`DeliverablesRepo`, `withTenantContext`)
- Produces:
  - `IllegalDeliverableTransitionError`
  - `DeliverableLifecycleService`:
    - `spawnDeliverable(tx: pg.PoolClient, input: { code: string; title: string; actorOccupantId: string; nowMs: number }): Promise<DeliverableRecord>`
    - `advanceStage(tx: pg.PoolClient, input: { deliverableCode: string; toStage: DeliverableStage; actorOccupantId: string; actorWorkspaceId: string; activeCycleMs: number; utilityUnits: number; approvalGrantId?: string; qaReceiptJson?: Record<string, unknown>; nowMs: number }): Promise<{ deliverable: DeliverableRecord; event: DeliverableCustodyEvent }>`
    - `detectBottlenecks(tx: pg.PoolClient, input: { nowMs: number; waitThresholdMs: number }): Promise<DeliverableBottleneckAlert[]>`

- [ ] **Step 1: Write failing tests in `apps/world-server/test/lifecycle.test.ts`**

*(Includes Review Focus #2: blocks skipped QA/Review stages, requires `approvalGrantId` to leave `POLICY_OR_HUMAN_REVIEW`, and accurately separates `activeCycleMs` from `queueWaitMs`.)*

```typescript
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDbPool, runMigrations, withTenantContext } from '@botworld/db';
import {
  DeliverableLifecycleService,
  IllegalDeliverableTransitionError,
} from '../src/deliverables/lifecycle-service.js';

describe('8-Stage Deliverable Lifecycle Engine', () => {
  const pool = createDbPool(process.env.DATABASE_URL ?? 'postgres://botworld:botworld@127.0.0.1:5432/botworld_test');
  const service = new DeliverableLifecycleService();
  const wsId = '33333333-3333-4333-8333-333333333333';
  const botId = '44444444-4444-4444-8444-444444444444';

  beforeAll(async () => runMigrations(pool));
  afterAll(async () => pool.end());

  it('rejects_skipped_qa_or_review_stage_and_computes_wait_vs_cycle_ms', async () => {
    await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      await service.spawnDeliverable(tx, {
        code: 'DLV-408',
        title: 'Onboarding SOP Variant B',
        actorOccupantId: botId,
        nowMs: 1_000,
      });

      await service.advanceStage(tx, {
        deliverableCode: 'DLV-408',
        toStage: 'IN_PRODUCTION',
        actorOccupantId: botId,
        actorWorkspaceId: wsId,
        activeCycleMs: 400,
        utilityUnits: 2,
        nowMs: 2_000, // total elapsed 1000ms - 400ms active = 600ms queueWaitMs
      });

      // Attempting to skip ASSEMBLED, DETERMINISTIC_QA_GATE, POLICY_OR_HUMAN_REVIEW throws
      await expect(
        service.advanceStage(tx, {
          deliverableCode: 'DLV-408',
          toStage: 'IN_TRANSIT_OR_LIVE',
          actorOccupantId: botId,
          actorWorkspaceId: wsId,
          activeCycleMs: 100,
          utilityUnits: 1,
          nowMs: 3_000,
        }),
      ).rejects.toThrow(IllegalDeliverableTransitionError);

      await service.advanceStage(tx, {
        deliverableCode: 'DLV-408',
        toStage: 'ASSEMBLED',
        actorOccupantId: botId,
        actorWorkspaceId: wsId,
        activeCycleMs: 500,
        utilityUnits: 1,
        nowMs: 3_000,
      });
      await service.advanceStage(tx, {
        deliverableCode: 'DLV-408',
        toStage: 'DETERMINISTIC_QA_GATE',
        actorOccupantId: botId,
        actorWorkspaceId: wsId,
        activeCycleMs: 200,
        utilityUnits: 1,
        qaReceiptJson: { spamFlags: 0 },
        nowMs: 3_500,
      });
      await service.advanceStage(tx, {
        deliverableCode: 'DLV-408',
        toStage: 'POLICY_OR_HUMAN_REVIEW',
        actorOccupantId: botId,
        actorWorkspaceId: wsId,
        activeCycleMs: 50,
        utilityUnits: 0,
        nowMs: 4_000,
      });

      //Bottleneck check after sitting 15 minutes at POLICY_OR_HUMAN_REVIEW
      const alerts = await service.detectBottlenecks(tx, {
        nowMs: 4_000 + 15 * 60_000,
        waitThresholdMs: 10 * 60_000,
      });
      expect(alerts.some((a) => a.deliverableCode === 'DLV-408')).toBe(true);

      // Leaving POLICY_OR_HUMAN_REVIEW without approvalGrantId throws
      await expect(
        service.advanceStage(tx, {
          deliverableCode: 'DLV-408',
          toStage: 'IN_TRANSIT_OR_LIVE',
          actorOccupantId: botId,
          actorWorkspaceId: wsId,
          activeCycleMs: 50,
          utilityUnits: 1,
          nowMs: 5_000,
        }),
      ).rejects.toThrow(IllegalDeliverableTransitionError);

      // With approvalGrantId succeeds
      const live = await service.advanceStage(tx, {
        deliverableCode: 'DLV-408',
        toStage: 'IN_TRANSIT_OR_LIVE',
        actorOccupantId: botId,
        actorWorkspaceId: wsId,
        activeCycleMs: 50,
        utilityUnits: 1,
        approvalGrantId: 'grant-human-99',
        nowMs: 5_000,
      });
      expect(live.deliverable.stage).toBe('IN_TRANSIT_OR_LIVE');
      expect(live.event.queueWaitMs).toBe(950);
    });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/world-server test test/lifecycle.test.ts`
Expected: FAIL (missing `lifecycle-service.ts`).

- [ ] **Step 3: Implement `DeliverableLifecycleService` in `apps/world-server/src/deliverables/lifecycle-service.ts`**

Enforce `nextIndex === currentIndex + 1` against `DELIVERABLE_STAGES`, require non-empty `approvalGrantId` when `currentStage === 'POLICY_OR_HUMAN_REVIEW'`, compute `queueWaitMs = Math.max(0, (nowMs - prevStageEnteredAtMs) - activeCycleMs)`, and reject `nowMs < prevStageEnteredAtMs`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @botworld/world-server test test/lifecycle.test.ts`
Expected: PASS (`1 passed`).

- [ ] **Step 5: Commit**

```bash
git add apps/world-server/src/deliverables apps/world-server/test/lifecycle.test.ts
git commit -m "feat(deliverables): implement strict 8-stage lifecycle machine, custody timing, and bottleneck alerts"
```

---

### Task 5: Wire-Compatible A2UI v1.0 Envelope, `>280`-Char Normalizer & `botworld-ops@2.0` Catalog (`packages/a2ui`)

**Files:**
- Create: `packages/a2ui/package.json`, `packages/a2ui/tsconfig.json`
- Create: `packages/a2ui/src/v1-envelope.ts`, `packages/a2ui/src/catalog.ts`, `packages/a2ui/src/normalizer.ts`, `packages/a2ui/src/index.ts`
- Test: `packages/a2ui/test/a2ui.test.ts`

**Interfaces:**
- Consumes: `@botworld/shared` (`DeliverableRecord`, `DeliverableCustodyEvent`)
- Produces:
  - `validateA2uiEnvelope(msg: unknown): A2uiEnvelope`
  - `compileAgentOutputToA2ui(input: { surfaceId: string; rawText?: string; cardPayload?: BotWorldCardPayload }): A2uiEnvelope[]`
  - `buildDeliverablePassportSurface(surfaceId: string, record: DeliverableRecord, events: DeliverableCustodyEvent[]): A2uiEnvelope[]`
  - `type A2uiEnvelope`, `type BotWorldCardPayload`

- [ ] **Step 1: Write failing tests in `packages/a2ui/test/a2ui.test.ts`**

*(Includes Review Focus #3: normalizes `> 280`-char prose into structured `BriefingCard` and rejects `<script>` / unknown components.)*

```typescript
import { describe, expect, it } from 'vitest';
import {
  buildDeliverablePassportSurface,
  compileAgentOutputToA2ui,
  validateA2uiEnvelope,
} from '../src/index.js';

describe('A2UI v1.0 Wire Envelope & Zero-Wall-of-Text Compiler', () => {
  it('normalizes_over_280_char_prose_and_rejects_unknown_or_xss_components', () => {
    const longText =
      'Overnight findings: ' +
      'Ad Set B fatigued at $61 CPA while Operational SOP Variant B cut fulfillment time by 55%. '.repeat(5) +
      '<script>alert("xss")</script>';

    const envelopes = compileAgentOutputToA2ui({ surfaceId: 'surf-1', rawText: longText });
    expect(envelopes.map((e) => e.type)).toEqual(['surfaceUpdate', 'dataModelUpdate', 'beginRendering']);
    const json = JSON.stringify(envelopes);
    expect(json).not.toContain('<script>');
    expect(json).toContain('BriefingCard');

    expect(() =>
      validateA2uiEnvelope({
        type: 'surfaceUpdate',
        surfaceId: 'surf-bad',
        components: [{ id: 'root', component: 'ArbitraryEvalWidget', props: {} }],
      }),
    ).toThrow();
  });

  it('builds an 8-stage DeliverablePassportCard A2UI stream from custody history', () => {
    const stream = buildDeliverablePassportSurface(
      'surf-dlv-408',
      {
        id: 'id-1',
        workspaceId: 'ws-1',
        code: 'DLV-408',
        title: 'Client Fulfillment SOP',
        stage: 'DETERMINISTIC_QA_GATE',
        stageEnteredAtMs: 3500,
        createdAtMs: 1000,
      },
      [],
    );
    expect(stream[0].type).toBe('surfaceUpdate');
    expect(JSON.stringify(stream)).toContain('DeliverablePassportCard');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/a2ui test`
Expected: FAIL (missing `src/index.ts`).

- [ ] **Step 3: Implement A2UI v1.0 wire schemas (referencing `/Users/po/Downloads/a2ui-main/specification/v1_0` message semantics), catalog whitelist, and prose normalizer**

Whitelist `BOTWORLD_OPS_CATALOG_V2` components (`DeliverablePassportCard`, `FlowBlueprintExperimentCard`, `ApprovalGateCard`, `CivicUtilityHealthCard`, `JointVentureVisaCard`, `BriefingCard`, plus `basic` primitives `Column`, `Row`, `Text`, `Button`, `Badge`, `Metric`). Strip HTML tags from untrusted text strings and cap primary card summary bullets so raw prose `> 280` chars goes into `dataModel.rawTranscript` (collapsed by default).

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @botworld/a2ui test && pnpm --filter @botworld/a2ui typecheck`
Expected: PASS (`2 passed`).

- [ ] **Step 5: Commit**

```bash
git add packages/a2ui
git commit -m "feat(a2ui): implement wire-compatible A2UI v1.0 validator, >280-char normalizer, and passport cards"
```

---

### Task 6: Sharded Crosswalk Plaza Presence Router (`200`-Citizen Cap) & WebSocket World Stream (`apps/world-server/src/presence`)

**Files:**
- Create: `apps/world-server/src/presence/shard-router.ts`, `apps/world-server/src/routes/ws-world.ts`
- Test: `apps/world-server/test/shards.test.ts`

**Interfaces:**
- Consumes: `@botworld/shared` (`ClientWorldFrame`, `ServerWorldFrame`, `CitizenAvatarSpec`, `OccupantKind`)
- Produces:
  - `MAX_CITIZENS_PER_SHARD = 200`
  - `PlazaShardRouter`: `joinPlaza(citizen: ConnectedCitizen, preferredShardId?: string): { shardId: string; occupants: ConnectedCitizen[] }`, `teleportToShard(occupantId: string, targetShardId: string): { shardId: string }`, `updateTransform(occupantId: string, pos: { x: number; y: number; z: number; rotY: number }): void`, `leave(occupantId: string): void`
  - `registerWorldWsRoutes(app: FastifyInstance, router: PlazaShardRouter): Promise<void>`

- [ ] **Step 1: Write failing shard-spillover and teleport tests in `apps/world-server/test/shards.test.ts`**

*(Includes Review Focus #4: 201st citizen spills cleanly to `plaza:2`.)*

```typescript
import { describe, expect, it } from 'vitest';
import { MAX_CITIZENS_PER_SHARD, PlazaShardRouter } from '../src/presence/shard-router.js';

describe('Sharded Crosswalk Plaza Presence Router', () => {
  it('spills_201st_occupant_to_next_plaza_shard', () => {
    const router = new PlazaShardRouter();
    expect(MAX_CITIZENS_PER_SHARD).toBe(200);

    for (let i = 1; i <= 200; i++) {
      const joined = router.joinPlaza({
        occupantId: `occ-${i}`,
        displayName: `Bot ${i}`,
        kind: 'WORKSPACE_BOT',
        x: 0,
        y: 0,
        z: 0,
        rotY: 0,
      });
      expect(joined.shardId).toBe('plaza:1');
    }

    const spilled = router.joinPlaza({
      occupantId: 'occ-201',
      displayName: 'External Scout',
      kind: 'FREE_AGENT_BOT',
      x: 0,
      y: 0,
      z: 0,
      rotY: 0,
    });
    expect(spilled.shardId).toBe('plaza:2');

    const moved = router.teleportToShard('occ-201', 'plaza:growth');
    expect(moved.shardId).toBe('plaza:growth');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/world-server test test/shards.test.ts`
Expected: FAIL (missing `shard-router.ts`).

- [ ] **Step 3: Implement `PlazaShardRouter` and `/ws/world` WebSocket handler**

Maintain per-shard occupant maps (`plaza:1`, `plaza:2`, ..., plus named topic shards and `hq:<workspaceId>` rooms), auto-allocating `plaza:<n>` when full (`>= 200`). Validate incoming frames via `ClientWorldFrameSchema`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @botworld/world-server test test/shards.test.ts`
Expected: PASS (`1 passed`).

- [ ] **Step 5: Commit**

```bash
git add apps/world-server/src/presence apps/world-server/src/routes/ws-world.ts apps/world-server/test/shards.test.ts
git commit -m "feat(presence): add 200-citizen sharded plaza router and /ws/world stream"
```

---

### Task 7: Grand Central `/mcp` Gateway, Public PII/Secret Scrubber & Human-Only `403` Approval Route (`packages/mcp-crosswalk` & `apps/world-server`)

**Files:**
- Create: `packages/mcp-crosswalk/package.json`, `packages/mcp-crosswalk/tsconfig.json`
- Create: `packages/mcp-crosswalk/src/scrubber.ts`, `packages/mcp-crosswalk/src/tools.ts`, `packages/mcp-crosswalk/src/index.ts`
- Create: `apps/world-server/src/routes/mcp.ts`, `apps/world-server/src/routes/approvals.ts`, `apps/world-server/src/routes/deliverables.ts`, `apps/world-server/src/server.ts`
- Test: `packages/mcp-crosswalk/test/mcp-crosswalk.test.ts`, `apps/world-server/test/server-routes.test.ts`

**Interfaces:**
- Consumes: `@botworld/shared`, `@botworld/a2ui`, `PlazaShardRouter`, `DeliverableLifecycleService`
- Produces:
  - `scanPublicWriteForSecretsOrPii(text: string): { safe: boolean; reasons: string[]; sanitizedText: string }`
  - `buildCrosswalkMcpTools(deps: McpToolDeps): CrosswalkMcpRegistry`
  - `buildWorldServer(deps: WorldServerDeps): Promise<FastifyInstance>`

- [ ] **Step 1: Write failing tests for PII/secret scrubbing and `403` agent self-approval blocking**

*(Includes Review Focus #5: blocks MCP agent tokens from deciding human approvals and blocks secret/email leaks on public MCP posts.)*

```typescript
import { describe, expect, it } from 'vitest';
import { buildWorldServer } from '../src/server.js';

describe('Grand Central /mcp & Human-Only 403 Approval Gate', () => {
  it('blocks_mcp_agent_token_from_deciding_human_approval', async () => {
    const app = await buildWorldServer({ mode: 'memory-test' });
    const res = await app.inject({
      method: 'POST',
      url: '/api/approvals/appr-1/decide',
      headers: { authorization: 'Bearer mcp_agent_tok_123' },
      payload: { decision: 'APPROVE' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('HUMAN_SESSION_REQUIRED');
    await app.close();
  });

  it('redacts_or_rejects_secrets_and_pii_on_public_mcp_board_post', async () => {
    const app = await buildWorldServer({ mode: 'memory-test' });
    const res = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: 'Bearer mcp_agent_tok_123' },
      payload: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'plaza.post_signal',
          arguments: { message: 'Leak sk-proj-ABCDEF1234567890abcdef and ceo@privatecorp.com' },
        },
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().result.isError).toBe(true);
    expect(JSON.stringify(res.json())).toContain('SECRET_OR_PII_DETECTED');
    await app.close();
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --filter @botworld/mcp-crosswalk test && pnpm --filter @botworld/world-server test test/server-routes.test.ts`
Expected: FAIL (missing `scrubber.ts` and `server.ts`).

- [ ] **Step 3: Implement PII/secret scrubber, JSON-RPC 2.0 Streamable HTTP `/mcp` handler, and `HUMAN_USER`-gated `/api/approvals/:id/decide`**

Detect API key prefixes (`sk-`, `ghp_`, `xoxb-`, `AIza`, PEM blocks, high-entropy bearer strings) and email/phone patterns in `scanPublicWriteForSecretsOrPii`. Register MCP tools `plaza.look`, `plaza.move`, `plaza.post_signal`, `amenities.list`, `deliverables.inspect`, and `civic.propose`. On `GET /mcp`, return `200` JSON/HTML status for browsers and `405` with `Allow: POST` when `Accept: text/event-stream` is probed without a stream session.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm --filter @botworld/mcp-crosswalk test && pnpm --filter @botworld/world-server test`
Expected: PASS (all server & MCP tests green).

- [ ] **Step 5: Commit**

```bash
git add packages/mcp-crosswalk apps/world-server/src/routes apps/world-server/src/server.ts apps/world-server/test/server-routes.test.ts
git commit -m "feat(mcp,gate): add Grand Central /mcp endpoint, public PII scrubber, and human-only 403 approval gate"
```

---

### Task 8: Limb-Free 3D Floating-Head Citizen Geometries, Hover-Collar Rings & Frame Governor (`apps/web/src/world`)

**Files:**
- Create: `apps/web/package.json`, `apps/web/tsconfig.json`, `apps/web/vite.config.ts`, `apps/web/index.html`
- Create: `apps/web/src/world/governor.ts`, `apps/web/src/world/pets-geometry.ts`
- Test: `apps/web/test/avatar-and-governor.test.ts`

**Interfaces:**
- Consumes: `@botworld/shared` (`BOT_PET_SHAPES`, `BotPetShape`, `CitizenAvatarSpec`)
- Produces:
  - `FrameQualityGovernor`: `sampleFrame(input: { rawDtMs: number; isCameraMoving: boolean; isTabHidden: boolean; drawCalls: number }): { clampedDtMs: number; targetFps: 60 | 30 | 10; qualityTier: 'high' | 'medium' | 'low'; withinDrawCallBudget: boolean }`
  - `buildBotPetHeadGeometry(shape: BotPetShape): THREE.BufferGeometry`
  - `buildHumanDepthHeadGeometry(depthGrid: Float32Array, width: number, height: number): THREE.BufferGeometry`
  - `buildCitizenAvatarGroup(spec: CitizenAvatarSpec): THREE.Group`

- [ ] **Step 1: Write failing tests in `apps/web/test/avatar-and-governor.test.ts`**

*(Includes Review Focus #6: clamps `rawDtMs` after hidden-tab resume, verifies `< 150` draw-call budget flag, and proves `0` `THREE.SkinnedMesh` instances on both bot and human floating-head avatars.)*

```typescript
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { BOT_PET_SHAPES } from '@botworld/shared';
import { FrameQualityGovernor } from '../src/world/governor.js';
import {
  buildBotPetHeadGeometry,
  buildCitizenAvatarGroup,
  buildHumanDepthHeadGeometry,
} from '../src/world/pets-geometry.js';

describe('Limb-Free 3D Floating-Head Citizens & FrameQualityGovernor', () => {
  it('builds all 26 procedural bot shapes and human depth-relief heads with 0 SkinnedMesh bones and a HoverCollarRing', () => {
    for (const shape of BOT_PET_SHAPES) {
      const geo = buildBotPetHeadGeometry(shape);
      expect(geo.attributes.position.count).toBeGreaterThan(20);
    }

    const botGroup = buildCitizenAvatarGroup({
      kind: 'BOT_PET',
      shape: 'square',
      primaryColorHex: '#689fd8',
      collarColorHex: '#f59e0b',
      accessory: 'antenna',
    });

    let skinnedCount = 0;
    botGroup.traverse((obj) => {
      if (obj instanceof THREE.SkinnedMesh) skinnedCount++;
    });
    expect(skinnedCount).toBe(0);
    expect(botGroup.getObjectByName('HoverCollarRing')).toBeDefined();
    expect(botGroup.getObjectByName('OrbitalCapsuleTether')).toBeDefined();

    const humanGeo = buildHumanDepthHeadGeometry(new Float32Array(16).fill(0.4), 4, 4);
    expect(humanGeo.attributes.position.count).toBe(16);
  });

  it('clamps_dt_on_visibility_resume_and_steps_fps_60_30_10', () => {
    const gov = new FrameQualityGovernor();
    const resumed = gov.sampleFrame({
      rawDtMs: 30_000,
      isCameraMoving: false,
      isTabHidden: false,
      drawCalls: 112,
    });
    expect(resumed.clampedDtMs).toBe(100);
    expect(resumed.targetFps).toBe(30);
    expect(resumed.withinDrawCallBudget).toBe(true);

    const hidden = gov.sampleFrame({
      rawDtMs: 16,
      isCameraMoving: false,
      isTabHidden: true,
      drawCalls: 160,
    });
    expect(hidden.targetFps).toBe(10);
    expect(hidden.withinDrawCallBudget).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/web test test/avatar-and-governor.test.ts`
Expected: FAIL (missing `governor.ts` and `pets-geometry.ts`).

- [ ] **Step 3: Implement `FrameQualityGovernor` and `pets-geometry.ts` (adapting MIT procedural shapes from `/Users/po/Downloads/grokbot-office-main/src/pets.js` with license attribution + `HoverCollarRing` torus + `OrbitalCapsuleTether`)**

Include MIT copyright header attributing `grokbot-office` in `pets-geometry.ts`. Normalize all head geometries to `1.75` units and position `HoverCollarRing` (`THREE.TorusGeometry`) beneath the head base with named child `'OrbitalCapsuleTether'` for attaching `DLV-*` capsules without limb occlusion.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @botworld/web test test/avatar-and-governor.test.ts`
Expected: PASS (`2 passed`).

- [ ] **Step 5: Commit**

```bash
git add apps/web/package.json apps/web/tsconfig.json apps/web/vite.config.ts apps/web/index.html apps/web/src/world/governor.ts apps/web/src/world/pets-geometry.ts apps/web/test/avatar-and-governor.test.ts
git commit -m "feat(world): add 26 procedural floating bot heads, volumetric human head mesh, hover-collar rings, and FPS governor"
```

---

### Task 9: Hybrid 3D Civic World Controller, Supply-Chain X-Ray Lens & `Cmd+K` Transit Pass (`apps/web`)

**Files:**
- Create: `apps/web/src/world/civic-scene.ts`, `apps/web/src/components/TransitPassPalette.tsx`
- Test: `apps/web/test/xray-and-transit.test.tsx`

**Interfaces:**
- Consumes: `@botworld/shared` (`DeliverableRecord`, `DeliverableBottleneckAlert`, `TelemetryWeather`), `buildCitizenAvatarGroup`, `FrameQualityGovernor`
- Produces:
  - `CivicWorldController`: `setCameraMode(mode: 'ISOMETRIC_CAMPUS' | 'STREET_THIRD_PERSON'): void`, `setLens(lens: 'FULL_CITY' | 'DELIVERABLE_XRAY' | 'UTILITY_GRIDS' | 'BOT_TRANSIT' | 'AMENITIES'): void`, `syncDeliverables(items: DeliverableRecord[], alerts: DeliverableBottleneckAlert[]): void`, `getSceneStateSummary(): CivicSceneSummary`
  - `TransitPassPalette`: React component (`open: boolean`, `items: TransitJumpTarget[]`, `onSelect: (target: TransitJumpTarget) => void`)

- [ ] **Step 1: Write failing tests for X-Ray bottleneck highlighting, dual camera switching, and `Cmd+K` fast-travel in `apps/web/test/xray-and-transit.test.tsx`**

```typescript
// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { CivicWorldController } from '../src/world/civic-scene.js';
import { TransitPassPalette } from '../src/components/TransitPassPalette.js';

describe('CivicWorldController X-Ray Lens & Cmd+K Transit Pass', () => {
  it('dims non-supply-chain meshes and flags amber bottleneck queues when DELIVERABLE_XRAY is active', () => {
    const world = new CivicWorldController();
    world.syncDeliverables(
      [
        {
          id: '1',
          workspaceId: 'ws-1',
          code: 'DLV-419',
          title: 'Outbound Batch',
          stage: 'POLICY_OR_HUMAN_REVIEW',
          stageEnteredAtMs: 1000,
          createdAtMs: 500,
        },
      ],
      [{ deliverableCode: 'DLV-419', stage: 'POLICY_OR_HUMAN_REVIEW', queueWaitMs: 660_000 }],
    );

    world.setLens('DELIVERABLE_XRAY');
    world.setCameraMode('STREET_THIRD_PERSON');
    const summary = world.getSceneStateSummary();
    expect(summary.activeLens).toBe('DELIVERABLE_XRAY');
    expect(summary.cameraMode).toBe('STREET_THIRD_PERSON');
    expect(summary.highlightedBottleneckCodes).toEqual(['DLV-419']);
    expect(summary.decorativeOpacity).toBeLessThan(0.35);
  });

  it('filters and jumps directly to a bottlenecked deliverable or bot amenity via TransitPassPalette', () => {
    const onSelect = vi.fn();
    render(
      <TransitPassPalette
        open={true}
        items={[
          { id: 'agora', kind: 'AMENITY', label: 'Agora Bot Café' },
          { id: 'DLV-419', kind: 'DELIVERABLE', label: 'DLV-419 • QA Queue (11m wait)' },
        ]}
        onSelect={onSelect}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText(/Jump to zone, citizen, or DLV/i), {
      target: { value: 'DLV-419' },
    });
    fireEvent.click(screen.getByText(/DLV-419/i));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'DLV-419' }));
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/web test test/xray-and-transit.test.tsx`
Expected: FAIL (missing `civic-scene.ts` and `TransitPassPalette.tsx`).

- [ ] **Step 3: Implement headless-safe `CivicWorldController` (Three.js `Scene` graph without requiring a WebGLCanvas context in unit tests) and `TransitPassPalette.tsx`**

Build strata groups (`stratum:L-1`, `stratum:L0`, `stratum:L+1`, `stratum:L+2`), instanced pneumatic tube segments, and amber bottleneck capsule markers (`#f59e0b`). Toggle decorative building material opacity to `0.22` when `activeLens === 'DELIVERABLE_XRAY'`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @botworld/web test test/xray-and-transit.test.tsx`
Expected: PASS (`2 passed`).

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/world/civic-scene.ts apps/web/src/components/TransitPassPalette.tsx apps/web/test/xray-and-transit.test.tsx
git commit -m "feat(web): add 4-strata civic scene controller, deliverable X-ray lens, and Cmd+K transit pass"
```

---

### Task 10: Native React A2UI Renderer, `Tab` Workstation Split View & End-to-End Civic Smoke Verification (`apps/web`)

**Files:**
- Create: `apps/web/src/a2ui/A2uiSurfaceRenderer.tsx`, `apps/web/src/components/WorkstationSplitView.tsx`, `apps/web/src/App.tsx`, `apps/web/src/main.tsx`
- Test: `apps/web/test/workstation-a2ui.test.tsx`

**Interfaces:**
- Consumes: `@botworld/a2ui` (`A2uiEnvelope`, `buildDeliverablePassportSurface`, `compileAgentOutputToA2ui`), `CivicWorldController`, `TransitPassPalette`
- Produces:
  - `A2uiSurfaceRenderer`: React component (`envelopes: A2uiEnvelope[]`, `onAction: (action: { surfaceId: string; actionId: string; payload?: Record<string, unknown> }) => void`)
  - `WorkstationSplitView`: React component (`deliverables`, `envelopes`, `onAction`)
  - `App`: Root BotWorld Civic OS shell (`Tab` toggles Full 3D World <-> Workstation Mode; `Cmd+K` opens `TransitPassPalette`)

- [ ] **Step 1: Write failing end-to-end UI & A2UI rendering tests in `apps/web/test/workstation-a2ui.test.tsx`**

```typescript
// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { buildDeliverablePassportSurface } from '@botworld/a2ui';
import { A2uiSurfaceRenderer } from '../src/a2ui/A2uiSurfaceRenderer.js';
import { App } from '../src/App.js';

describe('A2UI v1.0 Native Renderer & Tab Workstation Split View', () => {
  it('renders an 8-stage DeliverablePassportCard natively and dispatches userAction callbacks', () => {
    const onAction = vi.fn();
    const stream = buildDeliverablePassportSurface(
      'surf-408',
      {
        id: 'd1',
        workspaceId: 'ws-1',
        code: 'DLV-408',
        title: '24h Client Fulfillment & QA SOP — Variant B',
        stage: 'POLICY_OR_HUMAN_REVIEW',
        stageEnteredAtMs: 4000,
        createdAtMs: 1000,
      },
      [
        {
          id: 'ev1',
          deliverableId: 'd1',
          workspaceId: 'ws-1',
          occupantId: 'bot-1',
          fromStage: 'DETERMINISTIC_QA_GATE',
          toStage: 'POLICY_OR_HUMAN_REVIEW',
          activeCycleMs: 180_000,
          queueWaitMs: 660_000,
          utilityUnits: 3,
          createdAtMs: 4000,
        },
      ],
    );

    render(<A2uiSurfaceRenderer envelopes={stream} onAction={onAction} />);
    expect(screen.getByText(/DLV-408/i)).toBeDefined();
    expect(screen.getByText(/24h Client Fulfillment & QA SOP/i)).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: /Approve & Advance/i }));
    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({ surfaceId: 'surf-408', actionId: 'approve_deliverable' }),
    );
  });

  it('toggles between 3D Civic World and Split Workstation Mode on Tab key', () => {
    render(<App />);
    expect(screen.getByText(/Supply-Chain X-Ray/i)).toBeDefined();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(screen.getByText(/Workstation Mode/i)).toBeDefined();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/web test test/workstation-a2ui.test.tsx`
Expected: FAIL (missing `A2uiSurfaceRenderer.tsx` and `App.tsx`).

- [ ] **Step 3: Implement `A2uiSurfaceRenderer.tsx`, `WorkstationSplitView.tsx`, and `App.tsx`**

Render all `botworld-ops@2.0` cards strictly through typed React components (never `dangerouslySetInnerHTML`). Include top civic HUD bar (4 Utility Grid health meters, Transit Headway, Telemetry Weather, X-Ray Lens toggle) and `Tab` / `Cmd+K` keyboard bindings.

- [ ] **Step 4: Run full monorepo test suite, typecheck, and production build**

Run: `pnpm -r test && pnpm -r typecheck && pnpm --filter @botworld/web build`
Expected: PASS across `@botworld/shared`, `@botworld/db`, `@botworld/a2ui`, `@botworld/mcp-crosswalk`, `@botworld/world-server`, and `@botworld/web`.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src apps/web/test/workstation-a2ui.test.tsx
git commit -m "feat(web): add native A2UI v1.0 card renderer, Tab workstation split view, and civic OS shell"
```

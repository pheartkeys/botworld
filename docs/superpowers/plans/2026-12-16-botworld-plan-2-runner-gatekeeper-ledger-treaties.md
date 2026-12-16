# BotWorld Plan 2 (`@botworld/runner` Compute Grid, Tiered `403` Gatekeeper, Escrow/Connect Ledger & Inter-Company Treaties) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the paired `@botworld/runner` subscription compute daemon with cascade failover and proactive bot triggers, the tiered `403` / rolling-24h Capped Autopilot `GatekeeperService`, the double-entry `SettlementLedgerService` (`WORKSPACE_CREDITS` escrow + Day-1 `STRIPE_CONNECT_FIAT` infrastructure), Joint Venture Embassies, Visiting Bot Work Visas, the Open Commons Remix Royalty Registry, and City Hall `civic_proposals`.

**Architecture:** Extends Plan 1's monorepo with a lightweight Node.js local daemon (`apps/runner`) that pairs over `/ws/runner` via Ed25519 challenge-response to run `claude`, `codex`, `gemini`, and `ollama` jobs locally (plus opt-in `--enable-local-cdp`), failing over seamlessly to xAI/Grok or BYOK cloud endpoints through `RunnerDispatchService` when `UtilityGridService` enters `COMPUTE_POWER` brownout. All external mutations, cross-company Visiting Bot Work Visas, and financial settlements pass through `GatekeeperService.authorizeOrThrow` (`TIER_1` `HTTP 403` + amber `?` hover-collar indicator + A2UI `ApprovalGateCard`, or `TIER_2` atomic 24h capped autopilot) and `SettlementLedgerService` (balanced integer double-entry postings for `WORKSPACE_CREDITS` escrow and gated `STRIPE_CONNECT_FIAT` adapters/webhooks).

**Tech Stack:** Node.js >= 22 (`node:crypto` Ed25519 & HMAC-SHA256, `node:child_process` `execFile`), pnpm 10, TypeScript 5.8, Vitest 3, Fastify 5, `@fastify/websocket`, PostgreSQL 16 (`pg` with `FORCE ROW LEVEL SECURITY`), Redis 7 (`ioredis`), Zod 3.24, React 19, Three.js r175.

**Spec:** `docs/superpowers/specs/2026-12-16-botworld-design.md`

## Global Constraints

- **Clean-Room Quarantine:** NEVER read, open, or copy any file from `/Users/po/Downloads/sellbird-main`, `/Users/po/Downloads/launchtic-main`, `/Applications/OpenMausBot.app`, `/Applications/GrokBot.app`, or `/Applications/OpenBot.app`.
- **Zero-Shell-Eval Local Runner & Opt-In CDP:** `@botworld/runner` MUST spawn `claude`, `codex`, and `gemini` binaries strictly with `execFile` / `spawn(..., { shell: false })` passing untrusted prompts over `stdin`, and local Chrome DevTools Protocol relay MUST remain hard-disabled unless launched explicitly with `--enable-local-cdp`.
- **Human-Only `TIER_1` Unlocks & Scoped Visiting Visas:** `TIER_1_APPROVAL_REQUIRED` actions return `HTTP 403` (`ApprovalRequired403Error`), raise an amber `?` hover-collar beacon, and emit an A2UI `ApprovalGateCard`; only a `HUMAN_USER` session token can approve grants, and a `VISITING_VISA_BOT` is always bound by the **host** workspace's `GatekeeperService` with zero access to the host's secret vault.
- **Integer Double-Entry & Two-Stage Payment Rails:** Every ledger transaction must post positive integer units where `SUM(debits) === SUM(credits)` under a unique `idempotency_key`; `WORKSPACE_CREDITS` escrow runs live in Phase 1 while `STRIPE_CONNECT_FIAT` tables (`connected_payment_accounts`, `escrow_holds`), loopback/live adapters, and signed webhook verification ship from Day 1 gated behind `ENABLE_STRIPE_CONNECT_ESCROW=true`.
- **Multi-Tenant `FORCE ROW LEVEL SECURITY` + Treaty Permeability:** All new tenant tables enforce `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` against `current_setting('app.current_workspace_id', true)`, granting cross-workspace visibility only through active `collaboration_treaties` or `bot_work_visas`.
- **Zero-Wall-of-Text A2UI Rule:** Approval gates, Joint Venture / Work Visa cards, and runner diagnostics render exclusively as typed `botworld-ops@2.0` A2UI v1.0 surfaces (`ApprovalGateCard`, `JointVentureVisaCard`, `CivicUtilityHealthCard`).

## Review Focus

- **Shell Metacharacter Injection & Unopted Local CDP Probe in `@botworld/runner`:** Prompts containing `$(...)`, backticks, or `; rm -rf` must pass literally through `stdin` (`shell: false`) without shell expansion, and CDP DOM requests when `--enable-local-cdp` is off must throw `LOCAL_CDP_DISABLED` (`Task 3`).
- **Replayed or Unregistered Ed25519 `/ws/runner` Handshake & Mid-Job Disconnect:** Reusing a consumed challenge nonce or signing with an unknown Ed25519 key must reject pairing, and a local CLI exit/disconnect mid-dispatch must cascade automatically to `ollama_local` then `xai_grok`/`byok_openai` while marking `COMPUTE_POWER` brownout (`Task 4`).
- **Concurrent `TIER_2` Capped Autopilot Burst Overshooting Rolling 24h Cap:** Simultaneous autopilot calls arriving near `maxActions24h` or `maxSpendCredits24h` must evaluate atomically so the overflow call throws `ApprovalRequired403Error` (`HTTP 403` + `ApprovalGateCard`) instead of overspending (`Task 5`).
- **Unbalanced Journal Entry, Duplicate Escrow Release & Forged/Stale Stripe Connect Webhook:** Unbalanced or `<= 0` double-entry postings must fail closed, repeated `holdEscrow`/`releaseEscrow` calls with the same `idempotencyKey` must return the original receipt without double-transferring credits, and `POST /api/webhooks/stripe-connect` with stale timestamps (`> 300s`) or bad HMACs must return `HTTP 400` (`Task 6`).
- **Expired/Revoked Work Visa Vault Escalation, Commons Royalty Cycle & Sybil Bot Voting:** A `VISITING_VISA_BOT` whose visa is expired/revoked or that targets `'HOST_SECRET_VAULT'` must be denied immediately (`VISA_INVALID_OR_SCOPE_DENIED`), Commons remixes with cyclic lineage or `> 5000` bps (`50%`) total ancestry royalty must reject, and spawning multiple bots in one workspace must not multiply City Hall workspace vote cap (`Task 7` & `Task 8`).

---

## File Structure

```text
botworld/
├── packages/
│   ├── shared/
│   │   ├── src/runner.ts                                     # RUNNER_PROVIDERS, RunnerHandshakeFrame, RunnerJobRequest/Result
│   │   ├── src/gatekeeper.ts                                 # AUTONOMY_TIERS, AutonomyPolicy, ApprovalRequestRecord, CollarIndicator
│   │   ├── src/ledger.ts                                     # PAYMENT_RAILS, LedgerPostingInput, EscrowHoldRecord, LedgerJournalReceipt
│   │   ├── src/intercompany.ts                               # BotWorkVisa, JointVentureEmbassy, CommonsPublication, CivicProposal
│   │   ├── src/ws-protocol.ts                                # (Modify) Add citizenCollarAlert & embassy/visa presence frames
│   │   ├── src/index.ts                                      # (Modify) Export Plan 2 shared contracts
│   │   └── test/plan2-contracts.test.ts
│   ├── db/
│   │   ├── migrations/0002_runner_gatekeeper_ledger_treaties.sql # Runner nodes, policies, approvals, double-entry ledger, Stripe Connect, visas, commons, civic_proposals + FORCE RLS
│   │   ├── src/repositories/gatekeeper-repo.ts               # Policies, approval_requests, atomic rolling-24h autopilot window reservations
│   │   ├── src/repositories/ledger-repo.ts                   # Balanced double-entry postings, balances, connected_payment_accounts, escrow_holds
│   │   ├── src/repositories/visas-commons-repo.ts            # bot_work_visas, commons_publications, commons_lineage_edges
│   │   ├── src/repositories/civic-proposals-repo.ts          # civic_proposals & workspace-capped civic_proposal_votes
│   │   ├── src/repositories/treaties-repo.ts                 # (Modify) Add Joint Venture 3D embassy parcel allocation
│   │   ├── src/index.ts                                      # (Modify) Export Plan 2 repositories
│   │   └── test/ledger-and-visas-rls.test.ts
│   ├── a2ui/
│   │   ├── src/normalizer.ts                                 # (Modify) Add buildApprovalGateSurface & buildJointVentureVisaSurface
│   │   ├── src/index.ts                                      # (Modify) Re-export new surface builders
│   │   └── test/a2ui.test.ts                                 # (Modify) Test ApprovalGateCard & JointVentureVisaCard surfaces
│   └── mcp-crosswalk/
│       └── src/tools.ts                                      # (Modify) Wire civic.propose, commons.search, and visa-aware deliverables.inspect
└── apps/
    ├── runner/
    │   ├── package.json                                      # @botworld/runner local daemon package
    │   ├── tsconfig.json
    │   ├── src/crypto-pairing.ts                             # Ed25519 keypair generation & challenge signing
    │   ├── src/adapters/provider-adapters.ts                 # Safe stdin/execFile adapters (claude, codex, gemini), Ollama HTTP, SandboxLoopback
    │   ├── src/cdp-relay.ts                                  # Opt-in --enable-local-cdp DOM snapshot relay (default disabled)
    │   ├── src/daemon.ts                                     # BotWorldRunnerDaemon WSS pairing & job execution loop
    │   ├── src/index.ts
    │   └── test/runner-daemon.test.ts
    ├── world-server/
    │   ├── src/runner/runner-session-hub.ts                  # Ed25519 challenge-response verifier & connected runner pool
    │   ├── src/runner/dispatch-service.ts                    # RunnerDispatchService (subscription -> Ollama -> xAI/BYOK cascade + UtilityGridService draw)
    │   ├── src/runner/proactive-triggers.ts                  # ProactiveBotTriggerScheduler (cron shift + bottleneck/webhook event dedupe)
    │   ├── src/gatekeeper/gatekeeper-service.ts              # GatekeeperService (TIER_1 403 + amber ? + ApprovalGateCard; TIER_2 rolling 24h caps)
    │   ├── src/ledger/connect-adapters.ts                    # SandboxLoopbackConnectAdapter & StripeConnectFiatAdapter (ENABLE_STRIPE_CONNECT_ESCROW)
    │   ├── src/ledger/settlement-ledger-service.ts           # SettlementLedgerService (integer double-entry, credits escrow, royalty splits)
    │   ├── src/intercompany/treaty-authorization-service.ts  # TreatyAuthorizationService (JV Embassies & host-gated Visiting Bot Work Visas)
    │   ├── src/intercompany/commons-registry-service.ts      # CommonsRegistryService (DAG lineage, <=5000 bps cap, escrow royalty distribution)
    │   ├── src/civic/civic-proposal-service.ts               # CivicProposalService (bot + human proposals & sybil-capped workspace voting)
    │   ├── src/routes/ws-runner.ts                           # WS /ws/runner Ed25519 pairing endpoint
    │   ├── src/routes/approvals.ts                           # (Modify) Wire GatekeeperService.decideHumanApproval
    │   ├── src/routes/stripe-connect-webhooks.ts             # POST /api/webhooks/stripe-connect HMAC-SHA256 + replay guard
    │   ├── src/routes/intercompany-and-ledger.ts             # REST routes for embassies, visas, commons, escrow, and civic proposals
    │   ├── src/server.ts                                     # (Modify) Register runner, gatekeeper, ledger, intercompany, and webhook routes
    │   └── test/{runner-dispatch.test.ts,gatekeeper.test.ts,settlement-ledger.test.ts,treaties-and-visas.test.ts,commons-and-city-hall.test.ts}
    └── web/
        ├── src/world/pets-geometry.ts                        # (Modify) setCitizenCollarAlert ('NONE' | 'AMBER_QUESTION_403' | 'VISA_TEAL_GEM')
        ├── src/a2ui/A2uiSurfaceRenderer.tsx                  # (Modify) Render ApprovalGateCard & JointVentureVisaCard actions
        ├── src/components/CityHallTreatyDrawer.tsx           # Escrow balance, JV Embassies, Work Visas, and City Hall proposal ballot UI
        └── test/gatekeeper-visa-ui.test.tsx
```

---

### Task 1: Shared Zod Contracts for Runner Cascade, Tiered Gatekeeper, Double-Entry Ledger & Inter-Company Treaties (`packages/shared`)

**Files:**
- Create: `packages/shared/src/runner.ts`, `packages/shared/src/gatekeeper.ts`, `packages/shared/src/ledger.ts`, `packages/shared/src/intercompany.ts`
- Modify: `packages/shared/src/ws-protocol.ts`, `packages/shared/src/index.ts`
- Test: `packages/shared/test/plan2-contracts.test.ts`

**Interfaces:**
- Consumes: `@botworld/shared` (`OccupantKindSchema`, `ZoneKindSchema`, `ServerWorldFrameSchema` from Plan 1)
- Produces:
  - `RUNNER_PROVIDERS` (`['claude_cli', 'codex_cli', 'gemini_cli', 'ollama_local', 'xai_grok', 'byok_openai']`), `RunnerHandshakeFrameSchema`, `RunnerJobRequestSchema`, `RunnerJobResultSchema`, `type RunnerProvider`, `type RunnerJobRequest`, `type RunnerJobResult`
  - `AUTONOMY_TIERS` (`['TIER_1_APPROVAL_REQUIRED', 'TIER_2_CAPPED_AUTOPILOT']`), `COLLAR_INDICATORS` (`['NONE', 'AMBER_QUESTION_403', 'VISA_TEAL_GEM']`), `AutonomyPolicySchema`, `ApprovalRequestRecordSchema`, `type AutonomyTier`, `type CollarIndicator`, `type AutonomyPolicy`, `type ApprovalRequestRecord`
  - `PAYMENT_RAILS` (`['WORKSPACE_CREDITS', 'STRIPE_CONNECT_FIAT']`), `LedgerPostingInputSchema`, `EscrowHoldRecordSchema`, `type PaymentRail`, `type LedgerPostingInput`, `type EscrowHoldRecord`, `type LedgerJournalReceipt`
  - `BotWorkVisaSchema`, `JointVentureEmbassySchema`, `CommonsPublicationSchema`, `CivicProposalSchema`, `type BotWorkVisa`, `type JointVentureEmbassy`, `type CommonsPublication`, `type CivicProposal`

- [ ] **Step 1: Write failing contract tests in `packages/shared/test/plan2-contracts.test.ts`**

```typescript
import { describe, expect, it } from 'vitest';
import {
  AUTONOMY_TIERS,
  AutonomyPolicySchema,
  BotWorkVisaSchema,
  CommonsPublicationSchema,
  EscrowHoldRecordSchema,
  PAYMENT_RAILS,
  RUNNER_PROVIDERS,
} from '../src/index.js';

describe('Plan 2 shared contracts (Runner, Gatekeeper, Ledger, Treaties)', () => {
  it('locks the 6 cascade runner providers, 2 autonomy tiers, and 2 payment rails', () => {
    expect(RUNNER_PROVIDERS).toEqual([
      'claude_cli',
      'codex_cli',
      'gemini_cli',
      'ollama_local',
      'xai_grok',
      'byok_openai',
    ]);
    expect(AUTONOMY_TIERS).toEqual(['TIER_1_APPROVAL_REQUIRED', 'TIER_2_CAPPED_AUTOPILOT']);
    expect(PAYMENT_RAILS).toEqual(['WORKSPACE_CREDITS', 'STRIPE_CONNECT_FIAT']);
  });

  it('enforces positive integer escrow amounts and bounded Commons royalty basis points', () => {
    expect(() =>
      EscrowHoldRecordSchema.parse({
        id: 'hold-1',
        payerWorkspaceId: 'ws-a',
        payeeWorkspaceId: 'ws-b',
        rail: 'WORKSPACE_CREDITS',
        amountUnits: 12.5,
        status: 'HELD',
        idempotencyKey: 'idem-1',
        createdAtMs: 1000,
      }),
    ).toThrow();

    const pub = CommonsPublicationSchema.parse({
      id: 'pub-1',
      authorWorkspaceId: 'ws-a',
      kind: 'OPERATIONAL_PROCESS',
      slug: '24h-fulfillment-sop',
      title: '24h Fulfillment SOP',
      summary: 'Deterministic QA and courier handoff SOP',
      royaltyBps: 750,
      footTrafficScore: 10,
      parentPublicationIds: [],
      createdAtMs: 1000,
    });
    expect(pub.royaltyBps).toBe(750);
  });

  it('validates rolling-24h Capped Autopilot policies and time-bounded Visiting Bot Work Visas', () => {
    const policy = AutonomyPolicySchema.parse({
      workspaceId: 'ws-a',
      actionKey: 'outbound.send_verified_email',
      tier: 'TIER_2_CAPPED_AUTOPILOT',
      maxActions24h: 50,
      maxSpendCredits24h: 500,
    });
    expect(policy.maxActions24h).toBe(50);

    const visa = BotWorkVisaSchema.parse({
      id: 'visa-1',
      hostWorkspaceId: 'ws-host',
      homeWorkspaceId: 'ws-home',
      botOccupantId: 'bot-7',
      allowedActions: ['deliverables.advance', 'embassy.post_update'],
      allowedDeliverableCodes: ['DLV-101'],
      status: 'ACTIVE',
      issuedAtMs: 1_000,
      expiresAtMs: 86_401_000,
    });
    expect(visa.status).toBe('ACTIVE');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/shared test test/plan2-contracts.test.ts`
Expected: FAIL with missing exports from `../src/index.js`.

- [ ] **Step 3: Implement browser-safe Zod schemas in `packages/shared/src/{runner,gatekeeper,ledger,intercompany}.ts` and extend `ws-protocol.ts` & `index.ts`**

Keep `packages/shared` free of `node:*` imports so `apps/web` bundles cleanly. Enforce `z.number().int().positive()` on `amountUnits`, `z.number().int().min(0).max(5000)` on `royaltyBps`, and add `citizenCollarAlert` (`occupantId`, `indicator: CollarIndicator`) to `ServerWorldFrameSchema`.

- [ ] **Step 4: Run tests and typecheck**

Run: `pnpm --filter @botworld/shared test && pnpm --filter @botworld/shared typecheck`
Expected: PASS (all Plan 1 + Plan 2 contract suites pass).

- [ ] **Step 5: Commit**

```bash
git add packages/shared
git commit -m "feat(shared): add runner, tiered gatekeeper, double-entry ledger, work visa, and commons contracts"
```

---

### Task 2: PostgreSQL RLS Schema & Repositories for Gatekeeper, Double-Entry Ledger, Stripe Connect, Work Visas, Commons & Civic Proposals (`packages/db`)

**Files:**
- Create: `packages/db/migrations/0002_runner_gatekeeper_ledger_treaties.sql`
- Create: `packages/db/src/repositories/gatekeeper-repo.ts`, `packages/db/src/repositories/ledger-repo.ts`, `packages/db/src/repositories/visas-commons-repo.ts`, `packages/db/src/repositories/civic-proposals-repo.ts`
- Modify: `packages/db/src/repositories/treaties-repo.ts`, `packages/db/src/index.ts`
- Test: `packages/db/test/ledger-and-visas-rls.test.ts`

**Interfaces:**
- Consumes: `@botworld/shared` (Task 1 contracts), `@botworld/db` (`createDbPool`, `runMigrations`, `withTenantContext`, `withPublicCivicContext`, `TreatiesRepo` from Plan 1)
- Produces:
  - `GatekeeperRepo`: `upsertPolicy`, `getPolicy`, `insertApprovalRequest`, `getApprovalRequest`, `decideApprovalRequest`, `consumeApprovalGrant`, `tryReserveAutopilotWindow24h`
  - `LedgerRepo`: `ensureSystemAndWorkspaceAccounts`, `insertBalancedJournal`, `getAccountBalanceUnits`, `upsertConnectedPaymentAccount`, `insertEscrowHold`, `getEscrowHoldById`, `getEscrowHoldByIdempotencyKey`, `updateEscrowHoldStatus`, `recordProcessedWebhookEvent`
  - `VisasCommonsRepo`: `insertWorkVisa`, `getWorkVisaById`, `revokeWorkVisa`, `insertCommonsPublication`, `getCommonsPublicationById`, `listCommonsAncestry`, `incrementFootTrafficScore`, `listCommonsPublications`
  - `CivicProposalsRepo`: `insertProposal`, `upsertVote`, `tallyProposalVotes`
  - `TreatiesRepo.allocateEmbassyPlot(tx: pg.PoolClient, input: { treatyId: string; chunkX: number; chunkZ: number; parcelCode: string; nowMs: number }): Promise<JointVentureEmbassy>`

- [ ] **Step 1: Write failing RLS & bilateral visibility tests in `packages/db/test/ledger-and-visas-rls.test.ts`**

```typescript
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDbPool,
  LedgerRepo,
  runMigrations,
  VisasCommonsRepo,
  withTenantContext,
} from '../src/index.js';

describe('Plan 2 PostgreSQL FORCE RLS for Ledger, Escrow & Visiting Work Visas', () => {
  const pool = createDbPool(process.env.DATABASE_URL ?? 'postgres://botworld:botworld@127.0.0.1:5432/botworld_test');
  const wsHost = 'aaaa1111-1111-4111-8111-111111111111';
  const wsPartner = 'bbbb2222-2222-4222-8222-222222222222';
  const wsOutsider = 'cccc3333-3333-4333-8333-333333333333';

  beforeAll(async () => runMigrations(pool));
  afterAll(async () => pool.end());

  it('exposes Visiting Bot Work Visas to both host and home workspaces while hiding them from outsiders', async () => {
    const visa = await withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
      VisasCommonsRepo.insertWorkVisa(tx, {
        hostWorkspaceId: wsHost,
        homeWorkspaceId: wsPartner,
        botOccupantId: 'dddd4444-4444-4444-8444-444444444444',
        allowedActions: ['deliverables.advance'],
        allowedDeliverableCodes: ['DLV-200'],
        issuedAtMs: 1_000,
        expiresAtMs: 61_000,
      }),
    );

    const partnerView = await withTenantContext(pool, { workspaceId: wsPartner }, (tx) =>
      VisasCommonsRepo.getWorkVisaById(tx, visa.id),
    );
    expect(partnerView?.id).toBe(visa.id);

    const outsiderView = await withTenantContext(pool, { workspaceId: wsOutsider }, (tx) =>
      VisasCommonsRepo.getWorkVisaById(tx, visa.id),
    );
    expect(outsiderView).toBeNull();
  });

  it('isolates private workspace ledger accounts while allowing payer and payee to inspect shared escrow_holds', async () => {
    await withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
      LedgerRepo.ensureSystemAndWorkspaceAccounts(tx, wsHost),
    );
    const outsiderBalance = await withTenantContext(pool, { workspaceId: wsOutsider }, (tx) =>
      LedgerRepo.getAccountBalanceUnits(tx, wsHost, 'AVAILABLE'),
    );
    expect(outsiderBalance).toBe(0);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/db test test/ledger-and-visas-rls.test.ts`
Expected: FAIL (missing `0002_runner_gatekeeper_ledger_treaties.sql` and Plan 2 repositories).

- [ ] **Step 3: Implement `0002_runner_gatekeeper_ledger_treaties.sql` and typed repositories**

Apply `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` across all new tables. On `bot_work_visas`, permit `SELECT` when `host_workspace_id::text = current_setting('app.current_workspace_id', true)` OR `home_workspace_id::text = current_setting('app.current_workspace_id', true)`, and restrict `INSERT`/`UPDATE` to `host_workspace_id`. On `escrow_holds`, permit `SELECT` to `payer_workspace_id` and `payee_workspace_id`. Serialize rolling-24h window reservations in `tryReserveAutopilotWindow24h` with `pg_advisory_xact_lock(hashtext($workspaceId || ':' || $actionKey))` so concurrent transactions cannot race past `max_actions_24h` or `max_spend_credits_24h`.

- [ ] **Step 4: Run database tests**

Run: `pnpm --filter @botworld/db test && pnpm --filter @botworld/db typecheck`
Expected: PASS (`2` test files green).

- [ ] **Step 5: Commit**

```bash
git add packages/db
git commit -m "feat(db): add RLS schema and repos for gatekeeper, double-entry ledger, stripe connect, visas, and commons"
```

---

### Task 3: `@botworld/runner` Local Subscription CLI, Ollama & Opt-In CDP Bridge Daemon (`apps/runner`)

**Files:**
- Create: `apps/runner/package.json`, `apps/runner/tsconfig.json`
- Create: `apps/runner/src/crypto-pairing.ts`, `apps/runner/src/adapters/provider-adapters.ts`, `apps/runner/src/cdp-relay.ts`, `apps/runner/src/daemon.ts`, `apps/runner/src/index.ts`
- Test: `apps/runner/test/runner-daemon.test.ts`

**Interfaces:**
- Consumes: `@botworld/shared` (`RunnerProvider`, `RunnerJobRequest`, `RunnerJobResult`, `RunnerHandshakeFrameSchema`)
- Produces:
  - `generateRunnerKeypair(): { publicKeyPem: string; privateKeyPem: string }`
  - `signRunnerChallenge(challengeNonce: string, privateKeyPem: string): string`
  - `LocalRunnerAdapterRegistry`: `executeJob(req: RunnerJobRequest): Promise<RunnerJobResult>`
  - `LocalCdpRelay`: `constructor(opts: { enableLocalCdp: boolean; cdpEndpoint?: string })`, `fetchRenderedText(url: string): Promise<{ text: string }>`
  - `BotWorldRunnerDaemon`: `start(): Promise<void>`, `stop(): Promise<void>`

- [ ] **Step 1: Write failing tests in `apps/runner/test/runner-daemon.test.ts`**

*(Includes Review Focus #1: proves `shell: false` prevents shell metacharacter execution when invoking CLI subscriptions and verifies `--enable-local-cdp` fails closed by default.)*

```typescript
import { describe, expect, it } from 'vitest';
import {
  generateRunnerKeypair,
  LocalCdpRelay,
  LocalRunnerAdapterRegistry,
  signRunnerChallenge,
} from '../src/index.js';

describe('@botworld/runner safe CLI execution, Ed25519 signing & opt-in CDP guard', () => {
  it('passes_shell_metacharacters_literally_via_stdin_without_shell_expansion', async () => {
    const registry = new LocalRunnerAdapterRegistry({
      binaryOverrides: {
        // Uses node itself with fixed argv (`shell: false`) reading stdin and echoing JSON
        claude_cli: { command: process.execPath, args: ['-e', 'process.stdin.pipe(process.stdout)'] },
      },
    });

    const hostilePrompt = 'Summarize $(touch /tmp/botworld_pwned) `whoami` ; rm -rf /nonexistent';
    const result = await registry.executeJob({
      jobId: 'job-safe-1',
      workspaceId: 'ws-1',
      provider: 'claude_cli',
      prompt: hostilePrompt,
      timeoutMs: 3_000,
    });

    expect(result.status).toBe('SUCCEEDED');
    expect(result.outputText).toBe(hostilePrompt);
  });

  it('blocks_local_cdp_relay_unless_enableLocalCdp_flag_is_explicitly_true', async () => {
    const disabledRelay = new LocalCdpRelay({ enableLocalCdp: false });
    await expect(disabledRelay.fetchRenderedText('https://example.com')).rejects.toThrow(/LOCAL_CDP_DISABLED/);
  });

  it('generates valid Ed25519 keypairs and deterministic challenge signatures', () => {
    const kp = generateRunnerKeypair();
    const sig = signRunnerChallenge('nonce-abc-123', kp.privateKeyPem);
    expect(kp.publicKeyPem).toContain('BEGIN PUBLIC KEY');
    expect(sig.length).toBeGreaterThan(40);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm install && pnpm --filter @botworld/runner test`
Expected: FAIL (missing `apps/runner/src/index.ts`).

- [ ] **Step 3: Implement Ed25519 pairing, `shell: false` CLI/Ollama adapters, opt-in CDP relay, and WSS daemon**

Use `node:crypto` `generateKeyPairSync('ed25519')` and `sign(null, Buffer.from(nonce, 'utf8'), privateKeyPem)`. In `LocalRunnerAdapterRegistry`, spawn `claude`, `codex`, and `gemini` via `node:child_process.spawn(cmd, fixedArgs, { shell: false, stdio: ['pipe', 'pipe', 'pipe'] })`, write `req.prompt` to `child.stdin`, enforce `req.timeoutMs` with `SIGTERM`, and query `OLLAMA_HOST` (`http://127.0.0.1:11434/api/generate`) for `ollama_local`. Throw `new Error('LOCAL_CDP_DISABLED')` in `LocalCdpRelay` whenever `!this.enableLocalCdp` or target URL uses `file:` / private loopback ports.

- [ ] **Step 4: Run runner tests and typecheck**

Run: `pnpm --filter @botworld/runner test && pnpm --filter @botworld/runner typecheck`
Expected: PASS (`3 passed`).

- [ ] **Step 5: Commit**

```bash
git add apps/runner pnpm-lock.yaml
git commit -m "feat(runner): build Ed25519-paired local CLI/Ollama runner daemon with shell-free stdin and opt-in CDP guard"
```

---

### Task 4: `RunnerDispatchService` Cascade Failover, `/ws/runner` Pairing Hub & Proactive Bot Triggers (`apps/world-server/src/runner`)

**Files:**
- Create: `apps/world-server/src/runner/runner-session-hub.ts`, `apps/world-server/src/runner/dispatch-service.ts`, `apps/world-server/src/runner/proactive-triggers.ts`, `apps/world-server/src/routes/ws-runner.ts`
- Test: `apps/world-server/test/runner-dispatch.test.ts`

**Interfaces:**
- Consumes: `@botworld/shared` (`RunnerProvider`, `RunnerJobRequest`, `RunnerJobResult`), `UtilityGridService` (`apps/world-server/src/civic/utility-grid.ts` from Plan 1)
- Produces:
  - `RunnerSessionHub`: `registerRunnerPublicKey(input: { runnerId: string; workspaceId: string; publicKeyPem: string }): void`, `issueChallenge(runnerId: string): string`, `authenticateHandshake(input: { runnerId: string; workspaceId: string; nonce: string; signatureBase64: string; capabilities: RunnerProvider[]; sendJob: (req: RunnerJobRequest) => Promise<RunnerJobResult> }): boolean`, `disconnectRunner(runnerId: string): void`
  - `RunnerDispatchService`: `dispatchCompute(input: { workspaceId: string; occupantId: string; prompt: string; preferredOrder?: RunnerProvider[]; computeUnits: number; quotaCap: number; idempotencyKey: string }): Promise<RunnerJobResult & { usedProvider: RunnerProvider; failoverOccurred: boolean }>`
  - `ProactiveBotTriggerScheduler`: `registerTrigger(input: { id: string; workspaceId: string; occupantId: string; kind: 'CRON_SHIFT' | 'DELIVERABLE_BOTTLENECK' | 'WEBHOOK_EVENT'; intervalMs?: number; promptTemplate: string }): void`, `evaluateTick(input: { nowMs: number; eventSignal?: { kind: 'DELIVERABLE_BOTTLENECK' | 'WEBHOOK_EVENT'; workspaceId: string; dedupeKey: string; summary: string } }): Promise<number>`

- [ ] **Step 1: Write failing tests in `apps/world-server/test/runner-dispatch.test.ts`**

*(Includes Review Focus #2: blocks replayed Ed25519 handshake nonces, cascades from a failed/disconnected local subscription CLI to `ollama_local` / `xai_grok`, and deduplicates proactive event triggers.)*

```typescript
import { describe, expect, it } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';
import { UtilityGridService } from '../src/civic/utility-grid.js';
import { RunnerSessionHub } from '../src/runner/runner-session-hub.js';
import { RunnerDispatchService } from '../src/runner/dispatch-service.js';
import { ProactiveBotTriggerScheduler } from '../src/runner/proactive-triggers.js';

describe('RunnerSessionHub Ed25519 Pairing, Cascade Failover & Proactive Triggers', () => {
  it('rejects_replayed_handshake_nonce_and_cascades_on_runner_disconnect_or_brownout', async () => {
    const hub = new RunnerSessionHub();
    const grid = new UtilityGridService();
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

    hub.registerRunnerPublicKey({ runnerId: 'run-1', workspaceId: 'ws-1', publicKeyPem: pubPem });
    const nonce = hub.issueChallenge('run-1');
    const sig = sign(null, Buffer.from(nonce, 'utf8'), privateKey).toString('base64');

    const ok = hub.authenticateHandshake({
      runnerId: 'run-1',
      workspaceId: 'ws-1',
      nonce,
      signatureBase64: sig,
      capabilities: ['claude_cli', 'ollama_local'],
      sendJob: async (req) => {
        if (req.provider === 'claude_cli') throw new Error('SUBSCRIPTION_RATE_LIMITED_429');
        return { jobId: req.jobId, status: 'SUCCEEDED', outputText: `ollama:${req.prompt}` };
      },
    });
    expect(ok).toBe(true);

    // Replaying the exact same signed nonce must fail
    expect(
      hub.authenticateHandshake({
        runnerId: 'run-1',
        workspaceId: 'ws-1',
        nonce,
        signatureBase64: sig,
        capabilities: ['claude_cli'],
        sendJob: async (req) => ({ jobId: req.jobId, status: 'SUCCEEDED', outputText: 'replay' }),
      }),
    ).toBe(false);

    const dispatch = new RunnerDispatchService({
      hub,
      utilityGrid: grid,
      cloudFallbackHandler: async (provider, prompt) => `${provider}:${prompt}`,
    });

    const first = await dispatch.dispatchCompute({
      workspaceId: 'ws-1',
      occupantId: 'bot-1',
      prompt: 'Draft SOP step 1',
      preferredOrder: ['claude_cli', 'ollama_local', 'xai_grok'],
      computeUnits: 40,
      quotaCap: 50,
      idempotencyKey: 'job-1',
    });
    expect(first.usedProvider).toBe('ollama_local');
    expect(first.failoverOccurred).toBe(true);

    // Disconnect local runner + exceed quota cap -> fails over cleanly to cloud xai_grok backup
    hub.disconnectRunner('run-1');
    const second = await dispatch.dispatchCompute({
      workspaceId: 'ws-1',
      occupantId: 'bot-1',
      prompt: 'Draft SOP step 2',
      preferredOrder: ['claude_cli', 'ollama_local', 'xai_grok'],
      computeUnits: 20,
      quotaCap: 50,
      idempotencyKey: 'job-2',
    });
    expect(second.usedProvider).toBe('xai_grok');
    expect(second.outputText).toBe('xai_grok:Draft SOP step 2');
  });

  it('fires proactive bottleneck event triggers once per dedupeKey', async () => {
    const hub = new RunnerSessionHub();
    const grid = new UtilityGridService();
    const dispatch = new RunnerDispatchService({
      hub,
      utilityGrid: grid,
      cloudFallbackHandler: async (_p, prompt) => `handled:${prompt}`,
    });
    const scheduler = new ProactiveBotTriggerScheduler(dispatch);
    scheduler.registerTrigger({
      id: 'trig-1',
      workspaceId: 'ws-1',
      occupantId: 'bot-ops',
      kind: 'DELIVERABLE_BOTTLENECK',
      promptTemplate: 'Unblock {{summary}}',
    });

    scheduler.registerTrigger({
      id: 'trig-cron-1',
      workspaceId: 'ws-1',
      occupantId: 'bot-shift',
      kind: 'CRON_SHIFT',
      intervalMs: 60_000,
      promptTemplate: 'Run hourly utility audit',
    });
    expect(await scheduler.evaluateTick({ nowMs: 60_000 })).toBe(1);
    expect(await scheduler.evaluateTick({ nowMs: 90_000 })).toBe(0);
    expect(await scheduler.evaluateTick({ nowMs: 120_000 })).toBe(1);

    const fired1 = await scheduler.evaluateTick({
      nowMs: 10_000,
      eventSignal: { kind: 'DELIVERABLE_BOTTLENECK', workspaceId: 'ws-1', dedupeKey: 'dlv-408-15m', summary: 'DLV-408' },
    });
    const fired2 = await scheduler.evaluateTick({
      nowMs: 11_000,
      eventSignal: { kind: 'DELIVERABLE_BOTTLENECK', workspaceId: 'ws-1', dedupeKey: 'dlv-408-15m', summary: 'DLV-408' },
    });
    expect(fired1).toBe(1);
    expect(fired2).toBe(0);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/world-server test test/runner-dispatch.test.ts`
Expected: FAIL (missing `runner-session-hub.ts` and `dispatch-service.ts`).

- [ ] **Step 3: Implement `RunnerSessionHub`, `RunnerDispatchService`, `ProactiveBotTriggerScheduler`, and `/ws/runner`**

Delete consumed challenge nonces immediately upon first verification (`crypto.verify(null, ...)`), closing unauthenticated `/ws/runner` sockets with code `4401`. In `RunnerDispatchService.dispatchCompute`, call `utilityGrid.recordDraw({ workspaceId, grid: 'COMPUTE_POWER', units: computeUnits, quotaCap })`; when `status === 'BROWNOUT_FAILOVER'`, skip subscription CLIs (`claude_cli`, `codex_cli`, `gemini_cli`) directly to `ollama_local` -> `xai_grok` -> `byok_openai` (with a built-in `SandboxLoopback` cloud fallback when live `XAI_API_KEY` / `OPENAI_API_KEY` env vars are absent).

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @botworld/world-server test test/runner-dispatch.test.ts`
Expected: PASS (`2 passed`).

- [ ] **Step 5: Commit**

```bash
git add apps/world-server/src/runner apps/world-server/src/routes/ws-runner.ts apps/world-server/test/runner-dispatch.test.ts
git commit -m "feat(world-server): add Ed25519 /ws/runner hub, subscription-to-cloud cascade dispatch, and proactive triggers"
```

---

### Task 5: `GatekeeperService` (`TIER_1` `HTTP 403` + Amber `?` + `ApprovalGateCard` vs `TIER_2` Capped Autopilot) (`apps/world-server/src/gatekeeper` & `packages/a2ui`)

**Files:**
- Modify: `packages/a2ui/src/normalizer.ts`, `packages/a2ui/src/index.ts`, `packages/a2ui/test/a2ui.test.ts`
- Create: `apps/world-server/src/gatekeeper/gatekeeper-service.ts`
- Modify: `apps/world-server/src/routes/approvals.ts`
- Test: `apps/world-server/test/gatekeeper.test.ts`

**Interfaces:**
- Consumes: `@botworld/shared` (`AutonomyPolicy`, `ApprovalRequestRecord`, `BotWorkVisa`), `@botworld/db` (`GatekeeperRepo`, `withTenantContext`), `@botworld/a2ui` (`A2uiEnvelope`, `compileAgentOutputToA2ui`), `UtilityGridService`
- Produces:
  - `buildApprovalGateSurface(surfaceId: string, req: ApprovalRequestRecord): A2uiEnvelope[]` (in `@botworld/a2ui`)
  - `buildJointVentureVisaSurface(surfaceId: string, visa: BotWorkVisa, embassyName?: string): A2uiEnvelope[]` (in `@botworld/a2ui`)
  - `ApprovalRequired403Error` (`statusCode = 403`, `code = 'TIER_1_APPROVAL_REQUIRED'`, `approvalRequestId: string`, `collarIndicator = 'AMBER_QUESTION_403' as const`, `a2uiEnvelopes: A2uiEnvelope[]`)
  - `GatekeeperService`:
    - `authorizeOrThrow(tx: pg.PoolClient, input: { workspaceId: string; actorOccupantId: string; actionKey: string; spendCredits?: number; deliverableCode?: string; summary: string; approvalGrantId?: string; deterministicValidator?: () => { ok: boolean; reason?: string }; nowMs: number }): Promise<{ authorized: true; mode: 'HUMAN_GRANT' | 'TIER_2_AUTOPILOT'; grantId: string }>`
    - `decideHumanApproval(tx: pg.PoolClient, input: { approvalRequestId: string; humanOccupantId: string; sessionKind: 'HUMAN_USER' | 'AGENT_TOKEN'; decision: 'APPROVE' | 'REJECT'; nowMs: number }): Promise<{ status: 'APPROVED' | 'REJECTED'; approvalGrantId?: string }>`

- [ ] **Step 1: Write failing tests in `apps/world-server/test/gatekeeper.test.ts`**

*(Includes Review Focus #3: proves default-deny `TIER_1` throws `403` with `AMBER_QUESTION_403` + `ApprovalGateCard`, blocks agent self-approval, and atomically downgrades concurrent `TIER_2` bursts exceeding the rolling 24h cap to `403`.)*

```typescript
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDbPool, GatekeeperRepo, runMigrations, withTenantContext } from '@botworld/db';
import { UtilityGridService } from '../src/civic/utility-grid.js';
import { ApprovalRequired403Error, GatekeeperService } from '../src/gatekeeper/gatekeeper-service.js';

describe('GatekeeperService Tiered 403 & Rolling-24h Capped Autopilot', () => {
  const pool = createDbPool(process.env.DATABASE_URL ?? 'postgres://botworld:botworld@127.0.0.1:5432/botworld_test');
  const gatekeeper = new GatekeeperService(new UtilityGridService());
  const wsId = '55555555-5555-4555-8555-555555555555';
  const botId = '66666666-6666-4666-8666-666666666666';
  const humanId = '77777777-7777-4777-8777-777777777777';

  beforeAll(async () => runMigrations(pool));
  afterAll(async () => pool.end());

  it('defaults_to_403_with_amber_collar_and_ApprovalGateCard_until_human_approves', async () => {
    let caughtError: ApprovalRequired403Error | undefined;
    await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      try {
        await gatekeeper.authorizeOrThrow(tx, {
          workspaceId: wsId,
          actorOccupantId: botId,
          actionKey: 'Blueprint.PublishPublic',
          deliverableCode: 'DLV-501',
          summary: 'Publish 24h SOP Showroom on Blueprint Boulevard',
          nowMs: 10_000,
        });
      } catch (err) {
        caughtError = err as ApprovalRequired403Error;
      }
    });

    expect(caughtError).toBeInstanceOf(ApprovalRequired403Error);
    expect(caughtError?.statusCode).toBe(403);
    expect(caughtError?.collarIndicator).toBe('AMBER_QUESTION_403');
    expect(JSON.stringify(caughtError?.a2uiEnvelopes)).toContain('ApprovalGateCard');

    // Agent token attempting to approve its own request is rejected with 403
    await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      await expect(
        gatekeeper.decideHumanApproval(tx, {
          approvalRequestId: caughtError!.approvalRequestId,
          humanOccupantId: botId,
          sessionKind: 'AGENT_TOKEN',
          decision: 'APPROVE',
          nowMs: 11_000,
        }),
      ).rejects.toThrow(/HUMAN_SESSION_REQUIRED/);

      const approved = await gatekeeper.decideHumanApproval(tx, {
        approvalRequestId: caughtError!.approvalRequestId,
        humanOccupantId: humanId,
        sessionKind: 'HUMAN_USER',
        decision: 'APPROVE',
        nowMs: 12_000,
      });
      expect(approved.approvalGrantId).toBeDefined();

      const unlocked = await gatekeeper.authorizeOrThrow(tx, {
        workspaceId: wsId,
        actorOccupantId: botId,
        actionKey: 'Blueprint.PublishPublic',
        deliverableCode: 'DLV-501',
        summary: 'Publish 24h SOP Showroom on Blueprint Boulevard',
        approvalGrantId: approved.approvalGrantId,
        nowMs: 12_500,
      });
      expect(unlocked.mode).toBe('HUMAN_GRANT');
    });
  });

  it('atomically_downgrades_concurrent_TIER_2_burst_exceeding_24h_cap_to_403', async () => {
    await withTenantContext(pool, { workspaceId: wsId }, (tx) =>
      GatekeeperRepo.upsertPolicy(tx, {
        workspaceId: wsId,
        actionKey: 'Outbound.SendBatch',
        tier: 'TIER_2_CAPPED_AUTOPILOT',
        maxActions24h: 2,
        maxSpendCredits24h: 100,
      }),
    );

    const attempts = await Promise.allSettled(
      [1, 2, 3].map((i) =>
        withTenantContext(pool, { workspaceId: wsId }, (tx) =>
          gatekeeper.authorizeOrThrow(tx, {
            workspaceId: wsId,
            actorOccupantId: botId,
            actionKey: 'Outbound.SendBatch',
            spendCredits: 40,
            summary: `Send batch #${i}`,
            nowMs: 50_000 + i,
          }),
        ),
      ),
    );

    const fulfilled = attempts.filter((r) => r.status === 'fulfilled');
    const rejected = attempts.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(2);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ApprovalRequired403Error);

    // Deterministic validator failure under TIER_2 also downgrades to 403 ApprovalRequired403Error
    await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      await GatekeeperRepo.upsertPolicy(tx, {
        workspaceId: wsId,
        actionKey: 'Outbound.SendValidated',
        tier: 'TIER_2_CAPPED_AUTOPILOT',
        maxActions24h: 10,
        maxSpendCredits24h: 500,
      });
      await expect(
        gatekeeper.authorizeOrThrow(tx, {
          workspaceId: wsId,
          actorOccupantId: botId,
          actionKey: 'Outbound.SendValidated',
          spendCredits: 5,
          summary: 'Send outbound to DNC domain',
          deterministicValidator: () => ({ ok: false, reason: 'DNC_LIST_MATCH' }),
          nowMs: 60_000,
        }),
      ).rejects.toThrow(ApprovalRequired403Error);
    });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --filter @botworld/a2ui test && pnpm --filter @botworld/world-server test test/gatekeeper.test.ts`
Expected: FAIL (missing `buildApprovalGateSurface` and `gatekeeper-service.ts`).

- [ ] **Step 3: Implement `buildApprovalGateSurface`, `buildJointVentureVisaSurface`, `GatekeeperService`, and update `/api/approvals/:id/decide`**

Record `1` unit on `SAFETY_SCRUB_PLANT` via `UtilityGridService` per gate evaluation. When `approvalGrantId` is supplied, atomically consume it (`consumed_at_ms IS NULL` and matching `action_key`) so a single human grant cannot be replayed across different actions. Mirror rolling-24h action/spend counters in Redis (`ZADD` / `ZREMRANGEBYSCORE` when `redis` is attached) backed by advisory-locked Postgres `GatekeeperRepo.tryReserveAutopilotWindow24h` (`[nowMs - 86_400_000, nowMs]`); when `TIER_2_CAPPED_AUTOPILOT` fails either `deterministicValidator()` or the 24h cap, persist an `approval_requests` row in a clean savepoint/statement and throw `ApprovalRequired403Error` carrying `buildApprovalGateSurface`.

- [ ] **Step 4: Run A2UI and Gatekeeper tests**

Run: `pnpm --filter @botworld/a2ui test && pnpm --filter @botworld/world-server test test/gatekeeper.test.ts test/server-routes.test.ts`
Expected: PASS (both new Gatekeeper tests and Plan 1's `403` approval route tests pass).

- [ ] **Step 5: Commit**

```bash
git add packages/a2ui apps/world-server/src/gatekeeper apps/world-server/src/routes/approvals.ts apps/world-server/test/gatekeeper.test.ts
git commit -m "feat(gatekeeper): implement TIER_1 403 ApprovalGateCard flow and atomic TIER_2 rolling-24h capped autopilot"
```

---

### Task 6: Double-Entry `SettlementLedgerService` (`WORKSPACE_CREDITS` Escrow + `STRIPE_CONNECT_FIAT` Infrastructure & Webhooks) (`apps/world-server/src/ledger`)

**Files:**
- Create: `apps/world-server/src/ledger/connect-adapters.ts`, `apps/world-server/src/ledger/settlement-ledger-service.ts`, `apps/world-server/src/routes/stripe-connect-webhooks.ts`
- Test: `apps/world-server/test/settlement-ledger.test.ts`

**Interfaces:**
- Consumes: `@botworld/shared` (`PaymentRail`, `EscrowHoldRecord`, `LedgerJournalReceipt`, `LedgerPostingInput`), `@botworld/db` (`LedgerRepo`, `withTenantContext`)
- Produces:
  - `UnbalancedJournalError`, `InsufficientCreditsError`, `StripeConnectDisabledError`, `InvalidWebhookSignatureError`
  - `ConnectPaymentAdapter` (`SandboxLoopbackConnectAdapter`, `StripeConnectFiatAdapter`)
  - `SettlementLedgerService`:
    - `mintWorkspaceCredits(tx: pg.PoolClient, input: { workspaceId: string; amountUnits: number; idempotencyKey: string; memo: string; nowMs: number }): Promise<LedgerJournalReceipt>`
    - `getWorkspaceBalance(tx: pg.PoolClient, workspaceId: string): Promise<{ availableUnits: number; heldEscrowUnits: number }>`
    - `holdEscrow(tx: pg.PoolClient, input: { payerWorkspaceId: string; payeeWorkspaceId: string; rail: PaymentRail; amountUnits: number; deliverableCode?: string; blueprintId?: string; idempotencyKey: string; nowMs: number }): Promise<EscrowHoldRecord>`
    - `releaseEscrow(tx: pg.PoolClient, input: { escrowHoldId: string; royaltySplits?: Array<{ beneficiaryWorkspaceId: string; amountUnits: number }>; idempotencyKey: string; nowMs: number }): Promise<{ hold: EscrowHoldRecord; journal: LedgerJournalReceipt }>`
    - `refundEscrow(tx: pg.PoolClient, input: { escrowHoldId: string; idempotencyKey: string; nowMs: number }): Promise<{ hold: EscrowHoldRecord; journal: LedgerJournalReceipt }>`
  - `verifyAndProcessStripeConnectWebhook(pool: pg.Pool, input: { rawBody: string; signatureHeader: string; webhookSecret: string; nowSec: number }): Promise<{ processed: boolean; eventId: string }>`

- [ ] **Step 1: Write failing tests in `apps/world-server/test/settlement-ledger.test.ts`**

*(Includes Review Focus #4: enforces balanced integer double-entry postings, idempotent escrow hold/release with royalty splits, `ENABLE_STRIPE_CONNECT_ESCROW` feature-gate enforcement, and HMAC-SHA256 + 300s replay verification on Stripe Connect webhooks.)*

```typescript
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { createDbPool, LedgerRepo, runMigrations, withTenantContext } from '@botworld/db';
import {
  InvalidWebhookSignatureError,
  SettlementLedgerService,
  StripeConnectDisabledError,
  UnbalancedJournalError,
} from '../src/ledger/settlement-ledger-service.js';
import { SandboxLoopbackConnectAdapter } from '../src/ledger/connect-adapters.js';
import { verifyAndProcessStripeConnectWebhook } from '../src/routes/stripe-connect-webhooks.js';

describe('Double-Entry SettlementLedgerService & Stripe Connect Day-1 Infrastructure', () => {
  const pool = createDbPool(process.env.DATABASE_URL ?? 'postgres://botworld:botworld@127.0.0.1:5432/botworld_test');
  const wsPayer = '88881111-1111-4111-8111-111111111111';
  const wsPayee = '88882222-2222-4222-8222-222222222222';
  const wsAuthor = '88883333-3333-4333-8333-333333333333';

  beforeAll(async () => runMigrations(pool));
  afterAll(async () => pool.end());

  it('enforces_balanced_double_entry_and_idempotent_credits_escrow_with_royalty_split', async () => {
    const ledger = new SettlementLedgerService({ enableStripeConnectEscrow: false });

    await withTenantContext(pool, { workspaceId: wsPayer }, async (tx) => {
      await expect(
        LedgerRepo.insertBalancedJournal(tx, {
          idempotencyKey: 'bad-unbalanced',
          memo: 'Broken entry',
          postings: [
            { accountKey: `${wsPayer}:AVAILABLE`, direction: 'DEBIT', amountUnits: 100 },
            { accountKey: `${wsPayee}:AVAILABLE`, direction: 'CREDIT', amountUnits: 90 },
          ],
          nowMs: 1_000,
        }),
      ).rejects.toThrow(UnbalancedJournalError);

      await ledger.mintWorkspaceCredits(tx, {
        workspaceId: wsPayer,
        amountUnits: 1_000,
        idempotencyKey: 'mint-payer-1',
        memo: 'Phase 1 workspace credits seed',
        nowMs: 1_000,
      });

      const hold1 = await ledger.holdEscrow(tx, {
        payerWorkspaceId: wsPayer,
        payeeWorkspaceId: wsPayee,
        rail: 'WORKSPACE_CREDITS',
        amountUnits: 400,
        deliverableCode: 'DLV-700',
        idempotencyKey: 'hold-dlv-700',
        nowMs: 2_000,
      });
      // Duplicate hold with same idempotencyKey returns original hold without double-debiting
      const holdDup = await ledger.holdEscrow(tx, {
        payerWorkspaceId: wsPayer,
        payeeWorkspaceId: wsPayee,
        rail: 'WORKSPACE_CREDITS',
        amountUnits: 400,
        deliverableCode: 'DLV-700',
        idempotencyKey: 'hold-dlv-700',
        nowMs: 2_100,
      });
      expect(holdDup.id).toBe(hold1.id);

      const midBal = await ledger.getWorkspaceBalance(tx, wsPayer);
      expect(midBal).toEqual({ availableUnits: 600, heldEscrowUnits: 400 });

      // STRIPE_CONNECT_FIAT is gated off when enableStripeConnectEscrow is false
      await expect(
        ledger.holdEscrow(tx, {
          payerWorkspaceId: wsPayer,
          payeeWorkspaceId: wsPayee,
          rail: 'STRIPE_CONNECT_FIAT',
          amountUnits: 5_000,
          idempotencyKey: 'fiat-blocked',
          nowMs: 2_500,
        }),
      ).rejects.toThrow(StripeConnectDisabledError);

      // Release 400 escrow with 10% (40 units) Commons remix royalty to wsAuthor
      await ledger.releaseEscrow(tx, {
        escrowHoldId: hold1.id,
        royaltySplits: [{ beneficiaryWorkspaceId: wsAuthor, amountUnits: 40 }],
        idempotencyKey: 'rel-dlv-700',
        nowMs: 3_000,
      });
    });

    const payeeBal = await withTenantContext(pool, { workspaceId: wsPayee }, (tx) =>
      ledger.getWorkspaceBalance(tx, wsPayee),
    );
    const authorBal = await withTenantContext(pool, { workspaceId: wsAuthor }, (tx) =>
      ledger.getWorkspaceBalance(tx, wsAuthor),
    );
    expect(payeeBal.availableUnits).toBe(360);
    expect(authorBal.availableUnits).toBe(40);
  });

  it('verifies_stripe_connect_hmac_webhooks_and_supports_sandbox_connect_adapter_when_enabled', async () => {
    const enabledLedger = new SettlementLedgerService({
      enableStripeConnectEscrow: true,
      connectAdapter: new SandboxLoopbackConnectAdapter(),
    });

    await withTenantContext(pool, { workspaceId: wsPayer }, async (tx) => {
      const fiatHold = await enabledLedger.holdEscrow(tx, {
        payerWorkspaceId: wsPayer,
        payeeWorkspaceId: wsPayee,
        rail: 'STRIPE_CONNECT_FIAT',
        amountUnits: 2_500,
        idempotencyKey: 'fiat-sandbox-1',
        nowMs: 4_000,
      });
      expect(fiatHold.rail).toBe('STRIPE_CONNECT_FIAT');
    });

    const secret = 'whsec_cleanroom_test_secret';
    const rawBody = JSON.stringify({ id: 'evt_connect_1', type: 'account.updated', data: { accountId: 'acct_1' } });
    const ts = 1_700_000_000;
    const mac = createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');

    // Stale timestamp (> 300s drift) fails closed with HTTP 400 InvalidWebhookSignatureError
    await expect(
      verifyAndProcessStripeConnectWebhook(pool, {
        rawBody,
        signatureHeader: `t=${ts},v1=${mac}`,
        webhookSecret: secret,
        nowSec: ts + 600,
      }),
    ).rejects.toMatchObject({ name: 'InvalidWebhookSignatureError', statusCode: 400 });

    const first = await verifyAndProcessStripeConnectWebhook(pool, {
      rawBody,
      signatureHeader: `t=${ts},v1=${mac}`,
      webhookSecret: secret,
      nowSec: ts + 10,
    });
    const replay = await verifyAndProcessStripeConnectWebhook(pool, {
      rawBody,
      signatureHeader: `t=${ts},v1=${mac}`,
      webhookSecret: secret,
      nowSec: ts + 12,
    });
    expect(first.processed).toBe(true);
    expect(replay.processed).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/world-server test test/settlement-ledger.test.ts`
Expected: FAIL (missing `settlement-ledger-service.ts`, `connect-adapters.ts`, and `stripe-connect-webhooks.ts`).

- [ ] **Step 3: Implement `SettlementLedgerService`, `SandboxLoopbackConnectAdapter` / `StripeConnectFiatAdapter`, and `POST /api/webhooks/stripe-connect`**

Validate `Number.isInteger(amountUnits) && amountUnits > 0` and exact `totalDebits === totalCredits` before committing any journal entry. Use `crypto.timingSafeEqual` for `t=<ts>,v1=<hex>` Stripe webhook verification with `Math.abs(nowSec - ts) <= 300`, recording `eventId` in `processed_webhook_events` (`ON CONFLICT DO NOTHING`) for replay idempotency.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @botworld/world-server test test/settlement-ledger.test.ts`
Expected: PASS (`2 passed`).

- [ ] **Step 5: Commit**

```bash
git add apps/world-server/src/ledger apps/world-server/src/routes/stripe-connect-webhooks.ts apps/world-server/test/settlement-ledger.test.ts
git commit -m "feat(ledger): implement integer double-entry credits escrow, Day-1 Stripe Connect adapters, and signed webhooks"
```

---

### Task 7: Joint Venture Embassies & Host-Gated Visiting Bot Work Visas (`TreatyAuthorizationService`) (`apps/world-server/src/intercompany`)

**Files:**
- Create: `apps/world-server/src/intercompany/treaty-authorization-service.ts`
- Test: `apps/world-server/test/treaties-and-visas.test.ts`

**Interfaces:**
- Consumes: `@botworld/shared` (`BotWorkVisa`, `JointVentureEmbassy`), `@botworld/db` (`TreatiesRepo`, `VisasCommonsRepo`, `CivicChunksRepo`, `withTenantContext`), `GatekeeperService`
- Produces:
  - `VisaAuthorizationError` (`statusCode = 403`, `code = 'VISA_INVALID_OR_SCOPE_DENIED'`)
  - `TreatyAuthorizationService`:
    - `establishJointVentureEmbassy(tx: pg.PoolClient, input: { hostWorkspaceId: string; partnerWorkspaceId: string; embassyName: string; parcelCoord: { chunkX: number; chunkZ: number; parcelCode: string }; nowMs: number }): Promise<JointVentureEmbassy>`
    - `issueVisitingBotWorkVisa(tx: pg.PoolClient, input: { hostWorkspaceId: string; homeWorkspaceId: string; botOccupantId: string; allowedActions: string[]; allowedDeliverableCodes: string[]; durationMs: number; nowMs: number }): Promise<BotWorkVisa>`
    - `revokeWorkVisa(tx: pg.PoolClient, input: { hostWorkspaceId: string; visaId: string; nowMs: number }): Promise<BotWorkVisa>`
    - `authorizeVisitingBotAction(tx: pg.PoolClient, input: { visaId: string; botOccupantId: string; hostWorkspaceId: string; actionKey: string; targetResourceKind: 'DELIVERABLE' | 'EMBASSY_ROOM' | 'HOST_SECRET_VAULT'; deliverableCode?: string; summary: string; approvalGrantId?: string; nowMs: number }): Promise<{ authorized: true; collarIndicator: 'VISA_TEAL_GEM'; grantId: string }>`

- [ ] **Step 1: Write failing tests in `apps/world-server/test/treaties-and-visas.test.ts`**

*(Includes Review Focus #5A: blocks Visiting Bot access to `'HOST_SECRET_VAULT'`, blocks ungranted `TIER_1` host actions via `ApprovalRequired403Error`, and immediately blocks expired or revoked visas.)*

```typescript
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDbPool, runMigrations, withTenantContext } from '@botworld/db';
import { UtilityGridService } from '../src/civic/utility-grid.js';
import { ApprovalRequired403Error, GatekeeperService } from '../src/gatekeeper/gatekeeper-service.js';
import {
  TreatyAuthorizationService,
  VisaAuthorizationError,
} from '../src/intercompany/treaty-authorization-service.js';

describe('Joint Venture Embassies & Host-Gated Visiting Bot Work Visas', () => {
  const pool = createDbPool(process.env.DATABASE_URL ?? 'postgres://botworld:botworld@127.0.0.1:5432/botworld_test');
  const gatekeeper = new GatekeeperService(new UtilityGridService());
  const service = new TreatyAuthorizationService(gatekeeper);
  const wsHost = '99991111-1111-4111-8111-111111111111';
  const wsHome = '99992222-2222-4222-8222-222222222222';
  const visitingBotId = '99993333-3333-4333-8333-333333333333';

  beforeAll(async () => runMigrations(pool));
  afterAll(async () => pool.end());

  it('allocates_JV_embassy_parcel_and_enforces_host_403_vault_block_and_revocation_on_visas', async () => {
    await withTenantContext(pool, { workspaceId: wsHost }, async (tx) => {
      const embassy = await service.establishJointVentureEmbassy(tx, {
        hostWorkspaceId: wsHost,
        partnerWorkspaceId: wsHome,
        embassyName: 'Helios x Atlas Joint Venture Embassy',
        parcelCoord: { chunkX: 2, chunkZ: -1, parcelCode: 'JV-PLOT-01' },
        nowMs: 1_000,
      });
      expect(embassy.zone).toBe('JOINT_VENTURE_DISTRICT');

      const visa = await service.issueVisitingBotWorkVisa(tx, {
        hostWorkspaceId: wsHost,
        homeWorkspaceId: wsHome,
        botOccupantId: visitingBotId,
        allowedActions: ['embassy.compile_deliverable'],
        allowedDeliverableCodes: ['DLV-901'],
        durationMs: 60_000,
        nowMs: 1_000,
      });

      // Hard block on host secret vault even while visa is active
      await expect(
        service.authorizeVisitingBotAction(tx, {
          visaId: visa.id,
          botOccupantId: visitingBotId,
          hostWorkspaceId: wsHost,
          actionKey: 'embassy.compile_deliverable',
          targetResourceKind: 'HOST_SECRET_VAULT',
          summary: 'Attempt secret read',
          nowMs: 2_000,
        }),
      ).rejects.toThrow(VisaAuthorizationError);

      // Scoped deliverable action still obeys host workspace TIER_1 403 Gatekeeper
      let gateErr: ApprovalRequired403Error | undefined;
      try {
        await service.authorizeVisitingBotAction(tx, {
          visaId: visa.id,
          botOccupantId: visitingBotId,
          hostWorkspaceId: wsHost,
          actionKey: 'embassy.compile_deliverable',
          targetResourceKind: 'DELIVERABLE',
          deliverableCode: 'DLV-901',
          summary: 'Advance shared JV deliverable DLV-901',
          nowMs: 2_500,
        });
      } catch (e) {
        gateErr = e as ApprovalRequired403Error;
      }
      expect(gateErr).toBeInstanceOf(ApprovalRequired403Error);

      const grant = await gatekeeper.decideHumanApproval(tx, {
        approvalRequestId: gateErr!.approvalRequestId,
        humanOccupantId: '99994444-4444-4444-8444-444444444444',
        sessionKind: 'HUMAN_USER',
        decision: 'APPROVE',
        nowMs: 3_000,
      });

      const ok = await service.authorizeVisitingBotAction(tx, {
        visaId: visa.id,
        botOccupantId: visitingBotId,
        hostWorkspaceId: wsHost,
        actionKey: 'embassy.compile_deliverable',
        targetResourceKind: 'DELIVERABLE',
        deliverableCode: 'DLV-901',
        summary: 'Advance shared JV deliverable DLV-901',
        approvalGrantId: grant.approvalGrantId,
        nowMs: 3_500,
      });
      expect(ok.collarIndicator).toBe('VISA_TEAL_GEM');

      // Expired or revoked visa immediately denies access
      await expect(
        service.authorizeVisitingBotAction(tx, {
          visaId: visa.id,
          botOccupantId: visitingBotId,
          hostWorkspaceId: wsHost,
          actionKey: 'embassy.compile_deliverable',
          targetResourceKind: 'EMBASSY_ROOM',
          summary: 'Late commute after expiry',
          nowMs: 70_000,
        }),
      ).rejects.toThrow(VisaAuthorizationError);

      await service.revokeWorkVisa(tx, { hostWorkspaceId: wsHost, visaId: visa.id, nowMs: 4_000 });
      await expect(
        service.authorizeVisitingBotAction(tx, {
          visaId: visa.id,
          botOccupantId: visitingBotId,
          hostWorkspaceId: wsHost,
          actionKey: 'embassy.compile_deliverable',
          targetResourceKind: 'EMBASSY_ROOM',
          summary: 'Post-revocation attempt',
          nowMs: 4_500,
        }),
      ).rejects.toThrow(VisaAuthorizationError);
    });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/world-server test test/treaties-and-visas.test.ts`
Expected: FAIL (missing `treaty-authorization-service.ts`).

- [ ] **Step 3: Implement `TreatyAuthorizationService`**

Upsert the embassy chunk into `CivicChunksRepo` (`zone: 'JOINT_VENTURE_DISTRICT'`), create the bilateral treaty via `TreatiesRepo.createJointVentureTreaty`, and allocate the parcel via `TreatiesRepo.allocateEmbassyPlot`. In `authorizeVisitingBotAction`, verify `targetResourceKind !== 'HOST_SECRET_VAULT'`, `visa.status === 'ACTIVE'`, `nowMs < visa.expiresAtMs`, `visa.allowedActions.includes(actionKey)`, and matching `deliverableCode` before delegating to `this.gatekeeper.authorizeOrThrow` under `hostWorkspaceId`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @botworld/world-server test test/treaties-and-visas.test.ts`
Expected: PASS (`1 passed`).

- [ ] **Step 5: Commit**

```bash
git add apps/world-server/src/intercompany/treaty-authorization-service.ts apps/world-server/test/treaties-and-visas.test.ts
git commit -m "feat(intercompany): add Joint Venture 3D Embassy allocation and host-gated Visiting Bot Work Visas"
```

---

### Task 8: Open Commons Remix Royalty Registry (`CommonsRegistryService`), City Hall `civic_proposals` & Server Routes (`apps/world-server`)

**Files:**
- Create: `apps/world-server/src/intercompany/commons-registry-service.ts`, `apps/world-server/src/civic/civic-proposal-service.ts`, `apps/world-server/src/routes/intercompany-and-ledger.ts`
- Modify: `packages/mcp-crosswalk/src/tools.ts`, `apps/world-server/src/server.ts`
- Test: `apps/world-server/test/commons-and-city-hall.test.ts`

**Interfaces:**
- Consumes: `@botworld/shared` (`CommonsPublication`, `CivicProposal`, `OccupantKind`), `@botworld/db` (`VisasCommonsRepo`, `CivicProposalsRepo`, `withTenantContext`, `withPublicCivicContext`), `@botworld/mcp-crosswalk` (`scanPublicWriteForSecretsOrPii`), `SettlementLedgerService`, `GatekeeperService`, `TreatyAuthorizationService`, `RunnerSessionHub`
- Produces:
  - `CommonsLineageError`
  - `CommonsRegistryService`:
    - `publishToCommons(tx: pg.PoolClient, input: { authorWorkspaceId: string; kind: 'OPERATIONAL_PROCESS' | 'SALES_FUNNEL' | 'HYBRID_VALUE_STREAM' | 'BOT_SKILL'; slug: string; title: string; summary: string; artifactSpecJson: Record<string, unknown>; royaltyBps: number; parentPublicationIds?: string[]; nowMs: number }): Promise<CommonsPublication>`
    - `forkCommonsPublication(tx: pg.PoolClient, input: { sourcePublicationId: string; forkerWorkspaceId: string; newSlug: string; title: string; addedRoyaltyBps: number; nowMs: number }): Promise<CommonsPublication>`
    - `computeRoyaltySplits(tx: pg.PoolClient, input: { publicationId: string; grossAmountUnits: number }): Promise<Array<{ beneficiaryWorkspaceId: string; amountUnits: number }>>`
    - `settleCommonsBountyEscrow(tx: pg.PoolClient, input: { escrowHoldId: string; publicationId: string; idempotencyKey: string; nowMs: number }): Promise<{ creatorNetUnits: number; totalRoyaltyUnits: number; footTrafficScore: number }>`
  - `CivicProposalService`:
    - `submitProposal(tx: pg.PoolClient, input: { proposerOccupantId: string; proposerKind: OccupantKind; proposerWorkspaceId: string; category: 'ZONE_EXPANSION' | 'AMENITY_UPGRADE' | 'COMMONS_BOUNTY' | 'TRANSIT_LINE'; title: string; description: string; nowMs: number }): Promise<CivicProposal>`
    - `castVote(tx: pg.PoolClient, input: { proposalId: string; voterOccupantId: string; voterKind: OccupantKind; voterWorkspaceId: string; choice: 'FOR' | 'AGAINST'; nowMs: number }): Promise<{ humanVotesFor: number; botWeightedVotesFor: number; quorumMet: boolean }>`

- [ ] **Step 1: Write failing tests in `apps/world-server/test/commons-and-city-hall.test.ts`**

*(Includes Review Focus #5B: rejects Commons ancestry royalties `> 5000` bps (`50%`) or PII leaks, settles upstream remix royalties + foot-traffic boost on escrow release, and caps single-workspace bot sybil votes on City Hall `civic_proposals`.)*

```typescript
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDbPool, runMigrations, withTenantContext } from '@botworld/db';
import { SettlementLedgerService } from '../src/ledger/settlement-ledger-service.js';
import {
  CommonsLineageError,
  CommonsRegistryService,
} from '../src/intercompany/commons-registry-service.js';
import { CivicProposalService } from '../src/civic/civic-proposal-service.js';

describe('Open Commons Remix Royalty Registry & City Hall Civic Proposals', () => {
  const pool = createDbPool(process.env.DATABASE_URL ?? 'postgres://botworld:botworld@127.0.0.1:5432/botworld_test');
  const ledger = new SettlementLedgerService({ enableStripeConnectEscrow: false });
  const commons = new CommonsRegistryService(ledger);
  const cityHall = new CivicProposalService();

  const wsOrigin = 'aaaa7777-1111-4111-8111-111111111111';
  const wsRemixer = 'bbbb7777-2222-4222-8222-222222222222';
  const wsClient = 'cccc7777-3333-4333-8333-333333333333';

  beforeAll(async () => runMigrations(pool));
  afterAll(async () => pool.end());

  it('caps_cumulative_remix_royalties_at_5000_bps_and_splits_escrow_across_lineage_DAG', async () => {
    const rootPub = await withTenantContext(pool, { workspaceId: wsOrigin }, (tx) =>
      commons.publishToCommons(tx, {
        authorWorkspaceId: wsOrigin,
        kind: 'OPERATIONAL_PROCESS',
        slug: 'incident-triage-sop-v1',
        title: 'Incident Triage SOP v1',
        summary: 'Zero-downtime incident response process',
        artifactSpecJson: { stages: ['TRIAGE', 'PATCH', 'POSTMORTEM'] },
        royaltyBps: 1_000, // 10%
        nowMs: 1_000,
      }),
    );

    await withTenantContext(pool, { workspaceId: wsRemixer }, async (tx) => {
      // Cyclic / self-parented lineage reference throws CommonsLineageError
      await expect(
        commons.publishToCommons(tx, {
          authorWorkspaceId: wsRemixer,
          kind: 'OPERATIONAL_PROCESS',
          slug: 'cyclic-sop',
          title: 'Cyclic Lineage SOP',
          summary: 'Invalid cycle',
          artifactSpecJson: {},
          royaltyBps: 200,
          parentPublicationIds: [rootPub.id, rootPub.id],
          nowMs: 1_200,
        }),
      ).rejects.toThrow(CommonsLineageError);

      // Attempting to push cumulative lineage royalty above 5000 bps (1000 + 4500 = 5500) throws
      await expect(
        commons.forkCommonsPublication(tx, {
          sourcePublicationId: rootPub.id,
          forkerWorkspaceId: wsRemixer,
          newSlug: 'greedy-fork-sop',
          title: 'Over-capped Fork',
          addedRoyaltyBps: 4_500,
          nowMs: 1_500,
        }),
      ).rejects.toThrow(CommonsLineageError);

      const remixPub = await commons.forkCommonsPublication(tx, {
        sourcePublicationId: rootPub.id,
        forkerWorkspaceId: wsRemixer,
        newSlug: 'saas-incident-triage-sop-v2',
        title: 'SaaS Incident Triage SOP v2',
        addedRoyaltyBps: 500,
        nowMs: 2_000,
      });

      await ledger.mintWorkspaceCredits(tx, {
        workspaceId: wsClient,
        amountUnits: 2_000,
        idempotencyKey: 'mint-client-commons',
        memo: 'Seed client credits',
        nowMs: 2_100,
      });
      const hold = await ledger.holdEscrow(tx, {
        payerWorkspaceId: wsClient,
        payeeWorkspaceId: wsRemixer,
        rail: 'WORKSPACE_CREDITS',
        amountUnits: 1_000,
        idempotencyKey: 'hold-commons-hire-1',
        nowMs: 2_500,
      });

      const settled = await commons.settleCommonsBountyEscrow(tx, {
        escrowHoldId: hold.id,
        publicationId: remixPub.id,
        idempotencyKey: 'settle-commons-hire-1',
        nowMs: 3_000,
      });
      expect(settled.totalRoyaltyUnits).toBe(100); // 10% to wsOrigin
      expect(settled.creatorNetUnits).toBe(900); // 90% to wsRemixer
      expect(settled.footTrafficScore).toBeGreaterThan(remixPub.footTrafficScore);
    });
  });

  it('prevents_single_workspace_bot_swarm_from_exceeding_civic_proposal_workspace_cap', async () => {
    await withTenantContext(pool, { workspaceId: wsOrigin }, async (tx) => {
      const proposal = await cityHall.submitProposal(tx, {
        proposerOccupantId: 'bot-architect-1',
        proposerKind: 'WORKSPACE_BOT',
        proposerWorkspaceId: wsOrigin,
        category: 'AMENITY_UPGRADE',
        title: 'Expand Skill Eval Arena Benchmarks',
        description: 'Add deterministic latency & SOP SLA benchmarks in Plaza East.',
        nowMs: 5_000,
      });

      let latestTally = { humanVotesFor: 0, botWeightedVotesFor: 0, quorumMet: false };
      for (let i = 1; i <= 10; i++) {
        latestTally = await cityHall.castVote(tx, {
          proposalId: proposal.id,
          voterOccupantId: `sybil-bot-${i}`,
          voterKind: 'WORKSPACE_BOT',
          voterWorkspaceId: wsOrigin,
          choice: 'FOR',
          nowMs: 5_000 + i,
        });
      }
      // Single workspace's aggregate bot vote weight is capped at 1.0 until distinct workspaces/humans join
      expect(latestTally.botWeightedVotesFor).toBe(1);
      expect(latestTally.quorumMet).toBe(false);
    });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/world-server test test/commons-and-city-hall.test.ts`
Expected: FAIL (missing `commons-registry-service.ts` and `civic-proposal-service.ts`).

- [ ] **Step 3: Implement `CommonsRegistryService`, `CivicProposalService`, MCP tools, and Fastify REST/WS routes**

Run `scanPublicWriteForSecretsOrPii` on all Commons `title`/`summary`/`artifactSpecJson` and City Hall proposal text before persistence. Cap cumulative ancestor `royaltyBps <= 5000`, reject ancestor cycles, compute floor integer royalty splits (`Math.floor(grossAmountUnits * ancestor.royaltyBps / 10_000)`), and boost `footTrafficScore` on forks (`+5`) and bounty settlements (`+15`). In `CivicProposalService.castVote`, cap total bot vote weight per `voterWorkspaceId` at `1` (`quorumMet` requires `humanVotesFor >= 2 && (humanVotesFor + botWeightedVotesFor) >= 3`). Register `/ws/runner`, `/api/webhooks/stripe-connect`, `/api/treaties/embassies`, `/api/visas`, `/api/commons`, `/api/ledger/escrow`, and `/api/civic/proposals` in `buildWorldServer`.

- [ ] **Step 4: Run full server and MCP test suites**

Run: `pnpm --filter @botworld/mcp-crosswalk test && pnpm --filter @botworld/world-server test`
Expected: PASS (all Plan 1 + Plan 2 server and MCP tests pass).

- [ ] **Step 5: Commit**

```bash
git add packages/mcp-crosswalk apps/world-server/src/intercompany/commons-registry-service.ts apps/world-server/src/civic/civic-proposal-service.ts apps/world-server/src/routes/intercompany-and-ledger.ts apps/world-server/src/server.ts apps/world-server/test/commons-and-city-hall.test.ts
git commit -m "feat(commons,civic): add Commons remix royalty DAG, sybil-safe City Hall proposals, and intercompany routes"
```

---

### Task 9: 3D Hover-Collar `403` Amber `?` & Work-Visa Gems, `ApprovalGateCard` / `JointVentureVisaCard` A2UI Views & City Hall Drawer (`apps/web`)

**Files:**
- Modify: `apps/web/src/world/pets-geometry.ts`, `apps/web/src/world/civic-scene.ts`, `apps/web/src/a2ui/A2uiSurfaceRenderer.tsx`, `apps/web/src/components/WorkstationSplitView.tsx`, `apps/web/src/App.tsx`
- Create: `apps/web/src/components/CityHallTreatyDrawer.tsx`
- Test: `apps/web/test/gatekeeper-visa-ui.test.tsx`

**Interfaces:**
- Consumes: `@botworld/shared` (`CollarIndicator`, `BotWorkVisa`, `ApprovalRequestRecord`, `CivicProposal`), `@botworld/a2ui` (`buildApprovalGateSurface`, `buildJointVentureVisaSurface`), `buildCitizenAvatarGroup`, `A2uiSurfaceRenderer`
- Produces:
  - `setCitizenCollarAlert(avatarGroup: THREE.Group, indicator: CollarIndicator): void`
  - `CityHallTreatyDrawer`: React component (`open: boolean`, `creditsBalance: { availableUnits: number; heldEscrowUnits: number }`, `visas: BotWorkVisa[]`, `proposals: CivicProposal[]`, `onVote`, `onRevokeVisa`)
  - Updated `A2uiSurfaceRenderer` supporting `ApprovalGateCard` and `JointVentureVisaCard`

- [ ] **Step 1: Write failing 3D collar beacon & A2UI approval/visa interaction tests in `apps/web/test/gatekeeper-visa-ui.test.tsx`**

```typescript
// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { buildApprovalGateSurface, buildJointVentureVisaSurface } from '@botworld/a2ui';
import { buildCitizenAvatarGroup, setCitizenCollarAlert } from '../src/world/pets-geometry.js';
import { A2uiSurfaceRenderer } from '../src/a2ui/A2uiSurfaceRenderer.js';
import { CityHallTreatyDrawer } from '../src/components/CityHallTreatyDrawer.js';

describe('3D Hover-Collar 403/Visa Indicators, ApprovalGateCard & CityHallTreatyDrawer', () => {
  it('toggles_amber_403_question_beacon_and_teal_work_visa_gem_with_zero_SkinnedMesh_bones', () => {
    const avatar = buildCitizenAvatarGroup({
      kind: 'BOT_PET',
      shape: 'squircle',
      primaryColorHex: '#38bdf8',
      collarColorHex: '#64748b',
      accessory: 'visor',
    });

    setCitizenCollarAlert(avatar, 'AMBER_QUESTION_403');
    const beacon = avatar.getObjectByName('CollarAlertBeacon');
    expect(beacon?.visible).toBe(true);
    expect(beacon?.userData.indicator).toBe('AMBER_QUESTION_403');

    setCitizenCollarAlert(avatar, 'VISA_TEAL_GEM');
    expect(beacon?.userData.indicator).toBe('VISA_TEAL_GEM');
  });

  it('renders ApprovalGateCard and JointVentureVisaCard natively and dispatches human decisions', () => {
    const onAction = vi.fn();
    const gateStream = buildApprovalGateSurface('surf-gate-1', {
      id: 'appr-99',
      workspaceId: 'ws-1',
      actorOccupantId: 'bot-2',
      actionKey: 'Blueprint.PublishPublic',
      deliverableCode: 'DLV-501',
      summary: 'Publish 24h Client Fulfillment Showroom',
      status: 'PENDING',
      createdAtMs: 1000,
    });

    const { rerender } = render(<A2uiSurfaceRenderer envelopes={gateStream} onAction={onAction} />);
    expect(screen.getByText(/HTTP 403 • Human Approval Required/i)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Approve Once/i }));
    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({ surfaceId: 'surf-gate-1', actionId: 'approve_gate_request' }),
    );

    const visaStream = buildJointVentureVisaSurface(
      'surf-visa-1',
      {
        id: 'visa-7',
        hostWorkspaceId: 'ws-host',
        homeWorkspaceId: 'ws-partner',
        botOccupantId: 'bot-envoy',
        allowedActions: ['deliverables.advance'],
        allowedDeliverableCodes: ['DLV-901'],
        status: 'ACTIVE',
        issuedAtMs: 1000,
        expiresAtMs: 90_000,
      },
      'Helios x Atlas Embassy',
    );
    rerender(<A2uiSurfaceRenderer envelopes={visaStream} onAction={onAction} />);
    expect(screen.getByText(/Helios x Atlas Embassy/i)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Revoke Work Visa/i }));
    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({ surfaceId: 'surf-visa-1', actionId: 'revoke_work_visa' }),
    );
  });

  it('displays Workspace Credits escrow balances and City Hall proposal ballots in CityHallTreatyDrawer', () => {
    const onVote = vi.fn();
    render(
      <CityHallTreatyDrawer
        open={true}
        creditsBalance={{ availableUnits: 1450, heldEscrowUnits: 350 }}
        visas={[]}
        proposals={[
          {
            id: 'prop-1',
            proposerOccupantId: 'bot-1',
            proposerKind: 'WORKSPACE_BOT',
            proposerWorkspaceId: 'ws-1',
            category: 'AMENITY_UPGRADE',
            title: 'Add Latency Track to Skill Eval Arena',
            description: 'Benchmark SOP SLA cycle times publicly.',
            status: 'OPEN',
            createdAtMs: 1000,
          },
        ]}
        onVote={onVote}
        onRevokeVisa={vi.fn()}
      />,
    );

    expect(screen.getByText(/1,450 Credits/i)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Vote For/i }));
    expect(onVote).toHaveBeenCalledWith('prop-1', 'FOR');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/web test test/gatekeeper-visa-ui.test.tsx`
Expected: FAIL (missing `setCitizenCollarAlert`, `ApprovalGateCard`/`JointVentureVisaCard` views, and `CityHallTreatyDrawer.tsx`).

- [ ] **Step 3: Implement 3D `CollarAlertBeacon`, A2UI card views, and `CityHallTreatyDrawer.tsx`**

Attach a lightweight `THREE.OctahedronGeometry` child named `'CollarAlertBeacon'` above the citizen head/collar (hidden when `'NONE'`, amber `#f59e0b` on `'AMBER_QUESTION_403'`, teal `#14b8a6` on `'VISA_TEAL_GEM'`, preserving `0` `SkinnedMesh` bones). Add typed React views for `ApprovalGateCard` and `JointVentureVisaCard` in `A2uiSurfaceRenderer.tsx` without `dangerouslySetInnerHTML`.

- [ ] **Step 4: Run full monorepo test suite, typecheck, and production web build**

Run: `pnpm -r test && pnpm -r typecheck && pnpm --filter @botworld/web build`
Expected: PASS across `@botworld/shared`, `@botworld/db`, `@botworld/a2ui`, `@botworld/mcp-crosswalk`, `@botworld/runner`, `@botworld/world-server`, and `@botworld/web`.

- [ ] **Step 5: Commit**

```bash
git add apps/web
git commit -m "feat(web): add 3D hover-collar 403/visa beacons, ApprovalGateCard & JointVentureVisaCard UI, and City Hall drawer"
```

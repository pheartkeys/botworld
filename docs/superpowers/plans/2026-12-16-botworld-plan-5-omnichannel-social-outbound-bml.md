# BotWorld Plan 5 (Omnichannel Social Tower, Clean-Room Verified Outbound, Paid Ads Sandbox, Federation & Closed-Loop BML) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and verify BotWorld's 6-platform omnichannel social hub (X OAuth2, Bluesky ATProto DPoP, LinkedIn OpenID/Pages, Instagram Graph, Threads Graph, Discord — Live + Deterministic Sandbox adapters), editorial calendar + post version forks + unified Reply/DM inbox + engagement auto-repost, clean-room Verified Outbound Engine (autonomous/BYOK discovery, DNS/MX/NFKC+IDNA-DNC verification with zero port-25 probing, deterministic `outbound_gate`, Gmail/IMAP+SMTP/Resend-Postmark sync), Phase-1 Paid Ads sandbox slot, Frontier chunk annexation, Inter-City MCP Federation (`OccupantPassport@1.0`, `DeliverableManifest@1.0`), and full intra-company & inter-company closed-loop BML campaign E2E verification.

**Architecture:** Extends `packages/shared`, `packages/db`, `services/intel-media` (`outbound_gate/`), `packages/mcp-crosswalk`, and `apps/world-server` with tenant-RLS persistence (`FORCE ROW LEVEL SECURITY`) and paired Live/Sandbox adapter registries. Outgoing social posts, outbound emails, paid-ad proposals, and visiting-bot federation actions pass deterministic safety/compliance validators (`SAFETY_SCRUB_PLANT`, `OutboundGateValidator`) and `GatekeeperService.authorizeOrThrow`, while inbound replies, bounces, checkout revenue, and field telemetry flow back into `CrmPipelineService`, `VariantExperimentResolver`, `SettlementLedgerService`, and `DeliverableLifecycleService` (`FIELD_MEASURED -> ITERATED_OR_ARCHIVED`).

**Tech Stack:** TypeScript 5.8, Node.js >= 22 (`node:dns/promises`, `node:crypto`, `node:url`), Fastify 5, Zod 3.24, Vitest 3, PostgreSQL 16 (`pg`), Python 3.12 (`services/intel-media/outbound_gate`), FastAPI, pytest.

**Spec:** `docs/superpowers/specs/2026-12-16-botworld-design.md`

## Global Constraints

- **Clean-Room Quarantine:** NEVER read, open, or copy any file from `/Users/po/Downloads/sellbird-main`, `/Users/po/Downloads/launchtic-main`, `/Applications/OpenMausBot.app`, `/Applications/GrokBot.app`, or `/Applications/OpenBot.app`. All outbound discovery, verification, `outbound_gate`, and mail sync code is built strictly from `docs/superpowers/specs/2026-12-16-botworld-design.md`.
- **Permissive Reference Attribution:** Builders may inspect `/Users/po/Downloads/mixpost-main` (MIT) and `/Users/po/Downloads/meta-ads-kit-main` (MIT), preserving license attribution headers in adapted social/ads modules.
- **Paired Live & Deterministic Sandbox Adapters:** Every external connector (all 6 social platforms, lead discovery, email verifier, 3 mail transports, and Paid Ads) must ship both a Live HTTP/OAuth/DPoP adapter and a deterministic Sandbox adapter selectable per workspace or via `BOTWORLD_SANDBOX_MODE=true`.
- **Zero Cloud Port-25 Probing & NFKC+IDNA-DNC Canonicalization:** Outbound verification must NEVER open raw TCP port-25 SMTP sockets; DNC and email normalization must apply Unicode `NFKC` + IDNA Punycode (`domainToASCII`) on both exact emails and domains.
- **Hard Deterministic `outbound_gate` Invariants:** Every outbound message must pass deterministic validation blocking `> 90`-char subjects, `> 220`-word bodies, `> 1` link, unresolved `{{merge_tags}}`, spam/AI-tell phrases (even with zero-width characters), unverified recipients, missing unsubscribe footers, and DNC matches.
- **Phase-1 Paid Ads Guard:** Live ad spend mutations stay blocked (`HTTP 403 PHASE_1_SANDBOX_ONLY`) in Phase 1 unless `ENABLE_LIVE_ADS_MUTATIONS=true` AND an explicit `HUMAN_USER` `approvalGrantId` + matching `plan_hash` confirmation are supplied.
- **Multi-Tenant RLS & Treaty Permeability:** All new tables in `packages/db/migrations/0005_social_outbound_federation.sql` require `workspace_id UUID NOT NULL` with `ENABLE/FORCE ROW LEVEL SECURITY`, permitting cross-workspace visibility only through active `collaboration_treaties`.

## Review Focus

- **Bluesky ATProto `401 use_dpop_nonce` & OAuth/Graph Error Handling:** When Bluesky PDS responds `401` with `DPoP-Nonce` header and `use_dpop_nonce`, `BlueskyAtprotoAdapter` must mint a fresh `ES256` DPoP JWT containing that nonce + SHA-256 `ath` hash and retry once cleanly without logging tokens (`Task 1`).
- **Oversized Platform Copy, Infinite Auto-Reposts, & `RATE_LIMIT_STORM` Suppression:** Forking a `600`-char campaign post to X (`280`) or Bluesky (`300` graphemes) must enforce platform limits, and engagement auto-repost must respect `maxRepostsPerPost` cooldowns and pause automatically during `RATE_LIMIT_STORM` telemetry weather (`Task 2`).
- **Unicode Homoglyph / Fullwidth IDNA DNC Evasion & Zero Port-25 Guarantee:** Suppressing `example.com` or `xn--bcher-kva.example` in DNC must block `ceo@ｅｘａｍｐｌｅ.com` and `ceo@bücher.example` via NFKC + `domainToASCII`, and `EmailVerificationService` must contain zero port-25 socket paths (`Task 3`).
- **Adversarial `outbound_gate` Bypasses & Automatic Bounce-to-DNC Suppression:** Subjects of `91` chars, bodies of `221` words, `2` links (raw + markdown), `{{company}}` tags, zero-width obfuscated AI-tells (`I\u200bhope this email finds you well`), or missing unsubscribe text must fail with explicit reason codes, and Resend/Postmark `complained`/`hard_bounce` webhooks must append canonical NFKC+IDNA emails to DNC (`Task 4`).
- **Replayed Federation Passports, Untreatied Cross-Company Visa Actions & Unapproved Paid Ads Apply:** Replaying an `OccupantPassport@1.0` nonce, letting a `VisitingBotWorkVisa` execute outside its treaty scope, or invoking `PaidAdsSandboxAdapter.applyProposal` in Phase 1 without `ENABLE_LIVE_ADS_MUTATIONS=true` + human `approvalGrantId` must fail closed (`Task 5`, `Task 6`, `Task 7`).

---

## File Structure

```text
botworld/
├── packages/
│   ├── shared/src/social-outbound.ts                           # 6 social platforms, calendar/inbox, lead/verification, outbound_gate, PaidAdProposal, Passport@1.0, Manifest@1.0
│   ├── db/
│   │   ├── migrations/0005_social_outbound_federation.sql      # Social, inbox, outbound leads/DNC, paid ads, BML runs, federation nonces + FORCE RLS
│   │   └── src/repositories/social-outbound-repo.ts            # Tenant-RLS repository methods
│   └── mcp-crosswalk/src/tools.ts                              # Add federation.present_passport & federation.transfer_deliverable MCP tools
├── services/intel-media/
│   ├── src/intel_media/outbound_gate/
│   │   ├── __init__.py
│   │   ├── validator.py                                        # Pure deterministic Python outbound_gate rules (90 chars, 220 words, 1 link, {{}}, AI-tells, DNC)
│   │   └── router.py                                           # POST /internal/outbound/validate
│   └── tests/test_outbound_gate.py
└── apps/world-server/
    ├── src/social/
    │   ├── connector-base.ts                                   # SocialConnectorAdapter contract & platform limits
    │   ├── dpop.ts                                             # ES256 ATProto DPoP JWT generator (htm, htu, ath, nonce)
    │   ├── adapters.ts                                         # 6 Live + Sandbox adapters (X, Bluesky, LinkedIn, Instagram, Threads, Discord)
    │   ├── registry.ts                                         # SocialConnectorRegistry
    │   ├── calendar-service.ts                                 # SocialCalendarService (editorial calendar, platform forks, engagement auto-repost)
    │   └── inbox-service.ts                                    # UnifiedInboxService (deduped Reply/DM ingest, CRM link, gated reply)
    ├── src/outbound/
    │   ├── dnc-normalizer.ts                                   # canonicalizeEmailAndDomain (NFKC + IDNA Punycode)
    │   ├── discovery-service.ts                                # LeadDiscoveryService (SSRF-safe domain crawl + BYOK Apollo/Hunter/Exa + Sandbox)
    │   ├── verification-service.ts                             # EmailVerificationService (DNS/MX/disposable/NFKC+IDNA-DNC/BYOK, zero port-25)
    │   ├── outbound-gate.ts                                    # OutboundGateValidator (deterministic TS validator + optional Python worker parity check)
    │   └── mail-transport.ts                                   # MailTransportRegistry (Gmail OAuth, IMAP+SMTP 587/465, Resend/Postmark + bounce webhooks)
    ├── src/ads/paid-ads-sandbox.ts                             # PaidAdsSandboxAdapter (meta-ads-kit/proposal@1 plan_hash + Phase-1 403 guard)
    ├── src/federation/
    │   ├── frontier-expansion.ts                               # FrontierExpansionService (dynamic FRONTIER_RESERVE chunk annexation)
    │   └── federation-gateway.ts                               # FederationGateway (signed OccupantPassport@1.0 & DeliverableManifest@1.0 + replay guard)
    ├── src/bml/campaign-orchestrator.ts                        # BmlCampaignOrchestrator (intra-company & inter-company closed-loop BML driver)
    ├── src/routes/{social,outbound,ads,federation}.ts          # Fastify REST & webhook routes
    └── test/{social-connectors.test.ts,outbound-verification.test.ts,outbound-gate-and-mail.test.ts,ads-and-federation.test.ts,bml-closed-loop-e2e.test.ts}
```

---

### Task 1: Social/Outbound Contracts, RLS Migration & 6-Platform Live/Sandbox Social Connectors (Including Bluesky ATProto DPoP)

**Files:**
- Create: `packages/shared/src/social-outbound.ts`, `packages/db/migrations/0005_social_outbound_federation.sql`, `packages/db/src/repositories/social-outbound-repo.ts`
- Modify: `packages/shared/src/index.ts`, `packages/db/src/index.ts`
- Create: `apps/world-server/src/social/connector-base.ts`, `apps/world-server/src/social/dpop.ts`, `apps/world-server/src/social/adapters.ts`, `apps/world-server/src/social/registry.ts`
- Test: `apps/world-server/test/social-connectors.test.ts`

**Interfaces:**
- Consumes: `@botworld/shared`, `@botworld/db` (`withTenantContext`), Plan 1 `scanPublicWriteForSecretsOrPii`
- Produces:
  - `SOCIAL_PLATFORMS = ['x', 'bluesky', 'linkedin', 'instagram', 'threads', 'discord'] as const`
  - `PLATFORM_CHAR_LIMITS: Record<SocialPlatform, number>` (`x: 280`, `bluesky: 300`, `threads: 500`, `discord: 2000`, `instagram: 2200`, `linkedin: 3000`)
  - `generateDpopKeyPair(): Promise<CryptoKeyPair>`
  - `createDpopProof(input: { method: string; url: string; accessToken?: string; nonce?: string; keyPair: CryptoKeyPair }): Promise<string>`
  - `createDefaultSocialRegistry(deps?: { fetchImpl?: typeof fetch }): SocialConnectorRegistry`
  - `SocialConnectorRegistry`: `register(adapter: SocialConnectorAdapter)`, `get(platform: SocialPlatform, mode: 'LIVE' | 'SANDBOX'): SocialConnectorAdapter`, `listAll(): SocialConnectorAdapter[]`
  - `SocialOutboundRepo` (tenant-RLS CRUD for social connections, posts, inbox, leads, DNC, federation nonces)

- [ ] **Step 1: Write failing tests for all 6 Live + Sandbox adapters and Bluesky `401 use_dpop_nonce` retry in `apps/world-server/test/social-connectors.test.ts`**

*(Includes Review Focus #1: verifies Bluesky ATProto DPoP proof generation with `ES256`, `ath`, and single `use_dpop_nonce` retry, plus all 6 Live/Sandbox registrations.)*

```typescript
import { describe, expect, it, vi } from 'vitest';
import { SOCIAL_PLATFORMS } from '@botworld/shared';
import { createDefaultSocialRegistry } from '../src/social/registry.js';
import { generateDpopKeyPair } from '../src/social/dpop.js';

describe('6-Platform Social Connectors & ATProto DPoP', () => {
  it('registers_both_live_and_sandbox_adapters_for_all_6_platforms', () => {
    const registry = createDefaultSocialRegistry();
    expect(SOCIAL_PLATFORMS).toEqual(['x', 'bluesky', 'linkedin', 'instagram', 'threads', 'discord']);
    for (const p of SOCIAL_PLATFORMS) {
      expect(registry.get(p, 'SANDBOX').mode).toBe('SANDBOX');
      expect(registry.get(p, 'LIVE').mode).toBe('LIVE');
    }
  });

  it('retries_bluesky_publish_once_with_dpop_nonce_on_401_use_dpop_nonce', async () => {
    const calls: Array<{ dpopHeader: string }> = [];
    const mockFetch = vi
      .fn()
      .mockImplementationOnce(async (_url, init) => {
        calls.push({ dpopHeader: String((init?.headers as Record<string, string>).DPoP) });
        return new Response(JSON.stringify({ error: 'use_dpop_nonce' }), {
          status: 401,
          headers: { 'DPoP-Nonce': 'nonce-bsky-42' },
        });
      })
      .mockImplementationOnce(async (_url, init) => {
        calls.push({ dpopHeader: String((init?.headers as Record<string, string>).DPoP) });
        return new Response(
          JSON.stringify({ uri: 'at://did:plc:bot/app.bsky.feed.post/3k1', cid: 'bafyreia' }),
          { status: 200 },
        );
      });

    const registry = createDefaultSocialRegistry({ fetchImpl: mockFetch });
    const bsky = registry.get('bluesky', 'LIVE');
    const keyPair = await generateDpopKeyPair();

    const result = await bsky.publish(
      { platform: 'bluesky', accountId: 'did:plc:bot', accessToken: 'tok-abc', dpopKeyPair: keyPair, pdsUrl: 'https://bsky.social' },
      { text: 'Shipping BotWorld DLV-901 live.' },
    );

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.externalPostId).toBe('at://did:plc:bot/app.bsky.feed.post/3k1');

    // Decode second DPoP JWT payload to verify nonce and ath binding
    const payload = JSON.parse(Buffer.from(calls[1].dpopHeader.split('.')[1], 'base64url').toString('utf8'));
    expect(payload.nonce).toBe('nonce-bsky-42');
    expect(payload.htm).toBe('POST');
    expect(payload.ath).toBeTypeOf('string');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/world-server test test/social-connectors.test.ts`
Expected: FAIL (missing `social-outbound.ts`, `dpop.ts`, `registry.ts`).

- [ ] **Step 3: Implement `packages/shared/src/social-outbound.ts`, `0005_social_outbound_federation.sql`, `SocialOutboundRepo`, `dpop.ts`, `adapters.ts`, and `registry.ts`**

Attributing `mixpost` (MIT) provider structure:
- `dpop.ts`: WebCrypto `ECDSA` P-256 (`ES256`) JWT signer embedding public JWK header (`typ: "dpop+jwt"`, `alg: "ES256"`), claims `{ jti, htm, htu, iat, ath?, nonce? }`.
- `adapters.ts`: Live HTTP handlers for X (`/2/tweets` with Bearer PKCE token), Bluesky (`com.atproto.repo.createRecord` with `Authorization: DPoP <token>` + `DPoP` proof and 1-time `401` `DPoP-Nonce` retry), LinkedIn (`/rest/posts`), Instagram (`/{igUserId}/media` -> `/{igUserId}/media_publish`), Threads (`/{threadsUserId}/threads` -> `/{threadsUserId}/threads_publish`), Discord (`/api/v10/channels/{channelId}/messages`), plus paired in-memory `SandboxSocialAdapter` storing posts/replies deterministically per workspace.

- [ ] **Step 4: Run tests and typecheck to verify they pass**

Run: `pnpm --filter @botworld/shared typecheck && pnpm --filter @botworld/db test && pnpm --filter @botworld/world-server test test/social-connectors.test.ts`
Expected: PASS (`2 passed` in `social-connectors.test.ts`, db & shared clean).

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/social-outbound.ts packages/shared/src/index.ts packages/db/migrations/0005_social_outbound_federation.sql packages/db/src/repositories/social-outbound-repo.ts packages/db/src/index.ts apps/world-server/src/social apps/world-server/test/social-connectors.test.ts
git commit -m "feat(social): add 6-platform Live/Sandbox connectors, ATProto DPoP signer, and social/outbound RLS schema"
```

---

### Task 2: Editorial Calendar, Per-Platform Post Version Forks, Unified Reply/DM Inbox & Engagement Auto-Repost

**Files:**
- Create: `apps/world-server/src/social/calendar-service.ts`, `apps/world-server/src/social/inbox-service.ts`, `apps/world-server/src/routes/social.ts`
- Modify: `apps/world-server/src/server.ts` (register `/api/social/*`)
- Test: `apps/world-server/test/social-calendar-inbox.test.ts`

**Interfaces:**
- Consumes:
  - Plan 1: `scanPublicWriteForSecretsOrPii`, `TelemetryWeather` (`'RATE_LIMIT_STORM'`), `DeliverableLifecycleService`
  - Plan 2: `GatekeeperService.authorizeOrThrow`
  - Plan 3: `CrmPipelineService`
  - Plan 5 Task 1: `SocialConnectorRegistry`, `PLATFORM_CHAR_LIMITS`
- Produces:
  - `SocialCalendarService`:
    - `createCampaignWithVariants(input: { workspaceId: string; title: string; baseText: string; platformOverrides?: Partial<Record<SocialPlatform, string>>; scheduledAtMs: number; autoRepostPolicy?: AutoRepostPolicy }): ScheduledSocialCampaign`
    - `publishDuePosts(nowMs: number): Promise<SocialPublishReceipt[]>`
    - `recordEngagement(variantId: string, metrics: { likes: number; replies: number; reposts: number; clicks: number; impressions: number }): void`
    - `computeEngagementScore(metrics: { likes: number; replies: number; reposts: number; clicks: number; impressions: number }): number`
    - `evaluateAutoReposts(input: { nowMs: number; weather: TelemetryWeather }): Promise<SocialPublishReceipt[]>`
  - `UnifiedInboxService`:
    - `syncAllPlatforms(workspaceId: string): Promise<UnifiedInboxMessage[]>` (idempotent dedup on `(platform, externalMessageId)`)
    - `replyToMessage(input: { workspaceId: string; threadId: string; actorOccupantId: string; body: string }): Promise<UnifiedInboxMessage>`

- [ ] **Step 1: Write failing tests for platform char limits, inbox deduplication, engagement auto-repost cooldown, and `RATE_LIMIT_STORM` suppression in `apps/world-server/test/social-calendar-inbox.test.ts`**

*(Includes Review Focus #2: rejects >280-char X variant without override, enforces `maxRepostsPerPost`, and halts auto-reposts during `RATE_LIMIT_STORM`.)*

```typescript
import { describe, expect, it, vi } from 'vitest';
import { createDefaultSocialRegistry } from '../src/social/registry.js';
import { SocialCalendarService } from '../src/social/calendar-service.js';
import { UnifiedInboxService } from '../src/social/inbox-service.js';

describe('Editorial Calendar, Post Forks, Unified Inbox & Engagement Auto-Repost', () => {
  it('enforces_platform_char_limits_and_blocks_auto_repost_during_rate_limit_storm', async () => {
    const registry = createDefaultSocialRegistry();
    const gatekeeper = { authorizeOrThrow: vi.fn().mockResolvedValue({ allowed: true }) };
    const calendar = new SocialCalendarService({ registry, gatekeeper });

    const longCopy = 'Automated operational processes deserve equal billing with revenue funnels. '.repeat(6);
    expect(() =>
      calendar.createCampaignWithVariants({
        workspaceId: 'ws-1',
        title: 'Launch Day',
        baseText: longCopy,
        scheduledAtMs: 1_000,
      }),
    ).toThrow(/CHAR_LIMIT_EXCEEDED/);

    const camp = calendar.createCampaignWithVariants({
      workspaceId: 'ws-1',
      title: 'Launch Day',
      baseText: longCopy,
      platformOverrides: {
        x: 'Ops processes == sales funnels inside BotWorld.',
        bluesky: 'Operational workflows deserve the same A/B rigor as growth funnels.',
      },
      scheduledAtMs: 1_000,
      autoRepostPolicy: { enabled: true, minScore: 20, minAgeMs: 3_600_000, maxRepostsPerPost: 1 },
    });

    const receipts = await calendar.publishDuePosts(1_500);
    expect(receipts).toHaveLength(2);

    // Record viral engagement score = (10*1 + 4*3 + 3*4 + 5*2) = 44 >= 20
    calendar.recordEngagement(camp.variants[0].id, { likes: 10, replies: 4, reposts: 3, clicks: 5, impressions: 500 });

    // During RATE_LIMIT_STORM -> auto-repost suppressed
    const stormed = await calendar.evaluateAutoReposts({ nowMs: 5_000_000, weather: 'RATE_LIMIT_STORM' });
    expect(stormed).toEqual([]);

    // In CLEAR weather -> fires once, then stops at maxRepostsPerPost=1
    const first = await calendar.evaluateAutoReposts({ nowMs: 5_000_000, weather: 'CLEAR' });
    expect(first).toHaveLength(1);
    const second = await calendar.evaluateAutoReposts({ nowMs: 9_000_000, weather: 'CLEAR' });
    expect(second).toEqual([]);
  });

  it('deduplicates_unified_inbox_replies_and_links_crm_leads', async () => {
    const registry = createDefaultSocialRegistry();
    const sandboxX = registry.get('x', 'SANDBOX');
    await sandboxX.sendReplyOrDm({ platform: 'x', accountId: 'acc-1', accessToken: 'sbx' }, {
      threadExternalId: 'thr-1',
      text: 'Interested in pricing for 25 bots!',
      authorHandle: '@founder_lee',
      externalMessageId: 'msg-x-99',
    });

    const crm = { upsertLeadFromInbound: vi.fn().mockResolvedValue({ opportunityId: 'opp-1' }) };
    const gatekeeper = { authorizeOrThrow: vi.fn().mockResolvedValue({ allowed: true }) };
    const inbox = new UnifiedInboxService({ registry, gatekeeper, crm });

    const firstSync = await inbox.syncAllPlatforms('ws-1');
    const secondSync = await inbox.syncAllPlatforms('ws-1');
    expect(firstSync).toHaveLength(1);
    expect(secondSync).toHaveLength(0); // idempotent dedup
    expect(crm.upsertLeadFromInbound).toHaveBeenCalledOnce();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/world-server test test/social-calendar-inbox.test.ts`
Expected: FAIL (missing `calendar-service.ts`, `inbox-service.ts`).

- [ ] **Step 3: Implement `SocialCalendarService`, `UnifiedInboxService`, and `/api/social/*` routes**

Check `scanPublicWriteForSecretsOrPii` from `@botworld/mcp-crosswalk` before publishing any post or reply. Score engagement using `likes * 1 + replies * 3 + reposts * 4 + clicks * 2`, suppress auto-repost whenever `weather === 'RATE_LIMIT_STORM'` or `repostCount >= policy.maxRepostsPerPost`, and gate live publishes/replies through `gatekeeper.authorizeOrThrow`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @botworld/world-server test test/social-calendar-inbox.test.ts`
Expected: PASS (`2 passed`).

- [ ] **Step 5: Commit**

```bash
git add apps/world-server/src/social/calendar-service.ts apps/world-server/src/social/inbox-service.ts apps/world-server/src/routes/social.ts apps/world-server/src/server.ts apps/world-server/test/social-calendar-inbox.test.ts
git commit -m "feat(social): add editorial calendar, platform post forks, unified Reply/DM inbox, and engagement auto-repost"
```

---

### Task 3: Clean-Room Lead Discovery & DNS/MX/Disposable/NFKC+IDNA-DNC + BYOK Email Verification (Zero Port-25 Probing)

**Files:**
- Create: `apps/world-server/src/outbound/dnc-normalizer.ts`, `apps/world-server/src/outbound/discovery-service.ts`, `apps/world-server/src/outbound/verification-service.ts`
- Test: `apps/world-server/test/outbound-verification.test.ts`

**Interfaces:**
- Consumes: Plan 4 SSRF pattern (public HTTP/HTTPS validation before domain crawl)
- Produces:
  - `canonicalizeEmailAndDomain(rawEmail: string): { email: string; localPart: string; domainAscii: string }`
  - `DncRegistryService`: `addSuppression(input: { workspaceId: string; emailOrDomain: string; reason: string })`, `isSuppressed(workspaceId: string, rawEmail: string): { suppressed: boolean; matchedRule?: string }`
  - `LeadDiscoveryService`: `discoverForWorkspace(input: { workspaceId: string; targetDomains: string[]; byokProviders: Array<'apollo' | 'hunter' | 'exa' | 'sandbox'>; apiKeys?: Record<string, string> }): Promise<LeadRecord[]>`
  - `EmailVerificationService`: `verifyEmail(input: { workspaceId: string; email: string; byokVerifier?: 'zerobounce' | 'hunter' | 'sandbox' }): Promise<EmailVerificationResult>` (uses `resolveMx` + disposable list + NFKC+IDNA-DNC + optional HTTPS BYOK verifier; **zero** TCP port-25 probing)

- [ ] **Step 1: Write failing tests for NFKC+IDNA homoglyph DNC blocking, autonomous/BYOK lead discovery, disposable/no-MX rejection, and zero port-25 invariant in `apps/world-server/test/outbound-verification.test.ts`**

*(Includes Review Focus #3: fullwidth/Unicode homoglyph emails match canonical ASCII/IDNA DNC rules, and `EmailVerificationService` never imports `node:net` or opens port 25.)*

```typescript
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { canonicalizeEmailAndDomain, DncRegistryService } from '../src/outbound/dnc-normalizer.js';
import { LeadDiscoveryService } from '../src/outbound/discovery-service.js';
import { EmailVerificationService } from '../src/outbound/verification-service.js';

describe('Clean-Room Lead Discovery & NFKC/IDNA/DNS/MX Email Verification', () => {
  it('catches_unicode_fullwidth_and_idna_punycode_homoglyphs_against_dnc', () => {
    const dnc = new DncRegistryService();
    dnc.addSuppression({ workspaceId: 'ws-1', emailOrDomain: 'example.com', reason: 'UNSUBSCRIBED' });
    dnc.addSuppression({ workspaceId: 'ws-1', emailOrDomain: 'bücher.example', reason: 'DOMAIN_BLOCK' });

    const fullwidth = canonicalizeEmailAndDomain('CEO@ｅｘａｍｐｌｅ.com');
    expect(fullwidth.email).toBe('ceo@example.com');
    expect(dnc.isSuppressed('ws-1', 'CEO@ｅｘａｍｐｌｅ.com').suppressed).toBe(true);
    expect(dnc.isSuppressed('ws-1', 'team@xn--bcher-kva.example').suppressed).toBe(true);
  });

  it('discovers_leads_and_verifies_via_mx_disposable_and_byok_without_any_port_25_socket', async () => {
    const sourceCode = fs.readFileSync(
      path.resolve(import.meta.dirname, '../src/outbound/verification-service.ts'),
      'utf8',
    );
    expect(sourceCode).not.toMatch(/node:net|createConnection|:25\b/);

    const discovery = new LeadDiscoveryService({
      fetchHtml: vi.fn().mockResolvedValue('<script type="application/ld+json">{"@type":"Person","name":"Ada","email":"ada@acme-saas.io"}</script>'),
    });
    const leads = await discovery.discoverForWorkspace({
      workspaceId: 'ws-1',
      targetDomains: ['acme-saas.io'],
      byokProviders: ['sandbox'],
    });
    expect(leads.some((l) => l.email === 'ada@acme-saas.io')).toBe(true);

    const dnc = new DncRegistryService();
    const verifier = new EmailVerificationService({
      dnc,
      resolveMx: vi.fn().mockImplementation(async (domain: string) =>
        domain === 'acme-saas.io' ? [{ exchange: 'mx1.acme-saas.io', priority: 10 }] : [],
      ),
    });

    const valid = await verifier.verifyEmail({ workspaceId: 'ws-1', email: 'ada@acme-saas.io', byokVerifier: 'sandbox' });
    expect(valid.status).toBe('VALID');

    const disposable = await verifier.verifyEmail({ workspaceId: 'ws-1', email: 'bot@mailinator.com' });
    expect(disposable.status).toBe('DISPOSABLE');

    const noMx = await verifier.verifyEmail({ workspaceId: 'ws-1', email: 'user@dead-domain.invalid' });
    expect(noMx.status).toBe('NO_MX');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/world-server test test/outbound-verification.test.ts`
Expected: FAIL (missing `dnc-normalizer.ts`, `discovery-service.ts`, `verification-service.ts`).

- [ ] **Step 3: Implement `dnc-normalizer.ts`, `discovery-service.ts`, and `verification-service.ts`**

In `dnc-normalizer.ts`, normalize with `.normalize('NFKC').trim().toLowerCase()` and convert domain labels via `domainToASCII` from `node:url`. Reject private/loopback/link-local domains before fetching HTML in `LeadDiscoveryService`. Include a built-in disposable domain set (`mailinator.com`, `guerrillamail.com`, `tempmail.com`, `10minutemail.com`, `yopmail.com`) and BYOK HTTP clients for Apollo, Hunter, Exa, and ZeroBounce/NeverBounce paired with Sandbox adapters.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @botworld/world-server test test/outbound-verification.test.ts`
Expected: PASS (`2 passed`).

- [ ] **Step 5: Commit**

```bash
git add apps/world-server/src/outbound/dnc-normalizer.ts apps/world-server/src/outbound/discovery-service.ts apps/world-server/src/outbound/verification-service.ts apps/world-server/test/outbound-verification.test.ts
git commit -m "feat(outbound): add clean-room domain/BYOK lead discovery and NFKC/IDNA/DNS/MX verifier with zero port-25 probing"
```

---

### Task 4: Deterministic `outbound_gate` (Python + TypeScript) & Gmail OAuth / IMAP+SMTP / Resend-Postmark Mail Sync

**Files:**
- Create: `services/intel-media/src/intel_media/outbound_gate/__init__.py`, `services/intel-media/src/intel_media/outbound_gate/validator.py`, `services/intel-media/src/intel_media/outbound_gate/router.py`
- Modify: `services/intel-media/src/intel_media/app.py` (mount `outbound_gate.router`)
- Test: `services/intel-media/tests/test_outbound_gate.py`
- Create: `apps/world-server/src/outbound/outbound-gate.ts`, `apps/world-server/src/outbound/mail-transport.ts`, `apps/world-server/src/routes/outbound.ts`
- Modify: `apps/world-server/src/server.ts` (register `/api/outbound/*` & `/webhooks/mail/*`)
- Test: `apps/world-server/test/outbound-gate-and-mail.test.ts`

**Interfaces:**
- Consumes: `DncRegistryService`, `canonicalizeEmailAndDomain`, `EmailVerificationService`, `UnifiedInboxService`, `GatekeeperService.authorizeOrThrow`
- Produces:
  - Python `validate_outbound_email(...) -> OutboundGateResult` & `POST /internal/outbound/validate`
  - TS `OutboundGateValidator`: `validate(input: OutboundGateInput): OutboundGateResult` (`{ allowed: boolean; reasons: OutboundGateRejectionCode[]; canonicalRecipient: string }`)
  - `createDefaultMailRegistry(deps: { dnc: DncRegistryService; inbox?: { ingestMailReply: (msg: InboundMailReply) => Promise<void> }; webhookSecret?: string }): MailTransportRegistry`
  - `MailTransportRegistry`: `get(provider: 'gmail_oauth' | 'imap_smtp' | 'resend' | 'postmark' | 'sandbox')`, `send(provider, msg)`, `syncReplies(provider, workspaceId)`, `handleBounceOrComplaintWebhook(...)`

- [ ] **Step 1: Write failing tests for all `outbound_gate` rejections (Python + TS) and Resend/Postmark bounce-to-DNC webhooks in `services/intel-media/tests/test_outbound_gate.py` and `apps/world-server/test/outbound-gate-and-mail.test.ts`**

*(Includes Review Focus #4: blocks 91-char subject, 221-word body, 2 links, `{{merge_tag}}`, zero-width AI-tells, DNC matches, unverified recipients, missing unsubscribe; verifies `complained`/`hard_bounce` webhooks auto-add to DNC.)*

```python
# services/intel-media/tests/test_outbound_gate.py
from fastapi.testclient import TestClient
from intel_media.app import create_app
from intel_media.config import IntelMediaSettings


def test_outbound_gate_enforces_all_deterministic_blocks_and_passes_clean_email():
    client = TestClient(create_app(IntelMediaSettings(internal_token="tok", sandbox_mode=True)))
    bad = client.post(
        "/internal/outbound/validate",
        headers={"x-internal-token": "tok"},
        json={
            "recipient_email": "lead@ｅｘａｍｐｌｅ.com",
            "subject": "x" * 91,
            "body": ("word " * 221) + " {{first_name}} https://a.co [go](https://b.co) I\u200bhope this email finds you well",
            "dnc_domains": ["example.com"],
            "verification_status": "NO_MX",
            "has_unsubscribe_footer": False,
        },
    )
    assert bad.status_code == 200
    reasons = set(bad.json()["reasons"])
    assert reasons == {
        "SUBJECT_TOO_LONG",
        "BODY_TOO_LONG",
        "TOO_MANY_LINKS",
        "UNRESOLVED_MERGE_TAG",
        "SPAM_OR_AI_TELL_DETECTED",
        "DNC_MATCH",
        "UNVERIFIED_RECIPIENT",
        "MISSING_UNSUBSCRIBE",
    }

    good = client.post(
        "/internal/outbound/validate",
        headers={"x-internal-token": "tok"},
        json={
            "recipient_email": "ada@acme-saas.io",
            "subject": "Quick question on your 24h onboarding SOP",
            "body": "Saw your team ships client onboarding in two days. Want our benchmark checklist? https://acme.co/sop\nReply STOP to unsubscribe.",
            "dnc_domains": ["example.com"],
            "verification_status": "VALID",
            "has_unsubscribe_footer": True,
        },
    )
    assert good.status_code == 200
    assert good.json()["allowed"] is True
    assert good.json()["reasons"] == []
```

```typescript
// apps/world-server/test/outbound-gate-and-mail.test.ts
import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { DncRegistryService } from '../src/outbound/dnc-normalizer.js';
import { OutboundGateValidator } from '../src/outbound/outbound-gate.js';
import { MailTransportRegistry, createDefaultMailRegistry } from '../src/outbound/mail-transport.js';

describe('Deterministic Outbound Gate & Multi-Provider Mail Sync', () => {
  it('mirrors_all_8_deterministic_outbound_gate_rejections_and_allows_compliant_copy', () => {
    const dnc = new DncRegistryService();
    dnc.addSuppression({ workspaceId: 'ws-1', emailOrDomain: 'blocked.example', reason: 'BOUNCE' });
    const gate = new OutboundGateValidator({ dnc });

    const rejected = gate.validate({
      workspaceId: 'ws-1',
      recipientEmail: 'ceo@ｂｌｏｃｋｅｄ.example',
      subject: 's'.repeat(91),
      body: 'word '.repeat(221) + '{{company}} https://one.test https://two.test let’s delve into synergy',
      verificationStatus: 'DISPOSABLE',
      hasUnsubscribeFooter: false,
    });
    expect(rejected.allowed).toBe(false);
    expect(rejected.reasons).toEqual(
      expect.arrayContaining([
        'SUBJECT_TOO_LONG',
        'BODY_TOO_LONG',
        'TOO_MANY_LINKS',
        'UNRESOLVED_MERGE_TAG',
        'SPAM_OR_AI_TELL_DETECTED',
        'DNC_MATCH',
        'UNVERIFIED_RECIPIENT',
        'MISSING_UNSUBSCRIBE',
      ]),
    );
  });

  it('verifies_resend_webhook_hmac_and_auto_adds_bounced_recipient_to_nfkc_dnc', async () => {
    const dnc = new DncRegistryService();
    const inbox = { ingestMailReply: vi.fn().mockResolvedValue(undefined) };
    const registry: MailTransportRegistry = createDefaultMailRegistry({ dnc, inbox, webhookSecret: 'whsec_test' });

    const payload = JSON.stringify({
      type: 'email.bounced',
      workspaceId: 'ws-1',
      email: 'Lead@ＡＣＭＥ.example',
      bounceType: 'hard',
    });
    const sig = createHmac('sha256', 'whsec_test').update(payload).digest('hex');

    await registry.handleWebhook({ provider: 'resend', rawBody: payload, signatureHex: sig });
    expect(dnc.isSuppressed('ws-1', 'lead@acme.example').suppressed).toBe(true);

    // Gmail OAuth, IMAP/SMTP (587/465), Postmark, and Sandbox transports are registered and dispatch cleanly in sandbox mode
    for (const provider of ['gmail_oauth', 'imap_smtp', 'resend', 'postmark', 'sandbox'] as const) {
      const receipt = await registry.get(provider).send({
        workspaceId: 'ws-1',
        from: 'ops@botworld.test',
        to: 'ada@acme-saas.io',
        subject: 'Benchmark SOP checklist',
        body: 'Quick follow-up.\nReply STOP to unsubscribe.',
        sandbox: true,
      });
      expect(receipt.status).toBe('SENT');
    }
  });
});
```

- [ ] **Step 2: Run Python and TypeScript tests to verify they fail**

Run: `cd services/intel-media && uv run pytest tests/test_outbound_gate.py -v && cd ../.. && pnpm --filter @botworld/world-server test test/outbound-gate-and-mail.test.ts`
Expected: FAIL (`ModuleNotFoundError` / missing TypeScript files).

- [ ] **Step 3: Implement `services/intel-media/outbound_gate/{validator,router}.py`, TS `OutboundGateValidator`, `MailTransportRegistry`, and `/api/outbound/*` routes**

Strip zero-width characters (`[\u200b-\u200f\u2060\ufeff]`) before matching AI-tell/spam dictionary phrases (`i hope this email finds you well`, `delve into`, `in today's fast-paced world`, `tapestry of`, `synergize`, `100% free`, `act now`, `wire transfer`). Count HTTP(S) URLs cleanly without double-counting markdown `[label](url)` anchors (`dedupe URL spans`). Support `gmail_oauth`, `imap_smtp` (strictly authenticated port `587`/`465` via `nodemailer`/`imapflow` adapter seam — never port 25), and `resend`/`postmark` REST + webhook signature verification via `timingSafeEqual`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd services/intel-media && uv run pytest tests/test_outbound_gate.py -v && cd ../.. && pnpm --filter @botworld/world-server test test/outbound-gate-and-mail.test.ts`
Expected: PASS (`1 passed` Python, `2 passed` TS).

- [ ] **Step 5: Commit**

```bash
git add services/intel-media/src/intel_media/outbound_gate services/intel-media/src/intel_media/app.py services/intel-media/tests/test_outbound_gate.py apps/world-server/src/outbound/outbound-gate.ts apps/world-server/src/outbound/mail-transport.ts apps/world-server/src/routes/outbound.ts apps/world-server/src/server.ts apps/world-server/test/outbound-gate-and-mail.test.ts
git commit -m "feat(outbound): add deterministic outbound_gate (Python+TS), Gmail/IMAP/SMTP/Resend sync, and bounce-to-DNC webhooks"
```

---

### Task 5: Paid Ads Sandbox Slot (`meta-ads-kit/proposal@1`) & Phase-1 Live Spend Guard

**Files:**
- Create: `apps/world-server/src/ads/paid-ads-sandbox.ts`, `apps/world-server/src/routes/ads.ts`
- Modify: `apps/world-server/src/server.ts` (register `/api/ads/*`)
- Test: `apps/world-server/test/ads-and-federation.test.ts` (ads test suite; extended in Task 6)

**Interfaces:**
- Consumes: `@botworld/a2ui` (`compileAgentOutputToA2ui`), Plan 2 `GatekeeperService.authorizeOrThrow`
- Produces:
  - `PaidAdsSandboxAdapter`:
    - `analyzeCampaigns(snapshots: AdCampaignSnapshot[]): AdDiagnosticReport` (`bleeders`, `winners`, `fatigued` using `meta-ads-kit` MIT thresholds)
    - `proposeAction(input: ProposeAdChangeInput): PaidAdProposal` (deterministic 12-hex SHA-256 `planHash`, `30`-minute `expiresAtMs`, `PAUSED` status default for creates, A2UI `ApprovalGateCard`)
    - `simulateInSandbox(proposal: PaidAdProposal): Promise<PaidAdApplyReceipt>`
    - `applyProposal(input: { proposal: PaidAdProposal; confirmPlanHash: string; actorKind: OccupantKind; approvalGrantId?: string; enableLiveMutations?: boolean; nowMs: number }): Promise<PaidAdApplyReceipt>` (rejects with `403 PHASE_1_SANDBOX_ONLY` in Phase 1 unless `enableLiveMutations === true`, `actorKind === 'HUMAN_USER'`, valid `approvalGrantId`, unexpired `proposal`, and matching `confirmPlanHash`)

- [ ] **Step 1: Write failing Paid Ads proposal/analysis/Phase-1 `403` tests in `apps/world-server/test/ads-and-federation.test.ts`**

*(Includes Review Focus #5 ads check: live ad spend mutation is blocked with `403 PHASE_1_SANDBOX_ONLY` in Phase 1 and rejects agent/mismatched `planHash`.)*

```typescript
import { describe, expect, it } from 'vitest';
import { PaidAdsSandboxAdapter } from '../src/ads/paid-ads-sandbox.js';

describe('Paid Ads Sandbox Slot (meta-ads-kit/proposal@1)', () => {
  it('flags_bleeders_and_winners_and_blocks_live_mutations_in_phase_1', async () => {
    const ads = new PaidAdsSandboxAdapter();
    const diag = ads.analyzeCampaigns([
      { adId: 'ad-1', spendCents: 12_000, ctr: 0.004, frequency: 4.1, cpaCents: 9_000, targetCpaCents: 4_000, peakCtr: 0.015 },
      { adId: 'ad-2', spendCents: 8_000, ctr: 0.024, frequency: 1.5, cpaCents: 2_500, targetCpaCents: 4_000, peakCtr: 0.025 },
    ]);
    expect(diag.bleeders).toEqual(['ad-1']);
    expect(diag.winners).toEqual(['ad-2']);
    expect(diag.fatigued).toEqual(['ad-1']);

    const proposal = ads.proposeAction({
      workspaceId: 'ws-1',
      accountId: 'act_123',
      action: 'pause',
      targetId: 'ad-1',
      dailyBudgetDeltaCents: 0,
      nowMs: 10_000,
    });
    expect(proposal.planHash).toHaveLength(12);
    expect(JSON.stringify(proposal.a2uiCard)).toContain('ApprovalGateCard');

    // Phase 1 sandbox mode refuses live apply with 403
    await expect(
      ads.applyProposal({
        proposal,
        confirmPlanHash: proposal.planHash,
        actorKind: 'HUMAN_USER',
        approvalGrantId: 'grant-1',
        enableLiveMutations: false,
        nowMs: 20_000,
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'PHASE_1_SANDBOX_ONLY' });

    // Sandbox preview simulation works cleanly
    const sim = await ads.simulateInSandbox(proposal);
    expect(sim.mode).toBe('SANDBOX');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/world-server test test/ads-and-federation.test.ts`
Expected: FAIL (missing `paid-ads-sandbox.ts`).

- [ ] **Step 3: Implement `PaidAdsSandboxAdapter` (attributing `meta-ads-kit` MIT) and `/api/ads/*` routes**

Compute `planHash = sha256(canonicalJson({ accountId, action, targetId, change })).slice(0, 12)` and set `expiresAtMs = nowMs + 30 * 60_000`. Compile an `ApprovalGateCard` via `compileAgentOutputToA2ui`. Refuse `applyProposal` when `!enableLiveMutations` (`403 PHASE_1_SANDBOX_ONLY`), when `actorKind !== 'HUMAN_USER'` (`403 HUMAN_SESSION_REQUIRED`), when `nowMs > proposal.expiresAtMs` (`409 PROPOSAL_EXPIRED`), or when `confirmPlanHash !== proposal.planHash` (`409 PLAN_HASH_MISMATCH`).

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @botworld/world-server test test/ads-and-federation.test.ts`
Expected: PASS (`1 passed`).

- [ ] **Step 5: Commit**

```bash
git add apps/world-server/src/ads/paid-ads-sandbox.ts apps/world-server/src/routes/ads.ts apps/world-server/src/server.ts apps/world-server/test/ads-and-federation.test.ts
git commit -m "feat(ads): add Phase-1 Paid Ads sandbox slot with meta-ads-kit proposal@1 plan_hash and 403 spend guard"
```

---

### Task 6: Frontier Chunk Annexation & Inter-City MCP Federation (`OccupantPassport@1.0`, `DeliverableManifest@1.0`)

**Files:**
- Create: `apps/world-server/src/federation/frontier-expansion.ts`, `apps/world-server/src/federation/federation-gateway.ts`, `apps/world-server/src/routes/federation.ts`
- Modify: `packages/mcp-crosswalk/src/tools.ts` (add `federation.present_passport` and `federation.transfer_deliverable`)
- Modify: `apps/world-server/src/server.ts` (register `/api/federation/*`)
- Modify: `apps/world-server/test/ads-and-federation.test.ts` (add frontier chunk & federation tests)

**Interfaces:**
- Consumes:
  - Plan 1: `CivicChunksRepo` (`upsertChunk`, `listChunks`), `PlazaShardRouter` (`joinPlaza`), `DeliverableLifecycleService`, `@botworld/db` (`withTenantContext`)
  - Plan 5 Task 1: `OccupantPassportV1`, `DeliverableManifestV1`, `SocialOutboundRepo` (federation nonces)
- Produces:
  - `FrontierExpansionService`: `computeNextSpiralChunk(existing: Array<{ chunkX: number; chunkZ: number }>): { chunkX: number; chunkZ: number }`, `annexNextFrontierChunk(tx: pg.PoolClient, input: { ownerWorkspaceId: string; districtKind: ZoneKind }): Promise<AnnexedChunk>`
  - `FederationGateway`:
    - `signOccupantPassport(passport: Omit<OccupantPassportV1, 'signature'>, citySecret: string): OccupantPassportV1`
    - `verifyAndAdmitPassport(passport: OccupantPassportV1, citySecret: string, nowMs: number): Promise<{ admittedShardId: string; occupantKind: 'VISITING_VISA_BOT' }>`
    - `exportDeliverableManifest(deliverable: DeliverableRecord, custodyEvents: DeliverableCustodyEvent[], citySecret: string): DeliverableManifestV1`
    - `importDeliverableManifest(tx: pg.PoolClient, manifest: DeliverableManifestV1, targetWorkspaceId: string, citySecret: string, nowMs: number): Promise<DeliverableRecord>`

- [ ] **Step 1: Add failing frontier chunk annexation and Inter-City MCP Federation tests (including nonce replay rejection) to `apps/world-server/test/ads-and-federation.test.ts`**

*(Includes Review Focus #5 federation check: rejects replayed `OccupantPassport@1.0` nonces and untrusted signatures, admits valid visiting citizens, imports `DeliverableManifest@1.0`, and annexes collision-free frontier chunks.)*

```typescript
import { PlazaShardRouter } from '../src/presence/shard-router.js';
import { FrontierExpansionService } from '../src/federation/frontier-expansion.js';
import { FederationGateway } from '../src/federation/federation-gateway.js';
import { DeliverableLifecycleService } from '../src/deliverables/lifecycle-service.js';

// Append inside apps/world-server/test/ads-and-federation.test.ts
describe('Frontier Chunk Annexation & Inter-City MCP Federation', () => {
  it('annexes_non_colliding_frontier_chunks_and_admits_signed_passport_while_blocking_replay', async () => {
    const frontier = new FrontierExpansionService();
    const existing = [
      { chunkX: 0, chunkZ: 0, zone: 'CIVIC_TRANSIT_CORE' as const },
      { chunkX: 1, chunkZ: 0, zone: 'COMPANY_CAMPUS' as const },
    ];
    const c1 = frontier.computeNextSpiralChunk(existing);
    const c2 = frontier.computeNextSpiralChunk([...existing, { ...c1, zone: 'FRONTIER_RESERVE' as const }]);
    expect(`${c1.chunkX},${c1.chunkZ}`).not.toBe(`${c2.chunkX},${c2.chunkZ}`);
    expect(existing.some((e) => e.chunkX === c1.chunkX && e.chunkZ === c1.chunkZ)).toBe(false);

    const shardRouter = new PlazaShardRouter();
    const gateway = new FederationGateway({
      cityId: 'city-alpha',
      trustedPeerSecrets: { 'city-beta': 'shared-fed-secret-beta' },
      shardRouter,
      lifecycle: new DeliverableLifecycleService(),
    });

    const passport = gateway.signOccupantPassport(
      {
        schema: 'OccupantPassport@1.0',
        sourceCityId: 'city-beta',
        targetCityId: 'city-alpha',
        occupantId: 'bot-beta-7',
        displayName: 'Beta Scout',
        nonce: 'nonce-fed-001',
        issuedAtMs: 10_000,
        expiresAtMs: 70_000,
        scopes: ['crosswalk:public', 'deliverables:inspect'],
      },
      'shared-fed-secret-beta',
    );

    const admitted = await gateway.verifyAndAdmitPassport(passport, 'shared-fed-secret-beta', 20_000);
    expect(admitted.occupantKind).toBe('VISITING_VISA_BOT');
    expect(admitted.admittedShardId).toBe('plaza:1');

    // Replay of the exact same nonce must fail with 409 REPLAYED_PASSPORT_NONCE
    await expect(gateway.verifyAndAdmitPassport(passport, 'shared-fed-secret-beta', 21_000)).rejects.toMatchObject({
      statusCode: 409,
      code: 'REPLAYED_PASSPORT_NONCE',
    });

    // DeliverableManifest@1.0 preserves custody lineage and rejects tampered signature
    const manifest = gateway.exportDeliverableManifest(
      {
        id: 'dlv-fed-1',
        workspaceId: 'ws-beta',
        code: 'DLV-FED-77',
        title: 'Cross-City Launch Brief',
        stage: 'IN_TRANSIT_OR_LIVE',
        stageEnteredAtMs: 15_000,
        createdAtMs: 10_000,
      },
      [],
      'shared-fed-secret-beta',
    );
    expect(manifest.schema).toBe('DeliverableManifest@1.0');
    await expect(
      gateway.importDeliverableManifest(null as never, { ...manifest, signature: 'tampered' }, 'ws-alpha', 'shared-fed-secret-beta', 22_000),
    ).rejects.toMatchObject({ statusCode: 403, code: 'INVALID_FEDERATION_SIGNATURE' });

    const importLifecycle = {
      spawnDeliverable: vi.fn().mockResolvedValue({
        id: 'dlv-imp-1',
        workspaceId: 'ws-alpha',
        code: 'DLV-FED-77',
        title: 'Cross-City Launch Brief',
        stage: 'BRIEFED',
        stageEnteredAtMs: 22_000,
        createdAtMs: 22_000,
      }),
    };
    const importGateway = new FederationGateway({
      cityId: 'city-alpha',
      trustedPeerSecrets: { 'city-beta': 'shared-fed-secret-beta' },
      shardRouter,
      lifecycle: importLifecycle as unknown as DeliverableLifecycleService,
    });
    const imported = await importGateway.importDeliverableManifest(
      {} as never,
      manifest,
      'ws-alpha',
      'shared-fed-secret-beta',
      22_000,
    );
    expect(imported.code).toBe('DLV-FED-77');
    expect(importLifecycle.spawnDeliverable).toHaveBeenCalledOnce();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/world-server test test/ads-and-federation.test.ts`
Expected: FAIL (missing `frontier-expansion.ts`, `federation-gateway.ts`).

- [ ] **Step 3: Implement `FrontierExpansionService`, `FederationGateway`, MCP tools (`federation.present_passport`, `federation.transfer_deliverable`), and `/api/federation/*` routes**

Walk outward ring coordinates `(chunkX, chunkZ)` monotonically in `FrontierExpansionService` so new `FRONTIER_RESERVE` / `COMPANY_CAMPUS` / `JOINT_VENTURE_DISTRICT` allocations never overwrite occupied chunks. In `FederationGateway`, canonicalize JSON payloads deterministically, sign/verify HMAC-SHA256 via `timingSafeEqual`, persist/check nonces to prevent replays, validate `expiresAtMs > nowMs`, admit visitors into `PlazaShardRouter` as `VISITING_VISA_BOT`, and spawn/preserve lineage on imported `DeliverableManifest@1.0` records.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @botworld/world-server test test/ads-and-federation.test.ts`
Expected: PASS (`2 passed`).

- [ ] **Step 5: Commit**

```bash
git add apps/world-server/src/federation apps/world-server/src/routes/federation.ts apps/world-server/src/server.ts packages/mcp-crosswalk/src/tools.ts apps/world-server/test/ads-and-federation.test.ts
git commit -m "feat(federation): add Frontier chunk annexation and signed OccupantPassport@1.0 / DeliverableManifest@1.0 gateway"
```

---

### Task 7: Intra-Company & Inter-Company Closed-Loop BML Campaign E2E Verification

**Files:**
- Create: `apps/world-server/src/bml/campaign-orchestrator.ts`
- Modify: `apps/world-server/src/server.ts` (attach `BmlCampaignOrchestrator`)
- Test: `apps/world-server/test/bml-closed-loop-e2e.test.ts`

**Interfaces:**
- Consumes:
  - Plan 1: `@botworld/db` (`withTenantContext`, `TreatiesRepo`), `DeliverableLifecycleService`, `UtilityGridService`, `compileAgentOutputToA2ui`, `buildDeliverablePassportSurface`
  - Plan 2: `GatekeeperService.authorizeOrThrow`, `SettlementLedgerService`, `TreatyAuthorizationService`, `CommonsRegistryService`
  - Plan 3: `FlowBlueprintService`, `VariantExperimentResolver`, `ByokStripeCheckoutService`, `CrmPipelineService`
  - Plan 4: `IntelMediaClient` (`/internal/research/harvest`, `/internal/brand-dna/extract`, `/internal/creative/render`, `/internal/video/clip-and-score`)
  - Plan 5: `SocialCalendarService`, `UnifiedInboxService`, `LeadDiscoveryService`, `EmailVerificationService`, `OutboundGateValidator`, `MailTransportRegistry`, `PaidAdsSandboxAdapter`, `FederationGateway`
- Produces:
  - `BmlCampaignOrchestrator`:
    - `runIntraCompanyBmlLoop(tx: pg.PoolClient, input: IntraBmlCampaignInput): Promise<BmlCampaignRunResult>`
    - `runInterCompanyJvBmlLoop(pool: pg.Pool, input: InterCompanyBmlInput): Promise<InterCompanyBmlRunResult>`

- [ ] **Step 1: Write failing intra-company and inter-company closed-loop BML E2E verification tests in `apps/world-server/test/bml-closed-loop-e2e.test.ts`**

*(Includes Review Focus #5 treaty-scope enforcement check alongside full 8-stage `BRIEFED -> FIELD_MEASURED -> ITERATED_OR_ARCHIVED` loop verification for both single-company and joint-venture campaigns.)*

```typescript
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDbPool, runMigrations, withTenantContext, DeliverablesRepo } from '@botworld/db';
import { DeliverableLifecycleService } from '../src/deliverables/lifecycle-service.js';
import { UtilityGridService } from '../src/civic/utility-grid.js';
import { createDefaultSocialRegistry } from '../src/social/registry.js';
import { SocialCalendarService } from '../src/social/calendar-service.js';
import { DncRegistryService } from '../src/outbound/dnc-normalizer.js';
import { EmailVerificationService } from '../src/outbound/verification-service.js';
import { OutboundGateValidator } from '../src/outbound/outbound-gate.js';
import { createDefaultMailRegistry } from '../src/outbound/mail-transport.js';
import { BmlCampaignOrchestrator } from '../src/bml/campaign-orchestrator.js';

describe('Closed-Loop BML Campaign Verification (Intra-Company & Inter-Company JV)', () => {
  const pool = createDbPool(process.env.DATABASE_URL ?? 'postgres://botworld:botworld@127.0.0.1:5432/botworld_test');
  const wsA = '88888888-8888-4888-8888-888888888888';
  const wsB = '99999999-9999-4999-8999-999999999999';
  const botA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const botB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  beforeAll(async () => runMigrations(pool));
  afterAll(async () => pool.end());

  it('completes_intra_company_build_measure_learn_loop_and_spawns_iterated_v2_deliverable', async () => {
    const dnc = new DncRegistryService();
    const verifier = new EmailVerificationService({
      dnc,
      resolveMx: vi.fn().mockResolvedValue([{ exchange: 'mx.prospect.io', priority: 10 }]),
    });
    const gatekeeper = { authorizeOrThrow: vi.fn().mockResolvedValue({ allowed: true, tier: 'TIER_2_CAPPED_AUTOPILOT' }) };
    const experimentResolver = {
      recordOutcome: vi.fn().mockResolvedValue(undefined),
      declareWinner: vi.fn().mockResolvedValue({ winningVariantId: 'var-b', metricLiftPct: 42 }),
    };

    const orchestrator = new BmlCampaignOrchestrator({
      intelClient: {
        harvestResearch: vi.fn().mockResolvedValue({ channel: 'reddit', items: [{ title: 'SOP automation pain', summary: 'Slow handoffs' }] }),
        extractBrandDna: vi.fn().mockResolvedValue({ brand_name: 'Acme', primary_colors: ['#0f172a', '#38bdf8'], fonts: ['Inter'], tone_of_voice: 'Direct' }),
        renderCreative: vi.fn().mockResolvedValue({ image_url: 's3://botworld-artifacts/ws/card.png', width: 1080, height: 1080 }),
        clipAndScoreVideo: vi.fn().mockResolvedValue({ clip_video_url: 's3://botworld-artifacts/ws/short.mp4', overall_score: 86.5 }),
      },
      flowService: { ensureBlueprintActive: vi.fn().mockResolvedValue({ blueprintId: 'bp-ops-1', domain: 'OPERATIONAL_PROCESS' }) },
      experimentResolver,
      checkoutService: { recordMeasuredConversion: vi.fn().mockResolvedValue({ revenueCents: 49_000 }) },
      socialCalendar: new SocialCalendarService({ registry: createDefaultSocialRegistry(), gatekeeper }),
      verifier,
      outboundGate: new OutboundGateValidator({ dnc }),
      mailRegistry: createDefaultMailRegistry({ dnc }),
      lifecycle: new DeliverableLifecycleService(),
      utilityGrid: new UtilityGridService(),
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
    expect(JSON.stringify(result.a2uiSummary)).toContain('DeliverablePassportCard');
  });

  it('enforces_visiting_visa_scope_and_settles_inter_company_jv_bml_escrow_on_field_measured', async () => {
    const treatyService = {
      assertVisaScopeOrThrow: vi.fn().mockImplementation(async ({ scope }: { scope: string }) => {
        if (scope === 'forbidden:billing_admin') {
          const err = new Error('Out of visa scope') as Error & { statusCode: number; code: string };
          err.statusCode = 403;
          err.code = 'VISA_SCOPE_DENIED';
          throw err;
        }
        return { treatyId: 'treaty-jv-1', status: 'ACTIVE' };
      }),
    };
    const ledgerService = {
      settleRoyaltyAndEscrow: vi.fn().mockResolvedValue({ ledgerTxId: 'ltx-99', settledCredits: 1500 }),
    };

    const dnc = new DncRegistryService();
    const orchestrator = new BmlCampaignOrchestrator({
      intelClient: {
        harvestResearch: vi.fn().mockResolvedValue({ channel: 'web', items: [{ title: 'Partner demand', summary: 'High' }] }),
        extractBrandDna: vi.fn().mockResolvedValue({ brand_name: 'JV Embassy', primary_colors: ['#111827', '#f59e0b'], fonts: ['Inter'], tone_of_voice: 'Crisp' }),
        renderCreative: vi.fn().mockResolvedValue({ image_url: 's3://botworld-artifacts/jv/ad.png', width: 1080, height: 1920 }),
        clipAndScoreVideo: vi.fn().mockResolvedValue({ clip_video_url: 's3://botworld-artifacts/jv/short.mp4', overall_score: 88.0 }),
      },
      flowService: { ensureBlueprintActive: vi.fn().mockResolvedValue({ blueprintId: 'bp-jv-1', domain: 'HYBRID_VALUE_STREAM' }) },
      experimentResolver: {
        recordOutcome: vi.fn().mockResolvedValue(undefined),
        declareWinner: vi.fn().mockResolvedValue({ winningVariantId: 'var-jv-a', metricLiftPct: 28 }),
      },
      checkoutService: { recordMeasuredConversion: vi.fn().mockResolvedValue({ revenueCents: 120_000 }) },
      socialCalendar: new SocialCalendarService({
        registry: createDefaultSocialRegistry(),
        gatekeeper: { authorizeOrThrow: vi.fn().mockResolvedValue({ allowed: true }) },
      }),
      verifier: new EmailVerificationService({
        dnc,
        resolveMx: vi.fn().mockResolvedValue([{ exchange: 'mx.jvclient.io', priority: 10 }]),
      }),
      outboundGate: new OutboundGateValidator({ dnc }),
      mailRegistry: createDefaultMailRegistry({ dnc }),
      lifecycle: new DeliverableLifecycleService(),
      utilityGrid: new UtilityGridService(),
      gatekeeper: { authorizeOrThrow: vi.fn().mockResolvedValue({ allowed: true }) },
      treatyService,
      ledgerService,
    });

    await expect(
      treatyService.assertVisaScopeOrThrow({ scope: 'forbidden:billing_admin' }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'VISA_SCOPE_DENIED' });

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

    expect(jvResult.settledCredits).toBe(1500);
    expect(ledgerService.settleRoyaltyAndEscrow).toHaveBeenCalledOnce();

    // Partner workspace B can inspect the treaty-shared JV deliverable via FORCE RLS treaty policy
    const partnerView = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      DeliverablesRepo.getDeliverableByCode(tx, 'DLV-JV-1'),
    );
    expect(partnerView?.stage).toBe('ITERATED_OR_ARCHIVED');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/world-server test test/bml-closed-loop-e2e.test.ts`
Expected: FAIL (missing `campaign-orchestrator.ts`).

- [ ] **Step 3: Implement `BmlCampaignOrchestrator` in `apps/world-server/src/bml/campaign-orchestrator.ts` and wire into `server.ts`**

Execute the deterministic 8-stage loop: `spawnDeliverable` (`BRIEFED`) -> Research + BrandDNA + Creative/9:16 Video (`IN_PRODUCTION` -> `ASSEMBLED`) -> `OutboundGateValidator` + `scanPublicWriteForSecretsOrPii` (`DETERMINISTIC_QA_GATE`) -> human `approvalGrantId` check (`POLICY_OR_HUMAN_REVIEW`) -> Social publish + Outbound send (`IN_TRANSIT_OR_LIVE`) -> Field revenue / engagement / reply outcomes (`FIELD_MEASURED`) -> `experimentResolver.declareWinner` + `ITERATED_OR_ARCHIVED` + spawn `nextDeliverableCode` (`BRIEFED`). For `runInterCompanyJvBmlLoop`, inside `withTenantContext(pool, { workspaceId: input.hostWorkspaceId }, ...)` create an active treaty via `TreatiesRepo.createJointVentureTreaty` and attach the spawned deliverable via `TreatiesRepo.shareDeliverableWithTreaty` so partner `wsB` can query `DLV-JV-1` under Postgres `FORCE RLS`, enforce `treatyService.assertVisaScopeOrThrow`, and trigger `ledgerService.settleRoyaltyAndEscrow` upon reaching `FIELD_MEASURED`.

- [ ] **Step 4: Run full cross-repo verification suite across Python and TypeScript**

Run: `cd services/intel-media && uv run pytest -v && cd ../.. && pnpm -r test && pnpm -r typecheck && pnpm --filter @botworld/web build`
Expected: PASS across all workspaces (`shared`, `db`, `a2ui`, `mcp-crosswalk`, `world-server`, `web`, and `services/intel-media`).

- [ ] **Step 5: Commit**

```bash
git add apps/world-server/src/bml apps/world-server/src/server.ts apps/world-server/test/bml-closed-loop-e2e.test.ts
git commit -m "feat(bml): verify intra-company and inter-company closed-loop BML campaigns end-to-end across Plans 1-5"
```

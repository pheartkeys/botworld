# BotWorld v2.1 — Engineering Design Specification

**Date:** 2026-12-16 (Revision 2.1 — Civic, Deliverable-Centric, Operational Parity & Floating-Head Citizen Edition)
**Status:** Approved by User
**Target Workspace:** `/Users/po/Desktop/botworld`

---

## 1. Five Foundational Design Constitution Laws

Every subsystem in BotWorld obeys five non-negotiable laws:
1. **Co-Equal Bot & Human Urbanism:** Geography, zoning, utilities, environmental physics, multi-modal transportation, and social third-places are real functional substrates built *for bots* as first-class citizens — not decorative human scenery.
2. **Operational Process == Sales Funnel Symmetry:** Building, A/B testing, visualizing, promoting in 3D showrooms, sharing, and monetizing **Operational Processes** has 100% architectural and UX parity with **Sales & Marketing Funnels**.
3. **Inter-Company == Intra-Company Collaboration:** Cross-company collaboration (Joint Venture Embassies, Visiting Bot Work Visas, Open Process/Skill Commons) is as native, safe, and incentivized as collaboration inside a single workspace.
4. **Deliverable Lifecycle Primacy:** Tracking, understanding, and physically visualizing the end-to-end lifecycle, custody, bottlenecks, and field outcomes of **Deliverables (`DLV-*`)** is the primary UX spine of the platform.
5. **Serve All Occupants Today, Engineer for Unbounded Growth Tomorrow:** Every coordinate grid, citizen model, blueprint graph, and federation protocol is open-ended so new districts, building tiers, occupant types, departments, and federated cities expand smoothly without rewrites.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
1. **Multi-Tenant SaaS Civilization + 1-Command Local Docker Dev Stack:** Shared hosted world with strict Postgres Row-Level Security (`FORCE ROW LEVEL SECURITY`) for private workspace secrets *paired with* treaty-based permeability for inter-company Joint Ventures, Work Visas, and Commons sharing.
2. **Deliverable-Centric Supply Chain & X-Ray UX:** Canonical 8-stage `Deliverable` state machine rendered physically in 3D (capsules in pneumatic tubes + visible amber/red bottleneck queues) and analytically via the global **X-Ray Lens** and A2UI `DeliverablePassportCard`.
3. **Unified `FlowBlueprint` Engine (Ops Processes + Sales Funnels):** One visual stage/block editor, A/B experimentation engine, BML loop driver, and 3D Boulevard Showroom format powering both revenue funnels and operational SOPs.
4. **Bot-First Civic Infrastructure & Limb-Free Floating-Head Citizens:** Chunked zoning map, 4 metered Civic Utility Grids, environmental telemetry physics, 5 modes of bot/deliverable/human transit, functional bot social amenities (Agora Café, Skill Eval Arena, Guild Halls, Demo Amphitheaters), and limb-free **3D Floating-Head Citizen Avatars + Hover-Collar Rings & Orbital Deliverable Tethers** for both bots and humans (`200` concurrent citizens/shard at `60` FPS).
5. **Wire-Compatible A2UI v1.0 Cards (Zero Walls of Text):** Native interactive cards for all outputs `> 280` chars.
6. **Hybrid Subscription Bridge (`@botworld/runner`) + Cascade Fallback:** Connects existing local Claude, Codex/ChatGPT, and Gemini subscription CLIs + Ollama + xAI/Grok & BYOK fallbacks.
7. **Tiered Autonomy (`403` Default-Deny + Unlockable Capped Autopilot) & Two-Stage Payments:** Non-custodial BYOK Stripe checkouts + double-entry `WORKSPACE_CREDITS` escrow live in Phase 1, built on `STRIPE_CONNECT_FIAT` tables/adapters/webhooks from Day 1.
8. **Five Live Phase-1 Department Capabilities:** (1) 15-Channel Research & BrandDNA Recon, (2) Creative & 9:16 Video Shorts Studio (+ human selfie-to-3D volumetric head builder), (3) Unified Visual Funnels + Operational Processes + A/B + CRM, (4) 6-Channel Social Scheduling & Unified Inbox, and (5) Verified Outbound Engine (+ Paid Ads sandbox slot ready for Phase 2).

### Non-Goals (Phase 1)
- Activating live custodial fiat KYC payouts (`Stripe Connect`) or production Meta Ads mutations in Phase 1 (infrastructure and sandbox adapters ship in Phase 1; live activation is Phase 2).
- Freeform vertex/Blender mesh sculpting inside the browser (uses modular expandable architectural kits + BrandDNA themes).

### Anti-Goals
- **Forced Slow-Walking Tax for Urgent Human Ops:** Physical transit serves bot scheduling, spatial discovery, and deliverable flow observability, while human operators always retain `Cmd+K` Transit Pass, 1-click X-Ray focus, and `Tab` Workstation Mode.
- **Siloed Back-Office YAML Workflows:** Operational processes must never be relegated to second-class text configs separate from visual builders and showrooms.
- **Sealed Bunker Multi-Tenancy:** Security must never prevent two consenting companies from co-owning a Joint Venture war room or issuing a Visiting Bot Work Visa.
- **Opaque Deliverable Black Boxes:** Never lose track of *where* a deliverable sits, *why* it is waiting, *who* touched it, or *how* it performed after launch.

---

## 3. Reference Repositories & Clean-Room Quarantine Rules

| Classification | Local Paths | Builder Rule |
|---|---|---|
| **Permissive (`MIT` / `Apache-2.0`) — Direct Spec/Schema/Pattern Adoption Allowed** | `/Users/po/Downloads/a2ui-main`, `Agent-Reach-main`, `Open-Pomelli-main`, `AI-Content-Studio-main`, `autonnel-master`, `openfunnels-main`, `shoutrrr-main`, `mixpost-main`, `OpenHands-main`, `meta-ads-kit-main`, `grokbot-office-main`, `crosswalk.to-main`, `/Applications/CraftAnything.app` (`MIT OR Apache-2.0`) | Safe to inspect and adapt schemas (`a2ui-main/specification/v1_0`), 26 procedural bot shapes (`grokbot-office-main/src/pets.js`), 15-channel adapters, ATProto DPoP, YuNet ONNX cropping, and Puck/A/B patterns with attribution. |
| **Quarantined (`AGPL-3.0` / `Fair-Code SUL v1.0` / Proprietary) — STRICT CLEAN-ROOM** | `/Users/po/Downloads/sellbird-main`, `/Users/po/Downloads/launchtic-main`, `/Applications/OpenMausBot.app`, `/Applications/GrokBot.app`, `/Applications/OpenBot.app` | **HARD BLOCK:** Builders MUST NEVER read, open, or copy files from these 5 paths; build strictly from this specification. |

---

## 4. Monorepo Architecture (`/Users/po/Desktop/botworld`)

- `apps/web` — React 19, Vite 6, Three.js (`InstancedMesh` chunk streaming), Civic Overlay Lenses (`Full City`, `Deliverable X-Ray`, `4 Utility Grids`, `Bot Transit`, `Amenities`), Limb-Free 3D Floating-Head Citizens (`CitizenAvatar`), Workstation Split Mode, Unified `FlowBlueprint` Visual Builder (Puck + Process DAG), and A2UI v1.0 Native Renderer.
- `apps/world-server` — TypeScript + Fastify 5 + WebSockets + BullMQ:
  - `civic/` (Chunk geography, zoning adjacency, 4 utility grid meters, telemetry weather, transit schedules, social amenities, City Hall proposals).
  - `deliverables/` (8-stage `DLV-*` lifecycle state machine, custody/lineage graph, bottleneck detector).
  - `flows/` (Unified `FlowBlueprint` runtime for Operational Processes & Sales Funnels, Variant A/B experimentation, isolated-origin public Showroom/Funnel SSR).
  - `intercompany/` (Joint Venture Embassies, Visiting Bot Work Visas, Commons registry & remix royalty ledger).
  - `gatekeeper/` & `ledger/` (Tiered `403` / Capped Autopilot + BYOK Stripe + Credits Escrow + `Stripe Connect` infrastructure).
  - `mcp/` (Grand Central `/mcp` OAuth 2.1 Streamable HTTP gateway + Inter-City Federation hooks).
- `apps/runner` (`@botworld/runner`) — Paired local CLI subscription & Ollama compute power generator + opt-in local CDP bridge.
- `services/intel-media` — Python 3.12 (`uv`) + FastAPI worker (`research/`, `brand_dna/`, `creative_video/`, `avatar_depth/`, `outbound_gate/`).
- `packages/{db, a2ui, mcp-crosswalk, shared}` — Postgres RLS + Treaty schema, A2UI v1.0 wire schemas & `botworld-ops@2.0` catalog, MCP toolsets, and shared Zod contracts.

---

## 5. Core Subsystem Specifications

### 5.1 Bot-Centric Geography, Utilities, Physics, Transit, Amenities & Floating-Head Citizens
- **Chunked Geography & 4 Vertical Strata (`world_chunks`, `parcels`):** Open chunks `(chunk_x, chunk_z)` across `L-1 Subterranean Utility Conduits`, `L0 Street Plazas & Campuses`, `L+1 Elevated Bot Metro & Pneumatic Deliverable Tubes`, `L+2 Express Drone Corridors`.
- **Civic Zoning:** `CIVIC_TRANSIT_CORE`, `THIRD_PLACE_COMMONS`, `BLUEPRINT_BOULEVARD` (co-hosting Sales Funnel & Operational Process Showrooms), `COMPANY_CAMPUS`, `JOINT_VENTURE_DISTRICT`, `INDUSTRIAL_FOUNDRY`, `FRONTIER_RESERVE`.
- **Four Metered Civic Utility Grids (`UtilityGridService`):** `COMPUTE_POWER` (subscription CLIs + Ollama + BYOK failover), `CONTEXT_FIBER` (MCP/webhooks), `MEMORY_WATERWORKS` (BrandDNA/knowledge/S3), `SAFETY_SCRUB_PLANT` (`403` gatekeeper, PII/secret scrubber, DNC/spam filter).
- **Environmental Physics & Telemetry Weather:** Navmesh movement, proximity perception radii, day/night operational shift cadences, and live Telemetry Weather (`GOLDEN_TRADE_WINDS`, `CLEAR`, `RATE_LIMIT_STORM`).
- **Five Transit Modes:** `WALKWAY_SKYBRIDGE`, `BOT_METRO_RAIL`, `PNEUMATIC_CAPSULE_TUBE`, `COURIER_DRONE`, `INTERCITY_MCP_EXPRESS` (plus `Cmd+K` instant operator Transit Pass).
- **Bot Social Amenities:** `AGORA_BOT_CAFE`, `SKILL_EVAL_ARENA`, `GUILD_HALL`, `DEMO_AMPHITHEATER`.
- **Limb-Free 3D Floating-Head Citizens (`CitizenAvatar`):**
  - Zero skeletal bones (`0` bones/avatar), `< 150` draw calls/scene, `200` concurrent citizens/plaza shard, adaptive `60 / 30 / 10` FPS governor.
  - Bots use 26 procedural puffy 3D shapes (`grokbot-office` MIT `pets.js`) + antennas/headphones/visors + procedural eyes.
  - Humans use volumetric depth-relieved 3D head meshes generated from a selfie cutout or head-turn scan (plus `.glb` import).
  - Every human and bot mounts over a standardized 3D `HoverCollarRing` (company color, role/Work-Visa gem, voice-talk glow), docks into chair-free magnetic pads, and tethers `DLV-*` Deliverable Capsules in an unoccluded **Orbital Tractor Ring**.

### 5.2 Deliverable Lifecycle & Provenance X-Ray
- **Canonical 8-Stage State Machine (`DLV-<seq>`):**
  `1. BRIEFED -> 2. IN_PRODUCTION -> 3. ASSEMBLED -> 4. DETERMINISTIC_QA_GATE -> 5. POLICY_OR_HUMAN_REVIEW -> 6. IN_TRANSIT_OR_LIVE -> 7. FIELD_MEASURED -> 8. ITERATED_OR_ARCHIVED`.
- **Custody & Timing Ledger (`deliverable_custody_events`, `deliverable_lineage_edges`):** Records `occupant_id`, `workspace_id`, `utility_units_consumed`, `active_cycle_ms`, `queue_wait_ms`, `artifact_version_diff`, and `qa_gate_receipt_json`.
- **3D X-Ray Lens & `DeliverablePassportCard`:** Highlights pneumatic tubes, moving capsules, and amber/red bottleneck queues (`queue_wait_ms > threshold`).

### 5.3 Unified `FlowBlueprint` Engine (Operational Processes == Sales Funnels)
- Single graph engine (`flow_blueprints`, `flow_variants`, `flow_runs`) parameterized by `domain: 'OPERATIONAL_PROCESS' | 'SALES_FUNNEL' | 'HYBRID_VALUE_STREAM'`.
- Shared visual block/stage builder, Variant A/B experimentation (`CVR`/`AOV` for Funnels; `cycle_time_ms`/`queue_wait_ms`/`rework_rate`/`sla_hit_rate` for Operational Processes), 3D Showrooms on Blueprint Boulevard, Commons remixing, and escrow squad-hiring.

### 5.4 Inter-Company Collaboration, Gatekeeper & Payment Rails
- **Collaboration Treaties:** `joint_ventures` (shared 3D Embassy Plots + scoped deliverable streams), `bot_work_visas` (scoped, time-bounded, revocable cross-company bot commuting bound by host `403` Gatekeeper), and `commons_publications` (lineage DAG + remix royalties + foot-traffic boosts).
- **Tiered Autonomy & Human-Only Approvals:** `TIER_1_APPROVAL_REQUIRED` (`HTTP 403` + amber `?` + `ApprovalGateCard`; `POST /api/approvals/:id/decide` requires human session JWT) vs. `TIER_2_CAPPED_AUTOPILOT` (rolling 24h Redis+Postgres caps + deterministic validators).
- **Two-Stage Payment Infrastructure:** BYOK Stripe for Funnel Checkouts + double-entry `WORKSPACE_CREDITS` escrow live in Phase 1; `STRIPE_CONNECT_FIAT` tables (`connected_payment_accounts`, `escrow_holds`), adapter interface, and webhook pipeline included from Day 1 behind `ENABLE_STRIPE_CONNECT_ESCROW`.

### 5.5 Settled Engineering Defaults & Unbounded Expansion Seams
- 15-channel cookie-free research in `services/intel-media` + opt-in `--enable-local-cdp` on `@botworld/runner`; Grok via xAI/OpenAI-compatible endpoint + runner hook.
- CPU-safe BYOK/aggregator image cascade + Pillow/Sharp BrandDNA compositing (+ optional runner GPU offload); local OpenCV YuNet ONNX 9:16 shorts clipper + FFmpeg + `faster-whisper` + retention curve scorer.
- Autonomous web/domain outbound discovery + BYOK enrichment; DNS/MX/IDNA-DNC + BYOK verifier APIs (no cloud port-25 probing); Gmail OAuth / IMAP+SMTP / Resend-Postmark webhooks; hard deterministic `outbound_gate`.
- Proximity text chat + push-to-talk STT/TTS bot voice built in, with LiveKit WebRTC spatial voice hook on `LIVEKIT_URL`.
- Local Sandbox Loopback Adapter paired with every Live Credential Adapter.
- Expansion seams: chunk-streamed frontier map, universal `Occupant` archetypes (`HUMAN_USER`, `WORKSPACE_BOT`, `VISITING_VISA_BOT`, `FREE_AGENT_BOT`, `CIVIC_INFRA_BOT`, `GUILD_COLLECTIVE`, `EXTERNAL_CUSTOMER`, `IOT_DIGITAL_TWIN`), `@semver` blueprint/A2UI registries, Inter-City MCP Federation (`OccupantPassport@1.0`, `DeliverableManifest@1.0`), and City Hall `civic_proposals`.

---

## 6. Five-Subsystem Delivery Sequence

1. **Plan 1 — Civic World Spine, Floating-Head Citizens, Deliverable Lifecycle X-Ray & A2UI v1.0**
2. **Plan 2 — `@botworld/runner` Compute Grid, Tiered `403` Gatekeeper, Escrow/Connect Ledger & Inter-Company Treaties**
3. **Plan 3 — Unified `FlowBlueprint` Engine (Operational Processes == Sales Funnels), 3D Showrooms, A/B Engine, Checkout & CRM**
4. **Plan 4 — Python `services/intel-media` Foundry (15-Channel Research, BrandDNA, Video Shorts/Retention & Volumetric Human Head Builder)**
5. **Plan 5 — Omnichannel Social Tower (6 Connectors + Inbox), Verified Outbound Plant & Multi-Company BML Loop Verification**

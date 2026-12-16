# BotWorld Plan 4 (Intel-Media Foundry: 15-Channel Research, BrandDNA, Creative/Video Shorts & Volumetric Head Builder) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and verify the Python 3.12 (`uv`) + FastAPI `services/intel-media` worker and its TypeScript `apps/world-server` orchestration bridge — delivering 15-channel cookie-free research (+ opt-in `@botworld/runner` local CDP relay), Playwright URL-to-`BrandDNA` extraction, CPU-safe Brand-DNA creative & 30-preset photoshoot compositing, OpenCV YuNet ONNX 9:16 shorts clipping + FFmpeg/`faster-whisper` captions + `0-100` retention scoring, and 5-second selfie/scan-to-3D volumetric human floating-head mesh generation advancing 8-stage `Deliverable` (`DLV-*`) capsules.

**Architecture:** `services/intel-media` runs as an isolated Python 3.12 FastAPI worker authenticated by `x-internal-token` and exposing five JSON endpoints (`/internal/research/harvest`, `/internal/brand-dna/extract`, `/internal/creative/render`, `/internal/video/clip-and-score`, `/internal/avatar/depth-mesh`). `apps/world-server` wraps those endpoints behind `IntelMediaClient` and `FoundryDeliverablePipeline`, persisting tenant-scoped rows via Postgres `FORCE ROW LEVEL SECURITY` (`packages/db`), metering `COMPUTE_POWER` and `MEMORY_WATERWORKS` (`UtilityGridService`), gating autonomous spend/publish via `GatekeeperService.authorizeOrThrow`, and advancing `DLV-*` capsules through `DeliverableLifecycleService`.

**Tech Stack:** Python 3.12 (`uv`), FastAPI, Pydantic v2, httpx, Playwright (Chromium), Pillow, OpenCV (`opencv-python-headless` with YuNet ONNX `FaceDetectorYN`), NumPy, `faster-whisper`, `pysubs2`, `pydub`, `trimesh`, FFmpeg/FFprobe, pytest, plus TypeScript 5.8 / Vitest 3 / Fastify 5 / PostgreSQL 16 (`packages/shared`, `packages/db`, `apps/world-server`).

**Spec:** `docs/superpowers/specs/2026-12-16-botworld-design.md`

## Global Constraints

- **Clean-Room Quarantine:** NEVER read, open, or copy any file from `/Users/po/Downloads/sellbird-main`, `/Users/po/Downloads/launchtic-main`, `/Applications/OpenMausBot.app`, `/Applications/GrokBot.app`, or `/Applications/OpenBot.app`.
- **Permissive Reference Attribution:** Builders may inspect `/Users/po/Downloads/Agent-Reach-main` (MIT), `/Users/po/Downloads/Open-Pomelli-main` (MIT), and `/Users/po/Downloads/AI-Content-Studio-main` (MIT), preserving license attribution headers in adapted modules.
- **Multi-Tenant RLS & Artifact Isolation:** Every Postgres table added in `packages/db` requires `workspace_id UUID NOT NULL` with `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` plus `collaboration_treaties` read support; all stored artifacts under `services/intel-media` namespace strictly by `workspace_id`.
- **Cookie-Free Default + Opt-In Runner CDP:** All 15 research channels default to cookie-free public retrieval (or deterministic sandbox mode); cookie-gated channels must never harvest host browser cookies silently and may only relay through `@botworld/runner` when explicitly started with `--enable-local-cdp` and a signed session relay token.
- **CPU-Safe Media Cascade & Subprocess Safety:** Image generation, layout compositing, 9:16 video reframing, and depth-head reconstruction must execute cleanly on CPU without requiring a local GPU (using optional `@botworld/runner` GPU offload only when available); every `ffmpeg`/`ffprobe` invocation must use argument lists (`shell=False`).
- **Limb-Free Floating-Head Avatar Invariant:** Generated volumetric human heads must contain `0` skeletal bones (`zero_bones: true`), crop strictly to head + hover-collar bounds without torso or limb geometry, and emit normalized `[0.0, 1.0]` `depth_grid` values compatible with Plan 1's `buildHumanDepthHeadGeometry(depthGrid, width, height)`.
- **8-Stage Deliverable & A2UI Rule:** Every foundry run spawns or advances a `DLV-*` capsule via `DeliverableLifecycleService`, records `UtilityGridService` consumption, and compiles summaries exceeding `280` characters through `compileAgentOutputToA2ui`.

## Review Focus

- **SSRF / Internal Metadata URL or Non-HTTP Scheme in Harvester or BrandDNA Scraper:** Submitting `http://169.254.169.254/latest/meta-data`, `http://127.0.0.1:5432`, `http://[::1]/`, or `file:///etc/passwd` to `/internal/research/harvest` (`web`) or `/internal/brand-dna/extract` must reject with HTTP `400 UNSAFE_TARGET_URL` before opening any HTTP socket or browser page (`Task 1`, `Task 3`).
- **Cookie-Gated Channel Invoked Without Opt-In Runner CDP Relay:** Requesting a cookie-gated channel (`xiaohongshu`, `boss`, `opencli_site`) without `cdp_relay_url` + signed `cdp_relay_token` must return structured `status: "NEED_LOGIN"` / `code: "CDP_OPT_IN_REQUIRED"` instead of hanging or reading local disk cookies (`Task 2`).
- **Canvas-Only Page or Clashing Brand Palette in Pillow Compositor:** Extracting `BrandDNA` from a script-heavy page with zero inline CSS palette tokens or compositing white copy (`#ffffff`) onto a near-white background (`#fafafa`) must fall back cleanly to valid hex defaults and enforce WCAG `>= 4.5:1` foreground text contrast (`Task 3`, `Task 4`).
- **Silent, Zero-Face, or Already-Vertical Video & Shell Metacharacters in 9:16 Clipper:** Processing a pre-vertical (`1080x1920`), zero-face, or silent video when YuNet ONNX is unavailable must degrade cleanly to centered `1080x1920` crop, clamp `overall_score` and every `predicted_retention_curve` sample to `[0.0, 100.0]`, and pass filenames/styles safely without shell interpolation (`Task 5`).
- **Non-Human / Oversized (>5.5s) / Zero-Face Input in Volumetric Human Head Builder:** Submitting a `> 5.5s` clip, corrupted byte stream, or photo with zero detected faces to `/internal/avatar/depth-mesh` must fail with HTTP `422 INVALID_AVATAR_SOURCE`, while valid inputs always return `zero_bones: true` and `len(depth_grid) == width * height` clamped in `[0.0, 1.0]` (`Task 6`).

---

## File Structure

```text
botworld/
├── packages/
│   ├── shared/src/intel-media.ts                               # Zod contracts mirroring all 5 /internal/* endpoints + BrandDNA + DepthHead
│   └── db/
│       ├── migrations/0004_intel_media_rls.sql                 # brand_dna_profiles, creative_assets, avatar_depth_meshes + FORCE RLS
│       └── src/repositories/intel-media-repo.ts                # Tenant-scoped CRUD for BrandDNA, CreativeAsset, AvatarDepthMesh
├── services/intel-media/
│   ├── pyproject.toml                                          # Python >=3.12, uv, FastAPI, Pydantic v2, Playwright, Pillow, OpenCV, faster-whisper, trimesh
│   ├── uv.lock
│   ├── src/intel_media/
│   │   ├── __init__.py
│   │   ├── config.py                                           # IntelMediaSettings (env + sandbox/timeout/model paths)
│   │   ├── models.py                                           # Pydantic v2 request/response contracts & 15 channel enums
│   │   ├── security.py                                         # x-internal-token auth, validate_safe_public_url (SSRF), text sanitizer
│   │   ├── storage.py                                          # Workspace-namespaced ArtifactStore (local disk + s3:// URI mapping)
│   │   ├── app.py                                              # FastAPI factory create_app(settings) + exception handlers
│   │   ├── research/
│   │   │   ├── base.py                                         # ResearchChannel ABC, ChannelError, ChannelResult
│   │   │   ├── cdp_relay.py                                    # Opt-in @botworld/runner local CDP relay HTTP client
│   │   │   ├── channels.py                                     # All 15 channels (web, github, reddit, twitter, youtube, linkedin, instagram, facebook, bilibili, xiaohongshu, xiaoyuzhou, xueqiu, v2ex, boss, opencli_site)
│   │   │   ├── harvester.py                                    # ResearchHarvester orchestrator + deduplication
│   │   │   └── router.py                                       # POST /internal/research/harvest
│   │   ├── brand_dna/
│   │   │   ├── scraper.py                                      # PlaywrightBrandScraper (DOM palette/fonts/logo/copy + viewport PNG)
│   │   │   ├── extractor.py                                    # BrandDnaExtractor (vision/text cascade + deterministic offline fallback)
│   │   │   └── router.py                                       # POST /internal/brand-dna/extract
│   │   ├── creative_video/
│   │   │   ├── providers.py                                    # ImageProviderCascade (Runner GPU -> Imagen -> gpt-image-1 -> Flux -> MuAPI -> CPU fallback)
│   │   │   ├── presets.py                                      # 8 platform formats + 30 AI Photo Studio presets (6x5)
│   │   │   ├── compositor.py                                   # WCAG contrast guard + Pillow 9-grid BrandDNA layout compositor
│   │   │   ├── creative_service.py                             # CreativeRenderService
│   │   │   ├── retention.py                                    # 0-100 second-by-second retention curve & hook/pacing/audio scorer
│   │   │   ├── shorts_clipper.py                               # OpenCV YuNet ONNX 9:16 reframer + FFmpeg/faster-whisper captions
│   │   │   └── router.py                                       # POST /internal/creative/render & POST /internal/video/clip-and-score
│   │   └── avatar_depth/
│   │       ├── depth_builder.py                                # VolumetricHeadBuilder (<=5.5s scan/selfie -> depth_grid JSON + limb-free .glb)
│   │       └── router.py                                       # POST /internal/avatar/depth-mesh
│   └── tests/
│       ├── test_security_and_app.py
│       ├── test_research_15_channels.py
│       ├── test_brand_dna.py
│       ├── test_creative_compositor.py
│       ├── test_video_shorts_retention.py
│       └── test_avatar_depth_head.py
└── apps/world-server/
    ├── src/intel-media/
    │   ├── client.ts                                           # IntelMediaClient (typed HTTP bridge to FastAPI worker)
    │   └── foundry-pipeline.ts                                 # FoundryDeliverablePipeline (UtilityGrid + Gatekeeper + DLV-* 8-stage progression + A2UI)
    ├── src/routes/intel-media.ts                               # /api/intel/* & /api/avatars/depth-head routes
    └── test/intel-media-foundry.test.ts
```

---

### Task 1: Python 3.12 (`uv`) `services/intel-media` Skeleton, Security/SSRF Guard, Workspace Artifact Store & Shared Contracts

**Files:**
- Create: `packages/shared/src/intel-media.ts`
- Modify: `packages/shared/src/index.ts`
- Create: `services/intel-media/pyproject.toml`
- Create: `services/intel-media/src/intel_media/__init__.py`, `services/intel-media/src/intel_media/config.py`, `services/intel-media/src/intel_media/models.py`, `services/intel-media/src/intel_media/security.py`, `services/intel-media/src/intel_media/storage.py`, `services/intel-media/src/intel_media/app.py`
- Test: `services/intel-media/tests/test_security_and_app.py`

**Interfaces:**
- Consumes: Plan 1 `@botworld/shared` (`CitizenAvatarSpec`, `DeliverableStage`)
- Produces:
  - `packages/shared/src/intel-media.ts`: `RESEARCH_CHANNELS` (`15`), `CREATIVE_FORMATS` (`8`), `BrandDnaProfileSchema`, `ResearchHarvestRequestSchema`, `ResearchHarvestResponseSchema`, `CreativeRenderRequestSchema`, `CreativeRenderResponseSchema`, `VideoClipAndScoreRequestSchema`, `VideoClipAndScoreResponseSchema`, `AvatarDepthMeshResponseSchema`
  - Python `IntelMediaSettings`, `ArtifactStore`, `validate_safe_public_url(url: str, *, allow_private_in_test: bool = False) -> str`, `UnsafeTargetUrlError`, `create_app(settings: IntelMediaSettings | None = None) -> FastAPI`

- [ ] **Step 1: Write failing security, SSRF, auth, and storage tests in `services/intel-media/tests/test_security_and_app.py`**

*(Includes Review Focus #1: blocks SSRF to loopback, link-local metadata IP, IPv6 `::1`, and `file://` schemes.)*

```python
import pytest
from fastapi.testclient import TestClient

from intel_media.app import create_app
from intel_media.config import IntelMediaSettings
from intel_media.models import RESEARCH_CHANNELS
from intel_media.security import UnsafeTargetUrlError, validate_safe_public_url
from intel_media.storage import ArtifactStore


def test_blocks_ssrf_loopback_metadata_ipv6_and_file_schemes():
    assert len(RESEARCH_CHANNELS) == 15
    bad_urls = [
        "http://169.254.169.254/latest/meta-data",
        "http://127.0.0.1:5432/",
        "http://[::1]:8080/admin",
        "http://10.0.0.5/internal",
        "file:///etc/passwd",
        "javascript:alert(1)",
    ]
    for bad in bad_urls:
        with pytest.raises(UnsafeTargetUrlError):
            validate_safe_public_url(bad)

    assert validate_safe_public_url("https://example.com/pricing?ref=1") == "https://example.com/pricing?ref=1"


def test_requires_internal_token_and_isolates_workspace_artifacts(tmp_path):
    settings = IntelMediaSettings(
        internal_token="sec-test-token",
        sandbox_mode=True,
        artifact_dir=str(tmp_path),
    )
    client = TestClient(create_app(settings))
    assert client.get("/healthz").status_code == 200

    # Protected internal route rejects missing/wrong token
    res = client.post("/internal/research/harvest", json={"workspace_id": "ws-1", "channel": "web", "query": "ai"})
    assert res.status_code == 401

    store = ArtifactStore(base_dir=tmp_path)
    uri = store.put_bytes("ws-alpha", "brand/logo.png", b"PNGDATA", "image/png")
    assert uri == "s3://botworld-artifacts/ws-alpha/brand/logo.png"
    assert store.get_bytes(uri) == b"PNGDATA"
    with pytest.raises(ValueError):
        store.put_bytes("ws-alpha", "../../etc/passwd", b"x", "text/plain")
```

- [ ] **Step 2: Create `services/intel-media/pyproject.toml` and run pytest to verify it fails**

Run: `cd /Users/po/Desktop/botworld/.worktrees/wt-plans-4-5/services/intel-media && uv sync --all-extras && uv run pytest tests/test_security_and_app.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'intel_media'`.

- [ ] **Step 3: Implement `packages/shared/src/intel-media.ts` and `services/intel-media/src/intel_media/{config,models,security,storage,app}.py`**

Pin `RESEARCH_CHANNELS = ("web", "github", "reddit", "twitter", "youtube", "linkedin", "instagram", "facebook", "bilibili", "xiaohongshu", "xiaoyuzhou", "xueqiu", "v2ex", "boss", "opencli_site")`. In `validate_safe_public_url`, parse `urllib.parse.urlsplit`, allow only `http`/`https`, resolve hostnames via `socket.getaddrinfo` (unless IP literal), and reject any `ipaddress.ip_address` that is `is_private`, `is_loopback`, `is_link_local`, `is_multicast`, `is_reserved`, or `is_unspecified`. In `ArtifactStore`, validate single-workspace relative keys (`PurePosixPath` traversal guard rejecting `..` or leading `/`). Expose `/healthz` unauthenticated and enforce `x-internal-token` dependency on `/internal/*`.

- [ ] **Step 4: Run pytest and TypeScript checks to verify they pass**

Run: `cd /Users/po/Desktop/botworld/.worktrees/wt-plans-4-5/services/intel-media && uv run pytest tests/test_security_and_app.py -v && cd ../.. && pnpm --filter @botworld/shared typecheck`
Expected: PASS (`2 passed`, TS typecheck clean).

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/intel-media.ts packages/shared/src/index.ts services/intel-media/pyproject.toml services/intel-media/uv.lock services/intel-media/src/intel_media/__init__.py services/intel-media/src/intel_media/config.py services/intel-media/src/intel_media/models.py services/intel-media/src/intel_media/security.py services/intel-media/src/intel_media/storage.py services/intel-media/src/intel_media/app.py services/intel-media/tests/test_security_and_app.py
git commit -m "feat(intel-media): scaffold Python 3.12 uv FastAPI worker, SSRF guard, artifact store, and shared contracts"
```

---

### Task 2: 15-Channel Research Harvester (Cookie-Free Adapters + Opt-In `@botworld/runner` Local CDP Relay)

**Files:**
- Create: `services/intel-media/src/intel_media/research/__init__.py`, `services/intel-media/src/intel_media/research/base.py`, `services/intel-media/src/intel_media/research/cdp_relay.py`, `services/intel-media/src/intel_media/research/channels.py`, `services/intel-media/src/intel_media/research/harvester.py`, `services/intel-media/src/intel_media/research/router.py`
- Modify: `services/intel-media/src/intel_media/app.py` (include `research.router`)
- Test: `services/intel-media/tests/test_research_15_channels.py`

**Interfaces:**
- Consumes: `IntelMediaSettings`, `ResearchHarvestRequest`, `ResearchHarvestResponse`, `ResearchItem`, `validate_safe_public_url`, `sanitize_untrusted_text`
- Produces:
  - `CHANNEL_REGISTRY: dict[str, ResearchChannel]` covering all `15` channels
  - `RunnerCdpRelayClient.fetch_via_runner(relay_url: str, relay_token: str, channel: str, action: str, params: dict) -> list[dict]`
  - `ResearchHarvester.harvest(req: ResearchHarvestRequest) -> ResearchHarvestResponse`
  - HTTP `POST /internal/research/harvest`

- [ ] **Step 1: Write failing tests for all 15 channels, cookie-free retrieval, opt-in runner CDP relay, and fail-closed `NEED_LOGIN` in `services/intel-media/tests/test_research_15_channels.py`**

*(Includes Review Focus #2: cookie-gated channels return `NEED_LOGIN` / `CDP_OPT_IN_REQUIRED` without `cdp_relay_url` + token, and succeed when relayed via opt-in `@botworld/runner` CDP.)*

```python
import httpx
import pytest
from fastapi.testclient import TestClient

from intel_media.app import create_app
from intel_media.config import IntelMediaSettings
from intel_media.models import RESEARCH_CHANNELS
from intel_media.research.channels import CHANNEL_REGISTRY


def test_all_15_channels_registered_and_cookie_free_web_github_reddit_work_in_sandbox():
    assert tuple(CHANNEL_REGISTRY.keys()) == RESEARCH_CHANNELS
    client = TestClient(create_app(IntelMediaSettings(internal_token="tok", sandbox_mode=True)))

    for ch in ("web", "github", "reddit", "twitter", "youtube", "bilibili", "xiaoyuzhou", "xueqiu", "v2ex"):
        res = client.post(
            "/internal/research/harvest",
            headers={"x-internal-token": "tok"},
            json={"workspace_id": "ws-1", "channel": ch, "query": "autonomous outbound", "limit": 2},
        )
        assert res.status_code == 200
        body = res.json()
        assert body["channel"] == ch
        assert body["status"] == "OK"
        assert len(body["items"]) >= 1
        assert body["items"][0]["access_mode"] == "sandbox"


def test_cookie_gated_channel_requires_opt_in_cdp_relay_and_succeeds_with_runner_relay(monkeypatch):
    # Disable sandbox fallback to verify live fail-closed behavior on cookie-gated channel
    client = TestClient(create_app(IntelMediaSettings(internal_token="tok", sandbox_mode=False)))

    # Without opt-in runner CDP relay -> structured NEED_LOGIN
    blocked = client.post(
        "/internal/research/harvest",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "channel": "xiaohongshu", "query": "b2b growth"},
    )
    assert blocked.status_code == 200
    assert blocked.json()["status"] == "NEED_LOGIN"
    assert blocked.json()["error_code"] == "CDP_OPT_IN_REQUIRED"

    # SSRF target on web channel still rejected with 400 UNSAFE_TARGET_URL
    ssrf = client.post(
        "/internal/research/harvest",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "channel": "web", "target_url": "http://169.254.169.254/latest"},
    )
    assert ssrf.status_code == 400
    assert ssrf.json()["detail"]["code"] == "UNSAFE_TARGET_URL"

    # With opt-in runner CDP relay -> relays via signed token cleanly
    def mock_post(url, json=None, headers=None, timeout=None):
        assert headers["authorization"] == "Bearer runner-cdp-jwt"
        return httpx.Response(
            200,
            json={"items": [{"url": "https://xiaohongshu.com/explore/1", "title": "SaaS Launch Playbook", "summary": "Top hooks"}]},
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", lambda self, *a, **kw: _async_val(mock_post(*a, **kw)))
    relayed = client.post(
        "/internal/research/harvest",
        headers={"x-internal-token": "tok"},
        json={
            "workspace_id": "ws-1",
            "channel": "xiaohongshu",
            "query": "saas hooks",
            "cdp_relay_url": "https://runner-relay.local/cdp/exec",
            "cdp_relay_token": "runner-cdp-jwt",
        },
    )
    assert relayed.status_code == 200
    assert relayed.json()["status"] == "OK"
    assert relayed.json()["items"][0]["access_mode"] == "runner_cdp"


async def _async_val(v):
    return v
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /Users/po/Desktop/botworld/.worktrees/wt-plans-4-5/services/intel-media && uv run pytest tests/test_research_15_channels.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'intel_media.research'`.

- [ ] **Step 3: Implement `ResearchChannel` ABC, `RunnerCdpRelayClient`, all 15 channel adapters (attributing `Agent-Reach` MIT), `ResearchHarvester`, and `/internal/research/harvest` router**

Group the 15 channels cleanly by access strategy using table-driven helpers (no duplicated channel boilerplate):
- Public HTTP/JSON/RSS/oEmbed cookie-free adapters: `web` (HTML readability + `validate_safe_public_url`), `github` (GitHub REST/search API), `reddit` (public `.json` feed), `twitter` (xReach / syndication / RSS fallback + CDP relay), `youtube` (oEmbed + transcript/yt-dlp metadata), `bilibili` (public search/view API), `xiaoyuzhou` (episode metadata parser), `xueqiu` (public quote/timeline + CDP), `v2ex` (v2ex public JSON `/api/`), `linkedin` / `instagram` / `facebook` (public web/oEmbed probe first, falling back to `NEED_LOGIN` if login-walled without `cdp_relay_url`).
- Session/CDP-first channels: `xiaohongshu`, `boss`, `opencli_site` — immediately return `ChannelResult(status="NEED_LOGIN", error_code="CDP_OPT_IN_REQUIRED")` when `sandbox_mode=False` and `cdp_relay_url` / `cdp_relay_token` are missing. Validate `cdp_relay_url` scheme (`https` or loopback runner endpoint explicitly whitelisted in `settings.allowed_relay_hosts`).

- [ ] **Step 4: Run test to verify it passes**

Run: `cd /Users/po/Desktop/botworld/.worktrees/wt-plans-4-5/services/intel-media && uv run pytest tests/test_research_15_channels.py -v`
Expected: PASS (`2 passed`).

- [ ] **Step 5: Commit**

```bash
git add services/intel-media/src/intel_media/research services/intel-media/src/intel_media/app.py services/intel-media/tests/test_research_15_channels.py
git commit -m "feat(research): add 15-channel cookie-free harvester and opt-in runner CDP relay"
```

---

### Task 3: Playwright URL-to-`BrandDNA` Extractor

**Files:**
- Create: `services/intel-media/src/intel_media/brand_dna/__init__.py`, `services/intel-media/src/intel_media/brand_dna/scraper.py`, `services/intel-media/src/intel_media/brand_dna/extractor.py`, `services/intel-media/src/intel_media/brand_dna/router.py`
- Modify: `services/intel-media/src/intel_media/app.py` (include `brand_dna.router`)
- Test: `services/intel-media/tests/test_brand_dna.py`

**Interfaces:**
- Consumes: `IntelMediaSettings`, `ArtifactStore`, `validate_safe_public_url`, `BrandDnaExtractRequest`, `BrandDnaProfile`
- Produces:
  - `ScrapedBrandPage` dataclass (`url`, `title`, `meta_description`, `headings`, `body_excerpt`, `css_colors`, `fonts`, `logo_url`, `screenshot_png`)
  - `PlaywrightBrandScraper.scrape_url(url: str) -> ScrapedBrandPage`
  - `BrandDnaExtractor.extract(req: BrandDnaExtractRequest) -> BrandDnaProfile`
  - HTTP `POST /internal/brand-dna/extract`

- [ ] **Step 1: Write failing tests for URL scraping, BrandDNA synthesis, SSRF block, and empty-CSS fallback in `services/intel-media/tests/test_brand_dna.py`**

*(Includes Review Focus #1 SSRF check on brand URL + Review Focus #3: zero-CSS canvas SPA falls back cleanly to valid hex colors and fonts.)*

```python
from fastapi.testclient import TestClient

from intel_media.app import create_app
from intel_media.brand_dna.scraper import PlaywrightBrandScraper, ScrapedBrandPage
from intel_media.config import IntelMediaSettings


def test_extracts_brand_dna_from_scraped_dom_and_stores_screenshot(tmp_path, monkeypatch):
    async def fake_scrape(self, url: str) -> ScrapedBrandPage:
        return ScrapedBrandPage(
            url=url,
            title="Acme Flow — Automated Ops",
            meta_description="Turn manual SOPs into measurable deliverables.",
            headings=["Ship Ops 3x Faster", "Trusted by 400 Teams"],
            body_excerpt="Visual operational processes and funnel testing in one platform.",
            css_colors=["#0f172a", "#38bdf8", "#f59e0b"],
            fonts=["Inter", "JetBrains Mono"],
            logo_url="https://acme.example/logo.svg",
            screenshot_png=b"\x89PNG\r\n\x1a\nMOCK",
        )

    monkeypatch.setattr(PlaywrightBrandScraper, "scrape_url", fake_scrape)
    client = TestClient(create_app(IntelMediaSettings(internal_token="tok", sandbox_mode=True, artifact_dir=str(tmp_path))))

    res = client.post(
        "/internal/brand-dna/extract",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "url": "https://acme.example"},
    )
    assert res.status_code == 200
    dna = res.json()
    assert dna["brand_name"] == "Acme Flow"
    assert dna["primary_colors"] == ["#0f172a", "#38bdf8"]
    assert dna["fonts"] == ["Inter", "JetBrains Mono"]
    assert dna["screenshot_url"].startswith("s3://botworld-artifacts/ws-1/brand-dna/")
    assert len(dna["key_messages"]) >= 2


def test_canvas_spa_with_no_css_colors_falls_back_to_valid_hex_defaults_and_blocks_ssrf(tmp_path, monkeypatch):
    async def empty_scrape(self, url: str) -> ScrapedBrandPage:
        return ScrapedBrandPage(
            url=url,
            title="",
            meta_description="",
            headings=[],
            body_excerpt="",
            css_colors=[],
            fonts=[],
            logo_url=None,
            screenshot_png=b"\x89PNG\r\n\x1a\nMOCK",
        )

    monkeypatch.setattr(PlaywrightBrandScraper, "scrape_url", empty_scrape)
    client = TestClient(create_app(IntelMediaSettings(internal_token="tok", sandbox_mode=True, artifact_dir=str(tmp_path))))

    ssrf = client.post(
        "/internal/brand-dna/extract",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "url": "http://127.0.0.1:9000/secret"},
    )
    assert ssrf.status_code == 400

    res = client.post(
        "/internal/brand-dna/extract",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "url": "https://canvas-only.example"},
    )
    assert res.status_code == 200
    dna = res.json()
    assert all(c.startswith("#") and len(c) == 7 for c in dna["primary_colors"])
    assert len(dna["fonts"]) >= 1
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /Users/po/Desktop/botworld/.worktrees/wt-plans-4-5/services/intel-media && uv run pytest tests/test_brand_dna.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'intel_media.brand_dna'`.

- [ ] **Step 3: Implement `PlaywrightBrandScraper`, `BrandDnaExtractor` (attributing `Open-Pomelli` MIT schema), and `/internal/brand-dna/extract` router**

In `PlaywrightBrandScraper.scrape_url`, validate `url` via `validate_safe_public_url` first, launch headless Chromium with `playwright.async_api` (blocking any sub-requests resolving to private IPs), evaluate `getComputedStyle` + `<meta>` + `h1/h2` + `<img>`/`<svg>` logo heuristics + `1280x720` viewport screenshot. In `BrandDnaExtractor`, merge DOM palette/fonts with optional BYOK/MuAPI vision synthesis when API key configured, normalizing all colors to `#RRGGBB` and falling back to `["#0f172a", "#2563eb"]` and `["Inter"]` on empty canvas pages.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd /Users/po/Desktop/botworld/.worktrees/wt-plans-4-5/services/intel-media && uv run pytest tests/test_brand_dna.py -v`
Expected: PASS (`2 passed`).

- [ ] **Step 5: Commit**

```bash
git add services/intel-media/src/intel_media/brand_dna services/intel-media/src/intel_media/app.py services/intel-media/tests/test_brand_dna.py
git commit -m "feat(brand-dna): add Playwright URL-to-BrandDNA scraper and palette/tone extractor"
```

---

### Task 4: CPU-Safe Brand-DNA Creative & 30-Preset Photo Studio Cascade (`Pillow` Compositor + Optional Runner GPU Offload)

**Files:**
- Create: `services/intel-media/src/intel_media/creative_video/__init__.py`, `services/intel-media/src/intel_media/creative_video/presets.py`, `services/intel-media/src/intel_media/creative_video/providers.py`, `services/intel-media/src/intel_media/creative_video/compositor.py`, `services/intel-media/src/intel_media/creative_video/creative_service.py`, `services/intel-media/src/intel_media/creative_video/router.py`
- Modify: `services/intel-media/src/intel_media/app.py` (include `creative_video.router`)
- Test: `services/intel-media/tests/test_creative_compositor.py`

**Interfaces:**
- Consumes: `IntelMediaSettings`, `ArtifactStore`, `BrandDnaProfile`, `CreativeRenderRequest`, `CreativeRenderResponse`
- Produces:
  - `CREATIVE_FORMAT_SPECS` (`8` platform formats: `instagram_feed`, `instagram_story`, `linkedin_post`, `facebook_ad`, `x_post`, `web_banner`, `email_header`, `youtube_thumbnail`)
  - `PHOTO_STUDIO_PRESETS` (`30` presets across `6` categories × `5` styles)
  - `ImageProviderCascade`: `generate(prompt: str, width: int, height: int, prefer_runner_gpu: bool, runner_gpu_url: str | None) -> tuple[bytes, str]`
  - `wcag_contrast_ratio(hex_a: str, hex_b: str) -> float`
  - `compose_branded_creative(...) -> bytes`
  - `CreativeRenderService.render(req: CreativeRenderRequest) -> CreativeRenderResponse`
  - HTTP `POST /internal/creative/render`

- [ ] **Step 1: Write failing tests for cascade fallback, 30 photo presets, 8 platform sizes, and WCAG `>= 4.5:1` contrast in `services/intel-media/tests/test_creative_compositor.py`**

*(Includes Review Focus #3: enforces WCAG `>= 4.5:1` readable foreground color when brand palette or white text clashes with light background.)*

```python
import io
from fastapi.testclient import TestClient
from PIL import Image

from intel_media.app import create_app
from intel_media.config import IntelMediaSettings
from intel_media.creative_video.compositor import pick_readable_text_color, wcag_contrast_ratio
from intel_media.creative_video.presets import CREATIVE_FORMAT_SPECS, PHOTO_STUDIO_PRESETS


def test_presets_and_wcag_contrast_guard():
    assert len(CREATIVE_FORMAT_SPECS) == 8
    assert len(PHOTO_STUDIO_PRESETS) == 30
    assert CREATIVE_FORMAT_SPECS["instagram_story"].width == 1080
    assert CREATIVE_FORMAT_SPECS["instagram_story"].height == 1920

    # White text on near-white background must automatically flip to dark ink (>= 4.5:1)
    safe_fg = pick_readable_text_color("#fafafa", preferred_hex="#ffffff")
    assert wcag_contrast_ratio(safe_fg, "#fafafa") >= 4.5


def test_renders_branded_creative_on_cpu_cascade_with_exact_platform_dimensions(tmp_path):
    client = TestClient(create_app(IntelMediaSettings(internal_token="tok", sandbox_mode=True, artifact_dir=str(tmp_path))))
    res = client.post(
        "/internal/creative/render",
        headers={"x-internal-token": "tok"},
        json={
            "workspace_id": "ws-1",
            "mode": "PHOTO_STUDIO",
            "format_id": "instagram_story",
            "photo_style_id": "studio_clean_marble",
            "prefer_runner_gpu": True,  # no GPU online -> falls back cleanly to CPU cascade
            "brand_dna": {
                "url": "https://acme.example",
                "brand_name": "Acme Flow",
                "primary_colors": ["#fafafa", "#38bdf8"],
                "secondary_colors": ["#0f172a"],
                "fonts": ["Inter"],
                "tone_of_voice": "Direct",
                "key_messages": ["Zero manual handoffs"],
            },
            "headline": "Ship Ops 3x Faster",
            "cta": "Run Audit",
            "grid_position": "bottom_left",
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["provider_used"] == "CPU_SYNTHETIC_FALLBACK"
    assert body["width"] == 1080 and body["height"] == 1920
    raw = (tmp_path / "ws-1" / body["image_url"].split("ws-1/", 1)[1]).read_bytes()
    img = Image.open(io.BytesIO(raw))
    assert img.size == (1080, 1920)
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /Users/po/Desktop/botworld/.worktrees/wt-plans-4-5/services/intel-media && uv run pytest tests/test_creative_compositor.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'intel_media.creative_video'`.

- [ ] **Step 3: Implement `presets.py`, `providers.py`, `compositor.py`, `creative_service.py`, and `/internal/creative/render`**

Define provider cascade order `RUNNER_LOCAL_GPU` -> `IMAGEN` -> `OPENAI_GPT_IMAGE_1` -> `FLUX` -> `MUAPI` -> `CPU_SYNTHETIC_FALLBACK`, swallowing timeout/missing-key errors on higher tiers and logging `provider_used`. In `compositor.py`, composite gradient/photo base, contrast-checked 9-position (`top_left`..`bottom_right`) typography band + CTA pill on CPU using Python `Pillow` (`Image`, `ImageDraw`, `ImageFont.load_default()` — with Sharp left optional for Node preview thumbnails in `apps/world-server`).

- [ ] **Step 4: Run test to verify it passes**

Run: `cd /Users/po/Desktop/botworld/.worktrees/wt-plans-4-5/services/intel-media && uv run pytest tests/test_creative_compositor.py -v`
Expected: PASS (`2 passed`).

- [ ] **Step 5: Commit**

```bash
git add services/intel-media/src/intel_media/creative_video services/intel-media/src/intel_media/app.py services/intel-media/tests/test_creative_compositor.py
git commit -m "feat(creative): add CPU-safe BrandDNA creative cascade, 30 photo presets, and WCAG Pillow compositor"
```

---

### Task 5: OpenCV YuNet ONNX 9:16 Shorts Clipper, FFmpeg/`faster-whisper` Captions & `0-100` Retention Curve Scorer

**Files:**
- Create: `services/intel-media/src/intel_media/creative_video/retention.py`, `services/intel-media/src/intel_media/creative_video/shorts_clipper.py`
- Modify: `services/intel-media/src/intel_media/creative_video/router.py` (add `POST /internal/video/clip-and-score`)
- Test: `services/intel-media/tests/test_video_shorts_retention.py`

**Interfaces:**
- Consumes: `IntelMediaSettings`, `ArtifactStore`, `VideoClipAndScoreRequest`, `VideoClipAndScoreResponse`
- Produces:
  - `compute_retention_curve(duration_sec: float, audio_rms: list[float], visual_motion: list[float], face_hook_ratio: float, words_per_sec: float) -> tuple[list[RetentionPoint], float]`
  - `ShortsClipperService.clip_and_score(req: VideoClipAndScoreRequest, source_bytes: bytes) -> VideoClipAndScoreResponse`
  - HTTP `POST /internal/video/clip-and-score`

- [ ] **Step 1: Write failing tests for 9:16 YuNet/fallback cropping, captions, `0-100` retention curve bounds, and subprocess safety in `services/intel-media/tests/test_video_shorts_retention.py`**

*(Includes Review Focus #4: silent/zero-face/pre-vertical video crops cleanly without YuNet ONNX crash, scores clamp strictly in `[0.0, 100.0]`, and malicious `caption_style` or filename strings cannot execute shell commands.)*

```python
import shutil
import subprocess
import cv2
import pytest
from fastapi.testclient import TestClient

from intel_media.app import create_app
from intel_media.config import IntelMediaSettings
from intel_media.creative_video.retention import compute_retention_curve


def _make_test_mp4(path, width: int, height: int, silent: bool = False):
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", f"testsrc=duration=3:size={width}x{height}:rate=24"]
    if not silent:
        cmd += ["-f", "lavfi", "-i", "sine=frequency=440:duration=3"]
    cmd += ["-c:v", "libx264", "-pix_fmt", "yuv420p", str(path)]
    subprocess.run(cmd, check=True)


def test_retention_curve_clamps_0_to_100_and_rewards_strong_hook():
    curve_hi, score_hi = compute_retention_curve(
        duration_sec=5.0,
        audio_rms=[0.95, 0.85, 0.80, 0.70, 0.65],
        visual_motion=[0.9, 0.6, 0.5, 0.5, 0.4],
        face_hook_ratio=1.0,
        words_per_sec=2.8,
    )
    curve_lo, score_lo = compute_retention_curve(
        duration_sec=5.0,
        audio_rms=[0.0, 0.0, 0.0, 0.0, 0.0],
        visual_motion=[0.0, 0.0, 0.0, 0.0, 0.0],
        face_hook_ratio=0.0,
        words_per_sec=0.0,
    )
    assert 0.0 <= score_lo < score_hi <= 100.0
    assert all(0.0 <= p.retention_pct <= 100.0 for p in curve_hi + curve_lo)
    assert len(curve_hi) == 5


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg binary required for media encode test")
def test_clips_16_by_9_and_silent_vertical_videos_to_1080x1920_without_yunet_file(tmp_path):
    src = tmp_path / "landscape.mp4"
    _make_test_mp4(src, 1280, 720, silent=True)

    store_dir = tmp_path / "store"
    settings = IntelMediaSettings(
        internal_token="tok",
        sandbox_mode=True,
        artifact_dir=str(store_dir),
        yunet_model_path=str(tmp_path / "missing_yunet.onnx"),  # triggers graceful fallback
    )
    client = TestClient(create_app(settings))
    from intel_media.storage import ArtifactStore

    src_uri = ArtifactStore(store_dir).put_bytes("ws-1", "raw/landscape.mp4", src.read_bytes(), "video/mp4")

    res = client.post(
        "/internal/video/clip-and-score",
        headers={"x-internal-token": "tok"},
        json={
            "workspace_id": "ws-1",
            "source_video_url": src_uri,
            "start_sec": 0.0,
            "end_sec": 2.5,
            "caption_style": "bold_amber;rm -rf /",
            "transcript_words": [{"word": "Ship", "start": 0.1, "end": 0.5}, {"word": "faster", "start": 0.6, "end": 1.1}],
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert 0.0 <= body["overall_score"] <= 100.0
    assert body["width"] == 1080 and body["height"] == 1920
    assert len(body["captions"]) >= 1

    out_file = store_dir / "ws-1" / body["clip_video_url"].split("ws-1/", 1)[1]
    cap = cv2.VideoCapture(str(out_file))
    assert int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)) == 1080
    assert int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)) == 1920
    cap.release()
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /Users/po/Desktop/botworld/.worktrees/wt-plans-4-5/services/intel-media && uv run pytest tests/test_video_shorts_retention.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'intel_media.creative_video.retention'`.

- [ ] **Step 3: Implement `retention.py` and `shorts_clipper.py` (attributing `AI-Content-Studio` MIT YuNet & multimodal scoring pattern) and wire `/internal/video/clip-and-score`**

Use `cv2.FaceDetectorYN.create(yunet_model_path, "", (320, 320), 0.7)` when the ONNX file exists, falling back cleanly to median center crop when missing or `0` faces found. Transcribe via `faster_whisper.WhisperModel` when `transcript_words` is omitted and model enabled, otherwise consume provided/empty word segments and render `.ass` subtitles via `pysubs2` burned in with `subprocess.run(["ffmpeg", ...], shell=False)` (whitelist `caption_style` enum values). Compute second-by-second retention curve `[0.0, 100.0]` combining hook presence (`<= 3s`), audio RMS (`0.65`), visual cut/motion (`0.35`), and dead-air decay.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd /Users/po/Desktop/botworld/.worktrees/wt-plans-4-5/services/intel-media && uv run pytest tests/test_video_shorts_retention.py -v`
Expected: PASS (`2 passed`).

- [ ] **Step 5: Commit**

```bash
git add services/intel-media/src/intel_media/creative_video/retention.py services/intel-media/src/intel_media/creative_video/shorts_clipper.py services/intel-media/src/intel_media/creative_video/router.py services/intel-media/tests/test_video_shorts_retention.py
git commit -m "feat(video): add OpenCV YuNet 9:16 shorts clipper, FFmpeg/faster-whisper captions, and 0-100 retention scorer"
```

---

### Task 6: 5-Second Selfie/Scan-to-3D Volumetric Human Floating-Head Depth-Mesh Builder

**Files:**
- Create: `services/intel-media/src/intel_media/avatar_depth/__init__.py`, `services/intel-media/src/intel_media/avatar_depth/depth_builder.py`, `services/intel-media/src/intel_media/avatar_depth/router.py`
- Modify: `services/intel-media/src/intel_media/app.py` (include `avatar_depth.router`)
- Test: `services/intel-media/tests/test_avatar_depth_head.py`

**Interfaces:**
- Consumes: `IntelMediaSettings`, `ArtifactStore`, `AvatarDepthMeshRequest`, `AvatarDepthMeshResponse`, Plan 1 `buildHumanDepthHeadGeometry(depthGrid, width, height)` shape
- Produces:
  - `VolumetricHeadBuilder.build(req: AvatarDepthMeshRequest, source_bytes: bytes) -> AvatarDepthMeshResponse`
  - HTTP `POST /internal/avatar/depth-mesh`

- [ ] **Step 1: Write failing tests for selfie-to-depth-grid + limb-free GLB export, <=5.5s scan rejection, and empty/corrupt/no-face rejection in `services/intel-media/tests/test_avatar_depth_head.py`**

*(Includes Review Focus #5: rejects corrupt bytes, zero-face frames, or `> 5.5s` videos with `422 INVALID_AVATAR_SOURCE`, while valid inputs emit `zero_bones: True`, `depth_grid` length `width * height` in `[0.0, 1.0]`, and valid glTF `.glb` with zero `skins`/joints.)*

```python
import io
import json
import struct
import cv2
import numpy as np
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from intel_media.app import create_app
from intel_media.avatar_depth.depth_builder import VolumetricHeadBuilder
from intel_media.config import IntelMediaSettings
from intel_media.storage import ArtifactStore


def _make_synthetic_portrait_png() -> bytes:
    img = Image.new("RGB", (256, 256), (20, 24, 34))
    d = ImageDraw.Draw(img)
    d.ellipse((68, 48, 188, 198), fill=(217, 155, 120))  # head oval
    d.ellipse((98, 102, 114, 116), fill=(25, 25, 30))    # left eye
    d.ellipse((142, 102, 158, 116), fill=(25, 25, 30))   # right eye
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def test_rejects_corrupt_no_face_and_over_5_second_video_sources(tmp_path, monkeypatch):
    store_dir = tmp_path / "store"
    store = ArtifactStore(store_dir)
    client = TestClient(create_app(IntelMediaSettings(internal_token="tok", sandbox_mode=True, artifact_dir=str(store_dir))))

    corrupt_uri = store.put_bytes("ws-1", "avatars/bad.png", b"NOT_AN_IMAGE", "image/png")
    res_bad = client.post(
        "/internal/avatar/depth-mesh",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "source_url": corrupt_uri, "source_kind": "SELFIE_IMAGE"},
    )
    assert res_bad.status_code == 422
    assert res_bad.json()["detail"]["code"] == "INVALID_AVATAR_SOURCE"

    # Oversized >5.5s scan video must reject with 422 INVALID_AVATAR_SOURCE
    fake_vid = store.put_bytes("ws-1", "avatars/long.mp4", b"FTYPMP4MOCK", "video/mp4")
    monkeypatch.setattr(VolumetricHeadBuilder, "_probe_video_duration_sec", lambda self, path: 6.2)
    res_long = client.post(
        "/internal/avatar/depth-mesh",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "source_url": fake_vid, "source_kind": "SCAN_VIDEO"},
    )
    assert res_long.status_code == 422
    assert res_long.json()["detail"]["code"] == "INVALID_AVATAR_SOURCE"

    # Zero-face photo rejects with 422 INVALID_AVATAR_SOURCE
    blank_png = io.BytesIO()
    Image.new("RGB", (128, 128), (0, 0, 0)).save(blank_png, format="PNG")
    blank_uri = store.put_bytes("ws-1", "avatars/blank.png", blank_png.getvalue(), "image/png")
    res_no_face = client.post(
        "/internal/avatar/depth-mesh",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "source_url": blank_uri, "source_kind": "SELFIE_IMAGE", "require_face_detection": True},
    )
    assert res_no_face.status_code == 422
    assert res_no_face.json()["detail"]["code"] == "INVALID_AVATAR_SOURCE"


def test_generates_limb_free_depth_grid_json_and_zero_bone_glb_from_selfie(tmp_path, monkeypatch):
    store_dir = tmp_path / "store"
    store = ArtifactStore(store_dir)
    portrait_uri = store.put_bytes("ws-1", "avatars/founder.png", _make_synthetic_portrait_png(), "image/png")

    monkeypatch.setattr(VolumetricHeadBuilder, "_detect_primary_head_box", lambda self, bgr: (64, 44, 128, 156))

    client = TestClient(create_app(IntelMediaSettings(internal_token="tok", sandbox_mode=True, artifact_dir=str(store_dir))))
    res = client.post(
        "/internal/avatar/depth-mesh",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "source_url": portrait_uri, "source_kind": "SELFIE_IMAGE", "grid_size": 32},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["zero_bones"] is True
    assert body["width"] == 32 and body["height"] == 32
    assert len(body["depth_grid"]) == 32 * 32
    assert all(0.0 <= d <= 1.0 for d in body["depth_grid"])
    assert body["mesh_json_url"].endswith(".mesh.json")
    assert body["glb_url"].endswith(".glb")

    glb_bytes = store.get_bytes(body["glb_url"])
    assert glb_bytes[:4] == b"glTF"
    json_len = struct.unpack("<I", glb_bytes[12:16])[0]
    gltf_json = json.loads(glb_bytes[20 : 20 + json_len].decode("utf-8"))
    assert "skins" not in gltf_json
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /Users/po/Desktop/botworld/.worktrees/wt-plans-4-5/services/intel-media && uv run pytest tests/test_avatar_depth_head.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'intel_media.avatar_depth'`.

- [ ] **Step 3: Implement `VolumetricHeadBuilder` and `/internal/avatar/depth-mesh` router**

Implement `VolumetricHeadBuilder` exposing `_probe_video_duration_sec(self, video_path: Path) -> float` and `_detect_primary_head_box(self, bgr: np.ndarray) -> tuple[int, int, int, int] | None` (using YuNet/Haar cascade). For `SCAN_VIDEO`, decode via OpenCV, verify `duration_sec <= 5.5` (reject with `422 INVALID_AVATAR_SOURCE` if exceeded or unreadable), and pick the sharpest frame (maximum Laplacian variance) containing a face. Crop strictly to `(x, y, w, h)` head bounds with `0.15` margin (excluding shoulders/torso/limbs). Resample to `grid_size x grid_size` (`32` default, capped `[16, 96]`), compute depth via ONNX depth model if present or smooth ellipsoidal + facial-luminance relief map tapered to `0.0` outside the elliptical head mask, normalize strictly to `[0.0, 1.0]`, serialize `mesh.json` (`{width, height, depthGrid, albedoBase64}`) matching Plan 1's `buildHumanDepthHeadGeometry`, and build a zero-skin glTF 2.0 `.glb` mesh via `trimesh.Trimesh(...).export(file_type="glb")`.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd /Users/po/Desktop/botworld/.worktrees/wt-plans-4-5/services/intel-media && uv run pytest tests/test_avatar_depth_head.py -v`
Expected: PASS (`2 passed`).

- [ ] **Step 5: Commit**

```bash
git add services/intel-media/src/intel_media/avatar_depth services/intel-media/src/intel_media/app.py services/intel-media/tests/test_avatar_depth_head.py
git commit -m "feat(avatar): add 5s selfie/scan-to-3D volumetric floating-head depth-mesh and limb-free GLB builder"
```

---

### Task 7: `world-server` `IntelMediaClient` Bridge, RLS Persistence & 8-Stage `Deliverable` (`DLV-*`) Foundry Pipeline

**Files:**
- Create: `packages/db/migrations/0004_intel_media_rls.sql`, `packages/db/src/repositories/intel-media-repo.ts`
- Modify: `packages/db/src/index.ts` (export `IntelMediaRepo`)
- Create: `apps/world-server/src/intel-media/client.ts`, `apps/world-server/src/intel-media/foundry-pipeline.ts`, `apps/world-server/src/routes/intel-media.ts`
- Modify: `apps/world-server/src/server.ts` (register `/api/intel/*` and `/api/avatars/depth-head`)
- Test: `apps/world-server/test/intel-media-foundry.test.ts`

**Interfaces:**
- Consumes:
  - Plan 1: `@botworld/shared` (`DeliverableRecord`, `CitizenAvatarSpec`), `@botworld/db` (`withTenantContext`, `DeliverablesRepo`), `DeliverableLifecycleService`, `UtilityGridService`, `compileAgentOutputToA2ui`, `buildDeliverablePassportSurface`
  - Plan 2: `GatekeeperService.authorizeOrThrow`, `RunnerDispatchService`
  - Plan 4 Tasks 1–6: `POST /internal/research/harvest`, `POST /internal/brand-dna/extract`, `POST /internal/creative/render`, `POST /internal/video/clip-and-score`, `POST /internal/avatar/depth-mesh`
- Produces:
  - `IntelMediaRepo` (`upsertBrandDna`, `listBrandDna`, `insertCreativeAsset`, `insertAvatarDepthMesh`)
  - `IntelMediaClient` (`harvestResearch`, `extractBrandDna`, `renderCreative`, `clipAndScoreVideo`, `buildAvatarDepthMesh`)
  - `FoundryDeliverablePipeline`: `runBrandCreativeDeliverable(...)` (advancing `DLV-*` through `BRIEFED -> IN_PRODUCTION -> ASSEMBLED -> DETERMINISTIC_QA_GATE -> POLICY_OR_HUMAN_REVIEW` and emitting A2UI passport surface)

- [ ] **Step 1: Write failing integration test for tenant-RLS persistence, utility metering, and 8-stage `DLV-*` progression in `apps/world-server/test/intel-media-foundry.test.ts`**

```typescript
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDbPool, runMigrations, withTenantContext, IntelMediaRepo } from '@botworld/db';
import { DeliverableLifecycleService } from '../src/deliverables/lifecycle-service.js';
import { UtilityGridService } from '../src/civic/utility-grid.js';
import { IntelMediaClient } from '../src/intel-media/client.js';
import { FoundryDeliverablePipeline } from '../src/intel-media/foundry-pipeline.js';

describe('Intel-Media Foundry -> 8-Stage Deliverable Pipeline', () => {
  const pool = createDbPool(process.env.DATABASE_URL ?? 'postgres://botworld:botworld@127.0.0.1:5432/botworld_test');
  const wsA = '55555555-5555-4555-8555-555555555555';
  const wsB = '66666666-6666-4666-8666-666666666666';
  const botId = '77777777-7777-4777-8777-777777777777';

  beforeAll(async () => runMigrations(pool));
  afterAll(async () => pool.end());

  it('persists_brand_dna_under_rls_meters_utilities_and_advances_dlv_to_human_review', async () => {
    const mockClient = {
      extractBrandDna: vi.fn().mockResolvedValue({
        url: 'https://acme.example',
        brand_name: 'Acme Flow',
        primary_colors: ['#0f172a', '#38bdf8'],
        secondary_colors: ['#f59e0b'],
        fonts: ['Inter'],
        tone_of_voice: 'Direct',
        key_messages: ['Ship faster'],
        screenshot_url: 's3://botworld-artifacts/ws/shot.png',
      }),
      renderCreative: vi.fn().mockResolvedValue({
        image_url: 's3://botworld-artifacts/ws/story.png',
        provider_used: 'CPU_SYNTHETIC_FALLBACK',
        width: 1080,
        height: 1920,
      }),
    } as unknown as IntelMediaClient;

    const utilityGrid = new UtilityGridService();
    const lifecycle = new DeliverableLifecycleService();
    const gatekeeper = { authorizeOrThrow: vi.fn().mockResolvedValue({ allowed: true, tier: 'TIER_2_CAPPED_AUTOPILOT' }) };

    const pipeline = new FoundryDeliverablePipeline({
      intelClient: mockClient,
      lifecycle,
      utilityGrid,
      gatekeeper,
    });

    const result = await withTenantContext(pool, { workspaceId: wsA }, (tx) =>
      pipeline.runBrandCreativeDeliverable(tx, {
        workspaceId: wsA,
        actorOccupantId: botId,
        deliverableCode: 'DLV-901',
        brandUrl: 'https://acme.example',
        formatId: 'instagram_story',
        headline: 'Ship Ops 3x Faster',
        cta: 'Start Trial',
        nowMs: 10_000,
      }),
    );

    expect(result.deliverable.stage).toBe('POLICY_OR_HUMAN_REVIEW');
    expect(JSON.stringify(result.a2uiPassport)).toContain('DeliverablePassportCard');
    expect(gatekeeper.authorizeOrThrow).toHaveBeenCalledOnce();

    // Neighbor workspace cannot read wsA BrandDNA due to FORCE RLS
    const leaked = await withTenantContext(pool, { workspaceId: wsB }, (tx) => IntelMediaRepo.listBrandDna(tx));
    expect(leaked).toEqual([]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @botworld/world-server test test/intel-media-foundry.test.ts`
Expected: FAIL (missing `IntelMediaRepo`, `client.ts`, `foundry-pipeline.ts`).

- [ ] **Step 3: Implement `0004_intel_media_rls.sql`, `IntelMediaRepo`, `IntelMediaClient`, `FoundryDeliverablePipeline`, and `/api/intel/*` routes**

Create `brand_dna_profiles`, `creative_assets`, and `avatar_depth_meshes` tables with `FORCE ROW LEVEL SECURITY` referencing `botworld_app` from Plan 1. In `FoundryDeliverablePipeline` (accepting `GatekeeperPort = { authorizeOrThrow(input: { workspaceId: string; occupantId: string; action: string }): Promise<{ allowed: boolean; tier?: string }> }`), call `gatekeeper.authorizeOrThrow`, `utilityGrid.recordDraw` (`MEMORY_WATERWORKS` for BrandDNA, `COMPUTE_POWER` for rendering), spawn `DLV-*` at `BRIEFED`, advance cleanly through `IN_PRODUCTION` -> `ASSEMBLED` -> `DETERMINISTIC_QA_GATE` (attaching image dimensions/WCAG check in `qaReceiptJson`) -> `POLICY_OR_HUMAN_REVIEW`, and return `buildDeliverablePassportSurface(...)`.

- [ ] **Step 4: Run full Python + TypeScript test suites and builds**

Run: `cd services/intel-media && uv run pytest -v && cd ../.. && pnpm --filter @botworld/db test && pnpm --filter @botworld/world-server test && pnpm -r typecheck`
Expected: PASS across all Python `pytest` and TypeScript `vitest` suites.

- [ ] **Step 5: Commit**

```bash
git add packages/db/migrations/0004_intel_media_rls.sql packages/db/src/repositories/intel-media-repo.ts packages/db/src/index.ts apps/world-server/src/intel-media apps/world-server/src/routes/intel-media.ts apps/world-server/src/server.ts apps/world-server/test/intel-media-foundry.test.ts
git commit -m "feat(foundry): wire world-server IntelMediaClient, RLS media tables, utility metering, and 8-stage DLV pipeline"
```

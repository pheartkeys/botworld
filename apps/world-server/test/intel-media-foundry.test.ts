import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createDbPool,
  IntelMediaRepo,
  runMigrations,
  withTenantContext,
} from '@botworld/db';
import { validateA2uiEnvelope } from '@botworld/a2ui';
import { DeliverableLifecycleService } from '../src/deliverables/lifecycle-service.js';
import { UtilityGridService } from '../src/civic/utility-grid.js';
import {
  IntelMediaClient,
  IntelMediaClientError,
} from '../src/intel-media/client.js';
import { FoundryDeliverablePipeline } from '../src/intel-media/foundry-pipeline.js';
import { registerIntelMediaRoutes } from '../src/routes/intel-media.js';
import { buildWorldServer } from '../src/server.js';

describe('IntelMediaClient HTTP Bridge', () => {
  it('validates_config_sends_x_internal_token_parses_all_5_endpoints_and_maps_errors_and_timeouts', async () => {
    expect(
      () =>
        new IntelMediaClient({
          baseUrl: 'ftp://invalid.local',
          internalToken: 'tok',
        }),
    ).toThrow();
    expect(
      () =>
        new IntelMediaClient({
          baseUrl: 'http://user:pass@127.0.0.1:8100',
          internalToken: 'tok',
        }),
    ).toThrow();
    expect(
      () =>
        new IntelMediaClient({
          baseUrl: 'http://127.0.0.1:8100',
          internalToken: '   ',
        }),
    ).toThrow();

    const calls: Array<{
      url: string;
      token: string | null;
      redirect: RequestRedirect | undefined;
      body: unknown;
    }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        token: headers.get('x-internal-token'),
        redirect: init?.redirect,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });

      if (url.endsWith('/internal/research/harvest')) {
        return new Response(
          JSON.stringify({
            workspace_id: 'ws-1',
            channel: 'reddit',
            status: 'OK',
            items: [
              {
                url: 'https://reddit.com/r/ops/1',
                title: 'Ops SOP bottleneck',
                summary: 'Manual handoffs slow delivery',
                access_mode: 'public',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.endsWith('/internal/brand-dna/extract')) {
        return new Response(
          JSON.stringify({
            url: 'https://acme.example',
            brand_name: 'Acme Flow',
            tagline: 'Autonomous Operations',
            primary_colors: ['#0f172a', '#38bdf8'],
            secondary_colors: ['#f59e0b'],
            fonts: ['Inter'],
            tone_of_voice: 'Direct',
            key_messages: ['Ship faster'],
            screenshot_url: 's3://botworld-artifacts/ws-1/shot.png',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.endsWith('/internal/creative/render')) {
        return new Response(
          JSON.stringify({
            image_url: 's3://botworld-artifacts/ws-1/story.png',
            provider_used: 'CPU_SYNTHETIC_FALLBACK',
            width: 1080,
            height: 1920,
            format_id: 'instagram_story',
            foreground_hex: '#f8fafc',
            background_hex: '#0f172a',
            wcag_contrast_ratio: 15.8,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.endsWith('/internal/video/clip-and-score')) {
        return new Response(
          JSON.stringify({
            clip_video_url: 's3://botworld-artifacts/ws-1/clip.mp4',
            width: 1080,
            height: 1920,
            duration_sec: 3.0,
            overall_score: 88.5,
            predicted_retention_curve: [
              { second: 0, retention_pct: 100 },
              { second: 1, retention_pct: 92 },
            ],
            captions: [{ text: 'Ship faster', start: 0.1, end: 1.0 }],
            caption_style_applied: 'bold_amber',
            face_tracking_mode: 'center_fallback',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.endsWith('/internal/avatar/depth-mesh')) {
        return new Response(
          JSON.stringify({
            workspace_id: 'ws-1',
            zero_bones: true,
            width: 16,
            height: 16,
            depth_grid: Array.from({ length: 256 }, () => 0.5),
            mesh_json_url: 's3://botworld-artifacts/ws-1/head.mesh.json',
            glb_url: 's3://botworld-artifacts/ws-1/head.glb',
            albedo_url: 's3://botworld-artifacts/ws-1/head.png',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      return new Response('Not Found', { status: 404 });
    });

    const client = new IntelMediaClient({
      baseUrl: 'http://127.0.0.1:8100/',
      internalToken: 'secret-internal-token',
      timeoutMs: 2_000,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const harvest = await client.harvestResearch({
      workspace_id: 'ws-1',
      channel: 'reddit',
      query: 'ops',
    });
    expect(harvest.items).toHaveLength(1);

    const dna = await client.extractBrandDna({
      workspace_id: 'ws-1',
      url: 'https://acme.example',
    });
    expect(dna.brand_name).toBe('Acme Flow');
    expect(dna.tagline).toBe('Autonomous Operations');

    const creative = await client.renderCreative({
      workspace_id: 'ws-1',
      mode: 'BRAND_CREATIVE',
      format_id: 'instagram_story',
      grid_position: 'middle_left',
      brand_dna: dna,
      headline: 'Ship Ops 3x Faster',
    });
    expect(creative.wcag_contrast_ratio).toBe(15.8);

    const clip = await client.clipAndScoreVideo({
      workspace_id: 'ws-1',
      source_video_url: 's3://botworld-artifacts/ws-1/raw.mp4',
    });
    expect(clip.overall_score).toBe(88.5);
    expect(clip.face_tracking_mode).toBe('center_fallback');

    const mesh = await client.buildAvatarDepthMesh({
      workspace_id: 'ws-1',
      source_url: 's3://botworld-artifacts/ws-1/selfie.png',
      source_kind: 'SELFIE_IMAGE',
      grid_size: 16,
    });
    expect(mesh.zero_bones).toBe(true);
    expect(mesh.depth_grid).toHaveLength(256);

    expect(calls).toHaveLength(5);
    expect(calls.every((c) => c.token === 'secret-internal-token')).toBe(true);
    expect(calls.every((c) => c.redirect === 'error')).toBe(true);
    expect(calls[0]?.url).toBe('http://127.0.0.1:8100/internal/research/harvest');

    // Invalid workspace_id rejected before outbound HTTP
    await expect(
      client.harvestResearch({
        workspace_id: '../escape',
        channel: 'web',
        query: 'ops',
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_INTEL_MEDIA_REQUEST' });

    // Response workspace_id mismatch rejected fail-closed
    const crossWsWorkerClient = new IntelMediaClient({
      baseUrl: 'http://127.0.0.1:8100',
      internalToken: 'secret-internal-token',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            workspace_id: 'ws-other',
            channel: 'web',
            status: 'OK',
            items: [],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as unknown as typeof fetch,
    });
    await expect(
      crossWsWorkerClient.harvestResearch({
        workspace_id: 'ws-1',
        channel: 'web',
        query: 'ops',
      }),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'CROSS_WORKSPACE_ARTIFACT_FORBIDDEN',
    });

    // Structured FastAPI error mapping (400 UNSAFE_TARGET_URL)
    const errClient = new IntelMediaClient({
      baseUrl: 'http://127.0.0.1:8100',
      internalToken: 'secret-internal-token',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            detail: { code: 'UNSAFE_TARGET_URL', message: 'Blocked private IP' },
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        )) as unknown as typeof fetch,
    });
    await expect(
      errClient.extractBrandDna({
        workspace_id: 'ws-1',
        url: 'http://169.254.169.254/latest/meta-data',
      }),
    ).rejects.toMatchObject({
      name: 'IntelMediaClientError',
      statusCode: 400,
      code: 'UNSAFE_TARGET_URL',
    });

    // Timeout mapping -> 504 INTEL_MEDIA_TIMEOUT
    const slowClient = new IntelMediaClient({
      baseUrl: 'http://127.0.0.1:8100',
      internalToken: 'secret-internal-token',
      timeoutMs: 25,
      fetchImpl: ((_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        })) as unknown as typeof fetch,
    });
    await expect(
      slowClient.harvestResearch({ workspace_id: 'ws-1', channel: 'web', query: 'slow' }),
    ).rejects.toBeInstanceOf(IntelMediaClientError);
    await expect(
      slowClient.harvestResearch({ workspace_id: 'ws-1', channel: 'web', query: 'slow' }),
    ).rejects.toMatchObject({
      statusCode: 504,
      code: 'INTEL_MEDIA_TIMEOUT',
    });

    // Body-read timeout (headers return immediately, response.text() hangs) -> 504 INTEL_MEDIA_TIMEOUT
    const slowBodyClient = new IntelMediaClient({
      baseUrl: 'http://127.0.0.1:8100',
      internalToken: 'secret-internal-token',
      timeoutMs: 25,
      fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => ({
        ok: true,
        status: 200,
        text: () =>
          new Promise<string>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          }),
      })) as unknown as typeof fetch,
    });
    await expect(
      slowBodyClient.harvestResearch({ workspace_id: 'ws-1', channel: 'web', query: 'slow-body' }),
    ).rejects.toMatchObject({
      statusCode: 504,
      code: 'INTEL_MEDIA_TIMEOUT',
    });
  });
});

describe('Intel-Media Foundry -> 8-Stage Deliverable Pipeline', () => {
  const pool = createDbPool('pglite://memory');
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
    const gatekeeper = {
      authorizeOrThrow: vi
        .fn()
        .mockResolvedValue({ allowed: true, tier: 'TIER_2_CAPPED_AUTOPILOT' }),
    };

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
    for (const env of result.a2uiPassport) {
      expect(() => validateA2uiEnvelope(env)).not.toThrow();
    }
    expect(gatekeeper.authorizeOrThrow).toHaveBeenCalledOnce();
    expect(utilityGrid.getGridSnapshot(wsA, 'MEMORY_WATERWORKS').usedUnits).toBeGreaterThan(0);
    expect(utilityGrid.getGridSnapshot(wsA, 'COMPUTE_POWER').usedUnits).toBeGreaterThan(0);

    // Neighbor workspace cannot read wsA BrandDNA or CreativeAssets due to FORCE RLS
    const leakedDna = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      IntelMediaRepo.listBrandDna(tx),
    );
    const leakedAssets = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      IntelMediaRepo.listCreativeAssets(tx),
    );
    expect(leakedDna).toEqual([]);
    expect(leakedAssets).toEqual([]);
  });

  it('supports_two_arg_gatekeeper_service_fails_closed_on_403_and_builds_limb_free_avatar_depth_head', async () => {
    const twoArgGatekeeper = {
      authorizeOrThrow: vi.fn(async (_tx: unknown, input: { actionKey: string }) => {
        if (input.actionKey === 'Foundry.BuildAvatarDepthHead') {
          return { allowed: true, tier: 'TIER_2_CAPPED_AUTOPILOT' };
        }
        const err = new Error('Human approval required') as Error & {
          statusCode: number;
          code: string;
        };
        err.statusCode = 403;
        err.code = 'APPROVAL_REQUIRED';
        throw err;
      }),
    };

    const depthGrid = Array.from({ length: 16 * 16 }, (_, idx) =>
      Number(((idx % 16) / 16).toFixed(4)),
    );
    const mockClient = {
      extractBrandDna: vi.fn(),
      renderCreative: vi.fn(),
      buildAvatarDepthMesh: vi.fn().mockResolvedValue({
        zero_bones: true,
        width: 16,
        height: 16,
        depth_grid: depthGrid,
        mesh_json_url: 's3://botworld-artifacts/ws/founder.mesh.json',
        glb_url: 's3://botworld-artifacts/ws/founder.glb',
        albedo_url: 's3://botworld-artifacts/ws/founder.png',
      }),
    } as unknown as IntelMediaClient;

    const pipeline = new FoundryDeliverablePipeline({
      intelClient: mockClient,
      lifecycle: new DeliverableLifecycleService(),
      utilityGrid: new UtilityGridService(),
      gatekeeper: twoArgGatekeeper,
    });

    // Gatekeeper 403 blocks before calling worker
    await expect(
      withTenantContext(pool, { workspaceId: wsA }, (tx) =>
        pipeline.runBrandCreativeDeliverable(tx, {
          workspaceId: wsA,
          actorOccupantId: botId,
          deliverableCode: 'DLV-902',
          brandUrl: 'https://blocked.example',
          formatId: 'x_post',
          headline: 'Blocked',
          nowMs: 20_000,
        }),
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'APPROVAL_REQUIRED' });
    expect(mockClient.extractBrandDna).not.toHaveBeenCalled();

    // Limb-free volumetric avatar depth head succeeds and persists under FORCE RLS
    const avatarRes = await withTenantContext(pool, { workspaceId: wsA }, (tx) =>
      pipeline.runAvatarDepthHeadBuild(tx, {
        workspaceId: wsA,
        actorOccupantId: botId,
        targetOccupantId: 'human-founder-1',
        deliverableCode: 'DLV-AVATAR-1',
        sourceUrl: 's3://botworld-artifacts/ws/selfie.png',
        sourceKind: 'SELFIE_IMAGE',
        gridSize: 16,
        nowMs: 30_000,
      }),
    );

    expect(avatarRes.deliverable.stage).toBe('POLICY_OR_HUMAN_REVIEW');
    expect(avatarRes.depthMesh.zero_bones).toBe(true);
    expect(avatarRes.avatarSpec).toMatchObject({
      kind: 'HUMAN_DEPTH_HEAD',
      depthMeshUrl: 's3://botworld-artifacts/ws/founder.mesh.json',
      glbUrl: 's3://botworld-artifacts/ws/founder.glb',
    });
    expect(twoArgGatekeeper.authorizeOrThrow).toHaveBeenCalledTimes(2);
    expect(twoArgGatekeeper.authorizeOrThrow.mock.calls[1]?.[0]).toBeDefined();

    const wsAMesh = await withTenantContext(pool, { workspaceId: wsA }, (tx) =>
      IntelMediaRepo.getAvatarDepthMesh(tx, 'human-founder-1'),
    );
    const wsBMesh = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      IntelMediaRepo.getAvatarDepthMesh(tx, 'human-founder-1'),
    );
    expect(wsAMesh?.glb_url).toBe('s3://botworld-artifacts/ws/founder.glb');
    expect(wsBMesh).toBeNull();
  });

  it('splits_db_tx_around_http_in_runWithPool_commits_pending_403_approvals_meters_memory_on_video_and_dispatches_decideHumanApproval_gatekeepers', async () => {
    // 1. Gatekeeper with 0-arity wrapper + decideHumanApproval property dispatches (tx, input),
    // writes a PENDING approval_requests row, and throws a 403 ApprovalRequired error.
    const approvalId = '88888888-8888-4888-8888-888888888888';
    const decideHumanApproval = vi.fn();
    let allowNextAction = false;

    const gatekeeperWithApproval = {
      decideHumanApproval,
      authorizeOrThrow: vi.fn(async (...args: unknown[]) => {
        expect(args).toHaveLength(2);
        const [tx, input] = args as [
          { query: (sql: string, params?: unknown[]) => Promise<unknown> },
          { workspaceId: string; actorOccupantId: string; actionKey: string; summary: string; deliverableCode?: string; nowMs: number },
        ];
        if (!allowNextAction) {
          await tx.query(
            `
              INSERT INTO approval_requests (
                id, workspace_id, actor_occupant_id, action_key, deliverable_code, summary, spend_credits, status, created_at_ms
              ) VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, 3, 'PENDING', $7)
              ON CONFLICT (id) DO NOTHING
            `,
            [
              approvalId,
              input.workspaceId,
              input.actorOccupantId,
              input.actionKey,
              input.deliverableCode ?? null,
              input.summary,
              input.nowMs,
            ],
          );
          const err = new Error('Human approval needed') as Error & {
            statusCode: number;
            code: string;
            approvalRequestId: string;
            collarIndicator: string;
            a2uiEnvelopes: unknown[];
            a2uiSurface: unknown;
          };
          err.statusCode = 403;
          err.code = 'TIER_1_APPROVAL_REQUIRED';
          err.approvalRequestId = approvalId;
          err.collarIndicator = 'AMBER_QUESTION_403';
          err.a2uiEnvelopes = [{ version: 'v1.0', createSurface: { surfaceId: 'gate:1' } }];
          err.a2uiSurface = { surfaceId: 'gate:1' };
          throw err;
        }
        return { allowed: true, tier: 'TIER_2_CAPPED_AUTOPILOT' };
      }),
    };

    const mockClient = {
      extractBrandDna: vi.fn(async () => {
        // On PGlite (single leased connection at a time), this query would deadlock
        // if Phase 1 had held a DB transaction open across external HTTP calls!
        await pool.query('SELECT 1 AS free_pool');
        return {
          url: 'https://pool-test.example',
          brand_name: 'Pool Co',
          tagline: 'Zero Lock',
          primary_colors: ['#0f172a'],
          secondary_colors: ['#38bdf8'],
          fonts: ['Inter'],
          tone_of_voice: 'Direct',
          key_messages: ['Fast'],
        };
      }),
      renderCreative: vi.fn(async () => {
        await pool.query('SELECT 1 AS free_pool');
        return {
          image_url: `s3://botworld-artifacts/${wsA}/pool-creative.png`,
          provider_used: 'CPU_SYNTHETIC_FALLBACK',
          width: 1200,
          height: 628,
        };
      }),
      clipAndScoreVideo: vi.fn(async () => {
        await pool.query('SELECT 1 AS free_pool');
        return {
          clip_video_url: `s3://botworld-artifacts/${wsA}/pool-clip.mp4`,
          width: 1080,
          height: 1920,
          overall_score: 90,
          predicted_retention_curve: [{ second: 0, retention_pct: 100 }],
          captions: [{ text: 'Fast', start: 0, end: 1 }],
        };
      }),
    } as unknown as IntelMediaClient;

    const utilityGrid = new UtilityGridService();
    const pipeline = new FoundryDeliverablePipeline({
      intelClient: mockClient,
      lifecycle: new DeliverableLifecycleService(),
      utilityGrid,
      gatekeeper: gatekeeperWithApproval,
    });

    // Phase 1 commits PENDING approval_requests row before rethrowing 403
    await expect(
      pipeline.runBrandCreativeDeliverableWithPool(pool, {
        workspaceId: wsA,
        actorOccupantId: botId,
        deliverableCode: 'DLV-POOL-403',
        brandUrl: 'https://pool-test.example',
        formatId: 'web_banner',
        mode: 'BRAND_CREATIVE',
        gridPosition: 'middle_right',
        headline: 'Zero Lock',
        nowMs: 40_000,
      }),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'TIER_1_APPROVAL_REQUIRED',
      approvalRequestId: approvalId,
    });
    expect(mockClient.extractBrandDna).not.toHaveBeenCalled();

    const persistedApprovals = await withTenantContext(pool, { workspaceId: wsA }, (tx) =>
      tx.query<{ id: string; status: string }>(
        `SELECT id::text AS id, status FROM approval_requests WHERE id = $1::uuid`,
        [approvalId],
      ),
    );
    expect(persistedApprovals.rows).toEqual([{ id: approvalId, status: 'PENDING' }]);

    // After approval grant, Phase 1 -> Phase 2 (no DB lock!) -> Phase 3 succeeds cleanly
    allowNextAction = true;
    const okCreative = await pipeline.runBrandCreativeDeliverableWithPool(pool, {
      workspaceId: wsA,
      actorOccupantId: botId,
      deliverableCode: 'DLV-POOL-OK',
      brandUrl: 'https://pool-test.example',
      formatId: 'web_banner',
      mode: 'BRAND_CREATIVE',
      gridPosition: 'middle_right',
      headline: 'Zero Lock',
      nowMs: 41_000,
    });
    expect(okCreative.deliverable.stage).toBe('POLICY_OR_HUMAN_REVIEW');

    // Video clip meters both MEMORY_WATERWORKS (1 unit) and COMPUTE_POWER (3 units)
    const beforeMem = utilityGrid.getGridSnapshot(wsA, 'MEMORY_WATERWORKS').usedUnits;
    const beforeCompute = utilityGrid.getGridSnapshot(wsA, 'COMPUTE_POWER').usedUnits;
    const okVideo = await pipeline.runVideoClipDeliverableWithPool(pool, {
      workspaceId: wsA,
      actorOccupantId: botId,
      deliverableCode: 'DLV-VID-POOL-1',
      sourceVideoUrl: `s3://botworld-artifacts/${wsA}/raw.mp4`,
      nowMs: 42_000,
    });
    expect(okVideo.deliverable.stage).toBe('POLICY_OR_HUMAN_REVIEW');
    expect(utilityGrid.getGridSnapshot(wsA, 'MEMORY_WATERWORKS').usedUnits - beforeMem).toBe(1);
    expect(utilityGrid.getGridSnapshot(wsA, 'COMPUTE_POWER').usedUnits - beforeCompute).toBe(3);
  });

  it('exposes_authenticated_tenant_scoped_intel_media_and_avatar_depth_head_routes', async () => {
    const signingSecret = 'test-signing-secret-intel-media-32b';
    const wsRouteA = '55556666-5555-4555-8555-555555555555';
    const wsRouteB = '66667777-6666-4666-8666-666666666666';
    const app = await buildWorldServer({
      mode: 'memory-test',
      dbPool: pool,
      closeDbPoolOnShutdown: false,
      autoMigrate: false,
      approvalSigningSecret: signingSecret,
    });

    const depthGrid = Array.from({ length: 16 * 16 }, () => 0.4);
    const mockClient = {
      harvestResearch: vi.fn().mockResolvedValue({
        workspace_id: wsRouteA,
        channel: 'github',
        status: 'OK',
        items: [
          {
            url: 'https://github.com/acme/ops',
            title: 'Ops Runner',
            summary: 'Automated runbook orchestrator',
            access_mode: 'public',
          },
        ],
      }),
      extractBrandDna: vi.fn(async ({ url }: { url: string }) => {
        if (url.includes('169.254.169.254')) {
          throw new IntelMediaClientError(
            'UNSAFE_TARGET_URL',
            400,
            '/internal/brand-dna/extract',
            'Blocked metadata IP',
          );
        }
        return {
          url,
          brand_name: 'Acme Route',
          primary_colors: ['#0f172a', '#38bdf8'],
          secondary_colors: ['#f59e0b'],
          fonts: ['Inter'],
          tone_of_voice: 'Sharp',
          key_messages: ['Fast ops'],
          screenshot_url: 's3://botworld-artifacts/ws/route.png',
        };
      }),
      renderCreative: vi.fn().mockResolvedValue({
        image_url: 's3://botworld-artifacts/ws/route-banner.png',
        provider_used: 'CPU_SYNTHETIC_FALLBACK',
        width: 1200,
        height: 628,
        wcag_contrast_ratio: 11.2,
      }),
      clipAndScoreVideo: vi.fn().mockResolvedValue({
        clip_video_url: 's3://botworld-artifacts/ws/route-clip.mp4',
        width: 1080,
        height: 1920,
        overall_score: 91.2,
        predicted_retention_curve: [{ second: 0, retention_pct: 100 }],
        captions: [{ text: 'Fast ops', start: 0, end: 1 }],
      }),
      buildAvatarDepthMesh: vi.fn(async ({ source_url }: { source_url: string }) => {
        if (source_url.includes('bad.png')) {
          throw new IntelMediaClientError(
            'INVALID_AVATAR_SOURCE',
            422,
            '/internal/avatar/depth-mesh',
            'Zero faces detected in source image',
          );
        }
        return {
          zero_bones: true,
          width: 16,
          height: 16,
          depth_grid: depthGrid,
          mesh_json_url: 's3://botworld-artifacts/ws/route-head.mesh.json',
          glb_url: 's3://botworld-artifacts/ws/route-head.glb',
        };
      }),
    } as unknown as IntelMediaClient;

    let gateResearchAndBrand: boolean | '403' = true;
    const routeGatekeeper = {
      decideHumanApproval: vi.fn(),
      authorizeOrThrow: vi.fn(async (tx: { query: (sql: string, params?: unknown[]) => Promise<unknown> }, input: { workspaceId: string; actorOccupantId: string; actionKey: string; summary: string; nowMs: number }) => {
        if (gateResearchAndBrand === '403') {
          const reqId = '99998888-9999-4999-8999-999988887777';
          await tx.query(
            `
              INSERT INTO approval_requests (
                id, workspace_id, actor_occupant_id, action_key, summary, spend_credits, status, created_at_ms
              ) VALUES ($1::uuid, $2::uuid, $3, $4, $5, 1, 'PENDING', $6)
              ON CONFLICT (id) DO NOTHING
            `,
            [reqId, input.workspaceId, input.actorOccupantId, input.actionKey, input.summary, input.nowMs],
          );
          const err = new Error('Approval needed') as Error & {
            statusCode: number;
            code: string;
            approvalRequestId: string;
            collarIndicator: string;
            a2uiEnvelopes: unknown[];
            a2uiSurface: unknown;
          };
          err.statusCode = 403;
          err.code = 'TIER_1_APPROVAL_REQUIRED';
          err.approvalRequestId = reqId;
          err.collarIndicator = 'AMBER_QUESTION_403';
          err.a2uiEnvelopes = [{ version: 'v1.0' }];
          err.a2uiSurface = { surfaceId: 'approval:route' };
          throw err;
        }
        return { allowed: true };
      }),
    };

    const pipeline = new FoundryDeliverablePipeline({
      intelClient: mockClient,
      lifecycle: app.world.deliverableLifecycle,
      utilityGrid: app.world.utilityGrid,
      gatekeeper: routeGatekeeper,
    });

    await registerIntelMediaRoutes(app, {
      authConfig: {
        mode: 'memory-test',
        approvalSigningSecret: signingSecret,
      },
      dbPool: pool,
      ensureDbMigrated: app.world.ensureDbMigrated,
      intelClient: mockClient,
      pipeline,
      gatekeeper: routeGatekeeper,
      allowedRunnerOrigins: ['https://runner.acme.example:9443'],
      utilityGrid: app.world.utilityGrid,
      nowMs: () => 50_000,
    });

    // Unauthenticated rejected 401
    const anon = await app.inject({
      method: 'POST',
      url: '/api/intel/research/harvest',
      payload: { channel: 'github', query: 'ops' },
    });
    expect(anon.statusCode).toBe(401);

    const wsAToken = app.world.issueAgentSessionToken({
      occupantId: 'bot-a',
      workspaceId: wsRouteA,
    });
    const humanRouteToken = app.world.issueHumanSessionToken({
      occupantId: 'human-route-1',
      workspaceId: wsRouteA,
    });
    const wsBToken = app.world.issueAgentSessionToken({
      occupantId: 'bot-b',
      workspaceId: wsRouteB,
    });

    // Mismatched x-workspace-id rejected 403
    const mismatch = await app.inject({
      method: 'POST',
      url: '/api/intel/research/harvest',
      headers: {
        authorization: `Bearer ${wsAToken}`,
        'x-workspace-id': wsRouteB,
      },
      payload: { channel: 'github', query: 'ops' },
    });
    expect(mismatch.statusCode).toBe(403);

    // Mismatched x-occupant-id rejected 403 UNAUTHORIZED_OCCUPANT
    const badHeaderOcc = await app.inject({
      method: 'POST',
      url: '/api/intel/research/harvest',
      headers: {
        authorization: `Bearer ${wsAToken}`,
        'x-occupant-id': 'other-bot',
      },
      payload: { channel: 'github', query: 'ops' },
    });
    expect(badHeaderOcc.statusCode).toBe(403);
    expect(badHeaderOcc.json().code).toBe('UNAUTHORIZED_OCCUPANT');

    // Mismatched body/query workspaceId or workspace_id rejected 403 WORKSPACE_MISMATCH
    const bodyWsMismatch = await app.inject({
      method: 'POST',
      url: '/api/intel/research/harvest',
      headers: { authorization: `Bearer ${wsAToken}` },
      payload: { workspace_id: wsRouteB, channel: 'github', query: 'ops' },
    });
    expect(bodyWsMismatch.statusCode).toBe(403);
    expect(bodyWsMismatch.json().code).toBe('WORKSPACE_MISMATCH');

    const queryWsMismatch = await app.inject({
      method: 'GET',
      url: `/api/intel/brand-dna?workspaceId=${wsRouteB}`,
      headers: { authorization: `Bearer ${wsAToken}` },
    });
    expect(queryWsMismatch.statusCode).toBe(403);
    expect(queryWsMismatch.json().code).toBe('WORKSPACE_MISMATCH');

    // Untrusted cdpRelayUrl rejected 403 UNTRUSTED_RUNNER_RELAY_ORIGIN; listed origin succeeds
    const untrustedRelayRes = await app.inject({
      method: 'POST',
      url: '/api/intel/research/harvest',
      headers: { authorization: `Bearer ${wsAToken}` },
      payload: {
        channel: 'web',
        query: 'ops',
        cdpRelayUrl: 'http://127.0.0.1:9222',
      },
    });
    expect(untrustedRelayRes.statusCode).toBe(403);
    expect(untrustedRelayRes.json().code).toBe('UNTRUSTED_RUNNER_RELAY_ORIGIN');

    const trustedRelayRes = await app.inject({
      method: 'POST',
      url: '/api/intel/research/harvest',
      headers: { authorization: `Bearer ${wsAToken}` },
      payload: {
        channel: 'web',
        query: 'ops',
        cdpRelayUrl: 'https://runner.acme.example:9443/cdp',
      },
    });
    expect(trustedRelayRes.statusCode).toBe(200);

    // Harvest research
    const harvestRes = await app.inject({
      method: 'POST',
      url: '/api/intel/research/harvest',
      headers: { authorization: `Bearer ${wsAToken}` },
      payload: { channel: 'github', query: 'ops' },
    });
    expect(harvestRes.statusCode).toBe(200);
    expect(harvestRes.json().items).toHaveLength(1);
    expect(harvestRes.json().a2uiBriefing).toHaveLength(3);

    // Gatekeeper 403 on research/harvest, brand-dna/extract, and creative/render preserves fields & commits PENDING row
    gateResearchAndBrand = '403';
    for (const reqSpec of [
      { url: '/api/intel/research/harvest', payload: { channel: 'github', query: 'ops' } },
      { url: '/api/intel/brand-dna/extract', payload: { url: 'https://blocked.example' } },
      {
        url: '/api/intel/creative/render',
        payload: {
          deliverableCode: 'DLV-ROUTE-BLOCKED',
          brandUrl: 'https://blocked.example',
          formatId: 'web_banner',
          headline: 'Blocked',
        },
      },
    ]) {
      const blockedRes = await app.inject({
        method: 'POST',
        url: reqSpec.url,
        headers: { authorization: `Bearer ${wsAToken}` },
        payload: reqSpec.payload,
      });
      expect(blockedRes.statusCode).toBe(403);
      expect(blockedRes.json()).toMatchObject({
        code: 'TIER_1_APPROVAL_REQUIRED',
        approvalRequestId: '99998888-9999-4999-8999-999988887777',
        collarIndicator: 'AMBER_QUESTION_403',
        a2uiEnvelopes: [{ version: 'v1.0' }],
        a2uiSurface: { surfaceId: 'approval:route' },
      });
    }
    const routePendingApprovals = await withTenantContext(pool, { workspaceId: wsRouteA }, (tx) =>
      tx.query<{ status: string }>(
        `SELECT status FROM approval_requests WHERE id = '99998888-9999-4999-8999-999988887777'::uuid`,
      ),
    );
    expect(routePendingApprovals.rows).toEqual([{ status: 'PENDING' }]);
    gateResearchAndBrand = true;

    // SSRF error from worker propagates as 400 UNSAFE_TARGET_URL
    const ssrfRes = await app.inject({
      method: 'POST',
      url: '/api/intel/brand-dna/extract',
      headers: { authorization: `Bearer ${wsAToken}` },
      payload: { url: 'http://169.254.169.254/latest/meta-data' },
    });
    expect(ssrfRes.statusCode).toBe(400);
    expect(ssrfRes.json().code).toBe('UNSAFE_TARGET_URL');

    // Untrusted runnerGpuUrl rejected 403 UNTRUSTED_RUNNER_RELAY_ORIGIN
    const untrustedGpuRes = await app.inject({
      method: 'POST',
      url: '/api/intel/creative/render',
      headers: { authorization: `Bearer ${wsAToken}` },
      payload: {
        deliverableCode: 'DLV-ROUTE-BAD-GPU',
        brandUrl: 'https://acme-route.example',
        formatId: 'web_banner',
        preferRunnerGpu: true,
        runnerGpuUrl: 'https://evil-gpu.example/render',
        headline: 'Bad GPU',
      },
    });
    expect(untrustedGpuRes.statusCode).toBe(403);
    expect(untrustedGpuRes.json().code).toBe('UNTRUSTED_RUNNER_RELAY_ORIGIN');

    // Creative render pipeline (also verifies BRAND_CREATIVE + middle_left + whitelisted runnerGpuUrl)
    const creativeRes = await app.inject({
      method: 'POST',
      url: '/api/intel/creative/render',
      headers: { authorization: `Bearer ${wsAToken}` },
      payload: {
        deliverableCode: 'DLV-ROUTE-101',
        brandUrl: 'https://acme-route.example',
        formatId: 'web_banner',
        mode: 'BRAND_CREATIVE',
        gridPosition: 'middle_left',
        preferRunnerGpu: true,
        runnerGpuUrl: 'https://runner.acme.example:9443/render',
        headline: 'Fast Ops',
      },
    });
    expect(creativeRes.statusCode).toBe(201);
    expect(creativeRes.json().deliverable.stage).toBe('POLICY_OR_HUMAN_REVIEW');

    // Cross-workspace s3:// URI rejected BEFORE invoking worker on video/clip-and-score
    const crossWsVideoRes = await app.inject({
      method: 'POST',
      url: '/api/intel/video/clip-and-score',
      headers: { authorization: `Bearer ${wsAToken}` },
      payload: {
        deliverableCode: 'DLV-ROUTE-CROSS-VID',
        sourceVideoUrl: `s3://botworld-artifacts/${wsRouteB}/raw.mp4`,
      },
    });
    expect(crossWsVideoRes.statusCode).toBe(403);
    expect(crossWsVideoRes.json().code).toBe('CROSS_WORKSPACE_ARTIFACT_FORBIDDEN');

    // Video clip and score
    const videoRes = await app.inject({
      method: 'POST',
      url: '/api/intel/video/clip-and-score',
      headers: { authorization: `Bearer ${wsAToken}` },
      payload: {
        deliverableCode: 'DLV-ROUTE-102',
        sourceVideoUrl: `s3://botworld-artifacts/${wsRouteA}/raw.mp4`,
      },
    });
    expect(videoRes.statusCode).toBe(201);
    expect(videoRes.json().clip.overall_score).toBe(91.2);

    // Cross-occupant POST /api/avatars/depth-head rejected 403 UNAUTHORIZED_OCCUPANT
    const hijackAvatarRes = await app.inject({
      method: 'POST',
      url: '/api/avatars/depth-head',
      headers: { authorization: `Bearer ${wsAToken}` },
      payload: {
        occupantId: 'human-route-1',
        deliverableCode: 'DLV-AVATAR-HIJACK',
        sourceUrl: `s3://botworld-artifacts/${wsRouteA}/selfie.png`,
        sourceKind: 'SELFIE_IMAGE',
      },
    });
    expect(hijackAvatarRes.statusCode).toBe(403);
    expect(hijackAvatarRes.json().code).toBe('UNAUTHORIZED_OCCUPANT');

    // Cross-workspace s3:// sourceUrl rejected 403 CROSS_WORKSPACE_ARTIFACT_FORBIDDEN
    const crossWsAvatarRes = await app.inject({
      method: 'POST',
      url: '/api/avatars/depth-head',
      headers: { authorization: `Bearer ${humanRouteToken}` },
      payload: {
        sourceUrl: `s3://botworld-artifacts/${wsRouteB}/selfie.png`,
        sourceKind: 'SELFIE_IMAGE',
      },
    });
    expect(crossWsAvatarRes.statusCode).toBe(403);
    expect(crossWsAvatarRes.json().code).toBe('CROSS_WORKSPACE_ARTIFACT_FORBIDDEN');

    // Invalid avatar source -> 422 INVALID_AVATAR_SOURCE
    const badAvatarRes = await app.inject({
      method: 'POST',
      url: '/api/avatars/depth-head',
      headers: { authorization: `Bearer ${humanRouteToken}` },
      payload: {
        sourceUrl: `s3://botworld-artifacts/${wsRouteA}/bad.png`,
        sourceKind: 'SELFIE_IMAGE',
      },
    });
    expect(badAvatarRes.statusCode).toBe(422);
    expect(badAvatarRes.json().code).toBe('INVALID_AVATAR_SOURCE');

    // Valid avatar depth head using matching humanRouteToken
    const avatarRes = await app.inject({
      method: 'POST',
      url: '/api/avatars/depth-head',
      headers: { authorization: `Bearer ${humanRouteToken}` },
      payload: {
        occupantId: 'human-route-1',
        deliverableCode: 'DLV-AVATAR-ROUTE-1',
        sourceUrl: `s3://botworld-artifacts/${wsRouteA}/selfie.png`,
        sourceKind: 'SELFIE_IMAGE',
        gridSize: 16,
      },
    });
    expect(avatarRes.statusCode).toBe(201);
    expect(avatarRes.json().depthMesh.zero_bones).toBe(true);
    const createdMeshId = avatarRes.json().depthMesh.id as string;

    // GET /api/avatars/depth-head/:occupantId must verify depthMesh.occupantId === :occupantId (reject UUID lookup mismatch!)
    const uuidLookupRes = await app.inject({
      method: 'GET',
      url: `/api/avatars/depth-head/${createdMeshId}`,
      headers: { authorization: `Bearer ${wsAToken}` },
    });
    expect(uuidLookupRes.statusCode).toBe(404);

    // Tenant A reads BrandDNA, creative assets, and avatar depth mesh; Tenant B sees none
    const wsADna = await app.inject({
      method: 'GET',
      url: '/api/intel/brand-dna',
      headers: { authorization: `Bearer ${wsAToken}` },
    });
    const wsBDna = await app.inject({
      method: 'GET',
      url: '/api/intel/brand-dna',
      headers: { authorization: `Bearer ${wsBToken}` },
    });
    const wsAAssets = await app.inject({
      method: 'GET',
      url: '/api/intel/assets',
      headers: { authorization: `Bearer ${wsAToken}` },
    });
    const wsBAssets = await app.inject({
      method: 'GET',
      url: '/api/intel/assets',
      headers: { authorization: `Bearer ${wsBToken}` },
    });
    const wsAMeshGet = await app.inject({
      method: 'GET',
      url: '/api/avatars/depth-head/human-route-1',
      headers: { authorization: `Bearer ${wsAToken}` },
    });
    const wsBMeshGet = await app.inject({
      method: 'GET',
      url: '/api/avatars/depth-head/human-route-1',
      headers: { authorization: `Bearer ${wsBToken}` },
    });
    expect(wsADna.json().profiles).toHaveLength(1);
    expect(wsBDna.json().profiles).toEqual([]);
    expect(wsAAssets.json().assets).toHaveLength(2);
    expect(wsBAssets.json().assets).toEqual([]);
    expect(wsAMeshGet.statusCode).toBe(200);
    expect(wsBMeshGet.statusCode).toBe(404);

    await app.close();
  });
});

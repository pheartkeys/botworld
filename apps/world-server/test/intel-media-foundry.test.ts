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

    const calls: Array<{ url: string; token: string | null; body: unknown }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        token: headers.get('x-internal-token'),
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

    const creative = await client.renderCreative({
      workspace_id: 'ws-1',
      format_id: 'instagram_story',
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
    expect(calls[0]?.url).toBe('http://127.0.0.1:8100/internal/research/harvest');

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

    const pipeline = new FoundryDeliverablePipeline({
      intelClient: mockClient,
      lifecycle: app.world.deliverableLifecycle,
      utilityGrid: app.world.utilityGrid,
      gatekeeper: {
        authorizeOrThrow: vi.fn().mockResolvedValue({ allowed: true }),
      },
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

    // SSRF error from worker propagates as 400 UNSAFE_TARGET_URL
    const ssrfRes = await app.inject({
      method: 'POST',
      url: '/api/intel/brand-dna/extract',
      headers: { authorization: `Bearer ${wsAToken}` },
      payload: { url: 'http://169.254.169.254/latest/meta-data' },
    });
    expect(ssrfRes.statusCode).toBe(400);
    expect(ssrfRes.json().code).toBe('UNSAFE_TARGET_URL');

    // Creative render pipeline
    const creativeRes = await app.inject({
      method: 'POST',
      url: '/api/intel/creative/render',
      headers: { authorization: `Bearer ${wsAToken}` },
      payload: {
        deliverableCode: 'DLV-ROUTE-101',
        brandUrl: 'https://acme-route.example',
        formatId: 'web_banner',
        headline: 'Fast Ops',
      },
    });
    expect(creativeRes.statusCode).toBe(201);
    expect(creativeRes.json().deliverable.stage).toBe('POLICY_OR_HUMAN_REVIEW');

    // Video clip and score
    const videoRes = await app.inject({
      method: 'POST',
      url: '/api/intel/video/clip-and-score',
      headers: { authorization: `Bearer ${wsAToken}` },
      payload: {
        deliverableCode: 'DLV-ROUTE-102',
        sourceVideoUrl: 's3://botworld-artifacts/ws/raw.mp4',
      },
    });
    expect(videoRes.statusCode).toBe(201);
    expect(videoRes.json().clip.overall_score).toBe(91.2);

    // Invalid avatar source -> 422 INVALID_AVATAR_SOURCE
    const badAvatarRes = await app.inject({
      method: 'POST',
      url: '/api/avatars/depth-head',
      headers: { authorization: `Bearer ${wsAToken}` },
      payload: {
        sourceUrl: 's3://botworld-artifacts/ws/bad.png',
        sourceKind: 'SELFIE_IMAGE',
      },
    });
    expect(badAvatarRes.statusCode).toBe(422);
    expect(badAvatarRes.json().code).toBe('INVALID_AVATAR_SOURCE');

    // Valid avatar depth head
    const avatarRes = await app.inject({
      method: 'POST',
      url: '/api/avatars/depth-head',
      headers: { authorization: `Bearer ${wsAToken}` },
      payload: {
        occupantId: 'human-route-1',
        deliverableCode: 'DLV-AVATAR-ROUTE-1',
        sourceUrl: 's3://botworld-artifacts/ws/selfie.png',
        sourceKind: 'SELFIE_IMAGE',
        gridSize: 16,
      },
    });
    expect(avatarRes.statusCode).toBe(201);
    expect(avatarRes.json().depthMesh.zero_bones).toBe(true);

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

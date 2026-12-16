import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { compileAgentOutputToA2ui } from '@botworld/a2ui';
import { IntelMediaRepo, withTenantContext, type DbPool } from '@botworld/db';
import {
  AvatarSourceKindSchema,
  CREATIVE_GRID_POSITIONS,
  CREATIVE_MODES,
  CreativeFormatSchema,
  HexColorSchema,
  ResearchChannelSchema,
  TranscriptWordSchema,
} from '@botworld/shared';
import { z } from 'zod';
import type { UtilityGridService } from '../civic/utility-grid.js';
import { IllegalDeliverableTransitionError } from '../deliverables/lifecycle-service.js';
import { IntelMediaClientError, type IntelMediaClient } from '../intel-media/client.js';
import {
  authorizeFoundryActionWithPool,
  FoundryPipelineError,
  type FoundryDeliverablePipeline,
  type GatekeeperPort,
} from '../intel-media/foundry-pipeline.js';
import {
  authenticateRequest,
  readSingleHeader,
  type AuthenticatedPrincipal,
  type WorldAuthConfig,
} from './approvals.js';

const DEFAULT_UTILITY_QUOTA_CAP = 10_000;
const DELIVERABLE_CODE_RE = /^DLV-[A-Za-z0-9_-]+$/;
const S3_ARTIFACTS_PREFIX = 's3://botworld-artifacts/';

export interface RegisterIntelMediaRoutesDeps {
  authConfig: WorldAuthConfig;
  dbPool: DbPool;
  ensureDbMigrated: () => Promise<void>;
  intelClient: IntelMediaClient;
  pipeline: FoundryDeliverablePipeline;
  gatekeeper?: GatekeeperPort;
  allowedRunnerOrigins?: string[];
  utilityGrid?: UtilityGridService;
  nowMs?: () => number;
}

type AuthorizedWorkspacePrincipal = AuthenticatedPrincipal & {
  workspaceId: string;
};

const ResearchHarvestBodySchema = z.object({
  channel: ResearchChannelSchema,
  query: z.string().trim().min(1).max(500).optional(),
  targetUrl: z.string().trim().min(1).optional(),
  target_url: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  cdpRelayUrl: z.string().trim().min(1).optional(),
  cdp_relay_url: z.string().trim().min(1).optional(),
  cdpRelayToken: z.string().trim().min(1).optional(),
  cdp_relay_token: z.string().trim().min(1).optional(),
  approvalGrantId: z.string().trim().min(1).optional(),
});

const BrandDnaExtractBodySchema = z.object({
  url: z.string().trim().min(1),
  approvalGrantId: z.string().trim().min(1).optional(),
});

const CreativeRenderBodySchema = z.object({
  deliverableCode: z.string().trim().regex(DELIVERABLE_CODE_RE, 'Deliverable code must match DLV-*'),
  title: z.string().trim().min(1).max(200).optional(),
  brandUrl: z.string().trim().min(1),
  formatId: CreativeFormatSchema,
  mode: z.enum([...CREATIVE_MODES, 'BRAND_CREATIVE']).optional(),
  photoStyleId: z.string().trim().min(1).optional(),
  preferRunnerGpu: z.boolean().optional(),
  runnerGpuUrl: z.string().trim().min(1).optional(),
  headline: z.string().trim().min(1).max(280),
  subheadline: z.string().trim().min(1).max(280).optional(),
  cta: z.string().trim().min(1).max(80).optional(),
  promptOverride: z.string().trim().min(1).max(1000).optional(),
  gridPosition: z
    .enum([...CREATIVE_GRID_POSITIONS, 'middle_left', 'middle_right'])
    .optional(),
  approvalGrantId: z.string().trim().min(1).optional(),
});

const VideoClipBodySchema = z.object({
  deliverableCode: z
    .string()
    .trim()
    .regex(DELIVERABLE_CODE_RE, 'Deliverable code must match DLV-*')
    .optional(),
  title: z.string().trim().min(1).max(200).optional(),
  sourceVideoUrl: z.string().trim().min(1).optional(),
  source_video_url: z.string().trim().min(1).optional(),
  startSec: z.number().nonnegative().optional(),
  endSec: z.number().positive().optional(),
  captionStyle: z.string().trim().min(1).optional(),
  transcriptWords: z.array(TranscriptWordSchema).optional(),
  approvalGrantId: z.string().trim().min(1).optional(),
});

const AvatarDepthHeadBodySchema = z.object({
  occupantId: z.string().trim().min(1).optional(),
  deliverableCode: z
    .string()
    .trim()
    .regex(DELIVERABLE_CODE_RE, 'Deliverable code must match DLV-*')
    .optional(),
  title: z.string().trim().min(1).max(200).optional(),
  sourceUrl: z.string().trim().min(1).optional(),
  source_url: z.string().trim().min(1).optional(),
  sourceKind: AvatarSourceKindSchema.optional(),
  source_kind: AvatarSourceKindSchema.optional(),
  gridSize: z.number().int().min(16).max(96).optional(),
  requireFaceDetection: z.boolean().optional(),
  primaryColorHex: HexColorSchema.optional(),
  collarColorHex: HexColorSchema.optional(),
  accessory: z.string().trim().min(1).optional(),
  approvalGrantId: z.string().trim().min(1).optional(),
});

const AssetsQuerySchema = z.object({
  deliverableCode: z
    .string()
    .trim()
    .regex(DELIVERABLE_CODE_RE, 'Deliverable code must match DLV-*')
    .optional(),
});

function normalizeAllowedOrigins(origins?: string[]): Set<string> {
  const allowed = new Set<string>();
  for (const raw of origins ?? []) {
    try {
      const parsed = new URL(raw);
      if (
        (parsed.protocol === 'http:' ||
          parsed.protocol === 'https:' ||
          parsed.protocol === 'ws:' ||
          parsed.protocol === 'wss:') &&
        parsed.origin !== 'null'
      ) {
        allowed.add(parsed.origin);
      }
    } catch {
      // Ignore invalid configured origin entries
    }
  }
  return allowed;
}

function assertAllowedRunnerOrigin(
  rawUrl: string | undefined,
  allowedOrigins: ReadonlySet<string>,
  fieldName: string,
): void {
  if (!rawUrl) {
    return;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new FoundryPipelineError(
      'UNTRUSTED_RUNNER_RELAY_ORIGIN',
      403,
      `${fieldName} is not a valid runner relay URL`,
    );
  }
  if (
    (parsed.protocol !== 'http:' &&
      parsed.protocol !== 'https:' &&
      parsed.protocol !== 'ws:' &&
      parsed.protocol !== 'wss:') ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.origin === 'null' ||
    !allowedOrigins.has(parsed.origin)
  ) {
    throw new FoundryPipelineError(
      'UNTRUSTED_RUNNER_RELAY_ORIGIN',
      403,
      `${fieldName} origin "${parsed.origin}" is not authorized in allowedRunnerOrigins`,
    );
  }
}

function assertWorkspaceScopedArtifactUri(
  uri: string,
  expectedWorkspaceId: string,
): void {
  if (!uri.toLowerCase().startsWith('s3://')) {
    return;
  }
  if (!uri.startsWith(S3_ARTIFACTS_PREFIX)) {
    throw new FoundryPipelineError(
      'CROSS_WORKSPACE_ARTIFACT_FORBIDDEN',
      403,
      `Artifact URI must reside under s3://botworld-artifacts/${expectedWorkspaceId}/`,
    );
  }
  const remainder = uri.slice(S3_ARTIFACTS_PREFIX.length);
  const slashIdx = remainder.indexOf('/');
  if (slashIdx <= 0 || slashIdx === remainder.length - 1) {
    throw new FoundryPipelineError(
      'CROSS_WORKSPACE_ARTIFACT_FORBIDDEN',
      403,
      `Malformed artifact URI "${uri}"`,
    );
  }
  const uriWorkspace = remainder.slice(0, slashIdx);
  const relKey = remainder.slice(slashIdx + 1);
  if (
    uriWorkspace !== expectedWorkspaceId ||
    relKey.includes('\\') ||
    relKey.startsWith('/') ||
    relKey.split('/').some((part) => part === '' || part === '.' || part === '..')
  ) {
    throw new FoundryPipelineError(
      'CROSS_WORKSPACE_ARTIFACT_FORBIDDEN',
      403,
      `Cross-workspace or unsafe artifact URI access denied for workspace ${expectedWorkspaceId}`,
    );
  }
}

async function requireWorkspacePrincipal(
  request: FastifyRequest,
  reply: FastifyReply,
  authConfig: WorldAuthConfig,
): Promise<AuthorizedWorkspacePrincipal | null> {
  const auth = await authenticateRequest(request, authConfig);

  if (auth.status === 'anonymous') {
    await reply.code(401).send({
      code: 'AUTHENTICATION_REQUIRED',
      message: 'Authenticated workspace session is required for intel-media endpoints.',
    });
    return null;
  }

  if (auth.status === 'invalid_token') {
    await reply.code(401).send({
      code: 'INVALID_AUTH_TOKEN',
      message: auth.reason,
    });
    return null;
  }

  const principal = auth.principal;
  if (!principal.workspaceId) {
    await reply.code(403).send({
      code: 'WORKSPACE_SCOPE_REQUIRED',
      message: 'Authenticated principal is not bound to an authorized workspace.',
    });
    return null;
  }

  const headerWorkspaceId = readSingleHeader(request.headers['x-workspace-id']);
  if (headerWorkspaceId && headerWorkspaceId !== principal.workspaceId) {
    await reply.code(403).send({
      code: 'WORKSPACE_MISMATCH',
      message: 'Header x-workspace-id does not match authenticated token workspace.',
    });
    return null;
  }

  const headerOccupantId = readSingleHeader(request.headers['x-occupant-id']);
  if (headerOccupantId && headerOccupantId !== principal.occupantId) {
    await reply.code(403).send({
      code: 'UNAUTHORIZED_OCCUPANT',
      message: 'Header x-occupant-id does not match authenticated occupant principal.',
    });
    return null;
  }

  for (const container of [request.query, request.body]) {
    if (container && typeof container === 'object' && !Array.isArray(container)) {
      const rec = container as Record<string, unknown>;
      for (const candidate of [rec.workspaceId, rec.workspace_id]) {
        if (
          candidate !== undefined &&
          (typeof candidate !== 'string' || candidate.trim() !== principal.workspaceId)
        ) {
          await reply.code(403).send({
            code: 'WORKSPACE_MISMATCH',
            message: 'Requested workspaceId does not match authenticated token workspace.',
          });
          return null;
        }
      }
    }
  }

  return principal as AuthorizedWorkspacePrincipal;
}

function sendIntelMediaRouteError(reply: FastifyReply, err: unknown) {
  if (err instanceof IntelMediaClientError || err instanceof FoundryPipelineError) {
    return reply.code(err.statusCode).send({
      code: err.code,
      message: err.message,
    });
  }
  if (err instanceof IllegalDeliverableTransitionError) {
    return reply.code(409).send({
      code: 'ILLEGAL_DELIVERABLE_TRANSITION',
      message: err.message,
    });
  }
  if (
    err &&
    typeof err === 'object' &&
    'statusCode' in err &&
    typeof (err as { statusCode: unknown }).statusCode === 'number'
  ) {
    const typed = err as {
      statusCode: number;
      code?: string;
      message?: string;
      approvalRequestId?: string;
      collarIndicator?: string;
      a2uiEnvelopes?: unknown;
      a2uiSurface?: unknown;
    };
    return reply.code(typed.statusCode).send({
      code: typed.code ?? 'APPROVAL_REQUIRED',
      message: typed.message ?? 'Action blocked by policy gatekeeper',
      ...(typed.approvalRequestId !== undefined
        ? { approvalRequestId: typed.approvalRequestId }
        : {}),
      ...(typed.collarIndicator !== undefined
        ? { collarIndicator: typed.collarIndicator }
        : {}),
      ...(typed.a2uiEnvelopes !== undefined
        ? { a2uiEnvelopes: typed.a2uiEnvelopes }
        : {}),
      ...(typed.a2uiSurface !== undefined ? { a2uiSurface: typed.a2uiSurface } : {}),
    });
  }
  throw err;
}

interface IntelMediaRoutesState {
  deps: RegisterIntelMediaRoutesDeps;
  nowMs: () => number;
  allowedRunnerOrigins: Set<string>;
  videoSeq: number;
}

const intelMediaRoutesState = new WeakMap<FastifyInstance, IntelMediaRoutesState>();

/**
 * Registers authenticated, tenant-scoped `/api/intel/*` and `/api/avatars/depth-head`
 * routes backed by `IntelMediaClient`, `FoundryDeliverablePipeline`, `IntelMediaRepo`
 * (`FORCE ROW LEVEL SECURITY`), and `UtilityGridService`.
 */
export async function registerIntelMediaRoutes(
  app: FastifyInstance,
  deps: RegisterIntelMediaRoutesDeps,
): Promise<void> {
  const nextNowMs = deps.nowMs ?? deps.authConfig.nowMs ?? Date.now;
  const nextOrigins = normalizeAllowedOrigins(deps.allowedRunnerOrigins);
  const existing = intelMediaRoutesState.get(app);
  if (existing) {
    existing.deps = deps;
    existing.nowMs = nextNowMs;
    existing.allowedRunnerOrigins = nextOrigins;
    return;
  }

  const state: IntelMediaRoutesState = {
    deps,
    nowMs: nextNowMs,
    allowedRunnerOrigins: nextOrigins,
    videoSeq: 0,
  };
  intelMediaRoutesState.set(app, state);

  app.post('/api/intel/research/harvest', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(request, reply, state.deps.authConfig);
    if (!principal) return;

    const parsed = ResearchHarvestBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_RESEARCH_HARVEST_REQUEST',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    const targetUrl = parsed.data.targetUrl ?? parsed.data.target_url;
    const cdpRelayUrl = parsed.data.cdpRelayUrl ?? parsed.data.cdp_relay_url;
    const cdpRelayToken = parsed.data.cdpRelayToken ?? parsed.data.cdp_relay_token;

    try {
      assertAllowedRunnerOrigin(cdpRelayUrl, state.allowedRunnerOrigins, 'cdpRelayUrl');

      if (state.deps.gatekeeper) {
        await state.deps.ensureDbMigrated();
        await authorizeFoundryActionWithPool(state.deps.dbPool, state.deps.gatekeeper, {
          workspaceId: principal.workspaceId,
          occupantId: principal.occupantId,
          actorOccupantId: principal.occupantId,
          action: 'IntelMedia.HarvestResearch',
          actionKey: 'IntelMedia.HarvestResearch',
          summary: `Harvest multi-source research on channel ${parsed.data.channel}`,
          spendCredits: 1,
          ...(parsed.data.approvalGrantId
            ? { approvalGrantId: parsed.data.approvalGrantId }
            : {}),
          nowMs: state.nowMs(),
        });
      }

      const result = await state.deps.intelClient.harvestResearch({
        workspace_id: principal.workspaceId,
        channel: parsed.data.channel,
        ...(parsed.data.query ? { query: parsed.data.query } : {}),
        ...(targetUrl ? { target_url: targetUrl } : {}),
        ...(parsed.data.limit !== undefined ? { limit: parsed.data.limit } : {}),
        ...(cdpRelayUrl ? { cdp_relay_url: cdpRelayUrl } : {}),
        ...(cdpRelayToken ? { cdp_relay_token: cdpRelayToken } : {}),
      });

      state.deps.utilityGrid?.recordDraw({
        workspaceId: principal.workspaceId,
        grid: 'CONTEXT_FIBER',
        units: 1,
        quotaCap: DEFAULT_UTILITY_QUOTA_CAP,
      });

      const summaryText =
        result.items.length > 0
          ? `Research (${result.channel}): ` +
            result.items
              .map((item) => `${item.title} — ${item.summary}`)
              .join(' | ')
          : `Research (${result.channel}): status ${result.status}${result.error_code ? ` (${result.error_code})` : ''}`;

      const a2uiBriefing = compileAgentOutputToA2ui({
        surfaceId: `research:${result.channel}:${state.nowMs()}`,
        rawText: summaryText,
      });

      return reply.code(200).send({
        ...result,
        a2uiBriefing,
      });
    } catch (err) {
      return sendIntelMediaRouteError(reply, err);
    }
  });

  app.post('/api/intel/brand-dna/extract', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(request, reply, state.deps.authConfig);
    if (!principal) return;

    const parsed = BrandDnaExtractBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_BRAND_DNA_REQUEST',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    try {
      if (state.deps.gatekeeper) {
        await state.deps.ensureDbMigrated();
        await authorizeFoundryActionWithPool(state.deps.dbPool, state.deps.gatekeeper, {
          workspaceId: principal.workspaceId,
          occupantId: principal.occupantId,
          actorOccupantId: principal.occupantId,
          action: 'IntelMedia.ExtractBrandDna',
          actionKey: 'IntelMedia.ExtractBrandDna',
          summary: `Extract BrandDNA for ${parsed.data.url}`,
          spendCredits: 1,
          ...(parsed.data.approvalGrantId
            ? { approvalGrantId: parsed.data.approvalGrantId }
            : {}),
          nowMs: state.nowMs(),
        });
      }

      const extracted = await state.deps.intelClient.extractBrandDna({
        workspace_id: principal.workspaceId,
        url: parsed.data.url,
      });

      state.deps.utilityGrid?.recordDraw({
        workspaceId: principal.workspaceId,
        grid: 'MEMORY_WATERWORKS',
        units: 1,
        quotaCap: DEFAULT_UTILITY_QUOTA_CAP,
      });

      await state.deps.ensureDbMigrated();
      const brandDna = await withTenantContext(
        state.deps.dbPool,
        { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
        (tx) =>
          IntelMediaRepo.upsertBrandDna(tx, {
            ...extracted,
            workspaceId: principal.workspaceId,
            workspace_id: principal.workspaceId,
            nowMs: state.nowMs(),
          }),
      );

      return reply.code(200).send({ brandDna });
    } catch (err) {
      return sendIntelMediaRouteError(reply, err);
    }
  });

  app.get('/api/intel/brand-dna', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(request, reply, state.deps.authConfig);
    if (!principal) return;

    await state.deps.ensureDbMigrated();
    const profiles = await withTenantContext(
      state.deps.dbPool,
      { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
      (tx) => IntelMediaRepo.listBrandDna(tx),
    );
    return reply.code(200).send({ profiles });
  });

  app.post('/api/intel/creative/render', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(request, reply, state.deps.authConfig);
    if (!principal) return;

    const parsed = CreativeRenderBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_CREATIVE_RENDER_REQUEST',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    try {
      assertAllowedRunnerOrigin(
        parsed.data.runnerGpuUrl,
        state.allowedRunnerOrigins,
        'runnerGpuUrl',
      );

      await state.deps.ensureDbMigrated();
      const result = await state.deps.pipeline.runBrandCreativeDeliverableWithPool(
        state.deps.dbPool,
        {
          workspaceId: principal.workspaceId,
          actorOccupantId: principal.occupantId,
          deliverableCode: parsed.data.deliverableCode,
          ...(parsed.data.title ? { title: parsed.data.title } : {}),
          brandUrl: parsed.data.brandUrl,
          formatId: parsed.data.formatId,
          ...(parsed.data.mode ? { mode: parsed.data.mode } : {}),
          ...(parsed.data.photoStyleId
            ? { photoStyleId: parsed.data.photoStyleId }
            : {}),
          ...(parsed.data.preferRunnerGpu !== undefined
            ? { preferRunnerGpu: parsed.data.preferRunnerGpu }
            : {}),
          ...(parsed.data.runnerGpuUrl
            ? { runnerGpuUrl: parsed.data.runnerGpuUrl }
            : {}),
          headline: parsed.data.headline,
          ...(parsed.data.subheadline
            ? { subheadline: parsed.data.subheadline }
            : {}),
          ...(parsed.data.cta ? { cta: parsed.data.cta } : {}),
          ...(parsed.data.promptOverride
            ? { promptOverride: parsed.data.promptOverride }
            : {}),
          ...(parsed.data.gridPosition
            ? { gridPosition: parsed.data.gridPosition }
            : {}),
          ...(parsed.data.approvalGrantId
            ? { approvalGrantId: parsed.data.approvalGrantId }
            : {}),
          nowMs: state.nowMs(),
        },
      );

      return reply.code(201).send(result);
    } catch (err) {
      return sendIntelMediaRouteError(reply, err);
    }
  });

  app.post('/api/intel/video/clip-and-score', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(request, reply, state.deps.authConfig);
    if (!principal) return;

    const parsed = VideoClipBodySchema.safeParse(request.body ?? {});
    const sourceVideoUrl =
      parsed.success
        ? (parsed.data.sourceVideoUrl ?? parsed.data.source_video_url)
        : undefined;

    if (!parsed.success || !sourceVideoUrl) {
      return reply.code(400).send({
        code: 'INVALID_VIDEO_CLIP_REQUEST',
        message: parsed.success
          ? 'sourceVideoUrl is required'
          : parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    const currentMs = state.nowMs();
    const deliverableCode =
      parsed.data.deliverableCode ?? `DLV-VID-${currentMs}-${++state.videoSeq}`;

    try {
      assertWorkspaceScopedArtifactUri(sourceVideoUrl, principal.workspaceId);

      await state.deps.ensureDbMigrated();
      const result = await state.deps.pipeline.runVideoClipDeliverableWithPool(
        state.deps.dbPool,
        {
          workspaceId: principal.workspaceId,
          actorOccupantId: principal.occupantId,
          deliverableCode,
          ...(parsed.data.title ? { title: parsed.data.title } : {}),
          sourceVideoUrl,
          ...(parsed.data.startSec !== undefined
            ? { startSec: parsed.data.startSec }
            : {}),
          ...(parsed.data.endSec !== undefined ? { endSec: parsed.data.endSec } : {}),
          ...(parsed.data.captionStyle
            ? { captionStyle: parsed.data.captionStyle }
            : {}),
          ...(parsed.data.transcriptWords
            ? { transcriptWords: parsed.data.transcriptWords }
            : {}),
          ...(parsed.data.approvalGrantId
            ? { approvalGrantId: parsed.data.approvalGrantId }
            : {}),
          nowMs: currentMs,
        },
      );

      return reply.code(201).send(result);
    } catch (err) {
      return sendIntelMediaRouteError(reply, err);
    }
  });

  app.get('/api/intel/assets', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(request, reply, state.deps.authConfig);
    if (!principal) return;

    const parsedQuery = AssetsQuerySchema.safeParse(request.query ?? {});
    if (!parsedQuery.success) {
      return reply.code(400).send({
        code: 'INVALID_ASSETS_QUERY',
        message: parsedQuery.error.issues.map((i) => i.message).join('; '),
      });
    }

    await state.deps.ensureDbMigrated();
    const assets = await withTenantContext(
      state.deps.dbPool,
      { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
      (tx) =>
        IntelMediaRepo.listCreativeAssets(
          tx,
          parsedQuery.data.deliverableCode
            ? { deliverableCode: parsedQuery.data.deliverableCode }
            : undefined,
        ),
    );
    return reply.code(200).send({ assets });
  });

  app.post('/api/avatars/depth-head', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(request, reply, state.deps.authConfig);
    if (!principal) return;

    const parsed = AvatarDepthHeadBodySchema.safeParse(request.body ?? {});
    const sourceUrl = parsed.success
      ? (parsed.data.sourceUrl ?? parsed.data.source_url)
      : undefined;

    if (!parsed.success || !sourceUrl) {
      return reply.code(400).send({
        code: 'INVALID_AVATAR_DEPTH_HEAD_REQUEST',
        message: parsed.success
          ? 'sourceUrl is required'
          : parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    if (
      parsed.data.occupantId !== undefined &&
      parsed.data.occupantId !== principal.occupantId
    ) {
      return reply.code(403).send({
        code: 'UNAUTHORIZED_OCCUPANT',
        message: `Authenticated occupant "${principal.occupantId}" cannot overwrite avatar depth mesh for "${parsed.data.occupantId}".`,
      });
    }

    const sourceKind =
      parsed.data.sourceKind ?? parsed.data.source_kind ?? 'SELFIE_IMAGE';

    try {
      assertWorkspaceScopedArtifactUri(sourceUrl, principal.workspaceId);

      await state.deps.ensureDbMigrated();
      const result = await state.deps.pipeline.runAvatarDepthHeadBuildWithPool(
        state.deps.dbPool,
        {
          workspaceId: principal.workspaceId,
          actorOccupantId: principal.occupantId,
          targetOccupantId: principal.occupantId,
          ...(parsed.data.deliverableCode
            ? { deliverableCode: parsed.data.deliverableCode }
            : {}),
          ...(parsed.data.title ? { title: parsed.data.title } : {}),
          sourceUrl,
          sourceKind,
          ...(parsed.data.gridSize !== undefined
            ? { gridSize: parsed.data.gridSize }
            : {}),
          ...(parsed.data.requireFaceDetection !== undefined
            ? { requireFaceDetection: parsed.data.requireFaceDetection }
            : {}),
          ...(parsed.data.primaryColorHex
            ? { primaryColorHex: parsed.data.primaryColorHex }
            : {}),
          ...(parsed.data.collarColorHex
            ? { collarColorHex: parsed.data.collarColorHex }
            : {}),
          ...(parsed.data.accessory ? { accessory: parsed.data.accessory } : {}),
          ...(parsed.data.approvalGrantId
            ? { approvalGrantId: parsed.data.approvalGrantId }
            : {}),
          nowMs: state.nowMs(),
        },
      );

      return reply.code(201).send(result);
    } catch (err) {
      return sendIntelMediaRouteError(reply, err);
    }
  });

  app.get('/api/avatars/depth-head', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(request, reply, state.deps.authConfig);
    if (!principal) return;

    await state.deps.ensureDbMigrated();
    const depthMesh = await withTenantContext(
      state.deps.dbPool,
      { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
      (tx) => IntelMediaRepo.getAvatarDepthMesh(tx, principal.occupantId),
    );
    if (
      !depthMesh ||
      depthMesh.occupantId !== principal.occupantId ||
      depthMesh.workspaceId !== principal.workspaceId
    ) {
      return reply.code(404).send({
        code: 'AVATAR_DEPTH_MESH_NOT_FOUND',
        message: `Avatar depth mesh for ${principal.occupantId} was not found.`,
      });
    }
    return reply.code(200).send({ depthMesh });
  });

  app.get<{ Params: { occupantId: string } }>(
    '/api/avatars/depth-head/:occupantId',
    async (request, reply) => {
      const principal = await requireWorkspacePrincipal(request, reply, state.deps.authConfig);
      if (!principal) return;

      const occupantId = request.params.occupantId?.trim();
      if (!occupantId) {
        return reply.code(400).send({
          code: 'INVALID_OCCUPANT_ID',
          message: 'occupantId must be non-empty',
        });
      }

      await state.deps.ensureDbMigrated();
      const depthMesh = await withTenantContext(
        state.deps.dbPool,
        { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
        (tx) => IntelMediaRepo.getAvatarDepthMesh(tx, occupantId),
      );
      if (
        !depthMesh ||
        depthMesh.occupantId !== occupantId ||
        depthMesh.workspaceId !== principal.workspaceId
      ) {
        return reply.code(404).send({
          code: 'AVATAR_DEPTH_MESH_NOT_FOUND',
          message: `Avatar depth mesh for ${occupantId} was not found.`,
        });
      }
      return reply.code(200).send({ depthMesh });
    },
  );
}

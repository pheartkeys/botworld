import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  AutoRepostPolicySchema,
  SocialEngagementMetricsSchema,
  SocialPlatformSchema,
  TelemetryWeatherSchema,
} from '@botworld/shared';
import { z } from 'zod';
import {
  authenticateRequest,
  readSingleHeader,
  type AuthenticatedPrincipal,
  type WorldAuthConfig,
} from './approvals.js';
import { SocialConnectorError } from '../social/connector-base.js';
import type { SocialCalendarService } from '../social/calendar-service.js';
import type { UnifiedInboxService } from '../social/inbox-service.js';

export interface RegisterSocialRoutesDeps {
  authConfig: WorldAuthConfig;
  calendarService: SocialCalendarService;
  inboxService: UnifiedInboxService;
  ensureDbMigrated?: () => Promise<void>;
  nowMs?: () => number;
}

interface SocialRoutesState {
  deps: RegisterSocialRoutesDeps;
  nowMs: () => number;
}

const socialRoutesState = new WeakMap<FastifyInstance, SocialRoutesState>();

const CreateCampaignBodySchema = z.object({
  title: z.string().trim().min(1),
  baseText: z.string().min(1),
  platforms: z.array(SocialPlatformSchema).optional(),
  platformOverrides: z.record(SocialPlatformSchema, z.string()).optional(),
  scheduledAtMs: z.number().nonnegative(),
  autoRepostPolicy: AutoRepostPolicySchema.optional(),
  deliverableCode: z.string().regex(/^DLV-[A-Za-z0-9_-]+$/).optional(),
});

const PublishDueBodySchema = z.object({
  nowMs: z.number().nonnegative().optional(),
  approvalGrantId: z.string().min(1).optional(),
});

const EvaluateAutoRepostBodySchema = z.object({
  nowMs: z.number().nonnegative().optional(),
  weather: TelemetryWeatherSchema,
  approvalGrantId: z.string().min(1).optional(),
});

const ReplyBodySchema = z.object({
  body: z.string().min(1),
  platform: SocialPlatformSchema.optional(),
  approvalGrantId: z.string().min(1).optional(),
});

type AuthorizedWorkspacePrincipal = AuthenticatedPrincipal & {
  workspaceId: string;
};

async function requireWorkspacePrincipal(
  request: FastifyRequest,
  reply: FastifyReply,
  authConfig: WorldAuthConfig,
): Promise<AuthorizedWorkspacePrincipal | null> {
  const auth = await authenticateRequest(request, authConfig);

  if (auth.status === 'anonymous') {
    await reply.code(401).send({
      code: 'AUTHENTICATION_REQUIRED',
      message: 'Authenticated workspace session is required for social endpoints.',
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

  return principal as AuthorizedWorkspacePrincipal;
}

function sendSocialError(reply: FastifyReply, err: unknown) {
  if (err instanceof SocialConnectorError) {
    return reply.code(err.statusCode).send({
      code: err.code,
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
      code: typed.code ?? 'GATEKEEPER_ERROR',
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

/**
 * Registers authenticated, tenant-scoped `/api/social/*` routes for editorial campaigns,
 * post variant publishing, engagement auto-repost, and unified Reply/DM inbox.
 */
export async function registerSocialRoutes(
  app: FastifyInstance,
  deps: RegisterSocialRoutesDeps,
): Promise<void> {
  const nextNowMs = deps.nowMs ?? deps.authConfig.nowMs ?? Date.now;
  const existing = socialRoutesState.get(app);
  if (existing) {
    existing.deps = deps;
    existing.nowMs = nextNowMs;
    return;
  }

  const state: SocialRoutesState = { deps, nowMs: nextNowMs };
  socialRoutesState.set(app, state);

  app.get('/api/social/campaigns', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(request, reply, state.deps.authConfig);
    if (!principal) return;
    return reply.code(200).send({
      campaigns: state.deps.calendarService.listCampaigns(principal.workspaceId),
    });
  });

  app.post('/api/social/campaigns', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(request, reply, state.deps.authConfig);
    if (!principal) return;

    const parsed = CreateCampaignBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_CAMPAIGN_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    try {
      const campaign = state.deps.calendarService.createCampaignWithVariants({
        workspaceId: principal.workspaceId,
        actorOccupantId: principal.occupantId,
        title: parsed.data.title,
        baseText: parsed.data.baseText,
        ...(parsed.data.platforms ? { platforms: parsed.data.platforms } : {}),
        ...(parsed.data.platformOverrides
          ? { platformOverrides: parsed.data.platformOverrides }
          : {}),
        scheduledAtMs: parsed.data.scheduledAtMs,
        ...(parsed.data.autoRepostPolicy
          ? { autoRepostPolicy: parsed.data.autoRepostPolicy }
          : {}),
        ...(parsed.data.deliverableCode
          ? { deliverableCode: parsed.data.deliverableCode }
          : {}),
      });
      return reply.code(201).send(campaign);
    } catch (err) {
      return sendSocialError(reply, err);
    }
  });

  app.post('/api/social/campaigns/publish-due', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(request, reply, state.deps.authConfig);
    if (!principal) return;

    const parsed = PublishDueBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_PUBLISH_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    try {
      await state.deps.ensureDbMigrated?.();
      const receipts = await state.deps.calendarService.publishDuePosts(
        parsed.data.nowMs ?? state.nowMs(),
        {
          workspaceId: principal.workspaceId,
          actorOccupantId: principal.occupantId,
          ...(parsed.data.approvalGrantId
            ? { approvalGrantId: parsed.data.approvalGrantId }
            : {}),
        },
      );
      return reply.code(200).send({ receipts });
    } catch (err) {
      return sendSocialError(reply, err);
    }
  });

  app.post<{ Params: { variantId: string } }>(
    '/api/social/variants/:variantId/engagement',
    async (request, reply) => {
      const principal = await requireWorkspacePrincipal(request, reply, state.deps.authConfig);
      if (!principal) return;

      const parsed = SocialEngagementMetricsSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: 'INVALID_ENGAGEMENT_METRICS',
          message: parsed.error.issues.map((i) => i.message).join('; '),
        });
      }

      const ownsVariant = state.deps.calendarService
        .listCampaigns(principal.workspaceId)
        .some((c) => c.variants.some((v) => v.id === request.params.variantId));
      if (!ownsVariant) {
        return reply.code(404).send({
          code: 'VARIANT_NOT_FOUND',
          message: `Variant ${request.params.variantId} was not found`,
        });
      }

      try {
        const engagementScore = state.deps.calendarService.recordEngagement(
          request.params.variantId,
          parsed.data,
        );
        return reply.code(200).send({
          variantId: request.params.variantId,
          engagementScore,
        });
      } catch (err) {
        return sendSocialError(reply, err);
      }
    },
  );

  app.post('/api/social/auto-repost/evaluate', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(request, reply, state.deps.authConfig);
    if (!principal) return;

    const parsed = EvaluateAutoRepostBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_AUTO_REPOST_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    try {
      await state.deps.ensureDbMigrated?.();
      const receipts = await state.deps.calendarService.evaluateAutoReposts({
        nowMs: parsed.data.nowMs ?? state.nowMs(),
        weather: parsed.data.weather,
        workspaceId: principal.workspaceId,
        ...(parsed.data.approvalGrantId
          ? { approvalGrantId: parsed.data.approvalGrantId }
          : {}),
      });
      return reply.code(200).send({ receipts });
    } catch (err) {
      return sendSocialError(reply, err);
    }
  });

  app.get('/api/social/inbox', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(request, reply, state.deps.authConfig);
    if (!principal) return;
    return reply.code(200).send({
      messages: state.deps.inboxService.listMessages(principal.workspaceId),
      mailReplies: state.deps.inboxService.listMailReplies(principal.workspaceId),
    });
  });

  app.post('/api/social/inbox/sync', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(request, reply, state.deps.authConfig);
    if (!principal) return;
    await state.deps.ensureDbMigrated?.();
    const ingested = await state.deps.inboxService.syncAllPlatforms(principal.workspaceId);
    return reply.code(200).send({ ingested });
  });

  app.post<{ Params: { threadId: string } }>(
    '/api/social/inbox/:threadId/reply',
    async (request, reply) => {
      const principal = await requireWorkspacePrincipal(request, reply, state.deps.authConfig);
      if (!principal) return;

      const parsed = ReplyBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: 'INVALID_REPLY_PAYLOAD',
          message: parsed.error.issues.map((i) => i.message).join('; '),
        });
      }

      try {
        await state.deps.ensureDbMigrated?.();
        const message = await state.deps.inboxService.replyToMessage({
          workspaceId: principal.workspaceId,
          threadId: request.params.threadId,
          actorOccupantId: principal.occupantId,
          body: parsed.data.body,
          ...(parsed.data.platform ? { platform: parsed.data.platform } : {}),
          ...(parsed.data.approvalGrantId
            ? { approvalGrantId: parsed.data.approvalGrantId }
            : {}),
          nowMs: state.nowMs(),
        });
        return reply.code(201).send(message);
      } catch (err) {
        return sendSocialError(reply, err);
      }
    },
  );
}

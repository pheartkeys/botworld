import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  CivicChunksRepo,
  withPublicCivicContext,
  withTenantContext,
  type DbPool,
} from '@botworld/db';
import {
  DeliverableManifestV1Schema,
  OccupantPassportV1Schema,
  ZoneKindSchema,
} from '@botworld/shared';
import { z } from 'zod';
import {
  authenticateRequest,
  readSingleHeader,
  type AuthenticatedPrincipal,
  type WorldAuthConfig,
} from './approvals.js';
import {
  FederationError,
  type FederationGateway,
} from '../federation/federation-gateway.js';
import type { FrontierExpansionService } from '../federation/frontier-expansion.js';

export interface RegisterFederationRoutesDeps {
  authConfig: WorldAuthConfig;
  dbPool: DbPool;
  ensureDbMigrated: () => Promise<void>;
  frontierExpansion: FrontierExpansionService;
  federationGateway: FederationGateway;
  nowMs?: () => number;
}

const AnnexFrontierBodySchema = z.object({
  districtKind: ZoneKindSchema.optional(),
  label: z.string().trim().min(1).max(120).optional(),
  metadataJson: z.record(z.string(), z.unknown()).optional(),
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
      message: 'Authenticated workspace session is required for federation endpoints.',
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

function handleFederationError(reply: FastifyReply, err: unknown) {
  if (err instanceof FederationError) {
    return reply.code(err.statusCode).send({
      code: err.code,
      message: err.message,
    });
  }
  throw err;
}

/**
 * Registers authenticated `/api/federation/*` routes for frontier chunk annexation,
 * `OccupantPassport@1.0` admission, and `DeliverableManifest@1.0` transfer.
 */
export async function registerFederationRoutes(
  app: FastifyInstance,
  deps: RegisterFederationRoutesDeps,
): Promise<void> {
  const nowMs = deps.nowMs ?? deps.authConfig.nowMs ?? Date.now;

  app.get('/api/federation/frontier/chunks', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(request, reply, deps.authConfig);
    if (!principal) return;

    await deps.ensureDbMigrated();
    const chunks = await withPublicCivicContext(deps.dbPool, (tx) =>
      CivicChunksRepo.listChunks(tx),
    );
    return reply.code(200).send({ chunks });
  });

  app.post('/api/federation/frontier/annex', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(request, reply, deps.authConfig);
    if (!principal) return;

    const parsed = AnnexFrontierBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_ANNEX_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    await deps.ensureDbMigrated();
    const chunk = await withTenantContext(
      deps.dbPool,
      {
        workspaceId: principal.workspaceId,
        occupantId: principal.occupantId,
      },
      (tx) =>
        deps.frontierExpansion.annexNextFrontierChunk(tx, {
          ownerWorkspaceId: principal.workspaceId,
          ...(parsed.data.districtKind
            ? { districtKind: parsed.data.districtKind }
            : {}),
          ...(parsed.data.label ? { label: parsed.data.label } : {}),
          ...(parsed.data.metadataJson
            ? { metadataJson: parsed.data.metadataJson }
            : {}),
          nowMs: nowMs(),
        }),
    );

    return reply.code(201).send({ chunk });
  });

  app.post('/api/federation/passport/present', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(request, reply, deps.authConfig);
    if (!principal) return;

    const parsed = OccupantPassportV1Schema.safeParse(request.body ?? {});
    if (!parsed.success) {
      const sigIssue = parsed.error.issues.some((i) => i.path.includes('signature'));
      return reply.code(sigIssue ? 403 : 400).send({
        code: sigIssue ? 'INVALID_FEDERATION_SIGNATURE' : 'INVALID_FEDERATION_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    await deps.ensureDbMigrated();
    try {
      const admitted = await withTenantContext(
        deps.dbPool,
        {
          workspaceId: principal.workspaceId,
          occupantId: principal.occupantId,
        },
        (tx) =>
          deps.federationGateway.verifyAndAdmitPassport(
            parsed.data,
            undefined,
            nowMs(),
            { tx },
          ),
      );
      return reply.code(200).send(admitted);
    } catch (err) {
      return handleFederationError(reply, err);
    }
  });

  app.post('/api/federation/deliverables/import', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(request, reply, deps.authConfig);
    if (!principal) return;

    const parsed = DeliverableManifestV1Schema.safeParse(request.body ?? {});
    if (!parsed.success) {
      const sigIssue = parsed.error.issues.some((i) => i.path.includes('signature'));
      return reply.code(sigIssue ? 403 : 400).send({
        code: sigIssue ? 'INVALID_FEDERATION_SIGNATURE' : 'INVALID_FEDERATION_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    await deps.ensureDbMigrated();
    try {
      const deliverable = await withTenantContext(
        deps.dbPool,
        {
          workspaceId: principal.workspaceId,
          occupantId: principal.occupantId,
        },
        (tx) =>
          deps.federationGateway.importDeliverableManifest(
            tx,
            parsed.data,
            principal.workspaceId,
            undefined,
            nowMs(),
            { actorOccupantId: principal.occupantId },
          ),
      );
      return reply.code(201).send({ deliverable });
    } catch (err) {
      return handleFederationError(reply, err);
    }
  });
}

import type { FastifyInstance } from 'fastify';
import { buildDeliverablePassportSurface } from '@botworld/a2ui';
import {
  DeliverablesRepo,
  withTenantContext,
  type DbPool,
} from '@botworld/db';
import {
  readSingleHeader,
  resolveRequestPrincipal,
  type WorldAuthConfig,
} from './approvals.js';

const DELIVERABLE_CODE_RE = /^DLV-[A-Za-z0-9_-]+$/;

export interface RegisterDeliverableRoutesDeps {
  dbPool: DbPool;
  ensureDbMigrated: () => Promise<void>;
  authConfig: WorldAuthConfig;
}

/**
 * Registers tenant-scoped `GET /api/deliverables/:code/passport`, executing inside
 * `withTenantContext` (`FORCE ROW LEVEL SECURITY`) and compiling validated A2UI v1.0
 * `DeliverablePassportCard` envelopes. Returns `404` when absent or hidden by RLS.
 */
export async function registerDeliverableRoutes(
  app: FastifyInstance,
  deps: RegisterDeliverableRoutesDeps,
): Promise<void> {
  app.get<{ Params: { code: string } }>(
    '/api/deliverables/:code/passport',
    async (request, reply) => {
      const principal = await resolveRequestPrincipal(request, deps.authConfig);
      const headerWorkspaceId = readSingleHeader(request.headers['x-workspace-id']);

      if (
        principal?.workspaceId &&
        headerWorkspaceId &&
        headerWorkspaceId !== principal.workspaceId
      ) {
        return reply.code(403).send({
          code: 'WORKSPACE_MISMATCH',
          message:
            'Header x-workspace-id does not match authenticated token workspace.',
        });
      }

      const workspaceId = principal?.workspaceId ?? headerWorkspaceId;
      if (!workspaceId) {
        return reply.code(400).send({
          code: 'WORKSPACE_CONTEXT_REQUIRED',
          message:
            'Missing x-workspace-id header or workspace-scoped authorization.',
        });
      }

      const code = request.params.code?.trim() ?? '';
      if (!DELIVERABLE_CODE_RE.test(code)) {
        return reply.code(404).send({
          code: 'DELIVERABLE_NOT_FOUND',
          message: `Deliverable ${code} was not found.`,
        });
      }

      await deps.ensureDbMigrated();

      const found = await withTenantContext(
        deps.dbPool,
        {
          workspaceId,
          occupantId: principal?.occupantId,
        },
        async (tx) => {
          const deliverable = await DeliverablesRepo.getDeliverableByCode(tx, code);
          if (!deliverable) {
            return null;
          }
          const events = await DeliverablesRepo.listCustodyEvents(tx, deliverable.id);
          return { deliverable, events };
        },
      );

      if (!found) {
        return reply.code(404).send({
          code: 'DELIVERABLE_NOT_FOUND',
          message: `Deliverable ${code} was not found.`,
        });
      }

      const surfaceId = `passport:${found.deliverable.code}`;
      const envelopes = buildDeliverablePassportSurface(
        surfaceId,
        found.deliverable,
        found.events,
      );

      return reply.code(200).send({
        surfaceId,
        deliverable: found.deliverable,
        custodyEvents: found.events,
        envelopes,
      });
    },
  );
}

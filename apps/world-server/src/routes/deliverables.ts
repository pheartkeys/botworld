import type { FastifyInstance } from 'fastify';
import { buildDeliverablePassportSurface } from '@botworld/a2ui';
import {
  DeliverablesRepo,
  withTenantContext,
  type DbPool,
} from '@botworld/db';
import {
  authenticateRequest,
  readSingleHeader,
  type WorldAuthConfig,
} from './approvals.js';

const DELIVERABLE_CODE_RE = /^DLV-[A-Za-z0-9_-]+$/;

export interface RegisterDeliverableRoutesDeps {
  dbPool: DbPool;
  ensureDbMigrated: () => Promise<void>;
  authConfig: WorldAuthConfig;
}

/**
 * Registers authenticated, tenant-scoped `GET /api/deliverables/:code/passport`, executing
 * inside `withTenantContext` (`FORCE ROW LEVEL SECURITY`) using the verified principal's
 * bound `workspaceId`. Rejects unauthenticated/invalid tokens with `401`, mismatched or
 * missing workspace bindings with `403`, and absent/RLS-hidden deliverables with `404`.
 */
export async function registerDeliverableRoutes(
  app: FastifyInstance,
  deps: RegisterDeliverableRoutesDeps,
): Promise<void> {
  const nowMs = deps.authConfig.nowMs ?? Date.now;

  app.get<{ Params: { code: string } }>(
    '/api/deliverables/:code/passport',
    async (request, reply) => {
      const auth = await authenticateRequest(request, deps.authConfig);

      if (auth.status === 'anonymous') {
        return reply.code(401).send({
          code: 'AUTHENTICATION_REQUIRED',
          message:
            'Authenticated workspace session is required to inspect deliverable passports.',
        });
      }

      if (auth.status === 'invalid_token') {
        return reply.code(401).send({
          code: 'INVALID_AUTH_TOKEN',
          message: auth.reason,
        });
      }

      const principal = auth.principal;
      const headerWorkspaceId = readSingleHeader(request.headers['x-workspace-id']);

      if (!principal.workspaceId) {
        return reply.code(403).send({
          code: 'WORKSPACE_SCOPE_REQUIRED',
          message:
            'Authenticated principal is not bound to an authorized workspace.',
        });
      }

      if (headerWorkspaceId && headerWorkspaceId !== principal.workspaceId) {
        return reply.code(403).send({
          code: 'WORKSPACE_MISMATCH',
          message:
            'Header x-workspace-id does not match authenticated token workspace.',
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
          workspaceId: principal.workspaceId,
          occupantId: principal.occupantId,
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
        { nowMs: nowMs() },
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

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { buildFlowExperimentSurface } from '@botworld/a2ui';
import { FlowsRepo, withTenantContext, type DbPool } from '@botworld/db';
import {
  CRM_PIPELINE_STAGES,
  CrmPipelineStageSchema,
  FlowBlueprintSchema,
  FlowBlueprintStatusSchema,
  FlowDomainSchema,
  FlowEdgeSchema,
  FlowNodeSchema,
} from '@botworld/shared';
import { z } from 'zod';
import {
  CrmConcurrencyConflictError,
  CrmNotFoundError,
  CrmOrderNotPaidError,
  CrmPipelineService,
  CrmValidationError,
} from '../crm/crm-pipeline-service.js';
import { IllegalDeliverableTransitionError } from '../deliverables/lifecycle-service.js';
import {
  FlowBlueprintService,
  FlowBlueprintServiceError,
  InvalidFlowBlueprintGraphError,
} from '../flows/flow-blueprint-service.js';
import { VariantExperimentResolver } from '../flows/variant-experiment-resolver.js';
import { ApprovalRequired403Error } from '../gatekeeper/gatekeeper-service.js';
import { CommonsLineageError } from '../intercompany/commons-registry-service.js';
import {
  authenticateRequest,
  readSingleHeader,
  type AuthenticatedPrincipal,
  type WorldAuthConfig,
} from './approvals.js';

const UUID_PARAM_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RegisterFlowsAndCrmRoutesDeps {
  dbPool: DbPool;
  ensureDbMigrated?: () => Promise<void>;
  authConfig: WorldAuthConfig;
  flowService: FlowBlueprintService;
  experimentResolver: VariantExperimentResolver;
  crmService: CrmPipelineService;
  nowMs?: () => number;
}

type AuthorizedWorkspacePrincipal = AuthenticatedPrincipal & {
  workspaceId: string;
};

const CreateBlueprintBodySchema = z.object({
  domain: FlowDomainSchema,
  slug: z.string().trim().min(1).max(160),
  title: z.string().trim().min(1).max(240),
  semver: FlowBlueprintSchema.shape.semver,
  slaTargetMs: z.number().int().positive().optional(),
  nodes: z.array(FlowNodeSchema).min(1),
  edges: z.array(FlowEdgeSchema).default([]),
  status: FlowBlueprintStatusSchema.optional(),
});

const UpdateBlueprintBodySchema = z.object({
  domain: FlowDomainSchema.optional(),
  title: z.string().trim().min(1).max(240).optional(),
  semver: FlowBlueprintSchema.shape.semver.optional(),
  slaTargetMs: z.number().int().positive().nullable().optional(),
  nodes: z.array(FlowNodeSchema).min(1).optional(),
  edges: z.array(FlowEdgeSchema).optional(),
  status: FlowBlueprintStatusSchema.optional(),
});

const CreateVariantBodySchema = z.object({
  name: z.string().trim().min(1).max(160),
  nodesOverride: z.array(FlowNodeSchema).min(1),
  edgesOverride: z.array(FlowEdgeSchema).default([]),
  trafficWeightBps: z.number().int().min(0).max(10_000),
  rebalanceExisting: z.boolean().optional(),
});

const ExecuteFlowRunBodySchema = z.object({
  variantId: z.string().uuid(),
  subjectKey: z.string().trim().min(1).max(200),
  stepTimingsMs: z
    .array(
      z.object({
        activeMs: z.number().nonnegative(),
        waitMs: z.number().nonnegative(),
        reworked: z.boolean().optional(),
      }),
    )
    .optional(),
  converted: z.boolean().optional(),
  revenueCents: z.number().int().nonnegative().optional(),
  spawnDeliverableCode: z
    .string()
    .trim()
    .regex(/^DLV-[A-Za-z0-9_-]+$/)
    .optional(),
  deliverableTitle: z.string().trim().min(1).max(240).optional(),
});

const PublishShowroomBodySchema = z.object({
  showroomSlug: z.string().trim().min(1).max(120),
  parcelCode: z.string().trim().min(1).max(64),
  royaltyBps: z.number().int().min(0).max(5_000),
  hireEscrowCredits: z.number().int().nonnegative(),
  approvalGrantId: z.string().trim().min(1).optional(),
  deliverableCode: z
    .string()
    .trim()
    .regex(/^DLV-[A-Za-z0-9_-]+$/)
    .optional(),
  summary: z.string().trim().min(1).max(1000).optional(),
  chunkX: z.number().int().optional(),
  chunkZ: z.number().int().optional(),
});

const AssignVariantBodySchema = z.object({
  subjectKey: z.string().trim().min(1).max(200),
  experimentId: z.string().trim().min(1).max(200).optional(),
});

const PromoteVariantBodySchema = z.object({
  winningVariantId: z.string().uuid(),
  approvalGrantId: z.string().trim().min(1).optional(),
});

const CreateOpportunityBodySchema = z.object({
  email: z.string().trim().min(1).max(320),
  displayName: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(240).optional(),
  blueprintId: z.string().uuid().optional(),
  variantId: z.string().uuid().optional(),
  sourceOrderId: z.string().uuid().optional(),
  linkedDeliverableCode: z
    .string()
    .trim()
    .regex(/^DLV-[A-Za-z0-9_-]+$/)
    .optional(),
  valueCents: z.number().int().min(0),
  initialStage: CrmPipelineStageSchema.optional(),
});

const MoveOpportunityStageBodySchema = z.object({
  toStage: CrmPipelineStageSchema,
  expectedVersion: z.number().int().min(1),
  linkedDeliverableCode: z
    .string()
    .trim()
    .regex(/^DLV-[A-Za-z0-9_-]+$/)
    .optional(),
});

const CheckoutHandoffBodySchema = z.object({
  orderId: z.string().uuid(),
});

async function requireValidUuidParam(
  reply: FastifyReply,
  rawParam: string | undefined,
  paramName: string,
): Promise<string | null> {
  const trimmed = rawParam?.trim() ?? '';
  if (!UUID_PARAM_RE.test(trimmed)) {
    await reply.code(400).send({
      code: 'INVALID_UUID_PARAM',
      message: `Route parameter "${paramName}" must be a valid UUID.`,
    });
    return null;
  }
  return trimmed;
}

async function requireWorkspacePrincipal(
  request: FastifyRequest,
  reply: FastifyReply,
  authConfig: WorldAuthConfig,
  options?: { forbidVisitingVisaBot?: boolean },
): Promise<AuthorizedWorkspacePrincipal | null> {
  const auth = await authenticateRequest(request, authConfig);
  if (auth.status === 'anonymous') {
    await reply.code(401).send({
      code: 'AUTHENTICATION_REQUIRED',
      message: 'Authenticated workspace session is required.',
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
  if (options?.forbidVisitingVisaBot && principal.kind === 'VISITING_VISA_BOT') {
    await reply.code(403).send({
      code: 'VISITING_VISA_HOST_MUTATION_FORBIDDEN',
      message:
        'VISITING_VISA_BOT principals cannot mutate host FlowBlueprints or CRM pipelines.',
    });
    return null;
  }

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
      message:
        'Header x-workspace-id does not match authenticated token workspace.',
    });
    return null;
  }

  return principal as AuthorizedWorkspacePrincipal;
}

function sendFlowsCrmError(reply: FastifyReply, err: unknown) {
  if (err instanceof ApprovalRequired403Error) {
    return reply.code(403).send({
      code: err.code,
      collarIndicator: err.collarIndicator,
      approvalRequestId: err.approvalRequestId,
      a2uiEnvelopes: err.a2uiEnvelopes,
      message: err.message,
    });
  }
  if (err instanceof InvalidFlowBlueprintGraphError) {
    return reply.code(400).send({
      code: err.code,
      message: err.message,
    });
  }
  if (
    err instanceof FlowBlueprintServiceError ||
    err instanceof CommonsLineageError
  ) {
    return reply.code(err.statusCode).send({
      code: err.code,
      message: err.message,
    });
  }
  if (err instanceof CrmConcurrencyConflictError) {
    return reply.code(409).send({
      code: err.code,
      message: err.message,
      opportunityId: err.opportunityId,
      expectedVersion: err.expectedVersion,
    });
  }
  if (
    err instanceof CrmNotFoundError ||
    err instanceof CrmOrderNotPaidError ||
    err instanceof CrmValidationError
  ) {
    return reply.code(err.statusCode).send({
      code: err.code,
      message: err.message,
    });
  }
  if (err instanceof IllegalDeliverableTransitionError) {
    return reply.code(400).send({
      code: 'ILLEGAL_DELIVERABLE_TRANSITION',
      message: err.message,
    });
  }

  const pgCode =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  if (pgCode === '23505') {
    return reply.code(409).send({
      code: 'FLOW_OR_CRM_CONFLICT',
      message: 'A resource with that unique identifier already exists in this workspace.',
    });
  }
  if (pgCode === '23503') {
    return reply.code(400).send({
      code: 'FLOW_OR_CRM_REFERENCE_NOT_FOUND',
      message: 'Referenced workspace blueprint, variant, or order was not found.',
    });
  }

  throw err;
}

/**
 * Registers authenticated, tenant-scoped REST endpoints for:
 * - Unified `FlowBlueprint` CRUD, runs, and Gatekeeper-gated Boulevard publishing (`/api/flows*`)
 * - Symmetrical A/B experiment evaluation, sticky assignment & winner promotion (`/api/flows/:id/experiments*`)
 * - Optimistically versioned Kanban CRM pipeline & idempotent checkout-to-DLV handoff (`/api/crm/*`)
 */
export async function registerFlowsAndCrmRoutes(
  app: FastifyInstance,
  deps: RegisterFlowsAndCrmRoutesDeps,
): Promise<void> {
  const ensureReady = deps.ensureDbMigrated ?? (async () => {});
  const nowMs = deps.nowMs ?? deps.authConfig.nowMs ?? Date.now;

  // =========================================================================
  // 1. Unified FlowBlueprints (/api/flows)
  // =========================================================================
  app.get('/api/flows', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    await ensureReady();
    const blueprints = await withTenantContext(
      deps.dbPool,
      { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
      (tx) => FlowsRepo.listBlueprints(tx),
    );
    return reply.code(200).send({ blueprints });
  });

  app.post('/api/flows', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(
      request,
      reply,
      deps.authConfig,
      { forbidVisitingVisaBot: true },
    );
    if (!principal) return;

    const parsed = CreateBlueprintBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_FLOW_BLUEPRINT_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    await ensureReady();
    try {
      const created = await withTenantContext(
        deps.dbPool,
        { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
        (tx) =>
          deps.flowService.createBlueprint(tx, {
            workspaceId: principal.workspaceId,
            domain: parsed.data.domain,
            slug: parsed.data.slug,
            title: parsed.data.title,
            semver: parsed.data.semver,
            ...(parsed.data.slaTargetMs !== undefined
              ? { slaTargetMs: parsed.data.slaTargetMs }
              : {}),
            nodes: parsed.data.nodes,
            edges: parsed.data.edges,
            ...(parsed.data.status !== undefined
              ? { status: parsed.data.status }
              : {}),
            nowMs: nowMs(),
          }),
      );
      return reply.code(201).send(created);
    } catch (err) {
      return sendFlowsCrmError(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>('/api/flows/:id', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    const blueprintId = await requireValidUuidParam(
      reply,
      request.params.id,
      'id',
    );
    if (!blueprintId) return;

    await ensureReady();
    const found = await withTenantContext(
      deps.dbPool,
      { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
      async (tx) => {
        const blueprint = await FlowsRepo.getBlueprintById(tx, blueprintId);
        if (!blueprint) {
          return null;
        }
        const variants = await FlowsRepo.listVariants(tx, blueprint.id);
        return { blueprint, variants };
      },
    );
    if (!found) {
      return reply.code(404).send({
        code: 'FLOW_BLUEPRINT_NOT_FOUND',
        message: `FlowBlueprint ${blueprintId} was not found.`,
      });
    }
    return reply.code(200).send(found);
  });

  app.put<{ Params: { id: string } }>('/api/flows/:id', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(
      request,
      reply,
      deps.authConfig,
      { forbidVisitingVisaBot: true },
    );
    if (!principal) return;

    const blueprintId = await requireValidUuidParam(
      reply,
      request.params.id,
      'id',
    );
    if (!blueprintId) return;

    const parsed = UpdateBlueprintBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_FLOW_BLUEPRINT_UPDATE',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    await ensureReady();
    try {
      const blueprint = await withTenantContext(
        deps.dbPool,
        { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
        (tx) =>
          deps.flowService.updateBlueprint(tx, {
            blueprintId,
            workspaceId: principal.workspaceId,
            ...parsed.data,
            nowMs: nowMs(),
          }),
      );
      return reply.code(200).send({ blueprint });
    } catch (err) {
      return sendFlowsCrmError(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>(
    '/api/flows/:id/variants',
    async (request, reply) => {
      const principal = await requireWorkspacePrincipal(
        request,
        reply,
        deps.authConfig,
        { forbidVisitingVisaBot: true },
      );
      if (!principal) return;

      const blueprintId = await requireValidUuidParam(
        reply,
        request.params.id,
        'id',
      );
      if (!blueprintId) return;

      const parsed = CreateVariantBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: 'INVALID_FLOW_VARIANT_PAYLOAD',
          message: parsed.error.issues.map((i) => i.message).join('; '),
        });
      }

      await ensureReady();
      try {
        const variant = await withTenantContext(
          deps.dbPool,
          { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
          (tx) =>
            deps.flowService.createExperimentVariant(tx, {
              workspaceId: principal.workspaceId,
              blueprintId,
              name: parsed.data.name,
              nodesOverride: parsed.data.nodesOverride,
              edgesOverride: parsed.data.edgesOverride,
              trafficWeightBps: parsed.data.trafficWeightBps,
              ...(parsed.data.rebalanceExisting !== undefined
                ? { rebalanceExisting: parsed.data.rebalanceExisting }
                : {}),
              nowMs: nowMs(),
            }),
        );
        return reply.code(201).send({ variant });
      } catch (err) {
        return sendFlowsCrmError(reply, err);
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/flows/:id/runs',
    async (request, reply) => {
      const principal = await requireWorkspacePrincipal(
        request,
        reply,
        deps.authConfig,
      );
      if (!principal) return;

      const blueprintId = await requireValidUuidParam(
        reply,
        request.params.id,
        'id',
      );
      if (!blueprintId) return;

      const parsed = ExecuteFlowRunBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: 'INVALID_FLOW_RUN_PAYLOAD',
          message: parsed.error.issues.map((i) => i.message).join('; '),
        });
      }

      await ensureReady();
      try {
        const flowRun = await withTenantContext(
          deps.dbPool,
          { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
          (tx) =>
            deps.flowService.executeFlowRun(tx, {
              workspaceId: principal.workspaceId,
              blueprintId,
              variantId: parsed.data.variantId,
              subjectKey: parsed.data.subjectKey,
              actorOccupantId: principal.occupantId,
              ...(parsed.data.stepTimingsMs
                ? { stepTimingsMs: parsed.data.stepTimingsMs }
                : {}),
              ...(parsed.data.converted !== undefined
                ? { converted: parsed.data.converted }
                : {}),
              ...(parsed.data.revenueCents !== undefined
                ? { revenueCents: parsed.data.revenueCents }
                : {}),
              ...(parsed.data.spawnDeliverableCode
                ? { spawnDeliverableCode: parsed.data.spawnDeliverableCode }
                : {}),
              ...(parsed.data.deliverableTitle
                ? { deliverableTitle: parsed.data.deliverableTitle }
                : {}),
              nowMs: nowMs(),
            }),
        );
        return reply.code(201).send({ flowRun });
      } catch (err) {
        return sendFlowsCrmError(reply, err);
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/flows/:id/publish-showroom',
    async (request, reply) => {
      const principal = await requireWorkspacePrincipal(
        request,
        reply,
        deps.authConfig,
        { forbidVisitingVisaBot: true },
      );
      if (!principal) return;

      const blueprintId = await requireValidUuidParam(
        reply,
        request.params.id,
        'id',
      );
      if (!blueprintId) return;

      const parsed = PublishShowroomBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: 'INVALID_PUBLISH_SHOWROOM_PAYLOAD',
          message: parsed.error.issues.map((i) => i.message).join('; '),
        });
      }

      await ensureReady();
      // Commit approval_requests rows emitted by GatekeeperService before returning 403
      let pending403: ApprovalRequired403Error | undefined;
      try {
        const published = await withTenantContext(
          deps.dbPool,
          { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
          async (tx) => {
            try {
              return await deps.flowService.publishToBoulevardShowroom(tx, {
                workspaceId: principal.workspaceId,
                actorOccupantId: principal.occupantId,
                blueprintId,
                showroomSlug: parsed.data.showroomSlug,
                parcelCode: parsed.data.parcelCode,
                royaltyBps: parsed.data.royaltyBps,
                hireEscrowCredits: parsed.data.hireEscrowCredits,
                ...(parsed.data.approvalGrantId
                  ? { approvalGrantId: parsed.data.approvalGrantId }
                  : {}),
                ...(parsed.data.deliverableCode
                  ? { deliverableCode: parsed.data.deliverableCode }
                  : {}),
                ...(parsed.data.summary ? { summary: parsed.data.summary } : {}),
                ...(parsed.data.chunkX !== undefined
                  ? { chunkX: parsed.data.chunkX }
                  : {}),
                ...(parsed.data.chunkZ !== undefined
                  ? { chunkZ: parsed.data.chunkZ }
                  : {}),
                nowMs: nowMs(),
              });
            } catch (err) {
              if (err instanceof ApprovalRequired403Error) {
                pending403 = err;
                return null;
              }
              throw err;
            }
          },
        );
        if (pending403) {
          return sendFlowsCrmError(reply, pending403);
        }
        return reply.code(201).send(published);
      } catch (err) {
        return sendFlowsCrmError(reply, err);
      }
    },
  );

  // =========================================================================
  // 2. Symmetrical Variant A/B Experiments (/api/flows/:id/experiments)
  // =========================================================================
  app.get<{
    Params: { id: string };
    Querystring: {
      minSampleSizePerVariant?: string;
      confidenceThreshold?: string;
    };
  }>('/api/flows/:id/experiments', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    const blueprintId = await requireValidUuidParam(
      reply,
      request.params.id,
      'id',
    );
    if (!blueprintId) return;

    const minSampleRaw = request.query?.minSampleSizePerVariant?.trim();
    const minSampleSizePerVariant =
      minSampleRaw !== undefined && minSampleRaw.length > 0
        ? Number(minSampleRaw)
        : undefined;
    const confRaw = request.query?.confidenceThreshold?.trim();
    const confidenceThreshold =
      confRaw !== undefined && confRaw.length > 0 ? Number(confRaw) : undefined;

    await ensureReady();
    try {
      const report = await withTenantContext(
        deps.dbPool,
        { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
        (tx) =>
          deps.experimentResolver.evaluateExperiment(tx, {
            blueprintId,
            ...(minSampleSizePerVariant !== undefined
              ? { minSampleSizePerVariant }
              : {}),
            ...(confidenceThreshold !== undefined ? { confidenceThreshold } : {}),
          }),
      );
      const surfaceId = `exp:${blueprintId}`;
      const envelopes = buildFlowExperimentSurface(surfaceId, report);
      return reply.code(200).send({
        surfaceId,
        report,
        envelopes,
      });
    } catch (err) {
      return sendFlowsCrmError(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>(
    '/api/flows/:id/experiments/assign',
    async (request, reply) => {
      const principal = await requireWorkspacePrincipal(
        request,
        reply,
        deps.authConfig,
      );
      if (!principal) return;

      const blueprintId = await requireValidUuidParam(
        reply,
        request.params.id,
        'id',
      );
      if (!blueprintId) return;

      const parsed = AssignVariantBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: 'INVALID_ASSIGN_VARIANT_PAYLOAD',
          message: parsed.error.issues.map((i) => i.message).join('; '),
        });
      }

      await ensureReady();
      try {
        const assigned = await withTenantContext(
          deps.dbPool,
          { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
          async (tx) => {
            const blueprint = await FlowsRepo.getBlueprintById(tx, blueprintId);
            if (!blueprint) {
              throw new FlowBlueprintServiceError(
                `FlowBlueprint ${blueprintId} not found`,
                'FLOW_BLUEPRINT_NOT_FOUND',
                404,
              );
            }
            const variants = await FlowsRepo.listVariants(tx, blueprint.id);
            const variantId = deps.experimentResolver.assignStickyVariant({
              experimentId: parsed.data.experimentId ?? blueprint.id,
              subjectKey: parsed.data.subjectKey,
              variants,
            });
            return { blueprintId: blueprint.id, variantId };
          },
        );
        return reply.code(200).send(assigned);
      } catch (err) {
        return sendFlowsCrmError(reply, err);
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/flows/:id/experiments/promote',
    async (request, reply) => {
      const principal = await requireWorkspacePrincipal(
        request,
        reply,
        deps.authConfig,
        { forbidVisitingVisaBot: true },
      );
      if (!principal) return;

      const blueprintId = await requireValidUuidParam(
        reply,
        request.params.id,
        'id',
      );
      if (!blueprintId) return;

      const parsed = PromoteVariantBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: 'INVALID_PROMOTE_VARIANT_PAYLOAD',
          message: parsed.error.issues.map((i) => i.message).join('; '),
        });
      }

      await ensureReady();
      let pending403: ApprovalRequired403Error | undefined;
      try {
        const promoted = await withTenantContext(
          deps.dbPool,
          { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
          async (tx) => {
            try {
              return await deps.experimentResolver.promoteWinningVariant(tx, {
                workspaceId: principal.workspaceId,
                actorOccupantId: principal.occupantId,
                blueprintId,
                winningVariantId: parsed.data.winningVariantId,
                ...(parsed.data.approvalGrantId
                  ? { approvalGrantId: parsed.data.approvalGrantId }
                  : {}),
                nowMs: nowMs(),
              });
            } catch (err) {
              if (err instanceof ApprovalRequired403Error) {
                pending403 = err;
                return null;
              }
              throw err;
            }
          },
        );
        if (pending403) {
          return sendFlowsCrmError(reply, pending403);
        }
        return reply.code(200).send(promoted);
      } catch (err) {
        return sendFlowsCrmError(reply, err);
      }
    },
  );

  // =========================================================================
  // 3. Closed-Loop Kanban CRM Pipeline (/api/crm/*)
  // =========================================================================
  app.get('/api/crm/kanban', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    await ensureReady();
    const board = await withTenantContext(
      deps.dbPool,
      { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
      (tx) => deps.crmService.listKanbanBoard(tx, principal.workspaceId),
    );
    return reply.code(200).send({
      stages: CRM_PIPELINE_STAGES,
      board,
    });
  });

  app.post('/api/crm/opportunities', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(
      request,
      reply,
      deps.authConfig,
      { forbidVisitingVisaBot: true },
    );
    if (!principal) return;

    const parsed = CreateOpportunityBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_CRM_OPPORTUNITY_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    await ensureReady();
    try {
      const created = await withTenantContext(
        deps.dbPool,
        { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
        (tx) =>
          deps.crmService.upsertContactAndOpportunity(tx, {
            workspaceId: principal.workspaceId,
            email: parsed.data.email,
            displayName: parsed.data.displayName,
            ...(parsed.data.title ? { title: parsed.data.title } : {}),
            ...(parsed.data.blueprintId
              ? { blueprintId: parsed.data.blueprintId }
              : {}),
            ...(parsed.data.variantId ? { variantId: parsed.data.variantId } : {}),
            ...(parsed.data.sourceOrderId
              ? { sourceOrderId: parsed.data.sourceOrderId }
              : {}),
            ...(parsed.data.linkedDeliverableCode
              ? { linkedDeliverableCode: parsed.data.linkedDeliverableCode }
              : {}),
            valueCents: parsed.data.valueCents,
            ...(parsed.data.initialStage
              ? { initialStage: parsed.data.initialStage }
              : {}),
            nowMs: nowMs(),
          }),
      );
      return reply.code(201).send(created);
    } catch (err) {
      return sendFlowsCrmError(reply, err);
    }
  });

  const handleMoveStage = async (
    request: FastifyRequest<{ Params: { opportunityId: string } }>,
    reply: FastifyReply,
  ) => {
    const principal = await requireWorkspacePrincipal(
      request,
      reply,
      deps.authConfig,
      { forbidVisitingVisaBot: true },
    );
    if (!principal) return;

    const opportunityId = await requireValidUuidParam(
      reply,
      request.params.opportunityId,
      'opportunityId',
    );
    if (!opportunityId) return;

    const parsed = MoveOpportunityStageBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_CRM_STAGE_MOVE_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    await ensureReady();
    try {
      const opportunity = await withTenantContext(
        deps.dbPool,
        { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
        (tx) =>
          deps.crmService.moveOpportunityStage(tx, {
            opportunityId,
            toStage: parsed.data.toStage,
            expectedVersion: parsed.data.expectedVersion,
            ...(parsed.data.linkedDeliverableCode
              ? { linkedDeliverableCode: parsed.data.linkedDeliverableCode }
              : {}),
            nowMs: nowMs(),
          }),
      );
      return reply.code(200).send({ opportunity });
    } catch (err) {
      return sendFlowsCrmError(reply, err);
    }
  };

  app.patch<{ Params: { opportunityId: string } }>(
    '/api/crm/opportunities/:opportunityId/stage',
    handleMoveStage,
  );
  app.post<{ Params: { opportunityId: string } }>(
    '/api/crm/opportunities/:opportunityId/move',
    handleMoveStage,
  );

  app.post('/api/crm/checkout-handoff', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(
      request,
      reply,
      deps.authConfig,
      { forbidVisitingVisaBot: true },
    );
    if (!principal) return;

    const parsed = CheckoutHandoffBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_CHECKOUT_HANDOFF_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    await ensureReady();
    try {
      const handoff = await withTenantContext(
        deps.dbPool,
        { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
        (tx) =>
          deps.crmService.completeCheckoutToFulfillmentHandoff(tx, {
            workspaceId: principal.workspaceId,
            orderId: parsed.data.orderId,
            actorOccupantId: principal.occupantId,
            nowMs: nowMs(),
          }),
      );
      return reply.code(handoff.alreadyHandedOff ? 200 : 201).send(handoff);
    } catch (err) {
      return sendFlowsCrmError(reply, err);
    }
  });
}

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { buildJointVentureVisaSurface } from '@botworld/a2ui';
import {
  CivicProposalsRepo,
  LedgerRepo,
  TreatiesRepo,
  VisasCommonsRepo,
  withPublicCivicContext,
  withTenantContext,
  type DbPool,
} from '@botworld/db';
import {
  CivicProposalCategorySchema,
  CommonsPublicationKindSchema,
  PaymentRailSchema,
} from '@botworld/shared';
import { z } from 'zod';
import {
  CivicProposalError,
  type CivicProposalService,
} from '../civic/civic-proposal-service.js';
import {
  ApprovalRequired403Error,
  type GatekeeperService,
} from '../gatekeeper/gatekeeper-service.js';
import {
  CommonsLineageError,
  type CommonsRegistryService,
} from '../intercompany/commons-registry-service.js';
import {
  VisaAuthorizationError,
  type TreatyAuthorizationService,
} from '../intercompany/treaty-authorization-service.js';
import {
  EscrowStateError,
  InsufficientCreditsError,
  StripeConnectDisabledError,
  UnbalancedJournalError,
  type SettlementLedgerService,
} from '../ledger/settlement-ledger-service.js';
import {
  authenticateRequest,
  readSingleHeader,
  type AuthenticatedPrincipal,
  type WorldAuthConfig,
} from './approvals.js';

export interface RegisterIntercompanyAndLedgerRoutesDeps {
  dbPool: DbPool;
  ensureDbMigrated?: () => Promise<void>;
  authConfig: WorldAuthConfig;
  gatekeeper: GatekeeperService;
  ledger: SettlementLedgerService;
  treaties: TreatyAuthorizationService;
  commons: CommonsRegistryService;
  civicProposals: CivicProposalService;
  nowMs?: () => number;
}

type AuthorizedWorkspacePrincipal = AuthenticatedPrincipal & {
  workspaceId: string;
};

const UUID_PARAM_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const EstablishEmbassyBodySchema = z.object({
  partnerWorkspaceId: z.string().uuid(),
  embassyName: z.string().trim().min(1).max(140),
  parcelCoord: z.object({
    chunkX: z.number().int(),
    chunkZ: z.number().int(),
    parcelCode: z.string().trim().min(1).max(64),
  }),
});

const IssueVisaBodySchema = z.object({
  treatyId: z.string().uuid().optional(),
  homeWorkspaceId: z.string().uuid(),
  botOccupantId: z.string().trim().min(1),
  allowedActions: z.array(z.string().trim().min(1)).min(1),
  allowedDeliverableCodes: z.array(
    z.string().regex(/^DLV-[A-Za-z0-9_-]+$/),
  ),
  durationMs: z.number().int().positive(),
  embassyName: z.string().trim().min(1).optional(),
});

const AuthorizeVisaActionBodySchema = z.object({
  actionKey: z.string().trim().min(1),
  targetResourceKind: z.enum([
    'DELIVERABLE',
    'EMBASSY_ROOM',
    'HOST_SECRET_VAULT',
  ]),
  deliverableCode: z
    .string()
    .regex(/^DLV-[A-Za-z0-9_-]+$/)
    .optional(),
  spendCredits: z.number().int().nonnegative().optional(),
  summary: z.string().trim().min(1),
  approvalGrantId: z.string().trim().min(1).optional(),
});

const PublishCommonsBodySchema = z.object({
  kind: CommonsPublicationKindSchema,
  slug: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(1000),
  artifactSpecJson: z.record(z.string(), z.unknown()).default({}),
  royaltyBps: z.number().int().min(0).max(5000),
  parentPublicationIds: z.array(z.string().uuid()).optional(),
});

const ForkCommonsBodySchema = z.object({
  newSlug: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(200),
  addedRoyaltyBps: z.number().int().min(0).max(5000),
});

const SettleCommonsEscrowBodySchema = z.object({
  escrowHoldId: z.string().uuid(),
  idempotencyKey: z.string().trim().min(1),
});

const MintCreditsBodySchema = z.object({
  amountUnits: z.number().int().positive(),
  idempotencyKey: z.string().trim().min(1),
  memo: z.string().trim().min(1).default('Workspace credits issuance'),
});

const HoldEscrowBodySchema = z.object({
  payeeWorkspaceId: z.string().uuid(),
  rail: PaymentRailSchema.default('WORKSPACE_CREDITS'),
  amountUnits: z.number().int().positive(),
  deliverableCode: z
    .string()
    .regex(/^DLV-[A-Za-z0-9_-]+$/)
    .optional(),
  blueprintId: z.string().trim().min(1).optional(),
  idempotencyKey: z.string().trim().min(1),
});

const ReleaseEscrowBodySchema = z.object({
  royaltySplits: z
    .array(
      z.object({
        beneficiaryWorkspaceId: z.string().uuid(),
        amountUnits: z.number().int().nonnegative(),
      }),
    )
    .optional(),
  idempotencyKey: z.string().trim().min(1),
});

const RefundEscrowBodySchema = z.object({
  idempotencyKey: z.string().trim().min(1),
});

const SubmitCivicProposalBodySchema = z.object({
  category: CivicProposalCategorySchema,
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(2000),
});

const CastCivicVoteBodySchema = z.object({
  choice: z.enum(['FOR', 'AGAINST']),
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
  options?: { requireHuman?: boolean; forbidVisitingVisaBot?: boolean },
): Promise<AuthorizedWorkspacePrincipal | null> {
  const auth = await authenticateRequest(request, authConfig);

  if (auth.status === 'anonymous') {
    if (options?.requireHuman) {
      await reply.code(403).send({
        code: 'HUMAN_SESSION_REQUIRED',
        message: 'Only authenticated HUMAN_USER sessions may perform this action.',
      });
      return null;
    }
    await reply.code(401).send({
      code: 'AUTHENTICATION_REQUIRED',
      message: 'Authenticated workspace session is required.',
    });
    return null;
  }

  if (auth.status === 'invalid_token') {
    if (options?.requireHuman) {
      await reply.code(403).send({
        code: 'HUMAN_SESSION_REQUIRED',
        message: 'Only authenticated HUMAN_USER sessions may perform this action.',
      });
      return null;
    }
    await reply.code(401).send({
      code: 'INVALID_AUTH_TOKEN',
      message: auth.reason,
    });
    return null;
  }

  const principal = auth.principal;
  if (options?.requireHuman && principal.kind !== 'HUMAN_USER') {
    await reply.code(403).send({
      code: 'HUMAN_SESSION_REQUIRED',
      message: 'Only authenticated HUMAN_USER sessions may perform this action.',
    });
    return null;
  }

  if (options?.forbidVisitingVisaBot && principal.kind === 'VISITING_VISA_BOT') {
    await reply.code(403).send({
      code: 'VISITING_VISA_HOST_MUTATION_FORBIDDEN',
      message:
        'VISITING_VISA_BOT principals cannot execute host-workspace treasury, treaty, visa, or Commons mutations.',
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
      message: 'Header x-workspace-id does not match authenticated token workspace.',
    });
    return null;
  }

  return principal as AuthorizedWorkspacePrincipal;
}

function sendRouteError(reply: FastifyReply, err: unknown) {
  if (err instanceof ApprovalRequired403Error) {
    return reply.code(403).send({
      code: err.code,
      collarIndicator: err.collarIndicator,
      approvalRequestId: err.approvalRequestId,
      a2uiEnvelopes: err.a2uiEnvelopes,
      message: err.message,
    });
  }
  if (err instanceof VisaAuthorizationError) {
    return reply.code(err.statusCode).send({
      code: err.code,
      message: err.message,
    });
  }
  if (err instanceof EscrowStateError) {
    return reply.code(err.statusCode).send({
      code: err.code,
      message: err.message,
    });
  }
  if (err instanceof StripeConnectDisabledError) {
    return reply.code(err.statusCode).send({
      code: err.code,
      message: err.message,
    });
  }
  if (err instanceof InsufficientCreditsError) {
    return reply.code(409).send({
      code: err.code,
      message: err.message,
    });
  }
  if (err instanceof UnbalancedJournalError) {
    return reply.code(400).send({
      code: err.code,
      message: err.message,
    });
  }
  if (err instanceof CommonsLineageError || err instanceof CivicProposalError) {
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
    const typed = err as { statusCode: number; code?: string; message?: string };
    return reply.code(typed.statusCode).send({
      code: typed.code ?? 'INTERCOMPANY_ERROR',
      message: typed.message ?? 'Request failed',
    });
  }
  throw err;
}

/**
 * Registers Fastify REST routes for Joint Venture Embassies (`/api/treaties/embassies`),
 * Visiting Bot Work Visas (`/api/visas`), Open Commons Remix Royalty Registry (`/api/commons`),
 * Double-Entry Settlement Ledger & Escrow (`/api/ledger/*`), and City Hall Proposals (`/api/civic/proposals`).
 */
export async function registerIntercompanyAndLedgerRoutes(
  app: FastifyInstance,
  deps: RegisterIntercompanyAndLedgerRoutesDeps,
): Promise<void> {
  const nowMs = deps.nowMs ?? deps.authConfig.nowMs ?? Date.now;
  const ensureReady = async () => {
    if (deps.ensureDbMigrated) {
      await deps.ensureDbMigrated();
    }
  };

  // =========================================================================
  // 1. Joint Venture Embassies (/api/treaties/embassies)
  // =========================================================================
  app.get('/api/treaties/embassies', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    await ensureReady();
    const embassies = await withTenantContext(
      deps.dbPool,
      { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
      (tx) => TreatiesRepo.listEmbassies(tx),
    );
    return reply.code(200).send({ embassies });
  });

  app.post('/api/treaties/embassies', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(
      request,
      reply,
      deps.authConfig,
      { requireHuman: true, forbidVisitingVisaBot: true },
    );
    if (!principal) return;

    const parsed = EstablishEmbassyBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_EMBASSY_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    await ensureReady();
    try {
      const embassy = await withTenantContext(
        deps.dbPool,
        { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
        (tx) =>
          deps.treaties.establishJointVentureEmbassy(tx, {
            hostWorkspaceId: principal.workspaceId,
            partnerWorkspaceId: parsed.data.partnerWorkspaceId,
            embassyName: parsed.data.embassyName,
            parcelCoord: parsed.data.parcelCoord,
            nowMs: nowMs(),
          }),
      );
      return reply.code(201).send(embassy);
    } catch (err) {
      return sendRouteError(reply, err);
    }
  });

  // =========================================================================
  // 2. Visiting Bot Work Visas (/api/visas)
  // =========================================================================
  app.get('/api/visas', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    await ensureReady();
    const visas = await withTenantContext(
      deps.dbPool,
      { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
      (tx) => VisasCommonsRepo.listWorkVisas(tx),
    );
    return reply.code(200).send({ visas });
  });

  app.post('/api/visas', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(
      request,
      reply,
      deps.authConfig,
      { requireHuman: true, forbidVisitingVisaBot: true },
    );
    if (!principal) return;

    const parsed = IssueVisaBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_VISA_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    await ensureReady();
    try {
      const visa = await withTenantContext(
        deps.dbPool,
        { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
        (tx) =>
          deps.treaties.issueVisitingBotWorkVisa(tx, {
            ...(parsed.data.treatyId ? { treatyId: parsed.data.treatyId } : {}),
            hostWorkspaceId: principal.workspaceId,
            homeWorkspaceId: parsed.data.homeWorkspaceId,
            botOccupantId: parsed.data.botOccupantId,
            allowedActions: parsed.data.allowedActions,
            allowedDeliverableCodes: parsed.data.allowedDeliverableCodes,
            durationMs: parsed.data.durationMs,
            nowMs: nowMs(),
          }),
      );
      const envelopes = buildJointVentureVisaSurface(
        `visa:${visa.id}`,
        visa,
        parsed.data.embassyName,
      );
      return reply.code(201).send({ visa, envelopes });
    } catch (err) {
      return sendRouteError(reply, err);
    }
  });

  app.post<{ Params: { visaId: string } }>(
    '/api/visas/:visaId/revoke',
    async (request, reply) => {
      const principal = await requireWorkspacePrincipal(
        request,
        reply,
        deps.authConfig,
        { requireHuman: true, forbidVisitingVisaBot: true },
      );
      if (!principal) return;

      const visaId = await requireValidUuidParam(
        reply,
        request.params.visaId,
        'visaId',
      );
      if (!visaId) return;

      await ensureReady();
      try {
        const visa = await withTenantContext(
          deps.dbPool,
          { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
          (tx) =>
            deps.treaties.revokeWorkVisa(tx, {
              hostWorkspaceId: principal.workspaceId,
              visaId,
              nowMs: nowMs(),
            }),
        );
        return reply.code(200).send({ visa });
      } catch (err) {
        return sendRouteError(reply, err);
      }
    },
  );

  app.post<{ Params: { visaId: string } }>(
    '/api/visas/:visaId/authorize',
    async (request, reply) => {
      const principal = await requireWorkspacePrincipal(
        request,
        reply,
        deps.authConfig,
      );
      if (!principal) return;

      const visaId = await requireValidUuidParam(
        reply,
        request.params.visaId,
        'visaId',
      );
      if (!visaId) return;

      const parsed = AuthorizeVisaActionBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: 'INVALID_VISA_AUTHORIZE_PAYLOAD',
          message: parsed.error.issues.map((i) => i.message).join('; '),
        });
      }

      await ensureReady();
      let pending403: ApprovalRequired403Error | undefined;

      try {
        const authorized = await withTenantContext(
          deps.dbPool,
          { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
          async (tx) => {
            try {
              return await deps.treaties.authorizeVisitingBotAction(tx, {
                visaId,
                botOccupantId: principal.occupantId,
                hostWorkspaceId: principal.workspaceId,
                actionKey: parsed.data.actionKey,
                targetResourceKind: parsed.data.targetResourceKind,
                ...(parsed.data.deliverableCode
                  ? { deliverableCode: parsed.data.deliverableCode }
                  : {}),
                ...(parsed.data.spendCredits !== undefined
                  ? { spendCredits: parsed.data.spendCredits }
                  : {}),
                summary: parsed.data.summary,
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
          return sendRouteError(reply, pending403);
        }
        return reply.code(200).send(authorized);
      } catch (err) {
        return sendRouteError(reply, err);
      }
    },
  );

  // =========================================================================
  // 3. Open Commons Remix Royalty Registry (/api/commons)
  // =========================================================================
  app.get<{ Querystring: { kind?: string; search?: string } }>(
    '/api/commons',
    async (request, reply) => {
      await ensureReady();
      const parsedKind = request.query?.kind
        ? CommonsPublicationKindSchema.safeParse(request.query.kind)
        : undefined;
      if (parsedKind && !parsedKind.success) {
        return reply.code(400).send({
          code: 'INVALID_COMMONS_KIND',
          message: 'Invalid Commons publication kind filter.',
        });
      }

      const publications = await withPublicCivicContext(deps.dbPool, (tx) =>
        VisasCommonsRepo.listCommonsPublications(tx, {
          ...(parsedKind?.data ? { kind: parsedKind.data } : {}),
          ...(request.query?.search ? { search: request.query.search } : {}),
        }),
      );
      return reply.code(200).send({ publications });
    },
  );

  app.post('/api/commons', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(
      request,
      reply,
      deps.authConfig,
      { forbidVisitingVisaBot: true },
    );
    if (!principal) return;

    const parsed = PublishCommonsBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_COMMONS_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    await ensureReady();
    try {
      const publication = await withTenantContext(
        deps.dbPool,
        { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
        (tx) =>
          deps.commons.publishToCommons(tx, {
            authorWorkspaceId: principal.workspaceId,
            kind: parsed.data.kind,
            slug: parsed.data.slug,
            title: parsed.data.title,
            summary: parsed.data.summary,
            artifactSpecJson: parsed.data.artifactSpecJson,
            royaltyBps: parsed.data.royaltyBps,
            ...(parsed.data.parentPublicationIds
              ? { parentPublicationIds: parsed.data.parentPublicationIds }
              : {}),
            nowMs: nowMs(),
          }),
      );
      return reply.code(201).send(publication);
    } catch (err) {
      return sendRouteError(reply, err);
    }
  });

  app.post<{ Params: { publicationId: string } }>(
    '/api/commons/:publicationId/fork',
    async (request, reply) => {
      const principal = await requireWorkspacePrincipal(
        request,
        reply,
        deps.authConfig,
        { forbidVisitingVisaBot: true },
      );
      if (!principal) return;

      const publicationId = await requireValidUuidParam(
        reply,
        request.params.publicationId,
        'publicationId',
      );
      if (!publicationId) return;

      const parsed = ForkCommonsBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: 'INVALID_COMMONS_FORK_PAYLOAD',
          message: parsed.error.issues.map((i) => i.message).join('; '),
        });
      }

      await ensureReady();
      try {
        const forked = await withTenantContext(
          deps.dbPool,
          { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
          (tx) =>
            deps.commons.forkCommonsPublication(tx, {
              sourcePublicationId: publicationId,
              forkerWorkspaceId: principal.workspaceId,
              newSlug: parsed.data.newSlug,
              title: parsed.data.title,
              addedRoyaltyBps: parsed.data.addedRoyaltyBps,
              nowMs: nowMs(),
            }),
        );
        return reply.code(201).send(forked);
      } catch (err) {
        return sendRouteError(reply, err);
      }
    },
  );

  app.post<{ Params: { publicationId: string } }>(
    '/api/commons/:publicationId/settle-escrow',
    async (request, reply) => {
      const principal = await requireWorkspacePrincipal(
        request,
        reply,
        deps.authConfig,
        { forbidVisitingVisaBot: true },
      );
      if (!principal) return;

      const publicationId = await requireValidUuidParam(
        reply,
        request.params.publicationId,
        'publicationId',
      );
      if (!publicationId) return;

      const parsed = SettleCommonsEscrowBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: 'INVALID_COMMONS_SETTLE_PAYLOAD',
          message: parsed.error.issues.map((i) => i.message).join('; '),
        });
      }

      await ensureReady();
      try {
        const settled = await withTenantContext(
          deps.dbPool,
          { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
          (tx) =>
            deps.commons.settleCommonsBountyEscrow(tx, {
              escrowHoldId: parsed.data.escrowHoldId,
              publicationId,
              idempotencyKey: parsed.data.idempotencyKey,
              nowMs: nowMs(),
            }),
        );
        return reply.code(200).send(settled);
      } catch (err) {
        return sendRouteError(reply, err);
      }
    },
  );

  // =========================================================================
  // 4. Double-Entry Settlement Ledger & Escrow (/api/ledger/*)
  // =========================================================================
  app.get('/api/ledger/balance', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    await ensureReady();
    const balance = await withTenantContext(
      deps.dbPool,
      { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
      (tx) => deps.ledger.getWorkspaceBalance(tx, principal.workspaceId),
    );
    return reply.code(200).send(balance);
  });

  app.post('/api/ledger/credits/mint', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(
      request,
      reply,
      deps.authConfig,
      { requireHuman: true, forbidVisitingVisaBot: true },
    );
    if (!principal) return;

    const parsed = MintCreditsBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_MINT_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    await ensureReady();
    try {
      const journal = await withTenantContext(
        deps.dbPool,
        { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
        (tx) =>
          deps.ledger.mintWorkspaceCredits(tx, {
            workspaceId: principal.workspaceId,
            amountUnits: parsed.data.amountUnits,
            idempotencyKey: parsed.data.idempotencyKey,
            memo: parsed.data.memo,
            nowMs: nowMs(),
          }),
      );
      return reply.code(201).send(journal);
    } catch (err) {
      return sendRouteError(reply, err);
    }
  });

  app.get('/api/ledger/escrow', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    await ensureReady();
    const holds = await withTenantContext(
      deps.dbPool,
      { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
      (tx) => LedgerRepo.listEscrowHolds(tx),
    );
    return reply.code(200).send({ holds });
  });

  app.post('/api/ledger/escrow', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(
      request,
      reply,
      deps.authConfig,
      { forbidVisitingVisaBot: true },
    );
    if (!principal) return;

    const parsed = HoldEscrowBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_ESCROW_HOLD_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    await ensureReady();
    try {
      const hold = await withTenantContext(
        deps.dbPool,
        { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
        (tx) =>
          deps.ledger.holdEscrow(tx, {
            payerWorkspaceId: principal.workspaceId,
            payeeWorkspaceId: parsed.data.payeeWorkspaceId,
            rail: parsed.data.rail,
            amountUnits: parsed.data.amountUnits,
            ...(parsed.data.deliverableCode
              ? { deliverableCode: parsed.data.deliverableCode }
              : {}),
            ...(parsed.data.blueprintId
              ? { blueprintId: parsed.data.blueprintId }
              : {}),
            idempotencyKey: parsed.data.idempotencyKey,
            nowMs: nowMs(),
          }),
      );
      return reply.code(201).send(hold);
    } catch (err) {
      return sendRouteError(reply, err);
    }
  });

  app.post<{ Params: { escrowHoldId: string } }>(
    '/api/ledger/escrow/:escrowHoldId/release',
    async (request, reply) => {
      const principal = await requireWorkspacePrincipal(
        request,
        reply,
        deps.authConfig,
        { forbidVisitingVisaBot: true },
      );
      if (!principal) return;

      const escrowHoldId = await requireValidUuidParam(
        reply,
        request.params.escrowHoldId,
        'escrowHoldId',
      );
      if (!escrowHoldId) return;

      const parsed = ReleaseEscrowBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: 'INVALID_ESCROW_RELEASE_PAYLOAD',
          message: parsed.error.issues.map((i) => i.message).join('; '),
        });
      }

      await ensureReady();
      try {
        const released = await withTenantContext(
          deps.dbPool,
          { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
          (tx) =>
            deps.ledger.releaseEscrow(tx, {
              escrowHoldId,
              ...(parsed.data.royaltySplits
                ? { royaltySplits: parsed.data.royaltySplits }
                : {}),
              idempotencyKey: parsed.data.idempotencyKey,
              nowMs: nowMs(),
            }),
        );
        return reply.code(200).send(released);
      } catch (err) {
        return sendRouteError(reply, err);
      }
    },
  );

  app.post<{ Params: { escrowHoldId: string } }>(
    '/api/ledger/escrow/:escrowHoldId/refund',
    async (request, reply) => {
      const principal = await requireWorkspacePrincipal(
        request,
        reply,
        deps.authConfig,
        { forbidVisitingVisaBot: true },
      );
      if (!principal) return;

      const escrowHoldId = await requireValidUuidParam(
        reply,
        request.params.escrowHoldId,
        'escrowHoldId',
      );
      if (!escrowHoldId) return;

      const parsed = RefundEscrowBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: 'INVALID_ESCROW_REFUND_PAYLOAD',
          message: parsed.error.issues.map((i) => i.message).join('; '),
        });
      }

      await ensureReady();
      try {
        const refunded = await withTenantContext(
          deps.dbPool,
          { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
          (tx) =>
            deps.ledger.refundEscrow(tx, {
              escrowHoldId,
              idempotencyKey: parsed.data.idempotencyKey,
              nowMs: nowMs(),
            }),
        );
        return reply.code(200).send(refunded);
      } catch (err) {
        return sendRouteError(reply, err);
      }
    },
  );

  // =========================================================================
  // 5. City Hall Civic Proposals (/api/civic/proposals)
  // =========================================================================
  app.get('/api/civic/proposals', async (_request, reply) => {
    await ensureReady();
    const proposals = await withPublicCivicContext(deps.dbPool, (tx) =>
      CivicProposalsRepo.listProposals(tx),
    );
    return reply.code(200).send({ proposals });
  });

  app.post('/api/civic/proposals', async (request, reply) => {
    const principal = await requireWorkspacePrincipal(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    const parsed = SubmitCivicProposalBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_CIVIC_PROPOSAL_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    await ensureReady();
    try {
      const proposal = await withTenantContext(
        deps.dbPool,
        { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
        (tx) =>
          deps.civicProposals.submitProposal(tx, {
            proposerOccupantId: principal.occupantId,
            proposerKind: principal.kind,
            proposerWorkspaceId: principal.workspaceId,
            category: parsed.data.category,
            title: parsed.data.title,
            description: parsed.data.description,
            nowMs: nowMs(),
          }),
      );
      return reply.code(201).send(proposal);
    } catch (err) {
      return sendRouteError(reply, err);
    }
  });

  app.post<{ Params: { proposalId: string } }>(
    '/api/civic/proposals/:proposalId/vote',
    async (request, reply) => {
      const principal = await requireWorkspacePrincipal(
        request,
        reply,
        deps.authConfig,
      );
      if (!principal) return;

      const proposalId = await requireValidUuidParam(
        reply,
        request.params.proposalId,
        'proposalId',
      );
      if (!proposalId) return;

      const parsed = CastCivicVoteBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: 'INVALID_CIVIC_VOTE_PAYLOAD',
          message: parsed.error.issues.map((i) => i.message).join('; '),
        });
      }

      await ensureReady();
      try {
        const tally = await withTenantContext(
          deps.dbPool,
          { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
          (tx) =>
            deps.civicProposals.castVote(tx, {
              proposalId,
              voterOccupantId: principal.occupantId,
              voterKind: principal.kind,
              voterWorkspaceId: principal.workspaceId,
              choice: parsed.data.choice,
              nowMs: nowMs(),
            }),
        );
        return reply.code(200).send(tally);
      } catch (err) {
        return sendRouteError(reply, err);
      }
    },
  );
}

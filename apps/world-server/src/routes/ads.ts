import type { DbPool } from '@botworld/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  PAID_AD_ACTIONS,
  PaidAdsGuardError,
  PaidAdsSandboxAdapter,
} from '../ads/paid-ads-sandbox.js';
import type { GatekeeperService } from '../gatekeeper/gatekeeper-service.js';
import {
  authenticateRequest,
  readSingleHeader,
  type AuthenticatedPrincipal,
  type WorldAuthConfig,
} from './approvals.js';

export interface RegisterAdsRoutesDeps {
  authConfig: WorldAuthConfig;
  adsAdapter: PaidAdsSandboxAdapter;
  gatekeeper?: GatekeeperService;
  dbPool?: DbPool;
  ensureDbMigrated?: () => Promise<void>;
  enableLiveMutations?: boolean;
}

const AdSnapshotSchema = z.object({
  adId: z.string().min(1),
  adName: z.string().optional(),
  campaignId: z.string().optional(),
  spendCents: z.number().nonnegative(),
  ctr: z.number().nonnegative(),
  frequency: z.number().nonnegative(),
  cpaCents: z.number().nonnegative().optional(),
  targetCpaCents: z.number().nonnegative().optional(),
  peakCtr: z.number().nonnegative().optional(),
  cpcCents: z.number().nonnegative().optional(),
  firstDayCpcCents: z.number().nonnegative().optional(),
  conversions: z.number().nonnegative().optional(),
  days: z.number().int().nonnegative().optional(),
});

const AnalyzeAdsBodySchema = z.object({
  snapshots: z.array(AdSnapshotSchema),
});

const CreateProposalBodySchema = z.object({
  accountId: z.string().min(1),
  action: z.enum(PAID_AD_ACTIONS),
  targetId: z.string().min(1),
  dailyBudgetDeltaCents: z.number().int().default(0),
  currentDailyBudgetCents: z.number().int().nonnegative().optional(),
  allowLargeChange: z.boolean().optional(),
  creativeId: z.string().min(1).optional(),
  deliverableCode: z.string().regex(/^DLV-[A-Za-z0-9_-]+$/).optional(),
});

const ApplyProposalBodySchema = z.object({
  confirmPlanHash: z.string().min(1),
  approvalGrantId: z.string().min(1).optional(),
});

async function requireAdsSession(
  request: FastifyRequest,
  reply: FastifyReply,
  authConfig: WorldAuthConfig,
): Promise<(AuthenticatedPrincipal & { workspaceId: string }) | null> {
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
  if (!principal.workspaceId) {
    await reply.code(403).send({
      code: 'WORKSPACE_SCOPE_REQUIRED',
      message: 'Authenticated principal is not bound to an authorized workspace.',
    });
    return null;
  }
  const headerWs = readSingleHeader(request.headers['x-workspace-id']);
  if (headerWs && headerWs !== principal.workspaceId) {
    await reply.code(403).send({
      code: 'WORKSPACE_MISMATCH',
      message:
        'Header x-workspace-id does not match authenticated token workspace.',
    });
    return null;
  }
  return principal as AuthenticatedPrincipal & { workspaceId: string };
}

/**
 * Registers tenant-authenticated `/api/ads/*` sandbox diagnostics, proposal
 * creation, simulation, and Phase-1 guarded live apply routes.
 */
export async function registerAdsRoutes(
  app: FastifyInstance,
  deps: RegisterAdsRoutesDeps,
): Promise<void> {
  const nowMs = deps.authConfig.nowMs ?? Date.now;
  const serverLiveMutationsEnabled = deps.enableLiveMutations ?? false;

  app.post('/api/ads/analyze', async (request, reply) => {
    const principal = await requireAdsSession(request, reply, deps.authConfig);
    if (!principal) return;

    const parsed = AnalyzeAdsBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_ADS_ANALYZE_REQUEST',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    const report = deps.adsAdapter.analyzeCampaigns(parsed.data.snapshots);
    return reply.code(200).send({
      workspaceId: principal.workspaceId,
      report,
    });
  });

  app.post('/api/ads/proposals', async (request, reply) => {
    const principal = await requireAdsSession(request, reply, deps.authConfig);
    if (!principal) return;

    const parsed = CreateProposalBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_AD_PROPOSAL_REQUEST',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    try {
      const proposal = deps.adsAdapter.proposeAction({
        workspaceId: principal.workspaceId,
        accountId: parsed.data.accountId,
        action: parsed.data.action,
        targetId: parsed.data.targetId,
        dailyBudgetDeltaCents: parsed.data.dailyBudgetDeltaCents,
        currentDailyBudgetCents: parsed.data.currentDailyBudgetCents,
        allowLargeChange: parsed.data.allowLargeChange,
        creativeId: parsed.data.creativeId,
        requestedByOccupantId: principal.occupantId,
        deliverableCode: parsed.data.deliverableCode,
        nowMs: nowMs(),
      });
      return reply.code(201).send({ proposal });
    } catch (err) {
      if (err instanceof PaidAdsGuardError) {
        return reply
          .code(err.statusCode)
          .send({ code: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.post<{ Params: { id: string } }>(
    '/api/ads/proposals/:id/simulate',
    async (request, reply) => {
      const principal = await requireAdsSession(
        request,
        reply,
        deps.authConfig,
      );
      if (!principal) return;

      const proposal = deps.adsAdapter.getProposal(request.params.id);
      if (!proposal || proposal.workspaceId !== principal.workspaceId) {
        return reply.code(404).send({
          code: 'PROPOSAL_NOT_FOUND',
          message: `Proposal ${request.params.id} was not found.`,
        });
      }

      try {
        const receipt = await deps.adsAdapter.simulateInSandbox(proposal);
        return reply.code(200).send({ receipt });
      } catch (err) {
        if (err instanceof PaidAdsGuardError) {
          return reply
            .code(err.statusCode)
            .send({ code: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/ads/proposals/:id/apply',
    async (request, reply) => {
      const principal = await requireAdsSession(
        request,
        reply,
        deps.authConfig,
      );
      if (!principal) return;

      const proposal = deps.adsAdapter.getProposal(request.params.id);
      if (!proposal || proposal.workspaceId !== principal.workspaceId) {
        return reply.code(404).send({
          code: 'PROPOSAL_NOT_FOUND',
          message: `Proposal ${request.params.id} was not found.`,
        });
      }

      const parsed = ApplyProposalBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: 'INVALID_AD_APPLY_REQUEST',
          message: parsed.error.issues.map((i) => i.message).join('; '),
        });
      }

      try {
        let effectiveApprovalGrantId = parsed.data.approvalGrantId;
        if (
          serverLiveMutationsEnabled &&
          principal.kind === 'HUMAN_USER' &&
          deps.gatekeeper
        ) {
          await deps.ensureDbMigrated?.();
          const authOutcome = await deps.gatekeeper.authorizeOrThrow({
            workspaceId: principal.workspaceId,
            actorOccupantId: principal.occupantId,
            actionKey: 'Ads.ApplyLiveMutation',
            spendCredits: Math.max(
              0,
              Math.round(Math.abs(proposal.dailyBudgetDeltaCents) / 100),
            ),
            summary: `Apply paid ads mutation ${proposal.action} on ${proposal.targetId}`,
            ...(effectiveApprovalGrantId
              ? { approvalGrantId: effectiveApprovalGrantId }
              : {}),
            nowMs: nowMs(),
          });
          effectiveApprovalGrantId = authOutcome.grantId ?? effectiveApprovalGrantId;
        }

        const receipt = await deps.adsAdapter.applyProposal({
          proposal,
          confirmPlanHash: parsed.data.confirmPlanHash,
          actorKind: principal.kind,
          approvalGrantId: effectiveApprovalGrantId,
          // Never allow request body to override Phase-1 server live-mutation guard
          enableLiveMutations: serverLiveMutationsEnabled,
          nowMs: nowMs(),
        });
        return reply.code(200).send({ receipt });
      } catch (err) {
        if (err instanceof PaidAdsGuardError) {
          return reply
            .code(err.statusCode)
            .send({ code: err.code, message: err.message });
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
            message: typed.message ?? 'Paid ads live mutation requires approval',
            ...(typed.approvalRequestId !== undefined
              ? { approvalRequestId: typed.approvalRequestId }
              : {}),
            ...(typed.collarIndicator !== undefined
              ? { collarIndicator: typed.collarIndicator }
              : {}),
            ...(typed.a2uiEnvelopes !== undefined
              ? { a2uiEnvelopes: typed.a2uiEnvelopes }
              : {}),
            ...(typed.a2uiSurface !== undefined
              ? { a2uiSurface: typed.a2uiSurface }
              : {}),
          });
        }
        throw err;
      }
    },
  );
}

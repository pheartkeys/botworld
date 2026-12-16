import crypto from 'node:crypto';
import { buildApprovalGateSurface, type A2uiEnvelope } from '@botworld/a2ui';
import {
  GatekeeperRepo,
  withTenantContext,
  type DbClient,
  type DbPool,
} from '@botworld/db';
import type { ApprovalRequestRecord } from '@botworld/shared';
import { UtilityGridService } from '../civic/utility-grid.js';
import {
  assertStrongSigningSecret,
  isStrongSigningSecret,
  mintApprovalGrant,
} from '../routes/approvals.js';

const ROLLING_24H_MS = 86_400_000;
const DEFAULT_SAFETY_SCRUB_QUOTA_CAP = 10_000;

export interface GatekeeperRedisMirror {
  zremrangebyscore(
    key: string,
    min: number | string,
    max: number | string,
  ): Promise<unknown>;
  zadd(key: string, score: number, member: string): Promise<unknown>;
}

export interface GatekeeperServiceOptions {
  approvalSigningSecret?: string;
  redis?: GatekeeperRedisMirror;
  safetyQuotaCap?: number;
  dbPool?: DbPool;
}

export interface DeterministicValidatorResult {
  ok: boolean;
  reason?: string;
}

export interface AuthorizeOrThrowInput {
  workspaceId: string;
  actorOccupantId: string;
  actionKey: string;
  spendCredits?: number;
  deliverableCode?: string;
  summary: string;
  approvalGrantId?: string;
  deterministicValidator?: () => DeterministicValidatorResult;
  nowMs: number;
}

export interface AuthorizeOrThrowResult {
  authorized: true;
  mode: 'HUMAN_GRANT' | 'TIER_2_AUTOPILOT';
  grantId: string;
}

export interface DecideHumanApprovalInput {
  approvalRequestId: string;
  humanOccupantId: string;
  sessionKind: 'HUMAN_USER' | 'AGENT_TOKEN';
  decision: 'APPROVE' | 'REJECT';
  nowMs: number;
}

export interface DecideHumanApprovalResult {
  status: 'APPROVED' | 'REJECTED';
  approvalGrantId?: string;
}

export class ApprovalRequired403Error extends Error {
  override readonly name = 'ApprovalRequired403Error';
  readonly statusCode = 403 as const;
  readonly code = 'TIER_1_APPROVAL_REQUIRED' as const;
  readonly collarIndicator = 'AMBER_QUESTION_403' as const;
  readonly approvalRequestId: string;
  readonly a2uiEnvelopes: A2uiEnvelope[];
  readonly approvalRequest: ApprovalRequestRecord;

  constructor(params: {
    approvalRequest: ApprovalRequestRecord;
    a2uiEnvelopes: A2uiEnvelope[];
    reason?: string;
  }) {
    const suffix = params.reason ? ` (${params.reason})` : '';
    super(
      `HTTP 403 TIER_1_APPROVAL_REQUIRED: action "${params.approvalRequest.actionKey}" requires human approval${suffix}`,
    );
    this.approvalRequest = params.approvalRequest;
    this.approvalRequestId = params.approvalRequest.id;
    this.a2uiEnvelopes = params.a2uiEnvelopes;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class HumanApprovalForbiddenError extends Error {
  override readonly name = 'HumanApprovalForbiddenError';
  readonly statusCode = 403 as const;
  readonly code = 'HUMAN_SESSION_REQUIRED' as const;

  constructor(
    message = 'HUMAN_SESSION_REQUIRED: Only authenticated HUMAN_USER sessions may decide approval gates.',
  ) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class ApprovalDecisionStateError extends Error {
  override readonly name = 'ApprovalDecisionStateError';
  readonly statusCode: 404 | 409;
  readonly code: 'APPROVAL_REQUEST_NOT_FOUND' | 'APPROVAL_ALREADY_DECIDED';

  constructor(
    statusCode: 404 | 409,
    code: 'APPROVAL_REQUEST_NOT_FOUND' | 'APPROVAL_ALREADY_DECIDED',
    message: string,
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

function resolveGatekeeperSigningSecret(explicitSecret?: string): string {
  if (explicitSecret !== undefined) {
    return assertStrongSigningSecret(explicitSecret, 'Gatekeeper approvalSigningSecret');
  }
  const envSecret = process.env.BOTWORLD_APPROVAL_SECRET;
  if (isStrongSigningSecret(envSecret)) {
    return envSecret;
  }
  return crypto.randomBytes(32).toString('hex');
}

function isDbClient(candidate: unknown): candidate is DbClient {
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    'query' in candidate &&
    typeof (candidate as { query: unknown }).query === 'function'
  );
}

/**
 * Tiered action authorization gatekeeper:
 * - `TIER_1_APPROVAL_REQUIRED` (default-deny): persists an `approval_requests` row and throws
 *   `ApprovalRequired403Error` (`HTTP 403`, `AMBER_QUESTION_403`, A2UI `ApprovalGateCard`).
 * - `TIER_2_CAPPED_AUTOPILOT`: enforces deterministic validators + advisory-locked Postgres
 *   rolling-24h action/spend budgets (mirrored to Redis when attached), downgrading overflows
 *   or validator failures atomically to `TIER_1` (`403`).
 */
export class GatekeeperService {
  private readonly approvalSigningSecret: string;
  private readonly redis?: GatekeeperRedisMirror;
  private readonly safetyQuotaCap: number;
  private readonly dbPool?: DbPool;

  constructor(
    private readonly utilityGrid: UtilityGridService = new UtilityGridService(),
    options: GatekeeperServiceOptions = {},
  ) {
    this.approvalSigningSecret = resolveGatekeeperSigningSecret(
      options.approvalSigningSecret,
    );
    this.redis = options.redis;
    this.safetyQuotaCap = options.safetyQuotaCap ?? DEFAULT_SAFETY_SCRUB_QUOTA_CAP;
    this.dbPool = options.dbPool;
  }

  authorizeOrThrow(
    tx: DbClient,
    input: AuthorizeOrThrowInput,
  ): Promise<AuthorizeOrThrowResult>;
  authorizeOrThrow(input: AuthorizeOrThrowInput): Promise<AuthorizeOrThrowResult>;
  async authorizeOrThrow(
    txOrInput: DbClient | AuthorizeOrThrowInput,
    maybeInput?: AuthorizeOrThrowInput,
  ): Promise<AuthorizeOrThrowResult> {
    if (isDbClient(txOrInput) && maybeInput !== undefined) {
      return this.authorizeWithClient(txOrInput, maybeInput);
    }

    const input = txOrInput as AuthorizeOrThrowInput;
    if (!this.dbPool) {
      throw new Error(
        'GatekeeperService.authorizeOrThrow requires a DbClient transaction or configured dbPool',
      );
    }

    let pendingError: ApprovalRequired403Error | undefined;
    const outcome = await withTenantContext(
      this.dbPool,
      {
        workspaceId: input.workspaceId,
        occupantId: input.actorOccupantId,
      },
      async (tx) => {
        try {
          return await this.authorizeWithClient(tx, input);
        } catch (err) {
          if (err instanceof ApprovalRequired403Error) {
            pendingError = err;
            return null;
          }
          throw err;
        }
      },
    );

    if (pendingError) {
      throw pendingError;
    }
    if (!outcome) {
      throw new Error('Unexpected empty authorization outcome');
    }
    return outcome;
  }

  private async authorizeWithClient(
    tx: DbClient,
    input: AuthorizeOrThrowInput,
  ): Promise<AuthorizeOrThrowResult> {
    const workspaceId = input.workspaceId.trim();
    const actorOccupantId = input.actorOccupantId.trim();
    const actionKey = input.actionKey.trim();
    const summary = input.summary.trim() || actionKey;
    const spendCredits = input.spendCredits;

    if (!workspaceId || !actorOccupantId || !actionKey) {
      throw new Error(
        'GatekeeperService.authorizeOrThrow requires non-empty workspaceId, actorOccupantId, and actionKey',
      );
    }

    if (
      spendCredits !== undefined &&
      (!Number.isInteger(spendCredits) || spendCredits < 0)
    ) {
      throw new Error('GatekeeperService spendCredits must be a non-negative integer');
    }

    // Meter 1 unit on SAFETY_SCRUB_PLANT per gate evaluation
    this.utilityGrid.recordDraw({
      workspaceId,
      grid: 'SAFETY_SCRUB_PLANT',
      units: 1,
      quotaCap: this.safetyQuotaCap,
    });

    // 1. If a human approvalGrantId was supplied, verify workspace + deliverable binding before consuming
    if (input.approvalGrantId !== undefined) {
      const trimmedGrantId = input.approvalGrantId.trim();
      if (trimmedGrantId.length > 0) {
        const candidateRes = await tx.query<{
          id: string;
          workspace_id: string;
          deliverable_code: string | null;
        }>(
          `
            SELECT id, workspace_id, deliverable_code
            FROM approval_requests
            WHERE approval_grant_id = $1
              AND action_key = $2
              AND status = 'APPROVED'
              AND consumed_at_ms IS NULL
            LIMIT 1
          `,
          [trimmedGrantId, actionKey],
        );
        const candidate = candidateRes.rows[0];
        const deliverableMatches =
          candidate !== undefined &&
          (!candidate.deliverable_code ||
            candidate.deliverable_code === input.deliverableCode);

        if (
          candidate &&
          candidate.workspace_id === workspaceId &&
          deliverableMatches
        ) {
          const consumed = await GatekeeperRepo.consumeApprovalGrant(tx, {
            approvalGrantId: trimmedGrantId,
            actionKey,
            actorOccupantId,
            deliverableCode: input.deliverableCode,
            consumedAtMs: input.nowMs,
          });
          if (
            consumed &&
            consumed.workspaceId === workspaceId &&
            (!consumed.deliverableCode ||
              consumed.deliverableCode === input.deliverableCode)
          ) {
            return {
              authorized: true,
              mode: 'HUMAN_GRANT',
              grantId: trimmedGrantId,
            };
          }
        }
      }
      return this.createPendingRequestAndThrow403(
        tx,
        {
          workspaceId,
          actorOccupantId,
          actionKey,
          deliverableCode: input.deliverableCode,
          summary,
          spendCredits,
          nowMs: input.nowMs,
        },
        'INVALID_OR_CONSUMED_APPROVAL_GRANT',
      );
    }

    // 2. Check workspace autonomy policy (default-deny TIER_1_APPROVAL_REQUIRED when absent)
    const policy = await GatekeeperRepo.getPolicy(tx, {
      workspaceId,
      actionKey,
    });

    if (policy?.tier === 'TIER_2_CAPPED_AUTOPILOT') {
      if (input.deterministicValidator) {
        const validation = input.deterministicValidator();
        if (!validation.ok) {
          return this.createPendingRequestAndThrow403(
            tx,
            {
              workspaceId,
              actorOccupantId,
              actionKey,
              deliverableCode: input.deliverableCode,
              summary,
              spendCredits,
              nowMs: input.nowMs,
            },
            validation.reason ?? 'DETERMINISTIC_VALIDATOR_FAILED',
          );
        }
      }

      const reservation = await GatekeeperRepo.tryReserveAutopilotWindow24h(tx, {
        workspaceId,
        actorOccupantId,
        actionKey,
        spendCredits: spendCredits ?? 0,
        ...(policy.maxActions24h !== undefined
          ? { maxActions24h: policy.maxActions24h }
          : {}),
        ...(policy.maxSpendCredits24h !== undefined
          ? { maxSpendCredits24h: policy.maxSpendCredits24h }
          : {}),
        nowMs: input.nowMs,
      });

      if (reservation.reserved && reservation.grantId) {
        if (this.redis) {
          const redisKey = `botworld:gatekeeper:24h:${workspaceId}:${actionKey}`;
          await this.redis.zremrangebyscore(
            redisKey,
            '-inf',
            input.nowMs - ROLLING_24H_MS,
          );
          await this.redis.zadd(
            redisKey,
            input.nowMs,
            `${reservation.grantId}:${spendCredits ?? 0}`,
          );
        }

        return {
          authorized: true,
          mode: 'TIER_2_AUTOPILOT',
          grantId: reservation.grantId,
        };
      }

      return this.createPendingRequestAndThrow403(
        tx,
        {
          workspaceId,
          actorOccupantId,
          actionKey,
          deliverableCode: input.deliverableCode,
          summary,
          spendCredits,
          nowMs: input.nowMs,
        },
        'TIER_2_ROLLING_24H_CAP_EXCEEDED',
      );
    }

    // 3. Default TIER_1_APPROVAL_REQUIRED -> persist approval_requests row and throw 403 + ApprovalGateCard
    return this.createPendingRequestAndThrow403(tx, {
      workspaceId,
      actorOccupantId,
      actionKey,
      deliverableCode: input.deliverableCode,
      summary,
      spendCredits,
      nowMs: input.nowMs,
    });
  }

  private async createPendingRequestAndThrow403(
    tx: DbClient,
    params: {
      workspaceId: string;
      actorOccupantId: string;
      actionKey: string;
      deliverableCode?: string;
      summary: string;
      spendCredits?: number;
      nowMs: number;
    },
    reason?: string,
  ): Promise<never> {
    const reqRecord = await GatekeeperRepo.insertApprovalRequest(tx, {
      workspaceId: params.workspaceId,
      actorOccupantId: params.actorOccupantId,
      actionKey: params.actionKey,
      ...(params.deliverableCode ? { deliverableCode: params.deliverableCode } : {}),
      summary: params.summary,
      ...(params.spendCredits !== undefined ? { spendCredits: params.spendCredits } : {}),
      status: 'PENDING',
      createdAtMs: params.nowMs,
    });

    const a2uiEnvelopes = buildApprovalGateSurface(
      `approval-gate:${reqRecord.id}`,
      reqRecord,
    );

    throw new ApprovalRequired403Error({
      approvalRequest: reqRecord,
      a2uiEnvelopes,
      ...(reason ? { reason } : {}),
    });
  }

  async decideHumanApproval(
    tx: DbClient,
    input: DecideHumanApprovalInput,
  ): Promise<DecideHumanApprovalResult> {
    if (input.sessionKind !== 'HUMAN_USER') {
      throw new HumanApprovalForbiddenError();
    }

    const humanOccupantId = input.humanOccupantId.trim();
    const approvalRequestId = input.approvalRequestId.trim();
    if (!humanOccupantId || !approvalRequestId) {
      throw new Error(
        'decideHumanApproval requires non-empty approvalRequestId and humanOccupantId',
      );
    }

    const existing = await GatekeeperRepo.getApprovalRequest(tx, approvalRequestId);
    if (!existing) {
      throw new ApprovalDecisionStateError(
        404,
        'APPROVAL_REQUEST_NOT_FOUND',
        `Approval request ${approvalRequestId} was not found or is inaccessible to this workspace.`,
      );
    }

    if (existing.status !== 'PENDING') {
      throw new ApprovalDecisionStateError(
        409,
        'APPROVAL_ALREADY_DECIDED',
        `Approval request ${approvalRequestId} has already been ${existing.status}.`,
      );
    }

    try {
      if (input.decision === 'APPROVE') {
        const approvalGrantId = mintApprovalGrant(
          {
            approvalId: existing.id,
            occupantId: humanOccupantId,
            workspaceId: existing.workspaceId,
            ...(existing.deliverableCode
              ? { deliverableCode: existing.deliverableCode }
              : {}),
            decidedAtMs: input.nowMs,
          },
          this.approvalSigningSecret,
        );

        await GatekeeperRepo.decideApprovalRequest(tx, {
          approvalRequestId: existing.id,
          decision: 'APPROVE',
          status: 'APPROVED',
          decidedByHumanId: humanOccupantId,
          approvalGrantId,
          decidedAtMs: input.nowMs,
        });

        return {
          status: 'APPROVED',
          approvalGrantId,
        };
      }

      await GatekeeperRepo.decideApprovalRequest(tx, {
        approvalRequestId: existing.id,
        decision: 'REJECT',
        status: 'REJECTED',
        decidedByHumanId: humanOccupantId,
        approvalGrantId: null,
        decidedAtMs: input.nowMs,
      });

      return {
        status: 'REJECTED',
      };
    } catch (err) {
      const latest = await GatekeeperRepo.getApprovalRequest(tx, existing.id);
      if (latest && latest.status !== 'PENDING') {
        throw new ApprovalDecisionStateError(
          409,
          'APPROVAL_ALREADY_DECIDED',
          `Approval request ${approvalRequestId} has already been ${latest.status}.`,
        );
      }
      if (
        err instanceof Error &&
        err.message.includes('not PENDING')
      ) {
        throw new ApprovalDecisionStateError(
          409,
          'APPROVAL_ALREADY_DECIDED',
          `Approval request ${approvalRequestId} is no longer PENDING.`,
        );
      }
      throw err;
    }
  }
}

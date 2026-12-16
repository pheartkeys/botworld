import type {
  ApprovalRequestRecord,
  ApprovalRequestStatus,
  AutonomyPolicy,
  AutonomyTier,
} from '@botworld/shared';
import type { DbClient } from '../client.js';

interface AutonomyPolicyRow {
  id: string;
  workspace_id: string;
  action_key: string;
  tier: AutonomyTier;
  max_actions_24h: number | string | null;
  max_spend_credits_24h: number | string | null;
  updated_at_ms: number | string;
}

interface ApprovalRequestRow {
  id: string;
  workspace_id: string;
  actor_occupant_id: string;
  action_key: string;
  deliverable_code: string | null;
  summary: string;
  spend_credits: number | string | null;
  status: ApprovalRequestStatus;
  approval_grant_id: string | null;
  decided_by_human_id: string | null;
  decided_at_ms: number | string | null;
  consumed_at_ms: number | string | null;
  created_at_ms: number | string;
}

function mapPolicyRow(row: AutonomyPolicyRow): AutonomyPolicy {
  const policy: AutonomyPolicy = {
    id: row.id,
    workspaceId: row.workspace_id,
    actionKey: row.action_key,
    tier: row.tier,
    updatedAtMs: Number(row.updated_at_ms),
  };
  if (row.max_actions_24h !== null && row.max_actions_24h !== undefined) {
    policy.maxActions24h = Number(row.max_actions_24h);
  }
  if (row.max_spend_credits_24h !== null && row.max_spend_credits_24h !== undefined) {
    policy.maxSpendCredits24h = Number(row.max_spend_credits_24h);
  }
  return policy;
}

function mapApprovalRequestRow(row: ApprovalRequestRow): ApprovalRequestRecord {
  const rec: ApprovalRequestRecord = {
    id: row.id,
    workspaceId: row.workspace_id,
    actorOccupantId: row.actor_occupant_id,
    actionKey: row.action_key,
    summary: row.summary,
    status: row.status,
    createdAtMs: Number(row.created_at_ms),
  };
  if (row.deliverable_code !== null && row.deliverable_code !== undefined) {
    rec.deliverableCode = row.deliverable_code;
  }
  if (row.spend_credits !== null && row.spend_credits !== undefined) {
    rec.spendCredits = Number(row.spend_credits);
  }
  if (row.approval_grant_id !== null && row.approval_grant_id !== undefined) {
    rec.approvalGrantId = row.approval_grant_id;
  }
  if (row.decided_by_human_id !== null && row.decided_by_human_id !== undefined) {
    rec.decidedByHumanId = row.decided_by_human_id;
  }
  if (row.decided_at_ms !== null && row.decided_at_ms !== undefined) {
    rec.decidedAtMs = Number(row.decided_at_ms);
  }
  if (row.consumed_at_ms !== null && row.consumed_at_ms !== undefined) {
    rec.consumedAtMs = Number(row.consumed_at_ms);
  }
  return rec;
}

export interface UpsertAutonomyPolicyInput {
  workspaceId?: string;
  actionKey: string;
  tier: AutonomyTier;
  maxActions24h?: number;
  maxSpendCredits24h?: number;
  updatedAtMs?: number;
  nowMs?: number;
}

export interface InsertApprovalRequestInput {
  workspaceId?: string;
  actorOccupantId: string;
  actionKey: string;
  deliverableCode?: string;
  summary: string;
  spendCredits?: number;
  status?: ApprovalRequestStatus;
  createdAtMs?: number;
  nowMs?: number;
}

export interface DecideApprovalRequestInput {
  id?: string;
  approvalRequestId?: string;
  status?: 'APPROVED' | 'REJECTED';
  decision?: 'APPROVE' | 'REJECT';
  decidedByHumanId: string;
  approvalGrantId?: string | null;
  decidedAtMs?: number;
  nowMs?: number;
}

export interface ConsumeApprovalGrantInput {
  approvalGrantId: string;
  actionKey: string;
  actorOccupantId?: string;
  deliverableCode?: string;
  consumedAtMs?: number;
  nowMs?: number;
}

export interface TryReserveAutopilotWindow24hInput {
  workspaceId?: string;
  actorOccupantId?: string;
  actionKey: string;
  spendCredits?: number;
  maxActions24h?: number;
  maxSpendCredits24h?: number;
  nowMs?: number;
}

export interface AutopilotWindowReservationResult {
  reserved: boolean;
  grantId?: string;
  actionsUsed24h: number;
  spendUsed24h: number;
}

export const GatekeeperRepo = {
  async upsertPolicy(
    tx: DbClient,
    input: UpsertAutonomyPolicyInput,
  ): Promise<AutonomyPolicy> {
    const updatedAtMs = input.updatedAtMs ?? input.nowMs ?? Date.now();
    const res = await tx.query<AutonomyPolicyRow>(
      `
        INSERT INTO autonomy_policies (
          workspace_id,
          action_key,
          tier,
          max_actions_24h,
          max_spend_credits_24h,
          updated_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2,
          $3,
          $4,
          $5,
          $6
        )
        ON CONFLICT (workspace_id, action_key)
        DO UPDATE SET
          tier = EXCLUDED.tier,
          max_actions_24h = EXCLUDED.max_actions_24h,
          max_spend_credits_24h = EXCLUDED.max_spend_credits_24h,
          updated_at_ms = EXCLUDED.updated_at_ms
        RETURNING
          id,
          workspace_id,
          action_key,
          tier,
          max_actions_24h,
          max_spend_credits_24h,
          updated_at_ms
      `,
      [
        input.workspaceId ?? null,
        input.actionKey,
        input.tier,
        input.maxActions24h ?? null,
        input.maxSpendCredits24h ?? null,
        updatedAtMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to upsert autonomy policy for ${input.actionKey}`);
    }
    return mapPolicyRow(row);
  },

  async getPolicy(
    tx: DbClient,
    workspaceIdOrActionKeyOrObj:
      | string
      | { workspaceId?: string; actionKey: string },
    maybeActionKey?: string,
  ): Promise<AutonomyPolicy | null> {
    let workspaceId: string | null = null;
    let actionKey: string;

    if (typeof workspaceIdOrActionKeyOrObj === 'object') {
      workspaceId = workspaceIdOrActionKeyOrObj.workspaceId ?? null;
      actionKey = workspaceIdOrActionKeyOrObj.actionKey;
    } else if (maybeActionKey !== undefined) {
      workspaceId = workspaceIdOrActionKeyOrObj;
      actionKey = maybeActionKey;
    } else {
      actionKey = workspaceIdOrActionKeyOrObj;
    }

    const res = await tx.query<AutonomyPolicyRow>(
      `
        SELECT
          id,
          workspace_id,
          action_key,
          tier,
          max_actions_24h,
          max_spend_credits_24h,
          updated_at_ms
        FROM autonomy_policies
        WHERE workspace_id = COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid)
          AND action_key = $2
        LIMIT 1
      `,
      [workspaceId, actionKey],
    );

    const row = res.rows[0];
    return row ? mapPolicyRow(row) : null;
  },

  async listPolicies(tx: DbClient): Promise<AutonomyPolicy[]> {
    const res = await tx.query<AutonomyPolicyRow>(
      `
        SELECT
          id,
          workspace_id,
          action_key,
          tier,
          max_actions_24h,
          max_spend_credits_24h,
          updated_at_ms
        FROM autonomy_policies
        ORDER BY action_key ASC
      `,
    );
    return res.rows.map(mapPolicyRow);
  },

  async insertApprovalRequest(
    tx: DbClient,
    input: InsertApprovalRequestInput,
  ): Promise<ApprovalRequestRecord> {
    const createdAtMs = input.createdAtMs ?? input.nowMs ?? Date.now();
    const status = input.status ?? 'PENDING';

    const res = await tx.query<ApprovalRequestRow>(
      `
        INSERT INTO approval_requests (
          workspace_id,
          actor_occupant_id,
          action_key,
          deliverable_code,
          summary,
          spend_credits,
          status,
          created_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2,
          $3,
          $4,
          $5,
          $6,
          $7,
          $8
        )
        RETURNING
          id,
          workspace_id,
          actor_occupant_id,
          action_key,
          deliverable_code,
          summary,
          spend_credits,
          status,
          approval_grant_id,
          decided_by_human_id,
          decided_at_ms,
          consumed_at_ms,
          created_at_ms
      `,
      [
        input.workspaceId ?? null,
        input.actorOccupantId,
        input.actionKey,
        input.deliverableCode ?? null,
        input.summary,
        input.spendCredits ?? null,
        status,
        createdAtMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to insert approval request for ${input.actionKey}`);
    }
    return mapApprovalRequestRow(row);
  },

  async getApprovalRequest(
    tx: DbClient,
    id: string,
  ): Promise<ApprovalRequestRecord | null> {
    const res = await tx.query<ApprovalRequestRow>(
      `
        SELECT
          id,
          workspace_id,
          actor_occupant_id,
          action_key,
          deliverable_code,
          summary,
          spend_credits,
          status,
          approval_grant_id,
          decided_by_human_id,
          decided_at_ms,
          consumed_at_ms,
          created_at_ms
        FROM approval_requests
        WHERE id = $1::uuid
        LIMIT 1
      `,
      [id],
    );

    const row = res.rows[0];
    return row ? mapApprovalRequestRow(row) : null;
  },

  async listApprovalRequests(
    tx: DbClient,
    filter?: { status?: ApprovalRequestStatus },
  ): Promise<ApprovalRequestRecord[]> {
    const res = await tx.query<ApprovalRequestRow>(
      `
        SELECT
          id,
          workspace_id,
          actor_occupant_id,
          action_key,
          deliverable_code,
          summary,
          spend_credits,
          status,
          approval_grant_id,
          decided_by_human_id,
          decided_at_ms,
          consumed_at_ms,
          created_at_ms
        FROM approval_requests
        WHERE ($1::text IS NULL OR status = $1)
        ORDER BY created_at_ms DESC, id ASC
      `,
      [filter?.status ?? null],
    );
    return res.rows.map(mapApprovalRequestRow);
  },

  async decideApprovalRequest(
    tx: DbClient,
    input: DecideApprovalRequestInput,
  ): Promise<ApprovalRequestRecord> {
    const targetId = input.id ?? input.approvalRequestId;
    if (!targetId) {
      throw new Error('decideApprovalRequest requires id or approvalRequestId');
    }

    const status: 'APPROVED' | 'REJECTED' =
      input.status ??
      (input.decision === 'APPROVE'
        ? 'APPROVED'
        : input.decision === 'REJECT'
          ? 'REJECTED'
          : 'APPROVED');
    const decidedAtMs = input.decidedAtMs ?? input.nowMs ?? Date.now();
    const grantId = status === 'APPROVED' ? (input.approvalGrantId ?? null) : null;

    const res = await tx.query<ApprovalRequestRow>(
      `
        UPDATE approval_requests
        SET
          status = $2,
          approval_grant_id = $3,
          decided_by_human_id = $4,
          decided_at_ms = $5
        WHERE id = $1::uuid
          AND status = 'PENDING'
        RETURNING
          id,
          workspace_id,
          actor_occupant_id,
          action_key,
          deliverable_code,
          summary,
          spend_credits,
          status,
          approval_grant_id,
          decided_by_human_id,
          decided_at_ms,
          consumed_at_ms,
          created_at_ms
      `,
      [targetId, status, grantId, input.decidedByHumanId, decidedAtMs],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(
        `Approval request ${targetId} not found, not PENDING, or inaccessible to current workspace`,
      );
    }
    return mapApprovalRequestRow(row);
  },

  async consumeApprovalGrant(
    tx: DbClient,
    input: ConsumeApprovalGrantInput,
  ): Promise<ApprovalRequestRecord | null> {
    const consumedAtMs = input.consumedAtMs ?? input.nowMs ?? Date.now();

    const res = await tx.query<ApprovalRequestRow>(
      `
        UPDATE approval_requests
        SET
          status = 'CONSUMED',
          consumed_at_ms = $3
        WHERE approval_grant_id = $1
          AND action_key = $2
          AND status = 'APPROVED'
          AND consumed_at_ms IS NULL
          AND ($4::text IS NULL OR actor_occupant_id = $4)
          AND ($5::text IS NULL OR deliverable_code IS NULL OR deliverable_code = $5)
        RETURNING
          id,
          workspace_id,
          actor_occupant_id,
          action_key,
          deliverable_code,
          summary,
          spend_credits,
          status,
          approval_grant_id,
          decided_by_human_id,
          decided_at_ms,
          consumed_at_ms,
          created_at_ms
      `,
      [
        input.approvalGrantId,
        input.actionKey,
        consumedAtMs,
        input.actorOccupantId ?? null,
        input.deliverableCode ?? null,
      ],
    );

    const row = res.rows[0];
    return row ? mapApprovalRequestRow(row) : null;
  },

  async tryReserveAutopilotWindow24h(
    tx: DbClient,
    input: TryReserveAutopilotWindow24hInput,
  ): Promise<AutopilotWindowReservationResult> {
    const nowMs = input.nowMs ?? Date.now();
    const windowStartMs = nowMs - 86_400_000;
    const spendCredits = input.spendCredits ?? 0;
    const actorOccupantId = input.actorOccupantId ?? 'autopilot';

    const wsRes = await tx.query<{ ws_id: string | null }>(
      `SELECT COALESCE($1::text, NULLIF(current_setting('app.current_workspace_id', true), '')) AS ws_id`,
      [input.workspaceId ?? null],
    );
    const resolvedWsId = wsRes.rows[0]?.ws_id;
    if (!resolvedWsId) {
      throw new Error('tryReserveAutopilotWindow24h requires an active workspaceId');
    }

    // Serialize concurrent TIER_2 rolling-24h checks per (workspaceId, actionKey)
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1 || ':' || $2))`, [
      resolvedWsId,
      input.actionKey,
    ]);

    const aggRes = await tx.query<{
      actions_used: string | number;
      spend_used: string | number;
    }>(
      `
        SELECT
          COUNT(*) AS actions_used,
          COALESCE(SUM(spend_credits), 0) AS spend_used
        FROM autopilot_window_events
        WHERE workspace_id = $1::uuid
          AND action_key = $2
          AND created_at_ms > $3
          AND created_at_ms <= $4
      `,
      [resolvedWsId, input.actionKey, windowStartMs, nowMs],
    );

    const actionsUsed = Number(aggRes.rows[0]?.actions_used ?? 0);
    const spendUsed = Number(aggRes.rows[0]?.spend_used ?? 0);

    if (
      (input.maxActions24h !== undefined && actionsUsed + 1 > input.maxActions24h) ||
      (input.maxSpendCredits24h !== undefined &&
        spendUsed + spendCredits > input.maxSpendCredits24h)
    ) {
      return {
        reserved: false,
        actionsUsed24h: actionsUsed,
        spendUsed24h: spendUsed,
      };
    }

    const insertRes = await tx.query<{ id: string }>(
      `
        INSERT INTO autopilot_window_events (
          workspace_id,
          actor_occupant_id,
          action_key,
          spend_credits,
          created_at_ms
        )
        VALUES ($1::uuid, $2, $3, $4, $5)
        RETURNING id
      `,
      [resolvedWsId, actorOccupantId, input.actionKey, spendCredits, nowMs],
    );

    const inserted = insertRes.rows[0];
    if (!inserted) {
      throw new Error('Failed to insert autopilot window reservation');
    }

    return {
      reserved: true,
      grantId: `autopilot_${inserted.id}`,
      actionsUsed24h: actionsUsed + 1,
      spendUsed24h: spendUsed + spendCredits,
    };
  },
};

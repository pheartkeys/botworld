import type {
  DeliverableBottleneckAlert,
  DeliverableCustodyEvent,
  DeliverableRecord,
  DeliverableStage,
} from '@botworld/shared';
import type { DbClient } from '../client.js';

interface DeliverableRow {
  id: string;
  workspace_id: string;
  code: string;
  title: string;
  stage: DeliverableStage;
  stage_entered_at_ms: string | number;
  created_at_ms: string | number;
}

interface CustodyEventRow {
  id: string;
  deliverable_id: string;
  workspace_id: string;
  occupant_id: string;
  from_stage: DeliverableStage | null;
  to_stage: DeliverableStage;
  active_cycle_ms: string | number;
  queue_wait_ms: string | number;
  utility_units: string | number;
  approval_grant_id: string | null;
  qa_receipt_json: Record<string, unknown> | null;
  created_at_ms: string | number;
}

interface BottleneckRow {
  deliverable_code: string;
  stage: DeliverableStage;
  queue_wait_ms: string | number;
}

function mapDeliverableRow(row: DeliverableRow): DeliverableRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    code: row.code,
    title: row.title,
    stage: row.stage,
    stageEnteredAtMs: Number(row.stage_entered_at_ms),
    createdAtMs: Number(row.created_at_ms),
  };
}

function mapCustodyEventRow(row: CustodyEventRow): DeliverableCustodyEvent {
  const event: DeliverableCustodyEvent = {
    id: row.id,
    deliverableId: row.deliverable_id,
    workspaceId: row.workspace_id,
    occupantId: row.occupant_id,
    fromStage: row.from_stage,
    toStage: row.to_stage,
    activeCycleMs: Number(row.active_cycle_ms),
    queueWaitMs: Number(row.queue_wait_ms),
    utilityUnits: Number(row.utility_units),
    createdAtMs: Number(row.created_at_ms),
  };
  if (row.approval_grant_id !== null && row.approval_grant_id !== undefined) {
    event.approvalGrantId = row.approval_grant_id;
  }
  if (row.qa_receipt_json !== null && row.qa_receipt_json !== undefined) {
    event.qaReceiptJson = row.qa_receipt_json;
  }
  return event;
}

export interface InsertDeliverableInput {
  code: string;
  title: string;
  stage: DeliverableStage;
  stageEnteredAtMs?: number;
  createdAtMs?: number;
  workspaceId?: string;
}

export interface UpdateDeliverableStageInput {
  id: string;
  toStage: DeliverableStage;
  stageEnteredAtMs: number;
}

export interface ListQueuedOverThresholdInput {
  nowMs: number;
  waitThresholdMs: number;
}

export const DeliverablesRepo = {
  async insertDeliverable(
    tx: DbClient,
    input: InsertDeliverableInput,
  ): Promise<DeliverableRecord> {
    const now = Date.now();
    const createdAtMs = input.createdAtMs ?? now;
    const stageEnteredAtMs = input.stageEnteredAtMs ?? createdAtMs;

    const res = await tx.query<DeliverableRow>(
      `
        INSERT INTO deliverables (
          workspace_id,
          code,
          title,
          stage,
          stage_entered_at_ms,
          created_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2,
          $3,
          $4,
          $5,
          $6
        )
        RETURNING
          id,
          workspace_id,
          code,
          title,
          stage,
          stage_entered_at_ms,
          created_at_ms
      `,
      [input.workspaceId ?? null, input.code, input.title, input.stage, stageEnteredAtMs, createdAtMs],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to insert deliverable ${input.code}`);
    }
    return mapDeliverableRow(row);
  },

  async updateDeliverableStage(
    tx: DbClient,
    input: UpdateDeliverableStageInput,
  ): Promise<DeliverableRecord> {
    const res = await tx.query<DeliverableRow>(
      `
        UPDATE deliverables
        SET
          stage = $2,
          stage_entered_at_ms = $3
        WHERE id = $1::uuid
        RETURNING
          id,
          workspace_id,
          code,
          title,
          stage,
          stage_entered_at_ms,
          created_at_ms
      `,
      [input.id, input.toStage, input.stageEnteredAtMs],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(
        `Deliverable ${input.id} not found or current workspace lacks update permission`,
      );
    }
    return mapDeliverableRow(row);
  },

  async getDeliverableByCode(tx: DbClient, code: string): Promise<DeliverableRecord | null> {
    const res = await tx.query<DeliverableRow>(
      `
        SELECT
          id,
          workspace_id,
          code,
          title,
          stage,
          stage_entered_at_ms,
          created_at_ms
        FROM deliverables
        WHERE code = $1
        ORDER BY
          CASE
            WHEN workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
            THEN 0
            ELSE 1
          END ASC,
          created_at_ms DESC
        LIMIT 1
      `,
      [code],
    );

    const row = res.rows[0];
    return row ? mapDeliverableRow(row) : null;
  },

  async insertCustodyEvent(
    tx: DbClient,
    input: Omit<DeliverableCustodyEvent, 'id'>,
  ): Promise<DeliverableCustodyEvent> {
    const res = await tx.query<CustodyEventRow>(
      `
        INSERT INTO deliverable_custody_events (
          deliverable_id,
          workspace_id,
          occupant_id,
          from_stage,
          to_stage,
          active_cycle_ms,
          queue_wait_ms,
          utility_units,
          approval_grant_id,
          qa_receipt_json,
          created_at_ms
        )
        VALUES (
          $1::uuid,
          $2::uuid,
          $3,
          $4,
          $5,
          $6,
          $7,
          $8,
          $9,
          $10::jsonb,
          $11
        )
        RETURNING
          id,
          deliverable_id,
          workspace_id,
          occupant_id,
          from_stage,
          to_stage,
          active_cycle_ms,
          queue_wait_ms,
          utility_units,
          approval_grant_id,
          qa_receipt_json,
          created_at_ms
      `,
      [
        input.deliverableId,
        input.workspaceId,
        input.occupantId,
        input.fromStage,
        input.toStage,
        input.activeCycleMs,
        input.queueWaitMs,
        input.utilityUnits,
        input.approvalGrantId ?? null,
        input.qaReceiptJson ? JSON.stringify(input.qaReceiptJson) : null,
        input.createdAtMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to insert custody event for deliverable ${input.deliverableId}`);
    }
    return mapCustodyEventRow(row);
  },

  async listCustodyEvents(
    tx: DbClient,
    deliverableId: string,
  ): Promise<DeliverableCustodyEvent[]> {
    const res = await tx.query<CustodyEventRow>(
      `
        SELECT
          id,
          deliverable_id,
          workspace_id,
          occupant_id,
          from_stage,
          to_stage,
          active_cycle_ms,
          queue_wait_ms,
          utility_units,
          approval_grant_id,
          qa_receipt_json,
          created_at_ms
        FROM deliverable_custody_events
        WHERE deliverable_id = $1::uuid
        ORDER BY created_at_ms ASC, id ASC
      `,
      [deliverableId],
    );

    return res.rows.map(mapCustodyEventRow);
  },

  async listQueuedOverThreshold(
    tx: DbClient,
    input: ListQueuedOverThresholdInput,
  ): Promise<DeliverableBottleneckAlert[]> {
    const res = await tx.query<BottleneckRow>(
      `
        SELECT
          code AS deliverable_code,
          stage,
          ($1::bigint - stage_entered_at_ms) AS queue_wait_ms
        FROM deliverables
        WHERE stage <> 'ITERATED_OR_ARCHIVED'
          AND ($1::bigint - stage_entered_at_ms) > $2::bigint
        ORDER BY ($1::bigint - stage_entered_at_ms) DESC, code ASC
      `,
      [input.nowMs, input.waitThresholdMs],
    );

    return res.rows.map((row) => ({
      deliverableCode: row.deliverable_code,
      stage: row.stage,
      queueWaitMs: Number(row.queue_wait_ms),
    }));
  },
};

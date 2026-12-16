import {
  DELIVERABLE_STAGES,
  type DeliverableBottleneckAlert,
  type DeliverableCustodyEvent,
  type DeliverableRecord,
  type DeliverableStage,
} from '@botworld/shared';
import { type DbClient, DeliverablesRepo } from '@botworld/db';

const DELIVERABLE_CODE_PATTERN = /^DLV-[A-Za-z0-9_-]+$/;

export class IllegalDeliverableTransitionError extends Error {
  override readonly name = 'IllegalDeliverableTransitionError';

  constructor(message: string) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface SpawnDeliverableInput {
  code: string;
  title: string;
  actorOccupantId: string;
  nowMs: number;
}

export interface AdvanceDeliverableStageInput {
  deliverableCode: string;
  toStage: DeliverableStage;
  actorOccupantId: string;
  actorWorkspaceId: string;
  activeCycleMs: number;
  utilityUnits: number;
  approvalGrantId?: string;
  qaReceiptJson?: Record<string, unknown>;
  nowMs: number;
}

export interface AdvanceDeliverableStageResult {
  deliverable: DeliverableRecord;
  event: DeliverableCustodyEvent;
}

export interface DetectBottlenecksInput {
  nowMs: number;
  waitThresholdMs: number;
}

function assertNonNegativeFinite(value: number, fieldName: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new IllegalDeliverableTransitionError(
      `${fieldName} must be a finite non-negative number (received ${String(value)})`,
    );
  }
}

function assertNonNegativeSafeInteger(value: number, fieldName: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new IllegalDeliverableTransitionError(
      `${fieldName} must be a non-negative safe integer in milliseconds (received ${String(value)})`,
    );
  }
}

function requireTrimmedNonEmpty(value: string, fieldName: string): string {
  if (typeof value !== 'string') {
    throw new IllegalDeliverableTransitionError(`${fieldName} must be a non-empty string`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new IllegalDeliverableTransitionError(`${fieldName} must not be empty`);
  }
  return trimmed;
}

export class DeliverableLifecycleService {
  async spawnDeliverable(tx: DbClient, input: SpawnDeliverableInput): Promise<DeliverableRecord> {
    const code = requireTrimmedNonEmpty(input.code, 'code');
    if (!DELIVERABLE_CODE_PATTERN.test(code)) {
      throw new IllegalDeliverableTransitionError(
        `Invalid deliverable code "${code}": must match ^DLV-[A-Za-z0-9_-]+$`,
      );
    }
    const title = requireTrimmedNonEmpty(input.title, 'title');
    const actorOccupantId = requireTrimmedNonEmpty(input.actorOccupantId, 'actorOccupantId');
    assertNonNegativeSafeInteger(input.nowMs, 'nowMs');

    const initialStage: DeliverableStage = DELIVERABLE_STAGES[0];
    const deliverable = await DeliverablesRepo.insertDeliverable(tx, {
      code,
      title,
      stage: initialStage,
      stageEnteredAtMs: input.nowMs,
      createdAtMs: input.nowMs,
    });

    await DeliverablesRepo.insertCustodyEvent(tx, {
      deliverableId: deliverable.id,
      workspaceId: deliverable.workspaceId,
      occupantId: actorOccupantId,
      fromStage: null,
      toStage: initialStage,
      activeCycleMs: 0,
      queueWaitMs: 0,
      utilityUnits: 0,
      createdAtMs: input.nowMs,
    });

    return deliverable;
  }

  async advanceStage(
    tx: DbClient,
    input: AdvanceDeliverableStageInput,
  ): Promise<AdvanceDeliverableStageResult> {
    const deliverableCode = requireTrimmedNonEmpty(input.deliverableCode, 'deliverableCode');
    const actorOccupantId = requireTrimmedNonEmpty(input.actorOccupantId, 'actorOccupantId');
    const actorWorkspaceId = requireTrimmedNonEmpty(input.actorWorkspaceId, 'actorWorkspaceId');
    assertNonNegativeSafeInteger(input.nowMs, 'nowMs');
    assertNonNegativeSafeInteger(input.activeCycleMs, 'activeCycleMs');
    assertNonNegativeFinite(input.utilityUnits, 'utilityUnits');

    const nextIndex = DELIVERABLE_STAGES.indexOf(input.toStage);
    if (nextIndex < 0) {
      throw new IllegalDeliverableTransitionError(
        `Unknown target deliverable stage "${String(input.toStage)}"`,
      );
    }

    const current = await DeliverablesRepo.getDeliverableByCode(tx, deliverableCode);
    if (!current) {
      throw new IllegalDeliverableTransitionError(
        `Deliverable ${deliverableCode} not found or not accessible in current workspace context`,
      );
    }

    const callerWsRes = await tx.query<{ caller_ws: string }>(
      `SELECT COALESCE(current_setting('app.current_workspace_id', true), '') AS caller_ws`,
    );
    const callerWorkspaceId = callerWsRes.rows[0]?.caller_ws ?? '';

    if (
      callerWorkspaceId.length > 0 &&
      callerWorkspaceId !== current.workspaceId &&
      callerWorkspaceId !== actorWorkspaceId
    ) {
      throw new IllegalDeliverableTransitionError(
        `Caller workspace ${callerWorkspaceId} cannot attribute custody to workspace ${actorWorkspaceId} on ${current.code}`,
      );
    }

    if (actorWorkspaceId !== current.workspaceId) {
      const hasActiveJv = await this.hasActiveJointVentureShare(
        tx,
        current.id,
        current.workspaceId,
        actorWorkspaceId,
      );
      if (!hasActiveJv) {
        throw new IllegalDeliverableTransitionError(
          `Workspace ${actorWorkspaceId} does not hold an ACTIVE Joint Venture treaty share for deliverable ${current.code}`,
        );
      }
    } else if (callerWorkspaceId.length > 0 && callerWorkspaceId !== current.workspaceId) {
      throw new IllegalDeliverableTransitionError(
        `Partner workspace ${callerWorkspaceId} cannot spoof owner workspace ${current.workspaceId} custody on ${current.code}`,
      );
    }

    const lockRes = await tx.query<{
      stage: DeliverableStage;
      stage_entered_at_ms: string | number;
    }>(
      `SELECT stage, stage_entered_at_ms FROM deliverables WHERE id = $1::uuid FOR UPDATE`,
      [current.id],
    );
    const lockedRow = lockRes.rows[0];
    if (!lockedRow) {
      throw new IllegalDeliverableTransitionError(
        `Deliverable ${current.code} is not mutable by current workspace context`,
      );
    }

    const currentStage = lockedRow.stage;
    const stageEnteredAtMs = Number(lockedRow.stage_entered_at_ms);
    const currentIndex = DELIVERABLE_STAGES.indexOf(currentStage);

    if (currentIndex < 0 || nextIndex !== currentIndex + 1) {
      throw new IllegalDeliverableTransitionError(
        `Illegal stage transition for ${current.code}: ${currentStage} -> ${input.toStage}`,
      );
    }

    let normalizedGrantId: string | undefined;
    if (input.approvalGrantId !== undefined) {
      const trimmedGrant = input.approvalGrantId.trim();
      if (trimmedGrant.length === 0) {
        throw new IllegalDeliverableTransitionError(
          `approvalGrantId cannot be empty or whitespace when advancing ${current.code}`,
        );
      }
      normalizedGrantId = trimmedGrant;
    }

    if (currentStage === 'POLICY_OR_HUMAN_REVIEW' && !normalizedGrantId) {
      throw new IllegalDeliverableTransitionError(
        `Advancing ${current.code} out of POLICY_OR_HUMAN_REVIEW requires a non-empty approvalGrantId`,
      );
    }

    if (input.nowMs < stageEnteredAtMs) {
      throw new IllegalDeliverableTransitionError(
        `Timestamp regression on ${current.code}: nowMs (${input.nowMs}) < stageEnteredAtMs (${stageEnteredAtMs})`,
      );
    }

    const elapsedMs = input.nowMs - stageEnteredAtMs;
    if (input.activeCycleMs > elapsedMs) {
      throw new IllegalDeliverableTransitionError(
        `Impossible activeCycleMs (${input.activeCycleMs}) exceeds elapsed stage duration (${elapsedMs}) on ${current.code}`,
      );
    }

    const queueWaitMs = Math.max(0, elapsedMs - input.activeCycleMs);

    const deliverable = await DeliverablesRepo.updateDeliverableStage(tx, {
      id: current.id,
      toStage: input.toStage,
      stageEnteredAtMs: input.nowMs,
    });

    const event = await DeliverablesRepo.insertCustodyEvent(tx, {
      deliverableId: current.id,
      workspaceId: actorWorkspaceId,
      occupantId: actorOccupantId,
      fromStage: currentStage,
      toStage: input.toStage,
      activeCycleMs: input.activeCycleMs,
      queueWaitMs,
      utilityUnits: input.utilityUnits,
      ...(normalizedGrantId !== undefined ? { approvalGrantId: normalizedGrantId } : {}),
      ...(input.qaReceiptJson !== undefined ? { qaReceiptJson: input.qaReceiptJson } : {}),
      createdAtMs: input.nowMs,
    });

    return { deliverable, event };
  }

  async detectBottlenecks(
    tx: DbClient,
    input: DetectBottlenecksInput,
  ): Promise<DeliverableBottleneckAlert[]> {
    assertNonNegativeSafeInteger(input.nowMs, 'nowMs');
    assertNonNegativeSafeInteger(input.waitThresholdMs, 'waitThresholdMs');

    return DeliverablesRepo.listQueuedOverThreshold(tx, {
      nowMs: input.nowMs,
      waitThresholdMs: input.waitThresholdMs,
    });
  }

  private async hasActiveJointVentureShare(
    tx: DbClient,
    deliverableId: string,
    ownerWorkspaceId: string,
    actorWorkspaceId: string,
  ): Promise<boolean> {
    const res = await tx.query<{ ok: number }>(
      `
        SELECT 1 AS ok
        FROM treaty_shared_deliverables tsd
        JOIN collaboration_treaties ct ON ct.id = tsd.treaty_id
        WHERE tsd.deliverable_id = $1::uuid
          AND tsd.shared_by_workspace_id = $2::uuid
          AND ct.status = 'ACTIVE'
          AND (
            ct.host_workspace_id = $2::uuid
            OR ct.partner_workspace_id = $2::uuid
          )
          AND (
            ct.host_workspace_id::text = $3
            OR ct.partner_workspace_id::text = $3
          )
        LIMIT 1
      `,
      [deliverableId, ownerWorkspaceId, actorWorkspaceId],
    );

    return res.rows.length > 0;
  }
}

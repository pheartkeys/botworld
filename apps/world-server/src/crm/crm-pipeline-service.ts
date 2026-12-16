import {
  CheckoutRepo,
  CrmRepo,
  DeliverablesRepo,
  FlowsRepo,
  withTenantContext,
  type DbClient,
  type DbPool,
} from '@botworld/db';
import {
  CRM_PIPELINE_STAGES,
  CrmPipelineStageSchema,
  type CrmContact,
  type CrmOpportunity,
  type CrmPipelineStage,
  type DeliverableRecord,
  type FlowRunRecord,
} from '@botworld/shared';
import type { DeliverableLifecycleService } from '../deliverables/lifecycle-service.js';
import type { FlowBlueprintService } from '../flows/flow-blueprint-service.js';
import type { InboundCrmLeadPayload } from '../social/inbox-service.js';

const DELIVERABLE_CODE_RE = /^DLV-[A-Za-z0-9_-]+$/;
const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class CrmConcurrencyConflictError extends Error {
  override readonly name = 'CrmConcurrencyConflictError';
  readonly statusCode = 409 as const;
  readonly code = 'CRM_CONCURRENCY_CONFLICT' as const;
  readonly opportunityId: string;
  readonly expectedVersion: number;

  constructor(opportunityId: string, expectedVersion: number, message?: string) {
    super(
      message ??
        `CRM concurrency conflict on opportunity ${opportunityId}: stale expectedVersion=${expectedVersion}`,
    );
    this.opportunityId = opportunityId;
    this.expectedVersion = expectedVersion;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class CrmNotFoundError extends Error {
  override readonly name = 'CrmNotFoundError';
  readonly statusCode = 404 as const;
  readonly code: string;

  constructor(message: string, code: string = 'CRM_RESOURCE_NOT_FOUND') {
    super(message);
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class CrmOrderNotPaidError extends Error {
  override readonly name = 'CrmOrderNotPaidError';
  readonly statusCode = 409 as const;
  readonly code = 'ORDER_NOT_PAID' as const;

  constructor(orderId: string, status: string) {
    super(
      `CheckoutOrder ${orderId} cannot enter fulfillment handoff because status is "${status}" (expected "PAID")`,
    );
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class CrmValidationError extends Error {
  override readonly name = 'CrmValidationError';
  readonly statusCode = 400 as const;
  readonly code = 'INVALID_CRM_INPUT' as const;

  constructor(message: string) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface CrmPipelineServiceDeps {
  deliverables: DeliverableLifecycleService;
  flowService: FlowBlueprintService;
  dbPool?: DbPool;
}

export interface UpsertContactAndOpportunityInput {
  workspaceId: string;
  email: string;
  displayName: string;
  title?: string;
  blueprintId?: string;
  variantId?: string;
  sourceOrderId?: string;
  linkedDeliverableCode?: string;
  valueCents: number;
  initialStage?: CrmPipelineStage;
  nowMs?: number;
}

export interface MoveOpportunityStageInput {
  opportunityId: string;
  toStage: CrmPipelineStage;
  expectedVersion: number;
  linkedDeliverableCode?: string;
  nowMs?: number;
}

export interface CompleteCheckoutToFulfillmentHandoffInput {
  workspaceId: string;
  orderId: string;
  actorOccupantId: string;
  nowMs?: number;
}

export interface CheckoutToFulfillmentHandoffResult {
  opportunity: CrmOpportunity;
  deliverable: DeliverableRecord;
  flowRun: FlowRunRecord;
  alreadyHandedOff: boolean;
}

export interface UpsertLeadFromInboundResult {
  opportunityId: string;
  contactId: string;
  opportunity: CrmOpportunity;
  contact: CrmContact;
}

function isDbClient(candidate: unknown): candidate is DbClient {
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    'query' in candidate &&
    typeof (candidate as { query: unknown }).query === 'function'
  );
}

function deriveOrderDeliverableCode(orderId: string): string {
  return `DLV-ORD-${orderId.slice(0, 8).toUpperCase()}`;
}

function deriveInboundEmail(payload: InboundCrmLeadPayload): string {
  const cleanHandle = payload.authorHandle.trim();
  if (SIMPLE_EMAIL_RE.test(cleanHandle)) {
    return cleanHandle.toLowerCase();
  }
  const normalizedLocal =
    cleanHandle
      .replace(/^@+/, '')
      .toLowerCase()
      .replace(/[^a-z0-9._+-]/g, '_') || 'lead';
  return `${normalizedLocal}@${payload.sourcePlatform}.inbound.botworld.local`;
}

/**
 * Closed-loop 6-stage Kanban CRM pipeline (`CrmPipelineService`) with:
 * - Optimistic version locking (`CrmConcurrencyConflictError` on stale drags)
 * - Idempotent paid-checkout-to-fulfillment handoff (`CrmOpportunity` at `FULFILLMENT_ACTIVE`,
 *   converted `FlowRunRecord`, and `DLV-ORD-*` capsule)
 * - Inbound social/email lead capture seam (`upsertLeadFromInbound`) for Plan 5 `UnifiedInboxService`
 */
export class CrmPipelineService {
  private readonly deliverables: DeliverableLifecycleService;
  private readonly flowService: FlowBlueprintService;
  private readonly dbPool?: DbPool;

  constructor(deps: CrmPipelineServiceDeps) {
    this.deliverables = deps.deliverables;
    this.flowService = deps.flowService;
    this.dbPool = deps.dbPool;
    this.upsertLeadFromInbound = this.upsertLeadFromInbound.bind(this);
  }

  async upsertContactAndOpportunity(
    tx: DbClient,
    input: UpsertContactAndOpportunityInput,
  ): Promise<{ contact: CrmContact; opportunity: CrmOpportunity }> {
    const workspaceId = input.workspaceId.trim();
    const email = input.email.trim().toLowerCase();
    const displayName = input.displayName.trim();
    if (!workspaceId || !email || !displayName) {
      throw new CrmValidationError(
        'upsertContactAndOpportunity requires non-empty workspaceId, email, and displayName',
      );
    }
    if (!Number.isInteger(input.valueCents) || input.valueCents < 0) {
      throw new CrmValidationError(
        `valueCents must be a non-negative integer (received ${String(input.valueCents)})`,
      );
    }

    const stage = input.initialStage ?? 'NEW_LEAD';
    const parsedStage = CrmPipelineStageSchema.safeParse(stage);
    if (!parsedStage.success) {
      throw new CrmValidationError(`Invalid CRM stage "${String(stage)}"`);
    }

    if (
      input.linkedDeliverableCode !== undefined &&
      !DELIVERABLE_CODE_RE.test(input.linkedDeliverableCode)
    ) {
      throw new CrmValidationError(
        `Invalid linkedDeliverableCode "${input.linkedDeliverableCode}"`,
      );
    }

    const nowMs = input.nowMs ?? Date.now();
    const contact = await CrmRepo.upsertContact(tx, {
      workspaceId,
      email,
      displayName,
      nowMs,
    });

    const opportunity = await CrmRepo.insertOpportunity(tx, {
      workspaceId,
      contactId: contact.id,
      title: input.title?.trim() || `${displayName} Opportunity`,
      stage: parsedStage.data,
      valueCents: input.valueCents,
      ...(input.blueprintId ? { blueprintId: input.blueprintId } : {}),
      ...(input.variantId ? { variantId: input.variantId } : {}),
      ...(input.sourceOrderId ? { sourceOrderId: input.sourceOrderId } : {}),
      ...(input.linkedDeliverableCode
        ? { linkedDeliverableCode: input.linkedDeliverableCode }
        : {}),
      nowMs,
    });

    return { contact, opportunity };
  }

  async moveOpportunityStage(
    tx: DbClient,
    input: MoveOpportunityStageInput,
  ): Promise<CrmOpportunity> {
    const parsedStage = CrmPipelineStageSchema.safeParse(input.toStage);
    if (!parsedStage.success) {
      throw new CrmValidationError(`Invalid target CRM stage "${String(input.toStage)}"`);
    }
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
      throw new CrmValidationError(
        `expectedVersion must be a positive integer (received ${String(input.expectedVersion)})`,
      );
    }
    if (
      input.linkedDeliverableCode !== undefined &&
      !DELIVERABLE_CODE_RE.test(input.linkedDeliverableCode)
    ) {
      throw new CrmValidationError(
        `Invalid linkedDeliverableCode "${input.linkedDeliverableCode}"`,
      );
    }

    const updated = await CrmRepo.updateOpportunityStageVersioned(tx, {
      opportunityId: input.opportunityId,
      toStage: parsedStage.data,
      expectedVersion: input.expectedVersion,
      ...(input.linkedDeliverableCode !== undefined
        ? { linkedDeliverableCode: input.linkedDeliverableCode }
        : {}),
      nowMs: input.nowMs ?? Date.now(),
    });

    if (!updated) {
      const existing = await CrmRepo.getOpportunityById(tx, input.opportunityId);
      if (!existing) {
        throw new CrmNotFoundError(
          `CRM opportunity ${input.opportunityId} not found`,
          'CRM_OPPORTUNITY_NOT_FOUND',
        );
      }
      throw new CrmConcurrencyConflictError(
        input.opportunityId,
        input.expectedVersion,
      );
    }

    return updated;
  }

  async listKanbanBoard(
    tx: DbClient,
    workspaceId?: string,
  ): Promise<Record<CrmPipelineStage, CrmOpportunity[]>> {
    const board: Record<CrmPipelineStage, CrmOpportunity[]> = {
      NEW_LEAD: [],
      QUALIFIED: [],
      CHECKOUT_STARTED: [],
      WON: [],
      FULFILLMENT_ACTIVE: [],
      RETENTION_OR_LOST: [],
    };

    const opportunities = await CrmRepo.listOpportunitiesByWorkspace(tx, workspaceId);
    for (const opp of opportunities) {
      if (CRM_PIPELINE_STAGES.includes(opp.stage)) {
        board[opp.stage].push(opp);
      }
    }

    return board;
  }

  async completeCheckoutToFulfillmentHandoff(
    tx: DbClient,
    input: CompleteCheckoutToFulfillmentHandoffInput,
  ): Promise<CheckoutToFulfillmentHandoffResult> {
    const workspaceId = input.workspaceId.trim();
    const actorOccupantId = input.actorOccupantId.trim();
    const nowMs = input.nowMs ?? Date.now();

    if (!workspaceId || !actorOccupantId) {
      throw new CrmValidationError(
        'completeCheckoutToFulfillmentHandoff requires non-empty workspaceId and actorOccupantId',
      );
    }

    const order = await CheckoutRepo.getCheckoutOrderById(tx, input.orderId);
    if (!order || order.workspaceId !== workspaceId) {
      throw new CrmNotFoundError(
        `CheckoutOrder ${input.orderId} not found in workspace`,
        'CHECKOUT_ORDER_NOT_FOUND',
      );
    }

    // Lock the source order row first, then read its authoritative status post-lock
    const lockedOrderRes = await tx.query<{ id: string; status: string }>(
      `SELECT id, status FROM checkout_orders WHERE id = $1::uuid FOR UPDATE`,
      [order.id],
    );
    const lockedOrder = lockedOrderRes.rows[0];
    if (!lockedOrder) {
      throw new CrmNotFoundError(
        `CheckoutOrder ${input.orderId} not found in workspace`,
        'CHECKOUT_ORDER_NOT_FOUND',
      );
    }

    if (lockedOrder.status !== 'PAID') {
      throw new CrmOrderNotPaidError(order.id, lockedOrder.status);
    }

    const orderSubjectKey = `order:${order.id}`;
    const existingOpp = await CrmRepo.getOpportunityByOrderId(tx, order.id);
    if (existingOpp) {
      const dlvCode =
        existingOpp.linkedDeliverableCode ?? deriveOrderDeliverableCode(order.id);
      const existingDlv = await DeliverablesRepo.getDeliverableByCode(tx, dlvCode);
      const deliverable =
        existingDlv ??
        (await this.deliverables.spawnDeliverable(tx, {
          code: dlvCode,
          title: `Order ${order.id.slice(0, 8).toUpperCase()} Fulfillment`,
          actorOccupantId,
          nowMs,
        }));

      const runs = await FlowsRepo.listFlowRunsByBlueprint(tx, order.blueprintId);
      const existingRun = runs.find(
        (r) =>
          r.subjectKey === orderSubjectKey || r.deliverableCode === deliverable.code,
      );
      const flowRun =
        existingRun ??
        (await this.flowService.executeFlowRun(tx, {
          workspaceId,
          blueprintId: order.blueprintId,
          variantId: order.variantId,
          subjectKey: orderSubjectKey,
          actorOccupantId,
          converted: true,
          revenueCents: order.totalCents,
          linkedDeliverableCode: deliverable.code,
          nowMs,
        }));

      if (!existingOpp.linkedDeliverableCode) {
        const advancedOpp = await CrmRepo.updateOpportunityStageVersioned(tx, {
          opportunityId: existingOpp.id,
          toStage: 'FULFILLMENT_ACTIVE',
          expectedVersion: existingOpp.version,
          linkedDeliverableCode: deliverable.code,
          nowMs,
        });
        if (!advancedOpp) {
          throw new CrmConcurrencyConflictError(
            existingOpp.id,
            existingOpp.version,
          );
        }
        return {
          opportunity: advancedOpp,
          deliverable,
          flowRun,
          alreadyHandedOff: false,
        };
      }

      return {
        opportunity: existingOpp,
        deliverable,
        flowRun,
        alreadyHandedOff: true,
      };
    }

    const dlvCode = deriveOrderDeliverableCode(order.id);
    const existingDlv = await DeliverablesRepo.getDeliverableByCode(tx, dlvCode);
    const deliverable =
      existingDlv ??
      (await this.deliverables.spawnDeliverable(tx, {
        code: dlvCode,
        title: `Order ${order.id.slice(0, 8).toUpperCase()} Fulfillment`,
        actorOccupantId,
        nowMs,
      }));

    const flowRun = await this.flowService.executeFlowRun(tx, {
      workspaceId,
      blueprintId: order.blueprintId,
      variantId: order.variantId,
      subjectKey: orderSubjectKey,
      actorOccupantId,
      converted: true,
      revenueCents: order.totalCents,
      linkedDeliverableCode: deliverable.code,
      nowMs,
    });

    const offer = await CheckoutRepo.getOfferById(tx, order.offerId);
    const displayName = order.customerEmail.split('@')[0] || order.customerEmail;
    const contact = await CrmRepo.upsertContact(tx, {
      workspaceId,
      email: order.customerEmail,
      displayName,
      nowMs,
    });

    const opportunity = await CrmRepo.insertOpportunity(tx, {
      workspaceId,
      contactId: contact.id,
      title: offer
        ? `${offer.title} — ${order.customerEmail}`
        : `Order ${order.id.slice(0, 8).toUpperCase()} — ${order.customerEmail}`,
      stage: 'FULFILLMENT_ACTIVE',
      valueCents: order.totalCents,
      blueprintId: order.blueprintId,
      variantId: order.variantId,
      sourceOrderId: order.id,
      linkedDeliverableCode: deliverable.code,
      nowMs,
    });

    return {
      opportunity,
      deliverable,
      flowRun,
      alreadyHandedOff: false,
    };
  }

  /**
   * Plan 5 `UnifiedInboxService` seam: captures inbound social DM or email reply
   * into a tenant-isolated `NEW_LEAD` CRM opportunity. Preserves 2 formal parameters
   * (`fn.length === 2`) so `UnifiedInboxService` passes `tx` when present or invokes
   * with `(payload)` using `this.dbPool`.
   */
  upsertLeadFromInbound(
    tx: DbClient,
    payload: InboundCrmLeadPayload,
  ): Promise<UpsertLeadFromInboundResult>;
  upsertLeadFromInbound(
    payload: InboundCrmLeadPayload,
  ): Promise<UpsertLeadFromInboundResult>;
  async upsertLeadFromInbound(
    txOrPayload: DbClient | InboundCrmLeadPayload,
    maybePayload?: InboundCrmLeadPayload,
  ): Promise<UpsertLeadFromInboundResult> {
    if (isDbClient(txOrPayload) && maybePayload !== undefined) {
      return this.upsertLeadFromInboundWithClient(txOrPayload, maybePayload);
    }
    const payload = txOrPayload as InboundCrmLeadPayload;
    if (!this.dbPool) {
      throw new CrmValidationError(
        'upsertLeadFromInbound requires a DbClient transaction or configured dbPool',
      );
    }
    return withTenantContext(
      this.dbPool,
      { workspaceId: payload.workspaceId },
      (tx) => this.upsertLeadFromInboundWithClient(tx, payload),
    );
  }

  private async upsertLeadFromInboundWithClient(
    tx: DbClient,
    payload: InboundCrmLeadPayload,
  ): Promise<UpsertLeadFromInboundResult> {
    const workspaceId = payload.workspaceId.trim();
    const email = deriveInboundEmail(payload);
    const displayName = payload.authorHandle.trim() || email;
    const nowMs = payload.createdAtMs ?? Date.now();

    const contact = await CrmRepo.upsertContact(tx, {
      workspaceId,
      email,
      displayName,
      nowMs,
    });

    const threadTag = `[${payload.sourcePlatform}:${payload.threadExternalId}]`;
    const existingList = await CrmRepo.listOpportunitiesByWorkspace(tx, workspaceId);
    const existing = existingList.find(
      (opp) => opp.contactId === contact.id && opp.title.includes(threadTag),
    );
    if (existing) {
      return {
        opportunityId: existing.id,
        contactId: contact.id,
        opportunity: existing,
        contact,
      };
    }

    const baseTitle = payload.subject?.trim()
      ? `${payload.subject.trim()} — ${displayName}`
      : `Inbound ${payload.sourcePlatform} lead ${displayName}`;

    const opportunity = await CrmRepo.insertOpportunity(tx, {
      workspaceId,
      contactId: contact.id,
      title: `${baseTitle} ${threadTag}`,
      stage: 'NEW_LEAD',
      valueCents: 0,
      nowMs,
    });

    return {
      opportunityId: opportunity.id,
      contactId: contact.id,
      opportunity,
      contact,
    };
  }
}

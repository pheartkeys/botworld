import type {
  CrmContact,
  CrmOpportunity,
  CrmPipelineStage,
} from '@botworld/shared';
import type { DbClient } from '../client.js';

export interface UpsertCrmContactInput {
  workspaceId?: string;
  email: string;
  displayName: string;
  createdAtMs?: number;
  nowMs?: number;
}

export interface InsertCrmOpportunityInput {
  workspaceId?: string;
  contactId: string;
  title: string;
  stage: CrmPipelineStage;
  valueCents: number;
  blueprintId?: string;
  variantId?: string;
  sourceOrderId?: string;
  linkedDeliverableCode?: string;
  createdAtMs?: number;
  updatedAtMs?: number;
  nowMs?: number;
}

export interface UpdateOpportunityStageVersionedInput {
  opportunityId: string;
  toStage: CrmPipelineStage;
  expectedVersion: number;
  linkedDeliverableCode?: string;
  updatedAtMs?: number;
  nowMs?: number;
}

interface CrmContactRow {
  id: string;
  workspace_id: string;
  email: string;
  display_name: string;
  created_at_ms: number | string;
  updated_at_ms: number | string;
}

interface CrmOpportunityRow {
  id: string;
  workspace_id: string;
  contact_id: string;
  title: string;
  stage: CrmPipelineStage;
  value_cents: number | string;
  blueprint_id: string | null;
  variant_id: string | null;
  source_order_id: string | null;
  linked_deliverable_code: string | null;
  version: number | string;
  created_at_ms: number | string;
  updated_at_ms: number | string;
}

function mapContactRow(row: CrmContactRow): CrmContact {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    email: row.email,
    displayName: row.display_name,
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapOpportunityRow(row: CrmOpportunityRow): CrmOpportunity {
  const opp: CrmOpportunity = {
    id: row.id,
    workspaceId: row.workspace_id,
    contactId: row.contact_id,
    title: row.title,
    stage: row.stage,
    valueCents: Number(row.value_cents),
    version: Number(row.version),
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
  if (row.blueprint_id !== null && row.blueprint_id !== undefined) {
    opp.blueprintId = row.blueprint_id;
  }
  if (row.variant_id !== null && row.variant_id !== undefined) {
    opp.variantId = row.variant_id;
  }
  if (row.source_order_id !== null && row.source_order_id !== undefined) {
    opp.sourceOrderId = row.source_order_id;
  }
  if (row.linked_deliverable_code !== null && row.linked_deliverable_code !== undefined) {
    opp.linkedDeliverableCode = row.linked_deliverable_code;
  }
  return opp;
}

export const CrmRepo = {
  async upsertContact(tx: DbClient, input: UpsertCrmContactInput): Promise<CrmContact> {
    const nowMs = input.createdAtMs ?? input.nowMs ?? Date.now();
    const res = await tx.query<CrmContactRow>(
      `
        INSERT INTO crm_contacts (
          workspace_id,
          email,
          display_name,
          created_at_ms,
          updated_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2,
          $3,
          $4,
          $4
        )
        ON CONFLICT (workspace_id, email)
        DO UPDATE SET
          display_name = EXCLUDED.display_name,
          updated_at_ms = EXCLUDED.updated_at_ms
        RETURNING
          id,
          workspace_id,
          email,
          display_name,
          created_at_ms,
          updated_at_ms
      `,
      [input.workspaceId ?? null, input.email.trim().toLowerCase(), input.displayName, nowMs],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to upsert CRM contact ${input.email}`);
    }
    return mapContactRow(row);
  },

  async insertOpportunity(
    tx: DbClient,
    input: InsertCrmOpportunityInput,
  ): Promise<CrmOpportunity> {
    const createdAtMs = input.createdAtMs ?? input.nowMs ?? Date.now();
    const updatedAtMs = input.updatedAtMs ?? createdAtMs;

    const res = await tx.query<CrmOpportunityRow>(
      `
        INSERT INTO crm_opportunities (
          workspace_id,
          contact_id,
          title,
          stage,
          value_cents,
          blueprint_id,
          variant_id,
          source_order_id,
          linked_deliverable_code,
          version,
          created_at_ms,
          updated_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2::uuid,
          $3,
          $4,
          $5,
          $6::uuid,
          $7::uuid,
          $8::uuid,
          $9,
          1,
          $10,
          $11
        )
        RETURNING
          id,
          workspace_id,
          contact_id,
          title,
          stage,
          value_cents,
          blueprint_id,
          variant_id,
          source_order_id,
          linked_deliverable_code,
          version,
          created_at_ms,
          updated_at_ms
      `,
      [
        input.workspaceId ?? null,
        input.contactId,
        input.title,
        input.stage,
        input.valueCents,
        input.blueprintId ?? null,
        input.variantId ?? null,
        input.sourceOrderId ?? null,
        input.linkedDeliverableCode ?? null,
        createdAtMs,
        updatedAtMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to insert CRM opportunity ${input.title}`);
    }
    return mapOpportunityRow(row);
  },

  async getOpportunityByOrderId(
    tx: DbClient,
    orderId: string,
  ): Promise<CrmOpportunity | null> {
    const res = await tx.query<CrmOpportunityRow>(
      `
        SELECT
          id,
          workspace_id,
          contact_id,
          title,
          stage,
          value_cents,
          blueprint_id,
          variant_id,
          source_order_id,
          linked_deliverable_code,
          version,
          created_at_ms,
          updated_at_ms
        FROM crm_opportunities
        WHERE source_order_id = $1::uuid
        LIMIT 1
      `,
      [orderId],
    );
    const row = res.rows[0];
    return row ? mapOpportunityRow(row) : null;
  },

  async getOpportunityById(
    tx: DbClient,
    opportunityId: string,
  ): Promise<CrmOpportunity | null> {
    const res = await tx.query<CrmOpportunityRow>(
      `
        SELECT
          id,
          workspace_id,
          contact_id,
          title,
          stage,
          value_cents,
          blueprint_id,
          variant_id,
          source_order_id,
          linked_deliverable_code,
          version,
          created_at_ms,
          updated_at_ms
        FROM crm_opportunities
        WHERE id = $1::uuid
        LIMIT 1
      `,
      [opportunityId],
    );
    const row = res.rows[0];
    return row ? mapOpportunityRow(row) : null;
  },

  /**
   * Atomically transitions `stage` and increments `version = version + 1` only when
   * `version = expectedVersion`, returning `null` on concurrency conflict.
   */
  async updateOpportunityStageVersioned(
    tx: DbClient,
    input: UpdateOpportunityStageVersionedInput,
  ): Promise<CrmOpportunity | null> {
    const updatedAtMs = input.updatedAtMs ?? input.nowMs ?? Date.now();
    const res = await tx.query<CrmOpportunityRow>(
      `
        UPDATE crm_opportunities
        SET
          stage = $2,
          linked_deliverable_code = COALESCE($4, linked_deliverable_code),
          version = version + 1,
          updated_at_ms = $5
        WHERE id = $1::uuid
          AND version = $3
        RETURNING
          id,
          workspace_id,
          contact_id,
          title,
          stage,
          value_cents,
          blueprint_id,
          variant_id,
          source_order_id,
          linked_deliverable_code,
          version,
          created_at_ms,
          updated_at_ms
      `,
      [
        input.opportunityId,
        input.toStage,
        input.expectedVersion,
        input.linkedDeliverableCode ?? null,
        updatedAtMs,
      ],
    );
    const row = res.rows[0];
    return row ? mapOpportunityRow(row) : null;
  },

  async listOpportunitiesByWorkspace(
    tx: DbClient,
    workspaceId?: string,
  ): Promise<CrmOpportunity[]> {
    const res = await tx.query<CrmOpportunityRow>(
      `
        SELECT
          id,
          workspace_id,
          contact_id,
          title,
          stage,
          value_cents,
          blueprint_id,
          variant_id,
          source_order_id,
          linked_deliverable_code,
          version,
          created_at_ms,
          updated_at_ms
        FROM crm_opportunities
        WHERE ($1::uuid IS NULL OR workspace_id = $1::uuid)
        ORDER BY updated_at_ms DESC, id ASC
      `,
      [workspaceId ?? null],
    );
    return res.rows.map(mapOpportunityRow);
  },
};

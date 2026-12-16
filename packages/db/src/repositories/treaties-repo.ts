import type { DbClient } from '../client.js';

export type CollaborationTreatyStatus = 'PROPOSED' | 'ACTIVE' | 'REVOKED';

export interface CollaborationTreatyRecord {
  id: string;
  hostWorkspaceId: string;
  partnerWorkspaceId: string;
  embassyName: string;
  status: CollaborationTreatyStatus;
  createdAtMs: number;
}

export interface TreatySharedDeliverableRecord {
  treatyId: string;
  deliverableId: string;
  sharedByWorkspaceId: string;
  sharedAtMs: number;
}

export interface CreateJointVentureTreatyInput {
  hostWorkspaceId: string;
  partnerWorkspaceId: string;
  embassyName: string;
  status?: CollaborationTreatyStatus;
  createdAtMs?: number;
}

export interface ShareDeliverableWithTreatyInput {
  treatyId: string;
  deliverableId: string;
  sharedAtMs?: number;
}

interface TreatyRow {
  id: string;
  host_workspace_id: string;
  partner_workspace_id: string;
  embassy_name: string;
  status: CollaborationTreatyStatus;
  created_at_ms: string | number;
}

interface TreatyShareRow {
  treaty_id: string;
  deliverable_id: string;
  shared_by_workspace_id: string;
  shared_at_ms: string | number;
}

function mapTreatyRow(row: TreatyRow): CollaborationTreatyRecord {
  return {
    id: row.id,
    hostWorkspaceId: row.host_workspace_id,
    partnerWorkspaceId: row.partner_workspace_id,
    embassyName: row.embassy_name,
    status: row.status,
    createdAtMs: Number(row.created_at_ms),
  };
}

export const TreatiesRepo = {
  async createJointVentureTreaty(
    tx: DbClient,
    input: CreateJointVentureTreatyInput,
  ): Promise<CollaborationTreatyRecord> {
    const status = input.status ?? 'ACTIVE';
    const createdAtMs = input.createdAtMs ?? Date.now();

    const res = await tx.query<TreatyRow>(
      `
        INSERT INTO collaboration_treaties (
          host_workspace_id,
          partner_workspace_id,
          embassy_name,
          status,
          created_at_ms
        )
        VALUES ($1::uuid, $2::uuid, $3, $4, $5)
        RETURNING
          id,
          host_workspace_id,
          partner_workspace_id,
          embassy_name,
          status,
          created_at_ms
      `,
      [
        input.hostWorkspaceId,
        input.partnerWorkspaceId,
        input.embassyName,
        status,
        createdAtMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error('Failed to create joint venture treaty');
    }
    return mapTreatyRow(row);
  },

  async shareDeliverableWithTreaty(
    tx: DbClient,
    input: ShareDeliverableWithTreatyInput,
  ): Promise<TreatySharedDeliverableRecord> {
    const sharedAtMs = input.sharedAtMs ?? Date.now();

    const res = await tx.query<TreatyShareRow>(
      `
        INSERT INTO treaty_shared_deliverables (
          treaty_id,
          deliverable_id,
          shared_by_workspace_id,
          shared_at_ms
        )
        SELECT
          $1::uuid,
          d.id,
          d.workspace_id,
          $3
        FROM deliverables d
        WHERE d.id = $2::uuid
          AND d.workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
        ON CONFLICT (treaty_id, deliverable_id)
        DO UPDATE SET shared_at_ms = EXCLUDED.shared_at_ms
        RETURNING
          treaty_id,
          deliverable_id,
          shared_by_workspace_id,
          shared_at_ms
      `,
      [input.treatyId, input.deliverableId, sharedAtMs],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(
        `Deliverable ${input.deliverableId} not owned by current workspace or treaty ${input.treatyId} not accessible`,
      );
    }
    return {
      treatyId: row.treaty_id,
      deliverableId: row.deliverable_id,
      sharedByWorkspaceId: row.shared_by_workspace_id,
      sharedAtMs: Number(row.shared_at_ms),
    };
  },

  async acceptJointVentureTreaty(
    tx: DbClient,
    treatyId: string,
  ): Promise<CollaborationTreatyRecord> {
    const res = await tx.query<TreatyRow>(
      `
        UPDATE collaboration_treaties
        SET status = 'ACTIVE'
        WHERE id = $1::uuid
        RETURNING
          id,
          host_workspace_id,
          partner_workspace_id,
          embassy_name,
          status,
          created_at_ms
      `,
      [treatyId],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Treaty ${treatyId} not found or not eligible for acceptance`);
    }
    return mapTreatyRow(row);
  },

  async revokeTreaty(tx: DbClient, treatyId: string): Promise<CollaborationTreatyRecord> {
    const res = await tx.query<TreatyRow>(
      `
        UPDATE collaboration_treaties
        SET status = 'REVOKED'
        WHERE id = $1::uuid
        RETURNING
          id,
          host_workspace_id,
          partner_workspace_id,
          embassy_name,
          status,
          created_at_ms
      `,
      [treatyId],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Treaty ${treatyId} not found or not accessible by current workspace`);
    }
    return mapTreatyRow(row);
  },

  async listTreaties(tx: DbClient): Promise<CollaborationTreatyRecord[]> {
    const res = await tx.query<TreatyRow>(
      `
        SELECT
          id,
          host_workspace_id,
          partner_workspace_id,
          embassy_name,
          status,
          created_at_ms
        FROM collaboration_treaties
        ORDER BY created_at_ms DESC, id ASC
      `,
    );
    return res.rows.map(mapTreatyRow);
  },
};

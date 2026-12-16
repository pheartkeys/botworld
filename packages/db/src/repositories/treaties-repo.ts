import type { JointVentureEmbassy } from '@botworld/shared';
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

export interface AllocateEmbassyPlotInput {
  treatyId: string;
  chunkX: number;
  chunkZ: number;
  parcelCode: string;
  nowMs?: number;
}

interface EmbassyRow {
  id: string;
  treaty_id: string;
  host_workspace_id: string;
  partner_workspace_id: string;
  embassy_name: string;
  zone: 'JOINT_VENTURE_DISTRICT';
  chunk_x: number | string;
  chunk_z: number | string;
  parcel_code: string;
  treaty_status?: CollaborationTreatyStatus;
  created_at_ms: number | string;
}

function mapEmbassyRow(row: EmbassyRow): JointVentureEmbassy {
  const embassy: JointVentureEmbassy = {
    id: row.id,
    treatyId: row.treaty_id,
    hostWorkspaceId: row.host_workspace_id,
    partnerWorkspaceId: row.partner_workspace_id,
    embassyName: row.embassy_name,
    zone: row.zone,
    chunkX: Number(row.chunk_x),
    chunkZ: Number(row.chunk_z),
    parcelCode: row.parcel_code,
    createdAtMs: Number(row.created_at_ms),
  };
  if (row.treaty_status !== undefined) {
    embassy.status = row.treaty_status;
  }
  return embassy;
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

  async allocateEmbassyPlot(
    tx: DbClient,
    input: AllocateEmbassyPlotInput,
  ): Promise<JointVentureEmbassy> {
    const createdAtMs = input.nowMs ?? Date.now();
    const res = await tx.query<EmbassyRow>(
      `
        INSERT INTO joint_venture_embassies (
          treaty_id,
          host_workspace_id,
          partner_workspace_id,
          embassy_name,
          zone,
          chunk_x,
          chunk_z,
          parcel_code,
          created_at_ms
        )
        SELECT
          ct.id,
          ct.host_workspace_id,
          ct.partner_workspace_id,
          ct.embassy_name,
          'JOINT_VENTURE_DISTRICT',
          $2,
          $3,
          $4,
          $5
        FROM collaboration_treaties ct
        WHERE ct.id = $1::uuid
          AND ct.host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
          AND ct.status = 'ACTIVE'
        ON CONFLICT (treaty_id)
        DO UPDATE SET
          chunk_x = EXCLUDED.chunk_x,
          chunk_z = EXCLUDED.chunk_z,
          parcel_code = EXCLUDED.parcel_code
        RETURNING
          id,
          treaty_id,
          host_workspace_id,
          partner_workspace_id,
          embassy_name,
          zone,
          chunk_x,
          chunk_z,
          parcel_code,
          (SELECT status FROM collaboration_treaties WHERE id = $1::uuid) AS treaty_status,
          created_at_ms
      `,
      [input.treatyId, input.chunkX, input.chunkZ, input.parcelCode, createdAtMs],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(
        `Treaty ${input.treatyId} not found or current workspace cannot allocate JV embassy plot`,
      );
    }
    return mapEmbassyRow(row);
  },

  async getEmbassyByTreatyId(
    tx: DbClient,
    treatyId: string,
  ): Promise<JointVentureEmbassy | null> {
    const res = await tx.query<EmbassyRow>(
      `
        SELECT
          e.id,
          e.treaty_id,
          e.host_workspace_id,
          e.partner_workspace_id,
          e.embassy_name,
          e.zone,
          e.chunk_x,
          e.chunk_z,
          e.parcel_code,
          ct.status AS treaty_status,
          e.created_at_ms
        FROM joint_venture_embassies e
        JOIN collaboration_treaties ct ON ct.id = e.treaty_id
        WHERE e.treaty_id = $1::uuid
        LIMIT 1
      `,
      [treatyId],
    );
    const row = res.rows[0];
    return row ? mapEmbassyRow(row) : null;
  },

  async listEmbassies(tx: DbClient): Promise<JointVentureEmbassy[]> {
    const res = await tx.query<EmbassyRow>(
      `
        SELECT
          e.id,
          e.treaty_id,
          e.host_workspace_id,
          e.partner_workspace_id,
          e.embassy_name,
          e.zone,
          e.chunk_x,
          e.chunk_z,
          e.parcel_code,
          ct.status AS treaty_status,
          e.created_at_ms
        FROM joint_venture_embassies e
        JOIN collaboration_treaties ct ON ct.id = e.treaty_id
        ORDER BY e.created_at_ms DESC, e.id ASC
      `,
    );
    return res.rows.map(mapEmbassyRow);
  },
};

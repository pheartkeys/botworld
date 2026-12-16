import type {
  FlowBlueprint,
  FlowBlueprintStatus,
  FlowDomain,
  FlowEdge,
  FlowNode,
  FlowRunRecord,
  FlowVariant,
} from '@botworld/shared';
import type { DbClient } from '../client.js';

export type BoulevardShowroomStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';

export interface BoulevardShowroomRecord {
  id: string;
  workspaceId: string;
  blueprintId: string;
  commonsPublicationId?: string;
  slug: string;
  domain: FlowDomain;
  title: string;
  parcelCode: string;
  hireEscrowCredits: number;
  publicSnapshotJson: Record<string, unknown>;
  status: BoulevardShowroomStatus;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface InsertFlowBlueprintInput {
  workspaceId?: string;
  domain: FlowDomain;
  slug: string;
  title: string;
  semver: string;
  slaTargetMs?: number;
  nodes: FlowNode[];
  edges: FlowEdge[];
  status?: FlowBlueprintStatus;
  createdAtMs?: number;
  updatedAtMs?: number;
  nowMs?: number;
}

export interface InsertFlowVariantInput {
  workspaceId?: string;
  blueprintId: string;
  name: string;
  nodesOverride: FlowNode[];
  edgesOverride: FlowEdge[];
  trafficWeightBps: number;
  createdAtMs?: number;
  nowMs?: number;
}

export interface InsertFlowRunInput {
  workspaceId?: string;
  blueprintId: string;
  variantId: string;
  subjectKey: string;
  actorOccupantId: string;
  cycleTimeMs: number;
  queueWaitMs: number;
  reworkCount: number;
  slaMet: boolean;
  converted: boolean;
  revenueCents: number;
  deliverableCode?: string;
  createdAtMs?: number;
  nowMs?: number;
}

export interface UpsertBoulevardShowroomInput {
  workspaceId?: string;
  blueprintId: string;
  commonsPublicationId?: string;
  slug: string;
  domain: FlowDomain;
  title: string;
  parcelCode: string;
  hireEscrowCredits: number;
  publicSnapshotJson: Record<string, unknown>;
  status?: BoulevardShowroomStatus;
  nowMs?: number;
}

interface FlowBlueprintRow {
  id: string;
  workspace_id: string;
  domain: FlowDomain;
  slug: string;
  title: string;
  semver: string;
  sla_target_ms: number | string | null;
  nodes_json: FlowNode[];
  edges_json: FlowEdge[];
  status: FlowBlueprintStatus;
  created_at_ms: number | string;
  updated_at_ms: number | string;
}

interface FlowVariantRow {
  id: string;
  workspace_id: string;
  blueprint_id: string;
  name: string;
  nodes_override_json: FlowNode[];
  edges_override_json: FlowEdge[];
  traffic_weight_bps: number | string;
  created_at_ms: number | string;
}

interface FlowRunRow {
  id: string;
  workspace_id: string;
  blueprint_id: string;
  variant_id: string;
  subject_key: string;
  actor_occupant_id: string;
  cycle_time_ms: number | string;
  queue_wait_ms: number | string;
  rework_count: number | string;
  sla_met: boolean;
  converted: boolean;
  revenue_cents: number | string;
  deliverable_code: string | null;
  created_at_ms: number | string;
}

interface BoulevardShowroomRow {
  id: string;
  workspace_id: string;
  blueprint_id: string;
  commons_publication_id: string | null;
  slug: string;
  domain: FlowDomain;
  title: string;
  parcel_code: string;
  hire_escrow_credits: number | string;
  public_snapshot_json: Record<string, unknown> | null;
  status: BoulevardShowroomStatus;
  created_at_ms: number | string;
  updated_at_ms: number | string;
}

function mapBlueprintRow(row: FlowBlueprintRow): FlowBlueprint {
  const bp: FlowBlueprint = {
    id: row.id,
    workspaceId: row.workspace_id,
    domain: row.domain,
    slug: row.slug,
    title: row.title,
    semver: row.semver,
    nodes: Array.isArray(row.nodes_json) ? row.nodes_json : [],
    edges: Array.isArray(row.edges_json) ? row.edges_json : [],
    status: row.status,
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
  if (row.sla_target_ms !== null && row.sla_target_ms !== undefined) {
    bp.slaTargetMs = Number(row.sla_target_ms);
  }
  return bp;
}

function mapVariantRow(row: FlowVariantRow): FlowVariant {
  return {
    id: row.id,
    blueprintId: row.blueprint_id,
    name: row.name,
    nodesOverride: Array.isArray(row.nodes_override_json) ? row.nodes_override_json : [],
    edgesOverride: Array.isArray(row.edges_override_json) ? row.edges_override_json : [],
    trafficWeightBps: Number(row.traffic_weight_bps),
    createdAtMs: Number(row.created_at_ms),
  };
}

function mapFlowRunRow(row: FlowRunRow): FlowRunRecord {
  const rec: FlowRunRecord = {
    id: row.id,
    workspaceId: row.workspace_id,
    blueprintId: row.blueprint_id,
    variantId: row.variant_id,
    subjectKey: row.subject_key,
    actorOccupantId: row.actor_occupant_id,
    cycleTimeMs: Number(row.cycle_time_ms),
    queueWaitMs: Number(row.queue_wait_ms),
    reworkCount: Number(row.rework_count),
    slaMet: Boolean(row.sla_met),
    converted: Boolean(row.converted),
    revenueCents: Number(row.revenue_cents),
    createdAtMs: Number(row.created_at_ms),
  };
  if (row.deliverable_code !== null && row.deliverable_code !== undefined) {
    rec.deliverableCode = row.deliverable_code;
  }
  return rec;
}

function mapShowroomRow(row: BoulevardShowroomRow): BoulevardShowroomRecord {
  const showroom: BoulevardShowroomRecord = {
    id: row.id,
    workspaceId: row.workspace_id,
    blueprintId: row.blueprint_id,
    slug: row.slug,
    domain: row.domain,
    title: row.title,
    parcelCode: row.parcel_code,
    hireEscrowCredits: Number(row.hire_escrow_credits),
    publicSnapshotJson: row.public_snapshot_json ?? {},
    status: row.status,
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
  if (row.commons_publication_id !== null && row.commons_publication_id !== undefined) {
    showroom.commonsPublicationId = row.commons_publication_id;
  }
  return showroom;
}

export const FlowsRepo = {
  async insertBlueprint(
    tx: DbClient,
    input: InsertFlowBlueprintInput,
  ): Promise<FlowBlueprint> {
    const createdAtMs = input.createdAtMs ?? input.nowMs ?? Date.now();
    const updatedAtMs = input.updatedAtMs ?? createdAtMs;
    const status = input.status ?? 'DRAFT';

    const res = await tx.query<FlowBlueprintRow>(
      `
        INSERT INTO flow_blueprints (
          workspace_id,
          domain,
          slug,
          title,
          semver,
          sla_target_ms,
          nodes_json,
          edges_json,
          status,
          created_at_ms,
          updated_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2,
          $3,
          $4,
          $5,
          $6,
          $7::jsonb,
          $8::jsonb,
          $9,
          $10,
          $11
        )
        RETURNING
          id,
          workspace_id,
          domain,
          slug,
          title,
          semver,
          sla_target_ms,
          nodes_json,
          edges_json,
          status,
          created_at_ms,
          updated_at_ms
      `,
      [
        input.workspaceId ?? null,
        input.domain,
        input.slug,
        input.title,
        input.semver,
        input.slaTargetMs ?? null,
        JSON.stringify(input.nodes),
        JSON.stringify(input.edges),
        status,
        createdAtMs,
        updatedAtMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to insert flow blueprint ${input.slug}`);
    }
    return mapBlueprintRow(row);
  },

  async getBlueprintById(tx: DbClient, id: string): Promise<FlowBlueprint | null> {
    const res = await tx.query<FlowBlueprintRow>(
      `
        SELECT
          id,
          workspace_id,
          domain,
          slug,
          title,
          semver,
          sla_target_ms,
          nodes_json,
          edges_json,
          status,
          created_at_ms,
          updated_at_ms
        FROM flow_blueprints
        WHERE id = $1::uuid
        LIMIT 1
      `,
      [id],
    );
    const row = res.rows[0];
    return row ? mapBlueprintRow(row) : null;
  },

  async updateBlueprintStatus(
    tx: DbClient,
    input: { id: string; status: FlowBlueprintStatus; nowMs?: number },
  ): Promise<FlowBlueprint> {
    const updatedAtMs = input.nowMs ?? Date.now();
    const res = await tx.query<FlowBlueprintRow>(
      `
        UPDATE flow_blueprints
        SET
          status = $2,
          updated_at_ms = $3
        WHERE id = $1::uuid
        RETURNING
          id,
          workspace_id,
          domain,
          slug,
          title,
          semver,
          sla_target_ms,
          nodes_json,
          edges_json,
          status,
          created_at_ms,
          updated_at_ms
      `,
      [input.id, input.status, updatedAtMs],
    );
    const row = res.rows[0];
    if (!row) {
      throw new Error(`FlowBlueprint ${input.id} not found or inaccessible`);
    }
    return mapBlueprintRow(row);
  },

  async updateBlueprint(
    tx: DbClient,
    input: {
      id: string;
      domain?: FlowDomain;
      title?: string;
      semver?: string;
      slaTargetMs?: number | null;
      nodes?: FlowNode[];
      edges?: FlowEdge[];
      status?: FlowBlueprintStatus;
      nowMs?: number;
    },
  ): Promise<FlowBlueprint> {
    const updatedAtMs = input.nowMs ?? Date.now();
    const res = await tx.query<FlowBlueprintRow>(
      `
        UPDATE flow_blueprints
        SET
          domain = COALESCE($2, domain),
          title = COALESCE($3, title),
          semver = COALESCE($4, semver),
          sla_target_ms = CASE WHEN $5::boolean THEN $6 ELSE sla_target_ms END,
          nodes_json = COALESCE($7::jsonb, nodes_json),
          edges_json = COALESCE($8::jsonb, edges_json),
          status = COALESCE($9, status),
          updated_at_ms = $10
        WHERE id = $1::uuid
        RETURNING
          id,
          workspace_id,
          domain,
          slug,
          title,
          semver,
          sla_target_ms,
          nodes_json,
          edges_json,
          status,
          created_at_ms,
          updated_at_ms
      `,
      [
        input.id,
        input.domain ?? null,
        input.title ?? null,
        input.semver ?? null,
        input.slaTargetMs !== undefined,
        input.slaTargetMs ?? null,
        input.nodes ? JSON.stringify(input.nodes) : null,
        input.edges ? JSON.stringify(input.edges) : null,
        input.status ?? null,
        updatedAtMs,
      ],
    );
    const row = res.rows[0];
    if (!row) {
      throw new Error(`FlowBlueprint ${input.id} not found or inaccessible`);
    }
    return mapBlueprintRow(row);
  },

  async listBlueprints(tx: DbClient): Promise<FlowBlueprint[]> {
    const res = await tx.query<FlowBlueprintRow>(
      `
        SELECT
          id,
          workspace_id,
          domain,
          slug,
          title,
          semver,
          sla_target_ms,
          nodes_json,
          edges_json,
          status,
          created_at_ms,
          updated_at_ms
        FROM flow_blueprints
        ORDER BY updated_at_ms DESC, id ASC
      `,
    );
    return res.rows.map(mapBlueprintRow);
  },

  async insertVariant(
    tx: DbClient,
    input: InsertFlowVariantInput,
  ): Promise<FlowVariant> {
    const createdAtMs = input.createdAtMs ?? input.nowMs ?? Date.now();
    const res = await tx.query<FlowVariantRow>(
      `
        INSERT INTO flow_variants (
          workspace_id,
          blueprint_id,
          name,
          nodes_override_json,
          edges_override_json,
          traffic_weight_bps,
          created_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2::uuid,
          $3,
          $4::jsonb,
          $5::jsonb,
          $6,
          $7
        )
        RETURNING
          id,
          workspace_id,
          blueprint_id,
          name,
          nodes_override_json,
          edges_override_json,
          traffic_weight_bps,
          created_at_ms
      `,
      [
        input.workspaceId ?? null,
        input.blueprintId,
        input.name,
        JSON.stringify(input.nodesOverride),
        JSON.stringify(input.edgesOverride),
        input.trafficWeightBps,
        createdAtMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to insert flow variant ${input.name}`);
    }
    return mapVariantRow(row);
  },

  async listVariants(tx: DbClient, blueprintId: string): Promise<FlowVariant[]> {
    const res = await tx.query<FlowVariantRow>(
      `
        SELECT
          id,
          workspace_id,
          blueprint_id,
          name,
          nodes_override_json,
          edges_override_json,
          traffic_weight_bps,
          created_at_ms
        FROM flow_variants
        WHERE blueprint_id = $1::uuid
        ORDER BY created_at_ms ASC, id ASC
      `,
      [blueprintId],
    );
    return res.rows.map(mapVariantRow);
  },

  async updateVariantTrafficWeights(
    tx: DbClient,
    input:
      | Array<{ variantId: string; trafficWeightBps: number }>
      | {
          blueprintId: string;
          weights: Array<{ variantId: string; trafficWeightBps: number }>;
        },
  ): Promise<FlowVariant[]> {
    const weights = Array.isArray(input) ? input : input.weights;
    const updated: FlowVariant[] = [];

    for (const item of weights) {
      const res = await tx.query<FlowVariantRow>(
        `
          UPDATE flow_variants
          SET traffic_weight_bps = $2
          WHERE id = $1::uuid
          RETURNING
            id,
            workspace_id,
            blueprint_id,
            name,
            nodes_override_json,
            edges_override_json,
            traffic_weight_bps,
            created_at_ms
        `,
        [item.variantId, item.trafficWeightBps],
      );
      const row = res.rows[0];
      if (!row) {
        throw new Error(`Flow variant ${item.variantId} not found or inaccessible`);
      }
      updated.push(mapVariantRow(row));
    }

    return updated;
  },

  async insertFlowRun(
    tx: DbClient,
    input: InsertFlowRunInput,
  ): Promise<FlowRunRecord> {
    const createdAtMs = input.createdAtMs ?? input.nowMs ?? Date.now();
    const res = await tx.query<FlowRunRow>(
      `
        INSERT INTO flow_runs (
          workspace_id,
          blueprint_id,
          variant_id,
          subject_key,
          actor_occupant_id,
          cycle_time_ms,
          queue_wait_ms,
          rework_count,
          sla_met,
          converted,
          revenue_cents,
          deliverable_code,
          created_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2::uuid,
          $3::uuid,
          $4,
          $5,
          $6,
          $7,
          $8,
          $9,
          $10,
          $11,
          $12,
          $13
        )
        RETURNING
          id,
          workspace_id,
          blueprint_id,
          variant_id,
          subject_key,
          actor_occupant_id,
          cycle_time_ms,
          queue_wait_ms,
          rework_count,
          sla_met,
          converted,
          revenue_cents,
          deliverable_code,
          created_at_ms
      `,
      [
        input.workspaceId ?? null,
        input.blueprintId,
        input.variantId,
        input.subjectKey,
        input.actorOccupantId,
        input.cycleTimeMs,
        input.queueWaitMs,
        input.reworkCount,
        input.slaMet,
        input.converted,
        input.revenueCents,
        input.deliverableCode ?? null,
        createdAtMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to insert flow run for blueprint ${input.blueprintId}`);
    }
    return mapFlowRunRow(row);
  },

  async listFlowRunsByBlueprint(
    tx: DbClient,
    blueprintId: string,
  ): Promise<FlowRunRecord[]> {
    const res = await tx.query<FlowRunRow>(
      `
        SELECT
          id,
          workspace_id,
          blueprint_id,
          variant_id,
          subject_key,
          actor_occupant_id,
          cycle_time_ms,
          queue_wait_ms,
          rework_count,
          sla_met,
          converted,
          revenue_cents,
          deliverable_code,
          created_at_ms
        FROM flow_runs
        WHERE blueprint_id = $1::uuid
        ORDER BY created_at_ms ASC, id ASC
      `,
      [blueprintId],
    );
    return res.rows.map(mapFlowRunRow);
  },

  async upsertBoulevardShowroom(
    tx: DbClient,
    input: UpsertBoulevardShowroomInput,
  ): Promise<BoulevardShowroomRecord> {
    const nowMs = input.nowMs ?? Date.now();
    const status = input.status ?? 'PUBLISHED';

    const res = await tx.query<BoulevardShowroomRow>(
      `
        INSERT INTO boulevard_showrooms (
          workspace_id,
          blueprint_id,
          commons_publication_id,
          slug,
          domain,
          title,
          parcel_code,
          hire_escrow_credits,
          public_snapshot_json,
          status,
          created_at_ms,
          updated_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2::uuid,
          $3,
          $4,
          $5,
          $6,
          $7,
          $8,
          $9::jsonb,
          $10,
          $11,
          $11
        )
        ON CONFLICT (slug)
        DO UPDATE SET
          blueprint_id = EXCLUDED.blueprint_id,
          commons_publication_id = EXCLUDED.commons_publication_id,
          domain = EXCLUDED.domain,
          title = EXCLUDED.title,
          parcel_code = EXCLUDED.parcel_code,
          hire_escrow_credits = EXCLUDED.hire_escrow_credits,
          public_snapshot_json = EXCLUDED.public_snapshot_json,
          status = EXCLUDED.status,
          updated_at_ms = EXCLUDED.updated_at_ms
        RETURNING
          id,
          workspace_id,
          blueprint_id,
          commons_publication_id,
          slug,
          domain,
          title,
          parcel_code,
          hire_escrow_credits,
          public_snapshot_json,
          status,
          created_at_ms,
          updated_at_ms
      `,
      [
        input.workspaceId ?? null,
        input.blueprintId,
        input.commonsPublicationId ?? null,
        input.slug,
        input.domain,
        input.title,
        input.parcelCode,
        input.hireEscrowCredits,
        JSON.stringify(input.publicSnapshotJson),
        status,
        nowMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to upsert Boulevard showroom ${input.slug}`);
    }
    return mapShowroomRow(row);
  },

  async getPublishedShowroomBySlug(
    tx: DbClient,
    slug: string,
  ): Promise<BoulevardShowroomRecord | null> {
    const res = await tx.query<BoulevardShowroomRow>(
      `
        SELECT
          id,
          workspace_id,
          blueprint_id,
          commons_publication_id,
          slug,
          domain,
          title,
          parcel_code,
          hire_escrow_credits,
          public_snapshot_json,
          status,
          created_at_ms,
          updated_at_ms
        FROM boulevard_showrooms
        WHERE slug = $1
          AND status = 'PUBLISHED'
        LIMIT 1
      `,
      [slug],
    );
    const row = res.rows[0];
    return row ? mapShowroomRow(row) : null;
  },

  async listPublishedShowrooms(tx: DbClient): Promise<BoulevardShowroomRecord[]> {
    const res = await tx.query<BoulevardShowroomRow>(
      `
        SELECT
          id,
          workspace_id,
          blueprint_id,
          commons_publication_id,
          slug,
          domain,
          title,
          parcel_code,
          hire_escrow_credits,
          public_snapshot_json,
          status,
          created_at_ms,
          updated_at_ms
        FROM boulevard_showrooms
        WHERE status = 'PUBLISHED'
        ORDER BY updated_at_ms DESC, slug ASC
      `,
    );
    return res.rows.map(mapShowroomRow);
  },
};

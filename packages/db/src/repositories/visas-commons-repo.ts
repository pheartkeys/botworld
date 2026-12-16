import type {
  BotWorkVisa,
  CommonsPublication,
  CommonsPublicationKind,
  WorkVisaStatus,
} from '@botworld/shared';
import type { DbClient } from '../client.js';

interface WorkVisaRow {
  id: string;
  treaty_id: string | null;
  host_workspace_id: string;
  home_workspace_id: string;
  bot_occupant_id: string;
  allowed_actions_json: string[];
  allowed_deliverable_codes_json: string[];
  status: WorkVisaStatus;
  issued_at_ms: number | string;
  expires_at_ms: number | string;
  revoked_at_ms: number | string | null;
}

interface CommonsPublicationRow {
  id: string;
  author_workspace_id: string;
  kind: CommonsPublicationKind;
  slug: string;
  title: string;
  summary: string;
  artifact_spec_json: Record<string, unknown> | null;
  royalty_bps: number | string;
  foot_traffic_score: number | string;
  created_at_ms: number | string;
  parent_ids?: string[] | null;
}

function mapWorkVisaRow(row: WorkVisaRow): BotWorkVisa {
  const visa: BotWorkVisa = {
    id: row.id,
    hostWorkspaceId: row.host_workspace_id,
    homeWorkspaceId: row.home_workspace_id,
    botOccupantId: row.bot_occupant_id,
    allowedActions: Array.isArray(row.allowed_actions_json) ? row.allowed_actions_json : [],
    allowedDeliverableCodes: Array.isArray(row.allowed_deliverable_codes_json)
      ? row.allowed_deliverable_codes_json
      : [],
    status: row.status,
    issuedAtMs: Number(row.issued_at_ms),
    expiresAtMs: Number(row.expires_at_ms),
  };
  if (row.treaty_id !== null && row.treaty_id !== undefined) {
    visa.treatyId = row.treaty_id;
  }
  if (row.revoked_at_ms !== null && row.revoked_at_ms !== undefined) {
    visa.revokedAtMs = Number(row.revoked_at_ms);
  }
  return visa;
}

function mapCommonsRow(row: CommonsPublicationRow): CommonsPublication {
  const pub: CommonsPublication = {
    id: row.id,
    authorWorkspaceId: row.author_workspace_id,
    kind: row.kind,
    slug: row.slug,
    title: row.title,
    summary: row.summary,
    royaltyBps: Number(row.royalty_bps),
    footTrafficScore: Number(row.foot_traffic_score),
    parentPublicationIds: Array.isArray(row.parent_ids) ? row.parent_ids.filter(Boolean) : [],
    createdAtMs: Number(row.created_at_ms),
  };
  if (row.artifact_spec_json !== null && row.artifact_spec_json !== undefined) {
    pub.artifactSpecJson = row.artifact_spec_json;
  }
  return pub;
}

export interface InsertWorkVisaInput {
  treatyId?: string;
  hostWorkspaceId: string;
  homeWorkspaceId: string;
  botOccupantId: string;
  allowedActions: string[];
  allowedDeliverableCodes: string[];
  status?: WorkVisaStatus;
  issuedAtMs: number;
  expiresAtMs: number;
}

export interface RevokeWorkVisaInput {
  visaId: string;
  hostWorkspaceId?: string;
  revokedAtMs?: number;
  nowMs?: number;
}

export interface InsertCommonsPublicationInput {
  authorWorkspaceId?: string;
  kind: CommonsPublicationKind;
  slug: string;
  title: string;
  summary: string;
  artifactSpecJson?: Record<string, unknown>;
  royaltyBps: number;
  footTrafficScore?: number;
  parentPublicationIds?: string[];
  createdAtMs?: number;
  nowMs?: number;
}

async function fetchParentIdsMap(
  tx: DbClient,
  publicationIds: string[],
): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (publicationIds.length === 0) {
    return map;
  }
  const res = await tx.query<{
    child_publication_id: string;
    parent_publication_id: string;
  }>(
    `
      SELECT child_publication_id, parent_publication_id
      FROM commons_lineage_edges
      WHERE child_publication_id = ANY($1::uuid[])
      ORDER BY position_idx ASC, parent_publication_id ASC
    `,
    [publicationIds],
  );
  for (const row of res.rows) {
    const existing = map.get(row.child_publication_id);
    if (existing) {
      existing.push(row.parent_publication_id);
    } else {
      map.set(row.child_publication_id, [row.parent_publication_id]);
    }
  }
  return map;
}

export const VisasCommonsRepo = {
  async insertWorkVisa(tx: DbClient, input: InsertWorkVisaInput): Promise<BotWorkVisa> {
    const status = input.status ?? 'ACTIVE';
    const res = await tx.query<WorkVisaRow>(
      `
        INSERT INTO bot_work_visas (
          treaty_id,
          host_workspace_id,
          home_workspace_id,
          bot_occupant_id,
          allowed_actions_json,
          allowed_deliverable_codes_json,
          status,
          issued_at_ms,
          expires_at_ms
        )
        VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::jsonb, $6::jsonb, $7, $8, $9)
        RETURNING
          id,
          treaty_id,
          host_workspace_id,
          home_workspace_id,
          bot_occupant_id,
          allowed_actions_json,
          allowed_deliverable_codes_json,
          status,
          issued_at_ms,
          expires_at_ms,
          revoked_at_ms
      `,
      [
        input.treatyId ?? null,
        input.hostWorkspaceId,
        input.homeWorkspaceId,
        input.botOccupantId,
        JSON.stringify(input.allowedActions),
        JSON.stringify(input.allowedDeliverableCodes),
        status,
        input.issuedAtMs,
        input.expiresAtMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error('Failed to insert Visiting Bot Work Visa');
    }
    return mapWorkVisaRow(row);
  },

  async getWorkVisaById(tx: DbClient, visaId: string): Promise<BotWorkVisa | null> {
    const res = await tx.query<WorkVisaRow>(
      `
        SELECT
          id,
          treaty_id,
          host_workspace_id,
          home_workspace_id,
          bot_occupant_id,
          allowed_actions_json,
          allowed_deliverable_codes_json,
          status,
          issued_at_ms,
          expires_at_ms,
          revoked_at_ms
        FROM bot_work_visas
        WHERE id = $1::uuid
        LIMIT 1
      `,
      [visaId],
    );
    const row = res.rows[0];
    return row ? mapWorkVisaRow(row) : null;
  },

  async listWorkVisas(tx: DbClient): Promise<BotWorkVisa[]> {
    const res = await tx.query<WorkVisaRow>(
      `
        SELECT
          id,
          treaty_id,
          host_workspace_id,
          home_workspace_id,
          bot_occupant_id,
          allowed_actions_json,
          allowed_deliverable_codes_json,
          status,
          issued_at_ms,
          expires_at_ms,
          revoked_at_ms
        FROM bot_work_visas
        ORDER BY issued_at_ms DESC, id ASC
      `,
    );
    return res.rows.map(mapWorkVisaRow);
  },

  async revokeWorkVisa(
    tx: DbClient,
    visaIdOrInput: string | RevokeWorkVisaInput,
    maybeNowMs?: number,
  ): Promise<BotWorkVisa> {
    const visaId = typeof visaIdOrInput === 'string' ? visaIdOrInput : visaIdOrInput.visaId;
    const hostWorkspaceId =
      typeof visaIdOrInput === 'string' ? null : (visaIdOrInput.hostWorkspaceId ?? null);
    const revokedAtMs =
      typeof visaIdOrInput === 'string'
        ? (maybeNowMs ?? Date.now())
        : (visaIdOrInput.revokedAtMs ?? visaIdOrInput.nowMs ?? Date.now());

    const res = await tx.query<WorkVisaRow>(
      `
        UPDATE bot_work_visas
        SET
          status = 'REVOKED',
          revoked_at_ms = $2
        WHERE id = $1::uuid
          AND status <> 'REVOKED'
          AND host_workspace_id = COALESCE($3::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid)
        RETURNING
          id,
          treaty_id,
          host_workspace_id,
          home_workspace_id,
          bot_occupant_id,
          allowed_actions_json,
          allowed_deliverable_codes_json,
          status,
          issued_at_ms,
          expires_at_ms,
          revoked_at_ms
      `,
      [visaId, revokedAtMs, hostWorkspaceId],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(
        `Work visa ${visaId} not found or current workspace is not host_workspace_id`,
      );
    }
    return mapWorkVisaRow(row);
  },

  async insertCommonsPublication(
    tx: DbClient,
    input: InsertCommonsPublicationInput,
  ): Promise<CommonsPublication> {
    const createdAtMs = input.createdAtMs ?? input.nowMs ?? Date.now();
    const footTrafficScore = input.footTrafficScore ?? 0;
    const parentIds = input.parentPublicationIds ?? [];

    const uniqueParentIds = new Set(parentIds);
    if (uniqueParentIds.size !== parentIds.length) {
      throw new Error('Duplicate parentPublicationIds are not allowed in Commons lineage');
    }

    const res = await tx.query<CommonsPublicationRow>(
      `
        INSERT INTO commons_publications (
          author_workspace_id,
          kind,
          slug,
          title,
          summary,
          artifact_spec_json,
          royalty_bps,
          foot_traffic_score,
          created_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2,
          $3,
          $4,
          $5,
          $6::jsonb,
          $7,
          $8,
          $9
        )
        RETURNING
          id,
          author_workspace_id,
          kind,
          slug,
          title,
          summary,
          artifact_spec_json,
          royalty_bps,
          foot_traffic_score,
          created_at_ms
      `,
      [
        input.authorWorkspaceId ?? null,
        input.kind,
        input.slug,
        input.title,
        input.summary,
        JSON.stringify(input.artifactSpecJson ?? {}),
        input.royaltyBps,
        footTrafficScore,
        createdAtMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to insert Commons publication ${input.slug}`);
    }

    for (let idx = 0; idx < parentIds.length; idx++) {
      const parentId = parentIds[idx]!;
      await tx.query(
        `
          INSERT INTO commons_lineage_edges (
            child_publication_id,
            parent_publication_id,
            position_idx
          )
          VALUES ($1::uuid, $2::uuid, $3)
        `,
        [row.id, parentId, idx],
      );
    }

    return mapCommonsRow({ ...row, parent_ids: parentIds });
  },

  async getCommonsPublicationById(
    tx: DbClient,
    id: string,
  ): Promise<CommonsPublication | null> {
    const res = await tx.query<CommonsPublicationRow>(
      `
        SELECT
          id,
          author_workspace_id,
          kind,
          slug,
          title,
          summary,
          artifact_spec_json,
          royalty_bps,
          foot_traffic_score,
          created_at_ms
        FROM commons_publications
        WHERE id = $1::uuid
        LIMIT 1
      `,
      [id],
    );
    const row = res.rows[0];
    if (!row) {
      return null;
    }
    const parentMap = await fetchParentIdsMap(tx, [row.id]);
    return mapCommonsRow({ ...row, parent_ids: parentMap.get(row.id) ?? [] });
  },

  async getCommonsPublicationBySlug(
    tx: DbClient,
    slug: string,
  ): Promise<CommonsPublication | null> {
    const res = await tx.query<CommonsPublicationRow>(
      `
        SELECT
          id,
          author_workspace_id,
          kind,
          slug,
          title,
          summary,
          artifact_spec_json,
          royalty_bps,
          foot_traffic_score,
          created_at_ms
        FROM commons_publications
        WHERE slug = $1
        LIMIT 1
      `,
      [slug],
    );
    const row = res.rows[0];
    if (!row) {
      return null;
    }
    const parentMap = await fetchParentIdsMap(tx, [row.id]);
    return mapCommonsRow({ ...row, parent_ids: parentMap.get(row.id) ?? [] });
  },

  /**
   * Walks upstream `commons_lineage_edges` via a cycle-safe recursive CTE and returns
   * all distinct ancestor `CommonsPublication` records (excluding `publicationId` itself).
   */
  async listCommonsAncestry(
    tx: DbClient,
    publicationId: string,
  ): Promise<CommonsPublication[]> {
    const res = await tx.query<CommonsPublicationRow & { min_depth: number }>(
      `
        WITH RECURSIVE ancestry AS (
          SELECT
            e.parent_publication_id AS ancestor_id,
            1 AS depth,
            ARRAY[e.child_publication_id, e.parent_publication_id] AS visited
          FROM commons_lineage_edges e
          WHERE e.child_publication_id = $1::uuid

          UNION ALL

          SELECT
            e.parent_publication_id AS ancestor_id,
            a.depth + 1 AS depth,
            a.visited || e.parent_publication_id
          FROM ancestry a
          JOIN commons_lineage_edges e
            ON e.child_publication_id = a.ancestor_id
          WHERE NOT (e.parent_publication_id = ANY(a.visited))
        ),
        deduped AS (
          SELECT ancestor_id, MIN(depth) AS min_depth
          FROM ancestry
          GROUP BY ancestor_id
        )
        SELECT
          p.id,
          p.author_workspace_id,
          p.kind,
          p.slug,
          p.title,
          p.summary,
          p.artifact_spec_json,
          p.royalty_bps,
          p.foot_traffic_score,
          p.created_at_ms,
          d.min_depth
        FROM deduped d
        JOIN commons_publications p ON p.id = d.ancestor_id
        ORDER BY d.min_depth ASC, p.created_at_ms ASC, p.id ASC
      `,
      [publicationId],
    );

    const parentMap = await fetchParentIdsMap(
      tx,
      res.rows.map((r) => r.id),
    );
    return res.rows.map((row) =>
      mapCommonsRow({ ...row, parent_ids: parentMap.get(row.id) ?? [] }),
    );
  },

  async incrementFootTrafficScore(
    tx: DbClient,
    publicationIdOrInput: string | { publicationId: string; delta?: number },
    maybeDelta?: number,
  ): Promise<CommonsPublication> {
    const publicationId =
      typeof publicationIdOrInput === 'string'
        ? publicationIdOrInput
        : publicationIdOrInput.publicationId;
    const delta =
      typeof publicationIdOrInput === 'string'
        ? (maybeDelta ?? 1)
        : (publicationIdOrInput.delta ?? 1);

    const res = await tx.query<CommonsPublicationRow>(
      `SELECT * FROM increment_commons_foot_traffic($1::uuid, $2)`,
      [publicationId, delta],
    );
    const row = res.rows[0];
    if (!row) {
      throw new Error(`Commons publication ${publicationId} not found`);
    }
    const parentMap = await fetchParentIdsMap(tx, [row.id]);
    return mapCommonsRow({ ...row, parent_ids: parentMap.get(row.id) ?? [] });
  },

  async listCommonsPublications(
    tx: DbClient,
    filter?: { kind?: CommonsPublicationKind; search?: string; limit?: number },
  ): Promise<CommonsPublication[]> {
    const limit = filter?.limit ?? 100;
    const searchPattern = filter?.search ? `%${filter.search}%` : null;

    const res = await tx.query<CommonsPublicationRow>(
      `
        SELECT
          id,
          author_workspace_id,
          kind,
          slug,
          title,
          summary,
          artifact_spec_json,
          royalty_bps,
          foot_traffic_score,
          created_at_ms
        FROM commons_publications
        WHERE ($1::text IS NULL OR kind = $1)
          AND ($2::text IS NULL OR title ILIKE $2 OR summary ILIKE $2 OR slug ILIKE $2)
        ORDER BY foot_traffic_score DESC, created_at_ms DESC
        LIMIT $3
      `,
      [filter?.kind ?? null, searchPattern, limit],
    );

    const parentMap = await fetchParentIdsMap(
      tx,
      res.rows.map((r) => r.id),
    );
    return res.rows.map((row) =>
      mapCommonsRow({ ...row, parent_ids: parentMap.get(row.id) ?? [] }),
    );
  },
};

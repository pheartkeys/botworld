import type {
  AvatarDepthMeshResponse,
  AvatarSourceKind,
  BrandDnaProfile,
  CreativeFormat,
  CreativeProvider,
} from '@botworld/shared';
import type { DbClient } from '../client.js';

export interface BrandDnaProfileRecord extends BrandDnaProfile {
  id: string;
  workspace_id: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface UpsertBrandDnaInput extends BrandDnaProfile {
  workspaceId?: string;
  nowMs?: number;
}

export interface CreativeAssetRecord {
  id: string;
  workspaceId: string;
  deliverableCode?: string;
  assetKind: 'IMAGE' | 'VIDEO_CLIP';
  formatId?: CreativeFormat | string;
  providerUsed: CreativeProvider | string;
  assetUrl: string;
  imageUrl: string;
  width: number;
  height: number;
  headline?: string;
  overallScore?: number;
  metadataJson: Record<string, unknown>;
  createdAtMs: number;
}

export interface InsertCreativeAssetInput {
  workspaceId?: string;
  deliverableCode?: string;
  assetKind?: 'IMAGE' | 'VIDEO_CLIP';
  formatId?: CreativeFormat | string;
  format_id?: CreativeFormat | string;
  providerUsed?: CreativeProvider | string;
  provider_used?: CreativeProvider | string;
  assetUrl?: string;
  imageUrl?: string;
  image_url?: string;
  width: number;
  height: number;
  headline?: string;
  overallScore?: number;
  metadataJson?: Record<string, unknown>;
  createdAtMs?: number;
  nowMs?: number;
}

export interface AvatarDepthMeshRecord extends AvatarDepthMeshResponse {
  id: string;
  workspaceId: string;
  occupantId: string;
  sourceKind: AvatarSourceKind;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface InsertAvatarDepthMeshInput {
  workspaceId?: string;
  occupantId: string;
  sourceKind?: AvatarSourceKind;
  width: number;
  height: number;
  depthGrid?: number[];
  depth_grid?: number[];
  meshJsonUrl?: string;
  mesh_json_url?: string;
  glbUrl?: string;
  glb_url?: string;
  albedoUrl?: string;
  albedo_url?: string;
  nowMs?: number;
}

interface BrandDnaRow {
  id: string;
  workspace_id: string;
  url: string;
  brand_name: string;
  primary_colors_json: string[];
  secondary_colors_json: string[] | null;
  fonts_json: string[];
  tone_of_voice: string;
  key_messages_json: string[] | null;
  logo_url: string | null;
  screenshot_url: string | null;
  created_at_ms: number | string;
  updated_at_ms: number | string;
}

interface CreativeAssetRow {
  id: string;
  workspace_id: string;
  deliverable_code: string | null;
  asset_kind: 'IMAGE' | 'VIDEO_CLIP';
  format_id: string | null;
  provider_used: string;
  asset_url: string;
  width: number | string;
  height: number | string;
  headline: string | null;
  overall_score: number | string | null;
  metadata_json: Record<string, unknown> | null;
  created_at_ms: number | string;
}

interface AvatarDepthMeshRow {
  id: string;
  workspace_id: string;
  occupant_id: string;
  source_kind: AvatarSourceKind;
  zero_bones: boolean;
  width: number | string;
  height: number | string;
  depth_grid_json: number[];
  mesh_json_url: string;
  glb_url: string;
  albedo_url: string | null;
  created_at_ms: number | string;
  updated_at_ms: number | string;
}

function mapBrandDnaRow(row: BrandDnaRow): BrandDnaProfileRecord {
  const rec: BrandDnaProfileRecord = {
    id: row.id,
    workspace_id: row.workspace_id,
    url: row.url,
    brand_name: row.brand_name,
    primary_colors: Array.isArray(row.primary_colors_json) ? row.primary_colors_json : [],
    fonts: Array.isArray(row.fonts_json) ? row.fonts_json : [],
    tone_of_voice: row.tone_of_voice,
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
  if (Array.isArray(row.secondary_colors_json) && row.secondary_colors_json.length > 0) {
    rec.secondary_colors = row.secondary_colors_json;
  }
  if (Array.isArray(row.key_messages_json) && row.key_messages_json.length > 0) {
    rec.key_messages = row.key_messages_json;
  }
  if (row.logo_url) {
    rec.logo_url = row.logo_url;
  }
  if (row.screenshot_url) {
    rec.screenshot_url = row.screenshot_url;
  }
  return rec;
}

function mapCreativeAssetRow(row: CreativeAssetRow): CreativeAssetRecord {
  const rec: CreativeAssetRecord = {
    id: row.id,
    workspaceId: row.workspace_id,
    assetKind: row.asset_kind,
    providerUsed: row.provider_used,
    assetUrl: row.asset_url,
    imageUrl: row.asset_url,
    width: Number(row.width),
    height: Number(row.height),
    metadataJson: row.metadata_json ?? {},
    createdAtMs: Number(row.created_at_ms),
  };
  if (row.deliverable_code !== null && row.deliverable_code !== undefined) {
    rec.deliverableCode = row.deliverable_code;
  }
  if (row.format_id !== null && row.format_id !== undefined) {
    rec.formatId = row.format_id;
  }
  if (row.headline !== null && row.headline !== undefined) {
    rec.headline = row.headline;
  }
  if (row.overall_score !== null && row.overall_score !== undefined) {
    rec.overallScore = Number(row.overall_score);
  }
  return rec;
}

function mapAvatarDepthMeshRow(row: AvatarDepthMeshRow): AvatarDepthMeshRecord {
  const rec: AvatarDepthMeshRecord = {
    id: row.id,
    workspaceId: row.workspace_id,
    occupantId: row.occupant_id,
    sourceKind: row.source_kind,
    zero_bones: true,
    width: Number(row.width),
    height: Number(row.height),
    depth_grid: Array.isArray(row.depth_grid_json) ? row.depth_grid_json.map(Number) : [],
    mesh_json_url: row.mesh_json_url,
    glb_url: row.glb_url,
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
  if (row.albedo_url !== null && row.albedo_url !== undefined) {
    rec.albedo_url = row.albedo_url;
  }
  return rec;
}

export const IntelMediaRepo = {
  async upsertBrandDna(
    tx: DbClient,
    input: UpsertBrandDnaInput,
  ): Promise<BrandDnaProfileRecord> {
    const nowMs = input.nowMs ?? Date.now();
    const workspaceId = input.workspaceId ?? input.workspace_id ?? null;

    const res = await tx.query<BrandDnaRow>(
      `
        INSERT INTO brand_dna_profiles (
          workspace_id,
          url,
          brand_name,
          primary_colors_json,
          secondary_colors_json,
          fonts_json,
          tone_of_voice,
          key_messages_json,
          logo_url,
          screenshot_url,
          created_at_ms,
          updated_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2,
          $3,
          $4::jsonb,
          $5::jsonb,
          $6::jsonb,
          $7,
          $8::jsonb,
          $9,
          $10,
          $11,
          $11
        )
        ON CONFLICT (workspace_id, url)
        DO UPDATE SET
          brand_name = EXCLUDED.brand_name,
          primary_colors_json = EXCLUDED.primary_colors_json,
          secondary_colors_json = EXCLUDED.secondary_colors_json,
          fonts_json = EXCLUDED.fonts_json,
          tone_of_voice = EXCLUDED.tone_of_voice,
          key_messages_json = EXCLUDED.key_messages_json,
          logo_url = EXCLUDED.logo_url,
          screenshot_url = EXCLUDED.screenshot_url,
          updated_at_ms = EXCLUDED.updated_at_ms
        RETURNING
          id,
          workspace_id,
          url,
          brand_name,
          primary_colors_json,
          secondary_colors_json,
          fonts_json,
          tone_of_voice,
          key_messages_json,
          logo_url,
          screenshot_url,
          created_at_ms,
          updated_at_ms
      `,
      [
        workspaceId,
        input.url,
        input.brand_name,
        JSON.stringify(input.primary_colors),
        JSON.stringify(input.secondary_colors ?? []),
        JSON.stringify(input.fonts),
        input.tone_of_voice,
        JSON.stringify(input.key_messages ?? []),
        input.logo_url ?? null,
        input.screenshot_url ?? null,
        nowMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to upsert BrandDNA profile for ${input.url}`);
    }
    return mapBrandDnaRow(row);
  },

  async listBrandDna(tx: DbClient): Promise<BrandDnaProfileRecord[]> {
    const res = await tx.query<BrandDnaRow>(
      `
        SELECT
          id,
          workspace_id,
          url,
          brand_name,
          primary_colors_json,
          secondary_colors_json,
          fonts_json,
          tone_of_voice,
          key_messages_json,
          logo_url,
          screenshot_url,
          created_at_ms,
          updated_at_ms
        FROM brand_dna_profiles
        ORDER BY updated_at_ms DESC, id ASC
      `,
    );
    return res.rows.map(mapBrandDnaRow);
  },

  async insertCreativeAsset(
    tx: DbClient,
    input: InsertCreativeAssetInput,
  ): Promise<CreativeAssetRecord> {
    const createdAtMs = input.createdAtMs ?? input.nowMs ?? Date.now();
    const assetUrl = input.assetUrl ?? input.imageUrl ?? input.image_url;
    const providerUsed = input.providerUsed ?? input.provider_used;
    const formatId = input.formatId ?? input.format_id ?? null;

    if (!assetUrl || !providerUsed) {
      throw new Error('insertCreativeAsset requires assetUrl/imageUrl and providerUsed');
    }

    const res = await tx.query<CreativeAssetRow>(
      `
        INSERT INTO creative_assets (
          workspace_id,
          deliverable_code,
          asset_kind,
          format_id,
          provider_used,
          asset_url,
          width,
          height,
          headline,
          overall_score,
          metadata_json,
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
          $8,
          $9,
          $10,
          $11::jsonb,
          $12
        )
        RETURNING
          id,
          workspace_id,
          deliverable_code,
          asset_kind,
          format_id,
          provider_used,
          asset_url,
          width,
          height,
          headline,
          overall_score,
          metadata_json,
          created_at_ms
      `,
      [
        input.workspaceId ?? null,
        input.deliverableCode ?? null,
        input.assetKind ?? 'IMAGE',
        formatId,
        providerUsed,
        assetUrl,
        input.width,
        input.height,
        input.headline ?? null,
        input.overallScore ?? null,
        JSON.stringify(input.metadataJson ?? {}),
        createdAtMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error('Failed to insert creative asset');
    }
    return mapCreativeAssetRow(row);
  },

  async listCreativeAssets(
    tx: DbClient,
    filter?: { deliverableCode?: string },
  ): Promise<CreativeAssetRecord[]> {
    const res = await tx.query<CreativeAssetRow>(
      `
        SELECT
          id,
          workspace_id,
          deliverable_code,
          asset_kind,
          format_id,
          provider_used,
          asset_url,
          width,
          height,
          headline,
          overall_score,
          metadata_json,
          created_at_ms
        FROM creative_assets
        WHERE ($1::text IS NULL OR deliverable_code = $1)
        ORDER BY created_at_ms DESC, id ASC
      `,
      [filter?.deliverableCode ?? null],
    );
    return res.rows.map(mapCreativeAssetRow);
  },

  async insertAvatarDepthMesh(
    tx: DbClient,
    input: InsertAvatarDepthMeshInput,
  ): Promise<AvatarDepthMeshRecord> {
    const nowMs = input.nowMs ?? Date.now();
    const depthGrid = input.depthGrid ?? input.depth_grid;
    const meshJsonUrl = input.meshJsonUrl ?? input.mesh_json_url;
    const glbUrl = input.glbUrl ?? input.glb_url;
    const albedoUrl = input.albedoUrl ?? input.albedo_url ?? null;

    if (!depthGrid || !meshJsonUrl || !glbUrl) {
      throw new Error('insertAvatarDepthMesh requires depthGrid, meshJsonUrl, and glbUrl');
    }
    if (depthGrid.length !== input.width * input.height) {
      throw new Error(
        `depthGrid length (${depthGrid.length}) must equal width * height (${input.width * input.height})`,
      );
    }

    const res = await tx.query<AvatarDepthMeshRow>(
      `
        INSERT INTO avatar_depth_meshes (
          workspace_id,
          occupant_id,
          source_kind,
          zero_bones,
          width,
          height,
          depth_grid_json,
          mesh_json_url,
          glb_url,
          albedo_url,
          created_at_ms,
          updated_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2,
          $3,
          true,
          $4,
          $5,
          $6::jsonb,
          $7,
          $8,
          $9,
          $10,
          $10
        )
        ON CONFLICT (workspace_id, occupant_id)
        DO UPDATE SET
          source_kind = EXCLUDED.source_kind,
          zero_bones = true,
          width = EXCLUDED.width,
          height = EXCLUDED.height,
          depth_grid_json = EXCLUDED.depth_grid_json,
          mesh_json_url = EXCLUDED.mesh_json_url,
          glb_url = EXCLUDED.glb_url,
          albedo_url = EXCLUDED.albedo_url,
          updated_at_ms = EXCLUDED.updated_at_ms
        RETURNING
          id,
          workspace_id,
          occupant_id,
          source_kind,
          zero_bones,
          width,
          height,
          depth_grid_json,
          mesh_json_url,
          glb_url,
          albedo_url,
          created_at_ms,
          updated_at_ms
      `,
      [
        input.workspaceId ?? null,
        input.occupantId,
        input.sourceKind ?? 'SELFIE_IMAGE',
        input.width,
        input.height,
        JSON.stringify(depthGrid),
        meshJsonUrl,
        glbUrl,
        albedoUrl,
        nowMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to persist avatar depth mesh for ${input.occupantId}`);
    }
    return mapAvatarDepthMeshRow(row);
  },

  async getAvatarDepthMesh(
    tx: DbClient,
    idOrOccupantId: string,
  ): Promise<AvatarDepthMeshRecord | null> {
    const res = await tx.query<AvatarDepthMeshRow>(
      `
        SELECT
          id,
          workspace_id,
          occupant_id,
          source_kind,
          zero_bones,
          width,
          height,
          depth_grid_json,
          mesh_json_url,
          glb_url,
          albedo_url,
          created_at_ms,
          updated_at_ms
        FROM avatar_depth_meshes
        WHERE id::text = $1 OR occupant_id = $1
        ORDER BY updated_at_ms DESC
        LIMIT 1
      `,
      [idOrOccupantId],
    );
    const row = res.rows[0];
    return row ? mapAvatarDepthMeshRow(row) : null;
  },
};

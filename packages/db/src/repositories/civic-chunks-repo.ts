import type { ChunkCoord, ZoneKind } from '@botworld/shared';
import type { DbClient } from '../client.js';

export interface WorldChunkRecord extends ChunkCoord {
  chunkX: number;
  chunkZ: number;
  zone: ZoneKind;
  ownerWorkspaceId: string | null;
  label: string | null;
  metadataJson: Record<string, unknown>;
  updatedAtMs: number;
}

export interface UpsertChunkInput extends ChunkCoord {
  chunkX: number;
  chunkZ: number;
  zone: ZoneKind;
  ownerWorkspaceId?: string | null;
  label?: string | null;
  metadataJson?: Record<string, unknown>;
  updatedAtMs?: number;
}

interface WorldChunkRow {
  chunk_x: number;
  chunk_z: number;
  zone: ZoneKind;
  owner_workspace_id: string | null;
  label: string | null;
  metadata_json: Record<string, unknown> | null;
  updated_at_ms: string | number;
}

function mapChunkRow(row: WorldChunkRow): WorldChunkRecord {
  return {
    chunkX: Number(row.chunk_x),
    chunkZ: Number(row.chunk_z),
    zone: row.zone,
    ownerWorkspaceId: row.owner_workspace_id ?? null,
    label: row.label ?? null,
    metadataJson: row.metadata_json ?? {},
    updatedAtMs: Number(row.updated_at_ms),
  };
}

export const CivicChunksRepo = {
  async upsertChunk(tx: DbClient, input: UpsertChunkInput): Promise<WorldChunkRecord> {
    const updatedAtMs = input.updatedAtMs ?? Date.now();
    const metadataJson = input.metadataJson ?? {};

    const res = await tx.query<WorldChunkRow>(
      `
        INSERT INTO world_chunks (
          chunk_x,
          chunk_z,
          zone,
          owner_workspace_id,
          label,
          metadata_json,
          updated_at_ms
        )
        VALUES ($1, $2, $3, $4::uuid, $5, $6::jsonb, $7)
        ON CONFLICT (chunk_x, chunk_z)
        DO UPDATE SET
          zone = EXCLUDED.zone,
          owner_workspace_id = EXCLUDED.owner_workspace_id,
          label = EXCLUDED.label,
          metadata_json = EXCLUDED.metadata_json,
          updated_at_ms = EXCLUDED.updated_at_ms
        RETURNING
          chunk_x,
          chunk_z,
          zone,
          owner_workspace_id,
          label,
          metadata_json,
          updated_at_ms
      `,
      [
        input.chunkX,
        input.chunkZ,
        input.zone,
        input.ownerWorkspaceId ?? null,
        input.label ?? null,
        JSON.stringify(metadataJson),
        updatedAtMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to upsert civic chunk (${input.chunkX}, ${input.chunkZ})`);
    }
    return mapChunkRow(row);
  },

  async listChunks(tx: DbClient): Promise<WorldChunkRecord[]> {
    const res = await tx.query<WorldChunkRow>(
      `
        SELECT
          chunk_x,
          chunk_z,
          zone,
          owner_workspace_id,
          label,
          metadata_json,
          updated_at_ms
        FROM world_chunks
        ORDER BY chunk_x ASC, chunk_z ASC
      `,
    );
    return res.rows.map(mapChunkRow);
  },
};

import {
  CivicChunksRepo,
  type DbClient,
  type WorldChunkRecord,
} from '@botworld/db';
import { ZoneKindSchema, type ChunkCoord, type ZoneKind } from '@botworld/shared';

export type AnnexedChunk = WorldChunkRecord;

export interface AnnexNextFrontierChunkInput {
  ownerWorkspaceId: string;
  districtKind?: ZoneKind;
  label?: string;
  metadataJson?: Record<string, unknown>;
  nowMs?: number;
}

/**
 * Dynamically expands BotWorld's frontier map along a deterministic outward
 * rectangular spiral so newly annexed chunks never collide with existing parcels.
 */
export class FrontierExpansionService {
  /**
   * Computes the first unoccupied `(chunkX, chunkZ)` coordinate along an outward
   * integer spiral starting at `(0, 0)`.
   */
  computeNextSpiralChunk<T extends ChunkCoord>(
    existing: ReadonlyArray<T>,
  ): ChunkCoord {
    const occupied = new Set<string>();
    for (const chunk of existing) {
      occupied.add(`${chunk.chunkX},${chunk.chunkZ}`);
    }

    if (!occupied.has('0,0')) {
      return { chunkX: 0, chunkZ: 0 };
    }

    for (let ring = 1; ; ring += 1) {
      // East edge (+Z): x = ring, z in [-ring + 1 .. ring]
      for (let z = -ring + 1; z <= ring; z += 1) {
        if (!occupied.has(`${ring},${z}`)) {
          return { chunkX: ring, chunkZ: z };
        }
      }
      // North edge (-X): z = ring, x in [ring - 1 .. -ring]
      for (let x = ring - 1; x >= -ring; x -= 1) {
        if (!occupied.has(`${x},${ring}`)) {
          return { chunkX: x, chunkZ: ring };
        }
      }
      // West edge (-Z): x = -ring, z in [ring - 1 .. -ring]
      for (let z = ring - 1; z >= -ring; z -= 1) {
        if (!occupied.has(`${-ring},${z}`)) {
          return { chunkX: -ring, chunkZ: z };
        }
      }
      // South edge (+X): z = -ring, x in [-ring + 1 .. ring]
      for (let x = -ring + 1; x <= ring; x += 1) {
        if (!occupied.has(`${x},${-ring}`)) {
          return { chunkX: x, chunkZ: -ring };
        }
      }
    }
  }

  /**
   * Reads existing `world_chunks`, allocates the next free spiral chunk, and persists
   * it via `CivicChunksRepo.upsertChunk`.
   */
  async annexNextFrontierChunk(
    tx: DbClient,
    input: AnnexNextFrontierChunkInput,
  ): Promise<AnnexedChunk> {
    const ownerWorkspaceId = input.ownerWorkspaceId.trim();
    if (!ownerWorkspaceId) {
      throw new Error('ownerWorkspaceId must be a non-empty workspace UUID');
    }

    const districtKind = ZoneKindSchema.parse(
      input.districtKind ?? 'FRONTIER_RESERVE',
    );
    if (typeof tx?.query === 'function') {
      await tx.query('SELECT pg_advisory_xact_lock(7042001)');
    }
    const existing = await CivicChunksRepo.listChunks(tx);
    const nextCoord = this.computeNextSpiralChunk(existing);

    return CivicChunksRepo.upsertChunk(tx, {
      chunkX: nextCoord.chunkX,
      chunkZ: nextCoord.chunkZ,
      zone: districtKind,
      ownerWorkspaceId,
      label: input.label ?? `Frontier (${nextCoord.chunkX}, ${nextCoord.chunkZ})`,
      metadataJson: {
        annexed: true,
        ...(input.metadataJson ?? {}),
      },
      updatedAtMs: input.nowMs ?? Date.now(),
    });
  }
}

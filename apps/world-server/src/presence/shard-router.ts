import {
  ConnectedCitizenSchema,
  type CitizenAvatarSpec,
  type ConnectedCitizen,
  type VerticalStratum,
} from '@botworld/shared';

export const MAX_CITIZENS_PER_SHARD = 200;

const DEFAULT_BOT_PET_AVATAR: CitizenAvatarSpec = {
  kind: 'BOT_PET',
  shape: 'squircle',
  primaryColorHex: '#689fd8',
  collarColorHex: '#38bdf8',
  accessory: 'none',
};

const NUMERIC_PLAZA_RE = /^plaza:([1-9]\d*)$/;
const TRAILING_SHARD_INDEX_RE = /^([^:]+:[^:]+):([1-9]\d*)$/;

export interface TransformUpdate {
  x: number;
  y: number;
  z: number;
  rotY: number;
  stratum?: VerticalStratum;
}

function cloneCitizen(citizen: ConnectedCitizen): ConnectedCitizen {
  return {
    ...citizen,
    ...(citizen.avatar ? { avatar: { ...citizen.avatar } } : {}),
  };
}

/**
 * Maintains per-shard occupant maps for numbered public plazas (`plaza:1`, `plaza:2`, ...),
 * named topic shards (`plaza:growth`, ...), and workspace HQ rooms (`hq:<workspaceId>`),
 * enforcing a strict 200-citizen cap per shard.
 */
export class PlazaShardRouter {
  private readonly maxCitizensPerShard: number;
  private readonly shards = new Map<string, Map<string, ConnectedCitizen>>();
  private readonly occupantToShard = new Map<string, string>();

  constructor(maxCitizensPerShard: number = MAX_CITIZENS_PER_SHARD) {
    if (!Number.isInteger(maxCitizensPerShard) || maxCitizensPerShard < 1) {
      throw new Error(`maxCitizensPerShard must be a positive integer, received ${maxCitizensPerShard}`);
    }
    this.maxCitizensPerShard = maxCitizensPerShard;
  }

  /**
   * Places a citizen into the requested shard or the lowest available numbered plaza shard
   * (`plaza:1`, `plaza:2`, ...) when capacity reaches `maxCitizensPerShard`.
   */
  joinPlaza(
    citizen: ConnectedCitizen,
    preferredShardId?: string,
  ): { shardId: string; occupants: ConnectedCitizen[] } {
    const parsed = ConnectedCitizenSchema.parse(citizen);
    const normalizedPreferred = this.normalizeOptionalShardId(preferredShardId);

    const { avatar: parsedAvatar, ...restParsed } = parsed;
    const isHumanArchetype =
      restParsed.kind === 'HUMAN_USER' || restParsed.kind === 'EXTERNAL_CUSTOMER';
    const resolvedAvatar = parsedAvatar
      ? { ...parsedAvatar }
      : isHumanArchetype
        ? undefined
        : { ...DEFAULT_BOT_PET_AVATAR };

    const normalizedCitizen: ConnectedCitizen = {
      ...restParsed,
      ...(resolvedAvatar ? { avatar: resolvedAvatar } : {}),
    };

    if (this.occupantToShard.has(normalizedCitizen.occupantId)) {
      this.leave(normalizedCitizen.occupantId);
    }

    const shardId = this.resolveAvailableShardId(normalizedPreferred);
    const shard = this.getOrCreateShard(shardId);
    shard.set(normalizedCitizen.occupantId, normalizedCitizen);
    this.occupantToShard.set(normalizedCitizen.occupantId, shardId);

    return {
      shardId,
      occupants: this.getShardOccupants(shardId),
    };
  }

  /**
   * Moves an existing connected citizen to `targetShardId` (or the next overflow shard
   * if `targetShardId` is already at capacity).
   */
  teleportToShard(occupantId: string, targetShardId: string): { shardId: string } {
    const normalizedTarget = this.normalizeRequiredShardId(targetShardId, 'targetShardId');
    const currentShardId = this.occupantToShard.get(occupantId);
    const currentCitizen = currentShardId
      ? this.shards.get(currentShardId)?.get(occupantId)
      : undefined;

    if (!currentShardId || !currentCitizen) {
      throw new Error(`Occupant "${occupantId}" is not joined to any shard`);
    }

    if (currentShardId === normalizedTarget) {
      return { shardId: currentShardId };
    }

    const nextShardId = this.resolveAvailableShardId(normalizedTarget);
    if (nextShardId === currentShardId) {
      return { shardId: currentShardId };
    }

    this.removeFromShard(currentShardId, occupantId);

    const nextShard = this.getOrCreateShard(nextShardId);
    nextShard.set(occupantId, currentCitizen);
    this.occupantToShard.set(occupantId, nextShardId);

    return { shardId: nextShardId };
  }

  /** Updates the authoritative transform (and optional stratum) of a joined citizen. */
  updateTransform(occupantId: string, pos: TransformUpdate): void {
    const shardId = this.occupantToShard.get(occupantId);
    const citizen = shardId ? this.shards.get(shardId)?.get(occupantId) : undefined;
    if (!citizen) {
      return;
    }

    if (
      !Number.isFinite(pos.x) ||
      !Number.isFinite(pos.y) ||
      !Number.isFinite(pos.z) ||
      !Number.isFinite(pos.rotY)
    ) {
      throw new Error('Transform coordinates must be finite numbers');
    }

    citizen.x = pos.x;
    citizen.y = pos.y;
    citizen.z = pos.z;
    citizen.rotY = pos.rotY;
    if (pos.stratum !== undefined) {
      citizen.stratum = pos.stratum;
    }
  }

  /** Removes a citizen from its current shard; no-op if not present. */
  leave(occupantId: string): void {
    const shardId = this.occupantToShard.get(occupantId);
    if (!shardId) {
      return;
    }

    this.removeFromShard(shardId, occupantId);
    this.occupantToShard.delete(occupantId);
  }

  getOccupantShard(occupantId: string): string | undefined {
    return this.occupantToShard.get(occupantId);
  }

  getOccupant(occupantId: string): ConnectedCitizen | undefined {
    const shardId = this.occupantToShard.get(occupantId);
    const citizen = shardId ? this.shards.get(shardId)?.get(occupantId) : undefined;
    return citizen ? cloneCitizen(citizen) : undefined;
  }

  getShardOccupants(shardId: string): ConnectedCitizen[] {
    const shard = this.shards.get(shardId);
    if (!shard) {
      return [];
    }
    return Array.from(shard.values(), cloneCitizen);
  }

  getShardCount(shardId: string): number {
    return this.shards.get(shardId)?.size ?? 0;
  }

  listShardIds(): string[] {
    return Array.from(this.shards.keys());
  }

  private removeFromShard(shardId: string, occupantId: string): void {
    const shard = this.shards.get(shardId);
    shard?.delete(occupantId);
    if (shard && shard.size === 0) {
      this.shards.delete(shardId);
    }
  }

  private getOrCreateShard(shardId: string): Map<string, ConnectedCitizen> {
    let shard = this.shards.get(shardId);
    if (!shard) {
      shard = new Map<string, ConnectedCitizen>();
      this.shards.set(shardId, shard);
    }
    return shard;
  }

  private normalizeOptionalShardId(shardId?: string): string | undefined {
    if (shardId === undefined) {
      return undefined;
    }
    return this.normalizeRequiredShardId(shardId, 'preferredShardId');
  }

  private normalizeRequiredShardId(shardId: string, fieldName: string): string {
    const trimmed = shardId.trim();
    if (trimmed.length === 0) {
      throw new Error(`${fieldName} must be a non-empty shard identifier`);
    }
    return trimmed;
  }

  private resolveAvailableShardId(preferredShardId?: string): string {
    if (!preferredShardId) {
      return this.findFirstAvailableIndexedShard('plaza', 1);
    }

    const numericPlazaMatch = NUMERIC_PLAZA_RE.exec(preferredShardId);
    if (numericPlazaMatch) {
      return this.findFirstAvailableIndexedShard('plaza', Number(numericPlazaMatch[1]));
    }

    if (this.getShardCount(preferredShardId) < this.maxCitizensPerShard) {
      return preferredShardId;
    }

    const indexedNamedMatch = TRAILING_SHARD_INDEX_RE.exec(preferredShardId);
    if (indexedNamedMatch) {
      return this.findFirstAvailableIndexedShard(
        indexedNamedMatch[1],
        Number(indexedNamedMatch[2]) + 1,
      );
    }

    return this.findFirstAvailableIndexedShard(preferredShardId, 2);
  }

  private findFirstAvailableIndexedShard(prefix: string, startIndex: number): string {
    let index = startIndex;
    while (true) {
      const candidate = `${prefix}:${index}`;
      if (this.getShardCount(candidate) < this.maxCitizensPerShard) {
        return candidate;
      }
      index += 1;
    }
  }
}

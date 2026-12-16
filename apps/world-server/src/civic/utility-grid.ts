import {
  UTILITY_GRID_KINDS,
  UtilityGridKindSchema,
  type UtilityGridKind,
  type UtilityGridStatus,
  type VerticalStratum,
} from '@botworld/shared';

/** Substation pairing and underground stratum assignment for each civic utility grid. */
export interface UtilitySubstationPair {
  readonly primary: string;
  readonly backup: string;
  readonly stratum: VerticalStratum;
}

/**
 * Canonical substation topology for the 4 metered BotWorld utility grids.
 * All primary trunks and backup substations run along subterranean stratum `L-1`.
 */
export const UTILITY_GRID_SUBSTATIONS: Record<UtilityGridKind, UtilitySubstationPair> = {
  COMPUTE_POWER: {
    primary: 'PRIMARY_RUNNER_SUBSCRIPTIONS',
    backup: 'OLLAMA_OR_BYOK_BACKUP',
    stratum: 'L-1',
  },
  CONTEXT_FIBER: {
    primary: 'PRIMARY_MCP_WEBHOOK_TRUNK',
    backup: 'BUFFERED_CONTEXT_RELAY_BACKUP',
    stratum: 'L-1',
  },
  MEMORY_WATERWORKS: {
    primary: 'PRIMARY_VECTOR_S3_RESERVOIR',
    backup: 'LOCAL_SNAPSHOT_CACHE_BACKUP',
    stratum: 'L-1',
  },
  SAFETY_SCRUB_PLANT: {
    primary: 'PRIMARY_GATEKEEPER_SCRUBBER',
    backup: 'STRICT_FAIL_CLOSED_ISOLATION',
    stratum: 'L-1',
  },
};

const DEFAULT_QUOTA_CAP = 1000;

export interface RecordUtilityDrawInput {
  workspaceId: string;
  grid: UtilityGridKind;
  units: number;
  quotaCap: number;
}

export interface UtilityGridHealthInput {
  primaryHealthy?: boolean;
  backupHealthy?: boolean;
}

export interface UtilityGridSnapshot {
  workspaceId: string;
  grid: UtilityGridKind;
  stratum: VerticalStratum;
  status: UtilityGridStatus;
  activeSubstation: string;
  primarySubstation: string;
  backupSubstation: string;
  usedUnits: number;
  quotaCap: number;
  remainingUnits: number;
  utilizationRatio: number;
  failoverCount: number;
  updatedAtMs: number;
}

interface GridMeterState {
  usedUnits: number;
  quotaCap: number;
  primaryHealthy: boolean;
  backupHealthy: boolean;
  lastStatus: UtilityGridStatus;
  failoverCount: number;
  updatedAtMs: number;
}

function validateWorkspaceId(workspaceId: string): string {
  const trimmed = workspaceId.trim();
  if (trimmed.length === 0) {
    throw new Error('workspaceId must be a non-empty string');
  }
  return trimmed;
}

function validateNonNegativeFinite(value: number, fieldName: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${fieldName} must be a finite non-negative number`);
  }
  return value;
}

function resolveGridStatus(
  state: GridMeterState,
  substations: UtilitySubstationPair,
): { status: UtilityGridStatus; activeSubstation: string } {
  const needsFailover = !state.primaryHealthy || state.usedUnits >= state.quotaCap;
  if (!needsFailover) {
    return { status: 'NOMINAL', activeSubstation: substations.primary };
  }
  if (state.backupHealthy) {
    return { status: 'BROWNOUT_FAILOVER', activeSubstation: substations.backup };
  }
  return { status: 'DEGRADED', activeSubstation: substations.backup };
}

function toSnapshot(
  workspaceId: string,
  grid: UtilityGridKind,
  state: GridMeterState,
): UtilityGridSnapshot {
  const substations = UTILITY_GRID_SUBSTATIONS[grid];
  const { status, activeSubstation } = resolveGridStatus(state, substations);
  const remainingUnits = Math.max(0, state.quotaCap - state.usedUnits);
  const utilizationRatio =
    state.quotaCap > 0 ? state.usedUnits / state.quotaCap : state.usedUnits > 0 ? 1 : 0;

  return {
    workspaceId,
    grid,
    stratum: substations.stratum,
    status,
    activeSubstation,
    primarySubstation: substations.primary,
    backupSubstation: substations.backup,
    usedUnits: state.usedUnits,
    quotaCap: state.quotaCap,
    remainingUnits,
    utilizationRatio,
    failoverCount: state.failoverCount,
    updatedAtMs: state.updatedAtMs,
  };
}

/**
 * Meters tenant-isolated utility draws across the 4 civic grids and automatically
 * switches substations on brownout when primary quota reaches cap or fails health checks.
 */
export class UtilityGridService {
  private readonly meters = new Map<string, Map<UtilityGridKind, GridMeterState>>();

  constructor(private readonly nowMs: () => number = Date.now) {}

  private createInitialState(quotaCap: number): GridMeterState {
    return {
      usedUnits: 0,
      quotaCap,
      primaryHealthy: true,
      backupHealthy: true,
      lastStatus: 'NOMINAL',
      failoverCount: 0,
      updatedAtMs: this.nowMs(),
    };
  }

  private getOrCreateState(
    workspaceId: string,
    grid: UtilityGridKind,
    defaultQuotaCap = DEFAULT_QUOTA_CAP,
  ): GridMeterState {
    let workspaceMeters = this.meters.get(workspaceId);
    if (!workspaceMeters) {
      workspaceMeters = new Map();
      this.meters.set(workspaceId, workspaceMeters);
    }

    let state = workspaceMeters.get(grid);
    if (!state) {
      state = this.createInitialState(defaultQuotaCap);
      workspaceMeters.set(grid, state);
    }
    return state;
  }

  private applyStatusTransition(state: GridMeterState, grid: UtilityGridKind): void {
    const { status } = resolveGridStatus(state, UTILITY_GRID_SUBSTATIONS[grid]);
    if (status === 'BROWNOUT_FAILOVER' && state.lastStatus !== 'BROWNOUT_FAILOVER') {
      state.failoverCount += 1;
    }
    state.lastStatus = status;
  }

  /**
   * Records utility consumption against `(workspaceId, grid)` and evaluates brownout failover.
   */
  recordDraw(input: RecordUtilityDrawInput): UtilityGridSnapshot {
    const workspaceId = validateWorkspaceId(input.workspaceId);
    const grid = UtilityGridKindSchema.parse(input.grid);
    const units = validateNonNegativeFinite(input.units, 'units');
    const quotaCap = validateNonNegativeFinite(input.quotaCap, 'quotaCap');

    const state = this.getOrCreateState(workspaceId, grid, quotaCap);
    state.usedUnits += units;
    state.quotaCap = quotaCap;
    state.updatedAtMs = this.nowMs();
    this.applyStatusTransition(state, grid);

    return toSnapshot(workspaceId, grid, state);
  }

  /**
   * Updates substation availability for a workspace grid, enabling failover or degraded reporting.
   */
  setGridHealth(
    workspaceId: string,
    grid: UtilityGridKind,
    health: UtilityGridHealthInput,
  ): UtilityGridSnapshot {
    const validWorkspaceId = validateWorkspaceId(workspaceId);
    const validGrid = UtilityGridKindSchema.parse(grid);
    const state = this.getOrCreateState(validWorkspaceId, validGrid);

    if (health.primaryHealthy !== undefined) {
      state.primaryHealthy = health.primaryHealthy;
    }
    if (health.backupHealthy !== undefined) {
      state.backupHealthy = health.backupHealthy;
    }
    state.updatedAtMs = this.nowMs();
    this.applyStatusTransition(state, validGrid);

    return toSnapshot(validWorkspaceId, validGrid, state);
  }

  /**
   * Returns the current snapshot for a single workspace utility grid without mutating usage.
   */
  getGridSnapshot(workspaceId: string, grid: UtilityGridKind): UtilityGridSnapshot {
    const validWorkspaceId = validateWorkspaceId(workspaceId);
    const validGrid = UtilityGridKindSchema.parse(grid);
    const state =
      this.meters.get(validWorkspaceId)?.get(validGrid) ??
      this.createInitialState(DEFAULT_QUOTA_CAP);

    return toSnapshot(validWorkspaceId, validGrid, state);
  }

  /**
   * Returns snapshots for all 4 civic utility grids for a workspace in canonical order.
   */
  getWorkspaceSnapshots(workspaceId: string): UtilityGridSnapshot[] {
    const validWorkspaceId = validateWorkspaceId(workspaceId);
    return UTILITY_GRID_KINDS.map((grid) => this.getGridSnapshot(validWorkspaceId, grid));
  }

  /**
   * Resets accumulated meter draw for a single grid or all grids in a workspace.
   */
  resetMeter(workspaceId: string, grid?: UtilityGridKind): void {
    const validWorkspaceId = validateWorkspaceId(workspaceId);
    const workspaceMeters = this.meters.get(validWorkspaceId);
    if (!workspaceMeters) {
      return;
    }

    const targets = grid ? [UtilityGridKindSchema.parse(grid)] : UTILITY_GRID_KINDS;
    for (const target of targets) {
      const state = workspaceMeters.get(target);
      if (!state) {
        continue;
      }
      state.usedUnits = 0;
      state.updatedAtMs = this.nowMs();
      this.applyStatusTransition(state, target);
    }
  }
}

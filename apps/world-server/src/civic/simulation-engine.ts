import {
  DELIVERABLE_STAGES,
  TRANSIT_MODES,
  type DeliverableBottleneckAlert,
  type DeliverableRecord,
  type DeliverableStage,
  type MetroTramState,
  type PneumaticCapsuleState,
  type TelemetryWeather,
  type TransitMode,
  type VerticalStratum,
} from '@botworld/shared';

export const WEATHER_ERROR_STORM_THRESHOLD = 0.20;
export const WEATHER_VELOCITY_SURGE_THRESHOLD = 1.35;
export const BOT_METRO_LOOP_PERIOD_MS = 45_000;
export const COURIER_DRONE_LOOP_PERIOD_MS = 30_000;
export const CAPSULE_FULL_TRAVERSAL_MS = 14_000;

/** Canonical vertical stratum assignment for each of the 5 civic transit modes. */
export const TRANSIT_MODE_STRATA: Record<TransitMode, VerticalStratum> = {
  WALKWAY_SKYBRIDGE: 'L0',
  BOT_METRO_RAIL: 'L+1',
  PNEUMATIC_CAPSULE_TUBE: 'L+1',
  COURIER_DRONE: 'L+2',
  INTERCITY_MCP_EXPRESS: 'L+2',
};

const WEATHER_DRONE_SPEED_MULTIPLIER: Record<TelemetryWeather, number> = {
  GOLDEN_TRADE_WINDS: 1.25,
  CLEAR: 1.0,
  RATE_LIMIT_STORM: 0.5,
};

const STAGE_INDEX_BY_NAME = new Map<DeliverableStage, number>(
  DELIVERABLE_STAGES.map((stage, index) => [stage, index]),
);

export interface TelemetrySignals {
  conversionVelocityRatio: number;
  upstreamErrorRate: number;
}

export interface CourierDroneState {
  droneId: string;
  routeName: string;
  stratum: VerticalStratum;
  progress01: number;
}

export interface TransitCorridorState {
  mode: TransitMode;
  stratum: VerticalStratum;
  activeUnits: number;
  headwayMs: number | null;
}

export interface CivicTickState {
  serverTimeMs: number;
  weather: TelemetryWeather;
  metroTrams: MetroTramState[];
  capsules: PneumaticCapsuleState[];
  bottlenecks: DeliverableBottleneckAlert[];
  courierDrones: CourierDroneState[];
  transitHeadwayMs: number;
  transitCorridors: TransitCorridorState[];
}

export interface CivicSimulationOptions {
  initialTimeMs?: number;
  metroLoopPeriodMs?: number;
}

interface ScheduledTramSpec {
  readonly tramId: string;
  readonly lineName: string;
  readonly stratum: VerticalStratum;
  readonly phaseOffset01: number;
}

interface TrackedCapsule {
  readonly deliverableCode: string;
  stage: DeliverableStage;
  stratum: VerticalStratum;
  progress01: number;
  targetProgress01: number;
  isBottlenecked: boolean;
}

interface TrackedDrone {
  readonly droneId: string;
  readonly routeName: string;
  readonly stratum: VerticalStratum;
  progress01: number;
}

const SCHEDULED_METRO_TRAMS: readonly ScheduledTramSpec[] = [
  {
    tramId: 'metro-tram-1',
    lineName: 'Civic Loop Line',
    stratum: 'L+1',
    phaseOffset01: 0.0,
  },
  {
    tramId: 'metro-tram-2',
    lineName: 'Civic Loop Line',
    stratum: 'L+1',
    phaseOffset01: 0.5,
  },
];

function validateNonNegativeFinite(value: number, fieldName: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${fieldName} must be a finite non-negative number`);
  }
  return value;
}

function wrapUnitPhase(value: number): number {
  const wrapped = ((value % 1) + 1) % 1;
  return wrapped >= 1 ? 0 : wrapped;
}

function computeStageProgress01(stage: DeliverableStage): number {
  const index = STAGE_INDEX_BY_NAME.get(stage) ?? 0;
  const maxIndex = Math.max(1, DELIVERABLE_STAGES.length - 1);
  return index / maxIndex;
}

function advanceTowardTarget(current: number, target: number, maxStep: number): number {
  const delta = target - current;
  if (Math.abs(delta) <= maxStep) {
    return target;
  }
  return current + Math.sign(delta) * maxStep;
}

/**
 * Maps live conversion velocity and upstream error telemetry to canonical TelemetryWeather.
 */
export function deriveTelemetryWeather(signals: TelemetrySignals): TelemetryWeather {
  const errorRate = validateNonNegativeFinite(signals.upstreamErrorRate, 'upstreamErrorRate');
  const velocityRatio = validateNonNegativeFinite(
    signals.conversionVelocityRatio,
    'conversionVelocityRatio',
  );

  if (errorRate >= WEATHER_ERROR_STORM_THRESHOLD) {
    return 'RATE_LIMIT_STORM';
  }
  if (velocityRatio >= WEATHER_VELOCITY_SURGE_THRESHOLD) {
    return 'GOLDEN_TRADE_WINDS';
  }
  return 'CLEAR';
}

/**
 * Authoritative civic world simulation ticking telemetry weather, elevated L+1 Bot Metro
 * trams, L+1 pneumatic deliverable capsules, and L+2 courier drone transit.
 */
export class CivicSimulationEngine {
  private serverTimeMs: number;
  private elapsedMs = 0;
  private readonly metroLoopPeriodMs: number;
  private readonly capsules = new Map<string, TrackedCapsule>();
  private bottlenecks: DeliverableBottleneckAlert[] = [];
  private readonly courierDrones: TrackedDrone[] = [
    {
      droneId: 'courier-drone-1',
      routeName: 'Frontier Express Corridor',
      stratum: TRANSIT_MODE_STRATA.COURIER_DRONE,
      progress01: 0.0,
    },
  ];

  constructor(options: CivicSimulationOptions = {}) {
    this.serverTimeMs = validateNonNegativeFinite(options.initialTimeMs ?? 0, 'initialTimeMs');
    const period = options.metroLoopPeriodMs ?? BOT_METRO_LOOP_PERIOD_MS;
    if (!Number.isFinite(period) || period <= 0) {
      throw new RangeError('metroLoopPeriodMs must be a positive finite number');
    }
    this.metroLoopPeriodMs = period;
  }

  /**
   * Synchronizes active deliverables and bottleneck alerts into the L+1 pneumatic tube simulation.
   */
  syncDeliverables(
    deliverables: ReadonlyArray<Pick<DeliverableRecord, 'code' | 'stage'>>,
    bottlenecks: ReadonlyArray<DeliverableBottleneckAlert> = [],
  ): void {
    const bottleneckedCodes = new Set(bottlenecks.map((alert) => alert.deliverableCode));
    const nextCapsules = new Map<string, TrackedCapsule>();

    for (const item of deliverables) {
      const targetProgress01 = computeStageProgress01(item.stage);
      const existing = this.capsules.get(item.code);
      nextCapsules.set(item.code, {
        deliverableCode: item.code,
        stage: item.stage,
        stratum: TRANSIT_MODE_STRATA.PNEUMATIC_CAPSULE_TUBE,
        // Preserve current capsule position across stage updates so stepTick interpolates smoothly.
        progress01: existing ? existing.progress01 : targetProgress01,
        targetProgress01,
        isBottlenecked: bottleneckedCodes.has(item.code),
      });
    }

    this.capsules.clear();
    for (const [code, capsule] of nextCapsules) {
      this.capsules.set(code, capsule);
    }
    this.bottlenecks = bottlenecks.map((alert) => ({ ...alert }));
  }

  /**
   * Advances simulation physics by `dtMs` and returns an authoritative civic tick snapshot.
   */
  stepTick(dtMs: number, signals: TelemetrySignals): CivicTickState {
    const validDtMs = validateNonNegativeFinite(dtMs, 'dtMs');
    const weather = deriveTelemetryWeather(signals);

    this.elapsedMs += validDtMs;
    this.serverTimeMs += validDtMs;

    // Derive metro phase directly from total elapsedMs to prevent floating-point drift over long runs.
    const cycleProgress01 = (this.elapsedMs % this.metroLoopPeriodMs) / this.metroLoopPeriodMs;
    const metroTrams: MetroTramState[] = SCHEDULED_METRO_TRAMS.map((tram) => ({
      tramId: tram.tramId,
      lineName: tram.lineName,
      stratum: tram.stratum,
      progress01: wrapUnitPhase(tram.phaseOffset01 + cycleProgress01),
    }));

    const maxCapsuleStep = validDtMs / CAPSULE_FULL_TRAVERSAL_MS;
    const capsules: PneumaticCapsuleState[] = [];
    for (const capsule of this.capsules.values()) {
      if (!capsule.isBottlenecked && maxCapsuleStep > 0) {
        capsule.progress01 = advanceTowardTarget(
          capsule.progress01,
          capsule.targetProgress01,
          maxCapsuleStep,
        );
      }
      capsules.push({
        deliverableCode: capsule.deliverableCode,
        stage: capsule.stage,
        stratum: capsule.stratum,
        progress01: capsule.progress01,
        isBottlenecked: capsule.isBottlenecked,
      });
    }

    const droneDelta =
      (validDtMs / COURIER_DRONE_LOOP_PERIOD_MS) * WEATHER_DRONE_SPEED_MULTIPLIER[weather];
    const courierDrones: CourierDroneState[] = this.courierDrones.map((drone) => {
      drone.progress01 = wrapUnitPhase(drone.progress01 + droneDelta);
      return {
        droneId: drone.droneId,
        routeName: drone.routeName,
        stratum: drone.stratum,
        progress01: drone.progress01,
      };
    });

    const transitHeadwayMs = this.metroLoopPeriodMs / SCHEDULED_METRO_TRAMS.length;
    const transitCorridors = this.buildTransitCorridors(
      metroTrams.length,
      capsules.length,
      courierDrones.length,
      transitHeadwayMs,
    );

    return {
      serverTimeMs: this.serverTimeMs,
      weather,
      metroTrams,
      capsules,
      bottlenecks: this.bottlenecks.map((alert) => ({ ...alert })),
      courierDrones,
      transitHeadwayMs,
      transitCorridors,
    };
  }

  private buildTransitCorridors(
    tramCount: number,
    capsuleCount: number,
    droneCount: number,
    metroHeadwayMs: number,
  ): TransitCorridorState[] {
    const unitCounts: Record<TransitMode, number> = {
      WALKWAY_SKYBRIDGE: 1,
      BOT_METRO_RAIL: tramCount,
      PNEUMATIC_CAPSULE_TUBE: capsuleCount,
      COURIER_DRONE: droneCount,
      INTERCITY_MCP_EXPRESS: 1,
    };
    const headways: Record<TransitMode, number | null> = {
      WALKWAY_SKYBRIDGE: null,
      BOT_METRO_RAIL: metroHeadwayMs,
      PNEUMATIC_CAPSULE_TUBE: null,
      COURIER_DRONE: COURIER_DRONE_LOOP_PERIOD_MS,
      INTERCITY_MCP_EXPRESS: null,
    };

    return TRANSIT_MODES.map((mode) => ({
      mode,
      stratum: TRANSIT_MODE_STRATA[mode],
      activeUnits: unitCounts[mode],
      headwayMs: headways[mode],
    }));
  }
}

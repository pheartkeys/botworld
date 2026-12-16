import { describe, expect, it } from 'vitest';
import {
  ServerWorldFrameSchema,
  TRANSIT_MODES,
  UTILITY_GRID_KINDS,
} from '@botworld/shared';
import { UtilityGridService } from '../src/civic/utility-grid.js';
import {
  BOT_METRO_LOOP_PERIOD_MS,
  CivicSimulationEngine,
  TRANSIT_MODE_STRATA,
} from '../src/civic/simulation-engine.js';

describe('Civic Utility Grids & Simulation Physics', () => {
  it('switches COMPUTE_POWER to backup substation on brownout when subscription quota reaches cap', () => {
    const grid = new UtilityGridService();
    const ok = grid.recordDraw({
      workspaceId: 'ws-1',
      grid: 'COMPUTE_POWER',
      units: 60,
      quotaCap: 100,
    });
    expect(ok.status).toBe('NOMINAL');
    expect(ok.activeSubstation).toBe('PRIMARY_RUNNER_SUBSCRIPTIONS');
    expect(ok.usedUnits).toBe(60);
    expect(ok.remainingUnits).toBe(40);
    expect(ok.failoverCount).toBe(0);

    const failover = grid.recordDraw({
      workspaceId: 'ws-1',
      grid: 'COMPUTE_POWER',
      units: 45,
      quotaCap: 100,
    });
    expect(failover.status).toBe('BROWNOUT_FAILOVER');
    expect(failover.activeSubstation).toBe('OLLAMA_OR_BYOK_BACKUP');
    expect(failover.usedUnits).toBe(105);
    expect(failover.remainingUnits).toBe(0);
    expect(failover.failoverCount).toBe(1);
  });

  it('derives TelemetryWeather from live platform signals and advances Bot Metro trams on L+1', () => {
    const sim = new CivicSimulationEngine();
    const surge = sim.stepTick(1000, {
      conversionVelocityRatio: 1.6,
      upstreamErrorRate: 0.01,
    });
    expect(surge.weather).toBe('GOLDEN_TRADE_WINDS');
    expect(surge.metroTrams[0].stratum).toBe('L+1');
    expect(surge.metroTrams[0].progress01).toBeGreaterThan(0);

    const storm = sim.stepTick(1000, {
      conversionVelocityRatio: 1.0,
      upstreamErrorRate: 0.3,
    });
    expect(storm.weather).toBe('RATE_LIMIT_STORM');
  });

  it('meters all 4 utility grids per workspace, handles exact cap boundary, DEGRADED backup loss, and resets', () => {
    const grid = new UtilityGridService(() => 42_000);

    // Exact cap hit triggers brownout failover across all 4 grids while isolating workspaces
    for (const kind of UTILITY_GRID_KINDS) {
      const snap = grid.recordDraw({
        workspaceId: 'ws-alpha',
        grid: kind,
        units: 100,
        quotaCap: 100,
      });
      expect(snap.status).toBe('BROWNOUT_FAILOVER');
      expect(snap.stratum).toBe('L-1');
      expect(snap.updatedAtMs).toBe(42_000);
      expect(snap.activeSubstation).not.toBe(snap.primarySubstation);
      expect(snap.activeSubstation).toBe(snap.backupSubstation);
    }

    // Separate workspace remains unaffected and NOMINAL across all 4 grids
    const betaSnapshots = grid.getWorkspaceSnapshots('ws-beta');
    expect(betaSnapshots).toHaveLength(4);
    for (const snap of betaSnapshots) {
      expect(snap.status).toBe('NOMINAL');
      expect(snap.usedUnits).toBe(0);
      expect(snap.activeSubstation).toBe(snap.primarySubstation);
    }

    // If backup substation also fails during brownout, grid transitions to DEGRADED
    const degraded = grid.setGridHealth('ws-alpha', 'CONTEXT_FIBER', {
      backupHealthy: false,
    });
    expect(degraded.status).toBe('DEGRADED');

    // Quota meter reset restores NOMINAL on primary substation when primary is healthy
    grid.resetMeter('ws-alpha', 'COMPUTE_POWER');
    const restored = grid.getGridSnapshot('ws-alpha', 'COMPUTE_POWER');
    expect(restored.status).toBe('NOMINAL');
    expect(restored.usedUnits).toBe(0);
    expect(restored.activeSubstation).toBe('PRIMARY_RUNNER_SUBSCRIPTIONS');
  });

  it('validates utility draw inputs against invalid workspaceId, units, or quotaCap', () => {
    const grid = new UtilityGridService();
    expect(() =>
      grid.recordDraw({
        workspaceId: '   ',
        grid: 'COMPUTE_POWER',
        units: 10,
        quotaCap: 100,
      }),
    ).toThrow();
    expect(() =>
      grid.recordDraw({
        workspaceId: 'ws-1',
        grid: 'COMPUTE_POWER',
        units: -5,
        quotaCap: 100,
      }),
    ).toThrow();
    expect(() =>
      grid.recordDraw({
        workspaceId: 'ws-1',
        grid: 'MEMORY_WATERWORKS',
        units: 10,
        quotaCap: Number.NaN,
      }),
    ).toThrow();
  });

  it('maintains 0.0 and 0.5 Bot Metro phase offsets across 45s loop wrap and pins weather thresholds', () => {
    const sim = new CivicSimulationEngine();

    // At t=0: phase offsets are 0.0 and 0.5
    const t0 = sim.stepTick(0, {
      conversionVelocityRatio: 1.34,
      upstreamErrorRate: 0.19,
    });
    expect(t0.weather).toBe('CLEAR');
    expect(t0.metroTrams).toHaveLength(2);
    expect(t0.metroTrams[0].progress01).toBeCloseTo(0.0, 6);
    expect(t0.metroTrams[1].progress01).toBeCloseTo(0.5, 6);
    expect(t0.transitHeadwayMs).toBe(BOT_METRO_LOOP_PERIOD_MS / 2);

    // At half period (22.5s): trams swap positions; rate limit threshold (>= 0.20) overrides velocity (>= 1.35)
    const half = sim.stepTick(BOT_METRO_LOOP_PERIOD_MS / 2, {
      conversionVelocityRatio: 2.0,
      upstreamErrorRate: 0.2,
    });
    expect(half.weather).toBe('RATE_LIMIT_STORM');
    expect(half.metroTrams[0].progress01).toBeCloseTo(0.5, 6);
    expect(half.metroTrams[1].progress01).toBeCloseTo(0.0, 6);

    // Full period wrap (another 22.5s = 45s total): back to 0.0 and 0.5, velocity exact 1.35 -> GOLDEN_TRADE_WINDS
    const full = sim.stepTick(BOT_METRO_LOOP_PERIOD_MS / 2, {
      conversionVelocityRatio: 1.35,
      upstreamErrorRate: 0.0,
    });
    expect(full.weather).toBe('GOLDEN_TRADE_WINDS');
    expect(full.metroTrams[0].progress01).toBeCloseTo(0.0, 6);
    expect(full.metroTrams[1].progress01).toBeCloseTo(0.5, 6);
  });

  it('interpolates pneumatic capsules, pauses bottlenecked capsules, tracks all 5 transit strata, and emits valid civic_tick frames', () => {
    const sim = new CivicSimulationEngine({ initialTimeMs: 10_000 });

    sim.syncDeliverables(
      [
        { code: 'DLV-101', stage: 'BRIEFED' },
        { code: 'DLV-202', stage: 'POLICY_OR_HUMAN_REVIEW' },
      ],
      [
        {
          deliverableCode: 'DLV-202',
          stage: 'POLICY_OR_HUMAN_REVIEW',
          queueWaitMs: 720_000,
        },
      ],
    );

    // Advance DLV-101 from BRIEFED to IN_PRODUCTION so it interpolates forward on ticks,
    // while DLV-202 stays bottlenecked and frozen in its queue.
    sim.syncDeliverables(
      [
        { code: 'DLV-101', stage: 'IN_PRODUCTION' },
        { code: 'DLV-202', stage: 'POLICY_OR_HUMAN_REVIEW' },
      ],
      [
        {
          deliverableCode: 'DLV-202',
          stage: 'POLICY_OR_HUMAN_REVIEW',
          queueWaitMs: 780_000,
        },
      ],
    );

    const tick1 = sim.stepTick(500, {
      conversionVelocityRatio: 1.1,
      upstreamErrorRate: 0.02,
    });
    const c101 = tick1.capsules.find((c) => c.deliverableCode === 'DLV-101');
    const c202 = tick1.capsules.find((c) => c.deliverableCode === 'DLV-202');
    expect(c101).toBeDefined();
    expect(c101?.stratum).toBe('L+1');
    expect(c101?.isBottlenecked).toBe(false);
    expect(c101?.progress01).toBeGreaterThan(0);

    expect(c202).toBeDefined();
    expect(c202?.isBottlenecked).toBe(true);
    const frozenProgress = c202?.progress01;

    const tick2 = sim.stepTick(2_000, {
      conversionVelocityRatio: 1.1,
      upstreamErrorRate: 0.02,
    });
    const c101After = tick2.capsules.find((c) => c.deliverableCode === 'DLV-101');
    const c202After = tick2.capsules.find((c) => c.deliverableCode === 'DLV-202');
    expect(c101After!.progress01).toBeGreaterThan(c101!.progress01);
    expect(c202After!.progress01).toBe(frozenProgress);

    // Covers all 5 canonical TransitModes with strata mapping
    expect(tick2.transitCorridors.map((c) => c.mode)).toEqual([...TRANSIT_MODES]);
    expect(TRANSIT_MODE_STRATA.COURIER_DRONE).toBe('L+2');
    expect(TRANSIT_MODE_STRATA.WALKWAY_SKYBRIDGE).toBe('L0');

    // Output aligns strictly with ServerWorldFrameSchema civic_tick
    const parsedFrame = ServerWorldFrameSchema.parse({
      type: 'civic_tick',
      serverTimeMs: tick2.serverTimeMs,
      weather: tick2.weather,
      metroTrams: tick2.metroTrams,
      capsules: tick2.capsules,
      bottlenecks: tick2.bottlenecks,
    });
    expect(parsedFrame.type).toBe('civic_tick');
  });
});

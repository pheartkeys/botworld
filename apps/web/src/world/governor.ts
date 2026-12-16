/** Default maximum clamped frame delta (ms) on tab resume or render stalls. */
export const MAX_FRAME_DT_MS = 100;

/** Exclusive per-view draw-call ceiling enforced by BotWorld's scene budget. */
export const MAX_DRAW_CALL_BUDGET = 150;

/** Frame delta threshold (ms) above which active 60 FPS steps down to 30 FPS. */
const HIGH_FPS_MAX_DT_MS = 40;

export type TargetFps = 60 | 30 | 10;
export type QualityTier = 'high' | 'medium' | 'low';

export interface FrameSampleInput {
  rawDtMs: number;
  isCameraMoving: boolean;
  isTabHidden: boolean;
  drawCalls: number;
}

export interface FrameSampleOutput {
  clampedDtMs: number;
  targetFps: TargetFps;
  qualityTier: QualityTier;
  withinDrawCallBudget: boolean;
}

export interface FrameQualityGovernorOptions {
  maxDtMs?: number;
  maxDrawCallsExclusive?: number;
}

/**
 * Adaptive 60 / 30 / 10 FPS frame governor that clamps tab-resume delta spikes
 * and monitors the `< 150` draw-call rendering budget.
 */
export class FrameQualityGovernor {
  private readonly maxDtMs: number;
  private readonly maxDrawCallsExclusive: number;
  private lastSample: FrameSampleOutput | null = null;

  constructor(options: FrameQualityGovernorOptions = {}) {
    this.maxDtMs = options.maxDtMs ?? MAX_FRAME_DT_MS;
    this.maxDrawCallsExclusive = options.maxDrawCallsExclusive ?? MAX_DRAW_CALL_BUDGET;
  }

  /**
   * Samples current frame telemetry and returns a clamped simulation delta,
   * adaptive target framerate (`60 | 30 | 10`), quality tier, and budget flag.
   */
  sampleFrame(input: FrameSampleInput): FrameSampleOutput {
    const clampedDtMs =
      Number.isFinite(input.rawDtMs) && input.rawDtMs > 0
        ? Math.min(input.rawDtMs, this.maxDtMs)
        : 0;

    const withinDrawCallBudget =
      Number.isFinite(input.drawCalls) &&
      input.drawCalls >= 0 &&
      input.drawCalls < this.maxDrawCallsExclusive;

    let targetFps: TargetFps;
    let qualityTier: QualityTier;

    if (input.isTabHidden) {
      targetFps = 10;
      qualityTier = 'low';
    } else if (
      input.isCameraMoving &&
      withinDrawCallBudget &&
      clampedDtMs <= HIGH_FPS_MAX_DT_MS
    ) {
      targetFps = 60;
      qualityTier = 'high';
    } else {
      targetFps = 30;
      qualityTier = 'medium';
    }

    const output: FrameSampleOutput = {
      clampedDtMs,
      targetFps,
      qualityTier,
      withinDrawCallBudget,
    };
    this.lastSample = output;
    return output;
  }

  /** Returns the most recent frame governor sample, if any. */
  getLastSample(): FrameSampleOutput | null {
    return this.lastSample;
  }

  /** Returns the target frame interval in milliseconds for a governed FPS tier. */
  getTargetFrameIntervalMs(targetFps: TargetFps): number {
    return 1000 / targetFps;
  }
}

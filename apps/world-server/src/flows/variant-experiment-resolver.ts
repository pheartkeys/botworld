import { createHash } from 'node:crypto';
import type { ExperimentEvaluationReport } from '@botworld/a2ui';
import {
  FlowsRepo,
  withTenantContext,
  type DbClient,
  type DbPool,
} from '@botworld/db';
import type {
  FlowRunRecord,
  FlowVariant,
  FunnelVariantMetrics,
  ProcessVariantMetrics,
} from '@botworld/shared';
import {
  ApprovalRequired403Error,
  type GatekeeperService,
} from '../gatekeeper/gatekeeper-service.js';
import { FlowBlueprintServiceError } from './flow-blueprint-service.js';

export type { ExperimentEvaluationReport } from '@botworld/a2ui';

const DEFAULT_MIN_SAMPLE_SIZE = 30;
const DEFAULT_CONFIDENCE_THRESHOLD = 0.95;

export interface AssignStickyVariantInput {
  experimentId: string;
  subjectKey: string;
  variants: Array<{ id: string; trafficWeightBps: number }>;
}

export interface EvaluateExperimentInput {
  blueprintId: string;
  minSampleSizePerVariant?: number;
  confidenceThreshold?: number;
}

export interface PromoteWinningVariantInput {
  workspaceId: string;
  actorOccupantId: string;
  blueprintId: string;
  winningVariantId: string;
  approvalGrantId?: string;
  nowMs?: number;
}

export interface RecordExperimentOutcomeInput {
  workspaceId: string;
  blueprintId: string;
  variantId?: string;
  subjectKey: string;
  actorOccupantId?: string;
  cycleTimeMs?: number;
  queueWaitMs?: number;
  reworkCount?: number;
  slaMet?: boolean;
  converted?: boolean;
  revenueCents?: number;
  deliverableCode?: string;
  nowMs?: number;
}

export interface DeclareExperimentWinnerInput {
  blueprintId: string;
  workspaceId?: string;
  actorOccupantId?: string;
  minSampleSizePerVariant?: number;
  confidenceThreshold?: number;
  promoteIfReady?: boolean;
  approvalGrantId?: string;
  nowMs?: number;
}

export interface DeclareExperimentWinnerResult {
  winningVariantId?: string;
  metricLiftPct: number;
  report: ExperimentEvaluationReport;
}

export interface VariantExperimentResolverOptions {
  dbPool?: DbPool;
}

interface InternalVariantStats {
  variant: FlowVariant;
  sampleSize: number;
  conversions: number;
  totalRevenueCents: number;
  cvr: number;
  aovCents: number;
  meanCycleTimeMs: number;
  meanQueueWaitMs: number;
  meanLeadTimeMs: number;
  reworkRate: number;
  slaHitRate: number;
  slaHits: number;
  leadTimesMs: number[];
  revenuesCents: number[];
  funnelMetrics: FunnelVariantMetrics;
  processMetrics: ProcessVariantMetrics;
}

function isDbClient(candidate: unknown): candidate is DbClient {
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    'query' in candidate &&
    typeof (candidate as { query: unknown }).query === 'function'
  );
}

/**
 * Abramowitz & Stegun 7.1.26 rational approximation for `erf(x)` (max error 1.5e-7).
 */
function erfApprox(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const poly =
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) *
      t +
      0.254829592) *
      t);
  const y = 1 - poly * Math.exp(-ax * ax);
  return sign * y;
}

function twoSidedNormalConfidence(zAbs: number): number {
  if (!Number.isFinite(zAbs) || zAbs <= 0) {
    return 0;
  }
  const conf = erfApprox(zAbs / Math.SQRT2);
  return Math.max(0, Math.min(1, conf));
}

function twoProportionConfidence(
  k1: number,
  n1: number,
  k2: number,
  n2: number,
): number {
  if (n1 <= 0 || n2 <= 0) {
    return 0;
  }
  const p1 = k1 / n1;
  const p2 = k2 / n2;
  const pPool = (k1 + k2) / (n1 + n2);
  const variance = pPool * (1 - pPool) * (1 / n1 + 1 / n2);
  if (variance <= 0) {
    return 0;
  }
  const zAbs = Math.abs(p1 - p2) / Math.sqrt(variance);
  return twoSidedNormalConfidence(zAbs);
}

function computeSampleStats(values: number[]): {
  mean: number;
  variance: number;
} {
  const n = values.length;
  if (n === 0) {
    return { mean: 0, variance: 0 };
  }
  let sum = 0;
  for (const v of values) {
    sum += v;
  }
  const mean = sum / n;
  if (n < 2) {
    return { mean, variance: 0 };
  }
  let sqDiff = 0;
  for (const v of values) {
    const diff = v - mean;
    sqDiff += diff * diff;
  }
  return { mean, variance: sqDiff / (n - 1) };
}

function welchTConfidence(groupA: number[], groupB: number[]): number {
  const n1 = groupA.length;
  const n2 = groupB.length;
  if (n1 < 2 || n2 < 2) {
    return 0;
  }
  const s1 = computeSampleStats(groupA);
  const s2 = computeSampleStats(groupB);
  const seSq = s1.variance / n1 + s2.variance / n2;
  if (seSq <= 0) {
    return s1.mean === s2.mean ? 0 : 1;
  }
  const tAbs = Math.abs(s1.mean - s2.mean) / Math.sqrt(seSq);
  return twoSidedNormalConfidence(tAbs);
}

function buildVariantStats(
  variant: FlowVariant,
  runs: FlowRunRecord[],
): InternalVariantStats {
  const sampleSize = runs.length;
  let conversions = 0;
  let totalRevenueCents = 0;
  let totalCycleTimeMs = 0;
  let totalQueueWaitMs = 0;
  let reworkedRuns = 0;
  let slaHits = 0;
  const leadTimesMs: number[] = [];
  const revenuesCents: number[] = [];

  for (const run of runs) {
    if (run.converted) {
      conversions += 1;
    }
    totalRevenueCents += run.revenueCents;
    totalCycleTimeMs += run.cycleTimeMs;
    totalQueueWaitMs += run.queueWaitMs;
    if (run.reworkCount > 0) {
      reworkedRuns += 1;
    }
    if (run.slaMet) {
      slaHits += 1;
    }
    leadTimesMs.push(run.cycleTimeMs + run.queueWaitMs);
    revenuesCents.push(run.revenueCents);
  }

  const cvr = sampleSize > 0 ? conversions / sampleSize : 0;
  const aovCents =
    conversions > 0 ? Math.round(totalRevenueCents / conversions) : 0;
  const meanCycleTimeMs = sampleSize > 0 ? totalCycleTimeMs / sampleSize : 0;
  const meanQueueWaitMs = sampleSize > 0 ? totalQueueWaitMs / sampleSize : 0;
  const meanLeadTimeMs = meanCycleTimeMs + meanQueueWaitMs;
  const reworkRate = sampleSize > 0 ? reworkedRuns / sampleSize : 0;
  const slaHitRate = sampleSize > 0 ? slaHits / sampleSize : 0;

  return {
    variant,
    sampleSize,
    conversions,
    totalRevenueCents,
    cvr,
    aovCents,
    meanCycleTimeMs,
    meanQueueWaitMs,
    meanLeadTimeMs,
    reworkRate,
    slaHitRate,
    slaHits,
    leadTimesMs,
    revenuesCents,
    funnelMetrics: {
      cvr,
      aovCents,
      conversions,
      totalRevenueCents,
    },
    processMetrics: {
      meanCycleTimeMs,
      meanQueueWaitMs,
      reworkRate,
      slaHitRate,
    },
  };
}

/**
 * Symmetrical statistical A/B experimentation engine scoring:
 * - `SALES_FUNNEL`: `CVR` (two-proportion z-test) + `AOV` tie-breaker
 * - `OPERATIONAL_PROCESS` & `HYBRID_VALUE_STREAM`: `sla_hit_rate` (two-proportion z-test) +
 *   Welch's t-test on total lead time (`cycle_time_ms + queue_wait_ms`)
 */
export class VariantExperimentResolver {
  private readonly dbPool?: DbPool;

  constructor(
    private readonly gatekeeper: GatekeeperService,
    options: VariantExperimentResolverOptions = {},
  ) {
    this.dbPool = options.dbPool;
    this.recordOutcome = this.recordOutcome.bind(this);
    this.declareWinner = this.declareWinner.bind(this);
  }

  assignStickyVariant(input: AssignStickyVariantInput): string {
    const experimentId = input.experimentId.trim();
    const subjectKey = input.subjectKey.trim();
    if (!experimentId || !subjectKey) {
      throw new FlowBlueprintServiceError(
        'assignStickyVariant requires non-empty experimentId and subjectKey',
        'INVALID_STICKY_ASSIGNMENT_INPUT',
        400,
      );
    }
    if (!Array.isArray(input.variants) || input.variants.length === 0) {
      throw new FlowBlueprintServiceError(
        'assignStickyVariant requires at least one variant',
        'INVALID_STICKY_ASSIGNMENT_INPUT',
        400,
      );
    }

    let totalWeight = 0;
    for (const v of input.variants) {
      if (!Number.isInteger(v.trafficWeightBps) || v.trafficWeightBps < 0) {
        throw new FlowBlueprintServiceError(
          `Variant "${v.id}" trafficWeightBps must be a non-negative integer`,
          'INVALID_TRAFFIC_WEIGHT',
          400,
        );
      }
      totalWeight += v.trafficWeightBps;
    }
    if (totalWeight <= 0) {
      throw new FlowBlueprintServiceError(
        'Experiment variants must have positive cumulative trafficWeightBps',
        'INVALID_TRAFFIC_WEIGHT',
        400,
      );
    }

    const digest = createHash('sha256')
      .update(`${experimentId}:${subjectKey}`)
      .digest();
    const bucket = digest.readUInt32BE(0) % totalWeight;

    let cumulative = 0;
    for (const variant of input.variants) {
      if (variant.trafficWeightBps <= 0) {
        continue;
      }
      cumulative += variant.trafficWeightBps;
      if (bucket < cumulative) {
        return variant.id;
      }
    }

    return input.variants[input.variants.length - 1].id;
  }

  async evaluateExperiment(
    tx: DbClient,
    input: EvaluateExperimentInput,
  ): Promise<ExperimentEvaluationReport> {
    const blueprint = await FlowsRepo.getBlueprintById(tx, input.blueprintId);
    if (!blueprint) {
      throw new FlowBlueprintServiceError(
        `FlowBlueprint ${input.blueprintId} not found`,
        'FLOW_BLUEPRINT_NOT_FOUND',
        404,
      );
    }

    const minSampleSize = input.minSampleSizePerVariant ?? DEFAULT_MIN_SAMPLE_SIZE;
    const confidenceThreshold =
      input.confidenceThreshold ?? DEFAULT_CONFIDENCE_THRESHOLD;

    if (!Number.isInteger(minSampleSize) || minSampleSize < 1) {
      throw new FlowBlueprintServiceError(
        'minSampleSizePerVariant must be a positive integer',
        'INVALID_EXPERIMENT_THRESHOLD',
        400,
      );
    }
    if (
      !Number.isFinite(confidenceThreshold) ||
      confidenceThreshold <= 0 ||
      confidenceThreshold >= 1
    ) {
      throw new FlowBlueprintServiceError(
        'confidenceThreshold must be between 0 and 1',
        'INVALID_EXPERIMENT_THRESHOLD',
        400,
      );
    }

    const [variants, runs] = await Promise.all([
      FlowsRepo.listVariants(tx, blueprint.id),
      FlowsRepo.listFlowRunsByBlueprint(tx, blueprint.id),
    ]);

    const runsByVariant = new Map<string, FlowRunRecord[]>();
    for (const v of variants) {
      runsByVariant.set(v.id, []);
    }
    for (const run of runs) {
      const bucket = runsByVariant.get(run.variantId);
      if (bucket) {
        bucket.push(run);
      } else {
        runsByVariant.set(run.variantId, [run]);
      }
    }

    const statsList = variants.map((v) =>
      buildVariantStats(v, runsByVariant.get(v.id) ?? []),
    );

    const activeCandidates = statsList.filter(
      (s) => s.variant.trafficWeightBps > 0,
    );
    const activeStats = activeCandidates.length > 0 ? activeCandidates : statsList;

    const reportVariants = statsList.map((s) => ({
      variantId: s.variant.id,
      name: s.variant.name,
      sampleSize: s.sampleSize,
      ...(blueprint.domain === 'SALES_FUNNEL' ||
      blueprint.domain === 'HYBRID_VALUE_STREAM'
        ? { funnelMetrics: s.funnelMetrics }
        : {}),
      ...(blueprint.domain === 'OPERATIONAL_PROCESS' ||
      blueprint.domain === 'HYBRID_VALUE_STREAM'
        ? { processMetrics: s.processMetrics }
        : {}),
    }));

    if (
      activeStats.length === 0 ||
      activeStats.some((s) => s.sampleSize < minSampleSize)
    ) {
      return {
        blueprintId: blueprint.id,
        domain: blueprint.domain,
        title: blueprint.title,
        recommendation: 'COLLECTING_SAMPLE',
        confidence01: 0,
        variants: reportVariants,
      };
    }

    if (activeStats.length < 2) {
      return {
        blueprintId: blueprint.id,
        domain: blueprint.domain,
        title: blueprint.title,
        recommendation: 'INCONCLUSIVE',
        confidence01: 0,
        variants: reportVariants,
      };
    }

    const ranked = [...activeStats].sort((a, b) => {
      if (blueprint.domain === 'SALES_FUNNEL') {
        if (b.cvr !== a.cvr) return b.cvr - a.cvr;
        if (b.aovCents !== a.aovCents) return b.aovCents - a.aovCents;
        return b.totalRevenueCents - a.totalRevenueCents;
      }
      if (blueprint.domain === 'OPERATIONAL_PROCESS') {
        if (b.slaHitRate !== a.slaHitRate) return b.slaHitRate - a.slaHitRate;
        if (a.meanLeadTimeMs !== b.meanLeadTimeMs) {
          return a.meanLeadTimeMs - b.meanLeadTimeMs;
        }
        return a.reworkRate - b.reworkRate;
      }
      // HYBRID_VALUE_STREAM: conversion, SLA adherence, AOV, then lead time
      if (b.cvr !== a.cvr) return b.cvr - a.cvr;
      if (b.slaHitRate !== a.slaHitRate) return b.slaHitRate - a.slaHitRate;
      if (b.aovCents !== a.aovCents) return b.aovCents - a.aovCents;
      return a.meanLeadTimeMs - b.meanLeadTimeMs;
    });

    const top = ranked[0];
    const runnerUp = ranked[1];
    let confidence01 = 0;

    if (blueprint.domain === 'SALES_FUNNEL') {
      if (top.cvr > runnerUp.cvr) {
        confidence01 = twoProportionConfidence(
          top.conversions,
          top.sampleSize,
          runnerUp.conversions,
          runnerUp.sampleSize,
        );
      } else if (top.cvr === runnerUp.cvr && top.aovCents > runnerUp.aovCents) {
        confidence01 = welchTConfidence(top.revenuesCents, runnerUp.revenuesCents);
      }
    } else if (blueprint.domain === 'OPERATIONAL_PROCESS') {
      const slaConf = twoProportionConfidence(
        top.slaHits,
        top.sampleSize,
        runnerUp.slaHits,
        runnerUp.sampleSize,
      );
      const leadConf =
        top.meanLeadTimeMs < runnerUp.meanLeadTimeMs
          ? welchTConfidence(runnerUp.leadTimesMs, top.leadTimesMs)
          : 0;

      if (top.slaHitRate > runnerUp.slaHitRate) {
        confidence01 =
          top.meanLeadTimeMs <= runnerUp.meanLeadTimeMs
            ? Math.max(slaConf, leadConf)
            : slaConf;
      } else if (
        top.slaHitRate === runnerUp.slaHitRate &&
        top.meanLeadTimeMs < runnerUp.meanLeadTimeMs
      ) {
        confidence01 = leadConf;
      }
    } else {
      // HYBRID_VALUE_STREAM
      const cvrConf =
        top.cvr > runnerUp.cvr
          ? twoProportionConfidence(
              top.conversions,
              top.sampleSize,
              runnerUp.conversions,
              runnerUp.sampleSize,
            )
          : 0;
      const slaConf =
        top.slaHitRate > runnerUp.slaHitRate
          ? twoProportionConfidence(
              top.slaHits,
              top.sampleSize,
              runnerUp.slaHits,
              runnerUp.sampleSize,
            )
          : 0;
      const leadConf =
        top.meanLeadTimeMs < runnerUp.meanLeadTimeMs
          ? welchTConfidence(runnerUp.leadTimesMs, top.leadTimesMs)
          : 0;

      if (top.cvr > runnerUp.cvr) {
        confidence01 =
          top.slaHitRate >= runnerUp.slaHitRate
            ? Math.max(cvrConf, slaConf)
            : cvrConf;
      } else if (top.slaHitRate > runnerUp.slaHitRate) {
        confidence01 =
          top.meanLeadTimeMs <= runnerUp.meanLeadTimeMs
            ? Math.max(slaConf, leadConf)
            : slaConf;
      } else if (top.aovCents > runnerUp.aovCents) {
        confidence01 = welchTConfidence(top.revenuesCents, runnerUp.revenuesCents);
      } else if (top.meanLeadTimeMs < runnerUp.meanLeadTimeMs) {
        confidence01 = leadConf;
      }
    }

    if (confidence01 >= confidenceThreshold) {
      return {
        blueprintId: blueprint.id,
        domain: blueprint.domain,
        title: blueprint.title,
        recommendation: 'WINNER_READY',
        winningVariantId: top.variant.id,
        confidence01,
        variants: reportVariants,
      };
    }

    return {
      blueprintId: blueprint.id,
      domain: blueprint.domain,
      title: blueprint.title,
      recommendation: 'INCONCLUSIVE',
      confidence01,
      variants: reportVariants,
    };
  }

  async promoteWinningVariant(
    tx: DbClient,
    input: PromoteWinningVariantInput,
  ): Promise<{ promotedVariantId: string; shiftedTrafficWeightBps: 10_000 }> {
    const blueprint = await FlowsRepo.getBlueprintById(tx, input.blueprintId);
    if (!blueprint || blueprint.workspaceId !== input.workspaceId) {
      throw new FlowBlueprintServiceError(
        `FlowBlueprint ${input.blueprintId} not found in workspace`,
        'FLOW_BLUEPRINT_NOT_FOUND',
        404,
      );
    }

    const variants = await FlowsRepo.listVariants(tx, blueprint.id);
    const targetVariant = variants.find((v) => v.id === input.winningVariantId);
    if (!targetVariant) {
      throw new FlowBlueprintServiceError(
        `FlowVariant ${input.winningVariantId} not found on blueprint ${blueprint.id}`,
        'FLOW_VARIANT_NOT_FOUND',
        404,
      );
    }

    await this.gatekeeper.authorizeOrThrow(tx, {
      workspaceId: input.workspaceId,
      actorOccupantId: input.actorOccupantId,
      actionKey: 'Blueprint.PromoteVariant',
      spendCredits: 0,
      summary: `Promote winning variant "${targetVariant.name}" (${targetVariant.id}) to 100% traffic on ${blueprint.slug}`,
      ...(input.approvalGrantId ? { approvalGrantId: input.approvalGrantId } : {}),
      nowMs: input.nowMs ?? Date.now(),
    });

    await FlowsRepo.updateVariantTrafficWeights(tx, {
      blueprintId: blueprint.id,
      weights: variants.map((v) => ({
        variantId: v.id,
        trafficWeightBps: v.id === input.winningVariantId ? 10_000 : 0,
      })),
    });

    return {
      promotedVariantId: input.winningVariantId,
      shiftedTrafficWeightBps: 10_000,
    };
  }

  /**
   * Plan 5 `BmlCampaignOrchestrator` seam: records a measured field/operational outcome
   * against a blueprint variant (sticky-assigning if `variantId` is omitted).
   */
  recordOutcome(
    tx: DbClient,
    input: RecordExperimentOutcomeInput,
  ): Promise<FlowRunRecord>;
  recordOutcome(input: RecordExperimentOutcomeInput): Promise<FlowRunRecord>;
  async recordOutcome(
    txOrInput: DbClient | RecordExperimentOutcomeInput,
    maybeInput?: RecordExperimentOutcomeInput,
  ): Promise<FlowRunRecord> {
    if (isDbClient(txOrInput) && maybeInput !== undefined) {
      return this.recordOutcomeWithClient(txOrInput, maybeInput);
    }
    const input = txOrInput as RecordExperimentOutcomeInput;
    if (!this.dbPool) {
      throw new FlowBlueprintServiceError(
        'recordOutcome requires a DbClient transaction or configured dbPool',
        'FLOW_DB_CONTEXT_REQUIRED',
        400,
      );
    }
    return withTenantContext(
      this.dbPool,
      {
        workspaceId: input.workspaceId,
        occupantId: input.actorOccupantId,
      },
      (tx) => this.recordOutcomeWithClient(tx, input),
    );
  }

  private async recordOutcomeWithClient(
    tx: DbClient,
    input: RecordExperimentOutcomeInput,
  ): Promise<FlowRunRecord> {
    const blueprint = await FlowsRepo.getBlueprintById(tx, input.blueprintId);
    if (!blueprint || blueprint.workspaceId !== input.workspaceId) {
      throw new FlowBlueprintServiceError(
        `FlowBlueprint ${input.blueprintId} not found in workspace`,
        'FLOW_BLUEPRINT_NOT_FOUND',
        404,
      );
    }

    const variants = await FlowsRepo.listVariants(tx, blueprint.id);
    if (variants.length === 0) {
      throw new FlowBlueprintServiceError(
        `FlowBlueprint ${blueprint.id} has no variants`,
        'FLOW_VARIANT_NOT_FOUND',
        404,
      );
    }

    const resolvedVariantId =
      input.variantId ??
      this.assignStickyVariant({
        experimentId: blueprint.id,
        subjectKey: input.subjectKey,
        variants,
      });

    const cycleTimeMs = Math.max(0, Math.round(input.cycleTimeMs ?? 0));
    const queueWaitMs = Math.max(0, Math.round(input.queueWaitMs ?? 0));
    const reworkCount = Math.max(0, Math.round(input.reworkCount ?? 0));
    const slaMet =
      input.slaMet ??
      (blueprint.slaTargetMs !== undefined
        ? cycleTimeMs + queueWaitMs <= blueprint.slaTargetMs
        : true);

    return FlowsRepo.insertFlowRun(tx, {
      workspaceId: input.workspaceId,
      blueprintId: blueprint.id,
      variantId: resolvedVariantId,
      subjectKey: input.subjectKey,
      actorOccupantId: input.actorOccupantId ?? 'bml-orchestrator',
      cycleTimeMs,
      queueWaitMs,
      reworkCount,
      slaMet,
      converted: Boolean(input.converted),
      revenueCents: Math.max(0, Math.round(input.revenueCents ?? 0)),
      ...(input.deliverableCode ? { deliverableCode: input.deliverableCode } : {}),
      createdAtMs: input.nowMs ?? Date.now(),
    });
  }

  /**
   * Plan 5 `BmlCampaignOrchestrator` seam: evaluates experiment statistics, computes
   * relative metric lift percentage, and optionally promotes ready winners via Gatekeeper.
   */
  declareWinner(
    tx: DbClient,
    input: DeclareExperimentWinnerInput,
  ): Promise<DeclareExperimentWinnerResult>;
  declareWinner(
    input: DeclareExperimentWinnerInput,
  ): Promise<DeclareExperimentWinnerResult>;
  async declareWinner(
    txOrInput: DbClient | DeclareExperimentWinnerInput,
    maybeInput?: DeclareExperimentWinnerInput,
  ): Promise<DeclareExperimentWinnerResult> {
    if (isDbClient(txOrInput) && maybeInput !== undefined) {
      return this.declareWinnerWithClient(txOrInput, maybeInput);
    }
    const input = txOrInput as DeclareExperimentWinnerInput;
    if (!this.dbPool || !input.workspaceId) {
      throw new FlowBlueprintServiceError(
        'declareWinner requires a DbClient transaction or configured dbPool with workspaceId',
        'FLOW_DB_CONTEXT_REQUIRED',
        400,
      );
    }
    let pending403: unknown;
    const outcome = await withTenantContext(
      this.dbPool,
      {
        workspaceId: input.workspaceId,
        occupantId: input.actorOccupantId,
      },
      async (tx) => {
        try {
          return await this.declareWinnerWithClient(tx, input);
        } catch (err) {
          if (
            err instanceof ApprovalRequired403Error ||
            (err !== null &&
              typeof err === 'object' &&
              'statusCode' in err &&
              (err as { statusCode?: unknown }).statusCode === 403)
          ) {
            // Preserve the PENDING approval_requests row before rethrowing 403
            pending403 = err;
            return null;
          }
          throw err;
        }
      },
    );
    if (pending403 !== undefined) {
      throw pending403;
    }
    if (!outcome) {
      throw new FlowBlueprintServiceError(
        'Unexpected empty declareWinner outcome',
        'FLOW_EXPERIMENT_ERROR',
        500,
      );
    }
    return outcome;
  }

  private async declareWinnerWithClient(
    tx: DbClient,
    input: DeclareExperimentWinnerInput,
  ): Promise<DeclareExperimentWinnerResult> {
    const report = await this.evaluateExperiment(tx, {
      blueprintId: input.blueprintId,
      minSampleSizePerVariant: input.minSampleSizePerVariant,
      confidenceThreshold: input.confidenceThreshold,
    });

    let metricLiftPct = 0;
    if (report.recommendation === 'WINNER_READY' && report.winningVariantId) {
      const winner = report.variants.find(
        (v) => v.variantId === report.winningVariantId,
      );
      const baseline =
        report.variants.find((v) => v.variantId !== report.winningVariantId) ??
        winner;

      if (winner && baseline) {
        if (
          report.domain === 'SALES_FUNNEL' &&
          winner.funnelMetrics &&
          baseline.funnelMetrics
        ) {
          const baseCvr = baseline.funnelMetrics.cvr;
          if (baseCvr > 0) {
            metricLiftPct = Math.round(
              ((winner.funnelMetrics.cvr - baseCvr) / baseCvr) * 100,
            );
          } else if (winner.funnelMetrics.cvr > 0) {
            metricLiftPct = 100;
          }
        } else if (winner.processMetrics && baseline.processMetrics) {
          const baseLead =
            baseline.processMetrics.meanCycleTimeMs +
            baseline.processMetrics.meanQueueWaitMs;
          const winLead =
            winner.processMetrics.meanCycleTimeMs +
            winner.processMetrics.meanQueueWaitMs;
          if (baseLead > 0 && winLead < baseLead) {
            metricLiftPct = Math.round(((baseLead - winLead) / baseLead) * 100);
          } else if (baseline.processMetrics.slaHitRate > 0) {
            metricLiftPct = Math.round(
              ((winner.processMetrics.slaHitRate -
                baseline.processMetrics.slaHitRate) /
                baseline.processMetrics.slaHitRate) *
                100,
            );
          } else if (winner.processMetrics.slaHitRate > 0) {
            metricLiftPct = 100;
          }
        }
      }

      if (input.promoteIfReady && input.workspaceId && input.actorOccupantId) {
        await this.promoteWinningVariant(tx, {
          workspaceId: input.workspaceId,
          actorOccupantId: input.actorOccupantId,
          blueprintId: input.blueprintId,
          winningVariantId: report.winningVariantId,
          approvalGrantId: input.approvalGrantId,
          nowMs: input.nowMs ?? Date.now(),
        });
      }
    }

    return {
      ...(report.winningVariantId
        ? { winningVariantId: report.winningVariantId }
        : {}),
      metricLiftPct,
      report,
    };
  }
}

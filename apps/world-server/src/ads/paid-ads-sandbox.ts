/**
 * Phase-1 Paid Ads Sandbox Slot & `meta-ads-kit/proposal@1` Guarded Adapter.
 *
 * Analysis thresholds (`bleeders`, `winners`, `fatigued`) and the two-step
 * `propose -> confirm(plan_hash) -> apply` mutation safety contract are adapted
 * from `meta-ads-kit` (Copyright (c) 2026 Matt Berman, licensed under MIT).
 */

import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { compileAgentOutputToA2ui, type A2uiEnvelope } from '@botworld/a2ui';
import type { OccupantKind } from '@botworld/shared';

export const META_ADS_PROPOSAL_SCHEMA = 'meta-ads-kit/proposal@1' as const;
export const DEFAULT_PROPOSAL_TTL_MS = 30 * 60_000;

export const PAID_AD_ACTIONS = [
  'pause',
  'resume',
  'set-daily-budget',
  'create-ad',
  'swap-creative',
] as const;

export type PaidAdAction = (typeof PAID_AD_ACTIONS)[number];

export interface AdAnalysisThresholds {
  bleederSpendCents: number;
  bleederCtr: number;
  bleederFrequency: number;
  winnerMinSpendCents: number;
  winnerMinCtr: number;
  maxFrequency: number;
  targetCpaMultiplier: number;
  maxCpcCents: number;
  fatigueCtrDropRatio: number;
  fatigueCpcRiseRatio: number;
  maxBudgetChangePct: number;
}

export const DEFAULT_AD_THRESHOLDS: AdAnalysisThresholds = {
  bleederSpendCents: 1_000, // $10.00 floor (`bleeder_spend_threshold: 10`)
  bleederCtr: 0.01, // 1.0% (`bleeder_ctr_threshold: 1.0`)
  bleederFrequency: 3.5, // `bleeder_frequency_threshold: 3.5`
  winnerMinSpendCents: 1_000,
  winnerMinCtr: 0.01, // `min_ctr: 1.0`
  maxFrequency: 3.5, // `max_frequency: 3.5`
  targetCpaMultiplier: 1.5, // `cpa > target_cpa * 1.5`
  maxCpcCents: 250, // $2.50 (`max_cpc: 2.50`)
  fatigueCtrDropRatio: 0.2, // 20% (`fatigue_ctr_drop_pct: 20`)
  fatigueCpcRiseRatio: 0.15, // 15% (`fatigue_cpc_rise_pct: 15`)
  maxBudgetChangePct: 50, // `max_budget_change_pct: 50`
};

export interface AdCampaignSnapshot {
  adId: string;
  adName?: string;
  campaignId?: string;
  spendCents: number;
  ctr: number;
  frequency: number;
  cpaCents?: number;
  targetCpaCents?: number;
  peakCtr?: number;
  cpcCents?: number;
  firstDayCpcCents?: number;
  conversions?: number;
  days?: number;
}

export interface AdDiagnosticReport {
  bleeders: string[];
  winners: string[];
  fatigued: string[];
  bleederReasons: Record<string, string[]>;
}

export interface ProposeAdChangeInput {
  workspaceId: string;
  accountId: string;
  action: PaidAdAction;
  targetId: string;
  dailyBudgetDeltaCents: number;
  currentDailyBudgetCents?: number;
  allowLargeChange?: boolean;
  creativeId?: string;
  requestedByOccupantId?: string;
  deliverableCode?: string;
  nowMs?: number;
}

export interface PaidAdProposal {
  id: string;
  schema: typeof META_ADS_PROPOSAL_SCHEMA;
  workspaceId: string;
  accountId: string;
  action: PaidAdAction;
  targetId: string;
  dailyBudgetDeltaCents: number;
  initialStatus?: 'PAUSED';
  change: Record<string, unknown>;
  planHash: string;
  createdAtMs: number;
  expiresAtMs: number;
  a2uiCard: A2uiEnvelope[];
}

export interface ApplyPaidAdProposalInput {
  proposal: PaidAdProposal;
  confirmPlanHash: string;
  actorKind: OccupantKind;
  approvalGrantId?: string;
  enableLiveMutations?: boolean;
  nowMs: number;
}

export interface PaidAdApplyReceipt {
  proposalId: string;
  planHash: string;
  accountId: string;
  action: PaidAdAction;
  targetId: string;
  mode: 'SANDBOX' | 'LIVE';
  status: 'SIMULATED' | 'APPLIED';
  appliedAtMs: number;
}

export class PaidAdsGuardError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'PaidAdsGuardError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface PaidAdsSandboxAdapterDeps {
  enableLiveMutations?: boolean;
  thresholds?: Partial<AdAnalysisThresholds>;
  liveExecutor?: (proposal: PaidAdProposal) => Promise<void>;
  nowMs?: () => number;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
    .join(',')}}`;
}

function computeProposalPlanHash(
  proposalCore: {
    schema: typeof META_ADS_PROPOSAL_SCHEMA;
    workspaceId: string;
    accountId: string;
    action: PaidAdAction;
    targetId: string;
    dailyBudgetDeltaCents: number;
    initialStatus?: 'PAUSED';
    change: Record<string, unknown>;
    expiresAtMs: number;
  },
): string {
  const canonical = canonicalJson({
    schema: proposalCore.schema,
    workspaceId: proposalCore.workspaceId,
    accountId: proposalCore.accountId,
    action: proposalCore.action,
    targetId: proposalCore.targetId,
    dailyBudgetDeltaCents: proposalCore.dailyBudgetDeltaCents,
    initialStatus: proposalCore.initialStatus ?? null,
    change: proposalCore.change,
    expiresAtMs: proposalCore.expiresAtMs,
  });
  return createHash('sha256').update(canonical).digest('hex').slice(0, 12);
}

function timingSafePlanHashEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a.trim().toLowerCase(), 'utf8');
  const bufB = Buffer.from(b.trim().toLowerCase(), 'utf8');
  if (bufA.length !== 12 || bufB.length !== 12) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * Phase-1 Paid Ads Sandbox Slot enforcing deterministic `meta-ads-kit` diagnostics,
 * `plan_hash` integrity, 30-minute expiry, PAUSED-only ad creates, A2UI `ApprovalGateCard`
 * compilation, and hard `403 PHASE_1_SANDBOX_ONLY` live mutation protection.
 */
export class PaidAdsSandboxAdapter {
  private readonly enableLiveMutations: boolean;
  private readonly defaultThresholds: AdAnalysisThresholds;
  private readonly liveExecutor?: (proposal: PaidAdProposal) => Promise<void>;
  private readonly nowMs: () => number;
  private readonly proposalsById = new Map<string, PaidAdProposal>();
  private readonly appliedProposalIds = new Set<string>();

  constructor(deps: PaidAdsSandboxAdapterDeps = {}) {
    this.enableLiveMutations = deps.enableLiveMutations ?? false;
    this.defaultThresholds = {
      ...DEFAULT_AD_THRESHOLDS,
      ...deps.thresholds,
    };
    this.liveExecutor = deps.liveExecutor;
    this.nowMs = deps.nowMs ?? Date.now;
  }

  analyzeCampaigns(
    snapshots: AdCampaignSnapshot[],
    thresholdOverrides?: Partial<AdAnalysisThresholds>,
  ): AdDiagnosticReport {
    const t: AdAnalysisThresholds = {
      ...this.defaultThresholds,
      ...thresholdOverrides,
    };

    const bleeders: string[] = [];
    const bleederSet = new Set<string>();
    const winners: string[] = [];
    const fatigued: string[] = [];
    const bleederReasons: Record<string, string[]> = {};

    for (const snap of snapshots) {
      const reasons: string[] = [];
      if (snap.ctr < t.bleederCtr) {
        reasons.push('LOW_CTR');
      }
      if (snap.frequency > t.bleederFrequency) {
        reasons.push('HIGH_FREQUENCY');
      }
      if (
        typeof snap.targetCpaCents === 'number' &&
        snap.targetCpaCents > 0 &&
        typeof snap.cpaCents === 'number' &&
        (snap.conversions === undefined || snap.conversions > 0) &&
        snap.cpaCents > snap.targetCpaCents * t.targetCpaMultiplier
      ) {
        reasons.push('HIGH_CPA');
      }
      if (typeof snap.cpcCents === 'number' && snap.cpcCents > t.maxCpcCents) {
        reasons.push('HIGH_CPC');
      }

      if (snap.spendCents >= t.bleederSpendCents && reasons.length > 0) {
        bleeders.push(snap.adId);
        bleederSet.add(snap.adId);
        bleederReasons[snap.adId] = reasons;
      }

      const hasSufficientFatigueDays =
        snap.days === undefined || snap.days >= 3;
      const ctrDropRatio =
        typeof snap.peakCtr === 'number' && snap.peakCtr > 0
          ? (snap.peakCtr - snap.ctr) / snap.peakCtr
          : 0;
      const cpcRiseRatio =
        typeof snap.firstDayCpcCents === 'number' &&
        snap.firstDayCpcCents > 0 &&
        typeof snap.cpcCents === 'number'
          ? (snap.cpcCents - snap.firstDayCpcCents) / snap.firstDayCpcCents
          : 0;

      if (
        hasSufficientFatigueDays &&
        (ctrDropRatio >= t.fatigueCtrDropRatio ||
          cpcRiseRatio >= t.fatigueCpcRiseRatio)
      ) {
        fatigued.push(snap.adId);
      }
    }

    for (const snap of snapshots) {
      if (
        !bleederSet.has(snap.adId) &&
        snap.spendCents >= t.winnerMinSpendCents &&
        snap.ctr >= t.winnerMinCtr &&
        snap.frequency <= t.maxFrequency
      ) {
        winners.push(snap.adId);
      }
    }

    return {
      bleeders,
      winners,
      fatigued,
      bleederReasons,
    };
  }

  proposeAction(input: ProposeAdChangeInput): PaidAdProposal {
    if (!(PAID_AD_ACTIONS as readonly string[]).includes(input.action)) {
      throw new PaidAdsGuardError(
        400,
        'UNSUPPORTED_AD_ACTION',
        `Unsupported ad action "${String(input.action)}"`,
      );
    }

    if (
      input.action === 'set-daily-budget' &&
      typeof input.currentDailyBudgetCents === 'number' &&
      input.currentDailyBudgetCents > 0 &&
      !input.allowLargeChange
    ) {
      const pctChange =
        (Math.abs(input.dailyBudgetDeltaCents) /
          input.currentDailyBudgetCents) *
        100;
      if (pctChange > this.defaultThresholds.maxBudgetChangePct) {
        throw new PaidAdsGuardError(
          400,
          'BUDGET_CHANGE_EXCEEDS_THRESHOLD',
          `Budget change (${pctChange.toFixed(1)}%) exceeds ${this.defaultThresholds.maxBudgetChangePct}% cap without allowLargeChange`,
        );
      }
    }

    const nowMs = input.nowMs ?? this.nowMs();
    const expiresAtMs = nowMs + DEFAULT_PROPOSAL_TTL_MS;
    const initialStatus: 'PAUSED' | undefined =
      input.action === 'create-ad' ? 'PAUSED' : undefined;

    const change: Record<string, unknown> = {
      dailyBudgetDeltaCents: input.dailyBudgetDeltaCents,
      ...(input.creativeId ? { creativeId: input.creativeId } : {}),
      ...(initialStatus ? { status: initialStatus } : {}),
    };

    const planHash = computeProposalPlanHash({
      schema: META_ADS_PROPOSAL_SCHEMA,
      workspaceId: input.workspaceId,
      accountId: input.accountId,
      action: input.action,
      targetId: input.targetId,
      dailyBudgetDeltaCents: input.dailyBudgetDeltaCents,
      initialStatus,
      change,
      expiresAtMs,
    });

    const id = `adprop_${planHash}_${randomUUID().slice(0, 8)}`;
    const approvalId = `ads:${planHash}`;
    const summary = `Action ${input.action} on ${input.targetId} (${input.accountId}), budget delta ${input.dailyBudgetDeltaCents}c, hash ${planHash}`;

    const a2uiCard = compileAgentOutputToA2ui({
      surfaceId: `ads-proposal:${id}`,
      cardPayload: {
        component: 'ApprovalGateCard',
        props: {
          approvalId,
          title: `Paid Ads Proposal: ${input.action} (${input.targetId})`.slice(
            0,
            140,
          ),
          summary: summary.slice(0, 280),
          requestedByOccupantId:
            input.requestedByOccupantId?.trim() || 'paid-ads-sandbox-bot',
          workspaceId: input.workspaceId,
          ...(input.deliverableCode
            ? { deliverableCode: input.deliverableCode }
            : {}),
          riskLevel:
            input.action === 'set-daily-budget' || input.action === 'resume'
              ? 'HIGH'
              : 'MEDIUM',
          actions: [
            {
              actionId: 'approve_ad_proposal',
              label: 'Approve Live Mutation',
              variant: 'primary',
              requiresHumanSession: true,
              payload: {
                proposalId: id,
                planHash,
                accountId: input.accountId,
                action: input.action,
                targetId: input.targetId,
              },
            },
          ],
        },
      },
    });

    const proposal: PaidAdProposal = {
      id,
      schema: META_ADS_PROPOSAL_SCHEMA,
      workspaceId: input.workspaceId,
      accountId: input.accountId,
      action: input.action,
      targetId: input.targetId,
      dailyBudgetDeltaCents: input.dailyBudgetDeltaCents,
      ...(initialStatus ? { initialStatus } : {}),
      change,
      planHash,
      createdAtMs: nowMs,
      expiresAtMs,
      a2uiCard,
    };

    this.proposalsById.set(id, proposal);
    return proposal;
  }

  getProposal(proposalId: string): PaidAdProposal | undefined {
    return this.proposalsById.get(proposalId);
  }

  async simulateInSandbox(
    proposal: PaidAdProposal,
  ): Promise<PaidAdApplyReceipt> {
    const recomputed = computeProposalPlanHash({
      schema: proposal.schema,
      workspaceId: proposal.workspaceId,
      accountId: proposal.accountId,
      action: proposal.action,
      targetId: proposal.targetId,
      dailyBudgetDeltaCents: proposal.dailyBudgetDeltaCents,
      initialStatus: proposal.initialStatus,
      change: proposal.change,
      expiresAtMs: proposal.expiresAtMs,
    });
    if (!timingSafePlanHashEqual(recomputed, proposal.planHash)) {
      throw new PaidAdsGuardError(
        409,
        'PLAN_HASH_MISMATCH',
        'Proposal body does not match recorded planHash',
      );
    }

    return {
      proposalId: proposal.id,
      planHash: proposal.planHash,
      accountId: proposal.accountId,
      action: proposal.action,
      targetId: proposal.targetId,
      mode: 'SANDBOX',
      status: 'SIMULATED',
      appliedAtMs: this.nowMs(),
    };
  }

  async applyProposal(
    input: ApplyPaidAdProposalInput,
  ): Promise<PaidAdApplyReceipt> {
    const liveEnabled = input.enableLiveMutations ?? this.enableLiveMutations;
    if (liveEnabled !== true) {
      throw new PaidAdsGuardError(
        403,
        'PHASE_1_SANDBOX_ONLY',
        'Live ad spend mutations are disabled in Phase 1; use simulateInSandbox instead.',
      );
    }

    if (input.actorKind !== 'HUMAN_USER') {
      throw new PaidAdsGuardError(
        403,
        'HUMAN_SESSION_REQUIRED',
        'Only authenticated HUMAN_USER principals may apply paid ad mutations.',
      );
    }

    if (!input.approvalGrantId || input.approvalGrantId.trim().length === 0) {
      throw new PaidAdsGuardError(
        403,
        'HUMAN_APPROVAL_REQUIRED',
        'An explicit human approvalGrantId is required to apply paid ad proposals.',
      );
    }

    if (input.nowMs > input.proposal.expiresAtMs) {
      throw new PaidAdsGuardError(
        409,
        'PROPOSAL_EXPIRED',
        `Proposal ${input.proposal.id} expired at ${input.proposal.expiresAtMs}`,
      );
    }

    const recomputed = computeProposalPlanHash({
      schema: input.proposal.schema,
      workspaceId: input.proposal.workspaceId,
      accountId: input.proposal.accountId,
      action: input.proposal.action,
      targetId: input.proposal.targetId,
      dailyBudgetDeltaCents: input.proposal.dailyBudgetDeltaCents,
      initialStatus: input.proposal.initialStatus,
      change: input.proposal.change,
      expiresAtMs: input.proposal.expiresAtMs,
    });

    if (
      !timingSafePlanHashEqual(recomputed, input.proposal.planHash) ||
      !timingSafePlanHashEqual(input.confirmPlanHash, input.proposal.planHash)
    ) {
      throw new PaidAdsGuardError(
        409,
        'PLAN_HASH_MISMATCH',
        'confirmPlanHash does not match canonical proposal planHash',
      );
    }

    if (this.appliedProposalIds.has(input.proposal.id)) {
      throw new PaidAdsGuardError(
        409,
        'PROPOSAL_ALREADY_APPLIED',
        `Proposal ${input.proposal.id} has already been applied`,
      );
    }

    if (this.liveExecutor) {
      await this.liveExecutor(input.proposal);
    }

    this.appliedProposalIds.add(input.proposal.id);

    return {
      proposalId: input.proposal.id,
      planHash: input.proposal.planHash,
      accountId: input.proposal.accountId,
      action: input.proposal.action,
      targetId: input.proposal.targetId,
      mode: 'LIVE',
      status: 'APPLIED',
      appliedAtMs: input.nowMs,
    };
  }
}

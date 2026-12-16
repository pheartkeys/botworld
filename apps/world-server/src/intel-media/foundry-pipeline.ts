import {
  buildDeliverablePassportSurface,
  compileAgentOutputToA2ui,
  type A2uiEnvelope,
} from '@botworld/a2ui';
import {
  DeliverablesRepo,
  IntelMediaRepo,
  withTenantContext,
  type AvatarDepthMeshRecord,
  type BrandDnaProfileRecord,
  type CreativeAssetRecord,
  type DbClient,
  type DbPool,
} from '@botworld/db';
import type {
  AvatarSourceKind,
  CreativeFormat,
  CreativeMode,
  DeliverableCustodyEvent,
  DeliverableRecord,
  HumanDepthHeadAvatarSpec,
} from '@botworld/shared';
import type { UtilityGridService } from '../civic/utility-grid.js';
import type { DeliverableLifecycleService } from '../deliverables/lifecycle-service.js';
import type {
  IntelMediaClient,
  IntelMediaCreativeRenderResult,
  IntelMediaGridPosition,
  IntelMediaVideoClipResult,
} from './client.js';

const DEFAULT_QUOTA_CAP = 10_000;
const MIN_WCAG_CONTRAST_RATIO = 4.5;

export interface FoundryGatekeeperInput {
  workspaceId: string;
  occupantId: string;
  actorOccupantId: string;
  action: string;
  actionKey: string;
  summary: string;
  nowMs: number;
  deliverableCode?: string;
  spendCredits?: number;
  approvalGrantId?: string;
}

export interface GatekeeperPort {
  authorizeOrThrow:
    | ((input: FoundryGatekeeperInput) => Promise<unknown>)
    | ((tx: DbClient, input: FoundryGatekeeperInput) => Promise<unknown>);
  decideHumanApproval?: (...args: any[]) => Promise<unknown>;
}

export interface FoundryDeliverablePipelineDeps {
  intelClient: IntelMediaClient;
  lifecycle: DeliverableLifecycleService;
  utilityGrid: UtilityGridService;
  gatekeeper: GatekeeperPort;
  defaultQuotaCap?: number;
}

export interface RunBrandCreativeDeliverableInput {
  workspaceId: string;
  actorOccupantId: string;
  deliverableCode: string;
  title?: string;
  brandUrl: string;
  formatId: CreativeFormat;
  mode?: CreativeMode | 'BRAND_CREATIVE';
  photoStyleId?: string;
  preferRunnerGpu?: boolean;
  runnerGpuUrl?: string;
  headline: string;
  subheadline?: string;
  cta?: string;
  promptOverride?: string;
  gridPosition?: IntelMediaGridPosition;
  approvalGrantId?: string;
  nowMs?: number;
  memoryQuotaCap?: number;
  computeQuotaCap?: number;
}

export interface BrandCreativeDeliverableResult {
  deliverable: DeliverableRecord;
  custodyEvents: DeliverableCustodyEvent[];
  brandDna: BrandDnaProfileRecord;
  creativeAsset: CreativeAssetRecord;
  creativeRender: IntelMediaCreativeRenderResult;
  a2uiPassport: A2uiEnvelope[];
  a2uiBriefing: A2uiEnvelope[];
}

export interface RunVideoClipDeliverableInput {
  workspaceId: string;
  actorOccupantId: string;
  deliverableCode: string;
  title?: string;
  sourceVideoUrl: string;
  startSec?: number;
  endSec?: number;
  captionStyle?: string;
  transcriptWords?: Array<{ word: string; start: number; end: number }>;
  approvalGrantId?: string;
  nowMs?: number;
  memoryQuotaCap?: number;
  computeQuotaCap?: number;
}

export interface VideoClipDeliverableResult {
  deliverable: DeliverableRecord;
  custodyEvents: DeliverableCustodyEvent[];
  clip: IntelMediaVideoClipResult;
  creativeAsset: CreativeAssetRecord;
  a2uiPassport: A2uiEnvelope[];
  a2uiBriefing: A2uiEnvelope[];
}

export interface RunAvatarDepthHeadBuildInput {
  workspaceId: string;
  actorOccupantId: string;
  targetOccupantId?: string;
  deliverableCode?: string;
  title?: string;
  sourceUrl: string;
  sourceKind?: AvatarSourceKind;
  gridSize?: number;
  requireFaceDetection?: boolean;
  primaryColorHex?: string;
  collarColorHex?: string;
  accessory?: string;
  approvalGrantId?: string;
  nowMs?: number;
  memoryQuotaCap?: number;
  computeQuotaCap?: number;
}

export interface AvatarDepthHeadBuildResult {
  deliverable: DeliverableRecord;
  custodyEvents: DeliverableCustodyEvent[];
  depthMesh: AvatarDepthMeshRecord;
  avatarSpec: HumanDepthHeadAvatarSpec;
  a2uiPassport: A2uiEnvelope[];
  a2uiBriefing: A2uiEnvelope[];
}

export class FoundryPipelineError extends Error {
  override readonly name = 'FoundryPipelineError';

  constructor(
    public readonly code: string,
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

function isHttp403Error(err: unknown): boolean {
  return (
    err !== null &&
    typeof err === 'object' &&
    'statusCode' in err &&
    (err as { statusCode: unknown }).statusCode === 403
  );
}

/**
 * Authorizes an intel-media / foundry action against a 1-arg test port or
 * 2-arg `(tx, input)` DB-backed `GatekeeperService`.
 */
export async function authorizeFoundryAction(
  gatekeeper: GatekeeperPort,
  tx: DbClient,
  input: FoundryGatekeeperInput,
): Promise<void> {
  // Real GatekeeperService exposes `decideHumanApproval` and expects `(tx, input)`.
  const useTwoArgDispatch =
    gatekeeper.authorizeOrThrow.length >= 2 || 'decideHumanApproval' in gatekeeper;
  const decision = useTwoArgDispatch
    ? await (
        gatekeeper.authorizeOrThrow as (
          client: DbClient,
          arg: FoundryGatekeeperInput,
        ) => Promise<unknown>
      )(tx, input)
    : await (
        gatekeeper.authorizeOrThrow as (arg: FoundryGatekeeperInput) => Promise<unknown>
      )(input);

  if (
    decision &&
    typeof decision === 'object' &&
    'allowed' in decision &&
    (decision as { allowed: unknown }).allowed === false
  ) {
    throw new FoundryPipelineError(
      'APPROVAL_REQUIRED',
      403,
      `Gatekeeper denied action ${input.actionKey}`,
    );
  }
}

/**
 * Runs Gatekeeper authorization inside a dedicated short transaction so any
 * `PENDING` `approval_requests` row created before a `403` throw is committed
 * before the `403` error is rethrown.
 */
export async function authorizeFoundryActionWithPool(
  dbPool: DbPool,
  gatekeeper: GatekeeperPort,
  input: FoundryGatekeeperInput,
): Promise<void> {
  const result = await withTenantContext(
    dbPool,
    { workspaceId: input.workspaceId, occupantId: input.actorOccupantId },
    async (tx) => {
      try {
        await authorizeFoundryAction(gatekeeper, tx, input);
        return { ok: true as const };
      } catch (err) {
        if (isHttp403Error(err)) {
          return { ok: false as const, deniedError: err };
        }
        throw err;
      }
    },
  );
  if (!result.ok) {
    throw result.deniedError;
  }
}

function assertPositiveDimensions(width: number, height: number, label: string): void {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new FoundryPipelineError(
      'DETERMINISTIC_QA_FAILED',
      422,
      `${label} produced invalid dimensions ${width}x${height}`,
    );
  }
}

/**
 * Orchestrates `services/intel-media` executions through tenant-scoped Postgres `FORCE RLS`
 * persistence (`IntelMediaRepo`), civic utility metering (`MEMORY_WATERWORKS`, `COMPUTE_POWER`),
 * policy gating (`GatekeeperPort`), 8-stage `Deliverable` (`DLV-*`) capsule progression, and
 * A2UI v1.0 card compilation.
 */
export class FoundryDeliverablePipeline {
  private readonly defaultQuotaCap: number;
  private autoCodeSeq = 0;

  constructor(private readonly deps: FoundryDeliverablePipelineDeps) {
    this.defaultQuotaCap = deps.defaultQuotaCap ?? DEFAULT_QUOTA_CAP;
  }

  async runBrandCreativeDeliverable(
    tx: DbClient,
    input: RunBrandCreativeDeliverableInput,
  ): Promise<BrandCreativeDeliverableResult> {
    return this.executeInTx(tx, this.buildBrandCreativePhases(input));
  }

  /**
   * Executes BrandDNA extraction + creative rendering across three short phases so no
   * Postgres/PGlite transaction lock is held during external `IntelMediaClient` HTTP calls,
   * while `403` approval requests commit cleanly in Phase 1 before rethrowing.
   */
  async runBrandCreativeDeliverableWithPool(
    dbPool: DbPool,
    input: RunBrandCreativeDeliverableInput,
  ): Promise<BrandCreativeDeliverableResult> {
    return this.executeInPool(
      dbPool,
      { workspaceId: input.workspaceId, occupantId: input.actorOccupantId },
      this.buildBrandCreativePhases(input),
    );
  }

  async runVideoClipDeliverable(
    tx: DbClient,
    input: RunVideoClipDeliverableInput,
  ): Promise<VideoClipDeliverableResult> {
    return this.executeInTx(tx, this.buildVideoClipPhases(input));
  }

  /**
   * Executes 9:16 video clipping and retention scoring across separated Phase 1 / Phase 2 / Phase 3
   * transactions without holding DB locks across worker HTTP execution.
   */
  async runVideoClipDeliverableWithPool(
    dbPool: DbPool,
    input: RunVideoClipDeliverableInput,
  ): Promise<VideoClipDeliverableResult> {
    return this.executeInPool(
      dbPool,
      { workspaceId: input.workspaceId, occupantId: input.actorOccupantId },
      this.buildVideoClipPhases(input),
    );
  }

  async runAvatarDepthHeadBuild(
    tx: DbClient,
    input: RunAvatarDepthHeadBuildInput,
  ): Promise<AvatarDepthHeadBuildResult> {
    return this.executeInTx(tx, this.buildAvatarDepthHeadPhases(input));
  }

  /**
   * Executes limb-free volumetric floating-head generation across separated Phase 1 / Phase 2 / Phase 3
   * transactions without holding DB locks across worker HTTP execution.
   */
  async runAvatarDepthHeadBuildWithPool(
    dbPool: DbPool,
    input: RunAvatarDepthHeadBuildInput,
  ): Promise<AvatarDepthHeadBuildResult> {
    return this.executeInPool(
      dbPool,
      { workspaceId: input.workspaceId, occupantId: input.actorOccupantId },
      this.buildAvatarDepthHeadPhases(input),
    );
  }

  private async executeInTx<TState, TCompute, TOut>(
    tx: DbClient,
    phases: {
      phase1: (tx: DbClient) => Promise<TState>;
      phase2: (state: TState) => Promise<TCompute>;
      phase3: (tx: DbClient, state: TState, computed: TCompute) => Promise<TOut>;
    },
  ): Promise<TOut> {
    const state = await phases.phase1(tx);
    const computed = await phases.phase2(state);
    return phases.phase3(tx, state, computed);
  }

  private async executeInPool<TState, TCompute, TOut>(
    dbPool: DbPool,
    ctx: { workspaceId: string; occupantId: string },
    phases: {
      phase1: (tx: DbClient) => Promise<TState>;
      phase2: (state: TState) => Promise<TCompute>;
      phase3: (tx: DbClient, state: TState, computed: TCompute) => Promise<TOut>;
    },
  ): Promise<TOut> {
    const phase1Gate = await withTenantContext(
      dbPool,
      { workspaceId: ctx.workspaceId, occupantId: ctx.occupantId },
      async (tx) => {
        try {
          const state = await phases.phase1(tx);
          return { ok: true as const, state };
        } catch (err) {
          if (isHttp403Error(err)) {
            return { ok: false as const, deniedError: err };
          }
          throw err;
        }
      },
    );
    if (!phase1Gate.ok) {
      throw phase1Gate.deniedError;
    }

    const computed = await phases.phase2(phase1Gate.state);
    return withTenantContext(
      dbPool,
      { workspaceId: ctx.workspaceId, occupantId: ctx.occupantId },
      (tx) => phases.phase3(tx, phase1Gate.state, computed),
    );
  }

  private buildBrandCreativePhases(input: RunBrandCreativeDeliverableInput) {
    const baseNowMs = input.nowMs ?? Date.now();
    const memoryQuotaCap = input.memoryQuotaCap ?? this.defaultQuotaCap;
    const computeQuotaCap = input.computeQuotaCap ?? this.defaultQuotaCap;
    const title = input.title?.trim() || `Brand Creative: ${input.headline.trim()}`;

    return {
      phase1: async (tx: DbClient) => {
        await authorizeFoundryAction(this.deps.gatekeeper, tx, {
          workspaceId: input.workspaceId,
          occupantId: input.actorOccupantId,
          actorOccupantId: input.actorOccupantId,
          action: 'Foundry.RenderBrandCreative',
          actionKey: 'Foundry.RenderBrandCreative',
          summary: `Extract BrandDNA for ${input.brandUrl} and render ${input.formatId} creative`,
          deliverableCode: input.deliverableCode,
          spendCredits: 3,
          ...(input.approvalGrantId ? { approvalGrantId: input.approvalGrantId } : {}),
          nowMs: baseNowMs,
        });

        await this.deps.lifecycle.spawnDeliverable(tx, {
          code: input.deliverableCode,
          title,
          actorOccupantId: input.actorOccupantId,
          nowMs: baseNowMs,
        });

        await this.deps.lifecycle.advanceStage(tx, {
          deliverableCode: input.deliverableCode,
          toStage: 'IN_PRODUCTION',
          actorOccupantId: input.actorOccupantId,
          actorWorkspaceId: input.workspaceId,
          activeCycleMs: 100,
          utilityUnits: 1,
          nowMs: baseNowMs + 100,
        });

        return { deliverableCode: input.deliverableCode };
      },

      phase2: async () => {
        const extractedDna = await this.deps.intelClient.extractBrandDna({
          workspace_id: input.workspaceId,
          url: input.brandUrl,
        });

        this.deps.utilityGrid.recordDraw({
          workspaceId: input.workspaceId,
          grid: 'MEMORY_WATERWORKS',
          units: 1,
          quotaCap: memoryQuotaCap,
        });

        const creativeRender = await this.deps.intelClient.renderCreative({
          workspace_id: input.workspaceId,
          mode: input.mode ?? 'BRAND_CAMPAIGN',
          format_id: input.formatId,
          ...(input.photoStyleId ? { photo_style_id: input.photoStyleId } : {}),
          ...(input.preferRunnerGpu !== undefined
            ? { prefer_runner_gpu: input.preferRunnerGpu }
            : {}),
          ...(input.runnerGpuUrl ? { runner_gpu_url: input.runnerGpuUrl } : {}),
          brand_dna: {
            ...extractedDna,
            workspace_id: input.workspaceId,
          },
          headline: input.headline,
          ...(input.subheadline ? { subheadline: input.subheadline } : {}),
          ...(input.cta ? { cta: input.cta } : {}),
          ...(input.promptOverride ? { prompt_override: input.promptOverride } : {}),
          ...(input.gridPosition ? { grid_position: input.gridPosition } : {}),
        });

        this.deps.utilityGrid.recordDraw({
          workspaceId: input.workspaceId,
          grid: 'COMPUTE_POWER',
          units: 2,
          quotaCap: computeQuotaCap,
        });

        assertPositiveDimensions(
          creativeRender.width,
          creativeRender.height,
          'Creative render',
        );
        if (
          creativeRender.wcag_contrast_ratio !== undefined &&
          creativeRender.wcag_contrast_ratio < MIN_WCAG_CONTRAST_RATIO
        ) {
          throw new FoundryPipelineError(
            'DETERMINISTIC_QA_FAILED',
            422,
            `Creative contrast ratio ${creativeRender.wcag_contrast_ratio} is below WCAG AA ${MIN_WCAG_CONTRAST_RATIO}:1`,
          );
        }

        return { extractedDna, creativeRender };
      },

      phase3: async (
        tx: DbClient,
        _state: { deliverableCode: string },
        computed: {
          extractedDna: Awaited<ReturnType<IntelMediaClient['extractBrandDna']>>;
          creativeRender: IntelMediaCreativeRenderResult;
        },
      ): Promise<BrandCreativeDeliverableResult> => {
        const savedBrandDna = await IntelMediaRepo.upsertBrandDna(tx, {
          ...computed.extractedDna,
          workspaceId: input.workspaceId,
          workspace_id: input.workspaceId,
          nowMs: baseNowMs + 100,
        });

        const savedAsset = await IntelMediaRepo.insertCreativeAsset(tx, {
          workspaceId: input.workspaceId,
          deliverableCode: input.deliverableCode,
          assetKind: 'IMAGE',
          formatId: input.formatId,
          providerUsed: computed.creativeRender.provider_used,
          assetUrl: computed.creativeRender.image_url,
          width: computed.creativeRender.width,
          height: computed.creativeRender.height,
          headline: input.headline,
          metadataJson: {
            brandUrl: savedBrandDna.url,
            brandName: savedBrandDna.brand_name,
            ...(computed.extractedDna.tagline
              ? { tagline: computed.extractedDna.tagline }
              : {}),
            ...(computed.creativeRender.foreground_hex
              ? { foregroundHex: computed.creativeRender.foreground_hex }
              : {}),
            ...(computed.creativeRender.background_hex
              ? { backgroundHex: computed.creativeRender.background_hex }
              : {}),
            ...(computed.creativeRender.wcag_contrast_ratio !== undefined
              ? { wcagContrastRatio: computed.creativeRender.wcag_contrast_ratio }
              : {}),
          },
          nowMs: baseNowMs + 200,
        });

        const qaReceipt = {
          passed: true,
          assetId: savedAsset.id,
          formatId: input.formatId,
          providerUsed: computed.creativeRender.provider_used,
          width: computed.creativeRender.width,
          height: computed.creativeRender.height,
          imageUrl: computed.creativeRender.image_url,
          wcagContrastRatio: computed.creativeRender.wcag_contrast_ratio ?? null,
          wcagCompliant:
            computed.creativeRender.wcag_contrast_ratio !== undefined
              ? computed.creativeRender.wcag_contrast_ratio >= MIN_WCAG_CONTRAST_RATIO
              : true,
        };

        const { deliverable, custodyEvents, a2uiPassport } =
          await this.advanceAssembledThroughHumanReview(tx, {
            workspaceId: input.workspaceId,
            actorOccupantId: input.actorOccupantId,
            deliverableCode: input.deliverableCode,
            baseNowMs,
            assembledUtilityUnits: 2,
            qaReceiptJson: qaReceipt,
          });

        const a2uiBriefing = compileAgentOutputToA2ui({
          surfaceId: `foundry-briefing:${input.deliverableCode}`,
          rawText:
            `Brand Creative ${input.deliverableCode}: Extracted BrandDNA for ${savedBrandDna.brand_name} ` +
            `(${savedBrandDna.primary_colors.join(', ')}) and rendered ${input.formatId} (${computed.creativeRender.width}x${computed.creativeRender.height}) ` +
            `via ${computed.creativeRender.provider_used}. Ready for human review.`,
        });

        return {
          deliverable,
          custodyEvents,
          brandDna: savedBrandDna,
          creativeAsset: savedAsset,
          creativeRender: computed.creativeRender,
          a2uiPassport,
          a2uiBriefing,
        };
      },
    };
  }

  private buildVideoClipPhases(input: RunVideoClipDeliverableInput) {
    const baseNowMs = input.nowMs ?? Date.now();
    const memoryQuotaCap = input.memoryQuotaCap ?? this.defaultQuotaCap;
    const computeQuotaCap = input.computeQuotaCap ?? this.defaultQuotaCap;
    const title = input.title?.trim() || `9:16 Short Clip: ${input.deliverableCode}`;

    return {
      phase1: async (tx: DbClient) => {
        await authorizeFoundryAction(this.deps.gatekeeper, tx, {
          workspaceId: input.workspaceId,
          occupantId: input.actorOccupantId,
          actorOccupantId: input.actorOccupantId,
          action: 'Foundry.ClipAndScoreVideo',
          actionKey: 'Foundry.ClipAndScoreVideo',
          summary: `Reframe and caption 9:16 video clip for ${input.deliverableCode}`,
          deliverableCode: input.deliverableCode,
          spendCredits: 3,
          ...(input.approvalGrantId ? { approvalGrantId: input.approvalGrantId } : {}),
          nowMs: baseNowMs,
        });

        await this.deps.lifecycle.spawnDeliverable(tx, {
          code: input.deliverableCode,
          title,
          actorOccupantId: input.actorOccupantId,
          nowMs: baseNowMs,
        });

        await this.deps.lifecycle.advanceStage(tx, {
          deliverableCode: input.deliverableCode,
          toStage: 'IN_PRODUCTION',
          actorOccupantId: input.actorOccupantId,
          actorWorkspaceId: input.workspaceId,
          activeCycleMs: 100,
          utilityUnits: 1,
          nowMs: baseNowMs + 100,
        });

        return { deliverableCode: input.deliverableCode };
      },

      phase2: async () => {
        const clip = await this.deps.intelClient.clipAndScoreVideo({
          workspace_id: input.workspaceId,
          source_video_url: input.sourceVideoUrl,
          ...(input.startSec !== undefined ? { start_sec: input.startSec } : {}),
          ...(input.endSec !== undefined ? { end_sec: input.endSec } : {}),
          ...(input.captionStyle ? { caption_style: input.captionStyle } : {}),
          ...(input.transcriptWords ? { transcript_words: input.transcriptWords } : {}),
        });

        this.deps.utilityGrid.recordDraw({
          workspaceId: input.workspaceId,
          grid: 'MEMORY_WATERWORKS',
          units: 1,
          quotaCap: memoryQuotaCap,
        });
        this.deps.utilityGrid.recordDraw({
          workspaceId: input.workspaceId,
          grid: 'COMPUTE_POWER',
          units: 3,
          quotaCap: computeQuotaCap,
        });

        assertPositiveDimensions(clip.width, clip.height, 'Video clip');
        if (clip.overall_score < 0 || clip.overall_score > 100) {
          throw new FoundryPipelineError(
            'DETERMINISTIC_QA_FAILED',
            422,
            `Video retention score ${clip.overall_score} must be within [0, 100]`,
          );
        }

        return { clip };
      },

      phase3: async (
        tx: DbClient,
        _state: { deliverableCode: string },
        computed: { clip: IntelMediaVideoClipResult },
      ): Promise<VideoClipDeliverableResult> => {
        const savedAsset = await IntelMediaRepo.insertCreativeAsset(tx, {
          workspaceId: input.workspaceId,
          deliverableCode: input.deliverableCode,
          assetKind: 'VIDEO_CLIP',
          formatId: 'vertical_9x16',
          providerUsed: computed.clip.face_tracking_mode ?? 'center_fallback',
          assetUrl: computed.clip.clip_video_url,
          width: computed.clip.width,
          height: computed.clip.height,
          overallScore: computed.clip.overall_score,
          metadataJson: {
            captionCount: computed.clip.captions.length,
            retentionPoints: computed.clip.predicted_retention_curve.length,
            ...(computed.clip.subtitle_ass_url
              ? { subtitleAssUrl: computed.clip.subtitle_ass_url }
              : {}),
          },
          nowMs: baseNowMs + 200,
        });

        const { deliverable, custodyEvents, a2uiPassport } =
          await this.advanceAssembledThroughHumanReview(tx, {
            workspaceId: input.workspaceId,
            actorOccupantId: input.actorOccupantId,
            deliverableCode: input.deliverableCode,
            baseNowMs,
            assembledUtilityUnits: 3,
            qaReceiptJson: {
              passed: true,
              assetId: savedAsset.id,
              width: computed.clip.width,
              height: computed.clip.height,
              overallScore: computed.clip.overall_score,
              clipVideoUrl: computed.clip.clip_video_url,
              faceTrackingMode: computed.clip.face_tracking_mode ?? 'center_fallback',
            },
          });

        const a2uiBriefing = compileAgentOutputToA2ui({
          surfaceId: `foundry-briefing:${input.deliverableCode}`,
          rawText:
            `Video Short ${input.deliverableCode}: Produced ${computed.clip.width}x${computed.clip.height} vertical clip ` +
            `with retention score ${computed.clip.overall_score}/100 and ${computed.clip.captions.length} caption cues.`,
        });

        return {
          deliverable,
          custodyEvents,
          clip: computed.clip,
          creativeAsset: savedAsset,
          a2uiPassport,
          a2uiBriefing,
        };
      },
    };
  }

  private buildAvatarDepthHeadPhases(input: RunAvatarDepthHeadBuildInput) {
    const baseNowMs = input.nowMs ?? Date.now();
    const memoryQuotaCap = input.memoryQuotaCap ?? this.defaultQuotaCap;
    const computeQuotaCap = input.computeQuotaCap ?? this.defaultQuotaCap;
    const targetOccupantId = input.targetOccupantId?.trim() || input.actorOccupantId;
    const deliverableCode =
      input.deliverableCode?.trim() ||
      `DLV-AVATAR-${baseNowMs}-${++this.autoCodeSeq}`;
    const title =
      input.title?.trim() || `Volumetric Floating Head: ${targetOccupantId}`;

    return {
      phase1: async (tx: DbClient) => {
        await authorizeFoundryAction(this.deps.gatekeeper, tx, {
          workspaceId: input.workspaceId,
          occupantId: input.actorOccupantId,
          actorOccupantId: input.actorOccupantId,
          action: 'Foundry.BuildAvatarDepthHead',
          actionKey: 'Foundry.BuildAvatarDepthHead',
          summary: `Build limb-free volumetric depth head for ${targetOccupantId}`,
          deliverableCode,
          spendCredits: 2,
          ...(input.approvalGrantId ? { approvalGrantId: input.approvalGrantId } : {}),
          nowMs: baseNowMs,
        });

        await this.deps.lifecycle.spawnDeliverable(tx, {
          code: deliverableCode,
          title,
          actorOccupantId: input.actorOccupantId,
          nowMs: baseNowMs,
        });

        await this.deps.lifecycle.advanceStage(tx, {
          deliverableCode,
          toStage: 'IN_PRODUCTION',
          actorOccupantId: input.actorOccupantId,
          actorWorkspaceId: input.workspaceId,
          activeCycleMs: 100,
          utilityUnits: 1,
          nowMs: baseNowMs + 100,
        });

        return { deliverableCode };
      },

      phase2: async () => {
        const mesh = await this.deps.intelClient.buildAvatarDepthMesh({
          workspace_id: input.workspaceId,
          source_url: input.sourceUrl,
          source_kind: input.sourceKind ?? 'SELFIE_IMAGE',
          ...(input.gridSize !== undefined ? { grid_size: input.gridSize } : {}),
          ...(input.requireFaceDetection !== undefined
            ? { require_face_detection: input.requireFaceDetection }
            : {}),
        });

        this.deps.utilityGrid.recordDraw({
          workspaceId: input.workspaceId,
          grid: 'COMPUTE_POWER',
          units: 2,
          quotaCap: computeQuotaCap,
        });
        this.deps.utilityGrid.recordDraw({
          workspaceId: input.workspaceId,
          grid: 'MEMORY_WATERWORKS',
          units: 1,
          quotaCap: memoryQuotaCap,
        });

        if (
          mesh.zero_bones !== true ||
          mesh.depth_grid.length !== mesh.width * mesh.height ||
          mesh.depth_grid.some((d) => !Number.isFinite(d) || d < 0 || d > 1)
        ) {
          throw new FoundryPipelineError(
            'DETERMINISTIC_QA_FAILED',
            422,
            'Avatar depth mesh violated limb-free zero_bones or normalized depth_grid invariant',
          );
        }

        return { mesh };
      },

      phase3: async (
        tx: DbClient,
        _state: { deliverableCode: string },
        computed: { mesh: Awaited<ReturnType<IntelMediaClient['buildAvatarDepthMesh']>> },
      ): Promise<AvatarDepthHeadBuildResult> => {
        const savedMesh = await IntelMediaRepo.insertAvatarDepthMesh(tx, {
          workspaceId: input.workspaceId,
          occupantId: targetOccupantId,
          sourceKind: input.sourceKind ?? 'SELFIE_IMAGE',
          width: computed.mesh.width,
          height: computed.mesh.height,
          depthGrid: computed.mesh.depth_grid,
          meshJsonUrl: computed.mesh.mesh_json_url,
          glbUrl: computed.mesh.glb_url,
          ...(computed.mesh.albedo_url ? { albedoUrl: computed.mesh.albedo_url } : {}),
          nowMs: baseNowMs + 200,
        });

        const avatarSpec: HumanDepthHeadAvatarSpec = {
          kind: 'HUMAN_DEPTH_HEAD',
          depthMeshUrl: savedMesh.mesh_json_url,
          glbUrl: savedMesh.glb_url,
          ...(savedMesh.albedo_url ? { albedoTextureUrl: savedMesh.albedo_url } : {}),
          primaryColorHex: input.primaryColorHex ?? '#38bdf8',
          collarColorHex: input.collarColorHex ?? '#10b981',
          ...(input.accessory ? { accessory: input.accessory } : {}),
        };

        const { deliverable, custodyEvents, a2uiPassport } =
          await this.advanceAssembledThroughHumanReview(tx, {
            workspaceId: input.workspaceId,
            actorOccupantId: input.actorOccupantId,
            deliverableCode,
            baseNowMs,
            assembledUtilityUnits: 2,
            qaReceiptJson: {
              passed: true,
              zeroBones: true,
              width: savedMesh.width,
              height: savedMesh.height,
              depthGridLength: savedMesh.depth_grid.length,
              meshJsonUrl: savedMesh.mesh_json_url,
              glbUrl: savedMesh.glb_url,
            },
          });

        const a2uiBriefing = compileAgentOutputToA2ui({
          surfaceId: `foundry-briefing:${deliverableCode}`,
          rawText:
            `Avatar Head ${deliverableCode}: Built zero-bone ${savedMesh.width}x${savedMesh.height} ` +
            `volumetric floating-head mesh for ${targetOccupantId} (${savedMesh.glb_url}).`,
        });

        return {
          deliverable,
          custodyEvents,
          depthMesh: savedMesh,
          avatarSpec,
          a2uiPassport,
          a2uiBriefing,
        };
      },
    };
  }

  private async advanceAssembledThroughHumanReview(
    tx: DbClient,
    params: {
      workspaceId: string;
      actorOccupantId: string;
      deliverableCode: string;
      baseNowMs: number;
      assembledUtilityUnits: number;
      qaReceiptJson: Record<string, unknown>;
    },
  ): Promise<{
    deliverable: DeliverableRecord;
    custodyEvents: DeliverableCustodyEvent[];
    a2uiPassport: A2uiEnvelope[];
  }> {
    await this.deps.lifecycle.advanceStage(tx, {
      deliverableCode: params.deliverableCode,
      toStage: 'ASSEMBLED',
      actorOccupantId: params.actorOccupantId,
      actorWorkspaceId: params.workspaceId,
      activeCycleMs: 100,
      utilityUnits: params.assembledUtilityUnits,
      nowMs: params.baseNowMs + 200,
    });

    await this.deps.lifecycle.advanceStage(tx, {
      deliverableCode: params.deliverableCode,
      toStage: 'DETERMINISTIC_QA_GATE',
      actorOccupantId: params.actorOccupantId,
      actorWorkspaceId: params.workspaceId,
      activeCycleMs: 100,
      utilityUnits: 0.5,
      qaReceiptJson: params.qaReceiptJson,
      nowMs: params.baseNowMs + 300,
    });

    const reviewResult = await this.deps.lifecycle.advanceStage(tx, {
      deliverableCode: params.deliverableCode,
      toStage: 'POLICY_OR_HUMAN_REVIEW',
      actorOccupantId: params.actorOccupantId,
      actorWorkspaceId: params.workspaceId,
      activeCycleMs: 100,
      utilityUnits: 0,
      nowMs: params.baseNowMs + 400,
    });

    const custodyEvents = await DeliverablesRepo.listCustodyEvents(
      tx,
      reviewResult.deliverable.id,
    );
    const a2uiPassport = buildDeliverablePassportSurface(
      `passport:${params.deliverableCode}`,
      reviewResult.deliverable,
      custodyEvents,
      { nowMs: params.baseNowMs + 400 },
    );

    return {
      deliverable: reviewResult.deliverable,
      custodyEvents,
      a2uiPassport,
    };
  }
}

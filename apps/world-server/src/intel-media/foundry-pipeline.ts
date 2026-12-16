import {
  buildDeliverablePassportSurface,
  compileAgentOutputToA2ui,
  type A2uiEnvelope,
} from '@botworld/a2ui';
import {
  DeliverablesRepo,
  IntelMediaRepo,
  type AvatarDepthMeshRecord,
  type BrandDnaProfileRecord,
  type CreativeAssetRecord,
  type DbClient,
} from '@botworld/db';
import type {
  AvatarSourceKind,
  CreativeFormat,
  CreativeGridPosition,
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
  mode?: CreativeMode;
  photoStyleId?: string;
  preferRunnerGpu?: boolean;
  runnerGpuUrl?: string;
  headline: string;
  subheadline?: string;
  cta?: string;
  promptOverride?: string;
  gridPosition?: CreativeGridPosition;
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

async function authorizeFoundryAction(
  gatekeeper: GatekeeperPort,
  tx: DbClient,
  input: FoundryGatekeeperInput,
): Promise<void> {
  // Real GatekeeperService expects `(tx, input)` (`length >= 2`); test mocks and 1-arg ports take `(input)`.
  const decision =
    gatekeeper.authorizeOrThrow.length >= 2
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
    const baseNowMs = input.nowMs ?? Date.now();
    const memoryQuotaCap = input.memoryQuotaCap ?? this.defaultQuotaCap;
    const computeQuotaCap = input.computeQuotaCap ?? this.defaultQuotaCap;
    const title = input.title?.trim() || `Brand Creative: ${input.headline.trim()}`;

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

    const savedBrandDna = await IntelMediaRepo.upsertBrandDna(tx, {
      ...extractedDna,
      workspaceId: input.workspaceId,
      workspace_id: input.workspaceId,
      nowMs: baseNowMs + 100,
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

    const savedAsset = await IntelMediaRepo.insertCreativeAsset(tx, {
      workspaceId: input.workspaceId,
      deliverableCode: input.deliverableCode,
      assetKind: 'IMAGE',
      formatId: input.formatId,
      providerUsed: creativeRender.provider_used,
      assetUrl: creativeRender.image_url,
      width: creativeRender.width,
      height: creativeRender.height,
      headline: input.headline,
      metadataJson: {
        brandUrl: savedBrandDna.url,
        brandName: savedBrandDna.brand_name,
        ...(creativeRender.foreground_hex
          ? { foregroundHex: creativeRender.foreground_hex }
          : {}),
        ...(creativeRender.background_hex
          ? { backgroundHex: creativeRender.background_hex }
          : {}),
        ...(creativeRender.wcag_contrast_ratio !== undefined
          ? { wcagContrastRatio: creativeRender.wcag_contrast_ratio }
          : {}),
      },
      nowMs: baseNowMs + 200,
    });

    const qaReceipt = {
      passed: true,
      assetId: savedAsset.id,
      formatId: input.formatId,
      providerUsed: creativeRender.provider_used,
      width: creativeRender.width,
      height: creativeRender.height,
      imageUrl: creativeRender.image_url,
      wcagContrastRatio: creativeRender.wcag_contrast_ratio ?? null,
      wcagCompliant:
        creativeRender.wcag_contrast_ratio !== undefined
          ? creativeRender.wcag_contrast_ratio >= MIN_WCAG_CONTRAST_RATIO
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
        `(${savedBrandDna.primary_colors.join(', ')}) and rendered ${input.formatId} (${creativeRender.width}x${creativeRender.height}) ` +
        `via ${creativeRender.provider_used}. Ready for human review.`,
    });

    return {
      deliverable,
      custodyEvents,
      brandDna: savedBrandDna,
      creativeAsset: savedAsset,
      creativeRender,
      a2uiPassport,
      a2uiBriefing,
    };
  }

  async runVideoClipDeliverable(
    tx: DbClient,
    input: RunVideoClipDeliverableInput,
  ): Promise<VideoClipDeliverableResult> {
    const baseNowMs = input.nowMs ?? Date.now();
    const computeQuotaCap = input.computeQuotaCap ?? this.defaultQuotaCap;
    const title = input.title?.trim() || `9:16 Short Clip: ${input.deliverableCode}`;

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

    const savedAsset = await IntelMediaRepo.insertCreativeAsset(tx, {
      workspaceId: input.workspaceId,
      deliverableCode: input.deliverableCode,
      assetKind: 'VIDEO_CLIP',
      formatId: 'vertical_9x16',
      providerUsed: clip.face_tracking_mode ?? 'center_fallback',
      assetUrl: clip.clip_video_url,
      width: clip.width,
      height: clip.height,
      overallScore: clip.overall_score,
      metadataJson: {
        captionCount: clip.captions.length,
        retentionPoints: clip.predicted_retention_curve.length,
        ...(clip.subtitle_ass_url ? { subtitleAssUrl: clip.subtitle_ass_url } : {}),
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
          width: clip.width,
          height: clip.height,
          overallScore: clip.overall_score,
          clipVideoUrl: clip.clip_video_url,
          faceTrackingMode: clip.face_tracking_mode ?? 'center_fallback',
        },
      });

    const a2uiBriefing = compileAgentOutputToA2ui({
      surfaceId: `foundry-briefing:${input.deliverableCode}`,
      rawText:
        `Video Short ${input.deliverableCode}: Produced ${clip.width}x${clip.height} vertical clip ` +
        `with retention score ${clip.overall_score}/100 and ${clip.captions.length} caption cues.`,
    });

    return {
      deliverable,
      custodyEvents,
      clip,
      creativeAsset: savedAsset,
      a2uiPassport,
      a2uiBriefing,
    };
  }

  async runAvatarDepthHeadBuild(
    tx: DbClient,
    input: RunAvatarDepthHeadBuildInput,
  ): Promise<AvatarDepthHeadBuildResult> {
    const baseNowMs = input.nowMs ?? Date.now();
    const memoryQuotaCap = input.memoryQuotaCap ?? this.defaultQuotaCap;
    const computeQuotaCap = input.computeQuotaCap ?? this.defaultQuotaCap;
    const targetOccupantId = input.targetOccupantId?.trim() || input.actorOccupantId;
    const deliverableCode =
      input.deliverableCode?.trim() ||
      `DLV-AVATAR-${baseNowMs}-${++this.autoCodeSeq}`;
    const title =
      input.title?.trim() || `Volumetric Floating Head: ${targetOccupantId}`;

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

    const savedMesh = await IntelMediaRepo.insertAvatarDepthMesh(tx, {
      workspaceId: input.workspaceId,
      occupantId: targetOccupantId,
      sourceKind: input.sourceKind ?? 'SELFIE_IMAGE',
      width: mesh.width,
      height: mesh.height,
      depthGrid: mesh.depth_grid,
      meshJsonUrl: mesh.mesh_json_url,
      glbUrl: mesh.glb_url,
      ...(mesh.albedo_url ? { albedoUrl: mesh.albedo_url } : {}),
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

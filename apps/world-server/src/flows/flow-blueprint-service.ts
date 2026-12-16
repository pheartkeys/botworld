import {
  CivicChunksRepo,
  FlowsRepo,
  withTenantContext,
  type DbClient,
  type DbPool,
} from '@botworld/db';
import { scanPublicWriteForSecretsOrPii } from '@botworld/mcp-crosswalk';
import {
  FlowBlueprintSchema,
  FlowDomainSchema,
  FlowEdgeSchema,
  FlowNodeSchema,
  type FlowBlueprint,
  type FlowBlueprintStatus,
  type FlowDomain,
  type FlowEdge,
  type FlowNode,
  type FlowRunRecord,
  type FlowVariant,
} from '@botworld/shared';
import type { UtilityGridService } from '../civic/utility-grid.js';
import type { DeliverableLifecycleService } from '../deliverables/lifecycle-service.js';
import type { GatekeeperService } from '../gatekeeper/gatekeeper-service.js';
import type { CommonsRegistryService } from '../intercompany/commons-registry-service.js';

const DEFAULT_SAFETY_SCRUB_QUOTA_CAP = 10_000;
const CONTROL_VARIANT_NAME = 'Control (Variant A)';
const FULL_TRAFFIC_BPS = 10_000;

export class InvalidFlowBlueprintGraphError extends Error {
  override readonly name = 'InvalidFlowBlueprintGraphError';
  readonly statusCode = 400 as const;
  readonly code = 'INVALID_FLOW_BLUEPRINT_GRAPH' as const;

  constructor(message: string) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class FlowBlueprintServiceError extends Error {
  override readonly name = 'FlowBlueprintServiceError';
  readonly statusCode: number;
  readonly code: string;

  constructor(
    message: string,
    code: string = 'FLOW_BLUEPRINT_ERROR',
    statusCode: number = 400,
  ) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface FlowBlueprintServiceDeps {
  gatekeeper: GatekeeperService;
  deliverables: DeliverableLifecycleService;
  commons: CommonsRegistryService;
  utilityGrid?: UtilityGridService;
  dbPool?: DbPool;
}

export type ValidateBlueprintGraphInput = Pick<
  FlowBlueprint,
  'domain' | 'semver' | 'nodes' | 'edges'
> & {
  slaTargetMs?: number;
};

export interface CreateBlueprintInput {
  workspaceId?: string;
  domain: FlowDomain;
  slug: string;
  title: string;
  semver: string;
  slaTargetMs?: number;
  nodes: FlowNode[];
  edges: FlowEdge[];
  status?: FlowBlueprintStatus;
  nowMs?: number;
}

export interface UpdateBlueprintInput {
  blueprintId: string;
  workspaceId?: string;
  domain?: FlowDomain;
  title?: string;
  semver?: string;
  slaTargetMs?: number | null;
  nodes?: FlowNode[];
  edges?: FlowEdge[];
  status?: FlowBlueprintStatus;
  nowMs?: number;
}

export interface CreateExperimentVariantInput {
  workspaceId?: string;
  blueprintId: string;
  name: string;
  nodesOverride: FlowNode[];
  edgesOverride: FlowEdge[];
  trafficWeightBps: number;
  rebalanceExisting?: boolean;
  nowMs?: number;
}

export interface PublishToBoulevardShowroomInput {
  workspaceId: string;
  actorOccupantId: string;
  blueprintId: string;
  showroomSlug: string;
  parcelCode: string;
  royaltyBps: number;
  hireEscrowCredits: number;
  approvalGrantId?: string;
  deliverableCode?: string;
  summary?: string;
  chunkX?: number;
  chunkZ?: number;
  nowMs?: number;
}

export interface PublishToBoulevardShowroomResult {
  showroomSlug: string;
  commonsPublicationId: string;
  zone: 'BLUEPRINT_BOULEVARD';
  parcelCode: string;
  chunkX: number;
  chunkZ: number;
}

export interface StepTimingInput {
  activeMs: number;
  waitMs: number;
  reworked?: boolean;
}

export interface ExecuteFlowRunInput {
  workspaceId: string;
  blueprintId: string;
  variantId: string;
  subjectKey: string;
  actorOccupantId: string;
  stepTimingsMs?: StepTimingInput[];
  converted?: boolean;
  revenueCents?: number;
  spawnDeliverableCode?: string;
  linkedDeliverableCode?: string;
  deliverableTitle?: string;
  nowMs?: number;
}

export interface EnsureBlueprintActiveInput {
  blueprintId: string;
  workspaceId?: string;
  nowMs?: number;
}

export interface EnsureBlueprintActiveResult {
  blueprintId: string;
  domain: FlowDomain;
  status: FlowBlueprintStatus;
  blueprint: FlowBlueprint;
}

function isDbClient(candidate: unknown): candidate is DbClient {
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    'query' in candidate &&
    typeof (candidate as { query: unknown }).query === 'function'
  );
}

function assertNonEmptyString(
  value: unknown,
  fieldName: string,
): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new InvalidFlowBlueprintGraphError(
      `${fieldName} must be a non-empty string`,
    );
  }
  return value.trim();
}

function parsePreferredBoulevardX(parcelCode: string): number {
  const match = /(\d+)/.exec(parcelCode);
  if (match) {
    const parsed = Number.parseInt(match[1], 10);
    if (Number.isSafeInteger(parsed) && parsed >= 0 && parsed < 10_000) {
      return 10 + parsed;
    }
  }
  return 10;
}

/**
 * Unified `FlowBlueprintService` guaranteeing 100% parity across
 * `OPERATIONAL_PROCESS`, `SALES_FUNNEL`, and `HYBRID_VALUE_STREAM`:
 * - Kahn's topological DAG & `@semver` block validator prior to persistence
 * - Unified runtime (`executeFlowRun`) tracking cycle time, queue wait, rework, SLA, conversion, revenue & `DLV-*` capsules
 * - Secret/PII-scrubbed, Gatekeeper-authorized (`Blueprint.PublishPublic`) 3D Blueprint Boulevard publisher
 */
export class FlowBlueprintService {
  private readonly gatekeeper: GatekeeperService;
  private readonly deliverables: DeliverableLifecycleService;
  private readonly commons: CommonsRegistryService;
  private readonly utilityGrid?: UtilityGridService;
  private readonly dbPool?: DbPool;

  constructor(deps: FlowBlueprintServiceDeps) {
    this.gatekeeper = deps.gatekeeper;
    this.deliverables = deps.deliverables;
    this.commons = deps.commons;
    this.utilityGrid = deps.utilityGrid;
    this.dbPool = deps.dbPool;
    this.ensureBlueprintActive = this.ensureBlueprintActive.bind(this);
  }

  validateBlueprintGraph(input: ValidateBlueprintGraphInput): {
    topologicalOrder: string[];
  } {
    const domainParse = FlowDomainSchema.safeParse(input.domain);
    if (!domainParse.success) {
      throw new InvalidFlowBlueprintGraphError(
        `Invalid blueprint domain "${String(input.domain)}"`,
      );
    }

    const semverParse = FlowBlueprintSchema.shape.semver.safeParse(input.semver);
    if (!semverParse.success) {
      throw new InvalidFlowBlueprintGraphError(
        `Blueprint semver "${String(input.semver)}" must match <major>.<minor>.<patch>`,
      );
    }

    if (
      input.slaTargetMs !== undefined &&
      (!Number.isSafeInteger(input.slaTargetMs) || input.slaTargetMs <= 0)
    ) {
      throw new InvalidFlowBlueprintGraphError(
        `Blueprint slaTargetMs must be a positive integer (received ${String(input.slaTargetMs)})`,
      );
    }

    if (!Array.isArray(input.nodes) || input.nodes.length === 0) {
      throw new InvalidFlowBlueprintGraphError(
        'FlowBlueprint must contain at least one node',
      );
    }
    if (!Array.isArray(input.edges)) {
      throw new InvalidFlowBlueprintGraphError(
        'FlowBlueprint edges must be an array',
      );
    }

    const nodeIds: string[] = [];
    const nodeSet = new Set<string>();
    const inDegree = new Map<string, number>();
    const adjacency = new Map<string, string[]>();

    for (let i = 0; i < input.nodes.length; i++) {
      const parsedNode = FlowNodeSchema.safeParse(input.nodes[i]);
      if (!parsedNode.success) {
        const msg = parsedNode.error.issues
          .map((issue) => `${issue.path.join('.') || 'node'}: ${issue.message}`)
          .join('; ');
        throw new InvalidFlowBlueprintGraphError(
          `Invalid FlowNode at index ${i}: ${msg}`,
        );
      }
      const nodeId = parsedNode.data.id;
      if (nodeSet.has(nodeId)) {
        throw new InvalidFlowBlueprintGraphError(
          `Duplicate FlowNode id "${nodeId}" in blueprint DAG`,
        );
      }
      nodeSet.add(nodeId);
      nodeIds.push(nodeId);
      inDegree.set(nodeId, 0);
      adjacency.set(nodeId, []);
    }

    for (let i = 0; i < input.edges.length; i++) {
      const parsedEdge = FlowEdgeSchema.safeParse(input.edges[i]);
      if (!parsedEdge.success) {
        const msg = parsedEdge.error.issues
          .map((issue) => `${issue.path.join('.') || 'edge'}: ${issue.message}`)
          .join('; ');
        throw new InvalidFlowBlueprintGraphError(
          `Invalid FlowEdge at index ${i}: ${msg}`,
        );
      }
      const { fromNodeId, toNodeId } = parsedEdge.data;
      if (!nodeSet.has(fromNodeId) || !nodeSet.has(toNodeId)) {
        throw new InvalidFlowBlueprintGraphError(
          `Dangling FlowEdge "${fromNodeId}" -> "${toNodeId}": endpoint node does not exist`,
        );
      }
      if (fromNodeId === toNodeId) {
        throw new InvalidFlowBlueprintGraphError(
          `Self-loop detected on node "${fromNodeId}" in FlowBlueprint DAG`,
        );
      }
      adjacency.get(fromNodeId)!.push(toNodeId);
      inDegree.set(toNodeId, (inDegree.get(toNodeId) ?? 0) + 1);
    }

    // Kahn's topological sort
    const queue: string[] = [];
    for (const nodeId of nodeIds) {
      if (inDegree.get(nodeId) === 0) {
        queue.push(nodeId);
      }
    }

    const topologicalOrder: string[] = [];
    let head = 0;
    while (head < queue.length) {
      const current = queue[head++];
      topologicalOrder.push(current);
      const neighbors = adjacency.get(current) ?? [];
      for (const nextId of neighbors) {
        const remaining = (inDegree.get(nextId) ?? 0) - 1;
        inDegree.set(nextId, remaining);
        if (remaining === 0) {
          queue.push(nextId);
        }
      }
    }

    if (topologicalOrder.length !== nodeIds.length) {
      throw new InvalidFlowBlueprintGraphError(
        'Cycle detected in FlowBlueprint DAG; blueprints must be acyclic',
      );
    }

    return { topologicalOrder };
  }

  async createBlueprint(
    tx: DbClient,
    input: CreateBlueprintInput,
  ): Promise<{ blueprint: FlowBlueprint; controlVariant: FlowVariant }> {
    const slug = assertNonEmptyString(input.slug, 'slug');
    const title = assertNonEmptyString(input.title, 'title');

    this.validateBlueprintGraph({
      domain: input.domain,
      semver: input.semver,
      slaTargetMs: input.slaTargetMs,
      nodes: input.nodes,
      edges: input.edges,
    });

    const nowMs = input.nowMs ?? Date.now();
    const blueprint = await FlowsRepo.insertBlueprint(tx, {
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      domain: input.domain,
      slug,
      title,
      semver: input.semver,
      ...(input.slaTargetMs !== undefined ? { slaTargetMs: input.slaTargetMs } : {}),
      nodes: input.nodes,
      edges: input.edges,
      status: input.status ?? 'DRAFT',
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    });

    const controlVariant = await FlowsRepo.insertVariant(tx, {
      workspaceId: blueprint.workspaceId,
      blueprintId: blueprint.id,
      name: CONTROL_VARIANT_NAME,
      nodesOverride: blueprint.nodes,
      edgesOverride: blueprint.edges,
      trafficWeightBps: FULL_TRAFFIC_BPS,
      createdAtMs: nowMs,
    });

    return { blueprint, controlVariant };
  }

  async updateBlueprint(
    tx: DbClient,
    input: UpdateBlueprintInput,
  ): Promise<FlowBlueprint> {
    const existing = await FlowsRepo.getBlueprintById(tx, input.blueprintId);
    if (
      !existing ||
      (input.workspaceId && existing.workspaceId !== input.workspaceId)
    ) {
      throw new FlowBlueprintServiceError(
        `FlowBlueprint ${input.blueprintId} not found`,
        'FLOW_BLUEPRINT_NOT_FOUND',
        404,
      );
    }

    const nextDomain = input.domain ?? existing.domain;
    const nextSemver = input.semver ?? existing.semver;
    const nextNodes = input.nodes ?? existing.nodes;
    const nextEdges = input.edges ?? existing.edges;
    const nextSlaTargetMs =
      input.slaTargetMs === null
        ? undefined
        : (input.slaTargetMs ?? existing.slaTargetMs);

    this.validateBlueprintGraph({
      domain: nextDomain,
      semver: nextSemver,
      slaTargetMs: nextSlaTargetMs,
      nodes: nextNodes,
      edges: nextEdges,
    });

    return FlowsRepo.updateBlueprint(tx, {
      id: existing.id,
      ...(input.domain !== undefined ? { domain: input.domain } : {}),
      ...(input.title !== undefined
        ? { title: assertNonEmptyString(input.title, 'title') }
        : {}),
      ...(input.semver !== undefined ? { semver: input.semver } : {}),
      ...(input.slaTargetMs !== undefined
        ? { slaTargetMs: input.slaTargetMs }
        : {}),
      ...(input.nodes !== undefined ? { nodes: input.nodes } : {}),
      ...(input.edges !== undefined ? { edges: input.edges } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      nowMs: input.nowMs ?? Date.now(),
    });
  }

  async createExperimentVariant(
    tx: DbClient,
    input: CreateExperimentVariantInput,
  ): Promise<FlowVariant> {
    const blueprint = await FlowsRepo.getBlueprintById(tx, input.blueprintId);
    if (
      !blueprint ||
      (input.workspaceId && blueprint.workspaceId !== input.workspaceId)
    ) {
      throw new FlowBlueprintServiceError(
        `FlowBlueprint ${input.blueprintId} not found`,
        'FLOW_BLUEPRINT_NOT_FOUND',
        404,
      );
    }

    const name = assertNonEmptyString(input.name, 'variant name');
    if (
      !Number.isInteger(input.trafficWeightBps) ||
      input.trafficWeightBps < 0 ||
      input.trafficWeightBps > FULL_TRAFFIC_BPS
    ) {
      throw new FlowBlueprintServiceError(
        `trafficWeightBps must be an integer between 0 and ${FULL_TRAFFIC_BPS}`,
        'INVALID_TRAFFIC_WEIGHT',
        400,
      );
    }

    this.validateBlueprintGraph({
      domain: blueprint.domain,
      semver: blueprint.semver,
      slaTargetMs: blueprint.slaTargetMs,
      nodes: input.nodesOverride,
      edges: input.edgesOverride,
    });

    const shouldRebalance = input.rebalanceExisting ?? true;
    if (shouldRebalance && input.trafficWeightBps > 0) {
      const existingVariants = await FlowsRepo.listVariants(tx, blueprint.id);
      const existingSum = existingVariants.reduce(
        (sum, v) => sum + v.trafficWeightBps,
        0,
      );
      if (existingVariants.length > 0 && existingSum > 0) {
        const remainingBps = FULL_TRAFFIC_BPS - input.trafficWeightBps;
        const updates = existingVariants.map((v) => ({
          variantId: v.id,
          trafficWeightBps: Math.floor((v.trafficWeightBps * remainingBps) / existingSum),
        }));
        const allocated = updates.reduce((sum, u) => sum + u.trafficWeightBps, 0);
        const remainder = remainingBps - allocated;
        if (remainder > 0) {
          const targetIdx = updates.findIndex((_, idx) => existingVariants[idx].trafficWeightBps > 0);
          const pickIdx = targetIdx >= 0 ? targetIdx : 0;
          updates[pickIdx].trafficWeightBps += remainder;
        }
        await FlowsRepo.updateVariantTrafficWeights(tx, {
          blueprintId: blueprint.id,
          weights: updates,
        });
      }
    }

    return FlowsRepo.insertVariant(tx, {
      workspaceId: blueprint.workspaceId,
      blueprintId: blueprint.id,
      name,
      nodesOverride: input.nodesOverride,
      edgesOverride: input.edgesOverride,
      trafficWeightBps: input.trafficWeightBps,
      createdAtMs: input.nowMs ?? Date.now(),
    });
  }

  async publishToBoulevardShowroom(
    tx: DbClient,
    input: PublishToBoulevardShowroomInput,
  ): Promise<PublishToBoulevardShowroomResult> {
    const workspaceId = input.workspaceId.trim();
    const actorOccupantId = input.actorOccupantId.trim();
    const showroomSlug = input.showroomSlug.trim();
    const parcelCode = input.parcelCode.trim();
    const nowMs = input.nowMs ?? Date.now();

    if (!workspaceId || !actorOccupantId || !showroomSlug || !parcelCode) {
      throw new FlowBlueprintServiceError(
        'publishToBoulevardShowroom requires non-empty workspaceId, actorOccupantId, showroomSlug, and parcelCode',
        'INVALID_SHOWROOM_PUBLISH_INPUT',
        400,
      );
    }

    if (
      !Number.isInteger(input.royaltyBps) ||
      input.royaltyBps < 0 ||
      input.royaltyBps > 5_000
    ) {
      throw new FlowBlueprintServiceError(
        `royaltyBps must be an integer between 0 and 5000 (received ${String(input.royaltyBps)})`,
        'INVALID_SHOWROOM_PUBLISH_INPUT',
        400,
      );
    }

    if (
      !Number.isInteger(input.hireEscrowCredits) ||
      input.hireEscrowCredits < 0
    ) {
      throw new FlowBlueprintServiceError(
        'hireEscrowCredits must be a non-negative integer',
        'INVALID_SHOWROOM_PUBLISH_INPUT',
        400,
      );
    }

    const blueprint = await FlowsRepo.getBlueprintById(tx, input.blueprintId);
    if (!blueprint || blueprint.workspaceId !== workspaceId) {
      throw new FlowBlueprintServiceError(
        `FlowBlueprint ${input.blueprintId} not found in workspace`,
        'FLOW_BLUEPRINT_NOT_FOUND',
        404,
      );
    }

    this.validateBlueprintGraph({
      domain: blueprint.domain,
      semver: blueprint.semver,
      slaTargetMs: blueprint.slaTargetMs,
      nodes: blueprint.nodes,
      edges: blueprint.edges,
    });

    const summaryText =
      input.summary?.trim() ||
      `${blueprint.domain} blueprint ${blueprint.slug}@${blueprint.semver}`;

    // Mandatory secret/PII scan BEFORE Gatekeeper or public persistence
    const publicFields: Array<{ label: string; text: string }> = [
      { label: 'showroomSlug', text: showroomSlug },
      { label: 'parcelCode', text: parcelCode },
      { label: 'blueprintSlug', text: blueprint.slug },
      { label: 'title', text: blueprint.title },
      { label: 'summary', text: summaryText },
      { label: 'nodes', text: JSON.stringify(blueprint.nodes) },
      { label: 'edges', text: JSON.stringify(blueprint.edges) },
    ];
    for (const field of publicFields) {
      const scan = scanPublicWriteForSecretsOrPii(field.text);
      if (!scan.safe) {
        this.utilityGrid?.recordDraw({
          workspaceId,
          grid: 'SAFETY_SCRUB_PLANT',
          units: 1,
          quotaCap: DEFAULT_SAFETY_SCRUB_QUOTA_CAP,
        });
        throw new FlowBlueprintServiceError(
          `SECRET_OR_PII_DETECTED: Showroom field "${field.label}" contains prohibited secrets or PII (${scan.reasons.join(', ')})`,
          'SECRET_OR_PII_DETECTED',
          400,
        );
      }
    }

    await this.gatekeeper.authorizeOrThrow(tx, {
      workspaceId,
      actorOccupantId,
      actionKey: 'Blueprint.PublishPublic',
      spendCredits: 0,
      ...(input.deliverableCode ? { deliverableCode: input.deliverableCode } : {}),
      summary: `Publish ${blueprint.domain} blueprint "${blueprint.title}" to Blueprint Boulevard (${showroomSlug})`,
      ...(input.approvalGrantId ? { approvalGrantId: input.approvalGrantId } : {}),
      nowMs,
    });

    const existingShowroom = await FlowsRepo.getPublishedShowroomBySlug(
      tx,
      showroomSlug,
    );
    if (existingShowroom && existingShowroom.workspaceId !== workspaceId) {
      throw new FlowBlueprintServiceError(
        `Showroom slug "${showroomSlug}" is already published by another workspace`,
        'SHOWROOM_SLUG_CONFLICT',
        409,
      );
    }

    let commonsPublicationId = existingShowroom?.commonsPublicationId;
    if (!commonsPublicationId) {
      const pub = await this.commons.publishToCommons(tx, {
        authorWorkspaceId: workspaceId,
        kind: blueprint.domain,
        slug: showroomSlug,
        title: blueprint.title,
        summary: summaryText,
        artifactSpecJson: {
          blueprintId: blueprint.id,
          blueprintSlug: blueprint.slug,
          semver: blueprint.semver,
          domain: blueprint.domain,
          slaTargetMs: blueprint.slaTargetMs ?? null,
          nodes: blueprint.nodes,
          edges: blueprint.edges,
        },
        royaltyBps: input.royaltyBps,
        nowMs,
      });
      commonsPublicationId = pub.id;
    }

    // Allocate or reuse BLUEPRINT_BOULEVARD chunk without overwriting unrelated civic/tenant parcels
    const allChunks = await CivicChunksRepo.listChunks(tx);
    const matchingExistingChunk = allChunks.find(
      (c) =>
        c.zone === 'BLUEPRINT_BOULEVARD' &&
        c.ownerWorkspaceId === workspaceId &&
        (c.metadataJson.showroomSlug === showroomSlug ||
          c.metadataJson.parcelCode === parcelCode),
    );

    let chunkX: number;
    let chunkZ: number;
    if (input.chunkX !== undefined && input.chunkZ !== undefined) {
      const occupant = allChunks.find(
        (c) => c.chunkX === input.chunkX && c.chunkZ === input.chunkZ,
      );
      if (
        occupant &&
        occupant.zone !== 'FRONTIER_RESERVE' &&
        !(
          occupant.zone === 'BLUEPRINT_BOULEVARD' &&
          occupant.ownerWorkspaceId === workspaceId &&
          (occupant.metadataJson.showroomSlug === showroomSlug ||
            occupant.metadataJson.parcelCode === parcelCode)
        )
      ) {
        throw new FlowBlueprintServiceError(
          `Chunk (${input.chunkX}, ${input.chunkZ}) is already occupied by ${occupant.zone}`,
          'BOULEVARD_CHUNK_OCCUPIED',
          409,
        );
      }
      chunkX = input.chunkX;
      chunkZ = input.chunkZ;
    } else if (matchingExistingChunk) {
      chunkX = matchingExistingChunk.chunkX;
      chunkZ = matchingExistingChunk.chunkZ;
    } else {
      const occupiedKeys = new Set(
        allChunks.map((c) => `${c.chunkX}:${c.chunkZ}`),
      );
      let candidateX = parsePreferredBoulevardX(parcelCode);
      const candidateZ = 0;
      while (occupiedKeys.has(`${candidateX}:${candidateZ}`)) {
        candidateX += 1;
      }
      chunkX = candidateX;
      chunkZ = candidateZ;
    }

    await CivicChunksRepo.upsertChunk(tx, {
      chunkX,
      chunkZ,
      zone: 'BLUEPRINT_BOULEVARD',
      ownerWorkspaceId: workspaceId,
      label: blueprint.title,
      metadataJson: {
        parcelCode,
        showroomSlug,
        blueprintId: blueprint.id,
        commonsPublicationId,
        domain: blueprint.domain,
      },
      updatedAtMs: nowMs,
    });

    await FlowsRepo.upsertBoulevardShowroom(tx, {
      workspaceId,
      blueprintId: blueprint.id,
      commonsPublicationId,
      slug: showroomSlug,
      domain: blueprint.domain,
      title: blueprint.title,
      parcelCode,
      hireEscrowCredits: input.hireEscrowCredits,
      publicSnapshotJson: {
        semver: blueprint.semver,
        slaTargetMs: blueprint.slaTargetMs ?? null,
        nodes: blueprint.nodes,
        edges: blueprint.edges,
        parcelCode,
        chunkX,
        chunkZ,
      },
      status: 'PUBLISHED',
      nowMs,
    });

    await FlowsRepo.updateBlueprintStatus(tx, {
      id: blueprint.id,
      status: 'PUBLISHED',
      nowMs,
    });

    return {
      showroomSlug,
      commonsPublicationId,
      zone: 'BLUEPRINT_BOULEVARD',
      parcelCode,
      chunkX,
      chunkZ,
    };
  }

  async executeFlowRun(
    tx: DbClient,
    input: ExecuteFlowRunInput,
  ): Promise<FlowRunRecord> {
    const blueprint = await FlowsRepo.getBlueprintById(tx, input.blueprintId);
    if (!blueprint || blueprint.workspaceId !== input.workspaceId) {
      throw new FlowBlueprintServiceError(
        `FlowBlueprint ${input.blueprintId} not found`,
        'FLOW_BLUEPRINT_NOT_FOUND',
        404,
      );
    }

    const variants = await FlowsRepo.listVariants(tx, blueprint.id);
    const variant = variants.find((v) => v.id === input.variantId);
    if (!variant) {
      throw new FlowBlueprintServiceError(
        `FlowVariant ${input.variantId} not found on blueprint ${blueprint.id}`,
        'FLOW_VARIANT_NOT_FOUND',
        404,
      );
    }

    const nowMs = input.nowMs ?? Date.now();
    const stepTimings = input.stepTimingsMs ?? [];
    let cycleTimeMs = 0;
    let queueWaitMs = 0;
    let reworkCount = 0;

    for (const step of stepTimings) {
      if (
        !Number.isFinite(step.activeMs) ||
        step.activeMs < 0 ||
        !Number.isFinite(step.waitMs) ||
        step.waitMs < 0
      ) {
        throw new FlowBlueprintServiceError(
          'Step timings activeMs and waitMs must be finite non-negative numbers',
          'INVALID_STEP_TIMING',
          400,
        );
      }
      cycleTimeMs += Math.round(step.activeMs);
      queueWaitMs += Math.round(step.waitMs);
      if (step.reworked) {
        reworkCount += 1;
      }
    }

    const revenueCents = input.revenueCents ?? 0;
    if (!Number.isInteger(revenueCents) || revenueCents < 0) {
      throw new FlowBlueprintServiceError(
        `revenueCents must be a non-negative integer (received ${String(revenueCents)})`,
        'INVALID_FLOW_RUN_REVENUE',
        400,
      );
    }

    const totalElapsedMs = cycleTimeMs + queueWaitMs;
    const slaMet =
      blueprint.slaTargetMs !== undefined
        ? totalElapsedMs <= blueprint.slaTargetMs
        : true;

    let deliverableCode = input.linkedDeliverableCode;
    if (input.spawnDeliverableCode) {
      const spawned = await this.deliverables.spawnDeliverable(tx, {
        code: input.spawnDeliverableCode,
        title:
          input.deliverableTitle?.trim() ||
          `${blueprint.title} (${input.subjectKey})`,
        actorOccupantId: input.actorOccupantId,
        nowMs,
      });
      deliverableCode = spawned.code;
    }

    return FlowsRepo.insertFlowRun(tx, {
      workspaceId: input.workspaceId,
      blueprintId: blueprint.id,
      variantId: variant.id,
      subjectKey: input.subjectKey.trim() || 'anonymous',
      actorOccupantId: input.actorOccupantId.trim() || 'system',
      cycleTimeMs,
      queueWaitMs,
      reworkCount,
      slaMet,
      converted: Boolean(input.converted),
      revenueCents,
      ...(deliverableCode ? { deliverableCode } : {}),
      createdAtMs: nowMs,
    });
  }

  /**
   * Plan 5 `BmlCampaignOrchestrator` seam: validates the blueprint DAG and ensures
   * a `DRAFT` blueprint is transitioned to `ACTIVE`.
   */
  ensureBlueprintActive(
    tx: DbClient,
    input: EnsureBlueprintActiveInput,
  ): Promise<EnsureBlueprintActiveResult>;
  ensureBlueprintActive(
    input: EnsureBlueprintActiveInput,
  ): Promise<EnsureBlueprintActiveResult>;
  async ensureBlueprintActive(
    txOrInput: DbClient | EnsureBlueprintActiveInput,
    maybeInput?: EnsureBlueprintActiveInput,
  ): Promise<EnsureBlueprintActiveResult> {
    if (isDbClient(txOrInput) && maybeInput !== undefined) {
      return this.ensureBlueprintActiveWithClient(txOrInput, maybeInput);
    }
    const input = txOrInput as EnsureBlueprintActiveInput;
    if (!this.dbPool || !input.workspaceId) {
      throw new FlowBlueprintServiceError(
        'ensureBlueprintActive requires a DbClient transaction or configured dbPool with workspaceId',
        'FLOW_DB_CONTEXT_REQUIRED',
        400,
      );
    }
    return withTenantContext(
      this.dbPool,
      { workspaceId: input.workspaceId },
      (tx) => this.ensureBlueprintActiveWithClient(tx, input),
    );
  }

  private async ensureBlueprintActiveWithClient(
    tx: DbClient,
    input: EnsureBlueprintActiveInput,
  ): Promise<EnsureBlueprintActiveResult> {
    const blueprint = await FlowsRepo.getBlueprintById(tx, input.blueprintId);
    if (
      !blueprint ||
      (input.workspaceId && blueprint.workspaceId !== input.workspaceId)
    ) {
      throw new FlowBlueprintServiceError(
        `FlowBlueprint ${input.blueprintId} not found`,
        'FLOW_BLUEPRINT_NOT_FOUND',
        404,
      );
    }

    if (blueprint.status === 'ARCHIVED') {
      throw new FlowBlueprintServiceError(
        `FlowBlueprint ${blueprint.id} is ARCHIVED and cannot be activated`,
        'FLOW_BLUEPRINT_ARCHIVED',
        409,
      );
    }

    this.validateBlueprintGraph({
      domain: blueprint.domain,
      semver: blueprint.semver,
      slaTargetMs: blueprint.slaTargetMs,
      nodes: blueprint.nodes,
      edges: blueprint.edges,
    });

    const activeBlueprint =
      blueprint.status === 'DRAFT'
        ? await FlowsRepo.updateBlueprintStatus(tx, {
            id: blueprint.id,
            status: 'ACTIVE',
            nowMs: input.nowMs ?? Date.now(),
          })
        : blueprint;

    return {
      blueprintId: activeBlueprint.id,
      domain: activeBlueprint.domain,
      status: activeBlueprint.status,
      blueprint: activeBlueprint,
    };
  }
}

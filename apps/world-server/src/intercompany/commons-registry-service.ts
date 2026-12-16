import {
  LedgerRepo,
  VisasCommonsRepo,
  type DbClient,
} from '@botworld/db';
import { scanPublicWriteForSecretsOrPii } from '@botworld/mcp-crosswalk';
import type {
  CommonsPublication,
  CommonsPublicationKind,
} from '@botworld/shared';
import type { UtilityGridService } from '../civic/utility-grid.js';
import {
  EscrowStateError,
  type SettlementLedgerService,
} from '../ledger/settlement-ledger-service.js';

export const MAX_CUMULATIVE_COMMONS_ROYALTY_BPS = 5_000;
const FORK_FOOT_TRAFFIC_BOOST = 5;
const BOUNTY_SETTLEMENT_FOOT_TRAFFIC_BOOST = 15;
const DEFAULT_SAFETY_SCRUB_QUOTA_CAP = 10_000;

export class CommonsLineageError extends Error {
  override readonly name = 'CommonsLineageError';
  readonly statusCode: number;
  readonly code: string;

  constructor(
    message: string,
    code: string = 'COMMONS_LINEAGE_ERROR',
    statusCode: number = 400,
  ) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface PublishToCommonsInput {
  authorWorkspaceId: string;
  kind: CommonsPublicationKind;
  slug: string;
  title: string;
  summary: string;
  artifactSpecJson: Record<string, unknown>;
  royaltyBps: number;
  parentPublicationIds?: string[];
  nowMs: number;
}

export interface ForkCommonsPublicationInput {
  sourcePublicationId: string;
  forkerWorkspaceId: string;
  newSlug: string;
  title: string;
  addedRoyaltyBps: number;
  nowMs: number;
}

export interface ComputeRoyaltySplitsInput {
  publicationId: string;
  grossAmountUnits: number;
}

export interface SettleCommonsBountyEscrowInput {
  escrowHoldId: string;
  publicationId: string;
  idempotencyKey: string;
  nowMs: number;
}

export interface CommonsRegistryServiceOptions {
  utilityGrid?: UtilityGridService;
}

function assertCommonsPublicContentSafe(
  workspaceId: string,
  fields: Array<{ label: string; text: string }>,
  utilityGrid?: UtilityGridService,
): void {
  for (const field of fields) {
    const scan = scanPublicWriteForSecretsOrPii(field.text);
    if (!scan.safe) {
      if (utilityGrid && workspaceId.trim().length > 0) {
        utilityGrid.recordDraw({
          workspaceId,
          grid: 'SAFETY_SCRUB_PLANT',
          units: 1,
          quotaCap: DEFAULT_SAFETY_SCRUB_QUOTA_CAP,
        });
      }
      throw new CommonsLineageError(
        `SECRET_OR_PII_DETECTED: Commons publication ${field.label} contains prohibited secrets or PII (${scan.reasons.join(', ')})`,
        'SECRET_OR_PII_DETECTED',
        400,
      );
    }
  }
}

/**
 * Open Commons Remix Royalty Registry enforcing:
 * - Secret & PII scrubbing via `scanPublicWriteForSecretsOrPii` before public persistence
 * - DAG cycle & duplicate parent rejection
 * - Hard `<= 5000` bps (`50%`) cap on cumulative upstream ancestry + publication remix royalties
 * - Integer floor royalty distribution across upstream lineage on escrow bounty settlement
 */
export class CommonsRegistryService {
  private readonly utilityGrid?: UtilityGridService;

  constructor(
    private readonly ledger: SettlementLedgerService,
    options: CommonsRegistryServiceOptions = {},
  ) {
    this.utilityGrid = options.utilityGrid;
  }

  async publishToCommons(
    tx: DbClient,
    input: PublishToCommonsInput,
  ): Promise<CommonsPublication> {
    const authorWorkspaceId = input.authorWorkspaceId.trim();
    const slug = input.slug.trim();
    const title = input.title.trim();
    const summary = input.summary.trim();

    if (!authorWorkspaceId || !slug || !title || !summary) {
      throw new CommonsLineageError(
        'Commons publication requires non-empty authorWorkspaceId, slug, title, and summary',
      );
    }

    if (
      !Number.isInteger(input.royaltyBps) ||
      input.royaltyBps < 0 ||
      input.royaltyBps > MAX_CUMULATIVE_COMMONS_ROYALTY_BPS
    ) {
      throw new CommonsLineageError(
        `Commons royaltyBps must be an integer between 0 and ${MAX_CUMULATIVE_COMMONS_ROYALTY_BPS} (received ${String(input.royaltyBps)})`,
      );
    }

    assertCommonsPublicContentSafe(
      authorWorkspaceId,
      [
        { label: 'slug', text: slug },
        { label: 'title', text: title },
        { label: 'summary', text: summary },
        { label: 'artifactSpecJson', text: JSON.stringify(input.artifactSpecJson ?? {}) },
      ],
      this.utilityGrid,
    );

    const parentIds = (input.parentPublicationIds ?? []).map((id) => id.trim());
    if (parentIds.some((id) => id.length === 0)) {
      throw new CommonsLineageError('Commons parentPublicationIds cannot contain empty IDs');
    }

    const uniqueParents = new Set(parentIds);
    if (uniqueParents.size !== parentIds.length) {
      throw new CommonsLineageError(
        'Duplicate or cyclic parentPublicationIds are not permitted in Commons lineage',
      );
    }

    const existingSlug = await VisasCommonsRepo.getCommonsPublicationBySlug(tx, slug);
    if (existingSlug) {
      throw new CommonsLineageError(
        `Commons publication slug "${slug}" already exists`,
        'COMMONS_SLUG_CONFLICT',
        409,
      );
    }

    // Collect distinct ancestors across all direct parents and enforce <= 5000 bps cumulative cap
    const distinctAncestors = new Map<string, CommonsPublication>();
    for (const parentId of parentIds) {
      const parentPub = await VisasCommonsRepo.getCommonsPublicationById(tx, parentId);
      if (!parentPub) {
        throw new CommonsLineageError(
          `Parent Commons publication ${parentId} was not found`,
          'COMMONS_PARENT_NOT_FOUND',
          404,
        );
      }
      if (parentPub.slug === slug) {
        throw new CommonsLineageError(
          `Cyclic Commons lineage detected on slug "${slug}"`,
        );
      }
      distinctAncestors.set(parentPub.id, parentPub);

      const upstream = await VisasCommonsRepo.listCommonsAncestry(tx, parentPub.id);
      for (const anc of upstream) {
        if (anc.slug === slug) {
          throw new CommonsLineageError(
            `Cyclic Commons lineage detected in upstream ancestry for "${slug}"`,
          );
        }
        distinctAncestors.set(anc.id, anc);
      }
    }

    const ancestryRoyaltyBps = Array.from(distinctAncestors.values()).reduce(
      (sum, anc) => sum + anc.royaltyBps,
      0,
    );
    const cumulativeRoyaltyBps = ancestryRoyaltyBps + input.royaltyBps;
    if (cumulativeRoyaltyBps > MAX_CUMULATIVE_COMMONS_ROYALTY_BPS) {
      throw new CommonsLineageError(
        `Cumulative Commons lineage royalty (${cumulativeRoyaltyBps} bps) exceeds maximum ${MAX_CUMULATIVE_COMMONS_ROYALTY_BPS} bps (50%) cap`,
        'COMMONS_ROYALTY_CAP_EXCEEDED',
        400,
      );
    }

    return VisasCommonsRepo.insertCommonsPublication(tx, {
      authorWorkspaceId,
      kind: input.kind,
      slug,
      title,
      summary,
      artifactSpecJson: input.artifactSpecJson,
      royaltyBps: input.royaltyBps,
      parentPublicationIds: parentIds,
      createdAtMs: input.nowMs,
    });
  }

  async forkCommonsPublication(
    tx: DbClient,
    input: ForkCommonsPublicationInput,
  ): Promise<CommonsPublication> {
    const sourcePub = await VisasCommonsRepo.getCommonsPublicationById(
      tx,
      input.sourcePublicationId.trim(),
    );
    if (!sourcePub) {
      throw new CommonsLineageError(
        `Source Commons publication ${input.sourcePublicationId} was not found`,
        'COMMONS_SOURCE_NOT_FOUND',
        404,
      );
    }

    const forked = await this.publishToCommons(tx, {
      authorWorkspaceId: input.forkerWorkspaceId,
      kind: sourcePub.kind,
      slug: input.newSlug,
      title: input.title,
      summary: sourcePub.summary,
      artifactSpecJson: sourcePub.artifactSpecJson ?? {},
      royaltyBps: input.addedRoyaltyBps,
      parentPublicationIds: [sourcePub.id],
      nowMs: input.nowMs,
    });

    await VisasCommonsRepo.incrementFootTrafficScore(tx, {
      publicationId: sourcePub.id,
      delta: FORK_FOOT_TRAFFIC_BOOST,
    });

    return forked;
  }

  async computeRoyaltySplits(
    tx: DbClient,
    input: ComputeRoyaltySplitsInput,
  ): Promise<Array<{ beneficiaryWorkspaceId: string; amountUnits: number }>> {
    if (
      !Number.isInteger(input.grossAmountUnits) ||
      input.grossAmountUnits < 0
    ) {
      throw new CommonsLineageError(
        `grossAmountUnits must be a non-negative integer (received ${String(input.grossAmountUnits)})`,
      );
    }
    if (input.grossAmountUnits === 0) {
      return [];
    }

    const ancestors = await VisasCommonsRepo.listCommonsAncestry(
      tx,
      input.publicationId.trim(),
    );
    const totalAncestryBps = ancestors.reduce((sum, a) => sum + a.royaltyBps, 0);
    if (totalAncestryBps > MAX_CUMULATIVE_COMMONS_ROYALTY_BPS) {
      throw new CommonsLineageError(
        `Corrupt Commons ancestry royalty (${totalAncestryBps} bps) exceeds ${MAX_CUMULATIVE_COMMONS_ROYALTY_BPS} bps`,
      );
    }

    const aggregated = new Map<string, number>();
    for (const ancestor of ancestors) {
      const shareUnits = Math.floor(
        (input.grossAmountUnits * ancestor.royaltyBps) / 10_000,
      );
      if (shareUnits > 0) {
        aggregated.set(
          ancestor.authorWorkspaceId,
          (aggregated.get(ancestor.authorWorkspaceId) ?? 0) + shareUnits,
        );
      }
    }

    return Array.from(aggregated.entries()).map(
      ([beneficiaryWorkspaceId, amountUnits]) => ({
        beneficiaryWorkspaceId,
        amountUnits,
      }),
    );
  }

  async settleCommonsBountyEscrow(
    tx: DbClient,
    input: SettleCommonsBountyEscrowInput,
  ): Promise<{
    creatorNetUnits: number;
    totalRoyaltyUnits: number;
    footTrafficScore: number;
  }> {
    const publicationId = input.publicationId.trim();
    const escrowHoldId = input.escrowHoldId.trim();

    const publication = await VisasCommonsRepo.getCommonsPublicationById(
      tx,
      publicationId,
    );
    if (!publication) {
      throw new CommonsLineageError(
        `Commons publication ${publicationId} was not found`,
        'COMMONS_PUBLICATION_NOT_FOUND',
        404,
      );
    }

    const hold = await LedgerRepo.getEscrowHoldById(tx, escrowHoldId);
    if (!hold) {
      throw new EscrowStateError(
        404,
        'ESCROW_HOLD_NOT_FOUND',
        `Escrow hold ${escrowHoldId} not found or inaccessible to current workspace`,
      );
    }

    const wasHeld = hold.status === 'HELD';
    const royaltySplits = await this.computeRoyaltySplits(tx, {
      publicationId,
      grossAmountUnits: hold.amountUnits,
    });
    const totalRoyaltyUnits = royaltySplits.reduce(
      (sum, split) => sum + split.amountUnits,
      0,
    );
    const creatorNetUnits = hold.amountUnits - totalRoyaltyUnits;

    await this.ledger.releaseEscrow(tx, {
      escrowHoldId,
      royaltySplits,
      idempotencyKey: input.idempotencyKey,
      nowMs: input.nowMs,
    });

    const finalFootTrafficScore = wasHeld
      ? (
          await VisasCommonsRepo.incrementFootTrafficScore(tx, {
            publicationId,
            delta: BOUNTY_SETTLEMENT_FOOT_TRAFFIC_BOOST,
          })
        ).footTrafficScore
      : publication.footTrafficScore;

    return {
      creatorNetUnits,
      totalRoyaltyUnits,
      footTrafficScore: finalFootTrafficScore,
    };
  }
}

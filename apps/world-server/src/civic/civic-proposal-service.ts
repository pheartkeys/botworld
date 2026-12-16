import {
  CivicProposalsRepo,
  type CivicProposalVoteTally,
  type DbClient,
} from '@botworld/db';
import { scanPublicWriteForSecretsOrPii } from '@botworld/mcp-crosswalk';
import type {
  CivicProposal,
  CivicProposalCategory,
  OccupantKind,
} from '@botworld/shared';
import type { UtilityGridService } from './utility-grid.js';

const DEFAULT_SAFETY_SCRUB_QUOTA_CAP = 10_000;

export class CivicProposalError extends Error {
  override readonly name = 'CivicProposalError';
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface SubmitCivicProposalInput {
  proposerOccupantId: string;
  proposerKind: OccupantKind;
  proposerWorkspaceId: string;
  category: CivicProposalCategory;
  title: string;
  description: string;
  nowMs: number;
}

export interface CastCivicVoteInput {
  proposalId: string;
  voterOccupantId: string;
  voterKind: OccupantKind;
  voterWorkspaceId: string;
  choice: 'FOR' | 'AGAINST';
  nowMs: number;
}

export interface CivicProposalServiceOptions {
  utilityGrid?: UtilityGridService;
}

/**
 * City Hall `civic_proposals` service enforcing public PII/secret scrubbing and
 * sybil-resistant workspace-capped bot voting (`max 1.0` aggregate bot vote weight per workspace;
 * quorum requires `humanVotesFor >= 2 && (humanVotesFor + botWeightedVotesFor) >= 3`).
 */
export class CivicProposalService {
  private readonly utilityGrid?: UtilityGridService;

  constructor(options: CivicProposalServiceOptions = {}) {
    this.utilityGrid = options.utilityGrid;
  }

  async submitProposal(
    tx: DbClient,
    input: SubmitCivicProposalInput,
  ): Promise<CivicProposal> {
    const proposerOccupantId = input.proposerOccupantId.trim();
    const proposerWorkspaceId = input.proposerWorkspaceId.trim();
    const title = input.title.trim();
    const description = input.description.trim();

    if (!proposerOccupantId || !proposerWorkspaceId || !title || !description) {
      throw new CivicProposalError(
        400,
        'INVALID_CIVIC_PROPOSAL',
        'City Hall proposal requires non-empty proposer identity, title, and description.',
      );
    }

    for (const [label, text] of [
      ['title', title],
      ['description', description],
    ] as const) {
      const scan = scanPublicWriteForSecretsOrPii(text);
      if (!scan.safe) {
        if (this.utilityGrid) {
          this.utilityGrid.recordDraw({
            workspaceId: proposerWorkspaceId,
            grid: 'SAFETY_SCRUB_PLANT',
            units: 1,
            quotaCap: DEFAULT_SAFETY_SCRUB_QUOTA_CAP,
          });
        }
        throw new CivicProposalError(
          400,
          'SECRET_OR_PII_DETECTED',
          `SECRET_OR_PII_DETECTED: City Hall proposal ${label} contains secrets or PII (${scan.reasons.join(', ')})`,
        );
      }
    }

    return CivicProposalsRepo.insertProposal(tx, {
      proposerOccupantId,
      proposerKind: input.proposerKind,
      proposerWorkspaceId,
      category: input.category,
      title,
      description,
      status: 'OPEN',
      createdAtMs: input.nowMs,
    });
  }

  async castVote(
    tx: DbClient,
    input: CastCivicVoteInput,
  ): Promise<CivicProposalVoteTally> {
    const proposalId = input.proposalId.trim();
    const voterOccupantId = input.voterOccupantId.trim();
    const voterWorkspaceId = input.voterWorkspaceId.trim();

    if (!proposalId || !voterOccupantId || !voterWorkspaceId) {
      throw new CivicProposalError(
        400,
        'INVALID_CIVIC_VOTE',
        'Civic vote requires non-empty proposalId, voterOccupantId, and voterWorkspaceId.',
      );
    }

    const proposal = await CivicProposalsRepo.getProposalById(tx, proposalId);
    if (!proposal) {
      throw new CivicProposalError(
        404,
        'CIVIC_PROPOSAL_NOT_FOUND',
        `City Hall proposal ${proposalId} was not found.`,
      );
    }

    if (proposal.status !== 'OPEN') {
      throw new CivicProposalError(
        409,
        'CIVIC_PROPOSAL_CLOSED',
        `City Hall proposal ${proposalId} is already ${proposal.status}.`,
      );
    }

    await CivicProposalsRepo.upsertVote(tx, {
      proposalId,
      voterOccupantId,
      voterKind: input.voterKind,
      voterWorkspaceId,
      choice: input.choice,
      createdAtMs: input.nowMs,
    });

    return CivicProposalsRepo.tallyProposalVotes(tx, proposalId);
  }

  async listProposals(tx: DbClient): Promise<CivicProposal[]> {
    return CivicProposalsRepo.listProposals(tx);
  }
}

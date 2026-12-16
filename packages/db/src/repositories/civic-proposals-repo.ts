import type {
  CivicProposal,
  CivicProposalCategory,
  CivicProposalStatus,
  CivicProposalVote,
  OccupantKind,
} from '@botworld/shared';
import type { DbClient } from '../client.js';

interface CivicProposalRow {
  id: string;
  proposer_occupant_id: string;
  proposer_kind: OccupantKind;
  proposer_workspace_id: string;
  category: CivicProposalCategory;
  title: string;
  description: string;
  status: CivicProposalStatus;
  created_at_ms: number | string;
}

interface CivicProposalVoteRow {
  id: string;
  proposal_id: string;
  voter_occupant_id: string;
  voter_kind: OccupantKind;
  voter_workspace_id: string;
  choice: 'FOR' | 'AGAINST';
  created_at_ms: number | string;
}

function mapProposalRow(row: CivicProposalRow): CivicProposal {
  return {
    id: row.id,
    proposerOccupantId: row.proposer_occupant_id,
    proposerKind: row.proposer_kind,
    proposerWorkspaceId: row.proposer_workspace_id,
    category: row.category,
    title: row.title,
    description: row.description,
    status: row.status,
    createdAtMs: Number(row.created_at_ms),
  };
}

function mapVoteRow(row: CivicProposalVoteRow): CivicProposalVote {
  return {
    id: row.id,
    proposalId: row.proposal_id,
    voterOccupantId: row.voter_occupant_id,
    voterKind: row.voter_kind,
    voterWorkspaceId: row.voter_workspace_id,
    choice: row.choice,
    createdAtMs: Number(row.created_at_ms),
  };
}

export interface InsertCivicProposalInput {
  proposerOccupantId: string;
  proposerKind: OccupantKind;
  proposerWorkspaceId?: string;
  category: CivicProposalCategory;
  title: string;
  description: string;
  status?: CivicProposalStatus;
  createdAtMs?: number;
  nowMs?: number;
}

export interface UpsertCivicProposalVoteInput {
  proposalId: string;
  voterOccupantId: string;
  voterKind: OccupantKind;
  voterWorkspaceId?: string;
  choice: 'FOR' | 'AGAINST';
  createdAtMs?: number;
  nowMs?: number;
}

export interface CivicProposalVoteTally {
  humanVotesFor: number;
  humanVotesAgainst: number;
  botWeightedVotesFor: number;
  botWeightedVotesAgainst: number;
  quorumMet: boolean;
}

export const CivicProposalsRepo = {
  async insertProposal(
    tx: DbClient,
    input: InsertCivicProposalInput,
  ): Promise<CivicProposal> {
    const createdAtMs = input.createdAtMs ?? input.nowMs ?? Date.now();
    const status = input.status ?? 'OPEN';

    const res = await tx.query<CivicProposalRow>(
      `
        INSERT INTO civic_proposals (
          proposer_occupant_id,
          proposer_kind,
          proposer_workspace_id,
          category,
          title,
          description,
          status,
          created_at_ms
        )
        VALUES (
          $1,
          $2,
          COALESCE($3::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $4,
          $5,
          $6,
          $7,
          $8
        )
        RETURNING
          id,
          proposer_occupant_id,
          proposer_kind,
          proposer_workspace_id,
          category,
          title,
          description,
          status,
          created_at_ms
      `,
      [
        input.proposerOccupantId,
        input.proposerKind,
        input.proposerWorkspaceId ?? null,
        input.category,
        input.title,
        input.description,
        status,
        createdAtMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error('Failed to insert civic proposal');
    }
    return mapProposalRow(row);
  },

  async getProposalById(tx: DbClient, proposalId: string): Promise<CivicProposal | null> {
    const res = await tx.query<CivicProposalRow>(
      `
        SELECT
          id,
          proposer_occupant_id,
          proposer_kind,
          proposer_workspace_id,
          category,
          title,
          description,
          status,
          created_at_ms
        FROM civic_proposals
        WHERE id = $1::uuid
        LIMIT 1
      `,
      [proposalId],
    );
    const row = res.rows[0];
    return row ? mapProposalRow(row) : null;
  },

  async listProposals(tx: DbClient): Promise<CivicProposal[]> {
    const res = await tx.query<CivicProposalRow>(
      `
        SELECT
          id,
          proposer_occupant_id,
          proposer_kind,
          proposer_workspace_id,
          category,
          title,
          description,
          status,
          created_at_ms
        FROM civic_proposals
        ORDER BY created_at_ms DESC, id ASC
      `,
    );
    return res.rows.map(mapProposalRow);
  },

  async updateProposalStatus(
    tx: DbClient,
    input: { proposalId: string; status: CivicProposalStatus },
  ): Promise<CivicProposal> {
    const res = await tx.query<CivicProposalRow>(
      `
        UPDATE civic_proposals
        SET status = $2
        WHERE id = $1::uuid
        RETURNING
          id,
          proposer_occupant_id,
          proposer_kind,
          proposer_workspace_id,
          category,
          title,
          description,
          status,
          created_at_ms
      `,
      [input.proposalId, input.status],
    );
    const row = res.rows[0];
    if (!row) {
      throw new Error(`Civic proposal ${input.proposalId} not found or inaccessible`);
    }
    return mapProposalRow(row);
  },

  async upsertVote(
    tx: DbClient,
    input: UpsertCivicProposalVoteInput,
  ): Promise<CivicProposalVote> {
    const createdAtMs = input.createdAtMs ?? input.nowMs ?? Date.now();
    const res = await tx.query<CivicProposalVoteRow>(
      `
        INSERT INTO civic_proposal_votes (
          proposal_id,
          voter_occupant_id,
          voter_kind,
          voter_workspace_id,
          choice,
          created_at_ms
        )
        VALUES (
          $1::uuid,
          $2,
          $3,
          COALESCE($4::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $5,
          $6
        )
        ON CONFLICT (proposal_id, voter_workspace_id, voter_occupant_id)
        DO UPDATE SET
          choice = EXCLUDED.choice,
          created_at_ms = EXCLUDED.created_at_ms
        RETURNING
          id,
          proposal_id,
          voter_occupant_id,
          voter_kind,
          voter_workspace_id,
          choice,
          created_at_ms
      `,
      [
        input.proposalId,
        input.voterOccupantId,
        input.voterKind,
        input.voterWorkspaceId ?? null,
        input.choice,
        createdAtMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to upsert civic vote on proposal ${input.proposalId}`);
    }
    return mapVoteRow(row);
  },

  /**
   * Tallies human votes directly while capping aggregate non-human bot vote weight
   * per `voter_workspace_id` at `1.0` so spawning sybil bots in one workspace cannot
   * multiply that workspace's voting power.
   */
  async tallyProposalVotes(
    tx: DbClient,
    proposalId: string,
  ): Promise<CivicProposalVoteTally> {
    const res = await tx.query<CivicProposalVoteRow>(
      `
        SELECT
          id,
          proposal_id,
          voter_occupant_id,
          voter_kind,
          voter_workspace_id,
          choice,
          created_at_ms
        FROM civic_proposal_votes
        WHERE proposal_id = $1::uuid
      `,
      [proposalId],
    );

    let humanVotesFor = 0;
    let humanVotesAgainst = 0;
    const botVotesByWorkspace = new Map<string, { forCount: number; againstCount: number }>();

    for (const vote of res.rows) {
      if (vote.voter_kind === 'HUMAN_USER') {
        if (vote.choice === 'FOR') {
          humanVotesFor += 1;
        } else {
          humanVotesAgainst += 1;
        }
      } else {
        const current = botVotesByWorkspace.get(vote.voter_workspace_id) ?? {
          forCount: 0,
          againstCount: 0,
        };
        if (vote.choice === 'FOR') {
          current.forCount += 1;
        } else {
          current.againstCount += 1;
        }
        botVotesByWorkspace.set(vote.voter_workspace_id, current);
      }
    }

    let botWeightedVotesFor = 0;
    let botWeightedVotesAgainst = 0;
    for (const { forCount, againstCount } of botVotesByWorkspace.values()) {
      const totalInWs = forCount + againstCount;
      if (totalInWs > 0) {
        botWeightedVotesFor += forCount / totalInWs;
        botWeightedVotesAgainst += againstCount / totalInWs;
      }
    }

    const totalFor = humanVotesFor + botWeightedVotesFor;
    const totalAgainst = humanVotesAgainst + botWeightedVotesAgainst;
    const quorumMet = humanVotesFor >= 2 && totalFor >= 3 && totalFor > totalAgainst;

    return {
      humanVotesFor,
      humanVotesAgainst,
      botWeightedVotesFor,
      botWeightedVotesAgainst,
      quorumMet,
    };
  },
};

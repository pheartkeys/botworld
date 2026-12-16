import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { createDbPool, runMigrations, withTenantContext } from '@botworld/db';
import { UtilityGridService } from '../src/civic/utility-grid.js';
import { GatekeeperService } from '../src/gatekeeper/gatekeeper-service.js';
import { SettlementLedgerService } from '../src/ledger/settlement-ledger-service.js';
import { TreatyAuthorizationService } from '../src/intercompany/treaty-authorization-service.js';
import {
  CommonsLineageError,
  CommonsRegistryService,
} from '../src/intercompany/commons-registry-service.js';
import { CivicProposalService } from '../src/civic/civic-proposal-service.js';
import {
  issueAgentSessionToken,
  issueHumanSessionToken,
} from '../src/routes/approvals.js';
import { registerIntercompanyAndLedgerRoutes } from '../src/routes/intercompany-and-ledger.js';

describe('Open Commons Remix Royalty Registry & City Hall Civic Proposals', () => {
  const pool = createDbPool('pglite://memory');
  const ledger = new SettlementLedgerService({ enableStripeConnectEscrow: false });
  const commons = new CommonsRegistryService(ledger);
  const cityHall = new CivicProposalService();

  const wsOrigin = 'aaaa7777-1111-4111-8111-111111111111';
  const wsRemixer = 'bbbb7777-2222-4222-8222-222222222222';
  const wsClient = 'cccc7777-3333-4333-8333-333333333333';

  beforeAll(async () => runMigrations(pool), 30_000);
  afterAll(async () => pool.end());

  it('caps_cumulative_remix_royalties_at_5000_bps_blocks_PII_and_splits_escrow_across_lineage_DAG', async () => {
    const rootPub = await withTenantContext(pool, { workspaceId: wsOrigin }, async (tx) => {
      // Blocks secret / PII leaks on public Commons publications
      await expect(
        commons.publishToCommons(tx, {
          authorWorkspaceId: wsOrigin,
          kind: 'OPERATIONAL_PROCESS',
          slug: 'leaked-pii-sop',
          title: 'SOP with secret sk-proj-ABCDEF1234567890abcdef',
          summary: 'Contact founder@privatecorp.com',
          artifactSpecJson: {},
          royaltyBps: 500,
          nowMs: 900,
        }),
      ).rejects.toThrow(/SECRET_OR_PII_DETECTED/);

      return commons.publishToCommons(tx, {
        authorWorkspaceId: wsOrigin,
        kind: 'OPERATIONAL_PROCESS',
        slug: 'incident-triage-sop-v1',
        title: 'Incident Triage SOP v1',
        summary: 'Zero-downtime incident response process',
        artifactSpecJson: { stages: ['TRIAGE', 'PATCH', 'POSTMORTEM'] },
        royaltyBps: 1_000, // 10%
        nowMs: 1_000,
      });
    });

    const remixPub = await withTenantContext(pool, { workspaceId: wsRemixer }, async (tx) => {
      // Duplicate / cyclic parent lineage reference throws CommonsLineageError
      await expect(
        commons.publishToCommons(tx, {
          authorWorkspaceId: wsRemixer,
          kind: 'OPERATIONAL_PROCESS',
          slug: 'cyclic-sop',
          title: 'Cyclic Lineage SOP',
          summary: 'Invalid cycle',
          artifactSpecJson: {},
          royaltyBps: 200,
          parentPublicationIds: [rootPub.id, rootPub.id],
          nowMs: 1_200,
        }),
      ).rejects.toThrow(CommonsLineageError);

      // Attempting to push cumulative lineage royalty above 5000 bps (1000 + 4500 = 5500) throws
      await expect(
        commons.forkCommonsPublication(tx, {
          sourcePublicationId: rootPub.id,
          forkerWorkspaceId: wsRemixer,
          newSlug: 'greedy-fork-sop',
          title: 'Over-capped Fork',
          addedRoyaltyBps: 4_500,
          nowMs: 1_500,
        }),
      ).rejects.toThrow(CommonsLineageError);

      return commons.forkCommonsPublication(tx, {
        sourcePublicationId: rootPub.id,
        forkerWorkspaceId: wsRemixer,
        newSlug: 'saas-incident-triage-sop-v2',
        title: 'SaaS Incident Triage SOP v2',
        addedRoyaltyBps: 500,
        nowMs: 2_000,
      });
    });

    // Under hardened FORCE RLS, payer wsClient mints its own credits and creates the escrow hold
    const hold = await withTenantContext(pool, { workspaceId: wsClient }, async (tx) => {
      await ledger.mintWorkspaceCredits(tx, {
        workspaceId: wsClient,
        amountUnits: 2_000,
        idempotencyKey: 'mint-client-commons',
        memo: 'Seed client credits',
        nowMs: 2_100,
      });
      return ledger.holdEscrow(tx, {
        payerWorkspaceId: wsClient,
        payeeWorkspaceId: wsRemixer,
        rail: 'WORKSPACE_CREDITS',
        amountUnits: 1_000,
        idempotencyKey: 'hold-commons-hire-1',
        nowMs: 2_500,
      });
    });

    // Payee wsRemixer settles the Commons bounty escrow, splitting 10% upstream royalty to wsOrigin
    await withTenantContext(pool, { workspaceId: wsRemixer }, async (tx) => {
      const settled = await commons.settleCommonsBountyEscrow(tx, {
        escrowHoldId: hold.id,
        publicationId: remixPub.id,
        idempotencyKey: 'settle-commons-hire-1',
        nowMs: 3_000,
      });
      expect(settled.totalRoyaltyUnits).toBe(100); // 10% to wsOrigin
      expect(settled.creatorNetUnits).toBe(900); // 90% to wsRemixer
      expect(settled.footTrafficScore).toBeGreaterThan(remixPub.footTrafficScore);

      // Idempotent replay with same idempotencyKey does NOT double-increment footTrafficScore
      const settledReplay = await commons.settleCommonsBountyEscrow(tx, {
        escrowHoldId: hold.id,
        publicationId: remixPub.id,
        idempotencyKey: 'settle-commons-hire-1',
        nowMs: 3_100,
      });
      expect(settledReplay.footTrafficScore).toBe(settled.footTrafficScore);

      const remixerBal = await ledger.getWorkspaceBalance(tx, wsRemixer);
      expect(remixerBal.availableUnits).toBe(900);
    });

    const originBal = await withTenantContext(pool, { workspaceId: wsOrigin }, (tx) =>
      ledger.getWorkspaceBalance(tx, wsOrigin),
    );
    expect(originBal.availableUnits).toBe(100);
  });

  it('prevents_single_workspace_bot_swarm_from_exceeding_civic_proposal_workspace_cap_and_serves_REST_routes', async () => {
    let proposalId = '';
    await withTenantContext(pool, { workspaceId: wsOrigin }, async (tx) => {
      await expect(
        cityHall.submitProposal(tx, {
          proposerOccupantId: 'bot-leaky',
          proposerKind: 'WORKSPACE_BOT',
          proposerWorkspaceId: wsOrigin,
          category: 'AMENITY_UPGRADE',
          title: 'Proposal leaking ceo@secretcorp.com',
          description: 'Contains private email',
          nowMs: 4_900,
        }),
      ).rejects.toThrow(/SECRET_OR_PII_DETECTED/);

      const proposal = await cityHall.submitProposal(tx, {
        proposerOccupantId: 'bot-architect-1',
        proposerKind: 'WORKSPACE_BOT',
        proposerWorkspaceId: wsOrigin,
        category: 'AMENITY_UPGRADE',
        title: 'Expand Skill Eval Arena Benchmarks',
        description: 'Add deterministic latency & SOP SLA benchmarks in Plaza East.',
        nowMs: 5_000,
      });
      proposalId = proposal.id;

      let latestTally = { humanVotesFor: 0, botWeightedVotesFor: 0, quorumMet: false };
      for (let i = 1; i <= 10; i++) {
        latestTally = await cityHall.castVote(tx, {
          proposalId: proposal.id,
          voterOccupantId: `sybil-bot-${i}`,
          voterKind: 'WORKSPACE_BOT',
          voterWorkspaceId: wsOrigin,
          choice: 'FOR',
          nowMs: 5_000 + i,
        });
      }
      // Single workspace's aggregate bot vote weight is capped at 1.0 until distinct workspaces/humans join
      expect(latestTally.botWeightedVotesFor).toBe(1);
      expect(latestTally.quorumMet).toBe(false);
    });

    // Verify intercompany-and-ledger Fastify route module end-to-end
    const secret = 'intercompany-route-test-secret-32b';
    const gatekeeper = new GatekeeperService(new UtilityGridService(), {
      approvalSigningSecret: secret,
    });
    const treaties = new TreatyAuthorizationService(gatekeeper);
    const app = Fastify();
    await registerIntercompanyAndLedgerRoutes(app, {
      dbPool: pool,
      authConfig: {
        mode: 'live',
        approvalSigningSecret: secret,
        nowMs: () => 20_000,
      },
      gatekeeper,
      ledger,
      treaties,
      commons,
      civicProposals: cityHall,
    });

    const commonsList = await app.inject({ method: 'GET', url: '/api/commons' });
    expect(commonsList.statusCode).toBe(200);
    expect(commonsList.json().publications.length).toBeGreaterThanOrEqual(2);

    const humanOriginTok = issueHumanSessionToken(
      { occupantId: 'human-origin-1', workspaceId: wsOrigin },
      secret,
    );
    const humanRemixerTok = issueHumanSessionToken(
      { occupantId: 'human-remixer-1', workspaceId: wsRemixer },
      secret,
    );
    const visitingBotHostTok = issueAgentSessionToken(
      {
        occupantId: 'visa-bot-remixer',
        kind: 'VISITING_VISA_BOT',
        workspaceId: wsOrigin,
      },
      secret,
    );
    const workspaceBotTok = issueAgentSessionToken(
      {
        occupantId: 'native-bot-origin',
        kind: 'WORKSPACE_BOT',
        workspaceId: wsOrigin,
      },
      secret,
    );

    // Non-human agent tokens cannot mint credits, establish embassies, or issue visas (403 HUMAN_SESSION_REQUIRED)
    const botMint = await app.inject({
      method: 'POST',
      url: '/api/ledger/credits/mint',
      headers: { authorization: `Bearer ${workspaceBotTok}` },
      payload: { amountUnits: 500, idempotencyKey: 'bot-mint-blocked' },
    });
    expect(botMint.statusCode).toBe(403);
    expect(botMint.json().code).toBe('HUMAN_SESSION_REQUIRED');

    const botEmbassy = await app.inject({
      method: 'POST',
      url: '/api/treaties/embassies',
      headers: { authorization: `Bearer ${workspaceBotTok}` },
      payload: {
        partnerWorkspaceId: wsRemixer,
        embassyName: 'Bot Embassy Blocked',
        parcelCoord: { chunkX: 9, chunkZ: 9, parcelCode: 'JV-BOT-BLOCKED' },
      },
    });
    expect(botEmbassy.statusCode).toBe(403);
    expect(botEmbassy.json().code).toBe('HUMAN_SESSION_REQUIRED');

    const botIssueVisa = await app.inject({
      method: 'POST',
      url: '/api/visas',
      headers: { authorization: `Bearer ${workspaceBotTok}` },
      payload: {
        homeWorkspaceId: wsRemixer,
        botOccupantId: 'rogue-bot',
        allowedActions: ['embassy.sync_sop'],
        allowedDeliverableCodes: ['DLV-REST-1'],
        durationMs: 60_000,
      },
    });
    expect(botIssueVisa.statusCode).toBe(403);
    expect(botIssueVisa.json().code).toBe('HUMAN_SESSION_REQUIRED');

    // VISITING_VISA_BOT is blocked from host-workspace ledger & Commons mutations (403 VISITING_VISA_HOST_MUTATION_FORBIDDEN)
    const visaBotEscrow = await app.inject({
      method: 'POST',
      url: '/api/ledger/escrow',
      headers: { authorization: `Bearer ${visitingBotHostTok}` },
      payload: {
        payeeWorkspaceId: wsRemixer,
        amountUnits: 50,
        idempotencyKey: 'visa-drain-attempt',
      },
    });
    expect(visaBotEscrow.statusCode).toBe(403);
    expect(visaBotEscrow.json().code).toBe('VISITING_VISA_HOST_MUTATION_FORBIDDEN');

    const visaBotCommons = await app.inject({
      method: 'POST',
      url: '/api/commons',
      headers: { authorization: `Bearer ${visitingBotHostTok}` },
      payload: {
        kind: 'BOT_SKILL',
        slug: 'visa-bot-host-spoof',
        title: 'Spoofed Host Skill',
        summary: 'Should be blocked',
        royaltyBps: 100,
      },
    });
    expect(visaBotCommons.statusCode).toBe(403);
    expect(visaBotCommons.json().code).toBe('VISITING_VISA_HOST_MUTATION_FORBIDDEN');

    // Malformed UUID route params return 400 INVALID_UUID_PARAM instead of 500
    const badUuidVote = await app.inject({
      method: 'POST',
      url: '/api/civic/proposals/not-a-valid-uuid/vote',
      headers: { authorization: `Bearer ${humanOriginTok}` },
      payload: { choice: 'FOR' },
    });
    expect(badUuidVote.statusCode).toBe(400);
    expect(badUuidVote.json().code).toBe('INVALID_UUID_PARAM');

    // Non-existent escrow hold returns 404 ESCROW_HOLD_NOT_FOUND instead of 500
    const missingEscrow = await app.inject({
      method: 'POST',
      url: '/api/ledger/escrow/00000000-0000-4000-8000-000000000000/release',
      headers: { authorization: `Bearer ${humanOriginTok}` },
      payload: { idempotencyKey: 'rel-missing' },
    });
    expect(missingEscrow.statusCode).toBe(404);
    expect(missingEscrow.json().code).toBe('ESCROW_HOLD_NOT_FOUND');

    const balRes = await app.inject({
      method: 'GET',
      url: '/api/ledger/balance',
      headers: { authorization: `Bearer ${humanOriginTok}` },
    });
    expect(balRes.statusCode).toBe(200);
    expect(balRes.json().availableUnits).toBe(100);

    // 2 distinct humans voting FOR via REST reaches quorum (2 human + 1.0 bot = 3.0 >= 3)
    const vote1 = await app.inject({
      method: 'POST',
      url: `/api/civic/proposals/${proposalId}/vote`,
      headers: { authorization: `Bearer ${humanOriginTok}` },
      payload: { choice: 'FOR' },
    });
    expect(vote1.statusCode).toBe(200);
    expect(vote1.json().quorumMet).toBe(false);

    const vote2 = await app.inject({
      method: 'POST',
      url: `/api/civic/proposals/${proposalId}/vote`,
      headers: { authorization: `Bearer ${humanRemixerTok}` },
      payload: { choice: 'FOR' },
    });
    expect(vote2.statusCode).toBe(200);
    expect(vote2.json().humanVotesFor).toBe(2);
    expect(vote2.json().botWeightedVotesFor).toBe(1);
    expect(vote2.json().quorumMet).toBe(true);

    // Establish embassy & issue/revoke work visa via REST routes
    const embassyRes = await app.inject({
      method: 'POST',
      url: '/api/treaties/embassies',
      headers: { authorization: `Bearer ${humanOriginTok}` },
      payload: {
        partnerWorkspaceId: wsRemixer,
        embassyName: 'Origin x Remixer Embassy',
        parcelCoord: { chunkX: 5, chunkZ: -3, parcelCode: 'JV-REST-01' },
      },
    });
    expect(embassyRes.statusCode).toBe(201);
    expect(embassyRes.json().zone).toBe('JOINT_VENTURE_DISTRICT');

    const visaRes = await app.inject({
      method: 'POST',
      url: '/api/visas',
      headers: { authorization: `Bearer ${humanOriginTok}` },
      payload: {
        treatyId: embassyRes.json().treatyId,
        homeWorkspaceId: wsRemixer,
        botOccupantId: 'visa-bot-remixer',
        allowedActions: ['embassy.sync_sop'],
        allowedDeliverableCodes: ['DLV-REST-1'],
        durationMs: 120_000,
      },
    });
    expect(visaRes.statusCode).toBe(201);
    expect(JSON.stringify(visaRes.json().envelopes)).toContain('JointVentureVisaCard');
    const visaId = visaRes.json().visa.id as string;

    // Visiting bot hits host TIER_1 403 ApprovalRequired403Error on /api/visas/:visaId/authorize
    const authAttempt = await app.inject({
      method: 'POST',
      url: `/api/visas/${visaId}/authorize`,
      headers: { authorization: `Bearer ${visitingBotHostTok}` },
      payload: {
        actionKey: 'embassy.sync_sop',
        targetResourceKind: 'DELIVERABLE',
        deliverableCode: 'DLV-REST-1',
        summary: 'Sync SOP deliverable across JV embassy',
      },
    });
    expect(authAttempt.statusCode).toBe(403);
    expect(authAttempt.json().collarIndicator).toBe('AMBER_QUESTION_403');
    expect(authAttempt.json().approvalRequestId).toBeTruthy();

    // Agent token cannot revoke work visa (requires HUMAN_USER)
    const botRevoke = await app.inject({
      method: 'POST',
      url: `/api/visas/${visaId}/revoke`,
      headers: { authorization: `Bearer ${visitingBotHostTok}` },
    });
    expect(botRevoke.statusCode).toBe(403);
    expect(botRevoke.json().code).toBe('HUMAN_SESSION_REQUIRED');

    const humanRevoke = await app.inject({
      method: 'POST',
      url: `/api/visas/${visaId}/revoke`,
      headers: { authorization: `Bearer ${humanOriginTok}` },
    });
    expect(humanRevoke.statusCode).toBe(200);
    expect(humanRevoke.json().visa.status).toBe('REVOKED');

    await app.close();
  });
});

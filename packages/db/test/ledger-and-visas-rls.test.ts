import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApprovalRequestRecordSchema,
  AutonomyPolicySchema,
  BotWorkVisaSchema,
  CivicProposalSchema,
  CommonsPublicationSchema,
  EscrowHoldRecordSchema,
  JointVentureEmbassySchema,
  LedgerJournalReceiptSchema,
} from '@botworld/shared';
import {
  CivicProposalsRepo,
  createDbPool,
  GatekeeperRepo,
  InsufficientCreditsError,
  LedgerRepo,
  runMigrations,
  TreatiesRepo,
  UnbalancedJournalError,
  VisasCommonsRepo,
  withPublicCivicContext,
  withTenantContext,
} from '../src/index.js';

describe('Plan 2 PostgreSQL FORCE RLS for Gatekeeper, Double-Entry Ledger, Escrow, Work Visas, Commons & City Hall', () => {
  const pool = createDbPool('pglite://memory');
  const wsHost = 'aaaa1111-1111-4111-8111-111111111111';
  const wsPartner = 'bbbb2222-2222-4222-8222-222222222222';
  const wsAuthor = 'dddd5555-5555-4555-8555-555555555555';
  const wsOutsider = 'cccc3333-3333-4333-8333-333333333333';

  beforeAll(async () => {
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('exposes Visiting Bot Work Visas and JV Embassies to both host and partner workspaces while hiding them from outsiders', async () => {
    const { embassy, visa } = await withTenantContext(pool, { workspaceId: wsHost }, async (tx) => {
      const treaty = await TreatiesRepo.createJointVentureTreaty(tx, {
        hostWorkspaceId: wsHost,
        partnerWorkspaceId: wsPartner,
        embassyName: 'Helios x Atlas Embassy',
        createdAtMs: 1_000,
      });

      const allocatedEmbassy = await TreatiesRepo.allocateEmbassyPlot(tx, {
        treatyId: treaty.id,
        chunkX: 2,
        chunkZ: -1,
        parcelCode: 'JV-PLOT-01',
        nowMs: 1_000,
      });

      const issuedVisa = await VisasCommonsRepo.insertWorkVisa(tx, {
        treatyId: treaty.id,
        hostWorkspaceId: wsHost,
        homeWorkspaceId: wsPartner,
        botOccupantId: 'dddd4444-4444-4444-8444-444444444444',
        allowedActions: ['deliverables.advance'],
        allowedDeliverableCodes: ['DLV-200'],
        issuedAtMs: 1_000,
        expiresAtMs: 61_000,
      });

      return { embassy: allocatedEmbassy, visa: issuedVisa };
    });

    expect(() => JointVentureEmbassySchema.parse(embassy)).not.toThrow();
    expect(() => BotWorkVisaSchema.parse(visa)).not.toThrow();
    expect(embassy.zone).toBe('JOINT_VENTURE_DISTRICT');

    const partnerView = await withTenantContext(pool, { workspaceId: wsPartner }, (tx) =>
      VisasCommonsRepo.getWorkVisaById(tx, visa.id),
    );
    expect(partnerView?.id).toBe(visa.id);

    const outsiderView = await withTenantContext(pool, { workspaceId: wsOutsider }, (tx) =>
      VisasCommonsRepo.getWorkVisaById(tx, visa.id),
    );
    expect(outsiderView).toBeNull();

    const publicView = await withPublicCivicContext(pool, (tx) =>
      VisasCommonsRepo.getWorkVisaById(tx, visa.id),
    );
    expect(publicView).toBeNull();

    // Partner (home workspace) cannot revoke host's visa; only host workspace may update/revoke
    await expect(
      withTenantContext(pool, { workspaceId: wsPartner }, (tx) =>
        VisasCommonsRepo.revokeWorkVisa(tx, { visaId: visa.id, nowMs: 5_000 }),
      ),
    ).rejects.toThrow();

    const revoked = await withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
      VisasCommonsRepo.revokeWorkVisa(tx, { visaId: visa.id, nowMs: 5_000 }),
    );
    expect(revoked.status).toBe('REVOKED');
    expect(revoked.revokedAtMs).toBe(5_000);
  });

  it('isolates private workspace ledger accounts while allowing cross-workspace escrow & royalty settlements and bilateral escrow inspection', async () => {
    await withTenantContext(pool, { workspaceId: wsHost }, async (tx) => {
      await LedgerRepo.ensureSystemAndWorkspaceAccounts(tx, wsHost);

      // Unbalanced posting must fail closed with UnbalancedJournalError
      await expect(
        LedgerRepo.insertBalancedJournal(tx, {
          idempotencyKey: 'bad-unbalanced-1',
          memo: 'Broken entry',
          postings: [
            { accountKey: `${wsHost}:AVAILABLE`, direction: 'DEBIT', amountUnits: 100 },
            { accountKey: `${wsPartner}:AVAILABLE`, direction: 'CREDIT', amountUnits: 90 },
          ],
          nowMs: 1_000,
        }),
      ).rejects.toThrow(UnbalancedJournalError);

      // Mint 1000 Workspace Credits to wsHost
      const mintReceipt = await LedgerRepo.insertBalancedJournal(tx, {
        idempotencyKey: 'mint-host-1000',
        memo: 'Seed credits',
        postings: [
          { accountKey: 'SYSTEM:SYSTEM_ISSUANCE', direction: 'DEBIT', amountUnits: 1_000 },
          { accountKey: `${wsHost}:AVAILABLE`, direction: 'CREDIT', amountUnits: 1_000 },
        ],
        nowMs: 1_100,
      });
      expect(() => LedgerJournalReceiptSchema.parse(mintReceipt)).not.toThrow();
      expect(mintReceipt.totalUnits).toBe(1_000);

      // Overdraft beyond 1000 throws InsufficientCreditsError
      await expect(
        LedgerRepo.insertBalancedJournal(tx, {
          idempotencyKey: 'overdraft-attempt',
          memo: 'Too large',
          postings: [
            { accountKey: `${wsHost}:AVAILABLE`, direction: 'DEBIT', amountUnits: 1_500 },
            { accountKey: `${wsHost}:ESCROW_HELD`, direction: 'CREDIT', amountUnits: 1_500 },
          ],
          nowMs: 1_200,
        }),
      ).rejects.toThrow(InsufficientCreditsError);

      // Hold 400 credits in escrow for wsPartner
      await LedgerRepo.insertBalancedJournal(tx, {
        idempotencyKey: 'hold-journal-400',
        memo: 'Hold DLV-700 escrow',
        postings: [
          { accountKey: `${wsHost}:AVAILABLE`, direction: 'DEBIT', amountUnits: 400 },
          { accountKey: `${wsHost}:ESCROW_HELD`, direction: 'CREDIT', amountUnits: 400 },
        ],
        nowMs: 2_000,
      });

      const hold = await LedgerRepo.insertEscrowHold(tx, {
        payerWorkspaceId: wsHost,
        payeeWorkspaceId: wsPartner,
        rail: 'WORKSPACE_CREDITS',
        amountUnits: 400,
        deliverableCode: 'DLV-700',
        idempotencyKey: 'escrow-hold-dlv-700',
        createdAtMs: 2_000,
      });
      expect(() => EscrowHoldRecordSchema.parse(hold)).not.toThrow();

      // Release 400 escrow with 40 royalty units to wsAuthor and 360 to wsPartner
      await LedgerRepo.insertBalancedJournal(tx, {
        idempotencyKey: 'release-journal-400',
        memo: 'Release DLV-700 escrow with 10% royalty',
        postings: [
          { accountKey: `${wsHost}:ESCROW_HELD`, direction: 'DEBIT', amountUnits: 400 },
          { accountKey: `${wsPartner}:AVAILABLE`, direction: 'CREDIT', amountUnits: 360 },
          { accountKey: `${wsAuthor}:AVAILABLE`, direction: 'CREDIT', amountUnits: 40 },
        ],
        nowMs: 3_000,
      });
      const released = await LedgerRepo.updateEscrowHoldStatus(tx, {
        id: hold.id,
        status: 'RELEASED',
        nowMs: 3_000,
      });
      expect(released.status).toBe('RELEASED');
    });

    // Host sees 600 AVAILABLE and 0 ESCROW_HELD
    const hostAvail = await withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
      LedgerRepo.getAccountBalanceUnits(tx, wsHost, 'AVAILABLE'),
    );
    const hostHeld = await withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
      LedgerRepo.getAccountBalanceUnits(tx, wsHost, 'ESCROW_HELD'),
    );
    expect(hostAvail).toBe(600);
    expect(hostHeld).toBe(0);

    // Partner sees 360 AVAILABLE; Author sees 40 AVAILABLE
    const partnerAvail = await withTenantContext(pool, { workspaceId: wsPartner }, (tx) =>
      LedgerRepo.getAccountBalanceUnits(tx, wsPartner, 'AVAILABLE'),
    );
    const authorAvail = await withTenantContext(pool, { workspaceId: wsAuthor }, (tx) =>
      LedgerRepo.getAccountBalanceUnits(tx, wsAuthor, 'AVAILABLE'),
    );
    expect(partnerAvail).toBe(360);
    expect(authorAvail).toBe(40);

    // Partner can inspect shared escrow hold, while Outsider sees null and 0 balance
    const partnerHoldView = await withTenantContext(pool, { workspaceId: wsPartner }, (tx) =>
      LedgerRepo.getEscrowHoldByIdempotencyKey(tx, 'escrow-hold-dlv-700'),
    );
    expect(partnerHoldView?.amountUnits).toBe(400);

    const outsiderHoldView = await withTenantContext(pool, { workspaceId: wsOutsider }, (tx) =>
      LedgerRepo.getEscrowHoldByIdempotencyKey(tx, 'escrow-hold-dlv-700'),
    );
    expect(outsiderHoldView).toBeNull();

    const outsiderBalance = await withTenantContext(pool, { workspaceId: wsOutsider }, (tx) =>
      LedgerRepo.getAccountBalanceUnits(tx, wsHost, 'AVAILABLE'),
    );
    expect(outsiderBalance).toBe(0);

    // Outsider cannot steal credits from wsHost:AVAILABLE via unauthorized journal debit
    await expect(
      withTenantContext(pool, { workspaceId: wsOutsider }, (tx) =>
        LedgerRepo.insertBalancedJournal(tx, {
          idempotencyKey: 'theft-attempt',
          memo: 'Unauthorized cross-tenant debit',
          postings: [
            { accountKey: `${wsHost}:AVAILABLE`, direction: 'DEBIT', amountUnits: 100 },
            { accountKey: `${wsOutsider}:AVAILABLE`, direction: 'CREDIT', amountUnits: 100 },
          ],
          nowMs: 4_000,
        }),
      ),
    ).rejects.toThrow();

    // Connected payment accounts & webhook replay idempotency
    await withTenantContext(pool, { workspaceId: wsHost }, async (tx) => {
      await LedgerRepo.upsertConnectedPaymentAccount(tx, {
        workspaceId: wsHost,
        provider: 'stripe_connect',
        externalAccountId: 'acct_host_123',
        onboardingStatus: 'ENABLED',
        payoutsEnabled: true,
        chargesEnabled: true,
        nowMs: 4_000,
      });
    });

    const firstEvt = await withPublicCivicContext(pool, (tx) =>
      LedgerRepo.recordProcessedWebhookEvent(tx, {
        eventId: 'evt_connect_1',
        provider: 'stripe_connect',
        receivedAtMs: 5_000,
      }),
    );
    const replayEvt = await withPublicCivicContext(pool, (tx) =>
      LedgerRepo.recordProcessedWebhookEvent(tx, {
        eventId: 'evt_connect_1',
        provider: 'stripe_connect',
        receivedAtMs: 5_005,
      }),
    );
    expect(firstEvt.processed).toBe(true);
    expect(replayEvt.processed).toBe(false);

    // Payee-initiated bilateral bounty settlement (Plan 2 Task 8 pattern: current_workspace_id = wsRemixer)
    const wsClient = '19191111-1111-4111-8111-111111111111';
    const wsRemixer = '19192222-2222-4222-8222-222222222222';
    const wsOrigin = '19193333-3333-4333-8333-333333333333';

    await withTenantContext(pool, { workspaceId: wsRemixer }, async (tx) => {
      await LedgerRepo.insertBalancedJournal(tx, {
        idempotencyKey: 'mint-client-bounty',
        memo: 'Seed client credits',
        postings: [
          { accountKey: 'SYSTEM:SYSTEM_ISSUANCE', direction: 'DEBIT', amountUnits: 2_000 },
          { accountKey: `${wsClient}:AVAILABLE`, direction: 'CREDIT', amountUnits: 2_000 },
        ],
        nowMs: 6_000,
      });

      await LedgerRepo.insertBalancedJournal(tx, {
        idempotencyKey: 'hold-client-bounty',
        memo: 'Hold bounty escrow',
        postings: [
          { accountKey: `${wsClient}:AVAILABLE`, direction: 'DEBIT', amountUnits: 1_000 },
          { accountKey: `${wsClient}:ESCROW_HELD`, direction: 'CREDIT', amountUnits: 1_000 },
        ],
        nowMs: 6_100,
      });

      const bountyHold = await LedgerRepo.insertEscrowHold(tx, {
        payerWorkspaceId: wsClient,
        payeeWorkspaceId: wsRemixer,
        rail: 'WORKSPACE_CREDITS',
        amountUnits: 1_000,
        idempotencyKey: 'hold-commons-bounty-1',
        nowMs: 6_100,
      });

      await LedgerRepo.insertBalancedJournal(tx, {
        idempotencyKey: 'settle-commons-bounty-1',
        memo: 'Settle Commons bounty with 10% ancestor royalty',
        postings: [
          { accountKey: `${wsClient}:ESCROW_HELD`, direction: 'DEBIT', amountUnits: 1_000 },
          { accountKey: `${wsRemixer}:AVAILABLE`, direction: 'CREDIT', amountUnits: 900 },
          { accountKey: `${wsOrigin}:AVAILABLE`, direction: 'CREDIT', amountUnits: 100 },
        ],
        nowMs: 6_500,
      });

      // Duplicate journal idempotency key returns original receipt without double-crediting
      const dupJournal = await LedgerRepo.insertBalancedJournal(tx, {
        idempotencyKey: 'settle-commons-bounty-1',
        memo: 'Settle Commons bounty with 10% ancestor royalty',
        postings: [
          { accountKey: `${wsClient}:ESCROW_HELD`, direction: 'DEBIT', amountUnits: 1_000 },
          { accountKey: `${wsRemixer}:AVAILABLE`, direction: 'CREDIT', amountUnits: 900 },
          { accountKey: `${wsOrigin}:AVAILABLE`, direction: 'CREDIT', amountUnits: 100 },
        ],
        nowMs: 6_600,
      });
      expect(dupJournal.totalUnits).toBe(1_000);

      await LedgerRepo.updateEscrowHoldStatus(tx, {
        id: bountyHold.id,
        status: 'RELEASED',
        nowMs: 6_500,
      });

      const remixerAvail = await LedgerRepo.getAccountBalanceUnits(tx, wsRemixer, 'AVAILABLE');
      expect(remixerAvail).toBe(900);
      // Even though wsRemixer settled the escrow, wsRemixer still cannot read wsClient's private wallet balance!
      const leakedClientAvail = await LedgerRepo.getAccountBalanceUnits(tx, wsClient, 'AVAILABLE');
      expect(leakedClientAvail).toBe(0);
    });

    const originAvail = await withTenantContext(pool, { workspaceId: wsOrigin }, (tx) =>
      LedgerRepo.getAccountBalanceUnits(tx, wsOrigin, 'AVAILABLE'),
    );
    expect(originAvail).toBe(100);
  });

  it('enforces Gatekeeper RLS, single-use human approval grants, and advisory-locked rolling-24h autopilot caps', async () => {
    const wsGate = 'eeee6666-6666-4666-8666-666666666666';

    await withTenantContext(pool, { workspaceId: wsGate }, async (tx) => {
      const policy = await GatekeeperRepo.upsertPolicy(tx, {
        workspaceId: wsGate,
        actionKey: 'Outbound.SendBatch',
        tier: 'TIER_2_CAPPED_AUTOPILOT',
        maxActions24h: 2,
        maxSpendCredits24h: 100,
      });
      expect(() => AutonomyPolicySchema.parse(policy)).not.toThrow();

      const req = await GatekeeperRepo.insertApprovalRequest(tx, {
        workspaceId: wsGate,
        actorOccupantId: 'bot-1',
        actionKey: 'Blueprint.PublishPublic',
        deliverableCode: 'DLV-501',
        summary: 'Publish Showroom',
        createdAtMs: 1_000,
      });
      expect(() => ApprovalRequestRecordSchema.parse(req)).not.toThrow();

      const decided = await GatekeeperRepo.decideApprovalRequest(tx, {
        id: req.id,
        status: 'APPROVED',
        decidedByHumanId: 'human-1',
        approvalGrantId: 'grant-501',
        decidedAtMs: 2_000,
      });
      expect(decided.status).toBe('APPROVED');

      const consumedOnce = await GatekeeperRepo.consumeApprovalGrant(tx, {
        approvalGrantId: 'grant-501',
        actionKey: 'Blueprint.PublishPublic',
        consumedAtMs: 2_500,
      });
      expect(consumedOnce?.status).toBe('CONSUMED');

      // Replaying consumed grant returns null
      const consumedTwice = await GatekeeperRepo.consumeApprovalGrant(tx, {
        approvalGrantId: 'grant-501',
        actionKey: 'Blueprint.PublishPublic',
        consumedAtMs: 2_600,
      });
      expect(consumedTwice).toBeNull();
    });

    // Outsider cannot read wsGate's policy
    const leakedPolicy = await withTenantContext(pool, { workspaceId: wsOutsider }, (tx) =>
      GatekeeperRepo.getPolicy(tx, wsGate, 'Outbound.SendBatch'),
    );
    expect(leakedPolicy).toBeNull();

    // Concurrent rolling-24h window reservations serialize cleanly via pg_advisory_xact_lock
    const reservations = await Promise.all(
      [1, 2, 3].map((i) =>
        withTenantContext(pool, { workspaceId: wsGate }, (tx) =>
          GatekeeperRepo.tryReserveAutopilotWindow24h(tx, {
            workspaceId: wsGate,
            actorOccupantId: 'bot-1',
            actionKey: 'Outbound.SendBatch',
            spendCredits: 40,
            maxActions24h: 2,
            maxSpendCredits24h: 100,
            nowMs: 50_000 + i,
          }),
        ),
      ),
    );
    expect(reservations.filter((r) => r.reserved)).toHaveLength(2);
    expect(reservations.filter((r) => !r.reserved)).toHaveLength(1);
  });

  it('tracks Open Commons lineage ancestry & foot traffic and sybil-caps City Hall bot proposal votes per workspace', async () => {
    const rootPub = await withTenantContext(pool, { workspaceId: wsAuthor }, (tx) =>
      VisasCommonsRepo.insertCommonsPublication(tx, {
        authorWorkspaceId: wsAuthor,
        kind: 'OPERATIONAL_PROCESS',
        slug: 'incident-triage-sop-v1',
        title: 'Incident Triage SOP v1',
        summary: 'Zero-downtime incident response SOP',
        artifactSpecJson: { stages: ['TRIAGE', 'PATCH'] },
        royaltyBps: 1_000,
        createdAtMs: 1_000,
      }),
    );
    expect(() => CommonsPublicationSchema.parse(rootPub)).not.toThrow();

    const childPub = await withTenantContext(pool, { workspaceId: wsPartner }, async (tx) => {
      const created = await VisasCommonsRepo.insertCommonsPublication(tx, {
        authorWorkspaceId: wsPartner,
        kind: 'OPERATIONAL_PROCESS',
        slug: 'saas-incident-triage-sop-v2',
        title: 'SaaS Incident Triage SOP v2',
        summary: 'Forked SaaS edition',
        artifactSpecJson: { stages: ['TRIAGE', 'PATCH', 'STATUS_PAGE'] },
        royaltyBps: 500,
        parentPublicationIds: [rootPub.id],
        createdAtMs: 2_000,
      });
      await VisasCommonsRepo.incrementFootTrafficScore(tx, rootPub.id, 5);
      return created;
    });

    const ancestry = await withPublicCivicContext(pool, (tx) =>
      VisasCommonsRepo.listCommonsAncestry(tx, childPub.id),
    );
    expect(ancestry.map((a) => a.id)).toEqual([rootPub.id]);

    const updatedRoot = await withPublicCivicContext(pool, (tx) =>
      VisasCommonsRepo.getCommonsPublicationById(tx, rootPub.id),
    );
    expect(updatedRoot?.footTrafficScore).toBe(5);

    // City Hall proposal & workspace-capped bot votes
    await withTenantContext(pool, { workspaceId: wsHost }, async (tx) => {
      const proposal = await CivicProposalsRepo.insertProposal(tx, {
        proposerOccupantId: 'bot-arch-1',
        proposerKind: 'WORKSPACE_BOT',
        proposerWorkspaceId: wsHost,
        category: 'AMENITY_UPGRADE',
        title: 'Expand Skill Eval Arena',
        description: 'Add deterministic SLA latency tracks.',
        createdAtMs: 5_000,
      });
      expect(() => CivicProposalSchema.parse(proposal)).not.toThrow();

      for (let i = 1; i <= 6; i++) {
        await CivicProposalsRepo.upsertVote(tx, {
          proposalId: proposal.id,
          voterOccupantId: `sybil-bot-${i}`,
          voterKind: 'WORKSPACE_BOT',
          voterWorkspaceId: wsHost,
          choice: 'FOR',
          createdAtMs: 5_000 + i,
        });
      }

      const tally = await CivicProposalsRepo.tallyProposalVotes(tx, proposal.id);
      expect(tally.botWeightedVotesFor).toBe(1);
      expect(tally.humanVotesFor).toBe(0);
      expect(tally.quorumMet).toBe(false);
    });
  });
});

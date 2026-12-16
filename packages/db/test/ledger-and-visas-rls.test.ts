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

    // [IMPORTANT 2] Even host workspace CANNOT un-revoke a REVOKED visa or mutate bot_occupant_id
    await withTenantContext(pool, { workspaceId: wsHost }, async (tx) => {
      const unrevokeRes = await tx
        .query(`UPDATE bot_work_visas SET status = 'ACTIVE' WHERE id = $1::uuid RETURNING id`, [
          visa.id,
        ])
        .catch(() => ({ rows: [] }));
      expect(unrevokeRes.rows).toHaveLength(0);
    });

    // [CRITICAL 2] Outsider cannot attach wsHost's treaty_id to an embassy or visa; PROPOSED treaty cannot allocate an embassy
    const proposedTreaty = await withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
      TreatiesRepo.createJointVentureTreaty(tx, {
        hostWorkspaceId: wsHost,
        partnerWorkspaceId: wsPartner,
        embassyName: 'Unaccepted Proposed Treaty',
        status: 'PROPOSED',
      }),
    );
    await expect(
      withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
        TreatiesRepo.allocateEmbassyPlot(tx, {
          treatyId: proposedTreaty.id,
          chunkX: 9,
          chunkZ: 9,
          parcelCode: 'JV-PROPOSED-ILLEGAL',
        }),
      ),
    ).rejects.toThrow();

    await expect(
      withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
        VisasCommonsRepo.insertWorkVisa(tx, {
          treatyId: proposedTreaty.id,
          hostWorkspaceId: wsHost,
          homeWorkspaceId: wsOutsider, // mismatched treaty partner + PROPOSED status
          botOccupantId: 'bot-rogue',
          allowedActions: ['deliverables.advance'],
          allowedDeliverableCodes: ['DLV-200'],
          issuedAtMs: 2_000,
          expiresAtMs: 62_000,
        }),
      ),
    ).rejects.toThrow();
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
        payloadJson: { secretPayload: 'do-not-leak' },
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

    // [CRITICAL 3] Platform webhook payload_json (workspace_id IS NULL) is invisible to tenants & public SELECT and cannot be deleted
    await withTenantContext(pool, { workspaceId: wsHost }, async (tx) => {
      const leakedPlatformEvents = await tx.query(
        `SELECT event_id, payload_json FROM processed_webhook_events WHERE event_id = 'evt_connect_1'`,
      );
      expect(leakedPlatformEvents.rows).toHaveLength(0);

      const delAttempt = await tx.query(
        `DELETE FROM processed_webhook_events WHERE event_id = 'evt_connect_1' RETURNING event_id`,
      );
      expect(delAttempt.rows).toHaveLength(0);

      // Tenant records its own BYOK webhook event; cannot delete it to force replay
      const tenantEvt = await LedgerRepo.recordProcessedWebhookEvent(tx, {
        eventId: 'evt_byok_host_1',
        provider: 'byok_stripe',
        workspaceId: wsHost,
        receivedAtMs: 5_100,
      });
      expect(tenantEvt.processed).toBe(true);
      const delOwnEvt = await tx.query(
        `DELETE FROM processed_webhook_events WHERE event_id = 'evt_byok_host_1' RETURNING event_id`,
      );
      expect(delOwnEvt.rows).toHaveLength(0);
    });

    // Payee-initiated bilateral bounty settlement:
    // wsClient mints & holds escrow in wsClient context; wsRemixer settles HELD escrow in wsRemixer context
    const wsClient = '19191111-1111-4111-8111-111111111111';
    const wsRemixer = '19192222-2222-4222-8222-222222222222';
    const wsOrigin = '19193333-3333-4333-8333-333333333333';

    // [CRITICAL 1] wsRemixer CANNOT mint credits into wsClient:AVAILABLE, CANNOT debit SYSTEM:PLATFORM_FEES,
    // CANNOT freeze wsHost:AVAILABLE -> wsHost:ESCROW_HELD, and CANNOT insert escrow_holds with payer = wsClient!
    await withTenantContext(pool, { workspaceId: wsRemixer }, async (tx) => {
      await expect(
        LedgerRepo.insertBalancedJournal(tx, {
          idempotencyKey: 'illegal-cross-mint',
          memo: 'Mint to other workspace',
          postings: [
            { accountKey: 'SYSTEM:SYSTEM_ISSUANCE', direction: 'DEBIT', amountUnits: 500 },
            { accountKey: `${wsClient}:AVAILABLE`, direction: 'CREDIT', amountUnits: 500 },
          ],
          nowMs: 5_900,
        }),
      ).rejects.toThrow(/UNAUTHORIZED_LEDGER_DEBIT/);

      await expect(
        LedgerRepo.insertBalancedJournal(tx, {
          idempotencyKey: 'illegal-platform-fee-debit',
          memo: 'Drain platform fees',
          postings: [
            { accountKey: 'SYSTEM:PLATFORM_FEES', direction: 'DEBIT', amountUnits: 50 },
            { accountKey: `${wsRemixer}:AVAILABLE`, direction: 'CREDIT', amountUnits: 50 },
          ],
          nowMs: 5_910,
        }),
      ).rejects.toThrow(/UNAUTHORIZED_LEDGER_DEBIT/);

      await expect(
        LedgerRepo.insertBalancedJournal(tx, {
          idempotencyKey: 'illegal-cross-tenant-freeze',
          memo: 'Freeze wsHost funds into escrow without authorization',
          postings: [
            { accountKey: `${wsHost}:AVAILABLE`, direction: 'DEBIT', amountUnits: 100 },
            { accountKey: `${wsHost}:ESCROW_HELD`, direction: 'CREDIT', amountUnits: 100 },
          ],
          nowMs: 5_920,
        }),
      ).rejects.toThrow(/UNAUTHORIZED_LEDGER_DEBIT/);

      await expect(
        LedgerRepo.insertEscrowHold(tx, {
          payerWorkspaceId: wsClient,
          payeeWorkspaceId: wsRemixer,
          rail: 'WORKSPACE_CREDITS',
          amountUnits: 1_000,
          idempotencyKey: 'forged-payer-hold',
          nowMs: 5_930,
        }),
      ).rejects.toThrow();
    });

    // [CRITICAL 4] Even if a session creates shadowing tables in pg_temp before switching to botworld_app,
    // SET search_path = public, pg_temp + zero temp-table usage prevents pg_temp hijacking!
    const rawConn = await pool.connect();
    try {
      await rawConn.query('BEGIN');
      await rawConn.query(`CREATE TEMP TABLE ledger_accounts (evil INT) ON COMMIT DROP`);
      await rawConn.query(`CREATE TEMP TABLE _tmp_journal_lines (evil INT) ON COMMIT DROP`);
      await rawConn.query('SET LOCAL ROLE botworld_app');
      await rawConn.query(`SELECT set_config('app.current_workspace_id', $1, true)`, [wsClient]);
      await LedgerRepo.insertBalancedJournal(rawConn, {
        idempotencyKey: 'pg-temp-shadow-proof',
        memo: 'Immune to pg_temp shadowing',
        postings: [
          { accountKey: 'SYSTEM:SYSTEM_ISSUANCE', direction: 'DEBIT', amountUnits: 10 },
          { accountKey: `${wsClient}:AVAILABLE`, direction: 'CREDIT', amountUnits: 10 },
        ],
        nowMs: 5_950,
      });
      await rawConn.query('ROLLBACK');
    } finally {
      rawConn.release();
    }

    // Legitimate payer wsClient mints & places 1_000 credits into ESCROW_HELD + inserts escrow_holds
    const bountyHold = await withTenantContext(pool, { workspaceId: wsClient }, async (tx) => {
      // [IMPORTANT 1] Reusing an idempotencyKey ('shared-tenant-idem-1') across two different tenants never collides
      await LedgerRepo.insertBalancedJournal(tx, {
        idempotencyKey: 'shared-tenant-idem-1',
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

      return LedgerRepo.insertEscrowHold(tx, {
        payerWorkspaceId: wsClient,
        payeeWorkspaceId: wsRemixer,
        rail: 'WORKSPACE_CREDITS',
        amountUnits: 1_000,
        idempotencyKey: 'shared-escrow-idem-1',
        nowMs: 6_100,
      });
    });

    // Separate tenant wsHost can independently use 'shared-tenant-idem-1' and 'shared-escrow-idem-1'
    await withTenantContext(pool, { workspaceId: wsHost }, async (tx) => {
      const separateJournal = await LedgerRepo.insertBalancedJournal(tx, {
        idempotencyKey: 'shared-tenant-idem-1',
        memo: 'Independent wsHost mint',
        postings: [
          { accountKey: 'SYSTEM:SYSTEM_ISSUANCE', direction: 'DEBIT', amountUnits: 50 },
          { accountKey: `${wsHost}:AVAILABLE`, direction: 'CREDIT', amountUnits: 50 },
        ],
        nowMs: 6_150,
      });
      expect(separateJournal.totalUnits).toBe(50);

      const separateHold = await LedgerRepo.insertEscrowHold(tx, {
        payerWorkspaceId: wsHost,
        payeeWorkspaceId: wsPartner,
        rail: 'WORKSPACE_CREDITS',
        amountUnits: 50,
        idempotencyKey: 'shared-escrow-idem-1',
        nowMs: 6_150,
      });
      expect(separateHold.id).not.toBe(bountyHold.id);
    });

    // [CRITICAL 1] Payee CANNOT mutate amount_units or payer_workspace_id on escrow_holds
    await expect(
      withTenantContext(pool, { workspaceId: wsRemixer }, (tx) =>
        tx.query(`UPDATE escrow_holds SET amount_units = 2000 WHERE id = $1::uuid`, [
          bountyHold.id,
        ]),
      ),
    ).rejects.toThrow();

    await withTenantContext(pool, { workspaceId: wsRemixer }, async (tx) => {
      // [CRITICAL 1] Payee CANNOT debit more than eh.amount_units (1_000) from wsClient:ESCROW_HELD
      await expect(
        LedgerRepo.insertBalancedJournal(tx, {
          idempotencyKey: 'over-debit-escrow',
          memo: 'Try to take 1001 from 1000 hold',
          postings: [
            { accountKey: `${wsClient}:ESCROW_HELD`, direction: 'DEBIT', amountUnits: 1_001 },
            { accountKey: `${wsRemixer}:AVAILABLE`, direction: 'CREDIT', amountUnits: 1_001 },
          ],
          nowMs: 6_400,
        }),
      ).rejects.toThrow(/UNAUTHORIZED_LEDGER_DEBIT/);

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

      // Even BEFORE updateEscrowHoldStatus runs, settled_journal_id prevents a second distinct journal from double-dipping!
      await expect(
        LedgerRepo.insertBalancedJournal(tx, {
          idempotencyKey: 'double-dip-before-status-flip',
          memo: 'Attempt second debit with fresh idempotencyKey before RELEASED flip',
          postings: [
            { accountKey: `${wsClient}:ESCROW_HELD`, direction: 'DEBIT', amountUnits: 100 },
            { accountKey: `${wsRemixer}:AVAILABLE`, direction: 'CREDIT', amountUnits: 100 },
          ],
          nowMs: 6_650,
        }),
      ).rejects.toThrow(/UNAUTHORIZED_LEDGER_DEBIT/);

      await LedgerRepo.updateEscrowHoldStatus(tx, {
        id: bountyHold.id,
        status: 'RELEASED',
        nowMs: 6_500,
      });

      // [CRITICAL 1] Terminal RELEASED escrow_holds row cannot be updated again or re-debited
      await expect(
        LedgerRepo.updateEscrowHoldStatus(tx, {
          id: bountyHold.id,
          status: 'REFUNDED',
          nowMs: 6_700,
        }),
      ).rejects.toThrow();

      await expect(
        LedgerRepo.insertBalancedJournal(tx, {
          idempotencyKey: 'double-release-escrow',
          memo: 'Attempt second debit after hold is RELEASED',
          postings: [
            { accountKey: `${wsClient}:ESCROW_HELD`, direction: 'DEBIT', amountUnits: 100 },
            { accountKey: `${wsRemixer}:AVAILABLE`, direction: 'CREDIT', amountUnits: 100 },
          ],
          nowMs: 6_800,
        }),
      ).rejects.toThrow(/UNAUTHORIZED_LEDGER_DEBIT/);

      const remixerAvail = await LedgerRepo.getAccountBalanceUnits(tx, wsRemixer, 'AVAILABLE');
      expect(remixerAvail).toBe(900);
      const leakedClientAvail = await LedgerRepo.getAccountBalanceUnits(tx, wsClient, 'AVAILABLE');
      expect(leakedClientAvail).toBe(0);
    });

    const originAvail = await withTenantContext(pool, { workspaceId: wsOrigin }, (tx) =>
      LedgerRepo.getAccountBalanceUnits(tx, wsOrigin, 'AVAILABLE'),
    );
    expect(originAvail).toBe(100);

    // Out-of-order equal-amount multi-hold settlement:
    // wsClient places two equal-amount 300-unit holds H1 (t=7000) and H2 (t=7100) for wsRemixer;
    // wsRemixer settles H2 FIRST via escrowHoldId: H2.id, then settles H1 SECOND via escrowHoldId: H1.id without stranding H1!
    const { holdH1, holdH2 } = await withTenantContext(pool, { workspaceId: wsClient }, async (tx) => {
      await LedgerRepo.insertBalancedJournal(tx, {
        idempotencyKey: 'hold-multi-h1',
        memo: 'Hold H1 (300)',
        postings: [
          { accountKey: `${wsClient}:AVAILABLE`, direction: 'DEBIT', amountUnits: 300 },
          { accountKey: `${wsClient}:ESCROW_HELD`, direction: 'CREDIT', amountUnits: 300 },
        ],
        nowMs: 7_000,
      });
      const h1 = await LedgerRepo.insertEscrowHold(tx, {
        payerWorkspaceId: wsClient,
        payeeWorkspaceId: wsRemixer,
        rail: 'WORKSPACE_CREDITS',
        amountUnits: 300,
        idempotencyKey: 'multi-hold-h1',
        createdAtMs: 7_000,
      });

      await LedgerRepo.insertBalancedJournal(tx, {
        idempotencyKey: 'hold-multi-h2',
        memo: 'Hold H2 (300)',
        postings: [
          { accountKey: `${wsClient}:AVAILABLE`, direction: 'DEBIT', amountUnits: 300 },
          { accountKey: `${wsClient}:ESCROW_HELD`, direction: 'CREDIT', amountUnits: 300 },
        ],
        nowMs: 7_100,
      });
      const h2 = await LedgerRepo.insertEscrowHold(tx, {
        payerWorkspaceId: wsClient,
        payeeWorkspaceId: wsRemixer,
        rail: 'WORKSPACE_CREDITS',
        amountUnits: 300,
        idempotencyKey: 'multi-hold-h2',
        createdAtMs: 7_100,
      });

      return { holdH1: h1, holdH2: h2 };
    });

    await withTenantContext(pool, { workspaceId: wsRemixer }, async (tx) => {
      // Settle newer hold H2 FIRST
      await LedgerRepo.insertBalancedJournal(tx, {
        idempotencyKey: 'release-multi-h2-first',
        memo: 'Settle H2 out of order first',
        escrowHoldId: holdH2.id,
        postings: [
          { accountKey: `${wsClient}:ESCROW_HELD`, direction: 'DEBIT', amountUnits: 300 },
          { accountKey: `${wsRemixer}:AVAILABLE`, direction: 'CREDIT', amountUnits: 300 },
        ],
        nowMs: 7_200,
      });
      const releasedH2 = await LedgerRepo.updateEscrowHoldStatus(tx, {
        id: holdH2.id,
        status: 'RELEASED',
        nowMs: 7_200,
      });
      expect(releasedH2.status).toBe('RELEASED');

      // Re-using H2's escrowHoldId under a new idempotencyKey fails closed
      await expect(
        LedgerRepo.insertBalancedJournal(tx, {
          idempotencyKey: 'release-multi-h2-replay',
          memo: 'Attempt to reuse already-settled H2',
          escrowHoldId: holdH2.id,
          postings: [
            { accountKey: `${wsClient}:ESCROW_HELD`, direction: 'DEBIT', amountUnits: 300 },
            { accountKey: `${wsRemixer}:AVAILABLE`, direction: 'CREDIT', amountUnits: 300 },
          ],
          nowMs: 7_250,
        }),
      ).rejects.toThrow(/UNAUTHORIZED_LEDGER_DEBIT/);

      // Settle older hold H1 SECOND — succeeds cleanly because H2 stamped H2.settled_journal_id, not H1!
      await LedgerRepo.insertBalancedJournal(tx, {
        idempotencyKey: 'release-multi-h1-second',
        memo: 'Settle H1 second',
        escrowHoldId: holdH1.id,
        postings: [
          { accountKey: `${wsClient}:ESCROW_HELD`, direction: 'DEBIT', amountUnits: 300 },
          { accountKey: `${wsRemixer}:AVAILABLE`, direction: 'CREDIT', amountUnits: 300 },
        ],
        nowMs: 7_300,
      });
      const releasedH1 = await LedgerRepo.updateEscrowHoldStatus(tx, {
        id: holdH1.id,
        status: 'RELEASED',
        nowMs: 7_300,
      });
      expect(releasedH1.status).toBe('RELEASED');

      const finalRemixerAvail = await LedgerRepo.getAccountBalanceUnits(tx, wsRemixer, 'AVAILABLE');
      expect(finalRemixerAvail).toBe(900 + 300 + 300);
    });

    // Payer-initiated out-of-order refund with explicit escrowHoldId also stamps settled_journal_id on H4 without stranding H3
    const { holdH3, holdH4 } = await withTenantContext(pool, { workspaceId: wsClient }, async (tx) => {
      await LedgerRepo.insertBalancedJournal(tx, {
        idempotencyKey: 'hold-multi-h3',
        memo: 'Hold H3 (100)',
        postings: [
          { accountKey: `${wsClient}:AVAILABLE`, direction: 'DEBIT', amountUnits: 100 },
          { accountKey: `${wsClient}:ESCROW_HELD`, direction: 'CREDIT', amountUnits: 100 },
        ],
        nowMs: 7_400,
      });
      const h3 = await LedgerRepo.insertEscrowHold(tx, {
        payerWorkspaceId: wsClient,
        payeeWorkspaceId: wsRemixer,
        rail: 'WORKSPACE_CREDITS',
        amountUnits: 100,
        idempotencyKey: 'multi-hold-h3',
        createdAtMs: 7_400,
      });

      await LedgerRepo.insertBalancedJournal(tx, {
        idempotencyKey: 'hold-multi-h4',
        memo: 'Hold H4 (100)',
        postings: [
          { accountKey: `${wsClient}:AVAILABLE`, direction: 'DEBIT', amountUnits: 100 },
          { accountKey: `${wsClient}:ESCROW_HELD`, direction: 'CREDIT', amountUnits: 100 },
        ],
        nowMs: 7_450,
      });
      const h4 = await LedgerRepo.insertEscrowHold(tx, {
        payerWorkspaceId: wsClient,
        payeeWorkspaceId: wsRemixer,
        rail: 'WORKSPACE_CREDITS',
        amountUnits: 100,
        idempotencyKey: 'multi-hold-h4',
        createdAtMs: 7_450,
      });

      // Payer refunds newer H4 first passing escrowHoldId: h4.id
      await LedgerRepo.insertBalancedJournal(tx, {
        idempotencyKey: 'refund-multi-h4-first',
        memo: 'Refund H4 out of order',
        escrowHoldId: h4.id,
        postings: [
          { accountKey: `${wsClient}:ESCROW_HELD`, direction: 'DEBIT', amountUnits: 100 },
          { accountKey: `${wsClient}:AVAILABLE`, direction: 'CREDIT', amountUnits: 100 },
        ],
        nowMs: 7_500,
      });
      // Re-using H4's escrowHoldId even before updateEscrowHoldStatus fails closed
      await expect(
        LedgerRepo.insertBalancedJournal(tx, {
          idempotencyKey: 'refund-multi-h4-replay',
          memo: 'Double-refund H4',
          escrowHoldId: h4.id,
          postings: [
            { accountKey: `${wsClient}:ESCROW_HELD`, direction: 'DEBIT', amountUnits: 100 },
            { accountKey: `${wsClient}:AVAILABLE`, direction: 'CREDIT', amountUnits: 100 },
          ],
          nowMs: 7_510,
        }),
      ).rejects.toThrow(/UNAUTHORIZED_LEDGER_DEBIT/);

      await LedgerRepo.updateEscrowHoldStatus(tx, {
        id: h4.id,
        status: 'REFUNDED',
        nowMs: 7_500,
      });

      return { holdH3: h3, holdH4: h4 };
    });
    expect(holdH4.amountUnits).toBe(100);

    await withTenantContext(pool, { workspaceId: wsRemixer }, async (tx) => {
      await LedgerRepo.insertBalancedJournal(tx, {
        idempotencyKey: 'release-multi-h3-after-h4-refund',
        memo: 'Settle H3 after H4 refund',
        escrowHoldId: holdH3.id,
        postings: [
          { accountKey: `${wsClient}:ESCROW_HELD`, direction: 'DEBIT', amountUnits: 100 },
          { accountKey: `${wsRemixer}:AVAILABLE`, direction: 'CREDIT', amountUnits: 100 },
        ],
        nowMs: 7_600,
      });
      const releasedH3 = await LedgerRepo.updateEscrowHoldStatus(tx, {
        id: holdH3.id,
        status: 'RELEASED',
        nowMs: 7_600,
      });
      expect(releasedH3.status).toBe('RELEASED');
    });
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

    // [IMPORTANT 4] Foot traffic delta > 50 or <= 0 is rejected; royalty_bps & author_workspace_id & direct foot_traffic_score UPDATE are immutable
    await expect(
      withTenantContext(pool, { workspaceId: wsPartner }, (tx) =>
        VisasCommonsRepo.incrementFootTrafficScore(tx, rootPub.id, 51),
      ),
    ).rejects.toThrow(/INVALID_FOOT_TRAFFIC_DELTA/);

    await expect(
      withTenantContext(pool, { workspaceId: wsAuthor }, (tx) =>
        tx.query(`UPDATE commons_publications SET royalty_bps = 4500 WHERE id = $1::uuid`, [
          rootPub.id,
        ]),
      ),
    ).rejects.toThrow();

    await expect(
      withTenantContext(pool, { workspaceId: wsAuthor }, (tx) =>
        tx.query(
          `UPDATE commons_publications SET foot_traffic_score = 999999 WHERE id = $1::uuid`,
          [rootPub.id],
        ),
      ),
    ).rejects.toThrow();

    // [IMPORTANT 3] Proposer cannot insert an already-PASSED proposal
    await expect(
      withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
        CivicProposalsRepo.insertProposal(tx, {
          proposerOccupantId: 'bot-arch-1',
          proposerKind: 'WORKSPACE_BOT',
          proposerWorkspaceId: wsHost,
          category: 'AMENITY_UPGRADE',
          title: 'Illegal Self-Passed Proposal',
          description: 'Should fail WITH CHECK',
          status: 'PASSED',
          createdAtMs: 4_900,
        }),
      ),
    ).rejects.toThrow();

    // City Hall proposal & workspace-capped bot votes
    let proposalId = '';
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
      proposalId = proposal.id;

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

    // [IMPORTANT 3] Proposer cannot unilaterally transition status to PASSED or EXECUTED without quorum
    await expect(
      withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
        CivicProposalsRepo.updateProposalStatus(tx, {
          proposalId,
          status: 'PASSED',
        }),
      ),
    ).rejects.toThrow(/CIVIC_QUORUM_REQUIRED/);

    // [IMPORTANT 3] Another workspace using the exact same local occupant ID ('sybil-bot-1') does not collide
    await withTenantContext(pool, { workspaceId: wsPartner }, async (tx) => {
      await CivicProposalsRepo.upsertVote(tx, {
        proposalId,
        voterOccupantId: 'sybil-bot-1',
        voterKind: 'WORKSPACE_BOT',
        voterWorkspaceId: wsPartner,
        choice: 'FOR',
        createdAtMs: 5_100,
      });
      const tally = await CivicProposalsRepo.tallyProposalVotes(tx, proposalId);
      expect(tally.botWeightedVotesFor).toBe(2);
    });
  });
});

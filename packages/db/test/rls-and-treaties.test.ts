import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import {
  DeliverableBottleneckAlertSchema,
  DeliverableCustodyEventSchema,
  DeliverableRecordSchema,
} from '@botworld/shared';
import {
  CivicChunksRepo,
  createDbPool,
  type DbClient,
  DeliverablesRepo,
  runMigrations,
  TreatiesRepo,
  withPublicCivicContext,
  withTenantContext,
} from '../src/index.js';

// Compile-time structural compatibility check: pg.PoolClient satisfies DbClient
const _assertPgClientCompatible: (client: pg.PoolClient) => DbClient = (client) => client;
void _assertPgClientCompatible;

describe('PostgreSQL FORCE RLS + Inter-Company Collaboration Treaties', () => {
  const pool = createDbPool(
    process.env.DATABASE_URL ?? 'postgres://botworld:botworld@127.0.0.1:5432/botworld_test',
  );

  beforeAll(async () => {
    await runMigrations(pool);
    // Verify idempotent re-run of migrations
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('rls_blocks_cross_tenant_and_unset_context_until_treaty_granted', async () => {
    const wsA = '11111111-1111-4111-8111-111111111111';
    const wsB = '22222222-2222-4222-8222-222222222222';
    const wsC = '33333333-3333-4333-8333-333333333333';
    const botA = 'aaaaaaaa-1111-4111-8111-111111111111';

    const dlv = await withTenantContext(pool, { workspaceId: wsA, occupantId: botA }, async (tx) => {
      const created = await DeliverablesRepo.insertDeliverable(tx, {
        code: 'DLV-101',
        title: '24h Client Fulfillment SOP v1',
        stage: 'BRIEFED',
      });
      await DeliverablesRepo.insertCustodyEvent(tx, {
        deliverableId: created.id,
        workspaceId: wsA,
        occupantId: botA,
        fromStage: null,
        toStage: 'BRIEFED',
        activeCycleMs: 90,
        queueWaitMs: 0,
        utilityUnits: 1,
        createdAtMs: 1_000,
      });
      return created;
    });
    expect(() => DeliverableRecordSchema.parse(dlv)).not.toThrow();

    // Unshared private deliverable in wsA must remain hidden even after treaty on DLV-101
    const privateDlv = await withTenantContext(pool, { workspaceId: wsA }, (tx) =>
      DeliverablesRepo.insertDeliverable(tx, {
        code: 'DLV-102-PRIVATE',
        title: 'Internal Margin Playbook',
        stage: 'BRIEFED',
      }),
    );

    // Unset tenant context sees 0 rows
    const leakedPublic = await withPublicCivicContext(pool, (tx) =>
      DeliverablesRepo.getDeliverableByCode(tx, dlv.code),
    );
    expect(leakedPublic).toBeNull();

    // Unset tenant context cannot insert deliverables
    await expect(
      withPublicCivicContext(pool, (tx) =>
        DeliverablesRepo.insertDeliverable(tx, {
          code: 'DLV-PUBLIC-ILLEGAL',
          title: 'Should Fail Closed',
          stage: 'BRIEFED',
        }),
      ),
    ).rejects.toThrow();

    // Neighboring workspace B sees 0 rows before treaty
    const leakedBeforeTreaty = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      DeliverablesRepo.getDeliverableByCode(tx, dlv.code),
    );
    expect(leakedBeforeTreaty).toBeNull();

    // Adversarial attempt (Critical #1): wsB creates a rogue treaty with wsC and attempts to attach wsA's deliverable ID
    const rogueTreaty = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      TreatiesRepo.createJointVentureTreaty(tx, {
        hostWorkspaceId: wsB,
        partnerWorkspaceId: wsC,
        embassyName: 'Rogue Treaty',
      }),
    );

    await expect(
      withTenantContext(pool, { workspaceId: wsB }, (tx) =>
        TreatiesRepo.shareDeliverableWithTreaty(tx, {
          treatyId: rogueTreaty.id,
          deliverableId: dlv.id,
        }),
      ),
    ).rejects.toThrow();

    // Even a raw SQL insert forging shared_by_workspace_id = wsB MUST be rejected by treaty_shares_owner_insert RLS
    await expect(
      withTenantContext(pool, { workspaceId: wsB }, (tx) =>
        tx.query(
          `
            INSERT INTO treaty_shared_deliverables (treaty_id, deliverable_id, shared_by_workspace_id, shared_at_ms)
            VALUES ($1::uuid, $2::uuid, $3::uuid, $4)
          `,
          [rogueTreaty.id, dlv.id, wsB, Date.now()],
        ),
      ),
    ).rejects.toThrow();

    // And even if a mismatched share row existed in storage, custody_events_select_owner_or_treaty must still return []
    await pool.query(
      `
        INSERT INTO treaty_shared_deliverables (treaty_id, deliverable_id, shared_by_workspace_id, shared_at_ms)
        VALUES ($1::uuid, $2::uuid, $3::uuid, $4)
      `,
      [rogueTreaty.id, dlv.id, wsB, Date.now()],
    );

    const leakedCustodyToB = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      DeliverablesRepo.listCustodyEvents(tx, dlv.id),
    );
    expect(leakedCustodyToB).toEqual([]);
    const leakedCustodyToC = await withTenantContext(pool, { workspaceId: wsC }, (tx) =>
      DeliverablesRepo.listCustodyEvents(tx, dlv.id),
    );
    expect(leakedCustodyToC).toEqual([]);

    // Forged share row must ALSO not allow wsB to inject custody events onto wsA's deliverable (Important #2)
    await expect(
      withTenantContext(pool, { workspaceId: wsB }, (tx) =>
        DeliverablesRepo.insertCustodyEvent(tx, {
          deliverableId: dlv.id,
          workspaceId: wsB,
          occupantId: 'rogue-bot-b',
          fromStage: 'BRIEFED',
          toStage: 'IN_PRODUCTION',
          activeCycleMs: 10,
          queueWaitMs: 0,
          utilityUnits: 0,
          createdAtMs: 2_000,
        }),
      ),
    ).rejects.toThrow();

    // Clean up superuser-injected test fixture row
    await pool.query('DELETE FROM treaty_shared_deliverables WHERE treaty_id = $1::uuid', [
      rogueTreaty.id,
    ]);

    // Establish legitimate Joint Venture treaty from owner wsA and attach DLV-101 explicitly
    const treaty = await withTenantContext(pool, { workspaceId: wsA }, async (tx) => {
      const t = await TreatiesRepo.createJointVentureTreaty(tx, {
        hostWorkspaceId: wsA,
        partnerWorkspaceId: wsB,
        embassyName: 'Acme x Northstar Embassy',
      });
      await TreatiesRepo.shareDeliverableWithTreaty(tx, { treatyId: t.id, deliverableId: dlv.id });
      return t;
    });
    expect(treaty.status).toBe('ACTIVE');

    // Now workspace B can inspect the shared deliverable while other wsA rows stay hidden
    const sharedView = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      DeliverablesRepo.getDeliverableByCode(tx, dlv.code),
    );
    expect(sharedView?.code).toBe('DLV-101');

    const stillHiddenPrivate = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      DeliverablesRepo.getDeliverableByCode(tx, privateDlv.code),
    );
    expect(stillHiddenPrivate).toBeNull();

    // Unrelated workspace C still sees 0 rows and cannot update shared deliverable
    const leakedToThirdParty = await withTenantContext(pool, { workspaceId: wsC }, (tx) =>
      DeliverablesRepo.getDeliverableByCode(tx, dlv.code),
    );
    expect(leakedToThirdParty).toBeNull();
    await expect(
      withTenantContext(pool, { workspaceId: wsC }, (tx) =>
        DeliverablesRepo.updateDeliverableStage(tx, {
          id: dlv.id,
          toStage: 'IN_PRODUCTION',
          stageEnteredAtMs: 3_000,
        }),
      ),
    ).rejects.toThrow();

    // Partner workspace B still cannot update unshared privateDlv in wsA
    await expect(
      withTenantContext(pool, { workspaceId: wsB }, (tx) =>
        DeliverablesRepo.updateDeliverableStage(tx, {
          id: privateDlv.id,
          toStage: 'IN_PRODUCTION',
          stageEnteredAtMs: 3_000,
        }),
      ),
    ).rejects.toThrow();

    // Active JV partner wsB CANNOT hijack deliverable ownership (workspace_id), code, created_at_ms, or title
    await expect(
      withTenantContext(pool, { workspaceId: wsB }, (tx) =>
        tx.query(`UPDATE deliverables SET workspace_id = $2::uuid WHERE id = $1::uuid`, [
          dlv.id,
          wsB,
        ]),
      ),
    ).rejects.toThrow();
    await expect(
      withTenantContext(pool, { workspaceId: wsB }, (tx) =>
        tx.query(`UPDATE deliverables SET code = 'DLV-HIJACK' WHERE id = $1::uuid`, [dlv.id]),
      ),
    ).rejects.toThrow();
    await expect(
      withTenantContext(pool, { workspaceId: wsB }, (tx) =>
        tx.query(`UPDATE deliverables SET created_at_ms = 99999 WHERE id = $1::uuid`, [dlv.id]),
      ),
    ).rejects.toThrow();
    await expect(
      withTenantContext(pool, { workspaceId: wsB }, (tx) =>
        tx.query(`UPDATE deliverables SET title = 'Tampered Title' WHERE id = $1::uuid`, [dlv.id]),
      ),
    ).rejects.toThrow();

    // Active JV partner wsB CANNOT spoof owner wsA's workspaceId on a custody event, and wsA CANNOT spoof untreatied wsC
    await expect(
      withTenantContext(pool, { workspaceId: wsB }, (tx) =>
        DeliverablesRepo.insertCustodyEvent(tx, {
          deliverableId: dlv.id,
          workspaceId: wsA,
          occupantId: 'spoofing-bot-b',
          fromStage: 'BRIEFED',
          toStage: 'IN_PRODUCTION',
          activeCycleMs: 100,
          queueWaitMs: 0,
          utilityUnits: 1,
          createdAtMs: 2_500,
        }),
      ),
    ).rejects.toThrow();
    await expect(
      withTenantContext(pool, { workspaceId: wsA }, (tx) =>
        DeliverablesRepo.insertCustodyEvent(tx, {
          deliverableId: dlv.id,
          workspaceId: wsC,
          occupantId: 'untreatied-bot-c',
          fromStage: 'BRIEFED',
          toStage: 'IN_PRODUCTION',
          activeCycleMs: 100,
          queueWaitMs: 0,
          utilityUnits: 1,
          createdAtMs: 2_500,
        }),
      ),
    ).rejects.toThrow();

    // Legitimate active JV partner wsB CAN advance stage + append custody event attributed to wsB while treaty is ACTIVE
    const partnerAdvanced = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      DeliverablesRepo.updateDeliverableStage(tx, {
        id: dlv.id,
        toStage: 'IN_PRODUCTION',
        stageEnteredAtMs: 3_000,
      }),
    );
    expect(partnerAdvanced.stage).toBe('IN_PRODUCTION');
    expect(partnerAdvanced.workspaceId).toBe(wsA);

    const partnerCustody = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      DeliverablesRepo.insertCustodyEvent(tx, {
        deliverableId: dlv.id,
        workspaceId: wsB,
        occupantId: 'visiting-bot-b',
        fromStage: 'BRIEFED',
        toStage: 'IN_PRODUCTION',
        activeCycleMs: 250,
        queueWaitMs: 50,
        utilityUnits: 2,
        createdAtMs: 3_000,
      }),
    );
    expect(partnerCustody.workspaceId).toBe(wsB);

    // Owner wsA can ALSO record a JV custody step attributed to active partner wsB inside wsA's embassy transaction
    const embassyPartnerCustody = await withTenantContext(pool, { workspaceId: wsA }, (tx) =>
      DeliverablesRepo.insertCustodyEvent(tx, {
        deliverableId: dlv.id,
        workspaceId: wsB,
        occupantId: 'embassy-visiting-bot-b',
        fromStage: 'IN_PRODUCTION',
        toStage: 'ASSEMBLED',
        activeCycleMs: 300,
        queueWaitMs: 100,
        utilityUnits: 1,
        createdAtMs: 3_400,
      }),
    );
    expect(embassyPartnerCustody.workspaceId).toBe(wsB);

    // Revoking the treaty immediately closes cross-workspace visibility, stage updates, and partner custody inserts
    await withTenantContext(pool, { workspaceId: wsA }, (tx) =>
      TreatiesRepo.revokeTreaty(tx, treaty.id),
    );
    const hiddenAfterRevoke = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      DeliverablesRepo.getDeliverableByCode(tx, dlv.code),
    );
    expect(hiddenAfterRevoke).toBeNull();
    await expect(
      withTenantContext(pool, { workspaceId: wsB }, (tx) =>
        DeliverablesRepo.updateDeliverableStage(tx, {
          id: dlv.id,
          toStage: 'ASSEMBLED',
          stageEnteredAtMs: 4_000,
        }),
      ),
    ).rejects.toThrow();
    await expect(
      withTenantContext(pool, { workspaceId: wsB }, (tx) =>
        DeliverablesRepo.insertCustodyEvent(tx, {
          deliverableId: dlv.id,
          workspaceId: wsB,
          occupantId: 'revoked-bot-b',
          fromStage: 'IN_PRODUCTION',
          toStage: 'ASSEMBLED',
          activeCycleMs: 100,
          queueWaitMs: 0,
          utilityUnits: 1,
          createdAtMs: 4_000,
        }),
      ),
    ).rejects.toThrow();
    await expect(
      withTenantContext(pool, { workspaceId: wsA }, (tx) =>
        DeliverablesRepo.insertCustodyEvent(tx, {
          deliverableId: dlv.id,
          workspaceId: wsB,
          occupantId: 'revoked-embassy-bot-b',
          fromStage: 'IN_PRODUCTION',
          toStage: 'ASSEMBLED',
          activeCycleMs: 100,
          queueWaitMs: 0,
          utilityUnits: 1,
          createdAtMs: 4_000,
        }),
      ),
    ).rejects.toThrow();

    // Owner wsA retains full custody history (including partner custody recorded during active JV) after revocation
    const ownerFullHistory = await withTenantContext(pool, { workspaceId: wsA }, (tx) =>
      DeliverablesRepo.listCustodyEvents(tx, dlv.id),
    );
    expect(ownerFullHistory).toHaveLength(3);
  });

  it('enforces_terminal_treaty_revocation_immutable_participants_and_partner_only_proposal_acceptance', async () => {
    const wsHost = '12121212-1212-4212-8212-121212121212';
    const wsPartner = '23232323-2323-4323-8323-232323232323';
    const wsOther = '34343434-3434-4434-8434-343434343434';

    // 1. PROPOSED treaty cannot be unilaterally activated by host; only partner may activate
    const proposed = await withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
      TreatiesRepo.createJointVentureTreaty(tx, {
        hostWorkspaceId: wsHost,
        partnerWorkspaceId: wsPartner,
        embassyName: 'Proposed Embassy',
        status: 'PROPOSED',
      }),
    );
    expect(proposed.status).toBe('PROPOSED');

    await expect(
      withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
        tx.query(
          `UPDATE collaboration_treaties SET status = 'ACTIVE' WHERE id = $1::uuid RETURNING id`,
          [proposed.id],
        ),
      ),
    ).rejects.toThrow();

    // Partner cannot rewrite host_workspace_id or partner_workspace_id
    await expect(
      withTenantContext(pool, { workspaceId: wsPartner }, (tx) =>
        tx.query(
          `UPDATE collaboration_treaties SET partner_workspace_id = $2::uuid WHERE id = $1::uuid`,
          [proposed.id, wsOther],
        ),
      ),
    ).rejects.toThrow();

    // Partner CAN accept PROPOSED -> ACTIVE via TreatiesRepo.acceptJointVentureTreaty
    const accepted = await withTenantContext(pool, { workspaceId: wsPartner }, (tx) =>
      TreatiesRepo.acceptJointVentureTreaty(tx, proposed.id),
    );
    expect(accepted.status).toBe('ACTIVE');

    // 2. Host revokes treaty -> partner (and host) CANNOT un-revoke back to ACTIVE (Critical #2)
    await withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
      TreatiesRepo.revokeTreaty(tx, proposed.id),
    );

    const reactivateAttemptByPartner = await withTenantContext(
      pool,
      { workspaceId: wsPartner },
      async (tx) => {
        // Under USING (status <> 'REVOKED' AND ...) + BEFORE UPDATE trigger, 0 rows updated or exception thrown
        try {
          const res = await tx.query(
            `UPDATE collaboration_treaties SET status = 'ACTIVE' WHERE id = $1::uuid RETURNING id`,
            [proposed.id],
          );
          return res.rows.length;
        } catch {
          return 0;
        }
      },
    );
    expect(reactivateAttemptByPartner).toBe(0);

    // Even direct trigger check blocks un-revoking a REVOKED treaty
    await expect(
      pool.query(`UPDATE collaboration_treaties SET status = 'ACTIVE' WHERE id = $1::uuid`, [
        proposed.id,
      ]),
    ).rejects.toThrow();

    const checkFinal = await withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
      TreatiesRepo.listTreaties(tx),
    );
    expect(checkFinal.find((t) => t.id === proposed.id)?.status).toBe('REVOKED');
  });

  it('tracks_stage_updates_custody_ledger_and_bottleneck_thresholds_under_rls', async () => {
    const wsOps = '44444444-4444-4444-8444-444444444444';
    const wsPartner = '55555555-5555-4555-8555-555555555555';
    const botId = '66666666-6666-4666-8666-666666666666';

    const dlv = await withTenantContext(
      pool,
      { workspaceId: wsOps, occupantId: botId },
      async (tx) => {
        const created = await DeliverablesRepo.insertDeliverable(tx, {
          code: 'DLV-205',
          title: 'Outbound Verification Sequence',
          stage: 'BRIEFED',
          createdAtMs: 1_000,
          stageEnteredAtMs: 1_000,
        });

        await DeliverablesRepo.insertCustodyEvent(tx, {
          deliverableId: created.id,
          workspaceId: wsOps,
          occupantId: botId,
          fromStage: null,
          toStage: 'BRIEFED',
          activeCycleMs: 120,
          queueWaitMs: 0,
          utilityUnits: 1.5,
          createdAtMs: 1_000,
        });

        const advanced = await DeliverablesRepo.updateDeliverableStage(tx, {
          id: created.id,
          toStage: 'POLICY_OR_HUMAN_REVIEW',
          stageEnteredAtMs: 4_000,
        });

        const ev2 = await DeliverablesRepo.insertCustodyEvent(tx, {
          deliverableId: created.id,
          workspaceId: wsOps,
          occupantId: botId,
          fromStage: 'BRIEFED',
          toStage: 'POLICY_OR_HUMAN_REVIEW',
          activeCycleMs: 600,
          queueWaitMs: 2_400,
          utilityUnits: 3,
          qaReceiptJson: { spamFlags: 0, dncChecked: true },
          createdAtMs: 4_000,
        });
        expect(() => DeliverableCustodyEventSchema.parse(ev2)).not.toThrow();

        const alerts = await DeliverablesRepo.listQueuedOverThreshold(tx, {
          nowMs: 4_000 + 15 * 60_000,
          waitThresholdMs: 10 * 60_000,
        });
        expect(alerts).toHaveLength(1);
        expect(() => DeliverableBottleneckAlertSchema.parse(alerts[0])).not.toThrow();
        expect(alerts[0]).toEqual({
          deliverableCode: 'DLV-205',
          stage: 'POLICY_OR_HUMAN_REVIEW',
          queueWaitMs: 15 * 60_000,
        });

        return advanced;
      },
    );

    // Public context sees 0 custody events
    const publicEvents = await withPublicCivicContext(pool, (tx) =>
      DeliverablesRepo.listCustodyEvents(tx, dlv.id),
    );
    expect(publicEvents).toEqual([]);

    // Untreatied partner sees 0 custody events
    const untreatiedEvents = await withTenantContext(pool, { workspaceId: wsPartner }, (tx) =>
      DeliverablesRepo.listCustodyEvents(tx, dlv.id),
    );
    expect(untreatiedEvents).toEqual([]);

    // Share via active treaty -> partner can inspect custody provenance
    await withTenantContext(pool, { workspaceId: wsOps }, async (tx) => {
      const treaty = await TreatiesRepo.createJointVentureTreaty(tx, {
        hostWorkspaceId: wsOps,
        partnerWorkspaceId: wsPartner,
        embassyName: 'Ops x Partner Review Room',
      });
      await TreatiesRepo.shareDeliverableWithTreaty(tx, {
        treatyId: treaty.id,
        deliverableId: dlv.id,
      });
    });

    const sharedEvents = await withTenantContext(pool, { workspaceId: wsPartner }, (tx) =>
      DeliverablesRepo.listCustodyEvents(tx, dlv.id),
    );
    expect(sharedEvents).toHaveLength(2);
    expect(sharedEvents[0]?.fromStage).toBeNull();
    expect(sharedEvents[1]?.qaReceiptJson).toEqual({ spamFlags: 0, dncChecked: true });
  });

  it('enforces_force_rls_on_occupants_and_isolates_concurrent_tenant_sessions', async () => {
    const ws1 = '88888888-8888-4888-8888-888888888888';
    const ws2 = '99999999-9999-4999-8999-999999999999';

    await Promise.all([
      withTenantContext(pool, { workspaceId: ws1 }, async (tx) => {
        await tx.query(
          `INSERT INTO occupants (id, workspace_id, kind, display_name, created_at_ms)
           VALUES ($1, $2::uuid, 'WORKSPACE_BOT', 'Alpha Bot', $3)`,
          ['occ-alpha', ws1, 1000],
        );
      }),
      withTenantContext(pool, { workspaceId: ws2 }, async (tx) => {
        await tx.query(
          `INSERT INTO occupants (id, workspace_id, kind, display_name, created_at_ms)
           VALUES ($1, $2::uuid, 'HUMAN_USER', 'Beta Founder', $3)`,
          ['occ-beta', ws2, 1000],
        );
      }),
    ]);

    const [rows1, rows2, rowsPublic] = await Promise.all([
      withTenantContext(pool, { workspaceId: ws1 }, (tx) =>
        tx.query<{ id: string }>('SELECT id FROM occupants'),
      ),
      withTenantContext(pool, { workspaceId: ws2 }, (tx) =>
        tx.query<{ id: string }>('SELECT id FROM occupants'),
      ),
      withPublicCivicContext(pool, (tx) =>
        tx.query<{ id: string }>('SELECT id FROM occupants'),
      ),
    ]);

    expect(rows1.rows.map((r) => r.id)).toEqual(['occ-alpha']);
    expect(rows1.rowCount).toBe(1);
    expect(rows2.rows.map((r) => r.id)).toEqual(['occ-beta']);
    expect(rows2.rowCount).toBe(1);
    expect(rowsPublic.rows).toEqual([]);
    expect(rowsPublic.rowCount).toBe(0);

    // Cross-tenant spoofed occupant insert is rejected by RLS WITH CHECK
    await expect(
      withTenantContext(pool, { workspaceId: ws2 }, (tx) =>
        tx.query(
          `INSERT INTO occupants (id, workspace_id, kind, display_name, created_at_ms)
           VALUES ('occ-spoof', $1::uuid, 'WORKSPACE_BOT', 'Spoofed', 2000)`,
          [ws1],
        ),
      ),
    ).rejects.toThrow();
  });

  it('persists_and_lists_civic_world_chunks_across_public_and_tenant_contexts', async () => {
    const wsCampus = '77777777-7777-4777-8777-777777777777';

    await withPublicCivicContext(pool, async (tx) => {
      await CivicChunksRepo.upsertChunk(tx, {
        chunkX: 0,
        chunkZ: 0,
        zone: 'CIVIC_TRANSIT_CORE',
        label: 'Grand Central Crosswalk Plaza',
      });
    });

    await withTenantContext(pool, { workspaceId: wsCampus }, async (tx) => {
      await CivicChunksRepo.upsertChunk(tx, {
        chunkX: 1,
        chunkZ: 0,
        zone: 'COMPANY_CAMPUS',
        ownerWorkspaceId: wsCampus,
        label: 'Acme HQ Campus',
      });
      // Upsert existing coordinate updates zone/label cleanly
      await CivicChunksRepo.upsertChunk(tx, {
        chunkX: 0,
        chunkZ: 0,
        zone: 'CIVIC_TRANSIT_CORE',
        label: 'Grand Central Crosswalk Hub',
      });
    });

    const chunks = await withPublicCivicContext(pool, (tx) => CivicChunksRepo.listChunks(tx));
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toMatchObject({
      chunkX: 0,
      chunkZ: 0,
      zone: 'CIVIC_TRANSIT_CORE',
      label: 'Grand Central Crosswalk Hub',
    });
    expect(chunks[1]).toMatchObject({
      chunkX: 1,
      chunkZ: 0,
      zone: 'COMPANY_CAMPUS',
      ownerWorkspaceId: wsCampus,
    });
  });

  it('returns_accurate_select_rowCount_rejects_post_end_use_and_fails_fast_on_remote_or_forced_tcp', async () => {
    // Important #1: PGlite SELECT rowCount matches rows.length for simple & parameterized queries
    const pglitePool = createDbPool('pglite://memory');
    try {
      await runMigrations(pglitePool);
      const multiSimple = await pglitePool.query<{ n: number }>(
        'SELECT generate_series(1, 3) AS n',
      );
      expect(multiSimple.rows).toHaveLength(3);
      expect(multiSimple.rowCount).toBe(3);

      const multiParam = await pglitePool.query<{ n: number }>(
        'SELECT generate_series(1, $1::int) AS n',
        [4],
      );
      expect(multiParam.rows).toHaveLength(4);
      expect(multiParam.rowCount).toBe(4);
    } finally {
      await pglitePool.end();
    }

    // Important #4: Calling query() or connect() after end() on an unused pool throws instead of leaking a backend
    const unusedEndedPool = createDbPool('pglite://memory');
    await unusedEndedPool.end();
    await expect(unusedEndedPool.query('SELECT 1')).rejects.toThrow(/ended/i);
    await expect(unusedEndedPool.connect()).rejects.toThrow(/ended/i);

    // Important #3: Non-loopback unreachable postgres:// host fails fast via pg.Pool (does NOT silently fall back to PGlite)
    const remoteInvalidHostPool = createDbPool(
      'postgres://botworld:botworld@nonexistent-remote-db.invalid:5432/botworld_test',
    );
    try {
      await expect(remoteInvalidHostPool.query('SELECT 1')).rejects.toThrow();
    } finally {
      await remoteInvalidHostPool.end();
    }

    // Production NODE_ENV also disables loopback PGlite fallback
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    const prodLoopbackPool = createDbPool(
      'postgres://botworld:botworld@127.0.0.1:59999/botworld_test',
    );
    try {
      await expect(prodLoopbackPool.query('SELECT 1')).rejects.toThrow();
    } finally {
      if (prevNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = prevNodeEnv;
      }
      await prodLoopbackPool.end();
    }

    // FORCE_TCP_PG=1 also disables loopback PGlite fallback
    const prevForce = process.env.FORCE_TCP_PG;
    process.env.FORCE_TCP_PG = '1';
    const forcedTcpPool = createDbPool(
      'postgres://botworld:botworld@127.0.0.1:59999/botworld_test',
    );
    try {
      await expect(forcedTcpPool.query('SELECT 1')).rejects.toThrow();
    } finally {
      if (prevForce === undefined) {
        delete process.env.FORCE_TCP_PG;
      } else {
        process.env.FORCE_TCP_PG = prevForce;
      }
      await forcedTcpPool.end();
    }
  });
});

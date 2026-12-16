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

    const dlv = await withTenantContext(pool, { workspaceId: wsA }, (tx) =>
      DeliverablesRepo.insertDeliverable(tx, {
        code: 'DLV-101',
        title: '24h Client Fulfillment SOP v1',
        stage: 'BRIEFED',
      }),
    );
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

    // Adversarial attempt: wsB creates a treaty with wsC and tries to attach wsA's deliverable ID
    await withTenantContext(pool, { workspaceId: wsB }, async (tx) => {
      const rogueTreaty = await TreatiesRepo.createJointVentureTreaty(tx, {
        hostWorkspaceId: wsB,
        partnerWorkspaceId: wsC,
        embassyName: 'Rogue Treaty',
      });

      await expect(
        TreatiesRepo.shareDeliverableWithTreaty(tx, {
          treatyId: rogueTreaty.id,
          deliverableId: dlv.id,
        }),
      ).rejects.toThrow();

      // Even a raw SQL insert forging shared_by_workspace_id = wsB cannot expose wsA's deliverable
      await tx.query(
        `
          INSERT INTO treaty_shared_deliverables (treaty_id, deliverable_id, shared_by_workspace_id, shared_at_ms)
          VALUES ($1::uuid, $2::uuid, $3::uuid, $4)
        `,
        [rogueTreaty.id, dlv.id, wsB, Date.now()],
      );
    });

    // Despite raw treaty_shared_deliverables row by wsB, wsB and wsC STILL see 0 rows because shared_by_workspace_id != deliverables.workspace_id
    const stillBlockedForB = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      DeliverablesRepo.getDeliverableByCode(tx, dlv.code),
    );
    expect(stillBlockedForB).toBeNull();
    const stillBlockedForC = await withTenantContext(pool, { workspaceId: wsC }, (tx) =>
      DeliverablesRepo.getDeliverableByCode(tx, dlv.code),
    );
    expect(stillBlockedForC).toBeNull();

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

    // Unrelated workspace C still sees 0 rows
    const leakedToThirdParty = await withTenantContext(pool, { workspaceId: wsC }, (tx) =>
      DeliverablesRepo.getDeliverableByCode(tx, dlv.code),
    );
    expect(leakedToThirdParty).toBeNull();

    // Partner workspace B has read-only treaty visibility and cannot overwrite wsA's deliverable stage directly
    await expect(
      withTenantContext(pool, { workspaceId: wsB }, (tx) =>
        DeliverablesRepo.updateDeliverableStage(tx, {
          id: dlv.id,
          toStage: 'IN_PRODUCTION',
          stageEnteredAtMs: Date.now(),
        }),
      ),
    ).rejects.toThrow();

    // Revoking the treaty immediately closes cross-workspace visibility
    await withTenantContext(pool, { workspaceId: wsA }, (tx) =>
      TreatiesRepo.revokeTreaty(tx, treaty.id),
    );
    const hiddenAfterRevoke = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      DeliverablesRepo.getDeliverableByCode(tx, dlv.code),
    );
    expect(hiddenAfterRevoke).toBeNull();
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
    expect(rows2.rows.map((r) => r.id)).toEqual(['occ-beta']);
    expect(rowsPublic.rows).toEqual([]);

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

  it('supports_explicit_pglite_scheme_and_honors_FORCE_TCP_PG_override', async () => {
    const pglitePool = createDbPool('pglite://memory');
    try {
      await runMigrations(pglitePool);
      const res = await pglitePool.query<{ ok: number }>('SELECT 1 AS ok');
      expect(res.rows[0]?.ok).toBe(1);
    } finally {
      await pglitePool.end();
    }

    const prevForce = process.env.FORCE_TCP_PG;
    process.env.FORCE_TCP_PG = '1';
    const forcedTcpPool = createDbPool('postgres://botworld:botworld@127.0.0.1:59999/botworld_test');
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

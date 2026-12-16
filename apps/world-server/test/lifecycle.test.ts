import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DELIVERABLE_STAGES,
  DeliverableBottleneckAlertSchema,
  DeliverableCustodyEventSchema,
  DeliverableRecordSchema,
} from '@botworld/shared';
import {
  createDbPool,
  type DbClient,
  DeliverablesRepo,
  runMigrations,
  TreatiesRepo,
  withTenantContext,
} from '@botworld/db';
import {
  DeliverableLifecycleService,
  IllegalDeliverableTransitionError,
} from '../src/deliverables/lifecycle-service.js';

describe('8-Stage Deliverable Lifecycle Engine', () => {
  const pool = createDbPool(
    process.env.DATABASE_URL ?? 'postgres://botworld:botworld@127.0.0.1:5432/botworld_test',
  );
  const service = new DeliverableLifecycleService();
  const wsId = '33333333-3333-4333-8333-333333333333';
  const botId = '44444444-4444-4444-8444-444444444444';

  // Compile-time structural compatibility check: pg.PoolClient-like { query } object is accepted directly
  const _assertMinimalQueryClientAccepted = (pgLikeClient: {
    query: DbClient['query'];
  }): void => {
    void (() =>
      service.spawnDeliverable(pgLikeClient, {
        code: 'DLV-TYPECHECK',
        title: 'Type check',
        actorOccupantId: botId,
        nowMs: 1_000,
      }));
  };
  void _assertMinimalQueryClientAccepted;

  beforeAll(async () => runMigrations(pool));
  afterAll(async () => pool.end());

  it('rejects_skipped_qa_or_review_stage_and_computes_wait_vs_cycle_ms', async () => {
    await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      await service.spawnDeliverable(tx, {
        code: 'DLV-408',
        title: 'Onboarding SOP Variant B',
        actorOccupantId: botId,
        nowMs: 1_000,
      });

      const inProd = await service.advanceStage(tx, {
        deliverableCode: 'DLV-408',
        toStage: 'IN_PRODUCTION',
        actorOccupantId: botId,
        actorWorkspaceId: wsId,
        activeCycleMs: 400,
        utilityUnits: 2,
        nowMs: 2_000, // total elapsed 1000ms - 400ms active = 600ms queueWaitMs
      });
      expect(inProd.event.queueWaitMs).toBe(600);
      expect(inProd.event.activeCycleMs).toBe(400);

      // Attempting to skip ASSEMBLED, DETERMINISTIC_QA_GATE, POLICY_OR_HUMAN_REVIEW throws
      await expect(
        service.advanceStage(tx, {
          deliverableCode: 'DLV-408',
          toStage: 'IN_TRANSIT_OR_LIVE',
          actorOccupantId: botId,
          actorWorkspaceId: wsId,
          activeCycleMs: 100,
          utilityUnits: 1,
          nowMs: 3_000,
        }),
      ).rejects.toThrow(IllegalDeliverableTransitionError);

      await service.advanceStage(tx, {
        deliverableCode: 'DLV-408',
        toStage: 'ASSEMBLED',
        actorOccupantId: botId,
        actorWorkspaceId: wsId,
        activeCycleMs: 500,
        utilityUnits: 1,
        nowMs: 3_000,
      });
      await service.advanceStage(tx, {
        deliverableCode: 'DLV-408',
        toStage: 'DETERMINISTIC_QA_GATE',
        actorOccupantId: botId,
        actorWorkspaceId: wsId,
        activeCycleMs: 200,
        utilityUnits: 1,
        qaReceiptJson: { spamFlags: 0 },
        nowMs: 3_500,
      });
      await service.advanceStage(tx, {
        deliverableCode: 'DLV-408',
        toStage: 'POLICY_OR_HUMAN_REVIEW',
        actorOccupantId: botId,
        actorWorkspaceId: wsId,
        activeCycleMs: 50,
        utilityUnits: 0,
        nowMs: 4_000,
      });

      // Bottleneck check after sitting 15 minutes at POLICY_OR_HUMAN_REVIEW
      const alerts = await service.detectBottlenecks(tx, {
        nowMs: 4_000 + 15 * 60_000,
        waitThresholdMs: 10 * 60_000,
      });
      expect(alerts.some((a) => a.deliverableCode === 'DLV-408')).toBe(true);
      for (const alert of alerts) {
        expect(() => DeliverableBottleneckAlertSchema.parse(alert)).not.toThrow();
      }

      // Leaving POLICY_OR_HUMAN_REVIEW without approvalGrantId throws
      await expect(
        service.advanceStage(tx, {
          deliverableCode: 'DLV-408',
          toStage: 'IN_TRANSIT_OR_LIVE',
          actorOccupantId: botId,
          actorWorkspaceId: wsId,
          activeCycleMs: 50,
          utilityUnits: 1,
          nowMs: 5_000,
        }),
      ).rejects.toThrow(IllegalDeliverableTransitionError);

      // Whitespace-only approvalGrantId also throws
      await expect(
        service.advanceStage(tx, {
          deliverableCode: 'DLV-408',
          toStage: 'IN_TRANSIT_OR_LIVE',
          actorOccupantId: botId,
          actorWorkspaceId: wsId,
          activeCycleMs: 50,
          utilityUnits: 1,
          approvalGrantId: '   ',
          nowMs: 5_000,
        }),
      ).rejects.toThrow(IllegalDeliverableTransitionError);

      // With approvalGrantId succeeds
      const live = await service.advanceStage(tx, {
        deliverableCode: 'DLV-408',
        toStage: 'IN_TRANSIT_OR_LIVE',
        actorOccupantId: botId,
        actorWorkspaceId: wsId,
        activeCycleMs: 50,
        utilityUnits: 1,
        approvalGrantId: 'grant-human-99',
        nowMs: 5_000,
      });
      expect(live.deliverable.stage).toBe('IN_TRANSIT_OR_LIVE');
      expect(live.event.queueWaitMs).toBe(950);
      expect(live.event.approvalGrantId).toBe('grant-human-99');
    });
  });

  it('completes_all_8_stages_records_full_provenance_and_excludes_archived_from_bottlenecks', async () => {
    const wsFull = '35353535-3535-4535-8535-353535353535';
    const botFull = '45454545-4545-4545-8545-454545454545';

    await withTenantContext(pool, { workspaceId: wsFull }, async (tx) => {
      const spawned = await service.spawnDeliverable(tx, {
        code: 'DLV-500',
        title: 'Full 8-Stage Lifecycle Artifact',
        actorOccupantId: botFull,
        nowMs: 10_000,
      });
      expect(() => DeliverableRecordSchema.parse(spawned)).not.toThrow();
      expect(spawned.stage).toBe('BRIEFED');
      expect(spawned.stageEnteredAtMs).toBe(10_000);

      let cursorMs = 10_000;
      for (let i = 1; i < DELIVERABLE_STAGES.length; i += 1) {
        const nextStage = DELIVERABLE_STAGES[i]!;
        cursorMs += 1_000;
        const res = await service.advanceStage(tx, {
          deliverableCode: 'DLV-500',
          toStage: nextStage,
          actorOccupantId: botFull,
          actorWorkspaceId: wsFull,
          activeCycleMs: 350,
          utilityUnits: 1.25,
          ...(DELIVERABLE_STAGES[i - 1] === 'POLICY_OR_HUMAN_REVIEW'
            ? { approvalGrantId: '  grant-ops-500  ' }
            : {}),
          ...(nextStage === 'DETERMINISTIC_QA_GATE'
            ? { qaReceiptJson: { schemaValid: true, checksPassed: 12 } }
            : {}),
          nowMs: cursorMs,
        });
        expect(() => DeliverableRecordSchema.parse(res.deliverable)).not.toThrow();
        expect(() => DeliverableCustodyEventSchema.parse(res.event)).not.toThrow();
        expect(res.deliverable.stage).toBe(nextStage);
        expect(res.event.fromStage).toBe(DELIVERABLE_STAGES[i - 1]);
        expect(res.event.toStage).toBe(nextStage);
        expect(res.event.queueWaitMs).toBe(650);
      }

      // Terminal stage ITERATED_OR_ARCHIVED cannot advance or loop
      await expect(
        service.advanceStage(tx, {
          deliverableCode: 'DLV-500',
          toStage: 'ITERATED_OR_ARCHIVED',
          actorOccupantId: botFull,
          actorWorkspaceId: wsFull,
          activeCycleMs: 10,
          utilityUnits: 0,
          nowMs: cursorMs + 1_000,
        }),
      ).rejects.toThrow(IllegalDeliverableTransitionError);

      await expect(
        service.advanceStage(tx, {
          deliverableCode: 'DLV-500',
          toStage: 'BRIEFED',
          actorOccupantId: botFull,
          actorWorkspaceId: wsFull,
          activeCycleMs: 10,
          utilityUnits: 0,
          nowMs: cursorMs + 1_000,
        }),
      ).rejects.toThrow(IllegalDeliverableTransitionError);

      // Terminal ITERATED_OR_ARCHIVED deliverables do NOT trigger bottleneck alerts
      const postArchiveAlerts = await service.detectBottlenecks(tx, {
        nowMs: cursorMs + 60 * 60_000,
        waitThresholdMs: 60_000,
      });
      expect(postArchiveAlerts).toEqual([]);

      // Full provenance ledger contains genesis BRIEFED event + 7 stage transitions = 8 events
      const events = await DeliverablesRepo.listCustodyEvents(tx, spawned.id);
      expect(events).toHaveLength(8);
      expect(events[0]?.fromStage).toBeNull();
      expect(events[0]?.toStage).toBe('BRIEFED');
      expect(events.map((e) => e.toStage)).toEqual([...DELIVERABLE_STAGES]);
      const liveEvent = events.find((e) => e.toStage === 'IN_TRANSIT_OR_LIVE');
      expect(liveEvent?.approvalGrantId).toBe('grant-ops-500');
    });
  });

  it('rejects_backward_duplicate_negative_or_impossible_timing_and_invalid_inputs', async () => {
    const wsGuard = '56565656-5656-4656-8656-565656565656';
    const botGuard = '67676767-6767-4767-8767-676767676767';

    await withTenantContext(pool, { workspaceId: wsGuard }, async (tx) => {
      // Invalid spawn code / title / timestamp
      await expect(
        service.spawnDeliverable(tx, {
          code: 'INVALID-CODE',
          title: 'Bad prefix',
          actorOccupantId: botGuard,
          nowMs: 1_000,
        }),
      ).rejects.toThrow(IllegalDeliverableTransitionError);

      await expect(
        service.spawnDeliverable(tx, {
          code: 'DLV-EMPTY-TITLE',
          title: '   ',
          actorOccupantId: botGuard,
          nowMs: 1_000,
        }),
      ).rejects.toThrow(IllegalDeliverableTransitionError);

      await service.spawnDeliverable(tx, {
        code: 'DLV-GUARD-1',
        title: 'Guardrail Deliverable',
        actorOccupantId: botGuard,
        nowMs: 5_000,
      });

      // Unknown deliverable throws IllegalDeliverableTransitionError
      await expect(
        service.advanceStage(tx, {
          deliverableCode: 'DLV-NONEXISTENT',
          toStage: 'IN_PRODUCTION',
          actorOccupantId: botGuard,
          actorWorkspaceId: wsGuard,
          activeCycleMs: 100,
          utilityUnits: 1,
          nowMs: 6_000,
        }),
      ).rejects.toThrow(IllegalDeliverableTransitionError);

      // Duplicate transition (BRIEFED -> BRIEFED) throws
      await expect(
        service.advanceStage(tx, {
          deliverableCode: 'DLV-GUARD-1',
          toStage: 'BRIEFED',
          actorOccupantId: botGuard,
          actorWorkspaceId: wsGuard,
          activeCycleMs: 100,
          utilityUnits: 1,
          nowMs: 6_000,
        }),
      ).rejects.toThrow(IllegalDeliverableTransitionError);

      // Time moving backwards (nowMs < stageEnteredAtMs) throws
      await expect(
        service.advanceStage(tx, {
          deliverableCode: 'DLV-GUARD-1',
          toStage: 'IN_PRODUCTION',
          actorOccupantId: botGuard,
          actorWorkspaceId: wsGuard,
          activeCycleMs: 0,
          utilityUnits: 1,
          nowMs: 4_999,
        }),
      ).rejects.toThrow(IllegalDeliverableTransitionError);

      // Negative activeCycleMs throws
      await expect(
        service.advanceStage(tx, {
          deliverableCode: 'DLV-GUARD-1',
          toStage: 'IN_PRODUCTION',
          actorOccupantId: botGuard,
          actorWorkspaceId: wsGuard,
          activeCycleMs: -1,
          utilityUnits: 1,
          nowMs: 6_000,
        }),
      ).rejects.toThrow(IllegalDeliverableTransitionError);

      // Impossible activeCycleMs > (nowMs - stageEnteredAtMs) throws
      await expect(
        service.advanceStage(tx, {
          deliverableCode: 'DLV-GUARD-1',
          toStage: 'IN_PRODUCTION',
          actorOccupantId: botGuard,
          actorWorkspaceId: wsGuard,
          activeCycleMs: 1_001, // elapsed is 6000 - 5000 = 1000
          utilityUnits: 1,
          nowMs: 6_000,
        }),
      ).rejects.toThrow(IllegalDeliverableTransitionError);

      // Exact boundary activeCycleMs === elapsed succeeds with queueWaitMs === 0
      const exact = await service.advanceStage(tx, {
        deliverableCode: 'DLV-GUARD-1',
        toStage: 'IN_PRODUCTION',
        actorOccupantId: botGuard,
        actorWorkspaceId: wsGuard,
        activeCycleMs: 1_000,
        utilityUnits: 1,
        nowMs: 6_000,
      });
      expect(exact.event.queueWaitMs).toBe(0);

      // Backward transition (IN_PRODUCTION -> BRIEFED) throws
      await expect(
        service.advanceStage(tx, {
          deliverableCode: 'DLV-GUARD-1',
          toStage: 'BRIEFED',
          actorOccupantId: botGuard,
          actorWorkspaceId: wsGuard,
          activeCycleMs: 100,
          utilityUnits: 1,
          nowMs: 7_000,
        }),
      ).rejects.toThrow(IllegalDeliverableTransitionError);

      // Non-integer millisecond values throw IllegalDeliverableTransitionError instead of raw SQL cast errors
      await expect(
        service.advanceStage(tx, {
          deliverableCode: 'DLV-GUARD-1',
          toStage: 'ASSEMBLED',
          actorOccupantId: botGuard,
          actorWorkspaceId: wsGuard,
          activeCycleMs: 12.5,
          utilityUnits: 1,
          nowMs: 7_000,
        }),
      ).rejects.toThrow(IllegalDeliverableTransitionError);

      // Exact bottleneck waitThresholdMs boundary is NOT alerted; waitThresholdMs + 1 IS alerted
      const atBoundary = await service.detectBottlenecks(tx, {
        nowMs: 6_000 + 10_000,
        waitThresholdMs: 10_000,
      });
      expect(atBoundary).toEqual([]);

      const overBoundary = await service.detectBottlenecks(tx, {
        nowMs: 6_000 + 10_001,
        waitThresholdMs: 10_000,
      });
      expect(overBoundary).toEqual([
        {
          deliverableCode: 'DLV-GUARD-1',
          stage: 'IN_PRODUCTION',
          queueWaitMs: 10_001,
        },
      ]);
    });
  });

  it('supports_multi_company_jv_custody_transitions_and_blocks_unauthorized_or_revoked_partners', async () => {
    const wsHost = '71717171-7171-4171-8171-717171717171';
    const wsPartner = '82828282-8282-4282-8282-828282828282';
    const wsOutsider = '93939393-9393-4393-8393-939393939393';
    const hostBot = 'bot-host-alpha';
    const partnerBot = 'bot-partner-beta';

    // 1. Host workspace spawns shared candidate DLV-JV-800 and unshared DLV-PRIVATE-801
    const dlvJv = await withTenantContext(pool, { workspaceId: wsHost }, async (tx) => {
      await service.spawnDeliverable(tx, {
        code: 'DLV-PRIVATE-801',
        title: 'Host Internal Margin Formula',
        actorOccupantId: hostBot,
        nowMs: 1_000,
      });
      return service.spawnDeliverable(tx, {
        code: 'DLV-JV-800',
        title: 'Co-Branded Partner Launch Kit',
        actorOccupantId: hostBot,
        nowMs: 1_000,
      });
    });

    // 2. Before treaty: attributing custody to wsPartner (from host OR partner context) throws IllegalDeliverableTransitionError
    await expect(
      withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
        service.advanceStage(tx, {
          deliverableCode: 'DLV-JV-800',
          toStage: 'IN_PRODUCTION',
          actorOccupantId: partnerBot,
          actorWorkspaceId: wsPartner,
          activeCycleMs: 200,
          utilityUnits: 1,
          nowMs: 2_000,
        }),
      ),
    ).rejects.toThrow(IllegalDeliverableTransitionError);

    await expect(
      withTenantContext(pool, { workspaceId: wsPartner }, (tx) =>
        service.advanceStage(tx, {
          deliverableCode: 'DLV-JV-800',
          toStage: 'IN_PRODUCTION',
          actorOccupantId: partnerBot,
          actorWorkspaceId: wsPartner,
          activeCycleMs: 200,
          utilityUnits: 1,
          nowMs: 2_000,
        }),
      ),
    ).rejects.toThrow(IllegalDeliverableTransitionError);

    // 3. PROPOSED treaty (not yet accepted/shared) still blocks partner custody
    const treaty = await withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
      TreatiesRepo.createJointVentureTreaty(tx, {
        hostWorkspaceId: wsHost,
        partnerWorkspaceId: wsPartner,
        embassyName: 'Alpha x Beta Joint Venture Embassy',
        status: 'PROPOSED',
      }),
    );

    await expect(
      withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
        service.advanceStage(tx, {
          deliverableCode: 'DLV-JV-800',
          toStage: 'IN_PRODUCTION',
          actorOccupantId: partnerBot,
          actorWorkspaceId: wsPartner,
          activeCycleMs: 200,
          utilityUnits: 1,
          nowMs: 2_000,
        }),
      ),
    ).rejects.toThrow(IllegalDeliverableTransitionError);

    // 4. Partner accepts treaty -> ACTIVE, and host explicitly shares DLV-JV-800
    await withTenantContext(pool, { workspaceId: wsPartner }, (tx) =>
      TreatiesRepo.acceptJointVentureTreaty(tx, treaty.id),
    );
    await withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
      TreatiesRepo.shareDeliverableWithTreaty(tx, {
        treatyId: treaty.id,
        deliverableId: dlvJv.id,
      }),
    );

    // Unshared DLV-PRIVATE-801 in wsHost STILL rejects wsPartner custody!
    await expect(
      withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
        service.advanceStage(tx, {
          deliverableCode: 'DLV-PRIVATE-801',
          toStage: 'IN_PRODUCTION',
          actorOccupantId: partnerBot,
          actorWorkspaceId: wsPartner,
          activeCycleMs: 200,
          utilityUnits: 1,
          nowMs: 2_000,
        }),
      ),
    ).rejects.toThrow(IllegalDeliverableTransitionError);

    // Outsider wsOutsider STILL cannot record custody on DLV-JV-800!
    await expect(
      withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
        service.advanceStage(tx, {
          deliverableCode: 'DLV-JV-800',
          toStage: 'IN_PRODUCTION',
          actorOccupantId: 'outsider-bot',
          actorWorkspaceId: wsOutsider,
          activeCycleMs: 200,
          utilityUnits: 1,
          nowMs: 2_000,
        }),
      ),
    ).rejects.toThrow(IllegalDeliverableTransitionError);

    // Partner wsPartner cannot spoof actorWorkspaceId = wsHost from wsPartner's tenant context
    await expect(
      withTenantContext(pool, { workspaceId: wsPartner }, (tx) =>
        service.advanceStage(tx, {
          deliverableCode: 'DLV-JV-800',
          toStage: 'IN_PRODUCTION',
          actorOccupantId: partnerBot,
          actorWorkspaceId: wsHost,
          activeCycleMs: 200,
          utilityUnits: 1,
          nowMs: 2_000,
        }),
      ),
    ).rejects.toThrow(IllegalDeliverableTransitionError);

    // 5a. Active JV transition from partner's tenant context records actorWorkspaceId = wsPartner while preserving wsHost deliverable ownership
    const stepByPartnerCtx = await withTenantContext(pool, { workspaceId: wsPartner }, (tx) =>
      service.advanceStage(tx, {
        deliverableCode: 'DLV-JV-800',
        toStage: 'IN_PRODUCTION',
        actorOccupantId: partnerBot,
        actorWorkspaceId: wsPartner,
        activeCycleMs: 300,
        utilityUnits: 2,
        nowMs: 2_000,
      }),
    );
    expect(stepByPartnerCtx.deliverable.workspaceId).toBe(wsHost);
    expect(stepByPartnerCtx.deliverable.stage).toBe('IN_PRODUCTION');
    expect(stepByPartnerCtx.event.workspaceId).toBe(wsPartner);
    expect(stepByPartnerCtx.event.occupantId).toBe(partnerBot);
    expect(stepByPartnerCtx.event.queueWaitMs).toBe(700);

    // 5b. Active JV transition from host's embassy tenant context attributing work to visiting wsPartner bot also succeeds
    const stepByEmbassyCtx = await withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
      service.advanceStage(tx, {
        deliverableCode: 'DLV-JV-800',
        toStage: 'ASSEMBLED',
        actorOccupantId: partnerBot,
        actorWorkspaceId: wsPartner,
        activeCycleMs: 400,
        utilityUnits: 1.5,
        nowMs: 3_000,
      }),
    );
    expect(stepByEmbassyCtx.deliverable.stage).toBe('ASSEMBLED');
    expect(stepByEmbassyCtx.event.workspaceId).toBe(wsPartner);
    expect(stepByEmbassyCtx.event.queueWaitMs).toBe(600);

    // 6. Revoking treaty immediately blocks further partner custody transitions from both contexts
    await withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
      TreatiesRepo.revokeTreaty(tx, treaty.id),
    );

    await expect(
      withTenantContext(pool, { workspaceId: wsPartner }, (tx) =>
        service.advanceStage(tx, {
          deliverableCode: 'DLV-JV-800',
          toStage: 'DETERMINISTIC_QA_GATE',
          actorOccupantId: partnerBot,
          actorWorkspaceId: wsPartner,
          activeCycleMs: 100,
          utilityUnits: 1,
          nowMs: 4_000,
        }),
      ),
    ).rejects.toThrow(IllegalDeliverableTransitionError);

    await expect(
      withTenantContext(pool, { workspaceId: wsHost }, (tx) =>
        service.advanceStage(tx, {
          deliverableCode: 'DLV-JV-800',
          toStage: 'DETERMINISTIC_QA_GATE',
          actorOccupantId: partnerBot,
          actorWorkspaceId: wsPartner,
          activeCycleMs: 100,
          utilityUnits: 1,
          nowMs: 4_000,
        }),
      ),
    ).rejects.toThrow(IllegalDeliverableTransitionError);

    // Host continues advancing its own deliverable and retains full multi-company provenance chain
    await withTenantContext(pool, { workspaceId: wsHost }, async (tx) => {
      const qaStep = await service.advanceStage(tx, {
        deliverableCode: 'DLV-JV-800',
        toStage: 'DETERMINISTIC_QA_GATE',
        actorOccupantId: hostBot,
        actorWorkspaceId: wsHost,
        activeCycleMs: 250,
        utilityUnits: 1,
        qaReceiptJson: { jvHandoffVerified: true },
        nowMs: 4_000,
      });
      expect(qaStep.event.workspaceId).toBe(wsHost);

      const history = await DeliverablesRepo.listCustodyEvents(tx, dlvJv.id);
      expect(history.map((e) => ({ toStage: e.toStage, workspaceId: e.workspaceId }))).toEqual([
        { toStage: 'BRIEFED', workspaceId: wsHost },
        { toStage: 'IN_PRODUCTION', workspaceId: wsPartner },
        { toStage: 'ASSEMBLED', workspaceId: wsPartner },
        { toStage: 'DETERMINISTIC_QA_GATE', workspaceId: wsHost },
      ]);
    });
  });
});

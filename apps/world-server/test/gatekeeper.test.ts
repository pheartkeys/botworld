import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { createDbPool, GatekeeperRepo, runMigrations, withTenantContext } from '@botworld/db';
import { UtilityGridService } from '../src/civic/utility-grid.js';
import {
  ApprovalRequired403Error,
  GatekeeperService,
  type GatekeeperRedisMirror,
} from '../src/gatekeeper/gatekeeper-service.js';
import {
  issueAgentSessionToken,
  issueHumanSessionToken,
  registerApprovalRoutes,
} from '../src/routes/approvals.js';

describe('GatekeeperService Tiered 403 & Rolling-24h Capped Autopilot', () => {
  const pool = createDbPool('pglite://memory');
  const utilityGrid = new UtilityGridService();
  const signingSecret = 'gatekeeper-test-signing-secret-32bytes';
  const redisMirror: GatekeeperRedisMirror = {
    zremrangebyscore: vi.fn().mockResolvedValue(0),
    zadd: vi.fn().mockResolvedValue(1),
  };
  const gatekeeper = new GatekeeperService(utilityGrid, {
    approvalSigningSecret: signingSecret,
    redis: redisMirror,
    dbPool: pool,
  });
  const wsId = '55555555-5555-4555-8555-555555555555';
  const otherWsId = '55555555-5555-4555-8555-999999999999';
  const botId = '66666666-6666-4666-8666-666666666666';
  const humanId = '77777777-7777-4777-8777-777777777777';

  beforeAll(async () => runMigrations(pool), 30_000);
  afterAll(async () => pool.end());

  it('defaults_to_403_with_amber_collar_and_ApprovalGateCard_until_human_approves', async () => {
    let caughtError: ApprovalRequired403Error | undefined;
    await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      try {
        await gatekeeper.authorizeOrThrow(tx, {
          workspaceId: wsId,
          actorOccupantId: botId,
          actionKey: 'Blueprint.PublishPublic',
          deliverableCode: 'DLV-501',
          summary: 'Publish 24h SOP Showroom on Blueprint Boulevard',
          nowMs: 10_000,
        });
      } catch (err) {
        caughtError = err as ApprovalRequired403Error;
      }
    });

    expect(caughtError).toBeInstanceOf(ApprovalRequired403Error);
    expect(caughtError?.statusCode).toBe(403);
    expect(caughtError?.code).toBe('TIER_1_APPROVAL_REQUIRED');
    expect(caughtError?.collarIndicator).toBe('AMBER_QUESTION_403');
    expect(JSON.stringify(caughtError?.a2uiEnvelopes)).toContain('ApprovalGateCard');
    expect(utilityGrid.getGridSnapshot(wsId, 'SAFETY_SCRUB_PLANT').usedUnits).toBeGreaterThanOrEqual(1);

    // Agent token attempting to approve its own request is rejected with 403
    await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      await expect(
        gatekeeper.decideHumanApproval(tx, {
          approvalRequestId: caughtError!.approvalRequestId,
          humanOccupantId: botId,
          sessionKind: 'AGENT_TOKEN',
          decision: 'APPROVE',
          nowMs: 11_000,
        }),
      ).rejects.toThrow(/HUMAN_SESSION_REQUIRED/);

      const approved = await gatekeeper.decideHumanApproval(tx, {
        approvalRequestId: caughtError!.approvalRequestId,
        humanOccupantId: humanId,
        sessionKind: 'HUMAN_USER',
        decision: 'APPROVE',
        nowMs: 12_000,
      });
      expect(approved.status).toBe('APPROVED');
      expect(approved.approvalGrantId).toBeDefined();

      // Single grant cannot be replayed on a different actionKey
      let wrongActionErr: ApprovalRequired403Error | undefined;
      try {
        await gatekeeper.authorizeOrThrow(tx, {
          workspaceId: wsId,
          actorOccupantId: botId,
          actionKey: 'Blueprint.DifferentAction',
          deliverableCode: 'DLV-501',
          summary: 'Attempt grant replay across different actionKey',
          approvalGrantId: approved.approvalGrantId,
          nowMs: 12_200,
        });
      } catch (err) {
        wrongActionErr = err as ApprovalRequired403Error;
      }
      expect(wrongActionErr).toBeInstanceOf(ApprovalRequired403Error);

      // Grant scoped to DLV-501 cannot be consumed when deliverableCode is omitted (undefined)
      let omittedDeliverableErr: ApprovalRequired403Error | undefined;
      try {
        await gatekeeper.authorizeOrThrow(tx, {
          workspaceId: wsId,
          actorOccupantId: botId,
          actionKey: 'Blueprint.PublishPublic',
          summary: 'Attempt to bypass deliverableCode binding by omitting deliverableCode',
          approvalGrantId: approved.approvalGrantId,
          nowMs: 12_300,
        });
      } catch (err) {
        omittedDeliverableErr = err as ApprovalRequired403Error;
      }
      expect(omittedDeliverableErr).toBeInstanceOf(ApprovalRequired403Error);

      // Legitimate DLV-501 request still consumes the unburned grant cleanly
      const unlocked = await gatekeeper.authorizeOrThrow(tx, {
        workspaceId: wsId,
        actorOccupantId: botId,
        actionKey: 'Blueprint.PublishPublic',
        deliverableCode: 'DLV-501',
        summary: 'Publish 24h SOP Showroom on Blueprint Boulevard',
        approvalGrantId: approved.approvalGrantId,
        nowMs: 12_500,
      });
      expect(unlocked.mode).toBe('HUMAN_GRANT');

      // Replaying an already-consumed grant fails closed with a fresh 403 request
      let replayErr: ApprovalRequired403Error | undefined;
      try {
        await gatekeeper.authorizeOrThrow(tx, {
          workspaceId: wsId,
          actorOccupantId: botId,
          actionKey: 'Blueprint.PublishPublic',
          deliverableCode: 'DLV-501',
          summary: 'Replay consumed grant',
          approvalGrantId: approved.approvalGrantId,
          nowMs: 12_800,
        });
      } catch (err) {
        replayErr = err as ApprovalRequired403Error;
      }
      expect(replayErr).toBeInstanceOf(ApprovalRequired403Error);
    });
  });

  it('atomically_downgrades_concurrent_TIER_2_burst_exceeding_24h_cap_to_403', async () => {
    await withTenantContext(pool, { workspaceId: wsId }, (tx) =>
      GatekeeperRepo.upsertPolicy(tx, {
        workspaceId: wsId,
        actionKey: 'Outbound.SendBatch',
        tier: 'TIER_2_CAPPED_AUTOPILOT',
        maxActions24h: 2,
        maxSpendCredits24h: 100,
      }),
    );

    const attempts = await Promise.allSettled(
      [1, 2, 3].map((i) =>
        withTenantContext(pool, { workspaceId: wsId }, (tx) =>
          gatekeeper.authorizeOrThrow(tx, {
            workspaceId: wsId,
            actorOccupantId: botId,
            actionKey: 'Outbound.SendBatch',
            spendCredits: 40,
            summary: `Send batch #${i}`,
            nowMs: 50_000 + i,
          }),
        ),
      ),
    );

    const fulfilled = attempts.filter((r) => r.status === 'fulfilled');
    const rejected = attempts.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(2);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(ApprovalRequired403Error);
    expect(redisMirror.zadd).toHaveBeenCalledTimes(2);

    // Deterministic validator failure under TIER_2 also downgrades to 403 ApprovalRequired403Error
    await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      await GatekeeperRepo.upsertPolicy(tx, {
        workspaceId: wsId,
        actionKey: 'Outbound.SendValidated',
        tier: 'TIER_2_CAPPED_AUTOPILOT',
        maxActions24h: 10,
        maxSpendCredits24h: 500,
      });
      await expect(
        gatekeeper.authorizeOrThrow(tx, {
          workspaceId: wsId,
          actorOccupantId: botId,
          actionKey: 'Outbound.SendValidated',
          spendCredits: 5,
          summary: 'Send outbound to DNC domain',
          deterministicValidator: () => ({ ok: false, reason: 'DNC_LIST_MATCH' }),
          nowMs: 60_000,
        }),
      ).rejects.toThrow(ApprovalRequired403Error);
    });
  });

  it('delegates_POST_api_approvals_decide_to_GatekeeperService_and_isolates_tenants', async () => {
    const app = Fastify();
    await registerApprovalRoutes(app, {
      authConfig: {
        mode: 'live',
        approvalSigningSecret: signingSecret,
        nowMs: () => 75_000,
      },
      dbPool: pool,
      gatekeeper,
    });

    // Single-argument authorizeOrThrow(input) commits approval_requests row even when throwing 403
    let pendingId = '';
    try {
      await gatekeeper.authorizeOrThrow({
        workspaceId: wsId,
        actorOccupantId: botId,
        actionKey: 'Blueprint.PublishRouteTest',
        deliverableCode: 'DLV-502',
        summary: 'Route-delegated approval test',
        nowMs: 70_000,
      });
    } catch (err) {
      pendingId = (err as ApprovalRequired403Error).approvalRequestId;
    }
    expect(pendingId).toBeTruthy();

    const botToken = issueAgentSessionToken(
      { occupantId: botId, workspaceId: wsId },
      signingSecret,
    );
    const blockedRes = await app.inject({
      method: 'POST',
      url: `/api/approvals/${pendingId}/decide`,
      headers: { authorization: `Bearer ${botToken}` },
      payload: { decision: 'APPROVE' },
    });
    expect(blockedRes.statusCode).toBe(403);
    expect(blockedRes.json().code).toBe('HUMAN_SESSION_REQUIRED');

    // Cross-tenant human receives 404 due to FORCE RLS isolation
    const foreignHumanToken = issueHumanSessionToken(
      { occupantId: 'human-foreign', workspaceId: otherWsId },
      signingSecret,
    );
    const crossTenantRes = await app.inject({
      method: 'POST',
      url: `/api/approvals/${pendingId}/decide`,
      headers: { authorization: `Bearer ${foreignHumanToken}` },
      payload: { decision: 'APPROVE' },
    });
    expect(crossTenantRes.statusCode).toBe(404);

    const humanToken = issueHumanSessionToken(
      { occupantId: humanId, workspaceId: wsId },
      signingSecret,
    );
    const listPending = await app.inject({
      method: 'GET',
      url: '/api/approvals?status=PENDING',
      headers: { authorization: `Bearer ${humanToken}` },
    });
    expect(listPending.statusCode).toBe(200);
    expect(
      listPending.json().approvals.some((r: { id: string }) => r.id === pendingId),
    ).toBe(true);

    const okRes = await app.inject({
      method: 'POST',
      url: `/api/approvals/${pendingId}/decide`,
      headers: { authorization: `Bearer ${humanToken}` },
      payload: { decision: 'APPROVE' },
    });
    expect(okRes.statusCode).toBe(200);
    const grantId = okRes.json().approvalGrantId as string;
    expect(grantId).toBeTruthy();

    // Re-deciding an already decided request returns 409
    const dupDecision = await app.inject({
      method: 'POST',
      url: `/api/approvals/${pendingId}/decide`,
      headers: { authorization: `Bearer ${humanToken}` },
      payload: { decision: 'REJECT' },
    });
    expect(dupDecision.statusCode).toBe(409);

    const unlocked = await gatekeeper.authorizeOrThrow({
      workspaceId: wsId,
      actorOccupantId: botId,
      actionKey: 'Blueprint.PublishRouteTest',
      deliverableCode: 'DLV-502',
      summary: 'Route-delegated approval test',
      approvalGrantId: grantId,
      nowMs: 76_000,
    });
    expect(unlocked.mode).toBe('HUMAN_GRANT');

    await app.close();
  });
});

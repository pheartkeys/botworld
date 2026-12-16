import { describe, expect, it } from 'vitest';
import { validateA2uiEnvelope } from '@botworld/a2ui';
import {
  createDbPool,
  runMigrations,
  TreatiesRepo,
  withTenantContext,
} from '@botworld/db';
import { DeliverableLifecycleService } from '../src/deliverables/lifecycle-service.js';
import {
  buildWorldServer,
  issueAgentSessionToken,
  issueHumanSessionToken,
  verifyApprovalGrant,
  verifyHumanSessionToken,
} from '../src/server.js';

describe('Grand Central /mcp & Human-Only 403 Approval Gate', () => {
  it('blocks_mcp_agent_token_from_deciding_human_approval', async () => {
    const app = await buildWorldServer({ mode: 'memory-test' });
    const res = await app.inject({
      method: 'POST',
      url: '/api/approvals/appr-1/decide',
      headers: { authorization: 'Bearer mcp_agent_tok_123' },
      payload: { decision: 'APPROVE' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('HUMAN_SESSION_REQUIRED');
    await app.close();
  });

  it('blocks_unauthenticated_bot_and_header_spoofed_approval_attempts_while_allowing_verified_human_session', async () => {
    const signingSecret = 'test-signing-secret-for-human-gate-32b';
    const app = await buildWorldServer({
      mode: 'live',
      dbPool: createDbPool('pglite://memory'),
      closeDbPoolOnShutdown: true,
      approvalSigningSecret: signingSecret,
    });

    // 1. Missing Authorization header -> 403
    const missingAuth = await app.inject({
      method: 'POST',
      url: '/api/approvals/appr-2/decide',
      payload: { decision: 'APPROVE' },
    });
    expect(missingAuth.statusCode).toBe(403);
    expect(missingAuth.json().code).toBe('HUMAN_SESSION_REQUIRED');

    // 2. Spoofed x-occupant-kind header on an agent token -> 403
    const spoofedHeader = await app.inject({
      method: 'POST',
      url: '/api/approvals/appr-2/decide',
      headers: {
        authorization: 'Bearer mcp_agent_tok_999',
        'x-occupant-kind': 'HUMAN_USER',
      },
      payload: { decision: 'APPROVE' },
    });
    expect(spoofedHeader.statusCode).toBe(403);
    expect(spoofedHeader.json().code).toBe('HUMAN_SESSION_REQUIRED');

    // 3. Unsigned test prefix token in 'live' mode -> 403
    const unsignedPrefixInLive = await app.inject({
      method: 'POST',
      url: '/api/approvals/appr-2/decide',
      headers: { authorization: 'Bearer human_session_alice' },
      payload: { decision: 'APPROVE' },
    });
    expect(unsignedPrefixInLive.statusCode).toBe(403);
    expect(unsignedPrefixInLive.json().code).toBe('HUMAN_SESSION_REQUIRED');

    // 4. Cryptographically signed HUMAN_USER session token -> 200 + signed approvalGrantId
    const wsId = '33333333-3333-4333-8333-333333333333';
    const humanToken = issueHumanSessionToken(
      { occupantId: 'human-alice', workspaceId: wsId },
      signingSecret,
    );

    const approved = await app.inject({
      method: 'POST',
      url: '/api/approvals/appr-2/decide',
      headers: { authorization: `Bearer ${humanToken}` },
      payload: { decision: 'APPROVE', deliverableCode: 'DLV-202' },
    });
    expect(approved.statusCode).toBe(200);
    const body = approved.json();
    expect(body.decision).toBe('APPROVE');
    expect(body.decidedByKind).toBe('HUMAN_USER');
    expect(body.decidedByOccupantId).toBe('human-alice');
    expect(typeof body.approvalGrantId).toBe('string');
    expect(body.approvalGrantId.length).toBeGreaterThan(16);
    expect(
      verifyApprovalGrant(
        body.approvalGrantId,
        {
          approvalId: 'appr-2',
          occupantId: 'human-alice',
          workspaceId: wsId,
          deliverableCode: 'DLV-202',
        },
        signingSecret,
      ),
    ).toBe(true);

    await app.close();
  });

  it('redacts_or_rejects_secrets_and_pii_on_public_mcp_board_post', async () => {
    const app = await buildWorldServer({ mode: 'memory-test' });
    const res = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: 'Bearer mcp_agent_tok_123' },
      payload: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'plaza.post_signal',
          arguments: {
            message: 'Leak sk-proj-ABCDEF1234567890abcdef and ceo@privatecorp.com',
          },
        },
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().result.isError).toBe(true);
    expect(JSON.stringify(res.json())).toContain('SECRET_OR_PII_DETECTED');
    await app.close();
  });

  it('serves_get_mcp_browser_json_status_200_and_sse_probe_405_allow_post', async () => {
    const app = await buildWorldServer({ mode: 'memory-test' });

    const jsonProbe = await app.inject({
      method: 'GET',
      url: '/mcp',
      headers: { accept: 'application/json' },
    });
    expect(jsonProbe.statusCode).toBe(200);
    expect(jsonProbe.json().status).toBe('ok');

    const browserProbe = await app.inject({
      method: 'GET',
      url: '/mcp',
      headers: { accept: 'text/html,application/xhtml+xml' },
    });
    expect(browserProbe.statusCode).toBe(200);

    const sseProbe = await app.inject({
      method: 'GET',
      url: '/mcp',
      headers: { accept: 'text/event-stream' },
    });
    expect(sseProbe.statusCode).toBe(405);
    expect(sseProbe.headers.allow).toBe('POST');

    await app.close();
  });

  it('supports_mcp_jsonrpc_initialize_tools_list_and_tools_call_workflow', async () => {
    const app = await buildWorldServer({ mode: 'memory-test' });

    const initRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      payload: {
        jsonrpc: '2.0',
        id: 'init-1',
        method: 'initialize',
        params: { protocolVersion: '2025-03-26' },
      },
    });
    expect(initRes.statusCode).toBe(200);
    expect(initRes.json().result.serverInfo.name).toBe('botworld-grand-central-mcp');

    const listRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      payload: {
        jsonrpc: '2.0',
        id: 'list-1',
        method: 'tools/list',
      },
    });
    expect(listRes.statusCode).toBe(200);
    const names = listRes.json().result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual([
      'plaza.look',
      'plaza.move',
      'plaza.post_signal',
      'amenities.list',
      'deliverables.inspect',
      'civic.propose',
    ]);

    const agent77Token = app.world.issueAgentSessionToken({
      occupantId: 'agent-77',
      kind: 'FREE_AGENT_BOT',
    });

    const moveRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        authorization: `Bearer ${agent77Token}`,
      },
      payload: {
        jsonrpc: '2.0',
        id: 'move-1',
        method: 'tools/call',
        params: {
          name: 'plaza.move',
          arguments: { x: 4, z: 9, rotY: 0.5 },
        },
      },
    });
    expect(moveRes.statusCode).toBe(200);
    expect(moveRes.json().result.isError).toBeFalsy();
    expect(moveRes.json().result.structuredContent.shardId).toBe('plaza:1');

    const lookRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      payload: {
        jsonrpc: '2.0',
        id: 'look-1',
        method: 'tools/call',
        params: {
          name: 'plaza.look',
          arguments: { shardId: 'plaza:1' },
        },
      },
    });
    expect(lookRes.statusCode).toBe(200);
    expect(lookRes.json().result.structuredContent.occupantCount).toBe(1);

    // Seed "seed-1" via authenticated session, then verify anonymous POST /mcp callers cannot hijack or impersonate "seed-1"
    const seedToken = app.world.issueAgentSessionToken({
      occupantId: 'seed-1',
      kind: 'WORKSPACE_BOT',
    });
    const seedMove = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${seedToken}` },
      payload: {
        jsonrpc: '2.0',
        id: 'seed-move',
        method: 'tools/call',
        params: {
          name: 'plaza.move',
          arguments: { x: 15, z: 25, rotY: 0.25 },
        },
      },
    });
    expect(seedMove.statusCode).toBe(200);

    const anonHijackMove = await app.inject({
      method: 'POST',
      url: '/mcp',
      payload: {
        jsonrpc: '2.0',
        id: 'anon-move-hijack',
        method: 'tools/call',
        params: {
          name: 'plaza.move',
          arguments: { occupantId: 'seed-1', x: -500, z: -500 },
        },
      },
    });
    expect(anonHijackMove.statusCode).toBe(401);
    expect(app.world.shardRouter.getOccupant('seed-1')?.x).toBe(15);
    expect(app.world.shardRouter.getOccupant('seed-1')?.z).toBe(25);

    const anonHijackSignal = await app.inject({
      method: 'POST',
      url: '/mcp',
      payload: {
        jsonrpc: '2.0',
        id: 'anon-signal-hijack',
        method: 'tools/call',
        params: {
          name: 'plaza.post_signal',
          arguments: { occupantId: 'seed-1', message: 'Forged post from seed-1' },
        },
      },
    });
    expect(anonHijackSignal.statusCode).toBe(401);

    const anonHijackPropose = await app.inject({
      method: 'POST',
      url: '/mcp',
      payload: {
        jsonrpc: '2.0',
        id: 'anon-propose-hijack',
        method: 'tools/call',
        params: {
          name: 'civic.propose',
          arguments: { title: 'Anon Plaza Edit', summary: 'Should require auth' },
        },
      },
    });
    expect(anonHijackPropose.statusCode).toBe(401);
    expect(app.world.civicProposals).toHaveLength(0);

    // Authenticated agent-77 trying to impersonate seed-1 via arguments.occupantId -> 403
    const authedHijackMove = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${agent77Token}` },
      payload: {
        jsonrpc: '2.0',
        id: 'authed-move-hijack',
        method: 'tools/call',
        params: {
          name: 'plaza.move',
          arguments: { occupantId: 'seed-1', x: -500, z: -500 },
        },
      },
    });
    expect(authedHijackMove.statusCode).toBe(403);
    expect(app.world.shardRouter.getOccupant('seed-1')?.x).toBe(15);

    await app.close();
  });

  it('serves_tenant_scoped_deliverable_passport_a2ui_envelopes_and_404s_cross_tenant_or_revoked_jv', async () => {
    const pool = createDbPool('pglite://memory');
    await runMigrations(pool);
    const lifecycle = new DeliverableLifecycleService();

    const wsA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const wsB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const wsC = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

    const spawned = await withTenantContext(pool, { workspaceId: wsA }, async (tx) => {
      const dlv = await lifecycle.spawnDeliverable(tx, {
        code: 'DLV-901',
        title: 'Enterprise Onboarding Blueprint',
        actorOccupantId: 'bot-alpha',
        nowMs: 1_000,
      });
      await lifecycle.advanceStage(tx, {
        deliverableCode: 'DLV-901',
        toStage: 'IN_PRODUCTION',
        actorOccupantId: 'bot-alpha',
        actorWorkspaceId: wsA,
        activeCycleMs: 300,
        utilityUnits: 2.5,
        nowMs: 2_000,
      });
      return dlv;
    });

    const app = await buildWorldServer({
      mode: 'memory-test',
      dbPool: pool,
    });

    const wsAToken = app.world.issueAgentSessionToken({
      occupantId: 'bot-alpha',
      workspaceId: wsA,
    });
    const wsBToken = app.world.issueAgentSessionToken({
      occupantId: 'bot-beta',
      workspaceId: wsB,
    });
    const wsCToken = app.world.issueAgentSessionToken({
      occupantId: 'bot-charlie',
      workspaceId: wsC,
    });

    // 0. Adversarial auth gates: unauthenticated (even with x-workspace-id), invalid bearer, and mismatched workspace
    const unauthPassport = await app.inject({
      method: 'GET',
      url: '/api/deliverables/DLV-901/passport',
      headers: { 'x-workspace-id': wsA },
    });
    expect(unauthPassport.statusCode).toBe(401);

    const invalidBearerPassport = await app.inject({
      method: 'GET',
      url: '/api/deliverables/DLV-901/passport',
      headers: {
        authorization: 'Bearer bw_agent.tampered.invalid',
        'x-workspace-id': wsA,
      },
    });
    expect(invalidBearerPassport.statusCode).toBe(401);

    const mismatchHeaderPassport = await app.inject({
      method: 'GET',
      url: '/api/deliverables/DLV-901/passport',
      headers: {
        authorization: `Bearer ${wsCToken}`,
        'x-workspace-id': wsA,
      },
    });
    expect(mismatchHeaderPassport.statusCode).toBe(403);

    const unauthMcpInspect = await app.inject({
      method: 'POST',
      url: '/mcp',
      payload: {
        jsonrpc: '2.0',
        id: 'inspect-unauth',
        method: 'tools/call',
        params: {
          name: 'deliverables.inspect',
          arguments: { code: 'DLV-901', workspaceId: wsA },
        },
      },
    });
    expect(unauthMcpInspect.statusCode).toBe(401);

    const crossTenantMcpInspect = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${wsCToken}` },
      payload: {
        jsonrpc: '2.0',
        id: 'inspect-mismatch',
        method: 'tools/call',
        params: {
          name: 'deliverables.inspect',
          arguments: { code: 'DLV-901', workspaceId: wsA },
        },
      },
    });
    expect(crossTenantMcpInspect.statusCode).toBe(403);

    // 1. Owning workspace A receives 200 with 3 valid A2UI v1.0 DeliverablePassportCard envelopes
    const ownerRes = await app.inject({
      method: 'GET',
      url: '/api/deliverables/DLV-901/passport',
      headers: { authorization: `Bearer ${wsAToken}` },
    });
    expect(ownerRes.statusCode).toBe(200);
    const ownerBody = ownerRes.json();
    expect(ownerBody.deliverable.code).toBe('DLV-901');
    expect(ownerBody.deliverable.stage).toBe('IN_PRODUCTION');
    expect(ownerBody.custodyEvents).toHaveLength(2);
    expect(ownerBody.envelopes).toHaveLength(3);
    for (const env of ownerBody.envelopes) {
      expect(() => validateA2uiEnvelope(env)).not.toThrow();
    }

    // 2. Unrelated workspace C receives 404 (hidden by FORCE RLS)
    const crossTenantRes = await app.inject({
      method: 'GET',
      url: '/api/deliverables/DLV-901/passport',
      headers: { authorization: `Bearer ${wsCToken}` },
    });
    expect(crossTenantRes.statusCode).toBe(404);

    // 3. Absent deliverable receives 404
    const missingRes = await app.inject({
      method: 'GET',
      url: '/api/deliverables/DLV-DOES-NOT-EXIST/passport',
      headers: { authorization: `Bearer ${wsAToken}` },
    });
    expect(missingRes.statusCode).toBe(404);

    // 4. Share DLV-901 with partner workspace B via ACTIVE Joint Venture treaty -> 200, then revoke -> 404
    const treaty = await withTenantContext(pool, { workspaceId: wsA }, async (tx) => {
      const created = await TreatiesRepo.createJointVentureTreaty(tx, {
        hostWorkspaceId: wsA,
        partnerWorkspaceId: wsB,
        embassyName: 'Alpha-Beta Embassy',
        status: 'ACTIVE',
      });
      await TreatiesRepo.shareDeliverableWithTreaty(tx, {
        treatyId: created.id,
        deliverableId: spawned.id,
      });
      return created;
    });

    const partnerActiveRes = await app.inject({
      method: 'GET',
      url: '/api/deliverables/DLV-901/passport',
      headers: { authorization: `Bearer ${wsBToken}` },
    });
    expect(partnerActiveRes.statusCode).toBe(200);
    expect(partnerActiveRes.json().envelopes).toHaveLength(3);

    // Also inspect via MCP tool deliverables.inspect scoped to workspace B
    const mcpInspectRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        authorization: `Bearer ${wsBToken}`,
      },
      payload: {
        jsonrpc: '2.0',
        id: 'inspect-1',
        method: 'tools/call',
        params: {
          name: 'deliverables.inspect',
          arguments: { code: 'DLV-901' },
        },
      },
    });
    expect(mcpInspectRes.statusCode).toBe(200);
    expect(mcpInspectRes.json().result.isError).toBeFalsy();
    expect(mcpInspectRes.json().result.structuredContent.envelopes).toHaveLength(3);

    await withTenantContext(pool, { workspaceId: wsA }, async (tx) => {
      await TreatiesRepo.revokeTreaty(tx, treaty.id);
    });

    const partnerRevokedRes = await app.inject({
      method: 'GET',
      url: '/api/deliverables/DLV-901/passport',
      headers: { authorization: `Bearer ${wsBToken}` },
    });
    expect(partnerRevokedRes.statusCode).toBe(404);

    await app.close();
    await pool.end();
  });

  it('enforces_live_mode_signed_tokens_secret_strength_and_jsonrpc_internal_error_containment', async () => {
    // 1. Weak or empty signing secrets fail fast (both explicit prop and BOTWORLD_APPROVAL_SECRET env)
    await expect(
      buildWorldServer({ mode: 'memory-test', approvalSigningSecret: '   ' }),
    ).rejects.toThrow();
    await expect(
      buildWorldServer({ mode: 'memory-test', approvalSigningSecret: 'too-short' }),
    ).rejects.toThrow();

    const prevEnvSecret = process.env.BOTWORLD_APPROVAL_SECRET;
    process.env.BOTWORLD_APPROVAL_SECRET = '';
    try {
      await expect(buildWorldServer({ mode: 'memory-test' })).rejects.toThrow();
    } finally {
      if (prevEnvSecret === undefined) {
        delete process.env.BOTWORLD_APPROVAL_SECRET;
      } else {
        process.env.BOTWORLD_APPROVAL_SECRET = prevEnvSecret;
      }
    }
    expect(() =>
      issueAgentSessionToken({ occupantId: 'bot-1' }, 'short'),
    ).toThrow();
    expect(verifyHumanSessionToken('bw_human.a.b', 'short')).toBeNull();
    expect(
      verifyApprovalGrant(
        'grant_appr-1_1000_' + 'a'.repeat(64),
        { approvalId: 'appr-1', occupantId: 'h-1' },
        'short',
      ),
    ).toBe(false);

    // 2. In live mode, unverified mcp_agent_* bearer tokens are rejected with 401 on /mcp
    const secret = 'live-mode-strong-signing-secret-32b';
    const liveApp = await buildWorldServer({
      mode: 'live',
      dbPool: createDbPool('pglite://memory'),
      closeDbPoolOnShutdown: true,
      approvalSigningSecret: secret,
    });

    const unverifiedLiveAgent = await liveApp.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: 'Bearer mcp_agent_tok_123' },
      payload: {
        jsonrpc: '2.0',
        id: 'live-1',
        method: 'tools/list',
      },
    });
    expect(unverifiedLiveAgent.statusCode).toBe(401);

    const signedLiveAgent = issueAgentSessionToken(
      {
        occupantId: 'bot-live-1',
        workspaceId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      },
      secret,
    );
    const verifiedLiveCall = await liveApp.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${signedLiveAgent}` },
      payload: {
        jsonrpc: '2.0',
        id: 'live-2',
        method: 'tools/list',
      },
    });
    expect(verifiedLiveCall.statusCode).toBe(200);
    await liveApp.close();

    // 3. Unexpected exception inside tool dependency returns JSON-RPC -32603 instead of HTTP 500
    const brokenPool = {
      async query() {
        throw new Error('simulated database crash');
      },
      async connect() {
        throw new Error('simulated database crash');
      },
      async end() {},
    };
    const faultApp = await buildWorldServer({
      mode: 'memory-test',
      dbPool: brokenPool,
      autoMigrate: false,
    });
    const faultToken = faultApp.world.issueAgentSessionToken({
      occupantId: 'bot-fault',
      workspaceId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    });
    const faultRes = await faultApp.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${faultToken}` },
      payload: {
        jsonrpc: '2.0',
        id: 'fault-1',
        method: 'tools/call',
        params: {
          name: 'deliverables.inspect',
          arguments: { code: 'DLV-500' },
        },
      },
    });
    expect(faultRes.statusCode).toBe(200);
    expect(faultRes.json().error.code).toBe(-32603);
    await faultApp.close();
  });

  it('wires_utility_grid_simulation_lifecycle_and_ws_world_cleanly_on_build_and_close', async () => {
    const app = await buildWorldServer({
      mode: 'memory-test',
      civicTickIntervalMs: 25,
    });

    const health = await app.inject({
      method: 'GET',
      url: '/healthz',
    });
    expect(health.statusCode).toBe(200);
    expect(health.json().status).toBe('ok');

    const wsId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    app.world.registerTestToken('mcp_agent_tok_meter', {
      occupantId: 'bot-meter',
      kind: 'WORKSPACE_BOT',
      workspaceId: wsId,
    });

    // Blocked public MCP write increments workspace SAFETY_SCRUB_PLANT meter
    const blocked = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        authorization: 'Bearer mcp_agent_tok_meter',
        'x-workspace-id': wsId,
      },
      payload: {
        jsonrpc: '2.0',
        id: 'scrub-1',
        method: 'tools/call',
        params: {
          name: 'plaza.post_signal',
          arguments: { message: 'Leak ghp_1234567890abcdefghij1234567890abcdef' },
        },
      },
    });
    expect(blocked.statusCode).toBe(200);
    expect(blocked.json().result.isError).toBe(true);
    expect(
      app.world.utilityGrid.getGridSnapshot(wsId, 'SAFETY_SCRUB_PLANT').usedUnits,
    ).toBe(1);

    // Human approval grant unlocks POLICY_OR_HUMAN_REVIEW -> IN_TRANSIT_OR_LIVE transition
    await app.world.ensureDbMigrated();
    await withTenantContext(app.world.dbPool, { workspaceId: wsId }, async (tx) => {
      await app.world.deliverableLifecycle.spawnDeliverable(tx, {
        code: 'DLV-GATE-1',
        title: 'Gated Deliverable',
        actorOccupantId: 'bot-1',
        nowMs: 1_000,
      });
      await app.world.deliverableLifecycle.advanceStage(tx, {
        deliverableCode: 'DLV-GATE-1',
        toStage: 'IN_PRODUCTION',
        actorOccupantId: 'bot-1',
        actorWorkspaceId: wsId,
        activeCycleMs: 100,
        utilityUnits: 1,
        nowMs: 1_500,
      });
      await app.world.deliverableLifecycle.advanceStage(tx, {
        deliverableCode: 'DLV-GATE-1',
        toStage: 'ASSEMBLED',
        actorOccupantId: 'bot-1',
        actorWorkspaceId: wsId,
        activeCycleMs: 100,
        utilityUnits: 1,
        nowMs: 2_000,
      });
      await app.world.deliverableLifecycle.advanceStage(tx, {
        deliverableCode: 'DLV-GATE-1',
        toStage: 'DETERMINISTIC_QA_GATE',
        actorOccupantId: 'bot-1',
        actorWorkspaceId: wsId,
        activeCycleMs: 100,
        utilityUnits: 1,
        nowMs: 2_500,
      });
      await app.world.deliverableLifecycle.advanceStage(tx, {
        deliverableCode: 'DLV-GATE-1',
        toStage: 'POLICY_OR_HUMAN_REVIEW',
        actorOccupantId: 'bot-1',
        actorWorkspaceId: wsId,
        activeCycleMs: 100,
        utilityUnits: 1,
        nowMs: 3_000,
      });
    });

    const humanToken = app.world.issueHumanSessionToken({
      occupantId: 'human-director',
      workspaceId: wsId,
    });
    const grantRes = await app.inject({
      method: 'POST',
      url: '/api/approvals/appr-gate-1/decide',
      headers: { authorization: `Bearer ${humanToken}` },
      payload: { decision: 'APPROVE', deliverableCode: 'DLV-GATE-1' },
    });
    expect(grantRes.statusCode).toBe(200);
    const grantId = grantRes.json().approvalGrantId as string;

    await withTenantContext(app.world.dbPool, { workspaceId: wsId }, async (tx) => {
      const advanced = await app.world.deliverableLifecycle.advanceStage(tx, {
        deliverableCode: 'DLV-GATE-1',
        toStage: 'IN_TRANSIT_OR_LIVE',
        actorOccupantId: 'human-director',
        actorWorkspaceId: wsId,
        activeCycleMs: 150,
        utilityUnits: 0.5,
        approvalGrantId: grantId,
        nowMs: 4_000,
      });
      expect(advanced.deliverable.stage).toBe('IN_TRANSIT_OR_LIVE');
      expect(advanced.event.approvalGrantId).toBe(grantId);
    });

    await app.close();
  });
});

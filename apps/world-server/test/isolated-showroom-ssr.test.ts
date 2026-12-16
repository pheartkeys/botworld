import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import {
  createDbPool,
  DeliverablesRepo,
  FlowsRepo,
  runMigrations,
  withTenantContext,
} from '@botworld/db';
import { UtilityGridService } from '../src/civic/utility-grid.js';
import { DeliverableLifecycleService } from '../src/deliverables/lifecycle-service.js';
import { GatekeeperService } from '../src/gatekeeper/gatekeeper-service.js';
import { SettlementLedgerService } from '../src/ledger/settlement-ledger-service.js';
import { CommonsRegistryService } from '../src/intercompany/commons-registry-service.js';
import { FlowBlueprintService } from '../src/flows/flow-blueprint-service.js';
import { registerIsolatedShowroomRoutes } from '../src/flows/isolated-showroom-router.js';
import {
  issueHumanSessionToken,
  type WorldAuthConfig,
} from '../src/routes/approvals.js';

describe('Isolated-Origin Boulevard Showroom SSR, Live SOP Sandbox & Fork/Hire Flows', () => {
  const pool = createDbPool('pglite://memory');
  const ledger = new SettlementLedgerService({ enableStripeConnectEscrow: false });
  const commons = new CommonsRegistryService(ledger);
  const deliverables = new DeliverableLifecycleService();
  const gatekeeper = new GatekeeperService(new UtilityGridService());
  const flowService = new FlowBlueprintService({
    gatekeeper,
    deliverables,
    commons,
  });

  const wsCreator = '15151111-1111-4111-8111-111111111111';
  const wsVisitor = '15152222-2222-4222-8222-111111111111';
  const wsPoor = '15153333-3333-4333-8333-111111111111';

  beforeAll(async () => runMigrations(pool), 30_000);
  afterAll(async () => pool.end());

  it('rejects_control_plane_host_with_421_strips_XSS_on_isolated_host_and_supports_SOP_sandbox_fork_and_escrow_hire', async () => {
    const app = Fastify();
    await registerIsolatedShowroomRoutes(app, {
      pool,
      showroomPublicHost: 'pages.botworld-showroom.local',
      controlPlaneHost: 'app.botworld.local',
      flowService,
      commons,
      ledger,
      deliverables,
    });

    await withTenantContext(pool, { workspaceId: wsCreator }, async (tx) => {
      const { blueprint } = await flowService.createBlueprint(tx, {
        workspaceId: wsCreator,
        domain: 'OPERATIONAL_PROCESS',
        slug: 'xss-hardened-sop',
        title: 'Fulfillment Playbook <script>alert(1)</script>',
        semver: '1.0.0',
        slaTargetMs: 60_000,
        nodes: [
          {
            id: 'n1',
            kind: 'SOP_INTAKE_FORM',
            blockType: 'Intake@1.0.0',
            label: 'Intake <img src=x onerror=alert(2)>',
            props: {
              ctaHref: 'javascript:alert(document.cookie)',
              docsUrl: 'https://docs.botworld.example/playbook',
            },
          },
        ],
        edges: [],
        nowMs: 1_000,
      });
      const pub = await commons.publishToCommons(tx, {
        authorWorkspaceId: wsCreator,
        kind: 'OPERATIONAL_PROCESS',
        slug: 'fulfillment-playbook-v1',
        title: 'Fulfillment Playbook',
        summary: 'Clean SOP',
        artifactSpecJson: { blueprintId: blueprint.id },
        royaltyBps: 500,
        nowMs: 1_100,
      });
      await FlowsRepo.upsertBoulevardShowroom(tx, {
        workspaceId: wsCreator,
        blueprintId: blueprint.id,
        commonsPublicationId: pub.id,
        slug: 'fulfillment-playbook-showroom',
        domain: 'OPERATIONAL_PROCESS',
        title: blueprint.title,
        parcelCode: 'BLVD-21',
        hireEscrowCredits: 300,
        publicSnapshotJson: { nodes: blueprint.nodes, edges: blueprint.edges },
        status: 'PUBLISHED',
        nowMs: 1_200,
      });
    });

    // Control-plane host MUST reject showroom SSR to protect operator cookies
    const wrongHost = await app.inject({
      method: 'GET',
      url: '/showrooms/fulfillment-playbook-showroom',
      headers: { host: 'app.botworld.local' },
    });
    expect(wrongHost.statusCode).toBe(421);
    expect(wrongHost.json().code).toBe('SHOWROOM_ISOLATED_ORIGIN_REQUIRED');

    // Arbitrary non-showroom host also rejected with 421
    const unknownHost = await app.inject({
      method: 'GET',
      url: '/showrooms/fulfillment-playbook-showroom',
      headers: { host: 'evil.attacker.example' },
    });
    expect(unknownHost.statusCode).toBe(421);
    expect(unknownHost.json().code).toBe('SHOWROOM_ISOLATED_ORIGIN_REQUIRED');

    // Spoofed x-forwarded-host or malformed Host headers (missing, comma, whitespace, invalid port) MUST fail with 421
    for (const badHeaders of [
      { 'x-forwarded-host': 'pages.botworld-showroom.local' },
      { host: '' },
      { host: 'pages.botworld-showroom.local, evil.example' },
      { host: ' pages.botworld-showroom.local' },
      { host: 'pages.botworld-showroom.local:abc' },
      { host: 'pages.botworld-showroom.local:0' },
      { host: 'pages.botworld-showroom.local:65536' },
      { host: 'pages.botworld-showroom.local:8080:9090' },
    ] as Array<Record<string, string>>) {
      const malformedRes = await app.inject({
        method: 'GET',
        url: '/showrooms/fulfillment-playbook-showroom',
        headers: badHeaders,
      });
      expect(malformedRes.statusCode).toBe(421);
      expect(malformedRes.json().code).toBe('SHOWROOM_ISOLATED_ORIGIN_REQUIRED');
    }

    // Isolated public host serves CSP-locked, XSS-escaped SSR (even with port suffix)
    const okSsr = await app.inject({
      method: 'GET',
      url: '/showrooms/fulfillment-playbook-showroom',
      headers: { host: 'pages.botworld-showroom.local:8443' },
    });
    expect(okSsr.statusCode).toBe(200);
    expect(okSsr.headers['content-security-policy']).toContain("script-src 'none'");
    expect(okSsr.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(okSsr.headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(okSsr.body).not.toContain('<script>');
    expect(okSsr.body).not.toContain('javascript:');
    expect(okSsr.body).not.toContain('onerror=');
    expect(okSsr.body).toContain('https://docs.botworld.example/playbook');

    // Read-only SOP sandbox simulation must not mutate DB
    const sim = await app.inject({
      method: 'POST',
      url: '/api/showrooms/fulfillment-playbook-showroom/simulate-sop',
      payload: { samplePayload: { clientTier: 'enterprise' } },
    });
    expect(sim.statusCode).toBe(200);
    expect(sim.json().simulatedDeliverableCode).toBe('DLV-SANDBOX');
    expect(sim.json().sideEffects).toBe(false);
    expect(sim.json().stageTrace).toHaveLength(8);

    // Visitor workspace forks blueprint & hires creator squad via Workspace Credits escrow
    await withTenantContext(pool, { workspaceId: wsVisitor }, (tx) =>
      ledger.mintWorkspaceCredits(tx, {
        workspaceId: wsVisitor,
        amountUnits: 1_000,
        idempotencyKey: 'mint-visitor-blvd',
        memo: 'Seed visitor credits',
        nowMs: 2_000,
      }),
    );

    const forked = await app.inject({
      method: 'POST',
      url: '/api/showrooms/fulfillment-playbook-showroom/fork',
      headers: { 'x-workspace-id': wsVisitor },
      payload: { newSlug: 'visitor-forked-sop' },
    });
    expect(forked.statusCode).toBe(201);
    expect(forked.json().blueprint.workspaceId).toBe(wsVisitor);
    expect(forked.json().blueprint.slug).toBe('visitor-forked-sop');

    const hired = await app.inject({
      method: 'POST',
      url: '/api/showrooms/fulfillment-playbook-showroom/hire-squad',
      headers: { 'x-workspace-id': wsVisitor, 'x-occupant-id': 'human-visitor-1' },
      payload: { idempotencyKey: 'hire-blvd-21' },
    });
    expect(hired.statusCode).toBe(201);
    expect(hired.json().escrowHold.amountUnits).toBe(300);
    expect(hired.json().deliverable.code).toMatch(/^DLV-/);

    // Verify idempotent retry returns the same hold & deliverable without double charging
    const hiredRetry = await app.inject({
      method: 'POST',
      url: '/api/showrooms/fulfillment-playbook-showroom/hire-squad',
      headers: { 'x-workspace-id': wsVisitor, 'x-occupant-id': 'human-visitor-1' },
      payload: { idempotencyKey: 'hire-blvd-21' },
    });
    expect(hiredRetry.statusCode).toBe(201);
    expect(hiredRetry.json().escrowHold.id).toBe(hired.json().escrowHold.id);
    expect(hiredRetry.json().deliverable.code).toBe(hired.json().deliverable.code);

    const dlvSandbox = await withTenantContext(pool, { workspaceId: wsVisitor }, (tx) =>
      DeliverablesRepo.getDeliverableByCode(tx, 'DLV-SANDBOX'),
    );
    expect(dlvSandbox).toBeNull();

    // [IMPORTANT 1] Self-hire wash-trading blocked with 409 SHOWROOM_SELF_HIRE_FORBIDDEN
    const selfHire = await app.inject({
      method: 'POST',
      url: '/api/showrooms/fulfillment-playbook-showroom/hire-squad',
      headers: { 'x-workspace-id': wsCreator, 'x-occupant-id': 'creator-1' },
      payload: { idempotencyKey: 'self-hire-1' },
    });
    expect(selfHire.statusCode).toBe(409);
    expect(selfHire.json().code).toBe('SHOWROOM_SELF_HIRE_FORBIDDEN');

    // [IMPORTANT 1] Reusing an idempotencyKey across two different showrooms must create distinct escrow holds
    await withTenantContext(pool, { workspaceId: wsCreator }, async (tx) => {
      const { blueprint: bp2 } = await flowService.createBlueprint(tx, {
        workspaceId: wsCreator,
        domain: 'SALES_FUNNEL',
        slug: 'second-showroom-bp',
        title: 'Second Showroom Funnel',
        semver: '1.0.0',
        nodes: [
          {
            id: 'n1',
            kind: 'LANDING_HERO',
            blockType: 'Hero@1.0.0',
            label: 'Hero',
            props: {},
          },
        ],
        edges: [],
        nowMs: 3_000,
      });
      await FlowsRepo.upsertBoulevardShowroom(tx, {
        workspaceId: wsCreator,
        blueprintId: bp2.id,
        slug: 'second-showroom',
        domain: 'SALES_FUNNEL',
        title: bp2.title,
        parcelCode: 'BLVD-22',
        hireEscrowCredits: 200,
        publicSnapshotJson: { nodes: bp2.nodes, edges: bp2.edges },
        status: 'PUBLISHED',
        nowMs: 3_100,
      });
    });

    const hiredSecond = await app.inject({
      method: 'POST',
      url: '/api/showrooms/second-showroom/hire-squad',
      headers: { 'x-workspace-id': wsVisitor, 'x-occupant-id': 'human-visitor-1' },
      payload: { idempotencyKey: 'hire-blvd-21' }, // same client key on a different showroom
    });
    expect(hiredSecond.statusCode).toBe(201);
    expect(hiredSecond.json().escrowHold.id).not.toBe(hired.json().escrowHold.id);
    expect(hiredSecond.json().escrowHold.amountUnits).toBe(200);

    await app.close();
  });

  it('requires_authenticated_principal_when_authConfig_is_configured_and_rejects_insufficient_credits', async () => {
    const signingSecret = 'isolated-showroom-auth-secret-32chars';
    const authConfig: WorldAuthConfig = {
      mode: 'live',
      approvalSigningSecret: signingSecret,
      nowMs: () => 10_000,
    };
    const app = Fastify();
    await registerIsolatedShowroomRoutes(app, {
      pool,
      showroomPublicHost: 'pages.botworld-showroom.local',
      controlPlaneHost: 'app.botworld.local',
      flowService,
      commons,
      ledger,
      deliverables,
      authConfig,
      nowMs: () => 10_000,
    });

    // Unauthenticated header spoofing must fail with 401 when authConfig is passed
    const unauthFork = await app.inject({
      method: 'POST',
      url: '/api/showrooms/fulfillment-playbook-showroom/fork',
      headers: { 'x-workspace-id': wsPoor },
      payload: { newSlug: 'forged-fork' },
    });
    expect(unauthFork.statusCode).toBe(401);

    const poorToken = issueHumanSessionToken(
      { occupantId: 'human-poor-1', workspaceId: wsPoor },
      signingSecret,
    );

    // Mismatched x-workspace-id header must fail with 403
    const mismatchHire = await app.inject({
      method: 'POST',
      url: '/api/showrooms/fulfillment-playbook-showroom/hire-squad',
      headers: {
        authorization: `Bearer ${poorToken}`,
        'x-workspace-id': wsVisitor,
      },
      payload: { idempotencyKey: 'hire-mismatch' },
    });
    expect(mismatchHire.statusCode).toBe(403);

    // Insufficient credits returns 409
    const poorHire = await app.inject({
      method: 'POST',
      url: '/api/showrooms/fulfillment-playbook-showroom/hire-squad',
      headers: { authorization: `Bearer ${poorToken}` },
      payload: { idempotencyKey: 'hire-no-credits' },
    });
    expect(poorHire.statusCode).toBe(409);
    expect(poorHire.json().code).toBe('INSUFFICIENT_CREDITS');

    // Authenticated fork succeeds under principal.workspaceId
    const authFork = await app.inject({
      method: 'POST',
      url: '/api/showrooms/fulfillment-playbook-showroom/fork',
      headers: { authorization: `Bearer ${poorToken}` },
      payload: { newSlug: 'auth-forked-sop' },
    });
    expect(authFork.statusCode).toBe(201);
    expect(authFork.json().blueprint.workspaceId).toBe(wsPoor);

    await app.close();
  });
});

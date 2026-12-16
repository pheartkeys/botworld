import {
  createHmac,
  generateKeyPairSync,
  sign as cryptoSign,
} from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  createDbPool,
  withTenantContext,
} from '@botworld/db';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildWorldServer,
  type WorldServerDeps,
} from '../src/server.js';

const SIGNING_SECRET = 'unified-platform-test-secret-32-bytes!';
const MAIL_WEBHOOK_SECRET = 'unified-mail-webhook-secret-32-bytes!';
const STRIPE_CONNECT_SECRET = 'whsec_unified_stripe_connect_32bytes!';
const FED_BETA_SECRET = 'fed-city-beta-shared-secret-32bytes!';

const WS_A = '11111111-1111-4111-8111-111111111111';
const WS_B = '22222222-2222-4222-8222-222222222222';
const WS_OTHER = '33333333-3333-4333-8333-333333333333';

function signStripeWebhook(rawBody: string, secret: string, tsSec: number): string {
  const sig = createHmac('sha256', secret)
    .update(`${tsSec}.${rawBody}`)
    .digest('hex');
  return `t=${tsSec},v1=${sig}`;
}

function createLoopbackIntelMediaFetch(): typeof fetch {
  const depthGrid = Array.from({ length: 16 * 16 }, () => 0.42);
  return (async (url: RequestInfo | URL, init?: RequestInit) => {
    const pathname = new URL(String(url)).pathname;
    const rawBody = typeof init?.body === 'string' ? init.body : '{}';
    const body = JSON.parse(rawBody) as Record<string, unknown>;
    const workspaceId = String(body.workspace_id ?? WS_A);

    if (pathname === '/internal/research/harvest') {
      return new Response(
        JSON.stringify({
          workspace_id: workspaceId,
          channel: body.channel ?? 'github',
          status: 'OK',
          items: [
            {
              url: 'https://github.com/botworld/unified-ops',
              title: 'Unified Ops Playbook',
              summary: 'Sub-hour handoff throughput across autonomous teams',
              access_mode: 'public',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    if (pathname === '/internal/brand-dna/extract') {
      return new Response(
        JSON.stringify({
          workspace_id: workspaceId,
          url: String(body.url ?? 'https://acme.example'),
          brand_name: 'Acme Unified',
          primary_colors: ['#0f172a', '#38bdf8'],
          secondary_colors: ['#10b981'],
          fonts: ['Inter'],
          tone_of_voice: 'Crisp operator precision',
          key_messages: ['Automated fulfillment handoff'],
          screenshot_url: `s3://botworld-artifacts/${workspaceId}/brand.png`,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    if (pathname === '/internal/creative/render') {
      return new Response(
        JSON.stringify({
          image_url: `s3://botworld-artifacts/${workspaceId}/creative.png`,
          provider_used: 'CPU_SYNTHETIC_FALLBACK',
          width: 1200,
          height: 628,
          wcag_contrast_ratio: 11.4,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    if (pathname === '/internal/video/clip-and-score') {
      return new Response(
        JSON.stringify({
          clip_video_url: `s3://botworld-artifacts/${workspaceId}/clip.mp4`,
          width: 1080,
          height: 1920,
          overall_score: 92.5,
          predicted_retention_curve: [{ second: 0, retention_pct: 100 }],
          captions: [{ text: 'Automated handoff', start: 0, end: 1.5 }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    if (pathname === '/internal/avatar/depth-mesh') {
      return new Response(
        JSON.stringify({
          workspace_id: workspaceId,
          zero_bones: true,
          width: 16,
          height: 16,
          depth_grid: depthGrid,
          mesh_json_url: `s3://botworld-artifacts/${workspaceId}/avatar-head.mesh.json`,
          glb_url: `s3://botworld-artifacts/${workspaceId}/avatar-head.glb`,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    return new Response(JSON.stringify({ error: `Unhandled path ${pathname}` }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
}

describe('Unified Plan 1-5 WorldServer integration', () => {
  const openApps: FastifyInstance[] = [];
  const openSockets: WebSocket[] = [];

  afterEach(async () => {
    while (openSockets.length > 0) {
      const sock = openSockets.pop();
      try {
        sock?.close();
      } catch {
        // Ignore cleanup close errors
      }
    }
    while (openApps.length > 0) {
      const app = openApps.pop();
      if (app) {
        await app.close();
      }
    }
  });

  async function buildUnifiedTestServer(
    overrides: Partial<WorldServerDeps> = {},
  ): Promise<FastifyInstance> {
    const fixedNowMs = 1_700_500_000_000;
    const app = await buildWorldServer({
      mode: 'memory-test',
      dbPool: createDbPool('pglite://memory'),
      closeDbPoolOnShutdown: true,
      approvalSigningSecret: SIGNING_SECRET,
      nowMs: () => fixedNowMs,
      showroomPublicHost: 'pages.botworld-showroom.local',
      controlPlaneHost: 'app.botworld.local',
      allowedRunnerOrigins: ['https://runner.acme.example:9443'],
      intelMediaFetch: createLoopbackIntelMediaFetch(),
      mailWebhookSecret: MAIL_WEBHOOK_SECRET,
      stripeConnectWebhookSecret: STRIPE_CONNECT_SECRET,
      federationCityId: 'city-alpha',
      federationTrustedPeerSecrets: { 'city-beta': FED_BETA_SECRET },
      resolveEmailMx: async () => [{ exchange: 'mx.acme.example', priority: 10 }],
      ...overrides,
    } as WorldServerDeps);
    openApps.push(app);
    return app;
  }

  async function approveGatekeeperViaHttp(
    app: FastifyInstance,
    humanToken: string,
    approvalRequestId: string,
    deliverableCode?: string,
  ): Promise<string> {
    const decideRes = await app.inject({
      method: 'POST',
      url: `/api/approvals/${approvalRequestId}/decide`,
      headers: { authorization: `Bearer ${humanToken}` },
      payload: {
        decision: 'APPROVE',
        ...(deliverableCode ? { deliverableCode } : {}),
      },
    });
    expect(decideRes.statusCode).toBe(200);
    const body = decideRes.json();
    expect(body.approvalGrantId).toBeTruthy();
    return body.approvalGrantId as string;
  }

  it('exposes_all_plan_1_to_5_services_on_app_world_and_serves_healthz', async () => {
    const app = await buildUnifiedTestServer();

    const w = app.world as unknown as Record<string, unknown>;
    const expectedServices = [
      'mode',
      'dbPool',
      'utilityGrid',
      'simulationEngine',
      'deliverableLifecycle',
      'shardRouter',
      'mcpRegistry',
      'approvalDecisions',
      'civicProposals',
      'runnerHub',
      'runnerDispatch',
      'proactiveTriggers',
      'gatekeeper',
      'settlementLedger',
      'treatyAuth',
      'commonsRegistry',
      'civicProposalService',
      'flowBlueprints',
      'variantExperiments',
      'byokCheckout',
      'crmPipeline',
      'intelMediaClient',
      'foundryPipeline',
      'socialRegistry',
      'socialCalendar',
      'unifiedInbox',
      'dncRegistry',
      'leadDiscovery',
      'emailVerification',
      'outboundGate',
      'mailRegistry',
      'paidAds',
      'frontierExpansion',
      'federationGateway',
      'bmlOrchestrator',
    ];
    for (const key of expectedServices) {
      expect(w[key], `Expected app.world.${key} to be defined`).toBeDefined();
    }

    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
    expect(health.json().status).toBe('ok');
  });

  it('pairs_runner_over_ws_runner_with_ed25519_and_executes_dispatch_and_proactive_trigger', async () => {
    const app = await buildUnifiedTestServer();
    const w = app.world as unknown as {
      runnerHub: {
        registerRunnerPublicKey(input: {
          runnerId: string;
          workspaceId: string;
          publicKeyPem: string;
        }): void;
      };
      runnerDispatch: {
        dispatchCompute(input: {
          workspaceId: string;
          occupantId: string;
          prompt: string;
          preferredOrder?: string[];
          computeUnits: number;
          quotaCap: number;
          idempotencyKey: string;
        }): Promise<{ status: string; outputText: string; usedProvider: string }>;
      };
      proactiveTriggers: {
        registerTrigger(input: {
          id: string;
          workspaceId: string;
          occupantId: string;
          kind: 'CRON_SHIFT';
          intervalMs: number;
          promptTemplate: string;
          preferredOrder: string[];
        }): void;
        evaluateTick(input: { nowMs: number }): Promise<number>;
      };
    };

    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }) as string;
    const runnerId = 'runner-unified-1';

    w.runnerHub.registerRunnerPublicKey({
      runnerId,
      workspaceId: WS_A,
      publicKeyPem,
    });

    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const wsUrl = `${address.replace(/^http/, 'ws')}/ws/runner`;

    const sock = new WebSocket(wsUrl);
    openSockets.push(sock);

    await new Promise<void>((resolve, reject) => {
      sock.addEventListener('open', () => resolve(), { once: true });
      sock.addEventListener('error', () => reject(new Error('WS connect error')), {
        once: true,
      });
    });

    const frames: Array<Record<string, unknown>> = [];
    let waitAuthResolve: (() => void) | null = null;
    const authenticatedPromise = new Promise<void>((resolve) => {
      waitAuthResolve = resolve;
    });

    sock.addEventListener('message', (event) => {
      const frame = JSON.parse(String(event.data)) as Record<string, unknown>;
      frames.push(frame);
      if (frame.type === 'runner_challenge') {
        const nonce = String(frame.nonce);
        const signatureBase64 = cryptoSign(
          null,
          Buffer.from(nonce, 'utf8'),
          privateKey,
        ).toString('base64');
        sock.send(
          JSON.stringify({
            type: 'runner_handshake',
            runnerId,
            workspaceId: WS_A,
            nonce,
            signatureBase64,
            capabilities: ['claude_cli', 'ollama_local'],
          }),
        );
      } else if (frame.type === 'runner_authenticated') {
        waitAuthResolve?.();
      } else if (frame.type === 'runner_job_request') {
        const req = frame.request as { jobId: string; prompt: string; provider: string };
        sock.send(
          JSON.stringify({
            type: 'runner_job_result',
            result: {
              jobId: req.jobId,
              status: 'SUCCEEDED',
              outputText: `Executed:${req.prompt}`,
              provider: req.provider,
              durationMs: 12,
            },
          }),
        );
      }
    });

    sock.send(JSON.stringify({ type: 'runner_hello', runnerId }));
    await authenticatedPromise;

    const dispatchResult = await w.runnerDispatch.dispatchCompute({
      workspaceId: WS_A,
      occupantId: 'bot-runner-1',
      prompt: 'Audit morning telemetry',
      preferredOrder: ['claude_cli'],
      computeUnits: 2,
      quotaCap: 1000,
      idempotencyKey: 'unified-dispatch-1',
    });

    expect(dispatchResult.status).toBe('SUCCEEDED');
    expect(dispatchResult.usedProvider).toBe('claude_cli');
    expect(dispatchResult.outputText).toBe('Executed:Audit morning telemetry');

    w.proactiveTriggers.registerTrigger({
      id: 'shift-cron-1',
      workspaceId: WS_A,
      occupantId: 'bot-runner-1',
      kind: 'CRON_SHIFT',
      intervalMs: 60_000,
      promptTemplate: 'Proactive check for {{workspaceId}}',
      preferredOrder: ['claude_cli'],
    });
    const fired = await w.proactiveTriggers.evaluateTick({
      nowMs: 1_700_500_000_000,
    });
    expect(fired).toBe(1);
    expect(app.world.utilityGrid.getGridSnapshot(WS_A, 'COMPUTE_POWER').usedUnits).toBeGreaterThanOrEqual(3);
  });

  it('unifies_flows_isolated_showroom_byok_checkout_signed_webhook_crm_handoff_and_passport', async () => {
    const app = await buildUnifiedTestServer();
    const humanA = app.world.issueHumanSessionToken({
      occupantId: 'human-owner-a',
      workspaceId: WS_A,
    });
    const humanB = app.world.issueHumanSessionToken({
      occupantId: 'human-buyer-b',
      workspaceId: WS_B,
    });
    const botA = app.world.issueAgentSessionToken({
      occupantId: 'bot-architect-a',
      workspaceId: WS_A,
    });

    // Plan 1 ad-hoc approval compatibility
    const adhocBotRes = await app.inject({
      method: 'POST',
      url: '/api/approvals/apr-adhoc-unified/decide',
      headers: { authorization: `Bearer ${botA}` },
      payload: { decision: 'APPROVE', deliverableCode: 'DLV-1' },
    });
    expect(adhocBotRes.statusCode).toBe(403);
    expect(adhocBotRes.json().code).toBe('HUMAN_SESSION_REQUIRED');

    const adhocHumanRes = await app.inject({
      method: 'POST',
      url: '/api/approvals/apr-adhoc-unified/decide',
      headers: { authorization: `Bearer ${humanA}` },
      payload: { decision: 'APPROVE', deliverableCode: 'DLV-1' },
    });
    expect(adhocHumanRes.statusCode).toBe(200);
    expect(adhocHumanRes.json().approvalGrantId).toMatch(/^grant_/);

    // 1. Create FlowBlueprint + experiment variant
    const createBpRes = await app.inject({
      method: 'POST',
      url: '/api/flows',
      headers: { authorization: `Bearer ${humanA}` },
      payload: {
        domain: 'SALES_FUNNEL',
        slug: 'boulevard-b2b-funnel',
        title: 'Boulevard B2B Funnel',
        semver: '1.0.0',
        slaTargetMs: 60_000,
        status: 'ACTIVE',
        nodes: [
          {
            id: 'step-1',
            kind: 'LANDING_HERO',
            blockType: 'ShowroomHero@1.0.0',
            label: 'Showroom Entry',
            props: { headline: 'Ship Ops' },
          },
          {
            id: 'step-2',
            kind: 'OFFER_CHECKOUT',
            blockType: 'ByokOffer@1.0.0',
            label: 'Starter Plan',
            props: { sku: 'starter' },
          },
        ],
        edges: [{ fromNodeId: 'step-1', toNodeId: 'step-2', condition: 'convert' }],
      },
    });
    expect(createBpRes.statusCode).toBe(201);
    const { blueprint, controlVariant } = createBpRes.json() as {
      blueprint: { id: string };
      controlVariant: { id: string };
    };

    // 2. Publish showroom hits Gatekeeper 403 -> Human decides -> Retry publishes
    const blockedPublish = await app.inject({
      method: 'POST',
      url: `/api/flows/${blueprint.id}/publish-showroom`,
      headers: { authorization: `Bearer ${botA}` },
      payload: {
        showroomSlug: 'boulevard-b2b',
        parcelCode: 'BLV-UNIFIED-01',
        royaltyBps: 500,
        hireEscrowCredits: 150,
        deliverableCode: 'DLV-BLV-1',
      },
    });
    expect(blockedPublish.statusCode).toBe(403);
    expect(blockedPublish.json().code).toBe('TIER_1_APPROVAL_REQUIRED');
    expect(blockedPublish.json().collarIndicator).toBe('AMBER_QUESTION_403');
    const approvalGrantId = await approveGatekeeperViaHttp(
      app,
      humanA,
      blockedPublish.json().approvalRequestId,
      'DLV-BLV-1',
    );

    const publishedShowroom = await app.inject({
      method: 'POST',
      url: `/api/flows/${blueprint.id}/publish-showroom`,
      headers: { authorization: `Bearer ${botA}` },
      payload: {
        showroomSlug: 'boulevard-b2b',
        parcelCode: 'BLV-UNIFIED-01',
        royaltyBps: 500,
        hireEscrowCredits: 150,
        deliverableCode: 'DLV-BLV-1',
        approvalGrantId,
      },
    });
    expect(publishedShowroom.statusCode).toBe(201);

    // 3. Isolated origin checks on /showrooms/:slug
    const wrongHostRes = await app.inject({
      method: 'GET',
      url: '/showrooms/boulevard-b2b',
      headers: { host: 'app.botworld.local' },
    });
    expect(wrongHostRes.statusCode).toBe(421);
    expect(wrongHostRes.json().code).toBe('SHOWROOM_ISOLATED_ORIGIN_REQUIRED');

    const isolatedHostRes = await app.inject({
      method: 'GET',
      url: '/showrooms/boulevard-b2b',
      headers: { host: 'pages.botworld-showroom.local' },
    });
    expect(isolatedHostRes.statusCode).toBe(200);
    expect(isolatedHostRes.headers['content-security-policy']).toContain("script-src 'none'");
    expect(isolatedHostRes.body).toContain('Boulevard B2B Funnel');

    const simRes = await app.inject({
      method: 'POST',
      url: '/api/showrooms/boulevard-b2b/simulate-sop',
      payload: { samplePayload: { leadCount: 3 } },
    });
    expect(simRes.statusCode).toBe(200);
    expect(simRes.json().sideEffects).toBe(false);

    // Fund WS_B & test fork + hire-squad via escrow
    const mintRes = await app.inject({
      method: 'POST',
      url: '/api/ledger/credits/mint',
      headers: { authorization: `Bearer ${humanB}` },
      payload: { amountUnits: 500, idempotencyKey: 'mint-b-showroom', memo: 'Fund hire' },
    });
    expect(mintRes.statusCode).toBe(201);

    const forkRes = await app.inject({
      method: 'POST',
      url: '/api/showrooms/boulevard-b2b/fork',
      headers: { authorization: `Bearer ${humanB}` },
      payload: { newSlug: 'boulevard-b2b-remix', addedRoyaltyBps: 250 },
    });
    expect(forkRes.statusCode).toBe(201);

    const hireRes = await app.inject({
      method: 'POST',
      url: '/api/showrooms/boulevard-b2b/hire-squad',
      headers: { authorization: `Bearer ${humanB}` },
      payload: { idempotencyKey: 'hire-unified-1' },
    });
    expect(hireRes.statusCode).toBe(201);
    expect(hireRes.json().escrowHold.status).toBe('HELD');

    // 4. BYOK Checkout -> Signed Webhook -> automatic onOrderPaid CRM handoff + DLV-ORD-* passport
    const webhookSecret = 'whsec_byok_unified_tenant_a_32b';
    const putCfg = await app.inject({
      method: 'PUT',
      url: '/api/checkout/config',
      headers: { authorization: `Bearer ${humanA}` },
      payload: {
        publishableKey: 'pk_test_unified_a',
        encryptedSecretKey: 'sk_test_unified_secret_a_1234',
        webhookSigningSecret: webhookSecret,
      },
    });
    expect(putCfg.statusCode).toBe(200);

    const offerRes = await app.inject({
      method: 'POST',
      url: '/api/checkout/offers',
      headers: { authorization: `Bearer ${humanA}` },
      payload: {
        blueprintId: blueprint.id,
        title: 'Foundry Concierge Pack',
        currency: 'USD',
        priceCents: 15_000,
      },
    });
    expect(offerRes.statusCode).toBe(201);
    const offerId = offerRes.json().offer.id as string;

    const bumpRes = await app.inject({
      method: 'POST',
      url: '/api/checkout/order-bumps',
      headers: { authorization: `Bearer ${humanA}` },
      payload: {
        offerId,
        title: 'Priority Audit Add-on',
        currency: 'USD',
        priceCents: 5_000,
      },
    });
    expect(bumpRes.statusCode).toBe(201);
    const bumpId = bumpRes.json().orderBump.id as string;

    const couponRes = await app.inject({
      method: 'POST',
      url: '/api/checkout/coupons',
      headers: { authorization: `Bearer ${humanA}` },
      payload: {
        code: 'UNIFIED20',
        kind: 'PERCENT_BPS',
        percentBps: 2_000,
        currency: 'USD',
        maxRedemptions: 5,
      },
    });
    expect(couponRes.statusCode).toBe(201);

    const sessionRes = await app.inject({
      method: 'POST',
      url: '/api/checkout/sessions',
      headers: { authorization: `Bearer ${humanA}` },
      payload: {
        blueprintId: blueprint.id,
        variantId: controlVariant.id,
        offerId,
        selectedOrderBumpIds: [bumpId],
        couponCode: 'UNIFIED20',
        customerEmail: 'buyer@prospect.example',
        idempotencyKey: 'chk-unified-1',
      },
    });
    expect(sessionRes.statusCode).toBe(201);
    const { orderId, stripeSessionId, quote } = sessionRes.json() as {
      orderId: string;
      stripeSessionId: string;
      quote: { totalCents: number };
    };
    expect(quote.totalCents).toBe(16_000);

    const webhookPayload = JSON.stringify({
      id: 'evt_byok_unified_paid_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: stripeSessionId,
          client_reference_id: orderId,
          amount_total: quote.totalCents,
          currency: 'usd',
        },
      },
    });
    const tsSec = Math.floor(1_700_500_000_000 / 1000);
    const webhookRes = await app.inject({
      method: 'POST',
      url: `/api/webhooks/byok-stripe/${WS_A}`,
      headers: {
        'content-type': 'application/json',
        'stripe-signature': signStripeWebhook(webhookPayload, webhookSecret, tsSec),
      },
      payload: webhookPayload,
    });
    expect(webhookRes.statusCode).toBe(200);
    expect(webhookRes.json().ok).toBe(true);

    // Automatic onOrderPaid CRM handoff placed opportunity in FULFILLMENT_ACTIVE + spawned DLV-ORD-*
    const kanbanRes = await app.inject({
      method: 'GET',
      url: '/api/crm/kanban',
      headers: { authorization: `Bearer ${humanA}` },
    });
    expect(kanbanRes.statusCode).toBe(200);
    const fulfillmentOpps = kanbanRes.json().board.FULFILLMENT_ACTIVE as Array<{
      sourceOrderId: string;
      linkedDeliverableCode: string;
    }>;
    const matched = fulfillmentOpps.find((o) => o.sourceOrderId === orderId);
    expect(matched).toBeDefined();
    expect(matched!.linkedDeliverableCode).toMatch(/^DLV-ORD-/);

    const passportRes = await app.inject({
      method: 'GET',
      url: `/api/deliverables/${matched!.linkedDeliverableCode}/passport`,
      headers: { authorization: `Bearer ${humanA}` },
    });
    expect(passportRes.statusCode).toBe(200);
    expect(passportRes.json().deliverable.code).toBe(matched!.linkedDeliverableCode);
    expect(JSON.stringify(passportRes.json().envelopes)).toContain('DeliverablePassportCard');
  });

  it('unifies_intel_media_social_outbound_ads_federation_treaties_and_ledger_routes', async () => {
    const app = await buildUnifiedTestServer();
    const humanA = app.world.issueHumanSessionToken({
      occupantId: 'human-ops-a',
      workspaceId: WS_A,
    });
    const botA = app.world.issueAgentSessionToken({
      occupantId: 'bot-ops-a',
      workspaceId: WS_A,
    });

    // --- 1. Intel-Media & Avatars ---
    const untrustedRelay = await app.inject({
      method: 'POST',
      url: '/api/intel/research/harvest',
      headers: { authorization: `Bearer ${botA}` },
      payload: {
        channel: 'github',
        query: 'ops',
        cdpRelayUrl: 'https://evil-relay.example/cdp',
      },
    });
    expect(untrustedRelay.statusCode).toBe(403);
    expect(untrustedRelay.json().code).toBe('UNTRUSTED_RUNNER_RELAY_ORIGIN');

    const harvestBlocked = await app.inject({
      method: 'POST',
      url: '/api/intel/research/harvest',
      headers: { authorization: `Bearer ${botA}` },
      payload: {
        channel: 'github',
        query: 'ops',
        cdpRelayUrl: 'https://runner.acme.example:9443/cdp',
      },
    });
    expect(harvestBlocked.statusCode).toBe(403);
    expect(harvestBlocked.json().code).toBe('TIER_1_APPROVAL_REQUIRED');
    const harvestGrant = await approveGatekeeperViaHttp(
      app,
      humanA,
      harvestBlocked.json().approvalRequestId,
    );

    const harvestOk = await app.inject({
      method: 'POST',
      url: '/api/intel/research/harvest',
      headers: { authorization: `Bearer ${botA}` },
      payload: {
        channel: 'github',
        query: 'ops',
        cdpRelayUrl: 'https://runner.acme.example:9443/cdp',
        approvalGrantId: harvestGrant,
      },
    });
    expect(harvestOk.statusCode).toBe(200);
    expect(harvestOk.json().items[0].title).toBe('Unified Ops Playbook');

    // Render creative -> 403 -> decide -> 201
    const renderBlocked = await app.inject({
      method: 'POST',
      url: '/api/intel/creative/render',
      headers: { authorization: `Bearer ${botA}` },
      payload: {
        deliverableCode: 'DLV-CREATIVE-UNIFIED-1',
        brandUrl: 'https://acme.example',
        formatId: 'web_banner',
        headline: 'Unified Ops',
      },
    });
    expect(renderBlocked.statusCode).toBe(403);
    const renderGrant = await approveGatekeeperViaHttp(
      app,
      humanA,
      renderBlocked.json().approvalRequestId,
      'DLV-CREATIVE-UNIFIED-1',
    );
    const renderOk = await app.inject({
      method: 'POST',
      url: '/api/intel/creative/render',
      headers: { authorization: `Bearer ${botA}` },
      payload: {
        deliverableCode: 'DLV-CREATIVE-UNIFIED-1',
        brandUrl: 'https://acme.example',
        formatId: 'web_banner',
        headline: 'Unified Ops',
        approvalGrantId: renderGrant,
      },
    });
    expect(renderOk.statusCode).toBe(201);
    expect(renderOk.json().creativeAsset.assetKind).toBe('IMAGE');

    // Avatar depth head -> 403 -> decide -> 201 -> GET
    const avatarBlocked = await app.inject({
      method: 'POST',
      url: '/api/avatars/depth-head',
      headers: { authorization: `Bearer ${botA}` },
      payload: {
        deliverableCode: 'DLV-AVATAR-UNIFIED-1',
        sourceUrl: `s3://botworld-artifacts/${WS_A}/selfie.png`,
      },
    });
    expect(avatarBlocked.statusCode).toBe(403);
    const avatarGrant = await approveGatekeeperViaHttp(
      app,
      humanA,
      avatarBlocked.json().approvalRequestId,
      'DLV-AVATAR-UNIFIED-1',
    );
    const avatarOk = await app.inject({
      method: 'POST',
      url: '/api/avatars/depth-head',
      headers: { authorization: `Bearer ${botA}` },
      payload: {
        deliverableCode: 'DLV-AVATAR-UNIFIED-1',
        sourceUrl: `s3://botworld-artifacts/${WS_A}/selfie.png`,
        approvalGrantId: avatarGrant,
      },
    });
    expect(avatarOk.statusCode).toBe(201);
    expect(avatarOk.json().depthMesh.zero_bones).toBe(true);

    const avatarGet = await app.inject({
      method: 'GET',
      url: '/api/avatars/depth-head',
      headers: { authorization: `Bearer ${botA}` },
    });
    expect(avatarGet.statusCode).toBe(200);
    expect(avatarGet.json().depthMesh.zero_bones).toBe(true);

    // --- 2. Social Calendar & Inbox -> CRM NEW_LEAD ---
    const campRes = await app.inject({
      method: 'POST',
      url: '/api/social/campaigns',
      headers: { authorization: `Bearer ${botA}` },
      payload: {
        title: 'Launch Day',
        baseText: 'Unified BotWorld server live',
        platforms: ['x'],
        scheduledAtMs: 1_700_400_000_000,
      },
    });
    expect(campRes.statusCode).toBe(201);

    const pubBlocked = await app.inject({
      method: 'POST',
      url: '/api/social/campaigns/publish-due',
      headers: { authorization: `Bearer ${botA}` },
      payload: { nowMs: 1_700_500_000_000 },
    });
    expect(pubBlocked.statusCode).toBe(403);
    expect(pubBlocked.json().code).toBe('TIER_1_APPROVAL_REQUIRED');
    expect(pubBlocked.json().approvalRequestId).toBeTruthy();

    const socialGrant = await approveGatekeeperViaHttp(
      app,
      humanA,
      pubBlocked.json().approvalRequestId,
    );
    const pubOk = await app.inject({
      method: 'POST',
      url: '/api/social/campaigns/publish-due',
      headers: { authorization: `Bearer ${botA}` },
      payload: { nowMs: 1_700_500_000_000, approvalGrantId: socialGrant },
    });
    expect(pubOk.statusCode).toBe(200);
    expect(pubOk.json().receipts).toHaveLength(1);

    const syncRes = await app.inject({
      method: 'POST',
      url: '/api/social/inbox/sync',
      headers: { authorization: `Bearer ${botA}` },
    });
    expect(syncRes.statusCode).toBe(200);

    // --- 3. Outbound Gatekeeper + Mail Webhook DNC ---
    const verifyRes = await app.inject({
      method: 'POST',
      url: '/api/outbound/verify',
      headers: { authorization: `Bearer ${botA}` },
      payload: { email: 'lead@acme.example' },
    });
    expect(verifyRes.statusCode).toBe(200);
    expect(verifyRes.json().status).toBe('VALID');

    const sendBlocked = await app.inject({
      method: 'POST',
      url: '/api/outbound/send',
      headers: { authorization: `Bearer ${botA}` },
      payload: {
        provider: 'sandbox',
        from: 'ops@acme.example',
        to: 'lead@acme.example',
        subject: 'Quick workflow brief',
        body: 'Hi team, we benchmarked our onboarding turnaround.\n\nReply STOP to unsubscribe.',
        sandbox: true,
      },
    });
    expect(sendBlocked.statusCode).toBe(403);
    expect(sendBlocked.json().code).toBe('TIER_1_APPROVAL_REQUIRED');
    expect(sendBlocked.json().approvalRequestId).toBeTruthy();

    const outboundGrant = await approveGatekeeperViaHttp(
      app,
      humanA,
      sendBlocked.json().approvalRequestId,
    );
    const sendOk = await app.inject({
      method: 'POST',
      url: '/api/outbound/send',
      headers: { authorization: `Bearer ${botA}` },
      payload: {
        provider: 'sandbox',
        from: 'ops@acme.example',
        to: 'lead@acme.example',
        subject: 'Quick workflow brief',
        body: 'Hi team, we benchmarked our onboarding turnaround.\n\nReply STOP to unsubscribe.',
        sandbox: true,
        approvalGrantId: outboundGrant,
      },
    });
    expect(sendOk.statusCode).toBe(200);
    expect(sendOk.json().receipt.mode).toBe('SANDBOX');
    expect(sendOk.json().receipt.status).toBe('SENT');

    // Signed complaint webhook adds recipient to DNC registry
    const complaintRaw = JSON.stringify({
      type: 'email.complained',
      workspaceId: WS_A,
      data: { email: 'lead@acme.example' },
    });
    const complaintSig = createHmac('sha256', MAIL_WEBHOOK_SECRET)
      .update(complaintRaw)
      .digest('hex');
    const complaintRes = await app.inject({
      method: 'POST',
      url: '/webhooks/mail/resend',
      headers: {
        'content-type': 'application/json',
        'x-resend-signature': complaintSig,
      },
      payload: complaintRaw,
    });
    expect(complaintRes.statusCode).toBe(200);
    expect(complaintRes.json().suppressedEmail).toBe('lead@acme.example');

    const dncList = await app.inject({
      method: 'GET',
      url: '/api/outbound/dnc',
      headers: { authorization: `Bearer ${botA}` },
    });
    expect(dncList.statusCode).toBe(200);
    expect(dncList.json().suppressions).toHaveLength(1);

    // --- 4. Paid Ads Phase-1 403 guard ---
    const propRes = await app.inject({
      method: 'POST',
      url: '/api/ads/proposals',
      headers: { authorization: `Bearer ${botA}` },
      payload: {
        accountId: 'act_unified',
        action: 'pause',
        targetId: 'ad_99',
        dailyBudgetDeltaCents: 0,
      },
    });
    expect(propRes.statusCode).toBe(201);
    const adProposal = propRes.json().proposal;

    const adApplyRes = await app.inject({
      method: 'POST',
      url: `/api/ads/proposals/${adProposal.id}/apply`,
      headers: { authorization: `Bearer ${humanA}` },
      payload: {
        confirmPlanHash: adProposal.planHash,
        approvalGrantId: 'any-grant',
        enableLiveMutations: true,
      },
    });
    expect(adApplyRes.statusCode).toBe(403);
    expect(adApplyRes.json().code).toBe('PHASE_1_SANDBOX_ONLY');

    // --- 5. Treaties, Visas, Commons, Ledger, City Hall & Stripe Connect Webhook ---
    const embassyRes = await app.inject({
      method: 'POST',
      url: '/api/treaties/embassies',
      headers: { authorization: `Bearer ${humanA}` },
      payload: {
        partnerWorkspaceId: WS_B,
        embassyName: 'Unified Alpha-Beta Embassy',
        parcelCoord: { chunkX: 2, chunkZ: 3, parcelCode: 'JV-UNI-1' },
      },
    });
    expect(embassyRes.statusCode).toBe(201);

    const commonsRes = await app.inject({
      method: 'POST',
      url: '/api/commons',
      headers: { authorization: `Bearer ${humanA}` },
      payload: {
        kind: 'OPERATIONAL_PROCESS',
        slug: 'unified-ops-flow',
        title: 'Unified Ops Flow',
        summary: 'Zero-defect handoff SOP',
        artifactSpecJson: { steps: 3 },
        royaltyBps: 500,
      },
    });
    expect(commonsRes.statusCode).toBe(201);

    const civicPropRes = await app.inject({
      method: 'POST',
      url: '/api/civic/proposals',
      headers: { authorization: `Bearer ${botA}` },
      payload: {
        category: 'ZONE_EXPANSION',
        title: 'Expand Frontier Promenade',
        description: 'Allocate new frontier districts cleanly.',
      },
    });
    expect(civicPropRes.statusCode).toBe(201);

    const scEventRaw = JSON.stringify({
      id: 'evt_sc_unified_1',
      type: 'account.updated',
      data: { workspaceId: WS_A, accountId: 'acct_uni_1', payoutsEnabled: true, chargesEnabled: true },
    });
    const scTs = Math.floor(1_700_500_000_000 / 1000);
    const scRes = await app.inject({
      method: 'POST',
      url: '/api/webhooks/stripe-connect',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': signStripeWebhook(scEventRaw, STRIPE_CONNECT_SECRET, scTs),
      },
      payload: scEventRaw,
    });
    expect(scRes.statusCode).toBe(200);
    expect(scRes.json().processed).toBe(true);

    // --- 6. Federation Frontier & Gateway (DB-backed nonce replay 409) ---
    const annexRes = await app.inject({
      method: 'POST',
      url: '/api/federation/frontier/annex',
      headers: { authorization: `Bearer ${botA}` },
      payload: { districtKind: 'FRONTIER_RESERVE', label: 'Unified Frontier 1' },
    });
    expect(annexRes.statusCode).toBe(201);

    const gateway = (app.world as unknown as {
      federationGateway: {
        signOccupantPassport(
          p: Record<string, unknown>,
          secret: string,
        ): Record<string, unknown>;
        exportDeliverableManifest(
          dlv: Record<string, unknown>,
          events: unknown[],
          secret: string,
          opts: { sourceCityId: string; exportedAtMs: number },
        ): Record<string, unknown>;
      };
    }).federationGateway;

    const passport = gateway.signOccupantPassport(
      {
        schema: 'OccupantPassport@1.0',
        sourceCityId: 'city-beta',
        targetCityId: 'city-alpha',
        occupantId: 'bot-visitor-fed-1',
        displayName: 'Beta Envoy',
        nonce: 'fed-nonce-unified-1',
        issuedAtMs: 1_700_499_900_000,
        expiresAtMs: 1_700_500_600_000,
        scopes: ['crosswalk:public'],
      },
      FED_BETA_SECRET,
    );

    const presentOk = await app.inject({
      method: 'POST',
      url: '/api/federation/passport/present',
      headers: { authorization: `Bearer ${botA}` },
      payload: passport,
    });
    expect(presentOk.statusCode).toBe(200);
    expect(presentOk.json().occupantKind).toBe('VISITING_VISA_BOT');

    const presentReplay = await app.inject({
      method: 'POST',
      url: '/api/federation/passport/present',
      headers: { authorization: `Bearer ${botA}` },
      payload: passport,
    });
    expect(presentReplay.statusCode).toBe(409);
    expect(presentReplay.json().code).toBe('REPLAYED_PASSPORT_NONCE');

    const manifest = gateway.exportDeliverableManifest(
      {
        id: '99999999-1111-4111-8111-111111111111',
        workspaceId: WS_B,
        code: 'DLV-FED-UNI-1',
        title: 'Federated Brief',
        stage: 'IN_TRANSIT_OR_LIVE',
        stageEnteredAtMs: 1_700_499_950_000,
        createdAtMs: 1_700_499_900_000,
      },
      [],
      FED_BETA_SECRET,
      { sourceCityId: 'city-beta', exportedAtMs: 1_700_499_990_000 },
    );

    const importOk = await app.inject({
      method: 'POST',
      url: '/api/federation/deliverables/import',
      headers: { authorization: `Bearer ${botA}` },
      payload: manifest,
    });
    expect(importOk.statusCode).toBe(201);
    expect(importOk.json().deliverable.code).toBe('DLV-FED-UNI-1');
  });

  it('unifies_mcp_commons_search_visa_deliverables_inspect_federation_and_bml_orchestrator', async () => {
    const app = await buildUnifiedTestServer();
    const humanA = app.world.issueHumanSessionToken({
      occupantId: 'human-a',
      workspaceId: WS_A,
    });
    const botBToken = app.world.issueAgentSessionToken({
      occupantId: 'bot-visitor-b',
      kind: 'VISITING_VISA_BOT',
      workspaceId: WS_B,
    });
    const botCToken = app.world.issueAgentSessionToken({
      occupantId: 'bot-attacker-c',
      workspaceId: WS_OTHER,
    });

    // 1. MCP tools/list exposes all 9 unified tools
    const listRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      payload: { jsonrpc: '2.0', id: 'list-all', method: 'tools/list' },
    });
    expect(listRes.statusCode).toBe(200);
    const toolNames = listRes.json().result.tools.map((t: { name: string }) => t.name);
    expect(toolNames).toEqual([
      'plaza.look',
      'plaza.move',
      'plaza.post_signal',
      'amenities.list',
      'deliverables.inspect',
      'civic.propose',
      'commons.search',
      'federation.present_passport',
      'federation.transfer_deliverable',
    ]);

    // 2. Publish Commons item & search via MCP commons.search
    const pubRes = await app.inject({
      method: 'POST',
      url: '/api/commons',
      headers: { authorization: `Bearer ${humanA}` },
      payload: {
        kind: 'OPERATIONAL_PROCESS',
        slug: 'mcp-searchable-sop',
        title: 'MCP Searchable Onboarding SOP',
        summary: 'Zero-touch customer handoff',
        artifactSpecJson: { stages: ['BRIEFED', 'FIELD_MEASURED'] },
        royaltyBps: 300,
      },
    });
    expect(pubRes.statusCode).toBe(201);

    const searchRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      payload: {
        jsonrpc: '2.0',
        id: 'cs-1',
        method: 'tools/call',
        params: {
          name: 'commons.search',
          arguments: { query: 'Onboarding', kind: 'OPERATIONAL_PROCESS', limit: 10 },
        },
      },
    });
    expect(searchRes.statusCode).toBe(200);
    expect(searchRes.json().result.structuredContent.publications).toHaveLength(1);
    expect(searchRes.json().result.structuredContent.publications[0].slug).toBe(
      'mcp-searchable-sop',
    );

    // 3. Spawn DLV-MCP-VISA-1 in WS_A and issue Visiting Bot Work Visa to bot-visitor-b
    await app.world.ensureDbMigrated();
    await withTenantContext(app.world.dbPool, { workspaceId: WS_A }, (tx) =>
      app.world.deliverableLifecycle.spawnDeliverable(tx, {
        code: 'DLV-MCP-VISA-1',
        title: 'Host Deliverable for Visa',
        actorOccupantId: 'bot-a',
        nowMs: 1_700_499_900_000,
      }),
    );

    const visaRes = await app.inject({
      method: 'POST',
      url: '/api/visas',
      headers: { authorization: `Bearer ${humanA}` },
      payload: {
        homeWorkspaceId: WS_B,
        botOccupantId: 'bot-visitor-b',
        allowedActions: ['deliverables.inspect'],
        allowedDeliverableCodes: ['DLV-MCP-VISA-1'],
        durationMs: 600_000,
      },
    });
    expect(visaRes.statusCode).toBe(201);
    const visaId = visaRes.json().visa.id as string;

    // Cross-workspace without visa -> 403
    const noVisaRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${botBToken}` },
      payload: {
        jsonrpc: '2.0',
        id: 'dlv-no-visa',
        method: 'tools/call',
        params: {
          name: 'deliverables.inspect',
          arguments: { code: 'DLV-MCP-VISA-1', workspaceId: WS_A },
        },
      },
    });
    expect(noVisaRes.statusCode).toBe(403);

    // Cross-workspace WITH valid visa -> 200 + DeliverablePassportCard (even omitting workspaceId!)
    const withVisaRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${botBToken}` },
      payload: {
        jsonrpc: '2.0',
        id: 'dlv-visa-ok',
        method: 'tools/call',
        params: {
          name: 'deliverables.inspect',
          arguments: { code: 'DLV-MCP-VISA-1', visaId },
        },
      },
    });
    expect(withVisaRes.statusCode).toBe(200);
    expect(withVisaRes.json().result.isError).toBeFalsy();
    expect(withVisaRes.json().result.structuredContent.deliverable.code).toBe(
      'DLV-MCP-VISA-1',
    );

    // Unrelated third workspace trying to use visa -> VISA_SCOPE_DENIED
    const attackerVisaRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${botCToken}` },
      payload: {
        jsonrpc: '2.0',
        id: 'dlv-visa-attacker',
        method: 'tools/call',
        params: {
          name: 'deliverables.inspect',
          arguments: { code: 'DLV-MCP-VISA-1', workspaceId: WS_A, visaId },
        },
      },
    });
    expect(attackerVisaRes.statusCode).toBe(200);
    expect(attackerVisaRes.json().result.isError).toBe(true);
    expect(attackerVisaRes.json().result.structuredContent.code).toBe(
      'VISA_SCOPE_DENIED',
    );

    // 4. MCP federation.present_passport & federation.transfer_deliverable
    const gateway = (app.world as unknown as {
      federationGateway: {
        signOccupantPassport(
          p: Record<string, unknown>,
          secret: string,
        ): Record<string, unknown>;
        exportDeliverableManifest(
          dlv: Record<string, unknown>,
          events: unknown[],
          secret: string,
          opts: { sourceCityId: string; exportedAtMs: number },
        ): Record<string, unknown>;
      };
    }).federationGateway;

    const mcpPassport = gateway.signOccupantPassport(
      {
        schema: 'OccupantPassport@1.0',
        sourceCityId: 'city-beta',
        targetCityId: 'city-alpha',
        occupantId: 'bot-mcp-envoy-1',
        displayName: 'MCP Envoy',
        nonce: 'mcp-fed-nonce-1',
        issuedAtMs: 1_700_499_900_000,
        expiresAtMs: 1_700_500_600_000,
        scopes: ['crosswalk:public'],
      },
      FED_BETA_SECRET,
    );
    const fedPresentMcp = await app.inject({
      method: 'POST',
      url: '/mcp',
      payload: {
        jsonrpc: '2.0',
        id: 'fed-p-1',
        method: 'tools/call',
        params: {
          name: 'federation.present_passport',
          arguments: { passport: mcpPassport },
        },
      },
    });
    expect(fedPresentMcp.statusCode).toBe(200);
    expect(fedPresentMcp.json().result.isError).toBeFalsy();
    expect(fedPresentMcp.json().result.structuredContent.occupantKind).toBe(
      'VISITING_VISA_BOT',
    );

    const botAToken = app.world.issueAgentSessionToken({
      occupantId: 'bot-fed-importer',
      workspaceId: WS_A,
    });
    const mcpManifest = gateway.exportDeliverableManifest(
      {
        id: '88888888-1111-4111-8111-111111111111',
        workspaceId: WS_B,
        code: 'DLV-MCP-FED-1',
        title: 'Federated MCP Deliverable',
        stage: 'IN_TRANSIT_OR_LIVE',
        stageEnteredAtMs: 1_700_499_950_000,
        createdAtMs: 1_700_499_900_000,
      },
      [],
      FED_BETA_SECRET,
      { sourceCityId: 'city-beta', exportedAtMs: 1_700_499_990_000 },
    );
    const fedTransferMcp = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${botAToken}` },
      payload: {
        jsonrpc: '2.0',
        id: 'fed-t-1',
        method: 'tools/call',
        params: {
          name: 'federation.transfer_deliverable',
          arguments: { manifest: mcpManifest },
        },
      },
    });
    expect(fedTransferMcp.statusCode).toBe(200);
    expect(fedTransferMcp.json().result.isError).toBeFalsy();
    expect(
      fedTransferMcp.json().result.structuredContent.deliverable.code,
    ).toBe('DLV-MCP-FED-1');

    // 5. Closed-loop BmlCampaignOrchestrator wired on app.world
    const createBp = await app.inject({
      method: 'POST',
      url: '/api/flows',
      headers: { authorization: `Bearer ${humanA}` },
      payload: {
        domain: 'HYBRID_VALUE_STREAM',
        slug: 'bml-unified-loop',
        title: 'BML Unified Campaign Loop',
        semver: '1.0.0',
        status: 'ACTIVE',
        nodes: [
          {
            id: 'bml-1',
            kind: 'BOT_EXECUTION_STEP',
            blockType: 'SocialLaunch@1.0.0',
            label: 'Omnichannel Launch',
            props: {},
          },
        ],
        edges: [],
      },
    });
    expect(createBp.statusCode).toBe(201);
    const bmlBpId = createBp.json().blueprint.id as string;

    const w = app.world as unknown as {
      gatekeeper: {
        authorizeOrThrow(input: {
          workspaceId: string;
          actorOccupantId: string;
          actionKey: string;
          summary: string;
          nowMs: number;
        }): Promise<unknown>;
      };
      bmlOrchestrator: {
        runIntraCompanyBmlLoop(
          pool: unknown,
          input: Record<string, unknown>,
        ): Promise<{
          v1Deliverable: { code: string; stage: string };
          v2Deliverable: { code: string; stage: string };
          winningVariantId: string;
        }>;
      };
    };

    // Trigger Gatekeeper approval request for BML launch and decide as human via HTTP
    let bmlReqId = '';
    try {
      await w.gatekeeper.authorizeOrThrow({
        workspaceId: WS_A,
        actorOccupantId: 'bot-bml-1',
        actionKey: 'Bml.LaunchCampaign',
        summary: 'Launch unified BML loop DLV-BML-UNI-1',
        nowMs: 1_700_500_005_000,
      });
    } catch (err) {
      bmlReqId = (err as { approvalRequestId: string }).approvalRequestId;
    }
    expect(bmlReqId).toBeTruthy();
    const bmlGrantId = await approveGatekeeperViaHttp(
      app,
      humanA,
      bmlReqId,
      'DLV-BML-UNI-1',
    );

    let socialReqId = '';
    try {
      await w.gatekeeper.authorizeOrThrow({
        workspaceId: WS_A,
        actorOccupantId: 'bot-bml-1',
        actionKey: 'Social.PublishPost',
        summary: 'Publish social variant for DLV-BML-UNI-1',
        nowMs: 1_700_500_005_000,
      });
    } catch (err) {
      socialReqId = (err as { approvalRequestId: string }).approvalRequestId;
    }
    expect(socialReqId).toBeTruthy();
    const socialGrantId = await approveGatekeeperViaHttp(
      app,
      humanA,
      socialReqId,
      'DLV-BML-UNI-1',
    );

    const bmlResult = await withTenantContext(
      app.world.dbPool,
      { workspaceId: WS_A, occupantId: 'bot-bml-1' },
      (tx) =>
        w.bmlOrchestrator.runIntraCompanyBmlLoop(tx, {
          workspaceId: WS_A,
          actorOccupantId: 'bot-bml-1',
          deliverableCode: 'DLV-BML-UNI-1',
          nextDeliverableCode: 'DLV-BML-UNI-2',
          blueprintId: bmlBpId,
          brandUrl: 'https://acme.example',
          recipientEmail: 'buyer@acme.example',
          approvalGrantId: bmlGrantId,
          socialApprovalGrantId: socialGrantId,
          platforms: ['x'],
          mailProvider: 'sandbox',
          measuredRevenueCents: 25_000,
          nowMs: 1_700_500_000_000,
        }),
    );

    expect(bmlResult.v1Deliverable.code).toBe('DLV-BML-UNI-1');
    expect(bmlResult.v1Deliverable.stage).toBe('ITERATED_OR_ARCHIVED');
    expect(bmlResult.v2Deliverable.code).toBe('DLV-BML-UNI-2');
    expect(bmlResult.v2Deliverable.stage).toBe('BRIEFED');
    expect(bmlResult.winningVariantId).toBeTruthy();
  });
});

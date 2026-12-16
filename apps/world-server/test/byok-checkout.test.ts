import { createHmac } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CheckoutRepo,
  createDbPool,
  FlowsRepo,
  runMigrations,
  withTenantContext,
} from '@botworld/db';
import {
  decryptByokSecretKey,
  encryptByokSecretKey,
  LiveByokStripeHttpAdapter,
  SandboxLoopbackByokStripeAdapter,
  STRIPE_CHECKOUT_SESSIONS_ENDPOINT,
} from '../src/checkout/byok-stripe-adapters.js';
import {
  ByokStripeCheckoutService,
  InvalidCouponOrCheckoutError,
} from '../src/checkout/byok-stripe-checkout-service.js';
import {
  issueAgentSessionToken,
  issueHumanSessionToken,
} from '../src/routes/approvals.js';
import { registerByokCheckoutRoutes } from '../src/routes/byok-checkout.js';

describe('Clean-Room Non-Custodial BYOK Stripe Checkout, Order Bumps & Coupons', () => {
  const pool = createDbPool('pglite://memory');
  const service = new ByokStripeCheckoutService(new SandboxLoopbackByokStripeAdapter());
  const wsId = '16161111-1111-4111-8111-111111111111';
  const wsOther = '16162222-2222-4222-8222-222222222222';
  const signingSecret = 'byok-checkout-test-signing-secret-32b';

  beforeAll(async () => {
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  async function seedBlueprintAndVariant(
    workspaceId: string,
    slug: string,
  ): Promise<{ blueprintId: string; variantId: string }> {
    return withTenantContext(pool, { workspaceId }, async (tx) => {
      const bp = await FlowsRepo.insertBlueprint(tx, {
        workspaceId,
        domain: 'HYBRID_VALUE_STREAM',
        slug,
        title: `Blueprint ${slug}`,
        semver: '1.0.0',
        nodes: [
          {
            id: 'c1',
            kind: 'OFFER_CHECKOUT',
            blockType: 'Checkout@1.0.0',
            label: 'Checkout',
            props: {},
          },
        ],
        edges: [],
        nowMs: 1_000,
      });
      const variant = await FlowsRepo.insertVariant(tx, {
        blueprintId: bp.id,
        name: 'Control',
        nodesOverride: bp.nodes,
        edgesOverride: [],
        trafficWeightBps: 10_000,
        nowMs: 1_000,
      });
      return { blueprintId: bp.id, variantId: variant.id };
    });
  }

  it('ignores_client_tampered_prices_enforces_coupon_rules_and_verifies_tenant_BYOK_webhooks_once', async () => {
    let orderId = '';
    const webhookSecret = 'whsec_byok_tenant_cleanroom';

    await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      await CheckoutRepo.upsertByokStripeConfig(tx, {
        workspaceId: wsId,
        publishableKey: 'pk_test_tenant',
        encryptedSecretKey: 'enc:sk_test_tenant',
        webhookSigningSecret: webhookSecret,
      });
      const bp = await FlowsRepo.insertBlueprint(tx, {
        workspaceId: wsId,
        domain: 'HYBRID_VALUE_STREAM',
        slug: 'productized-audit-stream',
        title: '48h Productized Growth Audit',
        semver: '1.0.0',
        nodes: [
          {
            id: 'c1',
            kind: 'OFFER_CHECKOUT',
            blockType: 'Checkout@1.0.0',
            label: 'Checkout',
            props: {},
          },
        ],
        edges: [],
        nowMs: 1_000,
      });
      const varA = await FlowsRepo.insertVariant(tx, {
        blueprintId: bp.id,
        name: 'Control',
        nodesOverride: bp.nodes,
        edgesOverride: [],
        trafficWeightBps: 10_000,
        nowMs: 1_000,
      });

      const offer = await CheckoutRepo.insertOffer(tx, {
        workspaceId: wsId,
        blueprintId: bp.id,
        title: 'Core 48h Audit',
        currency: 'USD',
        priceCents: 20_000, // $200.00
      });
      const bump = await CheckoutRepo.insertOrderBump(tx, {
        workspaceId: wsId,
        offerId: offer.id,
        title: 'Add 9:16 Video Hook Pack',
        currency: 'USD',
        priceCents: 5_000, // $50.00
      });
      await CheckoutRepo.insertCoupon(tx, {
        workspaceId: wsId,
        code: 'LAUNCH20',
        kind: 'PERCENT_BPS',
        percentBps: 2_000, // 20% off
        currency: 'USD',
        maxRedemptions: 10,
        expiresAtMs: 50_000,
      });
      await CheckoutRepo.insertCoupon(tx, {
        workspaceId: wsId,
        code: 'EXPIRED50',
        kind: 'FIXED_CENTS',
        fixedOffCents: 5_000,
        currency: 'USD',
        maxRedemptions: 10,
        expiresAtMs: 5_000,
      });

      // Expired coupon must throw InvalidCouponOrCheckoutError
      await expect(
        service.computeServerCheckoutQuote(tx, {
          offerId: offer.id,
          selectedOrderBumpIds: [bump.id],
          couponCode: 'EXPIRED50',
          nowMs: 10_000,
        }),
      ).rejects.toThrow(InvalidCouponOrCheckoutError);

      // Fixed coupon exceeding cart value clamps totalCents to 0 (never negative)
      await CheckoutRepo.insertCoupon(tx, {
        workspaceId: wsId,
        code: 'COMP500',
        kind: 'FIXED_CENTS',
        fixedOffCents: 50_000,
        currency: 'USD',
        maxRedemptions: 5,
        expiresAtMs: 50_000,
      });
      const zeroClamped = await service.computeServerCheckoutQuote(tx, {
        offerId: offer.id,
        selectedOrderBumpIds: [],
        couponCode: 'COMP500',
        nowMs: 10_000,
      });
      expect(zeroClamped.discountCents).toBe(20_000);
      expect(zeroClamped.totalCents).toBe(0);

      // Client tries to tamper price down to 1 cent -> ignored; server computes ($200 + $50) * 0.80 = $200 (20_000 cents)
      const session = await service.createCheckoutSession(tx, {
        workspaceId: wsId,
        blueprintId: bp.id,
        variantId: varA.id,
        offerId: offer.id,
        selectedOrderBumpIds: [bump.id],
        couponCode: 'LAUNCH20',
        customerEmail: 'buyer@acme.example',
        clientTamperedPriceCents: 1,
        idempotencyKey: 'chk-sess-1',
        nowMs: 10_000,
      });
      expect(session.quote.subtotalCents).toBe(20_000);
      expect(session.quote.bumpsTotalCents).toBe(5_000);
      expect(session.quote.discountCents).toBe(5_000);
      expect(session.quote.totalCents).toBe(20_000);
      expect(session.stripeSessionId).toMatch(/^cs_sbx_/);
      expect(session.checkoutUrl).toContain(session.stripeSessionId);
      orderId = session.orderId;
    });

    const ts = 1_700_100_000;
    const rawBody = JSON.stringify({
      id: 'evt_byok_paid_1',
      type: 'checkout.session.completed',
      data: { orderId, amountTotalCents: 20_000 },
    });
    const sig = createHmac('sha256', webhookSecret).update(`${ts}.${rawBody}`).digest('hex');

    const first = await service.verifyAndRecordByokWebhook(pool, {
      workspaceId: wsId,
      rawBody,
      signatureHeader: `t=${ts},v1=${sig}`,
      nowSec: ts + 5,
    });
    const duplicate = await service.verifyAndRecordByokWebhook(pool, {
      workspaceId: wsId,
      rawBody,
      signatureHeader: `t=${ts},v1=${sig}`,
      nowSec: ts + 6,
    });
    expect(first.orderId).toBe(orderId);
    expect(first.alreadyProcessed).toBe(false);
    expect(first.paidTotalCents).toBe(20_000);
    expect(duplicate.orderId).toBe(orderId);
    expect(duplicate.alreadyProcessed).toBe(true);
    expect(duplicate.paidTotalCents).toBe(20_000);

    const paidOrder = await withTenantContext(pool, { workspaceId: wsId }, (tx) =>
      CheckoutRepo.getCheckoutOrderById(tx, orderId),
    );
    expect(paidOrder?.status).toBe('PAID');
  });

  it('rejects_cross_offer_and_mismatched_currency_bumps_exhausted_invalid_and_wrong_currency_coupons', async () => {
    const { blueprintId, variantId } = await seedBlueprintAndVariant(
      wsId,
      'validation-rules-stream',
    );

    await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      const offerUsd = await CheckoutRepo.insertOffer(tx, {
        workspaceId: wsId,
        blueprintId,
        title: 'USD Offer',
        currency: 'USD',
        priceCents: 10_000,
      });
      const offerOther = await CheckoutRepo.insertOffer(tx, {
        workspaceId: wsId,
        blueprintId,
        title: 'Other USD Offer',
        currency: 'USD',
        priceCents: 15_000,
      });
      const crossOfferBump = await CheckoutRepo.insertOrderBump(tx, {
        workspaceId: wsId,
        offerId: offerOther.id,
        title: 'Bump For Offer B',
        currency: 'USD',
        priceCents: 2_000,
      });
      const eurBump = await CheckoutRepo.insertOrderBump(tx, {
        workspaceId: wsId,
        offerId: offerUsd.id,
        title: 'EUR Mismatched Bump',
        currency: 'EUR',
        priceCents: 3_000,
      });
      const validUsdBump = await CheckoutRepo.insertOrderBump(tx, {
        workspaceId: wsId,
        offerId: offerUsd.id,
        title: 'Valid USD Bump',
        currency: 'USD',
        priceCents: 2_500,
      });

      // Cross-offer bump rejected
      await expect(
        service.computeServerCheckoutQuote(tx, {
          offerId: offerUsd.id,
          selectedOrderBumpIds: [crossOfferBump.id],
          nowMs: 10_000,
        }),
      ).rejects.toThrow(InvalidCouponOrCheckoutError);

      // Mismatched-currency bump rejected
      await expect(
        service.computeServerCheckoutQuote(tx, {
          offerId: offerUsd.id,
          selectedOrderBumpIds: [eurBump.id],
          nowMs: 10_000,
        }),
      ).rejects.toThrow(InvalidCouponOrCheckoutError);

      // Duplicate order bump ID rejected
      await expect(
        service.computeServerCheckoutQuote(tx, {
          offerId: offerUsd.id,
          selectedOrderBumpIds: [validUsdBump.id, validUsdBump.id],
          nowMs: 10_000,
        }),
      ).rejects.toThrow(InvalidCouponOrCheckoutError);

      // Nonexistent bump ID rejected
      await expect(
        service.computeServerCheckoutQuote(tx, {
          offerId: offerUsd.id,
          selectedOrderBumpIds: ['99999999-9999-4999-8999-999999999999'],
          nowMs: 10_000,
        }),
      ).rejects.toThrow(InvalidCouponOrCheckoutError);

      // Wrong-currency fixed coupon rejected
      await CheckoutRepo.insertCoupon(tx, {
        workspaceId: wsId,
        code: 'EUR50OFF',
        kind: 'FIXED_CENTS',
        fixedOffCents: 5_000,
        currency: 'EUR',
        maxRedemptions: 5,
      });
      await expect(
        service.computeServerCheckoutQuote(tx, {
          offerId: offerUsd.id,
          selectedOrderBumpIds: [],
          couponCode: 'EUR50OFF',
          nowMs: 10_000,
        }),
      ).rejects.toThrow(InvalidCouponOrCheckoutError);

      // Missing percentBps on PERCENT_BPS coupon rejected
      await CheckoutRepo.insertCoupon(tx, {
        workspaceId: wsId,
        code: 'BROKEN_PCT',
        kind: 'PERCENT_BPS',
        currency: 'USD',
        maxRedemptions: 5,
      });
      await expect(
        service.computeServerCheckoutQuote(tx, {
          offerId: offerUsd.id,
          selectedOrderBumpIds: [],
          couponCode: 'BROKEN_PCT',
          nowMs: 10_000,
        }),
      ).rejects.toThrow(InvalidCouponOrCheckoutError);

      // Missing fixedOffCents on FIXED_CENTS coupon rejected
      await CheckoutRepo.insertCoupon(tx, {
        workspaceId: wsId,
        code: 'BROKEN_FIX',
        kind: 'FIXED_CENTS',
        currency: 'USD',
        maxRedemptions: 5,
      });
      await expect(
        service.computeServerCheckoutQuote(tx, {
          offerId: offerUsd.id,
          selectedOrderBumpIds: [],
          couponCode: 'BROKEN_FIX',
          nowMs: 10_000,
        }),
      ).rejects.toThrow(InvalidCouponOrCheckoutError);

      // Exhausted maxRedemptions coupon rejected
      await CheckoutRepo.insertCoupon(tx, {
        workspaceId: wsId,
        code: 'SINGLEUSE',
        kind: 'PERCENT_BPS',
        percentBps: 1_000,
        currency: 'USD',
        maxRedemptions: 1,
      });

      const firstSession = await service.createCheckoutSession(tx, {
        workspaceId: wsId,
        blueprintId,
        variantId,
        offerId: offerUsd.id,
        selectedOrderBumpIds: [validUsdBump.id],
        couponCode: 'SINGLEUSE',
        customerEmail: 'first@acme.example',
        idempotencyKey: 'singleuse-1',
        nowMs: 10_000,
      });
      expect(firstSession.quote.totalCents).toBe(11_250);

      // Idempotent retry with SAME idempotencyKey returns existing session without double-redeeming!
      const idempotentRetry = await service.createCheckoutSession(tx, {
        workspaceId: wsId,
        blueprintId,
        variantId,
        offerId: offerUsd.id,
        selectedOrderBumpIds: [validUsdBump.id],
        couponCode: 'SINGLEUSE',
        customerEmail: 'first@acme.example',
        idempotencyKey: 'singleuse-1',
        nowMs: 10_100,
      });
      expect(idempotentRetry.orderId).toBe(firstSession.orderId);
      expect(idempotentRetry.stripeSessionId).toBe(firstSession.stripeSessionId);
      expect(idempotentRetry.quote).toEqual(firstSession.quote);

      // Even across a cold service instance (cache miss), idempotent retry still returns existing order without failing
      const freshService = new ByokStripeCheckoutService(new SandboxLoopbackByokStripeAdapter());
      const crossInstanceRetry = await freshService.createCheckoutSession(tx, {
        workspaceId: wsId,
        blueprintId,
        variantId,
        offerId: offerUsd.id,
        selectedOrderBumpIds: [validUsdBump.id],
        couponCode: 'SINGLEUSE',
        customerEmail: 'first@acme.example',
        idempotencyKey: 'singleuse-1',
        nowMs: 10_200,
      });
      expect(crossInstanceRetry.orderId).toBe(firstSession.orderId);
      expect(crossInstanceRetry.stripeSessionId).toBe(firstSession.stripeSessionId);
      expect(crossInstanceRetry.quote.totalCents).toBe(11_250);

      const couponAfterRetry = await CheckoutRepo.getCouponByCode(tx, 'SINGLEUSE');
      expect(couponAfterRetry?.redemptionCount).toBe(1);

      // A DIFFERENT checkout attempt using the now-exhausted coupon fails
      await expect(
        service.computeServerCheckoutQuote(tx, {
          offerId: offerUsd.id,
          selectedOrderBumpIds: [],
          couponCode: 'SINGLEUSE',
          nowMs: 10_300,
        }),
      ).rejects.toThrow(InvalidCouponOrCheckoutError);

      await expect(
        service.createCheckoutSession(tx, {
          workspaceId: wsId,
          blueprintId,
          variantId,
          offerId: offerUsd.id,
          selectedOrderBumpIds: [],
          couponCode: 'SINGLEUSE',
          customerEmail: 'second@acme.example',
          idempotencyKey: 'singleuse-2',
          nowMs: 10_300,
        }),
      ).rejects.toThrow(InvalidCouponOrCheckoutError);
    });
  });

  it('enforces_tenant_scoped_webhook_signatures_replay_window_and_amount_integrity', async () => {
    const secretA = 'whsec_tenant_a_secret_key';
    const secretB = 'whsec_tenant_b_secret_key';
    const { blueprintId: bpA, variantId: varA } = await seedBlueprintAndVariant(
      wsId,
      'webhook-security-a',
    );
    const { blueprintId: bpB, variantId: varB } = await seedBlueprintAndVariant(
      wsOther,
      'webhook-security-b',
    );

    const sessionA = await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      await CheckoutRepo.upsertByokStripeConfig(tx, {
        workspaceId: wsId,
        publishableKey: 'pk_test_a',
        encryptedSecretKey: 'enc:sk_test_a',
        webhookSigningSecret: secretA,
      });
      const offerA = await CheckoutRepo.insertOffer(tx, {
        workspaceId: wsId,
        blueprintId: bpA,
        title: 'Offer A',
        currency: 'USD',
        priceCents: 12_000,
      });
      return service.createCheckoutSession(tx, {
        workspaceId: wsId,
        blueprintId: bpA,
        variantId: varA,
        offerId: offerA.id,
        selectedOrderBumpIds: [],
        customerEmail: 'buyer-a@acme.example',
        idempotencyKey: 'wh-sec-a-1',
        nowMs: 20_000,
      });
    });

    const sessionB = await withTenantContext(pool, { workspaceId: wsOther }, async (tx) => {
      await CheckoutRepo.upsertByokStripeConfig(tx, {
        workspaceId: wsOther,
        publishableKey: 'pk_test_b',
        encryptedSecretKey: 'enc:sk_test_b',
        webhookSigningSecret: secretB,
      });
      const offerB = await CheckoutRepo.insertOffer(tx, {
        workspaceId: wsOther,
        blueprintId: bpB,
        title: 'Offer B',
        currency: 'USD',
        priceCents: 12_000,
      });
      return service.createCheckoutSession(tx, {
        workspaceId: wsOther,
        blueprintId: bpB,
        variantId: varB,
        offerId: offerB.id,
        selectedOrderBumpIds: [],
        customerEmail: 'buyer-b@acme.example',
        idempotencyKey: 'wh-sec-b-1',
        nowMs: 20_000,
      });
    });

    const ts = 1_700_200_000;
    const bodyA = JSON.stringify({
      id: 'evt_shared_id_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: sessionA.stripeSessionId,
          amount_total: 12_000,
          currency: 'usd',
          client_reference_id: sessionA.orderId,
        },
      },
    });

    // Signed with Tenant B's secret for Tenant A's workspace -> MUST reject
    const forgedWithSecretB = createHmac('sha256', secretB)
      .update(`${ts}.${bodyA}`)
      .digest('hex');
    await expect(
      service.verifyAndRecordByokWebhook(pool, {
        workspaceId: wsId,
        rawBody: bodyA,
        signatureHeader: `t=${ts},v1=${forgedWithSecretB}`,
        nowSec: ts + 10,
      }),
    ).rejects.toThrow(InvalidCouponOrCheckoutError);

    // Timestamp outside ±300s window -> MUST reject
    const validSigA = createHmac('sha256', secretA).update(`${ts}.${bodyA}`).digest('hex');
    await expect(
      service.verifyAndRecordByokWebhook(pool, {
        workspaceId: wsId,
        rawBody: bodyA,
        signatureHeader: `t=${ts},v1=${validSigA}`,
        nowSec: ts + 301,
      }),
    ).rejects.toThrow(InvalidCouponOrCheckoutError);

    // Tampered amountTotalCents -> MUST reject and NOT poison event idempotency
    const tamperedBody = JSON.stringify({
      id: 'evt_shared_id_1',
      type: 'checkout.session.completed',
      data: { orderId: sessionA.orderId, amountTotalCents: 100 },
    });
    const tamperedSig = createHmac('sha256', secretA)
      .update(`${ts}.${tamperedBody}`)
      .digest('hex');
    await expect(
      service.verifyAndRecordByokWebhook(pool, {
        workspaceId: wsId,
        rawBody: tamperedBody,
        signatureHeader: `t=${ts},v1=${tamperedSig}`,
        nowSec: ts + 5,
      }),
    ).rejects.toThrow(InvalidCouponOrCheckoutError);

    // Legitimate delivery for Tenant A succeeds AFTER the rejected attempts above
    const okA = await service.verifyAndRecordByokWebhook(pool, {
      workspaceId: wsId,
      rawBody: bodyA,
      signatureHeader: `t=${ts},v1=${validSigA}`,
      nowSec: ts + 5,
    });
    expect(okA.alreadyProcessed).toBe(false);
    expect(okA.paidTotalCents).toBe(12_000);

    // Tenant B can also process its own webhook even if it carries the same event id 'evt_shared_id_1'
    const bodyB = JSON.stringify({
      id: 'evt_shared_id_1',
      type: 'checkout.session.completed',
      data: { orderId: sessionB.orderId, amountTotalCents: 12_000 },
    });
    const validSigB = createHmac('sha256', secretB).update(`${ts}.${bodyB}`).digest('hex');
    const okB = await service.verifyAndRecordByokWebhook(pool, {
      workspaceId: wsOther,
      rawBody: bodyB,
      signatureHeader: `t=${ts},v1=${validSigB}`,
      nowSec: ts + 5,
    });
    expect(okB.alreadyProcessed).toBe(false);
    expect(okB.paidTotalCents).toBe(12_000);
  });

  it('calls_strict_stripe_endpoint_in_LiveByokStripeHttpAdapter_and_exposes_recordMeasuredConversion_seam', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => {
      return new Response(
        JSON.stringify({
          id: 'cs_live_test_999',
          url: 'https://checkout.stripe.com/c/pay/cs_live_test_999',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const liveAdapter = new LiveByokStripeHttpAdapter({ fetchImpl: fetchMock });
    const liveService = new ByokStripeCheckoutService(liveAdapter);
    const { blueprintId, variantId } = await seedBlueprintAndVariant(wsId, 'live-http-stream');

    const session = await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      await CheckoutRepo.upsertByokStripeConfig(tx, {
        workspaceId: wsId,
        publishableKey: 'pk_live_tenant',
        encryptedSecretKey: 'enc:sk_live_secret_do_not_leak',
        webhookSigningSecret: 'whsec_live_secret',
      });
      const offer = await CheckoutRepo.insertOffer(tx, {
        workspaceId: wsId,
        blueprintId,
        title: 'Live Retainer',
        currency: 'USD',
        priceCents: 30_000,
      });
      const bump = await CheckoutRepo.insertOrderBump(tx, {
        workspaceId: wsId,
        offerId: offer.id,
        title: 'Priority Onboarding',
        currency: 'USD',
        priceCents: 5_000,
      });
      await CheckoutRepo.insertCoupon(tx, {
        workspaceId: wsId,
        code: 'LIVE100',
        kind: 'FIXED_CENTS',
        fixedOffCents: 10_000,
        currency: 'USD',
        maxRedemptions: 10,
      });
      return liveService.createCheckoutSession(tx, {
        workspaceId: wsId,
        blueprintId,
        variantId,
        offerId: offer.id,
        selectedOrderBumpIds: [bump.id],
        couponCode: 'LIVE100',
        customerEmail: 'live@acme.example',
        idempotencyKey: 'live-sess-1',
        nowMs: 30_000,
      });
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [calledUrl, requestInit] = fetchMock.mock.calls[0]!;
    expect(calledUrl).toBe(STRIPE_CHECKOUT_SESSIONS_ENDPOINT);
    expect(calledUrl).toBe('https://api.stripe.com/v1/checkout/sessions');
    expect(requestInit?.method).toBe('POST');
    expect(requestInit?.signal).toBeInstanceOf(AbortSignal);
    const headers = requestInit?.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer sk_live_secret_do_not_leak');
    const formParams = new URLSearchParams(String(requestInit?.body));
    expect(formParams.get('success_url')).toBe(
      'https://app.botworld.local/checkout/success?session_id={CHECKOUT_SESSION_ID}',
    );
    const unit0 = Number(formParams.get('line_items[0][price_data][unit_amount]'));
    const unit1 = Number(formParams.get('line_items[1][price_data][unit_amount]'));
    expect(unit0).toBeGreaterThanOrEqual(0);
    expect(unit1).toBeGreaterThanOrEqual(0);
    expect(unit0 + unit1).toBe(25_000);
    expect(session.stripeSessionId).toBe('cs_live_test_999');

    // recordMeasuredConversion seam: both 2-arg (tx, input) and 1-arg (input) overloads
    const measured = await withTenantContext(pool, { workspaceId: wsId }, (tx) =>
      liveService.recordMeasuredConversion(tx, {
        workspaceId: wsId,
        orderId: session.orderId,
        nowMs: 31_000,
      }),
    );
    expect(measured.revenueCents).toBe(25_000);

    const measuredOneArg = await liveService.recordMeasuredConversion({
      workspaceId: wsId,
      blueprintId,
      revenueCents: 49_000,
      nowMs: 31_500,
    });
    expect(measuredOneArg.revenueCents).toBe(49_000);

    const poolBackedService = new ByokStripeCheckoutService(liveAdapter, { dbPool: pool });
    const measuredOneArgWithOrder = await poolBackedService.recordMeasuredConversion({
      workspaceId: wsId,
      orderId: session.orderId,
      nowMs: 32_000,
    });
    expect(measuredOneArgWithOrder.revenueCents).toBe(25_000);

    // AES-256-GCM encryption roundtrip + wrong-key rejection + secret scrubbing on upstream error
    const aesMaster = 'master-encryption-key-32-chars-min';
    const encrypted = encryptByokSecretKey('sk_live_aes_secret_987654', aesMaster);
    expect(encrypted.startsWith('enc:v1:')).toBe(true);
    expect(decryptByokSecretKey(encrypted, aesMaster)).toBe('sk_live_aes_secret_987654');
    expect(() => decryptByokSecretKey(encrypted, 'wrong-master-key-123456')).toThrow(
      InvalidCouponOrCheckoutError,
    );

    const failingFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          error: { message: 'Invalid key sk_live_should_be_scrubbed_1234' },
        }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      );
    });
    const scrubbedAdapter = new LiveByokStripeHttpAdapter({
      fetchImpl: failingFetch,
      encryptionKey: aesMaster,
    });
    await expect(
      scrubbedAdapter.createCheckoutSession({
        workspaceId: wsId,
        orderId: session.orderId,
        blueprintId,
        variantId,
        offerId: session.quote.offerId!,
        offerTitle: 'Live Retainer',
        selectedOrderBumps: [],
        customerEmail: 'live@acme.example',
        quote: session.quote,
        idempotencyKey: 'scrub-test',
        encryptedSecretKey: encrypted,
        successUrl: 'javascript:alert(1)',
      }),
    ).rejects.toThrow(InvalidCouponOrCheckoutError);

    try {
      await scrubbedAdapter.createCheckoutSession({
        workspaceId: wsId,
        orderId: session.orderId,
        blueprintId,
        variantId,
        offerId: session.quote.offerId!,
        offerTitle: 'Live Retainer',
        selectedOrderBumps: [],
        customerEmail: 'live@acme.example',
        quote: session.quote,
        idempotencyKey: 'scrub-test-http-err',
        encryptedSecretKey: encrypted,
      });
      expect.unreachable('Expected LiveByokStripeHttpAdapter to throw on 401');
    } catch (err) {
      expect(err).toBeInstanceOf(InvalidCouponOrCheckoutError);
      expect((err as Error).message).not.toContain('sk_live_should_be_scrubbed_1234');
      expect((err as Error).message).toContain('[REDACTED_STRIPE_KEY]');
    }
  });

  it('exposes_authenticated_checkout_routes_and_raw_body_BYOK_webhook_route', async () => {
    const onOrderPaid = vi.fn().mockResolvedValue(undefined);
    const app = Fastify();
    await registerByokCheckoutRoutes(app, {
      dbPool: pool,
      authConfig: { mode: 'live', approvalSigningSecret: signingSecret },
      checkoutService: service,
      onOrderPaid,
      nowMs: () => 50_000,
      nowSec: () => 1_700_300_010,
    });

    const { blueprintId, variantId } = await seedBlueprintAndVariant(wsId, 'routes-stream');
    const humanToken = issueHumanSessionToken(
      { occupantId: 'human-owner-1', workspaceId: wsId },
      signingSecret,
    );
    const botToken = issueAgentSessionToken(
      { occupantId: 'bot-worker-1', workspaceId: wsId },
      signingSecret,
    );
    const otherTenantToken = issueHumanSessionToken(
      { occupantId: 'human-other-1', workspaceId: wsOther },
      signingSecret,
    );

    // Unauthenticated requests -> 401
    const unauthQuote = await app.inject({
      method: 'POST',
      url: '/api/checkout/quote',
      payload: { offerId: '11111111-1111-4111-8111-111111111111' },
    });
    expect(unauthQuote.statusCode).toBe(401);

    // Bot cannot overwrite BYOK Stripe credentials -> 403 HUMAN_SESSION_REQUIRED
    const botConfigAttempt = await app.inject({
      method: 'PUT',
      url: '/api/checkout/config',
      headers: { authorization: `Bearer ${botToken}` },
      payload: {
        publishableKey: 'pk_test_bot',
        encryptedSecretKey: 'enc:sk_test_bot',
        webhookSigningSecret: 'whsec_bot_hijack',
      },
    });
    expect(botConfigAttempt.statusCode).toBe(403);
    expect(botConfigAttempt.json().code).toBe('HUMAN_SESSION_REQUIRED');

    // Human owner configures BYOK Stripe
    const routeWebhookSecret = 'whsec_route_byok_tenant';
    const configRes = await app.inject({
      method: 'PUT',
      url: '/api/checkout/config',
      headers: { authorization: `Bearer ${humanToken}` },
      payload: {
        publishableKey: 'pk_test_routes',
        encryptedSecretKey: 'enc:sk_test_routes_secret',
        webhookSigningSecret: routeWebhookSecret,
      },
    });
    expect(configRes.statusCode).toBe(200);
    expect(configRes.json().configured).toBe(true);
    expect(JSON.stringify(configRes.json())).not.toContain('sk_test_routes_secret');
    expect(JSON.stringify(configRes.json())).not.toContain(routeWebhookSecret);

    const getConfigRes = await app.inject({
      method: 'GET',
      url: '/api/checkout/config',
      headers: { authorization: `Bearer ${humanToken}` },
    });
    expect(getConfigRes.statusCode).toBe(200);
    expect(getConfigRes.json().configured).toBe(true);
    expect(getConfigRes.json().publishableKey).toBe('pk_test_routes');
    expect(JSON.stringify(getConfigRes.json())).not.toContain('sk_test_routes_secret');
    expect(JSON.stringify(getConfigRes.json())).not.toContain(routeWebhookSecret);

    // Create offer, bump, and coupon via authenticated routes
    const offerRes = await app.inject({
      method: 'POST',
      url: '/api/checkout/offers',
      headers: { authorization: `Bearer ${humanToken}` },
      payload: {
        blueprintId,
        title: 'Route Core Offer',
        currency: 'USD',
        priceCents: 40_000,
      },
    });
    expect(offerRes.statusCode).toBe(201);
    const offerId = offerRes.json().offer.id as string;

    const bumpRes = await app.inject({
      method: 'POST',
      url: '/api/checkout/order-bumps',
      headers: { authorization: `Bearer ${humanToken}` },
      payload: {
        offerId,
        title: 'Route Order Bump',
        currency: 'USD',
        priceCents: 10_000,
      },
    });
    expect(bumpRes.statusCode).toBe(201);
    const bumpId = bumpRes.json().orderBump.id as string;

    const couponRes = await app.inject({
      method: 'POST',
      url: '/api/checkout/coupons',
      headers: { authorization: `Bearer ${humanToken}` },
      payload: {
        code: 'ROUTE10',
        kind: 'PERCENT_BPS',
        percentBps: 1_000,
        currency: 'USD',
        maxRedemptions: 5,
        expiresAtMs: 100_000,
      },
    });
    expect(couponRes.statusCode).toBe(201);

    // Quote endpoint ignores clientTamperedPriceCents and cross-tenant cannot quote wsId's offer
    const quoteRes = await app.inject({
      method: 'POST',
      url: '/api/checkout/quote',
      headers: { authorization: `Bearer ${humanToken}` },
      payload: {
        offerId,
        selectedOrderBumpIds: [bumpId],
        couponCode: 'ROUTE10',
        clientTamperedPriceCents: 1,
      },
    });
    expect(quoteRes.statusCode).toBe(200);
    expect(quoteRes.json().quote.totalCents).toBe(45_000);

    const crossTenantQuote = await app.inject({
      method: 'POST',
      url: '/api/checkout/quote',
      headers: { authorization: `Bearer ${otherTenantToken}` },
      payload: { offerId },
    });
    expect(crossTenantQuote.statusCode).toBe(404);

    // Quote & create session while trying to inject clientTamperedPriceCents: 1
    const sessRes = await app.inject({
      method: 'POST',
      url: '/api/checkout/sessions',
      headers: { authorization: `Bearer ${humanToken}` },
      payload: {
        blueprintId,
        variantId,
        offerId,
        selectedOrderBumpIds: [bumpId],
        couponCode: 'ROUTE10',
        customerEmail: 'route-buyer@acme.example',
        clientTamperedPriceCents: 1,
        priceCents: 1,
        totalCents: 1,
        idempotencyKey: 'route-sess-1',
      },
    });
    expect(sessRes.statusCode).toBe(201);
    const { orderId, quote } = sessRes.json();
    expect(quote.totalCents).toBe(45_000); // ($400 + $100) * 0.90 = $450

    // Other tenant cannot read the order -> 404 under FORCE RLS
    const crossTenantGet = await app.inject({
      method: 'GET',
      url: `/api/checkout/orders/${orderId}`,
      headers: { authorization: `Bearer ${otherTenantToken}` },
    });
    expect(crossTenantGet.statusCode).toBe(404);

    // Raw-body webhook preserves exact formatting/whitespace for HMAC verification
    const rawWebhookBody = `{\n  "id": "evt_route_raw_1",\n  "type": "checkout.session.completed",\n  "data": { "orderId": "${orderId}", "amountTotalCents": 45000 }\n}`;
    const ts = 1_700_300_000;
    const rawSig = createHmac('sha256', routeWebhookSecret)
      .update(`${ts}.${rawWebhookBody}`)
      .digest('hex');

    const badWebhook = await app.inject({
      method: 'POST',
      url: `/api/webhooks/byok-stripe/${wsId}`,
      headers: {
        'content-type': 'application/json',
        'stripe-signature': `t=${ts},v1=${'0'.repeat(64)}`,
      },
      payload: rawWebhookBody,
    });
    expect(badWebhook.statusCode).toBe(400);

    // Unpaid async session must NOT mark order PAID
    const unpaidRawBody = JSON.stringify({
      id: 'evt_route_unpaid_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_unpaid_1',
          amount_total: 45_000,
          payment_status: 'unpaid',
          client_reference_id: orderId,
        },
      },
    });
    const unpaidSig = createHmac('sha256', routeWebhookSecret)
      .update(`${ts}.${unpaidRawBody}`)
      .digest('hex');
    const unpaidWebhook = await app.inject({
      method: 'POST',
      url: `/api/webhooks/byok-stripe/${wsId}`,
      headers: {
        'content-type': 'application/json',
        'stripe-signature': `t=${ts},v1=${unpaidSig}`,
      },
      payload: unpaidRawBody,
    });
    expect(unpaidWebhook.statusCode).toBe(400);

    // Key-rotation header with multiple v1 signatures (stale v1 + active v1) succeeds once
    const okWebhook = await app.inject({
      method: 'POST',
      url: `/api/webhooks/byok-stripe/${wsId}`,
      headers: {
        'content-type': 'application/json',
        'stripe-signature': `t=${ts},v1=${'a'.repeat(64)},v1=${rawSig}`,
      },
      payload: rawWebhookBody,
    });
    expect(okWebhook.statusCode).toBe(200);
    expect(okWebhook.json().alreadyProcessed).toBe(false);
    expect(okWebhook.json().paidTotalCents).toBe(45_000);
    expect(onOrderPaid).toHaveBeenCalledOnce();

    // Duplicate delivery returns alreadyProcessed: true and does NOT re-trigger onOrderPaid
    const dupWebhook = await app.inject({
      method: 'POST',
      url: `/api/webhooks/byok-stripe/${wsId}`,
      headers: {
        'content-type': 'application/json',
        'stripe-signature': `t=${ts},v1=${rawSig}`,
      },
      payload: rawWebhookBody,
    });
    expect(dupWebhook.statusCode).toBe(200);
    expect(dupWebhook.json().alreadyProcessed).toBe(true);
    expect(onOrderPaid).toHaveBeenCalledOnce();

    const ownOrderGet = await app.inject({
      method: 'GET',
      url: `/api/checkout/orders/${orderId}`,
      headers: { authorization: `Bearer ${humanToken}` },
    });
    expect(ownOrderGet.statusCode).toBe(200);
    expect(ownOrderGet.json().order.status).toBe('PAID');

    await app.close();
  });

  it('rolls_back_savepoint_on_live_Stripe_failure_rejects_null_live_session_and_enforces_409_idempotency_mismatch', async () => {
    const { blueprintId, variantId } = await seedBlueprintAndVariant(
      wsId,
      'savepoint-and-idempotency-stream',
    );

    let callCount = 0;
    const flakyFetch = vi.fn(async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response(
          JSON.stringify({ error: { message: 'Upstream 503 temporary outage' } }),
          { status: 503, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          id: 'cs_live_recovered_1',
          url: 'https://checkout.stripe.com/c/pay/cs_live_recovered_1',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const flakyLiveService = new ByokStripeCheckoutService(
      new LiveByokStripeHttpAdapter({ fetchImpl: flakyFetch, timeoutMs: 5_000 }),
    );

    await withTenantContext(pool, { workspaceId: wsId }, async (tx) => {
      await CheckoutRepo.upsertByokStripeConfig(tx, {
        workspaceId: wsId,
        publishableKey: 'pk_live_savepoint',
        encryptedSecretKey: 'enc:sk_live_savepoint_123',
        webhookSigningSecret: 'whsec_savepoint',
      });
      const offer = await CheckoutRepo.insertOffer(tx, {
        workspaceId: wsId,
        blueprintId,
        title: 'Savepoint Offer',
        currency: 'USD',
        priceCents: 18_000,
      });
      const bump = await CheckoutRepo.insertOrderBump(tx, {
        workspaceId: wsId,
        offerId: offer.id,
        title: 'Savepoint Bump',
        currency: 'USD',
        priceCents: 2_000,
      });
      await CheckoutRepo.insertCoupon(tx, {
        workspaceId: wsId,
        code: 'SAVEPOINT1',
        kind: 'PERCENT_BPS',
        percentBps: 1_000,
        currency: 'USD',
        maxRedemptions: 1,
      });

      // Attempt 1 throws in LiveByokStripeHttpAdapter -> SAVEPOINT rolls back order & coupon redemption
      await expect(
        flakyLiveService.createCheckoutSession(tx, {
          workspaceId: wsId,
          blueprintId,
          variantId,
          offerId: offer.id,
          selectedOrderBumpIds: [bump.id],
          couponCode: 'SAVEPOINT1',
          customerEmail: 'buyer@savepoint.example',
          idempotencyKey: 'sp-retry-1',
          nowMs: 60_000,
        }),
      ).rejects.toThrow(InvalidCouponOrCheckoutError);

      const couponAfterFail = await CheckoutRepo.getCouponByCode(tx, 'SAVEPOINT1');
      expect(couponAfterFail?.redemptionCount).toBe(0);
      const orderAfterFail = await CheckoutRepo.getCheckoutOrderByIdempotencyKey(
        tx,
        'sp-retry-1',
      );
      expect(orderAfterFail).toBeNull();

      // Attempt 2 with same idempotencyKey inside the same tx succeeds cleanly
      const recovered = await flakyLiveService.createCheckoutSession(tx, {
        workspaceId: wsId,
        blueprintId,
        variantId,
        offerId: offer.id,
        selectedOrderBumpIds: [bump.id],
        couponCode: 'SAVEPOINT1',
        customerEmail: 'buyer@savepoint.example',
        idempotencyKey: 'sp-retry-1',
        nowMs: 60_500,
      });
      expect(recovered.stripeSessionId).toBe('cs_live_recovered_1');
      expect(recovered.quote.totalCents).toBe(18_000);

      const couponAfterSuccess = await CheckoutRepo.getCouponByCode(tx, 'SAVEPOINT1');
      expect(couponAfterSuccess?.redemptionCount).toBe(1);

      // Upfront selectedOrderBumpIds validation rejects duplicate/invalid bump IDs even for existing idempotencyKey
      await expect(
        flakyLiveService.createCheckoutSession(tx, {
          workspaceId: wsId,
          blueprintId,
          variantId,
          offerId: offer.id,
          selectedOrderBumpIds: [bump.id, bump.id],
          couponCode: 'SAVEPOINT1',
          customerEmail: 'buyer@savepoint.example',
          idempotencyKey: 'sp-retry-1',
          nowMs: 60_600,
        }),
      ).rejects.toMatchObject({
        name: 'InvalidCouponOrCheckoutError',
        statusCode: 400,
      });

      // Reusing idempotencyKey with different customerEmail, bumps, or coupon throws 409
      await expect(
        flakyLiveService.createCheckoutSession(tx, {
          workspaceId: wsId,
          blueprintId,
          variantId,
          offerId: offer.id,
          selectedOrderBumpIds: [bump.id],
          couponCode: 'SAVEPOINT1',
          customerEmail: 'attacker@other.example',
          idempotencyKey: 'sp-retry-1',
          nowMs: 60_700,
        }),
      ).rejects.toMatchObject({
        name: 'InvalidCouponOrCheckoutError',
        statusCode: 409,
      });

      await expect(
        flakyLiveService.createCheckoutSession(tx, {
          workspaceId: wsId,
          blueprintId,
          variantId,
          offerId: offer.id,
          selectedOrderBumpIds: [],
          couponCode: 'SAVEPOINT1',
          customerEmail: 'buyer@savepoint.example',
          idempotencyKey: 'sp-retry-1',
          nowMs: 60_800,
        }),
      ).rejects.toMatchObject({
        name: 'InvalidCouponOrCheckoutError',
        statusCode: 409,
      });

      await expect(
        flakyLiveService.createCheckoutSession(tx, {
          workspaceId: wsId,
          blueprintId,
          variantId,
          offerId: offer.id,
          selectedOrderBumpIds: [bump.id],
          customerEmail: 'buyer@savepoint.example',
          idempotencyKey: 'sp-retry-1',
          nowMs: 60_900,
        }),
      ).rejects.toMatchObject({
        name: 'InvalidCouponOrCheckoutError',
        statusCode: 409,
      });

      // Existing order with NULL stripe_session_id in LIVE mode never fabricates cs_sbx_*
      await CheckoutRepo.insertCheckoutOrder(tx, {
        workspaceId: wsId,
        blueprintId,
        variantId,
        offerId: offer.id,
        customerEmail: 'nullsess@acme.example',
        totalCents: 18_000,
        currency: 'USD',
        status: 'PENDING',
        idempotencyKey: 'null-live-sess-key',
        nowMs: 61_000,
      });
      await expect(
        flakyLiveService.createCheckoutSession(tx, {
          workspaceId: wsId,
          blueprintId,
          variantId,
          offerId: offer.id,
          selectedOrderBumpIds: [],
          customerEmail: 'nullsess@acme.example',
          idempotencyKey: 'null-live-sess-key',
          nowMs: 61_100,
        }),
      ).rejects.toThrow(InvalidCouponOrCheckoutError);
    });
  });

  it('refuses_plaintext_BYOK_secret_without_encryption_key_and_safely_retries_onOrderPaid_and_atomic_PAID_transition', async () => {
    const wsRetry = '16163333-3333-4333-8333-111111111111';
    const { blueprintId, variantId } = await seedBlueprintAndVariant(
      wsRetry,
      'retry-and-plaintext-guard',
    );
    const humanToken = issueHumanSessionToken(
      { occupantId: 'human-retry-1', workspaceId: wsRetry },
      signingSecret,
    );

    // 1. Server WITHOUT byokEncryptionKey refuses plaintext sk_live_* (never stores plaintext)
    const unencryptedApp = Fastify();
    const prevEnvKey = process.env.BOTWORLD_BYOK_ENCRYPTION_KEY;
    delete process.env.BOTWORLD_BYOK_ENCRYPTION_KEY;
    try {
      await registerByokCheckoutRoutes(unencryptedApp, {
        dbPool: pool,
        authConfig: { mode: 'live', approvalSigningSecret: signingSecret },
        checkoutService: service,
      });

      const rejectedPlaintext = await unencryptedApp.inject({
        method: 'PUT',
        url: '/api/checkout/config',
        headers: { authorization: `Bearer ${humanToken}` },
        payload: {
          publishableKey: 'pk_live_no_key',
          encryptedSecretKey: 'sk_live_plaintext_must_fail',
          webhookSigningSecret: 'whsec_no_key',
        },
      });
      expect(rejectedPlaintext.statusCode).toBe(500);
      expect(rejectedPlaintext.json().code).toBe('BYOK_STRIPE_NOT_CONFIGURED');

      const storedAfterReject = await withTenantContext(
        pool,
        { workspaceId: wsRetry },
        (tx) => CheckoutRepo.getByokStripeConfig(tx, wsRetry),
      );
      expect(storedAfterReject).toBeNull();
    } finally {
      if (prevEnvKey !== undefined) {
        process.env.BOTWORLD_BYOK_ENCRYPTION_KEY = prevEnvKey;
      }
      await unencryptedApp.close();
    }

    // 2. Server WITH byokEncryptionKey encrypts plaintext sk_live_* to enc:v1:... and retries failed onOrderPaid
    let handoffAttempts = 0;
    const onOrderPaid = vi.fn(async () => {
      handoffAttempts += 1;
      if (handoffAttempts === 1) {
        throw new Error('Transient CRM handoff failure');
      }
    });
    const ts = 1_700_400_000;
    const retryApp = Fastify();
    await registerByokCheckoutRoutes(retryApp, {
      dbPool: pool,
      authConfig: { mode: 'live', approvalSigningSecret: signingSecret },
      checkoutService: service,
      byokEncryptionKey: 'byok-test-encryption-key-32-chars',
      onOrderPaid,
      nowMs: () => 70_000,
      nowSec: () => ts + 5,
    });

    const webhookSecret = 'whsec_retry_handoff_secret';
    const encryptedCfgRes = await retryApp.inject({
      method: 'PUT',
      url: '/api/checkout/config',
      headers: { authorization: `Bearer ${humanToken}` },
      payload: {
        publishableKey: 'pk_live_encrypted',
        encryptedSecretKey: 'sk_live_encrypted_at_rest_123',
        webhookSigningSecret: webhookSecret,
      },
    });
    expect(encryptedCfgRes.statusCode).toBe(200);
    const storedEncryptedCfg = await withTenantContext(
      pool,
      { workspaceId: wsRetry },
      (tx) => CheckoutRepo.getByokStripeConfig(tx, wsRetry),
    );
    expect(storedEncryptedCfg?.encryptedSecretKey.startsWith('enc:v1:')).toBe(true);
    expect(storedEncryptedCfg?.encryptedSecretKey).not.toContain(
      'sk_live_encrypted_at_rest_123',
    );

    const session = await withTenantContext(pool, { workspaceId: wsRetry }, async (tx) => {
      const offer = await CheckoutRepo.insertOffer(tx, {
        workspaceId: wsRetry,
        blueprintId,
        title: 'Retry Offer',
        currency: 'USD',
        priceCents: 30_000,
      });
      return service.createCheckoutSession(tx, {
        workspaceId: wsRetry,
        blueprintId,
        variantId,
        offerId: offer.id,
        selectedOrderBumpIds: [],
        customerEmail: 'retry@acme.example',
        idempotencyKey: 'retry-order-1',
        nowMs: 70_000,
      });
    });

    const rawBody1 = JSON.stringify({
      id: 'evt_handoff_retry_1',
      type: 'checkout.session.completed',
      data: { orderId: session.orderId, amountTotalCents: 30_000 },
    });
    const sig1 = createHmac('sha256', webhookSecret)
      .update(`${ts}.${rawBody1}`)
      .digest('hex');

    // Delivery #1 transitions order PENDING->PAID and calls onOrderPaid, which throws -> 500
    const delivery1 = await retryApp.inject({
      method: 'POST',
      url: `/api/webhooks/byok-stripe/${wsRetry}`,
      headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${sig1}` },
      payload: rawBody1,
    });
    expect(delivery1.statusCode).toBe(500);
    expect(onOrderPaid).toHaveBeenCalledTimes(1);

    // Delivery #2 (same event -> alreadyProcessed: true in DB) STILL retries onOrderPaid and succeeds
    const delivery2 = await retryApp.inject({
      method: 'POST',
      url: `/api/webhooks/byok-stripe/${wsRetry}`,
      headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${sig1}` },
      payload: rawBody1,
    });
    expect(delivery2.statusCode).toBe(200);
    expect(delivery2.json().alreadyProcessed).toBe(true);
    expect(onOrderPaid).toHaveBeenCalledTimes(2);

    // Delivery #3 does NOT re-invoke onOrderPaid now that retry succeeded
    const delivery3 = await retryApp.inject({
      method: 'POST',
      url: `/api/webhooks/byok-stripe/${wsRetry}`,
      headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${sig1}` },
      payload: rawBody1,
    });
    expect(delivery3.statusCode).toBe(200);
    expect(onOrderPaid).toHaveBeenCalledTimes(2);

    // Distinct event ID for same already-PAID order returns alreadyProcessed: true atomically
    const rawBody2 = JSON.stringify({
      id: 'evt_handoff_distinct_2',
      type: 'checkout.session.completed',
      data: { orderId: session.orderId, amountTotalCents: 30_000 },
    });
    const sig2 = createHmac('sha256', webhookSecret)
      .update(`${ts}.${rawBody2}`)
      .digest('hex');
    const distinctDelivery = await service.verifyAndRecordByokWebhook(pool, {
      workspaceId: wsRetry,
      rawBody: rawBody2,
      signatureHeader: `t=${ts},v1=${sig2}`,
      nowSec: ts + 6,
    });
    expect(distinctDelivery.alreadyProcessed).toBe(true);

    // Concurrent distinct events on a fresh PENDING order only transition PENDING -> PAID once
    const session2 = await withTenantContext(pool, { workspaceId: wsRetry }, async (tx) => {
      const offer = await CheckoutRepo.insertOffer(tx, {
        workspaceId: wsRetry,
        blueprintId,
        title: 'Concurrent Webhook Offer',
        currency: 'USD',
        priceCents: 15_000,
      });
      return service.createCheckoutSession(tx, {
        workspaceId: wsRetry,
        blueprintId,
        variantId,
        offerId: offer.id,
        selectedOrderBumpIds: [],
        customerEmail: 'concurrent@acme.example',
        idempotencyKey: 'concurrent-order-1',
        nowMs: 71_000,
      });
    });

    const evtA = JSON.stringify({
      id: 'evt_concurrent_a',
      type: 'checkout.session.completed',
      data: { orderId: session2.orderId, amountTotalCents: 15_000 },
    });
    const evtB = JSON.stringify({
      id: 'evt_concurrent_b',
      type: 'checkout.session.completed',
      data: { orderId: session2.orderId, amountTotalCents: 15_000 },
    });
    const sigA = createHmac('sha256', webhookSecret).update(`${ts}.${evtA}`).digest('hex');
    const sigB = createHmac('sha256', webhookSecret).update(`${ts}.${evtB}`).digest('hex');

    const [resA, resB] = await Promise.all([
      service.verifyAndRecordByokWebhook(pool, {
        workspaceId: wsRetry,
        rawBody: evtA,
        signatureHeader: `t=${ts},v1=${sigA}`,
        nowSec: ts + 7,
      }),
      service.verifyAndRecordByokWebhook(pool, {
        workspaceId: wsRetry,
        rawBody: evtB,
        signatureHeader: `t=${ts},v1=${sigB}`,
        nowSec: ts + 7,
      }),
    ]);
    const nonProcessedCount = [resA, resB].filter((r) => !r.alreadyProcessed).length;
    expect(nonProcessedCount).toBe(1);

    await retryApp.close();
  });
});

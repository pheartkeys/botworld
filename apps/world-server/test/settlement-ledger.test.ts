import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import Fastify from 'fastify';
import { createDbPool, LedgerRepo, runMigrations, withTenantContext } from '@botworld/db';
import {
  EscrowStateError,
  InsufficientCreditsError,
  InvalidWebhookSignatureError,
  SettlementLedgerService,
  StripeConnectDisabledError,
  UnbalancedJournalError,
} from '../src/ledger/settlement-ledger-service.js';
import {
  SandboxLoopbackConnectAdapter,
  StripeConnectFiatAdapter,
} from '../src/ledger/connect-adapters.js';
import {
  registerStripeConnectWebhookRoutes,
  verifyAndProcessStripeConnectWebhook,
} from '../src/routes/stripe-connect-webhooks.js';

describe('Double-Entry SettlementLedgerService & Stripe Connect Day-1 Infrastructure', () => {
  const pool = createDbPool('pglite://memory');
  const wsPayer = '88881111-1111-4111-8111-111111111111';
  const wsPayee = '88882222-2222-4222-8222-222222222222';
  const wsAuthor = '88883333-3333-4333-8333-333333333333';

  beforeAll(async () => runMigrations(pool), 30_000);
  afterAll(async () => pool.end());

  it('enforces_balanced_double_entry_and_idempotent_credits_escrow_with_royalty_split', async () => {
    const ledger = new SettlementLedgerService({ enableStripeConnectEscrow: false });

    await withTenantContext(pool, { workspaceId: wsPayer }, async (tx) => {
      await expect(
        LedgerRepo.insertBalancedJournal(tx, {
          idempotencyKey: 'bad-unbalanced',
          memo: 'Broken entry',
          postings: [
            { accountKey: `${wsPayer}:AVAILABLE`, direction: 'DEBIT', amountUnits: 100 },
            { accountKey: `${wsPayee}:AVAILABLE`, direction: 'CREDIT', amountUnits: 90 },
          ],
          nowMs: 1_000,
        }),
      ).rejects.toThrow(UnbalancedJournalError);

      await ledger.mintWorkspaceCredits(tx, {
        workspaceId: wsPayer,
        amountUnits: 1_000,
        idempotencyKey: 'mint-payer-1',
        memo: 'Phase 1 workspace credits seed',
        nowMs: 1_000,
      });

      await expect(
        ledger.holdEscrow(tx, {
          payerWorkspaceId: wsPayer,
          payeeWorkspaceId: wsPayee,
          rail: 'WORKSPACE_CREDITS',
          amountUnits: 5_000,
          idempotencyKey: 'hold-overdraft',
          nowMs: 1_500,
        }),
      ).rejects.toThrow(InsufficientCreditsError);

      const hold1 = await ledger.holdEscrow(tx, {
        payerWorkspaceId: wsPayer,
        payeeWorkspaceId: wsPayee,
        rail: 'WORKSPACE_CREDITS',
        amountUnits: 400,
        deliverableCode: 'DLV-700',
        idempotencyKey: 'hold-dlv-700',
        nowMs: 2_000,
      });
      // Duplicate hold with same idempotencyKey returns original hold without double-debiting
      const holdDup = await ledger.holdEscrow(tx, {
        payerWorkspaceId: wsPayer,
        payeeWorkspaceId: wsPayee,
        rail: 'WORKSPACE_CREDITS',
        amountUnits: 400,
        deliverableCode: 'DLV-700',
        idempotencyKey: 'hold-dlv-700',
        nowMs: 2_100,
      });
      expect(holdDup.id).toBe(hold1.id);

      const midBal = await ledger.getWorkspaceBalance(tx, wsPayer);
      expect(midBal).toEqual({ availableUnits: 600, heldEscrowUnits: 400 });

      // STRIPE_CONNECT_FIAT is gated off when enableStripeConnectEscrow is false
      await expect(
        ledger.holdEscrow(tx, {
          payerWorkspaceId: wsPayer,
          payeeWorkspaceId: wsPayee,
          rail: 'STRIPE_CONNECT_FIAT',
          amountUnits: 5_000,
          idempotencyKey: 'fiat-blocked',
          nowMs: 2_500,
        }),
      ).rejects.toThrow(StripeConnectDisabledError);

      // Release 400 escrow with 10% (40 units) Commons remix royalty to wsAuthor
      const firstRelease = await ledger.releaseEscrow(tx, {
        escrowHoldId: hold1.id,
        royaltySplits: [{ beneficiaryWorkspaceId: wsAuthor, amountUnits: 40 }],
        idempotencyKey: 'rel-dlv-700',
        nowMs: 3_000,
      });

      // Exact idempotent replay returns original journal without double-crediting
      const replayRelease = await ledger.releaseEscrow(tx, {
        escrowHoldId: hold1.id,
        royaltySplits: [{ beneficiaryWorkspaceId: wsAuthor, amountUnits: 40 }],
        idempotencyKey: 'rel-dlv-700',
        nowMs: 3_050,
      });
      expect(replayRelease.journal.id).toBe(firstRelease.journal.id);

      // Replaying releaseEscrow with a different idempotencyKey or refundEscrow on RELEASED hold -> 409
      await expect(
        ledger.releaseEscrow(tx, {
          escrowHoldId: hold1.id,
          idempotencyKey: 'rel-dlv-700-different-key',
          nowMs: 3_060,
        }),
      ).rejects.toMatchObject({
        name: 'EscrowStateError',
        statusCode: 409,
        code: 'ESCROW_HOLD_CONFLICT',
      });
      await expect(
        ledger.refundEscrow(tx, {
          escrowHoldId: hold1.id,
          idempotencyKey: 'refund-on-released',
          nowMs: 3_070,
        }),
      ).rejects.toThrow(EscrowStateError);

      // Reusing identical caller idempotencyKey across mint, hold, and release never collides in ledger_journals
      await ledger.mintWorkspaceCredits(tx, {
        workspaceId: wsPayer,
        amountUnits: 50,
        idempotencyKey: 'shared-op-key',
        memo: 'Namespace collision guard mint',
        nowMs: 3_080,
      });
      const sharedHold = await ledger.holdEscrow(tx, {
        payerWorkspaceId: wsPayer,
        payeeWorkspaceId: wsPayee,
        rail: 'WORKSPACE_CREDITS',
        amountUnits: 50,
        idempotencyKey: 'shared-op-key',
        nowMs: 3_085,
      });
      const sharedRefund = await ledger.refundEscrow(tx, {
        escrowHoldId: sharedHold.id,
        idempotencyKey: 'shared-op-key',
        nowMs: 3_090,
      });
      expect(sharedRefund.hold.status).toBe('REFUNDED');

      // Multi-hold out-of-order settlement binds exact escrowHoldId
      const holdA = await ledger.holdEscrow(tx, {
        payerWorkspaceId: wsPayer,
        payeeWorkspaceId: wsPayee,
        rail: 'WORKSPACE_CREDITS',
        amountUnits: 150,
        deliverableCode: 'DLV-701',
        idempotencyKey: 'hold-dlv-701',
        nowMs: 3_100,
      });
      const holdB = await ledger.holdEscrow(tx, {
        payerWorkspaceId: wsPayer,
        payeeWorkspaceId: wsPayee,
        rail: 'WORKSPACE_CREDITS',
        amountUnits: 150,
        deliverableCode: 'DLV-702',
        idempotencyKey: 'hold-dlv-702',
        nowMs: 3_150,
      });
      const refundedB = await ledger.refundEscrow(tx, {
        escrowHoldId: holdB.id,
        idempotencyKey: 'ref-dlv-702',
        nowMs: 3_200,
      });
      expect(refundedB.hold.status).toBe('REFUNDED');
      const refundedA = await ledger.refundEscrow(tx, {
        escrowHoldId: holdA.id,
        idempotencyKey: 'ref-dlv-701',
        nowMs: 3_250,
      });
      expect(refundedA.hold.status).toBe('REFUNDED');

      const afterRefundBal = await ledger.getWorkspaceBalance(tx, wsPayer);
      expect(afterRefundBal).toEqual({ availableUnits: 650, heldEscrowUnits: 0 });
    });

    const payeeBal = await withTenantContext(pool, { workspaceId: wsPayee }, (tx) =>
      ledger.getWorkspaceBalance(tx, wsPayee),
    );
    const authorBal = await withTenantContext(pool, { workspaceId: wsAuthor }, (tx) =>
      ledger.getWorkspaceBalance(tx, wsAuthor),
    );
    expect(payeeBal.availableUnits).toBe(360);
    expect(authorBal.availableUnits).toBe(40);
  });

  it('verifies_stripe_connect_hmac_webhooks_and_supports_connect_adapters_when_enabled', async () => {
    const enabledLedger = new SettlementLedgerService({
      enableStripeConnectEscrow: true,
      connectAdapter: new SandboxLoopbackConnectAdapter(),
    });

    await withTenantContext(pool, { workspaceId: wsPayer }, async (tx) => {
      const preFiatBal = await enabledLedger.getWorkspaceBalance(tx, wsPayer);
      const fiatHold = await enabledLedger.holdEscrow(tx, {
        payerWorkspaceId: wsPayer,
        payeeWorkspaceId: wsPayee,
        rail: 'STRIPE_CONNECT_FIAT',
        amountUnits: 2_500,
        idempotencyKey: 'fiat-sandbox-1',
        nowMs: 4_000,
      });
      expect(fiatHold.rail).toBe('STRIPE_CONNECT_FIAT');
      expect(fiatHold.externalReferenceId).toMatch(/^pi_sandbox_/);

      // Refunding STRIPE_CONNECT_FIAT burns units back to SYSTEM:SYSTEM_ISSUANCE without minting free payer credits
      const refundedFiat = await enabledLedger.refundEscrow(tx, {
        escrowHoldId: fiatHold.id,
        idempotencyKey: 'fiat-refund-1',
        nowMs: 4_050,
      });
      expect(refundedFiat.hold.status).toBe('REFUNDED');
      const postFiatBal = await enabledLedger.getWorkspaceBalance(tx, wsPayer);
      expect(postFiatBal.availableUnits).toBe(preFiatBal.availableUnits);
      expect(postFiatBal.heldEscrowUnits).toBe(0);
    });

    // Hardened StripeConnectFiatAdapter blocks non-HTTPS, credentials, query/hash, and loopback/private SSRF hosts
    expect(
      () =>
        new StripeConnectFiatAdapter({
          stripeSecretKey: 'sk_test_cleanroom_adapter',
          apiBaseUrl: 'http://api.stripe.com/v1',
        }),
    ).toThrow(/https:/i);
    expect(
      () =>
        new StripeConnectFiatAdapter({
          stripeSecretKey: 'sk_test_cleanroom_adapter',
          apiBaseUrl: 'https://user:pass@api.stripe.com/v1',
        }),
    ).toThrow(/userinfo/i);
    expect(
      () =>
        new StripeConnectFiatAdapter({
          stripeSecretKey: 'sk_test_cleanroom_adapter',
          apiBaseUrl: 'https://api.stripe.com/v1?leak=1',
        }),
    ).toThrow(/query/i);
    expect(
      () =>
        new StripeConnectFiatAdapter({
          stripeSecretKey: 'sk_test_cleanroom_adapter',
          apiBaseUrl: 'https://127.0.0.1/v1',
        }),
    ).toThrow(/loopback|private/i);

    // Scrubs sk_* / rk_* secrets from upstream error strings & rejects unsafe returnUrl schemes
    const secretLeakFetch = vi.fn().mockResolvedValue(
      new Response(
        'Invalid API Key provided: sk_live_SUPERSECRET1234567890 and rk_test_RESTRICTED987654321',
        { status: 401 },
      ),
    );
    const scrubbingAdapter = new StripeConnectFiatAdapter({
      stripeSecretKey: 'sk_live_SUPERSECRET1234567890',
      fetchImpl: secretLeakFetch as unknown as typeof fetch,
    });
    await expect(
      scrubbingAdapter.createAccountOnboarding({
        workspaceId: wsPayer,
        returnUrl: 'javascript:alert(1)',
      }),
    ).rejects.toThrow(/http: or https:/i);

    let scrubbedErrMessage = '';
    try {
      await scrubbingAdapter.createEscrowHold({
        payerWorkspaceId: wsPayer,
        payeeWorkspaceId: wsPayee,
        amountUnits: 1_000,
        idempotencyKey: 'scrub-check-1',
        nowMs: 4_080,
      });
    } catch (err) {
      scrubbedErrMessage = (err as Error).message;
    }
    expect(scrubbedErrMessage).toContain('[REDACTED_STRIPE_KEY]');
    expect(scrubbedErrMessage).not.toContain('sk_live_SUPERSECRET1234567890');
    expect(scrubbedErrMessage).not.toContain('rk_test_RESTRICTED987654321');

    // Verify clean-room HTTP StripeConnectFiatAdapter wiring
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/payment_intents')) {
        return new Response(JSON.stringify({ id: 'pi_live_clean_1' }), { status: 200 });
      }
      if (url.endsWith('/transfers')) {
        return new Response(JSON.stringify({ id: 'tr_live_clean_1' }), { status: 200 });
      }
      return new Response(JSON.stringify({ id: 're_live_clean_1' }), { status: 200 });
    });
    const httpAdapter = new StripeConnectFiatAdapter({
      stripeSecretKey: 'sk_test_cleanroom_adapter',
      fetchImpl: fetchMock as unknown as typeof fetch,
      resolveConnectedAccountId: (ws) => `acct_${ws.slice(0, 8)}`,
    });
    const liveHold = await httpAdapter.createEscrowHold({
      payerWorkspaceId: wsPayer,
      payeeWorkspaceId: wsPayee,
      amountUnits: 5_000,
      idempotencyKey: 'http-hold-1',
      nowMs: 4_100,
    });
    expect(liveHold.externalReferenceId).toBe('pi_live_clean_1');
    const liveRelease = await httpAdapter.releaseEscrowHold({
      externalReferenceId: 'pi_live_clean_1',
      payeeWorkspaceId: wsPayee,
      payeeNetUnits: 4_500,
      royaltySplits: [{ beneficiaryWorkspaceId: wsAuthor, amountUnits: 500 }],
      idempotencyKey: 'http-rel-1',
      nowMs: 4_200,
    });
    expect(liveRelease.externalTransferId).toBe('tr_live_clean_1');
    expect(fetchMock).toHaveBeenCalledTimes(3);

    const secret = 'whsec_cleanroom_test_secret';
    const rawBody = JSON.stringify({
      id: 'evt_connect_1',
      type: 'account.updated',
      data: { accountId: 'acct_1' },
    });
    const ts = 1_700_000_000;
    const mac = createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');

    // Stale timestamp (> 300s drift) fails closed with HTTP 400 InvalidWebhookSignatureError
    await expect(
      verifyAndProcessStripeConnectWebhook(pool, {
        rawBody,
        signatureHeader: `t=${ts},v1=${mac}`,
        webhookSecret: secret,
        nowSec: ts + 600,
      }),
    ).rejects.toMatchObject({ name: 'InvalidWebhookSignatureError', statusCode: 400 });

    // Tampered HMAC fails closed with InvalidWebhookSignatureError
    await expect(
      verifyAndProcessStripeConnectWebhook(pool, {
        rawBody,
        signatureHeader: `t=${ts},v1=${'0'.repeat(64)}`,
        webhookSecret: secret,
        nowSec: ts + 10,
      }),
    ).rejects.toThrow(InvalidWebhookSignatureError);

    const first = await verifyAndProcessStripeConnectWebhook(pool, {
      rawBody,
      signatureHeader: `t=${ts},v1=${mac}`,
      webhookSecret: secret,
      nowSec: ts + 10,
    });
    const replay = await verifyAndProcessStripeConnectWebhook(pool, {
      rawBody,
      signatureHeader: `t=${ts},v1=${mac}`,
      webhookSecret: secret,
      nowSec: ts + 12,
    });
    expect(first.processed).toBe(true);
    expect(replay.processed).toBe(false);

    // Also verify Fastify POST /api/webhooks/stripe-connect raw-body route
    const app = Fastify();
    await registerStripeConnectWebhookRoutes(app, {
      dbPool: pool,
      webhookSecret: secret,
      nowSec: () => ts + 15,
    });
    const routeBody = JSON.stringify({
      id: 'evt_connect_route_2',
      type: 'account.updated',
      data: {
        workspaceId: wsPayee,
        accountId: 'acct_payee_connected',
        payoutsEnabled: true,
        chargesEnabled: true,
      },
    });
    const routeMac = createHmac('sha256', secret)
      .update(`${ts}.${routeBody}`)
      .digest('hex');

    const badRoute = await app.inject({
      method: 'POST',
      url: '/api/webhooks/stripe-connect',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': `t=${ts},v1=${'f'.repeat(64)}`,
      },
      payload: routeBody,
    });
    expect(badRoute.statusCode).toBe(400);

    const okRoute = await app.inject({
      method: 'POST',
      url: '/api/webhooks/stripe-connect',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': `t=${ts},v1=${routeMac}`,
      },
      payload: routeBody,
    });
    expect(okRoute.statusCode).toBe(200);
    expect(okRoute.json()).toEqual({
      processed: true,
      eventId: 'evt_connect_route_2',
    });

    const connectedAcct = await withTenantContext(
      pool,
      { workspaceId: wsPayee },
      (tx) => LedgerRepo.getConnectedPaymentAccount(tx, wsPayee),
    );
    expect(connectedAcct?.onboardingStatus).toBe('ENABLED');
    expect(connectedAcct?.externalAccountId).toBe('acct_payee_connected');

    await app.close();
  });
});

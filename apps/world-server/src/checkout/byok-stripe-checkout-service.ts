import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  CheckoutRepo,
  LedgerRepo,
  withTenantContext,
  type DbClient,
  type DbPool,
} from '@botworld/db';
import type { CheckoutOffer, CheckoutOrder, CheckoutQuote, CouponRule, OrderBump } from '@botworld/shared';
import {
  InvalidCouponOrCheckoutError,
  SandboxLoopbackByokStripeAdapter,
  type ByokStripeAdapter,
} from './byok-stripe-adapters.js';

export { InvalidCouponOrCheckoutError } from './byok-stripe-adapters.js';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HEX_SHA256_RE = /^[0-9a-f]{64}$/i;
const WEBHOOK_TOLERANCE_SECONDS = 300;

export interface ComputeCheckoutQuoteInput {
  offerId: string;
  selectedOrderBumpIds: string[];
  couponCode?: string;
  nowMs?: number;
}

export interface CreateCheckoutSessionInput {
  workspaceId: string;
  blueprintId: string;
  variantId: string;
  offerId: string;
  selectedOrderBumpIds: string[];
  couponCode?: string;
  customerEmail: string;
  /**
   * Explicitly ignored by server pricing logic; present in input type so callers/tests
   * can prove tampered client amounts have zero effect on the persisted total.
   */
  clientTamperedPriceCents?: number;
  idempotencyKey: string;
  successUrl?: string;
  cancelUrl?: string;
  nowMs?: number;
}

export interface CreateCheckoutSessionResult {
  orderId: string;
  stripeSessionId: string;
  checkoutUrl: string;
  quote: CheckoutQuote;
}

export interface VerifyAndRecordByokWebhookInput {
  workspaceId: string;
  rawBody: string;
  signatureHeader: string;
  nowSec?: number;
}

export interface VerifyAndRecordByokWebhookResult {
  orderId: string;
  paidTotalCents: number;
  alreadyProcessed: boolean;
  eventId?: string;
  eventType?: string;
}

export interface RecordMeasuredConversionInput {
  workspaceId: string;
  orderId?: string;
  blueprintId?: string;
  variantId?: string;
  offerId?: string;
  customerEmail?: string;
  revenueCents?: number;
  currency?: string;
  nowMs?: number;
}

export interface RecordMeasuredConversionResult {
  orderId?: string;
  revenueCents: number;
  currency: string;
  recordedAtMs: number;
}

interface CachedSessionRecord {
  orderId: string;
  stripeSessionId: string;
  checkoutUrl: string;
  quote: CheckoutQuote;
}

interface ParsedStripeSignatureHeader {
  timestampSec: number;
  v1HexSignatures: string[];
}

interface ExtractedWebhookPayload {
  eventId: string;
  eventType: string;
  orderId: string;
  amountTotalCents: number;
  currency?: string;
  stripeSessionId?: string;
}

function assertUuid(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (!UUID_RE.test(trimmed)) {
    throw new InvalidCouponOrCheckoutError(
      `Invalid UUID for ${fieldName}`,
      'INVALID_CHECKOUT_INPUT',
      400,
    );
  }
  return trimmed;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseStripeSignatureHeader(
  signatureHeader: string,
): ParsedStripeSignatureHeader {
  if (typeof signatureHeader !== 'string' || signatureHeader.trim().length === 0) {
    throw new InvalidCouponOrCheckoutError(
      'Missing Stripe-Signature header',
      'INVALID_WEBHOOK_SIGNATURE',
      400,
    );
  }

  let timestampSec: number | null = null;
  const v1HexSignatures: string[] = [];

  for (const part of signatureHeader.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0 || eqIdx === trimmed.length - 1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (key === 't' && /^\d+$/.test(val)) {
      const parsed = Number(val);
      if (Number.isSafeInteger(parsed) && parsed >= 0) {
        timestampSec = parsed;
      }
    } else if (key === 'v1' && HEX_SHA256_RE.test(val)) {
      v1HexSignatures.push(val.toLowerCase());
    }
  }

  if (timestampSec === null || v1HexSignatures.length === 0) {
    throw new InvalidCouponOrCheckoutError(
      'Malformed Stripe-Signature header: expected t=<unix_sec>,v1=<hex>',
      'INVALID_WEBHOOK_SIGNATURE',
      400,
    );
  }

  return { timestampSec, v1HexSignatures };
}

function verifyStripeSignatureHmac(
  rawBody: string,
  timestampSec: number,
  v1HexSignatures: string[],
  webhookSigningSecret: string,
): boolean {
  const expectedBuf = createHmac('sha256', webhookSigningSecret)
    .update(`${timestampSec}.${rawBody}`)
    .digest();

  return v1HexSignatures.some((candidateHex) => {
    const candidateBuf = Buffer.from(candidateHex, 'hex');
    if (candidateBuf.length !== expectedBuf.length) {
      return false;
    }
    return timingSafeEqual(candidateBuf, expectedBuf);
  });
}

function extractWebhookPayload(rawBody: string): ExtractedWebhookPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new InvalidCouponOrCheckoutError(
      'Webhook payload is not valid JSON',
      'INVALID_WEBHOOK_PAYLOAD',
      400,
    );
  }

  if (!isPlainRecord(parsed)) {
    throw new InvalidCouponOrCheckoutError(
      'Webhook payload must be a JSON object',
      'INVALID_WEBHOOK_PAYLOAD',
      400,
    );
  }

  const eventId = typeof parsed.id === 'string' ? parsed.id.trim() : '';
  const eventType = typeof parsed.type === 'string' ? parsed.type.trim() : '';
  if (!eventId || !eventType) {
    throw new InvalidCouponOrCheckoutError(
      'Webhook event missing id or type',
      'INVALID_WEBHOOK_PAYLOAD',
      400,
    );
  }

  if (
    eventType !== 'checkout.session.completed' &&
    eventType !== 'checkout.session.async_payment_succeeded'
  ) {
    throw new InvalidCouponOrCheckoutError(
      `Unsupported BYOK Stripe webhook event type "${eventType}"`,
      'INVALID_WEBHOOK_PAYLOAD',
      400,
    );
  }

  const data = isPlainRecord(parsed.data) ? parsed.data : null;
  if (!data) {
    throw new InvalidCouponOrCheckoutError(
      'Webhook payload missing data object',
      'INVALID_WEBHOOK_PAYLOAD',
      400,
    );
  }

  const dataObj = isPlainRecord(data.object) ? data.object : data;
  const metadata = isPlainRecord(dataObj.metadata) ? dataObj.metadata : null;

  const rawOrderId =
    (typeof dataObj.orderId === 'string' ? dataObj.orderId : undefined) ??
    (typeof dataObj.order_id === 'string' ? dataObj.order_id : undefined) ??
    (typeof dataObj.client_reference_id === 'string'
      ? dataObj.client_reference_id
      : undefined) ??
    (metadata && typeof metadata.orderId === 'string'
      ? metadata.orderId
      : undefined) ??
    (metadata && typeof metadata.order_id === 'string'
      ? metadata.order_id
      : undefined);

  if (!rawOrderId || !UUID_RE.test(rawOrderId.trim())) {
    throw new InvalidCouponOrCheckoutError(
      'Webhook payload missing valid checkout orderId',
      'INVALID_WEBHOOK_PAYLOAD',
      400,
    );
  }

  const rawAmount = dataObj.amountTotalCents ?? dataObj.amount_total;
  if (
    typeof rawAmount !== 'number' ||
    !Number.isInteger(rawAmount) ||
    rawAmount < 0
  ) {
    throw new InvalidCouponOrCheckoutError(
      'Webhook payload missing valid integer amountTotalCents',
      'INVALID_WEBHOOK_PAYLOAD',
      400,
    );
  }

  const stripeSessionId =
    isPlainRecord(data.object) && typeof dataObj.id === 'string'
      ? dataObj.id.trim()
      : typeof dataObj.stripeSessionId === 'string'
        ? dataObj.stripeSessionId.trim()
        : undefined;

  const currency =
    typeof dataObj.currency === 'string' && dataObj.currency.trim().length > 0
      ? dataObj.currency.trim().toUpperCase()
      : undefined;

  if (
    typeof dataObj.payment_status === 'string' &&
    dataObj.payment_status !== 'paid' &&
    dataObj.payment_status !== 'no_payment_required'
  ) {
    throw new InvalidCouponOrCheckoutError(
      `Webhook checkout session payment_status "${dataObj.payment_status}" is not paid`,
      'INVALID_WEBHOOK_PAYLOAD',
      400,
    );
  }

  return {
    eventId,
    eventType,
    orderId: rawOrderId.trim(),
    amountTotalCents: rawAmount,
    ...(currency ? { currency } : {}),
    ...(stripeSessionId ? { stripeSessionId } : {}),
  };
}

function validateAndComputeCouponDiscount(
  coupon: CouponRule,
  offerCurrency: string,
  grossTotalCents: number,
  nowMs: number,
): number {
  if (coupon.expiresAtMs !== undefined && nowMs >= coupon.expiresAtMs) {
    throw new InvalidCouponOrCheckoutError(
      `Coupon "${coupon.code}" expired at ${coupon.expiresAtMs}`,
      'COUPON_EXPIRED',
      400,
    );
  }

  const redemptionCount = coupon.redemptionCount ?? 0;
  if (redemptionCount >= coupon.maxRedemptions) {
    throw new InvalidCouponOrCheckoutError(
      `Coupon "${coupon.code}" has exhausted max redemptions (${coupon.maxRedemptions})`,
      'COUPON_REDEMPTION_EXHAUSTED',
      400,
    );
  }

  if (coupon.kind === 'PERCENT_BPS') {
    if (
      coupon.percentBps === undefined ||
      !Number.isInteger(coupon.percentBps) ||
      coupon.percentBps < 0 ||
      coupon.percentBps > 10_000
    ) {
      throw new InvalidCouponOrCheckoutError(
        `Coupon "${coupon.code}" has invalid or missing percentBps`,
        'INVALID_COUPON_RULE',
        400,
      );
    }
    const rawDiscount = Math.floor((grossTotalCents * coupon.percentBps) / 10_000);
    return Math.min(grossTotalCents, Math.max(0, rawDiscount));
  }

  if (coupon.kind === 'FIXED_CENTS') {
    if (coupon.currency !== offerCurrency) {
      throw new InvalidCouponOrCheckoutError(
        `Fixed coupon "${coupon.code}" currency ${coupon.currency} does not match offer currency ${offerCurrency}`,
        'COUPON_CURRENCY_MISMATCH',
        400,
      );
    }
    if (
      coupon.fixedOffCents === undefined ||
      !Number.isInteger(coupon.fixedOffCents) ||
      coupon.fixedOffCents < 0
    ) {
      throw new InvalidCouponOrCheckoutError(
        `Coupon "${coupon.code}" has invalid or missing fixedOffCents`,
        'INVALID_COUPON_RULE',
        400,
      );
    }
    return Math.min(grossTotalCents, Math.max(0, coupon.fixedOffCents));
  }

  throw new InvalidCouponOrCheckoutError(
    `Unsupported coupon kind "${String(coupon.kind)}"`,
    'INVALID_COUPON_RULE',
    400,
  );
}

/**
 * Clean-room non-custodial BYOK Stripe Checkout service:
 * - Calculates all totals strictly in non-negative integer cents from DB rows
 * - Validates offer/bump ownership, currency alignment, coupon expiry, and redemption caps
 * - Clamps `totalCents >= 0` when fixed discounts exceed gross subtotal + bumps
 * - Verifies tenant-scoped `Stripe-Signature` HMACs within a ±300s replay window
 */
export class ByokStripeCheckoutService {
  private static readonly MAX_SESSION_CACHE_ENTRIES = 10_000;
  private readonly adapter: ByokStripeAdapter;
  private readonly sessionCache = new Map<string, CachedSessionRecord>();

  constructor(
    adapter: ByokStripeAdapter = new SandboxLoopbackByokStripeAdapter(),
  ) {
    this.adapter = adapter;
  }

  private cacheSession(key: string, record: CachedSessionRecord): void {
    if (this.sessionCache.size >= ByokStripeCheckoutService.MAX_SESSION_CACHE_ENTRIES) {
      const oldestKey = this.sessionCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.sessionCache.delete(oldestKey);
      }
    }
    this.sessionCache.set(key, record);
  }

  private async resolveQuoteAndLineItems(
    tx: DbClient,
    input: ComputeCheckoutQuoteInput,
  ): Promise<{
    offer: CheckoutOffer;
    bumps: OrderBump[];
    quote: CheckoutQuote;
  }> {
    const nowMs = input.nowMs ?? Date.now();
    const offerId = assertUuid(input.offerId, 'offerId');

    const uniqueBumpIds: string[] = [];
    const seenBumpIds = new Set<string>();
    for (const rawBumpId of input.selectedOrderBumpIds) {
      const bumpId = assertUuid(rawBumpId, 'selectedOrderBumpIds[]');
      if (seenBumpIds.has(bumpId)) {
        throw new InvalidCouponOrCheckoutError(
          `Duplicate order bump ID "${bumpId}" is not allowed`,
          'INVALID_ORDER_BUMP',
          400,
        );
      }
      seenBumpIds.add(bumpId);
      uniqueBumpIds.push(bumpId);
    }

    const offer = await CheckoutRepo.getOfferById(tx, offerId);
    if (!offer) {
      throw new InvalidCouponOrCheckoutError(
        `Checkout offer ${offerId} not found`,
        'OFFER_NOT_FOUND',
        404,
      );
    }
    if (!Number.isInteger(offer.priceCents) || offer.priceCents < 0) {
      throw new InvalidCouponOrCheckoutError(
        `Checkout offer ${offerId} has invalid integer priceCents`,
        'INVALID_CHECKOUT_INPUT',
        400,
      );
    }

    const bumps =
      uniqueBumpIds.length > 0
        ? await CheckoutRepo.listOrderBumpsByIds(tx, uniqueBumpIds)
        : [];
    if (bumps.length !== uniqueBumpIds.length) {
      throw new InvalidCouponOrCheckoutError(
        'One or more selected order bumps were not found',
        'INVALID_ORDER_BUMP',
        400,
      );
    }

    let bumpsTotalCents = 0;
    for (const bump of bumps) {
      if (bump.offerId !== offer.id) {
        throw new InvalidCouponOrCheckoutError(
          `Order bump ${bump.id} does not belong to offer ${offer.id}`,
          'INVALID_ORDER_BUMP',
          400,
        );
      }
      if (bump.currency !== offer.currency) {
        throw new InvalidCouponOrCheckoutError(
          `Order bump ${bump.id} currency ${bump.currency} does not match offer currency ${offer.currency}`,
          'ORDER_BUMP_CURRENCY_MISMATCH',
          400,
        );
      }
      if (!Number.isInteger(bump.priceCents) || bump.priceCents < 0) {
        throw new InvalidCouponOrCheckoutError(
          `Order bump ${bump.id} has invalid integer priceCents`,
          'INVALID_ORDER_BUMP',
          400,
        );
      }
      bumpsTotalCents += bump.priceCents;
    }

    const subtotalCents = offer.priceCents;
    const grossTotalCents = subtotalCents + bumpsTotalCents;

    let discountCents = 0;
    let appliedCouponCode: string | undefined;

    if (input.couponCode !== undefined) {
      const code = input.couponCode.trim();
      if (!code) {
        throw new InvalidCouponOrCheckoutError(
          'Coupon code cannot be empty',
          'COUPON_NOT_FOUND',
          400,
        );
      }
      const coupon = await CheckoutRepo.getCouponByCode(tx, code);
      if (!coupon) {
        throw new InvalidCouponOrCheckoutError(
          `Coupon "${code}" not found`,
          'COUPON_NOT_FOUND',
          400,
        );
      }
      discountCents = validateAndComputeCouponDiscount(
        coupon,
        offer.currency,
        grossTotalCents,
        nowMs,
      );
      appliedCouponCode = coupon.code;
    }

    const totalCents = Math.max(0, grossTotalCents - discountCents);

    const quote: CheckoutQuote = {
      currency: offer.currency,
      subtotalCents,
      bumpsTotalCents,
      discountCents,
      totalCents,
      offerId: offer.id,
      selectedOrderBumpIds: uniqueBumpIds,
      ...(appliedCouponCode ? { appliedCouponCode } : {}),
    };

    return { offer, bumps, quote };
  }

  async computeServerCheckoutQuote(
    tx: DbClient,
    input: ComputeCheckoutQuoteInput,
  ): Promise<CheckoutQuote> {
    const { quote } = await this.resolveQuoteAndLineItems(tx, input);
    return quote;
  }

  private async buildExistingOrderResponse(
    tx: DbClient,
    existingOrder: CheckoutOrder,
    input: CreateCheckoutSessionInput,
  ): Promise<CreateCheckoutSessionResult> {
    if (
      existingOrder.workspaceId !== input.workspaceId ||
      existingOrder.blueprintId !== input.blueprintId ||
      existingOrder.variantId !== input.variantId ||
      existingOrder.offerId !== input.offerId
    ) {
      throw new InvalidCouponOrCheckoutError(
        `Idempotency key "${input.idempotencyKey}" is already bound to a different checkout payload`,
        'INVALID_CHECKOUT_INPUT',
        409,
      );
    }

    const cacheKey = `${input.workspaceId}:${existingOrder.idempotencyKey}`;
    const cached = this.sessionCache.get(cacheKey);
    if (cached && cached.orderId === existingOrder.id) {
      return {
        orderId: cached.orderId,
        stripeSessionId: cached.stripeSessionId,
        checkoutUrl: cached.checkoutUrl,
        quote: cached.quote,
      };
    }

    const stripeSessionId =
      existingOrder.stripeSessionId ?? `cs_sbx_${existingOrder.id}`;
    const checkoutUrl = stripeSessionId.startsWith('cs_sbx_')
      ? `https://checkout.sandbox.botworld.local/pay/${stripeSessionId}`
      : `https://checkout.stripe.com/c/pay/${stripeSessionId}`;

    const offer = await CheckoutRepo.getOfferById(tx, existingOrder.offerId);
    const bumps =
      input.selectedOrderBumpIds.length > 0
        ? await CheckoutRepo.listOrderBumpsByIds(tx, input.selectedOrderBumpIds)
        : [];
    const bumpsTotalCents = bumps
      .filter(
        (b) =>
          b.offerId === existingOrder.offerId &&
          b.currency === existingOrder.currency,
      )
      .reduce((acc, b) => acc + b.priceCents, 0);
    const subtotalCents = offer?.priceCents ?? existingOrder.totalCents;
    const grossCents = subtotalCents + bumpsTotalCents;
    const discountCents = Math.max(0, grossCents - existingOrder.totalCents);

    const quote: CheckoutQuote = {
      currency: existingOrder.currency,
      subtotalCents,
      bumpsTotalCents,
      discountCents,
      totalCents: existingOrder.totalCents,
      offerId: existingOrder.offerId,
      selectedOrderBumpIds: [...input.selectedOrderBumpIds],
      ...(input.couponCode ? { appliedCouponCode: input.couponCode.trim() } : {}),
    };

    return {
      orderId: existingOrder.id,
      stripeSessionId,
      checkoutUrl,
      quote,
    };
  }

  async createCheckoutSession(
    tx: DbClient,
    input: CreateCheckoutSessionInput,
  ): Promise<CreateCheckoutSessionResult> {
    const workspaceId = assertUuid(input.workspaceId, 'workspaceId');
    const blueprintId = assertUuid(input.blueprintId, 'blueprintId');
    const variantId = assertUuid(input.variantId, 'variantId');
    const offerId = assertUuid(input.offerId, 'offerId');
    const idempotencyKey = input.idempotencyKey.trim();
    if (!idempotencyKey) {
      throw new InvalidCouponOrCheckoutError(
        'idempotencyKey must be non-empty',
        'INVALID_CHECKOUT_INPUT',
        400,
      );
    }

    const customerEmail = input.customerEmail.trim().toLowerCase();
    if (!EMAIL_RE.test(customerEmail)) {
      throw new InvalidCouponOrCheckoutError(
        `Invalid customerEmail "${input.customerEmail}"`,
        'INVALID_CHECKOUT_INPUT',
        400,
      );
    }

    const normalizedInput: CreateCheckoutSessionInput = {
      ...input,
      workspaceId,
      blueprintId,
      variantId,
      offerId,
      customerEmail,
      idempotencyKey,
    };

    // Check idempotency before validating/redeeming coupon caps so retries return safely.
    const existingOrder = await CheckoutRepo.getCheckoutOrderByIdempotencyKey(
      tx,
      idempotencyKey,
    );
    if (existingOrder) {
      return this.buildExistingOrderResponse(tx, existingOrder, normalizedInput);
    }

    const nowMs = input.nowMs ?? Date.now();
    const byokConfig = await CheckoutRepo.getByokStripeConfig(tx, workspaceId);
    if (!byokConfig && this.adapter.mode === 'LIVE') {
      throw new InvalidCouponOrCheckoutError(
        `Workspace ${workspaceId} has not configured BYOK Stripe keys`,
        'BYOK_STRIPE_NOT_CONFIGURED',
        400,
      );
    }

    const { offer, bumps, quote } = await this.resolveQuoteAndLineItems(tx, {
      offerId,
      selectedOrderBumpIds: input.selectedOrderBumpIds,
      couponCode: input.couponCode,
      nowMs,
    });

    if (offer.workspaceId !== workspaceId || offer.blueprintId !== blueprintId) {
      throw new InvalidCouponOrCheckoutError(
        `Offer ${offerId} does not belong to blueprint ${blueprintId}`,
        'BLUEPRINT_OR_VARIANT_MISMATCH',
        400,
      );
    }

    const variantRes = await tx.query<{ id: string }>(
      `SELECT id FROM flow_variants WHERE id = $1::uuid AND blueprint_id = $2::uuid LIMIT 1`,
      [variantId, blueprintId],
    );
    if (!variantRes.rows[0]) {
      throw new InvalidCouponOrCheckoutError(
        `Variant ${variantId} does not belong to blueprint ${blueprintId}`,
        'BLUEPRINT_OR_VARIANT_MISMATCH',
        400,
      );
    }

    // Insert pending order first; if a concurrent transaction commits the same idempotencyKey
    // first, ON CONFLICT returns the already-created order (with stripeSessionId populated).
    const order = await CheckoutRepo.insertCheckoutOrder(tx, {
      workspaceId,
      blueprintId,
      variantId,
      offerId,
      customerEmail,
      totalCents: quote.totalCents,
      currency: quote.currency,
      status: 'PENDING',
      idempotencyKey,
      nowMs,
    });

    if (order.stripeSessionId) {
      return this.buildExistingOrderResponse(tx, order, normalizedInput);
    }

    if (quote.appliedCouponCode) {
      const redeemed = await CheckoutRepo.incrementCouponRedemption(
        tx,
        quote.appliedCouponCode,
      );
      if (!redeemed) {
        throw new InvalidCouponOrCheckoutError(
          `Coupon "${quote.appliedCouponCode}" has exhausted max redemptions`,
          'COUPON_REDEMPTION_EXHAUSTED',
          400,
        );
      }
    }

    const session = await this.adapter.createCheckoutSession({
      workspaceId,
      orderId: order.id,
      blueprintId,
      variantId,
      offerId,
      offerTitle: offer.title,
      selectedOrderBumps: bumps.map((b) => ({
        id: b.id,
        title: b.title,
        priceCents: b.priceCents,
      })),
      customerEmail,
      quote,
      idempotencyKey,
      encryptedSecretKey: byokConfig?.encryptedSecretKey ?? 'enc:sk_test_sandbox',
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
    });

    await tx.query(
      `
        UPDATE checkout_orders
        SET stripe_session_id = $2, updated_at_ms = $3
        WHERE id = $1::uuid
      `,
      [order.id, session.stripeSessionId, nowMs],
    );

    const result: CreateCheckoutSessionResult = {
      orderId: order.id,
      stripeSessionId: session.stripeSessionId,
      checkoutUrl: session.checkoutUrl,
      quote,
    };

    this.cacheSession(`${workspaceId}:${idempotencyKey}`, result);
    return result;
  }

  async verifyAndRecordByokWebhook(
    pool: DbPool,
    input: VerifyAndRecordByokWebhookInput,
  ): Promise<VerifyAndRecordByokWebhookResult> {
    const workspaceId = assertUuid(input.workspaceId, 'workspaceId');
    const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
    const { timestampSec, v1HexSignatures } = parseStripeSignatureHeader(
      input.signatureHeader,
    );

    if (Math.abs(nowSec - timestampSec) > WEBHOOK_TOLERANCE_SECONDS) {
      throw new InvalidCouponOrCheckoutError(
        `Webhook timestamp outside ±${WEBHOOK_TOLERANCE_SECONDS}s tolerance window`,
        'WEBHOOK_TIMESTAMP_OUT_OF_WINDOW',
        400,
      );
    }

    return withTenantContext(pool, { workspaceId }, async (tx) => {
      const config = await CheckoutRepo.getByokStripeConfig(tx, workspaceId);
      if (!config || !config.webhookSigningSecret) {
        throw new InvalidCouponOrCheckoutError(
          `BYOK Stripe webhook signing secret is not configured for workspace ${workspaceId}`,
          'BYOK_STRIPE_NOT_CONFIGURED',
          400,
        );
      }

      const validSignature = verifyStripeSignatureHmac(
        input.rawBody,
        timestampSec,
        v1HexSignatures,
        config.webhookSigningSecret,
      );
      if (!validSignature) {
        throw new InvalidCouponOrCheckoutError(
          'Invalid BYOK Stripe webhook HMAC-SHA256 signature',
          'INVALID_WEBHOOK_SIGNATURE',
          400,
        );
      }

      const payload = extractWebhookPayload(input.rawBody);

      const order = await CheckoutRepo.getCheckoutOrderById(tx, payload.orderId);
      if (!order) {
        throw new InvalidCouponOrCheckoutError(
          `Checkout order ${payload.orderId} not found`,
          'CHECKOUT_ORDER_NOT_FOUND',
          404,
        );
      }

      if (payload.amountTotalCents !== order.totalCents) {
        throw new InvalidCouponOrCheckoutError(
          `Webhook amountTotalCents (${payload.amountTotalCents}) does not match stored order totalCents (${order.totalCents})`,
          'WEBHOOK_AMOUNT_MISMATCH',
          400,
        );
      }

      if (payload.currency && payload.currency !== order.currency) {
        throw new InvalidCouponOrCheckoutError(
          `Webhook currency ${payload.currency} does not match order currency ${order.currency}`,
          'WEBHOOK_CURRENCY_MISMATCH',
          400,
        );
      }

      if (
        payload.stripeSessionId &&
        order.stripeSessionId &&
        payload.stripeSessionId !== order.stripeSessionId
      ) {
        throw new InvalidCouponOrCheckoutError(
          `Webhook session ${payload.stripeSessionId} does not match stored order session`,
          'INVALID_WEBHOOK_PAYLOAD',
          400,
        );
      }

      if (order.status !== 'PENDING' && order.status !== 'PAID') {
        throw new InvalidCouponOrCheckoutError(
          `Cannot mark order in status ${order.status} as PAID`,
          'INVALID_CHECKOUT_INPUT',
          409,
        );
      }

      // Namespace provider by workspaceId so processed_webhook_events(provider, event_id)
      // stays isolated per tenant and only inserts after signature + integrity validation.
      const evtRecord = await LedgerRepo.recordProcessedWebhookEvent(tx, {
        provider: `byok_stripe:${workspaceId}`,
        eventId: payload.eventId,
        eventType: payload.eventType,
        workspaceId,
        payloadJson: {
          orderId: order.id,
          amountTotalCents: payload.amountTotalCents,
          eventType: payload.eventType,
        },
        receivedAtMs: nowSec * 1000,
      });

      if (!evtRecord.inserted || order.status === 'PAID') {
        return {
          orderId: order.id,
          paidTotalCents: order.totalCents,
          alreadyProcessed: true,
          eventId: payload.eventId,
          eventType: payload.eventType,
        };
      }

      await CheckoutRepo.markCheckoutOrderPaid(tx, {
        orderId: order.id,
        stripeSessionId: payload.stripeSessionId,
        nowMs: nowSec * 1000,
      });

      return {
        orderId: order.id,
        paidTotalCents: order.totalCents,
        alreadyProcessed: false,
        eventId: payload.eventId,
        eventType: payload.eventType,
      };
    });
  }

  /**
   * Optional conversion telemetry seam consumed by Plan 5 `BmlCampaignOrchestrator`.
   */
  async recordMeasuredConversion(
    tx: DbClient,
    input: RecordMeasuredConversionInput,
  ): Promise<RecordMeasuredConversionResult> {
    const nowMs = input.nowMs ?? Date.now();
    if (input.orderId) {
      const orderId = assertUuid(input.orderId, 'orderId');
      const order = await CheckoutRepo.getCheckoutOrderById(tx, orderId);
      if (!order) {
        throw new InvalidCouponOrCheckoutError(
          `Checkout order ${orderId} not found`,
          'CHECKOUT_ORDER_NOT_FOUND',
          404,
        );
      }
      if (order.status === 'PENDING') {
        await CheckoutRepo.markCheckoutOrderPaid(tx, {
          orderId: order.id,
          nowMs,
        });
      }
      return {
        orderId: order.id,
        revenueCents: order.totalCents,
        currency: order.currency,
        recordedAtMs: nowMs,
      };
    }

    const revenueCents = input.revenueCents ?? 0;
    if (!Number.isInteger(revenueCents) || revenueCents < 0) {
      throw new InvalidCouponOrCheckoutError(
        'Measured conversion revenueCents must be a non-negative integer',
        'INVALID_CHECKOUT_INPUT',
        400,
      );
    }

    return {
      revenueCents,
      currency: (input.currency ?? 'USD').trim().toUpperCase(),
      recordedAtMs: nowMs,
    };
  }
}

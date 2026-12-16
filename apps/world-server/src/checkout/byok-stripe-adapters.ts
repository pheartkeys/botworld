import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import type { CheckoutQuote } from '@botworld/shared';

export const STRIPE_CHECKOUT_SESSIONS_ENDPOINT =
  'https://api.stripe.com/v1/checkout/sessions' as const;

export type CheckoutErrorCode =
  | 'INVALID_COUPON_OR_CHECKOUT'
  | 'OFFER_NOT_FOUND'
  | 'INVALID_ORDER_BUMP'
  | 'ORDER_BUMP_CURRENCY_MISMATCH'
  | 'COUPON_NOT_FOUND'
  | 'COUPON_EXPIRED'
  | 'COUPON_REDEMPTION_EXHAUSTED'
  | 'COUPON_CURRENCY_MISMATCH'
  | 'INVALID_COUPON_RULE'
  | 'BYOK_STRIPE_NOT_CONFIGURED'
  | 'INVALID_CHECKOUT_INPUT'
  | 'BLUEPRINT_OR_VARIANT_MISMATCH'
  | 'INVALID_WEBHOOK_SIGNATURE'
  | 'WEBHOOK_TIMESTAMP_OUT_OF_WINDOW'
  | 'INVALID_WEBHOOK_PAYLOAD'
  | 'CHECKOUT_ORDER_NOT_FOUND'
  | 'WEBHOOK_AMOUNT_MISMATCH'
  | 'WEBHOOK_CURRENCY_MISMATCH'
  | 'STRIPE_UPSTREAM_ERROR';

export class InvalidCouponOrCheckoutError extends Error {
  readonly code: CheckoutErrorCode | string;
  readonly statusCode: number;

  constructor(
    message: string,
    code: CheckoutErrorCode | string = 'INVALID_COUPON_OR_CHECKOUT',
    statusCode = 400,
  ) {
    super(message);
    this.name = 'InvalidCouponOrCheckoutError';
    this.code = code;
    this.statusCode = statusCode;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface ByokStripeSelectedBumpLine {
  id: string;
  title: string;
  priceCents: number;
}

export interface ByokStripeCreateSessionInput {
  workspaceId: string;
  orderId: string;
  blueprintId: string;
  variantId: string;
  offerId: string;
  offerTitle: string;
  selectedOrderBumps: ByokStripeSelectedBumpLine[];
  customerEmail: string;
  quote: CheckoutQuote;
  idempotencyKey: string;
  encryptedSecretKey: string;
  successUrl?: string;
  cancelUrl?: string;
}

export interface ByokStripeCreateSessionResult {
  stripeSessionId: string;
  checkoutUrl: string;
  mode: 'SANDBOX' | 'LIVE';
}

export interface ByokStripeAdapter {
  readonly mode: 'SANDBOX' | 'LIVE';
  createCheckoutSession(
    input: ByokStripeCreateSessionInput,
  ): Promise<ByokStripeCreateSessionResult>;
}

const AES_PREFIX = 'enc:v1:';
const STRIPE_KEY_RE = /^(?:sk|rk)_[A-Za-z0-9_]{6,}$/;

function deriveAesKey(secret: string): Buffer {
  return createHash('sha256').update(secret, 'utf8').digest();
}

function scrubStripeSecrets(text: string): string {
  return text.replace(/\b(?:sk|rk)_[A-Za-z0-9_]+\b/g, '[REDACTED_STRIPE_KEY]');
}

/**
 * Encrypts a BYOK Stripe secret key (`sk_*` / `rk_*`) using AES-256-GCM (`enc:v1:...`).
 */
export function encryptByokSecretKey(
  plaintextKey: string,
  encryptionKey: string,
): string {
  const trimmed = plaintextKey.trim();
  if (!STRIPE_KEY_RE.test(trimmed)) {
    throw new InvalidCouponOrCheckoutError(
      'Invalid Stripe secret key format',
      'BYOK_STRIPE_NOT_CONFIGURED',
      400,
    );
  }
  if (!encryptionKey || encryptionKey.trim().length < 16) {
    throw new InvalidCouponOrCheckoutError(
      'BYOK encryption key must be at least 16 characters',
      'BYOK_STRIPE_NOT_CONFIGURED',
      500,
    );
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveAesKey(encryptionKey), iv);
  const encrypted = Buffer.concat([
    cipher.update(trimmed, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `${AES_PREFIX}${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Unwraps a stored `encryptedSecretKey` (`enc:v1:...` AES-GCM or `enc:sk_...` test envelope).
 */
export function decryptByokSecretKey(
  stored: string,
  encryptionKey?: string,
): string {
  const trimmed = stored.trim();
  if (!trimmed) {
    throw new InvalidCouponOrCheckoutError(
      'BYOK Stripe secret key is missing',
      'BYOK_STRIPE_NOT_CONFIGURED',
      400,
    );
  }

  let plaintext: string;
  if (trimmed.startsWith(AES_PREFIX)) {
    if (!encryptionKey || encryptionKey.trim().length < 16) {
      throw new InvalidCouponOrCheckoutError(
        'Missing BYOK decryption key for encrypted Stripe credential',
        'BYOK_STRIPE_NOT_CONFIGURED',
        500,
      );
    }
    const parts = trimmed.slice(AES_PREFIX.length).split(':');
    if (parts.length !== 3) {
      throw new InvalidCouponOrCheckoutError(
        'Malformed encrypted BYOK Stripe secret key envelope',
        'BYOK_STRIPE_NOT_CONFIGURED',
        400,
      );
    }
    try {
      const iv = Buffer.from(parts[0]!, 'hex');
      const tag = Buffer.from(parts[1]!, 'hex');
      const ciphertext = Buffer.from(parts[2]!, 'hex');
      const decipher = createDecipheriv(
        'aes-256-gcm',
        deriveAesKey(encryptionKey),
        iv,
      );
      decipher.setAuthTag(tag);
      plaintext = Buffer.concat([
        decipher.update(ciphertext),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      throw new InvalidCouponOrCheckoutError(
        'Failed to decrypt BYOK Stripe secret key',
        'BYOK_STRIPE_NOT_CONFIGURED',
        400,
      );
    }
  } else if (trimmed.startsWith('enc:')) {
    plaintext = trimmed.slice('enc:'.length);
  } else {
    plaintext = trimmed;
  }

  if (!STRIPE_KEY_RE.test(plaintext)) {
    throw new InvalidCouponOrCheckoutError(
      'Stored BYOK Stripe secret key is invalid',
      'BYOK_STRIPE_NOT_CONFIGURED',
      400,
    );
  }
  return plaintext;
}

function validateRedirectUrl(rawUrl: string, fieldName: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new InvalidCouponOrCheckoutError(
      `Invalid ${fieldName} URL`,
      'INVALID_CHECKOUT_INPUT',
      400,
    );
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new InvalidCouponOrCheckoutError(
      `${fieldName} must not contain embedded credentials`,
      'INVALID_CHECKOUT_INPUT',
      400,
    );
  }
  const isHttps = parsed.protocol === 'https:';
  const isLocalHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  if (!isHttps && !isLocalHttp) {
    throw new InvalidCouponOrCheckoutError(
      `${fieldName} must use https: (or http://localhost in development)`,
      'INVALID_CHECKOUT_INPUT',
      400,
    );
  }
  return parsed
    .toString()
    .replace(/%7BCHECKOUT_SESSION_ID%7D/gi, '{CHECKOUT_SESSION_ID}');
}

function buildDiscountedLineItems(
  input: ByokStripeCreateSessionInput,
): Array<{ name: string; amountCents: number }> {
  const rawItems = [
    { name: input.offerTitle, amountCents: input.quote.subtotalCents },
    ...input.selectedOrderBumps.map((bump) => ({
      name: bump.title,
      amountCents: bump.priceCents,
    })),
  ];

  let remainingDiscount = input.quote.discountCents;
  return rawItems.map((item) => {
    if (remainingDiscount <= 0) {
      return item;
    }
    const reduction = Math.min(item.amountCents, remainingDiscount);
    remainingDiscount -= reduction;
    return {
      name: item.name,
      amountCents: item.amountCents - reduction,
    };
  });
}

/**
 * Deterministic offline loopback BYOK Stripe adapter for sandbox and automated tests.
 */
export class SandboxLoopbackByokStripeAdapter implements ByokStripeAdapter {
  readonly mode = 'SANDBOX' as const;

  async createCheckoutSession(
    input: ByokStripeCreateSessionInput,
  ): Promise<ByokStripeCreateSessionResult> {
    const digest = createHash('sha256')
      .update(`${input.workspaceId}:${input.orderId}:${input.idempotencyKey}`)
      .digest('hex')
      .slice(0, 24);
    const stripeSessionId = `cs_sbx_${digest}`;
    return {
      stripeSessionId,
      checkoutUrl: `https://checkout.sandbox.botworld.local/pay/${stripeSessionId}`,
      mode: 'SANDBOX',
    };
  }
}

export interface LiveByokStripeHttpAdapterOptions {
  fetchImpl?: typeof fetch;
  encryptionKey?: string;
  decryptSecretKey?: (encryptedSecretKey: string) => string;
  defaultSuccessUrl?: string;
  defaultCancelUrl?: string;
  timeoutMs?: number;
}

/**
 * Non-custodial live BYOK Stripe adapter that calls strictly
 * `https://api.stripe.com/v1/checkout/sessions` with the tenant's own secret key.
 */
export class LiveByokStripeHttpAdapter implements ByokStripeAdapter {
  readonly mode = 'LIVE' as const;
  private readonly fetchImpl: typeof fetch;
  private readonly encryptionKey?: string;
  private readonly customDecryptSecretKey?: (encryptedSecretKey: string) => string;
  private readonly defaultSuccessUrl: string;
  private readonly defaultCancelUrl: string;
  private readonly timeoutMs: number;

  constructor(options: LiveByokStripeHttpAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.encryptionKey =
      options.encryptionKey ?? process.env.BOTWORLD_BYOK_ENCRYPTION_KEY;
    this.customDecryptSecretKey = options.decryptSecretKey;
    this.defaultSuccessUrl =
      options.defaultSuccessUrl ??
      'https://app.botworld.local/checkout/success?session_id={CHECKOUT_SESSION_ID}';
    this.defaultCancelUrl =
      options.defaultCancelUrl ?? 'https://app.botworld.local/checkout/cancel';
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async createCheckoutSession(
    input: ByokStripeCreateSessionInput,
  ): Promise<ByokStripeCreateSessionResult> {
    const secretKey = this.customDecryptSecretKey
      ? this.customDecryptSecretKey(input.encryptedSecretKey)
      : decryptByokSecretKey(input.encryptedSecretKey, this.encryptionKey);

    if (!STRIPE_KEY_RE.test(secretKey)) {
      throw new InvalidCouponOrCheckoutError(
        'Decrypted BYOK Stripe secret key is invalid',
        'BYOK_STRIPE_NOT_CONFIGURED',
        400,
      );
    }

    const successUrl = validateRedirectUrl(
      input.successUrl ?? this.defaultSuccessUrl,
      'successUrl',
    );
    const cancelUrl = validateRedirectUrl(
      input.cancelUrl ?? this.defaultCancelUrl,
      'cancelUrl',
    );

    const lineItems = buildDiscountedLineItems(input);
    const currencyLower = input.quote.currency.toLowerCase();

    const params = new URLSearchParams();
    params.set('mode', 'payment');
    params.set('customer_email', input.customerEmail);
    params.set('client_reference_id', input.orderId);
    params.set('success_url', successUrl);
    params.set('cancel_url', cancelUrl);

    lineItems.forEach((item, index) => {
      params.set(`line_items[${index}][price_data][currency]`, currencyLower);
      params.set(
        `line_items[${index}][price_data][product_data][name]`,
        item.name,
      );
      params.set(
        `line_items[${index}][price_data][unit_amount]`,
        String(item.amountCents),
      );
      params.set(`line_items[${index}][quantity]`, '1');
    });

    params.set('metadata[workspace_id]', input.workspaceId);
    params.set('metadata[order_id]', input.orderId);
    params.set('metadata[blueprint_id]', input.blueprintId);
    params.set('metadata[variant_id]', input.variantId);
    params.set('metadata[offer_id]', input.offerId);
    params.set('metadata[subtotal_cents]', String(input.quote.subtotalCents));
    params.set('metadata[bumps_total_cents]', String(input.quote.bumpsTotalCents));
    params.set('metadata[discount_cents]', String(input.quote.discountCents));
    params.set('metadata[total_cents]', String(input.quote.totalCents));
    if (input.quote.appliedCouponCode) {
      params.set('metadata[coupon_code]', input.quote.appliedCouponCode);
    }

    let response: Response;
    try {
      response = await this.fetchImpl(STRIPE_CHECKOUT_SESSIONS_ENDPOINT, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${secretKey}`,
          'content-type': 'application/x-www-form-urlencoded',
          'idempotency-key': `${input.workspaceId}:${input.idempotencyKey}`,
        },
        body: params.toString(),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const msg = err instanceof Error ? scrubStripeSecrets(err.message) : 'Network failure';
      throw new InvalidCouponOrCheckoutError(
        `Stripe Checkout session request failed: ${msg}`,
        'STRIPE_UPSTREAM_ERROR',
        502,
      );
    }

    let parsedBody: Record<string, unknown> | null = null;
    try {
      parsedBody = (await response.json()) as Record<string, unknown>;
    } catch {
      parsedBody = null;
    }

    if (!response.ok) {
      const stripeError =
        parsedBody && typeof parsedBody.error === 'object' && parsedBody.error !== null
          ? (parsedBody.error as Record<string, unknown>)
          : null;
      const errMessage =
        stripeError && typeof stripeError.message === 'string'
          ? scrubStripeSecrets(stripeError.message)
          : `HTTP ${response.status}`;
      throw new InvalidCouponOrCheckoutError(
        `Stripe Checkout session creation rejected (${response.status}): ${errMessage}`,
        'STRIPE_UPSTREAM_ERROR',
        502,
      );
    }

    const sessionId =
      parsedBody && typeof parsedBody.id === 'string'
        ? parsedBody.id.trim()
        : '';
    const checkoutUrl =
      parsedBody && typeof parsedBody.url === 'string'
        ? parsedBody.url.trim()
        : '';

    if (!sessionId || !checkoutUrl) {
      throw new InvalidCouponOrCheckoutError(
        'Stripe Checkout API response missing session id or url',
        'STRIPE_UPSTREAM_ERROR',
        502,
      );
    }

    return {
      stripeSessionId: sessionId,
      checkoutUrl,
      mode: 'LIVE',
    };
  }
}

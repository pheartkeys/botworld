import type {
  CheckoutOffer,
  CheckoutOrder,
  CheckoutOrderStatus,
  CouponKind,
  CouponRule,
  OrderBump,
} from '@botworld/shared';
import type { DbClient } from '../client.js';

export interface ByokStripeConfigRecord {
  workspaceId: string;
  publishableKey: string;
  encryptedSecretKey: string;
  webhookSigningSecret: string;
  updatedAtMs: number;
}

export interface UpsertByokStripeConfigInput {
  workspaceId?: string;
  publishableKey: string;
  encryptedSecretKey: string;
  webhookSigningSecret: string;
  updatedAtMs?: number;
  nowMs?: number;
}

export interface InsertCheckoutOfferInput {
  workspaceId?: string;
  blueprintId: string;
  title: string;
  currency: string;
  priceCents: number;
  createdAtMs?: number;
  nowMs?: number;
}

export interface InsertOrderBumpInput {
  workspaceId?: string;
  offerId: string;
  title: string;
  currency: string;
  priceCents: number;
  createdAtMs?: number;
  nowMs?: number;
}

export interface InsertCouponInput {
  workspaceId?: string;
  code: string;
  kind: CouponKind;
  percentBps?: number;
  fixedOffCents?: number;
  currency: string;
  maxRedemptions: number;
  expiresAtMs?: number;
  createdAtMs?: number;
  nowMs?: number;
}

export interface InsertCheckoutOrderInput {
  workspaceId?: string;
  blueprintId: string;
  variantId: string;
  offerId: string;
  customerEmail: string;
  totalCents: number;
  currency: string;
  status?: CheckoutOrderStatus;
  stripeSessionId?: string;
  idempotencyKey: string;
  createdAtMs?: number;
  nowMs?: number;
}

interface ByokStripeConfigRow {
  workspace_id: string;
  publishable_key: string;
  encrypted_secret_key: string;
  webhook_signing_secret: string;
  updated_at_ms: number | string;
}

interface CheckoutOfferRow {
  id: string;
  workspace_id: string;
  blueprint_id: string;
  title: string;
  currency: string;
  price_cents: number | string;
  created_at_ms: number | string;
}

interface OrderBumpRow {
  id: string;
  workspace_id: string;
  offer_id: string;
  title: string;
  currency: string;
  price_cents: number | string;
  created_at_ms: number | string;
}

interface CouponRow {
  id: string;
  workspace_id: string;
  code: string;
  kind: CouponKind;
  percent_bps: number | string | null;
  fixed_off_cents: number | string | null;
  currency: string;
  max_redemptions: number | string;
  redemption_count: number | string;
  expires_at_ms: number | string | null;
  created_at_ms: number | string;
}

interface CheckoutOrderRow {
  id: string;
  workspace_id: string;
  blueprint_id: string;
  variant_id: string;
  offer_id: string;
  customer_email: string;
  total_cents: number | string;
  currency: string;
  status: CheckoutOrderStatus;
  stripe_session_id: string | null;
  idempotency_key: string;
  created_at_ms: number | string;
  updated_at_ms: number | string;
}

function mapByokRow(row: ByokStripeConfigRow): ByokStripeConfigRecord {
  return {
    workspaceId: row.workspace_id,
    publishableKey: row.publishable_key,
    encryptedSecretKey: row.encrypted_secret_key,
    webhookSigningSecret: row.webhook_signing_secret,
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapOfferRow(row: CheckoutOfferRow): CheckoutOffer {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    blueprintId: row.blueprint_id,
    title: row.title,
    currency: row.currency,
    priceCents: Number(row.price_cents),
    createdAtMs: Number(row.created_at_ms),
  };
}

function mapOrderBumpRow(row: OrderBumpRow): OrderBump {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    offerId: row.offer_id,
    title: row.title,
    currency: row.currency,
    priceCents: Number(row.price_cents),
    createdAtMs: Number(row.created_at_ms),
  };
}

function mapCouponRow(row: CouponRow): CouponRule {
  const coupon: CouponRule = {
    id: row.id,
    workspaceId: row.workspace_id,
    code: row.code,
    kind: row.kind,
    currency: row.currency,
    maxRedemptions: Number(row.max_redemptions),
    redemptionCount: Number(row.redemption_count),
  };
  if (row.percent_bps !== null && row.percent_bps !== undefined) {
    coupon.percentBps = Number(row.percent_bps);
  }
  if (row.fixed_off_cents !== null && row.fixed_off_cents !== undefined) {
    coupon.fixedOffCents = Number(row.fixed_off_cents);
  }
  if (row.expires_at_ms !== null && row.expires_at_ms !== undefined) {
    coupon.expiresAtMs = Number(row.expires_at_ms);
  }
  return coupon;
}

function mapCheckoutOrderRow(row: CheckoutOrderRow): CheckoutOrder {
  const order: CheckoutOrder = {
    id: row.id,
    workspaceId: row.workspace_id,
    blueprintId: row.blueprint_id,
    variantId: row.variant_id,
    offerId: row.offer_id,
    customerEmail: row.customer_email,
    totalCents: Number(row.total_cents),
    currency: row.currency,
    status: row.status,
    idempotencyKey: row.idempotency_key,
    createdAtMs: Number(row.created_at_ms),
  };
  if (row.stripe_session_id !== null && row.stripe_session_id !== undefined) {
    order.stripeSessionId = row.stripe_session_id;
  }
  return order;
}

export const CheckoutRepo = {
  async upsertByokStripeConfig(
    tx: DbClient,
    input: UpsertByokStripeConfigInput,
  ): Promise<ByokStripeConfigRecord> {
    const updatedAtMs = input.updatedAtMs ?? input.nowMs ?? Date.now();
    const res = await tx.query<ByokStripeConfigRow>(
      `
        INSERT INTO byok_stripe_configs (
          workspace_id,
          publishable_key,
          encrypted_secret_key,
          webhook_signing_secret,
          updated_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2,
          $3,
          $4,
          $5
        )
        ON CONFLICT (workspace_id)
        DO UPDATE SET
          publishable_key = EXCLUDED.publishable_key,
          encrypted_secret_key = EXCLUDED.encrypted_secret_key,
          webhook_signing_secret = EXCLUDED.webhook_signing_secret,
          updated_at_ms = EXCLUDED.updated_at_ms
        RETURNING
          workspace_id,
          publishable_key,
          encrypted_secret_key,
          webhook_signing_secret,
          updated_at_ms
      `,
      [
        input.workspaceId ?? null,
        input.publishableKey,
        input.encryptedSecretKey,
        input.webhookSigningSecret,
        updatedAtMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error('Failed to upsert BYOK Stripe config');
    }
    return mapByokRow(row);
  },

  async getByokStripeConfig(
    tx: DbClient,
    workspaceId?: string,
  ): Promise<ByokStripeConfigRecord | null> {
    const res = await tx.query<ByokStripeConfigRow>(
      `
        SELECT
          workspace_id,
          publishable_key,
          encrypted_secret_key,
          webhook_signing_secret,
          updated_at_ms
        FROM byok_stripe_configs
        WHERE workspace_id = COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid)
        LIMIT 1
      `,
      [workspaceId ?? null],
    );
    const row = res.rows[0];
    return row ? mapByokRow(row) : null;
  },

  async insertOffer(tx: DbClient, input: InsertCheckoutOfferInput): Promise<CheckoutOffer> {
    const createdAtMs = input.createdAtMs ?? input.nowMs ?? Date.now();
    const res = await tx.query<CheckoutOfferRow>(
      `
        INSERT INTO checkout_offers (
          workspace_id,
          blueprint_id,
          title,
          currency,
          price_cents,
          created_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2::uuid,
          $3,
          $4,
          $5,
          $6
        )
        RETURNING
          id,
          workspace_id,
          blueprint_id,
          title,
          currency,
          price_cents,
          created_at_ms
      `,
      [
        input.workspaceId ?? null,
        input.blueprintId,
        input.title,
        input.currency.toUpperCase(),
        input.priceCents,
        createdAtMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to insert checkout offer ${input.title}`);
    }
    return mapOfferRow(row);
  },

  async getOfferById(tx: DbClient, offerId: string): Promise<CheckoutOffer | null> {
    const res = await tx.query<CheckoutOfferRow>(
      `
        SELECT
          id,
          workspace_id,
          blueprint_id,
          title,
          currency,
          price_cents,
          created_at_ms
        FROM checkout_offers
        WHERE id = $1::uuid
        LIMIT 1
      `,
      [offerId],
    );
    const row = res.rows[0];
    return row ? mapOfferRow(row) : null;
  },

  async insertOrderBump(tx: DbClient, input: InsertOrderBumpInput): Promise<OrderBump> {
    const createdAtMs = input.createdAtMs ?? input.nowMs ?? Date.now();
    const res = await tx.query<OrderBumpRow>(
      `
        INSERT INTO checkout_order_bumps (
          workspace_id,
          offer_id,
          title,
          currency,
          price_cents,
          created_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2::uuid,
          $3,
          $4,
          $5,
          $6
        )
        RETURNING
          id,
          workspace_id,
          offer_id,
          title,
          currency,
          price_cents,
          created_at_ms
      `,
      [
        input.workspaceId ?? null,
        input.offerId,
        input.title,
        input.currency.toUpperCase(),
        input.priceCents,
        createdAtMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to insert order bump ${input.title}`);
    }
    return mapOrderBumpRow(row);
  },

  async listOrderBumpsByIds(tx: DbClient, bumpIds: string[]): Promise<OrderBump[]> {
    if (bumpIds.length === 0) {
      return [];
    }
    const res = await tx.query<OrderBumpRow>(
      `
        SELECT
          id,
          workspace_id,
          offer_id,
          title,
          currency,
          price_cents,
          created_at_ms
        FROM checkout_order_bumps
        WHERE id = ANY($1::uuid[])
        ORDER BY created_at_ms ASC, id ASC
      `,
      [bumpIds],
    );
    return res.rows.map(mapOrderBumpRow);
  },

  async insertCoupon(tx: DbClient, input: InsertCouponInput): Promise<CouponRule> {
    const createdAtMs = input.createdAtMs ?? input.nowMs ?? Date.now();
    const res = await tx.query<CouponRow>(
      `
        INSERT INTO checkout_coupons (
          workspace_id,
          code,
          kind,
          percent_bps,
          fixed_off_cents,
          currency,
          max_redemptions,
          redemption_count,
          expires_at_ms,
          created_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2,
          $3,
          $4,
          $5,
          $6,
          $7,
          0,
          $8,
          $9
        )
        RETURNING
          id,
          workspace_id,
          code,
          kind,
          percent_bps,
          fixed_off_cents,
          currency,
          max_redemptions,
          redemption_count,
          expires_at_ms,
          created_at_ms
      `,
      [
        input.workspaceId ?? null,
        input.code,
        input.kind,
        input.percentBps ?? null,
        input.fixedOffCents ?? null,
        input.currency.toUpperCase(),
        input.maxRedemptions,
        input.expiresAtMs ?? null,
        createdAtMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to insert checkout coupon ${input.code}`);
    }
    return mapCouponRow(row);
  },

  async getCouponByCode(tx: DbClient, code: string): Promise<CouponRule | null> {
    const res = await tx.query<CouponRow>(
      `
        SELECT
          id,
          workspace_id,
          code,
          kind,
          percent_bps,
          fixed_off_cents,
          currency,
          max_redemptions,
          redemption_count,
          expires_at_ms,
          created_at_ms
        FROM checkout_coupons
        WHERE code = $1
        LIMIT 1
      `,
      [code],
    );
    const row = res.rows[0];
    return row ? mapCouponRow(row) : null;
  },

  async incrementCouponRedemption(
    tx: DbClient,
    couponIdOrCode: string,
  ): Promise<CouponRule | null> {
    const res = await tx.query<CouponRow>(
      `
        UPDATE checkout_coupons
        SET redemption_count = redemption_count + 1
        WHERE (id::text = $1 OR code = $1)
          AND redemption_count < max_redemptions
        RETURNING
          id,
          workspace_id,
          code,
          kind,
          percent_bps,
          fixed_off_cents,
          currency,
          max_redemptions,
          redemption_count,
          expires_at_ms,
          created_at_ms
      `,
      [couponIdOrCode],
    );
    const row = res.rows[0];
    return row ? mapCouponRow(row) : null;
  },

  async insertCheckoutOrder(
    tx: DbClient,
    input: InsertCheckoutOrderInput,
  ): Promise<CheckoutOrder> {
    const createdAtMs = input.createdAtMs ?? input.nowMs ?? Date.now();
    const status = input.status ?? 'PENDING';

    const insertRes = await tx.query<CheckoutOrderRow>(
      `
        INSERT INTO checkout_orders (
          workspace_id,
          blueprint_id,
          variant_id,
          offer_id,
          customer_email,
          total_cents,
          currency,
          status,
          stripe_session_id,
          idempotency_key,
          created_at_ms,
          updated_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2::uuid,
          $3::uuid,
          $4::uuid,
          $5,
          $6,
          $7,
          $8,
          $9,
          $10,
          $11,
          $11
        )
        ON CONFLICT (workspace_id, idempotency_key) DO NOTHING
        RETURNING
          id,
          workspace_id,
          blueprint_id,
          variant_id,
          offer_id,
          customer_email,
          total_cents,
          currency,
          status,
          stripe_session_id,
          idempotency_key,
          created_at_ms,
          updated_at_ms
      `,
      [
        input.workspaceId ?? null,
        input.blueprintId,
        input.variantId,
        input.offerId,
        input.customerEmail,
        input.totalCents,
        input.currency.toUpperCase(),
        status,
        input.stripeSessionId ?? null,
        input.idempotencyKey,
        createdAtMs,
      ],
    );

    const inserted = insertRes.rows[0];
    if (inserted) {
      return mapCheckoutOrderRow(inserted);
    }

    const existing = await this.getCheckoutOrderByIdempotencyKey(tx, input.idempotencyKey);
    if (!existing) {
      throw new Error(`Checkout order idempotency conflict for ${input.idempotencyKey}`);
    }
    return existing;
  },

  async getCheckoutOrderById(tx: DbClient, orderId: string): Promise<CheckoutOrder | null> {
    const res = await tx.query<CheckoutOrderRow>(
      `
        SELECT
          id,
          workspace_id,
          blueprint_id,
          variant_id,
          offer_id,
          customer_email,
          total_cents,
          currency,
          status,
          stripe_session_id,
          idempotency_key,
          created_at_ms,
          updated_at_ms
        FROM checkout_orders
        WHERE id = $1::uuid
        LIMIT 1
      `,
      [orderId],
    );
    const row = res.rows[0];
    return row ? mapCheckoutOrderRow(row) : null;
  },

  async getCheckoutOrderByIdempotencyKey(
    tx: DbClient,
    idempotencyKey: string,
  ): Promise<CheckoutOrder | null> {
    const res = await tx.query<CheckoutOrderRow>(
      `
        SELECT
          id,
          workspace_id,
          blueprint_id,
          variant_id,
          offer_id,
          customer_email,
          total_cents,
          currency,
          status,
          stripe_session_id,
          idempotency_key,
          created_at_ms,
          updated_at_ms
        FROM checkout_orders
        WHERE idempotency_key = $1
        LIMIT 1
      `,
      [idempotencyKey],
    );
    const row = res.rows[0];
    return row ? mapCheckoutOrderRow(row) : null;
  },

  async markCheckoutOrderPaid(
    tx: DbClient,
    orderIdOrInput:
      | string
      | { orderId: string; stripeSessionId?: string; nowMs?: number },
  ): Promise<CheckoutOrder> {
    const orderId =
      typeof orderIdOrInput === 'string' ? orderIdOrInput : orderIdOrInput.orderId;
    const stripeSessionId =
      typeof orderIdOrInput === 'string' ? null : (orderIdOrInput.stripeSessionId ?? null);
    const updatedAtMs =
      typeof orderIdOrInput === 'string' ? Date.now() : (orderIdOrInput.nowMs ?? Date.now());

    const res = await tx.query<CheckoutOrderRow>(
      `
        UPDATE checkout_orders
        SET
          status = 'PAID',
          stripe_session_id = COALESCE($2, stripe_session_id),
          updated_at_ms = $3
        WHERE id = $1::uuid
        RETURNING
          id,
          workspace_id,
          blueprint_id,
          variant_id,
          offer_id,
          customer_email,
          total_cents,
          currency,
          status,
          stripe_session_id,
          idempotency_key,
          created_at_ms,
          updated_at_ms
      `,
      [orderId, stripeSessionId, updatedAtMs],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Checkout order ${orderId} not found or inaccessible`);
    }
    return mapCheckoutOrderRow(row);
  },
};

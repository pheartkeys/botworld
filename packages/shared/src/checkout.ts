import { z } from 'zod';

export const COUPON_KINDS = ['PERCENT_BPS', 'FIXED_CENTS'] as const;
export const CouponKindSchema = z.enum(COUPON_KINDS);
export type CouponKind = z.infer<typeof CouponKindSchema>;

export const CHECKOUT_ORDER_STATUSES = [
  'PENDING',
  'PAID',
  'FAILED',
  'REFUNDED',
  'EXPIRED',
] as const;

export const CheckoutOrderStatusSchema = z.enum(CHECKOUT_ORDER_STATUSES);
export type CheckoutOrderStatus = z.infer<typeof CheckoutOrderStatusSchema>;

const IsoCurrencySchema = z
  .string()
  .regex(/^[A-Z]{3}$/, 'Expected 3-letter uppercase ISO currency code');

/**
 * Primary offer attached to a `SALES_FUNNEL` or `HYBRID_VALUE_STREAM` blueprint.
 */
export const CheckoutOfferSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  blueprintId: z.string().min(1),
  title: z.string().min(1),
  currency: IsoCurrencySchema,
  priceCents: z.number().int().nonnegative(),
  createdAtMs: z.number().nonnegative().optional(),
});

export type CheckoutOffer = z.infer<typeof CheckoutOfferSchema>;

/**
 * Optional add-on bump scoped to a single `CheckoutOffer`.
 */
export const OrderBumpSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  offerId: z.string().min(1),
  title: z.string().min(1),
  currency: IsoCurrencySchema,
  priceCents: z.number().int().nonnegative(),
  createdAtMs: z.number().nonnegative().optional(),
});

export type OrderBump = z.infer<typeof OrderBumpSchema>;

/**
 * Server-validated promotional discount rule.
 */
export const CouponRuleSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  code: z.string().min(1),
  kind: CouponKindSchema,
  percentBps: z.number().int().min(0).max(10_000).optional(),
  fixedOffCents: z.number().int().nonnegative().optional(),
  currency: IsoCurrencySchema,
  maxRedemptions: z.number().int().positive(),
  redemptionCount: z.number().int().nonnegative().optional(),
  expiresAtMs: z.number().nonnegative().optional(),
});

export type CouponRule = z.infer<typeof CouponRuleSchema>;

/**
 * Server-computed integer-cent checkout breakdown (never negative).
 */
export const CheckoutQuoteSchema = z.object({
  currency: IsoCurrencySchema,
  subtotalCents: z.number().int().min(0),
  bumpsTotalCents: z.number().int().min(0),
  discountCents: z.number().int().min(0),
  totalCents: z.number().int().min(0),
  appliedCouponCode: z.string().min(1).optional(),
  offerId: z.string().min(1).optional(),
  selectedOrderBumpIds: z.array(z.string().min(1)).optional(),
});

export type CheckoutQuote = z.infer<typeof CheckoutQuoteSchema>;

export const CheckoutOrderSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  blueprintId: z.string().min(1),
  variantId: z.string().min(1),
  offerId: z.string().min(1),
  customerEmail: z.string().min(1),
  totalCents: z.number().int().min(0),
  currency: IsoCurrencySchema,
  status: CheckoutOrderStatusSchema,
  stripeSessionId: z.string().min(1).optional(),
  idempotencyKey: z.string().min(1),
  createdAtMs: z.number().nonnegative(),
});

export type CheckoutOrder = z.infer<typeof CheckoutOrderSchema>;

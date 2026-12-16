import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  CheckoutRepo,
  withTenantContext,
  type DbPool,
} from '@botworld/db';
import { CouponKindSchema } from '@botworld/shared';
import { z } from 'zod';
import {
  authenticateRequest,
  readSingleHeader,
  type AuthenticatedPrincipal,
  type WorldAuthConfig,
} from './approvals.js';
import {
  ByokStripeCheckoutService,
  InvalidCouponOrCheckoutError,
} from '../checkout/byok-stripe-checkout-service.js';
import { encryptByokSecretKey } from '../checkout/byok-stripe-adapters.js';

export interface RegisterByokCheckoutRoutesDeps {
  dbPool: DbPool;
  ensureDbMigrated?: () => Promise<void>;
  authConfig: WorldAuthConfig;
  checkoutService: ByokStripeCheckoutService;
  byokEncryptionKey?: string;
  nowMs?: () => number;
  nowSec?: () => number;
  onOrderPaid?: (event: {
    workspaceId: string;
    orderId: string;
    paidTotalCents: number;
  }) => Promise<void>;
}

const UpsertByokConfigBodySchema = z.object({
  publishableKey: z.string().trim().min(1),
  encryptedSecretKey: z.string().trim().min(1),
  webhookSigningSecret: z.string().trim().min(1),
});

const CreateOfferBodySchema = z.object({
  blueprintId: z.string().uuid(),
  title: z.string().trim().min(1).max(200),
  currency: z.string().trim().regex(/^[A-Za-z]{3}$/),
  priceCents: z.number().int().nonnegative(),
});

const CreateOrderBumpBodySchema = z.object({
  offerId: z.string().uuid(),
  title: z.string().trim().min(1).max(200),
  currency: z.string().trim().regex(/^[A-Za-z]{3}$/),
  priceCents: z.number().int().nonnegative(),
});

const CreateCouponBodySchema = z
  .object({
    code: z.string().trim().min(1).max(64),
    kind: CouponKindSchema,
    percentBps: z.number().int().min(0).max(10_000).optional(),
    fixedOffCents: z.number().int().nonnegative().optional(),
    currency: z.string().trim().regex(/^[A-Za-z]{3}$/),
    maxRedemptions: z.number().int().positive(),
    expiresAtMs: z.number().int().nonnegative().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.kind === 'PERCENT_BPS' && data.percentBps === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'percentBps is required when kind is PERCENT_BPS',
        path: ['percentBps'],
      });
    }
    if (data.kind === 'FIXED_CENTS' && data.fixedOffCents === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'fixedOffCents is required when kind is FIXED_CENTS',
        path: ['fixedOffCents'],
      });
    }
  });

const ComputeQuoteBodySchema = z.object({
  offerId: z.string().uuid(),
  selectedOrderBumpIds: z.array(z.string().uuid()).default([]),
  couponCode: z.string().trim().min(1).optional(),
});

const CreateCheckoutSessionBodySchema = z.object({
  blueprintId: z.string().uuid(),
  variantId: z.string().uuid(),
  offerId: z.string().uuid(),
  selectedOrderBumpIds: z.array(z.string().uuid()).default([]),
  couponCode: z.string().trim().min(1).optional(),
  customerEmail: z.string().trim().email(),
  idempotencyKey: z.string().trim().min(1).max(200),
  successUrl: z.string().trim().url().optional(),
  cancelUrl: z.string().trim().url().optional(),
});

type AuthorizedWorkspacePrincipal = AuthenticatedPrincipal & {
  workspaceId: string;
};

async function requireCheckoutWorkspaceSession(
  request: FastifyRequest,
  reply: FastifyReply,
  authConfig: WorldAuthConfig,
): Promise<AuthorizedWorkspacePrincipal | null> {
  const auth = await authenticateRequest(request, authConfig);

  if (auth.status === 'anonymous') {
    await reply.code(401).send({
      code: 'AUTHENTICATION_REQUIRED',
      message: 'Authenticated workspace session is required for checkout endpoints.',
    });
    return null;
  }

  if (auth.status === 'invalid_token') {
    await reply.code(401).send({
      code: 'INVALID_AUTH_TOKEN',
      message: auth.reason,
    });
    return null;
  }

  const principal = auth.principal;
  if (!principal.workspaceId) {
    await reply.code(403).send({
      code: 'WORKSPACE_SCOPE_REQUIRED',
      message: 'Authenticated principal is not bound to an authorized workspace.',
    });
    return null;
  }

  const headerWorkspaceId = readSingleHeader(request.headers['x-workspace-id']);
  if (headerWorkspaceId && headerWorkspaceId !== principal.workspaceId) {
    await reply.code(403).send({
      code: 'WORKSPACE_MISMATCH',
      message: 'Header x-workspace-id does not match authenticated token workspace.',
    });
    return null;
  }

  return principal as AuthorizedWorkspacePrincipal;
}

function handleCheckoutRouteError(reply: FastifyReply, err: unknown) {
  if (err instanceof InvalidCouponOrCheckoutError) {
    return reply.code(err.statusCode).send({
      code: err.code,
      message: err.message,
    });
  }
  const pgCode =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  if (pgCode === '23505') {
    return reply.code(409).send({
      code: 'CHECKOUT_RESOURCE_CONFLICT',
      message: 'A checkout resource with that unique identifier already exists.',
    });
  }
  if (pgCode === '23503') {
    return reply.code(400).send({
      code: 'CHECKOUT_REFERENCE_NOT_FOUND',
      message: 'Referenced blueprint or offer was not found in this workspace.',
    });
  }
  throw err;
}

/**
 * Registers tenant-authenticated `/api/checkout/*` endpoints and the raw-body
 * `/api/webhooks/byok-stripe/:workspaceId` Stripe webhook handler.
 */
export async function registerByokCheckoutRoutes(
  app: FastifyInstance,
  deps: RegisterByokCheckoutRoutesDeps,
): Promise<void> {
  const ensureDbMigrated = deps.ensureDbMigrated ?? (async () => {});
  const nowMs = deps.nowMs ?? deps.authConfig.nowMs ?? Date.now;
  const nowSec = deps.nowSec ?? (() => Math.floor(nowMs() / 1000));
  const pendingOrderPaidRetryIds = new Set<string>();

  app.get('/api/checkout/config', async (request, reply) => {
    const principal = await requireCheckoutWorkspaceSession(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    await ensureDbMigrated();
    const config = await withTenantContext(
      deps.dbPool,
      { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
      (tx) => CheckoutRepo.getByokStripeConfig(tx, principal.workspaceId),
    );

    if (!config) {
      return reply.code(200).send({
        workspaceId: principal.workspaceId,
        configured: false,
      });
    }

    return reply.code(200).send({
      workspaceId: config.workspaceId,
      configured: true,
      publishableKey: config.publishableKey,
      updatedAtMs: config.updatedAtMs,
    });
  });

  app.put('/api/checkout/config', async (request, reply) => {
    const principal = await requireCheckoutWorkspaceSession(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    if (principal.kind !== 'HUMAN_USER') {
      return reply.code(403).send({
        code: 'HUMAN_SESSION_REQUIRED',
        message:
          'Only authenticated HUMAN_USER sessions may configure workspace BYOK Stripe keys.',
      });
    }

    const parsed = UpsertByokConfigBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_BYOK_CONFIG_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    await ensureDbMigrated();
    try {
      const encryptionKey =
        deps.byokEncryptionKey ?? process.env.BOTWORLD_BYOK_ENCRYPTION_KEY;
      const rawSecret = parsed.data.encryptedSecretKey;
      const storedSecretKey = rawSecret.startsWith('enc:')
        ? rawSecret
        : encryptByokSecretKey(rawSecret, encryptionKey ?? '');

      const stored = await withTenantContext(
        deps.dbPool,
        { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
        (tx) =>
          CheckoutRepo.upsertByokStripeConfig(tx, {
            workspaceId: principal.workspaceId,
            publishableKey: parsed.data.publishableKey,
            encryptedSecretKey: storedSecretKey,
            webhookSigningSecret: parsed.data.webhookSigningSecret,
            nowMs: nowMs(),
          }),
      );

      return reply.code(200).send({
        workspaceId: stored.workspaceId,
        configured: true,
        publishableKey: stored.publishableKey,
        updatedAtMs: stored.updatedAtMs,
      });
    } catch (err) {
      return handleCheckoutRouteError(reply, err);
    }
  });

  app.post('/api/checkout/offers', async (request, reply) => {
    const principal = await requireCheckoutWorkspaceSession(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    const parsed = CreateOfferBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_OFFER_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    await ensureDbMigrated();
    try {
      const offer = await withTenantContext(
        deps.dbPool,
        { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
        (tx) =>
          CheckoutRepo.insertOffer(tx, {
            workspaceId: principal.workspaceId,
            blueprintId: parsed.data.blueprintId,
            title: parsed.data.title,
            currency: parsed.data.currency.toUpperCase(),
            priceCents: parsed.data.priceCents,
            nowMs: nowMs(),
          }),
      );
      return reply.code(201).send({ offer });
    } catch (err) {
      return handleCheckoutRouteError(reply, err);
    }
  });

  app.post('/api/checkout/order-bumps', async (request, reply) => {
    const principal = await requireCheckoutWorkspaceSession(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    const parsed = CreateOrderBumpBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_ORDER_BUMP_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    await ensureDbMigrated();
    try {
      const orderBump = await withTenantContext(
        deps.dbPool,
        { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
        (tx) =>
          CheckoutRepo.insertOrderBump(tx, {
            workspaceId: principal.workspaceId,
            offerId: parsed.data.offerId,
            title: parsed.data.title,
            currency: parsed.data.currency.toUpperCase(),
            priceCents: parsed.data.priceCents,
            nowMs: nowMs(),
          }),
      );
      return reply.code(201).send({ orderBump });
    } catch (err) {
      return handleCheckoutRouteError(reply, err);
    }
  });

  app.post('/api/checkout/coupons', async (request, reply) => {
    const principal = await requireCheckoutWorkspaceSession(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    const parsed = CreateCouponBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_COUPON_PAYLOAD',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    await ensureDbMigrated();
    try {
      const coupon = await withTenantContext(
        deps.dbPool,
        { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
        (tx) =>
          CheckoutRepo.insertCoupon(tx, {
            workspaceId: principal.workspaceId,
            code: parsed.data.code,
            kind: parsed.data.kind,
            percentBps: parsed.data.percentBps,
            fixedOffCents: parsed.data.fixedOffCents,
            currency: parsed.data.currency.toUpperCase(),
            maxRedemptions: parsed.data.maxRedemptions,
            expiresAtMs: parsed.data.expiresAtMs,
            nowMs: nowMs(),
          }),
      );
      return reply.code(201).send({ coupon });
    } catch (err) {
      return handleCheckoutRouteError(reply, err);
    }
  });

  app.post('/api/checkout/quote', async (request, reply) => {
    const principal = await requireCheckoutWorkspaceSession(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    const parsed = ComputeQuoteBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_QUOTE_REQUEST',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    await ensureDbMigrated();
    try {
      const quote = await withTenantContext(
        deps.dbPool,
        { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
        (tx) =>
          deps.checkoutService.computeServerCheckoutQuote(tx, {
            offerId: parsed.data.offerId,
            selectedOrderBumpIds: parsed.data.selectedOrderBumpIds,
            couponCode: parsed.data.couponCode,
            nowMs: nowMs(),
          }),
      );
      return reply.code(200).send({ quote });
    } catch (err) {
      return handleCheckoutRouteError(reply, err);
    }
  });

  app.post('/api/checkout/sessions', async (request, reply) => {
    const principal = await requireCheckoutWorkspaceSession(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    const parsed = CreateCheckoutSessionBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_CHECKOUT_SESSION_REQUEST',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    await ensureDbMigrated();
    try {
      // Price fields are never read from request payloads; all cents come from DB rows.
      const session = await withTenantContext(
        deps.dbPool,
        { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
        (tx) =>
          deps.checkoutService.createCheckoutSession(tx, {
            workspaceId: principal.workspaceId,
            blueprintId: parsed.data.blueprintId,
            variantId: parsed.data.variantId,
            offerId: parsed.data.offerId,
            selectedOrderBumpIds: parsed.data.selectedOrderBumpIds,
            couponCode: parsed.data.couponCode,
            customerEmail: parsed.data.customerEmail,
            idempotencyKey: parsed.data.idempotencyKey,
            successUrl: parsed.data.successUrl,
            cancelUrl: parsed.data.cancelUrl,
            nowMs: nowMs(),
          }),
      );
      return reply.code(201).send(session);
    } catch (err) {
      return handleCheckoutRouteError(reply, err);
    }
  });

  app.get<{ Params: { orderId: string } }>(
    '/api/checkout/orders/:orderId',
    async (request, reply) => {
      const principal = await requireCheckoutWorkspaceSession(
        request,
        reply,
        deps.authConfig,
      );
      if (!principal) return;

      const parsedOrderId = z.string().uuid().safeParse(request.params.orderId);
      if (!parsedOrderId.success) {
        return reply.code(400).send({
          code: 'INVALID_ORDER_ID',
          message: 'Order ID must be a valid UUID.',
        });
      }

      await ensureDbMigrated();
      const order = await withTenantContext(
        deps.dbPool,
        { workspaceId: principal.workspaceId, occupantId: principal.occupantId },
        (tx) => CheckoutRepo.getCheckoutOrderById(tx, parsedOrderId.data),
      );

      if (!order) {
        return reply.code(404).send({
          code: 'CHECKOUT_ORDER_NOT_FOUND',
          message: `Checkout order ${parsedOrderId.data} was not found.`,
        });
      }

      return reply.code(200).send({ order });
    },
  );

  // Encapsulated raw-body plugin so Stripe-Signature HMAC hashes exact wire bytes.
  await app.register(async function byokStripeWebhookPlugin(scoped) {
    scoped.addContentTypeParser(
      'application/json',
      { parseAs: 'string' },
      (_req, body, done) => {
        done(null, typeof body === 'string' ? body : body.toString('utf8'));
      },
    );

    scoped.post<{ Params: { workspaceId: string } }>(
      '/api/webhooks/byok-stripe/:workspaceId',
      async (request, reply) => {
        const rawBody =
          typeof request.body === 'string'
            ? request.body
            : JSON.stringify(request.body ?? {});
        const signatureHeader =
          readSingleHeader(request.headers['stripe-signature']) ?? '';

        await ensureDbMigrated();
        try {
          const result = await deps.checkoutService.verifyAndRecordByokWebhook(
            deps.dbPool,
            {
              workspaceId: request.params.workspaceId,
              rawBody,
              signatureHeader,
              nowSec: nowSec(),
            },
          );

          if (
            deps.onOrderPaid &&
            (!result.alreadyProcessed ||
              pendingOrderPaidRetryIds.has(result.orderId))
          ) {
            pendingOrderPaidRetryIds.add(result.orderId);
            await deps.onOrderPaid({
              workspaceId: request.params.workspaceId,
              orderId: result.orderId,
              paidTotalCents: result.paidTotalCents,
            });
            pendingOrderPaidRetryIds.delete(result.orderId);
          }

          return reply.code(200).send({ ok: true, ...result });
        } catch (err) {
          return handleCheckoutRouteError(reply, err);
        }
      },
    );
  });
}

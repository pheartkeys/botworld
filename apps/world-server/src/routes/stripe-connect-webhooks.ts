import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  LedgerRepo,
  withPublicCivicContext,
  withTenantContext,
  type DbPool,
} from '@botworld/db';
import { InvalidWebhookSignatureError } from '../ledger/settlement-ledger-service.js';
import { readSingleHeader } from './approvals.js';

export { InvalidWebhookSignatureError };

const MAX_WEBHOOK_TIMESTAMP_DRIFT_SEC = 300;
const HEX_64_RE = /^[0-9a-f]{64}$/i;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface VerifyStripeConnectWebhookInput {
  rawBody: string;
  signatureHeader: string;
  webhookSecret: string;
  nowSec: number;
}

export interface VerifyStripeConnectWebhookResult {
  processed: boolean;
  eventId: string;
}

function parseStripeSignatureHeader(header: string): {
  timestampSec: number;
  v1Signatures: string[];
} {
  if (typeof header !== 'string' || header.trim().length === 0) {
    throw new InvalidWebhookSignatureError('Missing Stripe-Signature header');
  }

  let timestampSec: number | null = null;
  const v1Signatures: string[] = [];

  for (const rawPart of header.split(',')) {
    const part = rawPart.trim();
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();

    if (key === 't' && /^\d+$/.test(val)) {
      const parsedTs = Number(val);
      if (Number.isSafeInteger(parsedTs) && parsedTs > 0) {
        timestampSec = parsedTs;
      }
    } else if (key === 'v1' && HEX_64_RE.test(val)) {
      v1Signatures.push(val.toLowerCase());
    }
  }

  if (timestampSec === null || v1Signatures.length === 0) {
    throw new InvalidWebhookSignatureError(
      'Malformed Stripe-Signature header: expected t=<unix_sec>,v1=<hmac_sha256_hex>',
    );
  }

  return { timestampSec, v1Signatures };
}

/**
 * Verifies Stripe Connect `t=<ts>,v1=<hex>` HMAC-SHA256 webhook signatures using
 * `crypto.timingSafeEqual`, enforces a 300-second replay window, and records
 * `eventId` idempotently in `processed_webhook_events` (`ON CONFLICT DO NOTHING`).
 */
export async function verifyAndProcessStripeConnectWebhook(
  pool: DbPool,
  input: VerifyStripeConnectWebhookInput,
): Promise<VerifyStripeConnectWebhookResult> {
  if (
    typeof input.webhookSecret !== 'string' ||
    input.webhookSecret.trim().length === 0
  ) {
    throw new InvalidWebhookSignatureError(
      'Stripe Connect webhook signing secret is not configured',
    );
  }
  if (typeof input.rawBody !== 'string') {
    throw new InvalidWebhookSignatureError('Webhook rawBody must be a UTF-8 string');
  }
  if (!Number.isFinite(input.nowSec)) {
    throw new InvalidWebhookSignatureError('nowSec must be a finite Unix timestamp');
  }

  const { timestampSec, v1Signatures } = parseStripeSignatureHeader(
    input.signatureHeader,
  );

  if (Math.abs(input.nowSec - timestampSec) > MAX_WEBHOOK_TIMESTAMP_DRIFT_SEC) {
    throw new InvalidWebhookSignatureError(
      `Stripe webhook timestamp ${timestampSec} exceeds ${MAX_WEBHOOK_TIMESTAMP_DRIFT_SEC}s replay tolerance`,
    );
  }

  const expectedHex = createHmac('sha256', input.webhookSecret)
    .update(`${timestampSec}.${input.rawBody}`)
    .digest('hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');

  const matched = v1Signatures.some((candidateHex) => {
    const candidateBuf = Buffer.from(candidateHex, 'hex');
    return (
      candidateBuf.length === expectedBuf.length &&
      timingSafeEqual(candidateBuf, expectedBuf)
    );
  });

  if (!matched) {
    throw new InvalidWebhookSignatureError(
      'Stripe Connect webhook HMAC-SHA256 signature verification failed',
    );
  }

  let parsedPayload: Record<string, unknown>;
  try {
    const decoded = JSON.parse(input.rawBody) as unknown;
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
      throw new Error('Expected JSON object');
    }
    parsedPayload = decoded as Record<string, unknown>;
  } catch {
    throw new InvalidWebhookSignatureError('Invalid Stripe Connect webhook JSON body');
  }

  const eventId =
    typeof parsedPayload.id === 'string' ? parsedPayload.id.trim() : '';
  if (!eventId) {
    throw new InvalidWebhookSignatureError(
      'Stripe Connect webhook payload is missing required string id',
    );
  }

  const eventType =
    typeof parsedPayload.type === 'string' ? parsedPayload.type.trim() : undefined;
  const dataObj =
    parsedPayload.data && typeof parsedPayload.data === 'object'
      ? (parsedPayload.data as Record<string, unknown>)
      : undefined;
  const nestedObject =
    dataObj?.object && typeof dataObj.object === 'object'
      ? (dataObj.object as Record<string, unknown>)
      : undefined;
  const metadataObj =
    nestedObject?.metadata && typeof nestedObject.metadata === 'object'
      ? (nestedObject.metadata as Record<string, unknown>)
      : undefined;

  const rawWorkspaceId =
    typeof dataObj?.workspaceId === 'string'
      ? dataObj.workspaceId.trim()
      : typeof metadataObj?.workspace_id === 'string'
        ? metadataObj.workspace_id.trim()
        : undefined;
  const workspaceId =
    rawWorkspaceId && UUID_RE.test(rawWorkspaceId) ? rawWorkspaceId : null;
  const receivedAtMs = Math.max(0, Math.floor(input.nowSec * 1000));

  if (workspaceId) {
    const recorded = await withTenantContext(pool, { workspaceId }, async (tx) => {
      const res = await LedgerRepo.recordProcessedWebhookEvent(tx, {
        eventId,
        provider: 'stripe_connect',
        ...(eventType ? { eventType } : {}),
        workspaceId,
        payloadJson: parsedPayload,
        receivedAtMs,
      });

      if (res.processed && eventType === 'account.updated') {
        const externalAccountId =
          typeof dataObj?.accountId === 'string'
            ? dataObj.accountId
            : typeof nestedObject?.id === 'string'
              ? nestedObject.id
              : undefined;
        if (externalAccountId) {
          const payoutsEnabled = Boolean(
            dataObj?.payoutsEnabled ?? nestedObject?.payouts_enabled ?? false,
          );
          const chargesEnabled = Boolean(
            dataObj?.chargesEnabled ?? nestedObject?.charges_enabled ?? false,
          );
          await LedgerRepo.upsertConnectedPaymentAccount(tx, {
            workspaceId,
            provider: 'stripe_connect',
            externalAccountId,
            onboardingStatus:
              payoutsEnabled && chargesEnabled ? 'ENABLED' : 'PENDING',
            payoutsEnabled,
            chargesEnabled,
            nowMs: receivedAtMs,
          });
        }
      }

      return res;
    });

    return {
      processed: recorded.processed,
      eventId,
    };
  }

  const recorded = await withPublicCivicContext(pool, (tx) =>
    LedgerRepo.recordProcessedWebhookEvent(tx, {
      eventId,
      provider: 'stripe_connect',
      ...(eventType ? { eventType } : {}),
      workspaceId: null,
      payloadJson: parsedPayload,
      receivedAtMs,
    }),
  );

  return {
    processed: recorded.processed,
    eventId,
  };
}

export interface RegisterStripeConnectWebhookRoutesDeps {
  dbPool: DbPool;
  ensureDbMigrated?: () => Promise<void>;
  webhookSecret?: string;
  nowSec?: () => number;
}

/**
 * Registers `POST /api/webhooks/stripe-connect` inside an encapsulated raw-body scope
 * so HMAC-SHA256 verification runs over exact unmutated payload bytes.
 */
export async function registerStripeConnectWebhookRoutes(
  app: FastifyInstance,
  deps: RegisterStripeConnectWebhookRoutesDeps,
): Promise<void> {
  const nowSec = deps.nowSec ?? (() => Math.floor(Date.now() / 1000));

  await app.register(async (webhookScope) => {
    webhookScope.addContentTypeParser(
      'application/json',
      { parseAs: 'string' },
      (_req, body, done) => {
        done(null, body);
      },
    );

    webhookScope.post('/api/webhooks/stripe-connect', async (request, reply) => {
      const secret =
        deps.webhookSecret ?? process.env.STRIPE_CONNECT_WEBHOOK_SECRET ?? '';
      if (!secret.trim()) {
        return reply.code(400).send({
          code: 'INVALID_WEBHOOK_SIGNATURE',
          message: 'Stripe Connect webhook secret is not configured.',
        });
      }

      const signatureHeader = readSingleHeader(request.headers['stripe-signature']);
      if (!signatureHeader) {
        return reply.code(400).send({
          code: 'INVALID_WEBHOOK_SIGNATURE',
          message: 'Missing Stripe-Signature header.',
        });
      }

      const rawBody =
        typeof request.body === 'string'
          ? request.body
          : JSON.stringify(request.body ?? {});

      if (deps.ensureDbMigrated) {
        await deps.ensureDbMigrated();
      }

      try {
        const result = await verifyAndProcessStripeConnectWebhook(deps.dbPool, {
          rawBody,
          signatureHeader,
          webhookSecret: secret,
          nowSec: nowSec(),
        });
        return reply.code(200).send(result);
      } catch (err) {
        if (err instanceof InvalidWebhookSignatureError) {
          return reply.code(err.statusCode).send({
            code: err.code,
            message: err.message,
          });
        }
        throw err;
      }
    });
  });
}

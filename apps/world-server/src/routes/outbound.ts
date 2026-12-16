import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { OccupantKind } from '@botworld/shared';
import { z } from 'zod';
import {
  DncRegistryService,
  InvalidEmailError,
} from '../outbound/dnc-normalizer.js';
import {
  LeadDiscoveryService,
  UnsafeTargetUrlError,
} from '../outbound/discovery-service.js';
import {
  EmailVerificationService,
  type EmailVerificationStatus,
} from '../outbound/verification-service.js';
import { OutboundGateValidator } from '../outbound/outbound-gate.js';
import {
  MAIL_PROVIDERS,
  MailTransportError,
  MailTransportRegistry,
  type MailProvider,
} from '../outbound/mail-transport.js';
import {
  authenticateRequest,
  readSingleHeader,
  type AuthenticatedPrincipal,
  type WorldAuthConfig,
} from './approvals.js';

export interface RegisterOutboundRoutesDeps {
  authConfig: WorldAuthConfig;
  dnc: DncRegistryService;
  discovery: LeadDiscoveryService;
  verifier: EmailVerificationService;
  outboundGate: OutboundGateValidator;
  mailRegistry: MailTransportRegistry;
  ensureDbMigrated?: () => Promise<void>;
  gatekeeper?: {
    authorizeOrThrow(input: {
      workspaceId: string;
      actorOccupantId: string;
      actorKind: OccupantKind;
      action: string;
      approvalGrantId?: string;
    }): Promise<{ allowed: boolean }>;
  };
  utilityGrid?: {
    recordDraw(input: {
      workspaceId: string;
      grid: 'SAFETY_SCRUB_PLANT';
      units: number;
      quotaCap?: number;
    }): void;
  };
}

const DiscoverBodySchema = z.object({
  targetDomains: z.array(z.string().min(1)).min(1).max(25),
  byokProviders: z
    .array(z.enum(['apollo', 'hunter', 'exa', 'sandbox']))
    .default(['sandbox']),
  apiKeys: z.record(z.string(), z.string()).optional(),
});

const VerifyBodySchema = z.object({
  email: z.string().min(1),
  byokVerifier: z
    .enum(['zerobounce', 'hunter', 'neverbounce', 'sandbox'])
    .optional(),
  apiKey: z.string().min(1).optional(),
});

const AddDncBodySchema = z.object({
  emailOrDomain: z.string().min(1),
  reason: z.string().min(1).max(200).default('UNSUBSCRIBED'),
});

const ValidateOutboundBodySchema = z.object({
  recipientEmail: z.string().min(1),
  subject: z.string(),
  body: z.string(),
  htmlBody: z.string().optional(),
  verificationStatus: z
    .enum([
      'VALID',
      'INVALID_SYNTAX',
      'SUPPRESSED_DNC',
      'DISPOSABLE',
      'NO_MX',
      'BYOK_INVALID',
      'RISKY_CATCH_ALL',
      'UNKNOWN',
    ])
    .optional(),
  hasUnsubscribeFooter: z.boolean().optional(),
  dncDomains: z.array(z.string()).optional(),
  dncEmails: z.array(z.string()).optional(),
});

const SendOutboundBodySchema = z.object({
  provider: z.enum(MAIL_PROVIDERS),
  from: z.string().min(1),
  to: z.string().min(1),
  subject: z.string(),
  body: z.string(),
  htmlBody: z.string().optional(),
  replyTo: z.string().optional(),
  inReplyTo: z.string().optional(),
  threadId: z.string().optional(),
  hasUnsubscribeFooter: z.boolean().optional(),
  byokVerifier: z
    .enum(['zerobounce', 'hunter', 'neverbounce', 'sandbox'])
    .optional(),
  sandbox: z.boolean().optional(),
  approvalGrantId: z.string().min(1).optional(),
});

const SyncMailBodySchema = z.object({
  provider: z.enum(MAIL_PROVIDERS),
});

async function requireWorkspaceSession(
  request: FastifyRequest,
  reply: FastifyReply,
  authConfig: WorldAuthConfig,
): Promise<(AuthenticatedPrincipal & { workspaceId: string }) | null> {
  const auth = await authenticateRequest(request, authConfig);
  if (auth.status === 'anonymous') {
    await reply.code(401).send({
      code: 'AUTHENTICATION_REQUIRED',
      message: 'Authenticated workspace session is required.',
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
  const headerWs = readSingleHeader(request.headers['x-workspace-id']);
  if (headerWs && headerWs !== principal.workspaceId) {
    await reply.code(403).send({
      code: 'WORKSPACE_MISMATCH',
      message:
        'Header x-workspace-id does not match authenticated token workspace.',
    });
    return null;
  }
  return principal as AuthenticatedPrincipal & { workspaceId: string };
}

/**
 * Registers tenant-authenticated `/api/outbound/*` endpoints and HMAC-verified
 * `/webhooks/mail/:provider` bounce/complaint/reply handlers.
 */
export async function registerOutboundRoutes(
  app: FastifyInstance,
  deps: RegisterOutboundRoutesDeps,
): Promise<void> {
  app.post('/api/outbound/discover', async (request, reply) => {
    const principal = await requireWorkspaceSession(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    const parsed = DiscoverBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_DISCOVERY_REQUEST',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    try {
      const leads = await deps.discovery.discoverForWorkspace({
        workspaceId: principal.workspaceId,
        targetDomains: parsed.data.targetDomains,
        byokProviders: parsed.data.byokProviders,
        apiKeys: parsed.data.apiKeys,
      });
      return reply.code(200).send({ leads });
    } catch (err) {
      if (err instanceof UnsafeTargetUrlError) {
        return reply.code(400).send({
          code: err.code,
          message: err.message,
        });
      }
      throw err;
    }
  });

  app.post('/api/outbound/verify', async (request, reply) => {
    const principal = await requireWorkspaceSession(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    const parsed = VerifyBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_VERIFICATION_REQUEST',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    const result = await deps.verifier.verifyEmail({
      workspaceId: principal.workspaceId,
      email: parsed.data.email,
      byokVerifier: parsed.data.byokVerifier,
      apiKey: parsed.data.apiKey,
    });
    return reply.code(200).send(result);
  });

  app.get('/api/outbound/dnc', async (request, reply) => {
    const principal = await requireWorkspaceSession(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    return reply.code(200).send({
      suppressions: deps.dnc.listSuppressions(principal.workspaceId),
    });
  });

  app.post('/api/outbound/dnc', async (request, reply) => {
    const principal = await requireWorkspaceSession(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    const parsed = AddDncBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_DNC_REQUEST',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    try {
      const record = deps.dnc.addSuppression({
        workspaceId: principal.workspaceId,
        emailOrDomain: parsed.data.emailOrDomain,
        reason: parsed.data.reason,
      });
      return reply.code(201).send({ suppression: record });
    } catch (err) {
      if (err instanceof InvalidEmailError) {
        return reply.code(400).send({ code: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.post('/api/outbound/validate', async (request, reply) => {
    const principal = await requireWorkspaceSession(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    const parsed = ValidateOutboundBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_OUTBOUND_VALIDATE_REQUEST',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    const result = deps.outboundGate.validate({
      workspaceId: principal.workspaceId,
      recipientEmail: parsed.data.recipientEmail,
      subject: parsed.data.subject,
      body: parsed.data.body,
      htmlBody: parsed.data.htmlBody,
      verificationStatus: parsed.data.verificationStatus,
      hasUnsubscribeFooter: parsed.data.hasUnsubscribeFooter,
      dncDomains: parsed.data.dncDomains,
      dncEmails: parsed.data.dncEmails,
    });
    return reply.code(200).send(result);
  });

  app.post('/api/outbound/send', async (request, reply) => {
    const principal = await requireWorkspaceSession(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    const parsed = SendOutboundBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_OUTBOUND_SEND_REQUEST',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    if (deps.gatekeeper) {
      try {
        await deps.ensureDbMigrated?.();
        await deps.gatekeeper.authorizeOrThrow({
          workspaceId: principal.workspaceId,
          actorOccupantId: principal.occupantId,
          actorKind: principal.kind,
          action: 'outbound.send_email',
          approvalGrantId: parsed.data.approvalGrantId,
        });
      } catch (err) {
        const typed = err as {
          statusCode?: number;
          code?: string;
          approvalRequestId?: string;
          collarIndicator?: string;
          a2uiEnvelopes?: unknown;
          a2uiSurface?: unknown;
        } | null;
        const status = typed?.statusCode ?? 403;
        const code = typed?.code ?? 'APPROVAL_REQUIRED';
        return reply.code(status).send({
          code,
          message: err instanceof Error ? err.message : 'Authorization failed',
          ...(typed?.approvalRequestId !== undefined
            ? { approvalRequestId: typed.approvalRequestId }
            : {}),
          ...(typed?.collarIndicator !== undefined
            ? { collarIndicator: typed.collarIndicator }
            : {}),
          ...(typed?.a2uiEnvelopes !== undefined
            ? { a2uiEnvelopes: typed.a2uiEnvelopes }
            : {}),
          ...(typed?.a2uiSurface !== undefined
            ? { a2uiSurface: typed.a2uiSurface }
            : {}),
        });
      }
    }

    const verification = await deps.verifier.verifyEmail({
      workspaceId: principal.workspaceId,
      email: parsed.data.to,
      byokVerifier:
        parsed.data.byokVerifier ?? (parsed.data.sandbox ? 'sandbox' : undefined),
    });

    const gateResult = deps.outboundGate.validate({
      workspaceId: principal.workspaceId,
      recipientEmail: parsed.data.to,
      subject: parsed.data.subject,
      body: parsed.data.body,
      htmlBody: parsed.data.htmlBody,
      verificationStatus: verification.status as EmailVerificationStatus,
      // Never allow a client to bypass body/htmlBody unsubscribe inspection by sending hasUnsubscribeFooter: true
      hasUnsubscribeFooter:
        parsed.data.hasUnsubscribeFooter === false ? false : undefined,
    });

    if (!gateResult.allowed) {
      deps.utilityGrid?.recordDraw({
        workspaceId: principal.workspaceId,
        grid: 'SAFETY_SCRUB_PLANT',
        units: 1,
      });
      return reply.code(422).send({
        code: 'OUTBOUND_GATE_REJECTED',
        reasons: gateResult.reasons,
        canonicalRecipient: gateResult.canonicalRecipient,
      });
    }

    try {
      const receipt = await deps.mailRegistry.send(parsed.data.provider, {
        workspaceId: principal.workspaceId,
        from: parsed.data.from,
        to: gateResult.canonicalRecipient,
        subject: parsed.data.subject,
        body: parsed.data.body,
        htmlBody: parsed.data.htmlBody,
        replyTo: parsed.data.replyTo,
        inReplyTo: parsed.data.inReplyTo,
        threadId: parsed.data.threadId,
        sandbox: parsed.data.sandbox,
      });
      return reply.code(200).send({ receipt, gate: gateResult, verification });
    } catch (err) {
      if (err instanceof MailTransportError) {
        return reply
          .code(err.statusCode)
          .send({ code: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.post('/api/outbound/mail/sync', async (request, reply) => {
    const principal = await requireWorkspaceSession(
      request,
      reply,
      deps.authConfig,
    );
    if (!principal) return;

    const parsed = SyncMailBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_MAIL_SYNC_REQUEST',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }

    await deps.ensureDbMigrated?.();
    const replies = await deps.mailRegistry.syncReplies(
      parsed.data.provider,
      principal.workspaceId,
    );
    return reply.code(200).send({ replies });
  });

  // Encapsulated raw-body plugin so webhook HMAC verification hashes exact payload bytes
  await app.register(async function mailWebhookPlugin(scoped) {
    scoped.addContentTypeParser(
      'application/json',
      { parseAs: 'string' },
      (_req, body, done) => {
        done(null, typeof body === 'string' ? body : body.toString('utf8'));
      },
    );

    scoped.post<{ Params: { provider: string } }>(
      '/webhooks/mail/:provider',
      async (request, reply) => {
        const provider = request.params.provider as MailProvider;
        if (
          provider !== 'resend' &&
          provider !== 'postmark' &&
          provider !== 'sandbox'
        ) {
          return reply.code(400).send({
            code: 'UNKNOWN_MAIL_PROVIDER',
            message: `Unsupported webhook provider "${request.params.provider}"`,
          });
        }

        if (provider === 'sandbox' && deps.authConfig.mode === 'live') {
          return reply.code(403).send({
            code: 'SANDBOX_WEBHOOK_DISABLED_IN_LIVE',
            message:
              'Sandbox mail webhook endpoint is disabled in live server mode.',
          });
        }

        const rawBody =
          typeof request.body === 'string'
            ? request.body
            : JSON.stringify(request.body ?? {});

        const signatureHeader =
          readSingleHeader(request.headers['x-resend-signature']) ??
          readSingleHeader(request.headers['resend-signature']) ??
          readSingleHeader(request.headers['x-postmark-signature']) ??
          readSingleHeader(request.headers['x-botworld-signature']) ??
          readSingleHeader(request.headers['x-webhook-signature']) ??
          readSingleHeader(request.headers['svix-signature']);

        try {
          await deps.ensureDbMigrated?.();
          const result = await deps.mailRegistry.handleWebhook({
            provider,
            rawBody,
            signatureHex: signatureHeader,
            signatureHeader,
            svixId: readSingleHeader(request.headers['svix-id']),
            webhookTimestamp: readSingleHeader(
              request.headers['svix-timestamp'],
            ),
          });
          return reply.code(200).send({ ok: true, ...result });
        } catch (err) {
          if (err instanceof MailTransportError) {
            return reply
              .code(err.statusCode)
              .send({ code: err.code, message: err.message });
          }
          if (err instanceof InvalidEmailError) {
            return reply
              .code(400)
              .send({ code: err.code, message: err.message });
          }
          throw err;
        }
      },
    );
  });
}

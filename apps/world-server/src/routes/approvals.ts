import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  GatekeeperRepo,
  withTenantContext,
  type DbPool,
} from '@botworld/db';
import {
  ApprovalRequestStatusSchema,
  OccupantKindSchema,
  type OccupantKind,
} from '@botworld/shared';
import { z } from 'zod';
import type { GatekeeperService } from '../gatekeeper/gatekeeper-service.js';

export type WorldServerMode = 'memory-test' | 'live';

export const MIN_SIGNING_SECRET_LENGTH = 16;

export interface AuthenticatedPrincipal {
  occupantId: string;
  kind: OccupantKind;
  workspaceId?: string;
  displayName?: string;
  authSource:
    | 'signed-human-token'
    | 'signed-agent-token'
    | 'custom-resolver'
    | 'memory-test-token';
}

export type RegisteredTestTokenPrincipal = Omit<
  AuthenticatedPrincipal,
  'authSource'
>;

export type AuthResolutionResult =
  | { status: 'authenticated'; principal: AuthenticatedPrincipal }
  | { status: 'anonymous' }
  | { status: 'invalid_token'; reason: string };

export interface IssueHumanSessionTokenInput {
  occupantId: string;
  workspaceId?: string;
  displayName?: string;
  expiresAtMs?: number;
}

export interface IssueAgentSessionTokenInput {
  occupantId: string;
  workspaceId?: string;
  kind?: Exclude<OccupantKind, 'HUMAN_USER'>;
  displayName?: string;
  expiresAtMs?: number;
}

export interface WorldAuthConfig {
  mode: WorldServerMode;
  approvalSigningSecret: string;
  nowMs?: () => number;
  resolvePrincipal?: (
    token: string,
  ) => Promise<AuthenticatedPrincipal | null> | AuthenticatedPrincipal | null;
  testTokens?: Map<string, RegisteredTestTokenPrincipal>;
}

export interface ApprovalDecisionRecord {
  approvalId: string;
  decision: 'APPROVE' | 'REJECT';
  decidedByOccupantId: string;
  decidedByKind: 'HUMAN_USER';
  workspaceId: string | null;
  deliverableCode: string | null;
  reason: string | null;
  approvalGrantId: string | null;
  decidedAtMs: number;
}

const HUMAN_TOKEN_PREFIX = 'bw_human.';
const AGENT_TOKEN_PREFIX = 'bw_agent.';
const MEMORY_TEST_AGENT_PREFIX_RE =
  /^(?:mcp_|agent_|bot_|visa_|civic_|guild_|iot_|svc_)/i;
const MEMORY_TEST_HUMAN_TOKEN_RE = /^human_(?:session|tok|user)_([A-Za-z0-9_.-]+)$/;

const SignedHumanClaimsSchema = z.object({
  sub: z.string().trim().min(1),
  kind: z.literal('HUMAN_USER'),
  ws: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1).optional(),
  exp: z.number().int().positive().optional(),
});

const SignedAgentClaimsSchema = z.object({
  sub: z.string().trim().min(1),
  kind: OccupantKindSchema.refine((k) => k !== 'HUMAN_USER', {
    message: 'Agent session token cannot carry HUMAN_USER kind',
  }),
  ws: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1).optional(),
  exp: z.number().int().positive().optional(),
});

const DecideApprovalBodySchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  deliverableCode: z
    .string()
    .trim()
    .regex(/^DLV-[A-Za-z0-9_-]+$/, 'Deliverable code must match DLV-*')
    .optional(),
  reason: z.string().trim().max(500).optional(),
});

export function isStrongSigningSecret(secret: unknown): secret is string {
  return (
    typeof secret === 'string' &&
    secret.trim().length >= MIN_SIGNING_SECRET_LENGTH
  );
}

export function assertStrongSigningSecret(
  secret: unknown,
  label = 'Signing secret',
): string {
  if (!isStrongSigningSecret(secret)) {
    throw new Error(
      `${label} must be at least ${MIN_SIGNING_SECRET_LENGTH} non-whitespace characters`,
    );
  }
  return secret;
}

function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function signHmacBase64Url(payload: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('base64url');
}

function signHmacHex(payload: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

/**
 * Issues an HMAC-SHA256 signed `HUMAN_USER` session bearer token (`bw_human.<claims>.<sig>`).
 */
export function issueHumanSessionToken(
  input: IssueHumanSessionTokenInput,
  secret: string,
): string {
  const occupantId = input.occupantId.trim();
  if (!occupantId) {
    throw new Error('issueHumanSessionToken requires a non-empty occupantId');
  }
  assertStrongSigningSecret(secret, 'Human session signing secret');

  const claims = {
    sub: occupantId,
    kind: 'HUMAN_USER' as const,
    ...(input.workspaceId?.trim() ? { ws: input.workspaceId.trim() } : {}),
    ...(input.displayName?.trim() ? { name: input.displayName.trim() } : {}),
    ...(input.expiresAtMs !== undefined ? { exp: input.expiresAtMs } : {}),
  };

  const encodedClaims = Buffer.from(JSON.stringify(claims), 'utf8').toString(
    'base64url',
  );
  const sig = signHmacBase64Url(`${HUMAN_TOKEN_PREFIX}${encodedClaims}`, secret);
  return `${HUMAN_TOKEN_PREFIX}${encodedClaims}.${sig}`;
}

export function verifyHumanSessionToken(
  token: string,
  secret: string,
  nowMs: number = Date.now(),
): AuthenticatedPrincipal | null {
  if (!isStrongSigningSecret(secret) || !token.startsWith(HUMAN_TOKEN_PREFIX)) {
    return null;
  }
  const rest = token.slice(HUMAN_TOKEN_PREFIX.length);
  const dotIdx = rest.indexOf('.');
  if (dotIdx <= 0 || dotIdx === rest.length - 1) {
    return null;
  }

  const encodedClaims = rest.slice(0, dotIdx);
  const providedSig = rest.slice(dotIdx + 1);
  if (providedSig.includes('.')) {
    return null;
  }

  const expectedSig = signHmacBase64Url(
    `${HUMAN_TOKEN_PREFIX}${encodedClaims}`,
    secret,
  );
  if (!timingSafeEqualString(providedSig, expectedSig)) {
    return null;
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(Buffer.from(encodedClaims, 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  const parsed = SignedHumanClaimsSchema.safeParse(rawJson);
  if (!parsed.success) {
    return null;
  }
  if (parsed.data.exp !== undefined && nowMs > parsed.data.exp) {
    return null;
  }

  return {
    occupantId: parsed.data.sub,
    kind: 'HUMAN_USER',
    ...(parsed.data.ws ? { workspaceId: parsed.data.ws } : {}),
    ...(parsed.data.name ? { displayName: parsed.data.name } : {}),
    authSource: 'signed-human-token',
  };
}

/**
 * Issues an HMAC-SHA256 signed non-human agent/bot session bearer token (`bw_agent.<claims>.<sig>`).
 */
export function issueAgentSessionToken(
  input: IssueAgentSessionTokenInput,
  secret: string,
): string {
  const occupantId = input.occupantId.trim();
  if (!occupantId) {
    throw new Error('issueAgentSessionToken requires a non-empty occupantId');
  }
  assertStrongSigningSecret(secret, 'Agent session signing secret');

  const kind = SignedAgentClaimsSchema.shape.kind.parse(
    input.kind ?? 'WORKSPACE_BOT',
  );

  const claims = {
    sub: occupantId,
    kind,
    ...(input.workspaceId?.trim() ? { ws: input.workspaceId.trim() } : {}),
    ...(input.displayName?.trim() ? { name: input.displayName.trim() } : {}),
    ...(input.expiresAtMs !== undefined ? { exp: input.expiresAtMs } : {}),
  };

  const encodedClaims = Buffer.from(JSON.stringify(claims), 'utf8').toString(
    'base64url',
  );
  const sig = signHmacBase64Url(`${AGENT_TOKEN_PREFIX}${encodedClaims}`, secret);
  return `${AGENT_TOKEN_PREFIX}${encodedClaims}.${sig}`;
}

export function verifyAgentSessionToken(
  token: string,
  secret: string,
  nowMs: number = Date.now(),
): AuthenticatedPrincipal | null {
  if (!isStrongSigningSecret(secret) || !token.startsWith(AGENT_TOKEN_PREFIX)) {
    return null;
  }
  const rest = token.slice(AGENT_TOKEN_PREFIX.length);
  const dotIdx = rest.indexOf('.');
  if (dotIdx <= 0 || dotIdx === rest.length - 1) {
    return null;
  }

  const encodedClaims = rest.slice(0, dotIdx);
  const providedSig = rest.slice(dotIdx + 1);
  if (providedSig.includes('.')) {
    return null;
  }

  const expectedSig = signHmacBase64Url(
    `${AGENT_TOKEN_PREFIX}${encodedClaims}`,
    secret,
  );
  if (!timingSafeEqualString(providedSig, expectedSig)) {
    return null;
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(Buffer.from(encodedClaims, 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  const parsed = SignedAgentClaimsSchema.safeParse(rawJson);
  if (!parsed.success) {
    return null;
  }
  if (parsed.data.exp !== undefined && nowMs > parsed.data.exp) {
    return null;
  }

  return {
    occupantId: parsed.data.sub,
    kind: parsed.data.kind,
    ...(parsed.data.ws ? { workspaceId: parsed.data.ws } : {}),
    ...(parsed.data.name ? { displayName: parsed.data.name } : {}),
    authSource: 'signed-agent-token',
  };
}

export interface ApprovalGrantVerificationInput {
  approvalId: string;
  occupantId: string;
  workspaceId?: string;
  deliverableCode?: string;
}

export function mintApprovalGrant(
  input: ApprovalGrantVerificationInput & { decidedAtMs: number },
  secret: string,
): string {
  assertStrongSigningSecret(secret, 'Approval grant signing secret');
  const canonical = [
    'v1',
    input.approvalId,
    input.occupantId,
    input.workspaceId ?? '',
    input.deliverableCode ?? '',
    String(input.decidedAtMs),
    'APPROVE',
  ].join(':');
  const sigHex = signHmacHex(canonical, secret);
  return `grant_${encodeURIComponent(input.approvalId)}_${input.decidedAtMs}_${sigHex}`;
}

/**
 * Cryptographically verifies an `approvalGrantId` minted by `POST /api/approvals/:id/decide`.
 */
export function verifyApprovalGrant(
  grantId: string,
  expected: ApprovalGrantVerificationInput,
  secret: string,
): boolean {
  if (
    !isStrongSigningSecret(secret) ||
    typeof grantId !== 'string' ||
    !grantId.startsWith('grant_')
  ) {
    return false;
  }
  const lastUnderscore = grantId.lastIndexOf('_');
  if (lastUnderscore <= 6) {
    return false;
  }
  const secondLastUnderscore = grantId.lastIndexOf('_', lastUnderscore - 1);
  if (secondLastUnderscore <= 6) {
    return false;
  }

  const encodedApprovalId = grantId.slice(6, secondLastUnderscore);
  const timestampStr = grantId.slice(secondLastUnderscore + 1, lastUnderscore);
  const providedHex = grantId.slice(lastUnderscore + 1);

  if (!/^\d+$/.test(timestampStr) || !/^[0-9a-f]{64}$/.test(providedHex)) {
    return false;
  }

  let decodedApprovalId: string;
  try {
    decodedApprovalId = decodeURIComponent(encodedApprovalId);
  } catch {
    return false;
  }
  if (decodedApprovalId !== expected.approvalId) {
    return false;
  }

  const decidedAtMs = Number(timestampStr);
  const recomputed = mintApprovalGrant(
    {
      ...expected,
      decidedAtMs,
    },
    secret,
  );
  return timingSafeEqualString(grantId, recomputed);
}

export function readSingleHeader(
  value: string | string[] | undefined,
): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (Array.isArray(value) && value.length > 0) {
    const first = value[0]?.trim();
    return first && first.length > 0 ? first : undefined;
  }
  return undefined;
}

/**
 * Authenticates `request.headers.authorization` with explicit discrimination between
 * `'anonymous'` (no Authorization header), `'invalid_token'` (present but malformed,
 * expired, bad HMAC, or unverified prefix in `live` mode), and `'authenticated'`.
 *
 * Never trusts unverified `x-workspace-id` or `x-occupant-id` headers to forge identity.
 */
export async function authenticateRequest(
  request: FastifyRequest,
  authConfig: WorldAuthConfig,
): Promise<AuthResolutionResult> {
  const rawAuthHeader = request.headers.authorization;
  if (rawAuthHeader === undefined || rawAuthHeader === '') {
    return { status: 'anonymous' };
  }
  const authHeader = readSingleHeader(rawAuthHeader);
  if (!authHeader) {
    return {
      status: 'invalid_token',
      reason: 'Malformed Authorization header: expected Bearer <token>',
    };
  }

  const match = /^Bearer\s+(\S+)$/i.exec(authHeader);
  const token = match?.[1];
  if (!token) {
    return {
      status: 'invalid_token',
      reason: 'Malformed Authorization header: expected Bearer <token>',
    };
  }

  const now = authConfig.nowMs ? authConfig.nowMs() : Date.now();

  if (token.startsWith(HUMAN_TOKEN_PREFIX)) {
    const verified = verifyHumanSessionToken(
      token,
      authConfig.approvalSigningSecret,
      now,
    );
    return verified
      ? { status: 'authenticated', principal: verified }
      : {
          status: 'invalid_token',
          reason: 'Invalid or expired signed human session token',
        };
  }

  if (token.startsWith(AGENT_TOKEN_PREFIX)) {
    const verified = verifyAgentSessionToken(
      token,
      authConfig.approvalSigningSecret,
      now,
    );
    return verified
      ? { status: 'authenticated', principal: verified }
      : {
          status: 'invalid_token',
          reason: 'Invalid or expired signed agent session token',
        };
  }

  if (authConfig.resolvePrincipal) {
    const resolved = await authConfig.resolvePrincipal(token);
    if (resolved) {
      return { status: 'authenticated', principal: resolved };
    }
  }

  if (authConfig.mode === 'memory-test') {
    const registered = authConfig.testTokens?.get(token);
    if (registered) {
      return {
        status: 'authenticated',
        principal: {
          ...registered,
          authSource: 'memory-test-token',
        },
      };
    }

    if (MEMORY_TEST_AGENT_PREFIX_RE.test(token)) {
      const lower = token.toLowerCase();
      const inferredKind: OccupantKind = lower.startsWith('visa_')
        ? 'VISITING_VISA_BOT'
        : lower.startsWith('civic_')
          ? 'CIVIC_INFRA_BOT'
          : lower.startsWith('guild_')
            ? 'GUILD_COLLECTIVE'
            : lower.startsWith('iot_')
              ? 'IOT_DIGITAL_TWIN'
              : lower.startsWith('mcp_')
                ? 'FREE_AGENT_BOT'
                : 'WORKSPACE_BOT';

      return {
        status: 'authenticated',
        principal: {
          occupantId: token,
          kind: inferredKind,
          authSource: 'memory-test-token',
        },
      };
    }

    const testHumanMatch = MEMORY_TEST_HUMAN_TOKEN_RE.exec(token);
    if (testHumanMatch) {
      return {
        status: 'authenticated',
        principal: {
          occupantId: `human-${testHumanMatch[1]}`,
          kind: 'HUMAN_USER',
          authSource: 'memory-test-token',
        },
      };
    }
  }

  return {
    status: 'invalid_token',
    reason: 'Unverified or unrecognized Authorization bearer token',
  };
}

export async function resolveRequestPrincipal(
  request: FastifyRequest,
  authConfig: WorldAuthConfig,
): Promise<AuthenticatedPrincipal | null> {
  const auth = await authenticateRequest(request, authConfig);
  return auth.status === 'authenticated' ? auth.principal : null;
}

export interface RegisterApprovalRoutesDeps {
  authConfig: WorldAuthConfig;
  decisions?: Map<string, ApprovalDecisionRecord>;
  gatekeeper?: GatekeeperService;
  dbPool?: DbPool;
  ensureDbMigrated?: () => Promise<void>;
}

const UUID_PARAM_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Registers `POST /api/approvals/:id/decide` (and `GET /api/approvals` when `dbPool` is attached),
 * strictly enforcing human-only session authorization (`HTTP 403 { code: 'HUMAN_SESSION_REQUIRED' }`
 * for missing auth, invalid tokens, or any MCP/bot/agent principal).
 *
 * When `gatekeeper` and `dbPool` are configured and `:id` is a persisted UUID `approval_requests`
 * row, delegates directly to `GatekeeperService.decideHumanApproval` under `withTenantContext`
 * while preserving 100% compatibility with ad-hoc Plan 1 deliverable approval IDs.
 */
export async function registerApprovalRoutes(
  app: FastifyInstance,
  deps: RegisterApprovalRoutesDeps,
): Promise<void> {
  const decisions = deps.decisions ?? new Map<string, ApprovalDecisionRecord>();
  const nowMs = deps.authConfig.nowMs ?? Date.now;

  if (deps.dbPool) {
    const dbPool = deps.dbPool;
    app.get<{ Querystring: { status?: string } }>(
      '/api/approvals',
      async (request, reply) => {
        const auth = await authenticateRequest(request, deps.authConfig);
        if (auth.status === 'anonymous') {
          return reply.code(401).send({
            code: 'AUTHENTICATION_REQUIRED',
            message: 'Authenticated workspace session is required.',
          });
        }
        if (auth.status === 'invalid_token') {
          return reply.code(401).send({
            code: 'INVALID_AUTH_TOKEN',
            message: auth.reason,
          });
        }
        const principal = auth.principal;
        if (!principal.workspaceId) {
          return reply.code(403).send({
            code: 'WORKSPACE_SCOPE_REQUIRED',
            message: 'Authenticated principal is not bound to an authorized workspace.',
          });
        }
        const headerWorkspaceId = readSingleHeader(request.headers['x-workspace-id']);
        if (headerWorkspaceId && headerWorkspaceId !== principal.workspaceId) {
          return reply.code(403).send({
            code: 'WORKSPACE_MISMATCH',
            message:
              'Header x-workspace-id does not match authenticated token workspace.',
          });
        }

        const statusQuery = request.query?.status;
        const parsedStatus = statusQuery
          ? ApprovalRequestStatusSchema.safeParse(statusQuery)
          : undefined;
        if (parsedStatus && !parsedStatus.success) {
          return reply.code(400).send({
            code: 'INVALID_APPROVAL_STATUS',
            message: 'Invalid approval status filter.',
          });
        }

        if (deps.ensureDbMigrated) {
          await deps.ensureDbMigrated();
        }

        const approvals = await withTenantContext(
          dbPool,
          {
            workspaceId: principal.workspaceId,
            occupantId: principal.occupantId,
          },
          (tx) =>
            GatekeeperRepo.listApprovalRequests(
              tx,
              parsedStatus?.data ? { status: parsedStatus.data } : undefined,
            ),
        );

        return reply.code(200).send({ approvals });
      },
    );
  }

  app.post<{ Params: { id: string } }>(
    '/api/approvals/:id/decide',
    async (request, reply) => {
      const auth = await authenticateRequest(request, deps.authConfig);

      if (auth.status !== 'authenticated' || auth.principal.kind !== 'HUMAN_USER') {
        return reply.code(403).send({
          code: 'HUMAN_SESSION_REQUIRED',
          message:
            'Only authenticated HUMAN_USER sessions may decide approval gates; MCP and bot tokens are forbidden.',
        });
      }

      const principal = auth.principal;
      const approvalId = request.params.id?.trim();
      if (!approvalId) {
        return reply.code(400).send({
          code: 'INVALID_APPROVAL_ID',
          message: 'Approval ID must be non-empty.',
        });
      }

      const headerWorkspaceId = readSingleHeader(request.headers['x-workspace-id']);
      if (
        headerWorkspaceId &&
        (!principal.workspaceId || headerWorkspaceId !== principal.workspaceId)
      ) {
        return reply.code(403).send({
          code: 'WORKSPACE_MISMATCH',
          message:
            'Header x-workspace-id does not match authenticated human session workspace.',
        });
      }

      const parsedBody = DecideApprovalBodySchema.safeParse(request.body ?? {});
      if (!parsedBody.success) {
        return reply.code(400).send({
          code: 'INVALID_APPROVAL_PAYLOAD',
          message:
            parsedBody.error.issues.map((i) => i.message).join('; ') ||
            'Invalid approval decision payload.',
        });
      }

      const effectiveWorkspaceId = principal.workspaceId;
      const decidedAtMs = nowMs();

      if (deps.gatekeeper && deps.dbPool && UUID_PARAM_RE.test(approvalId)) {
        if (!effectiveWorkspaceId) {
          return reply.code(403).send({
            code: 'WORKSPACE_SCOPE_REQUIRED',
            message:
              'Human session must be bound to a workspace to decide Gatekeeper approval requests.',
          });
        }
        if (deps.ensureDbMigrated) {
          await deps.ensureDbMigrated();
        }

        try {
          const delegated = await withTenantContext(
            deps.dbPool,
            {
              workspaceId: effectiveWorkspaceId,
              occupantId: principal.occupantId,
            },
            async (tx) => {
              const existing = await GatekeeperRepo.getApprovalRequest(tx, approvalId);
              const decided = await deps.gatekeeper!.decideHumanApproval(tx, {
                approvalRequestId: approvalId,
                humanOccupantId: principal.occupantId,
                sessionKind: 'HUMAN_USER',
                decision: parsedBody.data.decision,
                nowMs: decidedAtMs,
              });
              return { existing, decided };
            },
          );

          const record: ApprovalDecisionRecord = {
            approvalId,
            decision: parsedBody.data.decision,
            decidedByOccupantId: principal.occupantId,
            decidedByKind: 'HUMAN_USER',
            workspaceId: effectiveWorkspaceId,
            deliverableCode:
              parsedBody.data.deliverableCode ??
              delegated.existing?.deliverableCode ??
              null,
            reason: parsedBody.data.reason ?? null,
            approvalGrantId: delegated.decided.approvalGrantId ?? null,
            decidedAtMs,
          };
          decisions.set(approvalId, record);

          return reply.code(200).send(record);
        } catch (err) {
          if (
            err &&
            typeof err === 'object' &&
            'statusCode' in err &&
            typeof (err as { statusCode: unknown }).statusCode === 'number'
          ) {
            const typed = err as {
              statusCode: number;
              code?: string;
              message?: string;
            };
            return reply.code(typed.statusCode).send({
              code: typed.code ?? 'APPROVAL_DECISION_ERROR',
              message: typed.message ?? 'Unable to decide approval request.',
            });
          }
          throw err;
        }
      }

      const approvalGrantId =
        parsedBody.data.decision === 'APPROVE'
          ? mintApprovalGrant(
              {
                approvalId,
                occupantId: principal.occupantId,
                workspaceId: effectiveWorkspaceId,
                deliverableCode: parsedBody.data.deliverableCode,
                decidedAtMs,
              },
              deps.authConfig.approvalSigningSecret,
            )
          : null;

      const record: ApprovalDecisionRecord = {
        approvalId,
        decision: parsedBody.data.decision,
        decidedByOccupantId: principal.occupantId,
        decidedByKind: 'HUMAN_USER',
        workspaceId: effectiveWorkspaceId ?? null,
        deliverableCode: parsedBody.data.deliverableCode ?? null,
        reason: parsedBody.data.reason ?? null,
        approvalGrantId,
        decidedAtMs,
      };
      decisions.set(approvalId, record);

      return reply.code(200).send(record);
    },
  );
}

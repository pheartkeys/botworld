import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { OccupantKind } from '@botworld/shared';
import { z } from 'zod';

export type WorldServerMode = 'memory-test' | 'live';

export interface AuthenticatedPrincipal {
  occupantId: string;
  kind: OccupantKind;
  workspaceId?: string;
  displayName?: string;
  authSource:
    | 'signed-human-token'
    | 'custom-resolver'
    | 'memory-test-token'
    | 'agent-bearer';
}

export interface IssueHumanSessionTokenInput {
  occupantId: string;
  workspaceId?: string;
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
const AGENT_TOKEN_PREFIX_RE =
  /^(?:mcp_|agent_|bot_|visa_|civic_|guild_|iot_|svc_)/i;
const MEMORY_TEST_HUMAN_TOKEN_RE = /^human_(?:session|tok|user)_([A-Za-z0-9_.-]+)$/;

const SignedHumanClaimsSchema = z.object({
  sub: z.string().min(1),
  kind: z.literal('HUMAN_USER'),
  ws: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  exp: z.number().int().positive().optional(),
});

const DecideApprovalBodySchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  deliverableCode: z
    .string()
    .regex(/^DLV-[A-Za-z0-9_-]+$/, 'Deliverable code must match DLV-*')
    .optional(),
  reason: z.string().max(500).optional(),
});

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
  if (!secret || secret.length < 8) {
    throw new Error('issueHumanSessionToken requires a non-empty signing secret');
  }

  const claims = {
    sub: occupantId,
    kind: 'HUMAN_USER' as const,
    ...(input.workspaceId ? { ws: input.workspaceId.trim() } : {}),
    ...(input.displayName ? { name: input.displayName.trim() } : {}),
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
  if (!token.startsWith(HUMAN_TOKEN_PREFIX)) {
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
  if (typeof grantId !== 'string' || !grantId.startsWith('grant_')) {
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

function extractBearerToken(request: FastifyRequest): string | null {
  const authHeader = readSingleHeader(request.headers.authorization);
  if (!authHeader) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader);
  return match?.[1] ?? null;
}

/**
 * Resolves the authenticated principal from `Authorization: Bearer <token>`.
 * Never trusts unverified `x-occupant-kind` headers to elevate agent or anonymous callers.
 */
export async function resolveRequestPrincipal(
  request: FastifyRequest,
  authConfig: WorldAuthConfig,
): Promise<AuthenticatedPrincipal | null> {
  const token = extractBearerToken(request);
  if (!token) {
    return null;
  }

  const now = authConfig.nowMs ? authConfig.nowMs() : Date.now();

  if (token.startsWith(HUMAN_TOKEN_PREFIX)) {
    return verifyHumanSessionToken(token, authConfig.approvalSigningSecret, now);
  }

  if (authConfig.resolvePrincipal) {
    const resolved = await authConfig.resolvePrincipal(token);
    if (resolved) {
      return resolved;
    }
  }

  const headerOccupantId = readSingleHeader(request.headers['x-occupant-id']);
  const headerWorkspaceId = readSingleHeader(request.headers['x-workspace-id']);

  if (AGENT_TOKEN_PREFIX_RE.test(token)) {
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
      occupantId: headerOccupantId ?? token,
      kind: inferredKind,
      ...(headerWorkspaceId ? { workspaceId: headerWorkspaceId } : {}),
      authSource: 'agent-bearer',
    };
  }

  if (authConfig.mode === 'memory-test') {
    const testHumanMatch = MEMORY_TEST_HUMAN_TOKEN_RE.exec(token);
    if (testHumanMatch) {
      return {
        occupantId: headerOccupantId ?? `human-${testHumanMatch[1]}`,
        kind: 'HUMAN_USER',
        ...(headerWorkspaceId ? { workspaceId: headerWorkspaceId } : {}),
        authSource: 'memory-test-token',
      };
    }
  }

  return null;
}

export interface RegisterApprovalRoutesDeps {
  authConfig: WorldAuthConfig;
  decisions?: Map<string, ApprovalDecisionRecord>;
}

/**
 * Registers `POST /api/approvals/:id/decide`, strictly enforcing human-only session
 * authorization (`HTTP 403 { code: 'HUMAN_SESSION_REQUIRED' }` for missing auth or any
 * MCP/bot/agent principal).
 */
export async function registerApprovalRoutes(
  app: FastifyInstance,
  deps: RegisterApprovalRoutesDeps,
): Promise<void> {
  const decisions = deps.decisions ?? new Map<string, ApprovalDecisionRecord>();
  const nowMs = deps.authConfig.nowMs ?? Date.now;

  app.post<{ Params: { id: string } }>(
    '/api/approvals/:id/decide',
    async (request, reply) => {
      const principal = await resolveRequestPrincipal(request, deps.authConfig);

      if (!principal || principal.kind !== 'HUMAN_USER') {
        return reply.code(403).send({
          code: 'HUMAN_SESSION_REQUIRED',
          message:
            'Only authenticated HUMAN_USER sessions may decide approval gates; MCP and bot tokens are forbidden.',
        });
      }

      const approvalId = request.params.id?.trim();
      if (!approvalId) {
        return reply.code(400).send({
          code: 'INVALID_APPROVAL_ID',
          message: 'Approval ID must be non-empty.',
        });
      }

      const headerWorkspaceId = readSingleHeader(request.headers['x-workspace-id']);
      if (
        principal.workspaceId &&
        headerWorkspaceId &&
        headerWorkspaceId !== principal.workspaceId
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

      const effectiveWorkspaceId = principal.workspaceId ?? headerWorkspaceId;
      const decidedAtMs = nowMs();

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

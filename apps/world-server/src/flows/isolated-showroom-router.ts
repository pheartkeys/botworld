import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sanitizeUntrustedText } from '@botworld/a2ui';
import {
  DeliverablesRepo,
  FlowsRepo,
  withPublicCivicContext,
  withTenantContext,
  type DbPool,
} from '@botworld/db';
import {
  DELIVERABLE_STAGES,
  FlowEdgeSchema,
  FlowNodeSchema,
  type FlowDomain,
  type FlowEdge,
  type FlowNode,
} from '@botworld/shared';
import { z } from 'zod';
import {
  DeliverableLifecycleService,
  IllegalDeliverableTransitionError,
} from '../deliverables/lifecycle-service.js';
import {
  CommonsLineageError,
  type CommonsRegistryService,
} from '../intercompany/commons-registry-service.js';
import {
  EscrowStateError,
  InsufficientCreditsError,
  type SettlementLedgerService,
} from '../ledger/settlement-ledger-service.js';
import {
  authenticateRequest,
  readSingleHeader,
  type WorldAuthConfig,
} from '../routes/approvals.js';
import {
  FlowBlueprintServiceError,
  InvalidFlowBlueprintGraphError,
  type FlowBlueprintService,
} from './flow-blueprint-service.js';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHOWROOM_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

const SHOWROOM_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; script-src 'none'; frame-ancestors 'none'";

const URL_PROP_KEY_RE = /(?:href|url|src|link|target)$/i;

export interface RegisterIsolatedShowroomRoutesDeps {
  pool?: DbPool;
  dbPool?: DbPool;
  ensureDbMigrated?: () => Promise<void>;
  showroomPublicHost: string;
  controlPlaneHost: string;
  flowService: FlowBlueprintService;
  commons: CommonsRegistryService;
  ledger: SettlementLedgerService;
  deliverables: DeliverableLifecycleService;
  authConfig?: WorldAuthConfig;
  nowMs?: () => number;
}

interface ActorWorkspaceContext {
  workspaceId: string;
  occupantId: string;
}

const SimulateSopBodySchema = z.object({
  samplePayload: z.record(z.string(), z.unknown()).default({}),
});

const ForkShowroomBodySchema = z.object({
  newSlug: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(200).optional(),
  addedRoyaltyBps: z.number().int().min(0).max(5_000).default(0),
});

const HireSquadBodySchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(200),
  deliverableCode: z
    .string()
    .trim()
    .regex(/^DLV-[A-Za-z0-9_-]+$/)
    .optional(),
  title: z.string().trim().min(1).max(200).optional(),
});

function parseStrictRequestHostHeader(
  rawHostHeader: string | string[] | undefined,
): string | null {
  if (typeof rawHostHeader !== 'string' || rawHostHeader.length === 0) {
    return null;
  }
  if (rawHostHeader.includes(',') || /\s/.test(rawHostHeader)) {
    return null;
  }

  let hostname: string;
  let portSuffix = '';

  if (rawHostHeader.startsWith('[')) {
    const closeIdx = rawHostHeader.indexOf(']');
    if (closeIdx <= 1) {
      return null;
    }
    hostname = rawHostHeader.slice(0, closeIdx + 1).toLowerCase();
    portSuffix = rawHostHeader.slice(closeIdx + 1);
  } else {
    const firstColon = rawHostHeader.indexOf(':');
    if (firstColon === -1) {
      hostname = rawHostHeader.toLowerCase();
    } else if (firstColon === 0) {
      return null;
    } else {
      hostname = rawHostHeader.slice(0, firstColon).toLowerCase();
      portSuffix = rawHostHeader.slice(firstColon);
    }
  }

  if (hostname.length === 0) {
    return null;
  }

  if (portSuffix.length > 0) {
    if (!/^:\d{1,5}$/.test(portSuffix)) {
      return null;
    }
    const port = Number.parseInt(portSuffix.slice(1), 10);
    if (port < 1 || port > 65_535) {
      return null;
    }
  }

  return hostname;
}

function extractNormalizedConfigHost(rawHost: string): string {
  const parsed = parseStrictRequestHostHeader(rawHost.trim());
  return parsed ?? rawHost.trim().toLowerCase();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeShowroomText(raw: string): string {
  const cleaned = sanitizeUntrustedText(raw);
  return escapeHtml(cleaned);
}

function sanitizeSafeHttpUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') {
    return null;
  }
  const stripped = rawUrl.replace(/[\u0000-\u0020\u007f]/g, '').trim();
  if (!stripped) {
    return null;
  }
  try {
    const parsed = new URL(stripped);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return '#';
  } catch {
    return '#';
  }
}

function parseSnapshotNodesAndEdges(snapshot: Record<string, unknown>): {
  nodes: FlowNode[];
  edges: FlowEdge[];
  semver: string;
  slaTargetMs?: number;
} {
  const rawNodes = Array.isArray(snapshot.nodes) ? snapshot.nodes : [];
  const rawEdges = Array.isArray(snapshot.edges) ? snapshot.edges : [];
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];

  for (const item of rawNodes) {
    const parsed = FlowNodeSchema.safeParse(item);
    if (parsed.success) {
      nodes.push(parsed.data);
    }
  }
  for (const item of rawEdges) {
    const parsed = FlowEdgeSchema.safeParse(item);
    if (parsed.success) {
      edges.push(parsed.data);
    }
  }

  const semver =
    typeof snapshot.semver === 'string' && /^\d+\.\d+\.\d+$/.test(snapshot.semver)
      ? snapshot.semver
      : '1.0.0';
  const slaTargetMs =
    typeof snapshot.slaTargetMs === 'number' &&
    Number.isSafeInteger(snapshot.slaTargetMs) &&
    snapshot.slaTargetMs > 0
      ? snapshot.slaTargetMs
      : undefined;

  return { nodes, edges, semver, slaTargetMs };
}

function getDomainBadgeLabel(domain: FlowDomain): string {
  if (domain === 'SALES_FUNNEL') return 'Sales Funnel Showroom';
  if (domain === 'OPERATIONAL_PROCESS') return 'Operational Process Showroom';
  return 'Hybrid Value Stream Showroom';
}

function renderIsolatedShowroomHtml(params: {
  slug: string;
  title: string;
  domain: FlowDomain;
  parcelCode: string;
  hireEscrowCredits: number;
  nodes: FlowNode[];
  edges: FlowEdge[];
}): string {
  const safeTitle = sanitizeShowroomText(params.title);
  const safeSlug = sanitizeShowroomText(params.slug);
  const safeParcel = sanitizeShowroomText(params.parcelCode);
  const safeDomainLabel = sanitizeShowroomText(getDomainBadgeLabel(params.domain));

  const nodeCardsHtml = params.nodes
    .map((node, idx) => {
      const safeLabel = sanitizeShowroomText(node.label);
      const safeBlockType = sanitizeShowroomText(node.blockType);
      const safeKind = sanitizeShowroomText(node.kind);

      const propRows: string[] = [];
      for (const [key, val] of Object.entries(node.props ?? {})) {
        const safeKey = sanitizeShowroomText(key);
        if (typeof val === 'string') {
          if (URL_PROP_KEY_RE.test(key) || /^(?:javascript|vbscript|data):/i.test(val.trim())) {
            const safeHref = sanitizeSafeHttpUrl(val) ?? '#';
            propRows.push(
              `<div class="prop"><span>${safeKey}:</span> <a href="${escapeHtml(safeHref)}" rel="noopener noreferrer">${escapeHtml(safeHref === '#' ? 'Blocked unsafe URL' : safeHref)}</a></div>`,
            );
          } else {
            propRows.push(
              `<div class="prop"><span>${safeKey}:</span> ${sanitizeShowroomText(val)}</div>`,
            );
          }
        } else if (typeof val === 'number' || typeof val === 'boolean') {
          propRows.push(
            `<div class="prop"><span>${safeKey}:</span> ${escapeHtml(String(val))}</div>`,
          );
        }
      }

      return `<article class="node" data-step="${idx + 1}">
        <div class="node-meta">${safeKind} • <code>${safeBlockType}</code></div>
        <h3>${safeLabel}</h3>
        ${propRows.join('\n        ')}
      </article>`;
    })
    .join('\n      ');

  const edgeItemsHtml = params.edges
    .map((edge) => {
      const fromSafe = sanitizeShowroomText(edge.fromNodeId);
      const toSafe = sanitizeShowroomText(edge.toNodeId);
      const condSafe = edge.condition
        ? ` (${sanitizeShowroomText(edge.condition)})`
        : '';
      return `<li>${fromSafe} &rarr; ${toSafe}${condSafe}</li>`;
    })
    .join('\n        ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle} — BotWorld Blueprint Boulevard</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #020617; color: #f8fafc; margin: 0; padding: 32px; }
    main { max-width: 880px; margin: 0 auto; display: flex; flex-direction: column; gap: 18px; }
    header { padding: 20px; border-radius: 12px; background: #0f172a; border: 1px solid #334155; }
    .badge { display: inline-block; font-size: 12px; font-weight: 700; padding: 4px 10px; border-radius: 999px; background: #0e7490; color: #ecfeff; }
    .node { padding: 14px; border-radius: 10px; background: #0f172a; border: 1px solid #1e293b; }
    .node-meta { font-size: 12px; color: #94a3b8; }
    .prop { font-size: 13px; color: #cbd5e1; margin-top: 6px; }
    a { color: #38bdf8; }
  </style>
</head>
<body>
  <main>
    <header>
      <span class="badge">${safeDomainLabel}</span>
      <h1>${safeTitle}</h1>
      <p>Slug: <code>${safeSlug}</code> • Parcel: <code>${safeParcel}</code> • Hire Escrow: <strong>${params.hireEscrowCredits} Credits</strong></p>
    </header>
    <section>
      <h2>Blueprint Stages (${params.nodes.length})</h2>
      ${nodeCardsHtml}
    </section>
    ${params.edges.length > 0 ? `<section><h2>Flow Transitions</h2><ul>${edgeItemsHtml}</ul></section>` : ''}
  </main>
</body>
</html>`;
}

async function resolveActorWorkspace(
  request: FastifyRequest,
  reply: FastifyReply,
  authConfig?: WorldAuthConfig,
): Promise<ActorWorkspaceContext | null> {
  const headerWorkspaceId = readSingleHeader(request.headers['x-workspace-id']);
  const headerOccupantId = readSingleHeader(request.headers['x-occupant-id']);

  if (authConfig) {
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
    if (principal.kind === 'VISITING_VISA_BOT') {
      await reply.code(403).send({
        code: 'VISITING_VISA_HOST_MUTATION_FORBIDDEN',
        message: 'Visiting visa bots cannot fork or initiate workspace escrow hires.',
      });
      return null;
    }
    if (!principal.workspaceId) {
      await reply.code(403).send({
        code: 'WORKSPACE_SCOPE_REQUIRED',
        message: 'Authenticated principal is not bound to an authorized workspace.',
      });
      return null;
    }
    if (headerWorkspaceId && headerWorkspaceId !== principal.workspaceId) {
      await reply.code(403).send({
        code: 'WORKSPACE_MISMATCH',
        message: 'Header x-workspace-id does not match authenticated token workspace.',
      });
      return null;
    }
    return {
      workspaceId: principal.workspaceId,
      occupantId: principal.occupantId,
    };
  }

  if (!headerWorkspaceId) {
    await reply.code(401).send({
      code: 'WORKSPACE_HEADER_REQUIRED',
      message: 'Header x-workspace-id is required when authConfig is omitted.',
    });
    return null;
  }
  if (!UUID_RE.test(headerWorkspaceId)) {
    await reply.code(400).send({
      code: 'INVALID_WORKSPACE_ID',
      message: 'Header x-workspace-id must be a valid UUID.',
    });
    return null;
  }

  return {
    workspaceId: headerWorkspaceId,
    occupantId: headerOccupantId ?? 'human-visitor',
  };
}

function handleShowroomActionError(reply: FastifyReply, err: unknown) {
  if (err instanceof InsufficientCreditsError) {
    return reply.code(409).send({
      code: err.code,
      message: err.message,
    });
  }
  if (err instanceof EscrowStateError) {
    return reply.code(err.statusCode).send({
      code: err.code,
      message: err.message,
    });
  }
  if (err instanceof CommonsLineageError) {
    return reply.code(err.statusCode).send({
      code: err.code,
      message: err.message,
    });
  }
  if (err instanceof FlowBlueprintServiceError) {
    return reply.code(err.statusCode).send({
      code: err.code,
      message: err.message,
    });
  }
  if (err instanceof InvalidFlowBlueprintGraphError) {
    return reply.code(400).send({
      code: err.code,
      message: err.message,
    });
  }
  if (err instanceof IllegalDeliverableTransitionError) {
    return reply.code(400).send({
      code: 'ILLEGAL_DELIVERABLE_TRANSITION',
      message: err.message,
    });
  }
  const pgCode =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  if (pgCode === '23505') {
    return reply.code(409).send({
      code: 'SHOWROOM_RESOURCE_CONFLICT',
      message: 'A blueprint or publication with that slug already exists in this workspace.',
    });
  }
  throw err;
}

/**
 * Registers isolated-origin Blueprint Boulevard Showroom SSR (`GET /showrooms/:slug`),
 * public showroom inspection (`GET /api/showrooms`), side-effect-free live SOP sandbox
 * (`POST /api/showrooms/:slug/simulate-sop`), and authenticated `Fork Blueprint` /
 * `Hire Squad via Escrow` endpoints.
 */
export async function registerIsolatedShowroomRoutes(
  app: FastifyInstance,
  deps: RegisterIsolatedShowroomRoutesDeps,
): Promise<void> {
  const pool = deps.pool ?? deps.dbPool;
  if (!pool) {
    throw new Error('registerIsolatedShowroomRoutes requires pool or dbPool');
  }

  const ensureDbMigrated = deps.ensureDbMigrated ?? (async () => {});
  const nowMs = deps.nowMs ?? deps.authConfig?.nowMs ?? Date.now;
  const normalizedPublicHost = extractNormalizedConfigHost(deps.showroomPublicHost);
  const normalizedControlHost = extractNormalizedConfigHost(deps.controlPlaneHost);

  // =========================================================================
  // 1. Isolated-Origin Public Showroom SSR (GET /showrooms/:slug)
  // =========================================================================
  app.get<{ Params: { slug: string } }>(
    '/showrooms/:slug',
    async (request, reply) => {
      // Read request.headers.host strictly (never fallback to request.hostname or x-forwarded-host)
      const requestHost = parseStrictRequestHostHeader(request.headers.host);

      if (
        !requestHost ||
        requestHost === normalizedControlHost ||
        requestHost !== normalizedPublicHost
      ) {
        return reply.code(421).send({
          code: 'SHOWROOM_ISOLATED_ORIGIN_REQUIRED',
          message: `Showroom SSR is restricted to isolated origin "${normalizedPublicHost}".`,
          expectedHost: normalizedPublicHost,
        });
      }

      const slug = request.params.slug?.trim() ?? '';
      if (!SHOWROOM_SLUG_RE.test(slug)) {
        return reply.code(404).send({
          code: 'SHOWROOM_NOT_FOUND',
          message: `Showroom "${slug}" was not found.`,
        });
      }

      await ensureDbMigrated();
      const showroom = await withPublicCivicContext(pool, (tx) =>
        FlowsRepo.getPublishedShowroomBySlug(tx, slug),
      );
      if (!showroom) {
        return reply.code(404).send({
          code: 'SHOWROOM_NOT_FOUND',
          message: `Showroom "${slug}" was not found.`,
        });
      }

      const { nodes, edges } = parseSnapshotNodesAndEdges(
        showroom.publicSnapshotJson,
      );
      const html = renderIsolatedShowroomHtml({
        slug: showroom.slug,
        title: showroom.title,
        domain: showroom.domain,
        parcelCode: showroom.parcelCode,
        hireEscrowCredits: showroom.hireEscrowCredits,
        nodes,
        edges,
      });

      return reply
        .code(200)
        .header('Content-Type', 'text/html; charset=utf-8')
        .header('Content-Security-Policy', SHOWROOM_CSP)
        .header('Cross-Origin-Opener-Policy', 'same-origin')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Referrer-Policy', 'no-referrer')
        .send(html);
    },
  );

  // =========================================================================
  // 2. Public Showroom Catalog Read Endpoints (/api/showrooms)
  // =========================================================================
  app.get('/api/showrooms', async (_request, reply) => {
    await ensureDbMigrated();
    const showrooms = await withPublicCivicContext(pool, (tx) =>
      FlowsRepo.listPublishedShowrooms(tx),
    );
    return reply.code(200).send({ showrooms });
  });

  app.get<{ Params: { slug: string } }>(
    '/api/showrooms/:slug',
    async (request, reply) => {
      const slug = request.params.slug?.trim() ?? '';
      if (!SHOWROOM_SLUG_RE.test(slug)) {
        return reply.code(404).send({
          code: 'SHOWROOM_NOT_FOUND',
          message: `Showroom "${slug}" was not found.`,
        });
      }
      await ensureDbMigrated();
      const showroom = await withPublicCivicContext(pool, (tx) =>
        FlowsRepo.getPublishedShowroomBySlug(tx, slug),
      );
      if (!showroom) {
        return reply.code(404).send({
          code: 'SHOWROOM_NOT_FOUND',
          message: `Showroom "${slug}" was not found.`,
        });
      }
      return reply.code(200).send({ showroom });
    },
  );

  // =========================================================================
  // 3. Read-Only Live SOP Sandbox (POST /api/showrooms/:slug/simulate-sop)
  // =========================================================================
  app.post<{ Params: { slug: string } }>(
    '/api/showrooms/:slug/simulate-sop',
    async (request, reply) => {
      const slug = request.params.slug?.trim() ?? '';
      if (!SHOWROOM_SLUG_RE.test(slug)) {
        return reply.code(404).send({
          code: 'SHOWROOM_NOT_FOUND',
          message: `Showroom "${slug}" was not found.`,
        });
      }

      const parsed = SimulateSopBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: 'INVALID_SIMULATION_PAYLOAD',
          message: parsed.error.issues.map((i) => i.message).join('; '),
        });
      }

      await ensureDbMigrated();
      const showroom = await withPublicCivicContext(pool, (tx) =>
        FlowsRepo.getPublishedShowroomBySlug(tx, slug),
      );
      if (!showroom) {
        return reply.code(404).send({
          code: 'SHOWROOM_NOT_FOUND',
          message: `Showroom "${slug}" was not found.`,
        });
      }

      const { nodes, edges, semver, slaTargetMs } = parseSnapshotNodesAndEdges(
        showroom.publicSnapshotJson,
      );
      const topologicalOrder =
        nodes.length > 0
          ? deps.flowService.validateBlueprintGraph({
              domain: showroom.domain,
              semver,
              slaTargetMs,
              nodes,
              edges,
            }).topologicalOrder
          : [];

      const nodeMap = new Map(nodes.map((n) => [n.id, n]));
      const nodeExecutions = topologicalOrder.map((nodeId, idx) => {
        const node = nodeMap.get(nodeId);
        return {
          step: idx + 1,
          nodeId,
          kind: node?.kind ?? 'BOT_EXECUTION_STEP',
          blockType: node?.blockType ?? 'Step@1.0.0',
          label: sanitizeUntrustedText(node?.label ?? nodeId),
          simulatedActiveMs: 120 + idx * 35,
          simulatedWaitMs: 25 + idx * 10,
          status: 'PASSED' as const,
        };
      });

      const estimatedCycleTimeMs = nodeExecutions.reduce(
        (sum, s) => sum + s.simulatedActiveMs,
        0,
      );
      const estimatedQueueWaitMs = nodeExecutions.reduce(
        (sum, s) => sum + s.simulatedWaitMs,
        0,
      );

      const stageTrace = DELIVERABLE_STAGES.map((stage, idx) => ({
        stage,
        stageIndex: idx,
        status: 'SIMULATED_PASS' as const,
      }));

      return reply.code(200).send({
        showroomSlug: showroom.slug,
        domain: showroom.domain,
        simulatedDeliverableCode: 'DLV-SANDBOX',
        sideEffects: false,
        estimatedCycleTimeMs,
        estimatedQueueWaitMs,
        slaTargetMs: slaTargetMs ?? null,
        slaMet:
          slaTargetMs !== undefined
            ? estimatedCycleTimeMs + estimatedQueueWaitMs <= slaTargetMs
            : true,
        stageTrace,
        nodeExecutions,
        samplePayloadEcho: parsed.data.samplePayload,
      });
    },
  );

  // =========================================================================
  // 4. Fork Blueprint (POST /api/showrooms/:slug/fork)
  // =========================================================================
  app.post<{ Params: { slug: string } }>(
    '/api/showrooms/:slug/fork',
    async (request, reply) => {
      const actor = await resolveActorWorkspace(request, reply, deps.authConfig);
      if (!actor) return;

      const slug = request.params.slug?.trim() ?? '';
      if (!SHOWROOM_SLUG_RE.test(slug)) {
        return reply.code(404).send({
          code: 'SHOWROOM_NOT_FOUND',
          message: `Showroom "${slug}" was not found.`,
        });
      }

      const parsed = ForkShowroomBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: 'INVALID_FORK_PAYLOAD',
          message: parsed.error.issues.map((i) => i.message).join('; '),
        });
      }

      await ensureDbMigrated();
      const showroom = await withPublicCivicContext(pool, (tx) =>
        FlowsRepo.getPublishedShowroomBySlug(tx, slug),
      );
      if (!showroom) {
        return reply.code(404).send({
          code: 'SHOWROOM_NOT_FOUND',
          message: `Showroom "${slug}" was not found.`,
        });
      }

      const { nodes, edges, semver, slaTargetMs } = parseSnapshotNodesAndEdges(
        showroom.publicSnapshotJson,
      );
      const cleanTitle =
        parsed.data.title ??
        (sanitizeUntrustedText(showroom.title) || showroom.slug);
      const ts = nowMs();

      try {
        const result = await withTenantContext(
          pool,
          { workspaceId: actor.workspaceId, occupantId: actor.occupantId },
          async (tx) => {
            const commonsPublication = showroom.commonsPublicationId
              ? await deps.commons.forkCommonsPublication(tx, {
                  sourcePublicationId: showroom.commonsPublicationId,
                  forkerWorkspaceId: actor.workspaceId,
                  newSlug: parsed.data.newSlug,
                  title: cleanTitle,
                  addedRoyaltyBps: parsed.data.addedRoyaltyBps,
                  nowMs: ts,
                })
              : null;

            const created = await deps.flowService.createBlueprint(tx, {
              workspaceId: actor.workspaceId,
              domain: showroom.domain,
              slug: parsed.data.newSlug,
              title: cleanTitle,
              semver,
              ...(slaTargetMs !== undefined ? { slaTargetMs } : {}),
              nodes,
              edges,
              nowMs: ts,
            });

            return {
              ...created,
              commonsPublication,
            };
          },
        );

        return reply.code(201).send(result);
      } catch (err) {
        return handleShowroomActionError(reply, err);
      }
    },
  );

  // =========================================================================
  // 5. Hire Squad via Escrow (POST /api/showrooms/:slug/hire-squad)
  // =========================================================================
  app.post<{ Params: { slug: string } }>(
    '/api/showrooms/:slug/hire-squad',
    async (request, reply) => {
      const actor = await resolveActorWorkspace(request, reply, deps.authConfig);
      if (!actor) return;

      const slug = request.params.slug?.trim() ?? '';
      if (!SHOWROOM_SLUG_RE.test(slug)) {
        return reply.code(404).send({
          code: 'SHOWROOM_NOT_FOUND',
          message: `Showroom "${slug}" was not found.`,
        });
      }

      const parsed = HireSquadBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: 'INVALID_HIRE_SQUAD_PAYLOAD',
          message: parsed.error.issues.map((i) => i.message).join('; '),
        });
      }

      await ensureDbMigrated();
      const showroom = await withPublicCivicContext(pool, (tx) =>
        FlowsRepo.getPublishedShowroomBySlug(tx, slug),
      );
      if (!showroom) {
        return reply.code(404).send({
          code: 'SHOWROOM_NOT_FOUND',
          message: `Showroom "${slug}" was not found.`,
        });
      }

      if (actor.workspaceId === showroom.workspaceId) {
        return reply.code(409).send({
          code: 'SHOWROOM_SELF_HIRE_FORBIDDEN',
          message:
            'Workspaces cannot hire their own Blueprint Boulevard Showroom squad via escrow.',
        });
      }

      if (showroom.hireEscrowCredits <= 0) {
        return reply.code(400).send({
          code: 'SHOWROOM_HIRE_NOT_ENABLED',
          message: `Showroom "${slug}" does not configure a positive hireEscrowCredits rate.`,
        });
      }

      const namespacedIdempotencyKey = `showroom-hire:${showroom.id}:${parsed.data.idempotencyKey}`;
      const derivedCode =
        parsed.data.deliverableCode ??
        `DLV-HIRE-${createHash('sha256')
          .update(`${actor.workspaceId}:${showroom.id}:${parsed.data.idempotencyKey}`)
          .digest('hex')
          .slice(0, 8)
          .toUpperCase()}`;
      const ts = nowMs();

      try {
        const result = await withTenantContext(
          pool,
          { workspaceId: actor.workspaceId, occupantId: actor.occupantId },
          async (tx) => {
            const escrowHold = await deps.ledger.holdEscrow(tx, {
              payerWorkspaceId: actor.workspaceId,
              payeeWorkspaceId: showroom.workspaceId,
              rail: 'WORKSPACE_CREDITS',
              amountUnits: showroom.hireEscrowCredits,
              deliverableCode: derivedCode,
              blueprintId: showroom.blueprintId,
              idempotencyKey: namespacedIdempotencyKey,
              nowMs: ts,
            });

            const codeToSpawn = escrowHold.deliverableCode ?? derivedCode;
            const existingDlv = await DeliverablesRepo.getDeliverableByCode(
              tx,
              codeToSpawn,
            );
            const deliverable =
              existingDlv ??
              (await deps.deliverables.spawnDeliverable(tx, {
                code: codeToSpawn,
                title:
                  parsed.data.title ??
                  `${sanitizeUntrustedText(showroom.title) || showroom.slug} — Squad Engagement`,
                actorOccupantId: actor.occupantId,
                nowMs: ts,
              }));

            return {
              showroomSlug: showroom.slug,
              escrowHold,
              deliverable,
            };
          },
        );

        return reply.code(201).send(result);
      } catch (err) {
        return handleShowroomActionError(reply, err);
      }
    },
  );
}

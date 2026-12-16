import crypto from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  createDbPool,
  DeliverablesRepo,
  runMigrations,
  withTenantContext,
  type DbPool,
} from '@botworld/db';
import {
  buildCrosswalkMcpTools,
  type CivicProposalRecord,
  type CrosswalkMcpRegistry,
  type PublicPlazaSignalRecord,
} from '@botworld/mcp-crosswalk';
import {
  CivicSimulationEngine,
  type TelemetrySignals,
} from './civic/simulation-engine.js';
import { UtilityGridService } from './civic/utility-grid.js';
import { DeliverableLifecycleService } from './deliverables/lifecycle-service.js';
import { PlazaShardRouter } from './presence/shard-router.js';
import {
  assertStrongSigningSecret,
  issueAgentSessionToken,
  issueHumanSessionToken,
  registerApprovalRoutes,
  type ApprovalDecisionRecord,
  type AuthenticatedPrincipal,
  type IssueAgentSessionTokenInput,
  type IssueHumanSessionTokenInput,
  type RegisteredTestTokenPrincipal,
  type WorldAuthConfig,
  type WorldServerMode,
} from './routes/approvals.js';
import { registerDeliverableRoutes } from './routes/deliverables.js';
import { registerMcpRoutes } from './routes/mcp.js';
import {
  registerWorldWsRoutes,
  type WorldWsBroadcaster,
} from './routes/ws-world.js';
import type { ServerWorldFrame } from '@botworld/shared';

export * from './civic/utility-grid.js';
export * from './civic/simulation-engine.js';
export * from './deliverables/lifecycle-service.js';
export * from './presence/shard-router.js';
export * from './routes/ws-world.js';
export * from './routes/mcp.js';
export * from './routes/approvals.js';
export * from './routes/deliverables.js';

const MAX_SIGNALS_PER_SHARD = 100;
const MAX_PROPOSALS_BUFFER = 200;
const DEFAULT_UTILITY_QUOTA_CAP = 10_000;

export interface WorldServerContext {
  readonly mode: WorldServerMode;
  readonly dbPool: DbPool;
  readonly utilityGrid: UtilityGridService;
  readonly simulationEngine: CivicSimulationEngine;
  readonly deliverableLifecycle: DeliverableLifecycleService;
  readonly shardRouter: PlazaShardRouter;
  readonly mcpRegistry: CrosswalkMcpRegistry;
  readonly approvalDecisions: Map<string, ApprovalDecisionRecord>;
  readonly civicProposals: CivicProposalRecord[];
  issueHumanSessionToken(input: IssueHumanSessionTokenInput): string;
  issueAgentSessionToken(input: IssueAgentSessionTokenInput): string;
  registerTestToken(
    token: string,
    principal: RegisteredTestTokenPrincipal,
  ): void;
  ensureDbMigrated(): Promise<void>;
  broadcastToShard(shardId: string, frame: ServerWorldFrame): void;
}

declare module 'fastify' {
  interface FastifyInstance {
    world: WorldServerContext;
  }
}

export interface WorldServerDeps {
  mode?: WorldServerMode;
  dbPool?: DbPool;
  closeDbPoolOnShutdown?: boolean;
  autoMigrate?: boolean;
  logger?: boolean;
  nowMs?: () => number;
  approvalSigningSecret?: string;
  resolvePrincipal?: (
    token: string,
  ) => Promise<AuthenticatedPrincipal | null> | AuthenticatedPrincipal | null;
  testTokens?: Record<string, RegisteredTestTokenPrincipal>;
  maxCitizensPerShard?: number;
  utilityGrid?: UtilityGridService;
  simulationEngine?: CivicSimulationEngine;
  deliverableLifecycle?: DeliverableLifecycleService;
  shardRouter?: PlazaShardRouter;
  civicTickIntervalMs?: number | null;
  telemetryProvider?: () => TelemetrySignals;
}

function resolveServerSigningSecret(explicitSecret?: string): string {
  if (explicitSecret !== undefined) {
    return assertStrongSigningSecret(explicitSecret, 'approvalSigningSecret');
  }
  const envSecret = process.env.BOTWORLD_APPROVAL_SECRET;
  if (envSecret !== undefined) {
    return assertStrongSigningSecret(envSecret, 'BOTWORLD_APPROVAL_SECRET');
  }
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Builds and wires the authoritative BotWorld Fastify instance:
 * - `UtilityGridService` & `CivicSimulationEngine`
 * - `DeliverableLifecycleService` & `PlazaShardRouter`
 * - `/ws/world` WebSocket shard presence
 * - `/mcp` Grand Central Streamable HTTP JSON-RPC 2.0 gateway + PII/secret scrubber
 * - `POST /api/approvals/:id/decide` strict `HUMAN_USER`-only `403` approval gate
 * - `GET /api/deliverables/:code/passport` authenticated, tenant-scoped FORCE RLS A2UI v1.0 passport stream
 */
export async function buildWorldServer(
  deps: WorldServerDeps = {},
): Promise<FastifyInstance> {
  const mode: WorldServerMode = deps.mode ?? 'live';
  const nowMs = deps.nowMs ?? Date.now;
  const approvalSigningSecret = resolveServerSigningSecret(
    deps.approvalSigningSecret,
  );

  const testTokens = new Map<string, RegisteredTestTokenPrincipal>();
  if (deps.testTokens) {
    if (mode !== 'memory-test') {
      throw new Error('testTokens can only be registered in memory-test mode');
    }
    for (const [tok, principal] of Object.entries(deps.testTokens)) {
      testTokens.set(tok, principal);
    }
  }

  const ownsDbPool = deps.dbPool === undefined;
  const dbPool =
    deps.dbPool ??
    createDbPool(mode === 'memory-test' ? 'pglite://memory' : undefined);
  const closeDbPoolOnShutdown = deps.closeDbPoolOnShutdown ?? ownsDbPool;
  const shouldAutoMigrate = deps.autoMigrate ?? true;

  let migrationPromise: Promise<void> | null = null;
  const ensureDbMigrated = async (): Promise<void> => {
    if (!shouldAutoMigrate) {
      return;
    }
    if (!migrationPromise) {
      migrationPromise = runMigrations(dbPool).catch((err) => {
        migrationPromise = null;
        throw err;
      });
    }
    return migrationPromise;
  };

  const utilityGrid = deps.utilityGrid ?? new UtilityGridService(nowMs);
  const simulationEngine =
    deps.simulationEngine ??
    new CivicSimulationEngine({ initialTimeMs: Math.max(0, nowMs()) });
  const deliverableLifecycle =
    deps.deliverableLifecycle ?? new DeliverableLifecycleService();
  const shardRouter =
    deps.shardRouter ?? new PlazaShardRouter(deps.maxCitizensPerShard);

  const shardSignals = new Map<string, PublicPlazaSignalRecord[]>();
  const civicProposals: CivicProposalRecord[] = [];
  const approvalDecisions = new Map<string, ApprovalDecisionRecord>();
  let wsBroadcaster: WorldWsBroadcaster | null = null;

  const mcpRegistry = buildCrosswalkMcpTools({
    nowMs,
    getOccupantShard(occupantId: string) {
      return shardRouter.getOccupantShard(occupantId);
    },
    getShardOccupants(shardId: string) {
      return shardRouter.getShardOccupants(shardId);
    },
    listShardIds() {
      return shardRouter.listShardIds();
    },
    moveOrJoinOccupant(input) {
      const existing = shardRouter.getOccupant(input.occupantId);
      const currentShardId = shardRouter.getOccupantShard(input.occupantId);

      if (existing && currentShardId) {
        const nextShardId =
          input.shardId && input.shardId !== currentShardId
            ? shardRouter.teleportToShard(input.occupantId, input.shardId).shardId
            : currentShardId;
        shardRouter.updateTransform(input.occupantId, {
          x: input.x,
          y: input.y,
          z: input.z,
          rotY: input.rotY,
          stratum: input.stratum,
        });
        const citizen = shardRouter.getOccupant(input.occupantId);

        if (nextShardId !== currentShardId) {
          wsBroadcaster?.broadcastToShard(currentShardId, {
            type: 'citizen_left',
            shardId: currentShardId,
            occupantId: input.occupantId,
          });
          if (citizen) {
            wsBroadcaster?.broadcastToShard(nextShardId, {
              type: 'citizen_joined',
              shardId: nextShardId,
              citizen,
            });
          }
        } else {
          wsBroadcaster?.broadcastToShard(nextShardId, {
            type: 'citizen_moved',
            shardId: nextShardId,
            occupantId: input.occupantId,
            x: input.x,
            y: input.y,
            z: input.z,
            rotY: input.rotY,
            ...(input.stratum !== undefined ? { stratum: input.stratum } : {}),
          });
        }

        return {
          shardId: nextShardId,
          citizen,
        };
      }

      const joined = shardRouter.joinPlaza(
        {
          occupantId: input.occupantId,
          displayName: input.displayName ?? input.occupantId,
          kind: input.kind ?? 'FREE_AGENT_BOT',
          ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
          x: input.x,
          y: input.y,
          z: input.z,
          rotY: input.rotY,
          ...(input.stratum ? { stratum: input.stratum } : {}),
        },
        input.shardId,
      );

      const citizen = shardRouter.getOccupant(input.occupantId);
      if (citizen) {
        wsBroadcaster?.broadcastToShard(joined.shardId, {
          type: 'citizen_joined',
          shardId: joined.shardId,
          citizen,
        });
      }

      return {
        shardId: joined.shardId,
        citizen,
      };
    },
    listPublicSignals(shardId: string) {
      return shardSignals.get(shardId) ?? [];
    },
    recordPublicSignal(signal: PublicPlazaSignalRecord) {
      let bucket = shardSignals.get(signal.shardId);
      if (!bucket) {
        bucket = [];
        shardSignals.set(signal.shardId, bucket);
      }
      bucket.push(signal);
      if (bucket.length > MAX_SIGNALS_PER_SHARD) {
        bucket.splice(0, bucket.length - MAX_SIGNALS_PER_SHARD);
      }
    },
    onBlockedPublicWrite(event) {
      if (event.workspaceId) {
        utilityGrid.recordDraw({
          workspaceId: event.workspaceId,
          grid: 'SAFETY_SCRUB_PLANT',
          units: 1,
          quotaCap: DEFAULT_UTILITY_QUOTA_CAP,
        });
      }
    },
    async inspectDeliverable({ code, workspaceId, occupantId }) {
      await ensureDbMigrated();
      return withTenantContext(
        dbPool,
        { workspaceId, occupantId },
        async (tx) => {
          const deliverable = await DeliverablesRepo.getDeliverableByCode(tx, code);
          if (!deliverable) {
            return null;
          }
          const events = await DeliverablesRepo.listCustodyEvents(
            tx,
            deliverable.id,
          );
          return { deliverable, events };
        },
      );
    },
    recordCivicProposal(proposal: CivicProposalRecord) {
      civicProposals.push(proposal);
      if (civicProposals.length > MAX_PROPOSALS_BUFFER) {
        civicProposals.splice(0, civicProposals.length - MAX_PROPOSALS_BUFFER);
      }
    },
  });

  const authConfig: WorldAuthConfig = {
    mode,
    approvalSigningSecret,
    nowMs,
    resolvePrincipal: deps.resolvePrincipal,
    testTokens,
  };

  const app = Fastify({
    logger: deps.logger ?? false,
  });

  const worldContext: WorldServerContext = {
    mode,
    dbPool,
    utilityGrid,
    simulationEngine,
    deliverableLifecycle,
    shardRouter,
    mcpRegistry,
    approvalDecisions,
    civicProposals,
    issueHumanSessionToken(input: IssueHumanSessionTokenInput): string {
      return issueHumanSessionToken(input, approvalSigningSecret);
    },
    issueAgentSessionToken(input: IssueAgentSessionTokenInput): string {
      return issueAgentSessionToken(input, approvalSigningSecret);
    },
    registerTestToken(
      token: string,
      principal: RegisteredTestTokenPrincipal,
    ): void {
      if (mode !== 'memory-test') {
        throw new Error('registerTestToken is only permitted in memory-test mode');
      }
      const trimmed = token.trim();
      if (!trimmed) {
        throw new Error('registerTestToken requires a non-empty token string');
      }
      testTokens.set(trimmed, principal);
    },
    ensureDbMigrated,
    broadcastToShard(shardId: string, frame: ServerWorldFrame): void {
      wsBroadcaster?.broadcastToShard(shardId, frame);
    },
  };

  app.decorate('world', worldContext);

  app.get('/healthz', async () => {
    const telemetry = deps.telemetryProvider
      ? deps.telemetryProvider()
      : { conversionVelocityRatio: 1.0, upstreamErrorRate: 0.0 };
    const tick = simulationEngine.stepTick(0, telemetry);
    return {
      status: 'ok',
      mode,
      weather: tick.weather,
      activeShards: shardRouter.listShardIds(),
    };
  });

  const broadcaster = await registerWorldWsRoutes(app, shardRouter);
  wsBroadcaster = broadcaster;
  await registerMcpRoutes(app, { registry: mcpRegistry, authConfig });
  await registerApprovalRoutes(app, {
    authConfig,
    decisions: approvalDecisions,
  });
  await registerDeliverableRoutes(app, {
    dbPool,
    ensureDbMigrated,
    authConfig,
  });

  let tickTimer: ReturnType<typeof setInterval> | null = null;
  if (deps.civicTickIntervalMs && deps.civicTickIntervalMs > 0) {
    const dtMs = deps.civicTickIntervalMs;
    const telemetryProvider =
      deps.telemetryProvider ??
      (() => ({ conversionVelocityRatio: 1.0, upstreamErrorRate: 0.0 }));
    tickTimer = setInterval(() => {
      const tick = simulationEngine.stepTick(dtMs, telemetryProvider());
      broadcaster.broadcastCivicTick(tick);
    }, dtMs);
    tickTimer.unref?.();
  }

  app.addHook('onClose', async () => {
    if (tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    if (closeDbPoolOnShutdown) {
      await dbPool.end();
    }
  });

  return app;
}

import { createDbPool } from '@botworld/db';
import type { ConnectedCitizen } from '@botworld/shared';
import { buildWorldServer } from './server.js';

const PORT = Number(process.env.WORLD_SERVER_PORT ?? 4100);
const HOST = process.env.WORLD_SERVER_HOST ?? '127.0.0.1';
const HQ_SHARD_ID = 'hq:ws-acme:0';
const PUBLIC_SHARD_ID = 'plaza:0';

interface SeededBotOrbit {
  readonly citizen: ConnectedCitizen;
  readonly radius: number;
  readonly speedRadPerSec: number;
  readonly phaseOffset: number;
}

const SEEDED_BOTS: ReadonlyArray<SeededBotOrbit> = [
  {
    citizen: {
      occupantId: 'bot-steward-1',
      displayName: 'Ops Steward Bot',
      kind: 'WORKSPACE_BOT',
      workspaceId: 'ws-acme',
      avatar: {
        kind: 'BOT_PET',
        shape: 'squircle',
        primaryColorHex: '#38bdf8',
        collarColorHex: '#10b981',
        accessory: 'headphones',
      },
      x: 5,
      y: 0,
      z: 3,
      rotY: 0,
      stratum: 'L0',
    },
    radius: 6,
    speedRadPerSec: 0.45,
    phaseOffset: 0,
  },
  {
    citizen: {
      occupantId: 'bot-research-2',
      displayName: '15-Channel Scout Bot',
      kind: 'WORKSPACE_BOT',
      workspaceId: 'ws-acme',
      avatar: {
        kind: 'BOT_PET',
        shape: 'crystal',
        primaryColorHex: '#a78bfa',
        collarColorHex: '#38bdf8',
        accessory: 'antenna',
      },
      x: -6,
      y: 0,
      z: 4,
      rotY: 0,
      stratum: 'L0',
    },
    radius: 8.5,
    speedRadPerSec: -0.35,
    phaseOffset: 1.4,
  },
  {
    citizen: {
      occupantId: 'visa-bot-9',
      displayName: 'Northstar Visiting QA Bot',
      kind: 'VISITING_VISA_BOT',
      workspaceId: 'ws-partner-northstar',
      avatar: {
        kind: 'BOT_PET',
        shape: 'capsule',
        primaryColorHex: '#34d399',
        collarColorHex: '#2dd4bf',
        accessory: 'visor',
        visaGemColorHex: '#2dd4bf',
      },
      x: 8,
      y: 0,
      z: -5,
      rotY: 0,
      stratum: 'L0',
    },
    radius: 10,
    speedRadPerSec: 0.3,
    phaseOffset: 2.7,
  },
  {
    citizen: {
      occupantId: 'bot-funnel-5',
      displayName: 'Boulevard Architect Bot',
      kind: 'WORKSPACE_BOT',
      workspaceId: 'ws-acme',
      avatar: {
        kind: 'BOT_PET',
        shape: 'star',
        primaryColorHex: '#fbbf24',
        collarColorHex: '#f59e0b',
        accessory: 'snapback_cap',
      },
      x: -9,
      y: 0,
      z: -6,
      rotY: 0,
      stratum: 'L0',
    },
    radius: 11.5,
    speedRadPerSec: 0.28,
    phaseOffset: 4.1,
  },
  {
    citizen: {
      occupantId: 'bot-courier-7',
      displayName: 'Pneumatic Courier Bot',
      kind: 'CIVIC_INFRA_BOT',
      workspaceId: 'ws-acme',
      avatar: {
        kind: 'BOT_PET',
        shape: 'cloud',
        primaryColorHex: '#f472b6',
        collarColorHex: '#ec4899',
        accessory: 'antenna',
      },
      x: 0,
      y: 6,
      z: -8,
      rotY: 0,
      stratum: 'L+1',
    },
    radius: 13,
    speedRadPerSec: -0.5,
    phaseOffset: 5.2,
  },
];

async function main(): Promise<void> {
  const dbPool = createDbPool(process.env.DATABASE_URL ?? 'pglite://memory');
  const app = await buildWorldServer({
    mode: 'live',
    dbPool,
    civicTickIntervalMs: 1000,
    logger: true,
    telemetryProvider: () => ({
      conversionVelocityRatio: 1.42,
      upstreamErrorRate: 0.02,
    }),
  });

  await app.world.ensureDbMigrated();

  app.world.simulationEngine.syncDeliverables(
    [
      { code: 'DLV-408', stage: 'POLICY_OR_HUMAN_REVIEW' },
      { code: 'DLV-419', stage: 'DETERMINISTIC_QA_GATE' },
      { code: 'DLV-422', stage: 'IN_PRODUCTION' },
    ],
    [
      {
        deliverableCode: 'DLV-408',
        stage: 'POLICY_OR_HUMAN_REVIEW',
        queueWaitMs: 660_000,
      },
    ],
  );

  for (const entry of SEEDED_BOTS) {
    app.world.shardRouter.joinPlaza(entry.citizen, HQ_SHARD_ID);
    app.world.shardRouter.joinPlaza(
      {
        ...entry.citizen,
        occupantId: `${entry.citizen.occupantId}-plaza`,
      },
      PUBLIC_SHARD_ID,
    );
  }

  const startedAtMs = Date.now();
  const patrolTimer = setInterval(() => {
    const elapsedSec = (Date.now() - startedAtMs) / 1000;
    for (const entry of SEEDED_BOTS) {
      const angle = entry.phaseOffset + elapsedSec * entry.speedRadPerSec;
      const x = Number((Math.cos(angle) * entry.radius).toFixed(2));
      const z = Number((Math.sin(angle) * entry.radius).toFixed(2));
      const rotY = Number((-angle + Math.PI / 2).toFixed(2));
      const y = entry.citizen.y;

      app.world.shardRouter.updateTransform(entry.citizen.occupantId, {
        x,
        y,
        z,
        rotY,
        stratum: entry.citizen.stratum,
      });
      app.world.broadcastToShard(HQ_SHARD_ID, {
        type: 'citizen_moved',
        shardId: HQ_SHARD_ID,
        occupantId: entry.citizen.occupantId,
        x,
        y,
        z,
        rotY,
        ...(entry.citizen.stratum ? { stratum: entry.citizen.stratum } : {}),
      });
    }
  }, 900);
  patrolTimer.unref?.();

  const shutdown = async (): Promise<void> => {
    clearInterval(patrolTimer);
    await app.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  await app.listen({ port: PORT, host: HOST });
  console.log(`[botworld] world-server live on http://${HOST}:${PORT}`);
}

main().catch((err) => {
  console.error('[botworld] dev-server startup failed:', err);
  process.exit(1);
});

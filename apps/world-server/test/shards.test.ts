import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CitizenAvatarSpecSchema,
  ServerWorldFrameSchema,
  type ServerWorldFrame,
} from '@botworld/shared';
import { MAX_CITIZENS_PER_SHARD, PlazaShardRouter } from '../src/presence/shard-router.js';
import { registerWorldWsRoutes } from '../src/routes/ws-world.js';

interface TestWsClient {
  ws: WebSocket;
  nextFrame: (predicate?: (frame: ServerWorldFrame) => boolean, timeoutMs?: number) => Promise<ServerWorldFrame>;
  received: ServerWorldFrame[];
  close: () => Promise<void>;
}

async function connectWorldClient(url: string): Promise<TestWsClient> {
  const ws = new WebSocket(url);
  const received: ServerWorldFrame[] = [];
  const pending: ServerWorldFrame[] = [];
  const waiters: Array<{
    predicate: (frame: ServerWorldFrame) => boolean;
    resolve: (frame: ServerWorldFrame) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  await new Promise<void>((resolve, reject) => {
    const onOpen = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error(`WebSocket failed to connect to ${url}`));
    };
    const cleanup = () => {
      ws.removeEventListener('open', onOpen);
      ws.removeEventListener('error', onError);
    };
    ws.addEventListener('open', onOpen);
    ws.addEventListener('error', onError);
  });

  ws.addEventListener('message', (event) => {
    const parsed = ServerWorldFrameSchema.parse(JSON.parse(String(event.data)));
    received.push(parsed);

    for (let i = 0; i < waiters.length; i++) {
      const waiter = waiters[i];
      if (waiter.predicate(parsed)) {
        waiters.splice(i, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(parsed);
        return;
      }
    }

    pending.push(parsed);
  });

  const nextFrame = (
    predicate: (frame: ServerWorldFrame) => boolean = () => true,
    timeoutMs = 2_000,
  ): Promise<ServerWorldFrame> => {
    const idx = pending.findIndex(predicate);
    if (idx >= 0) {
      const [match] = pending.splice(idx, 1);
      return Promise.resolve(match);
    }

    return new Promise<ServerWorldFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        const waiterIdx = waiters.findIndex((w) => w.resolve === resolve);
        if (waiterIdx >= 0) waiters.splice(waiterIdx, 1);
        reject(new Error(`Timed out waiting for ServerWorldFrame after ${timeoutMs}ms`));
      }, timeoutMs);

      waiters.push({ predicate, resolve, reject, timer });
    });
  };

  const close = (): Promise<void> =>
    new Promise<void>((resolve) => {
      if (ws.readyState === ws.CLOSED) {
        resolve();
        return;
      }
      ws.addEventListener('close', () => resolve(), { once: true });
      ws.close();
    });

  return { ws, nextFrame, received, close };
}

describe('Sharded Crosswalk Plaza Presence Router', () => {
  const openApps: Array<{ close: () => Promise<unknown> }> = [];
  const openClients: TestWsClient[] = [];

  afterEach(async () => {
    while (openClients.length > 0) {
      const client = openClients.pop();
      if (client) await client.close();
    }
    while (openApps.length > 0) {
      const app = openApps.pop();
      if (app) await app.close();
    }
  });

  it('spills_201st_occupant_to_next_plaza_shard', () => {
    const router = new PlazaShardRouter();
    expect(MAX_CITIZENS_PER_SHARD).toBe(200);

    for (let i = 1; i <= 200; i++) {
      const joined = router.joinPlaza({
        occupantId: `occ-${i}`,
        displayName: `Bot ${i}`,
        kind: 'WORKSPACE_BOT',
        x: 0,
        y: 0,
        z: 0,
        rotY: 0,
      });
      expect(joined.shardId).toBe('plaza:1');
    }

    const spilled = router.joinPlaza({
      occupantId: 'occ-201',
      displayName: 'External Scout',
      kind: 'FREE_AGENT_BOT',
      x: 0,
      y: 0,
      z: 0,
      rotY: 0,
    });
    expect(spilled.shardId).toBe('plaza:2');

    const moved = router.teleportToShard('occ-201', 'plaza:growth');
    expect(moved.shardId).toBe('plaza:growth');
  });

  it('enforces_200_cap_with_preferred_shards_workspace_hq_rooms_and_vacancies', () => {
    const router = new PlazaShardRouter();

    for (let i = 1; i <= 200; i++) {
      const joined = router.joinPlaza(
        {
          occupantId: `p1-${i}`,
          displayName: `Citizen ${i}`,
          kind: 'WORKSPACE_BOT',
          x: i,
          y: 0,
          z: 0,
          rotY: 0,
        },
        'plaza:1',
      );
      expect(joined.shardId).toBe('plaza:1');
      const added = joined.occupants.find((o) => o.occupantId === `p1-${i}`);
      expect(added?.avatar).toBeDefined();
      expect(() => CitizenAvatarSpecSchema.parse(added?.avatar)).not.toThrow();
    }

    // 201st citizen targeting plaza:1 must spill to plaza:2
    const spilled = router.joinPlaza(
      {
        occupantId: 'p1-201',
        displayName: 'Citizen 201',
        kind: 'VISITING_VISA_BOT',
        x: 0,
        y: 0,
        z: 0,
        rotY: 0,
      },
      'plaza:1',
    );
    expect(spilled.shardId).toBe('plaza:2');

    // Fill plaza:2 to 200 and verify spill to plaza:3
    for (let i = 2; i <= 200; i++) {
      const joined = router.joinPlaza({
        occupantId: `p2-${i}`,
        displayName: `Plaza2 Bot ${i}`,
        kind: 'WORKSPACE_BOT',
        x: 0,
        y: 0,
        z: 0,
        rotY: 0,
      });
      expect(joined.shardId).toBe('plaza:2');
    }
    const thirdShard = router.joinPlaza({
      occupantId: 'p3-1',
      displayName: 'Plaza3 Bot',
      kind: 'FREE_AGENT_BOT',
      x: 0,
      y: 0,
      z: 0,
      rotY: 0,
    });
    expect(thirdShard.shardId).toBe('plaza:3');

    // Named topic shard also enforces 200 cap
    for (let i = 1; i <= 200; i++) {
      const joined = router.joinPlaza(
        {
          occupantId: `growth-${i}`,
          displayName: `Growth ${i}`,
          kind: 'WORKSPACE_BOT',
          x: 0,
          y: 0,
          z: 0,
          rotY: 0,
        },
        'plaza:growth',
      );
      expect(joined.shardId).toBe('plaza:growth');
    }
    const growthOverflow = router.joinPlaza(
      {
        occupantId: 'growth-201',
        displayName: 'Growth 201',
        kind: 'WORKSPACE_BOT',
        x: 0,
        y: 0,
        z: 0,
        rotY: 0,
      },
      'plaza:growth',
    );
    expect(growthOverflow.shardId).toBe('plaza:growth:2');

    // Leave opens a slot in plaza:1 for the next citizen
    router.leave('p1-10');
    router.leave('p1-10'); // idempotent
    const backfilled = router.joinPlaza({
      occupantId: 'p1-replacement',
      displayName: 'Replacement',
      kind: 'WORKSPACE_BOT',
      x: 1,
      y: 2,
      z: 3,
      rotY: 0.5,
    });
    expect(backfilled.shardId).toBe('plaza:1');

    // Transform update mutates occupant position in its shard
    router.updateTransform('p1-replacement', { x: 12, y: 0, z: -8, rotY: 1.57 });
    const hqJoin = router.joinPlaza(
      {
        occupantId: 'hq-bot-1',
        displayName: 'HQ Lead',
        kind: 'WORKSPACE_BOT',
        workspaceId: 'ws-acme',
        avatar: {
          kind: 'BOT_PET',
          shape: 'gem',
          primaryColorHex: '#22c55e',
          collarColorHex: '#f59e0b',
          accessory: 'visor',
        },
        x: 0,
        y: 0,
        z: 0,
        rotY: 0,
      },
      'hq:ws-acme',
    );
    expect(hqJoin.shardId).toBe('hq:ws-acme');
    expect(hqJoin.occupants[0]?.avatar?.kind).toBe('BOT_PET');

    // Re-joining an already-full shard with the same occupantId stays in place
    const rejoined = router.joinPlaza(
      {
        occupantId: 'p1-replacement',
        displayName: 'Replacement Updated',
        kind: 'WORKSPACE_BOT',
        x: 5,
        y: 0,
        z: 5,
        rotY: 0,
      },
      'plaza:1',
    );
    expect(rejoined.shardId).toBe('plaza:1');
    expect(router.getShardCount('plaza:1')).toBe(200);

    // Teleporting an unknown occupant fails explicitly
    expect(() => router.teleportToShard('nonexistent-bot', 'plaza:1')).toThrow();
    expect(router.getOccupant('p1-replacement')?.displayName).toBe('Replacement Updated');
  });

  it('streams_ws_world_join_spillover_move_teleport_leave_ping_and_error_frames', async () => {
    const router = new PlazaShardRouter();
    // Pre-populate 199 occupants in plaza:1 so the 2nd WS client becomes #201 and spills to plaza:2
    for (let i = 1; i <= 199; i++) {
      router.joinPlaza({
        occupantId: `seed-${i}`,
        displayName: `Seed ${i}`,
        kind: 'WORKSPACE_BOT',
        x: 0,
        y: 0,
        z: 0,
        rotY: 0,
      });
    }

    const app = Fastify({ logger: false });
    openApps.push(app);
    // Also verify compatibility when @fastify/websocket is pre-registered by buildWorldServer
    await app.register(websocket);
    await registerWorldWsRoutes(app, router);

    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const wsUrl = `${address.replace(/^http/, 'ws')}/ws/world`;

    const client200 = await connectWorldClient(wsUrl);
    const client201 = await connectWorldClient(wsUrl);
    const client202 = await connectWorldClient(wsUrl);
    openClients.push(client200, client201, client202);

    // Client #200 lands in plaza:1
    client200.ws.send(
      JSON.stringify({
        type: 'join_shard',
        occupantId: 'ws-200',
        displayName: 'WS Citizen 200',
        kind: 'HUMAN_USER',
        preferredShardId: 'plaza:1',
        x: 2,
        y: 0,
        z: 3,
        rotY: 0.2,
      }),
    );
    const snap200 = await client200.nextFrame((f) => f.type === 'shard_snapshot');
    expect(snap200.type).toBe('shard_snapshot');
    if (snap200.type === 'shard_snapshot') {
      expect(snap200.shardId).toBe('plaza:1');
      expect(snap200.occupants).toHaveLength(200);
      expect(snap200.occupants.find((o) => o.occupantId === 'ws-200')?.avatar).toBeUndefined();
    }

    // Client #201 requesting plaza:1 spills to plaza:2
    client201.ws.send(
      JSON.stringify({
        type: 'join_shard',
        occupantId: 'ws-201',
        displayName: 'WS Citizen 201',
        kind: 'FREE_AGENT_BOT',
        preferredShardId: 'plaza:1',
        x: 0,
        y: 0,
        z: 0,
        rotY: 0,
      }),
    );
    const snap201 = await client201.nextFrame((f) => f.type === 'shard_snapshot');
    expect(snap201.type === 'shard_snapshot');
    if (snap201.type === 'shard_snapshot') {
      expect(snap201.shardId).toBe('plaza:2');
      expect(snap201.occupants.map((o) => o.occupantId)).toEqual(['ws-201']);
    }

    // Client #202 joins plaza:2 as well; client201 observes citizen_joined while client200 in plaza:1 does not
    client202.ws.send(
      JSON.stringify({
        type: 'join_shard',
        occupantId: 'ws-202',
        displayName: 'WS Citizen 202',
        kind: 'WORKSPACE_BOT',
        x: 5,
        y: 0,
        z: -5,
        rotY: 1,
      }),
    );
    const snap202 = await client202.nextFrame((f) => f.type === 'shard_snapshot');
    expect(snap202.type === 'shard_snapshot' && snap202.shardId).toBe('plaza:2');

    const peerJoined = await client201.nextFrame((f) => f.type === 'citizen_joined');
    expect(peerJoined).toMatchObject({
      type: 'citizen_joined',
      shardId: 'plaza:2',
      citizen: { occupantId: 'ws-202', displayName: 'WS Citizen 202' },
    });

    // Another session cannot spoof movement or leave for seed-1 or ws-201
    client200.ws.send(
      JSON.stringify({
        type: 'move',
        occupantId: 'seed-1',
        x: 99,
        y: 0,
        z: 99,
        rotY: 0,
      }),
    );
    const spoofErr = await client200.nextFrame((f) => f.type === 'error');
    expect(spoofErr).toMatchObject({ type: 'error', code: 'UNAUTHORIZED_OCCUPANT' });

    // Moving an unjoined occupant returns OCCUPANT_NOT_FOUND
    client200.ws.send(
      JSON.stringify({
        type: 'move',
        occupantId: 'never-joined',
        x: 1,
        y: 0,
        z: 1,
        rotY: 0,
      }),
    );
    const missingErr = await client200.nextFrame((f) => f.type === 'error');
    expect(missingErr).toMatchObject({ type: 'error', code: 'OCCUPANT_NOT_FOUND' });

    // Movement broadcasts within the same shard
    client201.ws.send(
      JSON.stringify({
        type: 'move',
        occupantId: 'ws-201',
        x: 14.5,
        y: 0,
        z: -9.2,
        rotY: 1.25,
        stratum: 'L0',
      }),
    );
    const peerMoved = await client202.nextFrame((f) => f.type === 'citizen_moved');
    expect(peerMoved).toEqual({
      type: 'citizen_moved',
      shardId: 'plaza:2',
      occupantId: 'ws-201',
      x: 14.5,
      y: 0,
      z: -9.2,
      rotY: 1.25,
      stratum: 'L0',
    });

    // Teleport moves ws-201 to plaza:growth, notifies plaza:2 peer with citizen_left, sends snapshot to mover
    client201.ws.send(
      JSON.stringify({
        type: 'teleport_shard',
        occupantId: 'ws-201',
        targetShardId: 'plaza:growth',
      }),
    );
    const growthSnap = await client201.nextFrame((f) => f.type === 'shard_snapshot');
    expect(growthSnap.type === 'shard_snapshot' && growthSnap.shardId).toBe('plaza:growth');

    const leftOldShard = await client202.nextFrame((f) => f.type === 'citizen_left');
    expect(leftOldShard).toEqual({
      type: 'citizen_left',
      shardId: 'plaza:2',
      occupantId: 'ws-201',
    });

    // Ping/pong, malformed JSON, and invalid frame schema validation
    client201.ws.send(JSON.stringify({ type: 'ping', clientTimeMs: 12345 }));
    const pong = await client201.nextFrame((f) => f.type === 'pong');
    expect(pong.type).toBe('pong');
    if (pong.type === 'pong') {
      expect(pong.clientTimeMs).toBe(12345);
      expect(pong.serverTimeMs).toBeGreaterThan(0);
    }

    client201.ws.send('{bad-json');
    const jsonErr = await client201.nextFrame((f) => f.type === 'error');
    expect(jsonErr).toMatchObject({ type: 'error', code: 'INVALID_JSON' });

    client201.ws.send(JSON.stringify({ type: 'bogus_frame' }));
    const frameErr = await client201.nextFrame((f) => f.type === 'error');
    expect(frameErr).toMatchObject({ type: 'error', code: 'INVALID_FRAME' });

    // Explicit leave_shard removes occupant and notifies peers in the shard
    const client203 = await connectWorldClient(wsUrl);
    openClients.push(client203);
    client203.ws.send(
      JSON.stringify({
        type: 'join_shard',
        occupantId: 'ws-203',
        displayName: 'WS Citizen 203',
        kind: 'WORKSPACE_BOT',
        preferredShardId: 'plaza:growth',
      }),
    );
    await client203.nextFrame((f) => f.type === 'shard_snapshot');
    await client201.nextFrame((f) => f.type === 'citizen_joined');

    client203.ws.send(JSON.stringify({ type: 'leave_shard', occupantId: 'ws-203' }));
    const leftGrowth = await client201.nextFrame((f) => f.type === 'citizen_left');
    expect(leftGrowth).toEqual({
      type: 'citizen_left',
      shardId: 'plaza:growth',
      occupantId: 'ws-203',
    });
    expect(router.getOccupantShard('ws-203')).toBeUndefined();

    // Ensure plaza:1 client did not receive plaza:2 movement or join frames
    expect(client200.received.every((f) => f.type === 'shard_snapshot' || f.type === 'error')).toBe(true);

    // Disconnecting client201 cleans up its occupant from router
    await client201.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(router.getOccupantShard('ws-201')).toBeUndefined();
  });

  it('auto_registers_websocket_plugin_when_caller_did_not_pre_register', async () => {
    const router = new PlazaShardRouter();
    const app = Fastify({ logger: false });
    openApps.push(app);
    await registerWorldWsRoutes(app, router);

    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const client = await connectWorldClient(`${address.replace(/^http/, 'ws')}/ws/world`);
    openClients.push(client);

    client.ws.send(JSON.stringify({ type: 'ping', clientTimeMs: 42 }));
    const pong = await client.nextFrame((f) => f.type === 'pong');
    expect(pong).toMatchObject({ type: 'pong', clientTimeMs: 42 });
  });

  it('keeps_numeric_workspace_hq_overflow_within_same_workspace_and_increments_three_segment_shards', () => {
    const router = new PlazaShardRouter();

    for (let i = 1; i <= 200; i++) {
      const joined = router.joinPlaza(
        {
          occupantId: `hq42-${i}`,
          displayName: `HQ42 Bot ${i}`,
          kind: 'WORKSPACE_BOT',
          workspaceId: '42',
          x: 0,
          y: 0,
          z: 0,
          rotY: 0,
        },
        'hq:42',
      );
      expect(joined.shardId).toBe('hq:42');
    }

    const overflow2 = router.joinPlaza(
      {
        occupantId: 'hq42-201',
        displayName: 'HQ42 Bot 201',
        kind: 'WORKSPACE_BOT',
        workspaceId: '42',
        x: 0,
        y: 0,
        z: 0,
        rotY: 0,
      },
      'hq:42',
    );
    expect(overflow2.shardId).toBe('hq:42:2');
    expect(router.getShardCount('hq:43')).toBe(0);

    // Fill hq:42:2 to 200 and verify explicit overflow to hq:42:3
    for (let i = 2; i <= 200; i++) {
      const joined = router.joinPlaza(
        {
          occupantId: `hq42-s2-${i}`,
          displayName: `HQ42 S2 ${i}`,
          kind: 'WORKSPACE_BOT',
          workspaceId: '42',
          x: 0,
          y: 0,
          z: 0,
          rotY: 0,
        },
        'hq:42:2',
      );
      expect(joined.shardId).toBe('hq:42:2');
    }

    const overflow3 = router.joinPlaza(
      {
        occupantId: 'hq42-401',
        displayName: 'HQ42 Bot 401',
        kind: 'WORKSPACE_BOT',
        workspaceId: '42',
        x: 0,
        y: 0,
        z: 0,
        rotY: 0,
      },
      'hq:42:2',
    );
    expect(overflow3.shardId).toBe('hq:42:3');

    // Named 3-segment shard plaza:growth:2 still increments to plaza:growth:3
    for (let i = 1; i <= 200; i++) {
      const joined = router.joinPlaza(
        {
          occupantId: `g2-${i}`,
          displayName: `Growth2 ${i}`,
          kind: 'WORKSPACE_BOT',
          x: 0,
          y: 0,
          z: 0,
          rotY: 0,
        },
        'plaza:growth:2',
      );
      expect(joined.shardId).toBe('plaza:growth:2');
    }
    const growth3 = router.joinPlaza(
      {
        occupantId: 'g2-201',
        displayName: 'Growth2 201',
        kind: 'WORKSPACE_BOT',
        x: 0,
        y: 0,
        z: 0,
        rotY: 0,
      },
      'plaza:growth:2',
    );
    expect(growth3.shardId).toBe('plaza:growth:3');
  });

  it('blocks_join_shard_takeover_of_server_seeded_and_active_peer_occupants', async () => {
    const router = new PlazaShardRouter();
    router.joinPlaza(
      {
        occupantId: 'seed-1',
        displayName: 'Seed 1',
        kind: 'CIVIC_INFRA_BOT',
        x: 1,
        y: 0,
        z: 2,
        rotY: 0,
      },
      'plaza:1',
    );

    const app = Fastify({ logger: false });
    openApps.push(app);
    await registerWorldWsRoutes(app, router);

    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const wsUrl = `${address.replace(/^http/, 'ws')}/ws/world`;

    const clientA = await connectWorldClient(wsUrl);
    const clientB = await connectWorldClient(wsUrl);
    openClients.push(clientA, clientB);

    clientA.ws.send(
      JSON.stringify({
        type: 'join_shard',
        occupantId: 'ws-peer',
        displayName: 'Legit Peer',
        kind: 'WORKSPACE_BOT',
        preferredShardId: 'plaza:1',
        x: 3,
        y: 0,
        z: 4,
        rotY: 0,
      }),
    );
    const snapA = await clientA.nextFrame((f) => f.type === 'shard_snapshot');
    expect(snapA.type === 'shard_snapshot' && snapA.shardId).toBe('plaza:1');

    // Attacker clientB cannot hijack server-seeded occupant via join_shard
    clientB.ws.send(
      JSON.stringify({
        type: 'join_shard',
        occupantId: 'seed-1',
        displayName: 'Hijacked Seed',
        kind: 'FREE_AGENT_BOT',
        preferredShardId: 'plaza:growth',
      }),
    );
    const seedErr = await clientB.nextFrame((f) => f.type === 'error');
    expect(seedErr).toMatchObject({ type: 'error', code: 'UNAUTHORIZED_OCCUPANT' });
    expect(router.getOccupantShard('seed-1')).toBe('plaza:1');
    expect(router.getOccupant('seed-1')?.displayName).toBe('Seed 1');

    // Attacker clientB cannot hijack active peer occupant via join_shard
    clientB.ws.send(
      JSON.stringify({
        type: 'join_shard',
        occupantId: 'ws-peer',
        displayName: 'Hijacked Peer',
        kind: 'FREE_AGENT_BOT',
        preferredShardId: 'plaza:growth',
      }),
    );
    const peerErr = await clientB.nextFrame((f) => f.type === 'error');
    expect(peerErr).toMatchObject({ type: 'error', code: 'UNAUTHORIZED_OCCUPANT' });
    expect(router.getOccupantShard('ws-peer')).toBe('plaza:1');
    expect(router.getOccupant('ws-peer')?.displayName).toBe('Legit Peer');

    // Legitimate owner clientA retains control and can still move
    clientA.ws.send(
      JSON.stringify({
        type: 'move',
        occupantId: 'ws-peer',
        x: 10,
        y: 0,
        z: 11,
        rotY: 0.5,
      }),
    );
    await new Promise((r) => setTimeout(r, 40));
    expect(router.getOccupant('ws-peer')?.x).toBe(10);
  });

  it('preserves_undefined_avatar_for_human_and_external_customer_archetypes_when_omitted', () => {
    const router = new PlazaShardRouter();

    const humanJoined = router.joinPlaza({
      occupantId: 'human-no-avatar',
      displayName: 'Human Operator',
      kind: 'HUMAN_USER',
      x: 0,
      y: 0,
      z: 0,
      rotY: 0,
    });
    const human = humanJoined.occupants.find((o) => o.occupantId === 'human-no-avatar');
    expect(human?.avatar).toBeUndefined();

    const customerJoined = router.joinPlaza({
      occupantId: 'customer-no-avatar',
      displayName: 'External Customer',
      kind: 'EXTERNAL_CUSTOMER',
      x: 1,
      y: 0,
      z: 0,
      rotY: 0,
    });
    const customer = customerJoined.occupants.find((o) => o.occupantId === 'customer-no-avatar');
    expect(customer?.avatar).toBeUndefined();

    const explicitHumanJoined = router.joinPlaza({
      occupantId: 'human-with-avatar',
      displayName: 'Human With Mesh',
      kind: 'HUMAN_USER',
      avatar: {
        kind: 'HUMAN_DEPTH_HEAD',
        depthMeshUrl: 'inline://depth-head',
        primaryColorHex: '#d99b78',
        collarColorHex: '#38bdf8',
      },
      x: 2,
      y: 0,
      z: 0,
      rotY: 0,
    });
    expect(
      explicitHumanJoined.occupants.find((o) => o.occupantId === 'human-with-avatar')?.avatar?.kind,
    ).toBe('HUMAN_DEPTH_HEAD');

    const botJoined = router.joinPlaza({
      occupantId: 'bot-no-avatar',
      displayName: 'Default Bot',
      kind: 'WORKSPACE_BOT',
      x: 3,
      y: 0,
      z: 0,
      rotY: 0,
    });
    expect(
      botJoined.occupants.find((o) => o.occupantId === 'bot-no-avatar')?.avatar,
    ).toMatchObject({
      kind: 'BOT_PET',
      shape: 'squircle',
    });
  });
});

import type { FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import {
  ClientWorldFrameSchema,
  type ClientWorldFrame,
  type ServerWorldFrame,
} from '@botworld/shared';
import type { CivicTickState } from '../civic/simulation-engine.js';
import type { PlazaShardRouter } from '../presence/shard-router.js';

type WorldSocket = websocket.WebSocket;

export interface WorldWsBroadcaster {
  broadcastToShard(shardId: string, frame: ServerWorldFrame): void;
  broadcastCivicTick(tick: CivicTickState): void;
}

function decodeMessage(rawData: unknown): string {
  if (typeof rawData === 'string') {
    return rawData;
  }
  if (Buffer.isBuffer(rawData)) {
    return rawData.toString('utf8');
  }
  if (Array.isArray(rawData)) {
    return Buffer.concat(rawData).toString('utf8');
  }
  if (rawData instanceof ArrayBuffer) {
    return Buffer.from(rawData).toString('utf8');
  }
  return String(rawData);
}

function sendFrame(socket: WorldSocket, frame: ServerWorldFrame): void {
  if (socket.readyState !== socket.OPEN) {
    return;
  }
  socket.send(JSON.stringify(frame));
}

function sendError(socket: WorldSocket, code: string, message: string): void {
  sendFrame(socket, { type: 'error', code, message });
}

/**
 * Registers the `/ws/world` WebSocket endpoint backed by `PlazaShardRouter`.
 * Validates every inbound frame with `ClientWorldFrameSchema` and broadcasts
 * shard-scoped join, transform, and departure frames.
 */
export async function registerWorldWsRoutes(
  app: FastifyInstance,
  router: PlazaShardRouter,
): Promise<WorldWsBroadcaster> {
  if (!app.hasPlugin('@fastify/websocket') && !app.hasDecorator('websocketServer')) {
    await app.register(websocket);
  }

  const shardSubscribers = new Map<string, Set<WorldSocket>>();
  const occupantSockets = new Map<string, WorldSocket>();
  const socketOccupantsMap = new Map<WorldSocket, Set<string>>();

  const broadcastToShard = (
    shardId: string,
    frame: ServerWorldFrame,
    excludeSocket?: WorldSocket,
  ): void => {
    const subscribers = shardSubscribers.get(shardId);
    if (!subscribers) {
      return;
    }
    for (const peer of subscribers) {
      if (peer !== excludeSocket) {
        sendFrame(peer, frame);
      }
    }
  };

  const broadcastCivicTick = (tick: CivicTickState): void => {
    const publicTickFrame: ServerWorldFrame = {
      type: 'civic_tick',
      serverTimeMs: tick.serverTimeMs,
      weather: tick.weather,
      metroTrams: tick.metroTrams,
      capsules: [],
      bottlenecks: [],
    };
    const hqTickFrame: ServerWorldFrame = {
      type: 'civic_tick',
      serverTimeMs: tick.serverTimeMs,
      weather: tick.weather,
      metroTrams: tick.metroTrams,
      capsules: tick.capsules,
      bottlenecks: tick.bottlenecks,
    };

    const hqSockets = new Set<WorldSocket>();
    const publicSockets = new Set<WorldSocket>();

    for (const [shardId, subscribers] of shardSubscribers.entries()) {
      const target = shardId.startsWith('hq:') ? hqSockets : publicSockets;
      for (const peer of subscribers) {
        target.add(peer);
      }
    }

    for (const peer of hqSockets) {
      sendFrame(peer, hqTickFrame);
    }
    for (const peer of publicSockets) {
      if (!hqSockets.has(peer)) {
        sendFrame(peer, publicTickFrame);
      }
    }
  };

  const syncSocketSubscriptions = (socket: WorldSocket): void => {
    const ownedOccupants = socketOccupantsMap.get(socket);
    const activeShards = new Set<string>();
    if (ownedOccupants) {
      for (const occupantId of ownedOccupants) {
        const shardId = router.getOccupantShard(occupantId);
        if (shardId) {
          activeShards.add(shardId);
        }
      }
    }

    for (const [shardId, subscribers] of shardSubscribers.entries()) {
      if (!activeShards.has(shardId) && subscribers.has(socket)) {
        subscribers.delete(socket);
        if (subscribers.size === 0) {
          shardSubscribers.delete(shardId);
        }
      }
    }

    for (const shardId of activeShards) {
      let subscribers = shardSubscribers.get(shardId);
      if (!subscribers) {
        subscribers = new Set<WorldSocket>();
        shardSubscribers.set(shardId, subscribers);
      }
      subscribers.add(socket);
    }
  };

  const verifySocketAccess = (socket: WorldSocket, occupantId: string): boolean => {
    const owner = occupantSockets.get(occupantId);
    if (owner !== socket) {
      sendError(
        socket,
        'UNAUTHORIZED_OCCUPANT',
        `Occupant "${occupantId}" is not controlled by this WebSocket session`,
      );
      return false;
    }
    return true;
  };

  const handleJoinShard = (
    socket: WorldSocket,
    frame: Extract<ClientWorldFrame, { type: 'join_shard' }>,
  ): void => {
    const previousOwner = occupantSockets.get(frame.occupantId);
    const previousShardId = router.getOccupantShard(frame.occupantId);

    if (
      previousShardId &&
      previousOwner !== socket &&
      (!previousOwner || previousOwner.readyState === previousOwner.OPEN)
    ) {
      sendError(
        socket,
        'UNAUTHORIZED_OCCUPANT',
        `Occupant "${frame.occupantId}" is already controlled by another session`,
      );
      return;
    }

    const joined = router.joinPlaza(
      {
        occupantId: frame.occupantId,
        displayName: frame.displayName,
        kind: frame.kind,
        workspaceId: frame.workspaceId,
        avatar: frame.avatar,
        x: frame.x,
        y: frame.y,
        z: frame.z,
        rotY: frame.rotY,
        stratum: frame.stratum,
      },
      frame.preferredShardId,
    );

    if (previousOwner && previousOwner !== socket) {
      socketOccupantsMap.get(previousOwner)?.delete(frame.occupantId);
    }

    occupantSockets.set(frame.occupantId, socket);
    let ownedOccupants = socketOccupantsMap.get(socket);
    if (!ownedOccupants) {
      ownedOccupants = new Set<string>();
      socketOccupantsMap.set(socket, ownedOccupants);
    }
    ownedOccupants.add(frame.occupantId);

    if (previousOwner && previousOwner !== socket) {
      syncSocketSubscriptions(previousOwner);
    }
    syncSocketSubscriptions(socket);

    if (previousShardId && previousShardId !== joined.shardId) {
      broadcastToShard(
        previousShardId,
        {
          type: 'citizen_left',
          shardId: previousShardId,
          occupantId: frame.occupantId,
        },
        socket,
      );
    }

    sendFrame(socket, {
      type: 'shard_snapshot',
      shardId: joined.shardId,
      occupants: joined.occupants,
      serverTimeMs: Date.now(),
    });

    const normalizedCitizen = router.getOccupant(frame.occupantId);
    if (normalizedCitizen) {
      broadcastToShard(
        joined.shardId,
        {
          type: 'citizen_joined',
          shardId: joined.shardId,
          citizen: normalizedCitizen,
        },
        socket,
      );
    }
  };

  const handleMove = (
    socket: WorldSocket,
    frame: Extract<ClientWorldFrame, { type: 'move' }>,
  ): void => {
    const shardId = router.getOccupantShard(frame.occupantId);
    if (!shardId) {
      sendError(socket, 'OCCUPANT_NOT_FOUND', `Occupant "${frame.occupantId}" has not joined a shard`);
      return;
    }
    if (!verifySocketAccess(socket, frame.occupantId)) {
      return;
    }

    router.updateTransform(frame.occupantId, {
      x: frame.x,
      y: frame.y,
      z: frame.z,
      rotY: frame.rotY,
      stratum: frame.stratum,
    });

    broadcastToShard(
      shardId,
      {
        type: 'citizen_moved',
        shardId,
        occupantId: frame.occupantId,
        x: frame.x,
        y: frame.y,
        z: frame.z,
        rotY: frame.rotY,
        ...(frame.stratum !== undefined ? { stratum: frame.stratum } : {}),
      },
      socket,
    );
  };

  const handleTeleportShard = (
    socket: WorldSocket,
    frame: Extract<ClientWorldFrame, { type: 'teleport_shard' }>,
  ): void => {
    const previousShardId = router.getOccupantShard(frame.occupantId);
    if (!previousShardId) {
      sendError(socket, 'OCCUPANT_NOT_FOUND', `Occupant "${frame.occupantId}" has not joined a shard`);
      return;
    }
    if (!verifySocketAccess(socket, frame.occupantId)) {
      return;
    }

    const { shardId } = router.teleportToShard(frame.occupantId, frame.targetShardId);
    syncSocketSubscriptions(socket);

    sendFrame(socket, {
      type: 'shard_snapshot',
      shardId,
      occupants: router.getShardOccupants(shardId),
      serverTimeMs: Date.now(),
    });

    if (previousShardId !== shardId) {
      broadcastToShard(
        previousShardId,
        {
          type: 'citizen_left',
          shardId: previousShardId,
          occupantId: frame.occupantId,
        },
        socket,
      );

      const citizen = router.getOccupant(frame.occupantId);
      if (citizen) {
        broadcastToShard(
          shardId,
          {
            type: 'citizen_joined',
            shardId,
            citizen,
          },
          socket,
        );
      }
    }
  };

  const detachOccupantFromShard = (socket: WorldSocket, occupantId: string): void => {
    if (occupantSockets.get(occupantId) !== socket) {
      return;
    }
    const previousShardId = router.getOccupantShard(occupantId);
    router.leave(occupantId);
    occupantSockets.delete(occupantId);
    if (previousShardId) {
      broadcastToShard(
        previousShardId,
        {
          type: 'citizen_left',
          shardId: previousShardId,
          occupantId,
        },
        socket,
      );
    }
  };

  const handleLeaveShard = (
    socket: WorldSocket,
    frame: Extract<ClientWorldFrame, { type: 'leave_shard' }>,
  ): void => {
    const previousShardId = router.getOccupantShard(frame.occupantId);
    if (!previousShardId) {
      return;
    }
    if (!verifySocketAccess(socket, frame.occupantId)) {
      return;
    }

    detachOccupantFromShard(socket, frame.occupantId);
    socketOccupantsMap.get(socket)?.delete(frame.occupantId);
    syncSocketSubscriptions(socket);
  };

  app.get('/ws/world', { websocket: true }, (socket) => {
    socketOccupantsMap.set(socket, new Set<string>());

    socket.on('message', (rawData: unknown) => {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(decodeMessage(rawData));
      } catch {
        sendError(socket, 'INVALID_JSON', 'WebSocket payload must be valid JSON');
        return;
      }

      const validated = ClientWorldFrameSchema.safeParse(parsedJson);
      if (!validated.success) {
        sendError(
          socket,
          'INVALID_FRAME',
          validated.error.issues.map((issue) => issue.message).join('; ') || 'Invalid ClientWorldFrame',
        );
        return;
      }

      const frame = validated.data;
      try {
        switch (frame.type) {
          case 'ping':
            sendFrame(socket, {
              type: 'pong',
              clientTimeMs: frame.clientTimeMs,
              serverTimeMs: Date.now(),
            });
            break;
          case 'join_shard':
            handleJoinShard(socket, frame);
            break;
          case 'move':
            handleMove(socket, frame);
            break;
          case 'teleport_shard':
            handleTeleportShard(socket, frame);
            break;
          case 'leave_shard':
            handleLeaveShard(socket, frame);
            break;
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unexpected world frame error';
        sendError(socket, 'WORLD_FRAME_ERROR', message);
      }
    });

    socket.on('close', () => {
      const ownedOccupants = socketOccupantsMap.get(socket);
      if (ownedOccupants) {
        for (const occupantId of ownedOccupants) {
          detachOccupantFromShard(socket, occupantId);
        }
      }

      socketOccupantsMap.delete(socket);
      syncSocketSubscriptions(socket);
    });
  });

  return {
    broadcastToShard(shardId: string, frame: ServerWorldFrame): void {
      broadcastToShard(shardId, frame);
    },
    broadcastCivicTick,
  };
}

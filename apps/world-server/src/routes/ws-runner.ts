import type { FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import {
  RunnerHandshakeFrameSchema,
  RunnerJobResultSchema,
  type RunnerJobRequest,
  type RunnerJobResult,
} from '@botworld/shared';
import { RunnerSessionHub } from '../runner/runner-session-hub.js';

type RunnerSocket = websocket.WebSocket;

const WS_CLOSE_UNAUTHORIZED = 4401;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 10_000;
const DEFAULT_JOB_TIMEOUT_MS = 30_000;

export interface RegisterRunnerWsRoutesDeps {
  hub: RunnerSessionHub;
  handshakeTimeoutMs?: number;
  defaultJobTimeoutMs?: number;
}

interface PendingSocketJob {
  readonly resolve: (result: RunnerJobResult) => void;
  readonly reject: (err: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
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

function sendJson(socket: RunnerSocket, payload: unknown): void {
  if (socket.readyState !== socket.OPEN) {
    return;
  }
  socket.send(JSON.stringify(payload));
}

function extractRunnerIdFromUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl, 'http://127.0.0.1');
    const runnerId = parsed.searchParams.get('runnerId')?.trim();
    return runnerId && runnerId.length > 0 && !runnerId.includes('\0') ? runnerId : null;
  } catch {
    return null;
  }
}

/**
 * Registers the `/ws/runner` Ed25519 challenge-response pairing endpoint backed by
 * `RunnerSessionHub`. Unauthenticated, invalid, replayed, or key-rotated sessions are
 * immediately closed with code `4401`.
 */
export async function registerRunnerWsRoutes(
  app: FastifyInstance,
  hubOrDeps: RunnerSessionHub | RegisterRunnerWsRoutesDeps,
): Promise<void> {
  if (!app.hasPlugin('@fastify/websocket') && !app.hasDecorator('websocketServer')) {
    await app.register(websocket);
  }

  const deps: RegisterRunnerWsRoutesDeps =
    hubOrDeps instanceof RunnerSessionHub ? { hub: hubOrDeps } : hubOrDeps;
  const hub = deps.hub;
  const handshakeTimeoutMs = deps.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
  const defaultJobTimeoutMs = deps.defaultJobTimeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;

  const activeRunnerSockets = new Map<string, RunnerSocket>();

  app.get('/ws/runner', { websocket: true }, (socket, req) => {
    let authenticatedRunnerId: string | null = null;
    let challengeIssued = false;
    const pendingJobs = new Map<string, PendingSocketJob>();

    const abortPendingJobs = (reason: string): void => {
      for (const [jobId, pending] of pendingJobs.entries()) {
        clearTimeout(pending.timer);
        pendingJobs.delete(jobId);
        pending.reject(new Error(reason));
      }
    };

    const rejectUnauthorized = (code: string, message: string): void => {
      sendJson(socket, {
        type: 'runner_auth_error',
        code,
        message,
      });
      socket.close(WS_CLOSE_UNAUTHORIZED, code);
    };

    const handshakeTimer = setTimeout(() => {
      if (authenticatedRunnerId === null) {
        rejectUnauthorized(
          'RUNNER_HANDSHAKE_TIMEOUT',
          'Runner did not complete Ed25519 challenge-response in time',
        );
      }
    }, handshakeTimeoutMs);
    handshakeTimer.unref?.();

    const queryRunnerId = extractRunnerIdFromUrl(req.url);
    if (queryRunnerId) {
      challengeIssued = true;
      const nonce = hub.issueChallenge(queryRunnerId);
      sendJson(socket, {
        type: 'runner_challenge',
        runnerId: queryRunnerId,
        nonce,
      });
    }

    const sendJobOverSocket = (jobReq: RunnerJobRequest): Promise<RunnerJobResult> => {
      if (socket.readyState !== socket.OPEN) {
        return Promise.reject(new Error('RUNNER_SOCKET_CLOSED'));
      }
      if (pendingJobs.has(jobReq.jobId)) {
        return Promise.reject(new Error(`Duplicate in-flight runner jobId "${jobReq.jobId}"`));
      }

      const timeoutMs = (jobReq.timeoutMs ?? defaultJobTimeoutMs) + 1_000;

      return new Promise<RunnerJobResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingJobs.delete(jobReq.jobId);
          reject(new Error(`RUNNER_WS_JOB_TIMEOUT: job "${jobReq.jobId}" timed out`));
        }, timeoutMs);
        timer.unref?.();

        pendingJobs.set(jobReq.jobId, { resolve, reject, timer });
        sendJson(socket, {
          type: 'runner_job_request',
          request: jobReq,
        });
      });
    };

    socket.on('message', (rawData: unknown) => {
      let parsed: Record<string, unknown>;
      try {
        const decoded = JSON.parse(decodeMessage(rawData));
        if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
          throw new Error('Expected JSON object');
        }
        parsed = decoded as Record<string, unknown>;
      } catch {
        if (authenticatedRunnerId === null) {
          rejectUnauthorized('INVALID_JSON', 'Runner frame must be a valid JSON object');
        }
        return;
      }

      if (authenticatedRunnerId === null) {
        if (parsed.type === 'runner_hello' && typeof parsed.runnerId === 'string') {
          if (challengeIssued) {
            rejectUnauthorized('DUPLICATE_CHALLENGE_REQUEST', 'Challenge already issued');
            return;
          }
          const helloRunnerId = parsed.runnerId.trim();
          if (!helloRunnerId || helloRunnerId.includes('\0')) {
            rejectUnauthorized('INVALID_RUNNER_ID', 'runnerId must be non-empty');
            return;
          }
          challengeIssued = true;
          const nonce = hub.issueChallenge(helloRunnerId);
          sendJson(socket, {
            type: 'runner_challenge',
            runnerId: helloRunnerId,
            nonce,
          });
          return;
        }

        const validatedHandshake = RunnerHandshakeFrameSchema.safeParse(parsed);
        if (!validatedHandshake.success) {
          rejectUnauthorized(
            'INVALID_HANDSHAKE_FRAME',
            validatedHandshake.error.issues.map((i) => i.message).join('; ') ||
              'Invalid RunnerHandshakeFrame',
          );
          return;
        }

        const frame = validatedHandshake.data;
        const handleSessionEviction = (reason: string): void => {
          if (activeRunnerSockets.get(frame.runnerId) === socket) {
            activeRunnerSockets.delete(frame.runnerId);
          }
          abortPendingJobs(reason);
          if (reason === 'RUNNER_SESSION_SUPERSEDED') {
            socket.close(1000, 'superseded_by_new_runner_session');
          } else {
            rejectUnauthorized(reason, 'Runner registration rotated or reassigned');
          }
        };

        const ok = hub.authenticateHandshake({
          runnerId: frame.runnerId,
          workspaceId: frame.workspaceId,
          nonce: frame.nonce,
          signatureBase64: frame.signatureBase64,
          capabilities: frame.capabilities,
          sendJob: sendJobOverSocket,
          onEvict: handleSessionEviction,
        });

        if (!ok) {
          rejectUnauthorized(
            'RUNNER_UNAUTHORIZED',
            'Ed25519 challenge-response authentication failed',
          );
          return;
        }

        clearTimeout(handshakeTimer);
        authenticatedRunnerId = frame.runnerId;
        activeRunnerSockets.set(frame.runnerId, socket);

        sendJson(socket, {
          type: 'runner_authenticated',
          runnerId: frame.runnerId,
          workspaceId: frame.workspaceId,
        });
        return;
      }

      // Already authenticated socket frames
      if (parsed.type === 'runner_handshake' || parsed.type === 'runner_hello') {
        rejectUnauthorized('DUPLICATE_HANDSHAKE', 'Socket is already authenticated');
        return;
      }

      if (parsed.type === 'ping') {
        sendJson(socket, {
          type: 'pong',
          clientTimeMs: typeof parsed.clientTimeMs === 'number' ? parsed.clientTimeMs : undefined,
          serverTimeMs: Date.now(),
        });
        return;
      }

      if (parsed.type === 'runner_job_result') {
        const validatedResult = RunnerJobResultSchema.safeParse(parsed.result ?? parsed);
        if (!validatedResult.success) {
          return;
        }
        const result = validatedResult.data;
        const pending = pendingJobs.get(result.jobId);
        if (!pending) {
          return;
        }
        clearTimeout(pending.timer);
        pendingJobs.delete(result.jobId);
        pending.resolve(result);
      }
    });

    socket.on('close', () => {
      clearTimeout(handshakeTimer);

      if (
        authenticatedRunnerId !== null &&
        activeRunnerSockets.get(authenticatedRunnerId) === socket
      ) {
        activeRunnerSockets.delete(authenticatedRunnerId);
        // Disconnect from hub BEFORE rejecting pending jobs so synchronous failover sees session removed
        hub.disconnectRunner(authenticatedRunnerId);
      }

      abortPendingJobs('RUNNER_DISCONNECTED');
    });
  });
}

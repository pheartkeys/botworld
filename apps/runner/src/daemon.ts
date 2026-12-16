import {
  RunnerHandshakeFrameSchema,
  RunnerJobRequestSchema,
  type RunnerProvider,
} from '@botworld/shared';
import { LocalRunnerAdapterRegistry } from './adapters/provider-adapters.js';
import { signRunnerChallenge } from './crypto-pairing.js';

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 10_000;

export interface BotWorldRunnerDaemonOptions {
  runnerId: string;
  workspaceId: string;
  serverWsUrl: string;
  privateKeyPem: string;
  capabilities?: RunnerProvider[];
  enableLocalCdp?: boolean;
  handshakeTimeoutMs?: number;
  registry?: LocalRunnerAdapterRegistry;
}

/**
 * Outbound WSS/WS runner daemon that pairs a local workstation with `world-server`'s
 * `/ws/runner` hub using Ed25519 challenge-response authentication and executes
 * tenant-scoped subscription CLI / Ollama jobs.
 */
export class BotWorldRunnerDaemon {
  private readonly runnerId: string;
  private readonly workspaceId: string;
  private readonly serverWsUrl: string;
  private readonly privateKeyPem: string;
  private readonly capabilities: RunnerProvider[];
  private readonly enableLocalCdp: boolean;
  private readonly handshakeTimeoutMs: number;
  private readonly registry: LocalRunnerAdapterRegistry;
  private socket: WebSocket | null = null;
  private authenticated = false;

  constructor(options: BotWorldRunnerDaemonOptions) {
    if (!options.runnerId.trim()) {
      throw new Error('runnerId must be a non-empty string');
    }
    if (!options.workspaceId.trim()) {
      throw new Error('workspaceId must be a non-empty string');
    }
    this.runnerId = options.runnerId.trim();
    this.workspaceId = options.workspaceId.trim();
    this.serverWsUrl = options.serverWsUrl;
    this.privateKeyPem = options.privateKeyPem;
    this.registry = options.registry ?? new LocalRunnerAdapterRegistry();
    this.capabilities = options.capabilities ?? this.registry.listCapabilities();
    this.enableLocalCdp = options.enableLocalCdp ?? false;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
  }

  isConnected(): boolean {
    return this.socket !== null && this.socket.readyState === WebSocket.OPEN && this.authenticated;
  }

  async start(): Promise<void> {
    if (this.isConnected()) {
      return;
    }

    const connectUrl = new URL(this.serverWsUrl);
    connectUrl.searchParams.set('runnerId', this.runnerId);

    const ws = new WebSocket(connectUrl.toString());
    this.socket = ws;
    this.authenticated = false;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          ws.close();
          reject(
            new Error(
              `RUNNER_HANDSHAKE_TIMEOUT: timed out pairing "${this.runnerId}" after ${this.handshakeTimeoutMs}ms`,
            ),
          );
        }
      }, this.handshakeTimeoutMs);
      timer.unref?.();

      const failHandshake = (err: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      };

      ws.addEventListener('message', (event) => {
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          return;
        }

        if (!this.authenticated) {
          if (parsed.type === 'runner_challenge' && typeof parsed.nonce === 'string') {
            try {
              const signatureBase64 = signRunnerChallenge(parsed.nonce, this.privateKeyPem);
              const frame = RunnerHandshakeFrameSchema.parse({
                type: 'runner_handshake',
                runnerId: this.runnerId,
                workspaceId: this.workspaceId,
                nonce: parsed.nonce,
                signatureBase64,
                capabilities: this.capabilities,
                enableLocalCdp: this.enableLocalCdp,
              });
              ws.send(JSON.stringify(frame));
            } catch (err) {
              failHandshake(err instanceof Error ? err : new Error(String(err)));
            }
            return;
          }

          if (parsed.type === 'runner_authenticated') {
            this.authenticated = true;
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve();
            }
            return;
          }

          if (parsed.type === 'runner_auth_error') {
            failHandshake(
              new Error(
                `RUNNER_AUTH_ERROR: ${String(parsed.code ?? 'UNAUTHORIZED')} - ${String(parsed.message ?? '')}`,
              ),
            );
            return;
          }
        }

        if (this.authenticated && parsed.type === 'runner_job_request') {
          const validated = RunnerJobRequestSchema.safeParse(parsed.request);
          if (!validated.success) {
            return;
          }
          void this.handleJobRequest(ws, validated.data);
        }
      });

      ws.addEventListener(
        'error',
        () => {
          failHandshake(new Error(`RUNNER_WS_CONNECT_ERROR: failed connecting to ${this.serverWsUrl}`));
        },
        { once: true },
      );

      ws.addEventListener(
        'close',
        (ev) => {
          this.authenticated = false;
          if (this.socket === ws) {
            this.socket = null;
          }
          failHandshake(
            new Error(`RUNNER_WS_CLOSED_DURING_HANDSHAKE: code=${ev.code} reason=${ev.reason}`),
          );
        },
        { once: true },
      );
    });
  }

  private async handleJobRequest(
    ws: WebSocket,
    request: ReturnType<typeof RunnerJobRequestSchema.parse>,
  ): Promise<void> {
    const result = await this.registry.executeJob(request);
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'runner_job_result',
          result,
        }),
      );
    }
  }

  async stop(): Promise<void> {
    const ws = this.socket;
    this.socket = null;
    this.authenticated = false;
    if (!ws || ws.readyState === WebSocket.CLOSED) {
      return;
    }

    await new Promise<void>((resolve) => {
      if (ws.readyState === WebSocket.CLOSED) {
        resolve();
        return;
      }
      ws.addEventListener('close', () => resolve(), { once: true });
      ws.close(1000, 'runner_stopping');
    });
  }
}

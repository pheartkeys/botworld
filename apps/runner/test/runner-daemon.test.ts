import http from 'node:http';
import crypto from 'node:crypto';
import type { Duplex } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { RunnerHandshakeFrame, RunnerJobRequest, RunnerJobResult } from '@botworld/shared';
import {
  BotWorldRunnerDaemon,
  generateRunnerKeypair,
  LocalCdpRelay,
  LocalRunnerAdapterRegistry,
  signRunnerChallenge,
} from '../src/index.js';

/**
 * Minimal RFC 6455 test WebSocket server over `node:http` so `BotWorldRunnerDaemon`
 * is verified over real TCP WebSocket frames with zero extra third-party server dependencies.
 */
function startRfc6455TestServer(onConnection: (conn: {
  url: string;
  sendJson: (payload: unknown) => void;
  onJson: (listener: (payload: Record<string, unknown>) => void) => void;
  close: () => void;
}) => void): Promise<{ wsBaseUrl: string; close: () => Promise<void> }> {
  const sockets = new Set<Duplex>();
  const server = http.createServer();

  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    if (typeof key !== 'string') {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));

    const accept = crypto
      .createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');

    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '\r\n',
      ].join('\r\n'),
    );

    const listeners: Array<(payload: Record<string, unknown>) => void> = [];
    let buffer = Buffer.alloc(0);

    const sendFrame = (opcode: number, data: Buffer): void => {
      if (socket.destroyed) return;
      const len = data.length;
      let header: Buffer;
      if (len < 126) {
        header = Buffer.from([0x80 | opcode, len]);
      } else if (len < 65_536) {
        header = Buffer.alloc(4);
        header[0] = 0x80 | opcode;
        header[1] = 126;
        header.writeUInt16BE(len, 2);
      } else {
        header = Buffer.alloc(10);
        header[0] = 0x80 | opcode;
        header[1] = 127;
        header.writeBigUInt64BE(BigInt(len), 2);
      }
      socket.write(Buffer.concat([header, data]));
    };

    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        const opcode = buffer[0] & 0x0f;
        const masked = (buffer[1] & 0x80) !== 0;
        let payloadLen = buffer[1] & 0x7f;
        let offset = 2;

        if (payloadLen === 126) {
          if (buffer.length < 4) return;
          payloadLen = buffer.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (buffer.length < 10) return;
          payloadLen = Number(buffer.readBigUInt64BE(2));
          offset = 10;
        }

        const maskBytes = masked ? 4 : 0;
        if (buffer.length < offset + maskBytes + payloadLen) return;

        const mask = masked ? buffer.subarray(offset, offset + 4) : null;
        offset += maskBytes;
        const payload = Buffer.from(buffer.subarray(offset, offset + payloadLen));
        buffer = buffer.subarray(offset + payloadLen);

        if (mask) {
          for (let i = 0; i < payload.length; i++) {
            payload[i] ^= mask[i % 4];
          }
        }

        if (opcode === 0x08) {
          sendFrame(0x08, Buffer.alloc(0));
          socket.end();
          return;
        }
        if (opcode === 0x09) {
          sendFrame(0x0a, payload);
          continue;
        }
        if (opcode === 0x01) {
          const parsed = JSON.parse(payload.toString('utf8')) as Record<string, unknown>;
          for (const listener of listeners) {
            listener(parsed);
          }
        }
      }
    });

    onConnection({
      url: req.url ?? '/',
      sendJson(payload: unknown) {
        sendFrame(0x01, Buffer.from(JSON.stringify(payload), 'utf8'));
      },
      onJson(listener) {
        listeners.push(listener);
      },
      close() {
        sendFrame(0x08, Buffer.alloc(0));
        socket.end();
      },
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        throw new Error('Expected TCP address');
      }
      resolve({
        wsBaseUrl: `ws://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((res) => {
            for (const s of sockets) s.destroy();
            server.close(() => res());
          }),
      });
    });
  });
}

describe('@botworld/runner safe CLI execution, Ed25519 signing & opt-in CDP guard', () => {
  it('passes_shell_metacharacters_literally_via_stdin_without_shell_expansion', async () => {
    const registry = new LocalRunnerAdapterRegistry({
      binaryOverrides: {
        // Uses node itself with fixed argv (`shell: false`) reading stdin and echoing literally
        claude_cli: { command: process.execPath, args: ['-e', 'process.stdin.pipe(process.stdout)'] },
      },
    });

    const hostilePrompt =
      'Summarize $(touch /tmp/botworld_pwned) `whoami` ; rm -rf /nonexistent && echo $HOME | cat';
    const result = await registry.executeJob({
      jobId: 'job-safe-1',
      workspaceId: 'ws-1',
      provider: 'claude_cli',
      prompt: hostilePrompt,
      timeoutMs: 3_000,
    });

    expect(result.status).toBe('SUCCEEDED');
    expect(result.outputText).toBe(hostilePrompt);
    expect(result.provider).toBe('claude_cli');
  });

  it('enforces_timeout_with_SIGTERM_SIGKILL_escalation_and_bounded_stdout_limits', async () => {
    const registry = new LocalRunnerAdapterRegistry({
      killGraceMs: 80,
      maxOutputBytes: 1_024,
      binaryOverrides: {
        codex_cli: {
          command: process.execPath,
          // Ignores SIGTERM so SIGKILL escalation must reap the hung process cleanly
          args: ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);'],
        },
        gemini_cli: {
          command: process.execPath,
          args: ['-e', 'process.stdout.write("A".repeat(8192));'],
        },
      },
    });

    const timedOut = await registry.executeJob({
      jobId: 'job-timeout-1',
      workspaceId: 'ws-1',
      provider: 'codex_cli',
      prompt: 'Hang forever',
      timeoutMs: 120,
    });
    expect(timedOut.status).toBe('TIMEOUT');
    expect(timedOut.errorCode).toBe('RUNNER_JOB_TIMEOUT');

    const overflow = await registry.executeJob({
      jobId: 'job-overflow-1',
      workspaceId: 'ws-1',
      provider: 'gemini_cli',
      prompt: 'Flood stdout',
      timeoutMs: 3_000,
    });
    expect(overflow.status).toBe('FAILED');
    expect(overflow.errorCode).toBe('RUNNER_OUTPUT_LIMIT_EXCEEDED');
  });

  it('executes_ollama_local_generate_requests_and_handles_http_errors', async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const registry = new LocalRunnerAdapterRegistry({
      ollamaHost: 'http://127.0.0.1:11434',
      defaultOllamaModel: 'qwen2.5-coder',
      fetchImpl: (async (input, init) => {
        expect(String(input)).toBe('http://127.0.0.1:11434/api/generate');
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        seenBodies.push(body);
        if (body.prompt === 'TRIGGER_503') {
          return new Response('model loading', { status: 503 });
        }
        return new Response(JSON.stringify({ response: `ollama-reply:${String(body.prompt)}` }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
    });

    const ok = await registry.executeJob({
      jobId: 'job-ollama-1',
      workspaceId: 'ws-1',
      provider: 'ollama_local',
      prompt: 'Draft local fallback summary',
    });
    expect(ok.status).toBe('SUCCEEDED');
    expect(ok.outputText).toBe('ollama-reply:Draft local fallback summary');
    expect(seenBodies[0]).toMatchObject({
      model: 'qwen2.5-coder',
      prompt: 'Draft local fallback summary',
      stream: false,
    });

    const failed = await registry.executeJob({
      jobId: 'job-ollama-2',
      workspaceId: 'ws-1',
      provider: 'ollama_local',
      prompt: 'TRIGGER_503',
    });
    expect(failed.status).toBe('FAILED');
    expect(failed.errorCode).toBe('OLLAMA_HTTP_503');
  });

  it('blocks_local_cdp_relay_unless_enableLocalCdp_flag_is_explicitly_true', async () => {
    const disabledRelay = new LocalCdpRelay({ enableLocalCdp: false });
    await expect(disabledRelay.fetchRenderedText('https://example.com')).rejects.toThrow(
      /LOCAL_CDP_DISABLED/,
    );
  });

  it('blocks_file_javascript_and_private_loopback_link_local_ssrf_targets_even_when_enableLocalCdp_is_true', async () => {
    const relay = new LocalCdpRelay({
      enableLocalCdp: true,
      cdpEndpoint: 'http://127.0.0.1:9222',
      cdpEvaluate: async (_endpoint, targetUrl) => `rendered:${targetUrl}`,
    });

    const blockedUrls = [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,<h1>hi</h1>',
      'http://127.0.0.1:8080/internal',
      'http://localhost:3000/secret',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.1.2.3/admin',
      'http://192.168.1.10/router',
      'http://172.20.0.5/cluster',
      'http://[::1]:5432/',
      'http://[::ffff:127.0.0.1]:9222/json',
      'http://0.0.0.0:8000/',
    ];

    for (const blockedUrl of blockedUrls) {
      await expect(relay.fetchRenderedText(blockedUrl)).rejects.toThrow(
        /LOCAL_CDP_(SSRF_BLOCKED|PROTOCOL_BLOCKED)/,
      );
    }

    // Rejects remote non-loopback CDP debugger endpoints even when opted in
    expect(
      () =>
        new LocalCdpRelay({
          enableLocalCdp: true,
          cdpEndpoint: 'http://198.51.100.42:9222',
        }),
    ).toThrow(/LOCAL_CDP_ENDPOINT_MUST_BE_LOOPBACK/);

    const allowed = await relay.fetchRenderedText('https://example.com/docs');
    expect(allowed).toEqual({ text: 'rendered:https://example.com/docs' });
  });

  it('generates valid Ed25519 keypairs and deterministic challenge signatures', () => {
    const kp = generateRunnerKeypair();
    const sig = signRunnerChallenge('nonce-abc-123', kp.privateKeyPem);
    expect(kp.publicKeyPem).toContain('BEGIN PUBLIC KEY');
    expect(sig.length).toBeGreaterThan(40);
    expect(
      crypto.verify(
        null,
        Buffer.from('nonce-abc-123', 'utf8'),
        kp.publicKeyPem,
        Buffer.from(sig, 'base64'),
      ),
    ).toBe(true);
  });

  it('pairs_BotWorldRunnerDaemon_via_Ed25519_challenge_and_executes_jobs_over_ws', async () => {
    const kp = generateRunnerKeypair();
    const challengeNonce = 'daemon-challenge-nonce-991';
    let activeConn:
      | {
          sendJson: (payload: unknown) => void;
        }
      | undefined;
    let resolveResult: ((res: RunnerJobResult) => void) | undefined;

    const testServer = await startRfc6455TestServer((conn) => {
      activeConn = conn;
      conn.sendJson({
        type: 'runner_challenge',
        runnerId: 'runner-local-1',
        nonce: challengeNonce,
      });

      conn.onJson((msg) => {
        if (msg.type === 'runner_handshake') {
          const frame = msg as unknown as RunnerHandshakeFrame;
          const verified = crypto.verify(
            null,
            Buffer.from(challengeNonce, 'utf8'),
            kp.publicKeyPem,
            Buffer.from(frame.signatureBase64, 'base64'),
          );
          if (verified && frame.nonce === challengeNonce && frame.workspaceId === 'ws-alpha') {
            conn.sendJson({
              type: 'runner_authenticated',
              runnerId: frame.runnerId,
              workspaceId: frame.workspaceId,
            });
          } else {
            conn.close();
          }
          return;
        }

        if (msg.type === 'runner_job_result') {
          resolveResult?.(msg.result as RunnerJobResult);
        }
      });
    });

    const registry = new LocalRunnerAdapterRegistry({
      binaryOverrides: {
        claude_cli: {
          command: process.execPath,
          args: ['-e', 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>process.stdout.write("cli:"+s));'],
        },
      },
    });

    const daemon = new BotWorldRunnerDaemon({
      runnerId: 'runner-local-1',
      workspaceId: 'ws-alpha',
      serverWsUrl: `${testServer.wsBaseUrl}/ws/runner`,
      privateKeyPem: kp.privateKeyPem,
      capabilities: ['claude_cli', 'ollama_local'],
      registry,
    });

    try {
      await daemon.start();
      expect(activeConn).toBeDefined();

      const jobResultPromise = new Promise<RunnerJobResult>((resolve) => {
        resolveResult = resolve;
      });

      const jobReq: RunnerJobRequest = {
        jobId: 'ws-job-42',
        workspaceId: 'ws-alpha',
        provider: 'claude_cli',
        prompt: 'Verify live daemon socket $(uname)',
        timeoutMs: 3_000,
      };
      activeConn!.sendJson({ type: 'runner_job_request', request: jobReq });

      const jobResult = await jobResultPromise;
      expect(jobResult.jobId).toBe('ws-job-42');
      expect(jobResult.status).toBe('SUCCEEDED');
      expect(jobResult.outputText).toBe('cli:Verify live daemon socket $(uname)');
    } finally {
      await daemon.stop();
      await testServer.close();
    }
  });
});

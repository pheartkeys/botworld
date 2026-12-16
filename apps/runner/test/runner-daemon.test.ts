import http from 'node:http';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import type { Duplex } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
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
      dnsLookup: async () => [{ address: '93.184.216.34' }],
      fetchImpl: (async () => new Response('ok', { status: 200 })) as typeof fetch,
      cdpEvaluate: async (_endpoint, targetUrl) => `rendered:${targetUrl}`,
    });

    const blockedUrls = [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,<h1>hi</h1>',
      'http://127.0.0.1:8080/internal',
      'http://localhost:3000/secret',
      'http://localhost.:3000/secret',
      'http://sub.localhost./secret',
      'http://metadata.google.internal./computeMetadata/v1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.1.2.3/admin',
      'http://192.168.1.10/router',
      'http://172.20.0.5/cluster',
      'http://[::1]:5432/',
      'http://[::127.0.0.1]:8080/compat',
      'http://[::ffff:127.0.0.1]:9222/json',
      'http://[::ffff:0:127.0.0.1]/translated',
      'http://[64:ff9b::169.254.169.254]/nat64-metadata',
      'http://[64:ff9b::10.0.0.5]/nat64-rfc1918',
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

  it('always_validates_dns_resolved_ips_and_blocks_302_redirect_ssrf_even_when_cdpEvaluate_is_supplied', async () => {
    const evaluatedUrls: string[] = [];
    const relay = new LocalCdpRelay({
      enableLocalCdp: true,
      cdpEndpoint: 'http://127.0.0.1:9222',
      dnsLookup: async (hostname) => {
        if (hostname === 'rebind-loopback.attacker.example') {
          return [{ address: '127.0.0.1' }];
        }
        if (hostname === 'rebind-nat64.attacker.example') {
          return [{ address: '64:ff9b::a9fe:a9fe' }];
        }
        return [{ address: '93.184.216.34' }];
      },
      fetchImpl: (async (input, init) => {
        expect(init?.redirect).toBe('manual');
        const url = String(input);
        if (url === 'https://public.example/jump-metadata') {
          return new Response(null, {
            status: 302,
            headers: { location: 'http://169.254.169.254/latest/meta-data/iam' },
          });
        }
        if (url === 'https://public.example/jump-dns-rebind') {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://rebind-loopback.attacker.example/pwn' },
          });
        }
        if (url === 'https://public.example/safe-redirect') {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://public.example/final' },
          });
        }
        return new Response('<html>ok</html>', { status: 200 });
      }) as typeof fetch,
      cdpEvaluate: async (_endpoint, targetUrl) => {
        evaluatedUrls.push(targetUrl);
        return `evaluated:${targetUrl}`;
      },
    });

    // 1. DNS-resolved private/loopback IP must be blocked even when cdpEvaluate is provided
    await expect(
      relay.fetchRenderedText('https://rebind-loopback.attacker.example/index.html'),
    ).rejects.toThrow(/LOCAL_CDP_SSRF_BLOCKED/);

    await expect(
      relay.fetchRenderedText('https://rebind-nat64.attacker.example/index.html'),
    ).rejects.toThrow(/LOCAL_CDP_SSRF_BLOCKED/);

    // 2. 302 redirect to link-local metadata IP or DNS-rebound loopback host must be blocked pre-navigation
    await expect(
      relay.fetchRenderedText('https://public.example/jump-metadata'),
    ).rejects.toThrow(/LOCAL_CDP_SSRF_BLOCKED/);

    await expect(
      relay.fetchRenderedText('https://public.example/jump-dns-rebind'),
    ).rejects.toThrow(/LOCAL_CDP_SSRF_BLOCKED/);

    expect(evaluatedUrls).toEqual([]);

    // 3. Safe 302 redirect to a validated public destination succeeds with the resolved final URL
    const safeOut = await relay.fetchRenderedText('https://public.example/safe-redirect');
    expect(safeOut).toEqual({ text: 'evaluated:https://public.example/final' });
    expect(evaluatedUrls).toEqual(['https://public.example/final']);

    // 4. Even when dnsLookup is omitted and cdpEvaluate IS supplied, default dns.lookup runs unconditionally
    const lookupSpy = vi
      .spyOn(dns, 'lookup')
      .mockResolvedValueOnce([{ address: '10.0.0.42', family: 4 }] as never);
    try {
      const defaultDnsRelay = new LocalCdpRelay({
        enableLocalCdp: true,
        cdpEndpoint: 'http://127.0.0.1:9222',
        fetchImpl: (async () => new Response('ok', { status: 200 })) as typeof fetch,
        cdpEvaluate: async (_ep, u) => `should-not-run:${u}`,
      });
      await expect(
        defaultDnsRelay.fetchRenderedText('https://default-dns-check.example/'),
      ).rejects.toThrow(/LOCAL_CDP_SSRF_BLOCKED/);
      expect(lookupSpy).toHaveBeenCalledWith('default-dns-check.example', { all: true });
    } finally {
      lookupSpy.mockRestore();
    }
  });

  it('opens_about_blank_and_enforces_CDP_Fetch_requestPaused_interception_and_Page_loadEventFired', async () => {
    const newTabUrls: string[] = [];
    const closedTabs: string[] = [];
    const failedRequestReasons: string[] = [];
    let simulateIllegalSubresource = false;

    const cdpWsServer = await startRfc6455TestServer((conn) => {
      conn.onJson((msg) => {
        const id = msg.id as number | undefined;
        const method = String(msg.method ?? '');

        if (method === 'Page.enable' && id !== undefined) {
          conn.sendJson({ id, result: {} });
          return;
        }
        if (method === 'Fetch.enable' && id !== undefined) {
          conn.sendJson({ id, result: {} });
          return;
        }
        if (method === 'Page.navigate' && id !== undefined) {
          const navUrl = String((msg.params as Record<string, unknown>)?.url ?? '');
          conn.sendJson({ id, result: { frameId: 'frame-1' } });
          // Browser intercepts main navigation request first
          conn.sendJson({
            method: 'Fetch.requestPaused',
            params: {
              requestId: 'req-main',
              request: { url: navUrl },
            },
          });
          return;
        }
        if (method === 'Fetch.continueRequest') {
          const reqId = String((msg.params as Record<string, unknown>)?.requestId ?? '');
          if (reqId === 'req-main') {
            if (simulateIllegalSubresource) {
              conn.sendJson({
                method: 'Fetch.requestPaused',
                params: {
                  requestId: 'req-ssrf-sub',
                  request: { url: 'http://169.254.169.254/latest/meta-data/' },
                },
              });
            } else {
              conn.sendJson({ method: 'Page.loadEventFired', params: { timestamp: 1 } });
            }
          }
          return;
        }
        if (method === 'Fetch.failRequest') {
          const reason = String((msg.params as Record<string, unknown>)?.errorReason ?? '');
          failedRequestReasons.push(reason);
          if ( id !== undefined ) {
            conn.sendJson({ id, result: {} });
          }
          return;
        }
        if (method === 'Runtime.evaluate' && id !== undefined) {
          conn.sendJson({
            id,
            result: { result: { type: 'string', value: 'Safe Rendered DOM Text' } },
          });
        }
      });
    });

    const relay = new LocalCdpRelay({
      enableLocalCdp: true,
      cdpEndpoint: cdpWsServer.wsBaseUrl.replace(/^ws:/, 'http:'),
      dnsLookup: async () => [{ address: '93.184.216.34' }],
      fetchImpl: (async (input, init) => {
        const url = String(input);
        if (init?.redirect === 'manual') {
          return new Response('<html>ok</html>', { status: 200 });
        }
        if (url.includes('/json/new?')) {
          newTabUrls.push(url);
          return new Response(
            JSON.stringify({
              id: 'tab-42',
              webSocketDebuggerUrl: `${cdpWsServer.wsBaseUrl}/devtools/page/tab-42`,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.includes('/json/close/')) {
          closedTabs.push(url);
          return new Response('Target is closing', { status: 200 });
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      }) as typeof fetch,
    });

    try {
      const ok = await relay.fetchRenderedText('https://example.com/landing');
      expect(ok).toEqual({ text: 'Safe Rendered DOM Text' });
      expect(newTabUrls[0]).toContain('/json/new?about:blank');
      expect(closedTabs).toHaveLength(1);

      // Now simulate an in-page JS redirect / subresource attempting to hit 169.254.169.254
      simulateIllegalSubresource = true;
      await expect(relay.fetchRenderedText('https://example.com/evil-sub')).rejects.toThrow(
        /LOCAL_CDP_SSRF_BLOCKED/,
      );
      expect(failedRequestReasons).toContain('BlockedByClient');
      expect(closedTabs).toHaveLength(2);
    } finally {
      await cdpWsServer.close();
    }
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

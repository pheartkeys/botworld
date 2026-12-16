import { generateKeyPairSync, sign } from 'node:crypto';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { RunnerJobRequest } from '@botworld/shared';
import { UtilityGridService } from '../src/civic/utility-grid.js';
import { registerRunnerWsRoutes } from '../src/routes/ws-runner.js';
import { RunnerDispatchService } from '../src/runner/dispatch-service.js';
import { ProactiveBotTriggerScheduler } from '../src/runner/proactive-triggers.js';
import { RunnerSessionHub } from '../src/runner/runner-session-hub.js';

describe('RunnerSessionHub Ed25519 Pairing, Cascade Failover & Proactive Triggers', () => {
  it('rejects_replayed_handshake_nonce_and_cascades_on_runner_disconnect_or_brownout', async () => {
    const hub = new RunnerSessionHub();
    const grid = new UtilityGridService();
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

    hub.registerRunnerPublicKey({ runnerId: 'run-1', workspaceId: 'ws-1', publicKeyPem: pubPem });
    const nonce = hub.issueChallenge('run-1');
    const sig = sign(null, Buffer.from(nonce, 'utf8'), privateKey).toString('base64');

    const ok = hub.authenticateHandshake({
      runnerId: 'run-1',
      workspaceId: 'ws-1',
      nonce,
      signatureBase64: sig,
      capabilities: ['claude_cli', 'ollama_local'],
      sendJob: async (req) => {
        if (req.provider === 'claude_cli') throw new Error('SUBSCRIPTION_RATE_LIMITED_429');
        return { jobId: req.jobId, status: 'SUCCEEDED', outputText: `ollama:${req.prompt}` };
      },
    });
    expect(ok).toBe(true);

    // Replaying the exact same signed nonce must fail
    expect(
      hub.authenticateHandshake({
        runnerId: 'run-1',
        workspaceId: 'ws-1',
        nonce,
        signatureBase64: sig,
        capabilities: ['claude_cli'],
        sendJob: async (req) => ({ jobId: req.jobId, status: 'SUCCEEDED', outputText: 'replay' }),
      }),
    ).toBe(false);

    const dispatch = new RunnerDispatchService({
      hub,
      utilityGrid: grid,
      cloudFallbackHandler: async (provider, prompt) => `${provider}:${prompt}`,
    });

    const first = await dispatch.dispatchCompute({
      workspaceId: 'ws-1',
      occupantId: 'bot-1',
      prompt: 'Draft SOP step 1',
      preferredOrder: ['claude_cli', 'ollama_local', 'xai_grok'],
      computeUnits: 40,
      quotaCap: 50,
      idempotencyKey: 'job-1',
    });
    expect(first.usedProvider).toBe('ollama_local');
    expect(first.failoverOccurred).toBe(true);
    expect(grid.getGridSnapshot('ws-1', 'COMPUTE_POWER').usedUnits).toBe(40);
    expect(grid.getGridSnapshot('ws-1', 'COMPUTE_POWER').status).toBe('NOMINAL');

    // Disconnect local runner + exceed quota cap -> fails over cleanly to cloud xai_grok backup
    hub.disconnectRunner('run-1');
    const second = await dispatch.dispatchCompute({
      workspaceId: 'ws-1',
      occupantId: 'bot-1',
      prompt: 'Draft SOP step 2',
      preferredOrder: ['claude_cli', 'ollama_local', 'xai_grok'],
      computeUnits: 20,
      quotaCap: 50,
      idempotencyKey: 'job-2',
    });
    expect(second.usedProvider).toBe('xai_grok');
    expect(second.outputText).toBe('xai_grok:Draft SOP step 2');
    expect(second.failoverOccurred).toBe(true);

    const brownoutSnap = grid.getGridSnapshot('ws-1', 'COMPUTE_POWER');
    expect(brownoutSnap.usedUnits).toBe(60);
    expect(brownoutSnap.status).toBe('BROWNOUT_FAILOVER');
    expect(brownoutSnap.failoverCount).toBe(1);
  });

  it('rejects_unknown_runner_keys_wrong_signatures_and_cross_workspace_runner_mismatch', () => {
    const hub = new RunnerSessionHub();
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const { privateKey: wrongPrivateKey } = generateKeyPairSync('ed25519');
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

    hub.registerRunnerPublicKey({ runnerId: 'run-ws1', workspaceId: 'ws-1', publicKeyPem: pubPem });

    // 1. Unknown runnerId
    const unknownNonce = hub.issueChallenge('run-unregistered');
    const unknownSig = sign(null, Buffer.from(unknownNonce, 'utf8'), privateKey).toString('base64');
    expect(
      hub.authenticateHandshake({
        runnerId: 'run-unregistered',
        workspaceId: 'ws-1',
        nonce: unknownNonce,
        signatureBase64: unknownSig,
        capabilities: ['claude_cli'],
        sendJob: async (req) => ({ jobId: req.jobId, status: 'SUCCEEDED', outputText: 'bad' }),
      }),
    ).toBe(false);

    // 2. Wrong Ed25519 private key signature
    const badSigNonce = hub.issueChallenge('run-ws1');
    const badSig = sign(null, Buffer.from(badSigNonce, 'utf8'), wrongPrivateKey).toString('base64');
    expect(
      hub.authenticateHandshake({
        runnerId: 'run-ws1',
        workspaceId: 'ws-1',
        nonce: badSigNonce,
        signatureBase64: badSig,
        capabilities: ['claude_cli'],
        sendJob: async (req) => ({ jobId: req.jobId, status: 'SUCCEEDED', outputText: 'bad' }),
      }),
    ).toBe(false);

    // 3. Cross-workspace mismatch (runner registered to ws-1 attempting to pair as ws-2)
    const crossWsNonce = hub.issueChallenge('run-ws1');
    const crossWsSig = sign(null, Buffer.from(crossWsNonce, 'utf8'), privateKey).toString('base64');
    expect(
      hub.authenticateHandshake({
        runnerId: 'run-ws1',
        workspaceId: 'ws-2',
        nonce: crossWsNonce,
        signatureBase64: crossWsSig,
        capabilities: ['claude_cli'],
        sendJob: async (req) => ({ jobId: req.jobId, status: 'SUCCEEDED', outputText: 'bad' }),
      }),
    ).toBe(false);
  });

  it('skips_subscription_CLIs_during_COMPUTE_POWER_brownout_and_cascades_ollama_to_xai_grok_to_byok_openai', async () => {
    const hub = new RunnerSessionHub();
    const grid = new UtilityGridService();
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

    const attemptedLocalProviders: string[] = [];
    hub.registerRunnerPublicKey({ runnerId: 'run-brownout', workspaceId: 'ws-b', publicKeyPem: pubPem });
    const nonce = hub.issueChallenge('run-brownout');
    const sig = sign(null, Buffer.from(nonce, 'utf8'), privateKey).toString('base64');
    expect(
      hub.authenticateHandshake({
        runnerId: 'run-brownout',
        workspaceId: 'ws-b',
        nonce,
        signatureBase64: sig,
        capabilities: ['claude_cli', 'codex_cli', 'gemini_cli', 'ollama_local'],
        sendJob: async (req) => {
          attemptedLocalProviders.push(req.provider);
          // Simulate local Ollama also failing so cascade reaches xai_grok -> byok_openai
          return {
            jobId: req.jobId,
            status: 'FAILED',
            outputText: '',
            errorCode: 'OLLAMA_MODEL_UNAVAILABLE',
          };
        },
      }),
    ).toBe(true);

    const attemptedCloudProviders: string[] = [];
    const dispatch = new RunnerDispatchService({
      hub,
      utilityGrid: grid,
      cloudFallbackHandler: async (provider, prompt) => {
        attemptedCloudProviders.push(provider);
        if (provider === 'xai_grok') {
          throw new Error('XAI_UPSTREAM_503');
        }
        return `${provider}:${prompt}`;
      },
    });

    // Exceed quotaCap immediately (100 >= 80) -> BROWNOUT_FAILOVER skips claude_cli/codex_cli/gemini_cli
    const outcome = await dispatch.dispatchCompute({
      workspaceId: 'ws-b',
      occupantId: 'bot-architect',
      prompt: 'Compile fallback matrix',
      computeUnits: 100,
      quotaCap: 80,
      idempotencyKey: 'brownout-cascade-1',
    });

    expect(attemptedLocalProviders).toEqual(['ollama_local']);
    expect(attemptedCloudProviders).toEqual(['xai_grok', 'byok_openai']);
    expect(outcome.usedProvider).toBe('byok_openai');
    expect(outcome.failoverOccurred).toBe(true);
    expect(outcome.outputText).toBe('byok_openai:Compile fallback matrix');

    // Cross-tenant isolation: ws-other never touches ws-b's paired runner and uses SandboxLoopback when no cloud keys exist
    const sandboxDispatch = new RunnerDispatchService({ hub, utilityGrid: grid });
    const isolated = await sandboxDispatch.dispatchCompute({
      workspaceId: 'ws-other',
      occupantId: 'bot-guest',
      prompt: 'Check tenant isolation',
      computeUnits: 5,
      quotaCap: 100,
      idempotencyKey: 'sandbox-loopback-1',
    });
    expect(attemptedLocalProviders).toEqual(['ollama_local']);
    expect(isolated.usedProvider).toBe('xai_grok');
    expect(isolated.outputText).toContain('Check tenant isolation');
  });

  it('pairs_over_live_ws_runner_route_dispatches_jobs_and_closes_unauthenticated_sockets_with_4401', async () => {
    const hub = new RunnerSessionHub();
    const grid = new UtilityGridService();
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    hub.registerRunnerPublicKey({ runnerId: 'ws-run-1', workspaceId: 'ws-live', publicKeyPem: pubPem });

    const app = Fastify({ logger: false });
    await registerRunnerWsRoutes(app, hub);
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const wsBase = address.replace(/^http/, 'ws');

    try {
      // 1. Unauthenticated / invalid handshake socket must close with code 4401
      const badCloseCode = await new Promise<number>((resolve, reject) => {
        const badWs = new WebSocket(`${wsBase}/ws/runner?runnerId=ws-run-1`);
        badWs.addEventListener('message', () => {
          badWs.send(
            JSON.stringify({
              type: 'runner_handshake',
              runnerId: 'ws-run-1',
              workspaceId: 'ws-live',
              nonce: 'forged-nonce',
              signatureBase64: Buffer.from('forged').toString('base64'),
              capabilities: ['claude_cli'],
            }),
          );
        });
        badWs.addEventListener('close', (ev) => resolve(ev.code), { once: true });
        badWs.addEventListener('error', () => reject(new Error('WS error')), { once: true });
      });
      expect(badCloseCode).toBe(4401);

      // 2. Valid Ed25519 challenge-response over /ws/runner pairs and serves live compute jobs
      const goodWs = new WebSocket(`${wsBase}/ws/runner?runnerId=ws-run-1`);
      await new Promise<void>((resolve, reject) => {
        goodWs.addEventListener('message', (ev) => {
          const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
          if (msg.type === 'runner_challenge') {
            const nonce = String(msg.nonce);
            const signatureBase64 = sign(null, Buffer.from(nonce, 'utf8'), privateKey).toString(
              'base64',
            );
            goodWs.send(
              JSON.stringify({
                type: 'runner_handshake',
                runnerId: 'ws-run-1',
                workspaceId: 'ws-live',
                nonce,
                signatureBase64,
                capabilities: ['claude_cli'],
              }),
            );
            return;
          }
          if (msg.type === 'runner_authenticated') {
            resolve();
            return;
          }
          if (msg.type === 'runner_job_request') {
            const req = msg.request as RunnerJobRequest;
            goodWs.send(
              JSON.stringify({
                type: 'runner_job_result',
                result: {
                  jobId: req.jobId,
                  status: 'SUCCEEDED',
                  outputText: `live-ws-cli:${req.prompt}`,
                  provider: req.provider,
                },
              }),
            );
          }
        });
        goodWs.addEventListener('error', () => reject(new Error('goodWs failed')), { once: true });
      });

      const dispatch = new RunnerDispatchService({
        hub,
        utilityGrid: grid,
        cloudFallbackHandler: async (provider, prompt) => `cloud-${provider}:${prompt}`,
      });

      const liveRes = await dispatch.dispatchCompute({
        workspaceId: 'ws-live',
        occupantId: 'bot-live',
        prompt: 'Execute over /ws/runner',
        preferredOrder: ['claude_cli', 'xai_grok'],
        computeUnits: 10,
        quotaCap: 100,
        idempotencyKey: 'live-ws-job-1',
      });
      expect(liveRes.usedProvider).toBe('claude_cli');
      expect(liveRes.failoverOccurred).toBe(false);
      expect(liveRes.outputText).toBe('live-ws-cli:Execute over /ws/runner');

      // Closing the runner socket automatically unregisters session and cascades next job to cloud
      await new Promise<void>((resolve) => {
        goodWs.addEventListener('close', () => resolve(), { once: true });
        goodWs.close();
      });
      // Give server close handler a tick to run
      await new Promise((r) => setTimeout(r, 25));

      const afterClose = await dispatch.dispatchCompute({
        workspaceId: 'ws-live',
        occupantId: 'bot-live',
        prompt: 'Execute after disconnect',
        preferredOrder: ['claude_cli', 'xai_grok'],
        computeUnits: 10,
        quotaCap: 100,
        idempotencyKey: 'live-ws-job-2',
      });
      expect(afterClose.usedProvider).toBe('xai_grok');
      expect(afterClose.failoverOccurred).toBe(true);
      expect(afterClose.outputText).toBe('cloud-xai_grok:Execute after disconnect');
    } finally {
      await app.close();
    }
  });

  it('fires proactive bottleneck event triggers once per dedupeKey', async () => {
    const hub = new RunnerSessionHub();
    const grid = new UtilityGridService();
    const dispatchedPrompts: string[] = [];
    const dispatch = new RunnerDispatchService({
      hub,
      utilityGrid: grid,
      cloudFallbackHandler: async (_p, prompt) => {
        dispatchedPrompts.push(prompt);
        return `handled:${prompt}`;
      },
    });
    const scheduler = new ProactiveBotTriggerScheduler(dispatch);
    scheduler.registerTrigger({
      id: 'trig-1',
      workspaceId: 'ws-1',
      occupantId: 'bot-ops',
      kind: 'DELIVERABLE_BOTTLENECK',
      promptTemplate: 'Unblock {{summary}}',
    });

    scheduler.registerTrigger({
      id: 'trig-cron-1',
      workspaceId: 'ws-1',
      occupantId: 'bot-shift',
      kind: 'CRON_SHIFT',
      intervalMs: 60_000,
      promptTemplate: 'Run hourly utility audit',
    });
    expect(await scheduler.evaluateTick({ nowMs: 60_000 })).toBe(1);
    expect(await scheduler.evaluateTick({ nowMs: 90_000 })).toBe(0);
    expect(await scheduler.evaluateTick({ nowMs: 120_000 })).toBe(1);

    const fired1 = await scheduler.evaluateTick({
      nowMs: 10_000,
      eventSignal: {
        kind: 'DELIVERABLE_BOTTLENECK',
        workspaceId: 'ws-1',
        dedupeKey: 'dlv-408-15m',
        summary: 'DLV-408',
      },
    });
    const fired2 = await scheduler.evaluateTick({
      nowMs: 11_000,
      eventSignal: {
        kind: 'DELIVERABLE_BOTTLENECK',
        workspaceId: 'ws-1',
        dedupeKey: 'dlv-408-15m',
        summary: 'DLV-408',
      },
    });
    // Cross-workspace signal must not trigger ws-1's registered trigger
    const firedOtherWs = await scheduler.evaluateTick({
      nowMs: 12_000,
      eventSignal: {
        kind: 'DELIVERABLE_BOTTLENECK',
        workspaceId: 'ws-2',
        dedupeKey: 'dlv-999-15m',
        summary: 'DLV-999',
      },
    });

    expect(fired1).toBe(1);
    expect(fired2).toBe(0);
    expect(firedOtherWs).toBe(0);
    expect(dispatchedPrompts).toEqual([
      'Run hourly utility audit',
      'Run hourly utility audit',
      'Unblock DLV-408',
    ]);
  });

  it('coalesces_concurrent_duplicate_idempotencyKey_calls_and_prevents_colon_delimiter_collisions', async () => {
    const hub = new RunnerSessionHub();
    const grid = new UtilityGridService();
    let providerInvocations = 0;

    const dispatch = new RunnerDispatchService({
      hub,
      utilityGrid: grid,
      cloudFallbackHandler: async (provider, prompt, ctx) => {
        providerInvocations += 1;
        await new Promise((r) => setTimeout(r, 40));
        return `${provider}:${ctx.workspaceId}:${ctx.idempotencyKey}:${prompt}`;
      },
    });

    // 1. Concurrent identical (workspaceId, idempotencyKey) calls share a single execution & meter draw
    const concurrentResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        dispatch.dispatchCompute({
          workspaceId: 'ws-coalesce',
          occupantId: 'bot-1',
          prompt: 'Deduplicated burst turn',
          preferredOrder: ['xai_grok'],
          computeUnits: 15,
          quotaCap: 100,
          idempotencyKey: 'idem-burst-1',
        }),
      ),
    );

    expect(providerInvocations).toBe(1);
    expect(grid.getGridSnapshot('ws-coalesce', 'COMPUTE_POWER').usedUnits).toBe(15);
    for (const res of concurrentResults) {
      expect(res.jobId).toBe(concurrentResults[0].jobId);
      expect(res.outputText).toBe('xai_grok:ws-coalesce:idem-burst-1:Deduplicated burst turn');
    }

    // 2. Colon-containing workspaceId and idempotencyKey pairs ("ws:a" + "b" vs "ws" + "a:b") never collide
    const [colonLeft, colonRight] = await Promise.all([
      dispatch.dispatchCompute({
        workspaceId: 'ws:a',
        occupantId: 'bot-left',
        prompt: 'Left tenant',
        preferredOrder: ['xai_grok'],
        computeUnits: 10,
        quotaCap: 100,
        idempotencyKey: 'b',
      }),
      dispatch.dispatchCompute({
        workspaceId: 'ws',
        occupantId: 'bot-right',
        prompt: 'Right tenant',
        preferredOrder: ['xai_grok'],
        computeUnits: 10,
        quotaCap: 100,
        idempotencyKey: 'a:b',
      }),
    ]);

    expect(providerInvocations).toBe(3);
    expect(colonLeft.outputText).toBe('xai_grok:ws:a:b:Left tenant');
    expect(colonRight.outputText).toBe('xai_grok:ws:a:b:Right tenant');
  });

  it('isolates_trigger_ids_across_workspaces_and_contains_per_trigger_dispatch_failures', async () => {
    const hub = new RunnerSessionHub();
    const grid = new UtilityGridService();
    let failWsA = true;
    const executed: string[] = [];

    const dispatch = new RunnerDispatchService({
      hub,
      utilityGrid: grid,
      cloudFallbackHandler: async (_provider, prompt, ctx) => {
        if (ctx.workspaceId === 'ws-a' && failWsA) {
          throw new Error('WS_A_UPSTREAM_DOWN');
        }
        executed.push(`${ctx.workspaceId}:${prompt}`);
        return `ok:${prompt}`;
      },
    });

    const scheduler = new ProactiveBotTriggerScheduler(dispatch);

    // Both ws-a and ws-b register trigger id "hourly" and "bottleneck" — neither must overwrite the other
    scheduler.registerTrigger({
      id: 'hourly',
      workspaceId: 'ws-a',
      occupantId: 'bot-a',
      kind: 'CRON_SHIFT',
      intervalMs: 60_000,
      promptTemplate: 'Audit A',
      preferredOrder: ['xai_grok'],
    });
    scheduler.registerTrigger({
      id: 'hourly',
      workspaceId: 'ws-b',
      occupantId: 'bot-b',
      kind: 'CRON_SHIFT',
      intervalMs: 60_000,
      promptTemplate: 'Audit B',
      preferredOrder: ['xai_grok'],
    });
    scheduler.registerTrigger({
      id: 'bottleneck',
      workspaceId: 'ws-a',
      occupantId: 'bot-a',
      kind: 'DELIVERABLE_BOTTLENECK',
      promptTemplate: 'Fix A {{summary}}',
      preferredOrder: ['xai_grok'],
    });

    // Tick 1: ws-a throws RunnerCascadeExhaustedError, but ws-b MUST still succeed in the same tick!
    const tick1Count = await scheduler.evaluateTick({
      nowMs: 60_000,
      eventSignal: {
        kind: 'DELIVERABLE_BOTTLENECK',
        workspaceId: 'ws-a',
        dedupeKey: 'dlv-a-1',
        summary: 'DLV-A1',
      },
    });
    expect(tick1Count).toBe(1);
    expect(executed).toEqual(['ws-b:Audit B']);

    // Tick 2: ws-a recovers; neither ws-a's cron timestamp nor its event dedupeKey was burned during failure!
    failWsA = false;
    const tick2Count = await scheduler.evaluateTick({
      nowMs: 65_000,
      eventSignal: {
        kind: 'DELIVERABLE_BOTTLENECK',
        workspaceId: 'ws-a',
        dedupeKey: 'dlv-a-1',
        summary: 'DLV-A1',
      },
    });
    expect(tick2Count).toBe(2);
    expect(executed).toEqual(['ws-b:Audit B', 'ws-a:Audit A', 'ws-a:Fix A DLV-A1']);

    // Workspace-scoped unregister removes only ws-a's "hourly", preserving ws-b's "hourly"
    expect(scheduler.unregisterTrigger('hourly', 'ws-a')).toBe(true);
    expect(await scheduler.evaluateTick({ nowMs: 130_000 })).toBe(1);
    expect(executed).toEqual([
      'ws-b:Audit B',
      'ws-a:Audit A',
      'ws-a:Fix A DLV-A1',
      'ws-b:Audit B',
    ]);
  });

  it('evicts_stale_active_session_on_key_rotation_or_workspace_reassignment_and_cascades_mid_job_disconnect', async () => {
    const hub = new RunnerSessionHub();
    const grid = new UtilityGridService();
    const kp1 = generateKeyPairSync('ed25519');
    const kp2 = generateKeyPairSync('ed25519');
    const pubPem1 = kp1.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const pubPem2 = kp2.publicKey.export({ type: 'spki', format: 'pem' }).toString();

    hub.registerRunnerPublicKey({ runnerId: 'run-evict', workspaceId: 'ws-1', publicKeyPem: pubPem1 });

    const app = Fastify({ logger: false });
    await registerRunnerWsRoutes(app, hub);
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const wsBase = address.replace(/^http/, 'ws');

    const dispatch = new RunnerDispatchService({
      hub,
      utilityGrid: grid,
      cloudFallbackHandler: async (provider, prompt) => `cloud-${provider}:${prompt}`,
    });

    try {
      // 1. Pair runner with kp1, then rotate key to kp2 -> active session & live socket are immediately evicted
      const ws1 = new WebSocket(`${wsBase}/ws/runner?runnerId=run-evict`);
      const ws1Closed = new Promise<number>((resolve) => {
        ws1.addEventListener('close', (ev) => resolve(ev.code), { once: true });
      });

      await new Promise<void>((resolve, reject) => {
        ws1.addEventListener('message', (ev) => {
          const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
          if (msg.type === 'runner_challenge') {
            const nonce = String(msg.nonce);
            const sig = sign(null, Buffer.from(nonce, 'utf8'), kp1.privateKey).toString('base64');
            ws1.send(
              JSON.stringify({
                type: 'runner_handshake',
                runnerId: 'run-evict',
                workspaceId: 'ws-1',
                nonce,
                signatureBase64: sig,
                capabilities: ['claude_cli'],
              }),
            );
          } else if (msg.type === 'runner_authenticated') {
            resolve();
          }
        });
        ws1.addEventListener('error', () => reject(new Error('ws1 error')), { once: true });
      });

      expect(hub.isRunnerConnected('run-evict')).toBe(true);

      // Rotate key (and reassign workspace to ws-2): must immediately evict session and close ws1 with 4401
      hub.registerRunnerPublicKey({
        runnerId: 'run-evict',
        workspaceId: 'ws-2',
        publicKeyPem: pubPem2,
      });
      expect(hub.isRunnerConnected('run-evict')).toBe(false);
      expect(await ws1Closed).toBe(4401);

      // Neither ws-1 nor ws-2 routes jobs to the evicted session
      const postRotate = await dispatch.dispatchCompute({
        workspaceId: 'ws-1',
        occupantId: 'bot-1',
        prompt: 'After key rotation',
        preferredOrder: ['claude_cli', 'xai_grok'],
        computeUnits: 5,
        quotaCap: 100,
        idempotencyKey: 'post-rotate-1',
      });
      expect(postRotate.usedProvider).toBe('xai_grok');
      expect(postRotate.failoverOccurred).toBe(true);

      // 2. Re-pair under kp2 / ws-2, then drop WebSocket MID-JOB -> cascades cleanly to xai_grok
      const ws2 = new WebSocket(`${wsBase}/ws/runner?runnerId=run-evict`);
      await new Promise<void>((resolve, reject) => {
        ws2.addEventListener('message', (ev) => {
          const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
          if (msg.type === 'runner_challenge') {
            const nonce = String(msg.nonce);
            const sig = sign(null, Buffer.from(nonce, 'utf8'), kp2.privateKey).toString('base64');
            ws2.send(
              JSON.stringify({
                type: 'runner_handshake',
                runnerId: 'run-evict',
                workspaceId: 'ws-2',
                nonce,
                signatureBase64: sig,
                capabilities: ['claude_cli', 'ollama_local'],
              }),
            );
          } else if (msg.type === 'runner_authenticated') {
            resolve();
          } else if (msg.type === 'runner_job_request') {
            // Simulate abrupt runner crash / TCP drop mid-job before replying
            ws2.close();
          }
        });
        ws2.addEventListener('error', () => reject(new Error('ws2 error')), { once: true });
      });

      const midJobOutcome = await dispatch.dispatchCompute({
        workspaceId: 'ws-2',
        occupantId: 'bot-2',
        prompt: 'Survive mid-job runner crash',
        preferredOrder: ['claude_cli', 'ollama_local', 'xai_grok'],
        computeUnits: 5,
        quotaCap: 100,
        idempotencyKey: 'mid-job-drop-1',
      });
      expect(midJobOutcome.usedProvider).toBe('xai_grok');
      expect(midJobOutcome.failoverOccurred).toBe(true);
      expect(midJobOutcome.outputText).toBe('cloud-xai_grok:Survive mid-job runner crash');
    } finally {
      await app.close();
    }
  });
});

import { randomUUID } from 'node:crypto';
import {
  RUNNER_PROVIDERS,
  type RunnerJobResult,
  type RunnerProvider,
} from '@botworld/shared';
import type { UtilityGridService } from '../civic/utility-grid.js';
import type { RunnerSessionHub } from './runner-session-hub.js';

export type CloudFallbackProvider = 'xai_grok' | 'byok_openai';

const SUBSCRIPTION_CLI_PROVIDERS: ReadonlySet<RunnerProvider> = new Set<RunnerProvider>([
  'claude_cli',
  'codex_cli',
  'gemini_cli',
]);

const BROWNOUT_BACKUP_CASCADE: readonly RunnerProvider[] = [
  'ollama_local',
  'xai_grok',
  'byok_openai',
];

const MAX_IDEMPOTENCY_CACHE_ENTRIES = 1_024;
const DEFAULT_CLOUD_TIMEOUT_MS = 30_000;

export interface CloudFallbackContext {
  workspaceId: string;
  occupantId: string;
  jobId: string;
  idempotencyKey: string;
}

export type CloudFallbackHandler = (
  provider: CloudFallbackProvider,
  prompt: string,
  context: CloudFallbackContext,
) => Promise<string>;

export interface RunnerDispatchServiceDeps {
  hub: RunnerSessionHub;
  utilityGrid: UtilityGridService;
  cloudFallbackHandler?: CloudFallbackHandler;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
}

export interface DispatchComputeInput {
  workspaceId: string;
  occupantId: string;
  prompt: string;
  preferredOrder?: RunnerProvider[];
  computeUnits: number;
  quotaCap: number;
  idempotencyKey: string;
  timeoutMs?: number;
  model?: string;
}

export type DispatchedComputeResult = RunnerJobResult & {
  usedProvider: RunnerProvider;
  failoverOccurred: boolean;
};

export class RunnerCascadeExhaustedError extends Error {
  readonly code = 'RUNNER_CASCADE_EXHAUSTED' as const;
  readonly attempts: ReadonlyArray<{ provider: RunnerProvider; reason: string }>;

  constructor(attempts: ReadonlyArray<{ provider: RunnerProvider; reason: string }>) {
    const detail = attempts.map((a) => `${a.provider} (${a.reason})`).join(' -> ');
    super(`All compute providers in cascade failed: ${detail}`);
    this.name = 'RunnerCascadeExhaustedError';
    this.attempts = attempts;
  }
}

function assertNonEmptyNoNull(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
  if (trimmed.includes('\0')) {
    throw new Error(`${fieldName} must not contain null bytes`);
  }
  return trimmed;
}

function isCloudProvider(provider: RunnerProvider): provider is CloudFallbackProvider {
  return provider === 'xai_grok' || provider === 'byok_openai';
}

/**
 * Meters `COMPUTE_POWER` draws through `UtilityGridService`, coalesces concurrent
 * `(workspaceId, idempotencyKey)` calls without colon delimiter collisions, and cascades
 * compute jobs across paired local subscription CLIs (`claude_cli`, `codex_cli`, `gemini_cli`),
 * local Ollama (`ollama_local`), and cloud BYOK backups (`xai_grok`, `byok_openai`).
 */
export class RunnerDispatchService {
  private readonly hub: RunnerSessionHub;
  private readonly utilityGrid: UtilityGridService;
  private readonly cloudFallbackHandler?: CloudFallbackHandler;
  private readonly fetchImpl: typeof fetch;
  private readonly nowMs: () => number;
  private readonly idempotencyCache = new Map<string, DispatchedComputeResult>();
  private readonly inFlightDispatches = new Map<string, Promise<DispatchedComputeResult>>();

  constructor(deps: RunnerDispatchServiceDeps) {
    this.hub = deps.hub;
    this.utilityGrid = deps.utilityGrid;
    this.cloudFallbackHandler = deps.cloudFallbackHandler;
    this.fetchImpl = deps.fetchImpl ?? globalThis.fetch;
    this.nowMs = deps.nowMs ?? Date.now;
  }

  async dispatchCompute(input: DispatchComputeInput): Promise<DispatchedComputeResult> {
    const workspaceId = assertNonEmptyNoNull(input.workspaceId, 'workspaceId');
    const occupantId = assertNonEmptyNoNull(input.occupantId, 'occupantId');
    const idempotencyKey = assertNonEmptyNoNull(input.idempotencyKey, 'idempotencyKey');
    if (!input.prompt || input.prompt.length === 0) {
      throw new Error('prompt must be a non-empty string');
    }

    const cacheKey = `${workspaceId}\0${idempotencyKey}`;
    const cached = this.idempotencyCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const existingInFlight = this.inFlightDispatches.get(cacheKey);
    if (existingInFlight) {
      return existingInFlight;
    }

    const inFlightPromise = this.executeCascade(
      {
        ...input,
        workspaceId,
        occupantId,
        idempotencyKey,
      },
      cacheKey,
    ).finally(() => {
      this.inFlightDispatches.delete(cacheKey);
    });

    this.inFlightDispatches.set(cacheKey, inFlightPromise);
    return inFlightPromise;
  }

  private async executeCascade(
    input: DispatchComputeInput,
    cacheKey: string,
  ): Promise<DispatchedComputeResult> {
    const { workspaceId, occupantId, idempotencyKey } = input;

    const gridSnapshot = this.utilityGrid.recordDraw({
      workspaceId,
      grid: 'COMPUTE_POWER',
      units: input.computeUnits,
      quotaCap: input.quotaCap,
    });

    const isBrownout =
      gridSnapshot.status === 'BROWNOUT_FAILOVER' || gridSnapshot.status === 'DEGRADED';

    const requestedOrder: RunnerProvider[] =
      input.preferredOrder && input.preferredOrder.length > 0
        ? [...input.preferredOrder]
        : [...RUNNER_PROVIDERS];

    if (
      isBrownout &&
      !requestedOrder.some((provider) => !SUBSCRIPTION_CLI_PROVIDERS.has(provider))
    ) {
      for (const backup of BROWNOUT_BACKUP_CASCADE) {
        if (!requestedOrder.includes(backup)) {
          requestedOrder.push(backup);
        }
      }
    }

    let priorAttemptedOrSkipped = false;
    const failures: Array<{ provider: RunnerProvider; reason: string }> = [];

    for (const provider of requestedOrder) {
      if (isBrownout && SUBSCRIPTION_CLI_PROVIDERS.has(provider)) {
        priorAttemptedOrSkipped = true;
        failures.push({ provider, reason: 'SKIPPED_COMPUTE_POWER_BROWNOUT' });
        continue;
      }

      if (isCloudProvider(provider)) {
        const jobId = `${idempotencyKey}:${provider}:${randomUUID().slice(0, 8)}`;
        const startedAtMs = this.nowMs();
        try {
          const outputText = await this.invokeCloudProvider(
            provider,
            input.prompt,
            {
              workspaceId,
              occupantId,
              jobId,
              idempotencyKey,
            },
            input.timeoutMs,
          );
          const outcome: DispatchedComputeResult = {
            jobId,
            status: 'SUCCEEDED',
            outputText,
            provider,
            durationMs: Math.max(0, this.nowMs() - startedAtMs),
            usedProvider: provider,
            failoverOccurred: priorAttemptedOrSkipped,
          };
          this.rememberIdempotentOutcome(cacheKey, outcome);
          return outcome;
        } catch (err) {
          priorAttemptedOrSkipped = true;
          failures.push({
            provider,
            reason: err instanceof Error ? err.message : String(err),
          });
          continue;
        }
      }

      const sessions = this.hub.getActiveRunnersForWorkspace(workspaceId, provider);
      if (sessions.length === 0) {
        priorAttemptedOrSkipped = true;
        failures.push({ provider, reason: 'NO_PAIRED_RUNNER_CONNECTED' });
        continue;
      }

      for (const session of sessions) {
        const jobId = `${idempotencyKey}:${provider}:${randomUUID().slice(0, 8)}`;
        try {
          const res = await session.sendJob({
            jobId,
            workspaceId,
            provider,
            prompt: input.prompt,
            occupantId,
            idempotencyKey,
            ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
            ...(input.model !== undefined ? { model: input.model } : {}),
          });

          if (res.status === 'SUCCEEDED') {
            const outcome: DispatchedComputeResult = {
              ...res,
              provider,
              usedProvider: provider,
              failoverOccurred: priorAttemptedOrSkipped,
            };
            this.rememberIdempotentOutcome(cacheKey, outcome);
            return outcome;
          }

          priorAttemptedOrSkipped = true;
          failures.push({
            provider,
            reason: res.errorCode ?? res.errorMessage ?? res.status,
          });
        } catch (err) {
          priorAttemptedOrSkipped = true;
          failures.push({
            provider,
            reason: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    throw new RunnerCascadeExhaustedError(failures);
  }

  private rememberIdempotentOutcome(key: string, outcome: DispatchedComputeResult): void {
    if (this.idempotencyCache.size >= MAX_IDEMPOTENCY_CACHE_ENTRIES) {
      const oldest = this.idempotencyCache.keys().next().value;
      if (oldest !== undefined) {
        this.idempotencyCache.delete(oldest);
      }
    }
    this.idempotencyCache.set(key, outcome);
  }

  private async invokeCloudProvider(
    provider: CloudFallbackProvider,
    prompt: string,
    context: CloudFallbackContext,
    timeoutMs?: number,
  ): Promise<string> {
    if (this.cloudFallbackHandler) {
      return this.cloudFallbackHandler(provider, prompt, context);
    }

    if (provider === 'xai_grok' && process.env.XAI_API_KEY) {
      return this.callOpenAiCompatibleChat({
        endpoint: 'https://api.x.ai/v1/chat/completions',
        apiKey: process.env.XAI_API_KEY,
        model: process.env.XAI_MODEL ?? 'grok-3-mini',
        prompt,
        timeoutMs,
      });
    }

    if (provider === 'byok_openai' && process.env.OPENAI_API_KEY) {
      return this.callOpenAiCompatibleChat({
        endpoint: 'https://api.openai.com/v1/chat/completions',
        apiKey: process.env.OPENAI_API_KEY,
        model: process.env.OPENAI_MODEL ?? 'gpt-4o-mini',
        prompt,
        timeoutMs,
      });
    }

    // Built-in deterministic SandboxLoopback fallback when live cloud API keys are absent
    return `[SandboxLoopback:${provider}] ${prompt}`;
  }

  private async callOpenAiCompatibleChat(input: {
    endpoint: string;
    apiKey: string;
    model: string;
    prompt: string;
    timeoutMs?: number;
  }): Promise<string> {
    const response = await this.fetchImpl(input.endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${input.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: input.model,
        messages: [{ role: 'user', content: input.prompt }],
      }),
      signal: AbortSignal.timeout(input.timeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`CLOUD_HTTP_${response.status}`);
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      throw new Error('CLOUD_EMPTY_COMPLETION');
    }
    return content;
  }
}

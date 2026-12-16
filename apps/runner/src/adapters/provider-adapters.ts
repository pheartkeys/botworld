import { spawn } from 'node:child_process';
import {
  RunnerJobRequestSchema,
  type RunnerJobRequest,
  type RunnerJobResult,
  type RunnerProvider,
} from '@botworld/shared';

export type SubscriptionCliProvider = 'claude_cli' | 'codex_cli' | 'gemini_cli';

export interface CliBinarySpec {
  readonly command: string;
  readonly args: readonly string[];
}

export const DEFAULT_CLI_BINARIES: Record<SubscriptionCliProvider, CliBinarySpec> = {
  claude_cli: { command: 'claude', args: ['--print'] },
  codex_cli: { command: 'codex', args: ['exec', '-'] },
  gemini_cli: { command: 'gemini', args: ['--prompt', ''] },
};

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_KILL_GRACE_MS = 500;
const DEFAULT_MAX_OUTPUT_BYTES = 512 * 1024;
const DEFAULT_OLLAMA_HOST = 'http://127.0.0.1:11434';
const DEFAULT_OLLAMA_MODEL = 'llama3.2';

export interface LocalRunnerAdapterRegistryOptions {
  binaryOverrides?: Partial<Record<SubscriptionCliProvider, CliBinarySpec>>;
  ollamaHost?: string;
  defaultOllamaModel?: string;
  defaultTimeoutMs?: number;
  killGraceMs?: number;
  maxOutputBytes?: number;
  capabilities?: readonly RunnerProvider[];
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
}

function isSubscriptionCliProvider(
  provider: RunnerProvider,
): provider is SubscriptionCliProvider {
  return (
    provider === 'claude_cli' ||
    provider === 'codex_cli' ||
    provider === 'gemini_cli'
  );
}

/**
 * Executes local subscription CLIs (`claude`, `codex`, `gemini`) strictly via
 * `spawn(cmd, fixedArgs, { shell: false, stdio: ['pipe', 'pipe', 'pipe'] })` passing
 * untrusted prompts over `stdin`, and executes `ollama_local` over HTTP.
 */
export class LocalRunnerAdapterRegistry {
  private readonly binaries: Record<SubscriptionCliProvider, CliBinarySpec>;
  private readonly ollamaHost: string;
  private readonly defaultOllamaModel: string;
  private readonly defaultTimeoutMs: number;
  private readonly killGraceMs: number;
  private readonly maxOutputBytes: number;
  private readonly capabilities: readonly RunnerProvider[];
  private readonly fetchImpl: typeof fetch;
  private readonly nowMs: () => number;

  constructor(options: LocalRunnerAdapterRegistryOptions = {}) {
    this.binaries = {
      ...DEFAULT_CLI_BINARIES,
      ...(options.binaryOverrides ?? {}),
    };
    this.ollamaHost = (
      options.ollamaHost ??
      process.env.OLLAMA_HOST ??
      DEFAULT_OLLAMA_HOST
    ).replace(/\/+$/, '');
    this.defaultOllamaModel =
      options.defaultOllamaModel ??
      process.env.OLLAMA_MODEL ??
      DEFAULT_OLLAMA_MODEL;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    this.maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    this.capabilities = options.capabilities ?? [
      'claude_cli',
      'codex_cli',
      'gemini_cli',
      'ollama_local',
    ];
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.nowMs = options.nowMs ?? Date.now;
  }

  listCapabilities(): RunnerProvider[] {
    return [...this.capabilities];
  }

  async executeJob(rawReq: RunnerJobRequest): Promise<RunnerJobResult> {
    const req = RunnerJobRequestSchema.parse(rawReq);
    if (isSubscriptionCliProvider(req.provider)) {
      return this.executeCliJob(req, this.binaries[req.provider]);
    }
    if (req.provider === 'ollama_local') {
      return this.executeOllamaJob(req);
    }
    return {
      jobId: req.jobId,
      status: 'FAILED',
      outputText: '',
      provider: req.provider,
      durationMs: 0,
      errorCode: 'UNSUPPORTED_LOCAL_PROVIDER',
      errorMessage: `Provider "${req.provider}" is not supported by LocalRunnerAdapterRegistry`,
    };
  }

  private executeCliJob(
    req: RunnerJobRequest,
    spec: CliBinarySpec,
  ): Promise<RunnerJobResult> {
    const startedAtMs = this.nowMs();
    const timeoutMs = req.timeoutMs ?? this.defaultTimeoutMs;

    return new Promise<RunnerJobResult>((resolve) => {
      let settled = false;
      let timedOut = false;
      let outputOverflow = false;
      let stdoutBytes = 0;
      let stderrBytes = 0;
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let killEscalationTimer: ReturnType<typeof setTimeout> | null = null;

      const child = spawn(spec.command, [...spec.args], {
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });

      const terminateWithEscalation = (): void => {
        try {
          child.kill('SIGTERM');
        } catch {
          // Ignore if already exited
        }
        if (killEscalationTimer === null) {
          killEscalationTimer = setTimeout(() => {
            try {
              child.kill('SIGKILL');
            } catch {
              // Ignore if already exited
            }
          }, this.killGraceMs);
          killEscalationTimer.unref?.();
        }
      };

      const timeoutTimer = setTimeout(() => {
        timedOut = true;
        terminateWithEscalation();
      }, timeoutMs);
      timeoutTimer.unref?.();

      const finish = (result: RunnerJobResult): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timeoutTimer);
        if (killEscalationTimer !== null) {
          clearTimeout(killEscalationTimer);
          killEscalationTimer = null;
        }
        resolve(result);
      };

      child.stdin.on('error', () => {
        // Swallow EPIPE if child closes stdin early; close/error handler reports exit state
      });

      child.stdout.on('data', (chunk: Buffer | string) => {
        if (outputOverflow) {
          return;
        }
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
        stdoutBytes += buf.byteLength;
        if (stdoutBytes > this.maxOutputBytes) {
          outputOverflow = true;
          stdoutChunks.length = 0;
          terminateWithEscalation();
          return;
        }
        stdoutChunks.push(buf);
      });

      child.stderr.on('data', (chunk: Buffer | string) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
        if (stderrBytes < this.maxOutputBytes) {
          const remaining = this.maxOutputBytes - stderrBytes;
          stderrChunks.push(buf.byteLength <= remaining ? buf : buf.subarray(0, remaining));
          stderrBytes += buf.byteLength;
        }
      });

      child.on('error', (err) => {
        finish({
          jobId: req.jobId,
          status: 'FAILED',
          outputText: '',
          provider: req.provider,
          durationMs: Math.max(0, this.nowMs() - startedAtMs),
          errorCode: 'CLI_SPAWN_ERROR',
          errorMessage: err.message,
        });
      });

      child.on('close', (code, signal) => {
        const durationMs = Math.max(0, this.nowMs() - startedAtMs);
        if (timedOut) {
          finish({
            jobId: req.jobId,
            status: 'TIMEOUT',
            outputText: '',
            provider: req.provider,
            durationMs,
            errorCode: 'RUNNER_JOB_TIMEOUT',
            errorMessage: `CLI provider "${req.provider}" timed out after ${timeoutMs}ms`,
          });
          return;
        }

        if (outputOverflow) {
          finish({
            jobId: req.jobId,
            status: 'FAILED',
            outputText: '',
            provider: req.provider,
            durationMs,
            errorCode: 'RUNNER_OUTPUT_LIMIT_EXCEEDED',
            errorMessage: `CLI provider "${req.provider}" exceeded maxOutputBytes (${this.maxOutputBytes})`,
          });
          return;
        }

        if (code !== 0) {
          const stderrText = Buffer.concat(stderrChunks).toString('utf8').trim();
          finish({
            jobId: req.jobId,
            status: 'FAILED',
            outputText: '',
            provider: req.provider,
            durationMs,
            errorCode: 'CLI_EXIT_NONZERO',
            errorMessage:
              stderrText ||
              `CLI provider "${req.provider}" exited with code ${String(code)} (signal=${String(signal)})`,
          });
          return;
        }

        finish({
          jobId: req.jobId,
          status: 'SUCCEEDED',
          outputText: Buffer.concat(stdoutChunks).toString('utf8'),
          provider: req.provider,
          durationMs,
        });
      });

      child.stdin.end(req.prompt, 'utf8');
    });
  }

  private async executeOllamaJob(req: RunnerJobRequest): Promise<RunnerJobResult> {
    const startedAtMs = this.nowMs();
    const timeoutMs = req.timeoutMs ?? this.defaultTimeoutMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();

    try {
      const response = await this.fetchImpl(`${this.ollamaHost}/api/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: req.model ?? this.defaultOllamaModel,
          prompt: req.prompt,
          stream: false,
        }),
        signal: controller.signal,
      });

      const durationMs = Math.max(0, this.nowMs() - startedAtMs);
      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        return {
          jobId: req.jobId,
          status: 'FAILED',
          outputText: '',
          provider: 'ollama_local',
          durationMs,
          errorCode: `OLLAMA_HTTP_${response.status}`,
          errorMessage: errBody || `Ollama HTTP ${response.status}`,
        };
      }

      const payload = (await response.json()) as { response?: unknown };
      return {
        jobId: req.jobId,
        status: 'SUCCEEDED',
        outputText: typeof payload.response === 'string' ? payload.response : '',
        provider: 'ollama_local',
        durationMs,
      };
    } catch (err) {
      const durationMs = Math.max(0, this.nowMs() - startedAtMs);
      if (controller.signal.aborted) {
        return {
          jobId: req.jobId,
          status: 'TIMEOUT',
          outputText: '',
          provider: 'ollama_local',
          durationMs,
          errorCode: 'RUNNER_JOB_TIMEOUT',
          errorMessage: `Ollama request timed out after ${timeoutMs}ms`,
        };
      }
      return {
        jobId: req.jobId,
        status: 'FAILED',
        outputText: '',
        provider: 'ollama_local',
        durationMs,
        errorCode: 'OLLAMA_UNREACHABLE',
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

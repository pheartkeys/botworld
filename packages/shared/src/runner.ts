import { z } from 'zod';

/**
 * Canonical ordered compute providers in BotWorld's subscription-to-cloud failover cascade.
 */
export const RUNNER_PROVIDERS = [
  'claude_cli',
  'codex_cli',
  'gemini_cli',
  'ollama_local',
  'xai_grok',
  'byok_openai',
] as const;

export const RunnerProviderSchema = z.enum(RUNNER_PROVIDERS);
export type RunnerProvider = z.infer<typeof RunnerProviderSchema>;

export const RUNNER_JOB_STATUSES = ['SUCCEEDED', 'FAILED', 'TIMEOUT'] as const;
export const RunnerJobStatusSchema = z.enum(RUNNER_JOB_STATUSES);
export type RunnerJobStatus = z.infer<typeof RunnerJobStatusSchema>;

/**
 * Ed25519 challenge-response pairing frame sent by `@botworld/runner` over `/ws/runner`.
 */
export const RunnerHandshakeFrameSchema = z.object({
  type: z.literal('runner_handshake').optional(),
  runnerId: z.string().min(1),
  workspaceId: z.string().min(1),
  nonce: z.string().min(1),
  signatureBase64: z.string().min(1),
  capabilities: z.array(RunnerProviderSchema),
  enableLocalCdp: z.boolean().optional(),
});

export type RunnerHandshakeFrame = z.infer<typeof RunnerHandshakeFrameSchema>;

/**
 * Compute job dispatched to a paired local runner or cloud failover provider.
 */
export const RunnerJobRequestSchema = z.object({
  jobId: z.string().min(1),
  workspaceId: z.string().min(1),
  provider: RunnerProviderSchema,
  prompt: z.string().min(1),
  timeoutMs: z.number().int().positive().optional(),
  occupantId: z.string().min(1).optional(),
  idempotencyKey: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export type RunnerJobRequest = z.infer<typeof RunnerJobRequestSchema>;

/**
 * Execution outcome returned by `@botworld/runner` or a cloud fallback adapter.
 */
export const RunnerJobResultSchema = z.object({
  jobId: z.string().min(1),
  status: RunnerJobStatusSchema,
  outputText: z.string(),
  provider: RunnerProviderSchema.optional(),
  durationMs: z.number().nonnegative().optional(),
  errorCode: z.string().min(1).optional(),
  errorMessage: z.string().optional(),
});

export type RunnerJobResult = z.infer<typeof RunnerJobResultSchema>;

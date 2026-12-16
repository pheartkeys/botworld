import type { RunnerProvider } from '@botworld/shared';
import type { RunnerDispatchService } from './dispatch-service.js';

export type ProactiveTriggerKind =
  | 'CRON_SHIFT'
  | 'DELIVERABLE_BOTTLENECK'
  | 'WEBHOOK_EVENT';

export type ProactiveEventTriggerKind = 'DELIVERABLE_BOTTLENECK' | 'WEBHOOK_EVENT';

export interface RegisterProactiveTriggerInput {
  id: string;
  workspaceId: string;
  occupantId: string;
  kind: ProactiveTriggerKind;
  intervalMs?: number;
  promptTemplate: string;
  computeUnits?: number;
  quotaCap?: number;
  preferredOrder?: RunnerProvider[];
}

export interface ProactiveEventSignal {
  kind: ProactiveEventTriggerKind;
  workspaceId: string;
  dedupeKey: string;
  summary: string;
}

export interface EvaluateProactiveTickInput {
  nowMs: number;
  eventSignal?: ProactiveEventSignal;
}

interface StoredTriggerState extends RegisterProactiveTriggerInput {
  lastCronFiredAtMs: number;
}

const DEFAULT_TRIGGER_COMPUTE_UNITS = 1;
const DEFAULT_TRIGGER_QUOTA_CAP = 1_000;
const MAX_SEEN_EVENT_DEDUPE_KEYS = 8_192;

function assertNonEmpty(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
  return trimmed;
}

function renderPromptTemplate(
  template: string,
  vars: Record<string, string>,
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (fullMatch, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : fullMatch,
  );
}

/**
 * Evaluates periodic `CRON_SHIFT` schedules and deduplicated `DELIVERABLE_BOTTLENECK` /
 * `WEBHOOK_EVENT` signals, dispatching autonomous bot turns through `RunnerDispatchService`.
 */
export class ProactiveBotTriggerScheduler {
  private readonly triggers = new Map<string, StoredTriggerState>();
  private readonly firedEventDedupeKeys = new Set<string>();

  constructor(private readonly dispatch: RunnerDispatchService) {}

  registerTrigger(input: RegisterProactiveTriggerInput): void {
    const id = assertNonEmpty(input.id, 'id');
    const workspaceId = assertNonEmpty(input.workspaceId, 'workspaceId');
    const occupantId = assertNonEmpty(input.occupantId, 'occupantId');
    const promptTemplate = assertNonEmpty(input.promptTemplate, 'promptTemplate');

    if (input.kind === 'CRON_SHIFT') {
      if (
        input.intervalMs === undefined ||
        !Number.isFinite(input.intervalMs) ||
        input.intervalMs <= 0
      ) {
        throw new Error(`CRON_SHIFT trigger "${id}" requires a positive finite intervalMs`);
      }
    }

    this.triggers.set(id, {
      ...input,
      id,
      workspaceId,
      occupantId,
      promptTemplate,
      lastCronFiredAtMs: 0,
    });
  }

  unregisterTrigger(triggerId: string): boolean {
    return this.triggers.delete(triggerId.trim());
  }

  async evaluateTick(input: EvaluateProactiveTickInput): Promise<number> {
    if (!Number.isFinite(input.nowMs) || input.nowMs < 0) {
      throw new RangeError('nowMs must be a finite non-negative timestamp');
    }

    let firedCount = 0;

    for (const trigger of this.triggers.values()) {
      if (trigger.kind === 'CRON_SHIFT' && trigger.intervalMs !== undefined) {
        if (input.nowMs - trigger.lastCronFiredAtMs >= trigger.intervalMs) {
          trigger.lastCronFiredAtMs = input.nowMs;
          const prompt = renderPromptTemplate(trigger.promptTemplate, {
            workspaceId: trigger.workspaceId,
            occupantId: trigger.occupantId,
            nowMs: String(input.nowMs),
            summary: '',
          });

          await this.dispatch.dispatchCompute({
            workspaceId: trigger.workspaceId,
            occupantId: trigger.occupantId,
            prompt,
            preferredOrder: trigger.preferredOrder,
            computeUnits: trigger.computeUnits ?? DEFAULT_TRIGGER_COMPUTE_UNITS,
            quotaCap: trigger.quotaCap ?? DEFAULT_TRIGGER_QUOTA_CAP,
            idempotencyKey: `proactive:cron:${trigger.id}:${input.nowMs}`,
          });
          firedCount += 1;
        }
        continue;
      }

      if (!input.eventSignal) {
        continue;
      }

      const signal = input.eventSignal;
      if (trigger.kind !== signal.kind || trigger.workspaceId !== signal.workspaceId.trim()) {
        continue;
      }

      const dedupeKey = signal.dedupeKey.trim();
      if (!dedupeKey) {
        continue;
      }

      const compositeDedupeKey = `${trigger.workspaceId}:${trigger.id}:${signal.kind}:${dedupeKey}`;
      if (this.firedEventDedupeKeys.has(compositeDedupeKey)) {
        continue;
      }

      this.rememberDedupeKey(compositeDedupeKey);

      const prompt = renderPromptTemplate(trigger.promptTemplate, {
        summary: signal.summary,
        dedupeKey,
        workspaceId: trigger.workspaceId,
        occupantId: trigger.occupantId,
        nowMs: String(input.nowMs),
      });

      await this.dispatch.dispatchCompute({
        workspaceId: trigger.workspaceId,
        occupantId: trigger.occupantId,
        prompt,
        preferredOrder: trigger.preferredOrder,
        computeUnits: trigger.computeUnits ?? DEFAULT_TRIGGER_COMPUTE_UNITS,
        quotaCap: trigger.quotaCap ?? DEFAULT_TRIGGER_QUOTA_CAP,
        idempotencyKey: `proactive:event:${trigger.id}:${dedupeKey}`,
      });
      firedCount += 1;
    }

    return firedCount;
  }

  private rememberDedupeKey(compositeKey: string): void {
    if (this.firedEventDedupeKeys.size >= MAX_SEEN_EVENT_DEDUPE_KEYS) {
      const oldest = this.firedEventDedupeKeys.values().next().value;
      if (oldest !== undefined) {
        this.firedEventDedupeKeys.delete(oldest);
      }
    }
    this.firedEventDedupeKeys.add(compositeKey);
  }
}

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

export interface ProactiveTriggerFailureMeta {
  triggerId: string;
  workspaceId: string;
  kind: ProactiveTriggerKind;
}

export interface ProactiveBotTriggerSchedulerOptions {
  onTriggerError?: (error: unknown, meta: ProactiveTriggerFailureMeta) => void;
}

interface StoredTriggerState extends RegisterProactiveTriggerInput {
  lastCronFiredAtMs: number;
}

const DEFAULT_TRIGGER_COMPUTE_UNITS = 1;
const DEFAULT_TRIGGER_QUOTA_CAP = 1_000;
const MAX_SEEN_EVENT_DEDUPE_KEYS = 8_192;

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

function makeTriggerStorageKey(workspaceId: string, triggerId: string): string {
  return `${workspaceId}\0${triggerId}`;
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
 * `WEBHOOK_EVENT` signals, dispatching autonomous bot turns through `RunnerDispatchService`
 * with strict per-workspace trigger namespacing and per-trigger fault containment.
 */
export class ProactiveBotTriggerScheduler {
  private readonly triggers = new Map<string, StoredTriggerState>();
  private readonly firedEventDedupeKeys = new Set<string>();
  private readonly inFlightEventDedupeKeys = new Set<string>();

  constructor(
    private readonly dispatch: RunnerDispatchService,
    private readonly options: ProactiveBotTriggerSchedulerOptions = {},
  ) {}

  registerTrigger(input: RegisterProactiveTriggerInput): void {
    const id = assertNonEmptyNoNull(input.id, 'id');
    const workspaceId = assertNonEmptyNoNull(input.workspaceId, 'workspaceId');
    const occupantId = assertNonEmptyNoNull(input.occupantId, 'occupantId');
    const promptTemplate = input.promptTemplate.trim();
    if (!promptTemplate) {
      throw new Error('promptTemplate must be a non-empty string');
    }

    if (input.kind === 'CRON_SHIFT') {
      if (
        input.intervalMs === undefined ||
        !Number.isFinite(input.intervalMs) ||
        input.intervalMs <= 0
      ) {
        throw new Error(`CRON_SHIFT trigger "${id}" requires a positive finite intervalMs`);
      }
    }

    const storageKey = makeTriggerStorageKey(workspaceId, id);
    this.triggers.set(storageKey, {
      ...input,
      id,
      workspaceId,
      occupantId,
      promptTemplate,
      lastCronFiredAtMs: 0,
    });
  }

  unregisterTrigger(triggerId: string, workspaceId?: string): boolean {
    const trimmedId = assertNonEmptyNoNull(triggerId, 'triggerId');
    if (workspaceId !== undefined) {
      const trimmedWs = assertNonEmptyNoNull(workspaceId, 'workspaceId');
      return this.triggers.delete(makeTriggerStorageKey(trimmedWs, trimmedId));
    }

    const matchingKeys: string[] = [];
    for (const [key, trigger] of this.triggers.entries()) {
      if (trigger.id === trimmedId) {
        matchingKeys.push(key);
      }
    }

    if (matchingKeys.length === 0) {
      return false;
    }
    if (matchingKeys.length > 1) {
      throw new Error(
        `Ambiguous triggerId "${trimmedId}" registered across multiple workspaces; pass workspaceId to unregisterTrigger`,
      );
    }
    return this.triggers.delete(matchingKeys[0]);
  }

  async evaluateTick(input: EvaluateProactiveTickInput): Promise<number> {
    if (!Number.isFinite(input.nowMs) || input.nowMs < 0) {
      throw new RangeError('nowMs must be a finite non-negative timestamp');
    }

    let firedCount = 0;
    const snapshot = [...this.triggers.values()];

    for (const trigger of snapshot) {
      if (trigger.kind === 'CRON_SHIFT' && trigger.intervalMs !== undefined) {
        if (input.nowMs - trigger.lastCronFiredAtMs >= trigger.intervalMs) {
          const prompt = renderPromptTemplate(trigger.promptTemplate, {
            workspaceId: trigger.workspaceId,
            occupantId: trigger.occupantId,
            nowMs: String(input.nowMs),
            summary: '',
          });

          try {
            await this.dispatch.dispatchCompute({
              workspaceId: trigger.workspaceId,
              occupantId: trigger.occupantId,
              prompt,
              preferredOrder: trigger.preferredOrder,
              computeUnits: trigger.computeUnits ?? DEFAULT_TRIGGER_COMPUTE_UNITS,
              quotaCap: trigger.quotaCap ?? DEFAULT_TRIGGER_QUOTA_CAP,
              idempotencyKey: `proactive:cron:${trigger.id}:${input.nowMs}`,
            });
            trigger.lastCronFiredAtMs = input.nowMs;
            firedCount += 1;
          } catch (err) {
            this.options.onTriggerError?.(err, {
              triggerId: trigger.id,
              workspaceId: trigger.workspaceId,
              kind: trigger.kind,
            });
          }
        }
        continue;
      }

      if (!input.eventSignal) {
        continue;
      }

      const signal = input.eventSignal;
      const signalWorkspaceId = signal.workspaceId.trim();
      if (
        !signalWorkspaceId ||
        signalWorkspaceId.includes('\0') ||
        trigger.kind !== signal.kind ||
        trigger.workspaceId !== signalWorkspaceId
      ) {
        continue;
      }

      const dedupeKey = signal.dedupeKey.trim();
      if (!dedupeKey || dedupeKey.includes('\0')) {
        continue;
      }

      const compositeDedupeKey = `${trigger.workspaceId}\0${trigger.id}\0${signal.kind}\0${dedupeKey}`;
      if (
        this.firedEventDedupeKeys.has(compositeDedupeKey) ||
        this.inFlightEventDedupeKeys.has(compositeDedupeKey)
      ) {
        continue;
      }

      this.inFlightEventDedupeKeys.add(compositeDedupeKey);
      const prompt = renderPromptTemplate(trigger.promptTemplate, {
        summary: signal.summary,
        dedupeKey,
        workspaceId: trigger.workspaceId,
        occupantId: trigger.occupantId,
        nowMs: String(input.nowMs),
      });

      try {
        await this.dispatch.dispatchCompute({
          workspaceId: trigger.workspaceId,
          occupantId: trigger.occupantId,
          prompt,
          preferredOrder: trigger.preferredOrder,
          computeUnits: trigger.computeUnits ?? DEFAULT_TRIGGER_COMPUTE_UNITS,
          quotaCap: trigger.quotaCap ?? DEFAULT_TRIGGER_QUOTA_CAP,
          idempotencyKey: `proactive:event:${trigger.id}:${dedupeKey}`,
        });
        this.rememberDedupeKey(compositeDedupeKey);
        firedCount += 1;
      } catch (err) {
        this.options.onTriggerError?.(err, {
          triggerId: trigger.id,
          workspaceId: trigger.workspaceId,
          kind: trigger.kind,
        });
      } finally {
        this.inFlightEventDedupeKeys.delete(compositeDedupeKey);
      }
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

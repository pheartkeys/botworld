import React, { useEffect, useMemo, useState } from 'react';
import {
  DELIVERABLE_STAGES,
  type DeliverableStage,
  type TelemetryWeather,
  type UtilityGridKind,
  type UtilityGridStatus,
} from '@botworld/shared';
import {
  A2uiEnvelopeSchema,
  type A2uiAccessibility,
  type A2uiCardAction,
  type A2uiComponentNode,
  type A2uiEnvelope,
  type ApprovalGateCardProps,
  type BadgeProps,
  type BriefingCardProps,
  type ButtonProps,
  type CivicUtilityHealthCardProps,
  type ColumnProps,
  type DeliverablePassportCardProps,
  type FlowBlueprintExperimentCardProps,
  type JointVentureVisaCardProps,
  type MetricProps,
  type RowProps,
  type TextProps,
} from '@botworld/a2ui';

export interface A2uiSurfaceActionEvent {
  surfaceId: string;
  actionId: string;
  payload?: Record<string, unknown>;
}

export interface A2uiSurfaceRendererProps {
  envelopes: ReadonlyArray<A2uiEnvelope>;
  onAction: (action: A2uiSurfaceActionEvent) => void;
  className?: string;
}

interface SurfaceState {
  surfaceId: string;
  catalogId: string;
  rootComponentId: string;
  isRendering: boolean;
  components: Map<string, A2uiComponentNode>;
  dataModel: Record<string, unknown>;
}

interface ReducedSurfaces {
  surfaces: SurfaceState[];
  rejectedCount: number;
}

const STAGE_LABEL_MAP: Record<DeliverableStage, string> = {
  BRIEFED: 'Briefed',
  IN_PRODUCTION: 'In Production',
  ASSEMBLED: 'Assembled',
  DETERMINISTIC_QA_GATE: 'QA Gate',
  POLICY_OR_HUMAN_REVIEW: 'Human Review',
  IN_TRANSIT_OR_LIVE: 'In Transit / Live',
  FIELD_MEASURED: 'Field Measured',
  ITERATED_OR_ARCHIVED: 'Iterated / Archived',
};

const UTILITY_LABELS: Record<UtilityGridKind, string> = {
  COMPUTE_POWER: 'Compute Power',
  CONTEXT_FIBER: 'Context Fiber',
  MEMORY_WATERWORKS: 'Memory Waterworks',
  SAFETY_SCRUB_PLANT: 'Safety Scrub Plant',
};

const WEATHER_LABELS: Record<TelemetryWeather, string> = {
  GOLDEN_TRADE_WINDS: 'Golden Trade Winds',
  CLEAR: 'Clear Skies',
  RATE_LIMIT_STORM: 'Rate-Limit Storm',
};

export function formatStageLabel(stage: DeliverableStage): string {
  return STAGE_LABEL_MAP[stage] ?? stage;
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    return '0ms';
  }
  if (ms < 1000) {
    return `${Math.round(ms)}ms`;
  }
  if (ms < 60_000) {
    const secs = ms / 1000;
    return `${secs % 1 === 0 ? secs.toFixed(0) : secs.toFixed(1)}s`;
  }
  if (ms < 3_600_000) {
    const mins = Math.floor(ms / 60_000);
    const remSecs = Math.round((ms % 60_000) / 1000);
    return remSecs > 0 ? `${mins}m ${remSecs}s` : `${mins}m`;
  }
  const hours = ms / 3_600_000;
  return `${hours % 1 === 0 ? hours.toFixed(0) : hours.toFixed(1)}h`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

function applyDataModelUpdate(
  current: Record<string, unknown>,
  path: string,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const segments = path
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (segments.length === 0) {
    return { ...current, ...incoming };
  }

  for (const seg of segments) {
    if (FORBIDDEN_PATH_SEGMENTS.has(seg)) {
      return current;
    }
  }

  const rootClone: Record<string, unknown> = { ...current };
  let cursor: Record<string, unknown> = rootClone;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    const existing = cursor[seg];
    const nextObj: Record<string, unknown> = isPlainRecord(existing) ? { ...existing } : {};
    cursor[seg] = nextObj;
    cursor = nextObj;
  }

  const leaf = segments[segments.length - 1];
  const existingLeaf = cursor[leaf];
  cursor[leaf] = isPlainRecord(existingLeaf)
    ? { ...existingLeaf, ...incoming }
    : { ...incoming };

  return rootClone;
}

function reduceA2uiEnvelopes(envelopes: ReadonlyArray<A2uiEnvelope>): ReducedSurfaces {
  const surfaceMap = new Map<string, SurfaceState>();
  const renderOrder: string[] = [];
  let rejectedCount = 0;

  const ensureSurface = (surfaceId: string, catalogId = 'botworld-ops@2.0'): SurfaceState => {
    let existing = surfaceMap.get(surfaceId);
    if (!existing) {
      existing = {
        surfaceId,
        catalogId,
        rootComponentId: 'root',
        isRendering: false,
        components: new Map<string, A2uiComponentNode>(),
        dataModel: {},
      };
      surfaceMap.set(surfaceId, existing);
    }
    return existing;
  };

  for (const rawEnvelope of envelopes) {
    const parsed = A2uiEnvelopeSchema.safeParse(rawEnvelope);
    if (!parsed.success) {
      rejectedCount += 1;
      continue;
    }
    const env = parsed.data;

    switch (env.type) {
      case 'surfaceUpdate': {
        const surface = ensureSurface(env.surfaceId, env.catalogId);
        surface.catalogId = env.catalogId;
        for (const comp of env.components) {
          surface.components.set(comp.id, comp);
        }
        break;
      }
      case 'dataModelUpdate': {
        const surface = ensureSurface(env.surfaceId);
        surface.dataModel = applyDataModelUpdate(surface.dataModel, env.path, env.dataModel);
        break;
      }
      case 'beginRendering': {
        const surface = ensureSurface(env.surfaceId, env.catalogId);
        surface.catalogId = env.catalogId;
        surface.rootComponentId = env.rootComponentId;
        surface.isRendering = true;
        if (!renderOrder.includes(env.surfaceId)) {
          renderOrder.push(env.surfaceId);
        }
        break;
      }
      case 'deleteSurface': {
        surfaceMap.delete(env.surfaceId);
        const idx = renderOrder.indexOf(env.surfaceId);
        if (idx !== -1) {
          renderOrder.splice(idx, 1);
        }
        break;
      }
      case 'userAction': {
        break;
      }
    }
  }

  const surfaces: SurfaceState[] = [];
  for (const surfaceId of renderOrder) {
    const surface = surfaceMap.get(surfaceId);
    if (surface && surface.isRendering && surface.components.has(surface.rootComponentId)) {
      surfaces.push(surface);
    }
  }

  return { surfaces, rejectedCount };
}

const CARD_SHELL_STYLE: React.CSSProperties = {
  backgroundColor: '#0f172a',
  border: '1px solid rgba(148, 163, 184, 0.24)',
  borderRadius: 12,
  padding: 16,
  color: '#f8fafc',
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  boxShadow: '0 8px 24px rgba(2, 6, 23, 0.4)',
};

const SECTION_LABEL_STYLE: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 700,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: '#94a3b8',
};

function getButtonStyle(variant: A2uiCardAction['variant'], disabled?: boolean): React.CSSProperties {
  const base: React.CSSProperties = {
    borderRadius: 8,
    padding: '7px 13px',
    fontSize: 12,
    fontWeight: 600,
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.48 : 1,
    transition: 'opacity 0.15s ease',
  };

  if (variant === 'danger') {
    return {
      ...base,
      backgroundColor: 'rgba(239, 68, 68, 0.18)',
      color: '#fca5a5',
      border: '1px solid rgba(239, 68, 68, 0.45)',
    };
  }
  if (variant === 'secondary') {
    return {
      ...base,
      backgroundColor: 'rgba(148, 163, 184, 0.14)',
      color: '#e2e8f0',
      border: '1px solid rgba(148, 163, 184, 0.3)',
    };
  }
  return {
    ...base,
    backgroundColor: 'rgba(56, 189, 248, 0.2)',
    color: '#7dd3fc',
    border: '1px solid rgba(56, 189, 248, 0.5)',
  };
}

function getToneColors(tone: BadgeProps['tone']): { bg: string; color: string; border: string } {
  switch (tone) {
    case 'success':
      return {
        bg: 'rgba(16, 185, 129, 0.16)',
        color: '#6ee7b7',
        border: 'rgba(16, 185, 129, 0.38)',
      };
    case 'warning':
      return {
        bg: 'rgba(245, 158, 11, 0.18)',
        color: '#fcd34d',
        border: 'rgba(245, 158, 11, 0.45)',
      };
    case 'danger':
      return {
        bg: 'rgba(239, 68, 68, 0.18)',
        color: '#fca5a5',
        border: 'rgba(239, 68, 68, 0.45)',
      };
    case 'info':
      return {
        bg: 'rgba(56, 189, 248, 0.16)',
        color: '#7dd3fc',
        border: 'rgba(56, 189, 248, 0.4)',
      };
    default:
      return {
        bg: 'rgba(148, 163, 184, 0.16)',
        color: '#cbd5e1',
        border: 'rgba(148, 163, 184, 0.3)',
      };
  }
}

function Pill({
  label,
  tone = 'neutral',
}: {
  label: string;
  tone?: BadgeProps['tone'];
}): React.JSX.Element {
  const palette = getToneColors(tone);
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        fontSize: 10,
        fontWeight: 700,
        letterSpacing: '0.05em',
        padding: '2px 7px',
        borderRadius: 999,
        backgroundColor: palette.bg,
        color: palette.color,
        border: `1px solid ${palette.border}`,
        whiteSpace: 'nowrap',
      }}
    >
      {label}
    </span>
  );
}

function ActionBar({
  actions,
  surfaceId,
  onAction,
}: {
  actions?: ReadonlyArray<A2uiCardAction>;
  surfaceId: string;
  onAction: (action: A2uiSurfaceActionEvent) => void;
}): React.JSX.Element | null {
  if (!actions || actions.length === 0) {
    return null;
  }
  const hasHumanGate = actions.some((action) => action.requiresHumanSession);

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: 8,
        paddingTop: 6,
        borderTop: '1px solid rgba(148, 163, 184, 0.14)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {actions.map((action, idx) => (
          <button
            key={`${action.actionId}:${idx}`}
            type="button"
            disabled={action.disabled}
            data-requires-human={action.requiresHumanSession ? 'true' : 'false'}
            onClick={() =>
              onAction({
                surfaceId,
                actionId: action.actionId,
                ...(action.payload !== undefined ? { payload: action.payload } : {}),
              })
            }
            style={getButtonStyle(action.variant, action.disabled)}
          >
            {action.label}
          </button>
        ))}
      </div>
      {hasHumanGate ? <Pill label="Human Session Required" tone="warning" /> : null}
    </div>
  );
}

function DeliverablePassportCardView({
  surfaceId,
  props,
  onAction,
}: {
  surfaceId: string;
  props: DeliverablePassportCardProps;
  onAction: (action: A2uiSurfaceActionEvent) => void;
}): React.JSX.Element {
  const totalTimeMs = props.totalActiveCycleMs + props.totalQueueWaitMs;
  const activeRatioPct =
    totalTimeMs > 0 ? Math.round((props.totalActiveCycleMs / totalTimeMs) * 100) : 100;
  const distinctWorkspaces = Array.from(
    new Set([props.workspaceId, ...props.custodyEvents.map((ev) => ev.workspaceId)]),
  );
  const orderedSteps = useMemo(
    () => [...props.stageSteps].sort((a, b) => a.index - b.index),
    [props.stageSteps],
  );

  return (
    <article
      data-testid={`deliverable-passport-${surfaceId}`}
      style={{
        ...CARD_SHELL_STYLE,
        borderColor: props.isBottlenecked
          ? 'rgba(245, 158, 11, 0.55)'
          : 'rgba(56, 189, 248, 0.3)',
      }}
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <Pill label={props.code} tone="info" />
            <Pill
              label={formatStageLabel(props.stage)}
              tone={props.isBottlenecked ? 'warning' : 'success'}
            />
            {props.isBottlenecked ? <Pill label="BOTTLENECK" tone="warning" /> : null}
            <Pill label={props.workspaceId} tone="neutral" />
          </div>
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: '#f8fafc' }}>
            {props.title}
          </h3>
        </div>
        <span style={{ fontSize: 11, color: '#94a3b8', fontFamily: 'ui-monospace, monospace' }}>
          Stage {props.stageIndex + 1}/{DELIVERABLE_STAGES.length}
        </span>
      </div>

      {/* 8-Stage Lifecycle Metro Map */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={SECTION_LABEL_STYLE}>8-Stage Lifecycle Metro Map</div>
        <div
          data-testid={`passport-metro-${surfaceId}`}
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
            gap: 6,
          }}
        >
          {orderedSteps.map((step) => {
            const isCurrent = step.status === 'CURRENT';
            const isCompleted = step.status === 'COMPLETED';
            const accent = isCurrent
              ? props.isBottlenecked
                ? '#f59e0b'
                : '#38bdf8'
              : isCompleted
                ? '#10b981'
                : '#475569';

            return (
              <div
                key={step.stage}
                data-testid={`passport-stage-${surfaceId}-${step.index}`}
                data-stage-status={step.status}
                title={step.stage}
                style={{
                  padding: '6px 8px',
                  borderRadius: 8,
                  border: `1px solid ${
                    isCurrent
                      ? accent
                      : isCompleted
                        ? 'rgba(16, 185, 129, 0.3)'
                        : 'rgba(148, 163, 184, 0.16)'
                  }`,
                  backgroundColor: isCurrent
                    ? props.isBottlenecked
                      ? 'rgba(245, 158, 11, 0.14)'
                      : 'rgba(56, 189, 248, 0.14)'
                    : isCompleted
                      ? 'rgba(16, 185, 129, 0.08)'
                      : 'rgba(15, 23, 42, 0.6)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <span
                  style={{
                    width: 16,
                    height: 16,
                    borderRadius: 999,
                    backgroundColor: accent,
                    color: '#020617',
                    fontSize: 10,
                    fontWeight: 800,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  {step.index + 1}
                </span>
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: isCurrent ? 700 : 500,
                    color: isCurrent ? '#f8fafc' : isCompleted ? '#a7f3d0' : '#94a3b8',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {formatStageLabel(step.stage)}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Cycle vs Wait Metrics */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
            gap: 8,
          }}
        >
          <div
            style={{
              padding: '8px 10px',
              borderRadius: 8,
              backgroundColor: 'rgba(16, 185, 129, 0.08)',
              border: '1px solid rgba(16, 185, 129, 0.25)',
            }}
          >
            <div style={SECTION_LABEL_STYLE}>Active Cycle</div>
            <div style={{ fontSize: 15, fontWeight: 700, color: '#6ee7b7' }}>
              {formatDurationMs(props.totalActiveCycleMs)}
            </div>
          </div>

          <div
            style={{
              padding: '8px 10px',
              borderRadius: 8,
              backgroundColor: props.isBottlenecked
                ? 'rgba(245, 158, 11, 0.12)'
                : 'rgba(56, 189, 248, 0.08)',
              border: props.isBottlenecked
                ? '1px solid rgba(245, 158, 11, 0.4)'
                : '1px solid rgba(56, 189, 248, 0.24)',
            }}
          >
            <div style={SECTION_LABEL_STYLE}>Queue Wait</div>
            <div
              style={{
                fontSize: 15,
                fontWeight: 700,
                color: props.isBottlenecked ? '#fcd34d' : '#7dd3fc',
              }}
            >
              {formatDurationMs(props.totalQueueWaitMs)}
            </div>
          </div>

          <div
            style={{
              padding: '8px 10px',
              borderRadius: 8,
              backgroundColor: 'rgba(148, 163, 184, 0.08)',
              border: '1px solid rgba(148, 163, 184, 0.2)',
            }}
          >
            <div style={SECTION_LABEL_STYLE}>Utility Draw</div>
            <div style={{ fontSize: 15, fontWeight: 700, color: '#e2e8f0' }}>
              {props.totalUtilityUnits} units
            </div>
          </div>
        </div>

        <div
          aria-label="Active cycle vs queue wait ratio"
          style={{
            height: 5,
            borderRadius: 999,
            backgroundColor: 'rgba(245, 158, 11, 0.35)',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              width: `${activeRatioPct}%`,
              height: '100%',
              backgroundColor: '#10b981',
            }}
          />
        </div>
      </div>

      {/* Multi-Company Custody Chain */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span style={SECTION_LABEL_STYLE}>
            {distinctWorkspaces.length > 1
              ? `Multi-Company Custody Chain (${distinctWorkspaces.length} companies)`
              : 'Custody Chain'}
          </span>
          <span style={{ fontSize: 11, color: '#94a3b8' }}>
            {props.custodyEvents.length} handoff{props.custodyEvents.length === 1 ? '' : 's'}
          </span>
        </div>

        {props.custodyEvents.length === 0 ? (
          <div
            style={{
              fontSize: 12,
              color: '#94a3b8',
              padding: '8px 10px',
              borderRadius: 8,
              backgroundColor: 'rgba(15, 23, 42, 0.65)',
              border: '1px dashed rgba(148, 163, 184, 0.25)',
            }}
          >
            No custody handoffs recorded yet.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {props.custodyEvents.map((ev) => (
              <div
                key={ev.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 8,
                  padding: '7px 10px',
                  borderRadius: 8,
                  backgroundColor: 'rgba(30, 41, 59, 0.55)',
                  border: '1px solid rgba(148, 163, 184, 0.16)',
                  fontSize: 12,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <Pill
                    label={ev.workspaceId}
                    tone={ev.workspaceId !== props.workspaceId ? 'info' : 'neutral'}
                  />
                  <span style={{ fontWeight: 600, color: '#e2e8f0' }}>{ev.occupantId}</span>
                  <span style={{ color: '#94a3b8' }}>
                    {ev.fromStage ? formatStageLabel(ev.fromStage) : 'Spawn'} {'\u2192'}{' '}
                    {formatStageLabel(ev.toStage)}
                  </span>
                  {ev.approvalGrantId ? (
                    <Pill label={`Grant ${ev.approvalGrantId}`} tone="success" />
                  ) : null}
                </div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    fontSize: 11,
                    color: '#cbd5e1',
                    fontFamily: 'ui-monospace, monospace',
                  }}
                >
                  <span>Active {formatDurationMs(ev.activeCycleMs)}</span>
                  <span>Wait {formatDurationMs(ev.queueWaitMs)}</span>
                  <span>{ev.utilityUnits}u</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <ActionBar actions={props.actions} surfaceId={surfaceId} onAction={onAction} />
    </article>
  );
}

function formatRecommendationLabel(
  rec?: FlowBlueprintExperimentCardProps['recommendation'],
): string | null {
  switch (rec) {
    case 'WINNER_READY':
      return 'Winner Ready';
    case 'COLLECTING_SAMPLE':
      return 'Collecting Sample';
    case 'INCONCLUSIVE':
      return 'Inconclusive Sample';
    default:
      return null;
  }
}

function FlowBlueprintExperimentCardView({
  surfaceId,
  props,
  onAction,
}: {
  surfaceId: string;
  props: FlowBlueprintExperimentCardProps;
  onAction: (action: A2uiSurfaceActionEvent) => void;
}): React.JSX.Element {
  const recLabel = formatRecommendationLabel(props.recommendation);
  const variantASample = props.variants?.[0]?.sampleSize;
  const winnerIdx =
    props.variants && props.winningVariantId !== undefined
      ? props.variants.findIndex((v) => v.variantId === props.winningVariantId)
      : -1;
  const variantBSample =
    props.variants && props.variants.length > 0
      ? (winnerIdx > 1
          ? props.variants[winnerIdx]?.sampleSize
          : props.variants[1]?.sampleSize)
      : undefined;

  return (
    <article data-testid={`experiment-card-${surfaceId}`} style={CARD_SHELL_STYLE}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <Pill label={props.domain} tone="info" />
          <Pill label={props.blueprintId} tone="neutral" />
          {recLabel ? (
            <Pill
              label={recLabel}
              tone={
                props.recommendation === 'WINNER_READY'
                  ? 'success'
                  : props.recommendation === 'COLLECTING_SAMPLE'
                    ? 'info'
                    : 'warning'
              }
            />
          ) : null}
          {props.confidence01 !== undefined ? (
            <Pill
              label={`${Math.round(props.confidence01 * 100)}% Confidence`}
              tone={props.confidence01 >= 0.9 ? 'success' : 'neutral'}
            />
          ) : null}
        </div>
        {props.winnerVariant ? (
          <Pill
            label={
              props.winnerVariant === 'INCONCLUSIVE'
                ? 'Inconclusive'
                : `Winner: Variant ${props.winnerVariant}`
            }
            tone={props.winnerVariant === 'INCONCLUSIVE' ? 'warning' : 'success'}
          />
        ) : null}
      </div>

      <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>{props.title}</h3>
      <div style={{ fontSize: 11, color: '#94a3b8' }}>
        Primary Metric: <strong style={{ color: '#e2e8f0' }}>{props.primaryMetricLabel}</strong>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
        <div
          style={{
            padding: 10,
            borderRadius: 8,
            border:
              props.winnerVariant === 'A'
                ? '1px solid rgba(16, 185, 129, 0.55)'
                : '1px solid rgba(148, 163, 184, 0.2)',
            backgroundColor:
              props.winnerVariant === 'A'
                ? 'rgba(16, 185, 129, 0.1)'
                : 'rgba(30, 41, 59, 0.5)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
            <span style={SECTION_LABEL_STYLE}>Variant A</span>
            {variantASample !== undefined ? (
              <span style={{ fontSize: 10, color: '#94a3b8', fontFamily: 'ui-monospace, monospace' }}>
                {variantASample} runs
              </span>
            ) : null}
          </div>
          <div style={{ fontSize: 12, color: '#cbd5e1', marginTop: 2 }}>{props.variantALabel}</div>
          <div style={{ fontSize: 16, fontWeight: 700, marginTop: 4 }}>{String(props.variantAValue)}</div>
        </div>

        <div
          style={{
            padding: 10,
            borderRadius: 8,
            border:
              props.winnerVariant === 'B'
                ? '1px solid rgba(16, 185, 129, 0.55)'
                : '1px solid rgba(148, 163, 184, 0.2)',
            backgroundColor:
              props.winnerVariant === 'B'
                ? 'rgba(16, 185, 129, 0.1)'
                : 'rgba(30, 41, 59, 0.5)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
            <span style={SECTION_LABEL_STYLE}>Variant B</span>
            {variantBSample !== undefined ? (
              <span style={{ fontSize: 10, color: '#94a3b8', fontFamily: 'ui-monospace, monospace' }}>
                {variantBSample} runs
              </span>
            ) : null}
          </div>
          <div style={{ fontSize: 12, color: '#cbd5e1', marginTop: 2 }}>{props.variantBLabel}</div>
          <div style={{ fontSize: 16, fontWeight: 700, marginTop: 4 }}>{String(props.variantBValue)}</div>
        </div>
      </div>

      <ActionBar actions={props.actions} surfaceId={surfaceId} onAction={onAction} />
    </article>
  );
}

function ApprovalGateCardView({
  surfaceId,
  props,
  onAction,
}: {
  surfaceId: string;
  props: ApprovalGateCardProps;
  onAction: (action: A2uiSurfaceActionEvent) => void;
}): React.JSX.Element {
  const riskTone: BadgeProps['tone'] =
    props.riskLevel === 'HIGH' ? 'danger' : props.riskLevel === 'MEDIUM' ? 'warning' : 'info';
  const statusTone: BadgeProps['tone'] =
    props.status === 'APPROVED' || props.status === 'CONSUMED'
      ? 'success'
      : props.status === 'REJECTED' || props.status === 'EXPIRED'
        ? 'danger'
        : 'warning';

  return (
    <article
      data-testid={`approval-gate-${surfaceId}`}
      style={{ ...CARD_SHELL_STYLE, borderColor: 'rgba(245, 158, 11, 0.45)' }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <Pill label="403 Approval Gate" tone="warning" />
          {props.status ? <Pill label={props.status} tone={statusTone} /> : null}
          {props.riskLevel ? <Pill label={`Risk: ${props.riskLevel}`} tone={riskTone} /> : null}
          {props.deliverableCode ? <Pill label={props.deliverableCode} tone="info" /> : null}
          {props.spendCredits !== undefined ? (
            <Pill label={`${props.spendCredits.toLocaleString('en-US')} Credits`} tone="neutral" />
          ) : null}
        </div>
        <span style={{ fontSize: 11, color: '#94a3b8', fontFamily: 'ui-monospace, monospace' }}>
          {props.approvalId}
        </span>
      </div>

      <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>{props.title}</h3>
      <p style={{ margin: 0, fontSize: 13, color: '#cbd5e1', lineHeight: 1.45 }}>{props.summary}</p>
      <div style={{ fontSize: 11, color: '#94a3b8' }}>
        Requested by <strong style={{ color: '#e2e8f0' }}>{props.requestedByOccupantId}</strong> •{' '}
        {props.workspaceId}
        {props.actionKey ? ` • Action: ${props.actionKey}` : ''}
      </div>

      <ActionBar actions={props.actions} surfaceId={surfaceId} onAction={onAction} />
    </article>
  );
}

function getUtilityStatusTone(status: UtilityGridStatus): BadgeProps['tone'] {
  if (status === 'DEGRADED') return 'danger';
  if (status === 'BROWNOUT_FAILOVER') return 'warning';
  return 'success';
}

function CivicUtilityHealthCardView({
  surfaceId,
  props,
  onAction,
}: {
  surfaceId: string;
  props: CivicUtilityHealthCardProps;
  onAction: (action: A2uiSurfaceActionEvent) => void;
}): React.JSX.Element {
  return (
    <article data-testid={`utility-health-${surfaceId}`} style={CARD_SHELL_STYLE}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Pill label="Civic Utility Grids" tone="info" />
          <Pill label={props.workspaceId} tone="neutral" />
        </div>
        {props.weather ? (
          <Pill
            label={WEATHER_LABELS[props.weather]}
            tone={
              props.weather === 'RATE_LIMIT_STORM'
                ? 'danger'
                : props.weather === 'GOLDEN_TRADE_WINDS'
                  ? 'warning'
                  : 'info'
            }
          />
        ) : null}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {props.grids.map((meter) => {
          const pct = Math.min(100, Math.round((meter.usedUnits / meter.quotaCap) * 100));
          const barColor =
            meter.status === 'DEGRADED'
              ? '#ef4444'
              : meter.status === 'BROWNOUT_FAILOVER'
                ? '#f59e0b'
                : '#10b981';

          return (
            <div
              key={meter.grid}
              style={{
                padding: '8px 10px',
                borderRadius: 8,
                backgroundColor: 'rgba(30, 41, 59, 0.55)',
                border: '1px solid rgba(148, 163, 184, 0.16)',
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 12, fontWeight: 600 }}>{UTILITY_LABELS[meter.grid]}</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ fontSize: 11, color: '#cbd5e1', fontFamily: 'ui-monospace, monospace' }}>
                    {meter.usedUnits}/{meter.quotaCap}
                  </span>
                  <Pill label={meter.status} tone={getUtilityStatusTone(meter.status)} />
                </div>
              </div>
              <div
                style={{
                  height: 5,
                  borderRadius: 999,
                  backgroundColor: 'rgba(15, 23, 42, 0.9)',
                  overflow: 'hidden',
                }}
              >
                <div style={{ width: `${pct}%`, height: '100%', backgroundColor: barColor }} />
              </div>
              {meter.activeSubstation ? (
                <div style={{ fontSize: 11, color: '#94a3b8', fontFamily: 'ui-monospace, monospace' }}>
                  Substation: {meter.activeSubstation}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      <ActionBar actions={props.actions} surfaceId={surfaceId} onAction={onAction} />
    </article>
  );
}

function JointVentureVisaCardView({
  surfaceId,
  props,
  onAction,
}: {
  surfaceId: string;
  props: JointVentureVisaCardProps;
  onAction: (action: A2uiSurfaceActionEvent) => void;
}): React.JSX.Element {
  const statusTone: BadgeProps['tone'] =
    props.status === 'ACTIVE' ? 'success' : props.status === 'REVOKED' ? 'danger' : 'warning';

  return (
    <article data-testid={`jv-visa-${surfaceId}`} style={CARD_SHELL_STYLE}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Pill label="Joint Venture Visa" tone="info" />
          <Pill label={props.status} tone={statusTone} />
        </div>
        <span style={{ fontSize: 11, color: '#94a3b8', fontFamily: 'ui-monospace, monospace' }}>
          {props.treatyId}
        </span>
      </div>

      <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>{props.embassyName}</h3>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
        <Pill label={`Host: ${props.hostWorkspaceId}`} tone="neutral" />
        <span style={{ color: '#94a3b8' }}>{'\u2194'}</span>
        <Pill label={`Partner: ${props.partnerWorkspaceId}`} tone="info" />
        {props.visitingOccupantId ? (
          <Pill label={`Visitor: ${props.visitingOccupantId}`} tone="neutral" />
        ) : null}
      </div>

      {props.sharedDeliverableCodes && props.sharedDeliverableCodes.length > 0 ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={SECTION_LABEL_STYLE}>Shared Deliverables:</span>
          {props.sharedDeliverableCodes.map((code) => (
            <Pill key={code} label={code} tone="info" />
          ))}
        </div>
      ) : null}

      {props.allowedActions && props.allowedActions.length > 0 ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={SECTION_LABEL_STYLE}>Visa Scope:</span>
          {props.allowedActions.map((act) => (
            <Pill key={act} label={act} tone="neutral" />
          ))}
        </div>
      ) : null}

      {props.expiresAtMs !== undefined ? (
        <div style={{ fontSize: 11, color: '#94a3b8' }}>
          Expires: {new Date(props.expiresAtMs).toISOString()}
        </div>
      ) : null}

      <ActionBar actions={props.actions} surfaceId={surfaceId} onAction={onAction} />
    </article>
  );
}

function BriefingCardView({
  surfaceId,
  props,
  dataModel,
  onAction,
}: {
  surfaceId: string;
  props: BriefingCardProps;
  dataModel: Record<string, unknown>;
  onAction: (action: A2uiSurfaceActionEvent) => void;
}): React.JSX.Element {
  const rawTranscript =
    typeof dataModel.rawTranscript === 'string' && dataModel.rawTranscript.length > 0
      ? dataModel.rawTranscript
      : undefined;
  const initialCollapsed =
    typeof dataModel.rawTranscriptCollapsed === 'boolean'
      ? dataModel.rawTranscriptCollapsed
      : (props.rawTranscriptCollapsed ?? true);

  const [transcriptExpanded, setTranscriptExpanded] = useState(!initialCollapsed);

  useEffect(() => {
    setTranscriptExpanded(!initialCollapsed);
  }, [initialCollapsed]);

  return (
    <article data-testid={`briefing-card-${surfaceId}`} style={CARD_SHELL_STYLE}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Pill label="Operational Briefing" tone="info" />
          {props.truncated ? (
            <Pill label={`Condensed (${props.charCount ?? 0} chars)`} tone="neutral" />
          ) : null}
        </div>
      </div>

      <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>{props.headline}</h3>

      <ul
        style={{
          margin: 0,
          paddingLeft: 18,
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
          fontSize: 13,
          color: '#cbd5e1',
          lineHeight: 1.45,
        }}
      >
        {props.bullets.map((bullet, idx) => (
          <li key={`${surfaceId}-b-${idx}`}>{bullet}</li>
        ))}
      </ul>

      {props.metrics && props.metrics.length > 0 ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {props.metrics.map((m, idx) => (
            <div
              key={`${m.label}:${idx}`}
              style={{
                padding: '6px 10px',
                borderRadius: 8,
                backgroundColor: 'rgba(30, 41, 59, 0.55)',
                border: '1px solid rgba(148, 163, 184, 0.16)',
              }}
            >
              <div style={SECTION_LABEL_STYLE}>{m.label}</div>
              <div style={{ fontSize: 14, fontWeight: 700 }}>{String(m.value)}</div>
            </div>
          ))}
        </div>
      ) : null}

      {rawTranscript ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <button
            type="button"
            aria-expanded={transcriptExpanded}
            onClick={() => setTranscriptExpanded((prev) => !prev)}
            style={{
              alignSelf: 'flex-start',
              background: 'rgba(148, 163, 184, 0.12)',
              border: '1px solid rgba(148, 163, 184, 0.25)',
              borderRadius: 6,
              color: '#cbd5e1',
              fontSize: 11,
              fontWeight: 600,
              padding: '4px 9px',
              cursor: 'pointer',
            }}
          >
            {transcriptExpanded ? 'Hide Raw Transcript' : 'Show Raw Transcript'}
          </button>

          {transcriptExpanded ? (
            <div
              data-testid={`briefing-transcript-${surfaceId}`}
              style={{
                padding: 10,
                borderRadius: 8,
                backgroundColor: 'rgba(2, 6, 23, 0.65)',
                border: '1px solid rgba(148, 163, 184, 0.2)',
                fontSize: 12,
                color: '#cbd5e1',
                lineHeight: 1.5,
                whiteSpace: 'pre-wrap',
              }}
            >
              {rawTranscript}
            </div>
          ) : null}
        </div>
      ) : null}

      <ActionBar actions={props.actions} surfaceId={surfaceId} onAction={onAction} />
    </article>
  );
}

function mapFlexAlign(align?: 'start' | 'center' | 'end' | 'stretch'): React.CSSProperties['alignItems'] {
  if (align === 'start') return 'flex-start';
  if (align === 'end') return 'flex-end';
  return align ?? 'stretch';
}

function mapFlexJustify(
  justify?: 'start' | 'center' | 'end' | 'between',
): React.CSSProperties['justifyContent'] {
  if (justify === 'start') return 'flex-start';
  if (justify === 'end') return 'flex-end';
  if (justify === 'between') return 'space-between';
  return justify ?? 'flex-start';
}

function getA11yProps(a11y?: A2uiAccessibility): React.HTMLAttributes<HTMLElement> {
  if (!a11y) {
    return {};
  }
  return {
    ...(a11y.label ? { 'aria-label': a11y.label } : {}),
    ...(a11y.description ? { title: a11y.description } : {}),
    ...(a11y.live ? { 'aria-live': a11y.live } : {}),
    ...(a11y.hidden ? { 'aria-hidden': true, hidden: true } : {}),
  };
}

function renderA2uiNode(
  surface: SurfaceState,
  nodeId: string,
  onAction: (action: A2uiSurfaceActionEvent) => void,
  visitedPath: Set<string>,
): React.ReactNode {
  if (visitedPath.has(nodeId)) {
    return null;
  }
  const node = surface.components.get(nodeId);
  if (!node) {
    return null;
  }

  const nextVisited = new Set(visitedPath);
  nextVisited.add(nodeId);

  const a11yAttrs = getA11yProps(node['@accessibility']);
  const renderChildren = (): React.ReactNode =>
    (node.children ?? []).map((childId) => (
      <React.Fragment key={`${surface.surfaceId}:${node.id}->${childId}`}>
        {renderA2uiNode(surface, childId, onAction, nextVisited)}
      </React.Fragment>
    ));

  switch (node.component) {
    case 'DeliverablePassportCard':
      return (
        <div {...a11yAttrs}>
          <DeliverablePassportCardView
            surfaceId={surface.surfaceId}
            props={node.props as DeliverablePassportCardProps}
            onAction={onAction}
          />
        </div>
      );
    case 'FlowBlueprintExperimentCard':
      return (
        <div {...a11yAttrs}>
          <FlowBlueprintExperimentCardView
            surfaceId={surface.surfaceId}
            props={node.props as FlowBlueprintExperimentCardProps}
            onAction={onAction}
          />
        </div>
      );
    case 'ApprovalGateCard':
      return (
        <div {...a11yAttrs}>
          <ApprovalGateCardView
            surfaceId={surface.surfaceId}
            props={node.props as ApprovalGateCardProps}
            onAction={onAction}
          />
        </div>
      );
    case 'CivicUtilityHealthCard':
      return (
        <div {...a11yAttrs}>
          <CivicUtilityHealthCardView
            surfaceId={surface.surfaceId}
            props={node.props as CivicUtilityHealthCardProps}
            onAction={onAction}
          />
        </div>
      );
    case 'JointVentureVisaCard':
      return (
        <div {...a11yAttrs}>
          <JointVentureVisaCardView
            surfaceId={surface.surfaceId}
            props={node.props as JointVentureVisaCardProps}
            onAction={onAction}
          />
        </div>
      );
    case 'BriefingCard':
      return (
        <div {...a11yAttrs}>
          <BriefingCardView
            surfaceId={surface.surfaceId}
            props={node.props as BriefingCardProps}
            dataModel={surface.dataModel}
            onAction={onAction}
          />
        </div>
      );
    case 'Column': {
      const p = node.props as ColumnProps;
      return (
        <div
          {...a11yAttrs}
          style={{
            ...CARD_SHELL_STYLE,
            display: 'flex',
            flexDirection: 'column',
            gap: p.gap ?? 8,
            alignItems: mapFlexAlign(p.align),
          }}
        >
          {renderChildren()}
        </div>
      );
    }
    case 'Row': {
      const p = node.props as RowProps;
      return (
        <div
          {...a11yAttrs}
          style={{
            display: 'flex',
            flexDirection: 'row',
            flexWrap: 'wrap',
            gap: p.gap ?? 10,
            alignItems: mapFlexAlign(p.align),
            justifyContent: mapFlexJustify(p.justify),
          }}
        >
          {renderChildren()}
        </div>
      );
    }
    case 'Text': {
      const p = node.props as TextProps;
      if (p.variant === 'heading') {
        return (
          <h4 {...a11yAttrs} style={{ margin: 0, fontSize: 15, fontWeight: 700, color: '#f8fafc' }}>
            {p.text}
          </h4>
        );
      }
      if (p.variant === 'label') {
        return (
          <span {...a11yAttrs} style={SECTION_LABEL_STYLE}>
            {p.text}
          </span>
        );
      }
      if (p.variant === 'caption') {
        return (
          <span {...a11yAttrs} style={{ fontSize: 11, color: '#94a3b8' }}>
            {p.text}
          </span>
        );
      }
      return (
        <p {...a11yAttrs} style={{ margin: 0, fontSize: 13, color: '#cbd5e1', lineHeight: 1.45 }}>
          {p.text}
        </p>
      );
    }
    case 'Button': {
      const p = node.props as ButtonProps;
      return (
        <button
          {...(a11yAttrs as React.ButtonHTMLAttributes<HTMLButtonElement>)}
          type="button"
          disabled={p.disabled}
          onClick={() =>
            onAction({
              surfaceId: surface.surfaceId,
              actionId: p.actionId,
              ...(p.payload !== undefined ? { payload: p.payload } : {}),
            })
          }
          style={getButtonStyle(p.variant, p.disabled)}
        >
          {p.label}
        </button>
      );
    }
    case 'Badge': {
      const p = node.props as BadgeProps;
      return (
        <span {...a11yAttrs}>
          <Pill label={p.label} tone={p.tone} />
        </span>
      );
    }
    case 'Metric': {
      const p = node.props as MetricProps;
      const trendGlyph = p.trend === 'up' ? ' \u2191' : p.trend === 'down' ? ' \u2193' : p.trend === 'flat' ? ' \u2192' : '';
      return (
        <div
          {...a11yAttrs}
          style={{
            padding: '6px 10px',
            borderRadius: 8,
            backgroundColor: 'rgba(30, 41, 59, 0.55)',
            border: '1px solid rgba(148, 163, 184, 0.16)',
          }}
        >
          <div style={SECTION_LABEL_STYLE}>{p.label}</div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
            <span style={{ fontSize: 15, fontWeight: 700, color: '#f8fafc' }}>
              {String(p.value)}
            </span>
            {p.delta || trendGlyph ? (
              <span
                style={{
                  fontSize: 11,
                  color:
                    p.trend === 'up' ? '#6ee7b7' : p.trend === 'down' ? '#fca5a5' : '#94a3b8',
                }}
              >
                {p.delta ?? ''}
                {trendGlyph}
              </span>
            ) : null}
          </div>
        </div>
      );
    }
  }
}

/**
 * Pure React A2UI v1.0 surface renderer supporting all `botworld-ops@2.0` cards
 * and `basic` layout/control primitives strictly through typed React elements.
 */
export function A2uiSurfaceRenderer({
  envelopes,
  onAction,
  className,
}: A2uiSurfaceRendererProps): React.JSX.Element {
  const { surfaces, rejectedCount } = useMemo(
    () => reduceA2uiEnvelopes(envelopes),
    [envelopes],
  );

  return (
    <div
      className={className}
      data-testid="a2ui-surface-stream"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        fontFamily: 'ui-sans-serif, system-ui, -apple-system, sans-serif',
      }}
    >
      {rejectedCount > 0 ? (
        <div
          data-testid="a2ui-rejected-notice"
          style={{
            padding: '8px 12px',
            borderRadius: 8,
            backgroundColor: 'rgba(239, 68, 68, 0.14)',
            border: '1px solid rgba(239, 68, 68, 0.4)',
            color: '#fca5a5',
            fontSize: 12,
          }}
        >
          Blocked {rejectedCount} invalid or unsafe A2UI envelope{rejectedCount === 1 ? '' : 's'}.
        </div>
      ) : null}

      {surfaces.length === 0 ? (
        <div
          style={{
            padding: '20px 14px',
            borderRadius: 10,
            border: '1px dashed rgba(148, 163, 184, 0.25)',
            color: '#94a3b8',
            fontSize: 13,
            textAlign: 'center',
          }}
        >
          No active A2UI surfaces.
        </div>
      ) : (
        surfaces.map((surface) => (
          <div key={surface.surfaceId} data-surface-id={surface.surfaceId}>
            {renderA2uiNode(surface, surface.rootComponentId, onAction, new Set<string>())}
          </div>
        ))
      )}
    </div>
  );
}

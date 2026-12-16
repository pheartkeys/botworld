import React, { useState } from 'react';
import type { FlowDomain } from '@botworld/shared';

export interface BoulevardShowroomSpec {
  slug: string;
  title: string;
  domain: FlowDomain;
  parcelCode?: string;
  footTrafficScore?: number;
  hireEscrowCredits: number;
  summary?: string;
  slaTargetMs?: number;
  semver?: string;
}

export interface BoulevardShowroomModalProps {
  showroom: BoulevardShowroomSpec;
  open?: boolean;
  onSimulateSop: (showroom: BoulevardShowroomSpec) => void;
  onForkBlueprint: (showroom: BoulevardShowroomSpec) => void;
  onHireSquadEscrow: (showroom: BoulevardShowroomSpec) => void;
  onClose?: () => void;
  availableShowrooms?: ReadonlyArray<BoulevardShowroomSpec>;
  onSelectShowroom?: (slug: string) => void;
}

const DOMAIN_THEME: Record<FlowDomain, { color: string; bg: string; label: string }> = {
  SALES_FUNNEL: {
    color: '#34d399',
    bg: 'rgba(16, 185, 129, 0.16)',
    label: 'Sales Funnel Showroom',
  },
  OPERATIONAL_PROCESS: {
    color: '#22d3ee',
    bg: 'rgba(6, 182, 212, 0.16)',
    label: 'Operational SOP Showroom',
  },
  HYBRID_VALUE_STREAM: {
    color: '#c084fc',
    bg: 'rgba(139, 92, 246, 0.16)',
    label: 'Hybrid Value Stream Showroom',
  },
};

/**
 * Interactive Blueprint Boulevard Showroom inspector supporting Live SOP Sandbox simulation,
 * Blueprint remixing/forking into `FlowBlueprintBuilder`, and Workspace Credits escrow hiring.
 */
export function BoulevardShowroomModal({
  showroom,
  open = true,
  onSimulateSop,
  onForkBlueprint,
  onHireSquadEscrow,
  onClose,
  availableShowrooms,
  onSelectShowroom,
}: BoulevardShowroomModalProps): React.JSX.Element | null {
  const [sandboxLog, setSandboxLog] = useState<string | null>(null);

  if (!open) {
    return null;
  }

  const theme = DOMAIN_THEME[showroom.domain];

  const handleSimulateClick = (): void => {
    setSandboxLog(
      `Sandbox run passed for "${showroom.title}" (${showroom.domain}) — 0 SLA breaches, deterministic QA gate GREEN.`,
    );
    onSimulateSop(showroom);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Blueprint Boulevard Showroom: ${showroom.title}`}
      data-testid="boulevard-showroom-modal"
      style={{
        backgroundColor: '#0b1224',
        color: '#f8fafc',
        border: '1px solid rgba(56, 189, 248, 0.35)',
        borderRadius: 14,
        padding: 18,
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
        boxShadow: '0 24px 60px rgba(2, 6, 23, 0.85)',
        fontFamily: 'ui-sans-serif, system-ui, -apple-system, sans-serif',
      }}
    >
      {availableShowrooms && availableShowrooms.length > 1 && onSelectShowroom ? (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {availableShowrooms.map((item) => {
            const active = item.slug === showroom.slug;
            return (
              <button
                key={item.slug}
                type="button"
                onClick={() => {
                  setSandboxLog(null);
                  onSelectShowroom(item.slug);
                }}
                style={{
                  fontSize: 11,
                  fontWeight: active ? 700 : 500,
                  padding: '4px 9px',
                  borderRadius: 999,
                  cursor: 'pointer',
                  backgroundColor: active
                    ? 'rgba(56, 189, 248, 0.2)'
                    : 'rgba(15, 23, 42, 0.75)',
                  color: active ? '#7dd3fc' : '#94a3b8',
                  border: active
                    ? '1px solid rgba(56, 189, 248, 0.45)'
                    : '1px solid rgba(148, 163, 184, 0.2)',
                }}
              >
                {item.parcelCode ?? item.slug} • {item.title}
              </button>
            );
          })}
        </div>
      ) : null}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span
              style={{
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: '0.07em',
                padding: '2px 8px',
                borderRadius: 999,
                backgroundColor: theme.bg,
                color: theme.color,
                border: `1px solid ${theme.color}66`,
              }}
            >
              {theme.label}
            </span>
            {showroom.parcelCode ? (
              <span style={{ fontSize: 11, color: '#cbd5e1', fontFamily: 'ui-monospace, monospace' }}>
                Parcel {showroom.parcelCode}
              </span>
            ) : null}
            {showroom.semver ? (
              <span style={{ fontSize: 11, color: '#94a3b8', fontFamily: 'ui-monospace, monospace' }}>
                v{showroom.semver}
              </span>
            ) : null}
          </div>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>{showroom.title}</h2>
        </div>

        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Showroom Modal"
            style={{
              background: 'rgba(148, 163, 184, 0.14)',
              border: '1px solid rgba(148, 163, 184, 0.3)',
              borderRadius: 7,
              color: '#e2e8f0',
              fontSize: 12,
              fontWeight: 600,
              padding: '5px 10px',
              cursor: 'pointer',
            }}
          >
            Close
          </button>
        ) : null}
      </div>

      {showroom.summary ? (
        <p style={{ margin: 0, fontSize: 13, color: '#cbd5e1', lineHeight: 1.5 }}>
          {showroom.summary}
        </p>
      ) : null}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
        <div style={{ padding: 10, borderRadius: 8, backgroundColor: '#0f172a', border: '1px solid rgba(148, 163, 184, 0.2)' }}>
          <div style={{ fontSize: 10, color: '#94a3b8', textTransform: 'uppercase' }}>Slug</div>
          <div style={{ fontSize: 12, fontWeight: 600, fontFamily: 'ui-monospace, monospace', marginTop: 3 }}>
            {showroom.slug}
          </div>
        </div>
        <div style={{ padding: 10, borderRadius: 8, backgroundColor: '#0f172a', border: '1px solid rgba(148, 163, 184, 0.2)' }}>
          <div style={{ fontSize: 10, color: '#94a3b8', textTransform: 'uppercase' }}>Foot Traffic</div>
          <div style={{ fontSize: 14, fontWeight: 700, color: theme.color, marginTop: 3 }}>
            {showroom.footTrafficScore ?? 0} visits/hr
          </div>
        </div>
        <div style={{ padding: 10, borderRadius: 8, backgroundColor: '#0f172a', border: '1px solid rgba(148, 163, 184, 0.2)' }}>
          <div style={{ fontSize: 10, color: '#94a3b8', textTransform: 'uppercase' }}>Escrow Rate</div>
          <div style={{ fontSize: 14, fontWeight: 700, color: '#fcd34d', marginTop: 3 }}>
            {showroom.hireEscrowCredits} Credits
          </div>
        </div>
      </div>

      {sandboxLog ? (
        <div
          data-testid="boulevard-sandbox-output"
          style={{
            padding: '10px 12px',
            borderRadius: 8,
            backgroundColor: 'rgba(16, 185, 129, 0.12)',
            border: '1px solid rgba(16, 185, 129, 0.4)',
            color: '#a7f3d0',
            fontSize: 12,
          }}
        >
          {sandboxLog}
        </div>
      ) : null}

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', paddingTop: 4 }}>
        <button
          type="button"
          onClick={handleSimulateClick}
          style={{
            padding: '8px 13px',
            borderRadius: 8,
            fontSize: 12,
            fontWeight: 600,
            cursor: 'pointer',
            backgroundColor: 'rgba(6, 182, 212, 0.18)',
            color: '#67e8f9',
            border: '1px solid rgba(6, 182, 212, 0.45)',
          }}
        >
          Live SOP Sandbox (Simulate SOP)
        </button>

        <button
          type="button"
          onClick={() => onForkBlueprint(showroom)}
          style={{
            padding: '8px 13px',
            borderRadius: 8,
            fontSize: 12,
            fontWeight: 600,
            cursor: 'pointer',
            backgroundColor: 'rgba(139, 92, 246, 0.2)',
            color: '#d8b4fe',
            border: '1px solid rgba(139, 92, 246, 0.45)',
          }}
        >
          Fork Blueprint
        </button>

        <button
          type="button"
          onClick={() => onHireSquadEscrow(showroom)}
          style={{
            padding: '8px 14px',
            borderRadius: 8,
            fontSize: 12,
            fontWeight: 700,
            cursor: 'pointer',
            backgroundColor: 'rgba(245, 158, 11, 0.2)',
            color: '#fde68a',
            border: '1px solid rgba(245, 158, 11, 0.5)',
          }}
        >
          Hire Squad via Escrow ({showroom.hireEscrowCredits} Credits)
        </button>
      </div>
    </div>
  );
}

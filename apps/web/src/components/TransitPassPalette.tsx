import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { VerticalStratum } from '@botworld/shared';

export type TransitJumpTargetKind = 'ZONE' | 'AMENITY' | 'CITIZEN' | 'DELIVERABLE' | 'SHARD';

export interface TransitJumpTarget {
  id: string;
  kind: TransitJumpTargetKind;
  label: string;
  subtitle?: string;
  stratum?: VerticalStratum;
  coords?: { x: number; y?: number; z: number };
  isBottlenecked?: boolean;
  queueWaitMs?: number;
  keywords?: ReadonlyArray<string>;
}

export interface TransitPassPaletteProps {
  open: boolean;
  items: ReadonlyArray<TransitJumpTarget>;
  onSelect: (target: TransitJumpTarget) => void;
  onClose?: () => void;
  placeholder?: string;
}

const KIND_BADGE_COLORS: Record<
  TransitJumpTargetKind,
  { background: string; color: string; border: string }
> = {
  ZONE: {
    background: 'rgba(129, 140, 248, 0.16)',
    color: '#a5b4fc',
    border: 'rgba(129, 140, 248, 0.35)',
  },
  AMENITY: {
    background: 'rgba(52, 211, 153, 0.16)',
    color: '#6ee7b7',
    border: 'rgba(52, 211, 153, 0.35)',
  },
  CITIZEN: {
    background: 'rgba(192, 132, 252, 0.16)',
    color: '#d8b4fe',
    border: 'rgba(192, 132, 252, 0.35)',
  },
  DELIVERABLE: {
    background: 'rgba(56, 189, 248, 0.16)',
    color: '#7dd3fc',
    border: 'rgba(56, 189, 248, 0.35)',
  },
  SHARD: {
    background: 'rgba(14, 165, 233, 0.16)',
    color: '#38bdf8',
    border: 'rgba(14, 165, 233, 0.35)',
  },
};

function matchesQuery(item: TransitJumpTarget, normalizedQuery: string): boolean {
  if (!normalizedQuery) {
    return true;
  }
  const haystack = [
    item.label,
    item.id,
    item.kind,
    item.subtitle ?? '',
    item.stratum ?? '',
    ...(item.keywords ?? []),
  ]
    .join(' ')
    .toLowerCase();

  return haystack.includes(normalizedQuery);
}

/**
 * `Cmd+K` zero-walk-tax Transit Pass modal allowing human operators to filter and
 * fast-travel directly to civic zones, social amenities, citizens, or bottlenecked `DLV-*` capsules.
 */
export function TransitPassPalette({
  open,
  items,
  onSelect,
  onClose,
  placeholder = 'Jump to zone, citizen, or DLV-* capsule...',
}: TransitPassPaletteProps): React.JSX.Element | null {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listboxId = useId();

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      inputRef.current?.focus();
    }
  }, [open]);

  const filteredItems = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return items.filter((item) => matchesQuery(item, normalized));
  }, [items, query]);

  useEffect(() => {
    if (filteredItems.length === 0) {
      setActiveIndex(0);
    } else if (activeIndex >= filteredItems.length) {
      setActiveIndex(filteredItems.length - 1);
    }
  }, [filteredItems.length, activeIndex]);

  if (!open) {
    return null;
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose?.();
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (filteredItems.length > 0) {
        setActiveIndex((prev) => (prev + 1) % filteredItems.length);
      }
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (filteredItems.length > 0) {
        setActiveIndex((prev) => (prev - 1 + filteredItems.length) % filteredItems.length);
      }
      return;
    }

    if (event.key === 'Enter') {
      const selected = filteredItems[activeIndex];
      if (selected) {
        event.preventDefault();
        onSelect(selected);
      }
    }
  };

  const activeOptionId =
    filteredItems[activeIndex] !== undefined
      ? `${listboxId}-option-${activeIndex}`
      : undefined;

  return (
    <div
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose?.();
        }
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 50,
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        paddingTop: '10vh',
        backgroundColor: 'rgba(2, 6, 23, 0.72)',
        backdropFilter: 'blur(6px)',
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Transit Pass Fast-Travel"
        onKeyDown={handleKeyDown}
        style={{
          width: 'min(620px, 92vw)',
          borderRadius: 14,
          backgroundColor: '#0f172a',
          color: '#f8fafc',
          border: '1px solid rgba(148, 163, 184, 0.28)',
          boxShadow: '0 24px 64px rgba(2, 6, 23, 0.75)',
          overflow: 'hidden',
          fontFamily: 'ui-sans-serif, system-ui, -apple-system, sans-serif',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '12px 14px',
            borderBottom: '1px solid rgba(148, 163, 184, 0.18)',
          }}
        >
          <span
            style={{
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: '0.06em',
              padding: '3px 7px',
              borderRadius: 6,
              backgroundColor: 'rgba(56, 189, 248, 0.16)',
              color: '#38bdf8',
              border: '1px solid rgba(56, 189, 248, 0.35)',
              whiteSpace: 'nowrap',
            }}
          >
            TRANSIT PASS
          </span>
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={true}
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            placeholder={placeholder}
            style={{
              flex: 1,
              background: 'transparent',
              border: 'none',
              outline: 'none',
              color: '#f8fafc',
              fontSize: 14,
            }}
          />
          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Transit Pass"
              style={{
                background: 'rgba(148, 163, 184, 0.12)',
                border: '1px solid rgba(148, 163, 184, 0.25)',
                borderRadius: 6,
                color: '#cbd5e1',
                fontSize: 11,
                padding: '3px 8px',
                cursor: 'pointer',
              }}
            >
              ESC
            </button>
          ) : null}
        </div>

        <div
          id={listboxId}
          role="listbox"
          aria-label="Transit Destinations"
          style={{
            maxHeight: '340px',
            overflowY: 'auto',
            padding: 8,
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
          }}
        >
          {filteredItems.length === 0 ? (
            <div
              style={{
                padding: '20px 12px',
                textAlign: 'center',
                color: '#94a3b8',
                fontSize: 13,
              }}
            >
              No matching transit targets.
            </div>
          ) : (
            filteredItems.map((item, idx) => {
              const isActive = idx === activeIndex;
              const isBottleneck = Boolean(item.isBottlenecked || (item.queueWaitMs ?? 0) > 0);
              const badgeStyle = KIND_BADGE_COLORS[item.kind];

              return (
                <button
                  key={`${item.kind}:${item.id}:${idx}`}
                  id={`${listboxId}-option-${idx}`}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => onSelect(item)}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '10px 12px',
                    borderRadius: 8,
                    textAlign: 'left',
                    cursor: 'pointer',
                    color: '#f8fafc',
                    backgroundColor: isActive
                      ? isBottleneck
                        ? 'rgba(245, 158, 11, 0.16)'
                        : 'rgba(56, 189, 248, 0.14)'
                      : 'transparent',
                    border: isActive
                      ? isBottleneck
                        ? '1px solid rgba(245, 158, 11, 0.5)'
                        : '1px solid rgba(56, 189, 248, 0.45)'
                      : '1px solid transparent',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 700,
                        letterSpacing: '0.05em',
                        padding: '2px 6px',
                        borderRadius: 5,
                        backgroundColor: badgeStyle.background,
                        color: badgeStyle.color,
                        border: `1px solid ${badgeStyle.border}`,
                        flexShrink: 0,
                      }}
                    >
                      {item.kind}
                    </span>
                    <span
                      style={{
                        fontSize: 14,
                        fontWeight: 500,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {item.label}
                    </span>
                    {item.subtitle ? (
                      <span style={{ fontSize: 12, color: '#94a3b8', flexShrink: 0 }}>
                        {item.subtitle}
                      </span>
                    ) : null}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    {isBottleneck ? (
                      <span
                        style={{
                          fontSize: 10,
                          fontWeight: 700,
                          padding: '2px 6px',
                          borderRadius: 5,
                          backgroundColor: 'rgba(245, 158, 11, 0.2)',
                          color: '#fbbf24',
                          border: '1px solid rgba(245, 158, 11, 0.45)',
                        }}
                      >
                        BOTTLENECK
                      </span>
                    ) : null}
                    {item.stratum ? (
                      <span
                        style={{
                          fontSize: 11,
                          color: '#94a3b8',
                          fontFamily: 'ui-monospace, monospace',
                        }}
                      >
                        {item.stratum}
                      </span>
                    ) : null}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            padding: '8px 14px',
            borderTop: '1px solid rgba(148, 163, 184, 0.14)',
            fontSize: 11,
            color: '#64748b',
          }}
        >
          <span>Up/Down to navigate • Enter to teleport</span>
          <span>Zero-walk-tax direct jump</span>
        </div>
      </div>
    </div>
  );
}

import React, { useState } from 'react';
import {
  CIVIC_PROPOSAL_CATEGORIES,
  type BotWorkVisa,
  type CivicProposal,
  type CivicProposalCategory,
} from '@botworld/shared';

export interface CityHallCreditsBalance {
  availableUnits: number;
  heldEscrowUnits: number;
}

export interface CityHallTreatyDrawerProps {
  open: boolean;
  creditsBalance: CityHallCreditsBalance;
  visas: ReadonlyArray<BotWorkVisa>;
  proposals: ReadonlyArray<CivicProposal>;
  onVote: (proposalId: string, choice: 'FOR' | 'AGAINST') => void;
  onRevokeVisa: (visaId: string) => void;
  onClose?: () => void;
  voteTallies?: Readonly<Record<string, { forVotes: number; againstVotes: number }>>;
  onSubmitProposal?: (input: {
    title: string;
    description: string;
    category: CivicProposalCategory;
  }) => void;
}

function formatCredits(units: number): string {
  return `${Math.max(0, Math.round(units)).toLocaleString('en-US')} Credits`;
}

/**
 * Slide-over City Hall & Joint-Venture Treaty drawer displaying double-entry Workspace
 * Credits balances (Available + Held Escrow), active/revoked `BotWorkVisa` passes,
 * and sybil-safe City Hall civic proposals with FOR/AGAINST voting.
 */
export function CityHallTreatyDrawer({
  open,
  creditsBalance,
  visas,
  proposals,
  onVote,
  onRevokeVisa,
  onClose,
  voteTallies,
  onSubmitProposal,
}: CityHallTreatyDrawerProps): React.JSX.Element | null {
  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newCategory, setNewCategory] = useState<CivicProposalCategory>('AMENITY_UPGRADE');

  if (!open) {
    return null;
  }

  const handleProposalSubmit = (event: React.FormEvent): void => {
    event.preventDefault();
    const title = newTitle.trim();
    const description = newDesc.trim();
    if (!title || !description || !onSubmitProposal) {
      return;
    }
    onSubmitProposal({ title, description, category: newCategory });
    setNewTitle('');
    setNewDesc('');
  };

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
        zIndex: 45,
        display: 'flex',
        justifyContent: 'flex-end',
        backgroundColor: 'rgba(2, 6, 23, 0.7)',
        backdropFilter: 'blur(4px)',
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="City Hall & Treaties Drawer"
        data-testid="city-hall-treaty-drawer"
        style={{
          width: 'min(520px, 94vw)',
          height: '100%',
          backgroundColor: '#0b1224',
          color: '#f8fafc',
          borderLeft: '1px solid rgba(56, 189, 248, 0.28)',
          boxShadow: '-16px 0 48px rgba(2, 6, 23, 0.8)',
          display: 'flex',
          flexDirection: 'column',
          fontFamily: 'ui-sans-serif, system-ui, -apple-system, sans-serif',
        }}
      >
        {/* Header */}
        <header
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '14px 18px',
            borderBottom: '1px solid rgba(148, 163, 184, 0.2)',
          }}
        >
          <div>
            <div
              style={{
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
                color: '#14b8a6',
              }}
            >
              BotWorld Civic Governance
            </div>
            <h2 style={{ margin: '2px 0 0', fontSize: 16, fontWeight: 700 }}>
              City Hall & Joint-Venture Treaties
            </h2>
          </div>
          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close City Hall Drawer"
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
        </header>

        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: 18,
            display: 'flex',
            flexDirection: 'column',
            gap: 20,
          }}
        >
          {/* Workspace Credits & Escrow Ledger */}
          <section aria-label="Workspace Credits Ledger">
            <div
              style={{
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
                color: '#94a3b8',
                marginBottom: 8,
              }}
            >
              Workspace Credits Escrow Ledger
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
              <div
                style={{
                  padding: 12,
                  borderRadius: 10,
                  backgroundColor: 'rgba(16, 185, 129, 0.1)',
                  border: '1px solid rgba(16, 185, 129, 0.32)',
                }}
              >
                <div style={{ fontSize: 11, color: '#94a3b8' }}>Available Balance</div>
                <div
                  data-testid="credits-available-balance"
                  style={{ fontSize: 18, fontWeight: 700, color: '#6ee7b7', marginTop: 4 }}
                >
                  {formatCredits(creditsBalance.availableUnits)}
                </div>
              </div>
              <div
                style={{
                  padding: 12,
                  borderRadius: 10,
                  backgroundColor: 'rgba(245, 158, 11, 0.1)',
                  border: '1px solid rgba(245, 158, 11, 0.35)',
                }}
              >
                <div style={{ fontSize: 11, color: '#94a3b8' }}>Held in Escrow</div>
                <div
                  data-testid="credits-escrow-balance"
                  style={{ fontSize: 18, fontWeight: 700, color: '#fcd34d', marginTop: 4 }}
                >
                  {formatCredits(creditsBalance.heldEscrowUnits)}
                </div>
              </div>
            </div>
          </section>

          {/* Joint Venture Work Visas */}
          <section aria-label="Active Work Visas">
            <div
              style={{
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
                color: '#94a3b8',
                marginBottom: 8,
              }}
            >
              Joint Venture Work Visas ({visas.length})
            </div>
            {visas.length === 0 ? (
              <div
                style={{
                  padding: 12,
                  borderRadius: 10,
                  border: '1px dashed rgba(148, 163, 184, 0.25)',
                  color: '#94a3b8',
                  fontSize: 12,
                }}
              >
                No Joint-Venture work visas issued in this workspace.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {visas.map((visa) => {
                  const isActive = visa.status === 'ACTIVE';
                  return (
                    <article
                      key={visa.id}
                      data-testid={`drawer-visa-${visa.id}`}
                      style={{
                        padding: 12,
                        borderRadius: 10,
                        backgroundColor: 'rgba(15, 23, 42, 0.85)',
                        border: isActive
                          ? '1px solid rgba(20, 184, 166, 0.45)'
                          : '1px solid rgba(148, 163, 184, 0.2)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 8,
                          flexWrap: 'wrap',
                        }}
                      >
                        <strong style={{ fontSize: 13, color: '#f8fafc' }}>
                          {visa.botOccupantId}
                        </strong>
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 700,
                            padding: '2px 7px',
                            borderRadius: 999,
                            backgroundColor: isActive
                              ? 'rgba(20, 184, 166, 0.18)'
                              : 'rgba(239, 68, 68, 0.18)',
                            color: isActive ? '#5eead4' : '#fca5a5',
                            border: isActive
                              ? '1px solid rgba(20, 184, 166, 0.45)'
                              : '1px solid rgba(239, 68, 68, 0.4)',
                          }}
                        >
                          {visa.status}
                        </span>
                      </div>

                      <div style={{ fontSize: 12, color: '#cbd5e1' }}>
                        Host: <strong>{visa.hostWorkspaceId}</strong> • Home:{' '}
                        <strong>{visa.homeWorkspaceId}</strong>
                      </div>

                      {visa.allowedDeliverableCodes.length > 0 ? (
                        <div style={{ fontSize: 11, color: '#94a3b8' }}>
                          Deliverables: {visa.allowedDeliverableCodes.join(', ')}
                        </div>
                      ) : null}

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 11, color: '#64748b' }}>
                          Expires {new Date(visa.expiresAtMs).toISOString()}
                        </span>
                        <button
                          type="button"
                          disabled={!isActive}
                          onClick={() => onRevokeVisa(visa.id)}
                          style={{
                            borderRadius: 7,
                            padding: '5px 10px',
                            fontSize: 11,
                            fontWeight: 600,
                            cursor: isActive ? 'pointer' : 'not-allowed',
                            opacity: isActive ? 1 : 0.45,
                            backgroundColor: 'rgba(239, 68, 68, 0.18)',
                            color: '#fca5a5',
                            border: '1px solid rgba(239, 68, 68, 0.45)',
                          }}
                        >
                          Revoke Work Visa
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {/* City Hall Governance Proposals */}
          <section aria-label="City Hall Proposals">
            <div
              style={{
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
                color: '#94a3b8',
                marginBottom: 8,
              }}
            >
              City Hall Ballots ({proposals.length})
            </div>

            {onSubmitProposal ? (
              <form
                onSubmit={handleProposalSubmit}
                style={{
                  padding: 10,
                  marginBottom: 12,
                  borderRadius: 10,
                  backgroundColor: 'rgba(15, 23, 42, 0.65)',
                  border: '1px solid rgba(148, 163, 184, 0.2)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    type="text"
                    aria-label="Proposal Title"
                    placeholder="New civic proposal title..."
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    style={{
                      flex: 1,
                      padding: '6px 9px',
                      borderRadius: 6,
                      border: '1px solid rgba(148, 163, 184, 0.3)',
                      backgroundColor: '#020617',
                      color: '#f8fafc',
                      fontSize: 12,
                    }}
                  />
                  <select
                    aria-label="Proposal Category"
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value as CivicProposalCategory)}
                    style={{
                      padding: '6px 8px',
                      borderRadius: 6,
                      border: '1px solid rgba(148, 163, 184, 0.3)',
                      backgroundColor: '#020617',
                      color: '#f8fafc',
                      fontSize: 11,
                    }}
                  >
                    {CIVIC_PROPOSAL_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    type="text"
                    aria-label="Proposal Description"
                    placeholder="Expected throughput, SLA, or amenity impact..."
                    value={newDesc}
                    onChange={(e) => setNewDesc(e.target.value)}
                    style={{
                      flex: 1,
                      padding: '6px 9px',
                      borderRadius: 6,
                      border: '1px solid rgba(148, 163, 184, 0.3)',
                      backgroundColor: '#020617',
                      color: '#f8fafc',
                      fontSize: 12,
                    }}
                  />
                  <button
                    type="submit"
                    style={{
                      padding: '6px 11px',
                      borderRadius: 6,
                      backgroundColor: 'rgba(56, 189, 248, 0.2)',
                      color: '#7dd3fc',
                      border: '1px solid rgba(56, 189, 248, 0.45)',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Propose
                  </button>
                </div>
              </form>
            ) : null}

            {proposals.length === 0 ? (
              <div
                style={{
                  padding: 12,
                  borderRadius: 10,
                  border: '1px dashed rgba(148, 163, 184, 0.25)',
                  color: '#94a3b8',
                  fontSize: 12,
                }}
              >
                No open City Hall ballots right now.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {proposals.map((prop) => {
                  const isOpen = prop.status === 'OPEN';
                  const tally = voteTallies?.[prop.id];
                  return (
                    <article
                      key={prop.id}
                      data-testid={`proposal-${prop.id}`}
                      style={{
                        padding: 12,
                        borderRadius: 10,
                        backgroundColor: 'rgba(15, 23, 42, 0.85)',
                        border: '1px solid rgba(148, 163, 184, 0.22)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 8,
                          flexWrap: 'wrap',
                        }}
                      >
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 700,
                            padding: '2px 7px',
                            borderRadius: 999,
                            backgroundColor: 'rgba(129, 140, 248, 0.18)',
                            color: '#a5b4fc',
                            border: '1px solid rgba(129, 140, 248, 0.4)',
                          }}
                        >
                          {prop.category}
                        </span>
                        <span style={{ fontSize: 11, color: '#94a3b8' }}>
                          {prop.status} • by {prop.proposerOccupantId} ({prop.proposerKind})
                        </span>
                      </div>

                      <h3 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>{prop.title}</h3>
                      <p style={{ margin: 0, fontSize: 12, color: '#cbd5e1', lineHeight: 1.45 }}>
                        {prop.description}
                      </p>

                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 8,
                          flexWrap: 'wrap',
                        }}
                      >
                        <div style={{ display: 'flex', gap: 8 }}>
                          <button
                            type="button"
                            disabled={!isOpen}
                            onClick={() => onVote(prop.id, 'FOR')}
                            style={{
                              borderRadius: 7,
                              padding: '5px 11px',
                              fontSize: 12,
                              fontWeight: 600,
                              cursor: isOpen ? 'pointer' : 'not-allowed',
                              opacity: isOpen ? 1 : 0.45,
                              backgroundColor: 'rgba(16, 185, 129, 0.2)',
                              color: '#6ee7b7',
                              border: '1px solid rgba(16, 185, 129, 0.45)',
                            }}
                          >
                            Vote For
                          </button>
                          <button
                            type="button"
                            disabled={!isOpen}
                            onClick={() => onVote(prop.id, 'AGAINST')}
                            style={{
                              borderRadius: 7,
                              padding: '5px 11px',
                              fontSize: 12,
                              fontWeight: 600,
                              cursor: isOpen ? 'pointer' : 'not-allowed',
                              opacity: isOpen ? 1 : 0.45,
                              backgroundColor: 'rgba(239, 68, 68, 0.16)',
                              color: '#fca5a5',
                              border: '1px solid rgba(239, 68, 68, 0.4)',
                            }}
                          >
                            Vote Against
                          </button>
                        </div>

                        {tally ? (
                          <span
                            style={{
                              fontSize: 11,
                              color: '#cbd5e1',
                              fontFamily: 'ui-monospace, monospace',
                            }}
                          >
                            {tally.forVotes} For / {tally.againstVotes} Against
                          </span>
                        ) : null}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </aside>
    </div>
  );
}

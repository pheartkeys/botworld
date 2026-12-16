import React, { useState } from 'react';
import {
  CRM_PIPELINE_STAGES,
  type CrmOpportunity,
  type CrmPipelineStage,
} from '@botworld/shared';

export interface KanbanMoveStageInput {
  opportunityId: string;
  toStage: CrmPipelineStage;
  expectedVersion: number;
}

export interface KanbanCrmBoardProps {
  board: Record<CrmPipelineStage, CrmOpportunity[]>;
  onMoveStage: (input: KanbanMoveStageInput) => void;
  onInspectDeliverable?: (deliverableCode: string) => void;
  onCreateOpportunity?: (input: {
    title: string;
    valueCents: number;
    stage: CrmPipelineStage;
  }) => void;
  onClose?: () => void;
}

const CRM_STAGE_LABELS: Record<CrmPipelineStage, string> = {
  NEW_LEAD: 'New Lead',
  QUALIFIED: 'Qualified',
  CHECKOUT_STARTED: 'Checkout Started',
  WON: 'Won',
  FULFILLMENT_ACTIVE: 'Fulfillment Active',
  RETENTION_OR_LOST: 'Retention / Lost',
};

const CRM_STAGE_ACCENTS: Record<CrmPipelineStage, string> = {
  NEW_LEAD: '#94a3b8',
  QUALIFIED: '#38bdf8',
  CHECKOUT_STARTED: '#a78bfa',
  WON: '#34d399',
  FULFILLMENT_ACTIVE: '#22d3ee',
  RETENTION_OR_LOST: '#f59e0b',
};

function formatCurrencyCents(valueCents: number): string {
  const dollars = valueCents / 100;
  return `$${dollars.toLocaleString('en-US', {
    minimumFractionDigits: Number.isInteger(dollars) ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Six-stage closed-loop Kanban CRM board bridging Sales Funnel checkouts
 * (`NEW_LEAD` -> `WON`) to live `DLV-*` Fulfillment capsules (`FULFILLMENT_ACTIVE`),
 * passing optimistic `expectedVersion` tokens on every stage transition.
 */
export function KanbanCrmBoard({
  board,
  onMoveStage,
  onInspectDeliverable,
  onCreateOpportunity,
  onClose,
}: KanbanCrmBoardProps): React.JSX.Element {
  const [newTitle, setNewTitle] = useState('');
  const [newValueDollars, setNewValueDollars] = useState('1500');

  const totalOpportunities = CRM_PIPELINE_STAGES.reduce(
    (sum, stage) => sum + (board[stage]?.length ?? 0),
    0,
  );
  const totalValueCents = CRM_PIPELINE_STAGES.reduce(
    (sum, stage) =>
      sum + (board[stage] ?? []).reduce((acc, opp) => acc + opp.valueCents, 0),
    0,
  );

  const handleCreateSubmit = (event: React.FormEvent): void => {
    event.preventDefault();
    const cleanTitle = newTitle.trim();
    const parsedDollars = Number(newValueDollars);
    if (!cleanTitle || !onCreateOpportunity) {
      return;
    }
    const valueCents =
      Number.isFinite(parsedDollars) && parsedDollars >= 0
        ? Math.round(parsedDollars * 100)
        : 0;
    onCreateOpportunity({ title: cleanTitle, valueCents, stage: 'NEW_LEAD' });
    setNewTitle('');
  };

  return (
    <section
      aria-label="Kanban CRM Pipeline Board"
      data-testid="kanban-crm-board"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
        backgroundColor: '#0b1224',
        color: '#f8fafc',
        border: '1px solid rgba(56, 189, 248, 0.28)',
        borderRadius: 14,
        padding: 16,
        fontFamily: 'ui-sans-serif, system-ui, -apple-system, sans-serif',
      }}
    >
      {/* Board Header */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          flexWrap: 'wrap',
          borderBottom: '1px solid rgba(148, 163, 184, 0.2)',
          paddingBottom: 10,
        }}
      >
        <div>
          <div
            style={{
              fontSize: 10,
              fontWeight: 700,
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
              color: '#34d399',
            }}
          >
            Closed-Loop Funnel-to-Fulfillment CRM
          </div>
          <h2 style={{ margin: '2px 0 0', fontSize: 17, fontWeight: 700 }}>
            Kanban Pipeline ({totalOpportunities} deals • {formatCurrencyCents(totalValueCents)})
          </h2>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          {onCreateOpportunity ? (
            <form onSubmit={handleCreateSubmit} style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <input
                type="text"
                aria-label="New Deal Title"
                placeholder="New opportunity title..."
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                style={{
                  padding: '5px 9px',
                  borderRadius: 6,
                  border: '1px solid rgba(148, 163, 184, 0.3)',
                  backgroundColor: '#020617',
                  color: '#f8fafc',
                  fontSize: 12,
                }}
              />
              <input
                type="number"
                aria-label="Deal Value USD"
                min={0}
                step={100}
                value={newValueDollars}
                onChange={(e) => setNewValueDollars(e.target.value)}
                style={{
                  width: 90,
                  padding: '5px 9px',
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
                  padding: '5px 11px',
                  borderRadius: 6,
                  backgroundColor: 'rgba(16, 185, 129, 0.2)',
                  color: '#6ee7b7',
                  border: '1px solid rgba(16, 185, 129, 0.45)',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                + Add Lead
              </button>
            </form>
          ) : null}

          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              style={{
                padding: '6px 11px',
                borderRadius: 7,
                backgroundColor: 'rgba(148, 163, 184, 0.14)',
                color: '#e2e8f0',
                border: '1px solid rgba(148, 163, 184, 0.3)',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Close
            </button>
          ) : null}
        </div>
      </div>

      {/* 6-Stage Kanban Columns */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(6, minmax(190px, 1fr))',
          gap: 10,
          overflowX: 'auto',
          alignItems: 'start',
        }}
      >
        {CRM_PIPELINE_STAGES.map((stage, stageIdx) => {
          const cards = board[stage] ?? [];
          const stageLabel = CRM_STAGE_LABELS[stage];
          const accent = CRM_STAGE_ACCENTS[stage];
          const nextStage =
            stageIdx < CRM_PIPELINE_STAGES.length - 1
              ? CRM_PIPELINE_STAGES[stageIdx + 1]
              : null;
          const prevStage = stageIdx > 0 ? CRM_PIPELINE_STAGES[stageIdx - 1] : null;

          return (
            <div
              key={stage}
              data-testid={`crm-column-${stage}`}
              style={{
                padding: 10,
                borderRadius: 10,
                backgroundColor: '#0f172a',
                border: '1px solid rgba(148, 163, 184, 0.2)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                minHeight: 220,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  paddingBottom: 6,
                  borderBottom: `2px solid ${accent}66`,
                }}
              >
                <span style={{ fontSize: 12, fontWeight: 700, color: accent }}>
                  {stageLabel}
                </span>
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 700,
                    padding: '1px 6px',
                    borderRadius: 999,
                    backgroundColor: 'rgba(148, 163, 184, 0.14)',
                    color: '#cbd5e1',
                    fontFamily: 'ui-monospace, monospace',
                  }}
                >
                  {cards.length}
                </span>
              </div>

              {cards.length === 0 ? (
                <div
                  style={{
                    fontSize: 11,
                    color: '#64748b',
                    padding: '16px 6px',
                    textAlign: 'center',
                  }}
                >
                  No deals
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {cards.map((opp) => (
                    <article
                      key={opp.id}
                      data-testid={`crm-card-${opp.id}`}
                      style={{
                        padding: 10,
                        borderRadius: 8,
                        backgroundColor: 'rgba(30, 41, 59, 0.65)',
                        border: '1px solid rgba(148, 163, 184, 0.22)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 7,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <span style={{ fontSize: 12, fontWeight: 700, color: '#6ee7b7' }}>
                          {formatCurrencyCents(opp.valueCents)}
                        </span>
                        <span
                          style={{
                            fontSize: 10,
                            color: '#94a3b8',
                            fontFamily: 'ui-monospace, monospace',
                          }}
                        >
                          v{opp.version}
                        </span>
                      </div>

                      <div style={{ fontSize: 13, fontWeight: 600, color: '#f8fafc', lineHeight: 1.3 }}>
                        {opp.title}
                      </div>

                      {opp.linkedDeliverableCode ? (
                        <div>
                          {onInspectDeliverable ? (
                            <button
                              type="button"
                              onClick={() => onInspectDeliverable(opp.linkedDeliverableCode!)}
                              style={{
                                fontSize: 10,
                                fontWeight: 700,
                                padding: '2px 7px',
                                borderRadius: 999,
                                cursor: 'pointer',
                                backgroundColor: 'rgba(56, 189, 248, 0.18)',
                                color: '#7dd3fc',
                                border: '1px solid rgba(56, 189, 248, 0.45)',
                                fontFamily: 'ui-monospace, monospace',
                              }}
                            >
                              {opp.linkedDeliverableCode}
                            </button>
                          ) : (
                            <span
                              style={{
                                display: 'inline-block',
                                fontSize: 10,
                                fontWeight: 700,
                                padding: '2px 7px',
                                borderRadius: 999,
                                backgroundColor: 'rgba(56, 189, 248, 0.18)',
                                color: '#7dd3fc',
                                border: '1px solid rgba(56, 189, 248, 0.45)',
                                fontFamily: 'ui-monospace, monospace',
                              }}
                            >
                              {opp.linkedDeliverableCode}
                            </span>
                          )}
                        </div>
                      ) : null}

                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingTop: 2 }}>
                        {nextStage ? (
                          <button
                            type="button"
                            onClick={() =>
                              onMoveStage({
                                opportunityId: opp.id,
                                toStage: nextStage,
                                expectedVersion: opp.version,
                              })
                            }
                            style={{
                              padding: '5px 8px',
                              borderRadius: 6,
                              fontSize: 11,
                              fontWeight: 600,
                              cursor: 'pointer',
                              backgroundColor: 'rgba(56, 189, 248, 0.18)',
                              color: '#7dd3fc',
                              border: '1px solid rgba(56, 189, 248, 0.4)',
                              textAlign: 'center',
                            }}
                          >
                            Advance to {CRM_STAGE_LABELS[nextStage]}
                          </button>
                        ) : null}
                        {prevStage ? (
                          <button
                            type="button"
                            onClick={() =>
                              onMoveStage({
                                opportunityId: opp.id,
                                toStage: prevStage,
                                expectedVersion: opp.version,
                              })
                            }
                            style={{
                              padding: '4px 8px',
                              borderRadius: 6,
                              fontSize: 10,
                              fontWeight: 500,
                              cursor: 'pointer',
                              backgroundColor: 'rgba(148, 163, 184, 0.12)',
                              color: '#cbd5e1',
                              border: '1px solid rgba(148, 163, 184, 0.25)',
                              textAlign: 'center',
                            }}
                          >
                            Back to {CRM_STAGE_LABELS[prevStage]}
                          </button>
                        ) : null}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

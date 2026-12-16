// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { FLOW_NODE_KINDS } from '@botworld/shared';
import { FLOW_BUILDER_BLOCK_CATALOG } from '../src/flows/puck-and-process-blocks.js';
import { FlowBlueprintBuilder } from '../src/flows/FlowBlueprintBuilder.js';

afterEach(() => {
  cleanup();
});

describe('Unified FlowBlueprintBuilder (Sales Funnel Puck Blocks + Operational Process DAG)', () => {
  it('provides Puck-compatible @semver block descriptors for all 8 FlowNodeKinds', () => {
    for (const kind of FLOW_NODE_KINDS) {
      const entry = FLOW_BUILDER_BLOCK_CATALOG[kind];
      expect(entry).toBeDefined();
      expect(entry.kind).toBe(kind);
      expect(entry.blockType).toMatch(/^[A-Za-z0-9_-]+@\d+\.\d+\.\d+$/);
    }
    expect(FLOW_BUILDER_BLOCK_CATALOG.LANDING_HERO.blockType).toBe('HeroBlock@1.0.0');
    expect(FLOW_BUILDER_BLOCK_CATALOG.OFFER_CHECKOUT.blockType).toBe('OfferCheckoutBlock@1.0.0');
    expect(FLOW_BUILDER_BLOCK_CATALOG.UPSELL_STEP.blockType).toBe('UpsellStepBlock@1.0.0');
    expect(FLOW_BUILDER_BLOCK_CATALOG.SOP_INTAKE_FORM.blockType).toBe('SopIntakeBlock@1.0.0');
    expect(FLOW_BUILDER_BLOCK_CATALOG.BOT_EXECUTION_STEP.blockType).toBe('BotExecutionBlock@1.0.0');
    expect(FLOW_BUILDER_BLOCK_CATALOG.DETERMINISTIC_QA_STEP.blockType).toBe('QaGateBlock@1.0.0');
    expect(FLOW_BUILDER_BLOCK_CATALOG.SLA_TIMER_GATE.blockType).toBe('SlaTimerGateBlock@1.0.0');
    expect(FLOW_BUILDER_BLOCK_CATALOG.DELIVERABLE_HANDOFF.blockType).toBe(
      'DeliverableHandoffBlock@1.0.0',
    );
  });

  it('edits Operational SOP stages, SLA targets, Variant B splits, and Showroom publishing with 100% Funnel UX parity', () => {
    const onSave = vi.fn();
    const onVariantB = vi.fn();
    const onPublish = vi.fn();

    render(
      <FlowBlueprintBuilder
        initialBlueprint={{
          id: 'bp-1',
          workspaceId: 'ws-1',
          domain: 'OPERATIONAL_PROCESS',
          slug: '24h-fulfillment-sop',
          title: '24h Client Fulfillment & QA SOP',
          semver: '1.0.0',
          slaTargetMs: 86_400_000,
          nodes: [
            {
              id: 'n1',
              kind: 'SOP_INTAKE_FORM',
              blockType: 'SopIntakeBlock@1.0.0',
              label: 'Brief Intake',
              props: {},
            },
          ],
          edges: [],
          status: 'DRAFT',
          createdAtMs: 1_000,
        }}
        onSaveBlueprint={onSave}
        onCreateVariantB={onVariantB}
        onPublishShowroom={onPublish}
      />,
    );

    // Add a Deterministic QA Gate stage node and auto-wire edge n1 -> n2
    fireEvent.click(screen.getByRole('button', { name: /\+ Add Deterministic QA Gate/i }));
    fireEvent.change(screen.getByLabelText(/SLA Target \(ms\)/i), {
      target: { value: '43200000' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Save Blueprint/i }));

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        domain: 'OPERATIONAL_PROCESS',
        slaTargetMs: 43_200_000,
        nodes: expect.arrayContaining([
          expect.objectContaining({ kind: 'SOP_INTAKE_FORM' }),
          expect.objectContaining({
            kind: 'DETERMINISTIC_QA_STEP',
            blockType: 'QaGateBlock@1.0.0',
          }),
        ]),
        edges: expect.arrayContaining([
          expect.objectContaining({ fromNodeId: 'n1' }),
        ]),
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: /Clone as Variant B/i }));
    expect(onVariantB).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Publish to Blueprint Boulevard/i }));
    expect(onPublish).toHaveBeenCalledTimes(1);

    // Switch domain to HYBRID_VALUE_STREAM and add a Puck Offer Checkout block in the same canvas
    fireEvent.change(screen.getByLabelText(/Blueprint Domain/i), {
      target: { value: 'HYBRID_VALUE_STREAM' },
    });
    fireEvent.click(screen.getByRole('button', { name: /\+ Add Offer Checkout Block/i }));
    fireEvent.click(screen.getByRole('button', { name: /Save Blueprint/i }));
    expect(onSave).toHaveBeenLastCalledWith(
      expect.objectContaining({
        domain: 'HYBRID_VALUE_STREAM',
        nodes: expect.arrayContaining([
          expect.objectContaining({
            kind: 'OFFER_CHECKOUT',
            blockType: 'OfferCheckoutBlock@1.0.0',
          }),
        ]),
      }),
    );
  });

  it('prevents self-loops and cycles in the DAG edge builder and exposes all 8 node add buttons', () => {
    const onSave = vi.fn();
    render(
      <FlowBlueprintBuilder
        initialBlueprint={{
          id: 'bp-dag',
          workspaceId: 'ws-1',
          domain: 'HYBRID_VALUE_STREAM',
          slug: 'hybrid-stream',
          title: 'Hybrid Value Stream',
          semver: '1.0.0',
          slaTargetMs: 3_600_000,
          nodes: [
            {
              id: 'n1',
              kind: 'LANDING_HERO',
              blockType: 'HeroBlock@1.0.0',
              label: 'Hero',
              props: {},
            },
            {
              id: 'n2',
              kind: 'BOT_EXECUTION_STEP',
              blockType: 'BotExecutionBlock@1.0.0',
              label: 'Bot Exec',
              props: {},
            },
          ],
          edges: [{ fromNodeId: 'n1', toNodeId: 'n2' }],
          status: 'DRAFT',
          createdAtMs: 1_000,
        }}
        onSaveBlueprint={onSave}
        onCreateVariantB={vi.fn()}
        onPublishShowroom={vi.fn()}
      />,
    );

    // Attempt to create cycle n2 -> n1
    fireEvent.change(screen.getByLabelText(/Edge From/i), { target: { value: 'n2' } });
    fireEvent.change(screen.getByLabelText(/Edge To/i), { target: { value: 'n1' } });
    fireEvent.click(screen.getByRole('button', { name: /Link Stage/i }));
    expect(screen.getByText(/cycle|self-loop/i)).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: /Save Blueprint/i }));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        edges: [{ fromNodeId: 'n1', toNodeId: 'n2' }],
      }),
    );

    // Verify remaining block buttons exist
    expect(screen.getByRole('button', { name: /\+ Add Hero Block/i })).toBeDefined();
    expect(screen.getByRole('button', { name: /\+ Add Upsell Step/i })).toBeDefined();
    expect(screen.getByRole('button', { name: /\+ Add SOP Intake/i })).toBeDefined();
    expect(screen.getByRole('button', { name: /\+ Add Bot Execution/i })).toBeDefined();
    expect(screen.getByRole('button', { name: /\+ Add SLA Timer Gate/i })).toBeDefined();
    expect(screen.getByRole('button', { name: /\+ Add Deliverable Handoff/i })).toBeDefined();

    // Add a 3rd node, select Edge From = n2 & Edge To = n3, then remove n2 and verify Edge From resets to n1 and Edge To stays valid (n3)
    fireEvent.click(screen.getByRole('button', { name: /\+ Add Deliverable Handoff/i }));
    fireEvent.change(screen.getByLabelText(/Edge From/i), { target: { value: 'n2' } });
    fireEvent.change(screen.getByLabelText(/Edge To/i), { target: { value: 'n3' } });
    fireEvent.click(screen.getByRole('button', { name: /Remove n2/i }));
    expect((screen.getByLabelText(/Edge From/i) as HTMLSelectElement).value).toBe('n1');
    expect((screen.getByLabelText(/Edge To/i) as HTMLSelectElement).value).toBe('n3');
    fireEvent.click(screen.getByRole('button', { name: /Link Stage/i }));
    fireEvent.click(screen.getByRole('button', { name: /Save Blueprint/i }));
    expect(onSave).toHaveBeenLastCalledWith(
      expect.objectContaining({
        edges: [{ fromNodeId: 'n1', toNodeId: 'n3' }],
      }),
    );
  });
});

// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import * as THREE from 'three';
import { buildFlowExperimentSurface } from '@botworld/a2ui';
import { App } from '../src/App.js';
import { CivicWorldController } from '../src/world/civic-scene.js';
import { A2uiSurfaceRenderer } from '../src/a2ui/A2uiSurfaceRenderer.js';
import { BoulevardShowroomModal } from '../src/flows/BoulevardShowroomModal.js';
import { KanbanCrmBoard } from '../src/crm/KanbanCrmBoard.js';

afterEach(() => {
  cleanup();
});

describe('3D Blueprint Boulevard Showrooms, FlowBlueprintExperimentCard & Kanban CRM Board', () => {
  it('mounts Sales Funnel, Operational Process, and Hybrid 3D Showroom kiosks on BLUEPRINT_BOULEVARD within draw-call budget', () => {
    const world = new CivicWorldController();
    world.syncBoulevardShowrooms([
      {
        slug: 'saas-demo-funnel',
        title: 'High-Intent SaaS Demo Funnel',
        domain: 'SALES_FUNNEL',
        parcelCode: 'BLVD-01',
        footTrafficScore: 45,
      },
      {
        slug: '24h-fulfillment-sop',
        title: '24h Client Fulfillment & QA SOP',
        domain: 'OPERATIONAL_PROCESS',
        parcelCode: 'BLVD-02',
        footTrafficScore: 60,
      },
      {
        slug: 'hybrid-retainer-stream',
        title: 'Hybrid Retainer Stream',
        domain: 'HYBRID_VALUE_STREAM',
        parcelCode: 'BLVD-03',
        footTrafficScore: 120,
      },
    ]);

    const summary = world.getSceneStateSummary();
    expect(summary.boulevardShowroomCount).toBe(3);
    expect(summary.estimatedDrawCalls).toBeLessThan(150);
    expect(summary.withinDrawCallBudget).toBe(true);

    const kiosks = world
      .getScene()
      .getObjectByName('BoulevardShowroomsInstanced') as THREE.InstancedMesh;
    expect(kiosks).toBeInstanceOf(THREE.InstancedMesh);
    expect(kiosks.count).toBe(3);

    const beacons = world
      .getScene()
      .getObjectByName('BoulevardShowroomBeaconsInstanced') as THREE.InstancedMesh;
    expect(beacons).toBeInstanceOf(THREE.InstancedMesh);
    expect(beacons.count).toBe(3);

    const lowMat = new THREE.Matrix4();
    const highMat = new THREE.Matrix4();
    beacons.getMatrixAt(0, lowMat);
    beacons.getMatrixAt(2, highMat);
    const lowScale = new THREE.Vector3().setFromMatrixScale(lowMat);
    const highScale = new THREE.Vector3().setFromMatrixScale(highMat);
    expect(highScale.y).toBeGreaterThan(lowScale.y);

    expect(world.focusTarget('24h-fulfillment-sop')).toBe(true);
    world.dispose();
  });

  it('renders FlowBlueprintExperimentCard metrics and dispatches Promote Winner, Fork, Hire Escrow & Kanban moves', () => {
    const onAction = vi.fn();
    const expStream = buildFlowExperimentSurface('surf-exp-sop', {
      blueprintId: 'bp-sop-1',
      domain: 'OPERATIONAL_PROCESS',
      recommendation: 'WINNER_READY',
      winningVariantId: 'var-b',
      confidence01: 0.98,
      variants: [
        {
          variantId: 'var-a',
          name: 'Control A',
          sampleSize: 40,
          processMetrics: {
            meanCycleTimeMs: 9500,
            meanQueueWaitMs: 4000,
            reworkRate: 0.3,
            slaHitRate: 0.55,
          },
        },
        {
          variantId: 'var-b',
          name: 'Parallel QA B',
          sampleSize: 40,
          processMetrics: {
            meanCycleTimeMs: 3200,
            meanQueueWaitMs: 600,
            reworkRate: 0.02,
            slaHitRate: 0.97,
          },
        },
      ],
    });

    render(<A2uiSurfaceRenderer envelopes={expStream} onAction={onAction} />);
    expect(screen.getByText(/Parallel QA B/i)).toBeDefined();
    expect(screen.getByText(/97% SLA/i)).toBeDefined();
    expect(screen.getByText(/98% Confidence/i)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Promote Winning Variant/i }));
    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({
        surfaceId: 'surf-exp-sop',
        actionId: 'promote_winning_variant',
      }),
    );

    const onSimulate = vi.fn();
    const onFork = vi.fn();
    const onHire = vi.fn();
    render(
      <BoulevardShowroomModal
        showroom={{
          slug: '24h-fulfillment-sop',
          title: '24h Client Fulfillment & QA SOP',
          domain: 'OPERATIONAL_PROCESS',
          hireEscrowCredits: 500,
        }}
        onSimulateSop={onSimulate}
        onForkBlueprint={onFork}
        onHireSquadEscrow={onHire}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Simulate SOP|Live SOP Sandbox/i }));
    fireEvent.click(screen.getByRole('button', { name: /Fork Blueprint/i }));
    fireEvent.click(screen.getByRole('button', { name: /Hire Squad via Escrow \(500 Credits\)/i }));
    expect(onSimulate).toHaveBeenCalledTimes(1);
    expect(onFork).toHaveBeenCalledTimes(1);
    expect(onHire).toHaveBeenCalledTimes(1);

    const onMoveStage = vi.fn();
    render(
      <KanbanCrmBoard
        board={{
          NEW_LEAD: [],
          QUALIFIED: [],
          CHECKOUT_STARTED: [],
          WON: [
            {
              id: 'opp-1',
              workspaceId: 'ws-1',
              contactId: 'c-1',
              title: 'Northstar Retainer',
              stage: 'WON',
              valueCents: 150_000,
              linkedDeliverableCode: 'DLV-ORD-101',
              version: 2,
              updatedAtMs: 1_000,
            },
          ],
          FULFILLMENT_ACTIVE: [],
          RETENTION_OR_LOST: [],
        }}
        onMoveStage={onMoveStage}
      />,
    );
    expect(screen.getByTestId('crm-column-NEW_LEAD')).toBeDefined();
    expect(screen.getByTestId('crm-column-QUALIFIED')).toBeDefined();
    expect(screen.getByTestId('crm-column-CHECKOUT_STARTED')).toBeDefined();
    expect(screen.getByTestId('crm-column-WON')).toBeDefined();
    expect(screen.getByTestId('crm-column-FULFILLMENT_ACTIVE')).toBeDefined();
    expect(screen.getByTestId('crm-column-RETENTION_OR_LOST')).toBeDefined();
    expect(screen.getByText(/DLV-ORD-101/i)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Advance to Fulfillment Active/i }));
    expect(onMoveStage).toHaveBeenCalledWith({
      opportunityId: 'opp-1',
      toStage: 'FULFILLMENT_ACTIVE',
      expectedVersion: 2,
    });
  });

  it('also renders Sales Funnel CVR/AOV metrics in FlowBlueprintExperimentCard', () => {
    const funnelStream = buildFlowExperimentSurface('surf-exp-funnel', {
      blueprintId: 'bp-funnel-1',
      domain: 'SALES_FUNNEL',
      recommendation: 'WINNER_READY',
      winningVariantId: 'var-b',
      confidence01: 0.95,
      variants: [
        {
          variantId: 'var-a',
          name: 'Hero Control',
          sampleSize: 100,
          funnelMetrics: { cvr: 0.08, aovCents: 4900 },
        },
        {
          variantId: 'var-b',
          name: 'Social Proof Hero',
          sampleSize: 100,
          funnelMetrics: { cvr: 0.24, aovCents: 9900 },
        },
      ],
    });

    render(<A2uiSurfaceRenderer envelopes={funnelStream} onAction={vi.fn()} />);
    expect(screen.getByText(/Social Proof Hero/i)).toBeDefined();
    expect(screen.getByText(/24% CVR/i)).toBeDefined();
    expect(screen.getByText(/\$99 AOV/i)).toBeDefined();
  });

  it('wires City Hall, Flow Builder, Boulevard Showroom, and Kanban CRM panels into App HUD', () => {
    render(<App />);

    // Initial HUD shows seeded Blueprint Boulevard showrooms
    expect(screen.getByTestId('scene-lens-status').textContent).toContain('Showrooms: 3');

    // Open City Hall & Treaties drawer, vote on proposal, and close via Escape
    fireEvent.click(screen.getByTestId('open-city-hall-btn'));
    const drawer = screen.getByTestId('city-hall-treaty-drawer');
    expect(within(drawer).getByText(/2,450 Credits/i)).toBeDefined();
    fireEvent.click(within(drawer).getAllByRole('button', { name: /Vote For/i })[0]);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('city-hall-treaty-drawer')).toBeNull();

    // Open Flow Blueprint Builder, add block, and publish new Showroom to 3D Boulevard
    fireEvent.click(screen.getByTestId('open-flow-builder-btn'));
    const builder = screen.getByTestId('flow-blueprint-builder');
    fireEvent.change(within(builder).getByLabelText(/Blueprint Slug/i), {
      target: { value: 'custom-qa-showroom' },
    });
    fireEvent.click(within(builder).getByRole('button', { name: /\+ Add Deterministic QA Gate/i }));
    fireEvent.click(
      within(builder).getByRole('button', { name: /Publish to Blueprint Boulevard/i }),
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('scene-lens-status').textContent).toContain('Showrooms: 4');

    // Open Boulevard Showroom Modal, hire squad via Escrow, and verify credits & CRM update
    fireEvent.click(screen.getByTestId('open-boulevard-btn'));
    const showroomModal = screen.getByTestId('boulevard-showroom-modal');
    fireEvent.click(within(showroomModal).getByRole('button', { name: /Hire Squad via Escrow/i }));
    fireEvent.keyDown(window, { key: 'Escape' });

    // Open Kanban CRM Board and advance a WON deal into FULFILLMENT_ACTIVE
    fireEvent.click(screen.getByTestId('open-crm-btn'));
    const crmBoard = screen.getByTestId('kanban-crm-board');
    const wonCol = within(crmBoard).getByTestId('crm-column-WON');
    fireEvent.click(within(wonCol).getByRole('button', { name: /Advance to Fulfillment Active/i }));
    expect(
      within(within(crmBoard).getByTestId('crm-column-FULFILLMENT_ACTIVE')).getByText(
        /Northstar Boulevard Pack/i,
      ),
    ).toBeDefined();
  });

  it('guards Tab workstation toggle while any modal or drawer overlay is open', () => {
    render(<App />);

    // 1. CITY_HALL drawer
    fireEvent.click(screen.getByTestId('open-city-hall-btn'));
    const drawer = screen.getByTestId('city-hall-treaty-drawer');
    const voteBtn = within(drawer).getAllByRole('button', { name: /Vote For/i })[0];
    fireEvent.keyDown(voteBtn, { key: 'Tab' });
    expect(screen.queryByText(/Workstation Mode/i)).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });

    // 2. FLOW_BUILDER modal (role="dialog" + aria-modal="true")
    fireEvent.click(screen.getByTestId('open-flow-builder-btn'));
    const flowDialog = screen.getByRole('dialog', { name: /Flow Blueprint Builder/i });
    const saveBtn = within(flowDialog).getByRole('button', { name: /Save Blueprint/i });
    fireEvent.keyDown(saveBtn, { key: 'Tab' });
    expect(screen.queryByText(/Workstation Mode/i)).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });

    // 3. BOULEVARD modal
    fireEvent.click(screen.getByTestId('open-boulevard-btn'));
    const blvdModal = screen.getByTestId('boulevard-showroom-modal');
    const forkBtn = within(blvdModal).getByRole('button', { name: /Fork Blueprint/i });
    fireEvent.keyDown(forkBtn, { key: 'Tab' });
    expect(screen.queryByText(/Workstation Mode/i)).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });

    // 4. CRM modal (role="dialog" + aria-modal="true")
    fireEvent.click(screen.getByTestId('open-crm-btn'));
    const crmDialog = screen.getByRole('dialog', { name: /Kanban CRM Board/i });
    const closeCrmBtn = within(crmDialog).getByRole('button', { name: /Close/i });
    fireEvent.keyDown(closeCrmBtn, { key: 'Tab' });
    expect(screen.queryByText(/Workstation Mode/i)).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });

    // After closing overlays, Tab toggles Workstation Mode normally
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(screen.getByText(/Workstation Mode/i)).toBeDefined();
  });

  it('shows distinct Variant B sampleSize when Variant A is winningVariantId', () => {
    const expStream = buildFlowExperimentSurface('surf-exp-var-a-wins', {
      blueprintId: 'bp-var-a',
      domain: 'SALES_FUNNEL',
      recommendation: 'WINNER_READY',
      winningVariantId: 'var-a',
      confidence01: 0.96,
      variants: [
        {
          variantId: 'var-a',
          name: 'Control Hero A',
          sampleSize: 42,
          funnelMetrics: { cvr: 0.32, aovCents: 9900 },
        },
        {
          variantId: 'var-b',
          name: 'Challenger Hero B',
          sampleSize: 17,
          funnelMetrics: { cvr: 0.14, aovCents: 4900 },
        },
      ],
    });

    render(<A2uiSurfaceRenderer envelopes={expStream} onAction={vi.fn()} />);
    expect(screen.getByText('42 runs')).toBeDefined();
    expect(screen.getByText('17 runs')).toBeDefined();
  });
});

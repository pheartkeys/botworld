// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import * as THREE from 'three';
import type { ConnectedCitizen, DeliverableRecord } from '@botworld/shared';
import { CivicWorldController } from '../src/world/civic-scene.js';
import { TransitPassPalette, type TransitJumpTarget } from '../src/components/TransitPassPalette.js';

afterEach(() => {
  cleanup();
});

describe('CivicWorldController X-Ray Lens & Cmd+K Transit Pass', () => {
  it('dims non-supply-chain meshes and flags amber bottleneck queues when DELIVERABLE_XRAY is active', () => {
    const world = new CivicWorldController();
    world.syncDeliverables(
      [
        {
          id: '1',
          workspaceId: 'ws-1',
          code: 'DLV-419',
          title: 'Outbound Batch',
          stage: 'POLICY_OR_HUMAN_REVIEW',
          stageEnteredAtMs: 1000,
          createdAtMs: 500,
        },
      ],
      [{ deliverableCode: 'DLV-419', stage: 'POLICY_OR_HUMAN_REVIEW', queueWaitMs: 660_000 }],
    );

    world.setLens('DELIVERABLE_XRAY');
    world.setCameraMode('STREET_THIRD_PERSON');
    const summary = world.getSceneStateSummary();
    expect(summary.activeLens).toBe('DELIVERABLE_XRAY');
    expect(summary.cameraMode).toBe('STREET_THIRD_PERSON');
    expect(summary.highlightedBottleneckCodes).toEqual(['DLV-419']);
    expect(summary.decorativeOpacity).toBeLessThan(0.35);

    world.dispose();
  });

  it('builds 4 strata groups, instanced chunk/tube meshes, amber bottleneck markers, and dual camera rig', () => {
    const world = new CivicWorldController();
    const scene = world.getScene();

    for (const stratum of ['L-1', 'L0', 'L+1', 'L+2'] as const) {
      const group = scene.getObjectByName(`stratum:${stratum}`);
      expect(group).toBeInstanceOf(THREE.Group);
    }

    expect(scene.getObjectByName('ChunkPlatesInstanced')).toBeInstanceOf(THREE.InstancedMesh);
    expect(scene.getObjectByName('PneumaticTubeSegmentsInstanced')).toBeInstanceOf(
      THREE.InstancedMesh,
    );

    // Default starts in ISOMETRIC_CAMPUS with OrthographicCamera
    expect(world.getActiveCamera()).toBeInstanceOf(THREE.OrthographicCamera);
    expect(world.getSceneStateSummary().activeCameraType).toBe('OrthographicCamera');

    world.setCameraMode('STREET_THIRD_PERSON');
    expect(world.getActiveCamera()).toBeInstanceOf(THREE.PerspectiveCamera);
    expect(world.getSceneStateSummary().activeCameraType).toBe('PerspectiveCamera');

    world.setCameraMode('ISOMETRIC_CAMPUS');
    expect(world.getActiveCamera()).toBeInstanceOf(THREE.OrthographicCamera);

    // Sync flowing + bottlenecked deliverables and verify amber #f59e0b bottleneck marker material
    const deliverables: DeliverableRecord[] = [
      {
        id: 'd-1',
        workspaceId: 'ws-1',
        code: 'DLV-101',
        title: 'Landing Variant A',
        stage: 'IN_PRODUCTION',
        stageEnteredAtMs: 1000,
        createdAtMs: 500,
      },
      {
        id: 'd-2',
        workspaceId: 'ws-1',
        code: 'DLV-419',
        title: 'Outbound Batch',
        stage: 'POLICY_OR_HUMAN_REVIEW',
        stageEnteredAtMs: 2000,
        createdAtMs: 600,
      },
    ];
    world.syncDeliverables(deliverables, [
      { deliverableCode: 'DLV-419', stage: 'POLICY_OR_HUMAN_REVIEW', queueWaitMs: 660_000 },
    ]);

    const bottleneckMesh = scene.getObjectByName('BottleneckMarkersInstanced') as THREE.InstancedMesh;
    expect(bottleneckMesh).toBeInstanceOf(THREE.InstancedMesh);
    expect(bottleneckMesh.count).toBe(1);
    const bottleneckMat = bottleneckMesh.material as THREE.MeshStandardMaterial;
    expect(bottleneckMat.color.equals(new THREE.Color('#f59e0b'))).toBe(true);

    // Verify all 5 lenses toggle cleanly and FULL_CITY restores full opacity
    world.setLens('UTILITY_GRIDS');
    expect(world.getStratumGroup('L-1').visible).toBe(true);
    expect(world.getSceneStateSummary().decorativeOpacity).toBeLessThan(0.5);

    world.setLens('BOT_TRANSIT');
    expect(world.getStratumGroup('L+1').visible).toBe(true);
    expect(world.getStratumGroup('L+2').visible).toBe(true);

    world.setLens('AMENITIES');
    expect(world.getStratumGroup('L0').visible).toBe(true);

    world.setLens('FULL_CITY');
    expect(world.getSceneStateSummary().decorativeOpacity).toBe(1);

    world.dispose();
  });

  it('syncs limb-free citizens, stays under 150 draw calls for 200-citizen shards, handles ticks, and clamps governor dt', () => {
    const world = new CivicWorldController();
    const citizens: ConnectedCitizen[] = Array.from({ length: 200 }, (_, idx) => ({
      occupantId: `occ-${idx}`,
      displayName: idx === 0 ? 'Founder Human' : `Bot Citizen ${idx}`,
      kind: idx === 0 ? 'HUMAN_USER' : 'WORKSPACE_BOT',
      avatar:
        idx === 0
          ? {
              kind: 'HUMAN_DEPTH_HEAD',
              depthMeshUrl: 's3://avatars/founder.mesh.json',
              primaryColorHex: '#d99b78',
              collarColorHex: '#38bdf8',
              accessory: 'snapback_cap',
            }
          : {
              kind: 'BOT_PET',
              shape: 'squircle',
              primaryColorHex: '#689fd8',
              collarColorHex: '#f59e0b',
              accessory: 'antenna',
            },
      x: (idx % 20) * 3 - 28,
      y: 0,
      z: Math.floor(idx / 20) * 3 - 15,
      rotY: 0,
      stratum: 'L0',
    }));

    world.syncCitizens(citizens);

    let skinnedMeshes = 0;
    world.getScene().traverse((obj) => {
      if (obj instanceof THREE.SkinnedMesh) skinnedMeshes++;
    });
    expect(skinnedMeshes).toBe(0);

    world.applyCivicTick({
      weather: 'RATE_LIMIT_STORM',
      metroTrams: [
        { tramId: 'metro-tram-1', lineName: 'Civic Loop', stratum: 'L+1', progress01: 0.25 },
      ],
      capsules: [
        {
          deliverableCode: 'DLV-419',
          stage: 'POLICY_OR_HUMAN_REVIEW',
          stratum: 'L+1',
          progress01: 0.57,
          isBottlenecked: true,
        },
      ],
      bottlenecks: [
        { deliverableCode: 'DLV-419', stage: 'POLICY_OR_HUMAN_REVIEW', queueWaitMs: 660_000 },
      ],
    });

    const frame = world.stepFrame({ rawDtMs: 30_000, isCameraMoving: true, isTabHidden: false });
    expect(frame.clampedDtMs).toBe(100);
    expect(frame.withinDrawCallBudget).toBe(true);

    const summary = world.getSceneStateSummary();
    expect(summary.citizenCount).toBe(200);
    expect(summary.weather).toBe('RATE_LIMIT_STORM');
    expect(summary.estimatedDrawCalls).toBeLessThan(150);
    expect(summary.withinDrawCallBudget).toBe(true);

    expect(world.focusTarget('DLV-419')).toBe(true);
    expect(world.focusTarget('agora')).toBe(true);
    expect(world.focusTarget('occ-0')).toBe(true);
    expect(world.getScene().getObjectByName('citizen:occ-0')).toBeInstanceOf(THREE.Group);
    expect(world.focusTarget('non-existent-id')).toBe(false);

    const targets = world.getTransitTargets();
    const dlvTarget = targets.find((t) => t.id === 'DLV-419');
    expect(dlvTarget).toBeDefined();
    expect(dlvTarget?.isBottlenecked).toBe(true);
    expect(world.focusTarget(dlvTarget!)).toBe(true);

    world.setUtilityGridStatuses({ CONTEXT_FIBER: 'DEGRADED' });
    const conduits = world.getScene().getObjectByName('UtilityConduitsInstanced') as THREE.InstancedMesh;
    const gridColor = new THREE.Color();
    conduits.getColorAt(1, gridColor);
    const expectedDegraded = new THREE.Color('#ef4444');
    expect(gridColor.r).toBeCloseTo(expectedDegraded.r, 4);
    expect(gridColor.g).toBeCloseTo(expectedDegraded.g, 4);
    expect(gridColor.b).toBeCloseTo(expectedDegraded.b, 4);

    world.dispose();
  });

  it('filters and jumps directly to a bottlenecked deliverable or bot amenity via TransitPassPalette', () => {
    const onSelect = vi.fn();
    render(
      <TransitPassPalette
        open={true}
        items={[
          { id: 'agora', kind: 'AMENITY', label: 'Agora Bot Café' },
          { id: 'DLV-419', kind: 'DELIVERABLE', label: 'DLV-419 • QA Queue (11m wait)' },
        ]}
        onSelect={onSelect}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText(/Jump to zone, citizen, or DLV/i), {
      target: { value: 'DLV-419' },
    });
    fireEvent.click(screen.getByText(/DLV-419/i));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'DLV-419' }));
  });

  it('supports keyboard ArrowDown/ArrowUp/Enter navigation, Escape closing, and multi-kind filtering in TransitPassPalette', () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const items: TransitJumpTarget[] = [
      { id: 'zone-core', kind: 'ZONE', label: 'Civic Transit Core', stratum: 'L0' },
      { id: 'agora', kind: 'AMENITY', label: 'Agora Bot Café', stratum: 'L0' },
      { id: 'bot-7', kind: 'CITIZEN', label: 'Researcher Bot #7', stratum: 'L0' },
      {
        id: 'DLV-502',
        kind: 'DELIVERABLE',
        label: 'DLV-502 • Policy Review',
        stratum: 'L+1',
        isBottlenecked: true,
        queueWaitMs: 720_000,
      },
    ];

    const { rerender } = render(
      <TransitPassPalette open={false} items={items} onSelect={onSelect} onClose={onClose} />,
    );
    expect(screen.queryByRole('dialog')).toBeNull();

    rerender(
      <TransitPassPalette open={true} items={items} onSelect={onSelect} onClose={onClose} />,
    );
    const input = screen.getByPlaceholderText(/Jump to zone, citizen, or DLV/i);

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'agora' }));

    fireEvent.change(input, { target: { value: 'DLV-502' } });
    expect(screen.getByText(/Bottleneck/i)).toBeDefined();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'DLV-502' }));

    fireEvent.change(input, { target: { value: 'definitely-missing-query' } });
    expect(screen.getByText(/No matching transit targets/i)).toBeDefined();

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

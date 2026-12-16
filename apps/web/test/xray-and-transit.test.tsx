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

  it('refreshes InstancedMesh bounding spheres for frustum culling and raycasting after dynamic moves', () => {
    const world = new CivicWorldController({ initialCameraMode: 'ISOMETRIC_CAMPUS' });
    const scene = world.getScene();
    const capsulesMesh = scene.getObjectByName(
      'DeliverableCapsulesInstanced',
    ) as THREE.InstancedMesh;
    const bottleneckMesh = scene.getObjectByName(
      'BottleneckMarkersInstanced',
    ) as THREE.InstancedMesh;
    const tramsMesh = scene.getObjectByName('MetroTramsInstanced') as THREE.InstancedMesh;
    const citizenLodMesh = scene.getObjectByName('CitizenLodInstanced') as THREE.InstancedMesh;

    const buildFrustum = (cam: THREE.Camera): THREE.Frustum => {
      cam.updateMatrixWorld();
      const projScreenMatrix = new THREE.Matrix4().multiplyMatrices(
        cam.projectionMatrix,
        cam.matrixWorldInverse,
      );
      return new THREE.Frustum().setFromProjectionMatrix(projScreenMatrix);
    };

    // Initial sync at BRIEFED (progress01 = 0 -> world (+19, 8, 0)).
    world.syncDeliverables(
      [
        {
          id: 'd-1',
          workspaceId: 'ws-1',
          code: 'DLV-101',
          title: 'Dynamic Capsule',
          stage: 'BRIEFED',
          stageEnteredAtMs: 1000,
          createdAtMs: 500,
        },
      ],
      [{ deliverableCode: 'DLV-101', stage: 'BRIEFED', queueWaitMs: 660_000 }],
    );

    // Seed initial cached bounding spheres via Frustum + Raycaster.
    const isoFrustum = buildFrustum(world.getActiveCamera());
    expect(isoFrustum.intersectsObject(capsulesMesh)).toBe(true);
    expect(isoFrustum.intersectsObject(bottleneckMesh)).toBe(true);
    expect(isoFrustum.intersectsObject(tramsMesh)).toBe(true);

    // Move DLV-101 to opposite side of L+1 loop and tram to progress01 = 0.5 (-28, 8, 0).
    world.applyCivicTick({
      weather: 'CLEAR',
      metroTrams: [
        { tramId: 'metro-tram-1', lineName: 'Civic Loop', stratum: 'L+1', progress01: 0.5 },
      ],
      capsules: [
        {
          deliverableCode: 'DLV-101',
          stage: 'POLICY_OR_HUMAN_REVIEW',
          stratum: 'L+1',
          progress01: 0.5,
          isBottlenecked: true,
        },
      ],
      bottlenecks: [
        { deliverableCode: 'DLV-101', stage: 'POLICY_OR_HUMAN_REVIEW', queueWaitMs: 660_000 },
      ],
    });

    world.setCameraMode('STREET_THIRD_PERSON');
    expect(world.focusTarget('DLV-101')).toBe(true);

    const streetCam = world.getActiveCamera();
    const capsuleFrustum = buildFrustum(streetCam);
    expect(capsuleFrustum.intersectsObject(capsulesMesh)).toBe(true);
    expect(capsuleFrustum.intersectsObject(bottleneckMesh)).toBe(true);

    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(new THREE.Vector2(0, 0), streetCam);
    const capsuleHits = raycaster.intersectObject(capsulesMesh, false);
    expect(capsuleHits.length).toBeGreaterThan(0);
    expect(capsuleHits[0]?.instanceId).toBe(0);

    const dlvFocus = world.getSceneStateSummary().focusPoint;
    const bottleneckRingDir = new THREE.Vector3(dlvFocus.x + 0.88, dlvFocus.y, dlvFocus.z)
      .sub(streetCam.position)
      .normalize();
    raycaster.set(streetCam.position, bottleneckRingDir);
    const bottleneckHits = raycaster.intersectObject(bottleneckMesh, false);
    expect(bottleneckHits.length).toBeGreaterThan(0);
    expect(bottleneckHits[0]?.instanceId).toBe(0);

    // Verify moved metro tram at (-28, 8, 0) is inside frustum and raycastable.
    expect(world.focusTarget({ x: -28, y: 0.45, z: 0, stratum: 'L+1' })).toBe(true);
    const tramFrustum = buildFrustum(world.getActiveCamera());
    expect(tramFrustum.intersectsObject(tramsMesh)).toBe(true);
    raycaster.setFromCamera(new THREE.Vector2(0, 0), world.getActiveCamera());
    expect(raycaster.intersectObject(tramsMesh, false).length).toBeGreaterThan(0);

    // Verify LOD citizen boundingSphere updates when off-focus LOD citizens relocate far away.
    expect(world.focusTarget({ x: 0, y: 0, z: 0 })).toBe(true);
    const makeCitizens = (lodX: number): ConnectedCitizen[] => [
      ...Array.from({ length: 12 }, (_, idx) => ({
        occupantId: `core-${idx}`,
        displayName: `Core ${idx}`,
        kind: 'WORKSPACE_BOT' as const,
        x: idx * 0.5,
        y: 0,
        z: 0,
        rotY: 0,
        stratum: 'L0' as const,
      })),
      {
        occupantId: 'lod-traveler',
        displayName: 'LOD Traveler',
        kind: 'WORKSPACE_BOT' as const,
        x: lodX,
        y: 0,
        z: 0,
        rotY: 0,
        stratum: 'L0' as const,
      },
    ];

    world.syncCitizens(makeCitizens(45));
    const lodProbeCam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 400);
    lodProbeCam.position.set(45, 0.9, 10);
    lodProbeCam.lookAt(45, 0.9, 0);
    expect(buildFrustum(lodProbeCam).intersectsObject(citizenLodMesh)).toBe(true);

    world.syncCitizens(makeCitizens(-90));
    lodProbeCam.position.set(-90, 0.9, 10);
    lodProbeCam.lookAt(-90, 0.9, 0);
    expect(buildFrustum(lodProbeCam).intersectsObject(citizenLodMesh)).toBe(true);
    raycaster.setFromCamera(new THREE.Vector2(0, 0), lodProbeCam);
    const lodHits = raycaster.intersectObject(citizenLodMesh, false);
    expect(lodHits.length).toBeGreaterThan(0);
    expect(lodHits[0]?.instanceId).toBe(0);

    world.dispose();
  });

  it('recomputes progress01 on stage change and reconciles cleared bottlenecks across all deliverables in applyCivicTick', () => {
    const world = new CivicWorldController();
    const scene = world.getScene();
    const capsulesMesh = scene.getObjectByName(
      'DeliverableCapsulesInstanced',
    ) as THREE.InstancedMesh;
    const bottleneckMesh = scene.getObjectByName(
      'BottleneckMarkersInstanced',
    ) as THREE.InstancedMesh;

    world.syncDeliverables(
      [
        {
          id: 'd-1',
          workspaceId: 'ws-1',
          code: 'DLV-101',
          title: 'Stage Mover',
          stage: 'BRIEFED',
          stageEnteredAtMs: 1000,
          createdAtMs: 500,
        },
        {
          id: 'd-2',
          workspaceId: 'ws-1',
          code: 'DLV-419',
          title: 'Cleared Bottleneck',
          stage: 'POLICY_OR_HUMAN_REVIEW',
          stageEnteredAtMs: 2000,
          createdAtMs: 600,
        },
      ],
      [{ deliverableCode: 'DLV-419', stage: 'POLICY_OR_HUMAN_REVIEW', queueWaitMs: 660_000 }],
    );

    const initialMatrix = new THREE.Matrix4();
    capsulesMesh.getMatrixAt(0, initialMatrix);
    const initialPos = new THREE.Vector3().setFromMatrixPosition(initialMatrix);

    // Advance DLV-101 stage via syncDeliverables and confirm its capsule position moves beyond BRIEFED.
    world.syncDeliverables(
      [
        {
          id: 'd-1',
          workspaceId: 'ws-1',
          code: 'DLV-101',
          title: 'Stage Mover',
          stage: 'FIELD_MEASURED',
          stageEnteredAtMs: 3000,
          createdAtMs: 500,
        },
        {
          id: 'd-2',
          workspaceId: 'ws-1',
          code: 'DLV-419',
          title: 'Cleared Bottleneck',
          stage: 'POLICY_OR_HUMAN_REVIEW',
          stageEnteredAtMs: 2000,
          createdAtMs: 600,
        },
      ],
      [{ deliverableCode: 'DLV-419', stage: 'POLICY_OR_HUMAN_REVIEW', queueWaitMs: 660_000 }],
    );

    const updatedMatrix = new THREE.Matrix4();
    capsulesMesh.getMatrixAt(0, updatedMatrix);
    const updatedPos = new THREE.Vector3().setFromMatrixPosition(updatedMatrix);
    expect(updatedPos.distanceTo(initialPos)).toBeGreaterThan(5);

    // Tick clears bottlenecks without listing DLV-419 in tick.capsules.
    world.applyCivicTick({
      weather: 'CLEAR',
      metroTrams: [],
      capsules: [
        {
          deliverableCode: 'DLV-101',
          stage: 'FIELD_MEASURED',
          stratum: 'L+1',
          progress01: 6 / 7,
          isBottlenecked: false,
        },
      ],
      bottlenecks: [],
    });

    expect(world.getSceneStateSummary().highlightedBottleneckCodes).toEqual([]);
    expect(bottleneckMesh.count).toBe(0);
    expect(bottleneckMesh.visible).toBe(false);

    const capsuleColor = new THREE.Color();
    capsulesMesh.getColorAt(1, capsuleColor);
    const expectedHealthyCyan = new THREE.Color('#38bdf8');
    expect(capsuleColor.r).toBeCloseTo(expectedHealthyCyan.r, 4);
    expect(capsuleColor.g).toBeCloseTo(expectedHealthyCyan.g, 4);
    expect(capsuleColor.b).toBeCloseTo(expectedHealthyCyan.b, 4);

    const clearedTarget = world.getTransitTargets().find((t) => t.id === 'DLV-419');
    expect(clearedTarget).toBeDefined();
    expect(clearedTarget?.isBottlenecked).toBe(false);
    expect(clearedTarget?.queueWaitMs).toBeUndefined();

    world.dispose();
  });
});

// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import * as THREE from 'three';
import { buildApprovalGateSurface, buildJointVentureVisaSurface } from '@botworld/a2ui';
import { buildCitizenAvatarGroup, setCitizenCollarAlert } from '../src/world/pets-geometry.js';
import { CivicWorldController } from '../src/world/civic-scene.js';
import { A2uiSurfaceRenderer } from '../src/a2ui/A2uiSurfaceRenderer.js';
import { CityHallTreatyDrawer } from '../src/components/CityHallTreatyDrawer.js';
import { App } from '../src/App.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  cleanup();
});

describe('3D Hover-Collar 403/Visa Indicators, ApprovalGateCard & CityHallTreatyDrawer', () => {
  it('toggles_amber_403_question_beacon_and_teal_work_visa_gem_with_zero_SkinnedMesh_bones', () => {
    const avatar = buildCitizenAvatarGroup({
      kind: 'BOT_PET',
      shape: 'squircle',
      primaryColorHex: '#38bdf8',
      collarColorHex: '#64748b',
      accessory: 'visor',
    });

    setCitizenCollarAlert(avatar, 'AMBER_QUESTION_403');
    const beacon = avatar.getObjectByName('CollarAlertBeacon') as THREE.Mesh | undefined;
    expect(beacon).toBeDefined();
    expect(beacon?.visible).toBe(true);
    expect(beacon?.userData.indicator).toBe('AMBER_QUESTION_403');
    expect(
      (beacon!.material as THREE.MeshStandardMaterial).color.equals(new THREE.Color('#f59e0b')),
    ).toBe(true);

    setCitizenCollarAlert(avatar, 'VISA_TEAL_GEM');
    expect(beacon?.visible).toBe(true);
    expect(beacon?.userData.indicator).toBe('VISA_TEAL_GEM');
    expect(
      (beacon!.material as THREE.MeshStandardMaterial).color.equals(new THREE.Color('#14b8a6')),
    ).toBe(true);

    setCitizenCollarAlert(avatar, 'NONE');
    expect(beacon?.visible).toBe(false);
    expect(beacon?.userData.indicator).toBe('NONE');

    let skinnedCount = 0;
    avatar.traverse((obj) => {
      if (obj instanceof THREE.SkinnedMesh) skinnedCount++;
    });
    expect(skinnedCount).toBe(0);
  });

  it('renders ApprovalGateCard and JointVentureVisaCard natively and dispatches human decisions', () => {
    const onAction = vi.fn();
    const gateStream = buildApprovalGateSurface('surf-gate-1', {
      id: 'appr-99',
      workspaceId: 'ws-1',
      actorOccupantId: 'bot-2',
      actionKey: 'Blueprint.PublishPublic',
      deliverableCode: 'DLV-501',
      summary: 'Publish 24h Client Fulfillment Showroom',
      status: 'PENDING',
      createdAtMs: 1000,
    });

    const { rerender } = render(<A2uiSurfaceRenderer envelopes={gateStream} onAction={onAction} />);
    expect(screen.getByText(/HTTP 403 • Human Approval Required/i)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Approve Once/i }));
    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({ surfaceId: 'surf-gate-1', actionId: 'approve_gate_request' }),
    );
    fireEvent.click(screen.getByRole('button', { name: /Reject/i }));
    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({ surfaceId: 'surf-gate-1', actionId: 'reject_gate_request' }),
    );

    const visaStream = buildJointVentureVisaSurface(
      'surf-visa-1',
      {
        id: 'visa-7',
        hostWorkspaceId: 'ws-host',
        homeWorkspaceId: 'ws-partner',
        botOccupantId: 'bot-envoy',
        allowedActions: ['deliverables.advance'],
        allowedDeliverableCodes: ['DLV-901'],
        status: 'ACTIVE',
        issuedAtMs: 1000,
        expiresAtMs: 90_000,
      },
      'Helios x Atlas Embassy',
    );
    rerender(<A2uiSurfaceRenderer envelopes={visaStream} onAction={onAction} />);
    expect(screen.getByText(/Helios x Atlas Embassy/i)).toBeDefined();
    expect(screen.getByText(/deliverables\.advance/i)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Revoke Work Visa/i }));
    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({ surfaceId: 'surf-visa-1', actionId: 'revoke_work_visa' }),
    );
  });

  it('displays Workspace Credits escrow balances, Work Visas, and City Hall proposal ballots in CityHallTreatyDrawer', () => {
    const onVote = vi.fn();
    const onRevokeVisa = vi.fn();
    render(
      <CityHallTreatyDrawer
        open={true}
        creditsBalance={{ availableUnits: 1450, heldEscrowUnits: 350 }}
        visas={[
          {
            id: 'visa-77',
            treatyId: 'treaty-77',
            hostWorkspaceId: 'ws-1',
            homeWorkspaceId: 'ws-partner',
            botOccupantId: 'visa-bot-77',
            allowedActions: ['deliverables.advance'],
            allowedDeliverableCodes: ['DLV-77'],
            status: 'ACTIVE',
            issuedAtMs: 1000,
            expiresAtMs: 90_000,
          },
        ]}
        proposals={[
          {
            id: 'prop-1',
            proposerOccupantId: 'bot-1',
            proposerKind: 'WORKSPACE_BOT',
            proposerWorkspaceId: 'ws-1',
            category: 'AMENITY_UPGRADE',
            title: 'Add Latency Track to Skill Eval Arena',
            description: 'Benchmark SOP SLA cycle times publicly.',
            status: 'OPEN',
            createdAtMs: 1000,
          },
        ]}
        onVote={onVote}
        onRevokeVisa={onRevokeVisa}
      />,
    );

    expect(screen.getByText(/1,450 Credits/i)).toBeDefined();
    expect(screen.getByText(/350 Credits/i)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Vote For/i }));
    expect(onVote).toHaveBeenCalledWith('prop-1', 'FOR');
    fireEvent.click(screen.getByRole('button', { name: /Vote Against/i }));
    expect(onVote).toHaveBeenCalledWith('prop-1', 'AGAINST');

    fireEvent.click(screen.getByRole('button', { name: /Revoke Work Visa/i }));
    expect(onRevokeVisa).toHaveBeenCalledWith('visa-77');
  });

  it('syncs citizen.collarIndicator and WebSocket citizen_collar_alert / citizenCollarAlert frames in scene and App', () => {
    const world = new CivicWorldController();
    world.syncCitizens([
      {
        occupantId: 'bot-steward-1',
        displayName: 'Ops Steward Bot',
        kind: 'WORKSPACE_BOT',
        collarIndicator: 'AMBER_QUESTION_403',
        x: 0,
        y: 0,
        z: 0,
        rotY: 0,
        stratum: 'L0',
      },
    ]);
    const avatar = world.getScene().getObjectByName('citizen:bot-steward-1') as THREE.Group;
    expect(avatar.getObjectByName('CollarAlertBeacon')?.visible).toBe(true);
    expect(avatar.getObjectByName('CollarAlertBeacon')?.userData.indicator).toBe(
      'AMBER_QUESTION_403',
    );
    world.dispose();

    const sockets: Array<{ emitMessage: (payload: unknown) => void }> = [];
    class MockWebSocket {
      private listeners = new Map<string, Set<(event: unknown) => void>>();
      constructor() {
        sockets.push({
          emitMessage: (payload: unknown) => {
            for (const cb of this.listeners.get('message') ?? []) {
              cb({ data: JSON.stringify(payload) });
            }
          },
        });
      }
      addEventListener(type: string, cb: (event: unknown) => void): void {
        let set = this.listeners.get(type);
        if (!set) {
          set = new Set();
          this.listeners.set(type, set);
        }
        set.add(cb);
      }
      removeEventListener(type: string, cb: (event: unknown) => void): void {
        this.listeners.get(type)?.delete(cb);
      }
      send(): void {}
      close(): void {
        this.listeners.clear();
      }
    }
    vi.stubGlobal('WebSocket', MockWebSocket);
    const collarSpy = vi.spyOn(CivicWorldController.prototype, 'setCitizenCollarIndicator');

    render(<App wsUrl="ws://localhost:3001/ws/world" />);
    act(() => {
      sockets[0].emitMessage({
        type: 'citizen_collar_alert',
        occupantId: 'bot-steward-1',
        indicator: 'AMBER_QUESTION_403',
        approvalRequestId: 'appr-99',
      });
    });
    expect(collarSpy).toHaveBeenCalledWith('bot-steward-1', 'AMBER_QUESTION_403');

    act(() => {
      sockets[0].emitMessage({
        type: 'citizenCollarAlert',
        occupantId: 'bot-steward-1',
        indicator: 'VISA_TEAL_GEM',
        visaId: 'visa-7',
      });
    });
    expect(collarSpy).toHaveBeenCalledWith('bot-steward-1', 'VISA_TEAL_GEM');
  });
});

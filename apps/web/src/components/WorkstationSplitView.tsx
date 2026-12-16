import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  DELIVERABLE_STAGES,
  type CitizenAvatarSpec,
  type ConnectedCitizen,
  type DeliverableBottleneckAlert,
  type DeliverableRecord,
} from '@botworld/shared';
import { type A2uiEnvelope } from '@botworld/a2ui';
import {
  A2uiSurfaceRenderer,
  formatStageLabel,
  type A2uiSurfaceActionEvent,
} from '../a2ui/A2uiSurfaceRenderer.js';
import { buildCitizenAvatarGroup, setCitizenCollarAlert } from '../world/pets-geometry.js';
import { canInitializeWebGL, disposeObjectSubtree } from '../world/webgl-support.js';

export interface WorkstationSplitViewProps {
  deliverables: ReadonlyArray<DeliverableRecord>;
  envelopes: ReadonlyArray<A2uiEnvelope>;
  onAction: (action: A2uiSurfaceActionEvent) => void;
  citizens?: ReadonlyArray<ConnectedCitizen>;
  bottlenecks?: ReadonlyArray<DeliverableBottleneckAlert>;
  selectedDeliverableCode?: string | null;
  onSelectDeliverable?: (code: string) => void;
  selectedCitizenId?: string | null;
  onSelectCitizen?: (occupantId: string) => void;
  onExitWorkstation?: () => void;
}

const DEFAULT_DESK_CITIZEN: ConnectedCitizen = {
  occupantId: 'desk-operator-1',
  displayName: 'Ops Steward Bot',
  kind: 'WORKSPACE_BOT',
  avatar: {
    kind: 'BOT_PET',
    shape: 'squircle',
    primaryColorHex: '#38bdf8',
    collarColorHex: '#10b981',
    accessory: 'headphones',
  },
  x: 0,
  y: 0,
  z: 0,
  rotY: 0,
  stratum: 'L0',
};

function resolveAvatarForDesk(citizen: ConnectedCitizen): CitizenAvatarSpec {
  if (citizen.avatar) {
    return citizen.avatar;
  }
  if (citizen.kind === 'HUMAN_USER') {
    return {
      kind: 'HUMAN_DEPTH_HEAD',
      depthMeshUrl: 'inline://default-human-depth-grid',
      primaryColorHex: '#d99b78',
      collarColorHex: '#38bdf8',
      accessory: 'none',
    };
  }
  return {
    kind: 'BOT_PET',
    shape: 'blob',
    primaryColorHex: '#689fd8',
    collarColorHex: '#38bdf8',
    accessory: 'antenna',
  };
}

function CitizenDeskMiniViewport({
  citizen,
}: {
  citizen: ConnectedCitizen;
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const avatarSlotRef = useRef<THREE.Group | null>(null);
  const avatarGroupRef = useRef<THREE.Group | null>(null);
  const [webglActive, setWebglActive] = useState(false);

  const avatarSpec = useMemo(() => resolveAvatarForDesk(citizen), [citizen]);

  // Mount scene, lights, desk pad, and optional WebGLRenderer once per viewport lifecycle.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#090f1f');
    const hemi = new THREE.HemisphereLight('#e2e8f0', '#0f172a', 1.1);
    const key = new THREE.DirectionalLight('#f8fafc', 1.4);
    key.position.set(2.5, 4, 3);
    scene.add(hemi, key);

    const padGeo = new THREE.CylinderGeometry(1.05, 1.15, 0.14, 24);
    const padMat = new THREE.MeshStandardMaterial({
      color: '#1e293b',
      roughness: 0.4,
      metalness: 0.5,
    });
    const deskPad = new THREE.Mesh(padGeo, padMat);
    deskPad.position.set(0, -0.07, 0);
    scene.add(deskPad);

    const avatarSlot = new THREE.Group();
    avatarSlot.name = 'DeskCitizenSlot';
    scene.add(avatarSlot);
    avatarSlotRef.current = avatarSlot;

    const width = Math.max(220, canvas.clientWidth || 280);
    const height = Math.max(150, canvas.clientHeight || 170);
    const camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 50);
    camera.position.set(0, 1.35, 3.6);
    camera.lookAt(0, 0.9, 0);

    if (!canInitializeWebGL()) {
      setWebglActive(false);
      return () => {
        avatarSlotRef.current = null;
        disposeObjectSubtree(scene);
        scene.clear();
      };
    }

    let renderer: THREE.WebGLRenderer | null = null;
    let rafId = 0;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
      renderer.setSize(width, height, false);
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      setWebglActive(true);

      let lastTime = performance.now();
      const renderTick = (now: number): void => {
        const dtSec = Math.min(0.1, Math.max(0, (now - lastTime) / 1000));
        lastTime = now;
        avatarSlot.rotation.y += dtSec * 0.65;
        renderer?.render(scene, camera);
        rafId = window.requestAnimationFrame(renderTick);
      };
      rafId = window.requestAnimationFrame(renderTick);
    } catch {
      setWebglActive(false);
    }

    return () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
      }
      avatarSlotRef.current = null;
      renderer?.dispose();
      disposeObjectSubtree(scene);
      scene.clear();
    };
  }, []);

  // Swap only the floating-head avatar mesh when the selected citizen avatar spec changes.
  useEffect(() => {
    const slot = avatarSlotRef.current;
    if (!slot) {
      return;
    }
    const avatarGroup = buildCitizenAvatarGroup(avatarSpec);
    avatarGroupRef.current = avatarGroup;
    setCitizenCollarAlert(avatarGroup, citizen.collarIndicator ?? 'NONE');
    slot.add(avatarGroup);
    return () => {
      if (avatarGroupRef.current === avatarGroup) {
        avatarGroupRef.current = null;
      }
      slot.remove(avatarGroup);
      disposeObjectSubtree(avatarGroup);
    };
  }, [avatarSpec]);

  // Update collar beacon state in-place without rebuilding the avatar mesh.
  useEffect(() => {
    if (avatarGroupRef.current) {
      setCitizenCollarAlert(avatarGroupRef.current, citizen.collarIndicator ?? 'NONE');
    }
  }, [citizen.collarIndicator]);

  return (
    <div
      data-testid="citizen-desk-viewport"
      style={{
        position: 'relative',
        borderRadius: 12,
        overflow: 'hidden',
        border: '1px solid rgba(56, 189, 248, 0.28)',
        background: 'radial-gradient(circle at 50% 35%, rgba(56, 189, 248, 0.16), #090f1f 75%)',
        height: 180,
      }}
    >
      <canvas
        ref={canvasRef}
        aria-label={`3D citizen desk viewport for ${citizen.displayName}`}
        style={{ width: '100%', height: '100%', display: 'block' }}
      />
      <div
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: 10,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span
            style={{
              fontSize: 10,
              fontWeight: 700,
              letterSpacing: '0.06em',
              padding: '2px 7px',
              borderRadius: 999,
              backgroundColor: 'rgba(15, 23, 42, 0.85)',
              color: '#7dd3fc',
              border: '1px solid rgba(56, 189, 248, 0.35)',
            }}
          >
            DESK CAM • {citizen.stratum ?? 'L0'}
          </span>
          <span
            style={{
              fontSize: 10,
              padding: '2px 6px',
              borderRadius: 999,
              backgroundColor: 'rgba(15, 23, 42, 0.85)',
              color: webglActive ? '#6ee7b7' : '#94a3b8',
              border: '1px solid rgba(148, 163, 184, 0.25)',
            }}
          >
            {webglActive ? 'WebGL Live' : '3D Rig Ready'}
          </span>
        </div>

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-end',
            backgroundColor: 'rgba(2, 6, 23, 0.72)',
            padding: '6px 9px',
            borderRadius: 8,
            border: '1px solid rgba(148, 163, 184, 0.2)',
          }}
        >
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, color: '#f8fafc' }}>
              {citizen.displayName}
            </div>
            <div style={{ fontSize: 10, color: '#94a3b8' }}>
              {citizen.kind} •{' '}
              {avatarSpec.kind === 'BOT_PET' ? `Shape: ${avatarSpec.shape}` : 'Volumetric Head'}
            </div>
          </div>
          <span
            style={{
              width: 10,
              height: 10,
              borderRadius: 999,
              backgroundColor: avatarSpec.collarColorHex,
              boxShadow: `0 0 8px ${avatarSpec.collarColorHex}`,
            }}
          />
        </div>
      </div>
    </div>
  );
}

/**
 * Split Workstation Mode (`Tab`): 30% live 3D citizen-desk mini-viewport + roster
 * paired with a 70% horizontal 8-stage Deliverable Metro bar and A2UI surface stream.
 */
export function WorkstationSplitView({
  deliverables,
  envelopes,
  onAction,
  citizens,
  bottlenecks = [],
  selectedDeliverableCode,
  onSelectDeliverable,
  selectedCitizenId,
  onSelectCitizen,
  onExitWorkstation,
}: WorkstationSplitViewProps): React.JSX.Element {
  const effectiveCitizens = useMemo(
    () => (citizens && citizens.length > 0 ? citizens : [DEFAULT_DESK_CITIZEN]),
    [citizens],
  );

  const bottleneckByCode = useMemo(() => {
    const map = new Map<string, DeliverableBottleneckAlert>();
    for (const alert of bottlenecks) {
      map.set(alert.deliverableCode, alert);
    }
    return map;
  }, [bottlenecks]);

  const [internalSelectedCode, setInternalSelectedCode] = useState<string | null>(
    () => bottlenecks[0]?.deliverableCode ?? deliverables[0]?.code ?? null,
  );
  const [internalCitizenId, setInternalCitizenId] = useState<string>(
    () => effectiveCitizens[0]?.occupantId ?? DEFAULT_DESK_CITIZEN.occupantId,
  );

  const activeDeliverableCode =
    selectedDeliverableCode !== undefined ? selectedDeliverableCode : internalSelectedCode;
  const activeDeliverable =
    deliverables.find((d) => d.code === activeDeliverableCode) ?? deliverables[0] ?? null;

  const activeCitizenId = selectedCitizenId ?? internalCitizenId;
  const activeCitizen =
    effectiveCitizens.find((c) => c.occupantId === activeCitizenId) ?? effectiveCitizens[0];

  const handleSelectDeliverable = (code: string): void => {
    setInternalSelectedCode(code);
    onSelectDeliverable?.(code);
  };

  const handleSelectCitizen = (occupantId: string): void => {
    setInternalCitizenId(occupantId);
    onSelectCitizen?.(occupantId);
  };

  const stageCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const stage of DELIVERABLE_STAGES) {
      counts.set(stage, 0);
    }
    for (const d of deliverables) {
      counts.set(d.stage, (counts.get(d.stage) ?? 0) + 1);
    }
    return counts;
  }, [deliverables]);

  const activeStageIndex = activeDeliverable
    ? DELIVERABLE_STAGES.indexOf(activeDeliverable.stage)
    : -1;
  const activeIsBottlenecked = activeDeliverable
    ? bottleneckByCode.has(activeDeliverable.code)
    : false;

  return (
    <section
      aria-label="Workstation Split View"
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        minHeight: 0,
        backgroundColor: '#020617',
        color: '#f8fafc',
        fontFamily: 'ui-sans-serif, system-ui, -apple-system, sans-serif',
      }}
    >
      {/* Workstation Mode Banner */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '10px 16px',
          borderBottom: '1px solid rgba(148, 163, 184, 0.2)',
          backgroundColor: '#0b1224',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span
            style={{
              fontSize: 12,
              fontWeight: 700,
              letterSpacing: '0.04em',
              padding: '3px 9px',
              borderRadius: 6,
              backgroundColor: 'rgba(56, 189, 248, 0.16)',
              color: '#38bdf8',
              border: '1px solid rgba(56, 189, 248, 0.4)',
            }}
          >
            Workstation Mode
          </span>
          <span style={{ fontSize: 12, color: '#94a3b8' }}>
            30% Desk Viewport & Roster • 70% 8-Stage Metro & A2UI Card Stream
          </span>
        </div>

        {onExitWorkstation ? (
          <button
            type="button"
            onClick={onExitWorkstation}
            style={{
              backgroundColor: 'rgba(148, 163, 184, 0.14)',
              border: '1px solid rgba(148, 163, 184, 0.3)',
              borderRadius: 7,
              color: '#e2e8f0',
              fontSize: 12,
              fontWeight: 600,
              padding: '5px 11px',
              cursor: 'pointer',
            }}
          >
            Return to 3D World (Tab)
          </button>
        ) : null}
      </div>

      {/* 30% / 70% Split Body */}
      <div
        style={{
          display: 'flex',
          flex: 1,
          minHeight: 0,
          overflow: 'hidden',
        }}
      >
        {/* Left 30%: Live 3D Citizen-Desk Mini-Viewport + Citizen/Deliverable Roster */}
        <aside
          data-testid="workstation-left-pane"
          style={{
            flex: '0 0 30%',
            minWidth: 260,
            maxWidth: 420,
            borderRight: '1px solid rgba(148, 163, 184, 0.18)',
            backgroundColor: '#080e1d',
            padding: 14,
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            overflowY: 'auto',
          }}
        >
          <CitizenDeskMiniViewport citizen={activeCitizen} />

          {/* Citizen Roster */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div
              style={{
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
                color: '#94a3b8',
              }}
            >
              Citizen Roster ({effectiveCitizens.length})
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {effectiveCitizens.map((citizen) => {
                const selected = citizen.occupantId === activeCitizen.occupantId;
                return (
                  <button
                    key={citizen.occupantId}
                    type="button"
                    onClick={() => handleSelectCitizen(citizen.occupantId)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '8px 10px',
                      borderRadius: 8,
                      textAlign: 'left',
                      cursor: 'pointer',
                      backgroundColor: selected
                        ? 'rgba(56, 189, 248, 0.14)'
                        : 'rgba(15, 23, 42, 0.7)',
                      border: selected
                        ? '1px solid rgba(56, 189, 248, 0.45)'
                        : '1px solid rgba(148, 163, 184, 0.15)',
                      color: '#f8fafc',
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 12,
                          fontWeight: 600,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {citizen.displayName}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 10, color: '#94a3b8' }}>{citizen.kind}</span>
                        {citizen.collarIndicator === 'AMBER_QUESTION_403' ? (
                          <span
                            style={{
                              fontSize: 9,
                              fontWeight: 700,
                              padding: '1px 5px',
                              borderRadius: 999,
                              backgroundColor: 'rgba(245, 158, 11, 0.2)',
                              color: '#fcd34d',
                              border: '1px solid rgba(245, 158, 11, 0.45)',
                            }}
                          >
                            403 Gate
                          </span>
                        ) : citizen.collarIndicator === 'VISA_TEAL_GEM' ? (
                          <span
                            style={{
                              fontSize: 9,
                              fontWeight: 700,
                              padding: '1px 5px',
                              borderRadius: 999,
                              backgroundColor: 'rgba(20, 184, 166, 0.2)',
                              color: '#5eead4',
                              border: '1px solid rgba(20, 184, 166, 0.45)',
                            }}
                          >
                            Work Visa
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <span
                      style={{
                        fontSize: 10,
                        color: '#94a3b8',
                        fontFamily: 'ui-monospace, monospace',
                      }}
                    >
                      {citizen.stratum ?? 'L0'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Deliverable Roster */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div
              style={{
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
                color: '#94a3b8',
              }}
            >
              Deliverable Roster ({deliverables.length})
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {deliverables.length === 0 ? (
                <div style={{ fontSize: 12, color: '#64748b', padding: 8 }}>
                  No deliverables active.
                </div>
              ) : (
                deliverables.map((dlv) => {
                  const isSelected = activeDeliverable?.code === dlv.code;
                  const alert = bottleneckByCode.get(dlv.code);
                  return (
                    <button
                      key={dlv.id}
                      type="button"
                      onClick={() => handleSelectDeliverable(dlv.code)}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                        padding: '9px 10px',
                        borderRadius: 8,
                        textAlign: 'left',
                        cursor: 'pointer',
                        backgroundColor: isSelected
                          ? 'rgba(56, 189, 248, 0.14)'
                          : 'rgba(15, 23, 42, 0.75)',
                        border: isSelected
                          ? '1px solid rgba(56, 189, 248, 0.5)'
                          : alert
                            ? '1px solid rgba(245, 158, 11, 0.4)'
                            : '1px solid rgba(148, 163, 184, 0.15)',
                        color: '#f8fafc',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 6,
                        }}
                      >
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 700,
                            color: '#7dd3fc',
                            fontFamily: 'ui-monospace, monospace',
                          }}
                        >
                          {dlv.code}
                        </span>
                        {alert ? (
                          <span
                            style={{
                              fontSize: 9,
                              fontWeight: 700,
                              padding: '1px 6px',
                              borderRadius: 999,
                              backgroundColor: 'rgba(245, 158, 11, 0.2)',
                              color: '#fcd34d',
                              border: '1px solid rgba(245, 158, 11, 0.45)',
                            }}
                          >
                            BOTTLENECK
                          </span>
                        ) : null}
                      </div>
                      <div style={{ fontSize: 12, fontWeight: 500, color: '#e2e8f0' }}>
                        {dlv.title}
                      </div>
                      <div style={{ fontSize: 10, color: '#94a3b8' }}>
                        {formatStageLabel(dlv.stage)}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </aside>

        {/* Right 70%: Horizontal 8-Stage Deliverable Metro Bar + A2uiSurfaceRenderer Card Stream */}
        <main
          data-testid="workstation-right-pane"
          style={{
            flex: '1 1 70%',
            minWidth: 0,
            padding: 16,
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
            overflowY: 'auto',
          }}
        >
          {/* Horizontal 8-Stage Deliverable Metro Bar */}
          <div
            data-testid="workstation-metro-bar"
            style={{
              backgroundColor: '#0f172a',
              border: '1px solid rgba(148, 163, 184, 0.22)',
              borderRadius: 12,
              padding: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 700,
                    letterSpacing: '0.08em',
                    textTransform: 'uppercase',
                    color: '#94a3b8',
                  }}
                >
                  8-Stage Deliverable Metro Line
                </span>
                {activeDeliverable ? (
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      padding: '2px 8px',
                      borderRadius: 999,
                      backgroundColor: activeIsBottlenecked
                        ? 'rgba(245, 158, 11, 0.18)'
                        : 'rgba(56, 189, 248, 0.16)',
                      color: activeIsBottlenecked ? '#fcd34d' : '#7dd3fc',
                      border: activeIsBottlenecked
                        ? '1px solid rgba(245, 158, 11, 0.45)'
                        : '1px solid rgba(56, 189, 248, 0.4)',
                      fontFamily: 'ui-monospace, monospace',
                    }}
                  >
                    {activeDeliverable.code} • {activeDeliverable.stage}
                  </span>
                ) : null}
              </div>
              <span style={{ fontSize: 11, color: '#94a3b8' }}>
                {deliverables.length} tracked deliverable{deliverables.length === 1 ? '' : 's'}
              </span>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(8, minmax(0, 1fr))',
                gap: 6,
                overflowX: 'auto',
              }}
            >
              {DELIVERABLE_STAGES.map((stage, idx) => {
                const isCurrent = idx === activeStageIndex;
                const isCompleted = activeStageIndex >= 0 && idx < activeStageIndex;
                const count = stageCounts.get(stage) ?? 0;
                const dotColor = isCurrent
                  ? activeIsBottlenecked
                    ? '#f59e0b'
                    : '#38bdf8'
                  : isCompleted
                    ? '#10b981'
                    : '#475569';

                return (
                  <div
                    key={stage}
                    title={stage}
                    style={{
                      padding: '8px 6px',
                      borderRadius: 8,
                      border: `1px solid ${
                        isCurrent
                          ? dotColor
                          : isCompleted
                            ? 'rgba(16, 185, 129, 0.3)'
                            : 'rgba(148, 163, 184, 0.16)'
                      }`,
                      backgroundColor: isCurrent
                        ? activeIsBottlenecked
                          ? 'rgba(245, 158, 11, 0.14)'
                          : 'rgba(56, 189, 248, 0.14)'
                        : isCompleted
                          ? 'rgba(16, 185, 129, 0.08)'
                          : 'rgba(15, 23, 42, 0.65)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                      minWidth: 80,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                      }}
                    >
                      <span
                        style={{
                          width: 16,
                          height: 16,
                          borderRadius: 999,
                          backgroundColor: dotColor,
                          color: '#020617',
                          fontSize: 10,
                          fontWeight: 800,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        {idx + 1}
                      </span>
                      {count > 0 ? (
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 700,
                            color: '#cbd5e1',
                            fontFamily: 'ui-monospace, monospace',
                          }}
                        >
                          {count}
                        </span>
                      ) : null}
                    </div>
                    <div
                      style={{
                        fontSize: 10,
                        fontWeight: isCurrent ? 700 : 500,
                        color: isCurrent ? '#f8fafc' : isCompleted ? '#a7f3d0' : '#94a3b8',
                        lineHeight: 1.25,
                      }}
                    >
                      {formatStageLabel(stage)}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Native A2UI Surface Card Stream */}
          <A2uiSurfaceRenderer envelopes={envelopes} onAction={onAction} />
        </main>
      </div>
    </section>
  );
}

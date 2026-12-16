import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  CIVIC_LENS_MODES,
  ClientWorldFrameSchema,
  DELIVERABLE_STAGES,
  ServerWorldFrameSchema,
  UTILITY_GRID_KINDS,
  type CameraMode,
  type CivicLensMode,
  type ClientWorldFrame,
  type ConnectedCitizen,
  type DeliverableBottleneckAlert,
  type DeliverableCustodyEvent,
  type DeliverableRecord,
  type DeliverableStage,
  type TelemetryWeather,
  type UtilityGridKind,
  type UtilityGridStatus,
} from '@botworld/shared';
import {
  buildDeliverablePassportSurface,
  compileAgentOutputToA2ui,
  type A2uiEnvelope,
  type CivicUtilityGridMeter,
} from '@botworld/a2ui';
import { type A2uiSurfaceActionEvent } from './a2ui/A2uiSurfaceRenderer.js';
import { TransitPassPalette, type TransitJumpTarget } from './components/TransitPassPalette.js';
import { WorkstationSplitView } from './components/WorkstationSplitView.js';
import { CivicWorldController, type CivicSceneSummary } from './world/civic-scene.js';
import { canInitializeWebGL } from './world/webgl-support.js';

export interface AppProps {
  initialDeliverables?: ReadonlyArray<DeliverableRecord>;
  initialCustodyByDeliverable?: Readonly<Record<string, ReadonlyArray<DeliverableCustodyEvent>>>;
  initialBottlenecks?: ReadonlyArray<DeliverableBottleneckAlert>;
  initialCitizens?: ReadonlyArray<ConnectedCitizen>;
  initialUtilityGrids?: ReadonlyArray<CivicUtilityGridMeter>;
  initialWeather?: TelemetryWeather;
  initialHeadwayMs?: number;
  initialEnvelopes?: ReadonlyArray<A2uiEnvelope>;
  wsUrl?: string;
  preferredShardId?: string;
  localOccupantId?: string;
  onUserAction?: (action: A2uiSurfaceActionEvent) => void;
}

const DEFAULT_DELIVERABLES: DeliverableRecord[] = [
  {
    id: 'dlv-408',
    workspaceId: 'ws-acme',
    code: 'DLV-408',
    title: '24h Client Fulfillment & QA SOP — Variant B',
    stage: 'POLICY_OR_HUMAN_REVIEW',
    stageEnteredAtMs: 1_734_350_000_000,
    createdAtMs: 1_734_340_000_000,
  },
  {
    id: 'dlv-419',
    workspaceId: 'ws-acme',
    code: 'DLV-419',
    title: 'Verified Outbound Q4 Batch',
    stage: 'DETERMINISTIC_QA_GATE',
    stageEnteredAtMs: 1_734_351_000_000,
    createdAtMs: 1_734_341_000_000,
  },
  {
    id: 'dlv-422',
    workspaceId: 'ws-acme',
    code: 'DLV-422',
    title: 'Blueprint Boulevard Showroom Pack',
    stage: 'IN_PRODUCTION',
    stageEnteredAtMs: 1_734_352_000_000,
    createdAtMs: 1_734_342_000_000,
  },
];

const DEFAULT_CUSTODY_BY_CODE: Record<string, DeliverableCustodyEvent[]> = {
  'DLV-408': [
    {
      id: 'cust-408-1',
      deliverableId: 'dlv-408',
      workspaceId: 'ws-partner-northstar',
      occupantId: 'visa-bot-9',
      fromStage: 'ASSEMBLED',
      toStage: 'DETERMINISTIC_QA_GATE',
      activeCycleMs: 120_000,
      queueWaitMs: 30_000,
      utilityUnits: 2,
      createdAtMs: 1_734_346_000_000,
    },
    {
      id: 'cust-408-2',
      deliverableId: 'dlv-408',
      workspaceId: 'ws-acme',
      occupantId: 'bot-steward-1',
      fromStage: 'DETERMINISTIC_QA_GATE',
      toStage: 'POLICY_OR_HUMAN_REVIEW',
      activeCycleMs: 180_000,
      queueWaitMs: 660_000,
      utilityUnits: 3,
      createdAtMs: 1_734_350_000_000,
    },
  ],
  'DLV-419': [
    {
      id: 'cust-419-1',
      deliverableId: 'dlv-419',
      workspaceId: 'ws-acme',
      occupantId: 'bot-outbound-4',
      fromStage: 'ASSEMBLED',
      toStage: 'DETERMINISTIC_QA_GATE',
      activeCycleMs: 95_000,
      queueWaitMs: 15_000,
      utilityUnits: 2,
      createdAtMs: 1_734_351_000_000,
    },
  ],
  'DLV-422': [],
};

const DEFAULT_BOTTLENECKS: DeliverableBottleneckAlert[] = [
  {
    deliverableCode: 'DLV-408',
    stage: 'POLICY_OR_HUMAN_REVIEW',
    queueWaitMs: 660_000,
  },
];

const DEFAULT_CITIZENS: ConnectedCitizen[] = [
  {
    occupantId: 'human-founder-1',
    displayName: 'Founder Operator',
    kind: 'HUMAN_USER',
    workspaceId: 'ws-acme',
    avatar: {
      kind: 'HUMAN_DEPTH_HEAD',
      depthMeshUrl: 'inline://founder-depth-head',
      primaryColorHex: '#d99b78',
      collarColorHex: '#38bdf8',
      accessory: 'visor',
    },
    x: -2,
    y: 0,
    z: 2,
    rotY: 0,
    stratum: 'L0',
  },
  {
    occupantId: 'bot-steward-1',
    displayName: 'Ops Steward Bot',
    kind: 'WORKSPACE_BOT',
    workspaceId: 'ws-acme',
    avatar: {
      kind: 'BOT_PET',
      shape: 'squircle',
      primaryColorHex: '#38bdf8',
      collarColorHex: '#10b981',
      accessory: 'headphones',
    },
    x: 4,
    y: 0,
    z: -3,
    rotY: 0.4,
    stratum: 'L0',
  },
  {
    occupantId: 'visa-bot-9',
    displayName: 'Northstar Visa Envoy',
    kind: 'VISITING_VISA_BOT',
    workspaceId: 'ws-partner-northstar',
    avatar: {
      kind: 'BOT_PET',
      shape: 'gem',
      primaryColorHex: '#a78bfa',
      collarColorHex: '#f59e0b',
      accessory: 'antenna',
      visaGemColorHex: '#38bdf8',
    },
    x: 8,
    y: 0,
    z: 4,
    rotY: -0.6,
    stratum: 'L0',
  },
  {
    occupantId: 'bot-outbound-4',
    displayName: 'Outbound Verifier Bot',
    kind: 'CIVIC_INFRA_BOT',
    workspaceId: 'ws-acme',
    avatar: {
      kind: 'BOT_PET',
      shape: 'shield',
      primaryColorHex: '#34d399',
      collarColorHex: '#38bdf8',
      accessory: 'snapback_cap',
    },
    x: -6,
    y: 0,
    z: -5,
    rotY: 1.1,
    stratum: 'L+1',
  },
];

const DEFAULT_UTILITY_GRIDS: CivicUtilityGridMeter[] = [
  {
    grid: 'COMPUTE_POWER',
    status: 'NOMINAL',
    usedUnits: 420,
    quotaCap: 1000,
    activeSubstation: 'PRIMARY_RUNNER_SUBSCRIPTIONS',
  },
  {
    grid: 'CONTEXT_FIBER',
    status: 'NOMINAL',
    usedUnits: 310,
    quotaCap: 1000,
    activeSubstation: 'PRIMARY_MCP_WEBHOOK_TRUNK',
  },
  {
    grid: 'MEMORY_WATERWORKS',
    status: 'NOMINAL',
    usedUnits: 265,
    quotaCap: 1000,
    activeSubstation: 'PRIMARY_VECTOR_S3_RESERVOIR',
  },
  {
    grid: 'SAFETY_SCRUB_PLANT',
    status: 'NOMINAL',
    usedUnits: 140,
    quotaCap: 1000,
    activeSubstation: 'PRIMARY_GATEKEEPER_SCRUBBER',
  },
];

const LENS_BUTTON_LABELS: Record<CivicLensMode, string> = {
  FULL_CITY: 'Full City',
  DELIVERABLE_XRAY: 'Supply-Chain X-Ray',
  UTILITY_GRIDS: 'Utility Grids',
  BOT_TRANSIT: 'Bot Transit',
  AMENITIES: 'Amenities',
};

const UTILITY_SHORT_LABELS: Record<UtilityGridKind, string> = {
  COMPUTE_POWER: 'Compute Power',
  CONTEXT_FIBER: 'Context Fiber',
  MEMORY_WATERWORKS: 'Memory Waterworks',
  SAFETY_SCRUB_PLANT: 'Safety Scrub',
};

const WEATHER_DISPLAY: Record<TelemetryWeather, { label: string; color: string; bg: string }> = {
  GOLDEN_TRADE_WINDS: {
    label: 'Golden Trade Winds',
    color: '#fcd34d',
    bg: 'rgba(245, 158, 11, 0.16)',
  },
  CLEAR: {
    label: 'Clear Skies',
    color: '#7dd3fc',
    bg: 'rgba(56, 189, 248, 0.16)',
  },
  RATE_LIMIT_STORM: {
    label: 'Rate-Limit Storm',
    color: '#fca5a5',
    bg: 'rgba(239, 68, 68, 0.16)',
  },
};

function buildInitialCivicStream(
  deliverables: ReadonlyArray<DeliverableRecord>,
  custodyByCode: Readonly<Record<string, ReadonlyArray<DeliverableCustodyEvent>>>,
  utilityGrids: ReadonlyArray<CivicUtilityGridMeter>,
  weather: TelemetryWeather,
): A2uiEnvelope[] {
  const passportStreams = deliverables.flatMap((dlv) =>
    buildDeliverablePassportSurface(
      `surf-${dlv.code.toLowerCase()}`,
      dlv,
      [...(custodyByCode[dlv.code] ?? [])],
    ),
  );

  const experimentStream = compileAgentOutputToA2ui({
    surfaceId: 'surf-exp-sop-24h',
    cardPayload: {
      component: 'FlowBlueprintExperimentCard',
      props: {
        blueprintId: 'bp-sop-24h',
        title: '24h Client Fulfillment SOP — A/B Throughput',
        domain: 'OPERATIONAL_PROCESS',
        variantALabel: 'Manual Queue Handoff',
        variantBLabel: 'Deterministic QA Gate',
        primaryMetricLabel: 'Fulfillment Cycle Time',
        variantAValue: '42m',
        variantBValue: '19m',
        winnerVariant: 'B',
      },
    },
  });

  const approvalStream = compileAgentOutputToA2ui({
    surfaceId: 'surf-approval-408',
    cardPayload: {
      component: 'ApprovalGateCard',
      props: {
        approvalId: 'appr-408',
        title: 'Tier-1 Human Release Gate — DLV-408',
        summary: 'Approve inter-company SOP Variant B handoff into live transit.',
        requestedByOccupantId: 'bot-steward-1',
        workspaceId: 'ws-acme',
        deliverableCode: 'DLV-408',
        riskLevel: 'MEDIUM',
        actions: [
          {
            actionId: 'approve_gate',
            label: 'Grant 403 Release',
            variant: 'primary',
            requiresHumanSession: true,
            payload: { approvalId: 'appr-408', deliverableCode: 'DLV-408' },
          },
        ],
      },
    },
  });

  const utilityStream = compileAgentOutputToA2ui({
    surfaceId: 'surf-utility-health',
    cardPayload: {
      component: 'CivicUtilityHealthCard',
      props: {
        workspaceId: 'ws-acme',
        weather,
        grids: [...utilityGrids],
      },
    },
  });

  const visaStream = compileAgentOutputToA2ui({
    surfaceId: 'surf-jv-northstar',
    cardPayload: {
      component: 'JointVentureVisaCard',
      props: {
        treatyId: 'treaty-acme-northstar',
        embassyName: 'Acme x Northstar Embassy Plot',
        hostWorkspaceId: 'ws-acme',
        partnerWorkspaceId: 'ws-partner-northstar',
        status: 'ACTIVE',
        sharedDeliverableCodes: ['DLV-408'],
        visitingOccupantId: 'visa-bot-9',
      },
    },
  });

  const briefingStream = compileAgentOutputToA2ui({
    surfaceId: 'surf-civic-briefing',
    rawText:
      'Shift telemetry briefing: ' +
      'CPA < $61 remained steady across Blueprint Boulevard while pneumatic capsule throughput reached 96% SLA. ' +
      'DLV-408 has been waiting 11m at POLICY_OR_HUMAN_REVIEW awaiting human sign-off. ' +
      'All four subterranean L-1 utility grids remain on primary substations with zero brownout failover events.',
  });

  return [
    ...passportStreams,
    ...experimentStream,
    ...approvalStream,
    ...utilityStream,
    ...visaStream,
    ...briefingStream,
  ];
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === 'undefined') {
    return false;
  }
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  return target.isContentEditable;
}

function getNextStage(current: DeliverableStage): DeliverableStage | null {
  const idx = DELIVERABLE_STAGES.indexOf(current);
  if (idx < 0 || idx >= DELIVERABLE_STAGES.length - 1) {
    return null;
  }
  return DELIVERABLE_STAGES[idx + 1];
}

/**
 * Root BotWorld Civic OS Shell:
 * - Top Civic HUD bar (4 Utility Grid meters, Transit Headway, Telemetry Weather, Camera toggle, 5 Lenses)
 * - Full 3D Civic World canvas (`CivicWorldController`, headless-safe in jsdom)
 * - `Tab` toggle to Split `WorkstationSplitView`
 * - `Cmd+K` / `Ctrl+K` zero-walk-tax `TransitPassPalette`
 */
export function App({
  initialDeliverables = DEFAULT_DELIVERABLES,
  initialCustodyByDeliverable = DEFAULT_CUSTODY_BY_CODE,
  initialBottlenecks = DEFAULT_BOTTLENECKS,
  initialCitizens = DEFAULT_CITIZENS,
  initialUtilityGrids = DEFAULT_UTILITY_GRIDS,
  initialWeather = 'CLEAR',
  initialHeadwayMs = 22_500,
  initialEnvelopes,
  wsUrl,
  preferredShardId,
  localOccupantId,
  onUserAction,
}: AppProps): React.JSX.Element {
  const [deliverables, setDeliverables] = useState<DeliverableRecord[]>(() => [
    ...initialDeliverables,
  ]);
  const [custodyByCode, setCustodyByCode] = useState<
    Record<string, DeliverableCustodyEvent[]>
  >(() => {
    const out: Record<string, DeliverableCustodyEvent[]> = {};
    for (const [k, v] of Object.entries(initialCustodyByDeliverable)) {
      out[k] = [...v];
    }
    return out;
  });
  const [bottlenecks, setBottlenecks] = useState<DeliverableBottleneckAlert[]>(() => [
    ...initialBottlenecks,
  ]);
  const [citizens, setCitizens] = useState<ConnectedCitizen[]>(() => [...initialCitizens]);
  const [utilityGrids] = useState<CivicUtilityGridMeter[]>(() => [...initialUtilityGrids]);
  const [weather, setWeather] = useState<TelemetryWeather>(initialWeather);
  const [headwayMs] = useState<number>(initialHeadwayMs);
  const [activeLens, setActiveLens] = useState<CivicLensMode>('FULL_CITY');
  const [cameraMode, setCameraMode] = useState<CameraMode>('ISOMETRIC_CAMPUS');
  const [viewMode, setViewMode] = useState<'WORLD_3D' | 'WORKSTATION'>('WORLD_3D');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [selectedDeliverableCode, setSelectedDeliverableCode] = useState<string | null>(
    () => initialBottlenecks[0]?.deliverableCode ?? initialDeliverables[0]?.code ?? null,
  );
  const [selectedCitizenId, setSelectedCitizenId] = useState<string | null>(
    () => initialCitizens[0]?.occupantId ?? null,
  );
  const [lastActionStatus, setLastActionStatus] = useState<string | null>(null);
  const [webglMounted, setWebglMounted] = useState(false);

  const [envelopes, setEnvelopes] = useState<A2uiEnvelope[]>(() =>
    initialEnvelopes
      ? [...initialEnvelopes]
      : buildInitialCivicStream(
          initialDeliverables,
          initialCustodyByDeliverable,
          initialUtilityGrids,
          initialWeather,
        ),
  );

  const [worldController, setWorldController] = useState<CivicWorldController | null>(null);
  const [sceneSummary, setSceneSummary] = useState<CivicSceneSummary>(() => ({
    activeLens: 'FULL_CITY',
    cameraMode: 'ISOMETRIC_CAMPUS',
    activeCameraType: 'OrthographicCamera',
    weather: initialWeather,
    strataNames: ['L-1', 'L0', 'L+1', 'L+2'],
    citizenCount: initialCitizens.length,
    deliverableCount: initialDeliverables.length,
    highlightedBottleneckCodes: initialBottlenecks.map((b) => b.deliverableCode),
    decorativeOpacity: 1,
    estimatedDrawCalls: 0,
    withinDrawCallBudget: true,
    focusPoint: { x: 0, y: 0, z: 0 },
    lastFrameSample: null,
  }));
  const [transitTargets, setTransitTargets] = useState<TransitJumpTarget[]>([]);

  const worldCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const worldViewportRef = useRef<HTMLDivElement | null>(null);
  const bottlenecksRef = useRef<DeliverableBottleneckAlert[]>(bottlenecks);
  bottlenecksRef.current = bottlenecks;
  const localOperatorRef = useRef<ConnectedCitizen>(
    initialCitizens.find((c) => c.kind === 'HUMAN_USER') ??
      initialCitizens[0] ??
      DEFAULT_CITIZENS[0],
  );

  // Lifecycle-safe controller creation (StrictMode-compatible: fresh controller per mount).
  useEffect(() => {
    const ctrl = new CivicWorldController({
      initialLens: activeLens,
      initialCameraMode: cameraMode,
      initialWeather: weather,
    });
    setWorldController(ctrl);
    return () => {
      ctrl.dispose();
      setWorldController(null);
    };
  }, []);

  // Sync live citizens separately so WebSocket citizen frames do not clobber deliverable ticks.
  useEffect(() => {
    if (!worldController) {
      return;
    }
    worldController.syncCitizens(citizens);
    setSceneSummary(worldController.getSceneStateSummary());
    setTransitTargets(worldController.getTransitTargets());
  }, [worldController, citizens]);

  // Sync local deliverable lifecycle mutations without re-triggering on civic_tick bottleneck updates.
  useEffect(() => {
    if (!worldController) {
      return;
    }
    worldController.syncDeliverables(deliverables, bottlenecksRef.current);
    setSceneSummary(worldController.getSceneStateSummary());
    setTransitTargets(worldController.getTransitTargets());
  }, [worldController, deliverables]);

  useEffect(() => {
    if (!worldController) {
      return;
    }
    worldController.setWeather(weather);
    setSceneSummary(worldController.getSceneStateSummary());
  }, [worldController, weather]);

  useEffect(() => {
    if (!worldController) {
      return;
    }
    const statuses: Partial<Record<UtilityGridKind, UtilityGridStatus>> = {};
    for (const meter of utilityGrids) {
      statuses[meter.grid] = meter.status;
    }
    worldController.setUtilityGridStatuses(statuses);
    setSceneSummary(worldController.getSceneStateSummary());
  }, [worldController, utilityGrids]);

  useEffect(() => {
    if (!worldController) {
      return;
    }
    worldController.setLens(activeLens);
    setSceneSummary(worldController.getSceneStateSummary());
  }, [worldController, activeLens]);

  useEffect(() => {
    if (!worldController) {
      return;
    }
    worldController.setCameraMode(cameraMode);
    setSceneSummary(worldController.getSceneStateSummary());
  }, [worldController, cameraMode]);

  // Mount WebGLRenderer when running in a real browser with WebGL support.
  useEffect(() => {
    if (!worldController || viewMode !== 'WORLD_3D') {
      return;
    }
    const canvas = worldCanvasRef.current;
    const container = worldViewportRef.current;
    if (!canvas || !container || !canInitializeWebGL()) {
      setWebglMounted(false);
      return;
    }

    let renderer: THREE.WebGLRenderer | null = null;
    let rafId = 0;
    let resizeObserver: ResizeObserver | null = null;

    try {
      const initialW = Math.max(320, container.clientWidth || 1280);
      const initialH = Math.max(240, container.clientHeight || 720);
      worldController.setViewportAspect(initialW, initialH);

      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(initialW, initialH, false);
      setWebglMounted(true);

      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver((entries) => {
          const entry = entries[0];
          if (!entry || !renderer) return;
          const w = Math.max(1, Math.floor(entry.contentRect.width));
          const h = Math.max(1, Math.floor(entry.contentRect.height));
          worldController.setViewportAspect(w, h);
          renderer.setSize(w, h, false);
        });
        resizeObserver.observe(container);
      }

      let prevMs = performance.now();
      const frameLoop = (nowMs: number): void => {
        const rawDtMs = nowMs - prevMs;
        prevMs = nowMs;
        worldController.stepFrame({
          rawDtMs,
          isCameraMoving: false,
          isTabHidden: typeof document !== 'undefined' && document.hidden,
        });
        renderer?.render(worldController.getScene(), worldController.getActiveCamera());
        rafId = window.requestAnimationFrame(frameLoop);
      };
      rafId = window.requestAnimationFrame(frameLoop);
    } catch {
      setWebglMounted(false);
    }

    return () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
      }
      resizeObserver?.disconnect();
      renderer?.dispose();
    };
  }, [worldController, viewMode]);

  const effectiveWsUrl =
    wsUrl ??
    (typeof window !== 'undefined'
      ? (new URLSearchParams(window.location.search).get('ws') ?? undefined)
      : undefined);

  // Optional live WebSocket connection to /ws/world when wsUrl is provided.
  useEffect(() => {
    if (!effectiveWsUrl || !worldController || typeof WebSocket === 'undefined') {
      return;
    }
    const socket = new WebSocket(effectiveWsUrl);

    const handleOpen = (): void => {
      const op = localOperatorRef.current;
      const joinFrame: ClientWorldFrame = ClientWorldFrameSchema.parse({
        type: 'join_shard',
        occupantId: localOccupantId ?? op.occupantId,
        displayName: op.displayName,
        kind: op.kind,
        ...(op.workspaceId ? { workspaceId: op.workspaceId } : {}),
        ...(preferredShardId ? { preferredShardId } : {}),
        ...(op.avatar ? { avatar: op.avatar } : {}),
        x: op.x,
        y: op.y,
        z: op.z,
        rotY: op.rotY,
        ...(op.stratum ? { stratum: op.stratum } : {}),
      });
      socket.send(JSON.stringify(joinFrame));
    };

    const handleMessage = (event: MessageEvent): void => {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(String(event.data));
      } catch {
        return;
      }
      const parsed = ServerWorldFrameSchema.safeParse(parsedJson);
      if (!parsed.success) {
        return;
      }
      const frame = parsed.data;
      switch (frame.type) {
        case 'shard_snapshot':
          setCitizens(frame.occupants);
          break;
        case 'citizen_joined':
          setCitizens((prev) => {
            const without = prev.filter((c) => c.occupantId !== frame.citizen.occupantId);
            return [...without, frame.citizen];
          });
          break;
        case 'citizen_moved':
          setCitizens((prev) =>
            prev.map((c) =>
              c.occupantId === frame.occupantId
                ? {
                    ...c,
                    x: frame.x,
                    y: frame.y,
                    z: frame.z,
                    rotY: frame.rotY,
                    ...(frame.stratum ? { stratum: frame.stratum } : {}),
                  }
                : c,
            ),
          );
          break;
        case 'citizen_left':
          setCitizens((prev) => prev.filter((c) => c.occupantId !== frame.occupantId));
          break;
        case 'civic_tick':
          worldController.applyCivicTick({
            weather: frame.weather,
            metroTrams: frame.metroTrams,
            capsules: frame.capsules,
            bottlenecks: frame.bottlenecks,
          });
          setWeather(frame.weather);
          setBottlenecks(frame.bottlenecks);
          setSceneSummary(worldController.getSceneStateSummary());
          setTransitTargets(worldController.getTransitTargets());
          break;
        default:
          break;
      }
    };

    socket.addEventListener('open', handleOpen);
    socket.addEventListener('message', handleMessage);

    return () => {
      socket.removeEventListener('open', handleOpen);
      socket.removeEventListener('message', handleMessage);
      socket.close();
    };
  }, [effectiveWsUrl, worldController]);

  // Global Tab (Workstation toggle) & Cmd+K / Ctrl+K (Transit Pass Palette) bindings.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((prev) => !prev);
        return;
      }

      if (event.key === 'Escape' && paletteOpen) {
        event.preventDefault();
        setPaletteOpen(false);
        return;
      }

      if (
        event.key === 'Tab' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        if (paletteOpen || isEditableEventTarget(event.target)) {
          return;
        }
        event.preventDefault();
        setViewMode((prev) => (prev === 'WORLD_3D' ? 'WORKSTATION' : 'WORLD_3D'));
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [paletteOpen]);

  const handleSelectTransitTarget = useCallback(
    (target: TransitJumpTarget): void => {
      if (worldController) {
        worldController.focusTarget(target);
        setSceneSummary(worldController.getSceneStateSummary());
      }
      if (target.kind === 'DELIVERABLE') {
        setSelectedDeliverableCode(target.id);
      } else if (target.kind === 'CITIZEN') {
        setSelectedCitizenId(target.id);
      }
      setLastActionStatus(`Teleported focus to ${target.label}`);
      setPaletteOpen(false);
    },
    [worldController],
  );

  const handleA2uiAction = useCallback(
    (action: A2uiSurfaceActionEvent): void => {
      onUserAction?.(action);

      if (action.actionId === 'approve_deliverable') {
        const targetCode =
          typeof action.payload?.deliverableCode === 'string'
            ? action.payload.deliverableCode
            : selectedDeliverableCode;

        if (targetCode) {
          const current = deliverables.find((d) => d.code === targetCode);
          if (current) {
            const nextStage = getNextStage(current.stage);
            if (nextStage) {
              const nowMs = Date.now();
              const updatedRecord: DeliverableRecord = {
                ...current,
                stage: nextStage,
                stageEnteredAtMs: nowMs,
              };
              const newEvent: DeliverableCustodyEvent = {
                id: `cust-${current.code}-${nowMs}`,
                deliverableId: current.id,
                workspaceId: current.workspaceId,
                occupantId: 'human-founder-1',
                fromStage: current.stage,
                toStage: nextStage,
                activeCycleMs: 45_000,
                queueWaitMs: 0,
                utilityUnits: 1,
                ...(current.stage === 'POLICY_OR_HUMAN_REVIEW'
                  ? { approvalGrantId: `grant-${nowMs}` }
                  : {}),
                createdAtMs: nowMs,
              };

              const updatedHistory = [...(custodyByCode[current.code] ?? []), newEvent];
              setDeliverables((prev) =>
                prev.map((d) => (d.code === current.code ? updatedRecord : d)),
              );
              setCustodyByCode((prev) => ({
                ...prev,
                [current.code]: updatedHistory,
              }));
              setBottlenecks((prev) =>
                prev.filter((b) => b.deliverableCode !== current.code),
              );

              const replacementStream = buildDeliverablePassportSurface(
                action.surfaceId,
                updatedRecord,
                updatedHistory,
                { isBottlenecked: false },
              );
              setEnvelopes((prev) => [...prev, ...replacementStream]);
              setSelectedDeliverableCode(current.code);
              setLastActionStatus(`Advanced ${current.code} to ${nextStage}`);
              return;
            }
          }
        }
      }

      setLastActionStatus(`Dispatched ${action.actionId} on ${action.surfaceId}`);
    },
    [onUserAction, selectedDeliverableCode, deliverables, custodyByCode],
  );

  const weatherMeta = WEATHER_DISPLAY[weather];

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100vh',
        minHeight: 600,
        backgroundColor: '#020617',
        color: '#f8fafc',
        fontFamily: 'ui-sans-serif, system-ui, -apple-system, sans-serif',
      }}
    >
      {/* Top Civic HUD Bar */}
      <header
        aria-label="BotWorld Civic HUD"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          padding: '10px 16px',
          backgroundColor: '#0b1224',
          borderBottom: '1px solid rgba(148, 163, 184, 0.22)',
          flexWrap: 'wrap',
        }}
      >
        {/* Brand + 4 Utility Grid Health Meters */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              style={{
                width: 10,
                height: 10,
                borderRadius: 999,
                backgroundColor: '#38bdf8',
                boxShadow: '0 0 10px #38bdf8',
              }}
            />
            <strong style={{ fontSize: 14, letterSpacing: '0.02em' }}>BotWorld Civic OS</strong>
          </div>

          <div
            aria-label="Civic Utility Grid Meters"
            style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
          >
            {UTILITY_GRID_KINDS.map((kind) => {
              const meter = utilityGrids.find((m) => m.grid === kind);
              const status = meter?.status ?? 'NOMINAL';
              const used = meter?.usedUnits ?? 0;
              const cap = meter?.quotaCap ?? 1000;
              const pct = Math.min(100, Math.round((used / cap) * 100));
              const statusColor =
                status === 'DEGRADED'
                  ? '#ef4444'
                  : status === 'BROWNOUT_FAILOVER'
                    ? '#f59e0b'
                    : '#10b981';

              return (
                <div
                  key={kind}
                  title={`${kind}: ${used}/${cap} (${status})`}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 3,
                    padding: '4px 8px',
                    borderRadius: 7,
                    backgroundColor: 'rgba(15, 23, 42, 0.8)',
                    border: '1px solid rgba(148, 163, 184, 0.2)',
                    minWidth: 108,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 10,
                    }}
                  >
                    <span style={{ color: '#cbd5e1', fontWeight: 600 }}>
                      {UTILITY_SHORT_LABELS[kind]}
                    </span>
                    <span style={{ color: statusColor, fontWeight: 700 }}>{pct}%</span>
                  </div>
                  <div
                    style={{
                      height: 3,
                      borderRadius: 999,
                      backgroundColor: 'rgba(148, 163, 184, 0.2)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${pct}%`,
                        height: '100%',
                        backgroundColor: statusColor,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Transit Headway, Telemetry Weather, Camera Toggle, Lens Strip, Shortcuts */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span
            style={{
              fontSize: 11,
              padding: '4px 9px',
              borderRadius: 999,
              backgroundColor: 'rgba(148, 163, 184, 0.12)',
              border: '1px solid rgba(148, 163, 184, 0.24)',
              color: '#cbd5e1',
              fontFamily: 'ui-monospace, monospace',
            }}
          >
            Headway {(headwayMs / 1000).toFixed(1)}s
          </span>

          <span
            data-testid="weather-badge"
            style={{
              fontSize: 11,
              fontWeight: 700,
              padding: '4px 9px',
              borderRadius: 999,
              backgroundColor: weatherMeta.bg,
              border: `1px solid ${weatherMeta.color}66`,
              color: weatherMeta.color,
            }}
          >
            {weatherMeta.label}
          </span>

          <button
            type="button"
            data-testid="camera-toggle-btn"
            onClick={() =>
              setCameraMode((prev) =>
                prev === 'ISOMETRIC_CAMPUS' ? 'STREET_THIRD_PERSON' : 'ISOMETRIC_CAMPUS',
              )
            }
            style={{
              fontSize: 11,
              fontWeight: 600,
              padding: '5px 10px',
              borderRadius: 7,
              cursor: 'pointer',
              backgroundColor: 'rgba(148, 163, 184, 0.14)',
              color: '#e2e8f0',
              border: '1px solid rgba(148, 163, 184, 0.3)',
            }}
          >
            {cameraMode === 'ISOMETRIC_CAMPUS' ? 'Camera: Isometric' : 'Camera: Street'}
          </button>

          {/* Civic Lens Strip */}
          <div
            role="group"
            aria-label="Civic Overlay Lenses"
            style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}
          >
            {CIVIC_LENS_MODES.map((lens) => {
              const isActive = activeLens === lens;
              return (
                <button
                  key={lens}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => setActiveLens(lens)}
                  style={{
                    fontSize: 11,
                    fontWeight: isActive ? 700 : 500,
                    padding: '5px 9px',
                    borderRadius: 7,
                    cursor: 'pointer',
                    backgroundColor: isActive
                      ? lens === 'DELIVERABLE_XRAY'
                        ? 'rgba(245, 158, 11, 0.2)'
                        : 'rgba(56, 189, 248, 0.2)'
                      : 'rgba(15, 23, 42, 0.75)',
                    color: isActive
                      ? lens === 'DELIVERABLE_XRAY'
                        ? '#fcd34d'
                        : '#7dd3fc'
                      : '#cbd5e1',
                    border: isActive
                      ? lens === 'DELIVERABLE_XRAY'
                        ? '1px solid rgba(245, 158, 11, 0.55)'
                        : '1px solid rgba(56, 189, 248, 0.5)'
                      : '1px solid rgba(148, 163, 184, 0.22)',
                  }}
                >
                  {LENS_BUTTON_LABELS[lens]}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            style={{
              fontSize: 11,
              fontWeight: 700,
              padding: '5px 10px',
              borderRadius: 7,
              cursor: 'pointer',
              backgroundColor: 'rgba(56, 189, 248, 0.16)',
              color: '#7dd3fc',
              border: '1px solid rgba(56, 189, 248, 0.4)',
            }}
          >
            Transit Pass (⌘K)
          </button>

          <button
            type="button"
            onClick={() =>
              setViewMode((prev) => (prev === 'WORLD_3D' ? 'WORKSTATION' : 'WORLD_3D'))
            }
            style={{
              fontSize: 11,
              fontWeight: 700,
              padding: '5px 10px',
              borderRadius: 7,
              cursor: 'pointer',
              backgroundColor: 'rgba(129, 140, 248, 0.18)',
              color: '#c7d2fe',
              border: '1px solid rgba(129, 140, 248, 0.45)',
            }}
          >
            {viewMode === 'WORLD_3D' ? 'Split Desk (Tab)' : '3D World (Tab)'}
          </button>
        </div>
      </header>

      {/* Primary Viewport: 3D Civic World <-> Tab Split Workstation */}
      {viewMode === 'WORKSTATION' ? (
        <WorkstationSplitView
          deliverables={deliverables}
          envelopes={envelopes}
          onAction={handleA2uiAction}
          citizens={citizens}
          bottlenecks={bottlenecks}
          selectedDeliverableCode={selectedDeliverableCode}
          onSelectDeliverable={setSelectedDeliverableCode}
          selectedCitizenId={selectedCitizenId}
          onSelectCitizen={setSelectedCitizenId}
          onExitWorkstation={() => setViewMode('WORLD_3D')}
        />
      ) : (
        <main
          ref={worldViewportRef}
          aria-label="3D Civic World Viewport"
          style={{
            position: 'relative',
            flex: 1,
            minHeight: 0,
            overflow: 'hidden',
            background:
              'radial-gradient(circle at 50% 42%, rgba(30, 58, 138, 0.25), #020617 75%)',
          }}
        >
          <canvas
            ref={worldCanvasRef}
            aria-label="BotWorld 3D Civic Canvas"
            style={{ width: '100%', height: '100%', display: 'block' }}
          />

          {/* Compact 3D Spatial Telemetry Overlay */}
          <div
            style={{
              position: 'absolute',
              top: 14,
              left: 14,
              right: 14,
              pointerEvents: 'none',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-start',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <div
              data-testid="scene-lens-status"
              style={{
                pointerEvents: 'auto',
                padding: '8px 12px',
                borderRadius: 10,
                backgroundColor: 'rgba(15, 23, 42, 0.84)',
                border: '1px solid rgba(148, 163, 184, 0.25)',
                fontSize: 11,
                color: '#cbd5e1',
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                flexWrap: 'wrap',
              }}
            >
              <strong style={{ color: '#f8fafc' }}>Lens: {sceneSummary.activeLens}</strong>
              <span>Cam: {sceneSummary.activeCameraType}</span>
              <span>Citizens: {sceneSummary.citizenCount}</span>
              <span>Capsules: {sceneSummary.deliverableCount}</span>
              <span>
                Draw Calls: {sceneSummary.estimatedDrawCalls}/150
              </span>
              <span>{webglMounted ? 'WebGL Active' : 'Headless Scene Ready'}</span>
            </div>

            {sceneSummary.highlightedBottleneckCodes.length > 0 ? (
              <div
                style={{
                  pointerEvents: 'auto',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 10px',
                  borderRadius: 10,
                  backgroundColor: 'rgba(15, 23, 42, 0.88)',
                  border: '1px solid rgba(245, 158, 11, 0.5)',
                }}
              >
                <span style={{ fontSize: 11, fontWeight: 700, color: '#fcd34d' }}>
                  Bottlenecks:
                </span>
                {sceneSummary.highlightedBottleneckCodes.map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => {
                      if (worldController) {
                        worldController.focusTarget(code);
                        setSceneSummary(worldController.getSceneStateSummary());
                      }
                      setSelectedDeliverableCode(code);
                      setViewMode('WORKSTATION');
                    }}
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      padding: '2px 8px',
                      borderRadius: 999,
                      cursor: 'pointer',
                      backgroundColor: 'rgba(245, 158, 11, 0.2)',
                      color: '#fde68a',
                      border: '1px solid rgba(245, 158, 11, 0.55)',
                    }}
                  >
                    {code}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {/* Bottom Spatial Hint & Last Action */}
          <div
            style={{
              position: 'absolute',
              bottom: 14,
              left: 14,
              right: 14,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              pointerEvents: 'none',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <div
              style={{
                padding: '6px 10px',
                borderRadius: 8,
                backgroundColor: 'rgba(15, 23, 42, 0.84)',
                border: '1px solid rgba(148, 163, 184, 0.2)',
                fontSize: 11,
                color: '#94a3b8',
              }}
            >
              Strata: {sceneSummary.strataNames.join(' • ')} | Focus: (
              {Math.round(sceneSummary.focusPoint.x)}, {Math.round(sceneSummary.focusPoint.y)},{' '}
              {Math.round(sceneSummary.focusPoint.z)})
            </div>

            {lastActionStatus ? (
              <div
                data-testid="hud-action-status"
                style={{
                  padding: '6px 10px',
                  borderRadius: 8,
                  backgroundColor: 'rgba(15, 23, 42, 0.88)',
                  border: '1px solid rgba(56, 189, 248, 0.38)',
                  fontSize: 11,
                  color: '#7dd3fc',
                }}
              >
                {lastActionStatus}
              </div>
            ) : null}
          </div>
        </main>
      )}

      {/* Cmd+K Zero-Walk-Tax Transit Pass Palette */}
      <TransitPassPalette
        open={paletteOpen}
        items={transitTargets}
        onSelect={handleSelectTransitTarget}
        onClose={() => setPaletteOpen(false)}
      />
    </div>
  );
}

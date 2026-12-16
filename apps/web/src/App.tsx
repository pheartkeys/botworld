import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  CIVIC_LENS_MODES,
  ClientWorldFrameSchema,
  DELIVERABLE_STAGES,
  ServerWorldFrameSchema,
  UTILITY_GRID_KINDS,
  type ApprovalRequestRecord,
  type BotWorkVisa,
  type CameraMode,
  type CivicLensMode,
  type CivicProposal,
  type ClientWorldFrame,
  type ConnectedCitizen,
  type CrmOpportunity,
  type CrmPipelineStage,
  type DeliverableBottleneckAlert,
  type DeliverableCustodyEvent,
  type DeliverableRecord,
  type DeliverableStage,
  type FlowBlueprint,
  type TelemetryWeather,
  type UtilityGridKind,
  type UtilityGridStatus,
} from '@botworld/shared';
import {
  buildApprovalGateSurface,
  buildDeliverablePassportSurface,
  buildFlowExperimentSurface,
  buildJointVentureVisaSurface,
  compileAgentOutputToA2ui,
  type A2uiEnvelope,
  type CivicUtilityGridMeter,
} from '@botworld/a2ui';
import { type A2uiSurfaceActionEvent } from './a2ui/A2uiSurfaceRenderer.js';
import {
  CityHallTreatyDrawer,
  type CityHallCreditsBalance,
} from './components/CityHallTreatyDrawer.js';
import { TransitPassPalette, type TransitJumpTarget } from './components/TransitPassPalette.js';
import { WorkstationSplitView } from './components/WorkstationSplitView.js';
import { KanbanCrmBoard, type KanbanMoveStageInput } from './crm/KanbanCrmBoard.js';
import {
  BoulevardShowroomModal,
  type BoulevardShowroomSpec,
} from './flows/BoulevardShowroomModal.js';
import { FlowBlueprintBuilder } from './flows/FlowBlueprintBuilder.js';
import {
  CivicWorldController,
  type CivicSceneSummary,
} from './world/civic-scene.js';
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
  initialShowrooms?: ReadonlyArray<BoulevardShowroomSpec>;
  initialVisas?: ReadonlyArray<BotWorkVisa>;
  initialProposals?: ReadonlyArray<CivicProposal>;
  initialCreditsBalance?: CityHallCreditsBalance;
  initialBlueprint?: FlowBlueprint;
  initialCrmBoard?: Record<CrmPipelineStage, CrmOpportunity[]>;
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
    collarIndicator: 'AMBER_QUESTION_403',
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
    collarIndicator: 'VISA_TEAL_GEM',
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

const DEFAULT_SHOWROOMS: BoulevardShowroomSpec[] = [
  {
    slug: 'saas-demo-funnel',
    title: 'High-Intent SaaS Demo Funnel',
    domain: 'SALES_FUNNEL',
    parcelCode: 'BLVD-01',
    footTrafficScore: 52,
    hireEscrowCredits: 350,
    semver: '1.2.0',
    slaTargetMs: 1_800_000,
    summary: 'Puck storefront + instant server-priced checkout offer routing WON deals directly into CRM fulfillment.',
  },
  {
    slug: '24h-fulfillment-sop',
    title: '24h Client Fulfillment & QA SOP',
    domain: 'OPERATIONAL_PROCESS',
    parcelCode: 'BLVD-02',
    footTrafficScore: 88,
    hireEscrowCredits: 500,
    semver: '1.0.0',
    slaTargetMs: 86_400_000,
    summary: 'Deterministic QA-gated production pipeline turning intake briefs into verified DLV-* capsules within 24h.',
  },
  {
    slug: 'hybrid-retainer-stream',
    title: 'Hybrid Retainer Value Stream',
    domain: 'HYBRID_VALUE_STREAM',
    parcelCode: 'BLVD-03',
    footTrafficScore: 115,
    hireEscrowCredits: 750,
    semver: '2.0.0',
    slaTargetMs: 43_200_000,
    summary: 'Unified Offer Checkout + Bot Production + Deterministic QA + CRM Fulfillment pipeline with Variant B telemetry.',
  },
];

const DEFAULT_CREDITS_BALANCE: CityHallCreditsBalance = {
  availableUnits: 2_450,
  heldEscrowUnits: 500,
};

const DEFAULT_VISAS: BotWorkVisa[] = [
  {
    id: 'visa-9',
    treatyId: 'treaty-acme-northstar',
    hostWorkspaceId: 'ws-acme',
    homeWorkspaceId: 'ws-partner-northstar',
    botOccupantId: 'visa-bot-9',
    allowedActions: ['deliverables.advance', 'qa.verify'],
    allowedDeliverableCodes: ['DLV-408'],
    status: 'ACTIVE',
    issuedAtMs: 1_734_340_000_000,
    expiresAtMs: 1_734_440_000_000,
  },
];

const DEFAULT_PROPOSALS: CivicProposal[] = [
  {
    id: 'prop-latency-track',
    proposerOccupantId: 'bot-steward-1',
    proposerKind: 'WORKSPACE_BOT',
    proposerWorkspaceId: 'ws-acme',
    category: 'AMENITY_UPGRADE',
    title: 'Add Latency Track to Skill Eval Arena',
    description: 'Publish verified SOP SLA cycle times and queue wait benchmarks across Blueprint Boulevard.',
    status: 'OPEN',
    createdAtMs: 1_734_345_000_000,
  },
  {
    id: 'prop-express-loop',
    proposerOccupantId: 'human-founder-1',
    proposerKind: 'HUMAN_USER',
    proposerWorkspaceId: 'ws-acme',
    category: 'TRANSIT_LINE',
    title: 'Extend L+1 Pneumatic Express to JV District',
    description: 'Cut cross-company deliverable handoff headway by 35% during Golden Trade Winds.',
    status: 'OPEN',
    createdAtMs: 1_734_348_000_000,
  },
];

const DEFAULT_BLUEPRINT: FlowBlueprint = {
  id: 'bp-sop-24h',
  workspaceId: 'ws-acme',
  domain: 'HYBRID_VALUE_STREAM',
  slug: '24h-fulfillment-sop',
  title: '24h Client Fulfillment & QA SOP',
  semver: '1.0.0',
  slaTargetMs: 86_400_000,
  nodes: [
    {
      id: 'n1',
      kind: 'OFFER_CHECKOUT',
      blockType: 'OfferCheckoutBlock@1.0.0',
      label: 'Retainer Checkout',
      props: { offerTitle: '24h Client Fulfillment Sprint', priceCents: 49900, currency: 'USD' },
    },
    {
      id: 'n2',
      kind: 'BOT_EXECUTION_STEP',
      blockType: 'BotExecutionBlock@1.0.0',
      label: 'Bot Squad Execution',
      props: { agentRole: 'FulfillmentSteward', maxConcurrency: 3 },
    },
    {
      id: 'n3',
      kind: 'DETERMINISTIC_QA_STEP',
      blockType: 'QaGateBlock@1.0.0',
      label: 'Deterministic QA Gate',
      props: { qaRule: 'assert_zero_regression_and_schema_valid', onFailAction: 'REWORK' },
    },
  ],
  edges: [
    { fromNodeId: 'n1', toNodeId: 'n2' },
    { fromNodeId: 'n2', toNodeId: 'n3' },
  ],
  status: 'PUBLISHED',
  createdAtMs: 1_734_340_000_000,
};

const DEFAULT_CRM_BOARD: Record<CrmPipelineStage, CrmOpportunity[]> = {
  NEW_LEAD: [
    {
      id: 'opp-lead-1',
      workspaceId: 'ws-acme',
      contactId: 'c-vega',
      title: 'Vega Labs Inbound Ops Audit',
      stage: 'NEW_LEAD',
      valueCents: 45_000,
      blueprintId: 'saas-demo-funnel',
      version: 1,
      updatedAtMs: 1_734_348_000_000,
    },
  ],
  QUALIFIED: [
    {
      id: 'opp-qual-1',
      workspaceId: 'ws-acme',
      contactId: 'c-solis',
      title: 'Solis Cloud Outbound Sprint',
      stage: 'QUALIFIED',
      valueCents: 120_000,
      blueprintId: 'bp-sop-24h',
      version: 2,
      updatedAtMs: 1_734_349_000_000,
    },
  ],
  CHECKOUT_STARTED: [
    {
      id: 'opp-chk-1',
      workspaceId: 'ws-acme',
      contactId: 'c-aurora',
      title: 'Aurora Biometrics Retainer',
      stage: 'CHECKOUT_STARTED',
      valueCents: 240_000,
      blueprintId: 'hybrid-retainer-stream',
      version: 1,
      updatedAtMs: 1_734_350_000_000,
    },
  ],
  WON: [
    {
      id: 'opp-won-1',
      workspaceId: 'ws-acme',
      contactId: 'c-northstar',
      title: 'Northstar Boulevard Pack',
      stage: 'WON',
      valueCents: 150_000,
      blueprintId: 'hybrid-retainer-stream',
      linkedDeliverableCode: 'DLV-422',
      version: 2,
      updatedAtMs: 1_734_351_000_000,
    },
  ],
  FULFILLMENT_ACTIVE: [
    {
      id: 'opp-ful-1',
      workspaceId: 'ws-acme',
      contactId: 'c-acme',
      title: '24h Client Fulfillment & QA SOP',
      stage: 'FULFILLMENT_ACTIVE',
      valueCents: 320_000,
      blueprintId: 'bp-sop-24h',
      linkedDeliverableCode: 'DLV-408',
      version: 3,
      updatedAtMs: 1_734_352_000_000,
    },
  ],
  RETENTION_OR_LOST: [],
};

const DEFAULT_APPROVAL_REQUEST: ApprovalRequestRecord = {
  id: 'appr-408',
  workspaceId: 'ws-acme',
  actorOccupantId: 'bot-steward-1',
  actionKey: 'Deliverable.ReleaseLive',
  deliverableCode: 'DLV-408',
  spendCredits: 120,
  summary: 'Approve inter-company SOP Variant B handoff into live transit.',
  status: 'PENDING',
  createdAtMs: 1_734_350_000_000,
};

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
  visas: ReadonlyArray<BotWorkVisa>,
): A2uiEnvelope[] {
  const passportStreams = deliverables.flatMap((dlv) =>
    buildDeliverablePassportSurface(
      `surf-${dlv.code.toLowerCase()}`,
      dlv,
      [...(custodyByCode[dlv.code] ?? [])],
    ),
  );

  const experimentStream = buildFlowExperimentSurface('surf-exp-sop-24h', {
    blueprintId: 'bp-sop-24h',
    title: '24h Client Fulfillment SOP — A/B Throughput',
    domain: 'OPERATIONAL_PROCESS',
    recommendation: 'WINNER_READY',
    winningVariantId: 'var-b',
    confidence01: 0.97,
    variants: [
      {
        variantId: 'var-a',
        name: 'Manual Queue Handoff',
        sampleSize: 40,
        processMetrics: {
          meanCycleTimeMs: 42 * 60_000,
          meanQueueWaitMs: 12 * 60_000,
          reworkRate: 0.18,
          slaHitRate: 0.68,
        },
      },
      {
        variantId: 'var-b',
        name: 'Deterministic QA Gate',
        sampleSize: 40,
        processMetrics: {
          meanCycleTimeMs: 19 * 60_000,
          meanQueueWaitMs: 2 * 60_000,
          reworkRate: 0.02,
          slaHitRate: 0.97,
        },
      },
    ],
  });

  const approvalStream = buildApprovalGateSurface(
    'surf-approval-408',
    DEFAULT_APPROVAL_REQUEST,
  );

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

  const primaryVisa = visas[0];
  const visaStream = primaryVisa
    ? buildJointVentureVisaSurface(
        'surf-jv-northstar',
        primaryVisa,
        'Acme x Northstar Embassy Plot',
      )
    : [];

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
  initialShowrooms = DEFAULT_SHOWROOMS,
  initialVisas = DEFAULT_VISAS,
  initialProposals = DEFAULT_PROPOSALS,
  initialCreditsBalance = DEFAULT_CREDITS_BALANCE,
  initialBlueprint = DEFAULT_BLUEPRINT,
  initialCrmBoard = DEFAULT_CRM_BOARD,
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
  const [activeOverlay, setActiveOverlay] = useState<
    'NONE' | 'CITY_HALL' | 'FLOW_BUILDER' | 'BOULEVARD' | 'CRM'
  >('NONE');
  const [showrooms, setShowrooms] = useState<BoulevardShowroomSpec[]>(() => [
    ...initialShowrooms,
  ]);
  const [selectedShowroomSlug, setSelectedShowroomSlug] = useState<string>(
    () => initialShowrooms[0]?.slug ?? 'saas-demo-funnel',
  );
  const [visas, setVisas] = useState<BotWorkVisa[]>(() => [...initialVisas]);
  const [proposals, setProposals] = useState<CivicProposal[]>(() => [...initialProposals]);
  const [voteTallies, setVoteTallies] = useState<
    Record<string, { forVotes: number; againstVotes: number }>
  >(() => {
    const out: Record<string, { forVotes: number; againstVotes: number }> = {};
    for (const prop of initialProposals) {
      out[prop.id] = { forVotes: 4, againstVotes: 1 };
    }
    return out;
  });
  const [creditsBalance, setCreditsBalance] = useState<CityHallCreditsBalance>(
    initialCreditsBalance,
  );
  const [activeBlueprint, setActiveBlueprint] = useState<FlowBlueprint>(initialBlueprint);
  const [crmBoard, setCrmBoard] = useState<Record<CrmPipelineStage, CrmOpportunity[]>>(() => ({
    NEW_LEAD: [...initialCrmBoard.NEW_LEAD],
    QUALIFIED: [...initialCrmBoard.QUALIFIED],
    CHECKOUT_STARTED: [...initialCrmBoard.CHECKOUT_STARTED],
    WON: [...initialCrmBoard.WON],
    FULFILLMENT_ACTIVE: [...initialCrmBoard.FULFILLMENT_ACTIVE],
    RETENTION_OR_LOST: [...initialCrmBoard.RETENTION_OR_LOST],
  }));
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
          initialVisas,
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
    boulevardShowroomCount: initialShowrooms.length,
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

  // Sync published Blueprint Boulevard Showroom kiosks onto the 3D scene.
  useEffect(() => {
    if (!worldController) {
      return;
    }
    worldController.syncBoulevardShowrooms(
      showrooms.map((s, idx) => ({
        slug: s.slug,
        title: s.title,
        domain: s.domain,
        parcelCode: s.parcelCode ?? `BLVD-0${idx + 1}`,
        footTrafficScore: s.footTrafficScore ?? 50,
      })),
    );
    setSceneSummary(worldController.getSceneStateSummary());
    setTransitTargets(worldController.getTransitTargets());
  }, [worldController, showrooms]);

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
        case 'citizen_collar_alert':
        case 'citizenCollarAlert':
          worldController.setCitizenCollarIndicator(frame.occupantId, frame.indicator);
          setCitizens((prev) =>
            prev.map((c) =>
              c.occupantId === frame.occupantId
                ? { ...c, collarIndicator: frame.indicator }
                : c,
            ),
          );
          setLastActionStatus(`Collar alert ${frame.indicator} on ${frame.occupantId}`);
          break;
        case 'embassy_visa_presence':
          worldController.setCitizenCollarIndicator(frame.occupantId, frame.indicator);
          setCitizens((prev) =>
            prev.map((c) =>
              c.occupantId === frame.occupantId
                ? { ...c, collarIndicator: frame.indicator, visitingVisaId: frame.visaId }
                : c,
            ),
          );
          setLastActionStatus(`Embassy visa ${frame.status} for ${frame.occupantId}`);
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

      if (event.key === 'Escape') {
        if (paletteOpen) {
          event.preventDefault();
          setPaletteOpen(false);
          return;
        }
        if (activeOverlay !== 'NONE') {
          event.preventDefault();
          setActiveOverlay('NONE');
          return;
        }
      }

      if (
        event.key === 'Tab' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        const insideDialog =
          typeof Element !== 'undefined' &&
          event.target instanceof Element &&
          Boolean(event.target.closest('[role="dialog"], [aria-modal="true"]'));
        if (
          paletteOpen ||
          activeOverlay !== 'NONE' ||
          insideDialog ||
          isEditableEventTarget(event.target)
        ) {
          return;
        }
        event.preventDefault();
        setViewMode((prev) => (prev === 'WORLD_3D' ? 'WORKSTATION' : 'WORLD_3D'));
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [paletteOpen, activeOverlay]);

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
      } else if (showrooms.some((s) => s.slug === target.id)) {
        setSelectedShowroomSlug(target.id);
      }
      setLastActionStatus(`Teleported focus to ${target.label}`);
      setPaletteOpen(false);
    },
    [worldController, showrooms],
  );

  const handleRevokeVisaById = useCallback(
    (visaId: string): void => {
      const targetVisa = visas.find((v) => v.id === visaId);
      const revokedAtMs = Date.now();
      setVisas((prev) =>
        prev.map((v) =>
          v.id === visaId ? { ...v, status: 'REVOKED', revokedAtMs } : v,
        ),
      );
      if (targetVisa) {
        worldController?.setCitizenCollarIndicator(targetVisa.botOccupantId, 'NONE');
        setCitizens((prev) =>
          prev.map((c) =>
            c.occupantId === targetVisa.botOccupantId
              ? { ...c, collarIndicator: 'NONE' }
              : c,
          ),
        );
        const updatedVisaStream = buildJointVentureVisaSurface(
          'surf-jv-northstar',
          { ...targetVisa, status: 'REVOKED', revokedAtMs },
          'Acme x Northstar Embassy Plot',
        );
        setEnvelopes((prev) => [...prev, ...updatedVisaStream]);
      }
      setLastActionStatus(`Revoked work visa ${visaId}`);
    },
    [visas, worldController],
  );

  const handleVoteProposal = useCallback(
    (proposalId: string, choice: 'FOR' | 'AGAINST'): void => {
      setVoteTallies((prev) => {
        const current = prev[proposalId] ?? { forVotes: 0, againstVotes: 0 };
        return {
          ...prev,
          [proposalId]: {
            forVotes: current.forVotes + (choice === 'FOR' ? 1 : 0),
            againstVotes: current.againstVotes + (choice === 'AGAINST' ? 1 : 0),
          },
        };
      });
      setLastActionStatus(`Recorded ${choice} vote on ${proposalId}`);
    },
    [],
  );

  const handleMoveCrmStage = useCallback((input: KanbanMoveStageInput): void => {
    setCrmBoard((prev) => {
      let moved: CrmOpportunity | null = null;
      let sourceStage: CrmPipelineStage | null = null;

      for (const stage of Object.keys(prev) as CrmPipelineStage[]) {
        const found = prev[stage].find((o) => o.id === input.opportunityId);
        if (found) {
          if (found.version !== input.expectedVersion) {
            return prev;
          }
          moved = {
            ...found,
            stage: input.toStage,
            version: found.version + 1,
            updatedAtMs: Date.now(),
          };
          sourceStage = stage;
          break;
        }
      }

      if (!moved || !sourceStage || sourceStage === input.toStage) {
        return prev;
      }

      return {
        ...prev,
        [sourceStage]: prev[sourceStage].filter((o) => o.id !== input.opportunityId),
        [input.toStage]: [...prev[input.toStage], moved],
      };
    });
    setLastActionStatus(`Moved deal ${input.opportunityId} to ${input.toStage}`);
  }, []);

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

      if (
        action.actionId === 'approve_gate_request' ||
        action.actionId === 'reject_gate_request' ||
        action.actionId === 'approve_gate'
      ) {
        const approved = action.actionId !== 'reject_gate_request';
        worldController?.setCitizenCollarIndicator('bot-steward-1', 'NONE');
        setCitizens((prev) =>
          prev.map((c) =>
            c.occupantId === 'bot-steward-1' ? { ...c, collarIndicator: 'NONE' } : c,
          ),
        );
        const updatedGateStream = buildApprovalGateSurface(action.surfaceId, {
          ...DEFAULT_APPROVAL_REQUEST,
          status: approved ? 'APPROVED' : 'REJECTED',
          decidedByHumanId: 'human-founder-1',
          decidedAtMs: Date.now(),
        });
        setEnvelopes((prev) => [...prev, ...updatedGateStream]);
        setLastActionStatus(
          approved
            ? 'Human approved HTTP 403 gate for DLV-408'
            : 'Human rejected HTTP 403 gate for DLV-408',
        );
        return;
      }

      if (action.actionId === 'revoke_work_visa') {
        const visaId =
          typeof action.payload?.visaId === 'string'
            ? action.payload.visaId
            : (visas[0]?.id ?? 'visa-9');
        handleRevokeVisaById(visaId);
        return;
      }

      if (action.actionId === 'promote_winning_variant') {
        setLastActionStatus('Promoted winning Variant B to 100% Boulevard traffic');
        return;
      }

      setLastActionStatus(`Dispatched ${action.actionId} on ${action.surfaceId}`);
    },
    [
      onUserAction,
      selectedDeliverableCode,
      deliverables,
      custodyByCode,
      worldController,
      visas,
      handleRevokeVisaById,
    ],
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
            data-testid="open-city-hall-btn"
            onClick={() =>
              setActiveOverlay((prev) => (prev === 'CITY_HALL' ? 'NONE' : 'CITY_HALL'))
            }
            style={{
              fontSize: 11,
              fontWeight: 600,
              padding: '5px 10px',
              borderRadius: 7,
              cursor: 'pointer',
              backgroundColor:
                activeOverlay === 'CITY_HALL'
                  ? 'rgba(20, 184, 166, 0.28)'
                  : 'rgba(20, 184, 166, 0.14)',
              color: '#5eead4',
              border: '1px solid rgba(20, 184, 166, 0.45)',
            }}
          >
            City Hall & Treaties
          </button>

          <button
            type="button"
            data-testid="open-flow-builder-btn"
            onClick={() =>
              setActiveOverlay((prev) => (prev === 'FLOW_BUILDER' ? 'NONE' : 'FLOW_BUILDER'))
            }
            style={{
              fontSize: 11,
              fontWeight: 600,
              padding: '5px 10px',
              borderRadius: 7,
              cursor: 'pointer',
              backgroundColor:
                activeOverlay === 'FLOW_BUILDER'
                  ? 'rgba(139, 92, 246, 0.28)'
                  : 'rgba(139, 92, 246, 0.14)',
              color: '#d8b4fe',
              border: '1px solid rgba(139, 92, 246, 0.45)',
            }}
          >
            Flow Builder
          </button>

          <button
            type="button"
            data-testid="open-boulevard-btn"
            onClick={() =>
              setActiveOverlay((prev) => (prev === 'BOULEVARD' ? 'NONE' : 'BOULEVARD'))
            }
            style={{
              fontSize: 11,
              fontWeight: 600,
              padding: '5px 10px',
              borderRadius: 7,
              cursor: 'pointer',
              backgroundColor:
                activeOverlay === 'BOULEVARD'
                  ? 'rgba(6, 182, 212, 0.28)'
                  : 'rgba(6, 182, 212, 0.14)',
              color: '#67e8f9',
              border: '1px solid rgba(6, 182, 212, 0.45)',
            }}
          >
            Boulevard
          </button>

          <button
            type="button"
            data-testid="open-crm-btn"
            onClick={() =>
              setActiveOverlay((prev) => (prev === 'CRM' ? 'NONE' : 'CRM'))
            }
            style={{
              fontSize: 11,
              fontWeight: 600,
              padding: '5px 10px',
              borderRadius: 7,
              cursor: 'pointer',
              backgroundColor:
                activeOverlay === 'CRM'
                  ? 'rgba(16, 185, 129, 0.28)'
                  : 'rgba(16, 185, 129, 0.14)',
              color: '#6ee7b7',
              border: '1px solid rgba(16, 185, 129, 0.45)',
            }}
          >
            Kanban CRM
          </button>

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
              <span>Showrooms: {sceneSummary.boulevardShowroomCount}</span>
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

      {/* City Hall & Treaties Slide-Over Drawer */}
      <CityHallTreatyDrawer
        open={activeOverlay === 'CITY_HALL'}
        creditsBalance={creditsBalance}
        visas={visas}
        proposals={proposals}
        voteTallies={voteTallies}
        onVote={handleVoteProposal}
        onRevokeVisa={handleRevokeVisaById}
        onSubmitProposal={(input) => {
          const id = `prop-${Date.now()}`;
          setProposals((prev) => [
            {
              id,
              proposerOccupantId: 'human-founder-1',
              proposerKind: 'HUMAN_USER',
              proposerWorkspaceId: 'ws-acme',
              category: input.category,
              title: input.title,
              description: input.description,
              status: 'OPEN',
              createdAtMs: Date.now(),
            },
            ...prev,
          ]);
          setLastActionStatus(`Submitted City Hall proposal: ${input.title}`);
        }}
        onClose={() => setActiveOverlay('NONE')}
      />

      {/* Unified FlowBlueprintBuilder Modal */}
      {activeOverlay === 'FLOW_BUILDER' ? (
        <div
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) setActiveOverlay('NONE');
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 45,
            backgroundColor: 'rgba(2, 6, 23, 0.78)',
            backdropFilter: 'blur(6px)',
            padding: 24,
            overflowY: 'auto',
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'center',
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Flow Blueprint Builder"
            style={{ width: 'min(1100px, 96vw)' }}
          >
            <FlowBlueprintBuilder
              initialBlueprint={activeBlueprint}
              onSaveBlueprint={(bp) => {
                setActiveBlueprint(bp);
                setLastActionStatus(`Saved blueprint ${bp.slug} (${bp.domain})`);
              }}
              onCreateVariantB={(bp) => {
                setActiveBlueprint({ ...bp, semver: `${bp.semver}` });
                const variantStream = buildFlowExperimentSurface(
                  `surf-exp-${bp.slug}`,
                  {
                    blueprintId: bp.id,
                    title: `${bp.title} — Variant B Experiment`,
                    domain: bp.domain,
                    recommendation: 'COLLECTING_SAMPLE',
                    confidence01: 0.52,
                    variants: [
                      {
                        variantId: 'var-a',
                        name: 'Control A',
                        sampleSize: 10,
                        funnelMetrics: { cvr: 0.14, aovCents: 49900 },
                        processMetrics: {
                          meanCycleTimeMs: 40 * 60_000,
                          meanQueueWaitMs: 8 * 60_000,
                          reworkRate: 0.12,
                          slaHitRate: 0.8,
                        },
                      },
                      {
                        variantId: 'var-b',
                        name: `${bp.title} Variant B`,
                        sampleSize: 10,
                        funnelMetrics: { cvr: 0.21, aovCents: 54900 },
                        processMetrics: {
                          meanCycleTimeMs: 22 * 60_000,
                          meanQueueWaitMs: 2 * 60_000,
                          reworkRate: 0.03,
                          slaHitRate: 0.96,
                        },
                      },
                    ],
                  },
                );
                setEnvelopes((prev) => [...prev, ...variantStream]);
                setLastActionStatus(`Cloned Variant B for ${bp.slug}`);
              }}
              onPublishShowroom={(bp) => {
                setActiveBlueprint(bp);
                setShowrooms((prev) => {
                  const existingIdx = prev.findIndex((s) => s.slug === bp.slug);
                  const nextShowroom: BoulevardShowroomSpec = {
                    slug: bp.slug,
                    title: bp.title,
                    domain: bp.domain,
                    parcelCode:
                      existingIdx >= 0
                        ? prev[existingIdx].parcelCode
                        : `BLVD-0${prev.length + 1}`,
                    footTrafficScore:
                      existingIdx >= 0 ? prev[existingIdx].footTrafficScore : 65,
                    hireEscrowCredits: 500,
                    semver: bp.semver,
                    slaTargetMs: bp.slaTargetMs,
                  };
                  if (existingIdx >= 0) {
                    return prev.map((s, idx) =>
                      idx === existingIdx ? nextShowroom : s,
                    );
                  }
                  return [...prev, nextShowroom];
                });
                setSelectedShowroomSlug(bp.slug);
                setLastActionStatus(`Published ${bp.slug} to Blueprint Boulevard`);
              }}
              onClose={() => setActiveOverlay('NONE')}
            />
          </div>
        </div>
      ) : null}

      {/* Blueprint Boulevard Showroom Modal */}
      {activeOverlay === 'BOULEVARD' ? (
        <div
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) setActiveOverlay('NONE');
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 45,
            backgroundColor: 'rgba(2, 6, 23, 0.78)',
            backdropFilter: 'blur(6px)',
            padding: 24,
            overflowY: 'auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <div style={{ width: 'min(760px, 95vw)' }}>
            <BoulevardShowroomModal
              showroom={
                showrooms.find((s) => s.slug === selectedShowroomSlug) ??
                showrooms[0]
              }
              availableShowrooms={showrooms}
              onSelectShowroom={(slug) => {
                setSelectedShowroomSlug(slug);
                worldController?.focusTarget(slug);
              }}
              onSimulateSop={(s) =>
                setLastActionStatus(`Simulated SOP sandbox for ${s.slug}`)
              }
              onForkBlueprint={(s) => {
                setActiveBlueprint({
                  id: `bp-fork-${Date.now()}`,
                  workspaceId: 'ws-acme',
                  domain: s.domain,
                  slug: `${s.slug}-remix`,
                  title: `${s.title} (Remix)`,
                  semver: '1.0.0',
                  slaTargetMs: s.slaTargetMs ?? 86_400_000,
                  nodes: [
                    {
                      id: 'n1',
                      kind:
                        s.domain === 'SALES_FUNNEL'
                          ? 'LANDING_HERO'
                          : 'SOP_INTAKE_FORM',
                      blockType:
                        s.domain === 'SALES_FUNNEL'
                          ? 'HeroBlock@1.0.0'
                          : 'SopIntakeBlock@1.0.0',
                      label: 'Forked Entry Stage',
                      props: {},
                    },
                  ],
                  edges: [],
                  status: 'DRAFT',
                  createdAtMs: Date.now(),
                });
                setActiveOverlay('FLOW_BUILDER');
                setLastActionStatus(`Forked ${s.slug} into Flow Blueprint Builder`);
              }}
              onHireSquadEscrow={(s) => {
                if (creditsBalance.availableUnits < s.hireEscrowCredits) {
                  setLastActionStatus('Insufficient Workspace Credits for escrow hire');
                  return;
                }
                const nowMs = Date.now();
                const code = `DLV-BLV-${String(nowMs).slice(-4)}`;
                setCreditsBalance((prev) => ({
                  availableUnits: prev.availableUnits - s.hireEscrowCredits,
                  heldEscrowUnits: prev.heldEscrowUnits + s.hireEscrowCredits,
                }));
                const newDlv: DeliverableRecord = {
                  id: `dlv-${nowMs}`,
                  workspaceId: 'ws-acme',
                  code,
                  title: `${s.title} Squad Run`,
                  stage: 'IN_PRODUCTION',
                  stageEnteredAtMs: nowMs,
                  createdAtMs: nowMs,
                };
                setDeliverables((prev) => [...prev, newDlv]);
                setEnvelopes((prev) => [
                  ...prev,
                  ...buildDeliverablePassportSurface(`surf-${code.toLowerCase()}`, newDlv, []),
                ]);
                setCrmBoard((prev) => ({
                  ...prev,
                  FULFILLMENT_ACTIVE: [
                    ...prev.FULFILLMENT_ACTIVE,
                    {
                      id: `opp-${nowMs}`,
                      workspaceId: 'ws-acme',
                      contactId: 'c-boulevard',
                      title: `${s.title} (Escrow Squad)`,
                      stage: 'FULFILLMENT_ACTIVE',
                      valueCents: s.hireEscrowCredits * 100,
                      blueprintId: s.slug,
                      linkedDeliverableCode: code,
                      version: 1,
                      updatedAtMs: nowMs,
                    },
                  ],
                }));
                setLastActionStatus(
                  `Escrowed ${s.hireEscrowCredits} Credits & spawned ${code}`,
                );
              }}
              onClose={() => setActiveOverlay('NONE')}
            />
          </div>
        </div>
      ) : null}

      {/* Closed-Loop Kanban CRM Board Modal */}
      {activeOverlay === 'CRM' ? (
        <div
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) setActiveOverlay('NONE');
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 45,
            backgroundColor: 'rgba(2, 6, 23, 0.78)',
            backdropFilter: 'blur(6px)',
            padding: 20,
            overflowY: 'auto',
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'center',
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Kanban CRM Board"
            style={{ width: 'min(1320px, 97vw)' }}
          >
            <KanbanCrmBoard
              board={crmBoard}
              onMoveStage={handleMoveCrmStage}
              onInspectDeliverable={(code) => {
                setSelectedDeliverableCode(code);
                worldController?.focusTarget(code);
                setActiveOverlay('NONE');
                setViewMode('WORKSTATION');
              }}
              onCreateOpportunity={(input) => {
                const nowMs = Date.now();
                const opp: CrmOpportunity = {
                  id: `opp-${nowMs}`,
                  workspaceId: 'ws-acme',
                  contactId: `c-${nowMs}`,
                  title: input.title,
                  stage: input.stage,
                  valueCents: input.valueCents,
                  version: 1,
                  updatedAtMs: nowMs,
                };
                setCrmBoard((prev) => ({
                  ...prev,
                  [input.stage]: [...prev[input.stage], opp],
                }));
                setLastActionStatus(`Created CRM deal: ${input.title}`);
              }}
              onClose={() => setActiveOverlay('NONE')}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

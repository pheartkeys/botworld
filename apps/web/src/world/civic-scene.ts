import * as THREE from 'three';
import {
  DELIVERABLE_STAGES,
  UTILITY_GRID_KINDS,
  VERTICAL_STRATA,
  type AmenityKind,
  type CameraMode,
  type ChunkCoord,
  type CivicLensMode,
  type CollarIndicator,
  type ConnectedCitizen,
  type DeliverableBottleneckAlert,
  type DeliverableRecord,
  type DeliverableStage,
  type FlowDomain,
  type MetroTramState,
  type PneumaticCapsuleState,
  type TelemetryWeather,
  type UtilityGridKind,
  type UtilityGridStatus,
  type VerticalStratum,
  type ZoneKind,
} from '@botworld/shared';
import { FrameQualityGovernor, MAX_DRAW_CALL_BUDGET, type FrameSampleOutput } from './governor.js';
import { buildCitizenAvatarGroup, setCitizenCollarAlert } from './pets-geometry.js';

/** Canonical vertical elevations (world units) for BotWorld's 4 civic strata. */
export const STRATUM_ELEVATIONS: Record<VerticalStratum, number> = {
  'L-1': -6,
  L0: 0,
  'L+1': 8,
  'L+2': 16,
};

/** Decorative building opacity when `DELIVERABLE_XRAY` spotlights supply-chain tubes. */
export const DECORATIVE_XRAY_OPACITY = 0.22;

/** Bottleneck highlight color (`#f59e0b` amber). */
export const BOTTLENECK_AMBER_HEX = '#f59e0b';

const HEALTHY_CAPSULE_CYAN_HEX = '#38bdf8';
const CHUNK_STRIDE = 22;
const CHUNK_PLATE_SIZE = 20;
const METRO_LOOP_RADIUS = 28;
const PNEUMATIC_LOOP_RADIUS = 19;
const MAX_CHUNK_CAPACITY = 128;
const MAX_BUILDING_CAPACITY = 128;
const MAX_CAPSULE_CAPACITY = 256;
const MAX_BOTTLENECK_CAPACITY = 256;
const MAX_DETAILED_CITIZEN_GROUPS = 12;
const MAX_CITIZEN_LOD_CAPACITY = 512;
const MAX_BOULEVARD_SHOWROOM_CAPACITY = 64;
const METRO_SEGMENT_COUNT = 24;
const PNEUMATIC_SEGMENT_COUNT = 24;
const DEFAULT_METRO_LOOP_PERIOD_MS = 45_000;

const STAGE_INDEX_BY_NAME = new Map<DeliverableStage, number>(
  DELIVERABLE_STAGES.map((stage, index) => [stage, index]),
);

const ZONE_COLOR_HEX: Record<ZoneKind, string> = {
  CIVIC_TRANSIT_CORE: '#334155',
  THIRD_PLACE_COMMONS: '#1e3a3a',
  BLUEPRINT_BOULEVARD: '#1e293b',
  COMPANY_CAMPUS: '#1f2937',
  JOINT_VENTURE_DISTRICT: '#312e81',
  INDUSTRIAL_FOUNDRY: '#3f2e21',
  FRONTIER_RESERVE: '#14532d',
};

const UTILITY_COLOR_HEX: Record<UtilityGridKind, string> = {
  COMPUTE_POWER: '#f59e0b',
  CONTEXT_FIBER: '#38bdf8',
  MEMORY_WATERWORKS: '#10b981',
  SAFETY_SCRUB_PLANT: '#a855f7',
};

const UTILITY_STATUS_COLOR_HEX: Partial<Record<UtilityGridStatus, string>> = {
  BROWNOUT_FAILOVER: '#f59e0b',
  DEGRADED: '#ef4444',
};

const BOULEVARD_DOMAIN_COLOR_HEX: Record<FlowDomain, string> = {
  SALES_FUNNEL: '#10b981',
  OPERATIONAL_PROCESS: '#06b6d4',
  HYBRID_VALUE_STREAM: '#8b5cf6',
};

interface LensVisualConfig {
  readonly decorativeOpacity: number;
  readonly chunkOpacity: number;
  readonly amenityOpacity: number;
  readonly utilityVisible: boolean;
  readonly utilityOpacity: number;
  readonly metroVisible: boolean;
  readonly metroOpacity: number;
  readonly pneumaticOpacity: number;
  readonly droneVisible: boolean;
  readonly bottleneckEmissiveIntensity: number;
}

const LENS_VISUAL_CONFIG: Record<CivicLensMode, LensVisualConfig> = {
  FULL_CITY: {
    decorativeOpacity: 1,
    chunkOpacity: 1,
    amenityOpacity: 1,
    utilityVisible: false,
    utilityOpacity: 0.3,
    metroVisible: true,
    metroOpacity: 1,
    pneumaticOpacity: 0.92,
    droneVisible: true,
    bottleneckEmissiveIntensity: 0.85,
  },
  DELIVERABLE_XRAY: {
    decorativeOpacity: DECORATIVE_XRAY_OPACITY,
    chunkOpacity: 0.25,
    amenityOpacity: DECORATIVE_XRAY_OPACITY,
    utilityVisible: false,
    utilityOpacity: 0.2,
    metroVisible: true,
    metroOpacity: 0.25,
    pneumaticOpacity: 1,
    droneVisible: false,
    bottleneckEmissiveIntensity: 1.45,
  },
  UTILITY_GRIDS: {
    decorativeOpacity: 0.28,
    chunkOpacity: 0.28,
    amenityOpacity: 0.35,
    utilityVisible: true,
    utilityOpacity: 1,
    metroVisible: false,
    metroOpacity: 0.25,
    pneumaticOpacity: 0.25,
    droneVisible: false,
    bottleneckEmissiveIntensity: 0.6,
  },
  BOT_TRANSIT: {
    decorativeOpacity: 0.36,
    chunkOpacity: 0.5,
    amenityOpacity: 0.45,
    utilityVisible: false,
    utilityOpacity: 0.2,
    metroVisible: true,
    metroOpacity: 1,
    pneumaticOpacity: 1,
    droneVisible: true,
    bottleneckEmissiveIntensity: 1.0,
  },
  AMENITIES: {
    decorativeOpacity: 0.36,
    chunkOpacity: 0.65,
    amenityOpacity: 1,
    utilityVisible: false,
    utilityOpacity: 0.2,
    metroVisible: true,
    metroOpacity: 0.45,
    pneumaticOpacity: 0.35,
    droneVisible: false,
    bottleneckEmissiveIntensity: 0.7,
  },
};

interface WeatherAtmosphereConfig {
  readonly skyHex: string;
  readonly fogDensity: number;
  readonly sunColorHex: string;
  readonly sunIntensity: number;
}

const WEATHER_ATMOSPHERE: Record<TelemetryWeather, WeatherAtmosphereConfig> = {
  GOLDEN_TRADE_WINDS: {
    skyHex: '#1f2937',
    fogDensity: 0.0055,
    sunColorHex: '#fde68a',
    sunIntensity: 1.55,
  },
  CLEAR: {
    skyHex: '#0f172a',
    fogDensity: 0.0045,
    sunColorHex: '#f8fafc',
    sunIntensity: 1.35,
  },
  RATE_LIMIT_STORM: {
    skyHex: '#111827',
    fogDensity: 0.011,
    sunColorHex: '#94a3b8',
    sunIntensity: 0.85,
  },
};

export interface CivicSceneChunkSpec extends ChunkCoord {
  zone: ZoneKind;
  label?: string;
}

export interface BoulevardShowroomSpec {
  slug: string;
  title: string;
  domain: FlowDomain;
  parcelCode: string;
  footTrafficScore: number;
}

export interface CivicTickInput {
  weather: TelemetryWeather;
  metroTrams: ReadonlyArray<MetroTramState>;
  capsules: ReadonlyArray<PneumaticCapsuleState>;
  bottlenecks: ReadonlyArray<DeliverableBottleneckAlert>;
}

export interface CivicTransitTarget {
  id: string;
  kind: 'ZONE' | 'AMENITY' | 'CITIZEN' | 'DELIVERABLE';
  label: string;
  subtitle?: string;
  stratum: VerticalStratum;
  coords: { x: number; y: number; z: number };
  isBottlenecked?: boolean;
  queueWaitMs?: number;
}

export interface CivicSceneSummary {
  activeLens: CivicLensMode;
  cameraMode: CameraMode;
  activeCameraType: 'OrthographicCamera' | 'PerspectiveCamera';
  weather: TelemetryWeather;
  strataNames: VerticalStratum[];
  citizenCount: number;
  deliverableCount: number;
  boulevardShowroomCount: number;
  highlightedBottleneckCodes: string[];
  decorativeOpacity: number;
  estimatedDrawCalls: number;
  withinDrawCallBudget: boolean;
  focusPoint: { x: number; y: number; z: number };
  lastFrameSample: FrameSampleOutput | null;
}

export interface CivicWorldControllerOptions {
  initialLens?: CivicLensMode;
  initialCameraMode?: CameraMode;
  initialWeather?: TelemetryWeather;
  aspect?: number;
  governor?: FrameQualityGovernor;
  chunks?: ReadonlyArray<CivicSceneChunkSpec>;
}

interface AmenitySpec {
  readonly id: string;
  readonly kind: AmenityKind;
  readonly label: string;
  readonly colorHex: string;
  readonly x: number;
  readonly z: number;
}

const DEFAULT_AMENITIES: readonly AmenitySpec[] = [
  { id: 'agora', kind: 'AGORA_BOT_CAFE', label: 'Agora Bot Café', colorHex: '#34d399', x: -16, z: 0 },
  {
    id: 'skill-eval-arena',
    kind: 'SKILL_EVAL_ARENA',
    label: 'Skill Eval Arena',
    colorHex: '#fb7185',
    x: 16,
    z: 0,
  },
  {
    id: 'guild-hall',
    kind: 'GUILD_HALL',
    label: 'Guild Hall',
    colorHex: '#818cf8',
    x: 0,
    z: -16,
  },
  {
    id: 'demo-amphitheater',
    kind: 'DEMO_AMPHITHEATER',
    label: 'Demo Amphitheater',
    colorHex: '#38bdf8',
    x: 0,
    z: 16,
  },
];

interface SyncedCitizenEntry {
  citizen: ConnectedCitizen;
  avatarKey: string;
  group: THREE.Group | null;
  stratum: VerticalStratum;
}

interface TrackedDeliverableVisual {
  code: string;
  title: string;
  stage: DeliverableStage;
  progress01: number;
  isBottlenecked: boolean;
  queueWaitMs?: number;
  worldPos: THREE.Vector3;
}

function classifyDefaultZone(chunkX: number, chunkZ: number): ZoneKind {
  if (chunkX === 0 && chunkZ === 0) return 'CIVIC_TRANSIT_CORE';
  if (Math.abs(chunkX) === 1 && chunkZ === 0) return 'THIRD_PLACE_COMMONS';
  if (chunkX === 0 && Math.abs(chunkZ) === 1) return 'BLUEPRINT_BOULEVARD';
  if (Math.abs(chunkX) === 1 && Math.abs(chunkZ) === 1) return 'COMPANY_CAMPUS';
  if (Math.abs(chunkX) === 2 && chunkZ === 0) return 'JOINT_VENTURE_DISTRICT';
  if (Math.abs(chunkX) === 2 && Math.abs(chunkZ) === 1) return 'INDUSTRIAL_FOUNDRY';
  return 'FRONTIER_RESERVE';
}

function buildDefaultChunks(): CivicSceneChunkSpec[] {
  const chunks: CivicSceneChunkSpec[] = [];
  for (let x = -2; x <= 2; x++) {
    for (let z = -2; z <= 2; z++) {
      const zone = classifyDefaultZone(x, z);
      chunks.push({ chunkX: x, chunkZ: z, zone });
    }
  }
  return chunks;
}

function formatZoneLabel(zone: ZoneKind): string {
  return zone
    .toLowerCase()
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function buildAvatarSignature(citizen: ConnectedCitizen): string {
  if (!citizen.avatar) {
    return `default:${citizen.kind}`;
  }
  if (citizen.avatar.kind === 'BOT_PET') {
    return `BOT_PET:${citizen.avatar.shape}:${citizen.avatar.primaryColorHex}:${citizen.avatar.collarColorHex}:${citizen.avatar.accessory ?? 'none'}:${citizen.avatar.visaGemColorHex ?? ''}`;
  }
  return `HUMAN:${citizen.avatar.depthMeshUrl}:${citizen.avatar.primaryColorHex}:${citizen.avatar.collarColorHex}:${citizen.avatar.accessory ?? 'none'}`;
}

function resolveDefaultAvatar(citizen: ConnectedCitizen) {
  if (citizen.avatar) {
    return citizen.avatar;
  }
  if (citizen.kind === 'HUMAN_USER') {
    return {
      kind: 'HUMAN_DEPTH_HEAD' as const,
      depthMeshUrl: 'inline://default-human-depth-grid',
      primaryColorHex: '#d99b78',
      collarColorHex: '#38bdf8',
      accessory: 'none',
    };
  }
  return {
    kind: 'BOT_PET' as const,
    shape: 'squircle' as const,
    primaryColorHex: '#689fd8',
    collarColorHex: '#38bdf8',
    accessory: 'antenna',
  };
}

function computeStageProgress01(stage: DeliverableStage): number {
  const index = STAGE_INDEX_BY_NAME.get(stage) ?? 0;
  const maxIndex = Math.max(1, DELIVERABLE_STAGES.length - 1);
  return index / maxIndex;
}

function sampleLoopPoint(progress01: number, radius: number, localY: number, out: THREE.Vector3): THREE.Vector3 {
  const angle = (((progress01 % 1) + 1) % 1) * Math.PI * 2;
  out.set(Math.cos(angle) * radius, localY, Math.sin(angle) * radius);
  return out;
}

function setMaterialOpacity(
  material: THREE.MeshStandardMaterial,
  opacity: number,
  forceTransparent = false,
): void {
  const clamped = Math.max(0, Math.min(1, opacity));
  const shouldBeTransparent = forceTransparent || clamped < 0.999;
  const transparentChanged = material.transparent !== shouldBeTransparent;
  material.opacity = clamped;
  material.transparent = shouldBeTransparent;
  material.depthWrite = clamped >= 0.999;
  if (transparentChanged) {
    material.needsUpdate = true;
  }
}

function refreshInstancedBounds(mesh: THREE.InstancedMesh): void {
  mesh.boundingSphere = null;
  mesh.boundingBox = null;
  if (mesh.count > 0) {
    mesh.computeBoundingSphere();
    mesh.computeBoundingBox();
  }
}

function disposeObjectTree(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      geometries.add(obj.geometry);
      if (Array.isArray(obj.material)) {
        for (const mat of obj.material) materials.add(mat);
      } else {
        materials.add(obj.material);
      }
    }
  });
  for (const geo of geometries) geo.dispose();
  for (const mat of materials) mat.dispose();
}

/**
 * Headless-safe 3D BotWorld Civic Scene controller managing the 4 vertical strata
 * (`L-1`, `L0`, `L+1`, `L+2`), instanced chunk/transit/pneumatic geometry,
 * Supply-Chain X-Ray lens, dual Isometric/Street camera rig, and limb-free citizen sync.
 */
export class CivicWorldController {
  private readonly scene: THREE.Scene;
  private readonly governor: FrameQualityGovernor;
  private readonly strataGroups = new Map<VerticalStratum, THREE.Group>();

  private readonly isometricCamera: THREE.OrthographicCamera;
  private readonly streetCamera: THREE.PerspectiveCamera;
  private activeCamera: THREE.OrthographicCamera | THREE.PerspectiveCamera;
  private cameraMode: CameraMode;
  private activeLens: CivicLensMode;
  private weather: TelemetryWeather;
  private aspect: number;
  private readonly focusPoint = new THREE.Vector3(0, 0, 0);

  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sunLight: THREE.DirectionalLight;

  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];

  private readonly chunkPlateMaterial: THREE.MeshStandardMaterial;
  private readonly decorativeBuildingMaterial: THREE.MeshStandardMaterial;
  private readonly amenityMaterial: THREE.MeshStandardMaterial;
  private readonly utilityConduitMaterial: THREE.MeshStandardMaterial;
  private readonly metroRailMaterial: THREE.MeshStandardMaterial;
  private readonly metroTramMaterial: THREE.MeshStandardMaterial;
  private readonly pneumaticTubeMaterial: THREE.MeshStandardMaterial;
  private readonly capsuleMaterial: THREE.MeshStandardMaterial;
  private readonly bottleneckMaterial: THREE.MeshStandardMaterial;
  private readonly droneMaterial: THREE.MeshStandardMaterial;
  private readonly citizenLodMaterial: THREE.MeshStandardMaterial;
  private readonly boulevardShowroomMaterial: THREE.MeshStandardMaterial;
  private readonly boulevardBeaconMaterial: THREE.MeshStandardMaterial;

  private readonly chunkPlatesMesh: THREE.InstancedMesh;
  private readonly decorativeBuildingsMesh: THREE.InstancedMesh;
  private readonly utilityConduitsMesh: THREE.InstancedMesh;
  private readonly metroRailSegmentsMesh: THREE.InstancedMesh;
  private readonly metroTramsMesh: THREE.InstancedMesh;
  private readonly pneumaticTubeSegmentsMesh: THREE.InstancedMesh;
  private readonly deliverableCapsulesMesh: THREE.InstancedMesh;
  private readonly bottleneckMarkersMesh: THREE.InstancedMesh;
  private readonly droneCorridorsMesh: THREE.InstancedMesh;
  private readonly courierDronesMesh: THREE.InstancedMesh;
  private readonly citizenLodMesh: THREE.InstancedMesh;
  private readonly amenityPavilionsMesh: THREE.InstancedMesh;
  private readonly boulevardGroup: THREE.Group;
  private readonly boulevardShowroomsMesh: THREE.InstancedMesh;
  private readonly boulevardShowroomBeaconsMesh: THREE.InstancedMesh;
  private readonly amenityGroups = new Map<string, THREE.Group>();

  private readonly citizens = new Map<string, SyncedCitizenEntry>();
  private readonly deliverables = new Map<string, TrackedDeliverableVisual>();
  private readonly boulevardShowrooms: Array<BoulevardShowroomSpec & { worldPos: THREE.Vector3 }> = [];
  private readonly utilityStatuses = new Map<UtilityGridKind, UtilityGridStatus>();
  private readonly chunks: CivicSceneChunkSpec[];
  private bottleneckAlerts: DeliverableBottleneckAlert[] = [];
  private highlightedBottleneckCodes: string[] = [];
  private metroTrams: MetroTramState[] = [
    { tramId: 'metro-tram-1', lineName: 'Civic Loop Line', stratum: 'L+1', progress01: 0 },
    { tramId: 'metro-tram-2', lineName: 'Civic Loop Line', stratum: 'L+1', progress01: 0.5 },
  ];

  // Scratch math objects to avoid per-frame allocations.
  private readonly scratchMatrix = new THREE.Matrix4();
  private readonly scratchPos = new THREE.Vector3();
  private readonly scratchPosB = new THREE.Vector3();
  private readonly scratchQuat = new THREE.Quaternion();
  private readonly scratchScale = new THREE.Vector3();
  private readonly scratchColor = new THREE.Color();
  private readonly scratchUp = new THREE.Vector3(0, 1, 0);
  private readonly scratchForward = new THREE.Vector3(0, 0, 1);

  constructor(options: CivicWorldControllerOptions = {}) {
    this.scene = new THREE.Scene();
    this.scene.name = 'BotWorldCivicScene';
    this.governor = options.governor ?? new FrameQualityGovernor();
    this.aspect = options.aspect && options.aspect > 0 ? options.aspect : 16 / 9;
    this.cameraMode = options.initialCameraMode ?? 'ISOMETRIC_CAMPUS';
    this.activeLens = options.initialLens ?? 'FULL_CITY';
    this.weather = options.initialWeather ?? 'CLEAR';
    this.chunks = options.chunks ? [...options.chunks] : buildDefaultChunks();

    for (const stratum of VERTICAL_STRATA) {
      const group = new THREE.Group();
      group.name = `stratum:${stratum}`;
      group.position.set(0, STRATUM_ELEVATIONS[stratum], 0);
      group.userData = { stratum };
      this.strataGroups.set(stratum, group);
      this.scene.add(group);
    }

    this.hemiLight = new THREE.HemisphereLight('#e2e8f0', '#1e293b', 0.9);
    this.sunLight = new THREE.DirectionalLight('#f8fafc', 1.35);
    this.sunLight.position.set(36, 54, 28);
    this.scene.add(this.hemiLight, this.sunLight);

    const orthoHalfH = 28;
    const orthoHalfW = orthoHalfH * this.aspect;
    this.isometricCamera = new THREE.OrthographicCamera(
      -orthoHalfW,
      orthoHalfW,
      orthoHalfH,
      -orthoHalfH,
      0.1,
      500,
    );
    this.isometricCamera.name = 'IsometricCampusCamera';

    this.streetCamera = new THREE.PerspectiveCamera(52, this.aspect, 0.1, 400);
    this.streetCamera.name = 'StreetThirdPersonCamera';
    this.activeCamera =
      this.cameraMode === 'ISOMETRIC_CAMPUS' ? this.isometricCamera : this.streetCamera;

    this.chunkPlateMaterial = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85, metalness: 0.08 }),
    );
    this.decorativeBuildingMaterial = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: '#94a3b8', roughness: 0.55, metalness: 0.15 }),
    );
    this.amenityMaterial = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.35, metalness: 0.25 }),
    );
    this.utilityConduitMaterial = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: '#ffffff',
        emissive: '#0f172a',
        emissiveIntensity: 0.35,
        roughness: 0.3,
        metalness: 0.5,
      }),
    );
    this.metroRailMaterial = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: '#64748b', roughness: 0.4, metalness: 0.6 }),
    );
    this.metroTramMaterial = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: '#e2e8f0',
        emissive: '#38bdf8',
        emissiveIntensity: 0.35,
        roughness: 0.25,
        metalness: 0.45,
      }),
    );
    this.pneumaticTubeMaterial = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: '#38bdf8',
        emissive: '#0284c7',
        emissiveIntensity: 0.45,
        roughness: 0.2,
        metalness: 0.35,
        transparent: true,
        opacity: 0.92,
      }),
    );
    this.capsuleMaterial = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: '#ffffff',
        emissive: '#0369a1',
        emissiveIntensity: 0.4,
        roughness: 0.22,
        metalness: 0.45,
      }),
    );
    this.bottleneckMaterial = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: BOTTLENECK_AMBER_HEX,
        emissive: BOTTLENECK_AMBER_HEX,
        emissiveIntensity: 0.85,
        roughness: 0.2,
        metalness: 0.35,
      }),
    );
    this.droneMaterial = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: '#a78bfa',
        emissive: '#7c3aed',
        emissiveIntensity: 0.4,
        roughness: 0.3,
        metalness: 0.5,
      }),
    );
    this.citizenLodMaterial = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.4, metalness: 0.15 }),
    );
    this.boulevardShowroomMaterial = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.35, metalness: 0.28 }),
    );
    this.boulevardBeaconMaterial = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: '#ffffff',
        emissive: '#0f172a',
        emissiveIntensity: 0.25,
        roughness: 0.22,
        metalness: 0.4,
      }),
    );

    const chunkGeo = this.trackGeometry(new THREE.BoxGeometry(CHUNK_PLATE_SIZE, 0.5, CHUNK_PLATE_SIZE));
    this.chunkPlatesMesh = new THREE.InstancedMesh(
      chunkGeo,
      this.chunkPlateMaterial,
      Math.max(MAX_CHUNK_CAPACITY, this.chunks.length),
    );
    this.chunkPlatesMesh.name = 'ChunkPlatesInstanced';

    const buildingGeo = this.trackGeometry(new THREE.BoxGeometry(1, 1, 1));
    this.decorativeBuildingsMesh = new THREE.InstancedMesh(
      buildingGeo,
      this.decorativeBuildingMaterial,
      MAX_BUILDING_CAPACITY,
    );
    this.decorativeBuildingsMesh.name = 'DecorativeBuildingsInstanced';

    const utilityGeo = this.trackGeometry(new THREE.BoxGeometry(1, 0.7, 0.7));
    this.utilityConduitsMesh = new THREE.InstancedMesh(utilityGeo, this.utilityConduitMaterial, 16);
    this.utilityConduitsMesh.name = 'UtilityConduitsInstanced';

    const railGeo = this.trackGeometry(new THREE.BoxGeometry(0.9, 0.35, 1));
    this.metroRailSegmentsMesh = new THREE.InstancedMesh(
      railGeo,
      this.metroRailMaterial,
      METRO_SEGMENT_COUNT,
    );
    this.metroRailSegmentsMesh.name = 'MetroRailSegmentsInstanced';

    const tramGeo = this.trackGeometry(new THREE.BoxGeometry(1.4, 0.9, 3.2));
    this.metroTramsMesh = new THREE.InstancedMesh(tramGeo, this.metroTramMaterial, 16);
    this.metroTramsMesh.name = 'MetroTramsInstanced';

    const tubeGeo = this.trackGeometry(new THREE.CylinderGeometry(0.32, 0.32, 1, 12));
    this.pneumaticTubeSegmentsMesh = new THREE.InstancedMesh(
      tubeGeo,
      this.pneumaticTubeMaterial,
      PNEUMATIC_SEGMENT_COUNT,
    );
    this.pneumaticTubeSegmentsMesh.name = 'PneumaticTubeSegmentsInstanced';

    const capsuleGeo = this.trackGeometry(new THREE.CapsuleGeometry(0.42, 0.72, 6, 12));
    this.deliverableCapsulesMesh = new THREE.InstancedMesh(
      capsuleGeo,
      this.capsuleMaterial,
      MAX_CAPSULE_CAPACITY,
    );
    this.deliverableCapsulesMesh.name = 'DeliverableCapsulesInstanced';
    this.deliverableCapsulesMesh.count = 0;
    this.deliverableCapsulesMesh.visible = false;

    const haloGeo = this.trackGeometry(new THREE.TorusGeometry(0.88, 0.11, 10, 24));
    haloGeo.rotateX(Math.PI / 2);
    this.bottleneckMarkersMesh = new THREE.InstancedMesh(
      haloGeo,
      this.bottleneckMaterial,
      MAX_BOTTLENECK_CAPACITY,
    );
    this.bottleneckMarkersMesh.name = 'BottleneckMarkersInstanced';
    this.bottleneckMarkersMesh.count = 0;
    this.bottleneckMarkersMesh.visible = false;

    const corridorGeo = this.trackGeometry(new THREE.BoxGeometry(0.35, 0.12, 1));
    this.droneCorridorsMesh = new THREE.InstancedMesh(corridorGeo, this.droneMaterial, 16);
    this.droneCorridorsMesh.name = 'DroneCorridorsInstanced';

    const droneGeo = this.trackGeometry(new THREE.OctahedronGeometry(0.65, 0));
    this.courierDronesMesh = new THREE.InstancedMesh(droneGeo, this.droneMaterial, 16);
    this.courierDronesMesh.name = 'CourierDronesInstanced';

    const lodGeo = this.trackGeometry(new THREE.SphereGeometry(0.65, 10, 8));
    this.citizenLodMesh = new THREE.InstancedMesh(
      lodGeo,
      this.citizenLodMaterial,
      MAX_CITIZEN_LOD_CAPACITY,
    );
    this.citizenLodMesh.name = 'CitizenLodInstanced';
    this.citizenLodMesh.count = 0;
    this.citizenLodMesh.visible = false;

    const amenityGeo = this.trackGeometry(new THREE.CylinderGeometry(2.4, 2.8, 3.2, 8));
    this.amenityPavilionsMesh = new THREE.InstancedMesh(
      amenityGeo,
      this.amenityMaterial,
      DEFAULT_AMENITIES.length,
    );
    this.amenityPavilionsMesh.name = 'AmenityPavilionsInstanced';

    this.boulevardGroup = new THREE.Group();
    this.boulevardGroup.name = 'zone:BLUEPRINT_BOULEVARD';

    const showroomGeo = this.trackGeometry(new THREE.BoxGeometry(3.1, 2.2, 3.1));
    this.boulevardShowroomsMesh = new THREE.InstancedMesh(
      showroomGeo,
      this.boulevardShowroomMaterial,
      MAX_BOULEVARD_SHOWROOM_CAPACITY,
    );
    this.boulevardShowroomsMesh.name = 'BoulevardShowroomsInstanced';
    this.boulevardShowroomsMesh.count = 0;
    this.boulevardShowroomsMesh.visible = false;

    const beaconGeo = this.trackGeometry(new THREE.CylinderGeometry(0.42, 0.58, 1, 10));
    this.boulevardShowroomBeaconsMesh = new THREE.InstancedMesh(
      beaconGeo,
      this.boulevardBeaconMaterial,
      MAX_BOULEVARD_SHOWROOM_CAPACITY,
    );
    this.boulevardShowroomBeaconsMesh.name = 'BoulevardShowroomBeaconsInstanced';
    this.boulevardShowroomBeaconsMesh.count = 0;
    this.boulevardShowroomBeaconsMesh.visible = false;

    this.boulevardGroup.add(this.boulevardShowroomsMesh, this.boulevardShowroomBeaconsMesh);

    this.populateStaticArchitecture();
    this.setWeather(this.weather);
    this.setCameraMode(this.cameraMode);
    this.setLens(this.activeLens);
  }

  private trackGeometry<T extends THREE.BufferGeometry>(geometry: T): T {
    this.ownedGeometries.push(geometry);
    return geometry;
  }

  private trackMaterial<T extends THREE.Material>(material: T): T {
    this.ownedMaterials.push(material);
    return material;
  }

  private populateStaticArchitecture(): void {
    const stratumMinus1 = this.getStratumGroup('L-1');
    const stratum0 = this.getStratumGroup('L0');
    const stratumPlus1 = this.getStratumGroup('L+1');
    const stratumPlus2 = this.getStratumGroup('L+2');

    // L0: Chunk plates & decorative district skyline blocks.
    let buildingIdx = 0;
    this.chunks.forEach((chunk, idx) => {
      const cx = chunk.chunkX * CHUNK_STRIDE;
      const cz = chunk.chunkZ * CHUNK_STRIDE;
      this.scratchPos.set(cx, -0.25, cz);
      this.scratchQuat.identity();
      this.scratchScale.set(1, 1, 1);
      this.scratchMatrix.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
      this.chunkPlatesMesh.setMatrixAt(idx, this.scratchMatrix);
      this.scratchColor.set(ZONE_COLOR_HEX[chunk.zone]);
      this.chunkPlatesMesh.setColorAt(idx, this.scratchColor);

      if (
        chunk.zone !== 'CIVIC_TRANSIT_CORE' &&
        chunk.zone !== 'THIRD_PLACE_COMMONS' &&
        buildingIdx + 2 <= MAX_BUILDING_CAPACITY
      ) {
        const baseHeight = chunk.zone === 'FRONTIER_RESERVE' ? 3.2 : 6.5;
        const offsets: ReadonlyArray<readonly [number, number, number, number, number]> = [
          [-4.8, -4.5, 4.2, baseHeight + ((Math.abs(chunk.chunkX) + 1) % 3) * 2.2, 4.2],
          [4.6, 4.2, 3.8, baseHeight * 0.8 + (Math.abs(chunk.chunkZ) % 3) * 1.8, 3.8],
        ];
        for (const [ox, oz, sx, sy, sz] of offsets) {
          this.scratchPos.set(cx + ox, sy * 0.5, cz + oz);
          this.scratchScale.set(sx, sy, sz);
          this.scratchMatrix.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
          this.decorativeBuildingsMesh.setMatrixAt(buildingIdx, this.scratchMatrix);
          buildingIdx++;
        }
      }
    });
    this.chunkPlatesMesh.count = this.chunks.length;
    this.chunkPlatesMesh.instanceMatrix.needsUpdate = true;
    if (this.chunkPlatesMesh.instanceColor) {
      this.chunkPlatesMesh.instanceColor.needsUpdate = true;
    }
    refreshInstancedBounds(this.chunkPlatesMesh);

    this.decorativeBuildingsMesh.count = buildingIdx;
    this.decorativeBuildingsMesh.instanceMatrix.needsUpdate = true;
    refreshInstancedBounds(this.decorativeBuildingsMesh);

    stratum0.add(
      this.chunkPlatesMesh,
      this.decorativeBuildingsMesh,
      this.amenityPavilionsMesh,
      this.boulevardGroup,
      this.citizenLodMesh,
    );

    // L0: Four functional bot social amenity pavilions (1 instanced draw call + anchor groups).
    DEFAULT_AMENITIES.forEach((amenity, idx) => {
      const group = new THREE.Group();
      group.name = `amenity:${amenity.id}`;
      group.position.set(amenity.x, 0, amenity.z);
      group.userData = { amenityKind: amenity.kind, label: amenity.label };
      this.amenityGroups.set(amenity.id, group);
      stratum0.add(group);

      this.scratchPos.set(amenity.x, 1.6, amenity.z);
      this.scratchQuat.identity();
      this.scratchScale.set(1, 1, 1);
      this.scratchMatrix.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
      this.amenityPavilionsMesh.setMatrixAt(idx, this.scratchMatrix);
      this.scratchColor.set(amenity.colorHex);
      this.amenityPavilionsMesh.setColorAt(idx, this.scratchColor);
    });
    this.amenityPavilionsMesh.count = DEFAULT_AMENITIES.length;
    this.amenityPavilionsMesh.instanceMatrix.needsUpdate = true;
    if (this.amenityPavilionsMesh.instanceColor) {
      this.amenityPavilionsMesh.instanceColor.needsUpdate = true;
    }
    refreshInstancedBounds(this.amenityPavilionsMesh);

    // L-1: Four subterranean utility grid conduits.
    UTILITY_GRID_KINDS.forEach((grid, idx) => {
      const zOffset = (idx - 1.5) * 12;
      this.scratchPos.set(0, 0, zOffset);
      this.scratchQuat.identity();
      this.scratchScale.set(88, 1, 1);
      this.scratchMatrix.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
      this.utilityConduitsMesh.setMatrixAt(idx, this.scratchMatrix);
      this.scratchColor.set(UTILITY_COLOR_HEX[grid]);
      this.utilityConduitsMesh.setColorAt(idx, this.scratchColor);
    });
    this.utilityConduitsMesh.count = UTILITY_GRID_KINDS.length;
    this.utilityConduitsMesh.instanceMatrix.needsUpdate = true;
    if (this.utilityConduitsMesh.instanceColor) {
      this.utilityConduitsMesh.instanceColor.needsUpdate = true;
    }
    refreshInstancedBounds(this.utilityConduitsMesh);
    stratumMinus1.add(this.utilityConduitsMesh);

    // L+1: Elevated Bot Metro Rail loop + Pneumatic Capsule Tube loop.
    this.populateLoopSegments(this.metroRailSegmentsMesh, METRO_SEGMENT_COUNT, METRO_LOOP_RADIUS, false);
    this.populateLoopSegments(
      this.pneumaticTubeSegmentsMesh,
      PNEUMATIC_SEGMENT_COUNT,
      PNEUMATIC_LOOP_RADIUS,
      true,
    );

    this.updateMetroTrams(this.metroTrams);

    stratumPlus1.add(
      this.metroRailSegmentsMesh,
      this.metroTramsMesh,
      this.pneumaticTubeSegmentsMesh,
      this.deliverableCapsulesMesh,
      this.bottleneckMarkersMesh,
    );

    // L+2: Express Courier Drone Corridors & Drones.
    for (let i = 0; i < 2; i++) {
      this.scratchPos.set(0, 0, 0);
      this.scratchQuat.setFromAxisAngle(this.scratchUp, (i * Math.PI) / 2 + Math.PI / 4);
      this.scratchScale.set(1, 1, 92);
      this.scratchMatrix.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
      this.droneCorridorsMesh.setMatrixAt(i, this.scratchMatrix);
    }
    this.droneCorridorsMesh.count = 2;
    this.droneCorridorsMesh.instanceMatrix.needsUpdate = true;
    refreshInstancedBounds(this.droneCorridorsMesh);

    this.scratchPos.set(-22, 0, -22);
    this.scratchQuat.identity();
    this.scratchScale.set(1, 1, 1);
    this.scratchMatrix.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
    this.courierDronesMesh.setMatrixAt(0, this.scratchMatrix);
    this.courierDronesMesh.count = 1;
    this.courierDronesMesh.instanceMatrix.needsUpdate = true;
    refreshInstancedBounds(this.courierDronesMesh);

    stratumPlus2.add(this.droneCorridorsMesh, this.courierDronesMesh);
    this.scene.updateMatrixWorld(true);
  }

  private populateLoopSegments(
    mesh: THREE.InstancedMesh,
    segments: number,
    radius: number,
    alignCylinderY: boolean,
  ): void {
    for (let i = 0; i < segments; i++) {
      const p0 = sampleLoopPoint(i / segments, radius, 0, this.scratchPos);
      const p1 = sampleLoopPoint((i + 1) / segments, radius, 0, this.scratchPosB);
      const midpoint = p0.clone().add(p1).multiplyScalar(0.5);
      const dir = p1.clone().sub(p0);
      const length = dir.length();
      dir.normalize();

      if (alignCylinderY) {
        this.scratchQuat.setFromUnitVectors(this.scratchUp, dir);
        this.scratchScale.set(1, length, 1);
      } else {
        this.scratchQuat.setFromUnitVectors(this.scratchForward, dir);
        this.scratchScale.set(1, 1, length);
      }

      this.scratchMatrix.compose(midpoint, this.scratchQuat, this.scratchScale);
      mesh.setMatrixAt(i, this.scratchMatrix);
    }
    mesh.count = segments;
    mesh.instanceMatrix.needsUpdate = true;
    refreshInstancedBounds(mesh);
  }

  getScene(): THREE.Scene {
    return this.scene;
  }

  getActiveCamera(): THREE.OrthographicCamera | THREE.PerspectiveCamera {
    return this.activeCamera;
  }

  getStratumGroup(stratum: VerticalStratum): THREE.Group {
    const group = this.strataGroups.get(stratum);
    if (!group) {
      throw new Error(`Unknown stratum: ${stratum}`);
    }
    return group;
  }

  setViewportAspect(width: number, height: number): void {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      return;
    }
    this.aspect = width / height;
    const orthoHalfH = 28;
    const orthoHalfW = orthoHalfH * this.aspect;
    this.isometricCamera.left = -orthoHalfW;
    this.isometricCamera.right = orthoHalfW;
    this.isometricCamera.top = orthoHalfH;
    this.isometricCamera.bottom = -orthoHalfH;
    this.isometricCamera.updateProjectionMatrix();

    this.streetCamera.aspect = this.aspect;
    this.streetCamera.updateProjectionMatrix();
  }

  /** Switches between `ISOMETRIC_CAMPUS` (Orthographic) and `STREET_THIRD_PERSON` (Perspective). */
  setCameraMode(mode: CameraMode): void {
    this.cameraMode = mode;
    this.activeCamera =
      mode === 'ISOMETRIC_CAMPUS' ? this.isometricCamera : this.streetCamera;
    this.syncActiveCameraTransform();
  }

  private syncActiveCameraTransform(): void {
    if (this.cameraMode === 'ISOMETRIC_CAMPUS') {
      this.isometricCamera.position.set(
        this.focusPoint.x + 42,
        this.focusPoint.y + 42,
        this.focusPoint.z + 42,
      );
      this.isometricCamera.lookAt(this.focusPoint);
      this.isometricCamera.updateMatrixWorld();
      return;
    }

    this.streetCamera.position.set(
      this.focusPoint.x,
      this.focusPoint.y + 5.5,
      this.focusPoint.z + 14,
    );
    this.streetCamera.lookAt(this.focusPoint);
    this.streetCamera.updateMatrixWorld();
  }

  /** Switches the active civic overlay lens (`FULL_CITY`, `DELIVERABLE_XRAY`, etc.). */
  setLens(lens: CivicLensMode): void {
    this.activeLens = lens;
    const config = LENS_VISUAL_CONFIG[lens];

    setMaterialOpacity(this.decorativeBuildingMaterial, config.decorativeOpacity);
    setMaterialOpacity(this.chunkPlateMaterial, config.chunkOpacity);
    setMaterialOpacity(this.amenityMaterial, config.amenityOpacity);
    setMaterialOpacity(this.boulevardShowroomMaterial, config.amenityOpacity);
    setMaterialOpacity(this.boulevardBeaconMaterial, config.amenityOpacity);
    setMaterialOpacity(this.utilityConduitMaterial, config.utilityOpacity);
    setMaterialOpacity(this.metroRailMaterial, config.metroOpacity);
    setMaterialOpacity(this.metroTramMaterial, config.metroOpacity);
    setMaterialOpacity(this.pneumaticTubeMaterial, config.pneumaticOpacity, true);

    this.bottleneckMaterial.emissiveIntensity = config.bottleneckEmissiveIntensity;
    this.getStratumGroup('L-1').visible = config.utilityVisible;
    this.metroRailSegmentsMesh.visible = config.metroVisible;
    this.metroTramsMesh.visible = config.metroVisible;
    this.getStratumGroup('L+2').visible = config.droneVisible;

    this.rebuildBottleneckMarkerMatrices();
    this.refreshDeliverableVisibility();
  }

  /** Applies TelemetryWeather sky, fog density, and directional sunlight intensity. */
  setWeather(weather: TelemetryWeather): void {
    this.weather = weather;
    const atmosphere = WEATHER_ATMOSPHERE[weather];
    this.scene.background = new THREE.Color(atmosphere.skyHex);
    this.scene.fog = new THREE.FogExp2(atmosphere.skyHex, atmosphere.fogDensity);
    this.sunLight.color.set(atmosphere.sunColorHex);
    this.sunLight.intensity = atmosphere.sunIntensity;
  }

  /** Updates subterranean `L-1` utility conduit tinting based on meter health. */
  setUtilityGridStatuses(statuses: Partial<Record<UtilityGridKind, UtilityGridStatus>>): void {
    UTILITY_GRID_KINDS.forEach((grid, idx) => {
      const status = statuses[grid];
      if (status) {
        this.utilityStatuses.set(grid, status);
      }
      const effectiveStatus = this.utilityStatuses.get(grid) ?? 'NOMINAL';
      const hex = UTILITY_STATUS_COLOR_HEX[effectiveStatus] ?? UTILITY_COLOR_HEX[grid];
      this.scratchColor.set(hex);
      this.utilityConduitsMesh.setColorAt(idx, this.scratchColor);
    });
    if (this.utilityConduitsMesh.instanceColor) {
      this.utilityConduitsMesh.instanceColor.needsUpdate = true;
    }
  }

  /**
   * Synchronizes published Blueprint Boulevard Showroom kiosks onto the `BLUEPRINT_BOULEVARD`
   * district using batched `InstancedMesh` geometry tinted by domain (emerald/cyan/violet)
   * with beacon heights scaled by `footTrafficScore` (`< 150` draw-call budget).
   */
  syncBoulevardShowrooms(showrooms: ReadonlyArray<BoulevardShowroomSpec>): void {
    this.boulevardShowrooms.length = 0;
    const count = Math.min(showrooms.length, MAX_BOULEVARD_SHOWROOM_CAPACITY);

    for (let i = 0; i < count; i++) {
      const showroom = showrooms[i];
      const band = Math.floor(i / 4);
      const col = i % 4;
      const sideZ = band % 2 === 0 ? 22 : -22;
      const laneOffset = Math.floor(band / 2) * 3.4 * (band % 2 === 0 ? 1 : -1);
      const x = -6 + col * 4;
      const z = sideZ + laneOffset;
      const worldPos = new THREE.Vector3(x, 0, z);
      this.boulevardShowrooms.push({ ...showroom, worldPos });

      const colorHex = BOULEVARD_DOMAIN_COLOR_HEX[showroom.domain] ?? '#38bdf8';
      this.scratchColor.set(colorHex);

      // Kiosk pavilion base
      this.scratchPos.set(x, 1.1, z);
      this.scratchQuat.identity();
      this.scratchScale.set(1, 1, 1);
      this.scratchMatrix.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
      this.boulevardShowroomsMesh.setMatrixAt(i, this.scratchMatrix);
      this.boulevardShowroomsMesh.setColorAt(i, this.scratchColor);

      // Foot-traffic beacon column
      const beaconHeight = 1.4 + Math.min(8, Math.max(0.25, showroom.footTrafficScore / 15));
      this.scratchPos.set(x, 2.2 + beaconHeight * 0.5, z);
      this.scratchScale.set(1, beaconHeight, 1);
      this.scratchMatrix.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
      this.boulevardShowroomBeaconsMesh.setMatrixAt(i, this.scratchMatrix);
      this.boulevardShowroomBeaconsMesh.setColorAt(i, this.scratchColor);
    }

    this.boulevardShowroomsMesh.count = count;
    this.boulevardShowroomsMesh.visible = count > 0;
    this.boulevardShowroomsMesh.instanceMatrix.needsUpdate = true;
    if (this.boulevardShowroomsMesh.instanceColor) {
      this.boulevardShowroomsMesh.instanceColor.needsUpdate = true;
    }
    refreshInstancedBounds(this.boulevardShowroomsMesh);

    this.boulevardShowroomBeaconsMesh.count = count;
    this.boulevardShowroomBeaconsMesh.visible = count > 0;
    this.boulevardShowroomBeaconsMesh.instanceMatrix.needsUpdate = true;
    if (this.boulevardShowroomBeaconsMesh.instanceColor) {
      this.boulevardShowroomBeaconsMesh.instanceColor.needsUpdate = true;
    }
    refreshInstancedBounds(this.boulevardShowroomBeaconsMesh);
  }

  /** Synchronizes deliverables and bottleneck alerts into `L+1` pneumatic capsules. */
  syncDeliverables(
    items: ReadonlyArray<DeliverableRecord>,
    alerts: ReadonlyArray<DeliverableBottleneckAlert> = [],
  ): void {
    const alertByCode = new Map<string, DeliverableBottleneckAlert>();
    for (const alert of alerts) {
      alertByCode.set(alert.deliverableCode, alert);
    }

    const next = new Map<string, TrackedDeliverableVisual>();
    for (const item of items) {
      const alert = alertByCode.get(item.code);
      const existing = this.deliverables.get(item.code);
      const progress01 =
        existing && existing.stage === item.stage
          ? existing.progress01
          : computeStageProgress01(item.stage);
      const worldPos = this.computeCapsuleWorldPosition(progress01, next.size);
      next.set(item.code, {
        code: item.code,
        title: item.title,
        stage: item.stage,
        progress01,
        isBottlenecked: Boolean(alert),
        queueWaitMs: alert?.queueWaitMs,
        worldPos,
      });
    }

    this.deliverables.clear();
    for (const [code, entry] of next) {
      this.deliverables.set(code, entry);
    }
    this.bottleneckAlerts = alerts.map((alert) => ({ ...alert }));
    this.rebuildDeliverableInstances();
  }

  private computeCapsuleWorldPosition(progress01: number, slotIndex: number): THREE.Vector3 {
    const angle = (((progress01 % 1) + 1) % 1) * Math.PI * 2;
    const radialOffset = ((slotIndex % 3) - 1) * 0.85;
    const r = PNEUMATIC_LOOP_RADIUS + radialOffset;
    return new THREE.Vector3(Math.cos(angle) * r, 0, Math.sin(angle) * r);
  }

  private rebuildDeliverableInstances(): void {
    const capsuleEntries = Array.from(this.deliverables.values());
    const capsuleCount = Math.min(capsuleEntries.length, MAX_CAPSULE_CAPACITY);

    for (let i = 0; i < capsuleCount; i++) {
      const entry = capsuleEntries[i];
      entry.worldPos.copy(this.computeCapsuleWorldPosition(entry.progress01, i));
      this.scratchPos.copy(entry.worldPos);
      this.scratchQuat.setFromAxisAngle(this.scratchUp, entry.progress01 * Math.PI * 2);
      this.scratchScale.set(1, 1, 1);
      this.scratchMatrix.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
      this.deliverableCapsulesMesh.setMatrixAt(i, this.scratchMatrix);
      this.scratchColor.set(
        entry.isBottlenecked ? BOTTLENECK_AMBER_HEX : HEALTHY_CAPSULE_CYAN_HEX,
      );
      this.deliverableCapsulesMesh.setColorAt(i, this.scratchColor);
    }

    this.deliverableCapsulesMesh.count = capsuleCount;
    this.deliverableCapsulesMesh.instanceMatrix.needsUpdate = true;
    if (this.deliverableCapsulesMesh.instanceColor) {
      this.deliverableCapsulesMesh.instanceColor.needsUpdate = true;
    }
    refreshInstancedBounds(this.deliverableCapsulesMesh);

    const uniqueCodes: string[] = [];
    const seenCodes = new Set<string>();
    for (const alert of this.bottleneckAlerts) {
      if (!seenCodes.has(alert.deliverableCode)) {
        seenCodes.add(alert.deliverableCode);
        uniqueCodes.push(alert.deliverableCode);
      }
    }
    this.highlightedBottleneckCodes = uniqueCodes;
    this.rebuildBottleneckMarkerMatrices();
    this.refreshDeliverableVisibility();
  }

  private rebuildBottleneckMarkerMatrices(): void {
    const bottleneckCount = Math.min(this.highlightedBottleneckCodes.length, MAX_BOTTLENECK_CAPACITY);
    const scale = this.activeLens === 'DELIVERABLE_XRAY' ? 1.35 : 1.0;

    for (let i = 0; i < bottleneckCount; i++) {
      const code = this.highlightedBottleneckCodes[i];
      const tracked = this.deliverables.get(code);
      if (tracked) {
        this.scratchPos.copy(tracked.worldPos);
      } else {
        const alert = this.bottleneckAlerts.find((a) => a.deliverableCode === code);
        const progress = alert ? computeStageProgress01(alert.stage) : 0;
        this.scratchPos.copy(this.computeCapsuleWorldPosition(progress, i));
      }
      this.scratchQuat.identity();
      this.scratchScale.set(scale, scale, scale);
      this.scratchMatrix.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
      this.bottleneckMarkersMesh.setMatrixAt(i, this.scratchMatrix);
    }

    this.bottleneckMarkersMesh.count = bottleneckCount;
    this.bottleneckMarkersMesh.instanceMatrix.needsUpdate = true;
    refreshInstancedBounds(this.bottleneckMarkersMesh);
  }

  private refreshDeliverableVisibility(): void {
    const showSupplyChain =
      this.activeLens !== 'UTILITY_GRIDS' && this.activeLens !== 'AMENITIES';
    this.deliverableCapsulesMesh.visible =
      showSupplyChain && this.deliverableCapsulesMesh.count > 0;
    this.bottleneckMarkersMesh.visible =
      showSupplyChain && this.bottleneckMarkersMesh.count > 0;
  }

  /** Applies authoritative `civic_tick` state for weather, trams, pneumatic capsules, and bottlenecks. */
  applyCivicTick(tick: CivicTickInput): void {
    this.setWeather(tick.weather);
    this.updateMetroTrams(tick.metroTrams);

    const bottleneckByCode = new Map<string, DeliverableBottleneckAlert>();
    for (const alert of tick.bottlenecks) {
      bottleneckByCode.set(alert.deliverableCode, alert);
    }

    const capsuleByCode = new Map<string, PneumaticCapsuleState>();
    for (const capsule of tick.capsules) {
      capsuleByCode.set(capsule.deliverableCode, capsule);
    }

    for (const [code, existing] of this.deliverables) {
      const capsule = capsuleByCode.get(code);
      const alert = bottleneckByCode.get(code);
      if (capsule) {
        existing.stage = capsule.stage;
        existing.progress01 = capsule.progress01;
      }
      existing.isBottlenecked = Boolean(alert) || Boolean(capsule?.isBottlenecked);
      existing.queueWaitMs = alert?.queueWaitMs;
    }

    for (const capsule of tick.capsules) {
      if (this.deliverables.has(capsule.deliverableCode)) {
        continue;
      }
      const alert = bottleneckByCode.get(capsule.deliverableCode);
      this.deliverables.set(capsule.deliverableCode, {
        code: capsule.deliverableCode,
        title: capsule.deliverableCode,
        stage: capsule.stage,
        progress01: capsule.progress01,
        isBottlenecked: capsule.isBottlenecked || Boolean(alert),
        queueWaitMs: alert?.queueWaitMs,
        worldPos: this.computeCapsuleWorldPosition(
          capsule.progress01,
          this.deliverables.size,
        ),
      });
    }

    this.bottleneckAlerts = tick.bottlenecks.map((alert) => ({ ...alert }));
    this.rebuildDeliverableInstances();
  }

  private updateMetroTrams(trams: ReadonlyArray<MetroTramState>): void {
    this.metroTrams = trams.map((tram) => ({ ...tram }));
    const count = Math.min(trams.length, 16);
    for (let i = 0; i < count; i++) {
      const tram = trams[i];
      const pos = sampleLoopPoint(tram.progress01, METRO_LOOP_RADIUS, 0.45, this.scratchPos);
      const nextPos = sampleLoopPoint(
        tram.progress01 + 0.02,
        METRO_LOOP_RADIUS,
        0.45,
        this.scratchPosB,
      );
      const dir = nextPos.sub(pos).normalize();
      this.scratchQuat.setFromUnitVectors(this.scratchForward, dir);
      this.scratchScale.set(1, 1, 1);
      this.scratchMatrix.compose(pos, this.scratchQuat, this.scratchScale);
      this.metroTramsMesh.setMatrixAt(i, this.scratchMatrix);
    }
    this.metroTramsMesh.count = count;
    this.metroTramsMesh.visible = count > 0 && LENS_VISUAL_CONFIG[this.activeLens].metroVisible;
    this.metroTramsMesh.instanceMatrix.needsUpdate = true;
    refreshInstancedBounds(this.metroTramsMesh);
  }

  /**
   * Synchronizes live citizens using limb-free `buildCitizenAvatarGroup` meshes
   * while bounding visible detailed groups so total draw calls remain `< 150`.
   */
  syncCitizens(citizens: ReadonlyArray<ConnectedCitizen>): void {
    const nextIds = new Set(citizens.map((c) => c.occupantId));

    for (const [id, entry] of this.citizens) {
      if (!nextIds.has(id)) {
        this.disposeCitizenGroup(entry);
        this.citizens.delete(id);
      }
    }

    for (const citizen of citizens) {
      const stratum: VerticalStratum = citizen.stratum ?? 'L0';
      const avatarKey = buildAvatarSignature(citizen);
      const existing = this.citizens.get(citizen.occupantId);

      if (existing) {
        if (existing.avatarKey !== avatarKey) {
          this.disposeCitizenGroup(existing);
          existing.avatarKey = avatarKey;
        } else if (existing.group && existing.stratum !== stratum) {
          existing.group.parent?.remove(existing.group);
          this.getStratumGroup(stratum).add(existing.group);
        }
        existing.citizen = citizen;
        existing.stratum = stratum;
        if (existing.group) {
          existing.group.position.set(citizen.x, citizen.y, citizen.z);
          existing.group.rotation.y = citizen.rotY;
          setCitizenCollarAlert(existing.group, citizen.collarIndicator ?? 'NONE');
        }
      } else {
        this.citizens.set(citizen.occupantId, {
          citizen,
          avatarKey,
          group: null,
          stratum,
        });
      }
    }

    this.updateCitizenLod();
  }

  /** Updates a citizen's 3D hover-collar beacon indicator (`NONE`, `AMBER_QUESTION_403`, or `VISA_TEAL_GEM`). */
  setCitizenCollarIndicator(occupantId: string, indicator: CollarIndicator): boolean {
    const entry = this.citizens.get(occupantId);
    if (!entry) {
      return false;
    }
    entry.citizen = {
      ...entry.citizen,
      collarIndicator: indicator,
    };
    if (entry.group) {
      setCitizenCollarAlert(entry.group, indicator);
    }
    return true;
  }

  private ensureCitizenGroup(entry: SyncedCitizenEntry): THREE.Group {
    if (entry.group) {
      return entry.group;
    }
    const group = buildCitizenAvatarGroup(resolveDefaultAvatar(entry.citizen));
    group.name = `citizen:${entry.citizen.occupantId}`;
    group.userData = {
      ...group.userData,
      occupantId: entry.citizen.occupantId,
      displayName: entry.citizen.displayName,
      kind: entry.citizen.kind,
    };
    group.position.set(entry.citizen.x, entry.citizen.y, entry.citizen.z);
    group.rotation.y = entry.citizen.rotY;
    setCitizenCollarAlert(group, entry.citizen.collarIndicator ?? 'NONE');
    this.getStratumGroup(entry.stratum).add(group);
    entry.group = group;
    return group;
  }

  private disposeCitizenGroup(entry: SyncedCitizenEntry): void {
    if (!entry.group) {
      return;
    }
    entry.group.parent?.remove(entry.group);
    disposeObjectTree(entry.group);
    entry.group = null;
  }

  private updateCitizenLod(): void {
    const entries = Array.from(this.citizens.values());
    if (entries.length <= MAX_DETAILED_CITIZEN_GROUPS) {
      for (const entry of entries) {
        const group = this.ensureCitizenGroup(entry);
        group.visible = true;
      }
      this.citizenLodMesh.count = 0;
      this.citizenLodMesh.visible = false;
      refreshInstancedBounds(this.citizenLodMesh);
      return;
    }

    const sorted = [...entries].sort((a, b) => {
      const da =
        (a.citizen.x - this.focusPoint.x) ** 2 +
        (a.citizen.z - this.focusPoint.z) ** 2;
      const db =
        (b.citizen.x - this.focusPoint.x) ** 2 +
        (b.citizen.z - this.focusPoint.z) ** 2;
      return da - db;
    });

    let lodIndex = 0;
    for (let i = 0; i < sorted.length; i++) {
      const entry = sorted[i];
      if (i < MAX_DETAILED_CITIZEN_GROUPS) {
        const group = this.ensureCitizenGroup(entry);
        group.visible = true;
      } else {
        // Release off-focus detailed head meshes so large shard joins stay within frame budget.
        this.disposeCitizenGroup(entry);
        if (lodIndex < MAX_CITIZEN_LOD_CAPACITY) {
          const stratumY = STRATUM_ELEVATIONS[entry.stratum];
          this.scratchPos.set(entry.citizen.x, stratumY + entry.citizen.y + 0.9, entry.citizen.z);
          this.scratchQuat.identity();
          this.scratchScale.set(1, 1, 1);
          this.scratchMatrix.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
          this.citizenLodMesh.setMatrixAt(lodIndex, this.scratchMatrix);
          const collarColor = entry.citizen.avatar?.collarColorHex ?? '#38bdf8';
          this.scratchColor.set(collarColor);
          this.citizenLodMesh.setColorAt(lodIndex, this.scratchColor);
          lodIndex++;
        }
      }
    }

    this.citizenLodMesh.count = lodIndex;
    this.citizenLodMesh.visible = lodIndex > 0;
    this.citizenLodMesh.instanceMatrix.needsUpdate = true;
    if (this.citizenLodMesh.instanceColor) {
      this.citizenLodMesh.instanceColor.needsUpdate = true;
    }
    refreshInstancedBounds(this.citizenLodMesh);
  }

  /** Jumps camera focus immediately to a target ID (`DLV-*`, amenity, zone, or citizen), target object, or coords. */
  focusTarget(
    target:
      | string
      | { x: number; y?: number; z: number; stratum?: VerticalStratum }
      | { id: string; coords?: { x: number; y?: number; z: number }; stratum?: VerticalStratum },
  ): boolean {
    if (typeof target !== 'string') {
      if ('coords' in target && target.coords) {
        const stratumY = target.stratum ? STRATUM_ELEVATIONS[target.stratum] : 0;
        this.focusPoint.set(
          target.coords.x,
          target.coords.y ?? stratumY,
          target.coords.z,
        );
        this.syncActiveCameraTransform();
        this.updateCitizenLod();
        return true;
      }
      if ('x' in target && 'z' in target) {
        const stratumY = target.stratum ? STRATUM_ELEVATIONS[target.stratum] : 0;
        this.focusPoint.set(target.x, (target.y ?? 0) + stratumY, target.z);
        this.syncActiveCameraTransform();
        this.updateCitizenLod();
        return true;
      }
      if ('id' in target) {
        return this.focusTarget(target.id);
      }
      return false;
    }

    const deliverable = this.deliverables.get(target);
    if (deliverable) {
      this.focusPoint.set(
        deliverable.worldPos.x,
        STRATUM_ELEVATIONS['L+1'] + deliverable.worldPos.y,
        deliverable.worldPos.z,
      );
      this.syncActiveCameraTransform();
      this.updateCitizenLod();
      return true;
    }

    const citizen = this.citizens.get(target);
    if (citizen) {
      this.focusPoint.set(
        citizen.citizen.x,
        STRATUM_ELEVATIONS[citizen.stratum] + citizen.citizen.y,
        citizen.citizen.z,
      );
      this.syncActiveCameraTransform();
      this.updateCitizenLod();
      return true;
    }

    const amenity = DEFAULT_AMENITIES.find((a) => a.id === target || a.kind === target);
    if (amenity) {
      this.focusPoint.set(amenity.x, 0, amenity.z);
      this.syncActiveCameraTransform();
      this.updateCitizenLod();
      return true;
    }

    const showroom = this.boulevardShowrooms.find(
      (s) => s.slug === target || s.parcelCode === target,
    );
    if (showroom) {
      this.focusPoint.set(showroom.worldPos.x, 0, showroom.worldPos.z);
      this.syncActiveCameraTransform();
      this.updateCitizenLod();
      return true;
    }

    const chunk = this.chunks.find(
      (c) => `zone:${c.chunkX}:${c.chunkZ}` === target || c.zone === target,
    );
    if (chunk) {
      this.focusPoint.set(chunk.chunkX * CHUNK_STRIDE, 0, chunk.chunkZ * CHUNK_STRIDE);
      this.syncActiveCameraTransform();
      this.updateCitizenLod();
      return true;
    }

    return false;
  }

  /** Builds fast-travel entries for `TransitPassPalette` across amenities, zones, citizens, and deliverables. */
  getTransitTargets(): CivicTransitTarget[] {
    const targets: CivicTransitTarget[] = [];

    for (const deliverable of this.deliverables.values()) {
      const waitSuffix =
        deliverable.queueWaitMs !== undefined
          ? ` (${Math.round(deliverable.queueWaitMs / 60_000)}m wait)`
          : '';
      targets.push({
        id: deliverable.code,
        kind: 'DELIVERABLE',
        label: `${deliverable.code} • ${deliverable.title}${waitSuffix}`,
        subtitle: deliverable.stage,
        stratum: 'L+1',
        coords: {
          x: deliverable.worldPos.x,
          y: STRATUM_ELEVATIONS['L+1'] + deliverable.worldPos.y,
          z: deliverable.worldPos.z,
        },
        isBottlenecked: deliverable.isBottlenecked,
        queueWaitMs: deliverable.queueWaitMs,
      });
    }

    for (const amenity of DEFAULT_AMENITIES) {
      targets.push({
        id: amenity.id,
        kind: 'AMENITY',
        label: amenity.label,
        subtitle: amenity.kind,
        stratum: 'L0',
        coords: { x: amenity.x, y: 0, z: amenity.z },
      });
    }

    for (const showroom of this.boulevardShowrooms) {
      targets.push({
        id: showroom.slug,
        kind: 'AMENITY',
        label: `${showroom.title} (${showroom.parcelCode})`,
        subtitle: showroom.domain,
        stratum: 'L0',
        coords: { x: showroom.worldPos.x, y: 0, z: showroom.worldPos.z },
      });
    }

    const seenZones = new Set<ZoneKind>();
    for (const chunk of this.chunks) {
      if (seenZones.has(chunk.zone)) continue;
      seenZones.add(chunk.zone);
      targets.push({
        id: chunk.zone,
        kind: 'ZONE',
        label: formatZoneLabel(chunk.zone),
        subtitle: `Chunk (${chunk.chunkX}, ${chunk.chunkZ})`,
        stratum: 'L0',
        coords: { x: chunk.chunkX * CHUNK_STRIDE, y: 0, z: chunk.chunkZ * CHUNK_STRIDE },
      });
    }

    for (const entry of this.citizens.values()) {
      targets.push({
        id: entry.citizen.occupantId,
        kind: 'CITIZEN',
        label: entry.citizen.displayName,
        subtitle: entry.citizen.kind,
        stratum: entry.stratum,
        coords: {
          x: entry.citizen.x,
          y: STRATUM_ELEVATIONS[entry.stratum] + entry.citizen.y,
          z: entry.citizen.z,
        },
      });
    }

    return targets;
  }

  /**
   * Advances frame animations using `FrameQualityGovernor` so tab-resume spikes
   * clamp safely (`<= 100ms`) and draw calls stay tracked against `< 150`.
   */
  stepFrame(input: {
    rawDtMs: number;
    isCameraMoving?: boolean;
    isTabHidden?: boolean;
  }): FrameSampleOutput {
    const sample = this.governor.sampleFrame({
      rawDtMs: input.rawDtMs,
      isCameraMoving: input.isCameraMoving ?? false,
      isTabHidden: input.isTabHidden ?? false,
      drawCalls: this.estimateDrawCalls(),
    });

    const phaseDelta = sample.clampedDtMs / DEFAULT_METRO_LOOP_PERIOD_MS;
    if (phaseDelta > 0 && this.metroTrams.length > 0) {
      const nextTrams = this.metroTrams.map((tram) => ({
        ...tram,
        progress01: (tram.progress01 + phaseDelta) % 1,
      }));
      if (this.metroTramsMesh.visible) {
        this.updateMetroTrams(nextTrams);
      } else {
        this.metroTrams = nextTrams;
      }
    }

    return sample;
  }

  /** Estimates visible WebGL draw calls across active strata meshes and instanced meshes. */
  estimateDrawCalls(): number {
    let drawCalls = 0;
    const visit = (obj: THREE.Object3D): void => {
      if (!obj.visible) {
        return;
      }
      if (obj instanceof THREE.InstancedMesh) {
        if (obj.count > 0) {
          drawCalls += 1;
        }
        return;
      }
      if (obj instanceof THREE.Mesh) {
        drawCalls += 1;
      }
      for (const child of obj.children) {
        visit(child);
      }
    };
    visit(this.scene);
    return drawCalls;
  }

  getSceneStateSummary(): CivicSceneSummary {
    const estimatedDrawCalls = this.estimateDrawCalls();
    return {
      activeLens: this.activeLens,
      cameraMode: this.cameraMode,
      activeCameraType:
        this.activeCamera instanceof THREE.OrthographicCamera
          ? 'OrthographicCamera'
          : 'PerspectiveCamera',
      weather: this.weather,
      strataNames: [...VERTICAL_STRATA],
      citizenCount: this.citizens.size,
      deliverableCount: this.deliverables.size,
      boulevardShowroomCount: this.boulevardShowrooms.length,
      highlightedBottleneckCodes: [...this.highlightedBottleneckCodes],
      decorativeOpacity: this.decorativeBuildingMaterial.opacity,
      estimatedDrawCalls,
      withinDrawCallBudget: estimatedDrawCalls < MAX_DRAW_CALL_BUDGET,
      focusPoint: {
        x: this.focusPoint.x,
        y: this.focusPoint.y,
        z: this.focusPoint.z,
      },
      lastFrameSample: this.governor.getLastSample(),
    };
  }

  /** Releases all Three.js geometries, materials, and synced citizen meshes. */
  dispose(): void {
    for (const entry of this.citizens.values()) {
      this.disposeCitizenGroup(entry);
    }
    this.citizens.clear();
    this.boulevardShowrooms.length = 0;

    for (const geo of this.ownedGeometries) {
      geo.dispose();
    }
    for (const mat of this.ownedMaterials) {
      mat.dispose();
    }
    this.scene.clear();
  }
}

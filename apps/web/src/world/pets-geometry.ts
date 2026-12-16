/*
 * Procedural 3D bot head shapes adapted from grokbot-office (src/pets.js).
 *
 * MIT License
 *
 * Copyright (c) 2026 Charonyuu
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import type { BotPetShape, CitizenAvatarSpec, CollarIndicator } from '@botworld/shared';

/** Canonical max X/Y span for normalized floating-head geometries. */
export const NORMALIZED_HEAD_SPAN = 1.75;

const HEAD_BASE_Y = 0.28;
const COLLAR_Y = 0.12;
const COLLAR_RADIUS = 0.68;
const COLLAR_TUBE_RADIUS = 0.075;
const COLLAR_ALERT_BEACON_Y = 2.65;
const DEFAULT_HUMAN_GRID_SIZE = 16;

const COLLAR_ALERT_STYLE: Record<
  Exclude<CollarIndicator, 'NONE'>,
  { colorHex: string; emissiveIntensity: number; scaleY: number }
> = {
  AMBER_QUESTION_403: { colorHex: '#f59e0b', emissiveIntensity: 0.85, scaleY: 1.25 },
  VISA_TEAL_GEM: { colorHex: '#14b8a6', emissiveIntensity: 0.75, scaleY: 1.35 },
};

/**
 * Attaches or updates the lightweight `'CollarAlertBeacon'` octahedron above a citizen avatar
 * (`AMBER_QUESTION_403` amber `#f59e0b`, `VISA_TEAL_GEM` teal `#14b8a6`, or hidden on `NONE`),
 * preserving `0` `SkinnedMesh` bones.
 */
export function setCitizenCollarAlert(
  avatarGroup: THREE.Group,
  indicator: CollarIndicator,
): void {
  let beacon = avatarGroup.getObjectByName('CollarAlertBeacon') as THREE.Mesh | undefined;
  if (!beacon) {
    const geometry = new THREE.OctahedronGeometry(0.24, 0);
    const material = new THREE.MeshStandardMaterial({
      color: '#f59e0b',
      emissive: '#f59e0b',
      emissiveIntensity: 0.8,
      roughness: 0.2,
      metalness: 0.4,
    });
    beacon = new THREE.Mesh(geometry, material);
    beacon.name = 'CollarAlertBeacon';
    beacon.position.set(0, COLLAR_ALERT_BEACON_Y, 0);
    avatarGroup.add(beacon);
  }

  beacon.userData = {
    ...beacon.userData,
    indicator,
  };

  if (indicator === 'NONE') {
    beacon.visible = false;
    return;
  }

  const style = COLLAR_ALERT_STYLE[indicator];
  beacon.visible = true;
  beacon.scale.set(1, style.scaleY, 1);
  const mat = beacon.material as THREE.MeshStandardMaterial;
  mat.color.set(style.colorHex);
  mat.emissive.set(style.colorHex);
  mat.emissiveIntensity = style.emissiveIntensity;
}

type OutlineShape =
  | 'squircle'
  | 'tablet'
  | 'square'
  | 'hex'
  | 'gem'
  | 'crystal'
  | 'wedge'
  | 'shield'
  | 'arch'
  | 'leaf'
  | 'sparkle'
  | 'star'
  | 'clover'
  | 'flower'
  | 'heart'
  | 'house';

type SolidShape = Exclude<BotPetShape, OutlineShape>;

const v2 = (x: number, y: number): THREE.Vector2 => new THREE.Vector2(x, y);

function rounded(pts: THREE.Vector2[], radius: number): THREE.Shape {
  const shape = new THREE.Shape();
  const count = pts.length;
  for (let i = 0; i < count; i++) {
    const p = pts[i];
    const prev = pts[(i - 1 + count) % count];
    const next = pts[(i + 1) % count];
    const p1 = p.clone().add(prev.clone().sub(p).normalize().multiplyScalar(radius));
    const p2 = p.clone().add(next.clone().sub(p).normalize().multiplyScalar(radius));
    if (i === 0) shape.moveTo(p1.x, p1.y);
    else shape.lineTo(p1.x, p1.y);
    shape.quadraticCurveTo(p.x, p.y, p2.x, p2.y);
  }
  shape.closePath();
  return shape;
}

const poly = (pts: ReadonlyArray<readonly [number, number]>, radius: number): THREE.Shape =>
  rounded(
    pts.map(([x, y]) => v2(x, y)),
    radius,
  );

const polar = (fn: (angle: number) => number, segments = 96): THREE.Shape =>
  new THREE.Shape(
    Array.from({ length: segments }, (_, i) => {
      const angle = (i / segments) * Math.PI * 2;
      const radius = fn(angle);
      return v2(Math.cos(angle) * radius, Math.sin(angle) * radius);
    }),
  );

const starPts = (points: number, outerRadius: number, innerRadius: number): Array<[number, number]> =>
  Array.from({ length: points * 2 }, (_, i) => {
    const angle = Math.PI / 2 + (i * Math.PI) / points;
    const dist = i % 2 ? innerRadius : outerRadius;
    return [Math.cos(angle) * dist, Math.sin(angle) * dist];
  });

const OUTLINES: Record<OutlineShape, () => THREE.Shape> = {
  squircle: () =>
    polar((a) => 1 / (Math.abs(Math.cos(a)) ** 4 + Math.abs(Math.sin(a)) ** 4) ** 0.25),
  tablet: () =>
    poly(
      [
        [-0.7, -1],
        [0.7, -1],
        [0.7, 1],
        [-0.7, 1],
      ],
      0.5,
    ),
  square: () =>
    poly(
      [
        [-0.9, -0.9],
        [0.9, -0.9],
        [0.9, 0.9],
        [-0.9, 0.9],
      ],
      0.32,
    ),
  hex: () =>
    poly(
      Array.from({ length: 6 }, (_, i) => [
        Math.cos((i * Math.PI) / 3),
        Math.sin((i * Math.PI) / 3),
      ]),
      0.3,
    ),
  gem: () =>
    poly(
      [
        [0, -1.05],
        [1, 0.15],
        [0.6, 0.85],
        [-0.6, 0.85],
        [-1, 0.15],
      ],
      0.22,
    ),
  crystal: () =>
    poly(
      [
        [0, 1.15],
        [0.68, 0.35],
        [0.48, -1],
        [-0.48, -1],
        [-0.68, 0.35],
      ],
      0.2,
    ),
  wedge: () =>
    poly(
      [
        [0, 1],
        [1, -0.75],
        [-1, -0.75],
      ],
      0.36,
    ),
  shield: () =>
    poly(
      [
        [-0.9, 0.9],
        [0.9, 0.9],
        [0.9, 0.05],
        [0, -1.1],
        [-0.9, 0.05],
      ],
      0.3,
    ),
  arch: () => {
    const shape = new THREE.Shape();
    shape.moveTo(-0.85, -0.95);
    shape.lineTo(0.85, -0.95);
    shape.lineTo(0.85, 0.05);
    shape.absarc(0, 0.05, 0.85, 0, Math.PI, false);
    shape.lineTo(-0.85, -0.95);
    return shape;
  },
  leaf: () =>
    new THREE.Shape(
      Array.from({ length: 80 }, (_, i) => {
        const t = (i / 80) * Math.PI * 2;
        return v2(Math.sin(t) * 0.72 * (1 - 0.15 * Math.cos(t)), Math.cos(t) * 1.05);
      }),
    ),
  sparkle: () => poly(starPts(4, 1.05, 0.36), 0.12),
  star: () => poly(starPts(5, 1.05, 0.52), 0.16),
  clover: () => polar((a) => 0.55 + 0.45 * Math.abs(Math.cos(2 * a)) ** 0.7),
  flower: () => polar((a) => 0.72 + 0.28 * Math.cos(5 * a + Math.PI / 2)),
  heart: () =>
    new THREE.Shape(
      Array.from({ length: 96 }, (_, i) => {
        const t = (i / 96) * Math.PI * 2;
        return v2(
          (16 * Math.sin(t) ** 3) / 16,
          (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) / 16,
        );
      }),
    ),
  house: () =>
    poly(
      [
        [0, 1.05],
        [0.95, 0.2],
        [0.95, -0.9],
        [-0.95, -0.9],
        [-0.95, 0.2],
      ],
      0.3,
    ),
};

const lathe = (fn: (t: number) => number, segments = 32): THREE.LatheGeometry =>
  new THREE.LatheGeometry(
    Array.from({ length: segments + 1 }, (_, i) => {
      const t = i / segments;
      return v2(Math.max(0.0001, fn(t)), t);
    }),
    56,
  );

const SOLIDS: Record<SolidShape, () => THREE.BufferGeometry> = {
  blob: () => new THREE.SphereGeometry(1, 48, 32).scale(1, 0.92, 0.88),
  pebble: () => new THREE.SphereGeometry(1, 48, 32).scale(1.08, 0.72, 0.85),
  bean: () => new THREE.CapsuleGeometry(0.55, 0.75, 12, 36).rotateZ(-0.55),
  egg: () =>
    lathe((t) => 0.78 * Math.sqrt(Math.max(0, 1 - (2 * t - 1) ** 2)) * (1 - 0.18 * t)).scale(
      1,
      1.75,
      1,
    ),
  capsule: () => new THREE.CapsuleGeometry(0.6, 0.65, 12, 36),
  cylinder: () =>
    lathe((t) => 0.8 * Math.max(0, 1 - Math.abs(2 * t - 1) ** 6) ** (1 / 6), 48).scale(1, 1.55, 1),
  dome: () =>
    lathe((t) => 0.95 * Math.sqrt(Math.max(0, 1 - t ** 2)) * (t < 0.06 ? 0.9 + t * 1.6 : 1)).scale(
      1,
      1.3,
      1,
    ),
  teardrop: () =>
    lathe((t) => 0.8 * Math.sin(Math.PI * Math.min(1, t * 1.15) ** 0.8) * (1 - t) ** 0.35).scale(
      1,
      1.85,
      1,
    ),
  cloud: () => {
    const spheres = [
      [0, 0.55, 0, 0.62],
      [-0.55, 0.35, 0, 0.45],
      [0.55, 0.38, 0, 0.48],
      [0.25, 0.95, 0, 0.42],
      [-0.25, 0.9, 0.05, 0.38],
    ].map(([x, y, z, r]) => new THREE.SphereGeometry(r, 32, 24).translate(x, y, z));
    const merged = mergeGeometries(spheres);
    if (!merged) {
      throw new Error('Failed to merge cloud sub-spheres');
    }
    return merged;
  },
  pumpkin: () => {
    const geo = new THREE.SphereGeometry(1, 64, 40);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const ribs = 1 - 0.035 * (1 - Math.cos(Math.atan2(z, x) * 8));
      pos.setXYZ(i, x * ribs * 1.05, y * 0.8, z * ribs * 0.95);
    }
    geo.computeVertexNormals();
    return geo;
  },
};

function normaliseGeometry(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  if (!box) {
    throw new Error('Geometry has no bounding box');
  }
  const size = Math.max(box.max.x - box.min.x, box.max.y - box.min.y);
  if (size <= 0) {
    throw new Error('Geometry has zero bounding span');
  }
  geometry.translate(-(box.min.x + box.max.x) / 2, -box.min.y, -(box.min.z + box.max.z) / 2);
  const scaleFactor = NORMALIZED_HEAD_SPAN / size;
  geometry.scale(scaleFactor, scaleFactor, scaleFactor);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * Builds one of the 26 procedural puffy floating-head geometries normalized to
 * a `1.75` max X/Y span standing on `y = 0`.
 */
export function buildBotPetHeadGeometry(shape: BotPetShape): THREE.BufferGeometry {
  if (Object.hasOwn(OUTLINES, shape)) {
    const outlineFactory = OUTLINES[shape as OutlineShape];
    const extruded = new THREE.ExtrudeGeometry(outlineFactory(), {
      depth: 0.5,
      bevelEnabled: true,
      bevelThickness: 0.38,
      bevelSize: 0.3,
      bevelSegments: 10,
      curveSegments: 24,
    });
    return normaliseGeometry(toCreasedNormals(extruded, 1.3));
  }
  if (Object.hasOwn(SOLIDS, shape)) {
    const solidFactory = SOLIDS[shape as SolidShape];
    return normaliseGeometry(solidFactory());
  }
  throw new Error(`Unknown bot pet shape: ${String(shape)}`);
}

/**
 * Builds a volumetric depth-relief human head mesh from a normalized `width * height`
 * depth grid, preserving exact vertex grid count and normalizing to `1.75` units.
 */
export function buildHumanDepthHeadGeometry(
  depthGrid: Float32Array,
  width: number,
  height: number,
): THREE.BufferGeometry {
  if (!Number.isInteger(width) || width < 2 || !Number.isInteger(height) || height < 2) {
    throw new RangeError(`Expected integer grid dimensions >= 2x2, got ${width}x${height}`);
  }
  if (depthGrid.length !== width * height) {
    throw new RangeError(
      `Expected depthGrid length ${width * height}, got ${depthGrid.length}`,
    );
  }

  const geometry = new THREE.PlaneGeometry(0.92, 1.15, width - 1, height - 1);
  const pos = geometry.attributes.position;

  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const idx = row * width + col;
      const rawDepth = depthGrid[idx];
      const depth = Number.isFinite(rawDepth) ? rawDepth : 0;

      // Normalized face coordinates in [-1, 1] used to add gentle cranial volume.
      const nx = (col / (width - 1)) * 2 - 1;
      const ny = 1 - (row / (height - 1)) * 2;
      const craniumBulge = Math.max(0, 1 - nx * nx - ny * ny) * 0.24;

      pos.setZ(idx, depth * 0.55 + craniumBulge);
    }
  }

  geometry.computeVertexNormals();
  return normaliseGeometry(geometry);
}

function buildDefaultHumanDepthGrid(width: number, height: number): Float32Array {
  const grid = new Float32Array(width * height);
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const nx = (col / (width - 1)) * 2 - 1;
      const ny = 1 - (row / (height - 1)) * 2;
      const radial = Math.max(0, 1 - nx * nx * 1.15 - ny * ny * 0.85);
      // Subtle nose bridge and brow ridge relief on top of oval head contour.
      const noseRidge = Math.exp(-((nx * 4.5) ** 2 + ((ny + 0.05) * 2.4) ** 2)) * 0.28;
      grid[row * width + col] = radial * 0.55 + noseRidge;
    }
  }
  return grid;
}

function buildBotEyes(headBounds: THREE.Box3): THREE.Group {
  const eyesGroup = new THREE.Group();
  eyesGroup.name = 'BotEyes';

  const eyeMaterial = new THREE.MeshStandardMaterial({
    color: '#0f172a',
    roughness: 0.2,
    metalness: 0.1,
  });
  const eyeGeo = new THREE.SphereGeometry(0.085, 16, 12);

  const width = headBounds.max.x - headBounds.min.x;
  const height = headBounds.max.y - headBounds.min.y;
  const eyeX = Math.min(0.22, width * 0.16);
  const eyeY = headBounds.min.y + height * 0.55;
  const eyeZ = headBounds.max.z + 0.015;

  for (const xOffset of [-eyeX, eyeX]) {
    const eye = new THREE.Mesh(eyeGeo, eyeMaterial);
    eye.position.set(xOffset, eyeY, eyeZ);
    eye.scale.set(1, 1.25, 0.7);
    eyesGroup.add(eye);
  }
  return eyesGroup;
}

function buildPumpkinStem(headHeight: number): THREE.Mesh {
  const stem = new THREE.Mesh(
    new THREE.CylinderGeometry(0.07, 0.11, 0.32, 12),
    new THREE.MeshStandardMaterial({ color: '#3b2a1c', roughness: 0.6 }),
  );
  stem.name = 'PumpkinStem';
  stem.position.set(-0.08, headHeight + 0.08, 0);
  stem.rotation.z = 0.35;
  return stem;
}

function buildAccessoryGroup(
  accessory: string | undefined,
  headBounds: THREE.Box3,
  accentColorHex: string,
): THREE.Group | null {
  if (!accessory || accessory === 'none') {
    return null;
  }

  const width = headBounds.max.x - headBounds.min.x;
  const height = headBounds.max.y - headBounds.min.y;
  const halfW = width * 0.5;
  const topY = headBounds.max.y;
  const midY = headBounds.min.y + height * 0.54;
  const frontZ = headBounds.max.z;

  const group = new THREE.Group();
  group.name = 'AvatarAccessory';
  group.userData = { accessory };

  const darkMat = new THREE.MeshStandardMaterial({
    color: '#1e293b',
    roughness: 0.35,
    metalness: 0.45,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: accentColorHex,
    emissive: accentColorHex,
    emissiveIntensity: 0.4,
    roughness: 0.25,
    metalness: 0.3,
  });

  switch (accessory) {
    case 'antenna': {
      const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.045, 0.38, 12), darkMat);
      stalk.position.set(0, topY + 0.17, 0);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.09, 16, 12), accentMat);
      bulb.position.set(0, topY + 0.38, 0);
      group.add(stalk, bulb);
      return group;
    }
    case 'headphones': {
      const bandRadius = Math.max(halfW + 0.06, height * 0.52);
      const band = new THREE.Mesh(
        new THREE.TorusGeometry(bandRadius, 0.055, 12, 32, Math.PI),
        darkMat,
      );
      band.position.set(0, midY, 0);

      const cupGeo = new THREE.CylinderGeometry(0.2, 0.2, 0.14, 18);
      cupGeo.rotateZ(Math.PI / 2);
      for (const side of [-1, 1]) {
        const cup = new THREE.Mesh(cupGeo, accentMat);
        cup.position.set(side * (bandRadius + 0.02), midY, 0);
        group.add(cup);
      }
      group.add(band);
      return group;
    }
    case 'visor': {
      const visorRadius = Math.max(halfW * 0.92, 0.58);
      const visorGeo = new THREE.CylinderGeometry(
        visorRadius,
        visorRadius,
        0.24,
        24,
        1,
        true,
        -Math.PI * 0.35,
        Math.PI * 0.7,
      );
      const visorMat = new THREE.MeshStandardMaterial({
        color: accentColorHex,
        emissive: accentColorHex,
        emissiveIntensity: 0.35,
        roughness: 0.15,
        metalness: 0.6,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
      });
      const visor = new THREE.Mesh(visorGeo, visorMat);
      visor.position.set(0, headBounds.min.y + height * 0.58, Math.max(0, frontZ - visorRadius * 0.75));
      group.add(visor);
      return group;
    }
    case 'snapback_cap': {
      const capRadius = Math.max(halfW * 0.92, 0.62);
      const crown = new THREE.Mesh(
        new THREE.SphereGeometry(capRadius, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.52),
        accentMat,
      );
      crown.position.set(0, topY - capRadius * 0.38, -0.02);

      const brim = new THREE.Mesh(
        new THREE.BoxGeometry(capRadius * 1.45, 0.06, capRadius * 0.95),
        darkMat,
      );
      brim.position.set(0, topY - capRadius * 0.35, frontZ + 0.18);
      brim.rotation.x = 0.1;

      group.add(crown, brim);
      return group;
    }
    default:
      return null;
  }
}

function buildHoverCollarRing(collarColorHex: string, visaGemColorHex?: string): THREE.Mesh {
  const ringGeo = new THREE.TorusGeometry(COLLAR_RADIUS, COLLAR_TUBE_RADIUS, 16, 48);
  ringGeo.rotateX(Math.PI / 2);

  const ringMat = new THREE.MeshStandardMaterial({
    color: collarColorHex,
    emissive: collarColorHex,
    emissiveIntensity: 0.35,
    roughness: 0.28,
    metalness: 0.35,
  });

  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.name = 'HoverCollarRing';
  ring.position.set(0, COLLAR_Y, 0);
  ring.userData = { collarColorHex, visaGemColorHex };

  if (visaGemColorHex) {
    const gem = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.14, 0),
      new THREE.MeshStandardMaterial({
        color: visaGemColorHex,
        emissive: visaGemColorHex,
        emissiveIntensity: 0.65,
        roughness: 0.15,
        metalness: 0.4,
      }),
    );
    gem.name = 'VisaBadgeGem';
    gem.position.set(0, 0.04, COLLAR_RADIUS + 0.06);
    ring.add(gem);
  }

  return ring;
}

function buildOrbitalCapsuleTether(collarColorHex: string): THREE.Group {
  const tether = new THREE.Group();
  tether.name = 'OrbitalCapsuleTether';
  // Positioned outside the normalized 1.75 head span so DLV-* capsules carry without occlusion.
  tether.position.set(1.25, 1.05, 0.12);

  const tractorGeo = new THREE.TorusGeometry(0.24, 0.028, 12, 32);
  tractorGeo.rotateX(Math.PI / 2.6);
  const tractorRing = new THREE.Mesh(
    tractorGeo,
    new THREE.MeshStandardMaterial({
      color: collarColorHex,
      emissive: collarColorHex,
      emissiveIntensity: 0.5,
      roughness: 0.2,
      metalness: 0.5,
    }),
  );
  tractorRing.name = 'OrbitalTractorRing';

  const anchor = new THREE.Group();
  anchor.name = 'OrbitalCapsuleAnchor';
  tether.add(tractorRing, anchor);

  return tether;
}

export interface BuildCitizenAvatarOptions {
  depthGrid?: Float32Array;
  gridWidth?: number;
  gridHeight?: number;
}

/**
 * Assembles a limb-free (`0` `SkinnedMesh` bones) floating-head citizen group
 * over a standardized `HoverCollarRing` with an unoccluded `OrbitalCapsuleTether`.
 */
export function buildCitizenAvatarGroup(
  spec: CitizenAvatarSpec,
  options: BuildCitizenAvatarOptions = {},
): THREE.Group {
  const root = new THREE.Group();
  root.name = `CitizenAvatar:${spec.kind}`;
  root.userData = {
    kind: spec.kind,
    primaryColorHex: spec.primaryColorHex,
    collarColorHex: spec.collarColorHex,
  };

  const headGroup = new THREE.Group();
  headGroup.name = 'CitizenHead';
  headGroup.position.set(0, HEAD_BASE_Y, 0);

  let headGeometry: THREE.BufferGeometry;
  let headMaterial: THREE.MeshStandardMaterial;

  if (spec.kind === 'BOT_PET') {
    headGeometry = buildBotPetHeadGeometry(spec.shape);
    headMaterial = new THREE.MeshStandardMaterial({
      color: spec.primaryColorHex,
      roughness: 0.42,
      metalness: 0.1,
    });
  } else {
    const gridW = options.gridWidth ?? DEFAULT_HUMAN_GRID_SIZE;
    const gridH = options.gridHeight ?? DEFAULT_HUMAN_GRID_SIZE;
    const grid = options.depthGrid ?? buildDefaultHumanDepthGrid(gridW, gridH);
    headGeometry = buildHumanDepthHeadGeometry(grid, gridW, gridH);
    headMaterial = new THREE.MeshStandardMaterial({
      color: spec.primaryColorHex,
      roughness: 0.58,
      metalness: 0.05,
    });
    headGroup.userData = {
      depthMeshUrl: spec.depthMeshUrl,
      albedoTextureUrl: spec.albedoTextureUrl,
      glbUrl: spec.glbUrl,
    };
  }

  const headMesh = new THREE.Mesh(headGeometry, headMaterial);
  headMesh.name = 'CitizenHeadMesh';
  headGroup.add(headMesh);

  headGeometry.computeBoundingBox();
  const headBounds = headGeometry.boundingBox!.clone();

  if (spec.kind === 'BOT_PET') {
    headGroup.add(buildBotEyes(headBounds));
    if (spec.shape === 'pumpkin') {
      headGroup.add(buildPumpkinStem(headBounds.max.y));
    }
  } else {
    // Back cranium volume keeps volumetric depth-relief heads solid from rear camera angles.
    const headHeight = headBounds.max.y - headBounds.min.y;
    const craniumGeo = new THREE.SphereGeometry(0.45, 24, 18);
    craniumGeo.scale(0.95, headHeight / 0.9, 0.9);
    const craniumMesh = new THREE.Mesh(craniumGeo, headMaterial);
    craniumMesh.name = 'HumanCraniumShell';
    craniumMesh.position.set(0, headBounds.min.y + headHeight * 0.5, -0.18);
    headGroup.add(craniumMesh);
  }

  const accessoryGroup = buildAccessoryGroup(spec.accessory, headBounds, spec.collarColorHex);
  if (accessoryGroup) {
    headGroup.add(accessoryGroup);
  }

  const visaGemColorHex = spec.kind === 'BOT_PET' ? spec.visaGemColorHex : undefined;
  const collarRing = buildHoverCollarRing(spec.collarColorHex, visaGemColorHex);
  const capsuleTether = buildOrbitalCapsuleTether(spec.collarColorHex);

  root.add(headGroup, collarRing, capsuleTether);
  setCitizenCollarAlert(root, 'NONE');
  return root;
}

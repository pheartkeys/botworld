import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { AVATAR_ACCESSORIES, BOT_PET_SHAPES } from '@botworld/shared';
import { FrameQualityGovernor } from '../src/world/governor.js';
import {
  buildBotPetHeadGeometry,
  buildCitizenAvatarGroup,
  buildHumanDepthHeadGeometry,
} from '../src/world/pets-geometry.js';

describe('Limb-Free 3D Floating-Head Citizens & FrameQualityGovernor', () => {
  it('builds all 26 procedural bot shapes and human depth-relief heads with 0 SkinnedMesh bones and a HoverCollarRing', () => {
    for (const shape of BOT_PET_SHAPES) {
      const geo = buildBotPetHeadGeometry(shape);
      expect(geo.attributes.position.count).toBeGreaterThan(20);
      const posArr = geo.attributes.position.array;
      let allFinite = true;
      for (let i = 0; i < posArr.length; i++) {
        if (!Number.isFinite(posArr[i])) {
          allFinite = false;
          break;
        }
      }
      expect(allFinite).toBe(true);
      geo.computeBoundingBox();
      const box = geo.boundingBox!;
      const span = Math.max(box.max.x - box.min.x, box.max.y - box.min.y);
      expect(span).toBeCloseTo(1.75, 2);
      expect(box.min.y).toBeCloseTo(0, 2);
    }

    const botGroup = buildCitizenAvatarGroup({
      kind: 'BOT_PET',
      shape: 'square',
      primaryColorHex: '#689fd8',
      collarColorHex: '#f59e0b',
      accessory: 'antenna',
      visaGemColorHex: '#38bdf8',
    });

    let skinnedCount = 0;
    botGroup.traverse((obj) => {
      if (obj instanceof THREE.SkinnedMesh) skinnedCount++;
    });
    expect(skinnedCount).toBe(0);

    const collar = botGroup.getObjectByName('HoverCollarRing');
    expect(collar).toBeDefined();
    expect(collar).toBeInstanceOf(THREE.Mesh);
    const collarMesh = collar as THREE.Mesh;
    expect(collarMesh.geometry).toBeInstanceOf(THREE.TorusGeometry);
    expect((collarMesh.material as THREE.MeshStandardMaterial).color.equals(new THREE.Color('#f59e0b'))).toBe(true);

    const visaGem = botGroup.getObjectByName('VisaBadgeGem') as THREE.Mesh | undefined;
    expect(visaGem).toBeDefined();
    expect((visaGem!.material as THREE.MeshStandardMaterial).color.equals(new THREE.Color('#38bdf8'))).toBe(true);

    const tether = botGroup.getObjectByName('OrbitalCapsuleTether');
    expect(tether).toBeDefined();
    expect(tether!.position.x).toBeGreaterThan(1);
    expect(botGroup.getObjectByName('AvatarAccessory')).toBeDefined();

    const humanGeo = buildHumanDepthHeadGeometry(new Float32Array(16).fill(0.4), 4, 4);
    expect(humanGeo.attributes.position.count).toBe(16);
    humanGeo.computeBoundingBox();
    const humanBox = humanGeo.boundingBox!;
    const humanSpan = Math.max(humanBox.max.x - humanBox.min.x, humanBox.max.y - humanBox.min.y);
    expect(humanSpan).toBeCloseTo(1.75, 2);
    expect(humanBox.min.y).toBeCloseTo(0, 2);
  });

  it('builds limb-free BOT_PET and HUMAN_DEPTH_HEAD avatars across all accessory variants', () => {
    for (const accessory of AVATAR_ACCESSORIES) {
      const bot = buildCitizenAvatarGroup({
        kind: 'BOT_PET',
        shape: 'pumpkin',
        primaryColorHex: '#ea580c',
        collarColorHex: '#22c55e',
        accessory,
      });

      const human = buildCitizenAvatarGroup({
        kind: 'HUMAN_DEPTH_HEAD',
        depthMeshUrl: 's3://avatars/founder.mesh.json',
        albedoTextureUrl: 's3://avatars/founder.png',
        primaryColorHex: '#d99b78',
        collarColorHex: '#38bdf8',
        accessory,
      });

      for (const avatar of [bot, human]) {
        let skinned = 0;
        let meshCount = 0;
        avatar.traverse((obj) => {
          if (obj instanceof THREE.SkinnedMesh) skinned++;
          if (obj instanceof THREE.Mesh) meshCount++;
        });
        expect(skinned).toBe(0);
        expect(meshCount).toBeGreaterThan(1);
        expect(avatar.getObjectByName('HoverCollarRing')).toBeDefined();
        expect(avatar.getObjectByName('OrbitalCapsuleTether')).toBeDefined();
        if (accessory === 'none') {
          expect(avatar.getObjectByName('AvatarAccessory')).toBeUndefined();
        } else {
          expect(avatar.getObjectByName('AvatarAccessory')).toBeDefined();
        }
      }
    }

    expect(() => buildHumanDepthHeadGeometry(new Float32Array(10), 4, 4)).toThrow();
    expect(() => buildHumanDepthHeadGeometry(new Float32Array(1), 1, 1)).toThrow();
  });

  it('clamps_dt_on_visibility_resume_and_steps_fps_60_30_10', () => {
    const gov = new FrameQualityGovernor();

    const active = gov.sampleFrame({
      rawDtMs: 16.67,
      isCameraMoving: true,
      isTabHidden: false,
      drawCalls: 112,
    });
    expect(active.clampedDtMs).toBeCloseTo(16.67, 2);
    expect(active.targetFps).toBe(60);
    expect(active.qualityTier).toBe('high');
    expect(active.withinDrawCallBudget).toBe(true);

    const resumed = gov.sampleFrame({
      rawDtMs: 30_000,
      isCameraMoving: false,
      isTabHidden: false,
      drawCalls: 112,
    });
    expect(resumed.clampedDtMs).toBe(100);
    expect(resumed.targetFps).toBe(30);
    expect(resumed.qualityTier).toBe('medium');
    expect(resumed.withinDrawCallBudget).toBe(true);

    const budgetBoundary = gov.sampleFrame({
      rawDtMs: 16,
      isCameraMoving: true,
      isTabHidden: false,
      drawCalls: 150,
    });
    expect(budgetBoundary.withinDrawCallBudget).toBe(false);
    expect(budgetBoundary.targetFps).toBe(30);
    expect(budgetBoundary.qualityTier).toBe('medium');

    const hidden = gov.sampleFrame({
      rawDtMs: 16,
      isCameraMoving: false,
      isTabHidden: true,
      drawCalls: 160,
    });
    expect(hidden.targetFps).toBe(10);
    expect(hidden.qualityTier).toBe('low');
    expect(hidden.withinDrawCallBudget).toBe(false);

    const invalidDt = gov.sampleFrame({
      rawDtMs: -5,
      isCameraMoving: true,
      isTabHidden: false,
      drawCalls: 80,
    });
    expect(invalidDt.clampedDtMs).toBe(0);
  });
});

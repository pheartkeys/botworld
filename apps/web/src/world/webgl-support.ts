import * as THREE from 'three';

/**
 * Checks whether the current environment supports creating a real WebGL context
 * without triggering headless jsdom `HTMLCanvasElement.prototype.getContext` errors.
 */
export function canInitializeWebGL(canvas: HTMLCanvasElement): boolean {
  if (typeof window === 'undefined' || typeof WebGLRenderingContext === 'undefined') {
    return false;
  }
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) {
    return false;
  }
  try {
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

/**
 * Disposes all `BufferGeometry` and `Material` instances inside a Three.js object subtree.
 */
export function disposeObjectSubtree(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      geometries.add(obj.geometry);
      if (Array.isArray(obj.material)) {
        for (const mat of obj.material) {
          materials.add(mat);
        }
      } else {
        materials.add(obj.material);
      }
    }
  });
  for (const geo of geometries) {
    geo.dispose();
  }
  for (const mat of materials) {
    mat.dispose();
  }
}

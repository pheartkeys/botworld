import * as THREE from 'three';

let cachedWebGLSupport: boolean | null = null;

/**
 * Clears the cached WebGL support probe result (useful in test environments).
 */
export function resetWebGLProbeCache(): void {
  cachedWebGLSupport = null;
}

/**
 * Probes WebGL availability on a detached canvas so the live render `<canvas>`
 * never has its context pre-created with default attributes before Three.js mounts.
 */
export function canInitializeWebGL(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return false;
  }
  if (typeof WebGLRenderingContext === 'undefined') {
    return false;
  }
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) {
    return false;
  }
  if (cachedWebGLSupport !== null) {
    return cachedWebGLSupport;
  }

  try {
    const probeCanvas = document.createElement('canvas');
    const gl =
      (probeCanvas.getContext('webgl2') as WebGL2RenderingContext | null) ||
      (probeCanvas.getContext('webgl') as WebGLRenderingContext | null);
    if (!gl) {
      cachedWebGLSupport = false;
      return false;
    }
    const loseExt = gl.getExtension('WEBGL_lose_context');
    loseExt?.loseContext();
    cachedWebGLSupport = true;
    return true;
  } catch {
    cachedWebGLSupport = false;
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

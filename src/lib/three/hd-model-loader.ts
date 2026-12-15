/**
 * Loader for Forma-generated HD static models.
 *
 * Models live in /static/hd-models/*.glb and are loaded lazily. They are
 * plain data assets — Forma (GPL-3.0) runs only in the offline build tool.
 *
 * The loader is intentionally isolated: the 3D scene keeps its procedural
 * geometry as the guaranteed fallback, and swaps in detailed GLB meshes only
 * when available. This keeps first paint fast and avoids a hard dependency.
 */

import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

const cache = new Map<string, Promise<THREE.Group | null>>();
const loader = new GLTFLoader();

/** Map a device slug to its generated model file name. */
export function modelFileForSlug(slug: string): string | null {
  if (slug.startsWith("hd-card-")) return `hd-models/${slug}.glb`;
  const map: Record<string, string> = {
    "hd-breaker": "hd-models/hd-breaker.glb",
    "hd-power": "hd-models/hd-power.glb",
    "hd-rail": "hd-models/hd-rail.glb",
    "hd-crossbeam": "hd-models/hd-crossbeam.glb",
    "hd-bay-frame": "hd-models/hd-bay-frame.glb",
  };
  return map[slug] ?? null;
}

/** Load (and cache) a model. Returns null on failure so callers can fall back. */
export function loadHdModel(slug: string): Promise<THREE.Group | null> {
  const file = modelFileForSlug(slug);
  if (!file) return Promise.resolve(null);
  const key = `/${file}`;
  let pending = cache.get(key);
  if (!pending) {
    pending = new Promise((resolve) => {
      loader.load(
        key,
        (gltf) => {
          gltf.scene.traverse((obj) => {
            const mesh = obj as THREE.Mesh;
            if (mesh.isMesh) {
              mesh.castShadow = true;
              mesh.receiveShadow = true;
            }
          });
          resolve(gltf.scene);
        },
        undefined,
        () => resolve(null), // graceful fallback to procedural geometry
      );
    });
    cache.set(key, pending);
  }
  return pending;
}

/** Clone a cached model so each device instance is independent. */
export function cloneHdModel(source: THREE.Group): THREE.Group {
  return source.clone(true);
}

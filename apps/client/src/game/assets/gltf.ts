/**
 * Authored-asset loading foundation (Phase 1 of the photoreal migration).
 *
 * Wires GLTFLoader + KTX2Loader + MeshoptDecoder to the *active* renderer so
 * the same loader serves the WebGPU and WebGL 2 backends, then swaps authored
 * prop templates in over the procedural meshes at runtime.
 *
 * Gating: `?assets=glb` enables authored assets; without it (or when a prop
 * has no manifest entry) the procedural builder output is used unchanged,
 * so the default path is byte-identical to the pre-migration game.
 *
 * Fitting: Poly Haven / Blender sources arrive at arbitrary scale and pivot.
 * The loader measures the source bounding box and fits it to the manifest
 * `fit` dimensions (metres), centres X/Z and drops the base to `pivotY`
 * (default 0 = floor). Gameplay colliders never change — only the visual.
 */
import { Box3, Group, Mesh, Vector3, type Texture } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { AUTHORED_PROPS, type AuthoredPropEntry } from "@hideout/shared";
import { getActiveRenderer } from "../renderer.js";

const ASSET_ROOT = "assets/props/";

/** `?assets=glb` opts into authored assets; default is the procedural path. */
export function authoredAssetsEnabled(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("assets") === "glb";
}

let loaderPromise: Promise<GLTFLoader> | null = null;

function getLoader(): Promise<GLTFLoader> {
  if (!loaderPromise) {
    loaderPromise = (async () => {
      const loader = new GLTFLoader();
      const renderer = getActiveRenderer();
      if (renderer) {
        // detectSupport accepts WebGPURenderer directly (verified against
        // @types/three 0.188: detectSupport(renderer: WebGLRenderer | WebGPURenderer)).
        loader.setKTX2Loader(new KTX2Loader().setTranscoderPath("basis/").detectSupport(renderer));
      }
      loader.setMeshoptDecoder(MeshoptDecoder);
      return loader;
    })();
  }
  return loaderPromise;
}

/** Scale/centre a loaded scene to the manifest fit box. Returns the scene. */
function fitToManifest(scene: Group, entry: AuthoredPropEntry): Group {
  const box = new Box3().setFromObject(scene);
  const size = box.getSize(new Vector3());
  if (size.x > 1e-6 && size.y > 1e-6 && size.z > 1e-6) {
    scene.scale.multiply(new Vector3(entry.fit.width / size.x, entry.fit.height / size.y, entry.fit.depth / size.z));
  }
  scene.updateMatrixWorld(true);
  const fitted = new Box3().setFromObject(scene);
  const center = fitted.getCenter(new Vector3());
  scene.position.x -= center.x;
  scene.position.z -= center.z;
  scene.position.y -= fitted.min.y - (entry.pivotY ?? 0);
  scene.updateMatrixWorld(true);
  return scene;
}

function prepareShadows(scene: Group): void {
  scene.traverse((obj) => {
    if ((obj as Mesh).isMesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
}

const templateCache = new Map<string, Promise<Group>>();

function loadTemplate(propId: string, entry: AuthoredPropEntry): Promise<Group> {
  let cached = templateCache.get(propId);
  if (!cached) {
    cached = getLoader()
      .then((loader) => loader.loadAsync(ASSET_ROOT + entry.file))
      .then((gltf) => {
        const scene = gltf.scene as Group;
        fitToManifest(scene, entry);
        prepareShadows(scene);
        scene.name = `authored:${propId}`;
        return scene;
      })
      .catch((err: unknown) => {
        // A failed load must not poison the cache: drop it so a retry can succeed.
        templateCache.delete(propId);
        throw err;
      });
    templateCache.set(propId, cached);
  }
  return cached;
}

/**
 * Fire-and-forget swap: replaces the procedural children of a prop instance
 * with the authored template once loaded. The instance keeps its transform,
 * userData (idle sway config, entity links) and name; colliders live outside
 * the visual group and are untouched.
 */
export function swapInAuthoredProp(instance: Group, propId: string): void {
  if (!authoredAssetsEnabled()) return;
  const entry = AUTHORED_PROPS[propId];
  if (!entry) return;
  void loadTemplate(propId, entry)
    .then((template) => {
      const authored = template.clone(true);
      while (instance.children.length > 0) instance.remove(instance.children[0]!);
      instance.add(authored);
    })
    .catch((err: unknown) => {
      console.warn(`[assets] authored prop "${propId}" failed to load; keeping procedural mesh`, err);
    });
}

/** Dispose cached authored templates (geometry + materials + textures). */
export function disposeAuthoredAssets(): void {
  for (const [, promise] of templateCache) {
    void promise.then((scene) => {
      scene.traverse((obj) => {
        const mesh = obj as Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry.dispose();
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) {
          for (const value of Object.values(mat)) {
            if (value && (value as Texture).isTexture) (value as Texture).dispose();
          }
          mat.dispose();
        }
      });
    });
  }
  templateCache.clear();
  loaderPromise = null;
}
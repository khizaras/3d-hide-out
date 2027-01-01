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
 * The loader measures the source bounding box and fits it to a `TemplateFit`
 * (metres), centres X/Z and drops the base to `pivotY` (default 0 = floor).
 * The prop path feeds the manifest entry's own `fit`/`pivotY`; obstacle
 * templates (Phase 2 Step 5) feed per-obstacle dims through the same routine.
 * Gameplay colliders never change — only the visual.
 *
 * Disposal: every Texture handed out by a loaded template is recorded in
 * `trackedTextures` during fit/prepare; `disposeAuthoredAssets()` frees GPU
 * memory from that registry instead of scanning material slots, so textures
 * held in userData/uniforms or stashed for later are not leaked.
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

/** Renderer type behind `getActiveRenderer()` without importing three/webgpu here. */
type ActiveRenderer = NonNullable<ReturnType<typeof getActiveRenderer>>;

let loaderPromise: Promise<GLTFLoader> | null = null;
let loaderRenderer: ActiveRenderer | null = null;

function createLoader(renderer: ActiveRenderer | null): GLTFLoader {
  const loader = new GLTFLoader();
  if (renderer) {
    // detectSupport accepts WebGPURenderer directly (verified against
    // @types/three 0.188: detectSupport(renderer: WebGLRenderer | WebGPURenderer)).
    loader.setKTX2Loader(new KTX2Loader().setTranscoderPath("basis/").detectSupport(renderer));
  }
  loader.setMeshoptDecoder(MeshoptDecoder);
  return loader;
}

/**
 * Resolve the shared GLTFLoader.
 *
 * Phase 2 Step 4 ordering fix: the loader is cached only once an active
 * renderer exists. Caching before renderer init used to freeze a loader with
 * NO KTX2 configuration, and later KTX2 textures would throw "KTX2Loader:
 * Missing initialization with .detectSupport(renderer)". Pre-init calls get a
 * fresh uncached loader, and the cache rebuilds when the renderer is replaced
 * (e.g. gallery teardown -> new game renderer).
 */
export function getLoader(): Promise<GLTFLoader> {
  const renderer = getActiveRenderer();
  if (loaderPromise && loaderRenderer === renderer) return loaderPromise;
  const promise = Promise.resolve(createLoader(renderer));
  if (renderer) {
    loaderPromise = promise;
    loaderRenderer = renderer;
  }
  return promise;
}

/** Test-only: whether a renderer-bound loader is currently cached. */
export function hasCachedLoader(): boolean {
  return loaderPromise !== null;
}

/**
 * Target fit box for an authored template: gameplay dimensions in metres plus
 * the pivot policy. `AuthoredPropEntry` satisfies this structurally; obstacle
 * templates derive it from per-obstacle layout dims (Phase 2 Step 5).
 */
export interface TemplateFit {
  width: number;
  height: number;
  depth: number;
  /** World Y of the pivot after fitting; default 0 puts the base on the floor. */
  pivotY?: number;
}

/** Scale/centre a loaded scene to a fit box. Returns the scene. */
function fitToManifest(scene: Group, fit: TemplateFit): Group {
  const box = new Box3().setFromObject(scene);
  const size = box.getSize(new Vector3());
  if (size.x > 1e-6 && size.y > 1e-6 && size.z > 1e-6) {
    scene.scale.multiply(new Vector3(fit.width / size.x, fit.height / size.y, fit.depth / size.z));
  }
  scene.updateMatrixWorld(true);
  const fitted = new Box3().setFromObject(scene);
  const center = fitted.getCenter(new Vector3());
  scene.position.x -= center.x;
  scene.position.z -= center.z;
  scene.position.y -= fitted.min.y - (fit.pivotY ?? 0);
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

/**
 * Explicit registry of every Texture handed out by the authored-asset
 * loaders. Replaces the old `Object.values(material)` scan in
 * `disposeAuthoredAssets()` (Phase 2 Step 4): a slot scan misses textures
 * held in `material.userData`/`mesh.userData`, in node/uniform structures, or
 * stashed on the template for later use.
 */
const trackedTextures = new Set<Texture>();

function isTexture(value: unknown): value is Texture {
  return typeof value === "object" && value !== null && (value as Texture).isTexture === true;
}

/**
 * Depth-limited walk of plain objects/arrays adding every Texture found to
 * `out`. Stops at a Texture (its own image/source graph is never walked) and
 * uses `seen` for cycle safety and shared-instance skipping.
 */
function collectTextures(value: unknown, seen: Set<object>, depth: number, out: Set<Texture>): void {
  if (value == null || typeof value !== "object" || depth <= 0) return;
  if (seen.has(value)) return;
  seen.add(value);
  if (isTexture(value)) {
    out.add(value);
    return;
  }
  const entries = Array.isArray(value)
    ? value
    : Object.values(value as Record<string, unknown>);
  for (const child of entries) collectTextures(child, seen, depth - 1, out);
}

/**
 * Collect every texture a loaded template hands out (called at fit/prepare
 * time): material slots, material/mesh/node userData (glTF extras) and any
 * uniform-style plain-object structures nested in them.
 */
function collectTemplateTextures(scene: Group, out: Set<Texture>): void {
  const seen = new Set<object>();
  scene.traverse((obj) => {
    const mesh = obj as Mesh;
    if (mesh.isMesh) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of mats) {
        if (mat) collectTextures(mat, seen, 2, out);
        collectTextures((mat as { userData?: unknown } | undefined)?.userData, seen, 3, out);
      }
      collectTextures(mesh.userData, seen, 3, out);
    }
    collectTextures(obj.userData, seen, 2, out);
  });
}

const templateCache = new Map<string, Promise<Group>>();

/**
 * Load + fit + prepare one authored template, cached by `key`.
 *
 * Phase 2 Step 4 generalization: `key` is the cache key (a prop id today; an
 * obstacle key/label in Step 5), `url` is fully resolved by the caller, and
 * `fit` carries the target dims + pivot. The prop path passes the manifest
 * entry's own fit, so prop behaviour is unchanged.
 */
function loadTemplate(key: string, url: string, fit: TemplateFit): Promise<Group> {
  let cached = templateCache.get(key);
  if (!cached) {
    cached = getLoader()
      .then((loader) => loader.loadAsync(url))
      .then((gltf) => {
        const scene = gltf.scene as Group;
        fitToManifest(scene, fit);
        prepareShadows(scene);
        collectTemplateTextures(scene, trackedTextures);
        scene.name = `authored:${key}`;
        return scene;
      })
      .catch((err: unknown) => {
        // A failed load must not poison the cache: drop it so a retry can succeed.
        templateCache.delete(key);
        throw err;
      });
    templateCache.set(key, cached);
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
  void loadTemplate(propId, ASSET_ROOT + entry.file, { ...entry.fit, pivotY: entry.pivotY })
    .then((template) => {
      const authored = template.clone(true);
      while (instance.children.length > 0) instance.remove(instance.children[0]!);
      instance.add(authored);
    })
    .catch((err: unknown) => {
      console.warn(`[assets] authored prop "${propId}" failed to load; keeping procedural mesh`, err);
    });
}

/** Dispose cached authored templates (geometry + materials) and every tracked texture. */
export function disposeAuthoredAssets(): void {
  for (const [, promise] of templateCache) {
    void promise.then((scene) => {
      scene.traverse((obj) => {
        const mesh = obj as Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry.dispose();
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) mat.dispose();
      });
      // A load still in flight when dispose ran tracked nothing yet; collect
      // from the resolved scene so its textures are still freed.
      const late = new Set<Texture>();
      collectTemplateTextures(scene, late);
      for (const tex of late) tex.dispose();
    });
  }
  // Textures are freed from the explicit registry — this also catches
  // userData/uniform-held textures the per-material slot scan would miss.
  for (const tex of trackedTextures) tex.dispose();
  trackedTextures.clear();
  templateCache.clear();
  loaderPromise = null;
  loaderRenderer = null;
}
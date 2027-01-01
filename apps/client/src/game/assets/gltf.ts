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
import { Box3, BoxGeometry, Group, Mesh, Vector3, type Material, type Texture } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import {
  AUTHORED_OBSTACLES, AUTHORED_OBSTACLE_LABELS, AUTHORED_PROPS,
  type Aabb, type AuthoredLengthBucket, type AuthoredObstacleEntry, type AuthoredPropEntry,
} from "@hideout/shared";
import { getActiveRenderer } from "../renderer.js";
import { makeContactShadow, stdMaterial } from "../materials.js";

const ASSET_ROOT = "assets/props/";
const OBSTACLE_ASSET_ROOT = "assets/obstacles/";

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
 * Test-only: authored-asset registry sizes for the Step 5 long-session
 * dispose gate — every counter must return to 0 on teardown and must not
 * accumulate across map re-entries (CLAUDE.md rule 8).
 */
export function authoredAssetStats(): {
  propTemplates: number;
  obstacleTemplates: number;
  trackedTextures: number;
  tintMaterials: number;
} {
  return {
    propTemplates: templateCache.size,
    obstacleTemplates: obstacleTemplateCache.size,
    trackedTextures: trackedTextures.size,
    tintMaterials: trackedTintMaterials.size,
  };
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

/* ------------------------------------------------------------------ */
/* Phase 2 Step 5 — obstacle authored-visual swap seam                 */
/* ------------------------------------------------------------------ */

/**
 * Resolved authored template for one obstacle: cache key, runtime URL and
 * the fit box derived from the PER-OBSTACLE layout AABB.
 */
export interface ResolvedObstacleTemplate {
  key: string;
  url: string;
  fit: TemplateFit;
}

/**
 * D7 lookup order (plan §8): (1) bespoke label override, (2) a length
 * bucket matched on the obstacle's long horizontal extent
 * `max(hx*2, hz*2)` — longest matching bucket wins —, (3) the kind-only
 * entry, (4) nothing: the caller keeps the procedural mesh (silent
 * fallback). No map.ts edits; every obstacle carries a unique label.
 *
 * Fit policy: obstacles with a `base` fit a deck spanning `base..height`
 * with the pivot at `base` (wh-corridor-bridge: base 2.0 — legs are added
 * by `swapInAuthoredObstacle` to fill 0..base); floor obstacles fit the
 * full height with the pivot on the floor. An entry's explicit `pivotY`
 * (or a bucket's) overrides the derived pivot. AABBs stay the collider
 * authority; the fit is visual only.
 */
export function resolveObstacleTemplate(ob: Aabb): ResolvedObstacleTemplate | null {
  const entry: AuthoredObstacleEntry | undefined =
    (ob.label !== undefined ? AUTHORED_OBSTACLE_LABELS[ob.label] : undefined) ??
    AUTHORED_OBSTACLES[ob.kind];
  if (!entry) return null;

  let file = entry.file;
  let pivotY = entry.pivotY;
  const buckets = entry.lengthBuckets;
  if (buckets !== undefined && buckets.length > 0) {
    const extent = Math.max(ob.hx * 2, ob.hz * 2);
    let best: AuthoredLengthBucket | undefined;
    for (const bucket of buckets) {
      if (bucket.minLength !== undefined && extent < bucket.minLength) continue;
      if (bucket.maxLength !== undefined && extent > bucket.maxLength) continue;
      if (best === undefined || (bucket.minLength ?? 0) > (best.minLength ?? 0)) best = bucket;
    }
    if (best !== undefined) {
      file = best.file;
      if (best.pivotY !== undefined) pivotY = best.pivotY;
    }
  }

  const base = ob.base ?? 0;
  return {
    key: file,
    url: OBSTACLE_ASSET_ROOT + file,
    fit: {
      width: ob.hx * 2,
      height: Math.max(0.05, ob.height - base),
      depth: ob.hz * 2,
      pivotY: pivotY ?? (base > 0 ? base : 0),
    },
  };
}

/* ------------------------------------------------------------------ */
/* Phase 2 Step 6 — obstacle path router (shared with the Step 6       */
/* instancing pre-pass so one obstacle is handled by exactly one path) */
/* ------------------------------------------------------------------ */

/**
 * Obstacle kinds whose procedural silhouette is a single repeated shape the
 * Step 6 pre-pass can instance (unit-box parts with per-instance scale).
 * crate/barrel are count-eligible but currently carry manifest seed entries,
 * so `resolveObstaclePath` routes them to the per-obstacle (swap) path —
 * the plan's claim formula: bucket-eligible AND no manifest entry AND no
 * label override. Removing a kind here is the per-class fallback flag: the
 * class reverts to the per-obstacle path with no other code change.
 */
export const INSTANCED_OBSTACLE_KINDS: ReadonlySet<Aabb["kind"]> = new Set(["shelf", "pallet"]);

/** Which build path owns one obstacle. Exactly one, by construction. */
export type ObstaclePath = "instanced" | "perObstacle";

/**
 * Single source of truth for the Step 5/Step 6 interaction (plan Step 6):
 *
 * - `base` obstacles (overhangs) and `ramp` obstacles keep their bespoke
 *   procedural/swap visuals — never instanced;
 * - kinds outside `INSTANCED_OBSTACLE_KINDS` have no instanced silhouette;
 * - a Step 5 authored entry (label override OR kind entry, via
 *   `resolveObstacleTemplate`) means the authored swap owns the obstacle;
 * - everything else is bucket-eligible for the Step 6 instanced pre-pass.
 *
 * The decision is flag-independent (`?assets=glb` only changes whether the
 * per-obstacle path swaps), so the claimed set — and therefore culling,
 * shadow and dispose behaviour — is identical on both paths.
 */
export function resolveObstaclePath(ob: Aabb): ObstaclePath {
  if (ob.base !== undefined || ob.ramp === true) return "perObstacle";
  if (!INSTANCED_OBSTACLE_KINDS.has(ob.kind)) return "perObstacle";
  if (resolveObstacleTemplate(ob) !== null) return "perObstacle";
  return "instanced";
}

const obstacleTemplateCache = new Map<string, Promise<Group>>();

/**
 * Load + prepare one obstacle template, cached by resolved file. Unlike
 * `loadTemplate` the fit is NOT baked in: obstacle classes span many
 * per-instance sizes, so `swapInAuthoredObstacle` fits each clone to its
 * own layout AABB. Same failed-load eviction and tracked-texture
 * registry as the prop path (Phase 2 Step 4 pattern).
 */
function loadObstacleTemplate(key: string, url: string): Promise<Group> {
  let cached = obstacleTemplateCache.get(key);
  if (!cached) {
    cached = getLoader()
      .then((loader) => loader.loadAsync(url))
      .then((gltf) => {
        const scene = gltf.scene as Group;
        prepareShadows(scene);
        collectTemplateTextures(scene, trackedTextures);
        scene.name = `authored-obstacle:${key}`;
        return scene;
      })
      .catch((err: unknown) => {
        // A failed load must not poison the cache: drop it so a retry can succeed.
        obstacleTemplateCache.delete(key);
        throw err;
      });
    obstacleTemplateCache.set(key, cached);
  }
  return cached;
}

/** Per-instance cloned-material tints, freed by `disposeAuthoredAssets()`. */
const trackedTintMaterials = new Set<Material>();

/**
 * Rigid-silhouette tint: clone every material once per instance and tint it
 * with the instance's layout `color`, so same-kind obstacles keep their
 * distinct layout identity while the template's own materials stay shared
 * and untouched. `accent` has no rigid-silhouette slot (recorded
 * limitation): it keeps dressing the procedural legs/trim only.
 */
function tintObstacleClone(authored: Group, ob: Aabb): void {
  const clones = new Map<Material, Material>();
  const tint = (mat: Material): Material => {
    const existing = clones.get(mat);
    if (existing) return existing;
    const clone = mat.clone();
    clones.set(mat, clone);
    trackedTintMaterials.add(clone);
    (clone as { color?: { setHex(hex: number): void } }).color?.setHex(ob.color);
    return clone;
  };
  authored.traverse((obj) => {
    const mesh = obj as Mesh;
    if (!mesh.isMesh) return;
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(tint) : tint(mesh.material);
  });
}

/**
 * Support legs filling 0..base under an authored overhang deck so the
 * swap keeps the "crawl under me / stand on me" read (wh-corridor-bridge).
 * Mirrors the procedural `buildOverhang` leg geometry.
 */
function addOverhangLegs(group: Group, ob: Aabb): void {
  const w = ob.hx * 2;
  const base = ob.base ?? 2;
  const legMat = stdMaterial(ob.accent ?? 0x5a626c, 0.55, 0.4, { surface: "painted-metal", tile: 1 });
  const legInset = Math.min(0.6, w / 4);
  for (const x of [-w / 2 + legInset, w / 2 - legInset]) {
    const leg = new Mesh(new BoxGeometry(0.24, base, 0.24), legMat);
    leg.position.set(x, base / 2, 0);
    leg.castShadow = true;
    leg.receiveShadow = true;
    leg.userData.authored = true; // wallclip Phase B: part of the authored silhouette
    group.add(leg);
  }
}

/** Unconditional contact-disc re-add; mirrors scene.ts `addContactShadow`. */
function addObstacleContactShadow(group: Group, ob: Aabb): void {
  const disc = makeContactShadow(1, 1, 0.01);
  // Unit disc is 2x2 in local space; scale to the footprint (+15% bleed).
  disc.scale.set(ob.hx * 1.15, ob.hz * 1.15, 1);
  group.add(disc);
}

/**
 * Fire-and-forget obstacle swap (Phase 2 Step 5). Resolves the template via
 * D7, fits a clone to the instance's layout AABB, tints it with the layout
 * colour, replaces the procedural children, then re-adds the contact disc
 * and — for `base` obstacles — the support legs. The instance keeps its
 * transform and `userData.aabb` tag; colliders live outside this group and
 * are untouched. Obstacles with no manifest entry keep the procedural mesh
 * silently; `ramp` obstacles are never box-fit (the procedural wedge stands
 * until a wedge template exists — recorded limitation). Obstacles claimed by
 * the Step 6 instanced pre-pass are skipped here (`resolveObstaclePath`), so
 * the two paths can never double-handle one obstacle.
 */
export function swapInAuthoredObstacle(group: Group, ob: Aabb): void {
  if (!authoredAssetsEnabled()) return;
  if (resolveObstaclePath(ob) === "instanced") return; // Step 6 pre-pass owns it
  if (ob.ramp === true) return; // no wedge template exists; keep procedural
  const resolved = resolveObstacleTemplate(ob);
  if (!resolved) return;
  const label = ob.label ?? ob.kind;
  void loadObstacleTemplate(resolved.key, resolved.url)
    .then((template) => {
      const authored = template.clone(true);
      authored.name = `authored:${label}`;
      authored.userData.authored = true; // wallclip Phase B marker
      fitToManifest(authored, resolved.fit);
      tintObstacleClone(authored, ob);
      while (group.children.length > 0) group.remove(group.children[0]!);
      group.add(authored);
      if (ob.base !== undefined) addOverhangLegs(group, ob);
      addObstacleContactShadow(group, ob);
    })
    .catch((err: unknown) => {
      console.warn(`[assets] authored obstacle "${label}" failed to load; keeping procedural mesh`, err);
    });
}

/** Dispose one template cache: geometry + materials of resolved scenes. */
function disposeTemplateCache(cache: Map<string, Promise<Group>>): void {
  for (const [, promise] of cache) {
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
  cache.clear();
}

/**
 * Dispose cached authored templates (geometry + materials) and every tracked
 * texture. Idempotent across repeated callers (scene dispose AND GalleryScreen
 * teardown); must still run AFTER the map-dispose traverse in scene.ts.
 */
export function disposeAuthoredAssets(): void {
  disposeTemplateCache(templateCache);
  disposeTemplateCache(obstacleTemplateCache);
  // Textures are freed from the explicit registry — this also catches
  // userData/uniform-held textures the per-material slot scan would miss.
  for (const tex of trackedTextures) tex.dispose();
  trackedTextures.clear();
  // Per-instance tint clones share the templates' textures (freed above);
  // the Material objects themselves still need disposal.
  for (const mat of trackedTintMaterials) mat.dispose();
  trackedTintMaterials.clear();
  loaderPromise = null;
  loaderRenderer = null;
}
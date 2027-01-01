import {
  AdditiveBlending, BackSide, BoxGeometry, BufferGeometry, CanvasTexture, CircleGeometry, ClampToEdgeWrapping,
  Color, CylinderGeometry, DirectionalLight, DoubleSide, EquirectangularReflectionMapping,
  Float32BufferAttribute, FogExp2, Group, HemisphereLight, InstancedMesh, Matrix4,
  Mesh, MeshBasicMaterial, MeshStandardMaterial, NoColorSpace, PlaneGeometry, PointLight, Points,
  FrontSide, PointsMaterial, Quaternion, RepeatWrapping, Scene, SpotLight, SphereGeometry, Sprite, SpriteMaterial,
  Vector2, Vector3, Texture, type Material,
} from "three";
import { PMREMGenerator } from "three/webgpu";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import type { MapLayout, Aabb, SurfaceKey } from "@hideout/shared";
import {
  contactShadowMaterial, createCanvasTexture, disposeMaterials, makeContactShadow,
  makeFloorTexture, paintMaterial, physicalGlassMaterial, scaleBoxUVs, stdMaterial,
} from "./materials.js";
import {
  getActiveRenderer, getQualityPreset, getShadowConfig, onQualityChange,
  onShadowConfigChange,
} from "./renderer.js";
import { disposeAuthoredAssets, resolveObstaclePath, swapInAuthoredObstacle } from "./assets/gltf.js";

/* ------------------------------------------------------------------ */
/* Geometry cache owned by one buildMapScene call (disposed on teardown) */
/* ------------------------------------------------------------------ */

class GeometryCache {
  private box = new Map<string, BoxGeometry>();
  private cyl = new Map<string, CylinderGeometry>();
  private sphere = new Map<string, SphereGeometry>();
  private plane = new Map<string, PlaneGeometry>();

  boxGeo(w: number, h: number, d: number): BoxGeometry {
    const key = `${w}|${h}|${d}`;
    let geo = this.box.get(key);
    if (!geo) {
      geo = new BoxGeometry(w, h, d);
      scaleBoxUVs(geo, w, h, d);
      this.box.set(key, geo);
    }
    return geo;
  }

  cylGeo(rTop: number, rBottom: number, h: number, seg = 24, openEnded = false): CylinderGeometry {
    const key = `${rTop}|${rBottom}|${h}|${seg}|${openEnded}`;
    let geo = this.cyl.get(key);
    if (!geo) {
      geo = new CylinderGeometry(rTop, rBottom, h, seg, 1, openEnded);
      this.cyl.set(key, geo);
    }
    return geo;
  }

  /** Unit-ish planes for instanced contact-shadow discs (Phase 2 Step 6). */
  planeGeo(w: number, h: number): PlaneGeometry {
    const key = `${w}|${h}`;
    let geo = this.plane.get(key);
    if (!geo) {
      geo = new PlaneGeometry(w, h);
      this.plane.set(key, geo);
    }
    return geo;
  }

  sphereGeo(r: number, widthSeg = 24, heightSeg = 18): SphereGeometry {
    const key = `${r}|${widthSeg}|${heightSeg}`;
    let geo = this.sphere.get(key);
    if (!geo) {
      geo = new SphereGeometry(r, widthSeg, heightSeg);
      this.sphere.set(key, geo);
    }
    return geo;
  }

  /** Geometries shared via the cache; dispose() must skip these in traversal. */
  cachedGeometries(): Set<unknown> {
    return new Set([
      ...this.box.values(), ...this.cyl.values(), ...this.sphere.values(), ...this.plane.values(),
    ]);
  }

  dispose(): void {
    for (const geo of this.box.values()) geo.dispose();
    for (const geo of this.cyl.values()) geo.dispose();
    for (const geo of this.sphere.values()) geo.dispose();
    for (const geo of this.plane.values()) geo.dispose();
    this.box.clear();
    this.cyl.clear();
    this.sphere.clear();
    this.plane.clear();
  }
}

function addBox(cache: GeometryCache, parent: Group, w: number, h: number, d: number, mat: Material, x: number, y: number, z: number, cast = true): Mesh {
  const mesh = new Mesh(cache.boxGeo(w, h, d), mat);
  mesh.position.set(x, y, z);
  mesh.castShadow = cast;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function addCyl(cache: GeometryCache, parent: Group, rTop: number, rBottom: number, h: number, mat: Material, x: number, y: number, z: number): Mesh {
  const mesh = new Mesh(cache.cylGeo(rTop, rBottom, h), mat);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

/** Flat radial-gradient contact disc stretched to the footprint (survives low shadowMap=0). */
function addContactShadow(parent: Group, w: number, d: number): void {
  const mesh = makeContactShadow(1, 1, 0.01);
  // Unit disc is 2x2 in local space; scale to the footprint (+15% bleed).
  mesh.scale.set((w * 1.15) / 2, (d * 1.15) / 2, 1);
  parent.add(mesh);
}

/** One InstancedMesh for repeated static geometry. Callers collect transforms first. */
function makeInstanced(
  parent: Group, geometry: BufferGeometry,
  material: Material, transforms: Matrix4[], castShadow = true, receiveShadow = true,
): InstancedMesh {
  const mesh = new InstancedMesh(geometry, material, transforms.length);
  transforms.forEach((m, i) => mesh.setMatrixAt(i, m));
  mesh.instanceMatrix.needsUpdate = true;
  mesh.castShadow = castShadow;
  mesh.receiveShadow = receiveShadow;
  parent.add(mesh);
  return mesh;
}

/* ------------------------------------------------------------------ */
/* Phase 2 Step 6 — cross-obstacle instancing pre-pass                 */
/* ------------------------------------------------------------------ */

const INSTANCE_IDENTITY_QUAT = new Quaternion();

/** Position + non-uniform scale, no rotation (every instanced part is axis-aligned). */
function instanceMatrix(
  x: number, y: number, z: number, sx: number, sy: number, sz: number,
): Matrix4 {
  return new Matrix4().compose(
    new Vector3(x, y, z), INSTANCE_IDENTITY_QUAT, new Vector3(sx, sy, sz),
  );
}

interface InstanceBatch {
  name: string;
  geometry: BufferGeometry;
  material: Material;
  castShadow: boolean;
  transforms: Matrix4[];
}

/**
 * Append one instance to the (geometry x material x shadow-flag) batch keyed
 * by `key`. Unit-box geometry with a per-instance scale keeps the whole class
 * at one draw call per material; the plan accepts the UV-tiling trade-off
 * (scaleBoxUVs is baked per cached geometry, instance scale bypasses it).
 */
function pushInstance(
  batches: Map<string, InstanceBatch>, key: string,
  geometry: BufferGeometry, material: Material, castShadow: boolean, matrix: Matrix4,
): void {
  const k = `${key}|${material.uuid}|${castShadow ? 1 : 0}`;
  let batch = batches.get(k);
  if (!batch) {
    batch = { name: `instanced:${key}`, geometry, material, castShadow, transforms: [] };
    batches.set(k, batch);
  }
  batch.transforms.push(matrix);
}

/**
 * Per-part instanced specs for the claimed classes. Every part mirrors the
 * procedural `buildObstacle` branch it replaces, including per-part shadow
 * flags and the exact stdMaterial cache keys (same object => same batch).
 *
 * Unit-box trade-off (plan Step 6): parts are unit cubes scaled per instance
 * instead of dimension-keyed cached geometries, so surface-texture UVs no
 * longer re-tile per obstacle size. Capture QA judges the visual result.
 */
function instanceObstacleParts(ob: Aabb, cache: GeometryCache, batches: Map<string, InstanceBatch>): void {
  const w = ob.hx * 2;
  const d = ob.hz * 2;
  const h = ob.height;
  const tile = ob.textureScale ?? 1;
  const unit = cache.boxGeo(1, 1, 1);

  if (ob.kind === "shelf") {
    // Mirrors the "shelf" branch: three slabs + two sides (frame material,
    // keyed by the instance's textureScale) + two fixed-colour cargo boxes.
    const frame = stdMaterial(0x4a4238, 0.8, 0.2, { surface: "painted-metal", tile });
    const slab = (y: number): void =>
      pushInstance(batches, "shelf-slab", unit, frame, false, instanceMatrix(ob.x, y, ob.z, w, 0.08, d));
    slab(h);
    slab(h * 0.55);
    slab(0.08);
    const sideX = w / 2 - 0.06;
    for (const sx of [-sideX, sideX]) {
      pushInstance(batches, "shelf-side", unit, frame, false, instanceMatrix(ob.x + sx, h / 2, ob.z, 0.12, h, d));
    }
    const cargoA = stdMaterial(0xa87e4c, 0.9, 0, { surface: "wood" });
    pushInstance(batches, "shelf-cargo-a", unit, cargoA, false,
      instanceMatrix(ob.x - w / 4, h * 0.55 + 0.26, ob.z, 0.5, 0.45, 0.4));
    const cargoB = stdMaterial(0x9a6b3f, 0.9, 0, { surface: "wood" });
    pushInstance(batches, "shelf-cargo-b", unit, cargoB, false,
      instanceMatrix(ob.x + w / 5, h * 0.55 + 0.24, ob.z, 0.42, 0.4, 0.38));
    return;
  }

  if (ob.kind === "pallet") {
    // Mirrors the "pallet" branch: three bearers (accent material, no
    // shadow cast) + instanced deck boards (body material, casts shadows).
    const palletMat = stdMaterial(ob.color, 0.9, 0, { surface: "wood", tile });
    const bearerMat = stdMaterial(ob.accent ?? 0x6b512f, 0.9, 0, { surface: "wood", tile });
    const bearerH = 0.1;
    const boardH = 0.045;
    const alongX = w >= d;
    const len = alongX ? w : d;
    for (const t of [-len / 2 + 0.09, 0, len / 2 - 0.09]) {
      const m = alongX
        ? instanceMatrix(ob.x + t, bearerH / 2, ob.z, 0.14, bearerH, d)
        : instanceMatrix(ob.x, bearerH / 2, ob.z + t, w, bearerH, 0.14);
      pushInstance(batches, "pallet-bearer", unit, bearerMat, false, m);
    }
    const deckY = h - boardH / 2;
    const boardCount = Math.max(3, Math.floor(len / 0.16));
    const step = len / boardCount;
    for (let i = 0; i < boardCount; i++) {
      const t = -len / 2 + (i + 0.5) * step;
      const m = alongX
        ? instanceMatrix(ob.x + t, deckY, ob.z, step * 0.72, boardH, d)
        : instanceMatrix(ob.x, deckY, ob.z + t, w, boardH, step * 0.72);
      pushInstance(batches, "pallet-board", unit, palletMat, true, m);
    }
  }
}

/**
 * Step 6 pre-pass: bucket the claimed repeated obstacle classes into one
 * InstancedMesh per (geometry x material x shadow-flag) batch plus ONE
 * instanced contact-shadow disc batch for the claimed classes (unclaimed
 * obstacles keep their individual discs via `buildObstacle`). Returns the
 * claimed labels; the obstacle loop and `swapInAuthoredObstacle` both read
 * the same `resolveObstaclePath`, so no obstacle is handled twice.
 */
function buildInstancedObstacles(group: Group, ctx: BuildContext, layout: MapLayout): {
  claimed: Set<string>;
  claimedObstacles: Aabb[];
} {
  const batches = new Map<string, InstanceBatch>();
  const claimed = new Set<string>();
  const claimedObstacles: Aabb[] = [];
  for (const ob of layout.obstacles) {
    if (resolveObstaclePath(ob) !== "instanced") continue;
    if (ob.label === undefined) continue; // labels are unique (plan §2); safety only
    claimed.add(ob.label);
    claimedObstacles.push(ob);
    instanceObstacleParts(ob, ctx.cache, batches);
  }
  for (const batch of batches.values()) {
    const mesh = makeInstanced(group, batch.geometry, batch.material, batch.transforms, batch.castShadow);
    mesh.name = batch.name;
  }
  // Instanced contact-shadow discs — claimed classes only, exactly one disc
  // per obstacle, mirroring `addContactShadow` (unit plane 2x2 scaled to the
  // footprint with +15% bleed, laid at y=0.01, renderOrder 1).
  if (claimedObstacles.length > 0) {
    const flat = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 2);
    const discs = claimedObstacles.map((ob) => new Matrix4().compose(
      new Vector3(ob.x, 0.01, ob.z), flat, new Vector3(ob.hx * 1.15, ob.hz * 1.15, 1),
    ));
    const mesh = makeInstanced(group, ctx.cache.planeGeo(2, 2), contactShadowMaterial(1), discs, false, false);
    mesh.name = "instanced:contact-shadow";
    mesh.renderOrder = 1;
  }
  return { claimed, claimedObstacles };
}

function surfaceForKind(kind: Aabb["kind"]): SurfaceKey {
  switch (kind) {
    case "wall": case "dock": case "pillar": return "concrete";
    case "container": return "corrugated";
    case "crate": case "table": return "wood";
    case "vehicle": case "shelf": case "barrel": case "fence": return "painted-metal";
    case "machine": case "cabinet": case "pipe": return "painted-metal";
    case "pallet": return "wood";
    case "plant": return "fabric";
  }
}

export interface MapScene {
  group: Group;
  /** Advance puddle ripple + dust drift. Called from runtime frame(). */
  update(dt: number): void;
  dispose(): void;
}

/** mulberry32 seeded from a string (map id) — client-only decorative scatter. */
function mulberry32FromString(seedText: string): () => number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedText.length; i++) {
    h ^= seedText.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let state = h >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeGlowTexture(): CanvasTexture {
  return createCanvasTexture(128, 128, (ctx, w, h) => {
    const grad = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    grad.addColorStop(0, "rgba(255,230,160,0.85)");
    grad.addColorStop(0.35, "rgba(255,210,120,0.35)");
    grad.addColorStop(1, "rgba(255,200,100,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  });
}

function makeGrassTexture(): CanvasTexture {
  const rng = mulberry32FromString("grass");
  const tex = createCanvasTexture(128, 128, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    for (let i = 0; i < 46; i++) {
      const x = rng() * w;
      const lean = (rng() - 0.5) * 26;
      const grad = ctx.createLinearGradient(x, h, x + lean, 0);
      grad.addColorStop(0, "#3f6b34");
      grad.addColorStop(1, "#7aa84e");
      ctx.strokeStyle = grad;
      ctx.lineWidth = 2.5 + rng() * 2;
      ctx.beginPath();
      ctx.moveTo(x, h);
      ctx.quadraticCurveTo(x + lean * 0.4, h * 0.5, x + lean, 4 + rng() * 22);
      ctx.stroke();
    }
  });
  tex.wrapS = tex.wrapT = ClampToEdgeWrapping;
  return tex;
}

function makeRippleNormalTexture(): CanvasTexture {
  // Procedural concentric-ripple normal map for puddles.
  const tex = createCanvasTexture(256, 256, (ctx, w, h) => {
    const img = ctx.createImageData(w, h);
    const cx = w / 2;
    const cy = h / 2;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const r = Math.hypot(dx, dy);
        const wave = Math.sin(r * 0.55) * 0.6 + Math.sin(r * 0.18 + 1.3) * 0.4;
        const nx = (dx / Math.max(r, 1)) * wave * 0.35;
        // Canvas y is down; flipY flips v, so green takes -dy.
        const ny = -(dy / Math.max(r, 1)) * wave * 0.35;
        const inv = 1 / Math.hypot(nx, ny, 1);
        const i = (y * w + x) * 4;
        img.data[i] = Math.round((nx * inv * 0.5 + 0.5) * 255);
        img.data[i + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255);
        img.data[i + 2] = Math.round((inv * 0.5 + 0.5) * 255);
        img.data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, NoColorSpace);
  tex.wrapS = tex.wrapT = RepeatWrapping;
  return tex;
}

function makeSignTexture(text: string): CanvasTexture {
  return createCanvasTexture(512, 128, (ctx, w, h) => {
    ctx.fillStyle = "#1c2126";
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = "#ffc36b";
    ctx.lineWidth = 6;
    ctx.strokeRect(8, 8, w - 16, h - 16);
    ctx.fillStyle = "#ffc36b";
    ctx.font = "bold 52px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, w / 2, h / 2 + 2);
  });
}

/* ------------------------------------------------------------------ */
/* Obstacle builders                                                   */
/* ------------------------------------------------------------------ */

interface BuildContext {
  cache: GeometryCache;
  /** Headlight spotlights to toggle with quality (high/ultra only). */
  headlightSpots: SpotLight[];
  /** Non-cached materials created per obstacle, disposed with the map. */
  localMaterials: Material[];
}

/**
 * Build a wall with window openings: sill box below, lintel above, piers
 * between openings, recessed glass pane + mullions. Physics AABB untouched.
 * `glass` selects the pane treatment: emissive interior light ("warm"),
 * bright sky fill for high clerestories ("daylight") or refractive glass.
 */
function buildWindowWall(
  parent: Group, ctx: BuildContext, ob: Aabb, w: number, h: number, d: number,
  mat: Material, windows: Aabb["windows"], glass: "warm" | "daylight" | "physical",
): void {
  const alongX = w >= d;
  const len = alongX ? w : d;
  const thick = alongX ? d : w;
  const sorted = [...(windows ?? [])].sort((a, b) => a.u - b.u);
  const glassMat: Material = glass === "warm"
    ? stdMaterial(0xffd9a0, 0.4, 0, { emissive: 0xffc36b, emissiveIntensity: 1.4 })
    : glass === "daylight"
      ? stdMaterial(0xdfeaf2, 0.25, 0, { emissive: 0xa9c6da, emissiveIntensity: 0.9 })
      : physicalGlassMaterial();
  const frameMat = stdMaterial(ob.accent ?? 0x6b7076, 0.8, 0.1, { surface: "concrete", tile: 1 });
  const place = (along: number, y: number, thickness: number, height: number, m: Material, cast = true): Mesh => {
    if (alongX) return addBox(ctx.cache, parent, thickness, height, thick, m, along, y, 0, cast);
    return addBox(ctx.cache, parent, thick, height, thickness, m, 0, y, along, cast);
  };
  let cursor = -len / 2;
  for (const win of sorted) {
    const start = win.u - win.width / 2;
    const end = win.u + win.width / 2;
    if (start - cursor > 0.05) place((cursor + start) / 2, h / 2, start - cursor, h, mat); // pier
    if (win.sill > 0.02) place(win.u, win.sill / 2, win.width, win.sill, mat); // sill
    const lintelFrom = win.sill + win.height;
    if (h - lintelFrom > 0.02) place(win.u, (lintelFrom + h) / 2, win.width, h - lintelFrom, mat); // lintel
    // Recessed glass pane (inset from both faces).
    const paneThick = Math.max(0.05, thick * 0.3);
    if (alongX) {
      const pane = new Mesh(ctx.cache.boxGeo(win.width, win.height, paneThick), glassMat);
      pane.position.set(win.u, win.sill + win.height / 2, 0);
      pane.castShadow = false;
      parent.add(pane);
    } else {
      const pane = new Mesh(ctx.cache.boxGeo(paneThick, win.height, win.width), glassMat);
      pane.position.set(0, win.sill + win.height / 2, win.u);
      pane.castShadow = false;
      parent.add(pane);
    }
    // Mullions: two verticals + one horizontal, slightly proud of the pane.
    const mull = 0.07;
    for (const frac of [-1 / 3, 1 / 3]) {
      if (alongX) addBox(ctx.cache, parent, mull, win.height, paneThick + 0.03, frameMat, win.u + frac * win.width, win.sill + win.height / 2, 0, false);
      else addBox(ctx.cache, parent, paneThick + 0.03, win.height, mull, frameMat, 0, win.sill + win.height / 2, win.u + frac * win.width, false);
    }
    if (alongX) addBox(ctx.cache, parent, win.width, mull, paneThick + 0.03, frameMat, win.u, win.sill + win.height / 2, 0, false);
    else addBox(ctx.cache, parent, paneThick + 0.03, mull, win.width, frameMat, 0, win.sill + win.height / 2, win.u, false);
    cursor = end;
  }
  if (len / 2 - cursor > 0.05) place((cursor + len / 2) / 2, h / 2, len / 2 - cursor, h, mat); // final pier
}

/**
 * An overhang: a raised slab with support legs, hanging above the floor.
 *
 * Obstacles carrying a `base` are ceilings for the movement resolver (the
 * underside caps an actor's head) and walkable tops when landed on. The mesh
 * is deliberately a plain deck + two legs: the underside must read as
 * "crawl under me", and the top as "stand on me".
 */
function buildOverhang(ob: Aabb, ctx: BuildContext): Group {
  const { cache } = ctx;
  const g = new Group();
  g.position.set(ob.x, 0, ob.z);
  const w = ob.hx * 2;
  const d = ob.hz * 2;
  const base = ob.base ?? 2;
  const thickness = Math.max(0.15, ob.height - base);
  const deckMat = stdMaterial(ob.color, 0.9, 0.05, { surface: ob.surface ?? "concrete", tile: ob.textureScale ?? 1 });
  const legMat = stdMaterial(ob.accent ?? 0x5a626c, 0.55, 0.4, { surface: "painted-metal", tile: 1 });
  // Deck slab from `base` up to its top.
  addBox(cache, g, w, thickness, d, deckMat, 0, base + thickness / 2, 0);
  // Two legs at the short ends, floor to deck underside.
  const legInset = Math.min(0.6, w / 4);
  addBox(cache, g, 0.24, base, 0.24, legMat, -w / 2 + legInset, base / 2, 0);
  addBox(cache, g, 0.24, base, 0.24, legMat, w / 2 - legInset, base / 2, 0);
  return g;
}

/**
 * Interior glazed partition: an aluminium frame around a tinted semi-opaque
 * pane. Deliberately *not* transmissive — materials.ts documents that
 * transmission is unsupported so the WebGL 2 fallback cannot break. The pane
 * does not cast a shadow: solid glass would black out whole rooms under a
 * single shadow-casting sun.
 */
function buildGlassPartition(
  g: Group, ctx: BuildContext, ob: Aabb, w: number, h: number, d: number, frameMat: Material,
): void {
  const { cache } = ctx;
  const paneMat = stdMaterial(ob.color, 0.08, 0.1, {
    surface: "glass", tile: 1, transparent: true, opacity: 0.34,
  });
  // A partition AABB is thin on exactly one axis; that axis is its normal.
  const alongX = d <= w;
  const span = alongX ? w : d;
  const thick = alongX ? d : w;
  const paneThick = Math.min(0.05, thick * 0.4);
  addBox(
    cache, g,
    alongX ? span : paneThick, h - 0.26, alongX ? paneThick : span,
    paneMat, 0, h / 2 + 0.02, 0, false,
  );
  // Kick rail and head rail.
  addBox(cache, g, alongX ? span : thick + 0.04, 0.16, alongX ? thick + 0.04 : span, frameMat, 0, 0.08, 0);
  addBox(cache, g, alongX ? span : thick + 0.04, 0.1, alongX ? thick + 0.04 : span, frameMat, 0, h - 0.05, 0);
  // Mullions, roughly 1.4 m centres.
  const n = Math.max(1, Math.floor(span / 1.4));
  for (let i = 0; i <= n; i++) {
    const u = -span / 2 + (span * i) / n;
    addBox(
      cache, g,
      alongX ? 0.07 : thick + 0.05, h, alongX ? thick + 0.05 : 0.07,
      frameMat, alongX ? u : 0, h / 2, alongX ? 0 : u, false,
    );
  }
}

function buildObstacle(ob: Aabb, ctx: BuildContext): Group {
  const { cache } = ctx;
  const g = new Group();
  g.position.set(ob.x, 0, ob.z);
  const w = ob.hx * 2;
  const d = ob.hz * 2;
  const h = ob.height;
  const surface = ob.surface ?? surfaceForKind(ob.kind);
  const tile = ob.textureScale ?? 1;
  const mat = stdMaterial(
    ob.color,
    ob.kind === "container" || ob.kind === "vehicle" ? 0.6 : 0.9,
    ob.kind === "container" ? 0.35 : ob.kind === "vehicle" ? 0.4 : 0.05,
    { surface, tile },
  );

  switch (ob.kind) {
    case "wall": {
      const capMat = stdMaterial(ob.accent ?? 0x6b7076, 0.8, 0.1, { surface, tile });
      if (surface === "glass") {
        buildGlassPartition(g, ctx, ob, w, h, d, capMat);
        break;
      }
      if (ob.windows && ob.windows.length > 0) {
        buildWindowWall(g, ctx, ob, w, h, d, mat, ob.windows, "daylight");
      } else if (h > 4.0) {
        // Warehouse walls (taller than the perimeter ring): warm lit windows.
        const count = Math.max(1, Math.floor((Math.max(w, d)) / 4));
        const step = Math.max(w, d) / count;
        const synth: NonNullable<Aabb["windows"]> = [];
        for (let i = 0; i < count; i++) synth.push({ u: -Math.max(w, d) / 2 + step * (i + 0.5), width: 1.6, sill: 1.1, height: 1.9 });
        buildWindowWall(g, ctx, ob, w, h, d, mat, synth, "warm");
      } else {
        addBox(cache, g, w, h, d, mat, 0, h / 2, 0);
      }
      addBox(cache, g, w + 0.1, 0.18, d + 0.1, capMat, 0, h + 0.09, 0);
      break;
    }
    case "container": {
      addBox(cache, g, w, h, d, paintMaterial(ob.color, { surface: "corrugated", tile }), 0, h / 2, 0);
      const postMat = stdMaterial(ob.accent ?? 0x333333, 0.55, 0.4, { surface: "painted-metal", tile });
      for (const px of [-w / 2 + 0.09, w / 2 - 0.09]) {
        addBox(cache, g, 0.18, h, 0.18, postMat, px, h / 2, d / 2 + 0.02, false);
        addBox(cache, g, 0.18, h, 0.18, postMat, px, h / 2, -d / 2 - 0.02, false);
      }
      addBox(cache, g, w + 0.06, 0.12, d + 0.06, postMat, 0, h + 0.03, 0, false);
      // Corner rivets (instanced spheres along top/bottom long edges).
      {
        const rivetGeo = cache.sphereGeo(0.045, 8, 6);
        const transforms: Matrix4[] = [];
        const n = Math.max(4, Math.floor(Math.max(w, d) / 1.4));
        for (let i = 0; i <= n; i++) {
          const t = -Math.max(w, d) / 2 + (i * Math.max(w, d)) / n;
          for (const y of [0.12, h - 0.12]) {
            for (const s of [1, -1]) {
              transforms.push(new Matrix4().setPosition(w >= d ? t : s * (w / 2 + 0.02), y, w >= d ? s * (d / 2 + 0.02) : t));
            }
          }
        }
        makeInstanced(g, rivetGeo, postMat, transforms, false);
      }
      // Vent slats (flattened boxes) on both long sides.
      {
        const slatGeo = cache.boxGeo(0.9, 0.1, 0.05);
        const transforms: Matrix4[] = [];
        for (let i = 0; i < 5; i++) {
          const y = 0.55 + i * 0.34;
          for (const s of [1, -1]) {
            if (w >= d) transforms.push(new Matrix4().setPosition(0, y, s * (d / 2 + 0.04)));
            else transforms.push(new Matrix4().setPosition(s * (w / 2 + 0.04), y, 0).multiply(new Matrix4().makeRotationY(Math.PI / 2)));
          }
        }
        makeInstanced(g, slatGeo, postMat, transforms, false);
      }
      break;
    }
    case "crate": {
      addBox(cache, g, w, h, d, mat, 0, h / 2, 0);
      const edgeMat = stdMaterial(ob.accent ?? 0x5e4226, 0.85, 0.05, { surface: "wood", tile });
      addBox(cache, g, w + 0.06, 0.1, d + 0.06, edgeMat, 0, h - 0.05, 0, false);
      addBox(cache, g, w + 0.06, 0.1, d + 0.06, edgeMat, 0, 0.05, 0, false);
      break;
    }
    case "shelf": {
      const frame = stdMaterial(0x4a4238, 0.8, 0.2, { surface: "painted-metal", tile });
      addBox(cache, g, w, 0.08, d, frame, 0, h, 0, false);
      addBox(cache, g, w, 0.08, d, frame, 0, h * 0.55, 0, false);
      addBox(cache, g, w, 0.08, d, frame, 0, 0.08, 0, false);
      for (const sx of [-w / 2 + 0.06, w / 2 - 0.06]) addBox(cache, g, 0.12, h, d, frame, sx, h / 2, 0, false);
      addBox(cache, g, 0.5, 0.45, 0.4, stdMaterial(0xa87e4c, 0.9, 0, { surface: "wood" }), -w / 4, h * 0.55 + 0.26, 0, false);
      addBox(cache, g, 0.42, 0.4, 0.38, stdMaterial(0x9a6b3f, 0.9, 0, { surface: "wood" }), w / 5, h * 0.55 + 0.24, 0, false);
      break;
    }
    case "barrel": {
      addCyl(cache, g, ob.hx * 0.9, ob.hx * 0.9, h, mat, 0, h / 2, 0);
      // Bands instanced (2 per barrel) instead of two meshes.
      const bandMat = stdMaterial(ob.accent ?? 0x44484e, 0.5, 0.6, { surface: "painted-metal", tile });
      makeInstanced(g, cache.cylGeo(ob.hx * 0.95, ob.hx * 0.95, 0.12), bandMat, [
        new Matrix4().setPosition(0, h * 0.7, 0),
        new Matrix4().setPosition(0, h * 0.3, 0),
      ]);
      break;
    }
    case "table": {
      addBox(cache, g, w, 0.08, d, mat, 0, h, 0, false);
      const legMat = stdMaterial(ob.accent ?? 0x5e4226, 0.85, 0, { surface: "wood", tile });
      for (const [lx, lz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
        addBox(cache, g, 0.09, h, 0.09, legMat, lx * (w / 2 - 0.12), h / 2, lz * (d / 2 - 0.12), false);
      }
      break;
    }
    case "vehicle": {
      addBox(cache, g, w, 1.0, d, paintMaterial(ob.color, { surface: "painted-metal", tile }), 0, 0.85, 0);
      // Dark interior box behind the cabin glass band.
      addBox(cache, g, w * 0.55, 0.55, d * 0.82, stdMaterial(0x0d1116, 0.95, 0), -w * 0.15, 1.78, 0, false);
      const cabinMat = paintMaterial(ob.accent ?? 0xb8bec4, { surface: "painted-metal", tile });
      addBox(cache, g, w * 0.55, 0.8, d * 0.86, cabinMat, -w * 0.15, 1.75, 0);
      // Recessed physical-glass panes on both cabin sides + A-pillars.
      const glass = physicalGlassMaterial();
      for (const s of [1, -1]) {
        const pane = new Mesh(cache.boxGeo(w * 0.5, 0.42, 0.05), glass);
        pane.position.set(-w * 0.15, 1.84, s * (d * 0.43 + 0.01));
        pane.castShadow = false;
        g.add(pane);
        for (const px of [-w * 0.15 - w * 0.25 + 0.05, -w * 0.15 + w * 0.25 - 0.05]) {
          addBox(cache, g, 0.09, 0.5, 0.08, cabinMat, px, 1.8, s * (d * 0.44), false);
        }
      }
      const wheelMat = stdMaterial(0x1d2024, 0.95, 0);
      for (const [wx, wz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
        const wheel = new Mesh(cache.cylGeo(0.36, 0.36, 0.24, 24), wheelMat);
        wheel.rotation.x = Math.PI / 2;
        wheel.position.set(wx * (w / 2 - 0.7), 0.36, wz * (d / 2 + 0.02));
        wheel.castShadow = true;
        g.add(wheel);
      }
      // Emissive headlights (+z face); one SpotLight, high/ultra only.
      const headlightMat = new MeshStandardMaterial({ color: 0xfff6d8, emissive: 0xfff6d8, emissiveIntensity: 3 });
      ctx.localMaterials.push(headlightMat);
      for (const hx of [-1, 1]) {
        const lamp = new Mesh(cache.boxGeo(0.42, 0.18, 0.06), headlightMat);
        lamp.position.set(hx * (w / 2 - 0.9), 0.95, d / 2 + 0.02);
        g.add(lamp);
      }
      const spot = new SpotLight(0xfff6d8, 60, 20, 0.55, 0.6, 1.6);
      spot.position.set(0, 1.0, d / 2 + 0.1);
      spot.target.position.set(0, 0.3, d / 2 + 10);
      spot.visible = getQualityPreset() === "high" || getQualityPreset() === "ultra";
      g.add(spot);
      g.add(spot.target);
      ctx.headlightSpots.push(spot);
      break;
    }
    case "fence": {
      const fenceMat = stdMaterial(0x9aa0a8, 0.5, 0.6, { surface: "painted-metal", tile });
      const count = Math.max(2, Math.floor(w / 1.2));
      const transforms: Matrix4[] = [];
      for (let i = 0; i <= count; i++) {
        transforms.push(new Matrix4().setPosition(-w / 2 + (i * w) / count, h / 2, 0));
      }
      makeInstanced(g, cache.boxGeo(0.08, h, 0.08), fenceMat, transforms, false);
      addBox(cache, g, w, 0.08, 0.06, fenceMat, 0, h * 0.7, 0, false);
      addBox(cache, g, w, 0.08, 0.06, fenceMat, 0, h * 0.35, 0, false);
      break;
    }
    case "pillar": {
      addCyl(cache, g, ob.hx * 0.9, ob.hx * 1.1, h, mat, 0, h / 2, 0);
      break;
    }
    case "dock": {
      addBox(cache, g, w, h, d, mat, 0, h / 2, 0);
      break;
    }
    case "pallet": {
      // Euro-pallet stack: three bearers, instanced deck boards, instanced
      // bottom boards. Kept low so `resolveWithStepUp` reads it as a step.
      const palletMat = stdMaterial(ob.color, 0.9, 0, { surface: "wood", tile });
      const bearerMat = stdMaterial(ob.accent ?? 0x6b512f, 0.9, 0, { surface: "wood", tile });
      const bearerH = 0.1;
      const boardH = 0.045;
      const alongX = w >= d;
      const len = alongX ? w : d;
      for (const t of [-len / 2 + 0.09, 0, len / 2 - 0.09]) {
        if (alongX) addBox(cache, g, 0.14, bearerH, d, bearerMat, t, bearerH / 2, 0, false);
        else addBox(cache, g, w, bearerH, 0.14, bearerMat, 0, bearerH / 2, t, false);
      }
      const deckY = h - boardH / 2;
      const boardCount = Math.max(3, Math.floor(len / 0.16));
      const deck: Matrix4[] = [];
      for (let i = 0; i < boardCount; i++) {
        const t = -len / 2 + (i + 0.5) * (len / boardCount);
        deck.push(alongX
          ? new Matrix4().setPosition(t, deckY, 0)
          : new Matrix4().setPosition(0, deckY, t));
      }
      const deckGeo = alongX
        ? cache.boxGeo((len / boardCount) * 0.72, boardH, d)
        : cache.boxGeo(w, boardH, (len / boardCount) * 0.72);
      makeInstanced(g, deckGeo, palletMat, deck);
      break;
    }
    case "machine": {
      // Boxed plant: skid base, ribbed housing, vent grille, conduit stubs.
      const skidH = 0.12;
      addBox(cache, g, w + 0.16, skidH, d + 0.16, stdMaterial(0x2b2f34, 0.7, 0.4, { surface: "painted-metal" }), 0, skidH / 2, 0);
      addBox(cache, g, w, h - skidH, d, paintMaterial(ob.color, { surface: "painted-metal", tile }), 0, skidH + (h - skidH) / 2, 0);
      const trimMat = stdMaterial(ob.accent ?? 0x3a4048, 0.5, 0.6, { surface: "painted-metal", tile });
      addBox(cache, g, w + 0.06, 0.09, d + 0.06, trimMat, 0, h + 0.045, 0, false);
      // Vent louvre slats instanced on the +z face.
      {
        const slats: Matrix4[] = [];
        const n = Math.max(3, Math.floor((h - skidH) / 0.22));
        for (let i = 0; i < n; i++) {
          slats.push(new Matrix4().setPosition(0, skidH + 0.18 + (i * (h - skidH - 0.36)) / n, d / 2 + 0.03));
        }
        makeInstanced(g, cache.boxGeo(w * 0.7, 0.07, 0.05), trimMat, slats, false);
      }
      // Emissive status lamp.
      const lampMat = new MeshStandardMaterial({ color: 0x8ff2b0, emissive: 0x49d97f, emissiveIntensity: 2.2 });
      ctx.localMaterials.push(lampMat);
      const lamp = new Mesh(cache.boxGeo(0.16, 0.16, 0.05), lampMat);
      lamp.position.set(w / 2 - 0.22, h - 0.3, d / 2 + 0.02);
      g.add(lamp);
      break;
    }
    case "cabinet": {
      // Steel locker/cabinet: kick plate, carcass, door seams, handles.
      addBox(cache, g, w, h, d, paintMaterial(ob.color, { surface: "painted-metal", tile }), 0, h / 2, 0);
      const doorMat = paintMaterial(ob.accent ?? 0x6d757e, { surface: "painted-metal", tile });
      const kickMat = stdMaterial(0x2f343a, 0.6, 0.5, { surface: "painted-metal" });
      addBox(cache, g, w + 0.03, 0.12, d + 0.03, kickMat, 0, 0.06, 0, false);
      const doorH = h - 0.3;
      const doorY = 0.2 + doorH / 2;
      // Doors on the +z and -z faces, split into two leaves when wide enough.
      const leaves = Math.max(w, d) > 1.2 ? 2 : 1;
      const doorSpan = (Math.max(w, d) - 0.1) / leaves;
      const seamGeo = cache.boxGeo(0.03, doorH, 0.04);
      const handleGeo = cache.boxGeo(0.05, 0.24, 0.06);
      const seams: Matrix4[] = [];
      const handles: Matrix4[] = [];
      for (const s of [1, -1]) {
        for (let i = 1; i < leaves; i++) {
          const t = -Math.max(w, d) / 2 + 0.05 + i * doorSpan;
          seams.push(w >= d ? new Matrix4().setPosition(t, doorY, s * (d / 2 + 0.01))
            : new Matrix4().setPosition(s * (w / 2 + 0.01), doorY, t));
        }
        for (let i = 0; i < leaves; i++) {
          const t = -Math.max(w, d) / 2 + 0.05 + (i + 0.5) * doorSpan + doorSpan * 0.3;
          handles.push(w >= d
            ? new Matrix4().setPosition(t, doorY, s * (d / 2 + 0.03))
            : new Matrix4().setPosition(s * (w / 2 + 0.03), doorY, t));
        }
      }
      if (seams.length > 0) makeInstanced(g, seamGeo, doorMat, seams, false);
      makeInstanced(g, handleGeo, kickMat, handles, false);
      break;
    }
    case "pipe": {
      // Non-solid overhead pipe run: long cylinder plus instanced hangers.
      const alongX = w >= d;
      const len = Math.max(w, d);
      const r = Math.min(h, alongX ? d : w) / 2;
      const pipeMat = paintMaterial(ob.color, { surface: "painted-metal", tile });
      const pipe = new Mesh(cache.cylGeo(r, r, len, 12), pipeMat);
      pipe.rotation[alongX ? "z" : "x"] = Math.PI / 2;
      pipe.position.set(0, h / 2, 0);
      pipe.castShadow = true;
      pipe.receiveShadow = true;
      g.add(pipe);
      const hangerMat = stdMaterial(ob.accent ?? 0x4a5058, 0.6, 0.5, { surface: "painted-metal" });
      const count = Math.max(2, Math.floor(len / 3));
      const hangers: Matrix4[] = [];
      for (let i = 0; i <= count; i++) {
        const t = -len / 2 + (i * len) / count;
        hangers.push(alongX ? new Matrix4().setPosition(t, h / 2, 0) : new Matrix4().setPosition(0, h / 2, t));
      }
      const hangerGeo = alongX ? cache.boxGeo(0.06, r * 2.6, r * 2.6) : cache.boxGeo(r * 2.6, r * 2.6, 0.06);
      makeInstanced(g, hangerGeo, hangerMat, hangers, false);
      break;
    }
    case "plant": {
      addCyl(cache, g, 0.3, 0.24, 0.4, stdMaterial(0xa35f3a, 0.9, 0, { surface: "painted-metal" }), 0, 0.2, 0);
      const leafMat = stdMaterial(0x4e7d43, 0.95, 0, { surface: "fabric" });
      // Foliage blobs instanced from a unit sphere, scaled per instance.
      const blobs: Array<[number, number, number, number]> = [
        [0, 0.95, 0, 0.5], [0.34, 1.18, 0.12, 0.34], [-0.32, 1.12, -0.1, 0.32],
        [0.12, 1.32, -0.22, 0.26], [-0.14, 1.22, 0.26, 0.24],
      ];
      const transforms = blobs.map(([bx, by, bz, r]) => new Matrix4().compose(
        new Vector3(bx, by, bz), new Quaternion(), new Vector3(r * 2, r * 2, r * 2),
      ));
      makeInstanced(g, cache.sphereGeo(0.5, 16, 12), leafMat, transforms);
      break;
    }
  }
  addContactShadow(g, w, d);
  return g;
}

/* ------------------------------------------------------------------ */
/* Map scene                                                           */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Interior maps — client-only shell dressing                          */
/* ------------------------------------------------------------------ */

interface InteriorShell {
  halfX: number;
  halfZ: number;
  height: number;
}

/**
 * Derive the enclosed building from the corrugated perimeter walls. Returns
 * null for open-air maps, so the decision stays data-driven rather than a
 * per-map `if (layout.id === ...)` in the renderer.
 */
function interiorShell(layout: MapLayout): InteriorShell | null {
  const shell = layout.obstacles.filter(
    (o) => o.kind === "wall" && o.surface === "corrugated" && o.height >= 4,
  );
  if (shell.length < 3) return null;
  let halfX = 0;
  let halfZ = 0;
  let height = 0;
  for (const o of shell) {
    halfX = Math.max(halfX, Math.abs(o.x) + o.hx);
    halfZ = Math.max(halfZ, Math.abs(o.z) + o.hz);
    height = Math.max(height, o.height);
  }
  return { halfX, halfZ, height };
}

/**
 * Roof deck, exposed trusses over the central skylight strip, emissive light
 * fittings and hazard floor markings. Everything here is decoration: the
 * shared AABB layout stays the only collision truth.
 */
function buildInteriorDressing(
  group: Group, ctx: BuildContext, shell: InteriorShell, zones: readonly { id: string; name: string; x: number; z: number }[],
  disposables: Array<{ dispose(): void }>,
): void {
  const { cache } = ctx;
  const { halfX, halfZ, height } = shell;
  // A 22 m wide skylight strip runs north-south so the sun reaches the main
  // hall while the side rooms stay shaded — that contrast is what reads as
  // "indoor" instead of a flat grey box.
  const skylight = 11;

  const deckMat = stdMaterial(0x6f757c, 0.55, 0.5, { surface: "corrugated", tile: 3 });
  const steelMat = stdMaterial(0x545b63, 0.5, 0.65, { surface: "painted-metal" });
  const trimMat = stdMaterial(0x3b4148, 0.55, 0.6, { surface: "painted-metal" });

  /* Roof deck: instanced 4 m panels, skipped over the skylight strip. */
  {
    const cell = 4;
    const nx = Math.ceil((halfX * 2) / cell);
    const nz = Math.ceil((halfZ * 2) / cell);
    const transforms: Matrix4[] = [];
    for (let i = 0; i < nx; i++) {
      const x = -halfX + (i + 0.5) * cell;
      if (Math.abs(x) < skylight) continue;
      for (let j = 0; j < nz; j++) {
        transforms.push(new Matrix4().setPosition(x, height + 0.08, -halfZ + (j + 0.5) * cell));
      }
    }
    makeInstanced(group, cache.boxGeo(cell, 0.16, cell), deckMat, transforms, true);
  }

  /* Roof trusses spanning the opening + two purlins, all instanced. */
  {
    const span = halfX * 2;
    const transforms: Matrix4[] = [];
    const count = Math.max(3, Math.floor((halfZ * 2) / 6));
    for (let i = 0; i <= count; i++) {
      transforms.push(new Matrix4().setPosition(0, height - 0.55, -halfZ + (i * halfZ * 2) / count));
    }
    makeInstanced(group, cache.boxGeo(span, 0.42, 0.24), steelMat, transforms);
    for (const px of [-skylight * 0.55, skylight * 0.55]) {
      makeInstanced(group, cache.boxGeo(0.2, 0.3, halfZ * 2), steelMat, [
        new Matrix4().setPosition(px, height - 0.55, 0),
      ], false);
    }
  }

  /* Emissive ceiling fittings on a regular grid (one instanced draw call). */
  const fittingMat = new MeshStandardMaterial({
    color: 0xf3f7fb, emissive: 0xdce9f5, emissiveIntensity: 2.6, roughness: 0.35, metalness: 0,
  });
  disposables.push(fittingMat);
  {
    const transforms: Matrix4[] = [];
    const housing: Matrix4[] = [];
    const rows = 5;
    for (const z of [-20, -10, 0, 10, 20]) {
      const cols = 5;
      for (let i = 0; i < cols; i++) {
        const x = -24 + (i * 48) / (cols - 1);
        void rows;
        housing.push(new Matrix4().setPosition(x, height - 0.9, z));
        transforms.push(new Matrix4().setPosition(x, height - 1.02, z));
      }
    }
    makeInstanced(group, cache.boxGeo(1.5, 0.12, 0.34), trimMat, housing, false);
    makeInstanced(group, cache.boxGeo(1.4, 0.06, 0.26), fittingMat, transforms, false);
  }

  /* Hazard floor markings: yellow lane edges down the central corridor. */
  const stripeMat = stdMaterial(0xd8b23c, 0.85, 0, { surface: "painted-metal", tile: 6 });
  {
    const transforms: Matrix4[] = [];
    const step = 1.2;
    const n = Math.floor((halfX * 2) / step);
    for (const z of [-3.4, 3.4]) {
      for (let i = 0; i < n; i++) {
        transforms.push(new Matrix4().setPosition(-halfX + (i + 0.5) * step, 0.014, z));
      }
    }
    makeInstanced(group, cache.boxGeo(step * 0.62, 0.02, 0.16), stripeMat, transforms, false);
  }

  /* Room signage: hanging panels so a room is readable from inside without
   * adding a light or a collider. Two back-to-back front-facing planes rather
   * than one DoubleSide plane, otherwise the reverse face reads mirrored. */
  const rodMat = trimMat;
  const signGeo = new PlaneGeometry(3.2, 0.8);
  disposables.push(signGeo);
  for (const zone of zones) {
    const tex = makeSignTexture(zone.name.toUpperCase());
    const mat = new MeshStandardMaterial({
      map: tex, emissive: 0xffc36b, emissiveIntensity: 1.6, emissiveMap: tex,
      roughness: 0.6, metalness: 0, side: FrontSide,
    });
    disposables.push(mat, tex);
    const panel = new Group();
    panel.position.set(zone.x, height - 2.2, zone.z);
    for (const dir of [1, -1]) {
      const face = new Mesh(signGeo, mat);
      face.position.z = 0.012 * dir;
      face.rotation.y = dir > 0 ? 0 : Math.PI;
      face.renderOrder = 1;
      panel.add(face);
    }
    const frame = new Mesh(cache.boxGeo(3.3, 0.9, 0.03), rodMat);
    panel.add(frame);
    group.add(panel);
    for (const dx of [-1.2, 1.2]) {
      const rod = new Mesh(cache.cylGeo(0.02, 0.02, 1.4), rodMat);
      rod.position.set(zone.x + dx, height - 1.2, zone.z);
      group.add(rod);
    }
  }
}

/**
 * Elevated decks (mezzanines / catwalks). Decoration only — flat 2D collision
 * cannot carry a platform without sealing the floor under it, so decks sit
 * above head height and their legs are the real AABBs in the shared layout.
 */
function buildDecks(group: Group, ctx: BuildContext, layout: MapLayout): void {
  const decks = layout.decks;
  if (!decks || decks.length === 0) return;
  const { cache } = ctx;
  const deckMat = stdMaterial(0x565d66, 0.55, 0.55, { surface: "painted-metal", tile: 4 });
  const railMat = stdMaterial(0xc8a53a, 0.6, 0.4, { surface: "painted-metal" });
  for (const deck of decks) {
    const w = deck.hx * 2;
    const d = deck.hz * 2;
    addBox(cache, group, w, 0.14, d, deckMat, deck.x, deck.y, deck.z);
    // Grating ribs read as steel mesh at a fraction of the triangles.
    const ribs: Matrix4[] = [];
    const count = Math.max(2, Math.floor(d / 0.6));
    for (let i = 0; i <= count; i++) {
      ribs.push(new Matrix4().setPosition(deck.x, deck.y + 0.09, deck.z - deck.hz + (i * d) / count));
    }
    makeInstanced(group, cache.boxGeo(w, 0.05, 0.08), railMat, ribs, false);
    // Toe boards + handrail along both long edges.
    for (const s of [-1, 1]) {
      const x = deck.x + s * deck.hx;
      addBox(cache, group, 0.06, 0.18, d, railMat, x, deck.y + 0.16, deck.z, false);
      addBox(cache, group, 0.06, 0.06, d, railMat, x, deck.y + 1.05, deck.z, false);
      const posts: Matrix4[] = [];
      const postCount = Math.max(2, Math.floor(d / 2));
      for (let i = 0; i <= postCount; i++) {
        posts.push(new Matrix4().setPosition(x, deck.y + 0.6, deck.z - deck.hz + (i * d) / postCount));
      }
      makeInstanced(group, cache.boxGeo(0.05, 0.95, 0.05), railMat, posts, false);
    }
  }
}

export function buildMapScene(layout: MapLayout): MapScene {
  const group = new Group();
  const cache = new GeometryCache();
  const ctx: BuildContext = { cache, headlightSpots: [], localMaterials: [] };
  const interior = layout.interior ? interiorShell(layout) : null;
  const disposables: Array<{ dispose(): void }> = [];
  const planeSize = layout.bounds.halfX * 2 + 6;
  const floorTex = makeFloorTexture(planeSize);

  // Ground — wire the full PBR set from workstream 1.
  const floor = new Mesh(
    new PlaneGeometry(planeSize, layout.bounds.halfZ * 2 + 6, 48, 48),
    new MeshStandardMaterial({
      map: floorTex.map, bumpMap: floorTex.bumpMap, bumpScale: 0.03,
      roughnessMap: floorTex.roughnessMap, roughness: 0.95, metalness: 0,
      normalMap: floorTex.normalMap, aoMap: floorTex.aoMap, aoMapIntensity: 0.4,
      displacementMap: floorTex.displacementMap, displacementScale: 0.03,
    }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  group.add(floor);

  // Step 6 pre-pass (plan: runs after the floor block, before the obstacle
  // loop). Bucket-eligible repeated classes become instanced batches here;
  // `claimed` and the Step 5 seam read the same resolveObstaclePath, so an
  // obstacle is handled by exactly one path.
  const { claimed } = buildInstancedObstacles(group, ctx, layout);

  for (const ob of layout.obstacles) {
    if (ob.label !== undefined && claimed.has(ob.label)) continue; // Step 6: instanced above
    const g = ob.base !== undefined ? buildOverhang(ob, ctx) : buildObstacle(ob, ctx);
    // Step 5 seam: tag for wallclip Phase B divergence checks and fire-and-
    // forget the authored swap (no-op without ?assets=glb or without an
    // entry; the procedural children stay until/unless a template loads).
    g.name = ob.label ?? "";
    g.userData.aabb = ob;
    swapInAuthoredObstacle(g, ob);
    group.add(g);
  }

  if (interior) buildInteriorDressing(group, ctx, interior, layout.zones, disposables);
  buildDecks(group, ctx, layout);

  // Emissive signage (text-canvas map, warm glow).
  const signMaterials: MeshStandardMaterial[] = [];
  const signTextures: CanvasTexture[] = [];
  const addSign = (text: string, x: number, y: number, z: number, rotY: number, width = 6): void => {
    const tex = makeSignTexture(text);
    const mat = new MeshStandardMaterial({
      map: tex, emissive: 0xffc36b, emissiveIntensity: 2.0, emissiveMap: tex, roughness: 0.6, metalness: 0,
    });
    signTextures.push(tex);
    signMaterials.push(mat);
    const sign = new Mesh(new PlaneGeometry(width, width / 4), mat);
    sign.position.set(x, y, z);
    sign.rotation.y = rotY;
    group.add(sign);
  };
  if (interior) {
    addSign("IRONSIDE DEPOT", 0, 5.4, -interior.halfZ + 0.36, 0, 9);
  } else {
    addSign("HIDEOUT DEPOT", 0, 3.1, -32.44, 0);
    addSign("LOADING DOCK", 20, 3.1, 32.44, Math.PI);
    addSign("WAREHOUSE 03", -23.44, 3.1, 12, Math.PI / 2, 5);
  }

  // Lamp posts: poles + bulbs instanced; glow sprites + volumetric cones per lamp.
  const lampPositions: Array<[number, number]> = [[-8, -8], [8, 8], [-24, -24], [24, 24], [0, -24]];
  const lampMat = stdMaterial(0x3c434c, 0.5, 0.7, { surface: "painted-metal" });
  const bulbMat = new MeshStandardMaterial({ color: 0xffe9b0, emissive: 0xffd27a, emissiveIntensity: 1.6 });
  const glowTex = makeGlowTexture();
  const glowMat = new SpriteMaterial({
    map: glowTex, blending: AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.55,
  });
  const coneMat = new MeshBasicMaterial({
    color: 0xffe9b0, transparent: true, opacity: 0.06, blending: AdditiveBlending,
    depthWrite: false, side: DoubleSide, fog: false,
  });
  disposables.push(bulbMat, coneMat);

  // Yard lamp posts and the depot clerestory band are outdoor dressing; an
  // interior map gets its ceiling fittings from buildInteriorDressing instead.
  if (!interior) {
    const poleTransforms = lampPositions.map(([x, z]) => new Matrix4().setPosition(x, 2.2, z));
    makeInstanced(group, cache.cylGeo(0.09, 0.12, 4.4), lampMat, poleTransforms);
    const bulbTransforms = lampPositions.map(([x, z]) => new Matrix4().setPosition(x, 4.5, z));
    makeInstanced(group, cache.cylGeo(0.22, 0.28, 0.3), bulbMat, bulbTransforms);
    const coneGeo = new CylinderGeometry(0.25, 1.6, 4.4, 16, 1, true);
    for (const [x, z] of lampPositions) {
      const glow = new Sprite(glowMat);
      glow.position.set(x, 4.5, z);
      glow.scale.set(1.8, 1.8, 1);
      group.add(glow);
      const cone = new Mesh(coneGeo, coneMat);
      cone.position.set(x, 2.3, z);
      cone.renderOrder = 2;
      group.add(cone);
    }

    // Clerestory window band on the warehouse long walls: bright emissive
    // glazing high on the wall so the sun reads as coming through windows.
    const clerestoryMat = new MeshStandardMaterial({
      color: 0xcfe4f2, emissive: 0xbfd9ee, emissiveIntensity: 2.4, roughness: 0.15, metalness: 0,
    });
    const clerestoryFrame = stdMaterial(0x4a4238, 0.7, 0.3, { surface: "painted-metal" });
    disposables.push(clerestoryMat);
    // Step 6: panes + sills were 20 individual meshes; two instanced draws.
    // Shadow flags mirror the old per-mesh defaults (panes/sills cast and
    // receive nothing).
    const paneTransforms: Matrix4[] = [];
    const sillTransforms: Matrix4[] = [];
    for (const wz of [5.55, 18.45]) {
      for (let i = 0; i < 5; i++) {
        const wx = -22 + i * 3.2;
        paneTransforms.push(new Matrix4().setPosition(wx, 3.55, wz));
        sillTransforms.push(new Matrix4().setPosition(wx, 3.14, wz));
      }
    }
    makeInstanced(group, cache.boxGeo(2.5, 0.7, 0.06), clerestoryMat, paneTransforms, false, false);
    makeInstanced(group, cache.boxGeo(2.7, 0.08, 0.14), clerestoryFrame, sillTransforms, false, false);
  }

  // Overhead industrial pendants: cord + cone shade + emissive bulb, with a
  // warm SpotLight over the warehouse interior and main yard. Spots are
  // shadowless (the sun owns the shadow map) but add local pools of light.
  const pendantPositions: Array<[number, number]> = [[-17, 10.5], [-17, 14], [-11, 12.2], [0, 0], [14, -8]];
  const shadeMat = stdMaterial(0x2f5d43, 0.45, 0.6, { surface: "painted-metal" });
  const cordMat = stdMaterial(0x1d2024, 0.8, 0.1);
  const pendantBulbMat = new MeshStandardMaterial({
    color: 0xffe6b0, emissive: 0xffc36b, emissiveIntensity: 3.2, roughness: 0.4,
  });
  ctx.localMaterials.push(pendantBulbMat);
  // Step 6: cords, shades and bulbs are identical across the five pendants —
  // three instanced draws instead of fifteen meshes. The shade geometry now
  // comes from the GeometryCache (openEnded folded into the cache key) so it
  // is covered by cachedGeometries()/dispose like every other cached geo.
  // SpotLights and glow sprites cannot instance; they stay per fixture.
  {
    const cordTransforms: Matrix4[] = [];
    const shadeTransforms: Matrix4[] = [];
    const bulbTransforms: Matrix4[] = [];
    for (const [x, z] of pendantPositions) {
      cordTransforms.push(new Matrix4().setPosition(x, 5.1, z));
      shadeTransforms.push(new Matrix4().setPosition(x, 4.45, z));
      bulbTransforms.push(new Matrix4().setPosition(x, 4.32, z));
    }
    makeInstanced(group, cache.cylGeo(0.025, 0.025, 1.2), cordMat, cordTransforms, false, false);
    makeInstanced(group, cache.cylGeo(0.12, 0.42, 0.34, 18, true), shadeMat, shadeTransforms, false, false);
    makeInstanced(group, cache.sphereGeo(0.09), pendantBulbMat, bulbTransforms, false, false);
  }
  for (const [x, z] of pendantPositions) {
    const fixture = new Group();
    fixture.position.set(x, 0, z);
    const spot = new SpotLight(0xffd9a0, 40, 15, 0.62, 0.7, 1.7);
    spot.position.set(0, 4.3, 0);
    spot.target.position.set(0, 0, 0);
    fixture.add(spot);
    fixture.add(spot.target);
    const glow = new Sprite(glowMat);
    glow.position.y = 4.3;
    glow.scale.set(1.4, 1.4, 1);
    fixture.add(glow);
    group.add(fixture);
  }

  /* Client-only seeded scatter (not shared map data). */
  const rng = mulberry32FromString(`scatter:${layout.id}`);
  const isFree = (x: number, z: number, margin: number): boolean =>
    !layout.obstacles.some((ob) => Math.abs(x - ob.x) < ob.hx + margin && Math.abs(z - ob.z) < ob.hz + margin);
  const halfX = layout.bounds.halfX;
  const halfZ = layout.bounds.halfZ;
  const freePoint = (margin: number): [number, number] | null => {
    for (let tries = 0; tries < 24; tries++) {
      const x = (rng() * 2 - 1) * (halfX - 2);
      const z = (rng() * 2 - 1) * (halfZ - 2);
      if (isFree(x, z, margin)) return [x, z];
    }
    return null;
  };

  // Grass tufts: two crossed instanced planes, alphaTest cutout. Outdoor only.
  const grassTex = makeGrassTexture();
  const grassMat = new MeshStandardMaterial({
    map: grassTex, alphaTest: 0.4, side: DoubleSide, roughness: 0.95, metalness: 0,
  });
  disposables.push(grassTex, grassMat);
  if (!interior) {
    const tuftPositions: Array<[number, number, number]> = [];
    for (let i = 0; i < 70; i++) {
      const p = freePoint(0.5);
      if (p) tuftPositions.push([p[0], p[1], rng() * Math.PI]);
    }
    const tuftGeo = new PlaneGeometry(0.55, 0.42);
    tuftGeo.translate(0, 0.21, 0);
    for (const ry of [0, Math.PI / 2]) {
      const transforms = tuftPositions.map(([x, z, spin]) =>
        new Matrix4().compose(new Vector3(x, 0, z), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), spin + ry), new Vector3(1, 1, 1)));
      makeInstanced(group, tuftGeo, grassMat, transforms, false);
    }
  }

  // Debris / small boxes on free floor cells (cardboard offcuts indoors).
  const debrisTransforms: Matrix4[] = [];
  for (let i = 0; i < 26; i++) {
    const p = freePoint(0.4);
    if (!p) continue;
    const s = 0.18 + rng() * 0.3;
    debrisTransforms.push(new Matrix4().compose(
      new Vector3(p[0], s / 2, p[1]),
      new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), rng() * Math.PI),
      new Vector3(s, s * (0.6 + rng() * 0.6), s),
    ));
  }
  makeInstanced(group, cache.boxGeo(1, 1, 1), stdMaterial(0x8a7a5c, 0.95, 0.02, { surface: "wood" }), debrisTransforms);

  /* Puddles — client-only decals, rippled via normalMap.offset in update(). */
  const rippleBase = makeRippleNormalTexture();
  const puddleMats: MeshStandardMaterial[] = [];
  const puddleTextures: CanvasTexture[] = [];
  if (!interior) {
    for (let i = 0; i < 8; i++) {
      const p = freePoint(0.8);
      if (!p) continue;
      const tex = rippleBase.clone();
      tex.needsUpdate = true;
      tex.repeat.set(2, 2);
      tex.offset.set(rng(), rng());
      const mat = new MeshStandardMaterial({
        color: 0x8fa8b8, roughness: 0.06, metalness: 0, envMapIntensity: 1.6,
        normalMap: tex, normalScale: new Vector2(0.6, 0.6),
      });
      puddleMats.push(mat);
      puddleTextures.push(tex);
      const radius = 1.1 + rng() * 1.1;
      const puddle = new Mesh(new CircleGeometry(radius, 28), mat);
      puddle.rotation.x = -Math.PI / 2;
      puddle.position.set(p[0], 0.01, p[1]);
      puddle.receiveShadow = true;
      group.add(puddle);
    }
  }

  /* Shared dust cloud — one Points draw call, CPU wrap-around in update(). */
  const dustCount = 600;
  const dustPositions = new Float32Array(dustCount * 3);
  const dustVelocities = new Float32Array(dustCount * 3);
  for (let i = 0; i < dustCount; i++) {
    dustPositions[i * 3] = (rng() * 2 - 1) * halfX;
    dustPositions[i * 3 + 1] = 0.3 + rng() * 3.7;
    dustPositions[i * 3 + 2] = (rng() * 2 - 1) * halfZ;
    dustVelocities[i * 3] = (rng() - 0.5) * 0.25;
    dustVelocities[i * 3 + 1] = -0.02 - rng() * 0.05;
    dustVelocities[i * 3 + 2] = (rng() - 0.5) * 0.25;
  }
  const dustGeo = new BufferGeometry();
  dustGeo.setAttribute("position", new Float32BufferAttribute(dustPositions, 3));
  const dustTex = makeGlowTexture();
  const dust = new Points(dustGeo, new PointsMaterial({
    size: 0.07, sizeAttenuation: true, map: dustTex, transparent: true, opacity: 0.5,
    depthWrite: false, blending: AdditiveBlending, color: 0xffe9c0,
  }));
  dust.frustumCulled = false;
  group.add(dust);

  const unsubscribeQuality = onQualityChange((preset) => {
    const on = preset === "high" || preset === "ultra";
    for (const spot of ctx.headlightSpots) spot.visible = on;
  });

  return {
    group,
    update(dt: number): void {
      for (const [i, mat] of puddleMats.entries()) {
        const tex = mat.normalMap;
        if (tex) {
          tex.offset.x = (tex.offset.x + dt * 0.03 * (i % 2 === 0 ? 1 : -1) + 1) % 1;
          tex.offset.y = (tex.offset.y + dt * 0.02 + 1) % 1;
        }
      }
      const pos = dustGeo.getAttribute("position") as Float32BufferAttribute;
      const arr = pos.array as Float32Array;
      // Wrap with a double modulo: JS % keeps the sign, so a single
      // (v + half) % range - half sticks particles at the negative edge.
      const wrap = (v: number, half: number): number =>
        (((v + half) % (2 * half)) + 2 * half) % (2 * half) - half;
      for (let i = 0; i < dustCount; i++) {
        arr[i * 3] = wrap(arr[i * 3]! + dustVelocities[i * 3]! * dt, halfX);
        arr[i * 3 + 1] = arr[i * 3 + 1]! + dustVelocities[i * 3 + 1]! * dt;
        if (arr[i * 3 + 1]! < 0.15) arr[i * 3 + 1] = 4.0;
        arr[i * 3 + 2] = wrap(arr[i * 3 + 2]! + dustVelocities[i * 3 + 2]! * dt, halfZ);
      }
      pos.needsUpdate = true;
    },
    dispose() {
      unsubscribeQuality();
      const cached = cache.cachedGeometries();
      group.traverse((obj) => {
        if (obj instanceof InstancedMesh) obj.dispose();
        if ((obj instanceof Mesh || obj instanceof Points) && !cached.has(obj.geometry)) {
          obj.geometry.dispose();
        }
      });
      floor.material.dispose();
      cache.dispose();
      for (const mat of signMaterials) mat.dispose();
      for (const tex of signTextures) tex.dispose();
      for (const mat of puddleMats) mat.dispose();
      for (const tex of puddleTextures) tex.dispose();
      rippleBase.dispose();
      floorTex.map.dispose();
      floorTex.bumpMap.dispose();
      floorTex.roughnessMap.dispose();
      floorTex.normalMap.dispose();
      floorTex.aoMap.dispose();
      floorTex.displacementMap.dispose();
      for (const mat of ctx.localMaterials) mat.dispose();
      for (const item of disposables) item.dispose();
      glowMat.dispose();
      glowTex.dispose();
      dustTex.dispose();
      (dust.material as PointsMaterial).dispose();
      disposeMaterials();
      disposeAuthoredAssets();
    },
  };
}

/* ------------------------------------------------------------------ */
/* Sky + lighting                                                      */
/* ------------------------------------------------------------------ */

/**
 * Procedural equirect sky gradient with a sun blob derived from `sunDir`.
 * `mapping: "sphere"` uses SphereGeometry's UV convention (for the sky dome);
 * `"equirect"` uses the equirectuv convention (atan2(x, z), asin(y)) used by
 * PMREMGenerator.fromEquirectangular — so the dome blob and the IBL sun agree
 * with the DirectionalLight in both azimuth and elevation.
 */
function makeSkyTexture(width: number, height: number, sunDir: Vector3, mapping: "sphere" | "equirect"): CanvasTexture {
  const len = sunDir.length() || 1;
  const elevation = Math.asin(Math.max(-1, Math.min(1, sunDir.y / len)));
  const u = mapping === "equirect"
    ? (Math.atan2(sunDir.x, sunDir.z) / (2 * Math.PI)) + 0.5
    : (((Math.atan2(sunDir.z, -sunDir.x) / (2 * Math.PI)) % 1) + 1) % 1;
  const sx = u * width;
  const sy = (0.5 - elevation / Math.PI) * height;
  return createCanvasTexture(width, height, (ctx) => {
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, "#2f5d8f"); // zenith
    grad.addColorStop(0.45, "#7fa8cc");
    grad.addColorStop(0.72, "#d9c9a8"); // warm horizon
    grad.addColorStop(0.85, "#b8a888");
    grad.addColorStop(1, "#6b6252"); // ground haze
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
    const sun = ctx.createRadialGradient(sx, sy, 0, sx, sy, width * 0.18);
    sun.addColorStop(0, "rgba(255,244,214,1)");
    sun.addColorStop(0.25, "rgba(255,230,170,0.55)");
    sun.addColorStop(1, "rgba(255,220,150,0)");
    ctx.fillStyle = sun;
    ctx.fillRect(0, 0, width, height);
  });
}

export function createLighting(scene: Scene, interior = false): {
  dispose: () => void;
  /** Snap the (tight) shadow frustum to the camera/player XZ each frame. */
  update(focusX: number, focusZ: number): void;
} {
  // Interior maps are lit mostly by their own fixtures: the sun is dialled
  // back so the roof deck and skylight strip produce readable light shafts
  // instead of flattening the whole hall.
  const hemi = new HemisphereLight(interior ? 0x9fb2c4 : 0xcfe4f5, interior ? 0x3a3630 : 0x5a4a3a, interior ? 0.5 : 0.5);
  scene.add(hemi);

  const sunDir = new Vector3(28, 42, -18);
  const sun = new DirectionalLight(0xfff2d9, interior ? 2.2 : 3.0);
  sun.position.copy(sunDir);
  sun.castShadow = true;
  // Tight +/-30m frustum, re-centred on the camera XZ by update().
  sun.shadow.camera.left = -30;
  sun.shadow.camera.right = 30;
  sun.shadow.camera.top = 30;
  sun.shadow.camera.bottom = -30;
  sun.shadow.camera.near = 5;
  sun.shadow.camera.far = 120;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.04;
  sun.shadow.camera.updateProjectionMatrix();
  scene.add(sun);
  scene.add(sun.target);

  const applyShadowConfig = (cfg: { mapSize: number; radius: number; blurSamples: number }) => {
    sun.castShadow = cfg.mapSize > 0;
    if (cfg.mapSize <= 0 && sun.shadow.map) {
      // Disabling shadows must also release the previous shadow target.
      sun.shadow.map.dispose();
      sun.shadow.map = null;
    }
    if (cfg.mapSize > 0) {
      sun.shadow.mapSize.set(cfg.mapSize, cfg.mapSize);
      sun.shadow.radius = cfg.radius;
      sun.shadow.blurSamples = cfg.blurSamples;
      if (sun.shadow.map) {
        sun.shadow.map.dispose();
        sun.shadow.map = null;
      }
    }
  };
  applyShadowConfig(getShadowConfig());
  const unsubscribeShadow = onShadowConfigChange(applyShadowConfig);

  let focusKey = "";
  const update = (focusX: number, focusZ: number): void => {
    const fx = Math.round(focusX);
    const fz = Math.round(focusZ);
    const key = `${fx}|${fz}`;
    if (key === focusKey) return;
    focusKey = key;
    sun.position.set(fx + sunDir.x, sunDir.y, fz + sunDir.z);
    sun.target.position.set(fx, 0, fz);
    sun.target.updateMatrixWorld();
  };

  // Interior fill lights are deliberately shadowless (the sun owns the only
  // shadow map) and placed under the ceiling fittings to give the side rooms
  // a readable pool of light without a per-fixture light budget.
  // Interior: a 3x3 pool of shadowless fills aligned to the emissive ceiling
  // fitting grid in buildInteriorDressing(). Fewer than the fixture count so
  // the light budget stays flat, but enough that no room reads as black.
  const fillSpec: Array<[number, number, number, number, number, number]> = interior
    ? [
        [-18, 5.4, -18, 0xffe0b4, 34, 26], [0, 5.4, -18, 0xffe0b4, 34, 26], [18, 5.4, -18, 0xffe0b4, 34, 26],
        [-18, 5.4, 0, 0xffe6c4, 34, 26], [0, 5.8, 0, 0xdfe9f5, 30, 30], [18, 5.4, 0, 0xffe6c4, 34, 26],
        [-18, 5.4, 18, 0xffe0b4, 34, 26], [0, 5.4, 18, 0xffe0b4, 34, 26], [18, 5.4, 18, 0xffe0b4, 34, 26],
      ]
    : [[-14, 3.6, 12, 0xffe9b0, 18, 18], [18, 3.4, 18, 0xbcd8ff, 12, 14]];
  const fills = fillSpec.map(([x, y, z, color, intensity, distance]) => {
    const light = new PointLight(color, intensity, distance, 1.8);
    light.position.set(x, y, z);
    scene.add(light);
    return light;
  });

  scene.fog = new FogExp2(interior ? 0x2a2e33 : 0x9fb4c4, interior ? 0.014 : 0.008);
  scene.background = new Color(interior ? 0x2a2e33 : 0x9fb4c4);

  // Sky dome (radius inside the 300 camera far plane); fog off so the
  // gradient is not washed out by FogExp2.
  const skyTex = makeSkyTexture(1024, 512, sunDir, "sphere");
  const skyMat = new MeshBasicMaterial({ map: skyTex, side: BackSide, fog: false, depthWrite: false });
  const skyDome = new Mesh(new SphereGeometry(180, 32, 16), skyMat);
  skyDome.renderOrder = -1;
  scene.add(skyDome);

  // Environment: procedural PMREM synchronously (fallback), then replace
  // with an HDRI when it loads. A failed load keeps the procedural sky.
  let pmremTarget: { dispose: () => void } | null = null;
  let envTex: CanvasTexture | null = null;
  let hdriTex: Texture | null = null;
  let lightingDisposeGuard: (() => void) | null = null;
  const renderer = getActiveRenderer();
  const setEnvironment = (tex: CanvasTexture): void => {
    if (!renderer) return;
    const pmrem = new PMREMGenerator(renderer);
    try {
      const target = pmrem.fromEquirectangular(tex);
      pmremTarget?.dispose();
      pmremTarget = target;
      scene.environment = target.texture;
      scene.environmentIntensity = 0.45;
    } catch {
      // IBL is progressive enhancement.
    } finally {
      pmrem.dispose();
    }
  };
  if (renderer) {
    try {
      envTex = makeSkyTexture(1024, 512, sunDir, "equirect");
      envTex.mapping = EquirectangularReflectionMapping;
      setEnvironment(envTex);
    } catch {
      envTex?.dispose();
      envTex = null;
    }
    // Optional HDRI (not bundled; procedural fallback stays if absent).
    let lightingDisposed = false;
    const loader = new HDRLoader();
    void loader.loadAsync("hdri/coastal-depot.hdr").then((loaded) => {
      if (lightingDisposed) { loaded.dispose(); return; }
      try {
        hdriTex = loaded;
        hdriTex.mapping = EquirectangularReflectionMapping;
        const pmrem = new PMREMGenerator(renderer);
        const target = pmrem.fromEquirectangular(hdriTex);
        pmrem.dispose();
        pmremTarget?.dispose();
        pmremTarget = target;
        scene.environment = target.texture;
        scene.environmentIntensity = 0.45;
        if (scene.background instanceof Color && !interior) {
          scene.background = hdriTex;
          scene.backgroundIntensity = 0.7;
          scene.backgroundBlurriness = 0.15;
          skyDome.visible = false;
        }
      } catch {
        hdriTex?.dispose();
        hdriTex = null;
        // Keep procedural sky + PMREM.
      }
    }).catch(() => {
      // No HDRI asset — procedural fallback already in place.
    });
    lightingDisposeGuard = () => { lightingDisposed = true; };
  }

  return {
    update,
    dispose() {
      lightingDisposeGuard?.();
      unsubscribeShadow();
      scene.remove(hemi, sun, sun.target, ...fills, skyDome);
      skyDome.geometry.dispose();
      skyMat.dispose();
      skyTex.dispose();
      pmremTarget?.dispose();
      pmremTarget = null;
      envTex?.dispose();
      envTex = null;
      hdriTex?.dispose();
      hdriTex = null;
      if (scene.environment) scene.environment = null;
      if (scene.background instanceof Texture) scene.background = null;
    },
  };
}

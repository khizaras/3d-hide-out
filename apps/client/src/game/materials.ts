import {
  Mesh, MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial,
  CanvasTexture, Color, PlaneGeometry, RepeatWrapping, SRGBColorSpace,
  NoColorSpace, Vector2, type BoxGeometry,
} from "three";

/**
 * Procedural PBR material cache.
 *
 * Surface textures are generated deterministically (seeded RNG, no
 * Math.random) as paired colour / bump / roughness CanvasTextures. The
 * colour map stays near-neutral grey so the caller's `color` tint still
 * multiplies through, while bump/roughness carry the surface detail.
 * MeshStandardMaterial + CanvasTexture only — safe on WebGPU and WebGL 2.
 */
export type SurfaceKey =
  | "concrete" | "corrugated" | "wood" | "painted-metal" | "fabric" | "asphalt" | "glass";

export interface StdMaterialOptions {
  /** Procedural surface to generate colour/bump/roughness maps for. */
  surface?: SurfaceKey;
  /** Repeat multiplier applied to the surface maps (1 = one tile per UV span). */
  tile?: number;
  /** Explicit cache key; defaults to a key derived from all other options. */
  key?: string;
  emissive?: number;
  emissiveIntensity?: number;
  side?: 0 | 1 | 2; // FrontSide | BackSide | DoubleSide
  transparent?: boolean;
  opacity?: number;
  /** Texture anisotropy for surface maps, capped at 8 (default 8). */
  anisotropy?: number;
  /** Override the per-surface normalScale (default from SURFACE_NORMAL_SCALE). */
  normalScale?: number;
  /** Override the per-surface displacementScale; wood (crates) defaults to
   *  0.03, everything else 0 (no displacement). Floor uses makeFloorTexture. */
  displacementScale?: number;
}

export interface PhysMaterialOptions extends Omit<StdMaterialOptions, "anisotropy"> {
  /** Physical anisotropy strength 0..1 (brushed metal); distinct from texture filtering. */
  anisotropy?: number;
  anisotropyRotation?: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  /** Sheen intensity 0..1 for fabric. */
  sheen?: number;
  sheenRoughness?: number;
  sheenColor?: number;
  envMapIntensity?: number;
  /** Texture anisotropy for surface maps, capped at 8 (default 8). */
  textureAnisotropy?: number;
  // Transmission is intentionally unsupported: glass uses an opaque
  // physical material so the WebGL 2 fallback cannot break.
}

const cache = new Map<string, MeshStandardMaterial>();
const physCache = new Map<string, MeshPhysicalMaterial>();

export interface SurfaceTextureSet {
  map: CanvasTexture;
  bumpMap: CanvasTexture;
  roughnessMap: CanvasTexture;
  normalMap: CanvasTexture;
  aoMap: CanvasTexture;
  /** Present only for painted-metal / corrugated (scratches reveal bare metal). */
  metalnessMap: CanvasTexture | null;
  /** Reuses the bump canvas; only wired when displacementScale > 0. */
  displacementMap: CanvasTexture;
}

const textureCache = new Map<string, SurfaceTextureSet>();

/** Renderer-reported max anisotropy (set via setMaxAnisotropy); defaults to 8. */
let maxAnisotropy = 8;
export function setMaxAnisotropy(value: number): void {
  maxAnisotropy = Math.max(1, Math.min(8, Math.floor(value) || 1));
}
function clampAnisotropy(value: number | undefined): number {
  return Math.max(1, Math.min(8, Math.min(value ?? maxAnisotropy, maxAnisotropy) || 1));
}

/* ------------------------------------------------------------------ */
/* Deterministic RNG + value noise                                     */
/* ------------------------------------------------------------------ */

/** mulberry32 — small deterministic PRNG seeded from a string hash. */
function seededRng(seedText: string): () => number {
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

interface NoiseGrid {
  grid: number[];
  size: number; // power-of-two-ish, wrap-around
}

function makeNoiseGrid(rng: () => number, size: number): NoiseGrid {
  const grid: number[] = [];
  for (let i = 0; i < size * size; i++) grid.push(rng());
  return { grid, size };
}

function sampleNoise(grid: NoiseGrid, x: number, y: number): number {
  const { grid: g, size } = grid;
  const gx = ((x % size) + size) % size;
  const gy = ((y % size) + size) % size;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const fx = gx - x0;
  const fy = gy - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const v00 = g[y0 * size + x0] ?? 0;
  const v10 = g[y0 * size + ((x0 + 1) % size)] ?? 0;
  const v01 = g[((y0 + 1) % size) * size + x0] ?? 0;
  const v11 = g[((y0 + 1) % size) * size + ((x0 + 1) % size)] ?? 0;
  return v00 + (v10 - v00) * sx + (v01 - v00) * sy + (v00 - v10 - v01 + v11) * sx * sy;
}

/** Multi-octave value-noise heightfield in [0,1], size x size. */
function heightField(size: number, seed: string, octaves = 4): Float32Array {
  const rng = seededRng(seed);
  const grids = [makeNoiseGrid(rng, 4), makeNoiseGrid(rng, 8), makeNoiseGrid(rng, 16), makeNoiseGrid(rng, 32)];
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let v = 0;
      let amp = 0.5;
      let norm = 0;
      for (let o = 0; o < octaves && o < grids.length; o++) {
        const g = grids[o]!;
        const freq = Math.pow(2, o + 1) / size; // 1 cell per (size / 2^(o+1)) px
        v += sampleNoise(g, x * freq, y * freq) * amp;
        norm += amp;
        amp *= 0.5;
      }
      out[y * size + x] = v / norm;
    }
  }
  return out;
}

function putGrey(ctx: CanvasRenderingContext2D, x: number, y: number, v: number): void {
  const g = Math.max(0, Math.min(255, Math.round(v * 255)));
  ctx.fillStyle = `rgb(${g},${g},${g})`;
  ctx.fillRect(x, y, 1, 1);
}

function putRGB(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, g: number, b: number): void {
  ctx.fillStyle = `rgb(${Math.max(0, Math.min(255, Math.round(r)))},${Math.max(0, Math.min(255, Math.round(g)))},${Math.max(0, Math.min(255, Math.round(b)))})`;
  ctx.fillRect(x, y, 1, 1);
}

const wrapIdx = (i: number, size: number): number => ((i % size) + size) % size;

/**
 * Draw a heightfield into bump + roughness canvases, plus a tangent-space
 * normal map (3x3 Sobel, wrap-around) and an AO map from smoothed,
 * inverted height. three@0.188 aoMap reads texture channel 0, so no uv2
 * attribute is required.
 */
function drawHeightCanvases(
  height: Float32Array,
  size: number,
  roughBase: number,
  roughNoise: number,
  normalStrength = 2.2,
): { bump: HTMLCanvasElement; roughness: HTMLCanvasElement; normal: HTMLCanvasElement; ao: HTMLCanvasElement } {
  const bump = document.createElement("canvas");
  bump.width = bump.height = size;
  const bctx = bump.getContext("2d")!;
  const rough = document.createElement("canvas");
  rough.width = rough.height = size;
  const rctx = rough.getContext("2d")!;
  const normal = document.createElement("canvas");
  normal.width = normal.height = size;
  const nctx = normal.getContext("2d")!;
  const ao = document.createElement("canvas");
  ao.width = ao.height = size;
  const actx = ao.getContext("2d")!;
  const at = (x: number, y: number): number => height[wrapIdx(y, size) * size + wrapIdx(x, size)] ?? 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const h = at(x, y);
      putGrey(bctx, x, y, h);
      // Roughness stays near the top of the range so the material's
      // `roughness` property still governs the overall value.
      putGrey(rctx, x, y, roughBase + (h - 0.5) * roughNoise);
      // Sobel gradient -> tangent-space normal (OpenGL +Y convention).
      const dx =
        (at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1)) -
        (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
      const dy =
        (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1)) -
        (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1));
      const nx = -dx * normalStrength;
      // Canvas y is down but CanvasTexture.flipY flips v, so the green
      // channel takes +dy (not -dy) for correct slope shading.
      const ny = dy * normalStrength;
      const inv = 1 / Math.hypot(nx, ny, 1);
      putRGB(nctx, x, y, (nx * inv * 0.5 + 0.5) * 255, (ny * inv * 0.5 + 0.5) * 255, (inv * 0.5 + 0.5) * 255);
      // AO: 3x3 box-smoothed height — low (crevice) areas darken, peaks and
      // flat areas stay bright.
      let sum = 0;
      for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) sum += at(x + ox, y + oy);
      putGrey(actx, x, y, Math.max(0.15, Math.min(1, 0.75 + ((sum / 9) - 0.5) * 1.2)));
    }
  }
  return { bump, roughness: rough, normal, ao };
}

/** Painted-metal / corrugated metalness: paint is dull, scratches bare metal. */
function drawMetalnessCanvas(size: number, rng: () => number, base: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  putGrey(ctx, 0, 0, base);
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = "rgba(235,235,235,0.9)";
  ctx.lineWidth = 1;
  for (let i = 0; i < 34; i++) {
    const x = rng() * size, y = rng() * size, a = rng() * Math.PI, len = 12 + rng() * 50;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
    ctx.stroke();
  }
  return canvas;
}

/* ------------------------------------------------------------------ */
/* Surface painters: colour canvas from the shared heightfield        */
/* ------------------------------------------------------------------ */

type Painter = (ctx: CanvasRenderingContext2D, height: Float32Array, size: number, rng: () => number) => void;

function paintBase(ctx: CanvasRenderingContext2D, height: Float32Array, size: number, lo: number, hi: number): void {
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const h = height[y * size + x] ?? 0.5;
      putGrey(ctx, x, y, lo + (hi - lo) * h);
    }
  }
}

function hairlineCracks(ctx: CanvasRenderingContext2D, size: number, rng: () => number, count: number): void {
  ctx.strokeStyle = "rgba(30,32,36,0.5)";
  ctx.lineWidth = 1;
  for (let c = 0; c < count; c++) {
    let x = rng() * size;
    let y = rng() * size;
    let angle = rng() * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    const steps = 12 + Math.floor(rng() * 18);
    for (let s = 0; s < steps; s++) {
      angle += (rng() - 0.5) * 0.9;
      x += Math.cos(angle) * (6 + rng() * 8);
      y += Math.sin(angle) * (6 + rng() * 8);
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}

const painters: Record<SurfaceKey, Painter> = {
  concrete(ctx, height, size, rng) {
    paintBase(ctx, height, size, 0.72, 0.88);
    // Weathering blotches.
    for (let i = 0; i < 14; i++) {
      const x = rng() * size, y = rng() * size, r = 30 + rng() * 70;
      const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, "rgba(70,72,76,0.16)");
      grad.addColorStop(1, "rgba(70,72,76,0)");
      ctx.fillStyle = grad;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
    hairlineCracks(ctx, size, rng, 4);
    // Control joints.
    ctx.strokeStyle = "rgba(45,47,50,0.6)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(size / 2, 0); ctx.lineTo(size / 2, size);
    ctx.moveTo(0, size / 2); ctx.lineTo(size, size / 2);
    ctx.stroke();
  },
  corrugated(ctx, height, size, rng) {
    paintBase(ctx, height, size, 0.66, 0.88);
    // Vertical ribs: bright crests, dark troughs, repeated every 32px.
    for (let x = 0; x < size; x += 32) {
      const grad = ctx.createLinearGradient(x, 0, x + 32, 0);
      grad.addColorStop(0, "rgba(40,42,46,0.28)");
      grad.addColorStop(0.35, "rgba(255,255,255,0.12)");
      grad.addColorStop(0.5, "rgba(255,255,255,0.18)");
      grad.addColorStop(0.65, "rgba(255,255,255,0.12)");
      grad.addColorStop(1, "rgba(40,42,46,0.28)");
      ctx.fillStyle = grad;
      ctx.fillRect(x, 0, 32, size);
    }
    // Rust streaks near the bottom edge.
    for (let i = 0; i < 6; i++) {
      const x = rng() * size;
      const grad = ctx.createLinearGradient(x, size * 0.75, x, size);
      grad.addColorStop(0, "rgba(90,60,40,0)");
      grad.addColorStop(1, "rgba(90,60,40,0.18)");
      ctx.fillStyle = grad;
      ctx.fillRect(x, size * 0.75, 4 + rng() * 8, size * 0.25);
    }
  },
  wood(ctx, height, size, rng) {
    paintBase(ctx, height, size, 0.68, 0.86);
    // Horizontal grain: stretched streaks.
    for (let i = 0; i < 90; i++) {
      const y = rng() * size;
      ctx.strokeStyle = rng() > 0.5 ? "rgba(80,55,30,0.14)" : "rgba(230,205,165,0.12)";
      ctx.lineWidth = 1 + rng() * 2;
      ctx.beginPath();
      ctx.moveTo(-4, y);
      ctx.bezierCurveTo(size * 0.3, y + (rng() - 0.5) * 8, size * 0.7, y + (rng() - 0.5) * 8, size + 4, y + (rng() - 0.5) * 6);
      ctx.stroke();
    }
    // Plank gaps every 64px.
    ctx.fillStyle = "rgba(35,24,14,0.75)";
    for (let y = 0; y <= size; y += 64) ctx.fillRect(0, y, size, 2);
    // Knots.
    for (let i = 0; i < 4; i++) {
      const x = rng() * size, y = rng() * size;
      ctx.strokeStyle = "rgba(60,40,20,0.5)";
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.ellipse(x, y, 6, 4, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.ellipse(x, y, 3, 2, 0, 0, Math.PI * 2); ctx.stroke();
    }
    // Edge wear: lighter top edge, darker grime along plank gaps.
    ctx.fillStyle = "rgba(232,210,168,0.20)";
    ctx.fillRect(0, 0, size, 2);
    ctx.fillStyle = "rgba(20,12,6,0.35)";
    for (let y = 0; y <= size; y += 64) ctx.fillRect(0, y + 2, size, 1);
  },
  "painted-metal"(ctx, height, size, rng) {
    paintBase(ctx, height, size, 0.72, 0.88);
    for (let i = 0; i < 10; i++) {
      const x = rng() * size, y = rng() * size, r = 20 + rng() * 60;
      const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, "rgba(120,124,130,0.12)");
      grad.addColorStop(1, "rgba(120,124,130,0)");
      ctx.fillStyle = grad;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
    // Fine scratches.
    ctx.strokeStyle = "rgba(240,242,245,0.18)";
    ctx.lineWidth = 1;
    for (let i = 0; i < 26; i++) {
      const x = rng() * size, y = rng() * size, a = rng() * Math.PI, len = 10 + rng() * 40;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
      ctx.stroke();
    }
    // Rust bleed from fasteners/edges and worn bright edges (paint chipped).
    for (let i = 0; i < 8; i++) {
      const x = rng() * size, y0 = rng() * size * 0.6;
      const grad = ctx.createLinearGradient(x, y0, x, Math.min(size, y0 + 40 + rng() * 90));
      grad.addColorStop(0, "rgba(122,72,40,0.28)");
      grad.addColorStop(1, "rgba(122,72,40,0)");
      ctx.fillStyle = grad;
      ctx.fillRect(x, y0, 3 + rng() * 6, Math.min(size, y0 + 40 + rng() * 90) - y0);
    }
    ctx.fillStyle = "rgba(235,238,242,0.14)";
    ctx.fillRect(0, 0, size, 2);
    ctx.fillRect(0, size - 2, size, 2);
    ctx.fillRect(0, 0, 2, size);
    ctx.fillRect(size - 2, 0, 2, size);
  },
  fabric(ctx, height, size, rng) {
    paintBase(ctx, height, size, 0.68, 0.85);
    // Weave: alternating 4px checks.
    for (let y = 0; y < size; y += 4) {
      for (let x = 0; x < size; x += 4) {
        if (((x + y) / 4) % 2 === 0) {
          ctx.fillStyle = "rgba(255,255,255,0.05)";
          ctx.fillRect(x, y, 4, 4);
        } else {
          ctx.fillStyle = "rgba(0,0,0,0.05)";
          ctx.fillRect(x, y, 4, 4);
        }
      }
    }
    void rng;
  },
  asphalt(ctx, height, size, rng) {
    paintBase(ctx, height, size, 0.42, 0.62);
    for (let i = 0; i < 6000; i++) {
      const g = 90 + Math.floor(rng() * 55);
      ctx.fillStyle = `rgb(${g},${g + 1},${g + 4})`;
      ctx.fillRect(rng() * size, rng() * size, 2, 2);
    }
    for (let i = 0; i < 8; i++) {
      const x = rng() * size, y = rng() * size, r = 25 + rng() * 55;
      const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, "rgba(30,31,34,0.22)");
      grad.addColorStop(1, "rgba(30,31,34,0)");
      ctx.fillStyle = grad;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
    hairlineCracks(ctx, size, rng, 3);
  },
  glass(ctx, height, size, rng) {
    paintBase(ctx, height, size, 0.78, 0.86);
    // Barely-visible streaks; roughness map stays low via callers.
    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    ctx.lineWidth = 6;
    for (let i = 0; i < 4; i++) {
      const y = rng() * size;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(size, y + (rng() - 0.5) * 20); ctx.stroke();
    }
  },
};

const SURFACE_SIZE = 512;

/**
 * Texture resolution override, driven by the quality preset before the map
 * is built. Textures are generated once per session and cached, so changing
 * this mid-match has no effect until the next load — that is deliberate:
 * regenerating every heightfield on the fly would itself cause a hitch.
 */
let surfaceSize = SURFACE_SIZE;

export function setTextureResolution(px: number): void {
  const clamped = Math.max(64, Math.min(2048, Math.round(px)));
  if (clamped === surfaceSize) return;
  surfaceSize = clamped;
  // Resolution changed, so previously cached sets are stale.
  textureCache.clear();
}

export function getTextureResolution(): number {
  return surfaceSize;
}
const SURFACE_BUMP_SCALE: Record<SurfaceKey, number> = {
  concrete: 0.03, corrugated: 0.06, wood: 0.03, "painted-metal": 0.015,
  fabric: 0.02, asphalt: 0.025, glass: 0.005,
};
const SURFACE_NORMAL_SCALE: Record<SurfaceKey, number> = {
  concrete: 1.0, corrugated: 1.6, wood: 0.9, "painted-metal": 0.6,
  fabric: 0.5, asphalt: 0.8, glass: 0.1,
};
const SURFACE_DISPLACEMENT_SCALE: Record<SurfaceKey, number> = {
  // Displacement only for crate-like wood; 0 elsewhere (walls stay flat).
  concrete: 0, corrugated: 0, wood: 0.03, "painted-metal": 0,
  fabric: 0, asphalt: 0, glass: 0,
};

function surfaceTextures(surface: SurfaceKey, tile: number, anisotropy?: number): SurfaceTextureSet {
  const aniso = clampAnisotropy(anisotropy);
  const key = `${surface}:${tile}:${aniso}:${surfaceSize}`;
  const cached = textureCache.get(key);
  if (cached) return cached;
  const size = surfaceSize;
  const rng = seededRng(`surface:${surface}`);
  const height = heightField(size, `surface:${surface}`, 4);
  // Corrugation dominates the heightfield for its bump response.
  if (surface === "corrugated") {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const rib = 0.5 + 0.5 * Math.sin(((x % 32) / 32) * Math.PI * 2);
        height[y * size + x] = (height[y * size + x] ?? 0.5) * 0.25 + rib * 0.75;
      }
    }
  }
  const colorCanvas = document.createElement("canvas");
  colorCanvas.width = colorCanvas.height = size;
  const cctx = colorCanvas.getContext("2d")!;
  painters[surface](cctx, height, size, rng);

  const { bump, roughness, normal, ao } = drawHeightCanvases(height, size, 0.9, 0.12);

  const tex = (canvas: HTMLCanvasElement, srgb: boolean): CanvasTexture => {
    const t = new CanvasTexture(canvas);
    t.wrapS = t.wrapT = RepeatWrapping;
    t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
    t.repeat.set(tile, tile);
    t.anisotropy = aniso;
    return t;
  };
  const map = tex(colorCanvas, true);
  const bumpMap = tex(bump, false);
  const roughnessMap = tex(roughness, false);
  const normalMap = tex(normal, false);
  const aoMap = tex(ao, false);
  const displacementMap = tex(bump, false); // reuses the bump canvas
  const metalnessMap = surface === "painted-metal" || surface === "corrugated"
    ? tex(drawMetalnessCanvas(size, seededRng(`metalness:${surface}`), 0.42), false)
    : null;

  const set: SurfaceTextureSet = { map, bumpMap, roughnessMap, normalMap, aoMap, metalnessMap, displacementMap };
  textureCache.set(key, set);
  return set;
}

/** Shared surface wiring for stdMaterial / physMaterial params objects. */
function applySurfaceParams<P extends object>(
  params: P,
  opts: { surface?: SurfaceKey; tile?: number; anisotropy?: number; normalScale?: number; displacementScale?: number },
): void {
  if (!opts.surface) return;
  const set = surfaceTextures(opts.surface, opts.tile ?? 1, opts.anisotropy);
  const p = params as Record<string, unknown>;
  p.map = set.map;
  p.bumpMap = set.bumpMap;
  p.bumpScale = SURFACE_BUMP_SCALE[opts.surface];
  p.roughnessMap = set.roughnessMap;
  p.normalMap = set.normalMap;
  const ns = opts.normalScale ?? SURFACE_NORMAL_SCALE[opts.surface];
  p.normalScale = new Vector2(ns, ns);
  p.aoMap = set.aoMap;
  p.aoMapIntensity = 0.4;
  const disp = opts.displacementScale ?? SURFACE_DISPLACEMENT_SCALE[opts.surface];
  if (disp > 0) {
    p.displacementMap = set.displacementMap;
    p.displacementScale = disp;
  }
  if (set.metalnessMap) p.metalnessMap = set.metalnessMap;
}

export function stdMaterial(
  color: number,
  roughness = 0.85,
  metalness = 0.05,
  optsOrKey?: StdMaterialOptions | string,
): MeshStandardMaterial {
  const opts: StdMaterialOptions = typeof optsOrKey === "string" ? { key: optsOrKey } : (optsOrKey ?? {});
  const tile = opts.tile ?? 1;
  // Derived key includes every flag that changes the built material, so
  // emissive/transparent/opacity/side variants never collide.
  const k = opts.key ?? [
    "std", color, roughness, metalness, opts.surface ?? "", tile,
    opts.emissive ?? "", opts.emissiveIntensity ?? "", opts.side ?? "",
    opts.transparent ?? "", opts.opacity ?? "", opts.anisotropy ?? "",
    opts.normalScale ?? "", opts.displacementScale ?? "",
  ].join(":");
  let mat = cache.get(k);
  if (!mat) {
    const params: ConstructorParameters<typeof MeshStandardMaterial>[0] = {
      color, roughness, metalness,
    };
    applySurfaceParams(params, { ...opts, tile });
    if (opts.emissive !== undefined) params.emissive = opts.emissive;
    if (opts.emissiveIntensity !== undefined) params.emissiveIntensity = opts.emissiveIntensity;
    if (opts.side !== undefined) params.side = opts.side;
    if (opts.transparent !== undefined) params.transparent = opts.transparent;
    if (opts.opacity !== undefined) params.opacity = opts.opacity;
    mat = new MeshStandardMaterial(params);
    cache.set(k, mat);
  }
  return mat;
}

/** Cached plain tint (no surface maps) — routes through the stdMaterial cache. */
export function tintedMaterial(color: number, roughness = 0.85, metalness = 0.05): MeshStandardMaterial {
  return stdMaterial(color, roughness, metalness);
}

/* ------------------------------------------------------------------ */
/* Physical materials (clearcoat / anisotropy / sheen / opaque glass) */
/* ------------------------------------------------------------------ */

export function physMaterial(
  color: number,
  roughness = 0.85,
  metalness = 0.05,
  opts?: PhysMaterialOptions,
): MeshPhysicalMaterial {
  const tile = opts?.tile ?? 1;
  const k = opts?.key ?? [
    "phys", color, roughness, metalness, opts?.surface ?? "", tile,
    opts?.emissive ?? "", opts?.emissiveIntensity ?? "", opts?.side ?? "",
    opts?.transparent ?? "", opts?.opacity ?? "", opts?.anisotropy ?? "",
    opts?.anisotropyRotation ?? "", opts?.clearcoat ?? "", opts?.clearcoatRoughness ?? "",
    opts?.sheen ?? "", opts?.sheenRoughness ?? "", opts?.sheenColor ?? "",
    opts?.envMapIntensity ?? "", opts?.textureAnisotropy ?? "",
    opts?.normalScale ?? "", opts?.displacementScale ?? "",
  ].join(":");
  let mat = physCache.get(k);
  if (!mat) {
    const params: ConstructorParameters<typeof MeshPhysicalMaterial>[0] = {
      color, roughness, metalness,
    };
    if (opts?.surface) {
      applySurfaceParams(params, {
        surface: opts.surface, tile, anisotropy: opts.textureAnisotropy,
        normalScale: opts.normalScale, displacementScale: opts.displacementScale,
      });
    }
    if (opts?.emissive !== undefined) params.emissive = opts.emissive;
    if (opts?.emissiveIntensity !== undefined) params.emissiveIntensity = opts.emissiveIntensity;
    if (opts?.side !== undefined) params.side = opts.side;
    if (opts?.transparent !== undefined) params.transparent = opts.transparent;
    if (opts?.opacity !== undefined) params.opacity = opts.opacity;
    if (opts?.clearcoat !== undefined) params.clearcoat = opts.clearcoat;
    if (opts?.clearcoatRoughness !== undefined) params.clearcoatRoughness = opts.clearcoatRoughness;
    if (opts?.anisotropy !== undefined) params.anisotropy = opts.anisotropy;
    if (opts?.anisotropyRotation !== undefined) params.anisotropyRotation = opts.anisotropyRotation;
    if (opts?.sheen !== undefined) params.sheen = opts.sheen;
    if (opts?.sheenRoughness !== undefined) params.sheenRoughness = opts.sheenRoughness;
    if (opts?.sheenColor !== undefined) params.sheenColor = opts.sheenColor;
    if (opts?.envMapIntensity !== undefined) params.envMapIntensity = opts.envMapIntensity;
    mat = new MeshPhysicalMaterial(params);
    physCache.set(k, mat);
  }
  return mat;
}

/** Vehicle / container paint: hard clearcoat over a painted-metal base. */
export function paintMaterial(color: number, opts: PhysMaterialOptions = {}): MeshPhysicalMaterial {
  return physMaterial(color, 0.35, 0.55, {
    surface: "painted-metal", tile: 1, clearcoat: 1.0, clearcoatRoughness: 0.08, envMapIntensity: 1.1, ...opts,
  });
}

/** Brushed painted metal: directional anisotropy, no clearcoat. */
export function brushedMetalMaterial(color: number, opts: PhysMaterialOptions = {}): MeshPhysicalMaterial {
  return physMaterial(color, 0.45, 0.7, {
    surface: "painted-metal", tile: 1, anisotropy: 0.8, anisotropyRotation: 0, ...opts,
  });
}

/** Fabric with a soft sheen layer. */
export function fabricPhysicalMaterial(color: number, opts: PhysMaterialOptions = {}): MeshPhysicalMaterial {
  return physMaterial(color, 0.95, 0, {
    surface: "fabric", tile: 1, sheen: 0.6, sheenRoughness: 0.6, sheenColor: color, ...opts,
  });
}

/**
 * Opaque physical glass (no transmission): reads as reflective glass via
 * low roughness, high envMapIntensity and a clearcoat, on WebGPU and
 * WebGL 2 alike.
 */
export function physicalGlassMaterial(color = 0x1a242e, opts: PhysMaterialOptions = {}): MeshPhysicalMaterial {
  return physMaterial(color, 0.08, 0, {
    surface: "glass", tile: 1, clearcoat: 1.0, clearcoatRoughness: 0.05, envMapIntensity: 1.6, ...opts,
  });
}

/** Scale BoxGeometry UVs so one texture tile covers 2m, face-specifically. */
export function scaleBoxUVs(geo: BoxGeometry, w: number, h: number, d: number): void {
  const uv = geo.attributes.uv!;
  const arr = uv.array as unknown as number[];
  // BoxGeometry face order: +x, -x, +y, -y, +z, -z — each 4 vertices.
  const faceScales: Array<[number, number]> = [
    [d / 2, h / 2], [d / 2, h / 2],
    [w / 2, d / 2], [w / 2, d / 2],
    [w / 2, h / 2], [w / 2, h / 2],
  ];
  for (let f = 0; f < 6; f++) {
    const [su, sv] = faceScales[f]!;
    for (let v = 0; v < 4; v++) {
      const i = (f * 4 + v) * 2;
      arr[i] = (arr[i] ?? 0) * su;
      arr[i + 1] = (arr[i + 1] ?? 0) * sv;
    }
  }
  uv.needsUpdate = true;
}

/** One-shot canvas texture helper shared by scene/props generators. */
export function createCanvasTexture(
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D, width: number, height: number) => void,
  colorSpace: string = SRGBColorSpace,
): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  draw(ctx, width, height);
  const tex = new CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = RepeatWrapping;
  tex.colorSpace = colorSpace as never;
  return tex;
}

export interface FloorTextures {
  map: CanvasTexture;
  bumpMap: CanvasTexture;
  roughnessMap: CanvasTexture;
  normalMap: CanvasTexture;
  aoMap: CanvasTexture;
  /** Reuses the bump canvas; wire with displacementScale 0.02-0.05. */
  displacementMap: CanvasTexture;
}

/**
 * 1024px asphalt/concrete yard floor: multi-scale value noise, darker stain
 * blobs, hairline cracks, scuffs and worn joints. One tile covers 4m of
 * world, so repeat = planeSize / 4 (17.5 for the 70m plane).
 */
export function makeFloorTexture(planeSize = 70, anisotropy = 8): FloorTextures {
  const aniso = clampAnisotropy(anisotropy);
  // The floor covers 4 m per tile at 2× the surface resolution.
  const size = Math.min(2048, surfaceSize * 2);
  const rng = seededRng("floor:coastal-depot");
  const height = heightField(size, "floor:coastal-depot", 4);

  const colorCanvas = document.createElement("canvas");
  colorCanvas.width = colorCanvas.height = size;
  const ctx = colorCanvas.getContext("2d")!;
  paintBase(ctx, height, size, 0.42, 0.6);
  for (let i = 0; i < 9000; i++) {
    const g = 90 + Math.floor(rng() * 55);
    ctx.fillStyle = `rgb(${g},${g + 1},${g + 4})`;
    ctx.fillRect(rng() * size, rng() * size, 2, 2);
  }
  // Darker stain blobs.
  for (let i = 0; i < 26; i++) {
    const x = rng() * size, y = rng() * size, r = 30 + rng() * 110;
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, "rgba(32,33,36,0.28)");
    grad.addColorStop(1, "rgba(32,33,36,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // Oily sheen patches (lighter, smoother).
  for (let i = 0; i < 8; i++) {
    const x = rng() * size, y = rng() * size, r = 20 + rng() * 45;
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, "rgba(190,195,200,0.10)");
    grad.addColorStop(1, "rgba(190,195,200,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  hairlineCracks(ctx, size, rng, 7);
  // Scuffs: short light arcs.
  ctx.strokeStyle = "rgba(200,204,208,0.16)";
  ctx.lineWidth = 1.5;
  for (let i = 0; i < 40; i++) {
    const x = rng() * size, y = rng() * size, len = 8 + rng() * 30, a = rng() * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
    ctx.stroke();
  }
  // Worn joints: dark groove with a lighter worn centre line, 4 per tile.
  for (let i = 0; i <= 4; i++) {
    const p = (i * size) / 4;
    ctx.fillStyle = "rgba(38,40,44,0.65)";
    ctx.fillRect(p - 2, 0, 4, size);
    ctx.fillRect(0, p - 2, size, 4);
    ctx.fillStyle = "rgba(180,184,188,0.18)";
    ctx.fillRect(p - 0.5, 0, 1, size);
    ctx.fillRect(0, p - 0.5, size, 1);
  }

  const { bump, normal, ao } = drawHeightCanvases(height, size, 0.92, 0.1);
  // FBM roughness: dusty matte concrete (~0.88) blending into glossy oil
  // stains and damp patches (~0.18) where the FBM field is high. This is
  // what sells wet vs dry ground under the sun.
  const roughCanvas = document.createElement("canvas");
  roughCanvas.width = roughCanvas.height = size;
  const rctx = roughCanvas.getContext("2d")!;
  const fbm = heightField(size, "floor-rough:coastal-depot", 5);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const v = fbm[y * size + x] ?? 0.5;
      const t = Math.max(0, Math.min(1, (v - 0.58) / 0.14));
      const smooth = t * t * (3 - 2 * t);
      const r = 0.88 + (0.18 - 0.88) * smooth + ((height[y * size + x] ?? 0.5) - 0.5) * 0.04;
      putGrey(rctx, x, y, Math.max(0.05, Math.min(1, r)));
    }
  }
  const repeat = planeSize / 4;
  const tex = (canvas: HTMLCanvasElement, srgb: boolean): CanvasTexture => {
    const t = new CanvasTexture(canvas);
    t.wrapS = t.wrapT = RepeatWrapping;
    t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
    t.repeat.set(repeat, repeat);
    t.anisotropy = aniso;
    return t;
  };
  return {
    map: tex(colorCanvas, true),
    bumpMap: tex(bump, false),
    roughnessMap: tex(roughCanvas, false),
    normalMap: tex(normal, false),
    aoMap: tex(ao, false),
    displacementMap: tex(bump, false),
  };
}

/* ------------------------------------------------------------------ */
/* Contact shadows (fake AO discs under obstacles/props)              */
/* ------------------------------------------------------------------ */

let contactShadowTexture: CanvasTexture | null = null;
const contactShadowMaterials = new Map<number, MeshBasicMaterial>();

export function createContactShadowTexture(): CanvasTexture {
  if (contactShadowTexture) return contactShadowTexture;
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, "rgba(0,0,0,0.55)");
  grad.addColorStop(0.6, "rgba(0,0,0,0.28)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = NoColorSpace;
  contactShadowTexture = tex;
  return tex;
}

export function contactShadowMaterial(opacity = 1): MeshBasicMaterial {
  let mat = contactShadowMaterials.get(opacity);
  if (!mat) {
    mat = new MeshBasicMaterial({
      map: createContactShadowTexture(), transparent: true, opacity,
      depthWrite: false,
    });
    contactShadowMaterials.set(opacity, mat);
  }
  return mat;
}

/** Flat radial-gradient shadow disc, laid just above y=0 under a base. */
export function makeContactShadow(radius: number, opacity = 1, y = 0.01): Mesh {
  const mesh = new Mesh(new PlaneGeometry(radius * 2, radius * 2), contactShadowMaterial(opacity));
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = y;
  mesh.renderOrder = 1;
  mesh.receiveShadow = false;
  return mesh;
}

export function disposeMaterials(): void {
  for (const mat of cache.values()) mat.dispose();
  cache.clear();
  for (const mat of physCache.values()) mat.dispose();
  physCache.clear();
  for (const set of textureCache.values()) {
    set.map.dispose();
    set.bumpMap.dispose();
    set.roughnessMap.dispose();
    set.normalMap.dispose();
    set.aoMap.dispose();
    set.displacementMap.dispose();
    set.metalnessMap?.dispose();
  }
  textureCache.clear();
  for (const mat of contactShadowMaterials.values()) mat.dispose();
  contactShadowMaterials.clear();
  contactShadowTexture?.dispose();
  contactShadowTexture = null;
}

export function colorLerp(a: number, b: number, t: number): number {
  const ca = new Color(a);
  const cb = new Color(b);
  ca.lerp(cb, t);
  return ca.getHex();
}


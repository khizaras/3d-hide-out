import type { QualityPreset } from "./renderer.js";

/**
 * Frame-time and GPU-resource probe.
 *
 * Two frame metrics are tracked deliberately and labelled separately,
 * because on WebGPU they measure different things:
 *
 *  - `frameMs` (pacing)  — wall-clock delta between successive frames. This
 *    is what the player *feels*, and it includes GPU work that finished
 *    before the next frame was due. This is the metric the adaptive
 *    downgrade reacts to.
 *  - `cpuMs` (submit)    — CPU time spent inside our render call. WebGPU
 *    batches work into a command encoder, so a low `cpuMs` with a high
 *    `frameMs` means the GPU, not the main thread, is the bottleneck.
 *
 * Memory counters come from `renderer.info.memory`, which in three 0.188
 * tracks real byte sizes (not object counts), so `textureMb` is an actual
 * GPU-resident estimate rather than a guess.
 */

export interface PerfSnapshot {
  fps: number;
  /** Median frame pacing over the recent window (ms). */
  frameP50: number;
  /** 95th-percentile frame pacing — the metric adaptive quality uses. */
  frameP95: number;
  /** Worst frame in the window (ms) — surfaces hitches. */
  frameWorst: number;
  /** CPU time spent submitting the last frame (ms). */
  cpuMs: number;
  drawCalls: number;
  triangles: number;
  points: number;
  geometries: number;
  textures: number;
  textureMb: number;
  programs: number;
  renderTargets: number;
  gpuMemoryMb: number;
  quality: QualityPreset;
  /** True once adaptive quality has downgraded below the user's choice. */
  autoScaled: boolean;
}

/** Number of frames retained for percentile maths (~2 s at 60 fps). */
const WINDOW = 120;

/**
 * Percentile of an ascending-sorted sample array using nearest-rank.
 * Returns 0 for an empty window so callers never divide by nothing.
 */
export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const clamped = Math.min(1, Math.max(0, p));
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil(clamped * sorted.length) - 1));
  return sorted[rank] ?? 0;
}

/**
 * Frame-time ring buffer. Fixed-size array, no allocation per frame.
 */
export class FrameTimeWindow {
  private samples: number[] = [];
  private last = 0;
  private hasPrev = false;

  /** Feed a raw timestamp; returns the delta in ms, or null until a pair exists. */
  note(nowMs: number): number | null {
    const prev = this.last;
    this.last = nowMs;
    // A boolean guard, not `prev === 0`: a real timestamp can legitimately be 0.
    if (!this.hasPrev) { this.hasPrev = true; return null; }
    const dt = nowMs - prev;
    // Ignore tab-switch gaps: a 30 s delta is not a frame.
    if (dt <= 0 || dt > 1000) return null;
    this.samples.push(dt);
    if (this.samples.length > WINDOW) this.samples.shift();
    return dt;
  }

  reset(): void {
    this.samples = [];
    this.last = 0;
    this.hasPrev = false;
  }

  get size(): number {
    return this.samples.length;
  }

  stats(): { p50: number; p95: number; worst: number; fps: number } {
    if (this.samples.length === 0) return { p50: 0, p95: 0, worst: 0, fps: 0 };
    const sorted = [...this.samples].sort((a, b) => a - b);
    const p50 = percentile(sorted, 0.5);
    const p95 = percentile(sorted, 0.95);
    const worst = sorted[sorted.length - 1] ?? 0;
    const mean = sorted.reduce((a, b) => a + b, 0) / sorted.length;
    return { p50, p95, worst, fps: mean > 0 ? Math.round(1000 / mean) : 0 };
  }
}

const PRESET_ORDER: QualityPreset[] = ["low", "medium", "high", "ultra"];

export function lowerPreset(preset: QualityPreset): QualityPreset | null {
  const i = PRESET_ORDER.indexOf(preset);
  return i > 0 ? PRESET_ORDER[i - 1] ?? null : null;
}

export interface AdaptiveOptions {
  /** p95 above this (ms) counts as "struggling". */
  degradeMs: number;
  /** Seconds of sustained struggle before downgrading once. */
  sustainSeconds: number;
  /** Seconds to wait after a downgrade before allowing another. */
  cooldownSeconds: number;
  /** Maximum downgrades from the user's chosen preset. */
  maxSteps: number;
}

export const DEFAULT_ADAPTIVE: AdaptiveOptions = {
  degradeMs: 20,   // sustained sub-50 fps
  sustainSeconds: 2,
  cooldownSeconds: 4,
  maxSteps: 2,
};

/**
 * Adaptive quality. Downgrades one preset at a time while frame pacing
 * stays over budget, never upgrades back on its own (upgrading risks an
 * oscillation where the game flickers between presets). The user's own
 * quality change resets the counter via `reset()`.
 */
export class AdaptiveQuality {
  private steps = 0;
  private struggleSince = 0;
  private lastChangeMs = -Infinity;

  constructor(
    private readonly options: AdaptiveOptions = DEFAULT_ADAPTIVE,
    private readonly nowMs: () => number = () => performance.now(),
  ) {}

  /** @returns the preset to switch to, or null to leave quality alone. */
  note(p95Ms: number, current: QualityPreset): QualityPreset | null {
    const now = this.nowMs();
    if (this.steps >= this.options.maxSteps) return null;
    if (now - this.lastChangeMs < this.options.cooldownSeconds * 1000) return null;

    if (p95Ms > this.options.degradeMs) {
      if (this.struggleSince === 0) this.struggleSince = now;
      if ((now - this.struggleSince) / 1000 < this.options.sustainSeconds) return null;
      const next = lowerPreset(current);
      if (!next) return null;
      this.steps++;
      this.struggleSince = 0;
      this.lastChangeMs = now;
      return next;
    }

    this.struggleSince = 0;
    return null;
  }

  reset(): void {
    this.steps = 0;
    this.struggleSince = 0;
    this.lastChangeMs = -Infinity;
  }

  get downgrades(): number {
    return this.steps;
  }
}

/** Minimal shape we read off the renderer, so this module stays testable. */
export interface RendererInfoLike {
  render: { drawCalls: number; triangles: number; points: number };
  memory: {
    geometries: number;
    textures: number;
    texturesSize: number;
    programs: number;
    renderTargets: number;
    total: number;
  };
}

export function readRendererInfo(renderer: unknown): RendererInfoLike | null {
  const info = (renderer as { info?: RendererInfoLike } | null)?.info;
  if (!info || !info.render || !info.memory) return null;
  return info;
}

const MB = 1024 * 1024;

export function gpuMemoryMb(renderer: unknown): { textureMb: number; totalMb: number } {
  const info = readRendererInfo(renderer);
  if (!info) return { textureMb: 0, totalMb: 0 };
  return {
    textureMb: info.memory.texturesSize / MB,
    totalMb: info.memory.total / MB,
  };
}

export function formatMb(value: number): string {
  return value >= 1024 ? `${(value / 1024).toFixed(2)} GB` : `${value.toFixed(0)} MB`;
}
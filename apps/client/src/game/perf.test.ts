import { describe, expect, it } from "vitest";
import type { QualityPreset } from "./renderer.js";
import {
  AdaptiveQuality, DEFAULT_ADAPTIVE, FrameTimeWindow, formatMb, gpuMemoryMb,
  lowerPreset, percentile, readRendererInfo,
} from "./perf.js";

describe("percentile", () => {
  it("uses nearest-rank and clamps out-of-range p", () => {
    const sorted = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(percentile(sorted, 0.5)).toBe(5);
    expect(percentile(sorted, 0.95)).toBe(10);
    expect(percentile(sorted, 0)).toBe(1);
    expect(percentile(sorted, 1)).toBe(10);
    expect(percentile([], 0.5)).toBe(0);
  });
});

describe("FrameTimeWindow", () => {
  it("ignores the first sample (no previous timestamp)", () => {
    const w = new FrameTimeWindow();
    expect(w.note(1000)).toBeNull();
    expect(w.size).toBe(0);
  });

  it("records deltas and computes p50/p95/worst/fps", () => {
    const w = new FrameTimeWindow();
    w.note(0);
    // 60 frames at ~16.7 ms, then one hitch.
    for (let i = 1; i <= 60; i++) w.note(i * 16.7);
    w.note(60 * 16.7 + 80);
    const s = w.stats();
    expect(s.worst).toBeCloseTo(80, 0);
    expect(s.p50).toBeGreaterThan(10);
    expect(s.p50).toBeLessThan(20);
    expect(s.fps).toBeGreaterThan(40);
  });

  it("drops tab-switch gaps instead of counting them as frames", () => {
    const w = new FrameTimeWindow();
    w.note(0);
    w.note(16);
    w.note(30_000); // tab was backgrounded
    w.note(30_016);
    expect(w.size).toBe(2);
    expect(w.stats().worst).toBeLessThan(20);
  });

  it("caps the retained window", () => {
    const w = new FrameTimeWindow();
    w.note(0);
    for (let i = 1; i <= 400; i++) w.note(i * 16);
    expect(w.size).toBe(120);
  });

  it("reports zeros on an empty window", () => {
    expect(new FrameTimeWindow().stats()).toEqual({ p50: 0, p95: 0, worst: 0, fps: 0 });
  });
});

describe("lowerPreset", () => {
  it("walks down the ladder and stops at low", () => {
    expect(lowerPreset("ultra")).toBe("high");
    expect(lowerPreset("high")).toBe("medium");
    expect(lowerPreset("medium")).toBe("low");
    expect(lowerPreset("low")).toBeNull();
  });
});

/**
 * Drives AdaptiveQuality the way GameRuntime does: the probe is fed a p95,
 * and whatever preset it returns becomes the new current preset. Timing
 * assertions live here rather than being hand-computed at each call site.
 */
class QualityRig {
  private t = 0;
  current: QualityPreset = "high";
  applied: QualityPreset[] = [];
  readonly probe: AdaptiveQuality;

  constructor() {
    this.probe = new AdaptiveQuality(DEFAULT_ADAPTIVE, () => this.t);
  }

  /** Advance 100 ms per step, applying every downgrade the probe requests. */
  step(steps: number, p95: number): void {
    for (let i = 0; i < steps; i++) {
      this.t += 100;
      const next = this.probe.note(p95, this.current);
      if (next) { this.applied.push(next); this.current = next; }
    }
  }

  /** Simulate the player picking a preset in Settings. */
  choose(preset: QualityPreset): void {
    this.current = preset;
    this.probe.reset();
  }
}

describe("AdaptiveQuality", () => {
  it("does not downgrade while frame pacing is within budget", () => {
    const rig = new QualityRig();
    rig.step(200, 12);
    expect(rig.applied).toEqual([]);
    expect(rig.probe.downgrades).toBe(0);
  });

  it("downgrades only after the struggle is sustained", () => {
    const rig = new QualityRig();
    rig.step(19, 30); // 1.9 s — under the 2 s sustain threshold
    expect(rig.applied).toEqual([]);
    rig.step(3, 30); // crosses 2 s
    expect(rig.applied).toEqual(["medium"]);
  });

  it("walks the whole ladder while still struggling, then stops", () => {
    const rig = new QualityRig();
    rig.choose("ultra");
    rig.step(400, 30); // 40 s of struggle
    expect(rig.applied).toEqual(["high", "medium"]); // maxSteps = 2
    expect(rig.probe.downgrades).toBe(2);
  });

  it("spaces downgrades by the cooldown", () => {
    const rig = new QualityRig();
    rig.step(21, 30);
    expect(rig.applied).toEqual(["medium"]);
    // Immediately after a downgrade the cooldown blocks a second one.
    rig.step(5, 30);
    expect(rig.applied).toEqual(["medium"]);
    // Once cooldown (4 s) plus sustain (2 s) elapse, the next step lands.
    rig.step(70, 30);
    expect(rig.applied).toEqual(["medium", "low"]);
  });

  it("stops at the bottom of the ladder", () => {
    const rig = new QualityRig();
    rig.step(400, 30);
    expect(rig.current).toBe("low");
    expect(rig.probe.downgrades).toBe(2);
    rig.step(100, 30);
    expect(rig.current).toBe("low");
  });

  it("restarts the struggle timer when pacing returns to budget", () => {
    const rig = new QualityRig();
    rig.step(15, 30); // 1.5 s of struggle
    rig.step(15, 10); // recovery clears the timer
    rig.step(15, 30); // only 1.5 s since the restart
    expect(rig.applied).toEqual([]);
    rig.step(6, 30); // now past 2 s
    expect(rig.applied).toEqual(["medium"]);
  });

  it("a manual quality change re-enables downgrades", () => {
    const rig = new QualityRig();
    rig.step(300, 30);
    expect(rig.probe.downgrades).toBe(2);
    expect(rig.applied).toEqual(["medium", "low"]);

    rig.choose("ultra"); // player raises quality again
    expect(rig.probe.downgrades).toBe(0);
    rig.step(21, 30);
    expect(rig.applied).toEqual(["medium", "low", "high"]);
  });
});

describe("renderer info readers", () => {
  const fake = {
    info: {
      render: { drawCalls: 42, triangles: 1000, points: 7 },
      memory: {
        geometries: 90, textures: 30,
        texturesSize: 3 * 1024 * 1024, programs: 12,
        renderTargets: 4, total: 8 * 1024 * 1024,
      },
    },
  };

  it("returns null for renderers without info", () => {
    expect(readRendererInfo(null)).toBeNull();
    expect(readRendererInfo({})).toBeNull();
    expect(readRendererInfo({ info: {} })).toBeNull();
  });

  it("converts byte counters to megabytes", () => {
    const mem = gpuMemoryMb(fake);
    expect(mem.textureMb).toBeCloseTo(3, 5);
    expect(mem.totalMb).toBeCloseTo(8, 5);
    expect(gpuMemoryMb(null)).toEqual({ textureMb: 0, totalMb: 0 });
  });

  it("formats sizes readably", () => {
    expect(formatMb(512)).toBe("512 MB");
    expect(formatMb(2048)).toBe("2.00 GB");
  });
});
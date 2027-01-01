/**
 * Phase 2 Step 4 loader-hardening checks (headless — no window, no GPU).
 *
 * Covers the latent getLoader() ordering bug: a loader cached before the
 * active renderer exists used to ship without KTX2 configuration, so later
 * KTX2 textures threw "KTX2Loader: Missing initialization with
 * .detectSupport(renderer)". The cache must now stay empty until a renderer
 * exists, rebuild when the renderer is replaced, and clear on dispose.
 */
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ renderer: null as unknown }));

vi.mock("../renderer.js", () => ({
  getActiveRenderer: () => state.renderer,
}));

// Extend the real manifest maps with seam-only fixtures so the D7 lookup
// order (label override -> length buckets -> kind-only -> null) is covered
// beyond the two shipped seed kinds.
vi.mock("@hideout/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@hideout/shared")>();
  return {
    ...actual,
    AUTHORED_OBSTACLES: {
      ...actual.AUTHORED_OBSTACLES,
      wall: {
        kind: "wall",
        file: "wall_default/wall_8k.gltf",
        fit: { width: 8, height: 4, depth: 0.4 },
        license: { name: "test wall", license: "original", source: "repo:apps/client" },
        lengthBuckets: [
          { minLength: 0, maxLength: 6, file: "wall_short/wall_4k.gltf" },
          { minLength: 6, file: "wall_long/wall_8k.gltf" },
        ],
      },
    },
    AUTHORED_OBSTACLE_LABELS: {
      ...actual.AUTHORED_OBSTACLE_LABELS,
      "wh-corridor-bridge": {
        kind: "dock",
        file: "bridge/bridge.gltf",
        fit: { width: 7, height: 0.4, depth: 3.2 },
        pivotY: 2,
        license: { name: "test bridge", license: "original", source: "repo:apps/client" },
      },
      // Step 6: a shelf/pallet that DOES have a manifest entry must fall back
      // to the per-obstacle path even though its kind is bucket-eligible.
      "depot-pallet-x": {
        kind: "pallet",
        file: "pallet_special/pallet.gltf",
        fit: { width: 1.2, height: 0.15, depth: 1 },
        license: { name: "test pallet", license: "original", source: "repo:apps/client" },
      },
    },
  };
});

import {
  authoredAssetsEnabled,
  disposeAuthoredAssets,
  getLoader,
  hasCachedLoader,
  resolveObstaclePath,
  resolveObstacleTemplate,
} from "./gltf.js";
import type { Aabb } from "@hideout/shared";

/** Minimal fake satisfying KTX2Loader.detectSupport's WebGPU branch. */
const fakeRenderer = (tag: number) => ({
  isWebGPURenderer: true,
  hasFeature: (_f: string) => tag !== 0,
});

describe("authored asset loader hardening", () => {
  it("keeps the default (procedural) path off without window", () => {
    // Vitest runs in the node environment: typeof window === "undefined".
    expect(typeof window).toBe("undefined");
    expect(authoredAssetsEnabled()).toBe(false);
  });

  it("does not cache a loader before the renderer exists", async () => {
    state.renderer = null;
    expect(hasCachedLoader()).toBe(false);
    const a = await getLoader();
    const b = await getLoader();
    // Uncached pre-init: each call gets a fresh loader, cache stays empty.
    expect(hasCachedLoader()).toBe(false);
    expect(a).not.toBe(b);
    // No renderer => no KTX2 configuration possible on this loader.
    expect(a.ktx2Loader).toBeNull();
  });

  it("caches once a renderer exists and rebuilds when it is replaced", async () => {
    const r1 = fakeRenderer(1);
    state.renderer = r1;
    const first = await getLoader();
    // The whole point of the ordering fix: a cached loader built WITH a
    // renderer carries KTX2 detection instead of throwing at texture load.
    expect(first.ktx2Loader).not.toBeNull();
    expect(hasCachedLoader()).toBe(true);
    const second = await getLoader();
    expect(second).toBe(first); // cached while the same renderer is active

    // Renderer replaced (e.g. gallery teardown -> new game renderer): the
    // stale cached loader must not be reused.
    const r2 = fakeRenderer(1);
    state.renderer = r2;
    const third = await getLoader();
    expect(third).not.toBe(first);
    expect(hasCachedLoader()).toBe(true);

    disposeAuthoredAssets();
    expect(hasCachedLoader()).toBe(false);
    // Idempotent dispose across repeated callers (scene + gallery teardown).
    expect(() => disposeAuthoredAssets()).not.toThrow();
    expect(() => disposeAuthoredAssets()).not.toThrow();

    state.renderer = null;
  });
});

describe("resolveObstacleTemplate (Step 5 D7 lookup order)", () => {
  const ob = (over: Partial<Aabb> & Pick<Aabb, "kind">): Aabb => ({
    x: 0, z: 0, hx: 1, hz: 1, height: 1, color: 0xffffff, solid: true, ...over,
  });

  it("resolves a kind-only entry and fits per-obstacle dims (pivot on floor)", () => {
    const r = resolveObstacleTemplate(ob({ kind: "crate", hx: 1.1, hz: 0.9, height: 1.2, label: "yard-crate-1" }));
    expect(r).not.toBeNull();
    expect(r!.url).toBe("assets/obstacles/../props/wooden_military_crate/wooden_military_crate_1k.gltf");
    expect(r!.fit).toEqual({ width: 2.2, height: 1.2, depth: 1.8, pivotY: 0 });
  });

  it("returns null when the kind has no entry (silent procedural fallback)", () => {
    expect(resolveObstacleTemplate(ob({ kind: "table" }))).toBeNull();
  });

  it("prefers the label override over the kind entry", () => {
    const r = resolveObstacleTemplate(
      ob({ kind: "dock", hx: 3.5, hz: 1.6, height: 2.4, base: 2.0, label: "wh-corridor-bridge" }),
    );
    expect(r).not.toBeNull();
    expect(r!.key).toBe("bridge/bridge.gltf");
    // Base-aware fit: deck spans base..height with the pivot at `base`.
    expect(r!.fit.width).toBe(7);
    expect(r!.fit.depth).toBe(3.2);
    expect(r!.fit.height).toBeCloseTo(0.4, 10); // 2.4 - 2.0
    expect(r!.fit.pivotY).toBe(2);
  });

  it("picks the longest matching length bucket by max(hx*2, hz*2)", () => {
    const short = resolveObstacleTemplate(ob({ kind: "wall", hx: 2, hz: 0.2, height: 4, label: "w-short" }));
    expect(short!.key).toBe("wall_short/wall_4k.gltf");
    const long = resolveObstacleTemplate(ob({ kind: "wall", hx: 5, hz: 0.2, height: 4, label: "w-long" }));
    expect(long!.key).toBe("wall_long/wall_8k.gltf");
  });
});

describe("resolveObstaclePath (Step 6 claim: instanced vs per-obstacle)", () => {
  const ob = (over: Partial<Aabb> & Pick<Aabb, "kind">): Aabb => ({
    x: 0, z: 0, hx: 1, hz: 1, height: 1, color: 0xffffff, solid: true, ...over,
  });

  it("claims bucket-eligible kinds with no manifest entry (shelf, pallet)", () => {
    expect(resolveObstaclePath(ob({ kind: "shelf", label: "wh-shelf-a" }))).toBe("instanced");
    expect(resolveObstaclePath(ob({ kind: "pallet", label: "depot-pallet-y" }))).toBe("instanced");
  });

  it("keeps manifest-covered kinds on the per-obstacle path (crate, barrel)", () => {
    // The shipped seed manifest has crate + barrel entries, so their authored
    // swap seam owns them and the instancing pre-pass must not claim them.
    expect(resolveObstaclePath(ob({ kind: "crate", label: "yard-crate-1" }))).toBe("perObstacle");
    expect(resolveObstaclePath(ob({ kind: "barrel", label: "yard-barrel-1" }))).toBe("perObstacle");
  });

  it("does not claim kinds outside the instanced set, even with a template", () => {
    // "wall" has the mocked kind entry but is not bucket-eligible.
    expect(resolveObstaclePath(ob({ kind: "wall", label: "w-long" }))).toBe("perObstacle");
    expect(resolveObstaclePath(ob({ kind: "table", label: "table-1" }))).toBe("perObstacle");
  });

  it("falls back to per-obstacle for elevated or ramped obstacles", () => {
    expect(resolveObstaclePath(ob({ kind: "shelf", base: 2, label: "wh-shelf-up" }))).toBe("perObstacle");
    expect(resolveObstaclePath(ob({ kind: "pallet", ramp: true, label: "depot-pallet-r" }))).toBe("perObstacle");
  });

  it("falls back to per-obstacle when a label override provides a template", () => {
    // pallet is bucket-eligible, but the mocked label override resolves.
    expect(resolveObstaclePath(ob({ kind: "pallet", label: "depot-pallet-x" }))).toBe("perObstacle");
  });
});
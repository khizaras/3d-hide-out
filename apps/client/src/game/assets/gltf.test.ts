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

import {
  authoredAssetsEnabled,
  disposeAuthoredAssets,
  getLoader,
  hasCachedLoader,
} from "./gltf.js";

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
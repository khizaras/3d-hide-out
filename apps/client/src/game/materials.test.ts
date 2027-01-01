import { describe, expect, it } from "vitest";
import { physMaterial, stdMaterial, tintedMaterial } from "./materials.js";

describe("material cache key isolation", () => {
  it("distinguishes emissive, transparency, side and opacity variants", () => {
    const base = stdMaterial(0xff0000, 0.8, 0.1);
    const emissive = stdMaterial(0xff0000, 0.8, 0.1, { emissive: 0xffc36b, emissiveIntensity: 2.0 });
    const emissiveDim = stdMaterial(0xff0000, 0.8, 0.1, { emissive: 0xffc36b, emissiveIntensity: 0.5 });
    const transparent = stdMaterial(0xff0000, 0.8, 0.1, { transparent: true, opacity: 0.5 });
    const opaqueHalf = stdMaterial(0xff0000, 0.8, 0.1, { opacity: 0.5 });
    const doubleSided = stdMaterial(0xff0000, 0.8, 0.1, { side: 2 });
    const all = [base, emissive, emissiveDim, transparent, opaqueHalf, doubleSided];
    expect(new Set(all).size).toBe(all.length);
    expect(emissive.emissiveIntensity).toBe(2.0);
    expect(emissiveDim.emissiveIntensity).toBe(0.5);
    expect(base.emissiveIntensity).toBe(1);
    expect(transparent.transparent).toBe(true);
    expect(transparent.opacity).toBe(0.5);
    expect(opaqueHalf.transparent).toBe(false);
    expect(doubleSided.side).toBe(2);
  });

  it("returns the same cached instance for identical requests", () => {
    expect(stdMaterial(0x00ff00, 0.5, 0.2)).toBe(stdMaterial(0x00ff00, 0.5, 0.2));
    // tintedMaterial routes through the same cache.
    expect(tintedMaterial(0x0000ff, 0.5, 0.2)).toBe(stdMaterial(0x0000ff, 0.5, 0.2));
  });

  it("keeps physical variants isolated from standard ones and each other", () => {
    const paint = physMaterial(0x3366aa, 0.35, 0.55, { clearcoat: 1.0, clearcoatRoughness: 0.08 });
    const brushed = physMaterial(0x3366aa, 0.35, 0.55, { anisotropy: 0.8 });
    const std = stdMaterial(0x3366aa, 0.35, 0.55);
    expect(paint).not.toBe(brushed);
    expect(paint).not.toBe(std);
    expect(paint.clearcoat).toBe(1.0);
    expect(brushed.clearcoat).toBe(0);
    expect(brushed.anisotropy).toBe(0.8);
    expect(physMaterial(0x3366aa, 0.35, 0.55, { clearcoat: 1.0, clearcoatRoughness: 0.08 })).toBe(paint);
  });
});

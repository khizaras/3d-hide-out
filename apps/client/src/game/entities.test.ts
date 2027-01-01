import { Group } from "three";
import { describe, expect, it } from "vitest";
import type { SnapshotEntity } from "@hideout/shared";
import { EntityRenderer, buildHunterMesh } from "./entities.js";
import { applyPropIdle } from "./props.js";

const hunter = (x: number, t: number): SnapshotEntity => ({
  id: "h1", kind: "hunter", name: "Hunter", isBot: false,
  x, y: 0, z: 0, yaw: 0.5, alive: true,
});

describe("buildHunterMesh", () => {
  it("exposes shoulder/hip pivot groups alongside body, head and helmet", () => {
    const mesh = buildHunterMesh(false);
    const rig = mesh.userData.hunterRig as { torso: Group; armL: Group; armR: Group; legL: Group; legR: Group };
    expect(rig.torso.children).toHaveLength(3);
    for (const pivot of [rig.armL, rig.armR, rig.legL, rig.legR]) {
      expect(pivot.children).toHaveLength(1);
      expect(pivot.children[0]).toBeInstanceOf(Object); // limb mesh
    }
    expect(rig.armL.position.x).toBeLessThan(0);
    expect(rig.armR.position.x).toBeGreaterThan(0);
    expect(rig.legL.position.y).toBeLessThan(rig.armL.position.y);
  });
});

describe("EntityRenderer gait", () => {
  it("swings limbs and bobs the torso when the interpolated position moves", () => {
    const renderer = new EntityRenderer(new Group());
    renderer.update([hunter(0, 1000)], "self", 1000);
    renderer.render(1000);
    renderer.update([hunter(2, 1050)], "self", 1050);
    renderer.render(1100); // renderTime == latest.t -> alpha 1
    const group = (renderer as unknown as { pool: Map<string, { group: Group }> }).pool.get("h1")!.group;
    expect(group.position.x).toBeCloseTo(2);
    expect(group.rotation.y).toBeCloseTo(0.5);
    const rig = group.userData.hunterRig as { torso: Group; armL: Group; armR: Group; legL: Group; legR: Group };
    // Legs swing opposite, arms counter-swing.
    expect(rig.legL.rotation.x).not.toBeCloseTo(0);
    expect(rig.legR.rotation.x).toBeCloseTo(-rig.legL.rotation.x);
    expect(rig.armL.rotation.x).toBeCloseTo(-rig.legL.rotation.x * 0.85);
    expect(rig.torso.position.y).toBeGreaterThanOrEqual(0);
  });

  it("leaves limbs neutral while stationary", () => {
    const renderer = new EntityRenderer(new Group());
    renderer.update([hunter(0, 1000)], "self", 1000);
    renderer.render(1000);
    renderer.render(1050);
    const group = (renderer as unknown as { pool: Map<string, { group: Group }> }).pool.get("h1")!.group;
    const rig = group.userData.hunterRig as { torso: Group; armL: Group; armR: Group; legL: Group; legR: Group };
    expect(rig.legL.rotation.x).toBe(0);
    expect(rig.armR.rotation.x).toBe(0);
    expect(rig.torso.position.y).toBe(0);
  });
});

describe("prop idle hooks", () => {
  // Building full prop meshes needs DOM canvas textures (stdMaterial
  // surface maps), unavailable in the node test env, so exercise the
  // elapsed-time sway function with the plant/lamp userData configs the
  // builders set on their "idle" pivots. Only plant and lamp builders
  // create an "idle" pivot; every other template stays static.
  it("is a pure, bounded function of elapsed time", () => {
    const leaves = new Group();
    leaves.userData.idle = { fx: 0.9, fz: 1.3, ax: 0.02, az: 0.035, phase: 0 };
    applyPropIdle(leaves, 0.7);
    expect(leaves.rotation.z).not.toBeCloseTo(0);
    expect(Math.abs(leaves.rotation.x)).toBeLessThanOrEqual(0.02);
    expect(Math.abs(leaves.rotation.z)).toBeLessThanOrEqual(0.035);
    const again = leaves.rotation.z;
    applyPropIdle(leaves, 0.7);
    expect(leaves.rotation.z).toBe(again);

    const shade = new Group();
    shade.userData.idle = { fx: 0.8, fz: 1.1, ax: 0.012, az: 0.018, phase: 1.7 };
    applyPropIdle(shade, 0.7);
    expect(Math.abs(shade.rotation.x)).toBeLessThanOrEqual(0.012);
    expect(Math.abs(shade.rotation.z)).toBeLessThanOrEqual(0.018);
  });
});

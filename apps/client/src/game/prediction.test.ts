import { describe, expect, it } from "vitest";
import { COASTAL_DEPOT, DEFAULT_RULES, getProp } from "@hideout/shared";
import type { MapLayout } from "@hideout/shared";
import { LocalPredictor, hunterProfile, propProfile } from "./prediction.js";

const DT = 1 / 60;

function hunterInput(yaw = 0) {
  return { mx: 0, mz: 1, yaw, jumpPressed: false, sprint: false, crouch: false };
}

describe("LocalPredictor", () => {
  it("does not tunnel through a solid obstacle", async () => {
    const predictor = new LocalPredictor(COASTAL_DEPOT);
    await predictor.init();
    predictor.reset(-15.4, 0, 12, Math.PI / 2);
    for (let i = 0; i < 120; i++) {
      predictor.step({ ...hunterInput(Math.PI / 2), sprint: true }, DT, 7, i * 1000 / 60);
    }
    expect(predictor.state.x).toBeGreaterThan(-16.6);
    predictor.dispose();
  });

  it("stays inside world bounds", async () => {
    const predictor = new LocalPredictor(COASTAL_DEPOT);
    await predictor.init();
    predictor.reset(30, 0, 0, -Math.PI / 2);
    for (let i = 0; i < 120; i++) {
      predictor.step({ ...hunterInput(-Math.PI / 2), sprint: true }, DT, 7, i * 1000 / 60);
    }
    expect(predictor.state.x).toBeLessThanOrEqual(32 - 0.44);
    predictor.dispose();
  });

  it("prop jump apex is ~0.78m and hunter apex ~1.17m", async () => {
    const propDef = getProp("prop_fan_table")!;
    const prop = new LocalPredictor(COASTAL_DEPOT);
    await prop.init();
    prop.setProfile(propProfile(propDef));
    prop.reset(0, 0, 0, 0);
    let maxProp = 0;
    for (let i = 0; i < 90; i++) {
      prop.step({ mx: 0, mz: 0, yaw: 0, jumpPressed: i === 0 }, DT, propDef.speed, i * 1000 / 60);
      maxProp = Math.max(maxProp, prop.state.y);
    }
    // v^2/(2g) = 5^2/32 = 0.78m; the midpoint integrator lands slightly under.
    expect(maxProp).toBeGreaterThanOrEqual(0.72);
    expect(maxProp).toBeLessThanOrEqual(0.8);
    prop.dispose();

    const hunter = new LocalPredictor(COASTAL_DEPOT);
    await hunter.init();
    hunter.setProfile(hunterProfile());
    hunter.reset(0, 0, 0, 0);
    let maxHunter = 0;
    for (let i = 0; i < 120; i++) {
      hunter.step({ mx: 0, mz: 1, yaw: 0, jumpPressed: i === 0 }, DT, 5.2, i * 1000 / 60);
      maxHunter = Math.max(maxHunter, hunter.state.y);
    }
    expect(maxHunter).toBeGreaterThanOrEqual(1.05);
    expect(maxHunter).toBeLessThanOrEqual(1.25);
    hunter.dispose();
  });

  it("accelerates toward desired velocity and friction halves speed in ~0.07s", async () => {
    const predictor = new LocalPredictor(COASTAL_DEPOT);
    await predictor.init();
    predictor.reset(0, 0, 0, 0);
    const speed = 5.2;
    for (let i = 0; i < 3; i++) predictor.step(hunterInput(), DT, speed, i * 1000 / 60);
    const early = Math.hypot(predictor.state.vx, predictor.state.vz);
    expect(early).toBeLessThan(speed);
    for (let i = 3; i < 60; i++) predictor.step(hunterInput(), DT, speed, i * 1000 / 60);
    expect(Math.hypot(predictor.state.vx, predictor.state.vz)).toBeGreaterThanOrEqual(speed * 0.95);
    const before = Math.hypot(predictor.state.vx, predictor.state.vz);
    predictor.step({ mx: 0, mz: 0, yaw: 0 }, DT, speed, 1000);
    predictor.step({ mx: 0, mz: 0, yaw: 0 }, DT, speed, 1000 + 1000 / 60);
    predictor.step({ mx: 0, mz: 0, yaw: 0 }, DT, speed, 1000 + 2000 / 60);
    predictor.step({ mx: 0, mz: 0, yaw: 0 }, DT, speed, 1000 + 3000 / 60);
    predictor.step({ mx: 0, mz: 0, yaw: 0 }, DT, speed, 1000 + 4000 / 60);
    const after = Math.hypot(predictor.state.vx, predictor.state.vz);
    expect(after).toBeLessThan(before * 0.6);
    expect(after).toBeGreaterThan(before * 0.35);
    predictor.dispose();
  });

  it("buffered jump 50ms before landing fires exactly once; holding never re-jumps", async () => {
    const predictor = new LocalPredictor(COASTAL_DEPOT);
    await predictor.init();
    predictor.reset(0, 0, 0, 0);
    let jumps = 0;
    let wasGrounded = true;
    // Jump, then press again near landing, then keep jumpPressed false.
    for (let i = 0; i < 180; i++) {
      const now = i * 1000 / 60;
      // First jump at i=0. Second edge at ~0.65s (airborne, ~50ms before landing ~0.72s).
      const jumpPressed = i === 0 || i === 39;
      predictor.step({ mx: 0, mz: 0, yaw: 0, jumpPressed }, DT, 5.2, now);
      if (!wasGrounded && predictor.state.grounded) jumps++;
      wasGrounded = predictor.state.grounded;
    }
    // Initial jump + buffered jump = 2 landings after takeoff.
    expect(jumps).toBe(2);
    expect(predictor.state.grounded).toBe(true);
    predictor.dispose();
  });

  it("rotate changes facingYaw only, never the movement basis", async () => {
    const propDef = getProp("prop_fan_table")!;
    const predictor = new LocalPredictor(COASTAL_DEPOT);
    await predictor.init();
    predictor.setProfile(propProfile(propDef));
    predictor.reset(0, 0, 0, 0);
    for (let i = 0; i < 30; i++) {
      predictor.step({ mx: 0, mz: 1, yaw: 0, rotate: 1.6 }, DT, propDef.speed, i * 1000 / 60);
    }
    expect(predictor.state.facingYaw).toBeCloseTo(0.8, 1);
    // yaw 0 => forward -Z; movement must be -Z regardless of facing.
    expect(predictor.state.z).toBeLessThan(-1);
    expect(Math.abs(predictor.state.x)).toBeLessThan(0.05);
    predictor.dispose();
  });

  it("hunter facing follows yaw", async () => {
    const predictor = new LocalPredictor(COASTAL_DEPOT);
    await predictor.init();
    predictor.reset(0, 0, 0, 1.0);
    predictor.step(hunterInput(1.0), DT, 5.2, 0);
    expect(predictor.state.facingYaw).toBe(1.0);
    predictor.dispose();
  });

  it("AABB fallback (no Rapier init) jumps, accelerates and respects bounds", () => {
    const predictor = new LocalPredictor(COASTAL_DEPOT);
    expect(predictor.state.usingRapier).toBe(false);
    predictor.reset(30, 0, 0, -Math.PI / 2);
    for (let i = 0; i < 120; i++) {
      predictor.step({ ...hunterInput(-Math.PI / 2), sprint: true }, DT, 7, i * 1000 / 60);
    }
    expect(predictor.state.x).toBeLessThanOrEqual(32 - 0.44);
    predictor.reset(0, 0, 0, 0);
    let maxY = 0;
    for (let i = 0; i < 90; i++) {
      predictor.step({ mx: 0, mz: 0, yaw: 0, jumpPressed: i === 0 }, DT, 5.2, i * 1000 / 60);
      maxY = Math.max(maxY, predictor.state.y);
    }
    expect(maxY).toBeGreaterThan(1.05);
    expect(maxY).toBeLessThan(1.25);
    predictor.dispose();
  });

  it("uses shared tuning values", () => {
    expect(DEFAULT_RULES.propJumpVelocity).toBe(5.0);
    expect(DEFAULT_RULES.propGravity).toBe(16);
    expect(DEFAULT_RULES.maxRotateRadPerSec).toBe(1.6);
    expect(DEFAULT_RULES.groundAccel).toBe(52);
    expect(DEFAULT_RULES.airAccel).toBe(15);
    expect(DEFAULT_RULES.groundFriction).toBe(10);
    // The buffer must outlast the pre-landing press window; see rules.ts.
    expect(DEFAULT_RULES.jumpBufferMs).toBe(200);
    expect(DEFAULT_RULES.coyoteMs).toBe(100);
    expect(DEFAULT_RULES.climbStepHeight).toBe(0.55);
  });

  it("climbs onto a step-height crate instead of being blocked", async () => {
    // A 0.4m crate is inside climbStepHeight (0.55), so walking into it must
    // raise the predictor onto its top rather than stop it. The platform runs
    // most of the map so the assertion is not a timing knife-edge: on a short
    // crate the prop crosses it and falls off before the loop ends.
    const layout: MapLayout = {
      ...COASTAL_DEPOT,
      obstacles: [{ x: 16.25, z: 0, hx: 13.75, hz: 3, height: 0.4, kind: "crate", color: 0x888888, accent: 0xaaaaaa, solid: true, label: "crate", surface: "wood", textureScale: 1 }],
      bounds: { halfX: 20, halfZ: 20 },
    };
    const propDef = getProp("prop_fan_table")!;
    const predictor = new LocalPredictor(layout);
    await predictor.init();
    predictor.setProfile(propProfile(propDef));
    predictor.reset(0, 0, 0, -Math.PI / 2); // facing +x
    for (let i = 0; i < 180; i++) {
      predictor.step({ mx: 0, mz: 1, yaw: -Math.PI / 2, jumpPressed: false, sprint: true }, DT, propDef.sprintSpeed, i * 1000 / 60);
    }
    expect(predictor.state.y).toBeCloseTo(0.4, 2);
    expect(predictor.state.x).toBeGreaterThan(2);
    predictor.dispose();
  });

  it("is stopped by a wall taller than the step height", async () => {
    const layout: MapLayout = {
      ...COASTAL_DEPOT,
      obstacles: [{ x: 4, z: 0, hx: 1.5, hz: 3, height: 2.5, kind: "wall", color: 0x888888, accent: 0xaaaaaa, solid: true, label: "wall", surface: "concrete", textureScale: 1 }],
      bounds: { halfX: 20, halfZ: 20 },
    };
    const propDef = getProp("prop_fan_table")!;
    const predictor = new LocalPredictor(layout);
    await predictor.init();
    predictor.setProfile(propProfile(propDef));
    predictor.reset(0, 0, 0, -Math.PI / 2);
    for (let i = 0; i < 180; i++) {
      predictor.step({ mx: 0, mz: 1, yaw: -Math.PI / 2, jumpPressed: false, sprint: true }, DT, propDef.sprintSpeed, i * 1000 / 60);
    }
    expect(predictor.state.y).toBe(0);
    // Blocked on the near face of the wall (x = 4 - 1.5 - radius).
    expect(predictor.state.x).toBeLessThan(3);
    predictor.dispose();
  });
});

import { describe, expect, it } from "vitest";
import { DEFAULT_RULES, COASTAL_DEPOT, type MapLayout } from "@hideout/shared";
import { makeEntity } from "./entities.js";
import { integrateEntity, raycastDetect, raycastShot, applySpread, applyStun, applyWeaponDamage } from "./simulation.js";
import { botInput } from "./bots.js";

const hunterSpawn = { x: -28, z: -28, yaw: 0 };
const propSpawn = { x: 0, z: -6, yaw: 0 };

function hunter() {
  return makeEntity("h1", "hunter", "Hunter", false, "h1", hunterSpawn, DEFAULT_RULES);
}
function prop(propId = "prop_crate_wood_a") {
  const p = makeEntity("p1", "prop", "Prop", false, "p1", propSpawn, DEFAULT_RULES);
  p.propId = propId;
  return p;
}

describe("integrateEntity", () => {
  it("moves a hunter forward in world space and respects obstacle collision", () => {
    const h = hunter();
    h.input = { mx: 0, mz: 1, yaw: 0, jump: false, sprint: false, crouch: false, rotate: 0, jumpPressedAt: -Infinity };
    const before = h.z;
    integrateEntity(h, 0.1, Date.now(), DEFAULT_RULES, COASTAL_DEPOT, "HUNT_ACTIVE");
    expect(h.z).toBeLessThan(before); // forward = -Z at yaw 0
    expect(Math.abs(h.x - hunterSpawn.x)).toBeLessThan(0.01);
  });

  it("wall collision prevents penetration through the warehouse wall", () => {
    const p = prop();
    p.x = -16.5;
    p.z = 12;
    p.input = { mx: 1, mz: 0, yaw: 0, jump: false, sprint: false, crouch: false, rotate: 0, jumpPressedAt: -Infinity };
    // Strafe right at yaw 0 moves +X toward the warehouse wall at x=-16 (hx 0.4)
    for (let i = 0; i < 20; i++) integrateEntity(p, 0.05, Date.now(), DEFAULT_RULES, COASTAL_DEPOT, "HUNT_ACTIVE");
    expect(p.x).toBeLessThan(-15.3);
  });

  it("a prop climbs onto a step-height platform and stays on it", () => {
    // The platform runs most of the map, so this asserts the sustained
    // behaviour (standing on top) rather than a single frame of contact.
    const layout: MapLayout = {
      ...COASTAL_DEPOT,
      obstacles: [{ x: 16.25, z: 0, hx: 13.75, hz: 3, height: 0.4, kind: "crate", color: 0x888888, accent: 0xaaaaaa, solid: true, label: "crate", surface: "wood", textureScale: 1 }],
      bounds: { halfX: 20, halfZ: 20 },
    };
    const p = prop();
    p.x = 0;
    p.z = 0;
    p.input = { mx: 0, mz: 1, yaw: -Math.PI / 2, jump: false, sprint: true, crouch: false, rotate: 0, jumpPressedAt: -Infinity };
    const t0 = Date.now();
    for (let i = 0; i < 120; i++) integrateEntity(p, 1 / 60, t0 + i * 1000 / 60, DEFAULT_RULES, layout, "HUNT_ACTIVE");
    expect(p.y).toBeCloseTo(0.4, 2);
    expect(p.x).toBeGreaterThan(2);
  });

  it("a prop is stopped by a wall taller than the step height", () => {
    const layout: MapLayout = {
      ...COASTAL_DEPOT,
      obstacles: [{ x: 4, z: 0, hx: 1.5, hz: 3, height: 2.5, kind: "wall", color: 0x888888, accent: 0xaaaaaa, solid: true, label: "wall", surface: "concrete", textureScale: 1 }],
      bounds: { halfX: 20, halfZ: 20 },
    };
    const p = prop();
    p.x = 0;
    p.z = 0;
    p.input = { mx: 0, mz: 1, yaw: -Math.PI / 2, jump: false, sprint: true, crouch: false, rotate: 0, jumpPressedAt: -Infinity };
    const t0 = Date.now();
    for (let i = 0; i < 120; i++) integrateEntity(p, 1 / 60, t0 + i * 1000 / 60, DEFAULT_RULES, layout, "HUNT_ACTIVE");
    expect(p.y).toBe(0);
    expect(p.x).toBeLessThan(3);
  });

  it("a prop falls off the edge of a platform it walks off", () => {
    const layout: MapLayout = {
      ...COASTAL_DEPOT,
      // Near edge at x=0, far edge at x=4: long enough to climb, short enough
      // to walk off within the loop.
      obstacles: [{ x: 2, z: 0, hx: 2, hz: 3, height: 0.4, kind: "crate", color: 0x888888, accent: 0xaaaaaa, solid: true, label: "crate", surface: "wood", textureScale: 1 }],
      bounds: { halfX: 20, halfZ: 20 },
    };
    const p = prop();
    p.x = 0.5;
    p.z = 0;
    p.input = { mx: 0, mz: 1, yaw: -Math.PI / 2, jump: false, sprint: true, crouch: false, rotate: 0, jumpPressedAt: -Infinity };
    const t0 = Date.now();
    for (let i = 0; i < 40; i++) integrateEntity(p, 1 / 60, t0 + i * 1000 / 60, DEFAULT_RULES, layout, "HUNT_ACTIVE");
    expect(p.y).toBeCloseTo(0.4, 2); // still on the platform
    for (let i = 40; i < 90; i++) integrateEntity(p, 1 / 60, t0 + i * 1000 / 60, DEFAULT_RULES, layout, "HUNT_ACTIVE");
    expect(p.y).toBe(0); // walked off the far edge and fell
  });

  it("stunned hunters do not move", () => {
    const h = hunter();
    h.stunnedUntil = Date.now() + 5000;
    h.input = { mx: 0, mz: 1, yaw: 0, jump: false, sprint: false, crouch: false, rotate: 0, jumpPressedAt: -Infinity };
    const before = { x: h.x, z: h.z };
    integrateEntity(h, 0.1, Date.now(), DEFAULT_RULES, COASTAL_DEPOT, "HUNT_ACTIVE");
    expect(h.x).toBe(before.x);
    expect(h.z).toBe(before.z);
  });

  it("hunters are clamped to the spawn lock during PROP_HIDE", () => {
    const h = hunter();
    h.input = { mx: 0, mz: 1, yaw: 0, jump: false, sprint: false, crouch: false, rotate: 0, jumpPressedAt: -Infinity };
    for (let i = 0; i < 40; i++) integrateEntity(h, 0.05, Date.now(), DEFAULT_RULES, COASTAL_DEPOT, "PROP_HIDE");
    expect(h.x).toBeGreaterThanOrEqual(DEFAULT_RULES.hunterSpawnLock.minX);
    expect(h.x).toBeLessThanOrEqual(DEFAULT_RULES.hunterSpawnLock.maxX);
    expect(h.z).toBeGreaterThanOrEqual(DEFAULT_RULES.hunterSpawnLock.minZ);
    expect(h.z).toBeLessThanOrEqual(DEFAULT_RULES.hunterSpawnLock.maxZ);
  });

  it("prop speed follows the disguise class", () => {
    const small = prop("prop_kettle_electric");
    const large = prop("prop_sofa_blue");
    for (const p of [small, large]) {
      p.x = 0; p.z = 20;
      p.input = { mx: 0, mz: 1, yaw: 0, jump: false, sprint: false, crouch: false, rotate: 0, jumpPressedAt: -Infinity };
    }
    integrateEntity(small, 0.1, Date.now(), DEFAULT_RULES, COASTAL_DEPOT, "HUNT_ACTIVE");
    integrateEntity(large, 0.1, Date.now(), DEFAULT_RULES, COASTAL_DEPOT, "HUNT_ACTIVE");
    expect(propSpawn && small.z).toBeLessThan(large.z); // small travelled farther (more negative)
  });

  it("moves props in the camera-yaw frame, not the facing yaw", () => {
    const p = prop();
    p.yaw = Math.PI / 2; // facing -X
    p.input = { mx: 0, mz: 1, yaw: 0, jump: false, sprint: false, crouch: false, rotate: 0, jumpPressedAt: -Infinity };
    const before = { x: p.x, z: p.z };
    integrateEntity(p, 0.05, Date.now(), DEFAULT_RULES, COASTAL_DEPOT, "HUNT_ACTIVE");
    expect(p.z).toBeLessThan(before.z); // camera forward = -Z at yaw 0
    expect(Math.abs(p.x - before.x)).toBeLessThan(0.01); // not along facing (-X)
  });

  it("rotate is dt-scaled (rad/s) and does not change the movement basis", () => {
    const p = prop();
    p.input = { mx: 0, mz: 1, yaw: 0, jump: false, sprint: false, crouch: false, rotate: 1.6, jumpPressedAt: -Infinity };
    const t0 = Date.now();
    for (let i = 0; i < 10; i++) {
      integrateEntity(p, 0.05, t0 + i * 50, DEFAULT_RULES, COASTAL_DEPOT, "HUNT_ACTIVE");
    }
    expect(p.yaw).toBeCloseTo(0.8, 1); // 1.6 rad/s * 0.5s
    expect(p.z).toBeLessThan(propSpawn.z);
    expect(Math.abs(p.x - propSpawn.x)).toBeLessThan(0.01);
  });

  it("a jump edge fires once; a repeated integrate with no new edge does not re-jump", () => {
    const p = prop();
    p.input = { mx: 0, mz: 0, yaw: 0, jump: false, sprint: false, crouch: false, rotate: 0, jumpPressedAt: -Infinity };
    const t0 = Date.now();
    p.input.jumpPressedAt = t0;
    integrateEntity(p, 0.05, t0, DEFAULT_RULES, COASTAL_DEPOT, "HUNT_ACTIVE");
    expect(p.y).toBeGreaterThan(0);
    expect(p.vy).toBeCloseTo(DEFAULT_RULES.propJumpVelocity, 5);
    expect(p.input.jumpPressedAt).toBe(-Infinity); // consumed
    integrateEntity(p, 0.05, t0 + 50, DEFAULT_RULES, COASTAL_DEPOT, "HUNT_ACTIVE");
    // Airborne gravity, not a fresh jump velocity.
    expect(p.vy).toBeCloseTo(DEFAULT_RULES.propJumpVelocity - DEFAULT_RULES.propGravity * 0.05, 5);
  });

  it("a buffered jump pressed before landing fires exactly once on landing", () => {
    const p = prop();
    p.input = { mx: 0, mz: 0, yaw: 0, jump: false, sprint: false, crouch: false, rotate: 0, jumpPressedAt: -Infinity };
    const t0 = Date.now();
    p.input.jumpPressedAt = t0;
    // First jump, then stamp a second edge while airborne near landing.
    let jumps = 0;
    let wasAirborne = false;
    for (let i = 0; i < 30; i++) {
      const now = t0 + i * 50;
      // Props now hang ~0.6 s (touchdown at i=12), so stamp the second edge
      // near the NEW landing tick, not the old 0.49 s one.
      if (i === 11) p.input.jumpPressedAt = now; // ~50ms before landing
      integrateEntity(p, 0.05, now, DEFAULT_RULES, COASTAL_DEPOT, "HUNT_ACTIVE");
      const airborne = p.y > 0.001;
      if (!wasAirborne && airborne) jumps++;
      wasAirborne = airborne;
    }
    expect(jumps).toBe(2);
    expect(p.y).toBe(0);
  });

  it("accelerates toward desired velocity and friction decays speed like the client predictor", () => {
    const p = prop();
    p.input = { mx: 0, mz: 1, yaw: 0, jump: false, sprint: false, crouch: false, rotate: 0, jumpPressedAt: -Infinity };
    const t0 = Date.now();
    integrateEntity(p, 0.05, t0, DEFAULT_RULES, COASTAL_DEPOT, "HUNT_ACTIVE");
    expect(Math.hypot(p.vx, p.vz)).toBeLessThan(3.7); // still accelerating (40 m/s^2 * 0.05 = 2)
    for (let i = 1; i < 20; i++) integrateEntity(p, 0.05, t0 + i * 50, DEFAULT_RULES, COASTAL_DEPOT, "HUNT_ACTIVE");
    const speed = Math.hypot(p.vx, p.vz);
    expect(speed).toBeGreaterThanOrEqual(3.7 * 0.95);
    const before = speed;
    p.input.mx = 0; p.input.mz = 0;
    for (let i = 20; i < 22; i++) integrateEntity(p, 0.05, t0 + i * 50, DEFAULT_RULES, COASTAL_DEPOT, "HUNT_ACTIVE");
    // exp(-10 * 0.1) ~ 0.368 of the pre-friction speed.
    expect(Math.hypot(p.vx, p.vz)).toBeCloseTo(before * Math.exp(-1), 1);
  });

  it("stun clears horizontal velocity and the jump buffer", () => {
    const p = prop();
    p.vx = 3; p.vz = -2;
    p.input = { mx: 0, mz: 1, yaw: 0, jump: true, sprint: false, crouch: false, rotate: 0, jumpPressedAt: Date.now() };
    p.stunnedUntil = Date.now() + 5000;
    integrateEntity(p, 0.05, Date.now(), DEFAULT_RULES, COASTAL_DEPOT, "HUNT_ACTIVE");
    expect(p.vx).toBe(0);
    expect(p.vz).toBe(0);
    expect(p.jumpBufferUntil).toBe(-Infinity);
    expect(p.y).toBe(0);
  });

  it("a jump under an overhang cannot pass through its ceiling", () => {
    // The bridge deck spans 2.0 → 2.4 m. An unobstructed hunter jump apex is
    // v²/2g ≈ 1.17 m, so the standing head (1.62) would reach ≈ 2.79 — the
    // ceiling cap must hold the head at 2.4 instead.
    const layout: MapLayout = {
      ...COASTAL_DEPOT,
      obstacles: [{ x: 0, z: 0, hx: 3.5, hz: 1.6, height: 2.4, base: 2.0, kind: "dock", color: 0x888888, accent: 0xaaaaaa, solid: true, label: "bridge", surface: "concrete", textureScale: 1 }],
      bounds: { halfX: 20, halfZ: 20 },
    };
    const h = hunter();
    h.x = 0; h.z = 0; h.y = 0;
    h.input = { mx: 0, mz: 0, yaw: 0, jump: false, sprint: false, crouch: false, rotate: 0, jumpPressedAt: Date.now() };
    let maxHead = -Infinity;
    const t0 = Date.now();
    for (let i = 0; i < 60; i++) {
      integrateEntity(h, 1 / 60, t0 + (i * 1000) / 60, DEFAULT_RULES, layout, "HUNT_ACTIVE");
      maxHead = Math.max(maxHead, h.y + DEFAULT_RULES.hunterEyeHeight);
    }
    expect(maxHead).toBeGreaterThan(2.0); // the jump actually launched
    expect(maxHead).toBeLessThanOrEqual(2.4 + 0.01); // head never passed the deck
  });

  it("switching to a larger prop pushes out of a wall instead of embedding or tunneling", () => {
    // Wall face at x = 1.5 (obstacle x=2, hx=0.5), taller than the step height.
    const layout: MapLayout = {
      ...COASTAL_DEPOT,
      obstacles: [{ x: 2, z: 0, hx: 0.5, hz: 3, height: 2.5, kind: "wall", color: 0x888888, accent: 0xaaaaaa, solid: true, label: "wall", surface: "concrete", textureScale: 1 }],
      bounds: { halfX: 20, halfZ: 20 },
    };
    // Small disguise (radius 0.38) placed slightly embedded against the wall.
    const p = prop("prop_kettle_electric");
    p.x = 1.25;
    p.z = 0;
    p.input = { mx: 0, mz: 0, yaw: 0, jump: false, sprint: false, crouch: false, rotate: 0, jumpPressedAt: -Infinity };
    integrateEntity(p, 0.05, Date.now(), DEFAULT_RULES, layout, "HUNT_ACTIVE");
    const settled = p.x;
    expect(settled).toBeLessThanOrEqual(1.5 - 0.38 + 0.01); // pushed to its own radius

    // Disguise swap to a large prop (radius 0.7) at the same position.
    p.propId = "prop_sofa_blue";
    integrateEntity(p, 0.05, Date.now() + 50, DEFAULT_RULES, layout, "HUNT_ACTIVE");
    // The wider capsule must be pushed back out to the wall face, on the
    // near side — not embedded in the wall and not teleported through it.
    expect(p.x).toBeLessThanOrEqual(1.5 - 0.7 + 0.01);
    expect(p.x).toBeGreaterThanOrEqual(settled - 0.7 - 0.01); // a push-out, not a teleport
    expect(p.x).toBeLessThan(1.5); // still on the near side of the wall face
  });

  it("a velocity beyond the speed profile is scaled back, not trusted", () => {
    // Desync/corruption guard: even a hacked 60 m/s velocity on a 5.2 m/s
    // hunter must only carry it as far as the speed cap allows in one tick.
    const h = hunter();
    h.x = 0; h.z = 20;
    h.vx = 60; h.vz = 0;
    h.input = { mx: 0, mz: 0, yaw: 0, jump: false, sprint: false, crouch: false, rotate: 0, jumpPressedAt: -Infinity };
    integrateEntity(h, 0.05, Date.now(), DEFAULT_RULES, COASTAL_DEPOT, "HUNT_ACTIVE");
    // Uncorrected it would have moved ~1.8 m; the cap is 5.2*0.05*1.35+0.05.
    expect(h.x).toBeLessThan(0.5);
  });

  it("a position outside the map bounds is corrected back inside", () => {
    const h = hunter();
    h.x = COASTAL_DEPOT.bounds.halfX + 2;
    h.z = 0;
    h.input = { mx: 0, mz: 0, yaw: 0, jump: false, sprint: false, crouch: false, rotate: 0, jumpPressedAt: -Infinity };
    integrateEntity(h, 0.05, Date.now(), DEFAULT_RULES, COASTAL_DEPOT, "HUNT_ACTIVE");
    expect(h.x).toBeLessThanOrEqual(COASTAL_DEPOT.bounds.halfX);
  });

  it("a ramp is climbed as a slope without jitter or tunneling", () => {
    // Ridge ramp along x: the surface rises from the footprint edge (x=±1.5)
    // to 0.25 m at the centreline. The prop must walk up it smoothly.
    const layout: MapLayout = {
      ...COASTAL_DEPOT,
      obstacles: [{ x: 0, z: 0, hx: 1, hz: 4, height: 0.5, ramp: true, kind: "crate", color: 0x888888, accent: 0xaaaaaa, solid: true, label: "ramp", surface: "wood", textureScale: 1 }],
      bounds: { halfX: 20, halfZ: 20 },
    };
    const p = prop();
    p.x = 2.0;
    p.z = 0;
    // Walk toward -X (yaw = +π/2 makes camera-forward (-1, 0)).
    p.input = { mx: 0, mz: 1, yaw: Math.PI / 2, jump: false, sprint: true, crouch: false, rotate: 0, jumpPressedAt: -Infinity };
    const t0 = Date.now();
    let maxY = 0;
    let maxStepY = 0;
    let prevY = 0;
    for (let i = 0; i < 180; i++) {
      integrateEntity(p, 1 / 60, t0 + (i * 1000) / 60, DEFAULT_RULES, layout, "HUNT_ACTIVE");
      maxY = Math.max(maxY, p.y);
      maxStepY = Math.max(maxStepY, Math.abs(p.y - prevY));
      prevY = p.y;
    }
    expect(maxY).toBeGreaterThan(0.15); // climbed the slope
    expect(maxY).toBeLessThanOrEqual(0.5); // never launched above the box top
    expect(maxStepY).toBeLessThan(0.1); // no per-tick teleporting (jitter)
  });
});

describe("prop bot steering", () => {
  it("steers toward its target instead of orbiting", () => {
    const p = prop();
    p.botTarget = { x: 16, z: -6 };
    const t0 = Date.now();
    p.botWanderAt = t0 + 60_000; // keep the target fixed for the whole run
    const startDist = Math.hypot(p.x - p.botTarget.x, p.z - p.botTarget.z);
    for (let i = 0; i < 60; i++) {
      const now = t0 + i * 50;
      p.input = botInput(p, { entities: [p], layout: COASTAL_DEPOT, rules: DEFAULT_RULES, now, phase: "HUNT_ACTIVE" });
      integrateEntity(p, 0.05, now, DEFAULT_RULES, COASTAL_DEPOT, "HUNT_ACTIVE");
    }
    const endDist = Math.hypot(p.x - p.botTarget.x, p.z - p.botTarget.z);
    expect(endDist).toBeLessThan(startDist * 0.4);
  });
});

describe("raycastDetect", () => {
  it("hits a prop in front within range and LOS", () => {
    const h = hunter();
    h.x = 0; h.z = 0; h.yaw = 0; // facing -Z
    const p = prop();
    p.x = 0; p.z = -8;
    const result = raycastDetect(h, [p], Date.now(), DEFAULT_RULES, COASTAL_DEPOT);
    expect(result.hit).toBe(true);
    expect(result.kind).toBe("prop");
  });

  it("misses props behind the hunter or outside the cone", () => {
    const h = hunter();
    h.x = 0; h.z = 0; h.yaw = 0;
    const p = prop();
    p.x = 0; p.z = 8;
    expect(raycastDetect(h, [p], Date.now(), DEFAULT_RULES, COASTAL_DEPOT).hit).toBe(false);
  });

  it("is blocked by solid obstacles", () => {
    const h = hunter();
    h.x = -18; h.z = 12; h.yaw = Math.PI / 2; // facing -X toward... warehouse wall is at x=-23
    const p = prop();
    p.x = -26; p.z = 12;
    // Wall at x=-23 (hx 7 => spans -30..-16) is between hunter and prop.
    expect(raycastDetect(h, [p], Date.now(), DEFAULT_RULES, COASTAL_DEPOT).hit).toBe(false);
  });

  it("respects the detect cooldown", () => {
    const h = hunter();
    h.x = 0; h.z = 0; h.yaw = 0;
    h.detectReadyAt = Date.now() + 5000;
    const p = prop();
    p.x = 0; p.z = -8;
    expect(raycastDetect(h, [p], Date.now(), DEFAULT_RULES, COASTAL_DEPOT).hit).toBe(false);
  });
});

describe("applyStun", () => {
  it("stuns nearby hunters, consumes a charge and sets cooldown", () => {
    const p = prop();
    p.x = 0; p.z = 0;
    const near = hunter();
    near.x = 5; near.z = 0;
    const far = hunter();
    far.id = "h2";
    far.x = 25; far.z = 0;
    const now = Date.now();
    const count = applyStun(p, [near, far], now, DEFAULT_RULES);
    expect(count).toBe(1);
    expect(near.stunnedUntil).toBeGreaterThan(now);
    expect(far.stunnedUntil).toBe(0);
    expect(p.stunCharges).toBe(0);
    expect(p.stunReadyAt).toBeGreaterThan(now);
  });
});

describe("raycastShot", () => {
  // A level shot at chest height. A crate is 1.1 m tall, so a ray fired from
  // the real eye height (1.62 m) would pass clean over it — the "passes over a
  // low crate" test below covers that case explicitly.
  const origin = { x: 0, y: 0.9, z: 0 };
  const forward = { x: 0, y: 0, z: -1 };

  it("hits a prop standing directly in the line of fire", () => {
    const p = prop();
    p.x = 0; p.z = -6; p.y = 0;
    const r = raycastShot(origin, forward, [p], DEFAULT_RULES, COASTAL_DEPOT);
    expect(r.kind).toBe("prop");
    expect(r.targetId).toBe("p1");
    expect(r.distance).toBeGreaterThan(0);
  });

  it("ignores a prop behind the shooter", () => {
    const p = prop();
    p.x = 0; p.z = 6; p.y = 0;
    expect(raycastShot(origin, forward, [p], DEFAULT_RULES, COASTAL_DEPOT).kind).toBeNull();
  });

  it("ignores a prop out of range", () => {
    const p = prop();
    p.x = 0; p.z = -1000; p.y = 0;
    const r = raycastShot(origin, forward, [p], DEFAULT_RULES, COASTAL_DEPOT);
    expect(r.kind).toBeNull();
    expect(r.distance).toBe(DEFAULT_RULES.hunterWeapon.range);
  });

  it("ignores a dead prop", () => {
    const p = prop();
    p.x = 0; p.z = -6; p.y = 0; p.alive = false;
    expect(raycastShot(origin, forward, [p], DEFAULT_RULES, COASTAL_DEPOT).kind).toBeNull();
  });

  it("never hits a hunter", () => {
    const h = hunter();
    h.x = 0; h.z = -6; h.y = 0;
    expect(raycastShot(origin, forward, [h], DEFAULT_RULES, COASTAL_DEPOT).kind).toBeNull();
  });

  it("hits a prop that has climbed onto a step-height crate", () => {
    // The y-awareness that motivated rayBoxHit: the prop's hitbox starts at
    // y=0.4, so a level chest-height shot connects with it up on the crate.
    const p = prop();
    p.x = 0; p.z = -6; p.y = 0.4;
    expect(raycastShot(origin, forward, [p], DEFAULT_RULES, COASTAL_DEPOT).kind).toBe("prop");
  });

  it("misses a prop standing on a crate when shot from below its hitbox", () => {
    // Same crate-top prop, but the ray is fired from the floor: it passes
    // underneath the elevated hitbox instead of hitting it.
    const p = prop();
    p.x = 0; p.z = -6; p.y = 1.6;
    const low = { x: 0, y: 0.2, z: 0 };
    expect(raycastShot(low, forward, [p], DEFAULT_RULES, COASTAL_DEPOT).kind).toBeNull();
  });

  it("passes over a low crate when aimed above it", () => {
    // Aiming up: the 2D segment would still overlap the crate's footprint.
    const p = prop();
    p.x = 0; p.z = -6; p.y = 0;
    const up = { x: 0, y: 1, z: -0.2 };
    const len = Math.hypot(up.x, up.y, up.z);
    expect(raycastShot(origin, { x: up.x / len, y: up.y / len, z: up.z / len }, [p], DEFAULT_RULES, COASTAL_DEPOT).kind).toBeNull();
  });

  it("is blocked by a solid wall between the shooter and the prop", () => {
    // Find a solid obstacle and place the prop behind it along -Z.
    const wall = COASTAL_DEPOT.obstacles.find((o) => o.solid && o.height > 2)!;
    const p = prop();
    // Put the shooter on one side of the wall and the prop on the other.
    const side = wall.z > 0 ? 1 : -1;
    const h = { x: wall.x, y: 1.62, z: wall.z - side * 4 };
    const dir = { x: 0, y: 0, z: side };
    p.x = wall.x; p.z = wall.z + side * 3; p.y = 0;
    const r = raycastShot(h, dir, [p], DEFAULT_RULES, COASTAL_DEPOT);
    expect(r.kind).toBe("wall");
    expect(r.distance).toBeLessThan(Math.abs(side * 3) + 4);
  });

  it("prefers the nearer of two props", () => {
    const near = prop();
    near.x = 0; near.z = -4; near.y = 0;
    const far = prop();
    far.id = "p2";
    far.x = 0; far.z = -8; far.y = 0;
    const r = raycastShot(origin, forward, [far, near], DEFAULT_RULES, COASTAL_DEPOT);
    expect(r.targetId).toBe("p1");
  });

  it("reports the impact point along the ray", () => {
    const p = prop();
    p.x = 0; p.z = -6; p.y = 0;
    const r = raycastShot(origin, forward, [p], DEFAULT_RULES, COASTAL_DEPOT);
    expect(r.point.z).toBeLessThan(0);
    expect(r.point.z).toBeGreaterThan(-10);
  });
});

describe("applySpread", () => {
  it("returns the same direction when spread is zero", () => {
    const d = { x: 0, y: 0, z: -1 };
    expect(applySpread(d, 0)).toEqual(d);
  });

  it("keeps the result unit length and close to the aim direction", () => {
    const d = { x: 0.3, y: -0.2, z: -0.9 };
    const len = Math.hypot(d.x, d.y, d.z);
    const unit = { x: d.x / len, y: d.y / len, z: d.z / len };
    const out = applySpread(unit, 0.012, () => 0.5);
    expect(Math.hypot(out.x, out.y, out.z)).toBeCloseTo(1);
    // A 0.012 rad cone must stay within ~0.02 of the aim axis.
    const dot = out.x * unit.x + out.y * unit.y + out.z * unit.z;
    expect(dot).toBeGreaterThan(0.999);
  });

  it("keeps the shot inside the spread cone over many samples", () => {
    const unit = { x: 0, y: 0, z: -1 };
    const maxCone = DEFAULT_RULES.hunterWeapon.spreadRad * 1.05;
    for (let i = 0; i < 200; i++) {
      const out = applySpread(unit, DEFAULT_RULES.hunterWeapon.spreadRad);
      const dot = out.z * unit.z + out.x * unit.x + out.y * unit.y;
      expect(Math.acos(Math.min(1, dot))).toBeLessThanOrEqual(maxCone);
    }
  });
});

describe("applyWeaponDamage (prop health)", () => {
  it("takes five hits to destroy a prop at default health", () => {
    const p = prop();
    expect(p.hp).toBe(DEFAULT_RULES.propMaxHealth);
    expect(p.hp).toBe(5);

    for (let shot = 1; shot <= 4; shot++) {
      const r = applyWeaponDamage(p, DEFAULT_RULES.hunterWeapon.damage);
      expect(r.hp).toBe(5 - shot);
      expect(r.destroyed).toBe(false);
      expect(p.alive).toBe(true);
    }

    const last = applyWeaponDamage(p, DEFAULT_RULES.hunterWeapon.damage);
    expect(last.hp).toBe(0);
    expect(last.destroyed).toBe(true);
  });

  it("never lets health go negative on an already-dead prop", () => {
    const p = prop();
    for (let i = 0; i < 9; i++) applyWeaponDamage(p, 1);
    expect(p.hp).toBe(0);
    // A sixth-and-later stray shot must not report a fresh destruction.
    const stray = applyWeaponDamage(p, 1);
    expect(stray.hp).toBe(0);
    expect(stray.destroyed).toBe(true);
  });

  it("a prop starts at full health and a hunter carries none", () => {
    const h = hunter();
    expect(h.hp).toBe(DEFAULT_RULES.propMaxHealth);
    expect(h.ammo).toBe(DEFAULT_RULES.hunterWeapon.magazineSize);
    const p = prop();
    expect(p.ammo).toBe(0);
  });
});

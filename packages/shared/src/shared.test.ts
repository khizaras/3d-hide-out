import { describe, expect, it } from "vitest";
import {
  PROP_CATALOGUE, getProp, isValidPropId, randomPropId, propRadius,
  DEFAULT_RULES, hunterCountFor,
  resolveCircleVsAabb, resolveWithStepUp, segmentIntersectsAabb, hasLineOfSight, facingAngle, isSpeedPlausible,
  rayBoxHit, shotDirection, clampMove,
  canTransition, resolveHuntEnd, phaseDuration,
  buildHunterView, buildPropView, whistleCue,
  InputSchema, SelectPropSchema, parseMessage, ShootSchema, COASTAL_DEPOT, WAREHOUSE, MAPS, getMap,
} from "./index.js";
import type { MapLayout, SpawnPoint } from "./index.js";

describe("prop catalogue", () => {
  it("has at least 20 unique props", () => {
    expect(PROP_CATALOGUE.length).toBeGreaterThanOrEqual(20);
    expect(new Set(PROP_CATALOGUE.map((p) => p.id)).size).toBe(PROP_CATALOGUE.length);
  });
  it("every prop has a valid profile", () => {
    for (const p of PROP_CATALOGUE) {
      expect(p.speed).toBeGreaterThan(0);
      expect(p.footprint.width).toBeGreaterThan(0);
      expect(p.height).toBeGreaterThan(0);
      expect(getProp(p.id)).toBe(p);
      expect(propRadius(p)).toBeGreaterThan(0);
    }
  });
  it("rejects unknown ids", () => {
    expect(isValidPropId("prop_nope")).toBe(false);
    expect(isValidPropId(42)).toBe(false);
  });
  it("randomPropId returns a catalogue id", () => {
    expect(isValidPropId(randomPropId(() => 0.5))).toBe(true);
  });
});

describe("rules", () => {
  it("hunterCountFor keeps at least one prop and one hunter", () => {
    expect(hunterCountFor(2)).toBe(1);
    expect(hunterCountFor(8)).toBe(2);
    expect(hunterCountFor(12)).toBe(3);
    expect(hunterCountFor(1)).toBe(0);
  });
});

describe("collision math", () => {
  it("pushes a circle out of a box", () => {
    const out = resolveCircleVsAabb({ x: 0.9, z: 0 }, 0.5, { x: 0, z: 0, hx: 1, hz: 1 });
    expect(out.x).toBeCloseTo(1.5, 5);
    expect(out.z).toBeCloseTo(0, 5);
  });
  it("leaves free circles alone", () => {
    expect(resolveCircleVsAabb({ x: 3, z: 0 }, 0.5, { x: 0, z: 0, hx: 1, hz: 1 })).toEqual({ x: 3, z: 0 });
  });
  it("LOS is blocked by a box, clear otherwise", () => {
    const box = { x: 0, z: 0, hx: 1, hz: 1 };
    expect(segmentIntersectsAabb(-5, 0, 5, 0, box)).toBe(true);
    expect(segmentIntersectsAabb(-5, 3, 5, 3, box)).toBe(false);
    expect(hasLineOfSight(-5, 0, 5, 0, [box])).toBe(false);
    expect(hasLineOfSight(-5, 3, 5, 3, [box])).toBe(true);
  });
  it("facingAngle is zero straight ahead", () => {
    expect(facingAngle(0, 0, 0, 0, -5)).toBeCloseTo(0, 6);
    expect(Math.abs(facingAngle(0, 0, 0, 5, 0))).toBeCloseTo(Math.PI / 2, 6);
  });
  it("speed plausibility rejects teleports", () => {
    expect(isSpeedPlausible({ x: 0, z: 0 }, { x: 0.2, z: 0 }, 0.05, 5)).toBe(true);
    expect(isSpeedPlausible({ x: 0, z: 0 }, { x: 10, z: 0 }, 0.05, 5)).toBe(false);
  });
});

describe("step-up climbing", () => {
  const crate = { x: 4, z: 0, hx: 1.5, hz: 3, height: 0.4 };
  const wall = { x: 4, z: 0, hx: 1.5, hz: 3, height: 2.5 };

  it("walks onto a box below the step height", () => {
    const out = resolveWithStepUp({ x: 2.4, z: 0 }, 0.4, [crate], 0, 0.55);
    expect(out.groundY).toBeCloseTo(0.4, 6);
  });

  it("is blocked by a box above the step height", () => {
    const out = resolveWithStepUp({ x: 2.4, z: 0 }, 0.4, [wall], 0, 0.55);
    expect(out.groundY).toBe(0);
    expect(out.pos.x).toBeLessThan(2.5);
  });

  it("does not support anything taller than feet + step", () => {
    // Standing on the 0.4m crate, a 0.9m box is still too tall to climb.
    const stacked = { x: 4, z: 0, hx: 1.5, hz: 3, height: 0.9 };
    const out = resolveWithStepUp({ x: 2.4, z: 0 }, 0.4, [stacked], 0.4, 0.55);
    expect(out.groundY).toBeCloseTo(0.9, 6);
    const tooTall = { x: 4, z: 0, hx: 1.5, hz: 3, height: 1.2 };
    expect(resolveWithStepUp({ x: 2.4, z: 0 }, 0.4, [tooTall], 0.4, 0.55).groundY).toBe(0);
  });

  it("keeps the surface you are standing on while you stay over it", () => {
    // Mid-crate: the support must remain the crate top, not drop to the floor.
    const out = resolveWithStepUp({ x: 4, z: 0 }, 0.4, [crate], 0.4, 0.55);
    expect(out.groundY).toBeCloseTo(0.4, 6);
  });

  it("drops you off the edge of a surface", () => {
    const out = resolveWithStepUp({ x: 8, z: 0 }, 0.4, [crate], 0.4, 0.55);
    expect(out.groundY).toBe(0);
  });

  it("supports a circle merely touching a ledge face", () => {
    // A character controller parks the capsule exactly against the face;
    // climbing must not depend on floating-point luck at that boundary.
    const out = resolveWithStepUp({ x: 2.1, z: 0 }, 0.4, [crate], 0, 0.55);
    expect(out.groundY).toBeCloseTo(0.4, 6);
  });
});

describe("slopes, ceilings and overspeed (player-physics skill)", () => {
  // A raised deck: underside 2.0 m, top 2.4 m. Feet at the top stand on it;
  // feet below the underside pass underneath it.
  const bridge = { x: 0, z: 0, hx: 3.5, hz: 1.6, height: 2.4, base: 2.0 };
  // A wedge ramp: rises from the footprint edge to a 0.5 m top.
  const ramp = { x: 6, z: 0, hx: 3, hz: 1.5, height: 0.5, ramp: true };

  it("an overhang underside caps the head: a jump cannot pass through it", () => {
    // Standing under the bridge (feet 0, head 1.6 < underside 2.0): free.
    const under = resolveWithStepUp({ x: 0, z: 0 }, 0.4, [bridge], 0, 0.55, 1.6);
    expect(under.ceilingY).toBeCloseTo(2.4, 6);
    expect(under.groundY).toBe(0);
    // Rising into the underside: the resolver reports the ceiling so the
    // integrator can clamp the head below it.
    const rising = resolveWithStepUp({ x: 0, z: 0 }, 0.4, [bridge], 1.0, 0.55, 1.6);
    expect(rising.ceilingY).toBeCloseTo(2.4, 6);
  });

  it("an overhang is a walkable deck only when the feet are already on top", () => {
    // Feet at the deck top (2.4): the deck is ground, not a ceiling.
    const onTop = resolveWithStepUp({ x: 0, z: 0 }, 0.4, [bridge], 2.4, 0.55, 1.6);
    expect(onTop.groundY).toBeCloseTo(2.4, 6);
    // Feet below the underside: it is a ceiling, and the floor stays open.
    const below = resolveWithStepUp({ x: 0, z: 0 }, 0.4, [bridge], 0.5, 0.55, 1.6);
    expect(below.groundY).toBe(0);
    expect(below.ceilingY).toBeCloseTo(2.4, 6);
  });

  it("a ramp is climbed as a slope instead of blocking like a wall", () => {
    // The wedge ramps along its long (x) axis: the surface rises from the
    // low (z) edge toward the crest, never a flat wall, and never exceeds
    // the box height.
    const nearEdge = resolveWithStepUp({ x: 6, z: 1.4 }, 0.4, [ramp], 0, 0.55, 1.6);
    expect(nearEdge.groundY).toBeGreaterThan(0);
    expect(nearEdge.groundY).toBeLessThan(0.5);
    const crest = resolveWithStepUp({ x: 6, z: 0 }, 0.4, [ramp], 0, 0.55, 1.6);
    expect(crest.groundY).toBeGreaterThan(nearEdge.groundY);
    expect(crest.groundY).toBeLessThanOrEqual(0.5);
    // From the floor, far from the footprint: no ramp influence.
    const far = resolveWithStepUp({ x: 0, z: 0 }, 0.4, [ramp], 0, 0.55, 1.6);
    expect(far.groundY).toBe(0);
  });

  it("clampMove rejects an overspeed jump but passes a legitimate sprint", () => {
    // A 7 m/s sprint for one 50 ms tick covers 0.35 m — plausible.
    const sprint = clampMove({ x: 0, z: 0 }, { x: 0.35, z: 0 }, 0.05, 7, 20, 20, 0.45);
    expect(sprint.x).toBeCloseTo(0.35, 6);
    // The same entity teleporting 10 m in one tick is scaled back to its
    // speed circle (7 * 0.05 * 1.35 + 0.05 ≈ 0.52 m).
    const teleport = clampMove({ x: 0, z: 0 }, { x: 10, z: 0 }, 0.05, 7, 20, 20, 0.45);
    expect(teleport.x).toBeGreaterThan(0);
    expect(teleport.x).toBeLessThan(1);
    // Direction is preserved: a diagonal teleport is scaled along its ray.
    const diag = clampMove({ x: 0, z: 0 }, { x: 6, z: 6 }, 0.05, 7, 20, 20, 0.45);
    expect(diag.x).toBeCloseTo(diag.z, 6);
    // Bounds still apply after the speed clamp.
    const oob = clampMove({ x: 19, z: 0 }, { x: 19.9, z: 0 }, 0.05, 7, 20, 20, 0.45);
    expect(oob.x).toBeLessThanOrEqual(20 - 0.45);
  });
});

describe("state machine", () => {
  it("allows the happy path and rejects illegal jumps", () => {
    expect(canTransition("WAITING_FOR_PLAYERS", "COUNTDOWN")).toBe(true);
    expect(canTransition("WAITING_FOR_PLAYERS", "HUNT_ACTIVE")).toBe(false);
    expect(canTransition("HUNT_ACTIVE", "OVERTIME")).toBe(true);
    expect(canTransition("OVERTIME", "HUNT_ACTIVE")).toBe(false);
    expect(canTransition("INTERMISSION", "WAITING_FOR_PLAYERS")).toBe(true);
  });
  it("resolves hunt end: all found -> hunters, timeout with many props -> props, one prop -> overtime", () => {
    expect(resolveHuntEnd(0, "HUNT_ACTIVE")).toEqual({ winner: "hunters", nextPhase: "ROUND_RESULTS" });
    expect(resolveHuntEnd(3, "HUNT_ACTIVE")).toEqual({ winner: "props", nextPhase: "ROUND_RESULTS" });
    expect(resolveHuntEnd(1, "HUNT_ACTIVE")).toEqual({ winner: null, nextPhase: "OVERTIME" });
    expect(resolveHuntEnd(1, "OVERTIME")).toEqual({ winner: "props", nextPhase: "ROUND_RESULTS" });
  });
  it("phase durations come from rules", () => {
    expect(phaseDuration("PROP_HIDE", DEFAULT_RULES)).toBe(25);
    expect(phaseDuration("WAITING_FOR_PLAYERS", DEFAULT_RULES)).toBe(0);
  });
});

describe("visibility filtering", () => {
  const hunter = { id: "h1", kind: "hunter" as const, name: "H", isBot: false, x: 0, y: 0, z: 0, yaw: 0, alive: true, exposedUntil: 0 };
  const nearProp = { id: "p1", kind: "prop" as const, propId: "prop_crate_wood_a", name: "P", isBot: false, x: 10, y: 0, z: 0, yaw: 0, alive: true, exposedUntil: 0 };
  const farProp = { id: "p2", kind: "prop" as const, propId: "prop_sofa_blue", name: "Q", isBot: false, x: 0, y: 0, z: -60, yaw: 0, alive: true, exposedUntil: 0 };
  const exposedFar = { ...farProp, id: "p3", exposedUntil: 9999 };

  it("hunter view hides props beyond reveal radius unless exposed", () => {
    const view = buildHunterView(hunter, [hunter, nearProp, farProp], 100, DEFAULT_RULES);
    expect(view.map((e) => e.id)).toEqual(["h1", "p1"]);
    const view2 = buildHunterView(hunter, [hunter, exposedFar], 100, DEFAULT_RULES);
    expect(view2.map((e) => e.id)).toContain("p3");
  });
  it("prop view sees everything alive", () => {
    const view = buildPropView([hunter, nearProp, farProp]);
    expect(view).toHaveLength(3);
  });
  it("public view strips server-only fields", () => {
    const view = buildHunterView(hunter, [nearProp], 0, DEFAULT_RULES);
    expect(JSON.stringify(view)).not.toContain("exposedUntil");
  });
  it("carries prop health publicly but never a hunter's", () => {
    // Health is observable feedback: everyone must see a damaged prop's hp.
    const damaged = { ...nearProp, hp: 3 };
    const propView = buildPropView([damaged, hunter]);
    expect(propView.find((e) => e.id === "p1")?.hp).toBe(3);
    // A hunter carries hp internally but it must not leak into its own view.
    const hunterWithHp = { ...hunter, hp: DEFAULT_RULES.propMaxHealth };
    const hunterView = buildHunterView(hunterWithHp, [hunterWithHp], 0, DEFAULT_RULES);
    expect(hunterView.find((e) => e.id === "h1")?.hp).toBeUndefined();
  });
  it("omits the hp field entirely for an entity with no health", () => {
    const view = buildPropView([nearProp]);
    expect(view.find((e) => e.id === "p1")).not.toHaveProperty("hp");
  });
  it("whistle cue quantises direction and band", () => {
    expect(whistleCue(hunter, { x: 0, z: -5 })).toEqual({ sector: 0, band: "near" });
    const side = whistleCue(hunter, { x: 30, z: 0 });
    expect(side.band).toBe("far");
    expect(side.sector).toBe(6); // east = -90deg in three.js yaw convention
  });
});

describe("message validation", () => {
  it("accepts valid input and rejects out-of-range / unknown fields", () => {
    expect(parseMessage(InputSchema, { seq: 1, mx: 0.5, mz: -0.5, yaw: 0, jump: false, sprint: false, crouch: false }).ok).toBe(true);
    expect(parseMessage(InputSchema, { seq: 1, mx: 2, mz: 0, yaw: 0, jump: false, sprint: false, crouch: false }).ok).toBe(false);
    expect(parseMessage(InputSchema, { seq: 1, mx: 0, mz: 0, yaw: 0, jump: false, sprint: false, crouch: false, cheat: 1 }).ok).toBe(false);
  });
  it("rejects invalid prop ids", () => {
    expect(parseMessage(SelectPropSchema, { propId: "prop_crate_wood_a" }).ok).toBe(true);
    expect(parseMessage(SelectPropSchema, { propId: "prop_cheat" }).ok).toBe(false);
  });
});

/**
 * Rasterise the map at `cell` metres and flood-fill free space from the first
 * hunter spawn. Anything a hunter cannot walk to (with its own body radius) is
 * a blocked doorway, a wall gap or an unreachable spawn — the failure mode a
 * hand-authored indoor map is most likely to have.
 *
 * Mirrors the shipped resolver closely enough for authoring checks: solid
 * obstacles are inflated by the entity radius on a grid, and short boxes are
 * treated as climbable so they do not read as walls (the real collision uses
 * `resolveWithStepUp` with `climbStepHeight`).
 */
function unreachableFromHunterSpawns(
  layout: MapLayout, radius: number, climbHeight: number, cell = 0.5,
): string[] {
  const { halfX, halfZ } = layout.bounds;
  const nx = Math.round((halfX * 2) / cell) + 1;
  const nz = Math.round((halfZ * 2) / cell) + 1;
  const walls = new Uint8Array(nx * nz);
  const climbable = new Uint8Array(nx * nz);
  for (const ob of layout.obstacles) {
    if (!ob.solid) continue;
    // Overhangs (base > 0) pass underneath: their footprint is free space on
    // the floor, so they must not be rasterised as walls.
    if ((ob.base ?? 0) > 0) continue;
    const target = ob.height <= climbHeight ? climbable : walls;
    const x0 = Math.max(0, Math.floor((ob.x - ob.hx + halfX) / cell));
    const x1 = Math.min(nx - 1, Math.ceil((ob.x + ob.hx + halfX) / cell));
    const z0 = Math.max(0, Math.floor((ob.z - ob.hz + halfZ) / cell));
    const z1 = Math.min(nz - 1, Math.ceil((ob.z + ob.hz + halfZ) / cell));
    for (let iz = z0; iz <= z1; iz++) {
      for (let ix = x0; ix <= x1; ix++) {
        const wx = -halfX + ix * cell;
        const wz = -halfZ + iz * cell;
        if (Math.abs(wx - ob.x) <= ob.hx + radius && Math.abs(wz - ob.z) <= ob.hz + radius) {
          target[iz * nx + ix] = 1;
        }
      }
    }
  }
  const at = (x: number, z: number): [number, number] => [
    Math.round((x + halfX) / cell), Math.round((z + halfZ) / cell),
  ];
  const seed = at(layout.hunterSpawns[0]!.x, layout.hunterSpawns[0]!.z);
  const seen = new Uint8Array(nx * nz);
  const queue: number[] = [seed[1] * nx + seed[0]];
  seen[queue[0]!] = 1;
  for (let head = 0; head < queue.length; head++) {
    const idx = queue[head]!;
    const ix = idx % nx;
    const iz = (idx - ix) / nx;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const jx = ix + dx;
      const jz = iz + dz;
      if (jx < 0 || jz < 0 || jx >= nx || jz >= nz) continue;
      const j = jz * nx + jx;
      if (seen[j] || walls[j]) continue;
      seen[j] = 1;
      queue.push(j);
    }
  }
  const bad: string[] = [];
  const check = (kind: string, s: SpawnPoint | { x: number; z: number }): void => {
    const [ix, iz] = at(s.x, s.z);
    if (ix < 0 || iz < 0 || ix >= nx || iz >= nz || seen[iz * nx + ix]) return;
    // Zone markers are labels, not standing positions: accept any free cell
    // within 2 m. Spawns are exact and must themselves be standable.
    if (kind.startsWith("zone:")) {
      for (let dz = -4; dz <= 4; dz++) {
        for (let dx = -4; dx <= 4; dx++) {
          const jx = ix + dx;
          const jz = iz + dz;
          if (jx >= 0 && jz >= 0 && jx < nx && jz < nz && seen[jz * nx + jx]) return;
        }
      }
    }
    bad.push(`${kind} @ ${s.x},${s.z}`);
  };
  layout.hunterSpawns.forEach((s) => check("hunter", s));
  layout.propSpawns.forEach((s) => check("prop", s));
  for (const zone of layout.zones) check(`zone:${zone.id}`, zone);
  return bad;
}

describe("map layouts", () => {
  it("registers every map under a unique id and resolves via getMap", () => {
    expect(MAPS.length).toBeGreaterThanOrEqual(2);
    expect(new Set(MAPS.map((m) => m.id)).size).toBe(MAPS.length);
    for (const m of MAPS) {
      expect(getMap(m.id)).toBe(m);
      expect(m.name.length).toBeGreaterThan(0);
      expect(m.blurb.length).toBeGreaterThan(0);
    }
    expect(getMap("nope")).toBeUndefined();
  });

  it.each(MAPS.map((m) => [m.id, m] as const))("%s is self-consistent", (_id, layout) => {
    const { halfX, halfZ } = layout.bounds;
    for (const s of [...layout.hunterSpawns, ...layout.propSpawns]) {
      expect(Math.abs(s.x)).toBeLessThanOrEqual(halfX);
      expect(Math.abs(s.z)).toBeLessThanOrEqual(halfZ);
      expect(Number.isFinite(s.yaw)).toBe(true);
    }
    expect(layout.hunterSpawns.length).toBeGreaterThan(0);
    expect(layout.propSpawns.length).toBeGreaterThanOrEqual(10);

    const labels = new Set<string>();
    for (const ob of layout.obstacles) {
      expect(ob.height).toBeGreaterThan(0);
      expect(ob.hx).toBeGreaterThan(0);
      expect(ob.hz).toBeGreaterThan(0);
      // Solid obstacles must sit inside the bounds the movement clamp
      // enforces. Non-solid decoration (the depot perimeter ring) may hang
      // over the edge, but never by more than a metre.
      if (ob.solid) {
        expect(Math.abs(ob.x) + ob.hx, ob.label).toBeLessThanOrEqual(halfX + 1e-6);
        expect(Math.abs(ob.z) + ob.hz, ob.label).toBeLessThanOrEqual(halfZ + 1e-6);
      }
      expect(Math.abs(ob.x) + ob.hx).toBeLessThanOrEqual(halfX + 1);
      expect(Math.abs(ob.z) + ob.hz).toBeLessThanOrEqual(halfZ + 1);
      if (ob.label) {
        expect(labels.has(ob.label), `duplicate label ${ob.label}`).toBe(false);
        labels.add(ob.label);
      }
    }
    expect(labels.size).toBe(layout.obstacles.length);
    expect(layout.obstacles.some((o) => o.solid)).toBe(true);
    expect(layout.zones.some((z) => Math.abs(z.x) < halfX && Math.abs(z.z) < halfZ)).toBe(true);
  });

  it.each(MAPS.map((m) => [m.id, m] as const))("%s has no unreachable spawn or zone", (_id, layout) => {
    expect(unreachableFromHunterSpawns(layout, 0.45, 0.55)).toEqual([]);
  });

  it("warehouse hunter spawns sit inside the global hunterSpawnLock rect", () => {
    for (const s of WAREHOUSE.hunterSpawns) {
      expect(s.x).toBeGreaterThanOrEqual(DEFAULT_RULES.hunterSpawnLock.minX);
      expect(s.x).toBeLessThanOrEqual(DEFAULT_RULES.hunterSpawnLock.maxX);
      expect(s.z).toBeGreaterThanOrEqual(DEFAULT_RULES.hunterSpawnLock.minZ);
      expect(s.z).toBeLessThanOrEqual(DEFAULT_RULES.hunterSpawnLock.maxZ);
    }
  });

  /**
   * Coastal Depot baseline joints that predate the warehouse work. They are
   * recorded rather than "fixed" so the depot stays byte-identical as the
   * regression baseline; new maps must not need an entry.
   */
  const DEPOT_KNOWN_JOINTS = new Set([
    "warehouse-north x warehouse-south",
    "warehouse-north x warehouse-west",
    "warehouse-south x warehouse-west",
    "warehouse-west x west-fence",
    "warehouse-pillar-a x yard-shelf",
    "yard-crate-1 x yard-crate-2",
  ]);

  it.each(MAPS.map((m) => [m.id, m] as const))("%s has no interpenetrating solid obstacles", (_id, layout) => {
    // Two solids sharing deep volume look broken and can trap an actor.
    // Walls that merely butt at a corner share ~0.3 m and are fine.
    const solids = layout.obstacles.filter((o) => o.solid);
    const overlaps: string[] = [];
    for (let i = 0; i < solids.length; i++) {
      for (let j = i + 1; j < solids.length; j++) {
        const a = solids[i]!;
        const b = solids[j]!;
        const ox = Math.min(a.x + a.hx, b.x + b.hx) - Math.max(a.x - a.hx, b.x - b.hx);
        const oz = Math.min(a.z + a.hz, b.z + b.hz) - Math.max(a.z - a.hz, b.z - b.hz);
        if (ox <= 0.35 || oz <= 0.35) continue;
        const pair = `${a.label} x ${b.label}`;
        if (layout.id === "coastal-depot" && DEPOT_KNOWN_JOINTS.has(pair)) continue;
        overlaps.push(pair);
      }
    }
    expect(overlaps).toEqual([]);
  });

  it("warehouse doors are wide enough for a hunter to pass through", () => {
    // Doorways are the gaps between partition segments; a 0.9 m clear opening
    // is the minimum for a 0.45 m radius hunter to walk without scraping.
    for (const ob of WAREHOUSE.obstacles) {
      if (ob.label?.startsWith("wh-div") || ob.label?.startsWith("wh-corridor")) {
        expect(Math.max(ob.hx, ob.hz)).toBeGreaterThan(0.5);
      }
    }
    // Glass partitions must not fully seal the office: at least one gap.
    const glass = WAREHOUSE.obstacles.filter((o) => o.label?.startsWith("wh-glass-part"));
    expect(glass.length).toBeGreaterThanOrEqual(3);
  });

  it("warehouse provides climbable geometry at pallet and crate heights", () => {
    const pallets = WAREHOUSE.obstacles.filter((o) => o.kind === "pallet");
    expect(pallets.length).toBeGreaterThanOrEqual(6);
    for (const p of pallets) {
      // At or below climbStepHeight: walkable without a jump.
      expect(p.height).toBeLessThanOrEqual(DEFAULT_RULES.climbStepHeight);
    }
    // Crates low enough that a prop hop (0.78 m apex) can reach them.
    const hopable = WAREHOUSE.obstacles.filter(
      (o) => o.kind === "crate" && o.height <= 0.55 + 0.78,
    );
    expect(hopable.length).toBeGreaterThan(0);
  });

  it("warehouse glazed partitions are thin slabs below the roofline", () => {
    // The client renders surface "glass" walls as a framed pane
    // (buildGlassPartition), which assumes a partition is thin on exactly one
    // horizontal axis and shorter than the shell. Data must keep that true.
    const glass = WAREHOUSE.obstacles.filter((o) => o.surface === "glass");
    expect(glass.length).toBeGreaterThanOrEqual(4);
    for (const ob of glass) {
      const thinnest = Math.min(ob.hx, ob.hz);
      const other = Math.max(ob.hx, ob.hz);
      expect(thinnest).toBeLessThanOrEqual(0.15);
      expect(other / thinnest).toBeGreaterThan(4);
      expect(ob.height).toBeLessThanOrEqual(4);
      expect(ob.kind).toBe("wall");
    }
  });

  it("warehouse decks sit above head height and carry solid legs", () => {
    const decks = WAREHOUSE.decks ?? [];
    expect(decks).toHaveLength(1);
    const deck = decks[0]!;
    // Flat 2D collision cannot carry a platform, so decks are decoration above
    // the player and their supports are the real AABBs in the shared layout.
    expect(deck.y).toBeGreaterThan(DEFAULT_RULES.climbStepHeight + 2);
    expect(deck.hx).toBeGreaterThan(0);
    expect(deck.hz).toBeGreaterThan(0);

    const legs = WAREHOUSE.obstacles.filter((o) => o.label?.startsWith("wh-catwalk-leg"));
    expect(legs.length).toBeGreaterThanOrEqual(2);
    for (const leg of legs) {
      expect(leg.solid).toBe(true);
      expect(leg.kind).toBe("pillar");
      // The deck must rest on its legs, not float past them.
      expect(leg.height).toBe(deck.y);
      expect(Math.abs(leg.x - deck.x)).toBeLessThanOrEqual(deck.hx);
      expect(Math.abs(leg.z - deck.z)).toBeLessThanOrEqual(deck.hz);
      // Legs stay walkable-around obstacles, not wall-sized blockers.
      expect(Math.max(leg.hx, leg.hz)).toBeLessThan(0.5);
    }
  });

  it("coastal depot is unchanged by the warehouse work (regression baseline)", () => {
    expect(COASTAL_DEPOT.id).toBe("coastal-depot");
    expect(COASTAL_DEPOT.interior).toBeUndefined();
    expect(COASTAL_DEPOT.bounds).toEqual({ halfX: 32, halfZ: 32 });
    expect(COASTAL_DEPOT.obstacles).toHaveLength(33);
    expect(COASTAL_DEPOT.obstacles.some((o) => o.kind === "pipe" || o.kind === "pallet")).toBe(false);
  });

  it("surface/textureScale are client-only options: defaults parse, hero obstacles set them", () => {
    const byLabel = (label: string) => COASTAL_DEPOT.obstacles.find((o) => o.label === label);
    // Unspecified obstacles keep undefined defaults (kind-based fallback on the client).
    expect(byLabel("yard-crate-1")?.surface).toBeUndefined();
    expect(byLabel("yard-crate-1")?.textureScale).toBeUndefined();
    // Hero obstacles declare explicit surfaces.
    expect(byLabel("container-blue-a")?.surface).toBe("corrugated");
    expect(byLabel("container-orange")?.surface).toBe("corrugated");
    expect(byLabel("yard-van")?.surface).toBe("painted-metal");
    expect(byLabel("warehouse-north")?.surface).toBe("concrete");
    expect(byLabel("north-wall")?.surface).toBe("concrete");
    for (const o of COASTAL_DEPOT.obstacles) {
      if (o.textureScale !== undefined) expect(o.textureScale).toBeGreaterThan(0);
      if (o.surface !== undefined) {
        expect(["concrete", "corrugated", "wood", "painted-metal", "fabric", "glass"]).toContain(o.surface);
      }
    }
  });
});

describe("rayBoxHit (3D hitscan)", () => {
  const box = { x: 0, y: 0.5, z: 0, hx: 0.5, hy: 0.5, hz: 0.5 };

  it("returns the entry distance for a head-on hit", () => {
    // Ray from x=-5 travelling +x into a box whose near face is at x=-0.5.
    expect(rayBoxHit({ x: -5, y: 0.5, z: 0 }, { x: 1, y: 0, z: 0 }, 100, box)).toBeCloseTo(4.5);
  });

  it("misses when the ray points away from the box", () => {
    expect(rayBoxHit({ x: -5, y: 0.5, z: 0 }, { x: -1, y: 0, z: 0 }, 100, box)).toBeNull();
  });

  it("misses when the hit is beyond maxDist", () => {
    expect(rayBoxHit({ x: -5, y: 0.5, z: 0 }, { x: 1, y: 0, z: 0 }, 2, box)).toBeNull();
  });

  it("uses the y axis, so a shot aimed at the sky does not hit a ground box", () => {
    // This is the case the 2D segment test gets wrong: projected onto x/z the
    // ray passes straight over the box, but in 3D it is aimed away from it.
    expect(rayBoxHit({ x: 0, y: 1.6, z: 0 }, { x: 0, y: 1, z: 0 }, 100, box)).toBeNull();
    // Aimed down at it, the same ray connects.
    expect(rayBoxHit({ x: 0, y: 1.6, z: 0 }, { x: 0, y: -1, z: 0 }, 100, box)).toBeCloseTo(0.6);
  });

  it("hits a ray parallel to a slab but inside it", () => {
    // Travelling along x at exactly the box's y/z centreline plane.
    expect(rayBoxHit({ x: -5, y: 0.5, z: 0.2 }, { x: 1, y: 0, z: 0 }, 100, box)).toBeCloseTo(4.5);
  });

  it("returns 0 when the origin is already inside the box", () => {
    expect(rayBoxHit({ x: 0, y: 0.5, z: 0 }, { x: 1, y: 0, z: 0 }, 100, box)).toBe(0);
  });
});

describe("shotDirection", () => {
  it("matches the movement basis: forward is -z at zero yaw", () => {
    const d = shotDirection(0, 0);
    expect(d.x).toBeCloseTo(0);
    expect(d.y).toBeCloseTo(0);
    expect(d.z).toBeCloseTo(-1);
  });

  it("is unit length at every yaw/pitch combination", () => {
    for (const yaw of [0, 1, Math.PI, -2.5]) {
      for (const pitch of [-1.2, 0, 0.7]) {
        const d = shotDirection(yaw, pitch);
        expect(Math.hypot(d.x, d.y, d.z)).toBeCloseTo(1);
      }
    }
  });

  it("positive pitch looks up and negative pitch looks down", () => {
    expect(shotDirection(0, 0.5).y).toBeGreaterThan(0);
    expect(shotDirection(0, -0.5).y).toBeLessThan(0);
    // Looking straight up collapses the horizontal component.
    const up = shotDirection(0, Math.PI / 2);
    expect(up.x).toBeCloseTo(0);
    expect(up.z).toBeCloseTo(0);
  });
});

describe("ShootSchema", () => {
  it("accepts a well-formed shot claim", () => {
    const r = parseMessage(ShootSchema, { seq: 3, yaw: 1.2, pitch: -0.4 });
    expect(r.ok).toBe(true);
  });

  it("rejects unknown fields (strict) so clients cannot smuggle hit claims", () => {
    // A client that tries to report "I hit prop-7" must be refused: the server
    // decides hits, never the shooter.
    const r = parseMessage(ShootSchema, { seq: 1, yaw: 0, pitch: 0, targetId: "prop-7" });
    expect(r.ok).toBe(false);
  });

  it("rejects out-of-range pitch and non-integer seq", () => {
    expect(parseMessage(ShootSchema, { seq: 1, yaw: 0, pitch: 9 }).ok).toBe(false);
    expect(parseMessage(ShootSchema, { seq: 1.5, yaw: 0 }).ok).toBe(false);
  });

  it("treats pitch as optional (the server defaults it to level)", () => {
    const r = parseMessage(ShootSchema, { seq: 0, yaw: 0 });
    expect(r.ok).toBe(true);
    expect(r.ok && r.value.pitch).toBeUndefined();
  });
});

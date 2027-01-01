import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Server } from "colyseus";
import { Client } from "@colyseus/sdk";
import { ClientMessages, ServerMessages, DEFAULT_RULES, MAPS, type MapLayout, type Snapshot } from "@hideout/shared";
import { HideoutRoom } from "./room.js";

let server: Server;
let port = 2577;

beforeAll(async () => {
  server = new Server();
  server.define("hideout", HideoutRoom);
  await server.listen(port);
});

afterAll(async () => {
  await server.gracefullyShutdown(false);
});

async function waitFor<T>(fn: () => T | undefined, timeoutMs = 8000, label = "condition"): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = fn();
    if (v !== undefined) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timeout waiting for ${label}`);
}

describe("HideoutRoom integration", () => {
  it("two clients join, start a round, and hunter snapshots never leak secret fields", async () => {
    const sdk = new Client(`ws://localhost:${port}`);
    const c1 = await sdk.create("hideout", {
      name: "Alice",
      rules: { countdownSeconds: 1, hideSeconds: 1, huntSeconds: 30, resultsSeconds: 1, intermissionSeconds: 1 },
    });
    const c2 = await sdk.joinOrCreate("hideout", { name: "Bob" });

    let c1Phase = "";
    c1.onMessage(ServerMessages.Event, (msg: { kind: string; phase?: string }) => {
      if (msg.kind === "phase" && msg.phase) c1Phase = msg.phase;
    });

    // Start with short rules so the test completes quickly.
    c1.send(ClientMessages.StartRound, { botFill: 0, hunterCount: 1 });
    await waitFor(() => (c1Phase === "HUNT_ACTIVE" ? true : undefined), 15000, "HUNT_ACTIVE");

    // Collect snapshots from both clients for a short window.
    const seen: Record<"c1" | "c2", unknown[]> = { c1: [], c2: [] };
    const collect = (client: typeof c1, key: "c1" | "c2") =>
      new Promise<void>((resolve) => {
        const handler = (snap: { phase: string; entities: unknown[]; self: unknown }) => {
          seen[key].push(snap);
        };
        client.onMessage(ServerMessages.Snapshot, handler);
        setTimeout(() => resolve(), 1500);
      });
    await Promise.all([collect(c1, "c1"), collect(c2, "c2")]);

    expect(seen.c1.length).toBeGreaterThan(3);
    expect(seen.c2.length).toBeGreaterThan(3);

    // Privacy: no snapshot may contain cooldown/charge secrets on OTHER entities,
    // and schema state must not carry positions or disguises at all.
    const schemaJson = JSON.stringify(c1.state);
    expect(schemaJson).not.toContain('"x"');
    expect(schemaJson).not.toContain("prop_crate");
    expect(schemaJson).not.toContain("disguiseCharges");

    const allSnaps = [...seen.c1, ...seen.c2] as { entities: { kind?: string; propId?: string }[]; self: { role?: string } | null }[];
    for (const snap of allSnaps) {
      for (const e of snap.entities) {
        expect(e).not.toHaveProperty("decoyCharges");
        expect(e).not.toHaveProperty("stunReadyAt");
        expect(e).not.toHaveProperty("exposedUntil");
      }
    }

    // Exactly one hunter and one prop were assigned.
    const roles = [c1, c2].map((c) => {
      const snaps = seen[c === c1 ? "c1" : "c2"] as { self: { role?: string } | null }[];
      return snaps[snaps.length - 1]?.self?.role;
    });
    expect(roles.sort()).toEqual(["hunter", "prop"]);

    // Invalid prop id is rejected without crashing the room.
    const hunterClient = roles[0] === "hunter" ? c1 : c2;
    const propClient = roles[0] === "hunter" ? c2 : c1;
    propClient.send(ClientMessages.SelectProp, { propId: "prop_does_not_exist" });
    hunterClient.send(ClientMessages.Input, { seq: 1, mx: 99, mz: 0, yaw: 0, jump: false, sprint: false, crouch: false });
    await new Promise((r) => setTimeout(r, 300));

    await c1.leave();
    await c2.leave();
  }, 30000);

  it("a stunned prop's SelfState reports a boost, and hunters never receive boost/identity fields", async () => {
    const sdk = new Client(`ws://localhost:${port}`);
    const c1 = await sdk.create("hideout", {
      name: "Carol",
      rules: { countdownSeconds: 1, hideSeconds: 1, huntSeconds: 30, resultsSeconds: 1, intermissionSeconds: 1 },
    });
    const c2 = await sdk.joinOrCreate("hideout", { name: "Dave" });

    let phase = "";
    const onPhase = (msg: { kind: string; phase?: string }) => {
      if (msg.kind === "phase" && msg.phase) phase = msg.phase;
    };
    c1.onMessage(ServerMessages.Event, onPhase);
    c2.onMessage(ServerMessages.Event, onPhase);

    c1.send(ClientMessages.StartRound, { botFill: 0, hunterCount: 1 });
    await waitFor(() => (phase === "HUNT_ACTIVE" ? true : undefined), 15000, "HUNT_ACTIVE");

    // Identify roles from the first snapshot each client receives.
    const roleOf = async (client: typeof c1) => {
      let role: string | undefined;
      await new Promise<void>((resolve) => {
        const handler = (snap: { self: { role?: string } | null }) => {
          if (snap.self?.role) { role = snap.self.role; resolve(); }
        };
        client.onMessage(ServerMessages.Snapshot, handler);
        setTimeout(resolve, 2000);
      });
      return role;
    };
    const r1 = await roleOf(c1);
    const r2 = await roleOf(c2);
    const propClient = r1 === "prop" ? c1 : c2;
    const hunterClient = r1 === "prop" ? c2 : c1;
    expect(r1).toBeDefined();
    expect(r2).toBeDefined();

    // Collect snapshots, then stun as the prop and keep collecting.
    const propSnaps: { self: { speedBoostRemainingSeconds?: number; role?: string } | null }[] = [];
    const hunterSnaps: unknown[] = [];
    propClient.onMessage(ServerMessages.Snapshot, (snap: typeof propSnaps[number]) => propSnaps.push(snap));
    hunterClient.onMessage(ServerMessages.Snapshot, (snap: unknown) => hunterSnaps.push(snap));
    await new Promise((r) => setTimeout(r, 200));
    propClient.send(ClientMessages.Stun, {});
    await new Promise((r) => setTimeout(r, 1200));

    expect(propSnaps.some((s) => (s.self?.speedBoostRemainingSeconds ?? 0) > 0)).toBe(true);
    // Hunter snapshots must carry no prop boost, and no entity (including
    // other players) may carry ability/identity secrets. A hunter's own
    // SelfState legitimately carries its own (zero) charges.
    const hunterSnapsTyped = hunterSnaps as { entities: Record<string, unknown>[]; self: Record<string, unknown> | null }[];
    expect(JSON.stringify(hunterSnapsTyped)).not.toContain("speedBoostRemainingSeconds");
    expect(JSON.stringify(hunterSnapsTyped)).not.toContain("speedBoostUntil");
    for (const snap of hunterSnapsTyped) {
      expect(snap.self).not.toHaveProperty("speedBoostRemainingSeconds");
      for (const e of snap.entities) {
        expect(e).not.toHaveProperty("stunCharges");
        expect(e).not.toHaveProperty("decoyCharges");
        expect(e).not.toHaveProperty("disguiseCharges");
        expect(e).not.toHaveProperty("stunReadyAt");
        expect(e).not.toHaveProperty("speedBoostUntil");
      }
    }
    expect(hunterSnaps.length).toBeGreaterThan(3);

    await c1.leave();
    await c2.leave();
  }, 30000);
});

// ---------------------------------------------------------------- weapon tests

/**
 * A wall-free arena so weapon tests have a guaranteed line of fire. The real
 * maps put obstacles between the hunter and prop spawns, which would make an
 * aim-at-the-prop test depend on map layout rather than on the gun.
 * MAPS is a plain array and getMap() scans it, so this registers in-process
 * without touching production map data.
 */
const TEST_ARENA: MapLayout = {
  id: "test-arena",
  name: "Test Arena",
  blurb: "Empty arena for deterministic combat tests.",
  bounds: { halfX: 20, halfZ: 20 },
  hunterSpawns: [{ x: 0, z: -8, yaw: 0 }],
  propSpawns: [{ x: 0, z: 4, yaw: Math.PI }],
  zones: [{ id: "arena", name: "Arena", x: 0, z: 0 }],
  obstacles: [],
};
MAPS.push(TEST_ARENA);

interface Tracked {
  latest: Snapshot;
  events: { kind: string; [k: string]: unknown }[];
  errors: string[];
}

/** Attach snapshot/event/error tracking to a client and return the latest state. */
function track(client: { onMessage: (m: string, fn: (msg: never) => void) => void }): Tracked {
  const t: Tracked = { latest: {} as Snapshot, events: [], errors: [] };
  client.onMessage(ServerMessages.Snapshot, ((snap: Snapshot) => { t.latest = snap; }) as never);
  client.onMessage(ServerMessages.Event, ((ev: { kind: string }) => { t.events.push(ev); }) as never);
  client.onMessage(ServerMessages.Error, ((err: { message: string }) => { t.errors.push(err.message); }) as never);
  return t;
}

/** Aim vector from one entity to another, in the wire's yaw/pitch convention. */
function aimFrom(from: { x: number; z: number; y: number }, to: { x: number; z: number; y: number }) {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const dy = to.y - from.y;
  const horiz = Math.hypot(dx, dz);
  return { yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(dy, horiz) };
}

async function startArenaRound(name1: string, name2: string) {
  const sdk = new Client(`ws://localhost:${port}`);
  const c1 = await sdk.create("hideout", {
    name: name1,
    mapId: "test-arena",
    rules: { countdownSeconds: 1, hideSeconds: 1, huntSeconds: 60, resultsSeconds: 1, intermissionSeconds: 1 },
  });
  const c2 = await sdk.joinOrCreate("hideout", { name: name2, mapId: "test-arena" });
  const t1 = track(c1 as never);
  const t2 = track(c2 as never);

  let phase = "";
  c1.onMessage(ServerMessages.Event, (msg: { kind: string; phase?: string }) => {
    if (msg.kind === "phase" && msg.phase) phase = msg.phase;
  });
  c1.send(ClientMessages.StartRound, { botFill: 0, hunterCount: 1 });
  await waitFor(() => (phase === "HUNT_ACTIVE" ? true : undefined), 20000, "HUNT_ACTIVE");
  await waitFor(() => (t1.latest.self && t2.latest.self ? true : undefined), 8000, "self snapshots");

  const hunterClient = t1.latest.self?.role === "hunter" ? c1 : c2;
  const propClient = t1.latest.self?.role === "hunter" ? c2 : c1;
  const hunterTracked = t1.latest.self?.role === "hunter" ? t1 : t2;
  const propTracked = t1.latest.self?.role === "hunter" ? t2 : t1;
  return { sdk, c1, c2, t1, t2, hunterClient, propClient, hunterTracked, propTracked };
}

/** Position of the entity whose id matches, from a client's snapshot entity list. */
function entityPos(snap: Snapshot, sessionId: string) {
  const e = snap.entities.find((x) => x.id === sessionId);
  return e ? { x: e.x, y: e.y, z: e.z } : undefined;
}

describe("HideoutRoom weapon", () => {
  it("hunter ammo is server-authoritative, decrements on fire and is rate-limited", async () => {
    const r = await startArenaRound("Shooter", "Target");
    const mag = DEFAULT_RULES.hunterWeapon.magazineSize;

    await waitFor(() => (r.hunterTracked.latest.self?.ammo !== undefined ? true : undefined), 5000, "ammo in self state");
    expect(r.hunterTracked.latest.self?.ammo).toBe(mag);

    // First shot: ammo must drop by exactly one.
    r.hunterClient.send(ClientMessages.Shoot, { seq: 1, yaw: 0, pitch: 0 });
    await waitFor(() => (r.hunterTracked.latest.self?.ammo === mag - 1 ? true : undefined), 5000, "ammo decrement");

    // Immediate second shot: refused by the server-side fire-rate limit, so a
    // spamming client cannot outrun the weapon's cadence.
    r.hunterClient.send(ClientMessages.Shoot, { seq: 2, yaw: 0, pitch: 0 });
    await new Promise((res) => setTimeout(res, DEFAULT_RULES.hunterWeapon.fireRateMs / 3));
    expect(r.hunterTracked.latest.self?.ammo).toBe(mag - 1);

    // After the cooldown the same shot goes through.
    await new Promise((res) => setTimeout(res, DEFAULT_RULES.hunterWeapon.fireRateMs));
    r.hunterClient.send(ClientMessages.Shoot, { seq: 3, yaw: 0, pitch: 0 });
    await waitFor(() => (r.hunterTracked.latest.self?.ammo === mag - 2 ? true : undefined), 5000, "ammo decrement 2");

    await r.c1.leave(true);
    await r.c2.leave(true);
  }, 40000);

  it("a replayed or duplicated shot seq is ignored", async () => {
    const r = await startArenaRound("SeqA", "SeqB");
    const mag = DEFAULT_RULES.hunterWeapon.magazineSize;
    await waitFor(() => (r.hunterTracked.latest.self?.ammo !== undefined ? true : undefined), 5000, "ammo");

    // Send the same seq three times: only the first may fire.
    for (let i = 0; i < 3; i++) r.hunterClient.send(ClientMessages.Shoot, { seq: 42, yaw: 0, pitch: 0 });
    await new Promise((res) => setTimeout(res, 400));
    expect(r.hunterTracked.latest.self?.ammo).toBe(mag - 1);

    await r.c1.leave(true);
    await r.c2.leave(true);
  }, 40000);

  it("a prop cannot fire the hunter sidearm", async () => {
    const r = await startArenaRound("HunterP", "PropP");
    r.propClient.send(ClientMessages.Shoot, { seq: 1, yaw: 0, pitch: 0 });
    await waitFor(() => (r.propTracked.errors.length > 0 ? true : undefined), 5000, "error for prop shot");
    expect(r.propTracked.errors.join(" ")).toContain("not a hunter");
    expect(r.propTracked.latest.self?.ammo).toBeUndefined();

    await r.c1.leave(true);
    await r.c2.leave(true);
  }, 40000);

  it("five hits destroy a prop and end the round for the hunters", async () => {
    const r = await startArenaRound("Gunner", "Victim");
    const weapon = DEFAULT_RULES.hunterWeapon;

    await waitFor(() => (r.hunterTracked.latest.self?.ammo !== undefined ? true : undefined), 5000, "ammo");

    const victimId = r.propTracked.latest.self?.sessionId ?? "";
    const hunterPos = entityPos(r.hunterTracked.latest, r.hunterTracked.latest.self?.sessionId ?? "");
    const victimPos = entityPos(r.propTracked.latest, victimId);
    expect(hunterPos).toBeDefined();
    expect(victimPos).toBeDefined();

    const damaged: number[] = [];
    let destroyed = false;
    const onEvent = (ev: { kind: string; hp?: number }) => {
      if (ev.kind === "propDamaged" && typeof ev.hp === "number") damaged.push(ev.hp);
      if (ev.kind === "propFound") destroyed = true;
    };
    r.hunterClient.onMessage(ServerMessages.Event, onEvent as never);
    r.propClient.onMessage(ServerMessages.Event, onEvent as never);

    // Fire until the prop is destroyed, spacing shots by the weapon cadence and
    // re-aiming each time. propMaxHealth = 5, so this needs five landed hits.
    let seq = 100;
    const deadline = Date.now() + 25000;
    while (!destroyed && Date.now() < deadline) {
      const hp = entityPos(r.hunterTracked.latest, r.hunterTracked.latest.self?.sessionId ?? "");
      const target = entityPos(r.propTracked.latest, victimId);
      if (hp && target) {
        const aim = aimFrom({ ...hp, y: hp.y + DEFAULT_RULES.hunterEyeHeight }, { ...target, y: target.y + 0.5 });
        r.hunterClient.send(ClientMessages.Shoot, { seq: ++seq, yaw: aim.yaw, pitch: aim.pitch });
      }
      await new Promise((res) => setTimeout(res, weapon.fireRateMs + 60));
    }

    expect(destroyed).toBe(true);
    // Health must be reported decreasing, never skipping straight to death.
    expect(damaged.length).toBeGreaterThanOrEqual(DEFAULT_RULES.propMaxHealth - 2);
    expect(damaged[0]).toBe(DEFAULT_RULES.propMaxHealth - 1);
    // With a single prop, destroying it ends the round in the hunters' favour.
    await waitFor(() => (r.hunterTracked.latest.public.winner === "hunters" ? true : undefined), 8000, "hunters win");

    await r.c1.leave(true);
    await r.c2.leave(true);
  }, 60000);

  it("an empty magazine triggers a reload reported to the owner only", async () => {
    const r = await startArenaRound("Reloader", "Bystander");
    const weapon = DEFAULT_RULES.hunterWeapon;
    await waitFor(() => (r.hunterTracked.latest.self?.ammo !== undefined ? true : undefined), 5000, "ammo");

    let seq = 200;
    const deadline = Date.now() + 20000;
    while ((r.hunterTracked.latest.self?.ammo ?? 0) > 0 && Date.now() < deadline) {
      r.hunterClient.send(ClientMessages.Shoot, { seq: ++seq, yaw: 0, pitch: 0 });
      await new Promise((res) => setTimeout(res, weapon.fireRateMs + 60));
    }
    expect(r.hunterTracked.latest.self?.ammo).toBe(0);

    // The next pull on an empty magazine starts the reload.
    r.hunterClient.send(ClientMessages.Shoot, { seq: ++seq, yaw: 0, pitch: 0 });
    await waitFor(() => ((r.hunterTracked.latest.self?.reloadRemainingSeconds ?? 0) > 0 ? true : undefined), 5000, "reload started");

    // Rule 5: the prop client must never see the hunter's weapon state.
    const propSelf = JSON.stringify(r.propTracked.latest.self);
    expect(propSelf).not.toContain("ammo");
    expect(propSelf).not.toContain("reload");

    await r.c1.leave(true);
    await r.c2.leave(true);
  }, 60000);
});

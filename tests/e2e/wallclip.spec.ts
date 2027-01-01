import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Step 4b wall-clipping e2e gate (docs/architecture/PHASE2_MIGRATION_PLAN.md
 * Step 4b + decision D12; audit §11 line 393: "e2e wall-clipping test re-run
 * per asset batch"). Two phases:
 *
 * Phase A (live now) — collider-behaviour parity. Joins a warehouse room,
 * draws the prop role, drives it into a warehouse wall at sprint (shell wall
 * preferred; partition-wall fallback for spawns boxed in by partitions) and
 * samples predicted positions. The capsule surface must never penetrate the
 * wall face by more than 5 cm (equivalently: the capsule centre stays within
 * capsule radius + 5 cm of the face), and the default run vs the
 * `?assets=glb&forceWebGL=1` run must agree within epsilon — colliders are
 * layout-derived, so any divergence means the authored-asset seam broke
 * collider construction.
 *
 * Phase B (inert until Step 5 tagging) — visual-vs-AABB divergence. Traverses
 * `userData.aabb`-tagged obstacle groups; for each solid obstacle with
 * authored children (Step 5 marks swapped-in children with
 * `userData.authored`; until then the group-level flag is honoured so the
 * fixture below can demonstrate the gate), compares the authored child world
 * bounds against the layout AABB. Hard assert: no undershoot > 5 cm on solid
 * faces (a mesh smaller than its collider = the player visibly clips through
 * the wall). Overshoot is allowed and recorded. While nothing is tagged the
 * phase skips-with-warning (green-but-inert). A deliberately shrunk fixture
 * mesh MUST fail the check — demonstrated and reverted in the third test.
 *
 * The per-run report (worst divergence, penetration deltas) is printed and
 * merged into <repo>/test-results/wallclip-report.json for Step 8 batch
 * evidence.
 *
 * URLs: the "default" run is the procedural path (`?fastRound=1` is the
 * existing test affordance for phase timers, used by game/perf specs too);
 * the second run adds the authored-asset flag and the headless-CI WebGL 2
 * convention (`?forceWebGL=1`, per audit §6).
 */

declare global {
  interface Window {
    __hideoutRuntime?: unknown;
  }
}

/** Plan tolerance: penetration no deeper than capsule radius + 5 cm past the face. */
const PENETRATION_TOL_M = 0.05;
/** Parity epsilon between the default and ?assets=glb runs (metres). */
const PARITY_EPS_M = 0.05;
/** Phase B undershoot tolerance on solid faces (metres). */
const UNDERSHOOT_TOL_M = 0.05;
/** Final gap tolerance proving the prop actually reached the wall (metres). */
const CONTACT_TOL_M = 0.25;
/** Shared rules.climbStepHeight — boxes at or below this are stepped over. */
const CLIMB_STEP_HEIGHT_M = 0.55;
const DRIVE_TIMEOUT_MS = 14_000;
/**
 * Attempt budget. Role draws and prop spawns are server-shuffled per round
 * (room.ts assignRolesAndSpawns), so a run can draw the hunter role or a
 * spawn boxed in by partitions (6 of the 18 frozen-warehouse prop spawns have
 * no clear straight corridor to any shell wall; verified offline against the
 * shared map data at prop radii 0.38-0.7 — the partition-wall fallback in
 * wallPlans covers those). The budget covers a run of unlucky draws; every
 * attempt is lobby-driven, so a burned attempt self-heals on the next lobby.
 */
const ATTEMPT_BUDGET = 6;

const REPORT_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "test-results", "wallclip-report.json");

interface ObBox {
  x: number; z: number; hx: number; hz: number; height: number;
  solid: boolean; base?: number; label?: string; kind?: string;
}
interface LayoutView {
  bounds: { halfX: number; halfZ: number };
  obstacles: ObBox[];
}
interface RuntimeState {
  role: "hunter" | "prop" | null;
  phase: string | null;
  alive: boolean;
  propId: string | null;
  propHeight: number | null;
  radius: number | null;
  position: { x: number; y: number; z: number } | null;
  usingRapier: boolean;
}
interface WallPlan {
  label: string;
  axis: "x" | "z";
  /** Inward normal sign: +1 when the spawn side is the +axis side of the face. */
  normalSign: 1 | -1;
  face: number;
  key: string;
  distance: number;
  /** True for the four wh-shell-* perimeter walls (preferred targets). */
  shell: boolean;
}
interface DriveMetrics {
  wallLabel: string;
  propId: string | null;
  radius: number;
  usingRapier: boolean;
  sampleCount: number;
  displacement: number;
  maxPenetration: number;
  finalGap: number;
  died: boolean;
  attempts: number;
}

const MOVABLE_PHASES = new Set(["PROP_HIDE", "HUNT_ACTIVE", "OVERTIME"]);

/** Read the lightweight e2e state (position/role) — scene/layout excluded on purpose. */
function readState(page: Page) {
  return page.evaluate(() => {
    const rt = window.__hideoutRuntime as { e2e?: RuntimeState } | undefined;
    if (!rt || !rt.e2e) return null;
    const e = rt.e2e;
    return {
      role: e.role, phase: e.phase, alive: e.alive, propId: e.propId,
      propHeight: e.propHeight, radius: e.radius, position: e.position,
      usingRapier: e.usingRapier,
    } satisfies RuntimeState;
  });
}

function readLayout(page: Page) {
  return page.evaluate(() => {
    const rt = window.__hideoutRuntime as { e2e?: { layout: LayoutView } } | undefined;
    if (!rt || !rt.e2e) return null;
    const l = rt.e2e.layout;
    return {
      bounds: l.bounds,
      obstacles: l.obstacles.map((o) => ({
        x: o.x, z: o.z, hx: o.hx, hz: o.hz, height: o.height,
        solid: o.solid, base: o.base, label: o.label, kind: o.kind,
      })),
    } satisfies LayoutView;
  });
}

/**
 * Wall drive candidates derived from the live layout: every solid `wall`-kind
 * obstacle face that the spawn looks straight at along one world axis
 * (the movement basis is camera-yaw 0 in tests, so a single held key drives
 * along exactly one axis). Shell walls (wh-shell-*) are preferred; partition
 * walls are the fallback because 6 of the 18 frozen-warehouse prop spawns
 * have NO clear straight corridor to any shell wall (verified offline against
 * packages/shared map data at radii 0.38-0.7). Sorted shell-first, then by
 * distance.
 */
function wallPlans(layout: LayoutView, spawn: { x: number; z: number }): WallPlan[] {
  const out: WallPlan[] = [];
  for (const ob of layout.obstacles) {
    if (ob.kind !== "wall" || !ob.solid) continue;
    // Thin axis: the axis whose half-extent is smaller carries the two faces.
    const thinZ = ob.hz <= ob.hx;
    const axis: "x" | "z" = thinZ ? "z" : "x";
    const c = thinZ ? ob.z : ob.x;
    const h = thinZ ? ob.hz : ob.hx;
    const longC = thinZ ? ob.x : ob.z;
    const longH = thinZ ? ob.hx : ob.hz;
    const s = thinZ ? spawn.z : spawn.x;
    const other = thinZ ? spawn.x : spawn.z;
    for (const sign of [1, -1] as const) {
      const face = c + sign * h;
      // The spawn must be outside the face, and orthogonally within the
      // face's long-axis span (otherwise the drive would slide past it).
      if (Math.sign(s - face) !== sign) continue;
      if (Math.abs(other - longC) > longH) continue;
      out.push({
        label: ob.label ?? "?",
        axis,
        normalSign: sign,
        face,
        key: thinZ ? (sign === 1 ? "KeyW" : "KeyS") : (sign === 1 ? "KeyA" : "KeyD"),
        distance: Math.abs(s - face),
        shell: (ob.label ?? "").startsWith("wh-shell-"),
      });
    }
  }
  out.sort((a, b) => Number(b.shell) - Number(a.shell) || a.distance - b.distance);
  return out;
}

/** 2D segment-vs-inflated-AABB overlap (slab method). */
function segmentHitsBox(x0: number, z0: number, x1: number, z1: number, minX: number, minZ: number, maxX: number, maxZ: number): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = x1 - x0;
  const dz = z1 - z0;
  const slab = (p: number, d: number, lo: number, hi: number): boolean => {
    if (Math.abs(d) < 1e-12) return p >= lo && p <= hi;
    let a = (lo - p) / d;
    let b = (hi - p) / d;
    if (a > b) { const t = a; a = b; b = t; }
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, b);
    return t0 <= t1;
  };
  return slab(x0, dx, minX, maxX) && slab(z0, dz, minZ, maxZ);
}

/** Labels of the solid obstacles blocking the straight sprint corridor to the wall. */
function corridorBlockers(spawn: { x: number; z: number }, wall: WallPlan, radius: number, propHeight: number, layout: LayoutView): string[] {
  const end = wall.axis === "z" ? { x: spawn.x, z: wall.face } : { x: wall.face, z: spawn.z };
  const blockers: string[] = [];
  for (const ob of layout.obstacles) {
    if (ob.label === wall.label) continue;
    if (!ob.solid) continue;
    const base = ob.base ?? 0;
    // Overhangs whose underside clears the prop's head are walked under.
    if (base > 0 && base >= propHeight) continue;
    // Floor boxes at or below the step height are climbed, not blocked.
    if (base === 0 && ob.height <= CLIMB_STEP_HEIGHT_M) continue;
    if (segmentHitsBox(
      spawn.x, spawn.z, end.x, end.z,
      ob.x - ob.hx - radius, ob.z - ob.hz - radius,
      ob.x + ob.hx + radius, ob.z + ob.hz + radius,
    )) blockers.push(ob.label ?? "?");
  }
  return blockers;
}

/** True when the straight sprint corridor from spawn to the wall face is free of blockers. */
function corridorClear(spawn: { x: number; z: number }, wall: WallPlan, radius: number, propHeight: number, layout: LayoutView): boolean {
  return corridorBlockers(spawn, wall, radius, propHeight, layout).length === 0;
}

/** Nearest wall face (shell first) with a clear straight sprint corridor from the spawn. */
function pickWall(state: RuntimeState, layout: LayoutView): WallPlan | null {
  if (!state.position || state.radius === null || state.propHeight === null) return null;
  for (const w of wallPlans(layout, state.position)) {
    if (corridorClear(state.position, w, state.radius, state.propHeight, layout)) return w;
  }
  return null;
}

/** Signed capsule-surface gap to the wall face: > 0 in front, < 0 = penetration. */
function gapToWall(pos: { x: number; z: number }, wall: WallPlan, radius: number): number {
  const coord = wall.axis === "z" ? pos.z : pos.x;
  return (coord - wall.face) * wall.normalSign - radius;
}

/**
 * Hold the drive key + sprint into the chosen wall, sampling the predicted
 * position every ~100 ms until the prop stalls against the wall (or the
 * drive times out / the prop dies).
 */
async function driveIntoWall(page: Page, wall: WallPlan, radius: number, attempts: number): Promise<DriveMetrics> {
  const startState = await readState(page);
  const start = startState?.position;
  if (!start) throw new Error("driveIntoWall: no position at drive start");
  await page.keyboard.down(wall.key);
  await page.keyboard.down("ShiftLeft");

  const samples: Array<{ x: number; z: number }> = [{ x: start.x, z: start.z }];
  let last: { x: number; z: number } = { x: start.x, z: start.z };
  let stillSince = Date.now();
  const t0 = Date.now();
  let died = false;
  let usingRapier = startState?.usingRapier ?? false;
  let propId = startState?.propId ?? null;

  while (Date.now() - t0 < DRIVE_TIMEOUT_MS) {
    await page.waitForTimeout(100);
    const st = await readState(page);
    if (!st || !st.position) break;
    usingRapier = st.usingRapier;
    propId = st.propId;
    if (!st.alive) { died = true; break; }
    samples.push({ x: st.position.x, z: st.position.z });
    if (Math.hypot(st.position.x - last.x, st.position.z - last.z) < 0.02) {
      if (Date.now() - stillSince > 600) break; // stalled against geometry
    } else {
      stillSince = Date.now();
    }
    last = samples[samples.length - 1]!;
  }
  // Keep pressing into the wall briefly, then take steady-state samples.
  const settleDeadline = Date.now() + 900;
  while (Date.now() < settleDeadline) {
    await page.waitForTimeout(100);
    const st = await readState(page);
    if (st?.position && st.alive) samples.push({ x: st.position.x, z: st.position.z });
  }
  await page.keyboard.up(wall.key);
  await page.keyboard.up("ShiftLeft");

  let maxPen = 0;
  for (const s of samples) {
    const gap = gapToWall(s, wall, radius);
    if (-gap > maxPen) maxPen = -gap;
  }
  const final = samples[samples.length - 1]!;
  return {
    wallLabel: wall.label,
    propId,
    radius,
    usingRapier,
    sampleCount: samples.length,
    displacement: Math.hypot(final.x - start.x, final.z - start.z),
    maxPenetration: maxPen,
    finalGap: gapToWall(final, wall, radius),
    died,
    attempts,
  };
}

/** Wait until the server phase equals `phase` (the runtime mirrors the snapshot). */
async function waitForPhase(page: Page, phase: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const st = await readState(page);
    if (st?.phase === phase) return true;
    await page.waitForTimeout(250);
  }
  return false;
}

/**
 * Lobby helper: the Start-round button is disabled until humans + botFill >= 2,
 * so ensure at least one bot, then start. Returns false when the lobby panel
 * is not on screen (caller retries on the next attempt).
 */
async function startRoundFromLobby(page: Page): Promise<boolean> {
  const lobby = page.locator(".lobby-panel");
  if (!(await lobby.isVisible().catch(() => false))) return false;
  const botText = (await page.locator(".bot-fill b").textContent().catch(() => null)) ?? "0";
  if (Number(botText) < 1) {
    await page.getByRole("button", { name: /More bots/ }).click();
    await page.waitForTimeout(300);
  }
  const start = page.getByRole("button", { name: /Start round/ });
  await expect(start).toBeEnabled({ timeout: 10_000 });
  await start.click();
  return true;
}

async function waitForPropRound(page: Page, timeoutMs: number): Promise<RuntimeState | null> {
  const deadline = Date.now() + timeoutMs;
  let last: RuntimeState | null = null;
  while (Date.now() < deadline) {
    const st = await readState(page);
    if (st) last = st;
    if (st && st.role === "hunter") return null; // role is server-fixed for the round
    if (st && st.role === "prop" && st.alive && st.position && st.phase && MOVABLE_PHASES.has(st.phase)) return st;
    await page.waitForTimeout(250);
  }
  console.log(`[wallclip] waitForPropRound timed out; last state: ${JSON.stringify(last)}`);
  return null;
}

/**
 * Full Phase A run against one URL: join warehouse, draw prop, drive into a
 * warehouse wall. Every attempt starts from the lobby — after room create and
 * after each finished round the server returns to WAITING_FOR_PLAYERS on its
 * own (ROUND_RESULTS -> INTERMISSION -> lobby), so no Rematch-button racing
 * is needed; a bad draw (hunter role, no clear corridor) simply burns one
 * attempt while the next lobby arrives.
 */
async function runPhaseA(page: Page, url: string, callsign: string): Promise<DriveMetrics> {
  await page.goto(url);
  const card = page.getByRole("radio", { name: /Ironside Warehouse/i });
  await expect(card).toBeVisible({ timeout: 20000 });
  await card.click();
  await page.getByPlaceholder(/callsign|e\.g\./i).fill(callsign);
  await page.getByRole("button", { name: /Create room/ }).click();
  await expect(page.getByText("Lobby — Ironside Warehouse")).toBeVisible({ timeout: 20000 });
  await page.getByRole("button", { name: /More bots/ }).click();
  await page.waitForFunction(() => Boolean(window.__hideoutRuntime), undefined, { timeout: 40000 });
  const layout = await readLayout(page);
  if (!layout) throw new Error("Phase A: runtime layout unavailable");

  const attempts: Array<Record<string, unknown>> = [];
  for (let attempt = 1; attempt <= ATTEMPT_BUDGET; attempt++) {
    // Wait for the lobby (in progress round: hunt 30 s + results + intermission
    // under fastRound; the very first attempt is already in the lobby).
    const inLobby = await waitForPhase(page, "WAITING_FOR_PLAYERS", 120_000);
    if (!inLobby) {
      attempts.push({ attempt, outcome: "lobby-timeout" });
      console.log(`[wallclip] attempt ${attempt}: lobby not reached within 120s`);
      continue;
    }
    if (!(await startRoundFromLobby(page))) {
      attempts.push({ attempt, outcome: "lobby-ui-missing" });
      console.log(`[wallclip] attempt ${attempt}: lobby panel not visible`);
      await page.waitForTimeout(2000);
      continue;
    }

    const state = await waitForPropRound(page, 30_000);
    if (!state) {
      attempts.push({ attempt, outcome: "no-prop-round" });
      console.log(`[wallclip] attempt ${attempt}: hunter role or no live prop within 30s`);
      continue;
    }

    const wall = pickWall(state, layout);
    if (!wall || state.radius === null) {
      const walls = wallPlans(layout, state.position!).map((w) => ({
        wall: w.label,
        shell: w.shell,
        dist: Number(w.distance.toFixed(2)),
        blockers: corridorBlockers(state.position!, w, state.radius ?? 0.5, state.propHeight ?? 1, layout),
      }));
      attempts.push({ attempt, outcome: "no-clear-corridor", spawn: state.position, walls });
      console.log(`[wallclip] attempt ${attempt}: spawn (${state.position.x.toFixed(1)},${state.position.z.toFixed(1)}) has no clear corridor — ${JSON.stringify(walls)}`);
      continue;
    }

    const metrics = await driveIntoWall(page, wall, state.radius, attempt);
    const reached = !metrics.died && metrics.finalGap <= CONTACT_TOL_M;
    attempts.push({ attempt, outcome: reached ? "reached" : metrics.died ? "died" : "stalled", wall: metrics.wallLabel, metrics });
    console.log(`[wallclip] attempt ${attempt}: wall ${metrics.wallLabel} => ${JSON.stringify(metrics)}`);
    if (reached) {
      saveReport(`phaseAAttempts-${callsign}`, { url, attempts, success: metrics });
      return metrics;
    }
  }
  saveReport(`phaseAAttempts-${callsign}`, { url, attempts, success: null });
  throw new Error(`Phase A: no wall drive completed within ${ATTEMPT_BUDGET} attempts (${url})`);
}

/** Join a warehouse room far enough to have the map scene built (no round start needed). */
async function joinWarehouseForScene(page: Page, url: string, callsign: string): Promise<void> {
  await page.goto(url);
  const card = page.getByRole("radio", { name: /Ironside Warehouse/i });
  await expect(card).toBeVisible({ timeout: 20000 });
  await card.click();
  await page.getByPlaceholder(/callsign|e\.g\./i).fill(callsign);
  await page.getByRole("button", { name: /Create room/ }).click();
  await expect(page.getByText("Lobby — Ironside Warehouse")).toBeVisible({ timeout: 20000 });
  await page.waitForFunction(
    () => Boolean((window.__hideoutRuntime as { e2e?: { mapGroup: unknown } } | undefined)?.e2e?.mapGroup),
    undefined,
    { timeout: 40000 },
  );
}

/* ------------------------------------------------------------------ */
/* In-page helpers — self-contained (serialized into the page).        */
/* ------------------------------------------------------------------ */

interface PhaseBResult {
  error?: string;
  taggedCount: number;
  results: Array<{
    label: string;
    checked: boolean;
    source?: string;
    reason?: string;
    undershoot?: Record<string, number>;
    overshoot?: Record<string, number>;
    worstUndershoot?: number;
    worstFace?: string;
  }>;
}

interface BoundsLike {
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
}
interface Object3DLike {
  geometry?: { boundingBox?: BoundsLike | undefined; computeBoundingBox(): void } | undefined;
  matrixWorld: { elements: number[] };
}
interface GroupLike {
  updateWorldMatrix(updateParents: boolean, updateChildren: boolean): void;
  traverse(cb: (o: Object3DLike) => void): void;
}

/** World-space bounds of a subtree without importing three (matrixWorld corners). */
function boundsOf(root: GroupLike): { min: number[]; max: number[] } {
  root.updateWorldMatrix(true, true);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  root.traverse((o) => {
    const geom = o.geometry;
    if (!geom) return;
    if (!geom.boundingBox) geom.computeBoundingBox();
    const bb = geom.boundingBox;
    const el = o.matrixWorld.elements;
    for (let i = 0; i < 8; i++) {
      const x = i & 1 ? bb.max.x : bb.min.x;
      const y = i & 2 ? bb.max.y : bb.min.y;
      const z = i & 4 ? bb.max.z : bb.min.z;
      const wx = el[0]! * x + el[4]! * y + el[8]! * z + el[12]!;
      const wy = el[1]! * x + el[5]! * y + el[9]! * z + el[13]!;
      const wz = el[2]! * x + el[6]! * y + el[10]! * z + el[14]!;
      min[0] = Math.min(min[0]!, wx); min[1] = Math.min(min[1]!, wy); min[2] = Math.min(min[2]!, wz);
      max[0] = Math.max(max[0]!, wx); max[1] = Math.max(max[1]!, wy); max[2] = Math.max(max[2]!, wz);
    }
  });
  return { min, max };
}

function unionBounds(a: { min: number[]; max: number[] }, b: { min: number[]; max: number[] }) {
  return {
    min: [Math.min(a.min[0]!, b.min[0]!), Math.min(a.min[1]!, b.min[1]!), Math.min(a.min[2]!, b.min[2]!)],
    max: [Math.max(a.max[0]!, b.max[0]!), Math.max(a.max[1]!, b.max[1]!), Math.max(a.max[2]!, b.max[2]!)],
  };
}

/**
 * Phase B checker: traverse userData.aabb-tagged obstacle groups; for each
 * solid obstacle with authored content, compare authored world bounds vs the
 * layout AABB. Authored content = direct children flagged
 * `userData.authored` (Step 5 marks swapped-in children); until Step 5 lands
 * a group-level `authored` flag is honoured so the e2e fixture can exercise
 * the gate. Untagged groups => taggedCount 0 => the caller skips-with-warning.
 */
function phaseBCheck(): PhaseBResult {
  // NOTE: page.evaluate serializes only this function's source, so the
  // bounds helpers are redefined here rather than referenced from the spec
  // module scope (they must mirror the module-level boundsOf/unionBounds).
  const boundsOf = (root: any): { min: number[]; max: number[] } => {
    root.updateWorldMatrix(true, true);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    root.traverse((o: any) => {
      const geom = o.geometry;
      if (!geom) return;
      if (!geom.boundingBox) geom.computeBoundingBox();
      const bb = geom.boundingBox;
      if (!bb) return;
      const el = o.matrixWorld.elements as number[];
      for (let i = 0; i < 8; i++) {
        const x = i & 1 ? bb.max.x : bb.min.x;
        const y = i & 2 ? bb.max.y : bb.min.y;
        const z = i & 4 ? bb.max.z : bb.min.z;
        const wx = el[0]! * x + el[4]! * y + el[8]! * z + el[12]!;
        const wy = el[1]! * x + el[5]! * y + el[9]! * z + el[13]!;
        const wz = el[2]! * x + el[6]! * y + el[10]! * z + el[14]!;
        min[0] = Math.min(min[0]!, wx); min[1] = Math.min(min[1]!, wy); min[2] = Math.min(min[2]!, wz);
        max[0] = Math.max(max[0]!, wx); max[1] = Math.max(max[1]!, wy); max[2] = Math.max(max[2]!, wz);
      }
    });
    return { min, max };
  };
  const unionBounds = (a: { min: number[]; max: number[] }, b: { min: number[]; max: number[] }) => ({
    min: [Math.min(a.min[0]!, b.min[0]!), Math.min(a.min[1]!, b.min[1]!), Math.min(a.min[2]!, b.min[2]!)],
    max: [Math.max(a.max[0]!, b.max[0]!), Math.max(a.max[1]!, b.max[1]!), Math.max(a.max[2]!, b.max[2]!)],
  });
  const rt = window.__hideoutRuntime as { e2e?: { mapGroup: unknown } } | undefined;
  const mapGroup = rt?.e2e?.mapGroup as
    | { traverse(cb: (o: { userData: Record<string, unknown> }) => void): void }
    | undefined;
  if (!mapGroup) return { error: "no mapGroup", taggedCount: 0, results: [] };
  const tagged: Array<{
    userData: Record<string, any>;
    children: Array<{ userData: Record<string, unknown> }>;
  }> = [];
  mapGroup.traverse((o) => {
    if (o.userData && o.userData.aabb) tagged.push(o as never);
  });
  const results: PhaseBResult["results"] = [];
  for (const g of tagged) {
    const ob = g.userData.aabb as ObBox;
    const authoredChildren = (g.children ?? []).filter((c) => c.userData && c.userData.authored === true);
    let bounds: { min: number[]; max: number[] } | null = null;
    let source = "none";
    if (authoredChildren.length > 0) {
      bounds = authoredChildren.reduce(
        (acc, c) => unionBounds(acc ?? boundsOf(c as never), boundsOf(c as never)),
        null as { min: number[]; max: number[] } | null,
      );
      source = "children";
    } else if (g.userData.authored === true) {
      bounds = boundsOf(g as never);
      source = "group";
    }
    if (!bounds || ob.solid !== true) {
      results.push({
        label: ob.label ?? "?",
        checked: false,
        reason: !bounds ? "no authored content yet" : "non-solid",
      });
      continue;
    }
    const undershoot: Record<string, number> = {
      "+x": (ob.x + ob.hx) - bounds.max[0]!,
      "-x": bounds.min[0]! - (ob.x - ob.hx),
      "+z": (ob.z + ob.hz) - bounds.max[2]!,
      "-z": bounds.min[2]! - (ob.z - ob.hz),
      "+y": ob.height - bounds.max[1]!,
    };
    const overshoot: Record<string, number> = {
      "+x": bounds.max[0]! - (ob.x + ob.hx),
      "-x": (ob.x - ob.hx) - bounds.min[0]!,
      "+z": bounds.max[2]! - (ob.z + ob.hz),
      "-z": (ob.z - ob.hz) - bounds.min[2]!,
      "+y": bounds.max[1]! - ob.height,
    };
    let worst = -Infinity;
    let worstFace = "";
    for (const k of Object.keys(undershoot)) {
      if (undershoot[k]! > worst) { worst = undershoot[k]!; worstFace = k; }
    }
    results.push({ label: ob.label ?? "?", checked: true, source, undershoot, overshoot, worstUndershoot: worst, worstFace });
  }
  return { taggedCount: tagged.length, results };
}

/**
 * Fixture injector: tags every solid floor-resting obstacle group with
 * `userData.aabb` + a group-level `userData.authored` flag (simulating the
 * Step 5 tagging) and optionally shrinks one labelled obstacle by
 * `shrinkFactor` around its group origin. This is the "deliberately shrunk
 * fixture mesh" of Step 4b: the baseline pass proves the checker runs on the
 * procedural geometry, the shrink pass proves it fails, the revert proves it
 * recovers.
 */
function injectFixture(args: { shrinkLabel: string | null; shrinkFactor: number }): { tagged: number; shrunk: string | null; obstacleCount: number; error?: string } {
  const rt = window.__hideoutRuntime as { e2e?: { mapGroup: any; layout: { obstacles: ObBox[] } } } | undefined;
  const e = rt?.e2e;
  if (!e?.mapGroup) return { tagged: 0, shrunk: null, obstacleCount: 0, error: "no runtime/mapGroup" };
  const obstacles = e.layout.obstacles.filter((o) => o.solid && o.base === undefined);
  const taken = new Set<object>();
  let tagged = 0;
  let shrunk: string | null = null;
  for (const ob of obstacles) {
    let match: any = null;
    for (const c of e.mapGroup.children) {
      if (taken.has(c)) continue;
      if (c.isGroup === true && Math.abs(c.position.x - ob.x) < 1e-6 && Math.abs(c.position.z - ob.z) < 1e-6) { match = c; break; }
    }
    if (!match) continue;
    taken.add(match);
    match.userData.aabb = ob;
    // Group-level authored flag: until Step 5 marks individual swapped-in
    // children, the fixture treats each whole obstacle group as authored
    // content so the checker has something to examine (baseline pass and
    // shrunk-fixture pass alike).
    match.userData.authored = true;
    tagged++;
    if (args.shrinkLabel && ob.label === args.shrinkLabel) {
      match.scale.set(args.shrinkFactor, args.shrinkFactor, args.shrinkFactor);
      shrunk = ob.label ?? "?";
    }
  }
  return { tagged, shrunk, obstacleCount: obstacles.length };
}

/** Revert the fixture: drop tags, restore scales. */
function revertFixture(): { reverted: number } {
  const rt = window.__hideoutRuntime as { e2e?: { mapGroup: any } } | undefined;
  const mapGroup = rt?.e2e?.mapGroup;
  if (!mapGroup) return { reverted: 0 };
  const targets: any[] = [];
  mapGroup.traverse((o: any) => {
    if (o.userData && (o.userData.aabb || o.userData.authored)) targets.push(o);
  });
  for (const o of targets) {
    delete o.userData.aabb;
    if (o.userData.authored) {
      delete o.userData.authored;
      o.scale.set(1, 1, 1);
    }
  }
  return { reverted: targets.length };
}

/* ------------------------------------------------------------------ */
/* Report                                                              */
/* ------------------------------------------------------------------ */

function saveReport(section: string, data: unknown): void {
  try {
    mkdirSync(dirname(REPORT_PATH), { recursive: true });
    let doc: Record<string, unknown> = {};
    try {
      doc = JSON.parse(readFileSync(REPORT_PATH, "utf8")) as Record<string, unknown>;
    } catch {
      /* first write of this run */
    }
    doc[section] = { at: new Date().toISOString(), ... (data as object) };
    writeFileSync(REPORT_PATH, JSON.stringify(doc, null, 2));
    console.log(`[wallclip] report section "${section}" written to ${REPORT_PATH}`);
  } catch (err) {
    console.warn("[wallclip] report write failed:", err);
  }
}

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

test("Phase A: sprint wall drive — penetration <= radius+5cm and default-vs-glb parity", async ({ page }) => {
  test.setTimeout(600_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  // "Default" = the procedural path; fastRound is the shared test affordance
  // for phase timers (game/perf specs use it too), not an asset-path change.
  const defaultRun = await runPhaseA(page, "/?fastRound=1", "WallclipDefault");
  const glbRun = await runPhaseA(page, "/?assets=glb&forceWebGL=1&fastRound=1", "WallclipGlb");

  const summary = { defaultRun, glbRun, wallsMatch: defaultRun.wallLabel === glbRun.wallLabel };
  console.log("[wallclip] Phase A default:", JSON.stringify(defaultRun));
  console.log("[wallclip] Phase A glb:", JSON.stringify(glbRun));
  saveReport("phaseA", summary);

  // Hard gate: no sample penetrates deeper than 5 cm past the wall face
  // (i.e. the capsule centre stays within radius + 5 cm of the face).
  expect(defaultRun.maxPenetration).toBeLessThanOrEqual(PENETRATION_TOL_M);
  expect(glbRun.maxPenetration).toBeLessThanOrEqual(PENETRATION_TOL_M);
  // The prop genuinely reached and stalled at the wall (not stuck en route).
  expect(defaultRun.finalGap).toBeLessThanOrEqual(CONTACT_TOL_M);
  expect(glbRun.finalGap).toBeLessThanOrEqual(CONTACT_TOL_M);
  expect(defaultRun.displacement).toBeGreaterThan(0.5);
  expect(glbRun.displacement).toBeGreaterThan(0.5);

  // Parity: colliders are layout-derived, so authored assets must not move
  // the resolved stop position or the penetration numbers.
  expect(Math.abs(defaultRun.maxPenetration - glbRun.maxPenetration)).toBeLessThanOrEqual(PARITY_EPS_M);
  expect(Math.abs(defaultRun.finalGap - glbRun.finalGap)).toBeLessThanOrEqual(PARITY_EPS_M);

  if (!summary.wallsMatch) {
    test.info().annotations.push({
      type: "wallclip",
      description: `Phase A ran against different walls (random spawns): ${defaultRun.wallLabel} vs ${glbRun.wallLabel}; parity asserted on penetration numbers.`,
    });
  }
  if (!defaultRun.usingRapier || !glbRun.usingRapier) {
    test.info().annotations.push({
      type: "wallclip",
      description: `Rapier character controller unavailable (AABB fallback used): default=${defaultRun.usingRapier} glb=${glbRun.usingRapier}.`,
    });
  }
  expect(errors).toEqual([]);
});

test("Phase B: authored-visual vs layout-AABB divergence (Step 5 swapped classes active)", async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  // Step 5: run the divergence check with the authored swap seam ACTIVE so
  // the swapped crate/barrel classes produce real authored children. The
  // swap is fire-and-forget; wait for every crate/barrel obstacle group to
  // carry an authored child before checking.
  await joinWarehouseForScene(page, "/?assets=glb&fastRound=1", "WallclipPhaseB");
  const swapLanded = await page
    .waitForFunction(
      () => {
        const rt = window.__hideoutRuntime as
          | { e2e?: { mapGroup: any; layout: { obstacles: Array<Record<string, any>> } } }
          | undefined;
        const e = rt?.e2e;
        if (!e?.mapGroup || !e?.layout) return false;
        const expected = e.layout.obstacles.filter(
          (o) => (o.kind === "crate" || o.kind === "barrel") && o.ramp !== true,
        ).length;
        let n = 0;
        e.mapGroup.traverse((o: any) => {
          if (Array.isArray(o.children) && o.children.some((c: any) => c.userData && c.userData.authored === true)) n++;
        });
        return n >= expected;
      },
      undefined,
      { timeout: 90_000 },
    )
    .then(() => true)
    .catch(() => false);
  if (!swapLanded) {
    test.info().annotations.push({
      type: "wallclip-phaseB",
      description: "authored swaps did not all land within 90s; checking whatever content is present",
    });
  }

  const result = await page.evaluate(phaseBCheck);
  expect(result.error ?? null).toBeNull();

  const checked = (result.results ?? []).filter((r) => r.checked);
  const violations = checked.filter((r) => (r.worstUndershoot ?? -Infinity) > UNDERSHOOT_TOL_M);

  if ((result.taggedCount ?? 0) === 0) {
    // Only possible if Step 5 tagging regressed; the fixture test below
    // still proves the checker itself works.
    const warning = "Phase B inert: no userData.aabb-tagged obstacle groups (Step 5 tagging regression?).";
    console.warn(`[wallclip] ${warning}`);
    test.info().annotations.push({ type: "wallclip-phaseB", description: warning });
    saveReport("phaseB", { taggedCount: 0, inert: true, checkedCount: 0, violations: [] });
    return;
  }
  // With the swap seam active the gate MUST check real authored content.
  expect(checked.length, "expected swapped (authored) obstacle groups to be divergence-checked").toBeGreaterThan(0);

  console.log(`[wallclip] Phase B: ${result.taggedCount} tagged, ${checked.length} authored-checked, worst undershoot ${
    checked.length ? Math.max(...checked.map((r) => r.worstUndershoot ?? -Infinity)).toFixed(3) : "n/a"
  } m`);
  saveReport("phaseB", { taggedCount: result.taggedCount, checkedCount: checked.length, violations, results: result.results });

  // Hard assert: no undershoot > 5 cm on solid faces (overshoot is allowed).
  expect(violations.map((v) => `${v.label} ${v.worstFace} ${v.worstUndershoot?.toFixed(3)}m`)).toEqual([]);
  expect(errors).toEqual([]);
});

test("Phase B fixture: a deliberately shrunk obstacle mesh must fail the divergence gate, then revert clean", async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  await joinWarehouseForScene(page, "/?fastRound=1", "WallclipFixture");

  // 1. Tag every solid floor obstacle (simulating Step 5) WITHOUT shrinking —
  //    this is the baseline the procedural geometry must already sit on.
  const taggedAll = await page.evaluate(injectFixture, { shrinkLabel: null, shrinkFactor: 1 });
  expect(taggedAll.error ?? null).toBeNull();
  expect(taggedAll.tagged).toBeGreaterThan(0);
  const baseline = await page.evaluate(phaseBCheck);
  expect(baseline.error ?? null).toBeNull();
  // Step 5 tags EVERY obstacle group with userData.aabb at scene build, so
  // the live tagged count is >= the fixture's solid floor-resting subset.
  expect(baseline.taggedCount).toBeGreaterThanOrEqual(taggedAll.tagged);
  const baselineViolations = (baseline.results ?? [])
    .filter((r) => r.checked && (r.worstUndershoot ?? -Infinity) > UNDERSHOOT_TOL_M)
    .map((r) => r.label);

  // The shell wall we are about to shrink must sit inside tolerance to begin with.
  const northBefore = (baseline.results ?? []).find((r) => r.label === "wh-shell-north");
  expect(northBefore?.checked ?? false).toBe(true);
  expect(northBefore!.worstUndershoot!).toBeLessThanOrEqual(UNDERSHOOT_TOL_M);

  // 2. Shrink wh-shell-north to 70% — the deliberate fixture. The gate MUST fail.
  const shrunk = await page.evaluate(injectFixture, { shrinkLabel: "wh-shell-north", shrinkFactor: 0.7 });
  expect(shrunk.shrunk).toBe("wh-shell-north");
  const afterShrink = await page.evaluate(phaseBCheck);
  const northAfter = (afterShrink.results ?? []).find((r) => r.label === "wh-shell-north");
  expect(northAfter?.checked ?? false).toBe(true);
  // 30% shrink of a 60 m wall = 9 m undershoot per side face; far past 5 cm.
  expect(northAfter!.worstUndershoot!).toBeGreaterThan(UNDERSHOOT_TOL_M);
  const newViolations = (afterShrink.results ?? [])
    .filter((r) => r.checked && (r.worstUndershoot ?? -Infinity) > UNDERSHOOT_TOL_M)
    .map((r) => r.label);
  expect(newViolations).toContain("wh-shell-north");

  console.log("[wallclip] Phase B fixture: shrunk wh-shell-north to 0.7 =>",
    `worstUndershoot ${northAfter!.worstUndershoot!.toFixed(2)} m on face ${northAfter!.worstFace} (baseline violations: ${baselineViolations.length})`);

  // 3. Revert the fixture and confirm the gate returns to its baseline state.
  const reverted = await page.evaluate(revertFixture);
  expect(reverted.reverted).toBeGreaterThan(0);
  const afterRevert = await page.evaluate(phaseBCheck);
  expect(afterRevert.taggedCount).toBe(0);
  // Re-tag without shrink to prove the revert restored geometry, not tags.
  await page.evaluate(injectFixture, { shrinkLabel: null, shrinkFactor: 1 });
  const finalCheck = await page.evaluate(phaseBCheck);
  const finalViolations = (finalCheck.results ?? [])
    .filter((r) => r.checked && (r.worstUndershoot ?? -Infinity) > UNDERSHOOT_TOL_M)
    .map((r) => r.label);
  expect(finalViolations.sort()).toEqual(baselineViolations.sort());
  const northFinal = (finalCheck.results ?? []).find((r) => r.label === "wh-shell-north");
  expect(northFinal!.worstUndershoot!).toBeLessThanOrEqual(UNDERSHOOT_TOL_M);
  // Leave the scene clean for any subsequent checks in this page.
  await page.evaluate(revertFixture);

  saveReport("phaseBFixture", {
    tagged: taggedAll.tagged,
    baselineViolations,
    shrunkLabel: "wh-shell-north",
    shrunkFactor: 0.7,
    shrunkWorstUndershoot: northAfter!.worstUndershoot,
    shrunkWorstFace: northAfter!.worstFace,
    newViolations,
    reverted,
    finalViolations,
  });
  expect(errors).toEqual([]);
});
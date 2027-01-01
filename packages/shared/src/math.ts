/** Pure geometry helpers shared by server validation, client prediction and tests. */

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function dist2d(x1: number, z1: number, x2: number, z2: number): number {
  const dx = x2 - x1;
  const dz = z2 - z1;
  return Math.hypot(dx, dz);
}

export function angleWrap(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/** Shortest signed angle from `from` to `to`. */
export function angleLerp(from: number, to: number, t: number): number {
  return from + angleWrap(to - from) * clamp(t, 0, 1);
}

export interface Vec2 {
  x: number;
  z: number;
}

export interface Aabb2 {
  x: number;
  z: number;
  hx: number;
  hz: number;
}

/**
 * Push a circle (centre + radius) out of an axis-aligned box.
 * Returns the corrected centre; if the centre is inside the box, pushes out
 * along the smallest penetration axis.
 */
export function resolveCircleVsAabb(pos: Vec2, radius: number, box: Aabb2): Vec2 {
  const closestX = clamp(pos.x, box.x - box.hx, box.x + box.hx);
  const closestZ = clamp(pos.z, box.z - box.hz, box.z + box.hz);
  const dx = pos.x - closestX;
  const dz = pos.z - closestZ;
  const d2 = dx * dx + dz * dz;
  if (d2 > radius * radius) return pos;
  if (d2 > 1e-9) {
    const d = Math.sqrt(d2);
    const push = (radius - d) / d;
    return { x: pos.x + dx * push, z: pos.z + dz * push };
  }
  // Centre inside the box: escape via nearest face.
  const left = pos.x - (box.x - box.hx);
  const right = box.x + box.hx - pos.x;
  const top = pos.z - (box.z - box.hz);
  const bottom = box.z + box.hz - pos.z;
  const min = Math.min(left, right, top, bottom);
  if (min === left) return { x: box.x - box.hx - radius, z: pos.z };
  if (min === right) return { x: box.x + box.hx + radius, z: pos.z };
  if (min === top) return { x: pos.x, z: box.z - box.hz - radius };
  return { x: pos.x, z: box.z + box.hz + radius };
}

export function resolveCircleVsAabbs(pos: Vec2, radius: number, boxes: readonly Aabb2[]): Vec2 {
  let current = pos;
  for (let pass = 0; pass < 2; pass++) {
    for (const box of boxes) {
      current = resolveCircleVsAabb(current, radius, box);
    }
  }
  return current;
}

/** Does a circle (centre + radius) overlap an axis-aligned box? */
export function circleOverlapsAabb(pos: Vec2, radius: number, box: Aabb2): boolean {
  const closestX = clamp(pos.x, box.x - box.hx, box.x + box.hx);
  const closestZ = clamp(pos.z, box.z - box.hz, box.z + box.hz);
  const dx = pos.x - closestX;
  const dz = pos.z - closestZ;
  return dx * dx + dz * dz <= radius * radius;
}

/** Tolerance (m) added to the radius when testing what a circle stands on. */
const STEP_SKIN = 0.02;

/** An obstacle box with a top surface, used for step-up / ground queries. */
export interface StepBox extends Aabb2 {
  /** Top surface height above the floor (metres). */
  height: number;
  /**
   * Optional bottom edge (metres above the floor) for overhangs and bridges.
   * Omitted/zero means the box sits on the floor, exactly like before.
   *
   * With a positive `base`, the box's footprint is no longer automatically
   * walkable: it becomes a *ceiling* (blocks a jump that rises through it)
   * and a raised surface the circle can only stand on if its feet are already
   * above the underside. This is what lets a low bridge pass overhead while
   * the floor underneath stays open.
   */
  base?: number;
  /**
   * Treat this box as a walkable ramp (wedge) instead of a flat-top step.
   * The surface rises linearly from the footprint edge to the top, so a
   * low long box behaves like a slope you can walk up, not a wall you hit.
   * Only meaningful for floor-resting boxes (`base` omitted or 0).
   */
  ramp?: boolean;
}

export interface StepUpResult {
  pos: Vec2;
  /** Height of the surface the circle is standing on (0 = floor). */
  groundY: number;
  /** Underside of a ceiling overhead, or null when there is nothing above. */
  ceilingY: number | null;
}

/**
 * Does a circle (centre + radius) contain any point of `box`'s footprint?
 * Unlike `circleOverlapsAabb` (circle-vs-box distance) this is the opposite
 * containment test: the box centre inside the circle. Used to ask "can the
 * actor walk up onto this box's top from its footprint?".
 */
function boxUnderCircle(pos: Vec2, radius: number, box: Aabb2): boolean {
  const r = radius + STEP_SKIN;
  return Math.abs(pos.x - box.x) <= box.hx + r && Math.abs(pos.z - box.z) <= box.hz + r;
}

/**
 * Surface height of a floor-resting box at a given position: its top when the
 * footprint contains that position, otherwise the floor.
 */
function floorSurfaceAt(pos: Vec2, radius: number, box: StepBox): number {
  return boxUnderCircle(pos, radius, box) ? box.height : 0;
}

/**
 * Ramp surface height when the position sits on the sloped face of a
 * floor-resting box, or null when it is off the ramp or past its crest.
 *
 * A ramp is the wedge between the low edge and the crest of a box's top
 * face. The low edge is the footprint side with the smallest
 * (half-extent + radius) — the side you walk up from — and the surface rises
 * linearly to `height` at the opposite side. Positions beyond the crest or
 * outside the footprint get no ramp surface.
 */
function rampSurfaceAt(pos: Vec2, radius: number, box: StepBox): number | null {
  const halfX = box.hx + radius;
  const halfZ = box.hz + radius;
  const dx = pos.x - box.x;
  const dz = pos.z - box.z;
  // Ramp along the LONGER footprint axis so a long thin wedge ramps along its
  // length. The low edge is the footprint side farthest from the centre;
  // height rises linearly toward the opposite (crest) side.
  const alongX = box.hx >= box.hz;
  const half = alongX ? halfX : halfZ;
  const offset = alongX ? Math.abs(dx) : Math.abs(dz);
  const lateral = alongX ? Math.abs(dz) : Math.abs(dx);
  const lateralHalf = alongX ? halfZ : halfX;
  if (offset > half || lateral > lateralHalf) return null; // off the footprint
  // t = 0 at the low edge (lateral == lateralHalf), 1 at the crest side.
  const t = Math.min(1, Math.max(0, (lateralHalf - lateral) / (2 * lateralHalf)));
  return box.height * t;
}

/**
 * Horizontal resolution with step-up ("climbing"), slopes, and ceilings.
 *
 * Floor-resting boxes whose top is at or below `feetY + stepHeight` are
 * treated as walkable: they do not block, and the highest such surface under
 * the circle becomes the new ground height. Boxes marked `ramp` (or any box
 * whose wedge is walkable) are climbed as slopes instead of flat tops.
 *
 * Boxes with a positive `base` are overhangs: their footprint is not walkable
 * ground, and their underside caps the actor's height — an airborne actor
 * rising through one is pushed back down to `base`, and a grounded actor is
 * simply blocked if its head would exceed the underside.
 *
 * This is deliberately a pure function of (position, radius, boxes, feetY,
 * stepHeight) so the authoritative server and the client predictor resolve
 * identically — the same rule on both sides is what keeps prediction from
 * diverging into a correction snap.
 */
export function resolveWithStepUp(
  pos: Vec2, radius: number, boxes: readonly StepBox[], feetY: number, stepHeight: number,
  bodyHeight = 1.6,
): StepUpResult {
  const stepTop = feetY + stepHeight;
  let current = pos;
  for (let pass = 0; pass < 2; pass++) {
    for (const box of boxes) {
      const base = box.base ?? 0;
      // A box blocks floor movement when it occupies the step band: its slab
      // spans from `base` (bottom) to `height` (top) and that span straddles
      // `stepTop`. Floor-resting boxes reduce to the usual `height > stepTop`.
      // An overhang whose underside clears the step band is a ceiling you
      // walk under, not a wall.
      const blocksFloor = base < stepTop && box.height > stepTop;
      if (blocksFloor) current = resolveCircleVsAabb(current, radius, box);
    }
  }
  // Support = highest walkable surface still under the circle. Boxes the
  // circle already stands on stay included, so walking along a rooftop does
  // not drop you; stepping off the edge yields ground 0 and you fall.
  //
  // The small skin matters: a character controller parks the capsule exactly
  // touching a ledge's face, where a strict overlap test is a floating-point
  // coin flip. Without the skin, climbing works on the open approach and
  // fails when the approach was already blocked.
  let groundY = 0;
  let ceilingY: number | null = null;
  for (const box of boxes) {
    const base = box.base ?? 0;
    const top = box.height;
    const overBox = boxUnderCircle(current, radius, box);
    if (base > 0) {
      // Overhang. The ceiling is the *top* surface: it is what stops a jump
      // from passing through, and it doubles as the walkable deck top for an
      // actor that has already climbed onto it. The underside (base) only
      // caps the head for actors underneath — handled by the head check
      // below, not here.
      if (overBox) {
        if (ceilingY === null || top < ceilingY) ceilingY = top;
        if (feetY >= base && top > groundY) groundY = top;
      }
      continue;
    }
    if (box.ramp) {
      // Slope: the wedge surface, if the position sits on it.
      const rampY = rampSurfaceAt(current, radius, box);
      if (rampY !== null && rampY > groundY && rampY <= stepTop) groundY = rampY;
      continue;
    }
    // Floor-resting box.
    if (!overBox) continue;
    if (box.height <= groundY) continue;
    if (box.height > stepTop) continue; // too tall to walk onto
    if (circleOverlapsAabb(current, radius + STEP_SKIN, box)) groundY = box.height;
  }
  // Ceiling cap: when an overhang's underside sits below the actor's head,
  // the feet must be low enough that the head fits underneath it. This never
  // fires for floor boxes (they are ground or walls, never ceilings); only
  // overhangs do. Actors standing *on* the deck (feet above the underside)
  // are exempt — the deck top is their ground.
  if (ceilingY !== null) {
    const maxFeet = ceilingY - bodyHeight;
    if (feetY < ceilingY - 0.001 && feetY > maxFeet) {
      // Under the deck with the head poking into it: drop the feet so the
      // head clears the underside.
      return { pos: current, groundY: Math.min(groundY, Math.max(0, maxFeet)), ceilingY };
    }
  }
  return { pos: current, groundY, ceilingY };
}

/**
 * Correct a candidate position so it is consistent with the world: inside the
 * map bounds and no further than a plausible speed could have carried it from
 * `prev` in one tick. This is the server's overspeed/teleport guard — it runs
 * on the *integrated* position, so a legitimate fast sprint passes while a
 * hacked or desynced jump is clamped back to the reachable circle.
 */
export function clampMove(
  prev: Vec2, next: Vec2, dt: number, maxSpeed: number,
  halfX: number, halfZ: number, radius: number,
): Vec2 {
  let corrected = next;
  if (!isSpeedPlausible(prev, next, dt, maxSpeed)) {
    // Project back onto the reachable circle, preserving the direction.
    const d = dist2d(prev.x, prev.z, next.x, next.z);
    if (d > 1e-9) {
      const limit = maxSpeed * dt * 1.35 + 0.05;
      const scale = limit / d;
      corrected = {
        x: prev.x + (next.x - prev.x) * scale,
        z: prev.z + (next.z - prev.z) * scale,
      };
    } else {
      corrected = { ...prev };
    }
  }
  return clampToBounds(corrected, halfX, halfZ, radius);
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** An axis-aligned box in 3D, centred on (x, y, z). */
export interface Box3 {
  x: number;
  y: number;
  z: number;
  hx: number;
  hy: number;
  hz: number;
}

/**
 * Ray-vs-AABB intersection distance (slab method), or null if the ray misses
 * or the hit is beyond `maxDist`.
 *
 * The existing `segmentIntersectsAabb` is 2D (x/z only), which is enough for
 * line-of-sight between ground actors but wrong for a gun: aimed 45° at the
 * sky it would still "hit" a prop on the ground. Anything with a vertical
 * component — shooting, props on top of objects — needs this.
 */
export function rayBoxHit(origin: Vec3, dir: Vec3, maxDist: number, box: Box3): number | null {
  let tMin = 0;
  let tMax = maxDist;
  // One slab per axis, unrolled: `noUncheckedIndexedAccess` makes the array
  // form awkward here, and the scalars are what the CPU wants anyway.
  const axes: ReadonlyArray<[number, number, number, number]> = [
    [origin.x, dir.x, box.x, box.hx],
    [origin.y, dir.y, box.y, box.hy],
    [origin.z, dir.z, box.z, box.hz],
  ];
  for (const [o, d, c, h] of axes) {
    if (Math.abs(d) < 1e-9) {
      // Parallel to the slab: miss unless already inside it.
      if (o < c - h || o > c + h) return null;
      continue;
    }
    const inv = 1 / d;
    let t0 = (c - h - o) * inv;
    let t1 = (c + h - o) * inv;
    if (t0 > t1) { const swap = t0; t0 = t1; t1 = swap; }
    if (t0 > tMin) tMin = t0;
    if (t1 < tMax) tMax = t1;
    if (tMin > tMax) return null;
  }
  return tMin;
}

/**
 * Unit direction from a yaw/pitch pair. Matches the movement basis used
 * everywhere else in this codebase: forward is (-sin yaw, -cos yaw) in x/z,
 * and +pitch looks up.
 */
export function shotDirection(yaw: number, pitch: number): Vec3 {
  const cp = Math.cos(pitch);
  return { x: -Math.sin(yaw) * cp, y: Math.sin(pitch), z: -Math.cos(yaw) * cp };
}

export function clampToBounds(pos: Vec2, halfX: number, halfZ: number, radius: number): Vec2 {
  return {
    x: clamp(pos.x, -halfX + radius, halfX - radius),
    z: clamp(pos.z, -halfZ + radius, halfZ - radius),
  };
}

/**
 * 2D segment vs AABB (slab test). Returns true when the segment between
 * (x1,z1) and (x2,z2) intersects the box. Used for server LOS checks.
 */
export function segmentIntersectsAabb(
  x1: number, z1: number, x2: number, z2: number, box: Aabb2,
): boolean {
  const dx = x2 - x1;
  const dz = z2 - z1;
  let tmin = 0;
  let tmax = 1;
  if (Math.abs(dx) < 1e-12) {
    if (x1 < box.x - box.hx || x1 > box.x + box.hx) return false;
  } else {
    let t1 = (box.x - box.hx - x1) / dx;
    let t2 = (box.x + box.hx - x1) / dx;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  }
  if (Math.abs(dz) < 1e-12) {
    if (z1 < box.z - box.hz || z1 > box.z + box.hz) return false;
  } else {
    let t1 = (box.z - box.hz - z1) / dz;
    let t2 = (box.z + box.hz - z1) / dz;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  }
  return true;
}

export function hasLineOfSight(
  x1: number, z1: number, x2: number, z2: number, boxes: readonly Aabb2[],
): boolean {
  for (const box of boxes) {
    if (segmentIntersectsAabb(x1, z1, x2, z2, box)) return false;
  }
  return true;
}

/**
 * Is `target` in front of a shooter facing `yaw` (radians, 0 = -Z, matching
 * Three.js convention where forward = (-sin yaw, -cos yaw)) and within the
 * cone? Returns angle in radians between facing and direction to target.
 */
export function facingAngle(yaw: number, fromX: number, fromZ: number, toX: number, toZ: number): number {
  const dx = toX - fromX;
  const dz = toZ - fromZ;
  if (dx * dx + dz * dz < 1e-9) return 0;
  const targetAngle = Math.atan2(-dx, -dz);
  return angleWrap(targetAngle - yaw);
}

export function isSpeedPlausible(
  prev: Vec2, next: Vec2, dt: number, maxSpeed: number, slack = 1.35,
): boolean {
  if (dt <= 0) return false;
  const d = dist2d(prev.x, prev.z, next.x, next.z);
  return d <= maxSpeed * dt * slack + 0.05;
}

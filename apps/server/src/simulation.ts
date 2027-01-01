import {
  clamp, clampMove, dist2d, facingAngle, getProp, hasLineOfSight, rayBoxHit,
  resolveWithStepUp, type GameRules, type MapLayout, type StepBox, type Vec3,
} from "@hideout/shared";
import type { SimEntity } from "./entities.js";
import { entityRadius, isStunned } from "./entities.js";

/**
 * Pure simulation helpers — unit-tested without Colyseus.
 * The server integrates movement from input vectors; clients never claim
 * positions, so overspeed/penetration exploits are impossible by construction.
 * `clampMove` additionally re-checks the *integrated* displacement against
 * the entity's own speed profile every tick, so a desync or a corrupted
 * velocity can never carry an entity further than its speed allows.
 */
export function integrateEntity(
  e: SimEntity,
  dt: number,
  now: number,
  rules: GameRules,
  layout: MapLayout,
  phase: string,
): void {
  if (!e.alive || e.kind === "decoy") return;
  const inp = e.input;

  if (isStunned(e, now)) {
    inp.mx = 0;
    inp.mz = 0;
    inp.jump = false;
    inp.jumpPressedAt = -Infinity;
    e.jumpBufferUntil = -Infinity;
    e.vx = 0;
    e.vz = 0;
  }

  // Facing: hunters face the camera yaw; props rotate at a rate (rad/s)
  // and their facing (e.yaw) stays independent of the movement basis.
  if (e.kind === "hunter") {
    e.yaw = inp.yaw;
  } else {
    e.yaw += clamp(inp.rotate, -rules.maxRotateRadPerSec, rules.maxRotateRadPerSec) * dt;
  }

  // Speed profile.
  let speed: number;
  if (e.kind === "hunter") {
    speed = inp.crouch ? rules.hunterCrouchSpeed : inp.sprint ? rules.hunterSprintSpeed : rules.hunterWalkSpeed;
  } else {
    // Prop speed comes from the disguise class; fall back to medium.
    const def = e.propId ? getProp(e.propId) : undefined;
    const propDefSpeed = def ? (inp.sprint ? def.sprintSpeed : def.speed) : propSpeedFor(e);
    speed = e.speedBoostUntil > now ? propDefSpeed * rules.propSpeedBoostMultiplier : propDefSpeed;
  }

  // Solid obstacles double as step-up boxes: they carry a top-surface height.
  // Overhangs (`base > 0`) and ramps (`ramp`) ride through the same array —
  // the shared resolver branches on those fields.
  const stepBoxes: StepBox[] = layout.obstacles
    .filter((ob) => ob.solid)
    .map((ob) => ({ ...ob, base: ob.base ?? 0, ramp: ob.ramp ?? false }));
  const radius = entityRadius(e);
  // Grounded is "feet at or below the surface under me", not "y == 0". Props
  // and hunters can both stand on top of crates now.
  const supportHere = resolveWithStepUp({ x: e.x, z: e.z }, radius, stepBoxes, e.y, rules.climbStepHeight).groundY;
  const wasGrounded = e.y <= supportHere + 0.001 && e.vy <= 0;

  // Consume a server-stamped jump edge exactly once, converting it into a
  // buffered press. Stale edges (older than the buffer) are dropped.
  if (inp.jumpPressedAt > -Infinity) {
    if (now - inp.jumpPressedAt <= rules.jumpBufferMs) {
      e.jumpBufferUntil = inp.jumpPressedAt + rules.jumpBufferMs;
    }
    inp.jumpPressedAt = -Infinity;
  }
  const jumpFired = now <= e.jumpBufferUntil && (wasGrounded || now <= e.coyoteUntil);
  if (jumpFired) e.jumpBufferUntil = -Infinity;

  // Movement basis is always the camera yaw (inp.yaw) for BOTH roles, so
  // turning the view and pressing forward never slides sideways.
  // forward vector = (-sin yaw, -cos yaw); right = (cos yaw, -sin yaw).
  const len = Math.hypot(inp.mx, inp.mz);
  let desiredX = 0;
  let desiredZ = 0;
  if (len > 1e-6) {
    const nx = inp.mx / len;
    const nz = inp.mz / len;
    const fwdX = -Math.sin(inp.yaw);
    const fwdZ = -Math.cos(inp.yaw);
    const rightX = Math.cos(inp.yaw);
    const rightZ = -Math.sin(inp.yaw);
    desiredX = (rightX * nx + fwdX * nz) * speed;
    desiredZ = (rightZ * nx + fwdZ * nz) * speed;
  }
  if (len > 1e-6) {
    const accel = wasGrounded ? rules.groundAccel : rules.airAccel;
    const dx = desiredX - e.vx;
    const dz = desiredZ - e.vz;
    const dist = Math.hypot(dx, dz);
    const maxDelta = accel * dt;
    if (dist <= maxDelta || dist < 1e-9) {
      e.vx = desiredX;
      e.vz = desiredZ;
    } else {
      e.vx += (dx / dist) * maxDelta;
      e.vz += (dz / dist) * maxDelta;
    }
  } else if (wasGrounded) {
    const damp = Math.exp(-rules.groundFriction * dt);
    e.vx *= damp;
    e.vz *= damp;
    if (Math.hypot(e.vx, e.vz) < 0.01) { e.vx = 0; e.vz = 0; }
  }

  // Step-up resolution: boxes at or below feet + climbStepHeight are walked
  // onto instead of blocking; taller boxes still push out horizontally.
  const stepped = resolveWithStepUp({ x: e.x + e.vx * dt, z: e.z + e.vz * dt }, radius, stepBoxes, e.y, rules.climbStepHeight, bodyHeightFor(e, rules));
  // Overspeed/teleport guard: clamp the integrated position back to what the
  // entity's own speed profile could have carried it, then to map bounds.
  // `speed` above is this entity's authoritative maximum, so a legitimate
  // sprint passes while a desynced or hacked jump is scaled back.
  let next = clampMove({ x: e.x, z: e.z }, stepped.pos, dt, speed, layout.bounds.halfX, layout.bounds.halfZ, radius);
  const groundY = stepped.groundY;
  const ceilingY = stepped.ceilingY;

  if (phase === "PROP_HIDE" && e.kind === "hunter") {
    const lock = rules.hunterSpawnLock;
    next.x = clamp(next.x, lock.minX, lock.maxX);
    next.z = clamp(next.z, lock.minZ, lock.maxZ);
  }

  e.x = next.x;
  e.z = next.z;
  e.crouch = e.kind === "hunter" && inp.crouch;

  // Vertical: hunter jump + prop hop + step-up climbing, using shared rules
  // (mirrors the client predictor, including midpoint displacement).
  const gravity = e.kind === "hunter" ? rules.hunterGravity : rules.propGravity;
  const jumpVel = e.kind === "hunter" ? rules.hunterJumpVelocity : rules.propJumpVelocity;
  if (jumpFired) {
    e.vy = jumpVel;
    e.coyoteUntil = -Infinity;
  } else if (wasGrounded && e.y <= groundY + 0.001) {
    // Grounded and still over a surface. Raising e.y to groundY is what
    // produces the climb; a real drop falls through the airborne branch.
    e.y = Math.max(e.y, groundY);
    e.vy = 0;
  } else {
    // Airborne: jumping, falling, or having just walked off a ledge.
    e.vy -= gravity * dt;
  }
  // Displacement runs for every non-resting state, including the launch
  // frame — otherwise a jump costs a tick before leaving the ground.
  if (e.vy !== 0 || e.y > groundY) {
    // Midpoint displacement keeps the discrete apex near v^2/(2g) instead of
    // explicit Euler's overshoot.
    e.y += (e.vy - 0.5 * gravity * dt) * dt;
    if (e.y <= groundY) {
      e.y = groundY;
      e.vy = 0;
    }
    // Ceiling cap: an overhang overhead stops the head from passing through
    // it. Land on the ceiling's own top when the feet are already above its
    // underside (a landed deck); otherwise push the head back below the
    // underside and keep falling.
    if (ceilingY !== null) {
      const head = e.y + bodyHeightFor(e, rules);
      if (head > ceilingY) {
        if (e.y >= ceilingY - 0.05) {
          // Feet at or above the deck top: stand on it.
          e.y = ceilingY;
          e.vy = 0;
        } else {
          e.y = ceilingY - bodyHeightFor(e, rules);
          if (e.vy > 0) e.vy = 0;
        }
      }
    }
  }
  const grounded = e.y <= groundY + 0.001 && e.vy <= 0;
  if (grounded) {
    e.coyoteUntil = now + rules.coyoteMs;
    e.lastGroundedAt = now;
  } else if (wasGrounded && !jumpFired) {
    e.coyoteUntil = now + rules.coyoteMs;
  }
}

/**
 * Body height used for ceiling checks: a crouching hunter is shorter, and a
 * prop's silhouette is its disguise height. Used only to decide whether the
 * head fits under an overhang — never for collision.
 */
function bodyHeightFor(e: SimEntity, rules: GameRules): number {
  if (e.kind === "hunter") return e.crouch ? rules.hunterCrouchEyeHeight : rules.hunterEyeHeight;
  if (e.propId) {
    const def = getProp(e.propId);
    if (def) return def.height;
  }
  return 1.2;
}

function propSpeedFor(e: SimEntity): number {
  if (e.propId) {
    const def = getProp(e.propId);
    if (def) return def.speed;
  }
  return 3.7;
}

export interface DetectResult {
  hit: boolean;
  kind: "prop" | "decoy" | null;
  targetId: string | null;
  distance: number;
}

/**
 * Server-side detection raycast. Uses authoritative hunter position/yaw and
 * authoritative prop positions; client yaw claim is ignored. Picks the
 * nearest prop/decoy inside the view cone, range and line-of-sight.
 */
export function raycastDetect(
  hunter: SimEntity,
  targets: readonly SimEntity[],
  now: number,
  rules: GameRules,
  layout: MapLayout,
): DetectResult {
  const miss: DetectResult = { hit: false, kind: null, targetId: null, distance: 0 };
  if (hunter.kind !== "hunter" || !hunter.alive || isStunned(hunter, now)) return miss;
  if (now < hunter.detectReadyAt) return miss;

  let best: SimEntity | null = null;
  let bestDist = Infinity;
  // Overhangs (raised `base`) are above head height — you can see under them,
  // so they are not line-of-sight occluders.
  const solid = layout.obstacles
    .filter((ob) => ob.solid && (ob.base ?? 0) <= 0)
    .map((ob) => ({ x: ob.x, z: ob.z, hx: ob.hx, hz: ob.hz }));

  for (const t of targets) {
    if (t.kind === "hunter" || !t.alive) continue;
    const d = dist2d(hunter.x, hunter.z, t.x, t.z);
    if (d > rules.hunterDetectRange || d >= bestDist) continue;
    if (Math.abs(facingAngle(hunter.yaw, hunter.x, hunter.z, t.x, t.z)) > 0.28) continue;
    if (!hasLineOfSight(hunter.x, hunter.z, t.x, t.z, solid)) continue;
    best = t;
    bestDist = d;
  }
  if (!best) return miss;
  return { hit: true, kind: best.kind === "decoy" ? "decoy" : "prop", targetId: best.id, distance: bestDist };
}

export interface ShotResult {
  /** Nearest thing along the ray. `"wall"` means the shot was blocked. */
  kind: "prop" | "decoy" | "wall" | null;
  targetId: string | null;
  distance: number;
  /** Where the ray stopped, for tracer/decal rendering. */
  point: Vec3;
}

/**
 * Hitscan resolution for the hunter sidearm.
 *
 * The client only claims a direction; this decides the hit. Props are treated
 * as upright boxes (footprint radius × disguise height) sitting at their
 * authoritative y, so a shot aimed over a crate passes over it and a shot at
 * a prop standing on top of a crate connects. Walls occlude: the nearest hit
 * wins, and a wall in front of a prop blocks the shot.
 */
export function raycastShot(
  origin: Vec3,
  dir: Vec3,
  targets: readonly SimEntity[],
  rules: GameRules,
  layout: MapLayout,
): ShotResult {
  const miss: ShotResult = { kind: null, targetId: null, distance: rules.hunterWeapon.range, point: { ...origin } };
  let bestT = rules.hunterWeapon.range;
  let bestKind: ShotResult["kind"] = null;
  let bestId: string | null = null;

  for (const ob of layout.obstacles) {
    if (!ob.solid) continue;
    // An overhang occupies [base, height], not [0, height]: a shot under a
    // bridge passes beneath it.
    const base = ob.base ?? 0;
    const t = rayBoxHit(origin, dir, bestT, {
      x: ob.x, y: (base + ob.height) / 2, z: ob.z,
      hx: ob.hx, hy: (ob.height - base) / 2, hz: ob.hz,
    });
    if (t !== null && t < bestT) { bestT = t; bestKind = "wall"; bestId = null; }
  }

  for (const target of targets) {
    if (target.kind === "hunter" || !target.alive) continue;
    const def = target.propId ? getProp(target.propId) : undefined;
    const radius = entityRadius(target);
    const height = def?.height ?? 1;
    const t = rayBoxHit(origin, dir, bestT, {
      x: target.x, y: target.y + height / 2, z: target.z, hx: radius, hy: height / 2, hz: radius,
    });
    if (t !== null && t < bestT) {
      bestT = t;
      bestKind = target.kind === "decoy" ? "decoy" : "prop";
      bestId = target.id;
    }
  }

  if (bestKind === null) return miss;
  return {
    kind: bestKind,
    targetId: bestId,
    distance: bestT,
    point: { x: origin.x + dir.x * bestT, y: origin.y + dir.y * bestT, z: origin.z + dir.z * bestT },
  };
}

/**
 * Apply server-side aim jitter. Spread is deterministic given a seed so a
 * shot can be replayed for verification, but the server is the only party
 * that ever computes it.
 */
export function applySpread(dir: Vec3, spreadRad: number, rnd: () => number = Math.random): Vec3 {
  if (spreadRad <= 0) return dir;
  const a = rnd() * Math.PI * 2;
  // sqrt keeps the jitter uniform over the disc instead of clustering at the
  // centre, which is what a circular spread cone should look like.
  const r = Math.sqrt(rnd()) * spreadRad;
  // Build an orthonormal basis around the direction, then rotate within it.
  const ref = Math.abs(dir.y) < 0.99 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  let rx = ref.y * dir.z - ref.z * dir.y;
  let ry = ref.z * dir.x - ref.x * dir.z;
  let rz = ref.x * dir.y - ref.y * dir.x;
  const rlen = Math.hypot(rx, ry, rz) || 1;
  rx /= rlen; ry /= rlen; rz /= rlen;
  const ux = dir.y * rz - dir.z * ry;
  const uy = dir.z * rx - dir.x * rz;
  const uz = dir.x * ry - dir.y * rx;
  const ca = Math.cos(a) * r;
  const sa = Math.sin(a) * r;
  const outX = dir.x + rx * ca + ux * sa;
  const outY = dir.y + ry * ca + uy * sa;
  const outZ = dir.z + rz * ca + uz * sa;
  const len = Math.hypot(outX, outY, outZ) || 1;
  return { x: outX / len, y: outY / len, z: outZ / len };
}

export interface WeaponDamageResult {
  hp: number;
  /** True when this hit was the one that destroyed the prop. */
  destroyed: boolean;
}

/**
 * Apply one confirmed weapon hit. Health never goes below zero, so a prop that
 * is already dead cannot be "revived" by a stray shot, and the caller learns
 * whether it must run the elimination/win check.
 */
export function applyWeaponDamage(target: SimEntity, damage: number): WeaponDamageResult {
  target.hp = Math.max(0, target.hp - damage);
  return { hp: target.hp, destroyed: target.hp <= 0 };
}

export function applyStun(
  prop: SimEntity,
  hunters: readonly SimEntity[],
  now: number,
  rules: GameRules,
): number {
  prop.stunCharges -= 1;
  prop.stunReadyAt = now + rules.propStunCooldownSeconds * 1000;
  prop.speedBoostUntil = now + rules.propStunSpeedBoostSeconds * 1000;
  let count = 0;
  for (const h of hunters) {
    if (h.alive && h.kind === "hunter" && dist2d(prop.x, prop.z, h.x, h.z) <= rules.propStunRadius) {
      h.stunnedUntil = Math.max(h.stunnedUntil, now + rules.propStunDurationSeconds * 1000);
      count++;
    }
  }
  return count;
}

// Rapier is loaded lazily (dynamic import) so its WASM stays out of the
// initial bundle — the menu loads first, physics arrives on room join.
type Rapier = typeof import("@dimforge/rapier3d-compat").default;
import { PLAYER_GROUPS, WORLD_GROUPS, obstacleColliderSpan } from "./collision-groups.js";
import {
  DEFAULT_RULES, clamp, clampMove, propRadius, resolveWithStepUp,
  type GameRules, type MapLayout, type PropDef, type StepBox,
} from "@hideout/shared";

/**
 * Local prediction only — the server remains authoritative and corrects us
 * via snapshots. Rapier character controller when available, shared AABB
 * resolver as fallback. Prediction is never trusted for hits or scoring.
 * The integrator mirrors the server model: flat 2D circle vs AABBs, camera-yaw
 * movement basis, acceleration/friction, edge-triggered jump with buffer and
 * coyote time. All tuning comes from shared rules so the two cannot drift.
 */
export interface PhysicsProfile {
  jumpVelocity: number;
  gravity: number;
  radius: number;
  height: number;
  isProp: boolean;
}

export function hunterProfile(rules: GameRules = DEFAULT_RULES): PhysicsProfile {
  return { jumpVelocity: rules.hunterJumpVelocity, gravity: rules.hunterGravity, radius: rules.hunterRadius, height: 1.8, isProp: false };
}

export function propProfile(def: PropDef, rules: GameRules = DEFAULT_RULES): PhysicsProfile {
  return { jumpVelocity: rules.propJumpVelocity, gravity: rules.propGravity, radius: propRadius(def), height: def.height, isProp: true };
}

export interface PredictionInput {
  mx: number;
  mz: number;
  yaw: number;
  /** Edge-triggered jump (new press since last step). Prefer over `jump`. */
  jumpPressed?: boolean;
  /** Legacy held-jump flag; kept for compatibility, not the jump trigger. */
  jump?: boolean;
  sprint?: boolean;
  crouch?: boolean;
  /** Prop-only facing rotation rate, radians per second. */
  rotate?: number;
  /** Server-stunned: no movement or jumping (mirrors server zeroing). */
  stunned?: boolean;
  /** Hunter spawn-lock rectangle (PROP_HIDE only, mirrors server). */
  lockRect?: { minX: number; maxX: number; minZ: number; maxZ: number } | null;
}

export interface PredictionState {
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** Prop facing yaw, separate from movement/camera yaw. */
  facingYaw: number;
  vx: number;
  vz: number;
  vy: number;
  grounded: boolean;
  usingRapier: boolean;
  /** Vertical velocity at the most recent landing (<= 0), for landing feel. */
  impactVy: number;
}

export class LocalPredictor {
  private rapier: Rapier | null = null;
  private world: InstanceType<Rapier["World"]> | null = null;
  private body: InstanceType<Rapier["RigidBody"]> | null = null;
  private collider: InstanceType<Rapier["Collider"]> | null = null;
  private controller: InstanceType<Rapier["KinematicCharacterController"]> | null = null;
  private layout: MapLayout;
  private rules: GameRules;
  private profile: PhysicsProfile;
  private jumpBufferUntilMs = -Infinity;
  private coyoteUntilMs = -Infinity;
  private clockMs = 0;
  private crouching = false;
  state: PredictionState;

  constructor(layout: MapLayout, rules: GameRules = DEFAULT_RULES) {
    this.layout = layout;
    this.rules = rules;
    this.profile = hunterProfile(rules);
    this.state = {
      x: 0, y: 0, z: 0, yaw: 0, facingYaw: 0, vx: 0, vz: 0, vy: 0,
      grounded: true, usingRapier: false, impactVy: 0,
    };
  }

  private capsuleHalfHeight(): number {
    // Cap the capsule so tall/small props do not get an inflated 3D volume
    // versus the server's radius-only flat model.
    return Math.min(0.45, Math.max(0.05, this.profile.height / 2 - this.profile.radius));
  }

  /**
   * Head height for ceiling checks. Mirrors the server's `bodyHeightFor`:
   * a crouching hunter is shorter, and a prop's silhouette is its disguise
   * height. Only used to decide whether the head fits under an overhang.
   */
  private bodyHeight(): number {
    if (!this.profile.isProp) {
      return this.crouching ? this.rules.hunterCrouchEyeHeight : this.rules.hunterEyeHeight;
    }
    return this.profile.height;
  }

  private bodyOffsetY(): number {
    return this.capsuleHalfHeight() + this.profile.radius;
  }

  async init(): Promise<void> {
    try {
      const RAPIER = (await import("@dimforge/rapier3d-compat")).default;
      this.rapier = RAPIER;
      await RAPIER.init();
      const world = new RAPIER.World({ x: 0, y: -18, z: 0 });
      const groundBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
      world.createCollider(
        RAPIER.ColliderDesc.cuboid(40, 0.5, 40).setTranslation(0, -0.5, 0).setCollisionGroups(WORLD_GROUPS),
        groundBody,
      );
      for (const ob of this.layout.obstacles) {
        if (!ob.solid) continue;
        // Overhangs span base..height: a bridge deck is a ceiling to walk
        // under, not a full-height wall (matches the shared resolver).
        const { halfY, centerY } = obstacleColliderSpan(ob);
        const b = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
        world.createCollider(
          RAPIER.ColliderDesc.cuboid(ob.hx, halfY, ob.hz)
            .setTranslation(ob.x, centerY, ob.z)
            .setCollisionGroups(WORLD_GROUPS),
          b,
        );
      }
      const bodyDesc = RAPIER.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(this.state.x, this.state.y + this.bodyOffsetY(), this.state.z);
      const body = world.createRigidBody(bodyDesc);
      const collider = world.createCollider(
        RAPIER.ColliderDesc.capsule(this.profile.radius, this.capsuleHalfHeight())
          .setCollisionGroups(PLAYER_GROUPS),
        body,
      );
      const controller = world.createCharacterController(0.02);
      // Measured against rapier3d-compat 0.21: enableAutostep() does not step
      // over a 0.4m crate at any maxHeight, so Rapier cannot own climbing.
      // It is kept for capsule-accurate wall sliding only; the shared
      // step-up resolver below decides heights, exactly like the server.
      controller.disableAutostep();
      controller.disableSnapToGround();
      this.world = world;
      this.body = body;
      this.collider = collider;
      this.controller = controller;
      this.state.usingRapier = true;
    } catch (err) {
      console.warn("[prediction] Rapier unavailable, using AABB fallback:", err);
      this.state.usingRapier = false;
    }
  }

  /** Switch physics profile (hunter <-> disguise). Resizes the capsule. */
  setProfile(profile: PhysicsProfile): void {
    this.profile = profile;
    if (this.collider && this.rapier) {
      this.collider.setShape(new this.rapier.Capsule(this.capsuleHalfHeight(), profile.radius));
    }
    if (this.body) {
      const t = this.body.translation();
      this.body.setTranslation({ x: t.x, y: this.state.y + this.bodyOffsetY(), z: t.z }, true);
    }
  }

  reset(x: number, y: number, z: number, yaw: number): void {
    this.state.x = x;
    this.state.y = y;
    this.state.z = z;
    this.state.yaw = yaw;
    this.state.facingYaw = yaw;
    this.state.vx = 0;
    this.state.vz = 0;
    this.state.vy = 0;
    this.state.grounded = true;
    this.state.impactVy = 0;
    this.jumpBufferUntilMs = -Infinity;
    this.coyoteUntilMs = -Infinity;
    if (this.body) this.body.setTranslation({ x, y: y + this.bodyOffsetY(), z }, true);
  }

  /** Smoothly blend predicted position toward a snapshot (reconciliation). */
  blendToward(x: number, y: number, z: number, factor: number): void {
    const f = clamp(factor, 0, 1);
    this.state.x += (x - this.state.x) * f;
    this.state.y += (y - this.state.y) * f;
    this.state.z += (z - this.state.z) * f;
    // Damp velocity too, or the stale velocity re-diverges immediately
    // after the position blend.
    this.state.vx *= 1 - f;
    this.state.vz *= 1 - f;
    this.state.vy *= 1 - f;
    if (this.body) {
      this.body.setTranslation({ x: this.state.x, y: this.state.y + this.bodyOffsetY(), z: this.state.z }, true);
    }
  }

  /** Step prediction. dt in seconds; nowMs is wall-clock ms for buffer/coyote. */
  step(input: PredictionInput, dt: number, speed: number, nowMs?: number): void {
    if (!(dt > 0)) return;
    const now = nowMs ?? (this.clockMs += dt * 1000);
    if (nowMs !== undefined) this.clockMs = nowMs;
    const wasGrounded = this.state.grounded;
    const prevVy = this.state.vy;

    this.state.yaw = input.yaw;
    this.crouching = !this.profile.isProp && !!input.crouch;
    // Facing is separate from movement: props rotate at a rate, hunters face
    // the camera. Movement basis always uses input.yaw.
    if (this.profile.isProp) {
      this.state.facingYaw += clamp(input.rotate ?? 0, -this.rules.maxRotateRadPerSec, this.rules.maxRotateRadPerSec) * dt;
    } else {
      this.state.facingYaw = input.yaw;
    }

    const stunned = !!input.stunned;
    if (input.jumpPressed && !stunned) this.jumpBufferUntilMs = now + this.rules.jumpBufferMs;
    const canJump = !stunned && (wasGrounded || now <= this.coyoteUntilMs);
    const jumpFired = now <= this.jumpBufferUntilMs && canJump;
    if (jumpFired) this.jumpBufferUntilMs = -Infinity;

    // Horizontal velocity: accelerate toward desired, friction with no input.
    // Stunned players are forced to a stop, exactly like the server.
    const len = stunned ? 0 : Math.hypot(input.mx, input.mz);
    let desiredX = 0;
    let desiredZ = 0;
    if (len > 1e-6) {
      const nx = input.mx / len;
      const nz = input.mz / len;
      const fwdX = -Math.sin(input.yaw);
      const fwdZ = -Math.cos(input.yaw);
      const rightX = Math.cos(input.yaw);
      const rightZ = -Math.sin(input.yaw);
      desiredX = (rightX * nx + fwdX * nz) * speed;
      desiredZ = (rightZ * nx + fwdZ * nz) * speed;
    }
    if (len > 1e-6) {
      const accel = wasGrounded ? this.rules.groundAccel : this.rules.airAccel;
      const dx = desiredX - this.state.vx;
      const dz = desiredZ - this.state.vz;
      const dist = Math.hypot(dx, dz);
      const maxDelta = accel * dt;
      if (dist <= maxDelta || dist < 1e-9) {
        this.state.vx = desiredX;
        this.state.vz = desiredZ;
      } else {
        this.state.vx += (dx / dist) * maxDelta;
        this.state.vz += (dz / dist) * maxDelta;
      }
    } else if (wasGrounded) {
      const damp = Math.exp(-this.rules.groundFriction * dt);
      this.state.vx *= damp;
      this.state.vz *= damp;
      if (Math.hypot(this.state.vx, this.state.vz) < 0.01) { this.state.vx = 0; this.state.vz = 0; }
    }

    // 1. Shared step-up resolve — literally the same function the
    //    authoritative server runs, so climbing cannot diverge between
    //    prediction and truth. Running it FIRST matters: it turns a climb into
    //    a target position that already clears the ledge, so Rapier cannot
    //    veto it by blocking at the crate's face.
    const boxes = this.stepBoxes();
    const bodyHeight = this.bodyHeight();
    const stepped = resolveWithStepUp(
      { x: this.state.x + this.state.vx * dt, z: this.state.z + this.state.vz * dt },
      this.profile.radius, boxes, this.state.y, this.rules.climbStepHeight, bodyHeight,
    );

    // 2. Rapier then slides that target along the geometry. Carrying the y
    //    delta is deliberate: it asks Rapier to follow the climb rather than
    //    stop short of it. Its output is re-resolved below so the shared
    //    model still has the final word on position and ground height.
    let target = stepped.pos;
    if (this.world && this.body && this.controller) {
      this.controller.computeColliderMovement(
        this.collider!,
        {
          x: stepped.pos.x - this.state.x,
          y: stepped.groundY - this.state.y,
          z: stepped.pos.z - this.state.z,
        },
        undefined,
        // Only collide with geometry compatible with the player group; prop
        // and effect colliders (when they exist) are transparent to movement.
        PLAYER_GROUPS,
      );
      const corrected = this.controller.computedMovement();
      const t = this.body.translation();
      target = resolveWithStepUp(
        { x: t.x + corrected.x, z: t.z + corrected.z },
        this.profile.radius, boxes, this.state.y, this.rules.climbStepHeight, bodyHeight,
      ).pos;
    }
    // Overspeed guard mirroring the server: clamp the predicted displacement
    // back to what this profile's speed could carry, then to map bounds. The
    // client uses its own speed estimate; the server re-validates authoritatively.
    target = clampMove(
      { x: this.state.x, z: this.state.z }, target, dt, speed,
      this.layout.bounds.halfX, this.layout.bounds.halfZ, this.profile.radius,
    );
    this.state.x = target.x;
    this.state.z = target.z;

    // 3. Ground height under the resolved position, then vertical integration.
    const groundY = resolveWithStepUp(
      { x: this.state.x, z: this.state.z }, this.profile.radius, boxes, this.state.y, this.rules.climbStepHeight, bodyHeight,
    ).groundY;
    const ceilingY = resolveWithStepUp(
      { x: this.state.x, z: this.state.z }, this.profile.radius, boxes, this.state.y, this.rules.climbStepHeight, bodyHeight,
    ).ceilingY;

    // 3. Vertical, mirroring the server branch for branch.
    if (jumpFired) {
      this.state.vy = this.profile.jumpVelocity;
      this.state.grounded = false;
      this.coyoteUntilMs = -Infinity;
    } else if (wasGrounded && this.state.y <= groundY + 0.001) {
      // Grounded and over a surface. Raising y to groundY is what produces
      // the climb onto crates and pallets.
      this.state.y = Math.max(this.state.y, groundY);
      this.state.vy = 0;
    } else {
      this.state.vy -= this.profile.gravity * dt;
    }
    // Displacement runs for every non-resting state, including the launch
    // frame — otherwise a jump costs a tick before leaving the ground.
    if (this.state.vy !== 0 || this.state.y > groundY) {
      // Midpoint vertical displacement keeps the discrete apex near the
      // continuous v^2/(2g) instead of explicit Euler's overshoot.
      this.state.y += (this.state.vy - 0.5 * this.profile.gravity * dt) * dt;
      if (this.state.y <= groundY) {
        this.state.y = groundY;
        this.state.vy = 0;
      }
      // Ceiling cap, mirroring the server: an overhang overhead stops the head.
      if (ceilingY !== null) {
        const head = this.state.y + bodyHeight;
        if (head > ceilingY) {
          if (this.state.y >= ceilingY - 0.05) {
            this.state.y = ceilingY;
            this.state.vy = 0;
          } else {
            this.state.y = ceilingY - bodyHeight;
            if (this.state.vy > 0) this.state.vy = 0;
          }
        }
      }
    }
    const grounded = this.state.y <= groundY + 0.001 && this.state.vy <= 0;
    if (grounded && !wasGrounded && !jumpFired) this.state.impactVy = prevVy;
    this.state.grounded = grounded;

    // Track coyote time when walking off a ledge (not when jumping).
    if (wasGrounded && !this.state.grounded && !jumpFired) {
      this.coyoteUntilMs = now + this.rules.coyoteMs;
    }
    if (this.state.grounded) this.coyoteUntilMs = now + this.rules.coyoteMs;

    const clamped = clampMove(
      { x: this.state.x - this.state.vx * dt, z: this.state.z - this.state.vz * dt },
      { x: this.state.x, z: this.state.z }, dt, speed,
      this.layout.bounds.halfX, this.layout.bounds.halfZ, this.profile.radius,
    );
    this.state.x = clamped.x;
    this.state.z = clamped.z;
    if (input.lockRect) {
      this.state.x = clamp(this.state.x, input.lockRect.minX, input.lockRect.maxX);
      this.state.z = clamp(this.state.z, input.lockRect.minZ, input.lockRect.maxZ);
    }
    if (this.body) {
      // Keep the Rapier body's y in step with the authoritative ground query,
      // otherwise its colliders drift out of sync with the shared model.
      this.body.setTranslation({ x: this.state.x, y: this.state.y + this.bodyOffsetY(), z: this.state.z }, true);
      this.world?.step();
    }
  }

  /**
   * Solid obstacles, reused as step-up boxes (they carry a top height).
   * Overhangs (`base`) and ramps ride through the same array — the shared
   * resolver branches on those fields, exactly like the server.
   */
  private stepBoxes(): StepBox[] {
    return this.layout.obstacles
      .filter((o) => o.solid)
      .map((o) => ({ ...o, base: o.base ?? 0, ramp: o.ramp ?? false }));
  }

  dispose(): void {
    this.world?.free();
    this.world = null;
    this.body = null;
    this.collider = null;
    this.controller = null;
  }
}

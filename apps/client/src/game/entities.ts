import { BoxGeometry, Group, Mesh, MeshStandardMaterial, CapsuleGeometry, CylinderGeometry, Object3D, SphereGeometry } from "three";
import { getProp, type SnapshotEntity } from "@hideout/shared";
import { applyPropIdle, buildPropMeshById } from "./props.js";
import { stdMaterial } from "./materials.js";

export interface HunterRig {
  torso: Group;
  armL: Group;
  armR: Group;
  legL: Group;
  legR: Group;
}

interface RenderedEntity {
  group: Group;
  prev: { x: number; y: number; z: number; yaw: number; t: number } | null;
  latest: { x: number; y: number; z: number; yaw: number; t: number };
  propId?: string;
  kind: string;
  spinParts: Object3DLike[];
  idleParts: Object3D[];
  /** Hunters only: limb pivots driven by the procedural gait below. */
  rig?: HunterRig;
  /** Accumulated walk-cycle phase, advanced by interpolated horizontal travel. */
  gaitPhase: number;
  /** Smoothed horizontal speed (m/s) derived from interpolated travel / dt. */
  gaitSpeed: number;
  prevRenderPos: { x: number; z: number } | null;
}

type Object3DLike = { rotation: { z: number } };

/** Spin-part speed (rad/s), advanced by real frame dt. */
export const SPIN_RAD_PER_SEC = 6;
/** Gait phase advance per metre of interpolated horizontal travel (rad/m). */
const GAIT_RAD_PER_METER = 3.8;

// Shared hunter geometry/materials: hunters pop in and out of the
// reveal-filtered view constantly, so per-mesh allocation would leak GPU
// resources. Build one template per variant and clone it.
const hunterGeos = {
  body: new CapsuleGeometry(0.34, 0.85, 8, 16),
  head: new SphereGeometry(0.22, 24, 18),
  helmet: new SphereGeometry(0.24, 24, 18, 0, Math.PI * 2, 0, Math.PI / 2.2),
  arm: new BoxGeometry(0.15, 0.62, 0.15),
  leg: new BoxGeometry(0.17, 0.85, 0.17),
};
const hunterMats = {
  bodyLocal: new MeshStandardMaterial({ color: 0x2e4a6b, roughness: 0.8 }),
  bodyRemote: new MeshStandardMaterial({ color: 0x6b4a2e, roughness: 0.8 }),
  head: new MeshStandardMaterial({ color: 0xd9b08c, roughness: 0.7 }),
  helmet: stdMaterial(0x3c434c, 0.5, 0.5),
  leg: new MeshStandardMaterial({ color: 0x3a3f4a, roughness: 0.85 }),
};

export function buildHunterMesh(isLocal: boolean): Group {
  const g = new Group();
  const bodyMat = isLocal ? hunterMats.bodyLocal : hunterMats.bodyRemote;
  // Torso group so bob/lean animate body+head+helmet without moving the
  // interpolated root or the limb pivots.
  const torso = new Group();
  g.add(torso);
  const body = new Mesh(hunterGeos.body, bodyMat);
  body.position.y = 1.0;
  body.castShadow = true;
  torso.add(body);
  const head = new Mesh(hunterGeos.head, hunterMats.head);
  head.position.y = 1.78;
  head.castShadow = true;
  torso.add(head);
  const helmet = new Mesh(hunterGeos.helmet, hunterMats.helmet);
  helmet.position.y = 1.82;
  torso.add(helmet);

  const limbPivot = (x: number, y: number, geo: BoxGeometry, mat: MeshStandardMaterial, meshY: number): Group => {
    const pivot = new Group();
    pivot.position.set(x, y, 0);
    const limb = new Mesh(geo, mat);
    limb.position.y = meshY;
    limb.castShadow = true;
    pivot.add(limb);
    g.add(pivot);
    return pivot;
  };
  const rig: HunterRig = {
    torso,
    armL: limbPivot(-0.44, 1.48, hunterGeos.arm, bodyMat, -0.31),
    armR: limbPivot(0.44, 1.48, hunterGeos.arm, bodyMat, -0.31),
    legL: limbPivot(-0.17, 0.88, hunterGeos.leg, hunterMats.leg, -0.425),
    legR: limbPivot(0.17, 0.88, hunterGeos.leg, hunterMats.leg, -0.425),
  };
  g.userData.hunterRig = rig;
  return g;
}

/** First-person viewmodel: a compact scanner tool held in view. */
export function buildViewmodel(): Group {
  const g = new Group();
  const body = new Mesh(new BoxGeometry(0.09, 0.16, 0.42), stdMaterial(0x2b2e33, 0.4, 0.6));
  body.position.set(0.28, -0.24, -0.5);
  g.add(body);
  const lens = new Mesh(new CylinderGeometry(0.035, 0.035, 0.05, 12), new MeshStandardMaterial({ color: 0x66e0ff, emissive: 0x22aaff, emissiveIntensity: 1.2 }));
  lens.rotation.x = Math.PI / 2;
  lens.position.set(0.28, -0.2, -0.72);
  g.add(lens);
  return g;
}

export class EntityRenderer {
  private sceneGroup: Object3D;
  private pool = new Map<string, RenderedEntity>();
  /** Render delay behind the latest snapshot (one ~20Hz interval by default). */
  private interpolationDelayMs = 50;
  private lastRenderAt: number | null = null;

  constructor(sceneGroup: Object3D) {
    this.sceneGroup = sceneGroup;
  }

  /** Ingest a snapshot's entities (already role-filtered by the server). */
  update(entities: SnapshotEntity[], selfId: string | null, now: number): void {
    const seen = new Set<string>();
    for (const e of entities) {
      seen.add(e.id);
      let rendered = this.pool.get(e.id);
      if (!rendered) {
        const group = this.createMesh(e);
        this.sceneGroup.add(group);
        rendered = {
          group,
          prev: null,
          latest: { x: e.x, y: e.y, z: e.z, yaw: e.yaw, t: now },
          propId: e.propId,
          kind: e.kind,
          spinParts: [],
          idleParts: [],
          rig: e.kind === "hunter" ? (group.userData.hunterRig as HunterRig | undefined) : undefined,
          gaitPhase: 0,
          gaitSpeed: 0,
          prevRenderPos: null,
        };
        this.collectSpinParts(rendered);
        this.collectIdleParts(rendered);
        this.pool.set(e.id, rendered);
      } else {
        // Measure the ingest span so the render delay tracks the real
        // snapshot cadence (clamped to 33-100ms) instead of a fixed guess.
        const span = now - rendered.latest.t;
        if (span > 0) {
          this.interpolationDelayMs = Math.min(100, Math.max(33, span));
        }
        rendered.prev = rendered.latest;
        rendered.latest = { x: e.x, y: e.y, z: e.z, yaw: e.yaw, t: now };
        if (e.propId && e.propId !== rendered.propId && e.kind !== "hunter") {
          this.replacePropMesh(rendered, e.propId);
        }
      }
      rendered.group.visible = e.alive && e.id !== selfId;
    }
    // Remove entities no longer present (eliminated / despawned).
    for (const [id, rendered] of this.pool) {
      if (!seen.has(id)) {
        this.sceneGroup.remove(rendered.group);
        this.pool.delete(id);
      }
    }
  }

  /** Interpolate between prev/latest snapshots; called every frame. */
  render(now: number): void {
    const dt = this.lastRenderAt === null
      ? 0
      : Math.min(0.1, Math.max(0, (now - this.lastRenderAt) / 1000));
    this.lastRenderAt = now;
    const renderTime = now - this.interpolationDelayMs;
    for (const rendered of this.pool.values()) {
      if (!rendered.group.visible) continue;
      const { prev, latest } = rendered;
      let x = latest.x;
      let y = latest.y;
      let z = latest.z;
      let yaw = latest.yaw;
      if (prev && latest.t > prev.t) {
        // Hold prev until renderTime reaches it; never extrapolate past
        // latest, so ingestion never makes a remote entity jump forward.
        const alpha = renderTime < prev.t
          ? 0
          : Math.min(1, Math.max(0, (renderTime - prev.t) / (latest.t - prev.t)));
        x = prev.x + (latest.x - prev.x) * alpha;
        y = prev.y + (latest.y - prev.y) * alpha;
        z = prev.z + (latest.z - prev.z) * alpha;
        let dyaw = latest.yaw - prev.yaw;
        while (dyaw > Math.PI) dyaw -= Math.PI * 2;
        while (dyaw < -Math.PI) dyaw += Math.PI * 2;
        yaw = prev.yaw + dyaw * alpha;
      }
      rendered.group.position.set(x, y, z);
      rendered.group.rotation.y = yaw;
      for (const part of rendered.spinParts) part.rotation.z += SPIN_RAD_PER_SEC * dt;
      // Idle sway is a pure function of elapsed time (not frame dt), so it
      // stays stable at any refresh rate; only plausibly-alive templates
      // (plant/lamp) carry an "idle" hook.
      for (const part of rendered.idleParts) applyPropIdle(part, now / 1000);
      if (rendered.rig) this.updateGait(rendered, x, z, dt);
    }
  }

  /** Procedural walk cycle from interpolated travel; local hunter is hidden. */
  private updateGait(rendered: RenderedEntity, x: number, z: number, dt: number): void {
    const rig = rendered.rig!;
    if (dt > 0 && rendered.prevRenderPos) {
      const dist = Math.hypot(x - rendered.prevRenderPos.x, z - rendered.prevRenderPos.z);
      // Smooth speed so snapshot-step jitter does not flicker the amplitude.
      rendered.gaitSpeed += (dist / dt - rendered.gaitSpeed) * (1 - Math.exp(-10 * dt));
      rendered.gaitPhase += dist * GAIT_RAD_PER_METER;
    }
    rendered.prevRenderPos = { x, z };
    const speedFactor = Math.min(1, Math.max(0, rendered.gaitSpeed / 5));
    const swing = Math.sin(rendered.gaitPhase) * 0.65 * speedFactor;
    rig.legL.rotation.x = swing;
    rig.legR.rotation.x = -swing;
    // Arms counter-swing against the legs.
    rig.armL.rotation.x = -swing * 0.85;
    rig.armR.rotation.x = swing * 0.85;
    rig.torso.position.y = Math.abs(Math.sin(rendered.gaitPhase)) * 0.045 * speedFactor;
    rig.torso.rotation.x = 0.12 * speedFactor;
  }

  /** Position the local player's own prop disguise (rendered separately). */
  private createMesh(e: SnapshotEntity): Group {
    if (e.kind === "hunter") return buildHunterMesh(false);
    if (e.propId) {
      const mesh = buildPropMeshById(e.propId);
      if (mesh) return mesh;
    }
    // Fallback: generic crate-like box.
    return buildPropMeshById("prop_crate_wood_a")!;
  }

  private replacePropMesh(rendered: RenderedEntity, propId: string): void {
    const fresh = buildPropMeshById(propId);
    if (!fresh) return;
    rendered.group.clear();
    rendered.group.add(fresh);
    rendered.propId = propId;
    this.collectSpinParts(rendered);
    this.collectIdleParts(rendered);
  }

  private collectSpinParts(rendered: RenderedEntity): void {
    rendered.spinParts = [];
    rendered.group.traverse((obj) => {
      if (obj.name === "spin") rendered.spinParts.push(obj as unknown as Object3DLike);
    });
  }

  private collectIdleParts(rendered: RenderedEntity): void {
    rendered.idleParts = [];
    rendered.group.traverse((obj) => {
      if (obj.name === "idle") rendered.idleParts.push(obj);
    });
  }

  dispose(): void {
    for (const rendered of this.pool.values()) this.sceneGroup.remove(rendered.group);
    this.pool.clear();
  }
}

export function propHeightFor(propId?: string): number {
  if (!propId) return 1;
  return getProp(propId)?.height ?? 1;
}

import {
  PerspectiveCamera, Scene, Group, BufferGeometry, BufferAttribute, Points, PointsMaterial,
  Mesh, MeshBasicMaterial, RingGeometry, AdditiveBlending, DynamicDrawUsage, CanvasTexture, Vector3,
  PointLight, Sprite, SpriteMaterial, BoxGeometry, PlaneGeometry,
} from "three";
import { RenderPipeline } from "three/webgpu";
import { pass, cdl, clamp as tslClamp, saturation, vibrance, gain, add, vec3, vec4, float } from "three/tsl";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { vignette } from "three/addons/tsl/display/CRT.js";
import {
  DEFAULT_RULES, COASTAL_DEPOT, getProp, propRadius, PROP_CATALOGUE, segmentIntersectsAabb, getMap,
  type Snapshot, type SnapshotEntity, type SelfState, type ServerEvent, type MapLayout,
} from "@hideout/shared";
import { createRenderer, textureSizeForPreset, type QualityPreset, type RendererHandle, type RendererInfo } from "./renderer.js";
import { setTextureResolution } from "./materials.js";
import { buildMapScene, createLighting } from "./scene.js";
import { EntityRenderer, buildViewmodel, propHeightFor, SPIN_RAD_PER_SEC } from "./entities.js";
import { applyPropIdle, buildPropMeshById } from "./props.js";
import { InputManager } from "./input.js";
import { LocalPredictor, hunterProfile, propProfile, type PredictionState } from "./prediction.js";
import { AdaptiveQuality, FrameTimeWindow, readRendererInfo } from "./perf.js";
import { AudioEngine } from "./audio.js";
import { NetClient } from "./net.js";
import { canFireWeapon } from "./weapon.js";
import { clamp, angleLerp } from "@hideout/shared";

export interface HudState {
  phase: string;
  self: SelfState | null;
  public: Snapshot["public"];
  entities: SnapshotEntity[];
  fps: number;
  /** CPU time submitting the last frame (ms). */
  frameMs: number;
  /** Median / 95th-percentile player-perceived frame pacing (ms). */
  frameP50: number;
  frameP95: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  textureMb: number;
  gpuMemoryMb: number;
  autoScaled: boolean;
  backend: string;
  pingMs: number;
  corrections: number;
  usingRapier: boolean;
  flash: { kind: string; text: string; id: number } | null;
  pointerLocked: boolean;
  disguiseOpen: boolean;
}

export interface RuntimeSettings {
  sensitivity: number;
  invertY: boolean;
  fov: number;
  quality: QualityPreset;
  audio: { master: number; sfx: number; music: number; muted: boolean };
  showDebug: boolean;
  /** Map played locally and requested on room create. Validated by `getMap`. */
  mapId: string;
}

export class GameRuntime {
  private canvas: HTMLCanvasElement;
  private net: NetClient;
  private settings: RuntimeSettings;
  private onHud: (hud: HudState) => void;
  private onOpenPropPicker: () => void;

  private rendererHandle: RendererHandle | null = null;
  private scene = new Scene();
  private camera = new PerspectiveCamera(75, 1, 0.1, 300);
  private mapScene: ReturnType<typeof buildMapScene> | null = null;
  /** Layout actually built for this session (falls back to the first map). */
  private layout: MapLayout = COASTAL_DEPOT;
  private lighting: ReturnType<typeof createLighting> | null = null;
  private entityRenderer: EntityRenderer | null = null;
  private input = new InputManager();
  private predictor: LocalPredictor | null = null;
  private audio = new AudioEngine();
  private viewmodel: Group | null = null;
  private ownPropMesh: Group | null = null;
  private ownPropSpinAt = 0;

  private lastSnapshot: Snapshot | null = null;
  private lastSelfEntity: SnapshotEntity | null = null;
  private inputTimer = 0;
  private hudTimer = 0;
  private seqSent = false;
  private disposed = false;
  private corrections = 0;
  private frames = 0;
  private fpsWindowStart = performance.now();
  private fps = 0;
  /** CPU time submitting the last frame — NOT the player-perceived frame time. */
  private frameMs = 0;
  private readonly frameWindow = new FrameTimeWindow();
  private readonly adaptive = new AdaptiveQuality();
  private adaptiveLocked = new URLSearchParams(window.location.search).get("lockQuality") === "1";
  private autoScaled = false;
  private stepTimer = 0;
  private flash: HudState["flash"] = null;
  private disguiseOpen = false;
  private lastInput: { mx: number; mz: number; yaw: number; jump: boolean; sprint: boolean; crouch: boolean } | null = null;
  // Fixed-step prediction + camera feel state.
  private static readonly FIXED_DT = 1 / 60;
  private lastFrameNow = 0;
  private predictionAccumulator = 0;
  private prevPredictionState: PredictionState | null = null;
  private profileKey = "";
  private jumpEdgeSinceUpload = false;
  /** Jump press waiting for the next fixed prediction step. */
  private pendingJumpEdge = false;
  private crouchAmount = 0;
  private currentFov = 75;
  private bobPhase = 0;
  private landDip = 0;
  private prevGrounded = true;
  private viewmodelRecoil = 0;
  private viewmodelRecoilVel = 0;
  private breathePhase = 0;
  // Combat feedback (visual only; the server still owns hit/detection truth).
  private muzzleLight: PointLight | null = null;
  private muzzleSprite: Sprite | null = null;
  private muzzleAge = Infinity;
  private tracers: { mesh: Mesh; age: number }[] = [];
  private decals: Mesh[] = [];
  private decalCursor = 0;
  private lastYawForVel = 0;
  // Post-processing (TSL RenderPipeline, high/ultra only) + camera feel.
  private postPipeline: RenderPipeline | null = null;
  private postFailed = false;
  private trauma = 0;
  private prevSelfStunned = false;
  private smoothedOrbitDist: number | null = null;
  private orbitTarget = new Vector3();
  private lastPulseSpawnAt = 0;
  // Pooled detector-pulse rings (shared geometry/material).
  private pulseRings: { mesh: Mesh; age: number }[] = [];
  // Single pooled Points burst system (one draw call for all bursts).
  private burstPoints: Points | null = null;
  private burstPos: Float32Array | null = null;
  private burstCol: Float32Array | null = null;
  private burstVel: Float32Array | null = null;
  private burstLife: Float32Array | null = null;
  private burstMaxLife: Float32Array | null = null;
  private burstBaseCol: Float32Array | null = null;
  private burstGravity: Float32Array | null = null;
  private burstCursor = 0;

  constructor(
    canvas: HTMLCanvasElement,
    net: NetClient,
    settings: RuntimeSettings,
    onHud: (hud: HudState) => void,
    onOpenPropPicker: () => void,
  ) {
    this.canvas = canvas;
    this.net = net;
    this.settings = settings;
    this.onHud = onHud;
    this.onOpenPropPicker = onOpenPropPicker;
  }

  async init(): Promise<RendererInfo> {
    this.rendererHandle = await createRenderer(this.canvas, this.settings.quality);
    // Must run before the map is built: procedural textures are generated
    // once and cached for the session.
    setTextureResolution(textureSizeForPreset(this.settings.quality));
    this.layout = getMap(this.settings.mapId) ?? COASTAL_DEPOT;
    this.mapScene = buildMapScene(this.layout);
    this.scene.add(this.mapScene.group);
    this.lighting = createLighting(this.scene, this.layout.interior === true);
    this.entityRenderer = new EntityRenderer(this.scene);
    this.buildEffects();
    this.buildCombatEffects();
    this.buildPostPipeline();
    this.viewmodel = buildViewmodel();
    this.camera.add(this.viewmodel);
    this.scene.add(this.camera);
    this.input.attach(this.canvas);
    this.canvas.addEventListener("click", this.onCanvasClick);
    this.input.setLookSettings({ sensitivity: this.settings.sensitivity, invertY: this.settings.invertY });
    this.predictor = new LocalPredictor(this.layout, DEFAULT_RULES);
    await this.predictor.init();
    this.audio.ensure();
    this.audio.setSettings(this.settings.audio);
    this.currentFov = this.settings.fov;
    this.camera.fov = this.settings.fov;
    this.camera.updateProjectionMatrix();
    this.resize();
    window.addEventListener("resize", this.resize);
    this.rendererHandle.renderer.setAnimationLoop(this.frame);
    return this.rendererHandle.info;
  }

  /**
   * TSL post pipeline for high/ultra: HalfFloat scene pass + HDR bloom
   * (threshold ~1.0 so only true emissives bloom) + CDL/saturation/vibrance/
   * gain grade and a vignette. Any failure falls back to direct rendering
   * plus a CSS vignette overlay — startup must never break on post.
   */
  private buildPostPipeline(): void {
    const renderer = this.rendererHandle?.renderer;
    if (!renderer) return;
    try {
      const scenePass = pass(this.scene, this.camera);
      const tex = scenePass.getTextureNode("output");
      // Clamp HDR to [0,1] before grading: gain() computes pow(2*(1-x), k)
      // with non-integer k, which is NaN for x > 1 (sun/emissives).
      // Bloom still reads the raw HDR texture (threshold 1.0).
      const clamped = tslClamp(tex, float(0.0), float(1.0));
      // Grade in linear space (before the pipeline's renderOutput).
      const cdlOut = cdl(clamped, vec3(1.02, 1.0, 0.97), vec3(0, 0, 0), vec3(1, 1, 1), float(1.06));
      const saturated = saturation(cdlOut.rgb, 1.08);
      const vibrant = vibrance(saturated, 0.22);
      // gain() is per-channel; apply it channel-wise and reassemble.
      const gained = vec3(gain(vibrant.r, 1.02), gain(vibrant.g, 1.0), gain(vibrant.b, 0.98));
      const vignetted = vignette(gained, float(0.35), 0.5);
      const pipeline = new RenderPipeline(renderer);
      pipeline.outputNode = add(vec4(vignetted, tex.a), bloom(tex, 0.6, 0.5, 1.0));
      this.postPipeline = pipeline;
    } catch (err) {
      console.warn("[hideout] post pipeline unavailable, using direct render", err);
      this.postPipeline = null;
      this.postFailed = true;
      this.addCssVignetteFallback();
    }
  }

  /** CSS vignette used only when the TSL vignette/pipeline is unavailable. */
  private addCssVignetteFallback(): void {
    const parent = this.canvas.parentElement;
    if (!parent || parent.querySelector(".vignette-overlay")) return;
    const overlay = document.createElement("div");
    overlay.className = "vignette-overlay";
    parent.appendChild(overlay);
  }

  /** Pooled detector-pulse rings + one pooled Points burst system. */
  private buildEffects(): void {
    const ringGeo = new RingGeometry(0.9, 1.0, 48);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new MeshBasicMaterial({
      color: 0x66d9ff, transparent: true, opacity: 0, side: 2,
      blending: AdditiveBlending, depthWrite: false,
    });
    for (let i = 0; i < 6; i++) {
      // Per-mesh material: each ring fades independently.
      const mesh = new Mesh(ringGeo, ringMat.clone());
      mesh.visible = false;
      mesh.renderOrder = 5;
      this.scene.add(mesh);
      this.pulseRings.push({ mesh, age: Infinity });
    }
    const capacity = 1024;
    const sprite = this.makeRadialSpriteTexture();
    const geo = new BufferGeometry();
    this.burstPos = new Float32Array(capacity * 3);
    this.burstCol = new Float32Array(capacity * 3);
    this.burstVel = new Float32Array(capacity * 3);
    this.burstLife = new Float32Array(capacity);
    this.burstMaxLife = new Float32Array(capacity);
    this.burstBaseCol = new Float32Array(capacity * 3);
    this.burstGravity = new Float32Array(capacity);
    geo.setAttribute("position", new BufferAttribute(this.burstPos, 3).setUsage(DynamicDrawUsage));
    geo.setAttribute("color", new BufferAttribute(this.burstCol, 3).setUsage(DynamicDrawUsage));
    this.burstPoints = new Points(geo, new PointsMaterial({
      size: 0.14, map: sprite, vertexColors: true, transparent: true,
      blending: AdditiveBlending, depthWrite: false, sizeAttenuation: true,
    }));
    this.burstPoints.frustumCulled = false;
    this.burstPoints.renderOrder = 6;
    this.scene.add(this.burstPoints);
  }

  /** Muzzle flash, tracers, bullet-hole decals — all cosmetic, pooled. */
  private buildCombatEffects(): void {
    this.muzzleLight = new PointLight(0xffb45e, 0, 9, 1.8);
    this.muzzleLight.position.set(0.28, -0.2, -0.75);
    this.camera.add(this.muzzleLight);
    this.muzzleSprite = new Sprite(new SpriteMaterial({
      map: this.makeRadialSpriteTexture(), color: 0xffcf8a, transparent: true,
      opacity: 0, blending: AdditiveBlending, depthWrite: false,
    }));
    this.muzzleSprite.position.set(0.28, -0.18, -0.8);
    this.muzzleSprite.scale.set(0.55, 0.55, 1);
    this.camera.add(this.muzzleSprite);

    const tracerMat = new MeshBasicMaterial({
      color: 0xffd9a0, transparent: true, opacity: 0.85,
      blending: AdditiveBlending, depthWrite: false,
    });
    for (let i = 0; i < 6; i++) {
      const mesh = new Mesh(new BoxGeometry(0.014, 0.014, 1), tracerMat);
      mesh.visible = false;
      mesh.renderOrder = 5;
      this.scene.add(mesh);
      this.tracers.push({ mesh, age: Infinity });
    }

    const holeTex = this.makeBulletHoleTexture();
    const decalMat = new MeshBasicMaterial({
      map: holeTex, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    for (let i = 0; i < 48; i++) {
      const mesh = new Mesh(new PlaneGeometry(0.24, 0.24), decalMat);
      mesh.visible = false;
      mesh.renderOrder = 3;
      this.scene.add(mesh);
      this.decals.push(mesh);
    }
  }

  private makeBulletHoleTexture(): CanvasTexture {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const ctx = c.getContext("2d")!;
    const grad = ctx.createRadialGradient(32, 32, 1, 32, 32, 12);
    grad.addColorStop(0, "rgba(8,8,8,0.95)");
    grad.addColorStop(0.45, "rgba(15,15,15,0.75)");
    grad.addColorStop(0.75, "rgba(40,38,34,0.35)");
    grad.addColorStop(1, "rgba(40,38,34,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);
    return new CanvasTexture(c);
  }

  private spawnTracer(from: Vector3, to: Vector3): void {
    const slot = this.tracers.find((t) => t.age >= 0.09)
      ?? this.tracers.reduce((a, b) => (b.age > a.age ? b : a));
    const mid = from.clone().add(to).multiplyScalar(0.5);
    slot.mesh.position.copy(mid);
    slot.mesh.lookAt(to);
    slot.mesh.scale.set(1, 1, from.distanceTo(to));
    slot.mesh.visible = true;
    slot.age = 0;
  }

  private spawnDecal(point: Vector3, dir: Vector3): void {
    const mesh = this.decals[this.decalCursor % this.decals.length]!;
    this.decalCursor++;
    // Face the shot axis (dominant component) so the decal sits flush.
    mesh.position.copy(point).addScaledVector(dir, -0.012);
    const ax = Math.abs(dir.x), ay = Math.abs(dir.y), az = Math.abs(dir.z);
    if (ax >= ay && ax >= az) mesh.rotation.set(0, Math.PI / 2, 0);
    else if (ay >= az) mesh.rotation.set(-Math.PI / 2, 0, 0);
    else mesh.rotation.set(0, 0, 0);
    mesh.visible = true;
  }

  /** Cosmetic impact: raycast obstacles + entities, spawn tracer/flash/particles. */
  private fireCombatFeedback(): void {
    if (!this.predictor || this.currentRole() !== "hunter") return;
    const s = this.input.state;
    const cp = Math.cos(s.pitch);
    const dir = new Vector3(-Math.sin(s.yaw) * cp, Math.sin(s.pitch), -Math.cos(s.yaw) * cp).normalize();
    const origin = this.camera.position.clone();
    const maxDist = 40;
    let hitDist = maxDist;
    let hitKind: "obstacle" | "entity" | null = null;
    let hitEntity: SnapshotEntity | null = null;

    // Obstacles: march the ray and test 2D footprint + height.
    for (const ob of this.layout.obstacles) {
      if (!ob.solid) continue;
      for (let d = 0.5; d < hitDist; d += 0.25) {
        const x = origin.x + dir.x * d;
        const z = origin.z + dir.z * d;
        const y = origin.y + dir.y * d;
        if (y > 0 && y < ob.height && Math.abs(x - ob.x) < ob.hx && Math.abs(z - ob.z) < ob.hz) {
          hitDist = d;
          hitKind = "obstacle";
          hitEntity = null;
          break;
        }
      }
    }
    // Entities: 2D point-to-ray distance (cosmetic only).
    for (const e of this.lastSnapshot?.entities ?? []) {
      if (!e.alive || e.id === this.lastSnapshot?.self?.sessionId) continue;
      const vx = e.x - origin.x, vz = e.z - origin.z;
      const t = vx * dir.x + vz * dir.z;
      if (t < 0.5 || t > hitDist) continue;
      const px = origin.x + dir.x * t, pz = origin.z + dir.z * t;
      const r = e.kind === "hunter" ? 0.5 : 0.65;
      if (Math.hypot(e.x - px, e.z - pz) < r) {
        hitDist = t;
        hitKind = "entity";
        hitEntity = e;
      }
    }

    const hitPoint = origin.clone().addScaledVector(dir, hitDist);
    const muzzle = this.camera.localToWorld(new Vector3(0.28, -0.2, -0.8));
    this.spawnTracer(muzzle, hitPoint);
    this.muzzleAge = 0;
    this.viewmodelRecoilVel += 5.5;

    if (hitKind === "obstacle" && hitDist < maxDist) {
      this.spawnDecal(hitPoint, dir);
      const ob = this.layout.obstacles.find(
        (o) => o.solid && Math.abs(hitPoint.x - o.x) < o.hx && Math.abs(hitPoint.z - o.z) < o.hz,
      );
      this.spawnImpactBurst(hitPoint, ob?.kind ?? "wall");
    } else if (hitKind === "entity" && hitEntity) {
      this.spawnImpactBurst(hitPoint, hitEntity.kind === "hunter" ? "hunter" : (hitEntity.propId ?? "prop"));
    } else {
      this.spawnBurst(hitPoint.x, hitPoint.y, hitPoint.z, 4, [0.6, 0.6, 0.62], 1.2, 0.3, -1.5, 0);
    }
  }

  private spawnImpactBurst(p: Vector3, material: string): void {
    const metal = material === "container" || material === "barrel" || material === "vehicle"
      || material === "pillar" || material === "toolbox" || material === "speaker";
    const wood = material === "crate" || material === "shelf" || material === "table"
      || material === "prop_crate_wood_a" || material === "prop_box_cardboard"
      || material === "prop_table_wood" || material === "prop_stool_wood";
    if (metal) {
      // Orange ricochet sparks: fast, gravity-affected.
      this.spawnBurst(p.x, p.y, p.z, 14, [1.0, 0.55, 0.15], 4.5, 0.45, -9, 0.4);
    } else if (wood) {
      // Wood splinters: warm tan, medium gravity.
      this.spawnBurst(p.x, p.y, p.z, 12, [0.62, 0.45, 0.25], 2.6, 0.55, -6, 0.5);
    } else if (material === "hunter") {
      this.spawnBurst(p.x, p.y, p.z, 8, [0.8, 0.35, 0.3], 2.2, 0.4, -4, 0.4);
    } else {
      // Concrete dust: slow, buoyant, grey.
      this.spawnBurst(p.x, p.y, p.z, 12, [0.55, 0.54, 0.52], 1.4, 0.7, -1.2, 0.7);
    }
  }

  private playMorphEffect(): void {
    if (!this.predictor) return;
    const p = this.predictor.state;
    // Pale sparkle/dust dissolve at the prop's position.
    this.spawnBurst(p.x, p.y + 0.5, p.z, 22, [0.75, 0.85, 1.0], 1.6, 0.5, -0.5, 0.8);
    this.addTrauma(0.15);
  }

  private updateCombatEffects(frameDt: number): void {
    if (this.muzzleLight && this.muzzleSprite) {
      this.muzzleAge += frameDt;
      const t = Math.min(1, this.muzzleAge / 0.06);
      this.muzzleLight.intensity = 28 * (1 - t);
      (this.muzzleSprite.material as SpriteMaterial).opacity = 0.9 * (1 - t);
      this.muzzleSprite.scale.setScalar(0.45 + t * 0.35);
    }
    for (const tracer of this.tracers) {
      if (tracer.age >= 0.09) { tracer.mesh.visible = false; continue; }
      tracer.age += frameDt;
      (tracer.mesh.material as MeshBasicMaterial).opacity = 0.85 * (1 - tracer.age / 0.09);
      if (tracer.age >= 0.09) tracer.mesh.visible = false;
    }
  }

  private makeRadialSpriteTexture(): CanvasTexture {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const ctx = c.getContext("2d")!;
    const grad = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.4, "rgba(255,255,255,0.45)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);
    return new CanvasTexture(c);
  }

  private spawnPulseRing(x: number, y: number, z: number): void {
    const slot = this.pulseRings.find((r) => r.age >= 0.8)
      ?? this.pulseRings.reduce((a, b) => (b.age > a.age ? b : a));
    slot.age = 0;
    slot.mesh.position.set(x, y + 0.05, z);
    slot.mesh.visible = true;
    this.lastPulseSpawnAt = performance.now();
  }

  private spawnBurst(
    x: number, y: number, z: number, count: number,
    color: [number, number, number], speed: number, life: number, gravity: number, upBias = 0,
  ): void {
    if (!this.burstPos || !this.burstVel || !this.burstLife || !this.burstMaxLife
      || !this.burstBaseCol || !this.burstGravity || !this.burstCol) return;
    const capacity = this.burstLife.length;
    for (let n = 0; n < count; n++) {
      const i = this.burstCursor;
      this.burstCursor = (this.burstCursor + 1) % capacity;
      const i3 = i * 3;
      this.burstPos[i3] = x; this.burstPos[i3 + 1] = y; this.burstPos[i3 + 2] = z;
      // Random unit-ish direction, biased upward for dust.
      const theta = Math.random() * Math.PI * 2;
      const vy = Math.random() * 0.9 + upBias;
      const horizontal = Math.sqrt(Math.max(0, 1 - vy * vy * 0.25));
      const s = speed * (0.4 + Math.random() * 0.8);
      this.burstVel[i3] = Math.cos(theta) * horizontal * s;
      this.burstVel[i3 + 1] = vy * s;
      this.burstVel[i3 + 2] = Math.sin(theta) * horizontal * s;
      this.burstBaseCol[i3] = color[0]; this.burstBaseCol[i3 + 1] = color[1]; this.burstBaseCol[i3 + 2] = color[2];
      this.burstLife[i] = 0;
      this.burstMaxLife[i] = life * (0.6 + Math.random() * 0.7);
      this.burstGravity[i] = gravity;
    }
  }

  private updateEffects(frameDt: number): void {
    for (const ring of this.pulseRings) {
      if (ring.age >= 0.8) { ring.mesh.visible = false; continue; }
      ring.age += frameDt;
      const t = Math.min(1, ring.age / 0.8);
      const scale = 1 + t * 9;
      ring.mesh.scale.set(scale, 1, scale);
      (ring.mesh.material as MeshBasicMaterial).opacity = 0.85 * (1 - t);
      if (ring.age >= 0.8) ring.mesh.visible = false;
    }
    if (!this.burstPoints || !this.burstPos || !this.burstVel || !this.burstLife
      || !this.burstMaxLife || !this.burstBaseCol || !this.burstGravity || !this.burstCol) return;
    const geo = this.burstPoints.geometry;
    const posAttr = geo.getAttribute("position") as BufferAttribute;
    const colAttr = geo.getAttribute("color") as BufferAttribute;
    for (let i = 0; i < this.burstLife.length; i++) {
      if (this.burstLife[i]! >= this.burstMaxLife[i]!) {
        this.burstCol[i * 3] = this.burstCol[i * 3 + 1] = this.burstCol[i * 3 + 2] = 0;
        continue;
      }
      this.burstLife[i] = this.burstLife[i]! + frameDt;
      const i3 = i * 3;
      this.burstVel[i3 + 1] = this.burstVel[i3 + 1]! + this.burstGravity[i]! * frameDt;
      this.burstPos[i3] = this.burstPos[i3]! + this.burstVel[i3]! * frameDt;
      this.burstPos[i3 + 1] = this.burstPos[i3 + 1]! + this.burstVel[i3 + 1]! * frameDt;
      this.burstPos[i3 + 2] = this.burstPos[i3 + 2]! + this.burstVel[i3 + 2]! * frameDt;
      // Additive blending: fading color toward black fades the sprite out.
      const f = Math.max(0, 1 - this.burstLife[i]! / this.burstMaxLife[i]!);
      this.burstCol[i3] = this.burstBaseCol[i3]! * f;
      this.burstCol[i3 + 1] = this.burstBaseCol[i3 + 1]! * f;
      this.burstCol[i3 + 2] = this.burstBaseCol[i3 + 2]! * f;
    }
    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
  }

  setSettings(settings: Partial<RuntimeSettings>): void {
    this.settings = { ...this.settings, ...settings };
    if (settings.fov !== undefined) {
      this.currentFov = settings.fov;
      this.camera.fov = settings.fov;
      this.camera.updateProjectionMatrix();
    }
    if (settings.sensitivity !== undefined || settings.invertY !== undefined) {
      this.input.setLookSettings({ sensitivity: this.settings.sensitivity, invertY: this.settings.invertY });
    }
    if (settings.quality) {
      this.rendererHandle?.applyQuality(settings.quality);
      // A deliberate player choice outranks the adaptive downgrade, so let
      // the probe spend a fresh budget from the new preset.
      this.adaptive.reset();
      this.frameWindow.reset();
      this.autoScaled = false;
    }
    if (settings.audio) this.audio.setSettings(settings.audio);
  }

  private resize = (): void => {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.rendererHandle?.resize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  };

  private frame = (): void => {
    if (this.disposed || !this.rendererHandle || !this.predictor || !this.entityRenderer) return;
    const now = performance.now();
    const start = now;
    this.frames++;
    // Player-perceived pacing, kept separately from CPU submit time below.
    this.frameWindow.note(now);
    if (now - this.fpsWindowStart >= 500) {
      this.fps = Math.round((this.frames * 1000) / (now - this.fpsWindowStart));
      this.frames = 0;
      this.fpsWindowStart = now;
    }

    const frameDt = this.lastFrameNow === 0
      ? GameRuntime.FIXED_DT
      : clamp((now - this.lastFrameNow) / 1000, 0, 0.05);
    this.lastFrameNow = now;
    this.updateLook();
    this.handleActions();
    this.updateLocal(now, frameDt);
    this.entityRenderer.render(now);

    if (this.lastSnapshot) {
      this.updateCamera(now, frameDt);
    }
    // Puddle ripple / dust drift + camera-following shadow frustum.
    this.mapScene?.update(frameDt);
    this.lighting?.update(this.camera.position.x, this.camera.position.z);
    this.trauma *= Math.exp(-4 * frameDt);
    if (this.trauma < 0.001) this.trauma = 0;
    this.updateEffects(frameDt);
    this.updateCombatEffects(frameDt);
    // high/ultra go through the TSL pipeline; low/medium render directly.
    if (this.postPipeline && this.rendererHandle.usePost && !this.postFailed) {
      try {
        this.postPipeline.render();
      } catch (err) {
        console.warn("[hideout] post pipeline render failed, using direct render", err);
        this.postPipeline = null;
        this.postFailed = true;
        this.addCssVignetteFallback();
        this.rendererHandle.renderer.render(this.scene, this.camera);
      }
    } else {
      this.rendererHandle.renderer.render(this.scene, this.camera);
    }
    this.frameMs = performance.now() - start;

    // 30 Hz input upload.
    if (now - this.inputTimer >= 1000 / DEFAULT_RULES.inputHz) {
      this.inputTimer = now;
      this.uploadInput();
    }
    // 10 Hz HUD push (React never sees per-frame data).
    if (now - this.hudTimer >= 100) {
      this.hudTimer = now;
      this.pushHud(now);
    }
  };

  private updateLook(): void {
    // Mouse deltas are applied directly in the mousemove handler; this is
    // only a safety clamp against out-of-range state.
    const s = this.input.state;
    if (!Number.isFinite(s.yaw)) s.yaw = 0;
    s.pitch = clamp(Number.isFinite(s.pitch) ? s.pitch : 0, -1.45, 1.45);
  }

  private currentRole(): "hunter" | "prop" | null {
    return this.lastSnapshot?.self?.role ?? null;
  }

  private handleActions(): void {
    const role = this.currentRole();
    const self = this.lastSnapshot?.self;
    if (!self || !self.alive) { this.input.consumeAllPressed(); return; }
    const phase = this.lastSnapshot!.phase;
    const inHunt = phase === "HUNT_ACTIVE" || phase === "OVERTIME";

    if (role === "hunter") {
      // The trigger fires the sidearm. The client only reports aim direction;
      // hit, rate limit and ammo are resolved by the server.
      if (this.input.consumePressed("MouseDown") && inHunt) {
        if (canFireWeapon(this.lastSnapshot?.self)) {
          this.net.shoot(this.input.state.yaw, this.input.state.pitch);
          this.audio.gunshot();
          this.fireCombatFeedback();
        } else {
          // Empty or mid-reload: a dry click, no message sent. The server is
          // still the authority, so this is presentation only.
          this.audio.emptyClick();
        }
      }
      // Manual reload. The server also auto-reloads on an empty pull; this just
      // lets a hunter top up between engagements.
      if (this.input.consumePressed("KeyR") && inHunt) {
        this.net.reload();
        this.audio.reloadClick();
      }
      // Cone "focus scan" — the original detect ability, moved off the trigger
      // now that the gun owns the mouse button.
      if (this.input.consumePressed("KeyQ") && inHunt) {
        this.net.detect(this.input.state.yaw, this.input.state.pitch);
        this.audio.detectHit();
      }
      if (this.input.consumePressed("KeyE") && inHunt) {
        this.net.detectorPulse();
        // Own ability: a world-space ring at the hunter's feet leaks no prop state.
        if (this.predictor) this.spawnPulseRing(this.predictor.state.x, this.predictor.state.y, this.predictor.state.z);
      }
    } else if (role === "prop") {
      if (this.input.consumePressed("KeyF") && inHunt) { this.net.placeDecoy(); this.audio.decoyPop(); }
      if (this.input.consumePressed("KeyR") && inHunt) { this.net.stun(); }
      if (this.input.consumePressed("KeyG")) {
        if (this.disguiseOpen) {
          this.closeDisguisePicker();
        } else {
          this.openDisguisePicker();
        }
      }
      // Quick disguise keys 1-6 during hunt.
      if (inHunt) {
        for (let i = 1; i <= 6; i++) {
          if (this.input.consumePressed(`Digit${i}`)) {
            const def = PROP_CATALOGUE[i - 1];
            if (def && def.id !== self.propId) {
              this.net.changeDisguise(def.id);
              this.playMorphEffect();
            }
          }
        }
      }
    }
    this.input.consumeAllPressed();
  }

  private updateLocal(now: number, frameDt: number): void {
    // Freeze movement while the disguise picker is open.
    if (this.disguiseOpen) {
      this.predictionAccumulator = 0;
      this.lastInput = null;
      this.input.consumeAllPressed();
      return;
    }
    const role = this.currentRole();
    const self = this.lastSnapshot?.self;
    if (!role || !self || !self.alive || !this.predictor) {
      this.predictionAccumulator = 0;
      this.lastInput = null;
      return;
    }
    const axis = this.input.axis();
    const sprint = this.input.state.keys.has("ShiftLeft") || this.input.state.keys.has("ShiftRight");
    const crouchHeld = role === "hunter" && this.input.state.keys.has("KeyC");
    // Smooth crouch: visual eye height and speed blend together.
    const crouchTarget = crouchHeld ? 1 : 0;
    this.crouchAmount += (crouchTarget - this.crouchAmount) * (1 - Math.exp(-10 * Math.max(frameDt, 0)));
    const crouch = this.crouchAmount > 0.5;
    const jumpEdge = this.input.consumeJumpPressed();
    if (jumpEdge !== null) {
      this.jumpEdgeSinceUpload = true;
      // Hold the edge until a fixed step actually consumes it, so presses
      // arriving on 0-step frames (120+ Hz displays) are not dropped.
      this.pendingJumpEdge = true;
    }
    const rotate = role === "prop"
      ? (this.input.state.keys.has("KeyQ") ? -DEFAULT_RULES.maxRotateRadPerSec : 0)
        + (this.input.state.keys.has("KeyE") ? DEFAULT_RULES.maxRotateRadPerSec : 0)
      : 0;

    // Switch physics profile when role/disguise changes (capsule resize).
    const key = role === "hunter" ? "hunter" : `prop:${self.propId ?? ""}`;
    if (key !== this.profileKey) {
      this.profileKey = key;
      const def = role === "prop" ? getProp(self.propId ?? "") : undefined;
      this.predictor.setProfile(def ? propProfile(def) : hunterProfile());
    }

    const stunned = (self.stunnedRemainingSeconds ?? 0) > 0;
    let speed: number;
    if (role === "hunter") {
      // Binary crouch speed, matching the server exactly; only the eye
      // height blends smoothly.
      speed = crouch ? DEFAULT_RULES.hunterCrouchSpeed
        : sprint ? DEFAULT_RULES.hunterSprintSpeed : DEFAULT_RULES.hunterWalkSpeed;
    } else {
      const def = getProp(self.propId ?? "");
      speed = def ? (sprint ? def.sprintSpeed : def.speed) : 4.3;
      if ((self.speedBoostRemainingSeconds ?? 0) > 0) speed *= DEFAULT_RULES.propSpeedBoostMultiplier;
    }

    // Fixed-step prediction driven by a real-time accumulator.
    this.predictionAccumulator += frameDt;
    let steps = 0;
    while (this.predictionAccumulator >= GameRuntime.FIXED_DT && steps < 4) {
      // Capture the pre-step state each iteration so prevPredictionState
      // ends up holding the state before the LAST step — the camera then
      // interpolates between the last two steps, not the whole frame.
      this.prevPredictionState = { ...this.predictor.state };
      const stepNowMs = now - (this.predictionAccumulator - GameRuntime.FIXED_DT) * 1000;
      this.predictor.step(
        {
          mx: stunned ? 0 : axis.mx, mz: stunned ? 0 : axis.mz, yaw: this.input.state.yaw,
          jumpPressed: this.pendingJumpEdge,
          jump: this.input.state.keys.has("Space"),
          sprint, crouch, rotate,
          stunned,
          lockRect: role === "hunter" && this.lastSnapshot?.phase === "PROP_HIDE"
            ? DEFAULT_RULES.hunterSpawnLock : null,
        },
        GameRuntime.FIXED_DT, speed, stepNowMs,
      );
      this.pendingJumpEdge = false;
      this.predictionAccumulator -= GameRuntime.FIXED_DT;
      steps++;
    }
    if (this.predictionAccumulator >= GameRuntime.FIXED_DT) this.predictionAccumulator = 0;

    // Footsteps use real frame time.
    const horizSpeed = Math.hypot(this.predictor.state.vx, this.predictor.state.vz);
    if (horizSpeed > 0.5 && this.predictor.state.grounded) {
      this.stepTimer -= frameDt;
      if (this.stepTimer <= 0) {
        this.audio.footstep(role === "prop");
        // Puff of dust at the feet (grounded + moving, same trigger as audio).
        this.spawnBurst(
          this.predictor.state.x, this.predictor.state.y + 0.08, this.predictor.state.z,
          6, [0.62, 0.55, 0.42], 0.55, 0.45, 0.4, 0.55,
        );
        this.stepTimer = speed > 6 ? 0.32 : 0.45;
      }
    }

    // Reconcile: smooth correction beyond 0.25m, hard reset beyond 2.0m.
    if (this.lastSelfEntity) {
      const snap = this.lastSelfEntity;
      const d = Math.hypot(
        this.predictor.state.x - snap.x, this.predictor.state.y - snap.y, this.predictor.state.z - snap.z,
      );
      if (d > 2.0) {
        this.corrections++;
        this.predictor.reset(snap.x, snap.y, snap.z, snap.yaw);
        this.prevPredictionState = { ...this.predictor.state };
      } else if (d > 0.25) {
        this.predictor.blendToward(snap.x, snap.y, snap.z, 0.5);
        // Do not interpolate back from the pre-blend state next frame.
        this.prevPredictionState = { ...this.predictor.state };
      }
    }
    this.lastInput = { mx: axis.mx, mz: axis.mz, yaw: this.input.state.yaw, jump: this.input.state.keys.has("Space"), sprint, crouch };
  }

  private uploadInput(): void {
    if (!this.lastSnapshot?.self?.alive) return;
    const s = this.input.state;
    const axis = this.input.axis();
    const role = this.currentRole();
    const rotate = role === "prop"
      ? (s.keys.has("KeyQ") ? -DEFAULT_RULES.maxRotateRadPerSec : 0)
        + (s.keys.has("KeyE") ? DEFAULT_RULES.maxRotateRadPerSec : 0)
      : undefined;
    const jumpPressed = this.jumpEdgeSinceUpload;
    this.jumpEdgeSinceUpload = false;
    this.net.sendInput({
      mx: axis.mx, mz: axis.mz, yaw: s.yaw, pitch: s.pitch,
      jump: s.keys.has("Space"), jumpPressed,
      sprint: s.keys.has("ShiftLeft") || s.keys.has("ShiftRight"),
      crouch: role === "hunter" && s.keys.has("KeyC"),
      rotate,
    });
    this.seqSent = true;
  }

  private addTrauma(amount: number): void {
    this.trauma = clamp(this.trauma + amount, 0, 1);
  }

  /** Deterministic noise shake scaled by trauma^2; applied after bob/roll composition. */
  private applyTraumaShake(now: number): void {
    if (this.trauma <= 0) return;
    const s = this.trauma * this.trauma;
    const t = now * 0.001;
    this.camera.position.x += Math.sin(t * 127.1) * 0.12 * s;
    this.camera.position.y += Math.sin(t * 141.3 + 1.7) * 0.12 * s;
    this.camera.rotation.x += Math.sin(t * 131.7 + 0.4) * 0.055 * s;
    this.camera.rotation.y += Math.sin(t * 117.9 + 2.1) * 0.055 * s;
    this.camera.rotation.z += Math.sin(t * 109.3 + 3.3) * 0.045 * s;
  }

  private updateCamera(now: number, frameDt: number): void {
    const role = this.currentRole();
    const self = this.lastSnapshot?.self;
    if (!self || !self.alive || !this.predictor) {
      this.camera.position.set(0, 18, 26);
      this.camera.lookAt(0, 0, 0);
      return;
    }
    const p = this.predictor.state;
    // Interpolate between the last two fixed steps by the accumulator remainder.
    const alpha = this.prevPredictionState
      ? clamp(this.predictionAccumulator / GameRuntime.FIXED_DT, 0, 1)
      : 1;
    const prev = this.prevPredictionState ?? p;
    const px = prev.x + (p.x - prev.x) * alpha;
    const py = prev.y + (p.y - prev.y) * alpha;
    const pz = prev.z + (p.z - prev.z) * alpha;
    const horizSpeed = Math.hypot(p.vx, p.vz);
    const axis = this.input.axis();

    // Landing dip + yaw velocity (for roll tilt and viewmodel sway).
    if (!this.prevGrounded && p.grounded && p.impactVy < -4) {
      this.landDip = clamp(-p.impactVy * 0.012, 0.04, 0.18);
      if (p.impactVy < -8) this.addTrauma(0.3);
    }
    this.prevGrounded = p.grounded;
    this.landDip *= Math.exp(-6 * Math.max(frameDt, 0));
    let yawVel = 0;
    if (frameDt > 0.001) {
      let dyaw = this.input.state.yaw - this.lastYawForVel;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      yawVel = dyaw / frameDt;
    }
    this.lastYawForVel = this.input.state.yaw;

    if (role === "hunter") {
      this.smoothedOrbitDist = null;
      const eye = DEFAULT_RULES.hunterEyeHeight
        + (DEFAULT_RULES.hunterCrouchEyeHeight - DEFAULT_RULES.hunterEyeHeight) * this.crouchAmount;
      // Sprint FOV kick (base while crouched or stationary).
      const sprinting = (this.input.state.keys.has("ShiftLeft") || this.input.state.keys.has("ShiftRight"))
        && horizSpeed > 0.5 && this.crouchAmount < 0.5;
      const targetFov = this.settings.fov + (sprinting ? 7 : 0);
      this.currentFov += (targetFov - this.currentFov) * (1 - Math.exp(-8 * Math.max(frameDt, 0)));
      if (Math.abs(this.currentFov - this.camera.fov) > 0.01) {
        this.camera.fov = this.currentFov;
        this.camera.updateProjectionMatrix();
      }
      // Velocity-scaled bob.
      if (p.grounded && horizSpeed > 0.5) {
        this.bobPhase += frameDt * (6 + horizSpeed * 1.4);
      }
      const bobScale = p.grounded ? clamp(horizSpeed / 5, 0, 1) : 0;
      const bobY = Math.sin(this.bobPhase) * 0.035 * bobScale - this.landDip;
      const bobX = Math.cos(this.bobPhase * 0.5) * 0.02 * bobScale;
      this.camera.position.set(px + bobX, py + eye + bobY, pz);
      const roll = clamp(-axis.mx * 0.02 - yawVel * 0.015, -0.08, 0.08);
      this.camera.rotation.set(this.input.state.pitch, this.input.state.yaw, roll, "YXZ");
      this.applyTraumaShake(now);
      if (this.viewmodel) this.viewmodel.visible = true;
      this.updateViewmodel(frameDt, horizSpeed, yawVel);
      this.syncOwnProp(undefined);
    } else {
      // Third-person orbit around the disguise (orbit on camera yaw).
      const height = propHeightFor(self.propId);
      const wantedDist = Math.max(3.2, height + 2.2);
      // Sample collision at the rendered distance (0.85 factor applied first)
      // and ease toward it so 0.3m sample steps do not jitter the camera.
      const sampled = this.cameraDistanceToProp(px, pz, wantedDist * 0.85);
      const prevDist = this.smoothedOrbitDist;
      const firstFrame = prevDist === null;
      const dist = firstFrame
        ? sampled
        : prevDist + (sampled - prevDist) * (1 - Math.exp(-8 * Math.max(frameDt, 0)));
      this.smoothedOrbitDist = dist;
      const target = this.orbitTarget.set(
        px + Math.sin(this.input.state.yaw) * dist,
        py + height + 1.1,
        pz + Math.cos(this.input.state.yaw) * dist,
      );
      if (firstFrame) this.camera.position.copy(target);
      else this.camera.position.lerp(target, 1 - Math.exp(-14 * Math.max(frameDt, 0)));
      this.camera.lookAt(px, py + height * 0.6, pz);
      this.applyTraumaShake(now);
      if (this.viewmodel) this.viewmodel.visible = false;
      this.syncOwnProp(self.propId, px, py, pz);
    }
  }

  private updateViewmodel(frameDt: number, horizSpeed: number, yawVel: number): void {
    if (!this.viewmodel) return;
    // Spring-damped recoil: kicked by viewmodelRecoilVel on fire, then
    // oscillates and settles instead of decaying exponentially.
    const dt = Math.max(frameDt, 0);
    this.viewmodelRecoilVel += (-90 * this.viewmodelRecoil - 13 * this.viewmodelRecoilVel) * dt;
    this.viewmodelRecoil += this.viewmodelRecoilVel * dt;
    this.breathePhase += dt * 1.4;
    const p = this.predictor?.state;
    const bobScale = p?.grounded ? clamp(horizSpeed / 5, 0, 1) : 0;
    const airSway = p && !p.grounded ? Math.sin(performance.now() * 0.003) * 0.012 : 0;
    const breathe = p?.grounded && horizSpeed < 0.5
      ? Math.sin(this.breathePhase) * 0.004 : 0;
    this.viewmodel.position.set(
      Math.sin(this.bobPhase) * 0.015 * bobScale + clamp(yawVel * 0.002, -0.03, 0.03) + airSway + Math.cos(this.breathePhase) * 0.003,
      -Math.abs(Math.sin(this.bobPhase)) * 0.02 * bobScale - this.viewmodelRecoil * 0.02 + breathe,
      this.viewmodelRecoil * 0.06,
    );
    this.viewmodel.rotation.set(0, clamp(yawVel * 0.005, -0.12, 0.12), clamp(-yawVel * 0.01, -0.15, 0.15));
  }

  /** Nearest free camera distance along the orbit ray, against solid AABBs. */
  private cameraDistanceToProp(px: number, pz: number, wantedDist: number): number {
    const dirX = Math.sin(this.input.state.yaw);
    const dirZ = Math.cos(this.input.state.yaw);
    let best = wantedDist;
    for (const ob of this.layout.obstacles) {
      if (!ob.solid) continue;
      // Sample along the ray; stop before entering the box footprint.
      for (let d = 1.2; d <= wantedDist; d += 0.3) {
        const x = px + dirX * d;
        const z = pz + dirZ * d;
        if (Math.abs(x - ob.x) < ob.hx && Math.abs(z - ob.z) < ob.hz) {
          best = Math.min(best, Math.max(1.2, d - 0.4));
          break;
        }
      }
    }
    return best;
  }

  private syncOwnProp(propId: string | undefined, renderX?: number, renderY?: number, renderZ?: number): void {
    if (!propId || !this.predictor) {
      if (this.ownPropMesh) {
        this.scene.remove(this.ownPropMesh);
        this.ownPropMesh = null;
      }
      this.ownPropSpinAt = 0;
      return;
    }
    if (!this.ownPropMesh || this.ownPropMesh.name !== `prop:${propId}`) {
      if (this.ownPropMesh) this.scene.remove(this.ownPropMesh);
      this.ownPropMesh = buildPropMeshById(propId);
      if (this.ownPropMesh) this.scene.add(this.ownPropMesh);
    }
    if (this.ownPropMesh) {
      // Render at the same interpolated position as the camera so the
      // disguise does not step at the fixed-step rate.
      this.ownPropMesh.position.set(
        renderX ?? this.predictor.state.x,
        renderY ?? this.predictor.state.y,
        renderZ ?? this.predictor.state.z,
      );
      // Mesh facing comes from prediction, not the snapshot/camera yaw.
      this.ownPropMesh.rotation.y = this.predictor.state.facingYaw;
      // Spin parts advance by real dt, matching remote props.
      const nowMs = performance.now();
      const spinDt = this.ownPropSpinAt
        ? Math.min(0.1, Math.max(0, (nowMs - this.ownPropSpinAt) / 1000))
        : 0;
      this.ownPropSpinAt = nowMs;
      this.ownPropMesh.traverse((obj) => {
        if (obj.name === "spin") obj.rotation.z += SPIN_RAD_PER_SEC * spinDt;
        else if (obj.name === "idle") applyPropIdle(obj, nowMs / 1000);
      });
    }
  }

  applySnapshot(snap: Snapshot): void {
    const prevSelf = this.lastSelfEntity;
    this.lastSnapshot = snap;
    this.lastSelfEntity = snap.entities.find((e) => e.id === snap.self?.sessionId) ?? null;
    // Local stun onset (server-owned flag): camera trauma + sparks ahead of the camera.
    const stunnedNow = (snap.self?.stunnedRemainingSeconds ?? 0) > 0;
    if (stunnedNow && !this.prevSelfStunned && this.predictor) {
      this.addTrauma(0.7);
      const dirX = -Math.sin(this.input.state.yaw) * Math.cos(this.input.state.pitch);
      const dirY = Math.sin(this.input.state.pitch);
      const dirZ = -Math.cos(this.input.state.yaw) * Math.cos(this.input.state.pitch);
      this.spawnBurst(
        this.camera.position.x + dirX * 1.2, this.camera.position.y + dirY * 1.2, this.camera.position.z + dirZ * 1.2,
        28, [1.0, 0.85, 0.35], 2.2, 0.55, -1.5,
      );
    }
    this.prevSelfStunned = stunnedNow;
    if (this.lastSelfEntity && !prevSelf) {
      this.predictor?.reset(this.lastSelfEntity.x, this.lastSelfEntity.y, this.lastSelfEntity.z, this.lastSelfEntity.yaw);
    }
    this.entityRenderer?.update(snap.entities, snap.self?.sessionId ?? null, performance.now());
  }

  applyEvent(event: ServerEvent): void {
    switch (event.kind) {
      case "whistle": {
        const cue = event.cue as { sector: number; band: "near" | "mid" | "far" } | undefined;
        if (event.own) this.audio.whistle(0, "near", true);
        else if (cue) this.audio.whistle(cue.sector, cue.band);
        break;
      }
      case "propDamaged": {
        // A confirmed hit on a prop. The server owns the hit; this is only the
        // confirmatory tick plus a hit-marker flash for the shooter.
        this.audio.hitMarker();
        if (event.bySessionId === this.lastSnapshot?.self?.sessionId) {
          this.setFlash("hit", `HIT  ${Number(event.hp ?? 0)}/${DEFAULT_RULES.propMaxHealth}`);
        }
        break;
      }
      case "shotFired": {
        // Remote muzzle report. Tracer/impact are already drawn locally by
        // fireCombatFeedback for our own shots; this adds audio for others.
        if (event.sessionId !== this.lastSnapshot?.self?.sessionId) this.audio.gunshot();
        break;
      }
      case "propFound": {
        this.audio.detectHit();
        this.addTrauma(0.4);
        this.setFlash("found", "PROP FOUND! +100");
        break;
      }
      case "decoyDestroyed": {
        this.audio.decoyPop();
        this.setFlash("decoy", "Decoy destroyed");
        break;
      }
      case "stunned": {
        this.audio.stunZap();
        this.setFlash("stun", "STUNNED!");
        // Remote victims: sparks at their last snapshot position (public stunned flag).
        // Local onset is handled in applySnapshot via stunnedRemainingSeconds.
        for (const e of this.lastSnapshot?.entities ?? []) {
          if (e.stunned && e.id !== this.lastSnapshot?.self?.sessionId) {
            this.spawnBurst(e.x, e.y + 1.2, e.z, 24, [1.0, 0.85, 0.35], 2.0, 0.55, -1.5);
          }
        }
        break;
      }
      case "detectorPulse": {
        this.audio.detectorPing(Number(event.revealed ?? 0));
        // Server-confirmed pulse; skip if KeyE already spawned a ring just now.
        if (performance.now() - this.lastPulseSpawnAt > 300 && this.predictor
          && this.currentRole() === "hunter") {
          this.spawnPulseRing(this.predictor.state.x, this.predictor.state.y, this.predictor.state.z);
        }
        break;
      }
      case "roundResult": {
        const self = this.lastSnapshot?.self;
        const win = (event.winner === "hunters" && self?.role === "hunter") || (event.winner === "props" && self?.role === "prop");
        this.audio.roundStinger(!!win);
        this.setFlash(win ? "win" : "lose", win ? "VICTORY" : "DEFEAT");
        break;
      }
      case "abilityUsed": {
        if (event.ability === "decoy") this.audio.decoyPop();
        break;
      }
      default:
        break;
    }
  }

  private setFlash(kind: string, text: string): void {
    const id = Date.now() + Math.random();
    this.flash = { kind, text, id };
    // Capture the id so a newer flash is never cleared by this older timer.
    setTimeout(() => { if (this.flash?.id === id) this.flash = null; }, 1800);
  }

  private pushHud(now: number): void {
    const info = this.rendererHandle?.info;
    const renderer = this.rendererHandle?.renderer;
    const pacing = this.frameWindow.stats();
    const gpu = readRendererInfo(renderer);
    const mb = 1024 * 1024;

    // Adaptive quality: act on 95th-percentile pacing, not on a single
    // hitch. Disabled with ?lockQuality=1 so tests stay deterministic.
    if (!this.adaptiveLocked && this.rendererHandle && info) {
      const next = this.adaptive.note(pacing.p95, info.quality);
      if (next) {
        this.rendererHandle.applyQuality(next);
        this.autoScaled = true;
        this.frameWindow.reset();
      }
    }

    this.onHud({
      phase: this.lastSnapshot?.phase ?? "WAITING_FOR_PLAYERS",
      self: this.lastSnapshot?.self ?? null,
      public: this.lastSnapshot?.public ?? { propsRemaining: 0, huntersRemaining: 0, winner: null, mapId: "coastal-depot" },
      entities: this.lastSnapshot?.entities ?? [],
      fps: this.fps,
      frameMs: this.frameMs,
      frameP50: pacing.p50,
      frameP95: pacing.p95,
      // `render.calls` is cumulative since startup; `drawCalls` is this frame.
      drawCalls: gpu?.render.drawCalls ?? 0,
      triangles: gpu?.render.triangles ?? 0,
      geometries: gpu?.memory.geometries ?? 0,
      textures: gpu?.memory.textures ?? 0,
      textureMb: (gpu?.memory.texturesSize ?? 0) / mb,
      gpuMemoryMb: (gpu?.memory.total ?? 0) / mb,
      autoScaled: this.autoScaled,
      backend: info?.backend ?? "unknown",
      pingMs: this.net.pingMs,
      corrections: this.corrections,
      usingRapier: this.predictor?.state.usingRapier ?? false,
      flash: this.flash,
      pointerLocked: document.pointerLockElement === this.canvas,
      disguiseOpen: this.disguiseOpen,
    });
    void now;
  }

  selectProp(propId: string): void {
    const role = this.currentRole();
    if (role === "prop" && this.lastSnapshot?.phase === "PROP_HIDE") this.net.selectProp(propId);
    else this.net.changeDisguise(propId);
    this.disguiseOpen = false;
    this.playMorphEffect();
  }

  /** Open the picker: freeze movement and release the cursor for clicking. */
  openDisguisePicker(): void {
    if (this.disguiseOpen) return;
    this.disguiseOpen = true;
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
    this.onOpenPropPicker();
  }

  closeDisguisePicker(): void {
    this.disguiseOpen = false;
  }

  private onCanvasClick = (): void => {
    this.requestPointerLock();
  };

  requestPointerLock(): void {
    if (this.disguiseOpen || document.pointerLockElement === this.canvas) return;
    const phase = this.lastSnapshot?.phase;
    if (phase !== "PROP_HIDE" && phase !== "HUNT_ACTIVE" && phase !== "OVERTIME") return;
    try {
      const result = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      // Chrome rejects re-lock attempts made shortly after an exit (ESC
      // cooldown); swallow it — the lock hint stays visible for a retry.
      if (result && typeof result.catch === "function") result.catch(() => undefined);
    } catch {
      // Pointer lock unavailable (e.g. iframe permissions); hint stays up.
    }
  }

  get audioEngine(): AudioEngine {
    return this.audio;
  }

  /**
   * Read-only E2E/debug surface for tests/e2e/wallclip.spec.ts (Phase 2
   * Step 4b): local prediction position plus role/phase/disguise identity
   * and live scene/layout handles, so Playwright can assert collider
   * behaviour and authored-visual-vs-AABB divergence without test-only
   * code inside the render loop. Live references — read-only by convention;
   * the wall-clip spec traverses them inside page.evaluate.
   */
  get e2e() {
    const self = this.lastSnapshot?.self ?? null;
    const def = self && self.role === "prop" && self.propId ? getProp(self.propId) : undefined;
    const radius = self
      ? self.role === "prop"
        ? (def ? propRadius(def) : 0.5)
        : DEFAULT_RULES.hunterRadius
      : null;
    return {
      role: this.currentRole(),
      phase: this.lastSnapshot?.phase ?? null,
      alive: self?.alive ?? false,
      propId: self?.propId ?? null,
      propHeight: def?.height ?? null,
      radius,
      stunnedRemainingSeconds: self?.stunnedRemainingSeconds ?? 0,
      usingRapier: this.predictor?.state.usingRapier ?? false,
      position: this.predictor
        ? { x: this.predictor.state.x, y: this.predictor.state.y, z: this.predictor.state.z }
        : null,
      scene: this.scene,
      mapGroup: this.mapScene?.group ?? null,
      layout: this.layout,
      // Step 6: frustum-culling measurement needs the live camera matrices.
      camera: this.camera,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.canvas.removeEventListener("click", this.onCanvasClick);
    window.removeEventListener("resize", this.resize);
    this.rendererHandle?.renderer.setAnimationLoop(null);
    this.input.detach();
    if (this.viewmodel) {
      this.scene.remove(this.viewmodel);
      // Geometries are per-viewmodel; materials come from the shared cache
      // and are intentionally retained.
      this.viewmodel.traverse((obj) => {
        if (obj instanceof Mesh) obj.geometry.dispose();
      });
      this.viewmodel = null;
    }
    this.entityRenderer?.dispose();
    this.predictor?.dispose();
    this.audio.dispose();
    this.mapScene?.dispose();
    this.lighting?.dispose();
    // Pipeline first: it owns the QuadMesh material feeding the renderer.
    this.postPipeline?.dispose();
    this.postPipeline = null;
    if (this.burstPoints) {
      this.scene.remove(this.burstPoints);
      const mat = this.burstPoints.material as PointsMaterial;
      if (mat.map) mat.map.dispose();
      mat.dispose();
      this.burstPoints.geometry.dispose();
      this.burstPoints = null;
    }
    for (const ring of this.pulseRings) {
      this.scene.remove(ring.mesh);
      (ring.mesh.material as MeshBasicMaterial).dispose();
      ring.mesh.geometry.dispose();
    }
    this.pulseRings = [];
    for (const tracer of this.tracers) {
      this.scene.remove(tracer.mesh);
      tracer.mesh.geometry.dispose();
    }
    this.tracers = [];
    for (const decal of this.decals) {
      this.scene.remove(decal);
      decal.geometry.dispose();
    }
    this.decals = [];
    if (this.muzzleSprite) {
      this.camera.remove(this.muzzleSprite);
      this.muzzleSprite.material.map?.dispose();
      this.muzzleSprite.material.dispose();
      this.muzzleSprite = null;
    }
    this.muzzleLight = null;
    this.rendererHandle?.dispose();
  }
}

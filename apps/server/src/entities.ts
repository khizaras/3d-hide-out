import { getProp, propRadius, type GameRules } from "@hideout/shared";

/** Authoritative, server-only simulation entity. Never serialised wholesale. */
export interface SimEntity {
  id: string;
  kind: "hunter" | "prop" | "decoy";
  role: "hunter" | "prop" | "decoy";
  name: string;
  isBot: boolean;
  sessionId: string | null;
  x: number;
  y: number;
  z: number;
  yaw: number;
  vy: number;
  /** Horizontal velocity (m/s), mirroring the client predictor. */
  vx: number;
  vz: number;
  /** Buffered jump expiry (server ms) and coyote expiry (server ms). */
  jumpBufferUntil: number;
  coyoteUntil: number;
  lastGroundedAt: number;
  alive: boolean;
  connected: boolean;
  propId: string | null;
  crouch: boolean;
  stunnedUntil: number;
  speedBoostUntil: number;
  exposedUntil: number;
  // Ability state (private — sent only to the owner via snapshot.self)
  decoyCharges: number;
  disguiseCharges: number;
  stunCharges: number;
  stunReadyAt: number;
  detectorCharges: number;
  detectReadyAt: number;
  nextWhistleAt: number;
  /** Prop health; destroyed at zero. Hunters always have `propMaxHealth` here. */
  hp: number;
  /** Hunter sidearm: rounds left, reload expiry, last shot time and seq. */
  ammo: number;
  reloadUntil: number;
  lastShotAt: number;
  lastShotSeq: number;
  score: number;
  // Input (latest accepted)
  input: { mx: number; mz: number; yaw: number; jump: boolean; sprint: boolean; crouch: boolean; rotate: number; jumpPressedAt: number };
  lastSeq: number;
  lastInputAt: number;
  // Bot state
  botTarget: { x: number; z: number } | null;
  botWanderAt: number;
  botFireAt: number;
  // Decoy state
  decoyExpiresAt: number;
  decoyHome: { x: number; z: number } | null;
  decoyDir: number;
}

export function makeEntity(
  id: string,
  kind: SimEntity["kind"],
  name: string,
  isBot: boolean,
  sessionId: string | null,
  spawn: { x: number; z: number; yaw: number },
  rules: GameRules,
): SimEntity {
  return {
    id, kind, role: kind, name, isBot, sessionId,
    x: spawn.x, y: 0, z: spawn.z, yaw: spawn.yaw, vy: 0, vx: 0, vz: 0,
    jumpBufferUntil: -Infinity, coyoteUntil: -Infinity, lastGroundedAt: 0,
    alive: true, connected: !isBot, propId: null, crouch: false,
    stunnedUntil: 0, speedBoostUntil: 0, exposedUntil: 0,
    decoyCharges: kind === "prop" ? rules.propDecoyCharges : 0,
    disguiseCharges: kind === "prop" ? rules.propDisguiseCharges : 0,
    stunCharges: kind === "prop" ? rules.propStunCharges : 0,
    stunReadyAt: 0,
    detectorCharges: kind === "hunter" ? rules.hunterDetectorCharges : 0,
    detectReadyAt: 0,
    nextWhistleAt: 0,
    hp: rules.propMaxHealth,
    ammo: kind === "hunter" ? rules.hunterWeapon.magazineSize : 0,
    reloadUntil: 0,
    lastShotAt: 0,
    lastShotSeq: -1,
    score: 0,
    input: { mx: 0, mz: 0, yaw: spawn.yaw, jump: false, sprint: false, crouch: false, rotate: 0, jumpPressedAt: -Infinity },
    lastSeq: -1, lastInputAt: 0,
    botTarget: null, botWanderAt: 0, botFireAt: 0,
    decoyExpiresAt: 0, decoyHome: null, decoyDir: Math.random() * Math.PI * 2,
  };
}

export function entityRadius(e: SimEntity): number {
  if (e.kind === "hunter") return 0.45;
  if (e.propId) {
    const def = getProp(e.propId);
    if (def) return propRadius(def);
  }
  return 0.5;
}

export function isStunned(e: SimEntity, now: number): boolean {
  return e.stunnedUntil > now;
}

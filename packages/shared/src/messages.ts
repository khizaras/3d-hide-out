import { z } from "zod";
import { isValidPropId } from "./props.js";

/**
 * Wire protocol. Every client->server message is validated with Zod at the
 * server boundary (strict: unknown fields rejected). Server->client events
 * are plain typed interfaces; positions travel only in per-client filtered
 * `snapshot` messages, never in the shared Colyseus schema.
 */
export const ClientMessages = {
  Input: "input",
  SelectProp: "selectProp",
  ChangeDisguise: "changeDisguise",
  PlaceDecoy: "placeDecoy",
  Stun: "stun",
  Detect: "detect",
  Shoot: "shoot",
  Reload: "reload",
  DetectorPulse: "detectorPulse",
  StartRound: "startRound",
  SetReady: "setReady",
  SetBotFill: "setBotFill",
  Rematch: "rematch",
  Chat: "chat",
} as const;

export const ServerMessages = {
  Snapshot: "snapshot",
  Event: "event",
  Error: "error",
} as const;

export type ServerEventKind =
  | "phase"
  | "propFound"
  | "propDamaged"
  | "shotFired"
  | "decoyDestroyed"
  | "whistle"
  | "stunned"
  | "detectorPulse"
  | "roundResult"
  | "playerJoined"
  | "playerLeft"
  | "chat"
  | "abilityUsed"
  | "roundStarting";

export interface ServerEvent {
  kind: ServerEventKind;
  [key: string]: unknown;
}

const vec = z.number().finite();

export const InputSchema = z
  .strictObject({
    seq: z.number().int().min(0).max(10_000_000),
    mx: vec.min(-1).max(1),
    mz: vec.min(-1).max(1),
    yaw: vec.min(-Math.PI * 4).max(Math.PI * 4),
    pitch: vec.min(-1.6).max(1.6).optional(),
    jump: z.boolean(),
    /** Edge-triggered jump: true only on the upload after a fresh Space press. */
    jumpPressed: z.boolean().optional(),
    sprint: z.boolean(),
    crouch: z.boolean(),
    /** Prop-only: requested facing rotation rate, radians per second. */
    rotate: vec.min(-1.6).max(1.6).optional(),
  });

export const SelectPropSchema = z.strictObject({
  propId: z.string().refine(isValidPropId, "unknown propId"),
});

export const ChangeDisguiseSchema = z.strictObject({
  propId: z.string().refine(isValidPropId, "unknown propId"),
});

export const EmptySchema = z.strictObject({});

export const DetectSchema = z.strictObject({
  seq: z.number().int().min(0).max(10_000_000),
  /** Client claim only — server raycasts from authoritative state. */
  yaw: vec.min(-Math.PI * 4).max(Math.PI * 4),
  pitch: vec.min(-1.6).max(1.6).optional(),
});

/**
 * A trigger pull. Direction is a client *claim* only: the server raycasts
 * from authoritative hunter state along this vector, and rate/ammo limits are
 * enforced server-side, so a fast client cannot increase its fire rate.
 */
export const ShootSchema = z.strictObject({
  seq: z.number().int().min(0).max(10_000_000),
  yaw: vec.min(-Math.PI * 4).max(Math.PI * 4),
  pitch: vec.min(-1.6).max(1.6).optional(),
});

export const ReloadSchema = z.strictObject({
  seq: z.number().int().min(0).max(10_000_000),
});

export const StartRoundSchema = z.strictObject({
  botFill: z.number().int().min(0).max(6).default(0),
  hunterCount: z.number().int().min(1).max(4).optional(),
});

export const SetReadySchema = z.strictObject({ ready: z.boolean() });

export const SetBotFillSchema = z.strictObject({
  botFill: z.number().int().min(0).max(6),
});

export const ChatSchema = z.strictObject({
  text: z.string().trim().min(1).max(200),
});

export type InputMessage = z.infer<typeof InputSchema>;
export type DetectMessage = z.infer<typeof DetectSchema>;
export type ShootMessage = z.infer<typeof ShootSchema>;
export type ReloadMessage = z.infer<typeof ReloadSchema>;
export type StartRoundMessage = z.infer<typeof StartRoundSchema>;

export function parseMessage<T>(
  schema: z.ZodType<T>,
  raw: unknown,
): { ok: true; value: T } | { ok: false; error: string } {
  const result = schema.safeParse(raw);
  if (result.success) return { ok: true, value: result.data };
  return { ok: false, error: result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
}

/** Per-client snapshot entity (public, observable disguise only). */
export interface SnapshotEntity {
  id: string;
  kind: "hunter" | "prop" | "decoy";
  /** For props/decoys: the disguise propId. Never the owner's identity. */
  propId?: string;
  name: string;
  isBot: boolean;
  x: number;
  y: number;
  z: number;
  yaw: number;
  alive: boolean;
  /**
   * Props and decoys only: current health. Public because it only becomes
   * observable once something is shot — a damaged prop shows a health bar to
   * everyone, which is the combat feedback loop.
   */
  hp?: number;
  /** Hunters only: currently stunned (visual feedback, public). */
  stunned?: boolean;
  /** Hunters only: crouched pose. */
  crouch?: boolean;
}

export interface SelfState {
  sessionId: string;
  role: "hunter" | "prop";
  alive: boolean;
  score: number;
  propId?: string;
  decoyCharges: number;
  disguiseCharges: number;
  stunCharges: number;
  stunReadyInSeconds: number;
  detectReadyInSeconds: number;
  detectorCharges: number;
  isBot: boolean;
  isHost: boolean;
  /** Seconds remaining in the current phase (for HUD). */
  phaseEndsInSeconds: number;
  /** Owner-only: post-stun speed boost remaining (seconds). Undefined = no boost. */
  speedBoostRemainingSeconds?: number;
  /** Owner-only: stun remaining (seconds). > 0 means the local player is stunned. */
  stunnedRemainingSeconds?: number;
  /**
   * Hunter only. Ammo is owner state (like the cooldowns above) rather than
   * shared schema: it changes on every trigger pull and only the shooter's HUD
   * needs it. `reloadRemainingSeconds` > 0 means the weapon is reloading.
   */
  ammo?: number;
  ammoMax?: number;
  reloadRemainingSeconds?: number;
}

export interface Snapshot {
  tick: number;
  serverTime: number;
  phase: string;
  entities: SnapshotEntity[];
  self: SelfState | null;
  /** Public match summary for HUD. */
  public: {
    propsRemaining: number;
    huntersRemaining: number;
    winner: "hunters" | "props" | null;
    mapId: string;
  };
}

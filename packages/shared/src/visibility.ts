import { dist2d } from "./math.js";
import type { GameRules } from "./rules.js";
import type { SnapshotEntity } from "./messages.js";

/**
 * Role-specific snapshot filtering — the hidden-state privacy boundary.
 * The server keeps true entity state privately; hunters only receive prop
 * entities they could plausibly observe (within reveal radius, or exposed
 * by a stun / detector pulse / whistle). Prop clients see every prop as a
 * disguise (team-shared view) plus all hunters. Decoys are treated exactly
 * like props so they cannot leak the owner's transform.
 */
export interface FilterableEntity {
  id: string;
  kind: "hunter" | "prop" | "decoy";
  propId?: string | null;
  name: string;
  isBot: boolean;
  x: number;
  y: number;
  z: number;
  yaw: number;
  alive: boolean;
  /** Props and decoys only: current health (public once observable). */
  hp?: number;
  stunned?: boolean;
  crouch?: boolean;
  /** Server-side only: timestamp until which this entity is revealed to hunters. */
  exposedUntil: number;
}

export function buildHunterView(
  observer: { x: number; z: number },
  entities: readonly FilterableEntity[],
  now: number,
  rules: GameRules,
): SnapshotEntity[] {
  const out: SnapshotEntity[] = [];
  for (const e of entities) {
    if (!e.alive) continue;
    if (e.kind === "hunter") {
      out.push(toPublic(e));
    } else if (dist2d(observer.x, observer.z, e.x, e.z) <= rules.revealRadius || e.exposedUntil > now) {
      out.push(toPublic(e));
    }
  }
  return out;
}

export function buildPropView(entities: readonly FilterableEntity[]): SnapshotEntity[] {
  const out: SnapshotEntity[] = [];
  for (const e of entities) {
    if (!e.alive) continue;
    out.push(toPublic(e));
  }
  return out;
}

function toPublic(e: FilterableEntity): SnapshotEntity {
  // Deliberately strips server-only fields (exposedUntil) and any identity
  // beyond the public session id + disguise.
  const entity: SnapshotEntity = {
    id: e.id,
    kind: e.kind,
    name: e.name,
    isBot: e.isBot,
    x: e.x,
    y: e.y,
    z: e.z,
    yaw: e.yaw,
    alive: e.alive,
  };
  if (e.propId) entity.propId = e.propId;
  // Health is public for props/decoys: it only becomes meaningful after a hit,
  // and both sides need it to render the damage feedback. Hunters carry none.
  if (e.hp !== undefined && e.kind !== "hunter") entity.hp = e.hp;
  if (e.stunned !== undefined) entity.stunned = e.stunned;
  if (e.crouch !== undefined) entity.crouch = e.crouch;
  return entity;
}

/** Whistle cue quantisation: coarse 8-sector direction + distance band. */
export function whistleCue(
  hunter: { x: number; z: number; yaw: number },
  prop: { x: number; z: number },
): { sector: number; band: "near" | "mid" | "far" } {
  const dx = prop.x - hunter.x;
  const dz = prop.z - hunter.z;
  const distance = Math.hypot(dx, dz);
  const band: "near" | "mid" | "far" = distance < 10 ? "near" : distance < 25 ? "mid" : "far";
  const bearing = Math.atan2(-dx, -dz);
  let rel = bearing - hunter.yaw;
  while (rel > Math.PI) rel -= Math.PI * 2;
  while (rel < -Math.PI) rel += Math.PI * 2;
  const sector = Math.round(((rel + Math.PI * 2) / (Math.PI / 4)) % 8) % 8;
  return { sector, band };
}

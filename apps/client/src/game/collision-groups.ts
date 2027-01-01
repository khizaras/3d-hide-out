/**
 * Rapier interaction groups for the local prediction world.
 *
 * Rapier encodes an `InteractionGroups` value as 32 bits: the LEFT 16 are the
 * membership ("what am I"), the RIGHT 16 are the filter mask ("who do I
 * interact with"). Two colliders interact iff both directions match:
 *
 *   ((a >> 16) & b) !== 0 && ((b >> 16) & a) !== 0
 *
 * (verified against @dimforge/rapier3d-compat 0.21.0, geometry/interaction_groups.d.ts).
 *
 * The taxonomy follows the player-physics skill: world, players, props,
 * triggers, projectiles/queries and effects. Only WORLD and PLAYER colliders
 * exist in the prediction world today — remote props, decoys and hitscan
 * projectiles are resolved server-side against the shared AABB model and
 * never become Rapier bodies — but the full taxonomy is defined here so new
 * collider classes drop into one encoding instead of inventing ad-hoc masks.
 */
export const CollisionGroup = {
  World: 0,
  Player: 1,
  Prop: 2,
  Trigger: 3,
  Projectile: 4,
  Effect: 5,
} as const;

export type CollisionGroupName = keyof typeof CollisionGroup;

const bit = (name: CollisionGroupName): number => 1 << CollisionGroup[name];

/** Encode a membership + filter list into a Rapier `InteractionGroups` value. */
export function interactionGroups(
  membership: CollisionGroupName,
  filters: readonly CollisionGroupName[],
): number {
  let mask = 0;
  for (const f of filters) mask |= bit(f);
  return ((bit(membership) << 16) | mask) >>> 0;
}

/**
 * Static geometry: ground slab and obstacle boxes (including overhang slabs,
 * which span base..height). Collides with players and props, and is visible
 * to hitscan queries.
 *
 * Rapier's rule is symmetric (`((a >> 16) & b) !== 0 && ((b >> 16) & a) !== 0`),
 * so every party that must SEE another group has to list it in its own mask:
 * the world lists Projectile because queries filter against world colliders,
 * and the player lists Trigger because sensors must reach the capsule.
 */
export const WORLD_GROUPS = interactionGroups("World", ["Player", "Prop", "Projectile"]);

/**
 * The local player capsule. Collides with world geometry and senses trigger
 * volumes; sensors never block movement because trigger colliders are
 * Rapier sensors (no contact solving), not because of the group mask.
 */
export const PLAYER_GROUPS = interactionGroups("Player", ["World", "Trigger"]);

/** Prop bodies — defined for when props become physical; world, sensors, queries. */
export const PROP_GROUPS = interactionGroups("Prop", ["World", "Prop", "Projectile", "Trigger"]);

/** Sensor volumes (interaction/trigger zones). Sense players and props. */
export const TRIGGER_GROUPS = interactionGroups("Trigger", ["Player", "Prop"]);

/** Hitscan/query rays: a projectile-owned filter for world + props. */
export const QUERY_GROUPS = interactionGroups("Projectile", ["World", "Prop"]);

/** Cosmetic bodies (decals, debris). World only, never gameplay. */
export const EFFECT_GROUPS = interactionGroups("Effect", ["World"]);

/**
 * Vertical span of an obstacle's Rapier collider. A floor-resting obstacle
 * spans 0..height; an overhang (`base > 0`) spans base..height so a bridge
 * deck is a ceiling you walk under, not a full-height wall.
 */
export function obstacleColliderSpan(ob: { height: number; base?: number }): {
  halfY: number;
  centerY: number;
} {
  const base = ob.base ?? 0;
  return { halfY: (ob.height - base) / 2, centerY: (base + ob.height) / 2 };
}
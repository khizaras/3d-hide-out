import { describe, expect, it } from "vitest";
import {
  EFFECT_GROUPS, PLAYER_GROUPS, PROP_GROUPS, QUERY_GROUPS, TRIGGER_GROUPS,
  WORLD_GROUPS, obstacleColliderSpan,
} from "./collision-groups.js";

/**
 * Rapier's pairwise rule, verbatim from interaction_groups.d.ts (0.21.0):
 * two interaction groups are compatible iff both directions share a bit.
 */
function interacts(a: number, b: number): boolean {
  return ((a >>> 16) & b) !== 0 && ((b >>> 16) & a) !== 0;
}

describe("collision groups (player-physics skill)", () => {
  it("world geometry interacts with players and props, and nothing else", () => {
    expect(interacts(WORLD_GROUPS, PLAYER_GROUPS)).toBe(true);
    expect(interacts(WORLD_GROUPS, PROP_GROUPS)).toBe(true);
    expect(interacts(WORLD_GROUPS, WORLD_GROUPS)).toBe(false);
    expect(interacts(WORLD_GROUPS, EFFECT_GROUPS)).toBe(false);
  });

  it("the player capsule collides with the world and senses triggers, not other actors", () => {
    expect(interacts(PLAYER_GROUPS, WORLD_GROUPS)).toBe(true);
    expect(interacts(PLAYER_GROUPS, PLAYER_GROUPS)).toBe(false);
    // Prop masks list Trigger (so sensors reach props) but not Player.
    expect(interacts(PLAYER_GROUPS, PROP_GROUPS)).toBe(false);
    // The player lists Trigger in its mask (symmetric rule), so sensors can
    // reach the capsule. They still never block movement because trigger
    // colliders are Rapier sensors — excluded from contact solving.
    expect(interacts(PLAYER_GROUPS, TRIGGER_GROUPS)).toBe(true);
  });

  it("triggers sense players and props without touching world geometry", () => {
    expect(interacts(TRIGGER_GROUPS, PLAYER_GROUPS)).toBe(true);
    expect(interacts(TRIGGER_GROUPS, PROP_GROUPS)).toBe(true);
    expect(interacts(TRIGGER_GROUPS, WORLD_GROUPS)).toBe(false);
  });

  it("query (hitscan) rays see world and props", () => {
    expect(interacts(QUERY_GROUPS, WORLD_GROUPS)).toBe(true);
    expect(interacts(QUERY_GROUPS, PROP_GROUPS)).toBe(true);
    expect(interacts(QUERY_GROUPS, PLAYER_GROUPS)).toBe(false);
  });

  it("membership and filter bits are encoded in the documented 16+16 layout", () => {
    // World membership = bit 0, filter = Player (bit 1) | Prop (bit 2) | Projectile (bit 4).
    expect(WORLD_GROUPS).toBe(((1 << 0) << 16) | ((1 << 1) | (1 << 2) | (1 << 4)));
    expect(PLAYER_GROUPS).toBe(((1 << 1) << 16) | ((1 << 0) | (1 << 3)));
    expect(EFFECT_GROUPS).toBe(((1 << 5) << 16) | (1 << 0));
  });
});

describe("obstacleColliderSpan", () => {
  it("a floor-resting obstacle spans the floor to its top", () => {
    expect(obstacleColliderSpan({ height: 1.2 })).toEqual({ halfY: 0.6, centerY: 0.6 });
  });

  it("an overhang spans base..height, not the floor", () => {
    // The warehouse corridor bridge: underside 2.0, deck top 2.4.
    const span = obstacleColliderSpan({ height: 2.4, base: 2.0 });
    expect(span.halfY).toBeCloseTo(0.2, 10);
    expect(span.centerY).toBeCloseTo(2.2, 10);
  });
});
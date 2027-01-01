/**
 * Original maps, shared by server (movement/LOS) and client (visuals +
 * Rapier colliders). Flat floor, axis-aligned obstacles so server-side
 * collision and line-of-sight stay cheap and deterministic.
 * Coordinates: metres, origin at map centre, +X east, +Z south, Y up.
 *
 * Every wall / shelf / crate that should stop an actor MUST exist here as an
 * AABB: the shared layout is the single source of truth for collision on both
 * the server and the client. Client-only decoration (pipes, trusses, floor
 * markings) is added in scene.ts and never affects movement.
 */
export type SurfaceKey = "concrete" | "corrugated" | "wood" | "painted-metal" | "fabric" | "glass";

export interface Aabb {
  /** centre x, z */
  x: number;
  z: number;
  /** half extents */
  hx: number;
  hz: number;
  height: number;
  /** Visual kind for the procedural builder. */
  kind:
    | "wall" | "container" | "crate" | "shelf" | "barrel" | "table" | "vehicle"
    | "fence" | "pillar" | "dock" | "plant"
    /** Low wooden pallet stack — deliberately under `climbStepHeight`. */
    | "pallet"
    /** Boxed machine / boiler / compressor. */
    | "machine"
    /** Steel cabinet or locker (painted metal, door seams). */
    | "cabinet"
    /** Horizontal pipe run (client-side greebling; usually non-solid). */
    | "pipe";
  color: number;
  accent?: number;
  /** Solid for movement + LOS (most obstacles). Decorative items are false. */
  solid: boolean;
  /**
   * Bottom edge height (metres above the floor) for overhangs and bridges.
   * Omitted/zero means the box sits on the floor. A raised `base` turns the
   * footprint into a ceiling for movement (the underside caps an actor's
   * head) and a walkable top only when landed on. Consumed by the shared
   * resolver; the client builds the deck mesh from it.
   */
  base?: number;
  /**
   * Walk this box as a ramp (wedge) instead of a flat-top step. Only
   * meaningful for floor-resting boxes (`base` omitted or 0).
   */
  ramp?: boolean;
  label?: string;
  /**
   * Client-only procedural surface for the texture generator. The server
   * ignores it and keeps reading only position/kind/solid. When omitted
   * the client picks a default from `kind`.
   */
  surface?: SurfaceKey;
  /** Client-only texture repeat multiplier (default 1). Server ignores it. */
  textureScale?: number;
  /**
   * Client-only window openings for "wall" visuals (built by scene.ts).
   * `u` is the centre along the wall's long axis in metres from the wall
   * centre, `width`/`height` in metres, `sill` = bottom edge height.
   * Physics AABBs and the wire protocol are unchanged; server ignores it.
   */
  windows?: { u: number; width: number; sill: number; height: number }[];
}

export interface SpawnPoint {
  x: number;
  z: number;
  yaw: number;
}

export interface MapZone {
  id: string;
  name: string;
  x: number;
  z: number;
}

export interface MapLayout {
  id: string;
  name: string;
  /** Short line shown under the map name in the menu / lobby. */
  blurb: string;
  bounds: { halfX: number; halfZ: number };
  hunterSpawns: SpawnPoint[];
  propSpawns: SpawnPoint[];
  obstacles: Aabb[];
  zones: MapZone[];
  /**
   * Client-only presentation hint. `true` for enclosed maps: the client dims
   * the sun/fog, skips the outdoor scatter (grass/puddles) and lights the
   * interior with emissive fixtures instead of lamp posts. The server ignores
   * it and keeps reading only obstacles/bounds/spawns.
   */
  interior?: boolean;
  /**
   * Client-only elevated decks (mezzanines, catwalks). Flat 2D collision
   * cannot represent a walkable platform without blocking everything under
   * it, so decks are pure decoration today: they must sit above head height
   * and their support legs are real AABBs. The server ignores this.
   */
  decks?: { x: number; z: number; hx: number; hz: number; y: number }[];
}

const o = (
  x: number, z: number, hx: number, hz: number, height: number,
  kind: Aabb["kind"], color: number, accent?: number, solid = true, label?: string,
  surface?: Aabb["surface"], textureScale?: number, windows?: Aabb["windows"],
): Aabb => ({ x, z, hx, hz, height, kind, color, accent, solid, label, surface, textureScale, windows });

export const COASTAL_DEPOT: MapLayout = {
  id: "coastal-depot",
  name: "Coastal Depot",
  blurb: "Open yard, container row and a long chase through the sun.",
  bounds: { halfX: 32, halfZ: 32 },
  hunterSpawns: [
    { x: -28, z: -28, yaw: Math.PI * 0.75 },
    { x: -27, z: -27, yaw: Math.PI * 0.75 },
    { x: -29, z: -27, yaw: Math.PI * 0.75 },
    { x: -28, z: -29, yaw: Math.PI * 0.75 },
  ],
  propSpawns: [
    { x: 10, z: -20, yaw: 0.4 }, { x: -14, z: 6, yaw: 2.1 }, { x: 20, z: 14, yaw: -1.2 },
    { x: -20, z: 20, yaw: 0.9 }, { x: 4, z: 22, yaw: 3.0 }, { x: -6, z: -12, yaw: 1.5 },
    { x: 24, z: -6, yaw: -0.5 }, { x: -24, z: -8, yaw: 2.8 }, { x: 14, z: 26, yaw: 0.2 },
    { x: -10, z: 28, yaw: -2.0 },
  ],
  zones: [
    { id: "yard", name: "Main Yard", x: 0, z: 0 },
    { id: "warehouse", name: "Warehouse", x: -14, z: 12 },
    { id: "containers", name: "Container Row", x: 18, z: -16 },
    { id: "dock", name: "Loading Dock", x: 18, z: 18 },
    { id: "garden", name: "Garden Corner", x: -20, z: -20 },
  ],
  obstacles: [
    // Perimeter walls (visual ring; movement clamped by bounds instead)
    o(0, -32.5, 32.5, 0.5, 4, "wall", 0x8b8f96, 0x5f646c, false, "north-wall", "concrete", 1.5),
    o(0, 32.5, 32.5, 0.5, 4, "wall", 0x8b8f96, 0x5f646c, false, "south-wall", "concrete", 1.5),
    o(-32.5, 0, 0.5, 32.5, 4, "wall", 0x8b8f96, 0x5f646c, false, "west-wall", "concrete", 1.5),
    o(32.5, 0, 0.5, 32.5, 4, "wall", 0x8b8f96, 0x5f646c, false, "east-wall", "concrete", 1.5),

    // Warehouse block (interior open on east side via two walls + pillars)
    o(-16, 6, 0.4, 7, 4.2, "wall", 0xb08d57, 0x8a6c40, true, "warehouse-north", "concrete", 1.25),
    o(-16, 18, 0.4, 7, 4.2, "wall", 0xb08d57, 0x8a6c40, true, "warehouse-south", "concrete", 1.25),
    o(-23, 12, 7, 0.4, 4.2, "wall", 0xb08d57, 0x8a6c40, true, "warehouse-west", "concrete", 1.25),
    o(-10.5, 8.5, 0.4, 1.2, 4.2, "pillar", 0x9a7a4c, undefined, true, "warehouse-pillar-a"),
    o(-10.5, 15.5, 0.4, 1.2, 4.2, "pillar", 0x9a7a4c, undefined, true, "warehouse-pillar-b"),
    o(-19, 10.5, 2.2, 0.5, 2.2, "shelf", 0x6b5a44, 0xa08c6a, true, "warehouse-shelf-a"),
    o(-19, 14, 2.2, 0.5, 2.2, "shelf", 0x6b5a44, 0xa08c6a, true, "warehouse-shelf-b"),
    o(-13, 12, 1.4, 1.4, 1.4, "crate", 0x9a6b3f, 0x6e4a27, true, "warehouse-crate"),
    o(-21, 17, 1.0, 1.0, 1.0, "barrel", 0x8a4a32, undefined, true, "warehouse-barrel"),

    // Container row (long corrugated boxes, offset)
    o(14, -18, 6, 1.4, 2.8, "container", 0x3f6d8e, 0x2e526b, true, "container-blue-a", "corrugated", 1),
    o(14, -13.5, 6, 1.4, 2.8, "container", 0xb0552e, 0x8a4022, true, "container-orange", "corrugated", 1),
    o(22, -20, 1.4, 5, 2.8, "container", 0x4e7d5a, 0x3a5f44, true, "container-green", "corrugated", 1),
    o(6, -20, 1.4, 4, 2.8, "container", 0x9a7a4c, 0x7a5f36, true, "container-tan", "corrugated", 1),

    // Main yard clutter
    o(-4, -4, 1.2, 1.2, 1.2, "crate", 0x9a6b3f, 0x6e4a27, true, "yard-crate-1"),
    o(-2.5, -4, 1.0, 1.0, 1.0, "crate", 0xa87e4c, 0x7d5c33, true, "yard-crate-2"),
    o(6, 2, 1.5, 0.8, 1.1, "table", 0x7d5a36, 0x9a7748, true, "yard-table"),
    o(10, -4, 0.7, 0.7, 1.0, "barrel", 0x8a4a32, undefined, true, "yard-barrel-1"),
    o(11.2, -4, 0.7, 0.7, 1.0, "barrel", 0x6b7a8a, undefined, true, "yard-barrel-2"),
    o(-8, 8, 2.5, 0.5, 2.2, "shelf", 0x6b5a44, 0xa08c6a, true, "yard-shelf"),
    o(16, 8, 3.2, 1.6, 1.8, "vehicle", 0x4a6a8a, 0xc0c4c8, true, "yard-van", "painted-metal", 1.2),
    o(-14, -14, 0.6, 0.6, 1.3, "pillar", 0x8b8f96, 0x6b7076, true, "garden-pillar"),
    o(26, 10, 2.0, 2.0, 1.2, "crate", 0x9a6b3f, 0x6e4a27, true, "dock-crate-big"),
    o(24, 24, 3.0, 0.6, 1.2, "dock", 0x7a828c, 0x5a626c, true, "dock-platform-edge"),
    o(-26, 24, 2.2, 2.2, 1.1, "crate", 0xa87e4c, 0x7d5c33, true, "southwest-crate"),
    o(2, 16, 1.8, 1.0, 1.2, "crate", 0x9a6b3f, 0x6e4a27, true, "south-crate"),
    o(-4, 26, 0.8, 0.8, 1.0, "plant", 0x4e7d43, 0xa35f3a, false, "garden-plant-a"),
    o(30, -10, 0.8, 0.8, 1.0, "plant", 0x4e7d43, 0xa35f3a, false, "garden-plant-b"),
    o(-28, 12, 4, 0.3, 1.1, "fence", 0x8b8f96, 0x6b7076, true, "west-fence"),
    o(12, -26, 4, 0.3, 1.1, "fence", 0x8b8f96, 0x6b7076, true, "north-fence"),
  ],
};

/* ------------------------------------------------------------------ */
/* Ironside Warehouse — enclosed indoor map with several rooms         */
/* ------------------------------------------------------------------ */

/**
 * Shell half-extent. The building occupies ±30 m on both axes inside ±32 m
 * bounds, so the bounds clamp is a safety net rather than the primary wall.
 * Interior clear space is therefore x,z ∈ [-29.7, 29.7].
 */
const WH_SHELL = 30;
const WH_INNER = 29.7;
/** Interior partition height (below the 7 m shell so nothing pokes the roof). */
const WH_PART_H = 3.6;

// Shell colours (corrugated steel cladding + dark steel trim).
const WH_SHELL_COLOR = 0x8a9099;
const WH_TRIM = 0x4c5259;
// Interior partition colours (painted blockwork / plaster).
const WH_PART_COLOR = 0xb4b9bf;
const WH_PART_TRIM = 0x767c83;
const WH_GLASS = 0x9fb6c2;

/** Clerestory glazing band high on the shell walls (daylight into the hall). */
const whClerestory = (span: number): NonNullable<Aabb["windows"]> => {
  const out: NonNullable<Aabb["windows"]> = [];
  const count = 6;
  for (let i = 0; i < count; i++) {
    out.push({ u: -span / 2 + (span * (i + 0.5)) / count, width: span / 9, sill: 4.6, height: 1.9 });
  }
  return out;
};

export const WAREHOUSE: MapLayout = {
  id: "warehouse",
  name: "Ironside Warehouse",
  blurb: "Indoor depot: offices, cold storage, a rack maze and a mezzanine.",
  bounds: { halfX: 32, halfZ: 32 },
  interior: true,
  // The global `hunterSpawnLock` rect is x,z ∈ [-31,-24], so the hunter start
  // must sit inside that square AND inside the shell. The receiving bay keeps
  // its NW corner free of obstacles for exactly this reason.
  hunterSpawns: [
    { x: -27.5, z: -27.5, yaw: -2.4 },
    { x: -26, z: -26.4, yaw: -2.4 },
    { x: -28.2, z: -26, yaw: -2.4 },
    { x: -26.4, z: -28.4, yaw: -2.4 },
  ],
  propSpawns: [
    { x: -18, z: -16, yaw: 0.6 }, { x: -12, z: -25, yaw: -0.4 }, { x: -24, z: -13, yaw: 1.9 },
    { x: -4, z: -24, yaw: 0.2 }, { x: 5, z: -12, yaw: -1.1 }, { x: -1, z: -16.5, yaw: 2.4 },
    { x: 17, z: -23, yaw: 0.9 }, { x: 26.5, z: -16, yaw: -2.2 }, { x: 15, z: -10, yaw: 1.4 },
    { x: -20, z: 12, yaw: 0.3 }, { x: -14, z: 25, yaw: -0.8 }, { x: 0, z: 12, yaw: 2.0 },
    { x: 8, z: 20.5, yaw: -1.6 }, { x: -5, z: 27, yaw: 0.5 }, { x: 20, z: 17, yaw: -0.3 },
    { x: 26, z: 26, yaw: 1.2 }, { x: 0, z: 0, yaw: 0 }, { x: -19, z: 2, yaw: 3.0 },
  ],
  zones: [
    { id: "corridor", name: "Main Corridor", x: 0, z: 0 },
    { id: "receiving", name: "Receiving Bay", x: -19, z: -17 },
    { id: "coldstore", name: "Cold Storage", x: 1, z: -17 },
    { id: "offices", name: "Offices", x: 20, z: -17 },
    { id: "plant", name: "Plant Room", x: -20, z: 17 },
    { id: "racks", name: "Rack Maze", x: 1, z: 17 },
    { id: "mezz", name: "Mezzanine Store", x: 21, z: 17 },
  ],
  obstacles: [
    /* ---- Outer shell: corrugated steel, clerestory glazing, solid ---- */
    o(0, -WH_SHELL, WH_SHELL, 0.3, 7, "wall", WH_SHELL_COLOR, WH_TRIM, true, "wh-shell-north", "corrugated", 6, whClerestory(WH_SHELL * 2)),
    o(0, WH_SHELL, WH_SHELL, 0.3, 7, "wall", WH_SHELL_COLOR, WH_TRIM, true, "wh-shell-south", "corrugated", 6, whClerestory(WH_SHELL * 2)),
    o(-WH_SHELL, 0, 0.3, WH_SHELL, 7, "wall", WH_SHELL_COLOR, WH_TRIM, true, "wh-shell-west", "corrugated", 6, whClerestory(WH_SHELL * 2)),
    o(WH_SHELL, 0, 0.3, WH_SHELL, 7, "wall", WH_SHELL_COLOR, WH_TRIM, true, "wh-shell-east", "corrugated", 6, whClerestory(WH_SHELL * 2)),

    /* ---- Structural steel columns (full height, solid) ---- */
    o(-19, -12, 0.35, 0.35, 7, "pillar", 0x6d747c, WH_TRIM, true, "wh-column-a"),
    o(19, -12, 0.35, 0.35, 7, "pillar", 0x6d747c, WH_TRIM, true, "wh-column-b"),
    o(-19, 12, 0.35, 0.35, 7, "pillar", 0x6d747c, WH_TRIM, true, "wh-column-c"),
    o(19, 12, 0.35, 0.35, 7, "pillar", 0x6d747c, WH_TRIM, true, "wh-column-d"),

    /* ---- Corridor: north wall at z=-4, doorways at x∈[-24,-20],[-2,2],[20,24] ---- */
    o(-26.85, -4, 2.85, 0.25, WH_PART_H, "wall", WH_PART_COLOR, WH_PART_TRIM, true, "wh-corridor-n-a", "concrete", 2),
    o(-11, -4, 9, 0.25, WH_PART_H, "wall", WH_PART_COLOR, WH_PART_TRIM, true, "wh-corridor-n-b", "concrete", 3),
    o(11, -4, 9, 0.25, WH_PART_H, "wall", WH_PART_COLOR, WH_PART_TRIM, true, "wh-corridor-n-c", "concrete", 3),
    o(26.85, -4, 2.85, 0.25, WH_PART_H, "wall", WH_PART_COLOR, WH_PART_TRIM, true, "wh-corridor-n-d", "concrete", 2),
    /* ---- Corridor: south wall at z=+4, doorways at x∈[-26,-22],[-2,2],[14,18] ---- */
    o(-27.85, 4, 1.85, 0.25, WH_PART_H, "wall", WH_PART_COLOR, WH_PART_TRIM, true, "wh-corridor-s-a", "concrete", 2),
    o(-12, 4, 10, 0.25, WH_PART_H, "wall", WH_PART_COLOR, WH_PART_TRIM, true, "wh-corridor-s-b", "concrete", 3),
    o(8, 4, 6, 0.25, WH_PART_H, "wall", WH_PART_COLOR, WH_PART_TRIM, true, "wh-corridor-s-c", "concrete", 2),
    o(23.85, 4, 5.85, 0.25, WH_PART_H, "wall", WH_PART_COLOR, WH_PART_TRIM, true, "wh-corridor-s-d", "concrete", 2),

    /* ---- North dividers: x=-8 (door z∈[-18,-15]) and x=10 (door z∈[-22,-19]) ---- */
    o(-8, -23.85, 0.25, 5.85, WH_PART_H, "wall", WH_PART_COLOR, WH_PART_TRIM, true, "wh-div-n-a", "concrete", 2),
    o(-8, -9.5, 0.25, 5.5, WH_PART_H, "wall", WH_PART_COLOR, WH_PART_TRIM, true, "wh-div-n-b", "concrete", 2),
    o(10, -25.85, 0.25, 3.85, WH_PART_H, "wall", WH_PART_COLOR, WH_PART_TRIM, true, "wh-div-n-c", "concrete", 2),
    o(10, -11.5, 0.25, 7.5, WH_PART_H, "wall", WH_PART_COLOR, WH_PART_TRIM, true, "wh-div-n-d", "concrete", 3),

    /* ---- South dividers: x=-10 (door z∈[16,19]) and x=12 (door z∈[10,13]) ---- */
    o(-10, 10, 0.25, 6, WH_PART_H, "wall", WH_PART_COLOR, WH_PART_TRIM, true, "wh-div-s-a", "concrete", 2),
    o(-10, 24.35, 0.25, 5.35, WH_PART_H, "wall", WH_PART_COLOR, WH_PART_TRIM, true, "wh-div-s-b", "concrete", 2),
    o(12, 7, 0.25, 3, WH_PART_H, "wall", WH_PART_COLOR, WH_PART_TRIM, true, "wh-div-s-c", "concrete", 1.5),
    o(12, 21.35, 0.25, 8.35, WH_PART_H, "wall", WH_PART_COLOR, WH_PART_TRIM, true, "wh-div-s-d", "concrete", 3),

    /* ---- Receiving Bay (x[-29.7,-8], z[-29.7,-4]) ---- */
    o(-28.4, -13, 1.3, 7, 1.15, "dock", 0x7a828c, 0x5a626c, true, "wh-dock-apron", "concrete", 2),
    o(-19, -28.6, 4.5, 0.55, 2.6, "shelf", 0x3f4a56, 0xd6dde3, true, "wh-rack-dock-a", "painted-metal", 3),
    o(-11.5, -28.6, 2.5, 0.55, 2.6, "shelf", 0x3f4a56, 0xd6dde3, true, "wh-rack-dock-b", "painted-metal", 2),
    o(-14, -12, 2.4, 1.4, 1.5, "container", 0x3f6d8e, 0x2e526b, true, "wh-freight-dock", "corrugated", 2),
    o(-20, -22, 1.1, 1.1, 1.2, "crate", 0x9a6b3f, 0x6e4a27, true, "wh-crate-dock-a"),
    o(-17.6, -22.2, 0.9, 0.9, 0.9, "crate", 0xa87e4c, 0x7d5c33, true, "wh-crate-dock-b"),
    o(-20.6, -19.4, 1.2, 0.9, 0.45, "pallet", 0xb08d57, 0x7d5c33, true, "wh-pallet-dock-a", "wood", 1),
    o(-18.2, -19.2, 1.2, 0.9, 0.45, "pallet", 0xa87e4c, 0x6e4a27, true, "wh-pallet-dock-b", "wood", 1),
    o(-25, -17.5, 1, 1, 1.1, "crate", 0x9a6b3f, 0x6e4a27, true, "wh-crate-dock-c"),
    o(-26, -10, 0.7, 0.7, 1, "barrel", 0x8a4a32, 0x3a3f45, true, "wh-drum-dock-a"),
    o(-24.4, -10.2, 0.7, 0.7, 1, "barrel", 0x4e7d5a, 0x3a3f45, true, "wh-drum-dock-b"),
    o(-11, -7, 1.6, 0.6, 0.9, "table", 0x7d5a36, 0x9a7748, true, "wh-bench-dock"),
    o(-22, -8, 1.1, 0.5, 1.9, "cabinet", 0x4a5560, 0x2f363d, true, "wh-locker-dock", "painted-metal", 1),

    /* ---- Cold Storage rack maze (x[-8,10], z[-29.7,-4]) ---- */
    o(-3, -26.5, 3, 0.55, 2.8, "shelf", 0x46525e, 0xd6dde3, true, "wh-rack-cold-1a", "painted-metal", 3),
    o(5, -26.5, 3, 0.55, 2.8, "shelf", 0x46525e, 0xd6dde3, true, "wh-rack-cold-1b", "painted-metal", 3),
    o(-3.5, -22.5, 2.5, 0.55, 2.8, "shelf", 0x46525e, 0xd6dde3, true, "wh-rack-cold-2a", "painted-metal", 3),
    o(4.5, -22.5, 3.5, 0.55, 2.8, "shelf", 0x46525e, 0xd6dde3, true, "wh-rack-cold-2b", "painted-metal", 3),
    o(-2.5, -18.5, 3.5, 0.55, 2.8, "shelf", 0x46525e, 0xd6dde3, true, "wh-rack-cold-3a", "painted-metal", 3),
    o(5.5, -18.5, 2.5, 0.55, 2.8, "shelf", 0x46525e, 0xd6dde3, true, "wh-rack-cold-3b", "painted-metal", 3),
    o(-3, -14.5, 3, 0.55, 2.8, "shelf", 0x46525e, 0xd6dde3, true, "wh-rack-cold-4a", "painted-metal", 3),
    o(5, -14.5, 3, 0.55, 2.8, "shelf", 0x46525e, 0xd6dde3, true, "wh-rack-cold-4b", "painted-metal", 3),
    o(-2.5, -10.5, 3.5, 0.55, 2.8, "shelf", 0x46525e, 0xd6dde3, true, "wh-rack-cold-5a", "painted-metal", 3),
    o(5.5, -10.5, 2.5, 0.55, 2.8, "shelf", 0x46525e, 0xd6dde3, true, "wh-rack-cold-5b", "painted-metal", 3),
    o(-3, -6.5, 3, 0.55, 2.8, "shelf", 0x46525e, 0xd6dde3, true, "wh-rack-cold-6a", "painted-metal", 3),
    o(5, -6.5, 3, 0.55, 2.8, "shelf", 0x46525e, 0xd6dde3, true, "wh-rack-cold-6b", "painted-metal", 3),
    // Aisle clutter: low enough to climb, high enough to break line of sight.
    o(-4.5, -20.5, 0.9, 0.7, 1.2, "crate", 0x9a6b3f, 0x6e4a27, true, "wh-crate-cold-a"),
    o(4, -16.5, 0.8, 0.7, 1, "crate", 0xa87e4c, 0x7d5c33, true, "wh-crate-cold-b"),
    o(0.5, -8.5, 1.2, 0.8, 0.5, "pallet", 0xb08d57, 0x7d5c33, true, "wh-pallet-cold-a", "wood", 1),
    o(0.5, -24.5, 1.2, 0.8, 0.5, "pallet", 0xb08d57, 0x7d5c33, true, "wh-pallet-cold-b", "wood", 1),
    o(-6.5, -12.5, 0.6, 0.6, 1, "barrel", 0x6b7a8a, 0x3a3f45, true, "wh-drum-cold"),
    o(-6.8, -24.5, 0.7, 0.5, 2, "cabinet", 0x4a5560, 0x2f363d, true, "wh-locker-cold", "painted-metal", 1),

    /* ---- Offices (x[10,29.7], z[-29.7,-4]) ---- */
    o(16, -20, 2, 0.12, 2.6, "wall", WH_GLASS, 0x5b6670, true, "wh-glass-part-a", "glass", 1.5),
    o(22.5, -20, 1.5, 0.12, 2.6, "wall", WH_GLASS, 0x5b6670, true, "wh-glass-part-b", "glass", 1.5),
    o(24, -29.1, 0.12, 0.6, 2.6, "wall", WH_GLASS, 0x5b6670, true, "wh-glass-part-c", "glass", 1.5),
    o(24, -25.25, 0.12, 1.25, 2.6, "wall", WH_GLASS, 0x5b6670, true, "wh-glass-part-d", "glass", 1.5),
    o(15, -26, 1.4, 0.7, 0.75, "table", 0x6b6257, 0x8a8175, true, "wh-desk-office-a"),
    o(20, -26, 1.4, 0.7, 0.75, "table", 0x6b6257, 0x8a8175, true, "wh-desk-office-b"),
    o(17, -14, 2, 0.8, 0.75, "table", 0x6b6257, 0x8a8175, true, "wh-desk-office-c"),
    o(27, -12, 0.9, 0.9, 1.4, "cabinet", 0x555b63, 0x3c4149, true, "wh-filing-office", "painted-metal", 1),
    o(27, -14, 0.9, 0.9, 1.4, "cabinet", 0x555b63, 0x3c4149, true, "wh-filing-office-2", "painted-metal", 1),
    o(13, -9, 0.7, 0.7, 1.2, "barrel", 0x9fb8c8, 0x3a3f45, true, "wh-cooler-office"),
    o(28, -22, 0.6, 0.6, 1.2, "plant", 0x4e7d43, 0xa35f3a, false, "wh-plant-office"),
    o(12, -17, 1.1, 0.45, 1.8, "cabinet", 0x4a5560, 0x2f363d, true, "wh-locker-office", "painted-metal", 1),

    /* ---- Plant Room (x[-29.7,-10], z[4,29.7]) ---- */
    o(-24, 10, 2.2, 1.6, 2.2, "machine", 0x6b7076, 0x3f454b, true, "wh-boiler-a", "painted-metal", 2),
    o(-24, 16, 1.6, 1.2, 1.6, "machine", 0x5a626c, 0x3f454b, true, "wh-boiler-b", "painted-metal", 2),
    o(-14, 9, 1.4, 1, 1.3, "machine", 0x7a828c, 0x3f454b, true, "wh-compressor", "painted-metal", 2),
    o(-27, 22, 0.7, 0.7, 1, "barrel", 0x8a4a32, 0x3a3f45, true, "wh-drum-plant-a"),
    o(-25.4, 22.4, 0.7, 0.7, 1, "barrel", 0x6b7a8a, 0x3a3f45, true, "wh-drum-plant-b"),
    o(-26.4, 24, 0.7, 0.7, 1, "barrel", 0x4e7d5a, 0x3a3f45, true, "wh-drum-plant-c"),
    o(-18, 22, 1.1, 1.1, 1.2, "crate", 0x9a6b3f, 0x6e4a27, true, "wh-crate-plant"),
    o(-16, 24.5, 1.2, 0.9, 0.45, "pallet", 0xb08d57, 0x7d5c33, true, "wh-pallet-plant-a", "wood", 1),
    o(-20, 26, 1.2, 0.9, 0.45, "pallet", 0xa87e4c, 0x6e4a27, true, "wh-pallet-plant-b", "wood", 1),
    o(-12, 26, 1.1, 0.5, 1.9, "cabinet", 0x4a5560, 0x2f363d, true, "wh-switchgear", "painted-metal", 1),
    // Overhead pipe runs (non-solid greebling above head height).
    o(-24, 13, 0.18, 5, 4.6, "pipe", 0x8a8f96, undefined, false, "wh-pipe-plant-a", "painted-metal", 2),
    o(-20, 20, 6, 0.18, 5.2, "pipe", 0x8a8f96, undefined, false, "wh-pipe-plant-b", "painted-metal", 2),

    /* ---- Rack Maze (x[-10,12], z[4,29.7]) ---- */
    o(-5, 8, 4, 0.55, 2.8, "shelf", 0x46525e, 0xd6dde3, true, "wh-rack-maze-1a", "painted-metal", 3),
    o(6, 8, 4, 0.55, 2.8, "shelf", 0x46525e, 0xd6dde3, true, "wh-rack-maze-1b", "painted-metal", 3),
    o(-6, 13, 3.5, 0.55, 2.8, "shelf", 0x46525e, 0xd6dde3, true, "wh-rack-maze-2a", "painted-metal", 3),
    o(5, 13, 4.5, 0.55, 2.8, "shelf", 0x46525e, 0xd6dde3, true, "wh-rack-maze-2b", "painted-metal", 3),
    o(-4, 18, 4.5, 0.55, 2.8, "shelf", 0x46525e, 0xd6dde3, true, "wh-rack-maze-3a", "painted-metal", 3),
    o(7, 18, 3.5, 0.55, 2.8, "shelf", 0x46525e, 0xd6dde3, true, "wh-rack-maze-3b", "painted-metal", 3),
    o(-6, 23, 3.5, 0.55, 2.8, "shelf", 0x46525e, 0xd6dde3, true, "wh-rack-maze-4a", "painted-metal", 3),
    o(4, 23, 5, 0.55, 2.8, "shelf", 0x46525e, 0xd6dde3, true, "wh-rack-maze-4b", "painted-metal", 3),
    o(-1, 27, 3, 0.55, 2.8, "shelf", 0x46525e, 0xd6dde3, true, "wh-rack-maze-5a", "painted-metal", 3),
    o(-8, 15.5, 0.9, 0.7, 1.2, "crate", 0x9a6b3f, 0x6e4a27, true, "wh-crate-maze-a"),
    o(3, 20.5, 0.9, 0.7, 1.1, "crate", 0xa87e4c, 0x7d5c33, true, "wh-crate-maze-b"),
    o(1, 10.5, 1.2, 0.8, 0.5, "pallet", 0xb08d57, 0x7d5c33, true, "wh-pallet-maze-a", "wood", 1),
    o(-8, 27, 1.2, 0.8, 0.5, "pallet", 0xa87e4c, 0x6e4a27, true, "wh-pallet-maze-b", "wood", 1),
    o(10, 15, 0.6, 0.6, 1, "barrel", 0x6b7a8a, 0x3a3f45, true, "wh-drum-maze"),

    /* ---- Mezzanine Store (x[12,29.7], z[4,29.7]) ---- */
    o(20, 9, 1.4, 1.4, 1.3, "crate", 0x9a6b3f, 0x6e4a27, true, "wh-crate-mezz-a"),
    o(23, 9.5, 1.1, 1.1, 1, "crate", 0xa87e4c, 0x7d5c33, true, "wh-crate-mezz-b"),
    o(17, 12, 1.4, 1.1, 1.2, "crate", 0x9a6b3f, 0x6e4a27, true, "wh-crate-mezz-c"),
    o(26, 15, 1.4, 1.4, 1.3, "crate", 0xa87e4c, 0x7d5c33, true, "wh-crate-mezz-d"),
    o(16, 19, 1.2, 0.9, 0.45, "pallet", 0xb08d57, 0x7d5c33, true, "wh-pallet-mezz-a", "wood", 1),
    o(18.4, 19.2, 1.2, 0.9, 0.45, "pallet", 0xa87e4c, 0x6e4a27, true, "wh-pallet-mezz-b", "wood", 1),
    o(24, 22, 2.4, 1.4, 1.5, "container", 0xb0552e, 0x8a4022, true, "wh-freight-mezz", "corrugated", 2),
    o(15, 26, 1.1, 1.1, 1.2, "crate", 0x9a6b3f, 0x6e4a27, true, "wh-crate-mezz-e"),
    o(28, 27, 0.7, 0.7, 1, "barrel", 0x8a4a32, 0x3a3f45, true, "wh-drum-mezz"),
    o(14, 15, 1.1, 0.5, 1.9, "cabinet", 0x4a5560, 0x2f363d, true, "wh-locker-mezz", "painted-metal", 1),
    // Catwalk support legs (the deck itself is client-only decoration above
    // head height, so flat 2D collision is unaffected).
    o(21, 6.5, 0.28, 0.28, 4.2, "pillar", 0x6d747c, WH_TRIM, true, "wh-catwalk-leg-a"),
    o(21, 28, 0.28, 0.28, 4.2, "pillar", 0x6d747c, WH_TRIM, true, "wh-catwalk-leg-b"),

    /* ---- Corridor clutter ---- */
    o(-16, 0, 1.1, 1.1, 1.2, "crate", 0x9a6b3f, 0x6e4a27, true, "wh-crate-corridor-a"),
    o(9, -1, 1.2, 0.9, 0.45, "pallet", 0xb08d57, 0x7d5c33, true, "wh-pallet-corridor-a", "wood", 1),
    o(-6, 1, 0.7, 0.7, 1, "barrel", 0x4e7d5a, 0x3a3f45, true, "wh-drum-corridor"),

    /* ---- Physics-only overhang: a low bridge over the main corridor.
       The corridor (z ∈ [-4, 4]) is the map's central chase lane, and this
       is the one place a jump can pass *under* something: the deck underside
       sits at 2.0 m so a prop hop (0.78 m apex) and a hunter jump both fit
       underneath, while the deck top is a walkable surface you can only reach
       by climbing the adjacent crates. `base` is consumed by the shared
       resolver; the deck mesh is built by scene.ts. ---- */
    { x: 0, z: 0, hx: 3.5, hz: 1.6, height: 2.4, base: 2.0, kind: "dock", color: 0x7a828c, accent: 0x5a626c, solid: true, label: "wh-corridor-bridge", surface: "concrete", textureScale: 1.5 },
  ],
  // Elevated catwalk over the mezzanine store, spanning the two leg AABBs.
  decks: [{ x: 21, z: 17.25, hx: 1.4, hz: 10.75, y: 4.2 }],
};

export const MAPS: MapLayout[] = [COASTAL_DEPOT, WAREHOUSE];

export function getMap(id: string): MapLayout | undefined {
  return MAPS.find((m) => m.id === id);
}

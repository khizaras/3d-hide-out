/**
 * Prop catalogue. Original, procedurally-built disguises (no copied assets).
 * Every prop carries its gameplay profile: size class drives movement speed,
 * collision radius and hit radius. IDs are stable strings used on the wire.
 */
export type PropClass = "small" | "medium" | "large";

export interface PropDef {
  id: string;
  displayName: string;
  class: PropClass;
  /** Approximate footprint (metres) used for collision radius + hit radius. */
  footprint: { width: number; depth: number };
  /** Visual height (metres) — drives camera and silhouette readability. */
  height: number;
  /** Movement speed in m/s. */
  speed: number;
  /** Shift-sprint speed in m/s (props can outrun a walking hunter). */
  sprintSpeed: number;
  /** Dominant palette (hex) — used by procedural builders + HUD chips. */
  color: number;
  accent: number;
  /** Builder key understood by the client's procedural prop factory. */
  builder: string;
  description: string;
}

export const PROP_CLASS_RADIUS: Record<PropClass, number> = {
  small: 0.38,
  medium: 0.5,
  large: 0.7,
};

function def(
  id: string,
  displayName: string,
  cls: PropClass,
  width: number,
  depth: number,
  height: number,
  color: number,
  accent: number,
  builder: string,
  description: string,
): PropDef {
  // Small props now match a sprinting hunter (7.0); large props stay slower
  // on foot but can still out-walk a hunting hunter.
  const speed = cls === "small" ? 5.2 : cls === "medium" ? 4.7 : 3.9;
  const sprintSpeed = cls === "small" ? 7.1 : cls === "medium" ? 6.4 : 5.6;
  return { id, displayName, class: cls, footprint: { width, depth }, height, speed, sprintSpeed, color, accent, builder, description };
}

export const PROP_CATALOGUE: PropDef[] = [
  def("prop_crate_wood_a", "Wooden Crate", "medium", 1.1, 1.1, 1.1, 0x9a6b3f, 0x6e4a27, "crate", "A weathered shipping crate with iron strapping."),
  def("prop_barrel_rust", "Rusty Barrel", "medium", 0.62, 0.62, 0.95, 0x8a4a32, 0x5e3423, "barrel", "Corroded steel drum with faded hazard paint."),
  def("prop_chair_folding", "Folding Chair", "small", 0.5, 0.5, 0.85, 0xb8b0a4, 0x7a7368, "chair", "Lightweight aluminium folding chair."),
  def("prop_fan_table", "Table Fan", "small", 0.42, 0.4, 0.62, 0xd8d4cc, 0x4a4e55, "fan", "A pedestal-free table fan, blades slowly turning."),
  def("prop_lamp_floor", "Floor Lamp", "small", 0.4, 0.4, 1.6, 0x3f4650, 0xf2d98c, "lamp", "Brass floor lamp with a warm linen shade."),
  def("prop_plant_potted", "Potted Plant", "medium", 0.7, 0.7, 1.3, 0xa35f3a, 0x4e7d43, "plant", "Terracotta pot with broad leafy foliage."),
  def("prop_box_cardboard", "Cardboard Box", "medium", 0.9, 0.9, 0.9, 0xc2a878, 0x8f7448, "box", "Taped shipping box, slightly crushed corner."),
  def("prop_cone_traffic", "Traffic Cone", "small", 0.4, 0.4, 0.75, 0xe0632b, 0xf2f0ea, "cone", "Standard orange traffic cone with white band."),
  def("prop_sofa_blue", "Blue Sofa", "large", 2.1, 0.9, 0.9, 0x3a5f9e, 0x2c4a7c, "sofa", "Three-seat fabric sofa, sun-faded cushions."),
  def("prop_table_wood", "Dining Table", "large", 1.9, 1.0, 0.75, 0x7d5a36, 0x9a7748, "table", "Solid pine table with four simple legs."),
  def("prop_toolbox_red", "Red Toolbox", "small", 0.55, 0.28, 0.28, 0xc23b2e, 0x8c8f94, "toolbox", "Heavy steel toolbox with a latch and handle."),
  def("prop_suitcase_leather", "Leather Suitcase", "small", 0.55, 0.25, 0.4, 0x6b4a2e, 0xd8b25c, "suitcase", "Vintage leather suitcase with brass clasps."),
  def("prop_bin_metal", "Metal Bin", "medium", 0.55, 0.55, 0.9, 0x5a6470, 0x3c434c, "bin", "Galvanised refuse bin with a domed lid."),
  def("prop_stool_wood", "Wooden Stool", "small", 0.4, 0.4, 0.55, 0x8a6a42, 0x6b512f, "stool", "Three-legged round stool."),
  def("prop_rug_roll", "Rolled Rug", "small", 0.45, 0.45, 1.1, 0x7a2e4a, 0xc9a227, "rug", "Cylindrical rolled rug with patterned ends."),
  def("prop_speaker_box", "Speaker Box", "medium", 0.6, 0.6, 1.0, 0x2b2e33, 0x4a4f57, "speaker", "Floor-standing speaker with visible cone."),
  def("prop_microwave_white", "Microwave", "medium", 0.55, 0.4, 0.35, 0xdfe3e6, 0x3c4147, "microwave", "White kitchen microwave on a low stand."),
  def("prop_kettle_electric", "Electric Kettle", "small", 0.28, 0.28, 0.32, 0xc0c4c8, 0x2b2e33, "kettle", "Stainless kettle with a black handle."),
  def("prop_water_cooler", "Water Cooler", "medium", 0.45, 0.45, 1.3, 0xe8ecee, 0x7fb3d5, "cooler", "Office water cooler with a blue bottle."),
  def("prop_tire_stack", "Tyre Stack", "medium", 0.7, 0.7, 1.05, 0x23262a, 0x3f444a, "tire", "Three stacked rubber tyres."),
  def("prop_shovel_lean", "Garden Shovel", "small", 0.15, 0.15, 1.35, 0x8a6a42, 0xb0b6bc, "shovel", "Shovel leaning upright on its handle."),
  def("prop_fire_extinguisher", "Fire Extinguisher", "small", 0.18, 0.18, 0.55, 0xd02e22, 0xc0c4c8, "extinguisher", "Red pressurised extinguisher with hose."),
  def("prop_safe_vault", "Vault Safe", "large", 1.0, 0.9, 1.3, 0x3d5a4c, 0xb0b6bc, "safe", "Heavy vault safe with a spoked wheel."),
  def("prop_armchair_green", "Green Armchair", "large", 1.0, 0.95, 0.95, 0x4e7d5a, 0x3a5f44, "armchair", "Deep green upholstered armchair."),
];

const BY_ID = new Map(PROP_CATALOGUE.map((p) => [p.id, p]));

export function getProp(id: string): PropDef | undefined {
  return BY_ID.get(id);
}

export function isValidPropId(id: unknown): id is string {
  return typeof id === "string" && BY_ID.has(id);
}

export function randomPropId(rng: () => number = Math.random): string {
  const idx = Math.min(PROP_CATALOGUE.length - 1, Math.floor(rng() * PROP_CATALOGUE.length));
  return PROP_CATALOGUE[idx]!.id;
}

export function propRadius(def: PropDef): number {
  return PROP_CLASS_RADIUS[def.class];
}

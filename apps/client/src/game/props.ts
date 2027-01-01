import {
  BoxGeometry, CylinderGeometry, DoubleSide, Group, Mesh, MeshPhysicalMaterial, MeshStandardMaterial,
  SphereGeometry, TorusGeometry, ConeGeometry, Object3D,
} from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { PROP_CATALOGUE, type PropDef } from "@hideout/shared";
import { physicalGlassMaterial, scaleBoxUVs, stdMaterial, type SurfaceKey } from "./materials.js";
import { swapInAuthoredProp } from "./assets/gltf.js";

const PROP_LOOKUP: Record<string, PropDef> = Object.fromEntries(PROP_CATALOGUE.map((p) => [p.id, p]));

/**
 * Subtle idle sway for plausibly-alive props only (plant foliage, lamp
 * shade). Driven by elapsed time, not frame dt, so it is frame-rate
 * independent and purely cosmetic. Builders mark a pivot with
 * `name === "idle"` and `userData.idle = { fx, fz, ax, az, phase }`.
 * All other templates have no idle hook and stay inert.
 */
export function applyPropIdle(obj: Object3D, elapsedSec: number): void {
  const cfg = (obj.userData.idle ?? { fx: 0.9, fz: 1.2, ax: 0.02, az: 0.03, phase: 0 }) as {
    fx: number; fz: number; ax: number; az: number; phase: number;
  };
  obj.rotation.x = Math.sin(elapsedSec * cfg.fx + cfg.phase) * cfg.ax;
  obj.rotation.z = Math.cos(elapsedSec * cfg.fz + cfg.phase) * cfg.az;
}

type Builder = (def: PropDef) => Group;

/* ------------------------------------------------------------------ */
/* Cached geometries (repeated builds return the same instance).      */
/* Box UVs are scaled so one texture tile covers 2m, face-specifically */
/* ------------------------------------------------------------------ */

const boxGeoCache = new Map<string, BoxGeometry>();
const roundedBoxGeoCache = new Map<string, RoundedBoxGeometry>();
const cylGeoCache = new Map<string, CylinderGeometry>();
const sphereGeoCache = new Map<string, SphereGeometry>();
const coneGeoCache = new Map<string, ConeGeometry>();
const torusGeoCache = new Map<string, TorusGeometry>();

function boxGeo(w: number, h: number, d: number): BoxGeometry {
  const key = `${w}|${h}|${d}`;
  let geo = boxGeoCache.get(key);
  if (!geo) {
    geo = new BoxGeometry(w, h, d);
    scaleBoxUVs(geo, w, h, d);
    boxGeoCache.set(key, geo);
  }
  return geo;
}

/**
 * Rounded boxes for high-contact props (crate, toolbox, suitcase). Uses the
 * geometry's built-in UVs — never pass through scaleBoxUVs(), which assumes
 * exactly 24 vertices.
 */
function roundedBoxGeo(w: number, h: number, d: number): RoundedBoxGeometry {
  const radius = Math.min(0.04, Math.min(w, h, d) * 0.4);
  const key = `${w}|${h}|${d}|${radius}`;
  let geo = roundedBoxGeoCache.get(key);
  if (!geo) {
    geo = new RoundedBoxGeometry(w, h, d, 2, radius);
    roundedBoxGeoCache.set(key, geo);
  }
  return geo;
}

function roundedBox(
  parent: Group, w: number, h: number, d: number,
  mat: MeshStandardMaterial | MeshPhysicalMaterial, x: number, y: number, z: number,
): Mesh {
  const mesh = new Mesh(roundedBoxGeo(w, h, d), mat);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function cylGeo(rTop: number, rBottom: number, h: number, seg = 24, openEnded = false): CylinderGeometry {
  const key = `${rTop}|${rBottom}|${h}|${seg}|${openEnded}`;
  let geo = cylGeoCache.get(key);
  if (!geo) {
    geo = new CylinderGeometry(rTop, rBottom, h, seg, 1, openEnded);
    cylGeoCache.set(key, geo);
  }
  return geo;
}

function sphereGeo(
  r: number, widthSeg = 24, heightSeg = 18,
  phiStart = 0, phiLength = Math.PI * 2, thetaStart = 0, thetaLength = Math.PI,
): SphereGeometry {
  const key = `${r}|${widthSeg}|${heightSeg}|${phiStart}|${phiLength}|${thetaStart}|${thetaLength}`;
  let geo = sphereGeoCache.get(key);
  if (!geo) {
    geo = new SphereGeometry(r, widthSeg, heightSeg, phiStart, phiLength, thetaStart, thetaLength);
    sphereGeoCache.set(key, geo);
  }
  return geo;
}

function coneGeo(r: number, h: number, seg = 24): ConeGeometry {
  const key = `${r}|${h}|${seg}`;
  let geo = coneGeoCache.get(key);
  if (!geo) {
    geo = new ConeGeometry(r, h, seg);
    coneGeoCache.set(key, geo);
  }
  return geo;
}

function torusGeo(radius: number, tube: number, radialSeg: number, tubularSeg: number, arc = Math.PI * 2): TorusGeometry {
  const key = `${radius}|${tube}|${radialSeg}|${tubularSeg}|${arc}`;
  let geo = torusGeoCache.get(key);
  if (!geo) {
    geo = new TorusGeometry(radius, tube, radialSeg, tubularSeg, arc);
    torusGeoCache.set(key, geo);
  }
  return geo;
}

function box(parent: Group, w: number, h: number, d: number, mat: MeshStandardMaterial, x: number, y: number, z: number): Mesh {
  const mesh = new Mesh(boxGeo(w, h, d), mat);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function cyl(parent: Group, rTop: number, rBottom: number, h: number, mat: MeshStandardMaterial, x: number, y: number, z: number, seg = 24, openEnded = false): Mesh {
  const mesh = new Mesh(cylGeo(rTop, rBottom, h, seg, openEnded), mat);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  parent.add(mesh);
  return mesh;
}

function sphere(
  parent: Group, r: number, mat: MeshStandardMaterial, x: number, y: number, z: number,
  widthSeg = 24, heightSeg = 18, phiStart = 0, phiLength = Math.PI * 2, thetaStart = 0, thetaLength = Math.PI,
): Mesh {
  const mesh = new Mesh(sphereGeo(r, widthSeg, heightSeg, phiStart, phiLength, thetaStart, thetaLength), mat);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  parent.add(mesh);
  return mesh;
}

function cone(parent: Group, r: number, h: number, mat: MeshStandardMaterial, x: number, y: number, z: number, seg = 24): Mesh {
  const mesh = new Mesh(coneGeo(r, h, seg), mat);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  parent.add(mesh);
  return mesh;
}

function torus(parent: Group, radius: number, tube: number, radialSeg: number, tubularSeg: number, mat: MeshStandardMaterial, x: number, y: number, z: number, arc = Math.PI * 2): Mesh {
  const mesh = new Mesh(torusGeo(radius, tube, radialSeg, tubularSeg, arc), mat);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  parent.add(mesh);
  return mesh;
}

/* ------------------------------------------------------------------ */
/* Materials: surface chosen by builder, tint via the catalogue colour */
/* ------------------------------------------------------------------ */

const BUILDER_SURFACE: Record<string, SurfaceKey> = {
  crate: "wood", box: "wood", table: "wood", stool: "wood",
  barrel: "painted-metal", bin: "painted-metal", toolbox: "painted-metal",
  kettle: "painted-metal", fan: "painted-metal", lamp: "painted-metal",
  sofa: "fabric", armchair: "fabric", chair: "fabric", rug: "fabric",
  plant: "fabric",
};

const main = (def: PropDef, rough = 0.85, metal = 0.05) =>
  stdMaterial(def.color, rough, metal, { surface: BUILDER_SURFACE[def.builder] });
const accent = (def: PropDef, rough = 0.8, metal = 0.1) =>
  stdMaterial(def.accent, rough, metal, { surface: BUILDER_SURFACE[def.builder] });
const dark = () => stdMaterial(0x2b2e33, 0.6, 0.4, { surface: "painted-metal" });
const metalGrey = () => stdMaterial(0xb0b6bc, 0.4, 0.6, { surface: "painted-metal" });
const woodDark = () => stdMaterial(0x6b512f, 0.9, 0, { surface: "wood" });

const builders: Record<string, Builder> = {
  crate(def) {
    const g = new Group();
    roundedBox(g, 1.1, 1.1, 1.1, main(def), 0, 0.55, 0);
    const edge = accent(def);
    box(g, 1.14, 0.1, 1.14, edge, 0, 1.06, 0);
    box(g, 1.14, 0.1, 1.14, edge, 0, 0.06, 0);
    box(g, 0.12, 1.1, 1.14, edge, 0.55, 0.55, 0);
    box(g, 0.12, 1.1, 1.14, edge, -0.55, 0.55, 0);
    return g;
  },
  barrel(def) {
    const g = new Group();
    cyl(g, 0.31, 0.31, 0.95, main(def), 0, 0.48, 0);
    const band = accent(def);
    cyl(g, 0.33, 0.33, 0.1, band, 0, 0.7, 0);
    cyl(g, 0.33, 0.33, 0.1, band, 0, 0.28, 0);
    return g;
  },
  chair(def) {
    const g = new Group();
    const frame = metalGrey();
    box(g, 0.48, 0.05, 0.44, main(def), 0, 0.44, 0);
    box(g, 0.48, 0.5, 0.05, main(def), 0, 0.72, -0.2);
    for (const [lx, lz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
      box(g, 0.04, 0.44, 0.04, frame, lx * 0.21, 0.22, lz * 0.19);
    }
    return g;
  },
  fan(def) {
    const g = new Group();
    box(g, 0.42, 0.42, 0.1, main(def), 0, 0.62, 0);
    const blades = new Group();
    blades.position.set(0, 0.62, 0.07);
    for (let i = 0; i < 3; i++) {
      const blade = new Mesh(boxGeo(0.09, 0.34, 0.02), accent(def));
      blade.position.y = 0.17;
      blade.castShadow = true;
      const pivot = new Group();
      pivot.rotation.z = (i * Math.PI * 2) / 3;
      pivot.add(blade);
      blades.add(pivot);
    }
    blades.name = "spin";
    g.add(blades);
    cyl(g, 0.05, 0.07, 0.5, dark(), 0, 0.25, -0.05);
    return g;
  },
  lamp(def) {
    const g = new Group();
    cyl(g, 0.18, 0.22, 0.06, dark(), 0, 0.03, 0);
    cyl(g, 0.03, 0.03, 1.35, accent(def, 0.35, 0.8), 0, 0.75, 0);
    // Shade hangs from a pivot at the pole top so it can sway subtly.
    const shadePivot = new Group();
    shadePivot.name = "idle";
    shadePivot.userData.idle = { fx: 0.8, fz: 1.1, ax: 0.012, az: 0.018, phase: 1.7 };
    shadePivot.position.set(0, 1.31, 0);
    const shade = new Mesh(
      cylGeo(0.16, 0.26, 0.34, 24, true),
      stdMaterial(def.accent, 0.9, 0, {
        key: `lamp-shade:${def.accent}`, surface: "painted-metal",
        emissive: 0xffd27a, emissiveIntensity: 0.35, side: DoubleSide,
      }),
    );
    shade.position.y = 0.17;
    shade.castShadow = true;
    shadePivot.add(shade);
    g.add(shadePivot);
    return g;
  },
  plant(def) {
    const g = new Group();
    cyl(g, 0.34, 0.27, 0.42, main(def), 0, 0.21, 0);
    // Foliage hangs from a pivot at the pot rim so it sways gently.
    const leaves = new Group();
    leaves.name = "idle";
    leaves.userData.idle = { fx: 0.9, fz: 1.3, ax: 0.02, az: 0.035, phase: 0 };
    leaves.position.set(0, 0.42, 0);
    const leaf = accent(def, 0.95, 0);
    sphere(leaves, 0.42, leaf, 0, 0.43, 0);
    sphere(leaves, 0.3, leaf, 0.28, 0.68, 0.1);
    sphere(leaves, 0.28, leaf, -0.26, 0.63, -0.08);
    g.add(leaves);
    return g;
  },
  box(def) {
    const g = new Group();
    roundedBox(g, 0.9, 0.9, 0.9, main(def), 0, 0.45, 0);
    const tape = accent(def);
    box(g, 0.12, 0.92, 0.92, tape, 0, 0.45, 0);
    box(g, 0.92, 0.92, 0.12, tape, 0, 0.45, 0);
    return g;
  },
  cone(def) {
    const g = new Group();
    box(g, 0.44, 0.06, 0.44, accent(def), 0, 0.03, 0);
    cone(g, 0.2, 0.68, main(def), 0, 0.42, 0);
    const band = new Mesh(
      cylGeo(0.13, 0.16, 0.16, 24),
      stdMaterial(def.accent, 0.7, 0.1, { key: `cone-band:${def.accent}`, surface: "painted-metal" }),
    );
    band.position.y = 0.44;
    band.castShadow = true;
    g.add(band);
    return g;
  },
  sofa(def) {
    const g = new Group();
    const m = main(def, 0.95, 0);
    box(g, 2.1, 0.42, 0.9, m, 0, 0.35, 0);
    box(g, 2.1, 0.55, 0.2, m, 0, 0.85, -0.36);
    box(g, 0.2, 0.45, 0.9, m, -0.96, 0.62, 0);
    box(g, 0.2, 0.45, 0.9, m, 0.96, 0.62, 0);
    const cushion = accent(def, 0.95, 0);
    box(g, 0.62, 0.14, 0.62, cushion, -0.62, 0.6, 0.06);
    box(g, 0.62, 0.14, 0.62, cushion, 0.02, 0.6, 0.06);
    box(g, 0.62, 0.14, 0.62, cushion, 0.66, 0.6, 0.06);
    return g;
  },
  table(def) {
    const g = new Group();
    box(g, 1.9, 0.07, 1.0, main(def), 0, 0.72, 0);
    for (const [lx, lz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
      box(g, 0.09, 0.72, 0.09, woodDark(), lx * 0.86, 0.36, lz * 0.42);
    }
    return g;
  },
  toolbox(def) {
    const g = new Group();
    roundedBox(g, 0.55, 0.26, 0.28, main(def, 0.45, 0.5), 0, 0.14, 0);
    const handle = new Mesh(torusGeo(0.11, 0.018, 8, 16, Math.PI), metalGrey());
    handle.position.set(0, 0.28, 0);
    g.add(handle);
    box(g, 0.06, 0.08, 0.04, metalGrey(), 0, 0.16, 0.15);
    return g;
  },
  suitcase(def) {
    const g = new Group();
    roundedBox(g, 0.55, 0.38, 0.25, main(def, 0.6, 0.1), 0, 0.2, 0);
    const strap = accent(def, 0.4, 0.7);
    box(g, 0.55, 0.05, 0.27, strap, 0, 0.32, 0);
    box(g, 0.07, 0.06, 0.28, strap, 0, 0.2, 0);
    box(g, 0.07, 0.1, 0.02, strap, 0, 0.2, 0.14);
    return g;
  },
  bin(def) {
    const g = new Group();
    cyl(g, 0.26, 0.22, 0.9, main(def, 0.5, 0.6), 0, 0.45, 0);
    sphere(g, 0.28, accent(def, 0.5, 0.6), 0, 0.9, 0, 24, 18, 0, Math.PI * 2, 0, Math.PI / 2);
    return g;
  },
  stool(def) {
    const g = new Group();
    cyl(g, 0.2, 0.2, 0.06, main(def), 0, 0.52, 0);
    for (let i = 0; i < 3; i++) {
      const leg = box(g, 0.05, 0.52, 0.05, woodDark(), 0, 0.26, 0);
      leg.position.set(Math.cos((i * Math.PI * 2) / 3) * 0.15, 0.26, Math.sin((i * Math.PI * 2) / 3) * 0.15);
      leg.rotation.z = Math.cos((i * Math.PI * 2) / 3) * 0.18;
      leg.rotation.x = -Math.sin((i * Math.PI * 2) / 3) * 0.18;
    }
    return g;
  },
  rug(def) {
    const g = new Group();
    const body = cyl(g, 0.22, 0.22, 1.1, main(def, 0.95, 0), 0, 0.55, 0);
    body.rotation.x = 0;
    const ring = torus(g, 0.22, 0.02, 8, 20, accent(def), 0, 1.08, 0);
    ring.rotation.x = Math.PI / 2;
    const ring2 = torus(g, 0.22, 0.02, 8, 20, accent(def), 0, 0.03, 0);
    ring2.rotation.x = Math.PI / 2;
    return g;
  },
  speaker(def) {
    const g = new Group();
    box(g, 0.6, 1.0, 0.6, main(def, 0.6, 0.3), 0, 0.5, 0);
    const coneMat = accent(def, 0.4, 0.3);
    const woofer = cyl(g, 0.22, 0.22, 0.04, coneMat, 0, 0.62, 0.31, 24);
    woofer.rotation.x = Math.PI / 2;
    const tweeter = cyl(g, 0.08, 0.08, 0.04, coneMat, 0, 0.88, 0.31, 24);
    tweeter.rotation.x = Math.PI / 2;
    return g;
  },
  microwave(def) {
    const g = new Group();
    box(g, 0.55, 0.07, 0.4, dark(), 0, 0.04, 0);
    box(g, 0.55, 0.28, 0.4, main(def, 0.35, 0.4), 0, 0.23, 0);
    const door = new Mesh(
      boxGeo(0.34, 0.2, 0.02),
      physicalGlassMaterial(0x101418),
    );
    door.position.set(-0.07, 0.23, 0.21);
    g.add(door);
    return g;
  },
  kettle(def) {
    const g = new Group();
    const body = sphere(g, 0.14, metalGrey(), 0, 0.16, 0);
    body.scale.y = 0.85;
    const spout = cone(g, 0.03, 0.14, metalGrey(), 0.14, 0.2, 0);
    spout.rotation.z = -0.6;
    box(g, 0.16, 0.03, 0.04, dark(), 0, 0.3, 0);
    return g;
  },
  cooler(def) {
    const g = new Group();
    box(g, 0.45, 1.0, 0.45, main(def, 0.4, 0.2), 0, 0.5, 0);
    const bottle = new Mesh(
      cylGeo(0.16, 0.17, 0.42, 24),
      physicalGlassMaterial(def.accent),
    );
    bottle.position.y = 1.22;
    bottle.castShadow = true;
    g.add(bottle);
    return g;
  },
  tire(def) {
    const g = new Group();
    const m = main(def, 0.95, 0);
    for (let i = 0; i < 3; i++) {
      const tyre = cyl(g, 0.35, 0.35, 0.3, m, 0, 0.16 + i * 0.32, 0, 24);
      tyre.position.y = 0.16 + i * 0.32;
      cyl(g, 0.16, 0.16, 0.32, accent(def, 0.6, 0.3), 0, tyre.position.y, 0, 24);
    }
    return g;
  },
  shovel(def) {
    const g = new Group();
    cyl(g, 0.02, 0.02, 1.15, main(def, 0.8, 0), 0, 0.68, 0);
    const blade = box(g, 0.24, 0.3, 0.03, metalGrey(), 0, 0.15, 0);
    blade.castShadow = true;
    return g;
  },
  extinguisher(def) {
    const g = new Group();
    cyl(g, 0.09, 0.09, 0.46, main(def, 0.35, 0.5), 0, 0.26, 0);
    cyl(g, 0.03, 0.03, 0.1, metalGrey(), 0, 0.54, 0);
    const hose = torus(g, 0.09, 0.014, 8, 14, dark(), 0.08, 0.5, 0, Math.PI);
    void hose;
    return g;
  },
  safe(def) {
    const g = new Group();
    box(g, 1.0, 1.3, 0.9, main(def, 0.45, 0.55), 0, 0.65, 0);
    box(g, 0.8, 1.1, 0.04, accent(def, 0.35, 0.7), 0, 0.65, 0.46);
    torus(g, 0.22, 0.035, 10, 20, metalGrey(), 0, 0.72, 0.5);
    for (let i = 0; i < 4; i++) {
      const spoke = box(g, 0.03, 0.4, 0.03, metalGrey(), 0, 0.72, 0.5);
      spoke.rotation.z = (i * Math.PI) / 4;
    }
    return g;
  },
  armchair(def) {
    const g = new Group();
    const m = main(def, 0.95, 0);
    box(g, 1.0, 0.4, 0.95, m, 0, 0.32, 0);
    box(g, 1.0, 0.6, 0.22, m, 0, 0.72, -0.38);
    box(g, 0.22, 0.42, 0.95, m, -0.4, 0.55, 0);
    box(g, 0.22, 0.42, 0.95, m, 0.4, 0.55, 0);
    box(g, 0.56, 0.14, 0.6, accent(def, 0.95, 0), 0, 0.56, 0.08);
    return g;
  },
};

export function buildPropMesh(def: PropDef): Group {
  const builder = builders[def.builder] ?? builders.crate!;
  const group = builder(def);
  group.name = `prop:${def.id}`;
  return group;
}

// Templates share geometries/materials across all instances of a prop;
// clones get independent transforms without new GPU allocations.
const propTemplates = new Map<string, Group>();

export function buildPropMeshById(propId: string): Group | null {
  let template = propTemplates.get(propId);
  if (!template) {
    const builderKey = propId.replace(/^prop_/, "");
    const defLike: PropDef = {
      id: propId, displayName: propId, class: "medium",
      footprint: { width: 1, depth: 1 }, height: 1, speed: 4.3, sprintSpeed: 5.9,
      color: 0x9a6b3f, accent: 0x6e4a27, builder: builderKey, description: "",
    };
    template = buildPropMesh(PROP_LOOKUP[propId] ?? defLike);
    propTemplates.set(propId, template);
  }
  const instance = template.clone(true);
  // Authored-asset swap (no-op unless ?assets=glb and the prop has a manifest
  // entry). The procedural mesh stays until/unless the GLTF resolves.
  swapInAuthoredProp(instance, propId);
  return instance;
}

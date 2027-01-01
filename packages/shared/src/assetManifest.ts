import { z } from "zod";
import type { Aabb } from "./map.js";

/**
 * Asset manifest — the single source of truth for authored (non-procedural)
 * runtime assets. Source assets (Blender scenes, CC0 downloads) live outside
 * the repo or under tools/asset-pipeline; only the compressed runtime
 * artifacts ship in apps/client/public/assets/.
 *
 * Every entry records: manifest id (== PropDef id), runtime path, target
 * gameplay dimensions, pivot policy and license/provenance. The validator
 * (tools/asset-pipeline/validate.mjs) enforces this against the catalogue
 * and the files on disk.
 *
 * Phase 2 Step 1 (docs/architecture/PHASE2_MIGRATION_PLAN.md) extends the
 * manifest with: obstacle entries keyed by Aabb kind (plus opt-in label
 * overrides and length buckets, decisions D7/D13/D14), optional
 * pipeline-metadata fields shared by prop and obstacle entries
 * (sha256/version/lod/collision/memory/pivot), and a license `source`
 * union that accepts `repo:`-prefixed in-repo paths for `original`
 * (code-authored) assets. All additions are optional by construction so
 * the existing literal below keeps parsing unchanged.
 */

/**
 * The 15 Aabb `kind` values from map.ts (the `Aabb["kind"]` union).
 * Kept in sync at compile time by the assertion below — map.ts is frozen,
 * so the list is duplicated here deliberately.
 */
export const AABB_KINDS = [
  "wall", "container", "crate", "shelf", "barrel", "table", "vehicle",
  "fence", "pillar", "dock", "plant", "pallet", "machine", "cabinet", "pipe",
] as const;

export type AabbKind = (typeof AABB_KINDS)[number];

/** Compile-time guard: AABB_KINDS must be exactly the Aabb["kind"] union. */
type ExactMatch<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const _kindsMatchAabbUnion: ExactMatch<AabbKind, Aabb["kind"]> = true;
void _kindsMatchAabbUnion;

export const assetLicenseSchema = z.object({
  name: z.string().min(1),
  author: z.string().min(1).optional(),
  license: z.enum(["CC0-1.0", "CC-BY-4.0", "original"]),
  /**
   * Provenance (decision D13): a URL for fetched assets, or a `repo:`-prefixed
   * in-repo path for authored code assets. The refine ties the two together:
   * `original` entries MUST use `repo:`, everything else MUST use a URL.
   * Additive: no previously valid source becomes invalid.
   */
  source: z.union([z.string().url(), z.string().regex(/^repo:.+/)]),
}).refine(
  (lic) =>
    lic.license === "original"
      ? lic.source.startsWith("repo:")
      : !lic.source.startsWith("repo:"),
  {
    message:
      'license "original" requires a repo: source; other licenses require a URL source',
  },
);

/** Target gameplay dimensions in metres; the loader fits the source bounds to this. */
export const assetFitSchema = z.object({
  width: z.number().positive(),
  height: z.number().positive(),
  depth: z.number().positive(),
});

/**
 * Optional pipeline-metadata fields shared by prop and obstacle entries
 * (Phase 2 Step 1). All optional; zod strips unknown keys, so the manifest
 * schema and any emitting generator must be versioned together.
 */
const authoredAssetMetadataSchema = z.object({
  /** sha256 hex digest of `file` when known (validator cross-checks in Step 2). */
  sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  version: z.string().min(1).optional(),
  /**
   * LOD chain. `minDistance` is in WORLD UNITS and is passed straight to
   * `THREE.LOD.addLevel(obj, distance)` — no screenPercentage conversion
   * layer (decision D14). `triangles` is metadata for the budget reports.
   */
  lod: z.array(z.object({
    file: z.string().min(1),
    minDistance: z.number().positive(),
    triangles: z.number().int().nonnegative().optional(),
  })).optional(),
  /** Collision proxy metadata (decision D11: shipped and validated, consumed at runtime in a later phase). */
  collision: z.object({
    kind: z.enum(["aabb", "convex-hull", "trimesh"]),
    file: z.string().min(1).optional(),
  }).optional(),
  /** Texture-residency metadata for the memory budget (decisions D8/D9). */
  memory: z.object({
    format: z.enum(["ktx2-etc1s", "ktx2-uastc", "png", "jpg"]).optional(),
    estimatedKb: z.number().nonnegative().optional(),
  }).optional(),
  pivot: z.enum(["base-center", "center", "origin"]).optional(),
});

export const authoredPropSchema = z.object({
  /** Manifest id — must equal a PropDef id in PROP_CATALOGUE. */
  propId: z.string().min(1),
  /** Runtime path relative to apps/client/public/assets/props/. */
  file: z.string().min(1),
  fit: assetFitSchema,
  /** World Y of the pivot after fitting; default 0 puts the base on the floor. */
  pivotY: z.number().optional(),
  license: assetLicenseSchema,
}).merge(authoredAssetMetadataSchema);

/**
 * One length bucket for length-heterogeneous obstacle classes (decision D7).
 * Buckets on an entry must be sorted ascending by their lower bound; the
 * loader picks the longest matching bucket for the obstacle's long
 * horizontal extent (Step 5 lookup order).
 */
export const authoredLengthBucketSchema = z.object({
  minLength: z.number().nonnegative().optional(),
  maxLength: z.number().positive().optional(),
  file: z.string().min(1),
  pivotY: z.number().optional(),
});

export const authoredObstacleSchema = z.object({
  /** Aabb kind this entry templates (map.ts union — all 15 kinds). */
  kind: z.enum(AABB_KINDS),
  /**
   * Bespoke per-instance override: when present, this entry is keyed by the
   * obstacle's layout `label` (which must match an existing unique label —
   * enforced by the Step 2 validator) and NOT by kind. Label overrides are
   * opt-in bespoke art; every obstacle has a unique label, so label-keyed
   * entries would defeat modularity (decision D7).
   */
  label: z.string().min(1).optional(),
  /** Runtime path relative to apps/client/public/assets/obstacles/. */
  file: z.string().min(1),
  /**
   * Nominal target dimensions; the loader fits obstacle templates to the
   * PER-OBSTACLE layout dims (Step 5), so this is metadata/fit reference,
   * not the collider authority (AABBs stay authoritative).
   */
  fit: assetFitSchema,
  pivotY: z.number().optional(),
  license: assetLicenseSchema,
  /**
   * Length-bucketed variants for classes whose instances span widely
   * different lengths (walls especially — audit defect D1 "repetition
   * visible in one frame"). Sorted ascending; validated for
   * gaps/overlaps/coverage in Step 2.
   */
  lengthBuckets: z.array(authoredLengthBucketSchema).optional(),
}).merge(authoredAssetMetadataSchema)
  .refine(
    (e) => {
      const buckets = e.lengthBuckets;
      if (buckets === undefined) return true;
      return buckets.every((b, i) => {
        if (i === 0) return true;
        const prev = buckets[i - 1];
        return (b.minLength ?? 0) >= (prev?.minLength ?? 0);
      });
    },
    { message: "lengthBuckets must be sorted ascending by minLength" },
  );

export const assetManifestSchema = z.object({
  props: z.array(authoredPropSchema).refine(
    (entries) => new Set(entries.map((e) => e.propId)).size === entries.length,
    { message: "duplicate propId in manifest" },
  ),
  /**
   * Authored obstacle entries (Phase 2 Step 1). Defaulted to [] so the
   * existing literal below keeps parsing unchanged until Step 8 opts in.
   */
  obstacles: z.array(authoredObstacleSchema).default([]).refine(
    (entries) => {
      const kinds = entries.filter((e) => e.label === undefined).map((e) => e.kind);
      const labels = entries.filter((e) => e.label !== undefined).map((e) => e.label);
      return (
        new Set(kinds).size === kinds.length &&
        new Set(labels).size === labels.length
      );
    },
    { message: "duplicate obstacle kind or label in manifest" },
  ),
});

export type AssetLicense = z.infer<typeof assetLicenseSchema>;
export type AuthoredPropEntry = z.infer<typeof authoredPropSchema>;
export type AuthoredObstacleEntry = z.infer<typeof authoredObstacleSchema>;
export type AuthoredLengthBucket = z.infer<typeof authoredLengthBucketSchema>;
export type AssetManifest = z.infer<typeof assetManifestSchema>;

/**
 * Phase 1 pilot: three hero props seeded from Poly Haven (CC0) while the
 * Blender-authored pipeline is stood up. Everything else stays procedural.
 *
 * Phase 2 Step 5 seed: two kind-only obstacle entries (crate, barrel) reuse
 * the same CC0 pilot sources via `../props/` paths so the swap seam ships
 * with at least one swapped class for its evidence gate. Step 8 replaces
 * these with dedicated obstacle art batches. Kind-only `fit` values are
 * nominal metadata — the Step 5 loader fits per-obstacle layout dims.
 */
export const ASSET_MANIFEST: z.infer<typeof assetManifestSchema> = assetManifestSchema.parse({
  props: [
    {
      propId: "prop_crate_wood_a",
      file: "wooden_military_crate/wooden_military_crate_1k.gltf",
      fit: { width: 1.1, height: 1.1, depth: 1.1 },
      license: {
        name: "Wooden Military Crate",
        author: "Poly Haven contributors",
        license: "CC0-1.0",
        source: "https://polyhaven.com/a/wooden_military_crate",
      },
    },
    {
      propId: "prop_barrel_rust",
      file: "wine_barrel_01/wine_barrel_01_1k.gltf",
      fit: { width: 0.62, height: 0.95, depth: 0.62 },
      license: {
        name: "Wine Barrel 01",
        author: "Poly Haven contributors",
        license: "CC0-1.0",
        source: "https://polyhaven.com/a/wine_barrel_01",
      },
    },
    {
      propId: "prop_table_wood",
      file: "dining_table/dining_table_1k.gltf",
      fit: { width: 1.9, height: 0.75, depth: 1.0 },
      license: {
        name: "Dining Table",
        author: "Poly Haven contributors",
        license: "CC0-1.0",
        source: "https://polyhaven.com/a/dining_table",
      },
    },
  ],
  obstacles: [
    {
      kind: "crate",
      file: "../props/wooden_military_crate/wooden_military_crate_1k.gltf",
      fit: { width: 2.2, height: 1.2, depth: 2.2 },
      license: {
        name: "Wooden Military Crate (obstacle seed)",
        author: "Poly Haven contributors",
        license: "CC0-1.0",
        source: "https://polyhaven.com/a/wooden_military_crate",
      },
    },
    {
      kind: "barrel",
      file: "../props/wine_barrel_01/wine_barrel_01_1k.gltf",
      fit: { width: 1.4, height: 1.0, depth: 1.4 },
      license: {
        name: "Wine Barrel 01 (obstacle seed)",
        author: "Poly Haven contributors",
        license: "CC0-1.0",
        source: "https://polyhaven.com/a/wine_barrel_01",
      },
    },
  ],
});

export const AUTHORED_PROPS: Readonly<Record<string, AuthoredPropEntry>> = Object.freeze(
  Object.fromEntries(ASSET_MANIFEST.props.map((e) => [e.propId, e])),
);

/**
 * Kind-keyed authored obstacle templates (Step 5 lookup order, position 3):
 * entries WITHOUT a label override, keyed by Aabb kind. Label overrides live
 * in AUTHORED_OBSTACLE_LABELS instead (position 1). Empty today; Step 8
 * batches add entries.
 */
export const AUTHORED_OBSTACLES: Readonly<Record<string, AuthoredObstacleEntry>> = Object.freeze(
  Object.fromEntries(
    ASSET_MANIFEST.obstacles
      .filter((e) => e.label === undefined)
      .map((e) => [e.kind, e]),
  ),
);

/**
 * Bespoke per-obstacle art overrides keyed by the obstacle's unique layout
 * `label` (Step 5 lookup order, position 1). Empty today.
 */
export const AUTHORED_OBSTACLE_LABELS: Readonly<Record<string, AuthoredObstacleEntry>> = Object.freeze(
  Object.fromEntries(
    ASSET_MANIFEST.obstacles
      .filter((e) => e.label !== undefined)
      .map((e) => [e.label as string, e]),
  ),
);
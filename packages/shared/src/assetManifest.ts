import { z } from "zod";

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
 */

export const assetLicenseSchema = z.object({
  name: z.string().min(1),
  author: z.string().min(1).optional(),
  license: z.enum(["CC0-1.0", "CC-BY-4.0", "original"]),
  source: z.string().url(),
});

/** Target gameplay dimensions in metres; the loader fits the source bounds to this. */
export const assetFitSchema = z.object({
  width: z.number().positive(),
  height: z.number().positive(),
  depth: z.number().positive(),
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
});

export const assetManifestSchema = z.object({
  props: z.array(authoredPropSchema).refine(
    (entries) => new Set(entries.map((e) => e.propId)).size === entries.length,
    { message: "duplicate propId in manifest" },
  ),
});

export type AssetLicense = z.infer<typeof assetLicenseSchema>;
export type AuthoredPropEntry = z.infer<typeof authoredPropSchema>;

/**
 * Phase 1 pilot: three hero props seeded from Poly Haven (CC0) while the
 * Blender-authored pipeline is stood up. Everything else stays procedural.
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
});

export const AUTHORED_PROPS: Readonly<Record<string, AuthoredPropEntry>> = Object.freeze(
  Object.fromEntries(ASSET_MANIFEST.props.map((e) => [e.propId, e])),
);
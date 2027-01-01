// Fixture: an `original` (code-authored) entry with a URL source — the Step 1
// schema refine must reject it at module load (decision D13).
// Expected validator failure: manifest module import error containing
// 'license "original" requires a repo: source'.
import { assetManifestSchema } from "../../../packages/shared/dist/assetManifest.js";

export const ASSET_MANIFEST = assetManifestSchema.parse({
  props: [
    {
      propId: "prop_crate_wood_a",
      file: "wooden_military_crate/wooden_military_crate_1k.gltf",
      fit: { width: 1.1, height: 1.1, depth: 1.1 },
      license: {
        name: "Authored Crate",
        author: "HIDEOUT Dev",
        license: "original",
        source: "https://example.com/authored-crate",
      },
    },
  ],
});
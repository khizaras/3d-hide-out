// Fixture: labelled obstacle entry (yard-crate-1, layout AABB 2.4 x 1.2 x 2.4 m)
// whose OBJ collision proxy is 2.6 m wide — bounds do not reduce to the AABB.
// Expected validator failure: "proxy bounds 2.600x1.200x2.400 m != layout AABB
// 2.4x1.2x2.4 m (tolerance 1 cm)".
import { ASSET_MANIFEST as base } from "../../../packages/shared/dist/assetManifest.js";

export const ASSET_MANIFEST = {
  ...base,
  obstacles: [
    {
      kind: "crate",
      label: "yard-crate-1",
      // Resolves under apps/client/public/assets/obstacles/ — point back at
      // the real pilot crate so the entry file itself validates.
      file: "../props/wooden_military_crate/wooden_military_crate_1k.gltf",
      fit: { width: 2.4, height: 1.2, depth: 2.4 },
      license: {
        name: "Yard Crate Proxy Fixture",
        author: "HIDEOUT Dev",
        license: "original",
        source: "repo:tools/asset-pipeline/fixtures/proxy_wrong.obj",
      },
      collision: {
        kind: "trimesh",
        file: "../../../../../tools/asset-pipeline/fixtures/proxy_wrong.obj",
      },
    },
  ],
};
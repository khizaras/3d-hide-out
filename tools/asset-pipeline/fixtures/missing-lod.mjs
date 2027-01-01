// Fixture: lod[0] points at a file that does not exist.
// Expected validator failure: "lod[0] file missing (missing_lod.glb)".
import { ASSET_MANIFEST as base } from "../../../packages/shared/dist/assetManifest.js";

export const ASSET_MANIFEST = {
  ...base,
  props: base.props.map((p, i) =>
    i === 0
      ? { ...p, lod: [{ file: "missing_lod.glb", minDistance: 8, triangles: 5000 }] }
      : p,
  ),
};
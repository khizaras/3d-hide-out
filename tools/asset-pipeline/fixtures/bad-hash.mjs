// Fixture: manifest entry carries a sha256 that does not match the file.
// Expected validator failure: "sha256 <bad> != computed <digest>".
import { ASSET_MANIFEST as base } from "../../../packages/shared/dist/assetManifest.js";

export const ASSET_MANIFEST = {
  ...base,
  props: base.props.map((p, i) =>
    i === 0 ? { ...p, sha256: "0".repeat(64) } : p,
  ),
};
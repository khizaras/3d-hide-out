/**
 * Asset manifest validator (Phase 1 gate).
 *
 * Checks, for every manifest entry:
 *  - the runtime file exists under apps/client/public/assets/props/
 *  - the propId exists in PROP_CATALOGUE and `fit` matches its footprint/height
 *  - every buffer and texture URI referenced by the .gltf resolves on disk
 *  - license + provenance are present
 *
 * Run AFTER a shared build (imports packages/shared/dist):
 *   pnpm --filter @hideout/shared build && node tools/asset-pipeline/validate.mjs
 *
 * Exits non-zero with a report on the first class of failure it prints.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PROPS_DIR = join(ROOT, "apps/client/public/assets/props");

// Windows: dynamic import() needs a file:// URL, not a bare "C:\..." path.
const shared = await import(pathToFileURL(join(ROOT, "packages/shared/dist/assetManifest.js")).href);
const propsMod = await import(pathToFileURL(join(ROOT, "packages/shared/dist/props.js")).href);

const problems = [];
const byId = new Map(propsMod.PROP_CATALOGUE.map((p) => [p.id, p]));

for (const entry of shared.ASSET_MANIFEST.props) {
  const label = `${entry.propId} -> ${entry.file}`;
  const abs = join(PROPS_DIR, entry.file);
  if (!existsSync(abs)) {
    problems.push(`${label}: runtime file missing`);
    continue;
  }
  const def = byId.get(entry.propId);
  if (!def) {
    problems.push(`${label}: propId not in PROP_CATALOGUE`);
    continue;
  }
  const eps = 1e-6;
  if (
    Math.abs(entry.fit.width - def.footprint.width) > eps ||
    Math.abs(entry.fit.depth - def.footprint.depth) > eps ||
    Math.abs(entry.fit.height - def.height) > eps
  ) {
    problems.push(
      `${label}: fit ${entry.fit.width}x${entry.fit.height}x${entry.fit.depth} != catalogue ` +
      `${def.footprint.width}x${def.height}x${def.footprint.depth}`,
    );
  }
  if (!entry.license?.license || !entry.license?.source) {
    problems.push(`${label}: missing license/provenance`);
  }
  // gltf-internal references must resolve next to the .gltf
  const gltfDir = dirname(abs);
  let gltf;
  try {
    gltf = JSON.parse(readFileSync(abs, "utf8"));
  } catch {
    problems.push(`${label}: .gltf is not valid JSON`);
    continue;
  }
  for (const buf of gltf.buffers ?? []) {
    if (buf.uri && !existsSync(join(gltfDir, buf.uri))) {
      problems.push(`${label}: buffer missing ${buf.uri}`);
    }
  }
  for (const img of gltf.images ?? []) {
    if (img.uri && !existsSync(join(gltfDir, img.uri))) {
      problems.push(`${label}: texture missing ${img.uri}`);
    }
  }
}

if (problems.length > 0) {
  console.error(`asset validation FAILED (${problems.length}):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`asset validation OK: ${shared.ASSET_MANIFEST.props.length} authored props verified`);
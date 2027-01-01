/**
 * Downloads a Poly Haven asset (gltf 1k variant + external textures) into
 * apps/client/public/assets/props/<assetId>/ preserving relative include
 * paths, so GLTFLoader can resolve them at runtime.
 *
 * Usage: node tools/asset-pipeline/fetch-polyhaven.mjs <assetId> [assetId...]
 *
 * Poly Haven serves these props as .gltf + external jpg textures (no .glb).
 * Bundling them as-is is the zero-dependency Phase 1 path; single-file GLB
 * (+ KTX2/Meshopt) conversion lands in Phase 2 with @gltf-transform/cli.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const OUT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../apps/client/public/assets/props");
const API = "https://api.polyhaven.com/files/";

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

async function download(url, dest) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, buf);
  return buf.length;
}

async function fetchAsset(assetId) {
  const files = await getJson(API + assetId);
  const variant = files.gltf?.["1k"];
  if (!variant?.gltf?.url) throw new Error(`${assetId}: no 1k gltf variant`);
  const dir = join(OUT_ROOT, assetId);
  const gltfUrl = variant.gltf.url;
  const gltfName = gltfUrl.slice(gltfUrl.lastIndexOf("/") + 1);
  let bytes = await download(gltfUrl, join(dir, gltfName));
  console.log(`${assetId}: ${gltfName} ${(bytes / 1024).toFixed(0)} KiB`);
  for (const [rel, entry] of Object.entries(variant.gltf.include ?? {})) {
    const size = await download(entry.url, join(dir, rel));
    console.log(`  ${rel} ${(size / 1024).toFixed(0)} KiB`);
    bytes += size;
  }
  console.log(`${assetId}: total ${(bytes / 1024 / 1024).toFixed(1)} MiB`);
}

for (const id of process.argv.slice(2)) {
  await fetchAsset(id);
}
/**
 * Asset manifest validator (Phase 1 gate, extended by Phase 2 Step 2 —
 * docs/architecture/PHASE2_MIGRATION_PLAN.md, decisions D9/D11/D13/D14).
 *
 * Checks, for every manifest entry:
 *  - the runtime file exists (apps/client/public/assets/props/ for props,
 *    apps/client/public/assets/obstacles/ for obstacle entries)
 *  - props: the propId exists in PROP_CATALOGUE and `fit` matches its
 *    footprint/height
 *  - obstacles: `kind` is in the Aabb union; a `label` override matches a
 *    real (unique) layout label; `fit` matches the labelled obstacle's layout
 *    AABB (width = 2*hx, depth = 2*hz, height = height - (base ?? 0));
 *    a kind-only entry's kind exists in at least one map; `lengthBuckets`
 *    are ascending with no gaps/overlaps and cover [0, inf)
 *  - every buffer and texture URI referenced by the model resolves on disk.
 *    `.glb` files are parsed as GLB containers (magic "glTF" + version 2 +
 *    length header + JSON chunk); embedded buffers are checked against the
 *    BIN chunk. The same reference checks then run on the embedded JSON.
 *  - lod[]: every file exists and minDistance values are positive and
 *    strictly ascending (world units, decision D14)
 *  - collision: `file` is required and must exist when kind != "aabb";
 *    proxies ship as OBJ text (decision D11) and, for labelled entries, the
 *    OBJ vertex-bounds extents must reduce to the obstacle's layout AABB
 *    within 1 cm (audit: "manifest validation reduces proxies to AABBs").
 *    Kind-only entries are nominal — the runtime fits per-obstacle dims in
 *    Step 5, so their proxy bounds are recorded but not compared.
 *  - sha256 matches the file digest when present
 *  - memory honesty: a ktx2 claim is rejected when the model's images are
 *    plain jpg/png; estimated texture KB is recorded per entry (D9)
 *  - the docs/assets/ASSET_LICENSES.md register is cross-checked BOTH ways:
 *    every manifest entry has exactly one register row (keyed by the `file`
 *    column) with matching license + source, and every row maps back to
 *    exactly one manifest entry (decision D13)
 *  - a per-entry summary line (size, tris, est texture KB) is printed
 *
 * Run AFTER a shared build (imports packages/shared/dist):
 *   pnpm --filter @hideout/shared build && node tools/asset-pipeline/validate.mjs
 *
 * Optional flags (used by tools/asset-pipeline/fixtures/run-fixtures.mjs to
 * demonstrate corrupted-manifest failures):
 *   --manifest=<path>   alternative ESM module exporting ASSET_MANIFEST
 *   --register=<path>   alternative license-register markdown file
 *
 * Exits non-zero with a report on the first class of failure it prints.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PROPS_DIR = join(ROOT, "apps/client/public/assets/props");
const OBSTACLES_DIR = join(ROOT, "apps/client/public/assets/obstacles");
const DEFAULT_REGISTER = join(ROOT, "docs/assets/ASSET_LICENSES.md");

/** Proxy reduction tolerance: 1 cm (plan Step 2). */
const PROXY_TOL_M = 0.01;
/** fit-vs-layout tolerance: values are exact numbers; keep 1e-6 like Phase 1. */
const FIT_EPS = 1e-6;

function argValue(name) {
  const prefix = `--${name}=`;
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith(prefix)) return arg.slice(prefix.length);
  }
  return undefined;
}

const manifestOverride = argValue("manifest");
const registerPath = argValue("register") ?? DEFAULT_REGISTER;
const rel = (p) => p.slice(ROOT.length + 1).split(sep).join("/");

const problems = [];
const summaries = [];

function fail(msg) {
  problems.push(msg);
}

async function importOrDie(label, href) {
  try {
    return await import(href);
  } catch (err) {
    console.error(`asset validation FAILED (1):\n  - ${label}: ${err?.message ?? String(err)}`);
    process.exit(1);
  }
}

// Windows: dynamic import() needs a file:// URL, not a bare "C:\..." path.
const shared = await importOrDie(
  "manifest module",
  manifestOverride
    ? pathToFileURL(resolve(manifestOverride)).href
    : pathToFileURL(join(ROOT, "packages/shared/dist/assetManifest.js")).href,
);
const propsMod = await importOrDie(
  "props module",
  pathToFileURL(join(ROOT, "packages/shared/dist/props.js")).href,
);
const mapMod = await importOrDie(
  "map module",
  pathToFileURL(join(ROOT, "packages/shared/dist/map.js")).href,
);

const byId = new Map(propsMod.PROP_CATALOGUE.map((p) => [p.id, p]));

// Layout indexes (frozen map.ts layouts are the collider authority).
const labelToObstacle = new Map();
const kindCount = new Map();
for (const layout of mapMod.MAPS) {
  for (const ob of layout.obstacles) {
    if (ob.label !== undefined) {
      if (labelToObstacle.has(ob.label)) {
        fail(`layout: duplicate obstacle label "${ob.label}"`);
      }
      labelToObstacle.set(ob.label, ob);
    }
    kindCount.set(ob.kind, (kindCount.get(ob.kind) ?? 0) + 1);
  }
}

/**
 * Parse a model file (.gltf JSON or .glb container) into
 * { json, buf, embedded, hasBin, size }. Throws with a specific message on a
 * bad GLB header/chunks or invalid JSON.
 */
function parseModel(abs) {
  const buf = readFileSync(abs);
  if (abs.toLowerCase().endsWith(".glb")) {
    if (buf.length < 20) throw new Error("GLB file shorter than the 20-byte minimum");
    if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error("bad GLB magic (expected 'glTF')");
    const version = buf.readUInt32LE(4);
    if (version !== 2) throw new Error(`GLB version ${version} (expected 2)`);
    const length = buf.readUInt32LE(8);
    if (length !== buf.length) throw new Error(`GLB length header ${length} != file size ${buf.length}`);
    let json = null;
    let hasBin = false;
    let off = 12;
    while (off + 8 <= buf.length) {
      const chunkLength = buf.readUInt32LE(off);
      const chunkType = buf.readUInt32LE(off + 4);
      if (off + 8 + chunkLength > buf.length) throw new Error("GLB chunk overruns the file");
      if (chunkType === 0x4e4f534a) {
        // glTF pads the JSON chunk with spaces; tolerate null padding too.
        json = JSON.parse(buf.subarray(off + 8, off + 8 + chunkLength).toString("utf8").replace(/\0+$/, ""));
      } else if (chunkType === 0x004e4942) {
        hasBin = true;
      }
      off += 8 + chunkLength;
    }
    if (json === null) throw new Error("GLB has no JSON chunk");
    return { json, buf, embedded: true, hasBin, size: buf.length };
  }
  let json;
  try {
    json = JSON.parse(buf.toString("utf8"));
  } catch {
    throw new Error("model is not valid JSON (and not a .glb)");
  }
  return { json, buf, embedded: false, hasBin: false, size: buf.length };
}

function countTriangles(json) {
  if (!Array.isArray(json?.meshes) || !Array.isArray(json?.accessors)) return 0;
  let tris = 0;
  for (const mesh of json.meshes) {
    for (const prim of mesh.primitives ?? []) {
      const count =
        prim.indices !== undefined
          ? json.accessors[prim.indices]?.count
          : json.accessors[prim.attributes?.POSITION]?.count;
      if (typeof count === "number") tris += Math.floor(count / 3);
    }
  }
  return tris;
}

function estimateTextureKb(json, modelDir, model) {
  let bytes = 0;
  for (const img of json.images ?? []) {
    if (img.uri) {
      const p = join(modelDir, img.uri);
      if (existsSync(p)) bytes += statSync(p).size;
    } else if (model.embedded && img.bufferView !== undefined) {
      bytes += json.bufferViews?.[img.bufferView]?.byteLength ?? 0;
    }
  }
  return Math.round(bytes / 1024);
}

/** Parse OBJ-text vertex bounds (decision D11: proxies are OBJ text). */
function parseObjBounds(abs) {
  const text = readFileSync(abs, "utf8");
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  let count = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("v ")) continue;
    const nums = line.slice(2).trim().split(/\s+/).map(Number);
    if (nums.length < 3 || nums.some((n) => !Number.isFinite(n))) {
      throw new Error(`malformed vertex line: ${line.slice(0, 40)}`);
    }
    count += 1;
    for (let i = 0; i < 3; i += 1) {
      if (nums[i] < min[i]) min[i] = nums[i];
      if (nums[i] > max[i]) max[i] = nums[i];
    }
  }
  if (count === 0) throw new Error("OBJ has no v vertices");
  return { extents: max.map((m, i) => m - min[i]), vertices: count };
}

/**
 * Parse the license register markdown. Fixed columns (see the register
 * header): entry | name | author | license | source | file | date.
 * Returns data rows as { cells, lineNo }; throws on a malformed table.
 */
function parseRegisterRows(path) {
  const lines = readFileSync(path, "utf8").split(/\r?\n/);
  const rows = [];
  let state = 0; // 0 = looking for the table header, 1 = header seen, 2 = data
  for (const [i, raw] of lines.entries()) {
    const t = raw.trim();
    if (!t.startsWith("|")) continue;
    const cells = t.replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
    if (state === 0) {
      if (!cells.some((c) => c.toLowerCase() === "file")) {
        throw new Error("register: first table row is not the expected header (no 'file' column)");
      }
      state = 1;
      continue;
    }
    if (state === 1) {
      if (!cells.every((c) => /^:?-{3,}:?$/.test(c))) {
        throw new Error("register: expected a --- separator row under the header");
      }
      state = 2;
      continue;
    }
    rows.push({ cells, lineNo: i + 1 });
  }
  if (state < 2) throw new Error("register: no table found");
  return rows;
}

function crossCheckRegister(entries) {
  let rows;
  try {
    rows = parseRegisterRows(registerPath);
  } catch (err) {
    fail(`license register ${rel(registerPath)}: ${err.message}`);
    return 0;
  }
  const byFile = new Map();
  for (const row of rows) {
    const file = row.cells[5];
    if (!file) {
      fail(`license register line ${row.lineNo}: empty file column`);
      continue;
    }
    if (byFile.has(file)) fail(`license register: duplicate row for ${file}`);
    byFile.set(file, row);
  }
  const manifestFiles = new Set(entries.map((e) => e.file));
  for (const entry of entries) {
    const row = byFile.get(entry.file);
    if (!row) {
      fail(`${entry.key}: missing license register row for ${entry.file}`);
      continue;
    }
    if (row.cells[3] !== entry.license.license) {
      fail(`${entry.key}: register license "${row.cells[3]}" != manifest "${entry.license.license}"`);
    }
    if (row.cells[4] !== entry.license.source) {
      fail(`${entry.key}: register source "${row.cells[4]}" != manifest "${entry.license.source}"`);
    }
  }
  for (const [file, row] of byFile) {
    if (!manifestFiles.has(file)) {
      fail(`license register line ${row.lineNo}: ${file} has no manifest entry (register over-counts)`);
    }
  }
  return rows.length;
}

/**
 * Shared per-entry model checks (GLB/JSON parse, buffer/texture references,
 * memory honesty, sha256, lod[]). `baseDir` is where `entry.file` resolves.
 */
function checkModel(label, entry, baseDir) {
  const abs = join(baseDir, entry.file);
  if (!existsSync(abs)) {
    fail(`${label}: runtime file missing (${rel(abs)})`);
    return null;
  }
  let model;
  try {
    model = parseModel(abs);
  } catch (err) {
    fail(`${label}: ${err.message}`);
    return null;
  }
  const gltfDir = dirname(abs);
  const json = model.json;

  // Buffer / texture references (the checks the Phase 1 validator ran on the
  // .gltf JSON, now also fed from a GLB's embedded JSON chunk).
  for (const buf of json.buffers ?? []) {
    if (buf.uri) {
      if (!existsSync(join(gltfDir, buf.uri))) fail(`${label}: buffer missing ${buf.uri}`);
    } else if (model.embedded && !model.hasBin) {
      fail(`${label}: GLB embeds a buffer but has no BIN chunk`);
    }
  }
  for (const img of json.images ?? []) {
    if (img.uri && !existsSync(join(gltfDir, img.uri))) fail(`${label}: texture missing ${img.uri}`);
  }

  // Memory-format honesty (D8/D9): a ktx2 claim requires ktx2 images.
  const fmt = entry.memory?.format;
  if (typeof fmt === "string" && fmt.startsWith("ktx2")) {
    for (const img of json.images ?? []) {
      const mime = img.mimeType ?? "";
      const isKtx2 = mime === "image/ktx2" || (img.uri !== undefined && /\.(ktx2|basis)$/i.test(img.uri));
      if (!isKtx2) {
        fail(
          `${label}: memory.format claims ${fmt} but image ${img.uri ?? "(embedded)"} ` +
          `is ${mime || "not ktx2"} (texture-encoding honesty check)`,
        );
      }
    }
  }

  // sha256 digest match.
  if (entry.sha256 !== undefined) {
    const digest = createHash("sha256").update(model.buf).digest("hex");
    if (digest !== entry.sha256) {
      fail(`${label}: sha256 ${entry.sha256} != computed ${digest}`);
    }
  }

  // lod[]: files exist; minDistance positive and strictly ascending (D14).
  const lods = entry.lod ?? [];
  for (let i = 0; i < lods.length; i += 1) {
    const level = lods[i];
    if (!(level.minDistance > 0)) fail(`${label}: lod[${i}].minDistance must be positive`);
    if (i > 0 && !(level.minDistance > lods[i - 1].minDistance)) {
      fail(`${label}: lod[${i}].minDistance ${level.minDistance} not strictly ascending`);
    }
    const lodAbs = join(baseDir, level.file);
    if (!existsSync(lodAbs)) fail(`${label}: lod[${i}] file missing (${level.file})`);
  }

  return model;
}

// ---------------------------------------------------------------------------
// Prop entries (Phase 1 checks kept, Step 2 checks added)
// ---------------------------------------------------------------------------
const registerEntries = [];

for (const entry of shared.ASSET_MANIFEST.props) {
  const label = `${entry.propId} -> ${entry.file}`;
  registerEntries.push({
    key: entry.propId,
    file: entry.file,
    license: entry.license,
  });

  const def = byId.get(entry.propId);
  if (!def) fail(`${label}: propId not in PROP_CATALOGUE`);

  const model = checkModel(label, entry, PROPS_DIR);
  if (model === null) continue;

  if (def) {
    if (
      Math.abs(entry.fit.width - def.footprint.width) > FIT_EPS ||
      Math.abs(entry.fit.depth - def.footprint.depth) > FIT_EPS ||
      Math.abs(entry.fit.height - def.height) > FIT_EPS
    ) {
      fail(
        `${label}: fit ${entry.fit.width}x${entry.fit.height}x${entry.fit.depth} != catalogue ` +
        `${def.footprint.width}x${def.height}x${def.footprint.depth}`,
      );
    }
  }
  if (!entry.license?.license || !entry.license?.source) {
    fail(`${label}: missing license/provenance`);
  }

  summaries.push(
    `  ${entry.propId}: fit ${entry.fit.width}x${entry.fit.height}x${entry.fit.depth} m, ` +
    `${model.size.toLocaleString("en-US")} B, ${countTriangles(model.json).toLocaleString("en-US")} tris, ` +
    `~${estimateTextureKb(model.json, dirname(join(PROPS_DIR, entry.file)), model).toLocaleString("en-US")} KB tex`,
  );
}

// ---------------------------------------------------------------------------
// Obstacle entries (Step 2 new)
// ---------------------------------------------------------------------------
// AABB_KINDS comes from the real dist module: a --manifest override fixture
// may only re-export ASSET_MANIFEST.
const refMod = manifestOverride
  ? await importOrDie(
      "reference manifest module",
      pathToFileURL(join(ROOT, "packages/shared/dist/assetManifest.js")).href,
    )
  : shared;
const aabbKinds = new Set(refMod.AABB_KINDS);

for (const entry of shared.ASSET_MANIFEST.obstacles) {
  const key = entry.label !== undefined ? `${entry.kind}@${entry.label}` : entry.kind;
  const label = `obstacle ${key} -> ${entry.file}`;
  registerEntries.push({
    key: entry.label !== undefined ? `${entry.kind}:${entry.label}` : `obstacle:${entry.kind}`,
    file: entry.file,
    license: entry.license,
  });

  if (!aabbKinds.has(entry.kind)) {
    fail(`${label}: kind "${entry.kind}" is not in the Aabb union (map.ts)`);
  }

  // Label override must match a real layout label.
  let layoutOb = undefined;
  if (entry.label !== undefined) {
    layoutOb = labelToObstacle.get(entry.label);
    if (!layoutOb) fail(`${label}: label "${entry.label}" matches no layout obstacle`);
    else if (layoutOb.kind !== entry.kind) {
      fail(`${label}: label "${entry.label}" is kind "${layoutOb.kind}", entry says "${entry.kind}"`);
    }
  } else if ((kindCount.get(entry.kind) ?? 0) === 0) {
    fail(`${label}: kind "${entry.kind}" appears in no map layout (dead entry)`);
  }

  const model = checkModel(label, entry, OBSTACLES_DIR);
  if (model === null) continue;

  // fit vs the layout AABB (labelled entries are strict; kind-only `fit` is
  // nominal — the Step 5 loader fits per-obstacle dims).
  let nominal = false;
  if (layoutOb) {
    const expW = layoutOb.hx * 2;
    const expD = layoutOb.hz * 2;
    const expH = layoutOb.height - (layoutOb.base ?? 0);
    if (
      Math.abs(entry.fit.width - expW) > FIT_EPS ||
      Math.abs(entry.fit.depth - expD) > FIT_EPS ||
      Math.abs(entry.fit.height - expH) > FIT_EPS
    ) {
      fail(
        `${label}: fit ${entry.fit.width}x${entry.fit.height}x${entry.fit.depth} != layout AABB ` +
        `${expW}x${expH}x${expD} (2hx x (height-base) x 2hz)`,
      );
    }
  } else {
    nominal = true;
  }

  // Collision proxy (D11): OBJ text, file required when kind != "aabb",
  // bounds reduce to the layout AABB within 1 cm for labelled entries.
  const collision = entry.collision;
  if (collision) {
    if (collision.kind !== "aabb") {
      if (!collision.file) {
        fail(`${label}: collision.kind "${collision.kind}" requires a collision.file`);
      } else {
        const proxyAbs = join(OBSTACLES_DIR, collision.file);
        if (!existsSync(proxyAbs)) {
          fail(`${label}: collision proxy missing (${collision.file})`);
        } else if (!collision.file.toLowerCase().endsWith(".obj")) {
          fail(`${label}: collision proxy must be OBJ text (decision D11), got ${collision.file}`);
        } else {
          try {
            const bounds = parseObjBounds(proxyAbs);
            if (layoutOb) {
              const expW = layoutOb.hx * 2;
              const expD = layoutOb.hz * 2;
              const expH = layoutOb.height - (layoutOb.base ?? 0);
              const [px, py, pz] = bounds.extents;
              if (
                Math.abs(px - expW) > PROXY_TOL_M ||
                Math.abs(pz - expD) > PROXY_TOL_M ||
                Math.abs(py - expH) > PROXY_TOL_M
              ) {
                fail(
                  `${label}: proxy bounds ${px.toFixed(3)}x${py.toFixed(3)}x${pz.toFixed(3)} m ` +
                  `!= layout AABB ${expW}x${expH}x${expD} m (tolerance ${PROXY_TOL_M * 100} cm)`,
                );
              }
            }
          } catch (err) {
            fail(`${label}: collision proxy parse error: ${err.message}`);
          }
        }
      }
    } else if (collision.file && !existsSync(join(OBSTACLES_DIR, collision.file))) {
      fail(`${label}: collision file missing (${collision.file})`);
    }
  }

  // lengthBuckets: ascending, contiguous, covering [0, inf); files exist.
  const buckets = entry.lengthBuckets ?? [];
  if (buckets.length > 0) {
    const firstMin = buckets[0].minLength ?? 0;
    if (firstMin !== 0) {
      fail(`${label}: lengthBuckets must start at 0 (first minLength ${firstMin})`);
    }
    for (let i = 1; i < buckets.length; i += 1) {
      const prev = buckets[i - 1];
      const cur = buckets[i];
      const prevMax = prev.maxLength;
      const curMin = cur.minLength;
      if (prevMax === undefined) {
        fail(`${label}: lengthBuckets[${i - 1}] has no maxLength but bucket[${i}] follows (overlap)`);
      } else if (curMin === undefined || curMin !== prevMax) {
        fail(
          `${label}: lengthBuckets gap/overlap between ${prevMax} and ${curMin ?? 0} ` +
          `(buckets must be contiguous and ascending)`,
        );
      }
    }
    if (buckets[buckets.length - 1].maxLength !== undefined) {
      fail(`${label}: lengthBuckets last bucket must have no maxLength (cover to infinity)`);
    }
    for (const [i, bucket] of buckets.entries()) {
      if (!existsSync(join(OBSTACLES_DIR, bucket.file))) {
        fail(`${label}: lengthBuckets[${i}] file missing (${bucket.file})`);
      }
    }
  }

  if (!entry.license?.license || !entry.license?.source) {
    fail(`${label}: missing license/provenance`);
  }

  const fitNote = nominal ? " (nominal fit; per-instance at runtime)" : "";
  summaries.push(
    `  ${key}: fit ${entry.fit.width}x${entry.fit.height}x${entry.fit.depth} m${fitNote}, ` +
    `${model.size.toLocaleString("en-US")} B, ${countTriangles(model.json).toLocaleString("en-US")} tris, ` +
    `~${estimateTextureKb(model.json, dirname(join(OBSTACLES_DIR, entry.file)), model).toLocaleString("en-US")} KB tex` +
    (buckets.length > 0 ? `, ${buckets.length} length buckets` : ""),
  );
}

const registerRows = crossCheckRegister(registerEntries);

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
if (problems.length > 0) {
  console.error(`asset validation FAILED (${problems.length}):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}

console.log(`asset manifest summary (${registerEntries.length} entries):`);
for (const line of summaries) console.log(line);
if (summaries.length === 0) console.log("  (no authored entries yet)");
console.log(
  `asset validation OK: ${shared.ASSET_MANIFEST.props.length} props + ` +
  `${shared.ASSET_MANIFEST.obstacles.length} obstacle entries verified; ` +
  `license register cross-checked both ways (${registerRows} rows)`,
);
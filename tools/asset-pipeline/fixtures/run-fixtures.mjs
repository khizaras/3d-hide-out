/**
 * Step 2 evidence gate: demonstrate that each deliberately corrupted fixture
 * fails tools/asset-pipeline/validate.mjs (plan Step 2 — "bad hash, missing
 * LOD file, proxy bounds != AABB, missing register row, original entry with
 * a URL source must each fail").
 *
 * Each case must exit non-zero AND its failure report must contain `expect`.
 *
 * Run: node tools/asset-pipeline/fixtures/run-fixtures.mjs
 */
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const VALIDATOR = join(HERE, "..", "validate.mjs");

const cases = [
  {
    name: "bad sha256",
    expect: "sha256",
    args: [`--manifest=${join(HERE, "bad-hash.mjs")}`],
  },
  {
    name: "missing LOD file",
    expect: "lod[0] file missing",
    args: [`--manifest=${join(HERE, "missing-lod.mjs")}`],
  },
  {
    name: "proxy bounds != layout AABB",
    expect: "!= layout AABB",
    args: [
      `--manifest=${join(HERE, "proxy-bounds.mjs")}`,
      `--register=${join(HERE, "register-complete.md")}`,
    ],
  },
  {
    name: "missing register row",
    expect: "missing license register row",
    args: [
      `--manifest=${join(HERE, "proxy-bounds.mjs")}`,
      `--register=${join(HERE, "register-missing-row.md")}`,
    ],
  },
  {
    name: "original entry with URL source",
    expect: "repo:",
    args: [`--manifest=${join(HERE, "original-url-source.mjs")}`],
  },
];

let failures = 0;
for (const c of cases) {
  const res = spawnSync(process.execPath, [VALIDATOR, ...c.args], { encoding: "utf8" });
  const out = `${res.stderr ?? ""}${res.stdout ?? ""}`;
  const ok = res.status !== 0 && out.includes(c.expect);
  console.log(`${ok ? "PASS" : "FAIL"}  ${c.name} (exit ${res.status}, expected "${c.expect}")`);
  if (!ok) {
    failures += 1;
    for (const line of out.split("\n").slice(0, 8)) console.log(`      ${line}`);
  }
}
console.log(
  failures === 0
    ? `all ${cases.length} corrupted fixtures fail as expected`
    : `${failures}/${cases.length} fixture case(s) did NOT fail as expected`,
);
process.exit(failures === 0 ? 0 : 1);
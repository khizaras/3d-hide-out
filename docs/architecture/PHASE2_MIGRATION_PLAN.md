# Phase 2 File-Level Migration Plan — Authored Map Geometry + Completed Asset Pipeline

Status: PROPOSAL **rev 2** (written 2027-01-01 by the technical-director role; revised
same day against an adversarial critique — every gap fixed in place; no code changed yet).
Satisfies CLAUDE.md engineering rule 3 (no broad rewrite without a file-level migration plan).
Scope: audit Phase 2 = blueprint Phases 2+3 fused (`docs/architecture/PHOTOREAL_UPGRADE_AUDIT.md`
§9 line 356: "Military-map blockout → authored geometry (blueprint Phases 2-3)").
All line numbers and counts re-verified against the working tree at `C:\develop\3d-hide-out`
on 2027-01-01 (obstacle counts read from the built `packages/shared/dist/map.js`).

---

## 1. Goal and exit criteria (quoted)

Audit §9 line 356-358 (the work being planned):

> "Blender sources; replace obstacle *visuals* while AABBs stay authoritative;
> LODs + collision proxies per manifest; instancing for repeated dressing."

Audit §9 guiding rule (lines 287-288):

> "gameplay and protocol are frozen; every phase lands behind
> the existing test suite and adds its own capture evidence."

Blueprint Phase 2 (lines 321-323):

> "Build scale-correct blockout, interiors, routes, sightlines, collision and prop hiding zones.
> **Exit:** fun playable greybox before final art."

Blueprint Phase 3 (lines 325-327):

> "Blender-to-GLB, KTX2, Meshopt, manifests, LODs, collision proxies and first 20–30
> representative assets. **Exit:** reproducible pipeline and validated asset set."

Blueprint §13 Definition of Done (lines 349-358): build+typecheck results; relevant
unit/integration/e2e tests; screenshot/capture for visual changes; performance evidence
for renderer changes; network evidence for multiplayer changes (Phase 2 needs none —
protocol frozen); known limitations and rollback notes; no unapproved replacement of
working gameplay.

Audit §11 mitigations that constitute acceptance evidence:

> "Manifest validation reduces proxies to AABBs; e2e wall-clipping test re-run per asset batch"
> (line 393) and "capture both backends per change" (line 394).

**The wall-clipping e2e does not exist yet.** `tests/e2e/` contains only `game.spec.ts`,
`perf.spec.ts`, `soak.spec.ts`, `warehouse.spec.ts`. The nearest coverage is unit tests
(`apps/server/src/simulation.test.ts` "wall collision prevents penetration through the
warehouse wall"; `apps/client/src/game/prediction.test.ts` "is stopped by a wall taller
than the step height") which exercise AABB math only — colliders are always
layout-derived, so they cannot detect authored-visual-vs-AABB divergence. Step 4b below
**authors** the gate (new `tests/e2e/wallclip.spec.ts`) before Step 5 and Step 8 need
to re-run it (see Open Decision D12).

Concretely, Phase 2 is done when:

1. Both maps' obstacle visuals are authored/production-grade geometry (not greybox
   primitives) while the server + client colliders remain layout-AABB-authoritative
   (`prediction.ts:126-138`, server `simulation.ts`), unchanged. Coverage is defined
   against **all 15 Aabb kinds** in the `kind` union (map.ts:23-33 — wall, container,
   crate, shelf, barrel, table, vehicle, fence, pillar, dock, plant, pallet, machine,
   cabinet, pipe), each with a named source, per the coverage list in Step 8 and Open
   Decision D6.
2. A reproducible, script-driven pipeline produces single-file GLBs with KTX2 and
   Meshopt compression, from either CC0 fetches or in-repo authored sources.
3. `packages/shared/src/assetManifest.ts` carries LOD, collision-proxy, pivot, texture-memory
   and hash/version fields; `pnpm assets:validate` enforces them, including the
   proxy→AABB reduction rule (proxy bounds parsed from the proxy file and compared with
   the obstacle's layout AABB).
4. Repeated environmental dressing is instanced; obstacle classes have manifest-driven
   authored swap with procedural fallback behind the existing `?assets=glb` gate.
5. 20-30 representative assets exist and validate (blueprint Phase 3 count; NOT 24/24
   PropDef completion — that is audit Phase 4). **Counting rule (D6):** one "representative
   asset" = one validated manifest entry — a prop GLB, one obstacle template/variant GLB
   or code-authored module export, or one decal-sheet set. Batches of ~5 entries.
6. Evidence per blueprint §13: typecheck/build and the **full suite green at every
   landing** (baseline: 160 tests at Step 0 per progress.md; the count grows as Step 4
   and Step 4b add tests — "green" means the whole suite, never a frozen number),
   `pnpm assets:validate` green per asset batch, Playwright captures on **webgpu AND
   webgl2** with overlay numbers recorded, **wall-clipping e2e (the Step 4b spec) re-run
   per asset batch**, draw-call/triangle/texture-MB before/after measurements
   (CLAUDE.md rule 10), and **long-session dispose evidence** (soak re-run under
   `?assets=glb` + repeated map re-entries, Steps 5 and 9 — CLAUDE.md rule 8; audit §8
   line 280 lists long-session memory soak as a known unmeasured area).

Current measured baseline (docs/baseline/capture-report.json, F3 overlay):
depot webgpu 76 draw calls / 23,045 tris / 117 MB tex / 118 MB GPU / 60 FPS;
warehouse webgl2 196 draw calls / 42,591 tris / 167 MB tex; warehouse webgpu
280 draw calls / 25,187 tris / 180 MB tex.

**Budget derivation (rev 2 — the previous "~250 MB" was asserted without a source).**
The audit says only "KTX2 + preset-scaled residency" (line 395); no MB figure exists in
the audit or blueprint. Provisional planning cap: **texture residency ≤ 250 MB = ~1.4x
the worst measured baseline (180 MB, warehouse webgpu)**, on the reasoning that
KTX2/ETC1S or UASTC uploads typically shrink resident texture memory vs the current
1k jpg pipeline, so authored 1k-2k textures should net *down* or flat against baseline
even while richness increases; the cap is a regression fence, not a target. Open
Decision D9 sets the real per-preset targets: texture resolution / texel density per
quality preset (audit §4 finds 512 px noise blurry at 1-2 m, i.e. 1k authored textures
are the floor and 2k is affordable for hero surfaces), who owns the cap, and the
per-preset residency rule for authored assets — which must keep the existing
`perf.spec.ts` "low quality uses materially less texture memory than high" gate
(perf.spec.ts:69) passing, so authored textures must also scale with the preset.
Draw-call/triangle budget: **≤ 2x current draw calls and tris while asset richness
increases** (planning guard against the richness-vs-budget collision; Step 6 instancing
is expected to push draw calls *below* baseline); 60 FPS preserved on both backends.

---

## 2. Explicit non-goals (frozen — must not change)

Per audit §2 (lines 92-145) and CLAUDE.md:

- **Server** (`apps/server/src/*`): round model, `canTransition`, 20 Hz tick, AABB
  collision/step-up/ceiling resolution, scoring (+100/+60/+150/+200), weapon stats,
  prop HP 5 — untouched.
- **Protocol**: the 14 Zod-strict client→server messages and the filtered
  `snapshot`/`event`/`error` server→client contract; hidden prop identity stays out of
  hunter-visible state (Colyseus schema carries no positions/disguises/charges).
- **AABB authority**: `MapLayout.obstacles` (`packages/shared/src/map.ts:14-67`) remains
  the single collider source. Client-only fields (`surface`, `textureScale`, `windows`,
  `base`, `ramp`, `label`) may be consumed freely by art WITHOUT protocol change.
- **Map layouts**: `map.ts` obstacle arrays — measured 2027-01-01: coastal-depot 33
  obstacles, warehouse 109 (142 total) — Phase 2 replaces what obstacles *look like*,
  not where they are or how many there are. Note (verified, corrects an earlier claim in
  this plan's review): **all 142 obstacles already carry a unique `label`**, so the
  variant-selection design (D7) needs no map.ts edits at all — labels exist; the plan
  must define how they are consumed, not add them. Frozen layout also means: no new
  obstacles, no moved obstacles, no count changes; `label`/`windows`/`surface` value
  edits would be layout changes and need explicit approval (none are scheduled).
- **PropDef catalogue**: 24 stable ids, class→radii 0.38/0.5/0.7, footprint/height in
  metres, class-derived speeds. Only the `builder` key usage is replaceable by authored
  meshes (`props.ts` swap at line 476 already implements this).
- **Gameplay balance**, bots' capsule-equivalent colliders, quality presets, React UI
  shell (gallery route reused read-only).
- **Sky/lighting model**: the overcast-HDRI stand-in and procedural sky stay until audit
  Phase 3 / blueprint Phase 4 (see Open Decision D3).
- **Repo split question**: this plan targets `C:\develop\3d-hide-out` (the migrated
  workspace, git history carried over). `C:\develop\prop-hunt` is treated as the frozen
  pre-migration copy; its `scene.ts`/`props.ts` differ — do not cross-apply line numbers.
  (`prop-hunt`'s `map.ts` is byte-equivalent in the facts relied on here: same 141
  `o()` calls, same labels, same kind union — verified 2027-01-01.)

---

## 3. Ordered implementation steps

Each step: files, what changes, what must not change, evidence gate, risk/rollback.
Steps land in order; each is independently revertable (git commit per step).

### Step 0 — Re-baseline evidence (no code)

- Files: none (read-only).
- Run: `pnpm -r typecheck` (or repo equivalent), `pnpm -r build`, full unit/integration
  suite (baseline: 160 tests — shared 58 · client 53 · server 49, per progress.md; the
  count grows in later steps), `pnpm assets:validate`, and
  `node tools/baseline-capture/capture.cjs` for coastal-depot + warehouse on webgpu and
  webgl2. Save overlay strings to `docs/baseline/phase2/before/`.
- Gate: all green; baseline numbers recorded as the "before" for every later step.
- Risk/rollback: none (no edits). If the tree is not green at start, fix nothing here —
  record the failure and stop; Phase 2 must land behind a green suite.

### Step 1 — Manifest schema extension (shared)

- Files: `packages/shared/src/assetManifest.ts`.
- Changes:
  - Add `authoredObstacleSchema`: **keyed by Aabb `kind`** (map.ts:23-33; all 15 kinds),
    with (a) an optional `label` that, when present, must match an existing unique
    layout label and acts as a *bespoke per-instance override* (NOT the primary key —
    every obstacle has a unique label, so label-keyed entries would mean 142 manifest
    entries and defeat modularity), and (b) optional `lengthBuckets`:
    `z.array(z.object({ minLength: z.number().nonnegative().optional(),
    maxLength: z.number().positive().optional(), file: z.string().min(1),
    pivotY: z.number().optional() }))` sorted ascending, for length-heterogeneous
    classes (walls: depot perimeter hx 32.5 / warehouse shell hx 30 / partitions 1.85-10;
    a static fetched kit stretched to every length reproduces the audit D1
    "repetition visible in one frame" defect). Plus the same `file`/`fit`/`pivotY`/
    `license` fields as `authoredPropSchema` (lines 29-38); for obstacle entries
    `fit` is nominal and the loader uses per-obstacle dims (Step 5).
    Lookup order is fixed in Step 5: exact `label` override → `lengthBuckets` by the
    obstacle's long horizontal extent → kind-only entry → procedural fallback (D7).
  - Extend `assetManifestSchema` (lines 40-45) with `obstacles: z.array(...).default([])`
    so the literal at lines 54-90 keeps parsing unchanged.
  - Add OPTIONAL fields to a shared base used by both entry schemas:
    `sha256: z.string().regex(/^[0-9a-f]{64}$/).optional()`,
    `version: z.string().min(1).optional()`,
    `lod: z.array(z.object({ file: z.string().min(1), minDistance: z.number().positive(),
    triangles: z.number().int().nonnegative().optional() })).optional()`,
    `collision: z.object({ kind: z.enum(["aabb","convex-hull","trimesh"]),
    file: z.string().min(1).optional() }).optional()`,
    `memory: z.object({ format: z.enum(["ktx2-etc1s","ktx2-uastc","png","jpg"]).optional(),
    estimatedKb: z.number().nonnegative().optional() }).optional()`,
    `pivot: z.enum(["base-center","center","origin"]).optional()`.
    **rev 2 correction:** the previous draft specified `lod[].screenPercentage`
    (Unity/Babylon screen-size semantics) with no consumer — the runtime LOD is
    `THREE.LOD`, which is distance-based in world units, and Step 7's `lodConfig.ts` is
    world-unit too. `minDistance` (world units, matching `THREE.LOD.addLevel(obj, d)`
    and lodConfig) is consumed directly with no conversion layer (D14). If D14 instead
    keeps screenPercentage, a documented `screenPercentage→distance` conversion
    (viewport height, projection) must land in the same step or the field ships dead.
  - **License `source` vs `original` entries (rev 2 fix).** `assetLicenseSchema`
    (line 19) requires `source: z.string().url()`; Step 8/D2 gives authored code
    `license: "original"` with the in-repo TS path as source — a bare path fails parse
    at module load (the cascade this plan already warns about). Decision D13;
    recommendation: extend `source` to
    `z.union([z.string().url(), z.string().regex(/^repo:.+/)])` with a refine that
    `license: "original"` entries MUST use `repo:` and all others MUST use a URL.
    This is an additive schema change (existing three entries keep parsing; no URL
    becomes invalid), it keeps provenance honest, and it avoids embedding machine-
    absolute `file://` paths in a checked-in literal. It contradicts the earlier
    "zero schema change" claim — stated explicitly here so the claim is accurate.
  - Export frozen `AUTHORED_OBSTACLES` map (kind→entry; label overrides kept in a
    separate frozen map keyed by label).
- Must not change: the three existing prop entries and their parse result; license enum
  (CC0-1.0 / CC-BY-4.0 / original already covers Phase 2 provenance);
  `packages/shared/src/map.ts`, `props.ts`, `messages.ts`, `rules.ts`, `visibility.ts`.
- Evidence gate: typecheck + shared build + full test suite green (zod v4 strips unknown
  keys, so additive optional fields cannot break `ASSET_MANIFEST.parse()` at module load
  — but verify, since a module-load failure cascades into client and validate.mjs; the
  `source` union refine is the one change that CAN break a literal — demonstrate the
  corrupted-license fixture failing).
- Risk/rollback: required (non-optional) fields would break the existing literal — all
  new fields are optional by construction. Revert = single-file git revert.

### Step 2 — Validator extension (`pnpm assets:validate`)

- Files: `tools/asset-pipeline/validate.mjs` (currently 80 lines; JSON.parse-based),
  new `docs/assets/ASSET_LICENSES.md` (the license register artifact — see below).
- Changes:
  - **License register artifact (rev 2 fix).** CLAUDE.md rule 9 and audit §7 line 258
    ("no license register — blueprint §8 exists only on paper") demand a concrete
    register; none exists. Create `docs/assets/ASSET_LICENSES.md`: a table with one row
    per manifest entry (name, author, license, source URL or `repo:` path, file, date),
    seeded with the three Phase 1 props in this step. The validator gains a cross-check:
    every manifest entry has exactly one register row and vice versa (register never
    over- or under-counts). Attribution policy for non-CC0 assets (D13): any
    CC-BY-4.0 fetch must record author + license URL in the register row and be
    credited on the `?gallery=1` route label; an in-game credits screen is deferred
    (recorded limitation if first used).
  - GLB container awareness: detect `.glb` (magic `glTF` + version + length header,
    JSON chunk parse) and reuse the existing buffer/texture reference checks on the
    embedded JSON. Without this, the moment `entry.file` flips to `.glb` the validator
    silently reports "not valid JSON" or skips checks — validation must not pass on
    garbage after the format flip (this is the one existing check a GLB migration breaks).
  - New conditional checks: each `lod[].file` exists and `lod[].minDistance` values are
    positive and strictly ascending (level order); `collision.file` exists when
    `collision.kind !== "aabb"`; `sha256` matches the file digest when present;
    obstacle entries' `kind` exists in the Aabb union, `label` overrides (if any) match
    an actual layout label, and `lengthBuckets` are ascending with no gaps/overlaps
    covering [0, ∞) for the class; `fit` matches the corresponding layout AABBs in
    `map.ts` (import `packages/shared/dist/map.js`), enforcing the audit
    line 393 rule "manifest validation reduces proxies to AABBs".
  - **Proxy→AABB reduction, second half (rev 2 fix).** Audit §7 requires proxies that
    "still reduce to the same AABBs"; checking only that the proxy *file exists* is half
    the rule. The validator parses the proxy file's vertex bounds and asserts the
    reduced AABB equals the obstacle's layout AABB within tolerance (1 cm). This forces
    the D11 format decision: proxies ship as **OBJ text** (parseable with zero npm
    dependencies) for convex-hull/trimesh kinds; binary formats would need a parser and
    are out of scope for Phase 2.
  - Texture-encoding check: reject `.glb` entries whose images are plain jpg/png when
    `memory.format` claims ktx2 (guards the KTX2 claim), and record estimated texture MB.
  - Print a per-entry summary line (size, tris, est. texture KB) into the report.
- Must not change: the exit-code contract (non-zero + first-class failure report) and the
  header usage comment (still run after shared build).
- Evidence gate: `pnpm assets:validate` green against the current tree; deliberately
  corrupted fixtures (bad hash, missing LOD file, proxy bounds ≠ AABB, register row
  missing, `original` entry with a URL source) must each fail — demonstrate all in the
  step's commit message/PR notes.
- Risk/rollback: validator-only; revert = git revert (register file can stay). Watch: it
  imports `packages/shared/dist`, so it must run after Step 1's shared build — the
  existing `assets:validate` npm script already chains that.

### Step 3 — Production conversion route + tooling (blocked on Open Decisions D1, D8)

- Files: `tools/asset-pipeline/convert.mjs` (new), `tools/asset-pipeline/package.json`
  or root devDependency (per D1/D8), `tools/asset-pipeline/fetch-polyhaven.mjs` (extend).
- Changes:
  - Build the conversion tool that produces single-file `.glb` with KTX2 (UASTC or
    ETC1S per D8) + Meshopt compression, and in the same pass computes
    sha256/size/triangle count/estimated texture KB and emits or patches the Step 1
    manifest fields. Recommended implementation: `@gltf-transform/core` API
    (survey verdict: reproducible, testable under vitest, writes manifest glue in the
    same pass; CLI deferred or used only as a CI gate).
  - **jpg→KTX2 encoding is an unsurfaced dependency (rev 2 fix).** The three pilot props
    ship `.jpg` textures (verified: `wooden_military_crate`, `wine_barrel_01`,
    `dining_table` — 9 jpgs total), and encoding jpg→KTX2 in Node needs an image codec
    that `@gltf-transform/core` does not bundle. D8 decides where encoding runs:
    (a) Node with an added image-codec dependency (sharp — native binaries, heavier
    install; jimp — pure JS, slower, lower quality ceiling), or (b) the existing
    Playwright/Chromium harness (browser canvas + a WASM encoder, no new Node native
    deps, but the pipeline step becomes browser-dependent and slower). The "zero-
    dependency fallback" (hand-rolled GLB packer) still needs an answer for image
    encoding — meshoptimizer wasm covers geometry, not images. Whichever runs, the
    spike in D1/D8 must convert one real jpg texture end-to-end and show the KTX2
    claim passing Step 2's texture-encoding check.
  - Convert the three existing Poly Haven props from `.gltf`+jpg directories to `.glb`;
    flip `entry.file` in `assetManifest.ts`.
  - **Old `.gltf` directories (rev 2 fix — was deferred to a decision that did not
    exist).** D10 recommendation: keep the old directories ONLY until the converted
    batch's captures pass (they are the rollback path), then delete directory + entry
    swap + register row update in ONE commit so the register never over-counts
    (CLAUDE.md rule 9). "Delete immediately" and "keep forever" are both rejected.
  - Extend `fetch-polyhaven.mjs` with a `--convert` path so future CC0 fetches land as
    GLBs directly (reproducible pipeline, audit line 327).
- Must not change: `apps/client/src/game/assets/gltf.ts` runtime behavior for
  `.gltf` (loader must still handle both until every entry is flipped); the manifest
  `fit` values (dimensions are gameplay-load-bearing).
- Evidence gate: `pnpm assets:validate` green on converted GLBs; gallery capture
  (`?gallery=1`) on webgpu AND webgl2 showing the three props with no visible material
  regression vs Step 0; texture-MB overlay comparison (KTX2 must not increase residency;
  if the browser lacks all compression extensions the transcoder falls back to RGBA —
  record the extension situation per backend, CLAUDE.md rule 10).
- Proven required, not assumed: Meshopt output must be demonstrated (decode works on
  both backends — MeshoptDecoder is CPU-side WASM, verified renderer-agnostic in
  three 0.188.0), because no Phase 1 asset actually used Meshopt.
- Risk/rollback: conversion is offline + additive; rollback = flip `entry.file` back to
  the `.gltf` path (old artifacts kept until the batch's captures pass, per D10).
  Dependency install (per D1/D8) is pinned in the lockfile; if pnpm install
  misbehaves on this machine, fall back to the hand-rolled GLB packer + meshoptimizer
  wasm (survey option c) — but note the image-encoding question above still needs an
  answer under any route.

### Step 4 — Loader hardening (`gltf.ts`)

- Files: `apps/client/src/game/assets/gltf.ts` (141 lines — rev 2 correction: the
  previous draft said 142).
- Changes:
  - Fix the latent loader-ordering bug: `getLoader()` (lines 34-49) caches the
    GLTFLoader on first call; if called while `getActiveRenderer()` is still null the
    cached loader has NO KTX2 configuration and later KTX2 textures throw
    "KTX2Loader: Missing initialization with .detectSupport(renderer)". Do not cache
    until a renderer exists (or re-detect per load). Latent today (swaps run after
    renderer init), likely to fire with Step 5's map-load-time obstacle streaming.
  - Generalize `fitToManifest`/`loadTemplate` so obstacle templates can fit to
    per-obstacle dims (Step 5), keeping the existing prop path byte-identical.
  - **Harden the texture sweep (rev 2 fix).** `disposeAuthoredAssets()` (lines
    123-141) finds textures only via `Object.values(mat)` on mesh materials — it misses
    textures held in `material.userData`, in node/uniform structures (relevant if
    authored content ever ships TSL/node materials on WebGPU), and anything a template
    stashes for later. Replace the scan with an explicit registry: `loadTemplate` and
    the new obstacle loader record every `Texture` they hand out into a
    `trackedTextures: Set<Texture>` during fit/prepare; dispose walks that set (plus
    the existing material sweep). This is verified against the actual authored material
    set, not assumed — the Step 5 long-session gate (below) is the proof.
- Must not change: `authoredAssetsEnabled()` gate semantics (lines 27-30);
  `swapInAuthoredProp` behavior for props (props.ts:476 call site unchanged); the
  fail-safe cache eviction pattern (lines 91-95).
- Evidence gate: typecheck + full test suite (count is now baseline + whatever vitest
  case is added — see next bullet); gallery + `?assets=glb` depot capture on
  both backends identical to Step 3 (no regression); a unit-style manual check that a
  pre-init `getLoader()` call no longer poisons the cache (or add a vitest case in
  `apps/client/src/game/` if the module can be exercised headless — `authoredAssetsEnabled()`
  must keep returning false without `window`, preserving the byte-identical default path).
- Risk/rollback: single-file change; revert = git revert.

### Step 4b — Author the wall-clipping e2e gate (rev 2 — new step; the gate did not exist)

- Files: new `tests/e2e/wallclip.spec.ts`; Playwright config unchanged.
- Why: audit line 393 and Steps 5/8 require "wall-clipping e2e re-run per asset batch",
  but `tests/e2e/` has only game/perf/soak/warehouse specs and the unit collision tests
  (simulation.test.ts:29, prediction.test.ts:188) exercise AABB math that cannot see
  authored-visual divergence. D12 decides new-spec-vs-repurpose; recommendation is the
  new spec (the unit tests assert collider math that does not change; repurposing them
  would conflate two different failure modes).
- Design (executable today, extended by Step 5):
  - Run twice per execution: default URL and `?assets=glb&forceWebGL=1` (CI convention
    per audit §6 — headless WebGPU is SwiftShader; keep `?forceWebGL=1`).
  - **Phase A — collider behavior parity (works pre-Step 5):** join a room, drive a prop
    into the warehouse wall at sprint for N seconds (same integration pattern as the
    unit tests, but in-browser), sample positions; assert no penetration deeper than
    capsule radius + 5 cm beyond the wall face, and assert penetration numbers match
    between the default and `?assets=glb` runs within epsilon (colliders are
    layout-derived, so any divergence means the seam broke collider construction).
  - **Phase B — visual-vs-AABB divergence (activates from Step 5, using the
    `userData.aabb` tags Step 5 adds):** in `page.evaluate`, traverse tagged obstacle
    groups; for each solid obstacle with an authored child, compute the child's world
    bounding box and report divergence vs the layout AABB. Hard assert: the authored
    visual must not *undershoot* the AABB on solid faces by more than 5 cm (mesh
    smaller than collider = the player visibly clips through the wall — the exact
    defect class this gate exists for). Overshoot/overhang is allowed (the invariant
    permits it) but is recorded in the report for capture review.
  - The spec prints a per-batch report (worst divergence, penetration deltas) that is
    saved with the Step 8 batch evidence.
- Must not change: existing specs; server; protocol.
- Evidence gate: the spec passes on the default path (Phase A) before Step 5 lands;
  Phase B is skipped-with-warning while no authored obstacles are tagged (so the gate
  is green-but-inert until Step 5, then live). A deliberately shrunk fixture mesh must
  fail Phase B — demonstrate in the commit notes.
- Risk/rollback: additive spec; revert = delete the file.

### Step 5 — Obstacle authored-visual swap seam

- Files: `apps/client/src/game/assets/gltf.ts`, `apps/client/src/game/scene.ts`,
  `apps/client/src/game/scene.ts` `buildOverhang` signature (see below),
  `apps/client/src/ui/GalleryScreen.tsx` (idempotency check only).
- Changes:
  - `gltf.ts`: add `obstacleTemplateCache` + `loadObstacleTemplate(key, entry)` (copy
    the loadTemplate pattern incl. failed-load eviction and the Step 4 texture
    registry); add `swapInAuthoredObstacle(group, ob)` gated on `authoredAssetsEnabled()`.
    **Template selection (rev 2 fix — was `ob.label ?? ob.kind`, which with 142 unique
    labels implies 142 entries; D7):** resolve in fixed order — (1) bespoke
    `AUTHORED_OBSTACLE_LABELS[ob.label]` override; (2) for kinds with `lengthBuckets`,
    bucket by the obstacle's long horizontal extent (`max(hx*2, hz*2)`), longest
    matching bucket wins; (3) kind-only `AUTHORED_OBSTACLES[ob.kind]`; (4) no entry ⇒
    procedural fallback, no warning noise (absence is normal in early batches).
  - **Fitting honours `base` and `ramp` (rev 2 fix).** Deriving fit from
    `(hx*2, height, hz*2)` alone is wrong for the two special obstacle shapes:
    (a) overhangs — `wh-corridor-bridge` sits at `base: 2.0` (map.ts:391; the only
    obstacle with `base` in either map) — the template must be fitted so the deck spans
    `base..height` with legs filling `0..base` (the `fit` box is
    `hx*2 x (height-base) x hz*2` positioned at `base`, plus a legs sub-fit, or the
    manifest entry carries `pivotY: base` and a deck-only template); (b) ramps — the
    `ramp` field is consumed by the shared resolver and `prediction.ts:397` /
    `simulation.ts:61` default it to false; **no obstacle in either map currently sets
    `ramp: true`** (verified), so the Phase 2 rule is: a `ramp` obstacle keeps its
    procedural wedge visual until a wedge template exists — recorded as a limitation,
    and the seam must not silently box-fit a future ramp.
  - **Per-instance art fields are consumed, not dropped (rev 2 fix).** Walls carry
    per-instance `windows` (map.ts:60-66; the four warehouse shell walls carry six
    clerestory openings each, map.ts:205-212), `color`, `accent`, `surface`,
    `textureScale`, carved by the procedural builder (scene.ts window/mullion path,
    ~280-298). One static GLB per kind cannot reproduce them. Policy:
    (a) `wall` is a code-authored parametric module (Step 8, D2 route (d)) that consumes
    `windows`/`color`/`accent`/`surface`/`textureScale` per instance — this is exactly
    why walls are code-authored and not fetched; (b) rigid-silhouette GLB templates
    (crate, barrel, pallet, shelf, container, machine, cabinet, plant, table, dock,
    pipe, fence, pillar, vehicle) apply per-instance `color`/`accent` as a cloned
    material tint so instances keep their layout identity; (c) an evidence check
    (below) explicitly verifies window preservation and tint variation.
  - `scene.ts`: one choke point at the obstacle loop (lines 881-887) — build the group,
    call `swapInAuthoredObstacle(g, ob)` fire-and-forget, then add. **rev 2 correction —
    the "must not change" list previously hid a signature change:** `buildOverhang(ob,
    ctx, parent): void` (scene.ts:308-325) adds to `parent` itself and returns nothing,
    so a uniform choke point requires either (preferred) refactoring it to
    `buildOverhang(ob, ctx): Group` with the caller doing `group.add(...)` (3-line diff,
    behaviour-identical), or wrapping the overhang branch in a temp group before the
    swap and re-parenting after. The refactor is part of this step; the previous
    "buildObstacle/buildOverhang path unchanged" claim is amended accordingly. Also tag
    each obstacle group with `g.userData.aabb = ob` (and `g.name = ob.label`) for
    debug/selection pairing and for Step 4b Phase B. Do NOT insert inside
    `buildObstacle`'s kind switch (366-663) — that would need the seam 15 times.
  - **Shadow handling reconciled with Step 6 (rev 2 fix).** Two mechanisms must not
    both fire on one obstacle: (a) classes on the Step 6 instanced path get the single
    instanced shadow disc and never reach the per-obstacle swap; (b) classes on the
    per-obstacle path keep their contact-shadow plane — since the child-replacement
    pattern deletes group children, `swapInAuthoredObstacle` re-adds the per-obstacle
    disc after the authored child is added (or, if a manifest entry later declares the
    authored asset carries its own ground contact, skips the re-add — that flag is not
    in Phase 2 scope; unconditional re-add is the rule). Step 6's pre-pass decides the
    path (see its claim mechanism) so the two are mutually exclusive by construction.
  - Extend `disposeAuthoredAssets()` (gltf.ts:123-141 + Step 4 registry) to cover the
    obstacle cache and all tracked textures, idempotently across both callers (scene
    dispose at scene.ts:1160 and GalleryScreen.tsx teardown at ~199).
- Must not change: `prediction.ts:126-138` collider construction (nothing in scene.ts or
  gltf.ts may write back into colliders — invariant: an authored mesh may overhang/undercut
  its AABB visually, colliders never derive from meshes); the procedural default path
  (no `?assets=glb` ⇒ byte-identical); MapLayout/PropDef schemas; `buildObstacle`'s
  per-kind visuals except the `buildOverhang` signature refactor above.
- Evidence gate: typecheck + build + full suite; **wall-clipping e2e (Step 4b spec)
  re-run** (audit line 393) with at least one swapped class active — Phase A parity and
  Phase B divergence report both recorded; depot + warehouse captures on webgpu AND
  webgl2 with overlay numbers; **close-range** in-map capture of swapped obstacles
  (fixes Phase 1 limitation #6, audit lines 353-354 — reuse the gallery route and/or a
  capture-script camera tweak); **window-preservation check**: warehouse clerestory
  capture shows all six openings per shell wall with correct sill/height (rev 2 — no
  prior gate caught per-instance field loss); **tint check**: two same-kind obstacles
  with different layout colors render distinctly; **long-session dispose (rev 2 fix —
  a single unload cycle is not a long session)**: re-run the `soak.spec.ts` join/leave
  pattern under `?assets=glb` (≥3 cycles, heap-bounded, zero page errors) plus repeated
  map re-entries (depot→warehouse→depot across rematches) asserting the overlay texture
  MB / GPU mem returns to pre-load values and obstacle-template count in
  `trackedTextures` does not accumulate (CLAUDE.md rule 8; audit §8 line 280 lists
  long-session memory as unmeasured).
- Risk/rollback: the swap is behind `?assets=glb`; default path untouched, so rollback =
  drop the flag. Ordering note for dispose: map dispose's traverse (scene.ts:1134-1139)
  disposes cloned authored geometry first; `disposeAuthoredAssets` (called at 1160,
  AFTER the traverse) must keep running last because it is the only path that frees the
  templates' materials — do not reorder.

### Step 6 — Cross-obstacle instancing + instanced contact shadows

- Files: `apps/client/src/game/scene.ts`.
- Changes:
  - Pre-pass before the obstacle loop (after the floor block ends, line 879): bucket
    single-silhouette repeated classes and emit one `makeInstanced` (lines 104-115) per
    (geometry-key × material-key) with per-instance Matrix4 from `ob.x/ob.z` and scale.
    Measured counts (rev 2 correction — the previous "~20 crates" was wrong): warehouse
    carries **14 crates, 23 shelves, 10 barrels, 11 pallets**; depot carries 6 crates,
    3 barrels, 3 shelves. Classes with an authored swap active (Step 5) or no instanced
    silhouette fall back to the per-obstacle path.
  - **Claim mechanism (rev 2 fix — Step 5/6 interaction was unspecified).** The pre-pass
    computes a `claimed: Set<string>` of obstacle labels that go down the instanced
    path (bucket-eligible ∧ no Step 5 manifest entry for that kind ∧ no label override).
    The 881-887 loop starts with `if (claimed.has(ob.label!)) continue;` for the
    pre-pass-built instances; `swapInAuthoredObstacle` therefore only ever fires for
    unclaimed obstacles, and the two steps cannot double-handle one obstacle. The
    decision lives in one typed function (`resolveObstaclePath(ob)`) so Step 5 and Step 6
    read the same source of truth.
  - Convert the per-obstacle contact shadow (scene.ts:661 → `makeContactShadow`,
    materials.ts:842-849, which allocates a NEW PlaneGeometry per obstacle — verified)
    into ONE instanced unit disc scaled per instance **for claimed classes only**;
    unclaimed/per-obstacle-path classes keep their individual discs (Step 5's re-add
    rule), so shadows are neither doubled nor missing (rev 2 reconciliation).
  - Convert remaining repeated dressing to `makeInstanced`: clerestory panes/sills
    (955-965), pendant cords/shades/bulbs/glow (978-1001). Already instanced, no work:
    roof panels, trusses, fittings, hazard stripes, deck ribs/posts, lamp poles, grass,
    debris.
  - Instanced geometry comes from the same `GeometryCache` (lines 26-75) so
    `cachedGeometries()` (63) and dispose (1131-1161, `InstancedMesh.dispose()` at 1135)
    keep working.
- Must not change: collider construction; interior/dressing placement logic (seeded rng
  1004, `isFree` 1005-1006); quality-preset behavior; the Step 5 seam (this step only
  decides which obstacles bypass it).
- Evidence gate: typecheck + build + full suite; wall-clipping e2e re-run; warehouse +
  depot captures on both backends with overlay numbers; shadow-presence QA (instanced
  classes show exactly one disc; swapped classes show their re-added disc);
  **draw-call budget measured before/after** — expected direction: warehouse webgpu
  280 draw calls must drop or hold while tris stay ≤ 2x baseline; frustum-culling
  caveat measured, not hand-waved (one bounding sphere per InstancedMesh makes culling
  all-or-nothing; on a 64 m map most batches stay on-screen anyway — CLAUDE.md rule 10
  says measure before claiming the win).
- Risk/rollback: instancing changes visual batching, not gameplay; the per-class flag
  (const map in scene.ts) plus the `claimed` set let any class fall back to the
  per-obstacle path if a capture shows a defect. Full rollback = git revert of the step.

### Step 7 — LOD + detail culling + quality-layer toggles

- Files: `apps/client/src/game/scene.ts`, new typed config for LOD distances
  (e.g. `apps/client/src/game/lodConfig.ts` — rule values in typed config per CLAUDE.md;
  NOT client-side gameplay authority, purely visual).
- Changes:
  - `GeometryCache.boxGeo/cylGeo` (lines 31-50): expose the existing-but-unused
    `seg`/detail parameter folded into the cache key (cylGeo already accepts seg=24;
    addBox/addCyl at 77-93 never expose it) so far-LOD variants request lower counts;
    `scaleBoxUVs` stays dimension-based so UV tiling is unaffected.
  - Wrap obstacle groups in `THREE.LOD` with two levels: full `buildObstacle` output and
    a simplified build with detail flags off. First things dropped at distance: window
    mullions (289-294), container rivets (412-426) and vent slats (427-439), machine
    louvres (574-582), cabinet seams/handles (602-620), pipe hangers (636-643).
    Distances from the typed config, never magic numbers inline.
  - **Manifest LOD consumption (rev 2 fix — was dead schema).** Authored GLB LOD chains
    ship as `lod[]` entries with `minDistance` in world units (Step 1/D14); the loader
    passes each `minDistance` straight to `THREE.LOD.addLevel(obj, distance)` and
    `lodConfig.ts` uses the same world-unit convention, so no screenPercentage→distance
    conversion layer exists. Built-in (procedural) obstacles use the two-level built-in
    from lodConfig only; manifest `lod` is live metadata only where authored GLB LOD
    chains ship.
  - Extend the existing quality-preset subscription (1102-1105) to toggle whole
    dressing layers: grass (1024-1037), dust Points (1080-1100), pendant SpotLights
    (991-994), volumetric cones (936-945), puddle ripple animation (1110-1116).
    **rev 2 flag:** these five toggles exceed audit Phase 2's four-item list — they are
    a declared extension (needed so authored richness stays inside the perf budget at
    low presets); if the user rejects the extension, the toggles drop and the layer
    contents stay always-on (recorded in Step 9).
- Must not change: collider spans (LOD is visual-only; `prediction.ts` untouched);
  quality-preset semantics beyond adding layer toggles; protocol.
- Evidence gate: typecheck + build + full suite; performance evidence per CLAUDE.md
  rule 10 — frame-time p50/p95 and draw-call comparison at a fixed camera distance set
  (near/mid/far) on both backends, recorded next to Step 0 numbers; captures at all three
  distances per map per backend; the `perf.spec.ts` low-vs-high texture-memory gate
  (perf.spec.ts:69) still green with authored assets loaded (ties to D9).
- Risk/rollback: LOD pop-in is the visible failure mode — capture at threshold distances
  on both backends; rollback = set both LOD levels to the full build via config (one
  line), no code revert needed.

### Step 8 — Authored content production: modular facility systems + CC0 dressing

- Files: new in-repo TS source modules (authoring route per Open Decision D2 —
  recommendation: hybrid route (d), code-author the modular systems in three.js
  reusing `materials.ts` PBR generator + `GeometryCache` + `makeInstanced`; export via
  GLTFExporter only where GLB shipping is required), extended
  `tools/asset-pipeline/fetch-polyhaven.mjs` for individual CC0 dressing props,
  `packages/shared/src/assetManifest.ts` (new entries),
  `apps/client/public/assets/` (runtime artifacts only),
  `docs/assets/ASSET_LICENSES.md` (the Step 2 register — every new entry gets a row).
- Changes:
  - **Coverage list (rev 2 fix — exit criterion 1 was not enumerated; D6 proposes the
    allocation below for approval).** All 15 kinds, each with a named source:
    | kind | source | notes |
    |---|---|---|
    | wall | code-authored parametric module, length buckets (Step 1 `lengthBuckets`) + trim + decal breaks | consumes `windows`/`color`/`accent`/`surface`; the audit D1 defect fix |
    | container | code-authored parametric (corrugated material) or CC0 fetch | 6 instances; silhouette is rigid |
    | crate | CC0 fetch (pilot crate exists) + 1 authored variant | 20 instances |
    | barrel | CC0 fetch (pilot barrel exists) | 13 instances |
    | pallet | code-authored (slats are parametric) | 11 instances, all warehouse |
    | shelf | code-authored rack module (bays are parametric) | 26 instances; strongest anti-tiling win |
    | table | CC0 fetch (pilot table exists) | 5 instances |
    | vehicle | CC0 fetch | 1 instance (yard van) |
    | fence | code-authored parametric (posts + rails) | 2 instances |
    | pillar | code-authored parametric | 9 instances |
    | dock | code-authored (platform + the overhang deck/legs fit rule) | 3 instances incl. `wh-corridor-bridge` |
    | plant | CC0 fetch (foliage) or authored | 3 instances |
    | machine | code-authored parametric (louvres/panels) | 3 instances |
    | cabinet | CC0 fetch (lockers) or authored | 7 instances |
    | pipe | code-authored parametric run (hangers instanced) | 2 instances |
    Kinds absent from one map keep their entry for the other; a kind with zero authored
    source by exit time is recorded as an explicit limitation, not silently skipped.
  - Author the modular facility systems that fix the documented defect (audit §4:
    512 px noise tiling, whole-wall repetition visible in one frame): wall runs with
    2-3 length-aware variants wired through the Step 1 `lengthBuckets` schema and the
    Step 5 bucket lookup (rev 2 fix — the variants were promised but the manifest had no
    key for them), plus trim pieces, catwalk segments, pipe runs, signage as decal
    planes with CanvasTexture stencil graphics. Per-length module repetition and decal
    breaks are the anti-tiling mechanism a static fetched kit cannot provide.
  - Fetch individual CC0 Poly Haven props for dressing (pipes, valves, lockers, extra
    crate variants) through the existing scripted pattern with pinned URLs; each entry
    validated against catalogue/layout dimensions, given a manifest entry, and logged in
    `docs/assets/ASSET_LICENSES.md` (CLAUDE.md rule 9).
  - Work in batches of ~5 validated manifest entries (the Step 1 counting rule) toward
    the 20-30 representative-asset exit (blueprint line 326). Each batch: convert via
    Step 3 tooling → manifest entries → `pnpm assets:validate` → **wall-clipping e2e
    (Step 4b spec)** → captures (gallery + in-map close-range) on both backends →
    visual-qa pass via `?gallery=1` (style coherence check: fetched props vs
    code-authored modules must share a weathering language).
  - **Scope boundary with audit Phase 3 (rev 2 fix — the overlap was unstated).** This
    step ships the *minimum* trim/decal/dressing needed to fix the two documented
    defects (wall repetition; 512 px noise). What remains for audit Phase 3
    (line 360-362) and must NOT be double-counted here: the full trim-sheet program
    across all surfaces, zone-by-zone dressing density passes, sky/HDRI replacement
    (D3), and baked lightmaps. Step 9 records this split explicitly.
- Must not change: map layouts and obstacle counts (visual richness comes from variants,
  decals and dressing density within existing AABBs); PropDef ids/dimensions; protocol.
- Evidence gate per batch: assets:validate green; wall-clipping e2e green; captures both
  backends with overlay numbers within the Step 1 budgets; tiling no longer reads as
  repetition at 1-2 m in a visual-qa pass; register rows present for every new file.
- Risk/rollback: batches are additive manifest entries; a rejected batch is removed from
  the manifest + public/assets and the validator (incl. the register cross-check) proves
  the removal. The `?assets=glb` gate means the default procedural path is never
  affected.
- Dependency: this step is gated on D1 (conversion tooling), D2 (authoring route), D6
  (coverage list), D7 (variant selection), D8 (KTX2 policy/encoder), D13 (register).

### Step 9 — Phase close-out

- Files: `docs/architecture/PHOTOREAL_UPGRADE_AUDIT.md` (add "Phase 2 status: COMPLETE"
  subsection mirroring the Phase 1 format at line 318, incl. recorded limitations and
  rollback notes), `docs/baseline/phase2/` (final captures + capture-report.json),
  `progress.md`, `docs/assets/ASSET_LICENSES.md` (final).
- Changes: record per blueprint §13: build/typecheck/test results (suite counts as of
  close-out), per-batch validator and wall-clipping-e2e results, both-backend captures
  with overlay numbers, performance evidence (Step 6/7 measurements), long-session
  dispose evidence (Step 5 soak/re-entry results), known limitations (e.g. LOD two-level
  only; ramp obstacles keep procedural visuals; Blender sources absent if D2 resolves to
  route (d) — reproducibility then rests on in-repo TS sources; overcast-HDRI stand-in
  inherited from Phase 1; kinds left procedural if D6 coverage slipped), the audit
  Phase 3 remainder list (Step 8 scope boundary), rollback notes (the `?assets=glb`
  flag reverts the whole visual layer), and **the D5 default-flip decision record**
  (rev 2 — without it, Phase 2 could "complete" with the shipping game still fully
  procedural: either the flag flips to default in this step's evidence window or the
  deferral is recorded with a named trigger).
- Gate: document reviewed against the §1 checklist in §1 of this file; every criterion
  either met or recorded as an explicit limitation.

---

## 4. Asset-pipeline completion (design summary)

- **Manifest zod schema extension** — Step 1. Optional-only additions
  (`sha256`, `version`, `lod[]` with world-unit `minDistance` per D14, `collision`,
  `memory`, `pivot`) on a shared base for prop and obstacle entries; obstacle entries
  keyed by kind with optional label overrides and `lengthBuckets`; `obstacles` array
  defaulted so the existing literal and `validate.mjs` keep working until they opt in;
  license `source` gains a `repo:` alternative for `original` entries (D13 — a small,
  stated schema change, not "zero schema change"). zod v4 strips unknown keys — the
  schema and the generator (Step 3) MUST be versioned together or pipeline-emitted
  fields are silently dropped at `ASSET_MANIFEST.parse()`.
- **GLB/KTX2/Meshopt production route** — Step 3, pending D1/D8. Recommendation from the
  survey: `@gltf-transform/core` API invoked from `tools/asset-pipeline/convert.mjs`
  (programmatic per-asset policy, sha256 + manifest emission in the same pass, vitest
  testable, lockfile-pinnable), with the CLI optionally as a CI validation gate only.
  KTX2 detectSupport verified working on BOTH backends in three 0.188.0 (WebGPU
  `hasFeature('texture-compression-*')`; WebGL fallback maps to GL extensions and uploads
  via `compressedTexSubImage2D`; transcoder is worker-side and backend-independent).
  MeshoptDecoder is CPU-side WASM, renderer-agnostic; `setMeshoptDecoder` already wired.
  **Unresolved dependency:** jpg→KTX2 *encoding* needs an image codec that
  gltf-transform does not bundle — D8 decides Node+codec vs the Playwright/Chromium
  harness; the fallback route needs the same answer.
- **validate.mjs extension** — Step 2: GLB container parser, conditional checks for all
  new fields, obstacle fit↔layout-AABB consistency AND proxy-bounds→AABB reduction
  (OBJ-text proxies, D11), length-bucket coverage checks, and the
  `docs/assets/ASSET_LICENSES.md` register cross-check ("proxies reduce to AABBs" rule
  enforced in both directions; texture-encoding honesty check).
- **License register** — concrete artifact: `docs/assets/ASSET_LICENSES.md`, created in
  Step 2, one row per manifest entry, validator-enforced both ways. Every entry carries
  a manifest `license` block (existing enum covers CC0-1.0 / CC-BY-4.0 / original);
  CC0 fetches keep pinned source URLs; authored code gets `original` with a `repo:`
  source (D13). CC-BY-4.0 attribution policy: register row + gallery-route credit;
  in-game credits screen deferred. Removed artifacts are deleted alongside their entries
  and register rows so the register never over-counts (CLAUDE.md rule 9).

---

## 5. Map-visual swap design (summary)

- **Manifest-driven, kind-keyed with buckets and label overrides, flag-gated**:
  `AUTHORED_OBSTACLES[kind]` / `lengthBuckets` / `AUTHORED_OBSTACLE_LABELS[label]`
  resolved in that order (D7); all 142 obstacles already carry unique labels, so label
  overrides are opt-in bespoke art, never the primary key. Enabled only under the
  existing `?assets=glb` (`authoredAssetsEnabled()`, gltf.ts:27-30); default procedural
  path byte-identical. **When the flag becomes the shipped default is Open Decision D5**
  (all exit criteria run with it on; Step 9 records the flip or an explicit deferral).
- **Procedural fallback**: fire-and-forget swap; the built procedural group remains in
  the scene until the template resolves, and stays on load failure (gltf.ts:117-119
  pattern, with warning).
- **Choke point with a stated signature change**: scene.ts:881-887 covers both branches;
  `buildOverhang` (scene.ts:308) is refactored to return its Group (3-line diff) so the
  seam can hold the overhang branch too; `userData.aabb` tagging enables debug pairing
  and the Step 4b Phase B divergence check; overhang templates fit `base..height` (+legs)
  and ramp obstacles keep procedural visuals in Phase 2 (none exist today).
- **AABB authority invariant**: colliders are built from layout data in
  `prediction.ts:126-138` (client) and the shared resolver (server); no visual code path
  writes back into collider construction.
- **Instancing**: cross-obstacle batches for repeated single-silhouette classes via a
  `claimed` set decided by one `resolveObstaclePath(ob)` function shared with the swap
  seam (mutually exclusive per obstacle); instanced contact-shadow disc covers claimed
  classes only, per-obstacle re-added discs cover the rest — never both, never neither.
- **Dispose on map unload**: chain already exists end-to-end (Runtime.dispose
  runtime.ts:1238 → scene.ts dispose 1131-1161 → disposeAuthoredAssets 1160 →
  gltf.ts:123-141); Step 4 replaces the `Object.values(mat)` texture scan with an
  explicit tracked-texture registry (catches userData/uniform-held textures), Step 5
  extends it to the obstacle cache and keeps `disposeAuthoredAssets` AFTER the traverse.
  Idempotent across scene dispose and GalleryScreen.tsx teardown (~199). Long-session
  proof = soak under `?assets=glb` + repeated map re-entries (Step 5 gate), not a single
  unload cycle.
- **Draw-call budget plan**: before = Step 0 overlay numbers (76-280 draw calls,
  23-43k tris, 117-180 MB tex); after = same captures per map per backend; acceptance =
  richness up, draw calls ≤ 2x baseline (expected to DROP from Step 6 instancing),
  texture MB ≤ the D9-set cap (provisionally ~250 MB, derived in §1) with KTX2
  residency measured on both backends and the perf.spec.ts low-vs-high preset gate
  staying green.

---

## 6. OPEN DECISIONS (not decided here — need user approval)

- **D1 — Conversion tooling / new npm dependencies** (audit §10-C: "Approval required
  before any `pnpm add`"). Recommendation: `@gltf-transform/core` (+ needed extensions)
  as a devDependency in `tools/asset-pipeline`, version-pinned in the lockfile; avoid
  `@gltf-transform/cli` in the critical path (sharp native binaries, CLI flag churn).
  Fallback if install problems: hand-rolled GLB packer + meshoptimizer wasm (higher
  maintenance, same output contract) — note meshoptimizer is itself a dependency, and
  neither route answers image encoding (D8). Evidence that would settle it: a spike
  converting ONE existing prop to `.glb` + KTX2 + Meshopt that (a) passes the extended
  validator, (b) renders identically in the gallery on both backends, and
  (c) `pnpm install` is clean on this machine (sharp/platform binaries).
- **D2 — Authoring route** (audit §10-B). Recommendation: hybrid route (d) —
  code-author the modular facility systems in-repo TS (git-diffable, CI-reproducible
  without Blender; directly attacks the documented wall-tiling defect via per-length
  variants + decal breaks; the only route that consumes per-instance `windows`),
  extend the Poly Haven fetch pattern for CC0 dressing props,
  and defer the Blender install (~300 MB+, no .blend diffing) to Phase 4 where
  characters/organic assets justify it. Note the recorded consequence: if route (d) is
  approved, "Blender sources" in audit line 357 is satisfied by in-repo TS sources as
  the source of truth — the audit status line must say so explicitly. Evidence that
  would settle it: (1) headless-export spike — GLTFExporter produces a valid GLB from a
  scripted modular wall under Node 26 or inside the existing Playwright Chromium harness
  (GLTFExporter touches `document.createElement('canvas')`/Blob/FileReader — the harness
  path is the safe default); (2) one-asset-batch prototype — a wall run (3 variants +
  trim + one decal) captured on both backends, judged against the quality bar; if it
  fails for facility geometry specifically, re-evaluate route (a) Blender with a measured
  bpy-scripting cost estimate.
- **D3 — HDRI replacement timing.** The overcast stand-in (`public/hdri/coastal-depot.hdr`,
  Phase 1 limitation) is scheduled for audit Phase 3 / blueprint Phase 4 (sky model),
  NOT Phase 2. Recommendation: keep it; Phase 2 inherits it as a recorded limitation.
  Evidence that would reopen it: a sun-matched sky capture compared against the current
  overcast IBL on both backends showing a lighting-coherence problem that authored
  geometry cannot hide.
- **D4 — Repo canonicality.** `C:\develop\3d-hide-out` and `C:\develop\prop-hunt`
  contain divergent `scene.ts`/`props.ts` (survey-confirmed; their `map.ts` facts agree
  per §2). This plan assumes `3d-hide-out` is canonical (audit §10-A recommendation,
  already executed per the Phase 1 status line). Recommendation: confirm `prop-hunt` is
  frozen/archive-only so line numbers and later steps are never applied to the wrong
  tree. Evidence: a diff summary committed to docs, or simply the user's confirmation.
- **D5 — When `?assets=glb` becomes the shipped default (rev 2 — new).** Every Phase 2
  exit criterion is defined with the flag on; no step flips the default, so Phase 2
  could "complete" with the shipping game still fully procedural. Options: (a) flip the
  default at Phase 2 close-out once Step 5's long-session + both-backend evidence is in
  (recommended — the flag then becomes a rollback, not a feature switch); (b) keep the
  flag through Phase 3 and decide at the Phase 3 gate; (c) keep it permanently opt-in
  (rejected: the phase's purpose is authored visuals shipping). Decision owner: user.
- **D6 — Authored-visual coverage list and asset counting (rev 2 — new).** Which of the
  15 kinds must receive authored visuals for exit, and the counting rule for
  "20-30 representative assets". Recommendation: the Step 8 coverage table (every kind
  sourced: code-authored for wall/pallet/shelf/fence/pillar/dock/machine/pipe/container,
  CC0 fetch for crate/barrel/table/vehicle/plant/cabinet), counting rule = one validated
  manifest entry per asset (prop GLB, obstacle template/variant, or decal set), batches
  of ~5.
- **D7 — Variant-selection mechanism for length-heterogeneous classes (rev 2 — new).**
  Options: (a) manifest `lengthBuckets` + runtime bucketing by long-axis extent, with
  label overrides for bespoke instances (recommended — needs no map.ts change since all
  142 obstacles already have unique labels; the frozen-layout non-goal is untouched);
  (b) add per-instance manifest labels only (rejected: 142 entries, no anti-tiling);
  (c) per-instance material/decal variation only (rejected alone: stretching one mesh
  reproduces audit D1). Confirm that reading `label` as a lookup key (not editing it)
  is not a "layout change" under §2 — it is not; no map.ts edit is scheduled.
- **D8 — KTX2 format policy and encoder location (rev 2 — new).** (a) UASTC vs ETC1S:
  recommendation ETC1S for dressing/repeated props (smallest residency, fits the ≤2x
  draw/tris + texture caps), UASTC for hero surfaces only if measured residency allows;
  (b) where jpg→KTX2 encoding runs: Node with an image codec (sharp — native binaries,
  fast, heavier install; jimp — pure JS, slower) vs the Playwright/Chromium harness
  (no new Node native deps, browser-dependent pipeline). This materially changes D1's
  dependency approval; the D1 spike must exercise the chosen encoder on one real jpg.
- **D9 — Texture resolution targets and budget ownership (rev 2 — new).** The ~250 MB
  cap is a derived planning fence (§1), not an audit number. Needed: target texture
  resolution / texel density per asset class per quality preset (audit §4: 512 px reads
  blurry at 1-2 m ⇒ 1k floor, 2k affordable for hero surfaces), the per-preset
  residency rule that keeps `perf.spec.ts:69` low-vs-high green with authored assets,
  and who owns the cap when a batch overruns (recommend: validator prints estimated MB
  per entry; batch gate fails on cap breach; user approves exceptions).
- **D10 — Fate of the old `.gltf` artifact directories after Step 3 (rev 2 — new).**
  Recommendation: keep until the converted batch's both-backend captures pass, then
  delete directory + flip `entry.file` + update the register row in one commit (register
  never over-counts). Confirm or override.
- **D11 — Collision-proxy consumers and format (rev 2 — new).** The schema admits
  convex-hull/trimesh kinds, but nothing at runtime loads them (server is AABB-only;
  `prediction.ts:126-138` builds cuboids from layout). Recommendation: proxies are
  metadata-only in Phase 2 (validated, shipped, unconsumed), format = OBJ text so the
  validator can parse bounds with zero dependencies and enforce
  bounds→AABB reduction; runtime consumption (client prediction from proxies, or a
  future server path) deferred to a later phase with its own plan. Confirm.
- **D12 — Wall-clipping gate form (rev 2 — new).** Recommendation: author the new
  `tests/e2e/wallclip.spec.ts` (Step 4b: collider-parity Phase A + visual-divergence
  Phase B) rather than renaming/repurposing the unit collision tests, which assert
  collider math that Phase 2 does not change and cannot see authored-visual divergence.
  Confirm.
- **D13 — License register artifact and attribution policy (rev 2 — new).**
  Recommendation: `docs/assets/ASSET_LICENSES.md` (Step 2), validator cross-checked
  both ways; `original` entries use `repo:` sources via the Step 1 schema union; any
  CC-BY-4.0 fetch must carry author + license URL in its register row and be credited
  on the gallery route (in-game credits screen deferred as a recorded limitation).
  Confirm the file path/format and the attribution policy.
- **D14 — Manifest LOD field semantics (rev 2 — new).** Recommendation: redefine now —
  `lod[].minDistance` in world units, consumed directly by `THREE.LOD` and matched by
  `lodConfig.ts` (no dead screenPercentage schema). Alternative: keep screenPercentage
  and ship a documented conversion to distances in Step 1/Step 7. Confirm.

---

## 7. Cross-cutting risk register for Phase 2

| Risk | Mitigation (where) |
|---|---|
| Authored meshes diverge from server AABBs (audit line 393) | Step 2 validator enforces fit↔AABB AND proxy-bounds→AABB reduction; Step 4b authors the wall-clipping e2e (Phase A parity + Phase B divergence); re-run per batch (Step 8) |
| The wall-clipping gate does not exist when Step 5 needs it | Step 4b lands BEFORE Step 5; Phase B is inert-but-green until tagging exists |
| One stretched template per class reproduces the tiling defect (audit D1) | Step 1 `lengthBuckets` + Step 5 bucket lookup + Step 8 length-aware variants (D7); visual-qa gate at 1-2 m |
| Per-instance `windows`/`color` lost at the swap | Step 5 policy (walls parametric; tint clones) + explicit window-preservation and tint evidence checks |
| Overhang/ramp mis-fitted at the swap | Step 5 base-aware fit (`wh-corridor-bridge`, base 2.0); ramp rule: procedural wedge kept (no ramp obstacles exist today) |
| Step 5/Step 6 double-handle or shadow-collide | Step 6 `claimed` set via one `resolveObstaclePath(ob)`; instanced disc vs re-added disc are mutually exclusive |
| WebGL 2 parity breaks | Every capture step runs both backends (Steps 3-8); `?forceWebGL=1` path unchanged; wallclip spec runs on the webgl2 CI convention |
| Texture memory blow-up | KTX2 from Step 3; `memory.estimatedKb` in manifest; overlay MB measured per capture; cap per §1/D9; perf.spec.ts low-vs-high preset gate re-run (Step 7) |
| Loader-ordering bug fires under streaming | Step 4 fixes caching before any new load path exists |
| Child-replacement deletes contact shadows | Step 5 explicitly re-adds (unclaimed classes); capture QA checks shadow presence |
| Dispose leak on obstacle templates / across rematches | Step 4 tracked-texture registry (catches userData/uniform textures); Step 5 long-session gate: soak under `?assets=glb` + repeated map re-entries, not a single unload cycle |
| Instancing culling regression | Step 6 measures before claiming the win; per-class fallback flag |
| zod silently drops pipeline-emitted fields | Step 1 + Step 3 versioned together; validator prints what it verified |
| Scope creep into protocol | §2 non-goals in every step's "must not change"; audit §11 PR-checklist rule |
| Phase 2 "completes" with the game still procedural | D5: flag-default flip decided and recorded at Step 9 close-out |
| Phase 2/Phase 3 double-counting of trim/decals/dressing | Step 8 scope boundary: minimum defect-fixing trim/decal/dressing here; full trim program, zone dressing density, sky, lightmaps remain Phase 3 (line 360-362) |
| Wrong repo tree edited (prop-hunt divergence) | D4; all paths in this plan are absolute to `C:\develop\3d-hide-out` |

Rollback model for the whole phase: every visual change lives behind `?assets=glb` and
additive manifest entries; removing the flag (or reverting one git commit per step)
restores the byte-identical procedural game with zero gameplay/protocol impact.

---

## 8. Decision record (2027-01-01, technical-director role)

Adopted at the plan's recommendations, recorded here so later steps do not re-litigate:

- **D3** keep the overcast-HDRI stand-in through Phase 2 (recorded limitation; reopen on
  sun-matched-sky evidence).
- **D4** `C:\develop\3d-hide-out` is canonical; `prop-hunt` frozen/archive-only.
- **D7** `lengthBuckets` + long-axis bucketing + opt-in label overrides; reading `label`
  as a lookup key is not a layout change.
- **D9** 1k texture floor / 2k hero surfaces; validator prints estimated MB per entry;
  the ~250 MB cap is a fence the batch gate fails on, exceptions need user approval.
- **D10** old `.gltf` directories kept until the converted batch's both-backend captures
  pass, then deleted with the entry flip and register update in one commit.
- **D11** collision proxies metadata-only in Phase 2, shipped as OBJ text, validator
  enforces bounds→AABB reduction; runtime consumption deferred.
- **D12** author the new `tests/e2e/wallclip.spec.ts` (Step 4b); unit collision tests
  keep asserting collider math.
- **D13** `docs/assets/ASSET_LICENSES.md` register, validator cross-checked both ways;
  `original` entries use `repo:` sources; CC-BY-4.0 credited in register + gallery.
- **D14** `lod[].minDistance` in world units, consumed directly by `THREE.LOD` /
  `lodConfig.ts`; no screenPercentage conversion layer.

User decisions, 2027-01-01 (were blocking Step 3 and Step 8 only):

- **D1/D8** — `@gltf-transform/core` (+ required extensions) as a devDependency in
  `tools/asset-pipeline`, version-pinned in the lockfile; jpg→KTX2 encoding runs in Node
  via **sharp**. `@gltf-transform/cli` is a CI validation gate only, not the critical
  path. The D1 spike must convert one real jpg texture end-to-end and pass Step 2's
  texture-encoding check before the batch proceeds.
- **D2** — hybrid in-repo code authoring: modular facility systems authored as in-repo TS
  in three.js (git-diffable, reproducible without Blender, the only route that consumes
  per-instance `windows`), CC0 Poly Haven fetch for dressing props. Blender install
  deferred to Phase 4. Consequence to record at close-out: audit line 357's "Blender
  sources" is satisfied by in-repo TS sources as the source of truth; the audit status
  line must say so explicitly.
- **D5** — `?assets=glb` flips to the shipped default at Phase 2 close-out (Step 9), once
  Step 5's long-session + both-backend evidence is in; the flag then becomes a rollback
  switch, not a feature switch.
- **D6** — all 15 Aabb kinds receive authored visuals per the Step 8 coverage table;
  counting rule = one validated manifest entry per representative asset; batches of ~5.

Execution state: Steps 0-2, 4, 4b, 5, 6, 7 are running under workflow
`wf_29f9ac46-906` (per-step evidence gates, commit per step). Steps 3, 8, 9 launch as a
follow-up workflow once that run's seam steps land, so manifest/validator edits never
concurrently race.

*End of Phase 2 migration plan (rev 2 + decision record).*
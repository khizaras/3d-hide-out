# PHOTOREAL UPGRADE AUDIT — Phase 0

**Date:** 2027-01-01
**Scope:** Full repository audit of the existing HIDEOUT Prop Hunt game against
`AAA_PROP_HUNT_PHOTOREAL_BLUEPRINT.md`. No code was modified; no dependencies
installed; no assets deleted. Baseline evidence captured under `docs/baseline/`.

---

## 0. Executive summary

The existing game (working title **HIDEOUT**) is a genuinely working, fully
tested vertical slice: authoritative Colyseus rounds, server-validated
abilities and hitscan, bots, two maps, WebGPU rendering with a tested WebGL 2
fallback, and 160 passing unit/integration tests. Its *engineering* is sound
and mostly blueprint-conformant. Its *art* is the gap: every surface, prop,
building and character is procedurally generated from boxes, cylinders and
512 px CPU-painted noise textures, lit by one sun + flat fills over a
procedural sky with no bundled HDRI. It runs at a locked 60 FPS with only
23–43 k triangles — the frame budget is not the constraint; **authored content
and lighting are**.

The migration therefore is not a rewrite. It is an asset-and-lighting program
layered onto a stable runtime, with a small number of renderer-side
enablers (GLB/KTX2 loading path, IBL upgrade, material gallery) that must land
first so authored assets have somewhere to go.

**Critical repo-layout finding (decision required):** the game code lives in
`C:\develop\prop-hunt`, while this instruction pack (and the working
directory) is `C:\develop\3d-hide-out`, which contains **no code**. The pack's
`.claude/rules/*.md` globs (`apps/client/src/game/renderer/**`,
`apps/server/**`, …) only match once code exists at the pack root. Prop-hunt
also has git initialized with **zero commits** — there is currently no
rollback point at all. Phase 1 begins by fixing both facts.

---

## 1. Repository and dependency inventory

### 1.1 Layout

```text
C:\develop\3d-hide-out\            instruction pack only (this audit's home)
  AAA_PROP_HUNT_PHOTOREAL_BLUEPRINT.md, CLAUDE.md, INSTALL.md, PACK_CONTENTS.json
  .claude/{skills(10),agents(6),rules(3),settings.local.json}
  docs/architecture/PHOTOREAL_UPGRADE_AUDIT.md   (this file)
  docs/baseline/                                  visual + perf baseline
  tools/baseline-capture/capture.cjs              capture harness (new, additive)

C:\develop\prop-hunt\              the game ("hideout"), pnpm workspace
  apps/client    Vite 8 + React 19 UI + direct three/webgpu runtime
  apps/server    Colyseus 0.18 authoritative room (20 Hz tick)
  packages/shared  rules, 24-prop catalogue, 2 AABB map layouts, Zod protocol,
                   state machine, collision/LOS math, visibility filtering
  tests/e2e      Playwright: game flow, perf gate, soak, warehouse
```

### 1.2 Installed versions (verified against `node_modules`, 2027-01-01)

| Package | Version | Note |
|---|---|---|
| three / @types/three | 0.188.0 | `three/webgpu`, `three/tsl`, `three/addons/*` exports present |
| colyseus | 0.18.13 | matches blueprint 0.18.x line |
| @colyseus/schema / @colyseus/sdk | 5.0.53 / 0.18.11 | mutually compatible 0.18 line |
| @dimforge/rapier3d-compat | 0.21.0 | client-side prediction + AABB fallback |
| react / react-dom | 19.3.1 | UI only; render loop is direct Three.js |
| vite | 8.4.6 | rolldown-based ("building client environment") |
| typescript | 5.9.3 | strict |
| vitest / @playwright/test | 5.1.2 / 1.66.1 | 160 unit+integration tests; 4 e2e specs |
| zod | 4.6.7 | wire-protocol validation |
| pnpm | 10.34.9 | workspace |

### 1.3 Build / test evidence (run 2027-01-01, exit code 0)

- `pnpm -r build` — shared ✓, server ✓, client ✓ (vite 351 ms).
- `pnpm -r typecheck` — all three packages clean.
- `pnpm -r test` — **160/160 pass** (shared 58, client 53, server 49).
- Bundle warning: `rapier-*.js` chunk **4.33 MB** (1.67 MB gzip) and app chunk
  390 kB — code-splitting is pending (progress.md §5 admits this).

### 1.4 Tooling pack (`.claude/`)

10 skills and 6 agents are instruction-only; **none pins a library version**
(all say "inspect the installed version"), so nothing contradicts the table
above. Path rules (`assets.md`, `graphics.md`, `server.md`) encode the
provenance, visual-capture and server-authority gates used in this audit.
`settings.local.json` sets `bypassPermissions` and contains a plaintext
`ANTHROPIC_AUTH_TOKEN` — flag for rotation/ignoring before any repo push.

---

## 2. Existing gameplay that MUST be preserved

Source of truth: `packages/shared/src/*` and `apps/server/src/room.ts`
(cited via line numbers). A visual upgrade may not change any of this.

### 2.1 Round model

- Phases `WAITING_FOR_PLAYERS → COUNTDOWN → MAP_LOADING → PROP_HIDE →
  HUNT_ACTIVE → {OVERTIME | ROUND_RESULTS} → INTERMISSION`, validated by
  `canTransition` (`shared/src/stateMachine.ts:24-33`); simulation frozen
  outside the three active phases (`room.ts:287`).
- 20 Hz tick (`rules.ts:108`); clients send **input vectors, never positions**
  (`simulation.ts:10-14`); server integrates with AABB collision, step-up and
  ceiling resolution (`simulation.ts:115-179`).
- Scoring: +100 detector find, +60 shot kill, +150/+200 win bonuses
  (`rules.ts:163-168`). Weapon: 8-round mag, 450 ms cadence, 2.2 s reload,
  45 m range, prop HP 5 (`rules.ts:131-139`) — all server-decided.

### 2.2 Wire contract (do-not-break list)

- **Client→server (14, Zod-strict):** `input`, `selectProp`,
  `changeDisguise`, `placeDecoy`, `stun`, `detect`, `shoot`, `reload`,
  `detectorPulse`, `startRound`, `setReady`, `setBotFill`, `rematch`, `chat`
  (`shared/src/messages.ts:10-25`).
- **Server→client:** `snapshot` (filtered per role), `event` (14 kinds incl.
  `phase`, `propFound`, `shotFired`, `whistle`, `stunned`, `roundResult`),
  `error`.
- **Privacy:** Colyseus schema carries **no positions/disguises/charges**
  (`apps/server/src/state.ts:4-7`); transforms travel only in per-client
  `snapshot` messages built by `buildHunterView`/`buildPropView`
  (`shared/src/visibility.ts:32-57`); hunters see props only within 45 m or
  while exposed. Owner-only ammo/cooldowns in `snapshot.self`.
- **Abilities:** whistle = coarse 8-sector + near/mid/far band only; decoy
  wanders ≤6 m for 20 s; stun r=12/2.5 s + owner boost; detector 3 charges;
  disguise change 2 charges, hunt-only.

### 2.3 Data schemas the art pipeline must feed

- **MapLayout** (`shared/src/map.ts:82-106`): `bounds`, `hunterSpawns`,
  `propSpawns`, `obstacles: Aabb[]`, `zones`, optional `interior`/`decks`.
  Every collider is a flat 2D **AABB** `{x,z,hx,hz,height,kind,color,accent,
  solid,base?,ramp?,surface?,textureScale?,windows?}` (`map.ts:14-67`).
  Two maps: `coastal-depot` (~35 obstacles) and `warehouse` (~110 obstacles,
  overhang `base:2.0`, catwalk `decks`). Client-only fields are ignored by
  the server — **art may consume them freely without protocol change.**
- **PropDef catalogue** (`shared/src/props.ts:53-78`): 24 stable ids with
  class small/medium/large → radii 0.38/0.5/0.7, footprint/height in metres,
  class-derived speeds, and a `builder` key into the client's procedural prop
  factory. Ids, dimensions, classes and radii are gameplay-load-bearing
  (raycast bodies, speed profiles); **only the `builder` usage is replaceable
  by authored meshes.**
- Bots are server-simulated through the same input pipeline (`bots.ts`) —
  any character-mesh change must keep capsule-equivalent colliders.

---

## 3. Current rendering architecture (as-built)

| Area | File | Assessment |
|---|---|---|
| Renderer | `game/renderer.ts:116-179` | Real `three/webgpu` `WebGPURenderer`, async `init()`, ACES tone mapping, sRGB output, `?forceWebGL=1` fallback, 4 quality presets. Module-level singleton listeners (`renderer.ts:71-105`) are a smell but functional. |
| Post | `game/runtime.ts:200-223` | TSL `RenderPipeline` + HalfFloat + `BloomNode` (threshold 1.0) + CDL grade, high/ultra only. Correct modern architecture; low/medium render direct. |
| Materials | `game/materials.ts` | 100 % procedural: seeded value-noise heightfields → CanvasTexture colour/bump/roughness/normal/AO/metalness at 256–512 px (preset-scaled). Correct color-space discipline (`SRGBColorSpace` vs `NoColorSpace`), anisotropy, contact-shadow discs. **No authored textures, no KTX2, no GLB.** Glass is deliberately opaque (no transmission) for WebGL 2 parity. |
| Lighting/IBL | `game/scene.ts:1200-1373` | HemisphereLight + one DirectionalLight (±30 m frustum snapped to camera) + 9 shadowless point fills (interior). `FogExp2`. Procedural sky dome + PMREM; an optional HDRI at `hdri/coastal-depot.hdr` is **never bundled** (`apps/client/public/` is empty), so every session runs the flat procedural sky at `environmentIntensity = 0.45`. |
| Geometry | `game/scene.ts`, `game/props.ts` | Boxes/cylinders/spheres from a geometry cache + `InstancedMesh` for repeats; 24 procedural prop builders; capsule+sphere bot characters; quad-billboard grass. |
| Physics | Rapier 0.21 client prediction; server AABB | Fine for gameplay; server AABBs are the authoritative collision and are art-independent. |
| Telemetry | `game/perf.ts` + F3 overlay | Backend, FPS, p50/p95, CPU submit, draw calls, tris, texture + GPU memory, ping, corrections. Already a good measurement spine. |

### 3.1 API verification against installed three@0.188.0

- `three/webgpu`, `three/tsl`, `three/addons/*` export map confirmed in
  `three/package.json`.
- Addons present and importable: `loaders/GLTFLoader.js`,
  `loaders/KTX2Loader.js`, `loaders/HDRLoader.js`,
  `tsl/display/BloomNode.js`, `physics/RapierPhysics.js`,
  `libs/meshopt_decoder.module.js`. **The blueprint's loader stack needs no
  new dependency.**
- Discrepancy: `renderer.ts:38` comments "PCFSoftShadowMap was removed in
  three@0.188", but the constant still exists at runtime
  (`three.core.js`: `PCFSoftShadowMap = 2`) and in `@types/three`. Harmless
  today; fix the comment or the code when that file is next touched.

---

## 4. Visual baseline (captured 2027-01-01)

Method: `tools/baseline-capture/capture.cjs` drives the real menu → lobby →
round flow in headless Chrome (real GPU, WebGPU path) and once with
`?forceWebGL=1`; 8 s settle; F3 overlay scraped; canvas screenshots.
Artifacts: `docs/baseline/*.png` + `capture-report.json`.

| Capture | Backend | FPS | p50/p95 ms | Draw calls | Tris | GPU mem |
|---|---|---|---|---|---|---|
| coastal-depot-webgpu | webgpu | 60 | 16.7 / 16.8 | 76 | 23 045 | 118 MB |
| ironside-warehouse-webgpu | webgpu | 60 | 16.7 / 16.8 | 280 | 25 187 | 182 MB |
| coastal-depot-webgl2-fallback | webgl2 | 60 | 16.7 / 16.8 | 196 | 42 591 | 168 MB |

Reading of the captures:

- **Geometry:** crates/tables/pallets are textured boxes; the bot is a
  capsule with a sphere head; grass is flat green quads; buildings are walls
  + caps. Silhouettes read as kitbash primitives at every distance.
- **Textures:** 512 px noise reads as blurry grey blotches at 1–2 m; floor
  control joints form an obvious tile grid; corrugated "metal" tints brown;
  repetition is visible across whole walls in one frame.
- **Light:** depot hunter-spawn view is dim and flat (captures 1); warehouse
  interiors are evenly lit with no directional interest; sun shadows exist
  but are soft and unanchored; sky is a bare vertical gradient.
- **Performance headroom:** 23–43 k tris and 76–280 draw calls at 60 FPS
  means geometry/texture *budgets for authored content are largely unused* —
  the upgrade can afford real meshes and 2K textures before touching
  optimization work.

---

## 5. Visual deficiencies, ranked by impact

1. **D1 — No authored geometry (highest).** Every prop, building element and
   character is a primitive. Kills silhouettes, close-up reads and the
   blueprint's "no primitive placeholder geometry as final art" bar.
2. **D2 — No authored textures.** Procedural 512 px noise: tiling repetition,
   blurry micro-detail, wrong material reads (brown "metal"), tile-grid
   joints. Blocks texel-density and trim-sheet strategy.
3. **D3 — Lighting/IBL ceiling.** Flat procedural sky, `environmentIntensity
   0.45`, no bundled HDRI, no baked GI/AO, shadowless fills. Materials cannot
   look photographic under this light regardless of texture quality.
4. **D4 — Missing surface storytelling.** No decals, trim sheets, stencils,
   edge wear variation or environmental dressing density; sign textures are
   plain canvas text.
5. **D5 — Material response.** Opaque glass everywhere, dull metals, no
   transmission/refraction even on WebGPU; clearcoat/sheen exist but are
   under-used.
6. **D6 — Composition and scale.** 70 m arenas with sparse, evenly scattered
   clutter vs the blueprint's dense training facility; empty sightline zones;
   no vegetation variety.
7. **D7 — Post/AA strategy.** Bloom + CDL exist; no documented TAA/MSAA plan
   for the WebGPU path (`antialias:true` semantics differ per backend); grade
   is minimal.

D1+D2 dominate perceived realism; D3 is the force multiplier that makes D1+D2
fixes *read*; D4–D7 are polish layers that only pay off after the first three.

---

## 6. Renderer / browser compatibility risks

- **WebGPU device loss / adapter failure:** handled only by the coarse
  `forceWebGL` switch; no runtime device-loss recovery path exists.
- **Fallback parity:** post-processing is high/ultra-only and low/medium
  render direct — acceptable, but any new TSL effect must be proven on the
  WebGL 2 backend or gated like `post` today.
- **Transmission/glass:** deliberately disabled; if authored glass arrives,
  it must ship an opaque fallback for WebGL 2 (documented pattern exists).
- **VSM shadows** at 2048–4096 with 16 blur samples are the most expensive
  current setting; authored geometry will raise shadow cost — re-measure.
- **4.33 MB Rapier chunk** loads before gameplay; code-split or lazy-init it
  when the asset pipeline lands (both paths already work without it via AABB
  fallback).
- Headless-CI WebGPU runs on SwiftShader; the e2e suite intentionally uses
  `?forceWebGL=1` — keep that convention so baseline diffs stay comparable.

---

## 7. Asset-pipeline gaps

- No `assets/` tree, no Blender sources, no manifests, no LODs, no collision
  proxies, no license register (blueprint §8 exists only on paper).
- `apps/client/public/` empty → no HDRI, no KTX2 transcoder assets, nothing.
- No GLTFLoader/KTX2Loader/MeshoptDecoder wiring anywhere in the client
  (verified: zero imports) — the runtime currently cannot load a single
  authored file.
- Server collision is AABB-only by design; authored meshes must carry
  *separate* simple collision proxies that still reduce to the same AABBs,
  or the server/client collision will diverge.
- Prop `builder` keys in `shared/src/props.ts` are the single seam: swapping
  procedural→authored per prop id requires no protocol or server change.

---

## 8. Performance baseline and measurement method

- Existing spine: F3 overlay (`perf.ts`) + `tests/e2e/perf.spec.ts` gate +
  `soak.spec.ts`. Baseline numbers in §4.
- Method adopted for the upgrade: same overlay for regressions; add
  Chrome tracing / `renderer.backend` GPU-timestamp queries only when a
  change claims a GPU win (blueprint rule 6); capture screenshots through
  `tools/baseline-capture/capture.cjs` for every visual change (visual-qa
  skill rule); compare 1080p/1440p only once authored content exists.
- Known unmeasured areas (progress.md §5): long-session memory soak, 1 %
  lows, server tick cost under 8 clients.

---

## 9. Phased migration plan (file-level)

Guiding rule: **gameplay and protocol are frozen; every phase lands behind
the existing test suite and adds its own capture evidence.**

### Phase 0 — audit (this document). Exit: met.

### Phase 1 — Safety net + rendering foundation + authored-asset pilot
1. `prop-hunt`: `git add -A && git commit` baseline (zero commits today).
   Then decide repo home (see §10 decision A); recommended: copy the
   workspace into `3d-hide-out` so pack rules match code, keep `prop-hunt`
   untouched until verified.
2. New `apps/client/src/game/assets/gltf.ts`: configure `GLTFLoader` +
   `KTX2Loader` + `MeshoptDecoder` against the active `WebGPURenderer`
   (imports verified present in 0.188.0); expose
   `loadAuthoredProp(propId): Promise<Object3D | null>`.
3. `apps/client/src/game/props.ts`: add an override map
   `propId → authored GLB` with procedural fallback; URL flag `?assets=glb`.
   Pilot with 3 hero props (wooden crate, barrel, dining table).
4. New `assets/` tree + `packages/shared/src/assetManifest.ts` (id, path,
   version/hash, dimensions, pivot, LODs, collision proxy, license) +
   `tools/asset-pipeline/validate.mjs` (no new npm deps; Node-only checks).
5. Lighting: bundle one CC0 HDRI into `apps/client/public/hdri/`, wire the
   existing progressive-enhancement path (`scene.ts:1324`), tune exposure /
   `environmentIntensity` against captures on both backends.
6. New `?gallery=1` material/asset gallery route (blueprint Phase 1 exit
   criterion) reusing `materials.ts` + the new loader path.
7. Evidence: typecheck/build/160 tests green; captures of gallery + depot +
   warehouse on webgpu **and** webgl2; overlay numbers recorded.

**Non-goals (explicit):** server, protocol, map layouts, React UI, quality
presets, gameplay balance — untouched.

**Phase 1 status: COMPLETE (2027-01-01).**
1. Safety net: `prop-hunt` baseline commit `ea313b9`; workspace migrated into
   `3d-hide-out` (`3ac36ee`, git history carried over; stale tsbuildinfo fix
   `7d384f9`); legacy local-dev pack archived under `docs/archive/legacy-pack/`;
   CLAUDE.md merged (photoreal bar + HIDEOUT engineering rules).
2. `apps/client/src/game/assets/gltf.ts`: GLTFLoader + KTX2Loader +
   MeshoptDecoder wired to `getActiveRenderer()`; `detectSupport(renderer)`
   accepts WebGPURenderer per @types/three 0.188 typings; basis transcoder
   copied to `public/basis/`; `disposeAuthoredAssets()` on map unload.
3. Pilot wired through `buildPropMeshById` (one-line swap, default path
   byte-identical); `?assets=glb` gate. Deviation from plan: Poly Haven ships
   `.gltf` + external textures (no `.glb`), so the pilot serves `.gltf`
   directories; single-file GLB + KTX2 conversion deferred to Phase 2 with
   `@gltf-transform/cli`. Fetcher: `tools/asset-pipeline/fetch-polyhaven.mjs`.
4. `packages/shared/src/assetManifest.ts` (zod: propId, file, fit, pivotY,
   license/provenance) + `tools/asset-pipeline/validate.mjs`
   (`pnpm assets:validate`; verifies files, catalogue dimension match,
   gltf-internal buffer/texture references, licenses).
5. HDRI bundled: `public/hdri/coastal-depot.hdr` = Poly Haven
   `farmland_overcast` 2k (CC0, 6.3 MB) — overcast chosen because the scene
   sun sits at ~52° elevation and no golden-hour HDRI matches it; overcast
   removes the visible sun-disc mismatch. Gallery IBL retuned against
   captures (environmentIntensity 0.7, sun 2.0); game path unchanged (0.45).
6. `?gallery=1` gallery route (`apps/client/src/ui/GalleryScreen.tsx`):
   one sphere per SurfaceKey + authored pilot, HDRI-through-PMREM lighting,
   pointer-drag orbit; repeatable capture scene for future phases.
7. Evidence: typecheck/build/160 tests green; `pnpm assets:validate` OK;
   captures in `docs/baseline/phase1/` — depot/warehouse/menu regressions on
   both backends (60 FPS, p95 ≤ 16.9 ms, 0 page errors), `coastal-depot-glb-*`
   on both backends, `material-gallery-webgpu`, `coastal-depot-glb-look`
   (shows authored crate + HDRI sky in-map).

**Phase 1 limitations (recorded):** pilot props are `.gltf`+jpg, not KTX2/Meshopt
GLBs; 1k textures; overcast HDRI flat compared to a sun-matched capture (to be
resolved in Phase 3 with a sky model); gallery label planes are partially
occluded; in-map authored props only evidenced at distance (`-glb-look`
capture) because prop spawn layout is deterministic per map.

### Phase 2 — Military-map blockout → authored geometry (blueprint Phases 2-3)
Blender sources; replace obstacle *visuals* while AABBs stay authoritative;
LODs + collision proxies per manifest; instancing for repeated dressing.

### Phase 3 — Environment art pass (blueprint Phase 4)
Trim sheets, decals, dressing density per zone; replace procedural sky with
HDRI + sky model; baked lightmaps for interior statics if measured worthwhile.

### Phase 4 — Characters, grass, props completion (24/24 authored)
Bot mesh swap behind capsule colliders; vegetation pass; prop thumbnails.

### Phase 5 — Multiplayer hardening carry-over (blueprint Phase 6 remainder)
Lag compensation for hitscan, soak/memory tests, code-split Rapier.

### Phase 6-7 — Polish + release readiness (blueprint Phases 7-8)
Quality-tier retune with authored content, AA/TAA decision, license audit.

---

## 10. Open decisions (need user approval)

- **A. Repo home:** keep developing in `C:\develop\prop-hunt`, or migrate the
  workspace into `C:\develop\3d-hide-out` (pack rules + docs assume code at
  the pack root)? Recommendation: migrate, with git baseline commit first.
- **B. Asset sourcing:** author everything in Blender, or seed with CC0
  (e.g. Poly Haven HDRI/props) under the license register? Recommendation:
  CC0 seed for HDRI + 3 pilot props, authored originals for the rest.
- **C. Dependencies:** Phase 1 needs **none** (all loaders ship inside
  three@0.188.0). `@gltf-transform/cli` as a devDependency can be deferred to
  Phase 2. Approval required before any `pnpm add`.

---

## 11. Risk register

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Authored meshes diverge from server AABBs | Med | High (gameplay feel) | Manifest validation reduces proxies to AABBs; e2e wall-clipping test re-run per asset batch |
| WebGL 2 parity breaks on new TSL/IBL work | Med | Med | Gate behind quality/post flags as today; capture both backends per change |
| Texture memory blow-up at 2K | Low | Med | KTX2 + preset-scaled residency; overlay already reports texture MB |
| Repo migration loses work | Low | High | git baseline commit before any move; copy, never move-destructive |
| Scope creep into protocol | Med | High | §2 do-not-break list reviewed in every PR checklist |
| Baseline captures not comparable (spawn RNG) | High | Low | Fixed viewport/settle time in capture script; compare overlays, not pixels |

---

*End of Phase 0 audit. Phase 1 proposal awaits approval (§9, §10).*
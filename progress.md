# HIDEOUT — Progress Tracker

> **Purpose:** Single source of truth for where development stands. Read this
> first in any new session, then `README.md` (blueprint) and `CLAUDE.md`
> (rules). Update this file at the end of every work session.
>
> **Last updated:** 2027-01-02 (Ironside Warehouse indoor map + map selection)
> **Status:** ✅ Playable end-to-end: menu → lobby → hide → hunt → results, with
> bots, 24 disguises, spatial audio, WebGPU/WebGL2 fallback. Two selectable
> maps (Coastal Depot outdoor, Ironside Warehouse indoor). All tests green.

---

## 1. What was built (complete vertical slice)

A browser-first multiplayer Prop Hunt game, original content only (no
Call of Duty assets, maps, UI, audio or branding). Monorepo:

```
packages/shared   — rules, 24-prop catalogue, Coastal Depot map layout,
                    Zod wire protocol, round state machine, collision/LOS
                    math, role-specific visibility filtering (all pure, tested)
apps/server       — Colyseus 0.18.13 authoritative server: explicit phase
                    state machine, server-integrated movement, raycast
                    detection, decoys, stun, detector pulse, whistles,
                    scoring, bot AI, reconnect grace, /health + /rooms
apps/client       — Vite + React 19 UI + direct Three.js (WebGPURenderer,
                    WebGL 2 fallback), Rapier-predicted local movement,
                    procedural map + 24 procedural prop meshes, synthesized
                    spatial audio, HUD/lobby/settings/results, debug overlay
tests/e2e         — Playwright: create room → lobby → start with bots → HUD
```

### Gameplay implemented
- Roles: Hunters (FP, **sidearm on LMB**, reload R, cone scan Q, detector
  pulse E, sprint/crouch/jump) vs Props (3rd-person, disguise picker, decoy F,
  stun R, disguise change G / keys 1–6, Q/E rotate, hop).
- **Hunter sidearm + prop health** (added 2027-01-02): a server-authoritative
  hitscan weapon. Props have `propMaxHealth = 5`; five hits destroy one.
  The client sends only an aim direction (`Shoot { seq, yaw, pitch }`) — the
  server decides the hit, enforces the fire rate, spends ammo and scores the
  kill, so a spamming client cannot raise its rate of fire or claim a hit.
  Weapon rules live in `DEFAULT_RULES.hunterWeapon` (magazine 8, 450 ms
  cadence, 2.2 s reload, 45 m range, 0.012 rad spread, 1 damage).
- Round flow: `WAITING_FOR_PLAYERS → COUNTDOWN → MAP_LOADING → PROP_HIDE →
  HUNT_ACTIVE → (OVERTIME when 1 prop remains) → ROUND_RESULTS →
  INTERMISSION`. All transitions server-validated.
- Whistles every 26 s (12 s in overtime): hunters get a coarse 8-sector
  direction + near/mid/far band only — never exact coordinates.
- Scoring: +100 per find, +60 per shot-kill, +150 hunter win / +200 prop win
  bonuses. A kill pays less than a detector find because the gun is only
  useful after the prop has already been spotted.
- Bots: server-simulated hunters (patrol + chase visible props) and props
  (wander, stun, disguise changes), so the game is playable solo.
- Privacy: Colyseus schema carries **no positions/disguises/charges**.
  Transforms travel only in per-client filtered `snapshot` messages
  (hunters see props only within 45 m or when exposed; props see all
  disguises). Ability charges/cooldowns exist only in each client's private
  `self` block. Verified by integration test.
- Audio: fully synthesized (Web Audio) — whistles, footsteps, stun zap,
  detector ping, UI, round stingers, ambience. No audio files.
- Rendering: PBR materials, directional shadows, fog, quality presets
  (low/medium/high/ultra), `?forceWebGL=1` to force the WebGL 2 fallback.
- Physics: server integrates movement from input vectors with AABB
  collision (clients never claim positions); client predicts locally with a
  Rapier kinematic character controller (AABB fallback if WASM fails).

---

## 2. Phase status

| Phase | Scope | Status | Evidence |
|---|---|---|---|
| 0 Foundation | Workspace, strict TS, Vite + Three bootstrap, Colyseus scaffold, greybox, debug overlay | ✅ Done | `pnpm build`, server `/health` smoke test |
| 1 Single-player greybox | Map, Hunter/Prop movement, Rapier, disguises | ✅ Done (folded into full build) | `apps/client/src/game/prediction.test.ts` (wall + bounds) |
| 2 First playable loop | State machine, roles, hide/hunt, abilities, scoring, win conditions | ✅ Done | `apps/server/src/room.integration.test.ts` (2 clients → HUNT_ACTIVE, privacy assertions) |
| 3 Multiplayer correctness | Input seq/rate limits, server validation, role-specific snapshots, reconnect grace | ✅ Done (basic) | simulation unit tests + integration test; reconnect via `onDrop`/`allowReconnection` |
| 4 Art & audio vertical slice | 1 art-directed procedural map, 24 props, PBR, spatial audio, polished HUD | ✅ Done (procedural, not Blender GLBs) | Build + Playwright E2E |
| 5 Optimization & hardening | Presets, Playwright, memory/loop tests | 🟡 Partial | Presets + E2E done; long-session/memory soak not yet run; chunk is 5.7 MB (code-split pending) |
| 6 Content expansion | 2nd map, progression, accounts, ranked, live ops | ⏸ Deferred per blueprint | — |

---

## 3. Verification commands (counts as of 2027-01-02)

```powershell
pnpm install
pnpm --filter @hideout/shared build   # shared must build before server/client typecheck
pnpm -r typecheck                     # strict TS across all three packages
pnpm -r test                          # shared 58 · client 53 · server 49 = 160 tests
pnpm --filter @hideout/client build   # tsc + vite build
pnpm --filter @hideout/client test:e2e# Playwright (needs Chromium; starts its own servers)
pnpm dev                              # server :2567 + client :5173
```

### Movement model (single source of truth)

Horizontal collision **and** ground height are one pure function,
`resolveWithStepUp()` in `packages/shared/src/math.ts`, called by both
`apps/server/src/simulation.ts` (authoritative) and
`apps/client/src/game/prediction.ts` (prediction). Anything that decides a
height must live there, or client and server will disagree and the player
will see correction snaps.

Measured, not assumed: `enableAutostep()` in `@dimforge/rapier3d-compat`
0.21 does **not** step over a 0.4 m crate at any `maxHeight` (verified with
an isolated probe at 0.55 and 2.0 — the capsule stops dead at the face).
Rapier is therefore kept for capsule-accurate wall sliding only; the shared
resolver owns heights.

### Slopes, ceilings and overspeed (player-physics skill, 2027-01-01)

The `/player-physics` audit gaps, closed as one vertical slice:

- **Overhangs/ceilings**: `StepBox`/`Aabb` gained `base` (bottom edge) and
  `ramp`. Semantics are unified on the map convention: a box spans
  `base..height` where `height` is always the top height above the floor.
  `resolveWithStepUp()` now returns `ceilingY`; an airborne actor whose head
  would pass through an overhang deck is pushed back under it (and lands on
  the deck top if its feet are already above the underside). The WAREHOUSE
  has a physics-only corridor bridge (`wh-corridor-bridge`, underside 2.0 m,
  deck 2.4 m) rendered by `buildOverhang()` in scene.ts as a deck + legs.
- **Ramps**: `ramp: true` boxes are climbed as wedge slopes instead of
  blocking like walls (`rampSurfaceAt`, math.ts).
- **Overspeed/bounds**: the previously dead `isSpeedPlausible()` is now wired
  through `clampMove()`, which the server applies to every integrated
  position and the client predictor mirrors: displacement is projected back
  onto the reachable circle (`maxSpeed·dt·1.35 + 0.05`) and clamped to map
  bounds. A desynced or hacked velocity can never carry an entity farther
  than its own speed profile allows.
- **Collision groups**: `apps/client/src/game/collision-groups.ts` defines
  the full skill taxonomy (world / player / prop / trigger / projectile /
  effect) in Rapier's symmetric 16+16 interaction-group encoding, applied to
  the ground, obstacle and capsule colliders and passed as the character
  controller's `filterGroups`. Rapier's rule is symmetric
  (`((a>>16)&b)!==0 && ((b>>16)&a)!==0`), so masks list every group that must
  see them — this bit the implementation twice before the tests caught it.
- **Overhang correctness elsewhere**: `raycastShot()` treats overhangs as
  `base..height` slabs (shots pass under the bridge); `raycastDetect()` and
  the reachability flood-fill skip raised-base obstacles (you see under them).
- **Required tests, all present**: wall penetration (server), stairs/slope
  climb without jitter (shared + server), jump under a ceiling (shared +
  server integration), larger/smaller prop switch pushes out instead of
  embedding/tunneling (server), overspeed + out-of-bounds correction
  (shared + server).

### Combat model (server-authoritative hitscan)

The gun follows the same authority split as movement:

- **Wire**: `Shoot { seq, yaw, pitch }` (zod `strictObject`, so a client that
  tries to smuggle `targetId` in is rejected at the boundary). Ammo and
  reload are owner-only fields on `SelfState`, never shared schema.
- **Server** (`apps/server/src/simulation.ts`): `raycastShot()` resolves the
  hit with a 3D ray-vs-AABB slab test (`rayBoxHit`), `applySpread()` adds
  deterministic jitter, `applyWeaponDamage()` applies health. Walls occlude —
  the nearest hit wins.
- **Why a 3D ray**: the existing `segmentIntersectsAabb` is 2D (x/z only),
  which is correct for ground-level line-of-sight but wrong for a gun. Aimed
  45° at the sky it would still "hit" a prop on the ground, and props that
  climb onto crates (step-up work above) now sit at `y > 0`. `rayBoxHit` is
  covered by a dedicated test that pins exactly this regression.
- **Client** (`apps/client/src/game/weapon.ts`): `canFireWeapon()` is purely
  presentational — it only suppresses a dry click. The server re-validates
  everything, so the client is free to be permissive during a snapshot race.
- **Privacy**: prop `hp` is public (it only becomes observable once shot) and
  is carried in the snapshot entity list. A hunter's ammo is owner-only, so a
  prop client never sees weapon state. Both are asserted in tests.

`?fastRound=1` on the client URL shortens the phase timers for E2E runs; the
values are still merged server-side, so authority is unchanged.

---

## 4. Key decisions & deviations from the blueprint

1. **Procedural content instead of Blender GLBs.** No art assets exist in the
   repo; all 24 props and the map are generated from primitives with PBR
   materials. The asset pipeline (Blender → `.glb` → glTF Transform) is
   documented but not used yet — prop builders map 1:1 to catalogue IDs, so
   GLBs can replace `buildPropMeshById` later.
2. **Radius-based reveal instead of LOS for snapshot filtering.** Hunters
   receive prop snapshots within `revealRadius` (45 m) or when exposed.
   LOS is still enforced server-side for detection shots. This is a
   deliberate, documented privacy/performance trade-off.
3. **Server integrates movement; client predicts.** No client-predicted
   positions are trusted; overspeed exploits are impossible by construction
   (input is a vector, not a position claim). Rapier runs client-side only.
4. **Colyseus 0.18 API notes (verified against installed 0.18.33 core):**
   `Room<{ state: RoomState }>` + `setState()`; reconnects in `onDrop`;
   schema v5 needs `"useDefineForClassFields": false`; room listing is via a
   custom `GET /rooms` using `matchMaker.query` (SDK has no
   `getAvailableRooms` in 0.18.11).
5. **Bots added early** so the game is playable solo — scoped as
   server-simulated entities, not a separate AI framework.
6. **No post-processing stack yet.** Visual quality comes from materials,
   lighting and geometry; TSL post effects are a Phase 5 candidate.

---

## 5. Known issues / risks

- ~~Bundle size: single 5.7 MB chunk~~ **Closed 2027-01-02** — three (876 KB)
  and React (218 KB) are vendor chunks; Rapier (4.3 MB WASM) is a dynamic
  `import()` loaded on room join. Initial game bundle is 365 KB.
- ~~No soak test~~ **Closed 2027-01-02** — `tests/e2e/soak.spec.ts` runs 3
  join/leave cycles, asserts zero page errors and <40 MB heap growth. It
  caught a real bug: the lobby overlay covered the HUD Leave button.
- **Long-session behaviour beyond 3 cycles is still unmeasured.** The soak
  covers remount leaks, not a 10-minute continuous round; effects pools
  (decals/tracers/bursts) are capped by construction but not proven under
  a full match.
- **No FPS measurement yet.** All quality work so far was verified by
  tests and screenshots, not by a frame-time budget. A 30/60 fps target
  on mid-range hardware is unproven. The one measurement taken (headless
  Chromium, forced WebGL2) is GPU-bound under SwiftShader software
  rasterisation and is **not** representative of a real GPU.
- **Rapier contributes almost nothing to movement.** With autostep proven
  to be a no-op, its only remaining value is capsule-accurate wall sliding
  on top of the shared AABB resolver. If that turns out to be redundant,
  dropping the 4.3 MB dependency entirely is a legitimate simplification.
- **Climbing is still axis-aligned-box only.** Overhangs (`base`), ceiling
  caps, ramps and walkable decks landed on from above are now representable
  (2027-01-01 slice), but there are still no ladders, rotating/moving
  platforms or curved geometry — anything beyond AABBs + wedges needs a real
  heightfield or per-face collision data. Note ramps peak at half their
  box height at the centreline (ridge geometry), which is fine for cover
  slopes but wrong as a route onto a tall deck.
- **Bot quality is basic:** patrol + chase; no map knowledge, no hiding
  tactics. Fine for solo playtests; not a substitute for human testing.
- **Client `StrictMode` double-mount** in dev is handled via cleanup
  cancellation, but watch for duplicate rooms if connect logic changes.
- **Whistle fairness is untested with humans** — sector/band tuning needs
  playtests with headphones and stereo speakers.
- **claude-mem observer is down** (credentials refused since 2026-11-11);
  this file + git history are the durable memory until `/login` is run.
- **The Q "scan" cone still instant-kills a prop** and now coexists with a
  gun that needs five hits. That is a balance inversion (an ability that is
  strictly better than the primary weapon) and it has not been playtested.
  Either retire the instant kill, give the cone a cooldown/charge cost, or
  reduce its range before the gun can be judged.
- **Props have no counterplay against the gun** beyond running: no armour,
  no shield and no regeneration, so a spotted prop dies in ~2.2 s of fire.
  Whether that feels fair needs a human playtest.
- **Hitscan is instant and un-lag-compensated.** At 20 Hz tick rate a moving
  prop can be hit "through" where it was. Acceptable at this stage; revisit
  only if rubber-banding shows up in remote play (see §6).

---

## 6. Next steps (in order)

1. Playtest pass: 2 humans + bots; tune whistle interval, reveal radius,
   prop speeds, hunter detect cone (0.28 rad). *(Prop sprint + speed bump
   applied 2027-01-02; human playtest still outstanding.)*
1b. Rebalance the gun against the Q scan cone (see §5): decide whether the
   cone keeps its instant kill, and tune `propMaxHealth` / `fireRateMs` /
   `reloadSeconds` from real matches rather than from these defaults.
2. ✅ Code-split the client bundle (three + React vendor chunks, Rapier
   lazy-loaded on room join: 5.8 MB → 365 KB initial) and added a
   join/leave soak E2E with heap bounds.
3. ✅ TSL vignette/colour-grade post pass (WebGPU) with WebGL2-safe fallback.
4. Replace 2–3 hero props with Blender GLBs via the documented pipeline;
   validate with `glTF Transform`.
5. Server-side lag compensation for detection (only if rubber-banding appears
   in remote tests); keep local-only until then.
6. Phase 6 only after the vertical slice is proven fun and stable.

---

## 7. Change log

- **2027-01-02 — Second map: Ironside Warehouse (indoor, several rooms) and
  player-selectable maps.**
  - *Shared layout:* new `WAREHOUSE` `MapLayout` ("Ironside Depot") — a 60x60 m
    corrugated-shell building with a 7 m roofline, clerestory glazing, a
    central east–west corridor and six distinct rooms (Receiving Bay, Cold
    Storage rack maze, Offices with glazed partitions, Plant Room, Rack Maze,
    Mezzanine Store) joined by doorway gaps. Every wall, shelf, crate, pallet,
    machine, cabinet and column is an AABB in the shared layout, so server and
    client collision stay identical; overhead pipe runs are `solid: false` and
    the catwalk is client-only decoration above head height with solid legs.
    Added `blurb` (required), `interior` and `decks` (client-only) to
    `MapLayout`, and four new `Aabb["kind"]` values (`pallet`, `machine`,
    `cabinet`, `pipe`) additively. `MAPS = [COASTAL_DEPOT, WAREHOUSE]`.
  - *Selection:* map cards in the menu (persisted to `hideout-settings-v1`,
    overridable with `?map=<id>`), `mapId` sent on room create, surfaced by
    `/rooms`, and a joiner renders the **host's** map (`room.state.mapId`
    overrides the local setting). The lobby heading names the room's map.
  - *Client presentation:* data-driven `interiorShell()` derives the building
    from corrugated wall data (no map-id checks) and adds a roof deck with a
    22 m open skylight strip, trusses/purlins, emissive ceiling fittings,
    hazard floor stripes and hanging room signage. Outdoor dressing (grass,
    puddles, lamp posts, volumetric cones) is skipped for interior maps.
    Interior lighting is a shadowless 3x3 pool of fills aligned to the
    fitting grid plus a dimmed sun; the sun keeps the only shadow map.
    New obstacle builders for pallets, machines, cabinets and pipes; glazed
    partitions render as a framed pane (opaque-ish, since `materials.ts`
    documents transmission as unsupported) instead of a solid box.
  - *Tests:* shared self-consistency, reachability flood-fill, hunter-spawn
    lock, door widths, climbable geometry, interpenetration and deck-support
    checks now run over **every** map in `MAPS`; six pre-existing Coastal
    Depot corner joints are recorded in an allowlist rather than mutated, so
    the depot stays the untouched regression baseline. New Playwright spec
    `tests/e2e/warehouse.spec.ts` selects the card, starts a round and
    asserts non-zero draw calls/triangles with no page errors.
  - *Verification:* `pnpm -r typecheck` clean; `pnpm -r test` 58 shared +
    53 client + 49 server, all passing; `pnpm --filter @hideout/client build`
    OK; `pnpm --filter @hideout/client test:e2e` 7/7 passing. Both maps
    confirmed on screen in a real browser.
  - *Fixed while verifying:* the `perf.spec.ts` pacing assertion read the
    overlay once, immediately after an adaptive downgrade calls
    `frameWindow.reset()`, so it raced to 0 on slow headless hosts — it now
    polls, like the draw-call assertion above it.

- **2027-01-01 — Player-physics skill slice: ceilings, slopes, overspeed
  validation, collision groups.** The `/player-physics` audit found four
  unaddressed skill rules; all are now closed with tests (details in §3
  "Slopes, ceilings and overspeed").
  - Shared: `StepBox`/`Aabb` `base` + `ramp` fields (unified `base..height`
    span semantics), `resolveWithStepUp()` returns `ceilingY` and caps an
  airborne head under overhangs, `rampSurfaceAt()` wedge slopes, and
    `clampMove()` — the dead `isSpeedPlausible()` wired into real per-tick
    overspeed/bounds correction on both server and client predictor.
  - Map: WAREHOUSE corridor bridge overhang (`wh-corridor-bridge`) with a
    deck + legs mesh (`buildOverhang`, scene.ts); reachability flood-fill,
    detection LOS and `raycastShot()` all learned that overhangs are
    `base..height` slabs, not floor-to-top boxes.
  - Server: `bodyHeightFor()` (crouch/prop silhouette) feeds ceiling checks;
    `clampMove` replaces the bare bounds clamp on every integrated tick.
  - Client: predictor mirrors the ceiling cap and `clampMove` branch for
    branch; new `game/collision-groups.ts` defines the world/player/prop/
    trigger/projectile/effect taxonomy in Rapier's symmetric interaction-
    group encoding, applied to all prediction colliders and the character
    controller's `filterGroups`.
  - Tests: +16 (shared 56, client 53, server 49 = 158 passing); every
    skill-required case now exists: wall penetration, stairs/slopes without
    jitter, jump under a ceiling, prop-size switch push-out, and
    overspeed/out-of-bounds correction. Full Playwright E2E 7/7 after the
    slice. Two implementation bugs the new tests caught: the resolver used
    thickness semantics (`base + height`) against the map's total-height
    convention (the bridge would have been a wall), and Rapier masks needed
    symmetric membership/filter listing (trigger and query groups were
    invisible until masks listed them).
- **2027-01-02 — Hunter sidearm, prop health and shooting.** Hunters could
  previously only "detect" (an instant-kill cone on LMB); there was no gun and
  props had no health.
  - Shared: `WeaponRules` + `DEFAULT_RULES.hunterWeapon` (magazine 8, 450 ms
    cadence, 2.2 s reload, 45 m range, 0.012 rad spread, 1 damage),
    `propMaxHealth: 5`, `scorePerKill: 60`. New `ShootSchema` /
    `ReloadSchema` (strict — a client cannot claim its own hit) and
    `propDamaged` / `shotFired` event kinds.
  - Shared math: `rayBoxHit()` (3D slab test), `shotDirection()`, `Vec3`,
    `Box3`. The existing `segmentIntersectsAabb` is 2D and would let a shot
    aimed at the sky hit a ground prop — a dedicated test pins this.
  - Server: `raycastShot()` (props as upright boxes, walls occlude, nearest
    hit wins), `applySpread()`, `applyWeaponDamage()` (health clamped at 0).
    `handleShoot`/`doShoot` validate, rate-limit, spend ammo, apply damage and
    broadcast. Destroying a prop sets `alive = false`, which flows straight
    into the existing `checkEliminationWin()` → `resolveHuntEnd()` path with
    no new win logic.
  - Sync: prop `hp` is public on `SnapshotEntity`; hunter `ammo` /
    `ammoMax` / `reloadRemainingSeconds` are owner-only on `SelfState`.
  - Client: LMB now fires the gun (the cone detect moved to **Q**, reload to
    **R**). Reuses the existing tracer/decal/impact-burst feedback. New
    `game/weapon.ts` (`canFireWeapon`, presentational only). HUD gained an
    ammo readout and prop damage pips. Gunshot / dry-click / reload /
    hit-marker audio.
  - Tests: 13 shared (ray, direction, schema, hp visibility), 17 server
    (hitscan incl. wall occlusion and climb-on-crate, spread, 5-shot kill),
    7 client (fire gating), 5 room integration (ammo authority, seq replay,
    prop cannot fire, **five hits destroy a prop and hunters win**, reload +
    privacy). `pnpm -r test` → 142 passing; `pnpm -r typecheck` clean;
    client build OK; `game.spec.ts` E2E (2/2) verifies the ammo HUD in a real
    browser.
  - Two test-authoring bugs worth recording: my first hitscan tests fired a
    level ray from eye height (1.62 m) over a 1.1 m crate and "failed" — the
    geometry was wrong, not the code; and Playwright's `getByText(a, b)` takes
    `(text, options)`, not two strings.
- **2027-01-02 — Prop mobility: sprint, real jump, step-up climbing.**
  Props could not previously climb or even hop: `propJumpVelocity` 3.4 with
  `propGravity` 14 gave a 0.41 m apex, and `disableAutostep()` plus a
  purely flat-2D collision model meant every ledge was a wall.
  - Added `resolveWithStepUp()` + `circleOverlapsAabb()` to
    `packages/shared/src/math.ts`; both the server simulation and the client
    predictor now call it, so climbing is server-authoritative.
  - New rule `climbStepHeight: 0.55`; `propJumpVelocity` 3.4 → 5.0 and
    `propGravity` 14 → 16 (apex 0.41 m → 0.78 m).
  - `jumpBufferMs` 120 → 200: the longer hang means a pre-landing press now
    lands *after* the old buffer expired, silently eating the input.
  - Prop speeds raised again (small 5.2/7.1, medium 4.7/6.4, large
    3.9/5.6 walk/sprint) — small props now match a sprinting hunter.
  - Two real bugs found while testing: the launch frame set `vy` without
    applying displacement (jump cost a tick), and the support test was a
    floating-point coin flip when a capsule rests exactly against a ledge
    face (fixed with a 0.02 m skin).
  - Tests: 6 shared step-up cases, 3 server climb/fall cases, 2 client
    climb cases. `pnpm -r test` → 98 passing; `pnpm -r typecheck` clean.
- **2027-01-02 — Bundle split + soak test.** Rapier moved to a dynamic
  import (WASM loads only on room join), Vite manualChunks splits three
  (876 KB) and React (218 KB) from the 365 KB game bundle. Added
  `tests/e2e/soak.spec.ts`: 3 join/leave cycles asserting zero page errors
  and <40 MB heap growth — which surfaced a real UX bug (lobby overlay hid
  the Leave button); the lobby now has its own Leave button.
- **2027-01-02 — Combat feedback + floor/lighting delta.** FBM floor
  roughness (dusty matte ~0.88 → glossy oil/damp patches ~0.18), rust
  bleed + edge wear on painted-metal/wood painters, clerestory window
  bands and 5 pendant SpotLight fixtures, and CoD-style combat feedback
  (all cosmetic, server still owns hit truth): muzzle-flash PointLight +
  sprite, pooled tracers, bullet-hole decals (polygon-offset, capped pool),
  material-matched impact bursts (metal sparks / wood splinters /
  concrete dust), spring-damped weapon recoil + breathing sway, morph
  dissolve + micro-shake. WebGL-only items from the spec were translated:
  PCFSoftShadowMap (removed in three 0.188 → VSM already in place),
  EffectComposer/UnrealBloomPass/SSAOPass/DecalGeometry/SMAA → TSL
  BloomNode, baked AO + contact decals, polygon-offset decals, native MSAA.
  Also fixed an E2E strict-mode flake (heading selector). 60 tests,
  typecheck, build, E2E pass.
- **2027-01-02 — Realism pass + mouse-lock fix.** A 4-workstream workflow
  (materials → atmosphere → post/camera/effects → character animation) added:
  normal/ao/metalness/displacement maps from one heightfield, `physMaterial`
  clearcoat/anisotropy/glass, RoundedBox props, window interiors, instanced
  rivets/vents/foliage, PMREM sky + optional HDRI, VSM soft shadows with
  camera-following frustum, contact-shadow decals, emissive signs/headlights,
  puddles with animated ripple normals, volumetric light cones + dust motes,
  TSL PostProcessing (bloom threshold 1.0, CDL/saturation/vibrance grade,
  vignette), camera shake/trauma, pooled pulse rings + particle bursts, and
  a procedural humanoid hunter walk cycle. Adversarial review then found
  12 issues; the HIGH one (grade `gain()` NaN on HDR values) plus inverted
  AO/normal maps, dust-wrap, HDRI/shadow/viewmodel/InstancedMesh disposal
  leaks, and `maxTextureSize` all patched by hand. Also fixed the pointer-
  lock bug: opening the disguise picker (G) now exits pointer lock and
  freezes movement, closing shows a re-lock hint (hide + hunt), canvas click
  re-locks with cooldown-safe promise handling, and yaw wraps to ±π so the
  server never rejects input. Result: 60 tests, typecheck, build, E2E pass.
  (E2E lobby timeout raised to 25s — first load is heavier now.)
- **2027-01-01 — Polish workflow (textures / controls / prop movement).**
  A 10-agent diagnose → design → implement → verify workflow fixed the
  three reported issues, then a 16-issue adversarial review found runtime
  bugs the tests missed; all were patched by hand afterwards:
  - *Visuals:* deterministic procedural PBR texture sets (albedo/bump/
    roughness, seeded — no `Math.random`), PMREM environment from a
    gradient sky, ACES tone mapping, working quality presets (render scale
    + shadow-size plumbing), UV world-scale, prop geometry caching.
  - *Controls:* fixed-step prediction accumulator (refresh-rate
    independent), acceleration/friction model shared with the server via
    `rules.ts`, direct mouse integration with yaw wrapping, jump buffer +
    coyote time, smoothed crouch eye-height, sprint FOV kick, viewmodel
    bob/sway, landing dip.
  - *Prop movement:* server now moves props in the camera-yaw frame while
    mesh facing (Q/E, rad/s) stays separate; timestamp-based snapshot
    interpolation with one-interval render delay; spawn-lock, stun, and
    flat-2D collision parity in client prediction.
  - *Review fixes:* yaw wrapping (server rejected input after ~2 turns),
    jump edges retained until a step consumes them, last-step camera
    interpolation, stun prediction freeze, Rapier 2D parity, binary crouch
    speed parity, velocity-damped reconciliation, prop-camera occlusion,
    whistle `propId` + decoy name leaks removed, decoy wall collision,
    hunter/prop mesh template caching (no GPU leaks on despawn), simulation
    frozen outside playable phases. Result: 53 tests, typecheck, build,
    and Playwright E2E all pass.
- **2027-01-01 — Initial full build.** Workspace, shared package, Colyseus
  server (state machine, abilities, bots, privacy-filtered snapshots),
  React/Three client (WebGPU + WebGL2, Rapier prediction, 24 procedural
  props, synthesized audio), HUD/lobby/results, 34 automated tests + 1
  Playwright E2E, all passing. Deviations recorded in §4.

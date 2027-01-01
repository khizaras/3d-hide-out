# AAA Prop Hunt — Photorealistic Browser Game Blueprint

**Final decisions:** photorealistic visual target; first map is a fictional military training facility; browser platform; Windows local development; RTX 5090 as primary high-end test GPU; Claude Code as orchestration environment with local models as optional assistants.

## 1. Product goal

Build an original multiplayer first-person Prop Hunt game with a dense, believable military training environment. Props disguise themselves as authored world objects; hunters search, inspect, and eliminate them within timed rounds. Preserve the broad hide-and-seek mechanics without copying Call of Duty maps, branding, UI, sounds, models, or protected assets.

The first deliverable is one complete, polished map and round loop—not multiple unfinished maps.

## 2. Locked architecture

| Layer | Technology | Responsibility |
|---|---|---|
| Browser client | TypeScript, Vite | App shell and build |
| Rendering | Three.js `WebGPURenderer`, TSL | 3D scene, materials, lighting, post effects |
| Fallback | WebGL 2 backend | Browser/device compatibility |
| UI | React | Lobby, HUD, menus, settings; not render loop |
| Physics | Rapier 3D | Collision, ray tests, rigid bodies where needed |
| Multiplayer | Colyseus | Rooms, matchmaking, state sync |
| Server | Node.js, TypeScript | Authoritative game rules and validation |
| DCC | Blender | Modeling, UVs, LODs, collision proxies |
| Runtime assets | glTF 2.0 / GLB | Portable 3D assets |
| Textures | KTX2 / Basis Universal | GPU-friendly texture delivery |
| Geometry | Meshopt; Draco selectively | Asset compression |
| Audio | Web Audio / Three.js Audio | Spatial ambience and gameplay cues |
| Testing | Vitest, Playwright | Unit, integration, browser tests |

Three.js WebGPU provides a WebGPU renderer with a WebGL 2 fallback and a TSL/node-material system. Its post-processing architecture differs from the legacy WebGL EffectComposer approach; do not assume legacy ShaderMaterial, onBeforeCompile or EffectComposer passes will work unchanged. Verify APIs against the installed Three.js version and current docs.

References:
- https://threejs.org/manual/pages/webgpurenderer
- https://threejs.org/docs/pages/GLTFLoader.html
- https://threejs.org/docs/pages/RapierPhysics
- https://docs.colyseus.io/state
- https://docs.colyseus.io/room

## 3. Rendering architecture

### Renderer
- Import the WebGPU renderer from `three/webgpu`.
- Use TSL/node materials for custom shader work.
- Detect WebGPU support and adapter/device initialization failure.
- Test WebGL 2 fallback as a real supported path, not a theoretical promise.
- Add a diagnostics panel showing renderer backend, resolution scale, active effects and frame-time data.
- Keep the game loop, simulation and rendering outside React reconciliation.
- Verify every third-party addon against the selected Three.js release.

### Photoreal PBR
Use physically based material workflows with:
- Base color/albedo
- Tangent-space normal
- Roughness
- Metalness
- AO where appropriate
- Emissive for plausible emitters
- Decals/detail normals for close-up surfaces

Use 2K–4K textures selectively. Reserve 8K for rare hero assets where profiling proves it worthwhile. Avoid “8K everywhere”; it wastes VRAM and bandwidth. Correct color-space handling is mandatory: color textures and data textures must not be treated identically.

Break up repeated surfaces with trim sheets, decals, vertex blending, material variation and authored geometry. Ensure believable roughness/metalness, correct UV scale and consistent texel density.

### Lighting
- HDR environment maps for image-based lighting.
- Directional sunlight with carefully budgeted shadow maps.
- Baked/static lighting for suitable static architecture if the chosen pipeline supports it.
- Dynamic lights only where they contribute to gameplay or moving objects.
- Contact grounding and subtle AO.
- Reflections appropriate to material and browser capability.
- Atmospheric depth and restrained fog.
- Filmic tone mapping, controlled exposure and coherent white balance.
- Use a restrained color grade; do not apply a universal orange/teal look.

**Important limitation:** browser Three.js does not automatically provide Unreal Engine 5 Lumen/Nanite or hardware ray tracing. Do not claim equivalent features unless a specific implementation is measured. Use a hybrid of baked lighting, probes, selective dynamic lights, shadow maps and screen-space techniques.

### Post-processing
- Tone mapping and exposure
- Anti-aliasing strategy supported by the active backend
- Subtle bloom only for bright sources
- AO/depth cues if compatible and measured
- Depth of field for menus/replays only, not competitive play
- Motion blur off by default
- Avoid stacking expensive full-screen passes without GPU timing evidence

## 4. First map: military training facility

Create a fictional modern military training installation with compact, dense, readable spaces.

### Zones
1. Vehicle maintenance hangar
2. Barracks and briefing building
3. Supply/logistics yard
4. Training courtyard
5. Generator and communications compound
6. Guard checkpoint and perimeter
7. Interior corridors and service routes

### Environment art
Include believable architecture and manufactured objects: doors, stairs, vents, conduit, cable runs, lockers, work benches, tool carts, radios, chairs, bins, fire extinguishers, pallets, sandbags, crates, barrels, tarps, signage, stencils, work lights and maintenance equipment.

Use real-world proportions. Surface wear must reflect material, weather and use. Avoid empty arenas, repeated perimeter walls and random clutter.

### Gameplay layout
- Block out scale and sightlines before final art.
- Define hunter rotations, prop escape routes, hiding zones and dead zones.
- Ensure accessible interiors and multiple routes.
- Keep the map dense but navigable.
- Build a prop suitability matrix: dimensions, collision, movement speed, allowed zones, visibility and balance class.

## 5. Prop system

Disguises must use the same canonical authored asset IDs as the environment asset library.

Example classes:
- Small: radio, toolbox, helmet, extinguisher
- Medium: chair, bin, cabinet, crate, appliance
- Large: pallet stack, generator, equipment case

Requirements:
- Server validates disguise IDs and transform requests.
- Match pivot, scale and floor placement; prevent clipping.
- Use deterministic collision proxies.
- Transformation presentation must not reveal the true player position.
- Keep asset manifest versions consistent across clients.
- Server validates movement, map bounds, cooldowns and ability charges.
- Keep hidden prop identity out of hunter-visible network state.

## 6. FPS controls

- Pointer Lock API for desktop mouse look.
- Configurable sensitivity, invert Y, FOV and key bindings.
- Fixed-step movement and collision.
- Client prediction for local responsiveness; server reconciliation.
- Interpolation for remote players.
- Human-scale camera height and tuned acceleration/friction.
- Subtle camera effects; competitive clarity takes priority.
- Mobile touch is outside the initial scope.

## 7. Multiplayer authority and security

Colyseus room state is server-owned. Clients request changes; server code validates and mutates state.

Server owns:
- Match phase, countdown, teams and roles
- Player movement validation
- Prop identity and disguise permissions
- Hits, eliminations and score
- Ability charges and cooldowns
- Whistle/decoy timing
- Win conditions and results

Networking requirements:
- Typed messages and compact state.
- Validate numeric finiteness, world bounds, message size, rate, role and game phase.
- Sequence numbers/timestamps for movement reconciliation.
- Interpolate remote entities.
- Handle reconnect, late join and match restart.
- Simulate latency, jitter and packet loss.
- Never trust client-side hit confirmations, score, timer, role or cooldown.
- Do not send secret state and merely hide it in the UI.

## 8. Asset pipeline

Blender source files and high-resolution textures remain separate from runtime exports.

Suggested folders:
```text
assets/
  source/blender/
  source/textures/
  runtime/maps/military_training/
  runtime/props/
  runtime/characters/
  runtime/audio/
  manifests/
```

Each manifest records:
- Stable asset ID, name and category
- GLB path and version/hash
- Real-world dimensions and pivot convention
- Material/texture references
- LODs and screen-size thresholds
- Collision proxy
- Gameplay tags and disguise eligibility
- License/source/attribution
- Estimated memory footprint

Pipeline:
1. Model and UV in Blender.
2. Apply consistent scale, transforms and pivots.
3. Create LODs and collision proxies.
4. Export GLB.
5. Compress textures to KTX2/Basis and geometry with Meshopt where appropriate.
6. Validate normals, UVs, scale, missing textures, file size and provenance.
7. Load through GLTFLoader with KTX2Loader and MeshoptDecoder configured for the installed Three.js version.

## 9. Browser performance strategy

Build configurable quality tiers: Cinematic, Ultra, High, Medium and Low. RTX 5090 is the high-end local target, not the only supported device.

Optimization:
- Frustum culling and spatial partitioning
- LODs for buildings, props and vegetation
- Instancing for repeated static assets
- Selective geometry merging
- Texture compression and atlases/trim sheets
- Asset streaming by map zone
- Shadow distance/caster budgets
- Avoid excessive transparency and overdraw
- Avoid per-frame allocations
- Dispose GPU resources when zones unload
- Profile before adding effects

Initial frame budgets:
- 60 FPS = 16.67 ms
- 120 FPS = 8.33 ms

Measure CPU and GPU separately, plus 1% lows and frame-time percentiles. Benchmark representative scenes at 1080p, 1440p and 4K. Do not promise 4K/120 FPS until reproduced in the actual multiplayer scene.

Browser QA:
- Current Chrome and Edge stable
- WebGPU path
- WebGL 2 fallback
- Device loss and failed adapter handling
- Resolution scaling and quality presets
- Long-session memory behavior

## 10. Repository structure

Adapt after inspecting the existing project; do not blindly overwrite it.

```text
prop-hunt/
  apps/
    client/src/
      app/
      game/renderer/
      game/scene/
      game/materials/
      game/lighting/
      game/postprocessing/
      game/camera/
      game/input/
      game/physics/
      game/gameplay/
      game/props/
      game/audio/
      game/assets/
      ui/
      network/
    server/src/
      rooms/
      state/
      systems/
      validation/
      matchmaking/
    shared/src/
      protocol/
      schemas/
      constants/
      asset-manifest/
  assets/source/
  assets/runtime/
  assets/manifests/
  tools/asset-pipeline/
  tools/map-validation/
  tools/perf-capture/
  docs/architecture/
  docs/art-bible/
  docs/map-design/
  tests/unit/
  tests/integration/
  tests/e2e/
  .claude/agents/
  .claude/skills/
  .claude/rules/
  CLAUDE.md
```

## 11. Claude Code operating model

Use:
- `CLAUDE.md` for short always-on project constraints.
- `.claude/skills/<name>/SKILL.md` for on-demand task playbooks.
- `.claude/agents/*.md` for specialist subagents.
- `.claude/rules/*.md` for path-specific rules.

Skills supplied in the companion ZIP:
1. graphics-architecture
2. photoreal-environment
3. pbr-material-authoring
4. asset-pipeline
5. webgpu-shader-engineering
6. fps-gameplay
7. prop-hunt-systems
8. multiplayer-authority
9. performance-audit
10. visual-qa

Specialist agents:
- Graphics Engineer
- Environment Artist
- Gameplay Engineer
- Multiplayer Engineer
- Asset Pipeline Engineer
- Performance & QA Engineer

Local Muse Glimmer, Qwen and other local models can assist with bounded tasks such as code review, test generation, documentation and asset metadata. Skills do not automatically connect a local model to Claude Code tools. Configure model routing separately. Avoid concurrent writes to the same files; use isolated branches/worktrees and review before merging.

## 12. Implementation phases and exit criteria

### Phase 0 — Repository audit
Inspect repository, dependencies, renderer, game loop, gameplay, networking, assets and tests. Capture baseline screenshot and performance trace. No destructive changes.
**Exit:** architecture audit, dependency inventory, baseline metrics, migration plan and risk register.

### Phase 1 — Rendering foundation
Implement WebGPU renderer and tested WebGL 2 fallback; centralize color management, tone mapping and exposure; create material test gallery and diagnostics.
**Exit:** stable renderer with repeatable lighting/material test scenes.

### Phase 2 — Military map blockout
Build scale-correct blockout, interiors, routes, sightlines, collision and prop hiding zones.
**Exit:** fun playable greybox before final art.

### Phase 3 — Asset pipeline
Blender-to-GLB, KTX2, Meshopt, manifests, LODs, collision proxies and first 20–30 representative assets.
**Exit:** reproducible pipeline and validated asset set.

### Phase 4 — Environment art
Replace blockout with production assets; add coherent lighting, decals, vegetation, signage and environmental storytelling.
**Exit:** one visually coherent production-quality map slice.

### Phase 5 — Prop Hunt gameplay
Roles, round state machine, transformations, movement, decoys, whistles, abilities, scoring and audio.
**Exit:** complete playable round for multiple clients.

### Phase 6 — Multiplayer hardening
Latency/jitter/loss simulation, reconnect, late join, server validation and abuse tests.
**Exit:** reliable match across separate browsers.

### Phase 7 — Visual/performance polish
Benchmark 1080p/1440p/4K, tune quality profiles, test both renderer paths, fix leaks and capture before/after evidence.
**Exit:** documented visual and performance QA.

### Phase 8 — Release readiness
Accessibility, onboarding, settings, telemetry, deployment, secure transport and license audit.
**Exit:** release candidate checklist passed.

## 13. Definition of done

A change is not complete because the code compiles. Require:
- Build and typecheck results
- Relevant unit/integration/e2e tests
- Screenshot or capture for visual changes
- Performance evidence for renderer changes
- Network evidence for multiplayer changes
- Known limitations and rollback notes
- No unapproved replacement of working gameplay

## 14. First Claude Code prompt

Paste this from the root of the existing game repository:

> Read CLAUDE.md and relevant project skills. Act as technical director for this photorealistic browser Prop Hunt project.
>
> Do not start by rebuilding the scene. Inspect the entire repository, package scripts, renderer, game loop, gameplay systems, asset sources and networking. Run existing build/tests. Capture or document the current visual baseline.
>
> Create `docs/architecture/PHOTOREAL_UPGRADE_AUDIT.md` with:
> 1. Architecture and dependency inventory.
> 2. Existing gameplay systems that must be preserved.
> 3. Visual deficiencies ranked by impact.
> 4. Renderer/browser compatibility risks.
> 5. Asset pipeline gaps.
> 6. Performance baseline and measurement method.
> 7. Incremental migration plan with file-level changes.
> 8. Phase 0 and Phase 1 acceptance tests.
>
> Do not install packages, delete assets, replace the renderer or modify gameplay during the audit. Ask before destructive migration. Finish with findings and the smallest safe Phase 1 implementation proposal.

## 15. Official references

- Three.js WebGPU: https://threejs.org/manual/pages/webgpurenderer
- Three.js GLTFLoader: https://threejs.org/docs/pages/GLTFLoader.html
- Three.js Rapier integration: https://threejs.org/docs/pages/RapierPhysics
- Colyseus state: https://docs.colyseus.io/state
- Colyseus rooms: https://docs.colyseus.io/room
- Claude Code skills: https://code.claude.com/docs/en/skills
- Claude Code features: https://code.claude.com/docs/en/features-overview
- glTF: https://www.khronos.org/gltf/

**Version policy:** verify stable versions, peer dependencies, browser support and typings at bootstrap. Commit the tested lockfile; do not blindly copy versions from old tutorials.

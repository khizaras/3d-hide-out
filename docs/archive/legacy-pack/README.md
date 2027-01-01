# AAA-Inspired Prop Hunt — Local Development Blueprint

**Target:** Windows 11 desktop, browser-first 3D multiplayer game  
**Engine:** Three.js + WebGPU (WebGL 2 fallback)  
**Code assistant:** Claude Code, with local-model assistance where compatible  
**Developer GPU:** NVIDIA RTX 5090  
**Working title:** `HIDEOUT` (replace with your own title)

> This blueprint targets an original, polished, AAA-inspired Prop Hunt experience. It is not a plan to reproduce Call of Duty source code, maps, UI, weapon assets, audio, logos, or other protected content. Use the reference for the broad game loop, then build original maps, props, branding, sound, and visual identity.

---

## 1. Executive recommendation

Build a **web-first multiplayer game with a focused vertical slice**, rather than attempting a full Call of Duty-sized production from day one. Three.js can deliver impressive real-time 3D experiences, but it does not provide the complete editor, asset pipeline, networking, animation, gameplay framework, profiling suite, and production tooling of a full commercial game engine. The AAA result will come from disciplined art direction, strong asset creation, lighting, sound, animation, netcode, level design, and optimization—not from installing a large number of packages.

### Recommended stack

| Area | Recommended choice | Why |
|---|---|---|
| 3D rendering | `three` using `WebGPURenderer` and TSL | Modern GPU path, node materials, modern post-processing, WebGL 2 fallback |
| Application shell / menus | React + TypeScript + Vite | Fast development for menus, settings, lobby, HUD and overlays |
| In-game scene | Direct Three.js API | Full control over render loop, camera, object lifecycle and performance |
| Physics | `@dimforge/rapier3d-compat` | WASM-based 3D collision, ray casts and character-controller support |
| Multiplayer | Colyseus 0.18.x | Authoritative Node.js rooms, matchmaking and synchronized state |
| Shared validation | Zod | Validate client messages and shared configuration at runtime |
| Navigation / bots | `recast-navigation` (later phase) | Navmesh pathfinding and crowd features if AI opponents are added |
| Mesh raycast acceleration | `three-mesh-bvh` (profile before adding) | Faster ray queries against complex static geometry |
| Art authoring | Blender → `.glb` | Main environment, prop, collision and animation authoring pipeline |
| Asset optimization | `@gltf-transform/cli` | Mesh/animation compression and texture processing |
| Browser testing | Vitest + Playwright | Unit, integration and multi-client browser testing |
| AI coding workflow | Claude Code skills + agents + Context7 + Playwright MCP | Repeatable task instructions and current documentation access |

**Architecture decision:** React owns the browser UI. Three.js owns the real-time 3D scene. The Colyseus server owns match truth. Keep React state out of the per-frame transform loop; update Three.js objects directly from a frame/update system.

Three.js `WebGPURenderer` is designed to use WebGPU and can fall back to a WebGL 2 backend. It includes TSL and a modern node-based post-processing workflow. Important: legacy `EffectComposer` passes and custom `ShaderMaterial`/`onBeforeCompile()` techniques are not drop-in compatible with the WebGPU path. Use TSL/node materials for effects intended to run on both backends. [Three.js WebGPU renderer](https://threejs.org/manual/pages/webgpurenderer) · [WebGPU post-processing](https://threejs.org/manual/pages/webgpu-postprocessing)

---

## 2. Game vision and design requirements

### 2.1 Core fantasy

A tense, funny, highly readable multiplayer hide-and-seek shooter in which one team disguises itself as ordinary environment objects while the opposing team searches, listens, observes suspicious movement, and uses limited tools to reveal or eliminate hidden players.

The Call of Duty reference describes the familiar two-team structure, a hide phase, periodic prop whistles, decoys, limited prop shape changes and a stun escape ability. Use those as high-level genre references, but give this game its own names, tuning, assets and mechanics. [Reference: Black Ops Cold War Prop Hunt guide](https://www.callofduty.com/blog/2020/12/black-ops-cold-war-prop-hunt-mode-spotlight-guide)

### 2.2 Roles

**Props**
- Spawn as an environment object selected from a map-specific, curated prop catalogue.
- Move, rotate and settle into believable locations.
- Have a short hide window before Hunters are released.
- Emit an audible, spatially positioned clue on a configurable interval.
- Can deploy a limited number of decoys.
- Can change disguise a limited number of times.
- Can use one defensive stun/escape ability with a visible cooldown.
- Win by surviving until the round timer expires.

**Hunters**
- Start in a protected spawn area during the hide phase.
- Search using sight, sound, map knowledge and a limited-use detection tool.
- Can inspect or damage suspicious props through a server-validated action.
- Receive score for correct discoveries; avoid rewarding indiscriminate spam.
- Win by finding all Props before time expires.

### 2.3 First playable ruleset

These values are starting parameters for playtests, **not claimed Call of Duty defaults**. Keep all of them in a server-side `GameRules` configuration so balancing does not require code changes.

| Setting | Initial target |
|---|---:|
| Test lobby | 2–8 players |
| First public-playtest target | 8 players, configurable 2 Hunters / 6 Props |
| Hide phase | 25 seconds |
| Round duration | 240 seconds |
| Prop clue interval | 25–30 seconds, configurable |
| Decoys | 2 charges per Prop |
| Disguise changes | 2 charges per Prop |
| Defensive stun | 1 charge, short effect, server-enforced cooldown |
| Map count for MVP | 1 polished map |
| Initial prop catalogue | 20–30 well-authored objects |

### 2.4 Round state machine

Implement the match as an explicit state machine, never as a set of unrelated booleans:

`WAITING_FOR_PLAYERS → COUNTDOWN → MAP_LOADING → PROP_HIDE → HUNT_ACTIVE → (OVERTIME) → ROUND_RESULTS → INTERMISSION`

Each transition must be validated by the server. Define the entry action, exit condition, timer owner, messages broadcast to clients, and cleanup requirements for every state.

### 2.5 MVP content scope

Build only:
- One original compact map with 3–4 distinct search zones and strong sightline variety.
- One Hunter character presentation and one prop movement presentation.
- 20–30 props with consistent real-world scale and collision profiles.
- One complete round loop, lobby, scoreboard, result screen and rematch flow.
- Spatial footsteps, environmental ambience, prop whistles, decoy sound and detection feedback.
- Keyboard/mouse controls, sensitivity settings, audio sliders, graphics presets and a basic accessibility pass.

Do **not** start with progression, skins, battle passes, ranked matchmaking, bots, multiple maps, destructible environments, vehicles, or a dedicated content editor. Add these only after the round loop is fun and stable.

---

## 3. Technical architecture

```text
Browser client
├── React UI
│   ├── Main menu / lobby / settings
│   ├── HUD / round timer / role / score / ability state
│   └── Accessibility and reconnect overlays
├── Game runtime (TypeScript)
│   ├── Three.js renderer + scene + cameras
│   ├── Input and player controllers
│   ├── Rapier physics adapter
│   ├── Asset and animation managers
│   ├── Spatial audio manager
│   ├── Effects / decals / particles
│   └── Network client + interpolation + prediction
└── WebSocket connection
        │
        ▼
Authoritative Colyseus server (Node.js)
├── Lobby / matchmaking / room lifecycle
├── Match state machine and timers
├── Player roles, abilities, cooldowns and scoring
├── Movement validation and collision checks
├── Visibility / role-specific replication
├── Hit / detection validation and anti-cheat rules
└── Telemetry and structured logs
        │
        ▼
Shared package
├── Message types and Zod schemas
├── GameRules and balance configuration
├── Enumerations and IDs
└── Math / deterministic utility functions
```

### 3.1 Client/server authority rules

The browser is an untrusted presentation and input device. The server must own:
- Team assignment, round transitions, countdowns and win conditions.
- Prop identity, ability charges, cooldowns, scoring and eliminations.
- Accepted movement bounds and impossible-speed checks.
- Detection, stun, decoy placement, prop changes and hit validation.
- Player connection state, reconnect policy and match result.

Clients may predict their own movement for responsiveness, but the server remains authoritative and can correct invalid movement. Use interpolation for remote actors. Do not use client timestamps or client-reported hits as proof that an action succeeded.

**Critical Prop Hunt privacy requirement:** do not broadcast every hidden Prop's exact transform, true player identity, current disguise mapping, cooldowns or secret team-only state to every Hunter client. Design role-specific state views. Hunters should receive public match information and only the information needed to render legitimately observable events. Consider server-side distance/line-of-sight checks for revealing movement, plus deliberately coarse whistle direction/strength cues. This does not make browser cheating impossible, but it avoids handing every client the full hidden-state table.

### 3.2 Network model

- Start with a 20–30 Hz authoritative server simulation/update loop; tune based on profiling and network tests.
- Render locally at the display refresh rate, independent of server update cadence.
- Send player input commands with sequence numbers; validate movement on the server.
- Interpolate remote transforms between received snapshots.
- Add client prediction and reconciliation for the local player only after basic server validation works.
- Validate all messages with Zod at the server boundary; reject unknown fields and out-of-range values.
- Add per-message rate limits and per-player action cooldowns.
- For attacks/detection, use server-side ray/shape queries and a small lag-compensation history if testing proves it necessary.
- Instrument round-trip time, packet loss, server tick duration, correction count and message rate.

Colyseus 0.18 documents authoritative room state, schema synchronization and newer prediction/rollback/lag-compensation capabilities. Match the server, `@colyseus/schema` and `@colyseus/sdk` major versions; its 0.18 migration guide calls out schema and SDK version changes. [Colyseus docs](https://docs.colyseus.io/) · [State synchronization](https://docs.colyseus.io/state) · [0.18 migration](https://docs.colyseus.io/migrating/0.18)

---

## 4. Rendering and visual-quality requirements

### 4.1 Rendering path

Use `three/webgpu` with `WebGPURenderer` and `three/tsl` for new rendering work. Initialize the renderer asynchronously with `await renderer.init()` or use the supported animation-loop approach. Test both the WebGPU backend and the forced WebGL 2 fallback during development.

**Renderer rules**
- Establish a single renderer abstraction in `packages/client/src/engine/rendering/`.
- Add a boot-time capability report: WebGPU available, WebGL 2 fallback, maximum texture size, device pixel ratio and selected quality preset.
- Use physically based `MeshStandardMaterial` / `MeshPhysicalMaterial` where appropriate; introduce custom node materials only when there is a clear visual or performance reason.
- Use TSL for custom surface effects and WebGPU post-processing.
- Do not mix WebGL `EffectComposer` examples into the WebGPU render path without an explicit, tested compatibility layer.
- Provide a low/medium/high/ultra quality setting. Quality settings must change shadow quality, render scale, post effects, foliage density and texture detail—not game rules.

### 4.2 AAA-inspired art direction checklist

**Environment and materials**
- One coherent art direction and controlled color palette.
- Real-world scale; consistent units and pivots.
- PBR materials with authored base color, normal, roughness and metallic data as appropriate.
- High-quality trim sheets and modular material sets for repeated environment construction.
- Decals for wear, dirt, water marks, edge damage and readable environmental storytelling.
- Believable material response: concrete, painted metal, glass, wood, fabric, ceramic, rubber and foliage should not share generic shiny materials.
- Consistent texel density; avoid one-off texture sizes without a documented reason.

**Lighting and atmosphere**
- Establish a strong key-light direction and a readable lighting hierarchy.
- Use HDR environment lighting where appropriate, with carefully tuned exposure and color management.
- Prefer baked/static lighting or precomputed ambient contribution for static interiors; reserve dynamic shadow casting for important moving actors and a small number of lights.
- Add restrained atmospheric fog, dust, light shafts or particles only when they support the art direction and remain performant.
- Avoid excessive bloom, chromatic aberration, motion blur and sharpening. A realistic image needs good assets and lighting before post-processing.

**Animation and responsiveness**
- Smooth camera acceleration, deceleration and rotation.
- Clean first-person weapon/tool animation and prop movement response.
- Footstep cadence, landing feedback, collision response, stun reaction and elimination feedback.
- Animation blending must not create visible snapping when network corrections arrive.

**Level design**
- Distinct macro landmarks for orientation.
- Multiple cover heights, routes, loops, interior/exterior transitions and plausible hiding locations.
- Every prop placement must be deliberately authored and testable; avoid props clipping into walls or floating above surfaces.
- Hunters should be able to read the space without the map becoming visually empty.
- Add map callouts for team communication.

### 4.3 Performance design

- Use `InstancedMesh` or `BatchedMesh` for repeated static objects where appropriate.
- Use frustum culling, distance-based LOD and impostors/billboards for distant detail where visual quality permits.
- Use texture compression (KTX2/Basis) and geometry/animation compression through the asset pipeline.
- Reuse materials and geometries; dispose resources when maps unload.
- Keep physics colliders simpler than render meshes.
- Avoid thousands of individual draw calls for small scene details.
- Use BVH acceleration only for expensive mesh ray queries identified by profiling.
- Stream map chunks and optional assets if the map becomes too large; do not load every future map into memory.

Three.js documents `InstancedMesh` and `BatchedMesh` as tools to reduce draw calls. `GLTFLoader` supports several glTF compression and material extensions, including meshopt and Basis texture compression. [InstancedMesh](https://threejs.org/docs/pages/InstancedMesh.html) · [BatchedMesh](https://threejs.org/docs/pages/BatchedMesh) · [GLTFLoader](https://threejs.org/docs/pages/GLTFLoader.html)

### 4.4 Initial performance targets

Treat these as acceptance targets to measure and tune, not guaranteed outcomes:

| Metric | Initial goal |
|---|---:|
| Main gameplay target on RTX 5090 | 4K / 60 FPS at Ultra, after profiling |
| Broad desktop compatibility target | 1440p / 60 FPS on a capable mid/high-range GPU |
| Frame budget at 60 FPS | 16.7 ms total |
| Map load | Show a staged progress indicator; avoid blocking the UI |
| Memory | No continuous GPU/CPU memory growth across repeated map reloads |
| Network | No visible rubber-banding in a local 2-client test under normal conditions |
| Recovery | Clean reconnect or clear return-to-menu on disconnect |

Add a telemetry overlay showing FPS, frame time, draw calls, triangles, geometries, textures, renderer backend, GPU timing where available, physics step time, server tick time, RTT and correction count.

---

## 5. Physics, movement and interaction requirements

Use Rapier as the physics/collision system. Rapier provides a character controller and scene queries including ray casting. Start with a kinematic character controller for Hunters and a separate movement/collider profile for Props. [Rapier character controller](https://rapier.rs/docs/user_guides/javascript/character_controller/) · [Rapier scene queries](https://rapier.rs/docs/user_guides/javascript/scene_queries/)

### Hunter movement
- First-person camera with configurable mouse sensitivity and FOV.
- Grounded movement, acceleration, friction, jump, crouch and step handling.
- Head-height and eye-height collision checks.
- Camera smoothing without input latency.
- Server validation of maximum speed, vertical movement, jump cadence and impossible transitions.

### Prop movement
- Third-person or close-follow camera with a clear view of the disguise silhouette.
- Use a simplified collider that approximates the prop's gameplay footprint.
- Scale movement speed by prop size/weight category, but do not make large props unusably slow.
- Define safe rotation rules and tilt limits for each prop class.
- Prevent wall penetration, floor clipping and unstable physics when switching disguises.
- Server validates allowed prop IDs, transform bounds, speed and ability cooldowns.

### Interaction and detection
- Use physics ray casts for Hunter interaction and server-side hit validation.
- Separate visual mesh, interaction collider and movement collider.
- Create explicit layers/groups for world geometry, players, props, decals, triggers and effects.
- Do not use visible mesh triangles as the only authoritative collision representation.

---

## 6. Audio requirements

Audio is a core gameplay system, not a final polish task. Use the Three.js `AudioListener` attached to the active camera and `PositionalAudio`/Web Audio for spatial cues. [Three.js AudioListener](https://threejs.org/docs/pages/AudioListener.html)

Minimum audio categories:
- Map ambience and local environmental loops.
- Material-dependent footsteps for Hunters and Props.
- Prop whistle with spatial positioning, attenuation and occlusion/reverb treatment where practical.
- Decoy placement and decoy movement cues.
- Disguise-switch and stun effects.
- Hunter detection, hit confirmation, elimination and round-state stingers.
- UI navigation and accessibility cues.

**Important fairness rule:** the audio cue must communicate direction and broad proximity, not expose a hidden player's exact world coordinate. Tune it by controlled playtesting, including headphones and stereo speakers. Include master/music/SFX/voice sliders and a mute option.

---

## 7. Asset creation and optimization pipeline

### 7.1 Authoring flow

`Blender source (.blend) → validated export (.glb) → optimization (glTF Transform) → asset manifest → Three.js loader → in-game validation`

Blender's glTF 2.0 exporter supports meshes, materials, textures, cameras, animations, skinning and related glTF features. Use `.glb` for packaged game assets unless a specific workflow needs separate files. [Blender glTF export manual](https://docs.blender.org/manual/en/5.4/addons/scene_gltf2.html)

### 7.2 Asset naming and structure

```text
assets/
  maps/<map-id>/
    source/
    export/
    textures/
    audio/
    manifest.json
  props/<prop-id>/
    source/
    export/<prop-id>.glb
    thumbnail.png
    prop.config.json
  characters/
  materials/
  audio/
  ui/
```

Naming examples:
- `prop_crate_wood_a.glb`
- `prop_fan_table_a.glb`
- `map_coastal_depot_blockout.glb`
- `mat_painted_metal_blue_01`

Every prop config must include: stable ID, display name, map availability, scale, pivot convention, gameplay collider dimensions, movement class, interaction category, material category, allowed disguise variants and thumbnail path.

### 7.3 Optimization pipeline

Install the CLI:

```powershell
npm install --global @gltf-transform/cli
```

Inspect and optimize each GLB before it enters the game repository. Example workflows from glTF Transform include geometry compression with Meshopt/Draco, texture resizing, WebP, and KTX2/Basis Universal compression. Test the resulting asset in the actual Three.js loading path; do not assume an asset is correct because the CLI completed. [glTF Transform CLI](https://gltf-transform.dev/cli)

Suggested pipeline policy:
- Keep editable `.blend` source files outside the runtime bundle.
- Export clean `.glb` files with consistent scale, transforms and pivots.
- Use Meshopt for geometry and animation compression where suitable.
- Use KTX2/Basis for GPU-friendly texture delivery after validating the KTX2 loader/transcoder setup.
- Create low/medium/high LODs for large environment assets.
- Generate simple collision meshes separately from the render mesh.
- Generate thumbnails and metadata automatically.
- Add asset validation for missing textures, huge dimensions, invalid transforms, unreasonably high triangle counts and duplicate IDs.

### 7.4 Asset sources and licensing

Use original assets or sources with clear commercial-use rights. Track each asset's author, source URL, license, attribution requirements, modification status and version in an asset register. Do not copy the Call of Duty maps, props, character models, sound effects, logos, UI or textures.

---

## 8. Recommended dependencies and tools

Install only the core stack first. Add optional libraries when a feature requires them.

### 8.1 Core frontend packages

```powershell
pnpm add three react react-dom @dimforge/rapier3d-compat @colyseus/sdk zod
pnpm add -D vite @vitejs/plugin-react typescript @types/react @types/react-dom
```

### 8.2 Core server packages

```powershell
pnpm add colyseus @colyseus/schema zod
pnpm add -D tsx typescript
```

Keep Colyseus server, `@colyseus/schema` and `@colyseus/sdk` on mutually compatible 0.18.x releases. Use the current Colyseus starter and migration guide when scaffolding; do not copy stale 0.16/0.17 examples without checking the installed API.

### 8.3 Quality and development packages

```powershell
pnpm add -D vitest @playwright/test eslint prettier
```

Install optional packages only when needed:

```powershell
# Accelerated triangle-level ray queries
pnpm add three-mesh-bvh

# Navmesh pathfinding / future AI opponents
pnpm add recast-navigation @recast-navigation/three

# Three.js development stats / debug controls (choose a small set)
pnpm add stats-gl lil-gui
```

`recast-navigation` is for navigation and potential AI opponents; it is not required for the first human-vs-human Prop Hunt prototype. `three-mesh-bvh` is also optional—profile first.

### 8.4 Asset toolchain

- **Blender:** environment blockout, props, UVs, PBR materials, collision meshes, animation and GLB export.
- **glTF Transform CLI:** optimize/compress GLB assets.
- **Image editor / texture painter:** choose a tool you already own; keep texture sources and licenses traceable.
- **Audio editor / DAW:** create and master original positional audio and ambience.
- **Git + Git LFS:** source control for code and large binary art assets; establish file-size rules before the asset library grows.

### 8.5 What not to install on day one

- Do not add React Three Fiber unless you explicitly decide to express the scene declaratively in React. This blueprint uses direct Three.js for the game runtime. If you later choose R3F, use versions compatible with your React major version; current R3F documentation marks v10 as beta/alpha-era while v9 is the stable React 19 pairing.
- Do not use `@react-three/rapier` in a direct Three.js scene; it is the R3F wrapper. Use Rapier's JavaScript API directly.
- Do not use the legacy WebGL `EffectComposer` pipeline as the primary WebGPU post-processing architecture.
- Do not add a database, Redis, Kubernetes or a complex deployment stack before local multiplayer works.
- Do not install many overlapping MCP servers. More tools do not automatically improve code quality.

---

## 9. Claude Code plugins, MCP tools, skills and agents

These are four different things:
- **Claude Code plugin:** packaged commands, skills, agents, hooks and/or MCP servers that Claude Code can install from a marketplace.
- **MCP server:** connects Claude Code to an external tool or documentation source.
- **Skill:** reusable project-specific instructions stored as `SKILL.md`.
- **Subagent:** a specialist Claude worker with its own instructions and tool permissions.

### 9.1 Recommended MCP integrations

| Integration | Priority | Use | Recommendation |
|---|---|---|---|
| Context7 MCP | Required | Query current Three.js, Rapier, Vite, React and Colyseus documentation | Add it early; ask Claude to resolve the exact installed library version before generating API code |
| Playwright MCP | Required for QA | Operate/test the running browser game and inspect browser behavior | Use for UI and exploratory testing; use Playwright test runner for repeatable automated tests |
| GitHub MCP | Optional | Search repository, inspect issues/PRs, CI and code | Add after creating a GitHub repo; limit write permissions unless needed |
| Blender MCP | Optional / experimental | Trigger Blender tasks from an agent | Do not make this a dependency. Prefer Blender Python scripts and repeatable CLI export for the initial asset pipeline |

Playwright offers an MCP server for agentic browser interaction. Context7 offers an MCP endpoint for current library documentation. GitHub maintains an official MCP server. Review tool permissions and source before adding any server that can modify files or repositories. [Playwright MCP](https://playwright.dev/docs/getting-started-mcp) · [Context7 MCP](https://context7.com/docs/resources/all-clients) · [GitHub MCP](https://github.com/github/github-mcp-server)

Example setup commands (check the current Claude Code CLI syntax for your installed version):

```powershell
# Context7 remote MCP
claude mcp add --transport http context7 https://mcp.context7.com/mcp

# Playwright MCP (local stdio process)
claude mcp add --transport stdio playwright -- npx -y @playwright/mcp@latest
```

If either command differs in your Claude Code version, use `claude mcp --help` and the official [Claude Code MCP documentation](https://code.claude.com/docs/en/mcp). Keep project MCP configuration under source control only when the configuration is safe for every contributor; never commit API keys.

### 9.2 Claude Code marketplace plugins

Use the official marketplace as the starting point. Open Claude Code and run `/plugin` to inspect the available catalogue, review what each plugin adds, and install only what you need. A useful baseline is a reviewed code-review workflow and commit/PR workflow; the exact plugin names and availability can change, so verify in the marketplace rather than relying on a copied list. Official installation documentation: [Install and manage Claude Code plugins](https://code.claude.com/docs/en/plugins/install).

### 9.3 Project skills supplied with this pack

The included `.claude/skills/` folder contains these skills:

1. `game-design-architecture` — feature scope, game-state design, data contracts and architecture decisions.
2. `threejs-rendering` — WebGPU/TSL, scene architecture, PBR, lighting, post-processing and draw-call discipline.
3. `player-physics` — Rapier controller, camera, movement, collision and server-validated motion.
4. `prop-hunt-gameplay` — prop catalogue, round state machine, abilities, balance and role-specific visibility.
5. `colyseus-netcode` — current Colyseus 0.18 APIs, authority, input protocol, interpolation, privacy and anti-cheat.
6. `environment-art-pipeline` — Blender, GLB conventions, colliders, materials, LOD, compression and asset validation.
7. `spatial-audio` — whistles, footsteps, 3D attenuation, cue fairness and audio settings.
8. `performance-qa` — frame/network budgets, Playwright, profiling, visual regression and release gates.

The official Colyseus skill is also worth adding because its current docs warn that older Colyseus examples and imports are common sources of agent mistakes:

```powershell
npx skills add colyseus/skill
```

Review the skill files before trusting any third-party skill. Skills are instructions, not guarantees; Claude must still run tests and inspect the installed package API. [Claude Code skills](https://code.claude.com/docs/en/skills) · [Colyseus agent skill](https://docs.colyseus.io/getting-started)

### 9.4 Recommended specialist subagents

The included `.claude/agents/` files define task-scoped helpers:
- `graphics-engineer` — rendering, shaders/TSL, lighting and profiling.
- `multiplayer-engineer` — Colyseus room, replication, validation and reconnect.
- `gameplay-engineer` — role mechanics, round state and ability implementation.
- `technical-artist` — Blender export, GLB validation and asset budgets.
- `qa-performance-reviewer` — tests, browser traces, memory leaks and performance regressions.

Use subagents for isolated research/review or well-bounded implementation tasks. Keep the main Claude Code session responsible for architecture and integration. Claude Code supports project-level agent files under `.claude/agents/`. [Claude Code subagents](https://code.claude.com/docs/en/sub-agents)

---

## 10. Local LLM strategy: Muse Glimmer, Qwen 4 and Inkling

You already have local models available. Use them as a **model pool to benchmark**, not as three agents editing the same codebase simultaneously.

### Recommended division of work

| Workload | Model strategy |
|---|---|
| Architecture decisions and multi-file implementation | Use the model that passes the strongest Claude Code tool-use and code-correctness benchmark; do not assume model names imply capability |
| Small isolated TypeScript tasks | Delegate to a local model after it passes the test suite on a small sample task |
| Documentation summaries and API comparisons | Local model with Context7 or official docs supplied as context |
| Code review | Use a separate model/agent as reviewer; it must cite files/lines and reproduce findings with tests |
| Blender scripts / asset metadata | Local model can draft scripts; run in a disposable test scene first |

### Required compatibility check

Claude Code expects an Anthropic-compatible API. A server exposing only an OpenAI-style `/v1/chat/completions` endpoint is not automatically compatible. Before routing Claude Code through a local gateway, verify that the endpoint implements the Anthropic Messages API shape, streaming, tool-use/function-call semantics, model names and all required headers supported by your Claude Code version.

If using an Anthropic-compatible endpoint through Unsloth Studio or another local gateway:
- Confirm the exact base URL and `/v1/messages` behavior from the gateway documentation.
- Run a minimal tool-use test before asking the model to edit the game.
- Verify that the model can call tools, read files, apply patches and continue after tool results—not merely return source code in chat.
- Keep a known-good Claude Code model/provider configuration available as fallback.
- Do not assume every local model supports reliable multi-step agent loops or the same tool schema.

### Benchmark every model on the same five tasks

1. Create a minimal Three.js WebGPU scene using the installed version's API.
2. Implement a Rapier kinematic character controller with collision-safe movement.
3. Create a Colyseus 0.18 room using the installed schema and SDK APIs.
4. Diagnose a deliberately failing Playwright test using its trace/report.
5. Make a bounded change, run tests, and provide an accurate diff summary without editing unrelated files.

Score each task for API correctness, successful tool execution, test pass rate, scope control, and recovery from errors. Use whichever model performs best per task. Keep only one model actively consuming the RTX 5090 VRAM at a time unless you have measured a reliable multi-model memory plan.

---

## 11. Repository structure

Use a pnpm workspace monorepo:

```text
hideout/
├── CLAUDE.md
├── README.md
├── package.json
├── pnpm-workspace.yaml
├── .gitignore
├── .env.example
├── .claude/
│   ├── agents/
│   └── skills/
├── apps/
│   ├── client/                  # Vite + React + Three.js
│   └── server/                  # Colyseus authoritative server
├── packages/
│   ├── shared/                  # Zod schemas, message types, game rules
│   ├── game-config/             # maps, props, balancing configuration
│   └── asset-tools/              # validation and manifest scripts
├── assets/
│   ├── maps/
│   ├── props/
│   ├── characters/
│   ├── materials/
│   ├── audio/
│   └── ui/
├── docs/
│   ├── architecture/
│   ├── gameplay/
│   ├── networking/
│   └── art-pipeline/
└── tests/
    ├── integration/
    ├── e2e/
    └── performance/
```

### Client module boundaries

```text
apps/client/src/
├── app/                         # React shell and route/menu state
├── ui/                          # HUD, lobby, settings, scoreboard
├── game/
│   ├── bootstrap/
│   ├── engine/                  # renderer, scene, frame loop, resize
│   ├── cameras/
│   ├── input/
│   ├── movement/
│   ├── physics/
│   ├── entities/                # player, prop, decoy
│   ├── systems/                 # round presentation, interaction, effects
│   ├── assets/
│   ├── audio/
│   ├── networking/
│   └── debug/
└── styles/
```

### Server module boundaries

```text
apps/server/src/
├── index.ts
├── rooms/
├── matchmaking/
├── match/
│   ├── state-machine.ts
│   ├── rules.ts
│   ├── scoring.ts
│   └── abilities/
├── simulation/
├── visibility/
├── validation/
├── networking/
├── telemetry/
└── tests/
```

---

## 12. Development phases and acceptance gates

### Phase 0 — Foundation
- Create the pnpm workspace, strict TypeScript configuration and CI baseline.
- Create Vite client, Three.js renderer bootstrap and Colyseus server.
- Confirm WebGPU startup and WebGL 2 fallback.
- Add a debug overlay and a basic map with a floor, walls, light and camera.

**Gate:** clean install and launch from a fresh clone; no TypeScript errors; both renderer paths boot.

### Phase 1 — Single-player greybox
- Build one blockout map using primitive geometry.
- Implement Hunter movement and camera.
- Implement Prop movement and prop disguise switching locally.
- Add Rapier collision and interaction ray tests.
- Add a placeholder HUD and debug teleports.

**Gate:** movement feels predictable; no falling through floors or walking through walls; no memory growth during repeated scene reloads.

### Phase 2 — First playable Prop Hunt loop
- Implement server-owned match states and team assignment.
- Add hide phase, hunt phase, round timer and results.
- Add prop catalogue and validated prop selection.
- Add whistle, decoy, disguise change and stun abilities.
- Add scoring, elimination and win conditions.

**Gate:** one complete round can be played from lobby to results using a local server and multiple browser clients.

### Phase 3 — Multiplayer correctness
- Add input sequence numbers, server movement validation and interpolation.
- Add reconnect handling and room cleanup.
- Add role-specific state projection and hidden-state privacy tests.
- Add server-side action/hit validation and rate limits.
- Test latency and packet-loss simulations.

**Gate:** two or more clients remain synchronized; invalid movement/actions are rejected; Hunters are not sent hidden Prop transforms.

### Phase 4 — Art and audio vertical slice
- Replace the blockout with one original, art-directed map.
- Finish 20–30 props, thumbnails, colliders and LODs.
- Add PBR materials, lighting, environmental detail and decals.
- Add final-feeling character/prop animation and core spatial audio.
- Add map ambience and polished HUD feedback.

**Gate:** one map looks coherent from spawn to every search zone; all props are readable and correctly grounded; sound cues are understandable and fair.

### Phase 5 — Optimization and release hardening
- Profile GPU, CPU, memory, physics and server tick.
- Optimize GLB assets and textures.
- Add graphics presets and quality fallback.
- Add Playwright tests for lobby, round flow, reconnect and results.
- Run repeated map load/unload and long-session tests.
- Add crash/error reporting and structured logs.

**Gate:** measured performance meets the chosen target on the target machine; no memory leak across repeated sessions; all critical E2E tests pass.

### Phase 6 — Content expansion
Only after the vertical slice passes: second map, more props, bots, progression, cosmetics, server deployment, account system, matchmaking and live operations.

---

## 13. Testing and definition of done

Every gameplay feature must include:
- Unit tests for pure rules/math and validation.
- Server tests for accepted/rejected messages and state transitions.
- Client integration tests for scene changes and asset cleanup.
- At least one Playwright E2E test for the user-visible path.
- A short profiling note for features that add geometry, materials, effects, physics bodies or network traffic.

### Minimum test matrix

| Test | Expected result |
|---|---|
| Hunter attempts to join during active round | Server follows configured late-join policy |
| Prop sends an invalid prop ID | Server rejects request without changing state |
| Prop exceeds max movement speed | Server corrects or rejects movement and records the violation |
| Hunter sends an impossible detection/hit request | Server validates geometry, state, range and cooldown before accepting |
| Hidden Prop is not visible to Hunter | Hunter client receives no secret transform/identity mapping |
| Player disconnects and reconnects | State is restored or player is cleanly removed per policy |
| Map loads and unloads repeatedly | GPU resources and listeners are disposed; memory stabilizes |
| Decoy is placed | Correct visual/audio behavior; does not become a real player or expose the true Prop state |
| Round timer reaches zero | Server resolves winner once and broadcasts one result |
| WebGPU unavailable | WebGL 2 fallback boots with compatible quality settings |

### Pull request / change acceptance checklist

- [ ] Correct current APIs verified against installed documentation.
- [ ] No secrets or local absolute paths committed.
- [ ] Strict TypeScript passes.
- [ ] Lint and format checks pass.
- [ ] Relevant unit/integration/E2E tests pass.
- [ ] No unrelated files changed.
- [ ] Performance implications documented for rendering/network changes.
- [ ] Map/prop/audio assets have source and license records.

---

## 14. First local setup checklist (Windows)

Install or verify:
- Windows 11 with current NVIDIA driver.
- Node.js LTS and pnpm.
- Git for Windows.
- Claude Code CLI.
- VS Code (or your preferred editor).
- Blender current stable/LTS release.
- Chrome or Edge current stable for WebGPU testing.
- Git LFS if the art repository will contain large source assets.

Then:

```powershell
# Create the project
mkdir hideout
cd hideout
git init
pnpm init

# Add workspace file and folders from the structure in this document.
# Create apps/client, apps/server and packages/shared.

# Install the client dependencies in apps/client
# Install the server dependencies in apps/server
# Add shared types/schemas in packages/shared.

# Start both dev processes (define scripts in the root package.json)
pnpm dev
```

Use the current official Colyseus scaffold if you want the server generated for you:

```powershell
pnpm create colyseus-app@latest apps/server
```

Keep the client and server in the same repository but run as separate processes. A local browser client can connect to `http://localhost:2567` (or the configured local Colyseus address). Production connections must use HTTPS/WSS.

---

## 15. First Claude Code instruction

After copying this pack into the project root, open Claude Code in the repository and give it this prompt:

```text
Read CLAUDE.md and the project skills before changing files.

Act as the lead technical architect for an original, browser-first, AAA-inspired
Prop Hunt game built with direct Three.js, WebGPURenderer/TSL, React UI,
Rapier physics and an authoritative Colyseus 0.18 server.

Do not implement the whole game in one pass. First inspect the repository and
installed toolchain. Verify current APIs against official documentation through
Context7 or the official docs. Produce:
1. A short architecture assessment.
2. A proposed pnpm workspace and exact package versions compatible with each other.
3. A task breakdown for Phase 0 only.
4. Risks and validation commands.

Then implement Phase 0 only: workspace, strict TypeScript, Vite client shell,
Three.js WebGPU renderer with WebGL2 fallback, Colyseus server scaffold, a basic
greybox scene and a debug telemetry overlay. Add tests for renderer startup and
server health. Do not create final art, do not invent APIs, and do not begin
Phase 1 until Phase 0 builds and tests pass.

Keep all gameplay authority on the server. Never expose hidden Prop transforms
or secret team state to Hunter clients. Keep the render loop independent from
React re-render cycles. Do not edit unrelated files. At the end, report files
changed, commands run, test results, performance measurements, and unresolved
risks.
```

---

## 16. Critical risks and honest expectations

1. **Three.js is a rendering library, not a complete AAA game engine.** You will implement or integrate substantial systems yourself: gameplay framework, editor workflows, animation/state handling, networking, audio, asset streaming, debugging and build/release infrastructure.
2. **WebGPU browser support and behavior differ by browser, operating system and driver.** Keep the WebGL 2 fallback working and test it deliberately. Do not make a critical feature rely exclusively on a WebGPU-only path until your supported browser matrix is fixed.
3. **AAA visual quality is art-content intensive.** One excellent map with a curated prop set is a better first milestone than a large generic world with placeholder models.
4. **Multiplayer fairness is difficult.** Hidden-state privacy, movement validation, server-side detection and latency handling need explicit design and testing from the beginning.
5. **Local LLM agent reliability varies.** Tool calling, patching, context use and current API knowledge must be benchmarked. Do not let an unverified local model modify the whole codebase without tests and review.
6. **Do not over-engineer infrastructure.** A local Colyseus server and a small browser test matrix are sufficient for the first playable build.

If your non-negotiable target is the same production scale and fidelity as a current Call of Duty release, Three.js is the wrong foundation; Unreal Engine 5 would be the more realistic production engine. If the target is a focused, visually impressive, browser-first Prop Hunt game with original art and a small competitive loop, the architecture above is a reasonable path.

---

## 17. Reference links

### Three.js and graphics
- [Three.js WebGPURenderer](https://threejs.org/manual/pages/webgpurenderer)
- [Three.js WebGPU post-processing](https://threejs.org/manual/pages/webgpu-postprocessing)
- [Three.js GLTFLoader](https://threejs.org/docs/pages/GLTFLoader.html)
- [Three.js InstancedMesh](https://threejs.org/docs/pages/InstancedMesh.html)
- [Three.js BatchedMesh](https://threejs.org/docs/pages/BatchedMesh)
- [Three.js AudioListener](https://threejs.org/docs/pages/AudioListener.html)

### Physics, multiplayer and validation
- [Rapier JavaScript character controller](https://rapier.rs/docs/user_guides/javascript/character_controller/)
- [Rapier scene queries](https://rapier.rs/docs/user_guides/javascript/scene_queries/)
- [Colyseus documentation](https://docs.colyseus.io/)
- [Colyseus state synchronization](https://docs.colyseus.io/state)
- [Colyseus TypeScript SDK](https://docs.colyseus.io/getting-started/typescript)
- [Colyseus 0.18 migration guide](https://docs.colyseus.io/migrating/0.18)
- [Zod](https://zod.dev/)

### Asset pipeline
- [Blender glTF 2.0 export](https://docs.blender.org/manual/en/5.4/addons/scene_gltf2.html)
- [glTF Transform CLI](https://gltf-transform.dev/cli)
- [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh)
- [Recast Navigation JS](https://github.com/isaac-mason/recast-navigation-js)

### Claude Code and QA
- [Claude Code skills](https://code.claude.com/docs/en/skills)
- [Claude Code subagents](https://code.claude.com/docs/en/sub-agents)
- [Claude Code plugins](https://code.claude.com/docs/en/plugins/install)
- [Claude Code MCP](https://code.claude.com/docs/en/mcp)
- [Playwright MCP](https://playwright.dev/docs/getting-started-mcp)
- [Context7 MCP](https://context7.com/docs/resources/all-clients)
- [GitHub MCP server](https://github.com/github/github-mcp-server)
- [Call of Duty Prop Hunt reference guide](https://www.callofduty.com/blog/2020/12/black-ops-cold-war-prop-hunt-mode-spotlight-guide)

---

**End of blueprint.** Keep this document as the project's top-level development specification and update it whenever an architecture decision changes.

# HIDEOUT — Claude Code Project Instructions

## Mission
Build an original, browser-first, AAA-inspired multiplayer Prop Hunt game using direct Three.js, `WebGPURenderer`/TSL with WebGL 2 fallback, React UI, Rapier physics and an authoritative Colyseus 0.18 server.

## Non-negotiable engineering rules
1. Read the relevant `.claude/skills/*/SKILL.md` before work in that area.
2. Verify APIs against the installed package version and official documentation. Do not copy stale examples from old Three.js or Colyseus releases.
3. Implement one vertical-slice phase at a time. Never attempt the entire game in one change.
4. The server owns team assignment, match state, abilities, cooldowns, scoring, movement validation and hit/detection validation.
5. Do not replicate hidden Prop transforms, identity mappings, cooldowns or other secret state to Hunter clients.
6. Keep React for menus/HUD/settings. Do not drive per-frame Three.js transforms through React state.
7. Keep rendering, physics, networking and UI behind clear module boundaries.
8. Use strict TypeScript. Validate all untrusted network messages at the server boundary.
9. Prefer simple, measurable systems over premature abstractions. Do not add packages without explaining the need.
10. Every change must include relevant tests and a clear report of commands run and results.

## Renderer rules
- Primary path: `three/webgpu` and `three/tsl`.
- Test WebGPU and WebGL 2 fallback.
- Initialize WebGPURenderer asynchronously as required by the installed Three.js version.
- Use TSL/node materials for custom WebGPU effects.
- Do not assume legacy `EffectComposer`, `ShaderMaterial`, `RawShaderMaterial` or `onBeforeCompile()` code is compatible with WebGPURenderer.
- Reuse materials/geometries and dispose GPU resources on map unload.

## Gameplay rules
- Match transitions must be an explicit server-owned state machine.
- All abilities are server-validated and cooldown-limited.
- Use separate visual meshes, gameplay colliders and interaction colliders.
- Keep all rule values in typed, server-owned configuration.
- Never use client-reported hits, client timers or client role claims as authority.

## Workflow
1. Inspect repository state and relevant files before editing.
2. State the smallest proposed change and acceptance criteria.
3. Check current documentation if an API is uncertain.
4. Implement the smallest coherent vertical slice.
5. Run typecheck, lint, unit/integration/E2E tests relevant to the change.
6. Inspect `git diff` for unrelated edits, secrets, generated binaries and accidental asset churn.
7. Summarize files changed, checks run, test outcomes and unresolved risks.

## Scope control
Do not add monetization, progression, accounts, ranked matchmaking, bots, multiple maps, or live operations until the first complete local multiplayer round is stable. Do not copy Call of Duty assets, maps, UI, audio, branding or protected content. Create original game content.

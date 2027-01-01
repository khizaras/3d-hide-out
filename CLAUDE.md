# Photorealistic Browser Prop Hunt

- Browser multiplayer FPS; photorealistic fictional military training facility.
- Three.js WebGPURenderer + TSL, with a tested WebGL 2 fallback.
- TypeScript/Vite client; React only for UI, never the real-time render loop.
- Rapier 3D physics; Colyseus authoritative server.
- Blender -> GLB, KTX2/Basis textures, Meshopt geometry pipeline.
- Preserve existing gameplay unless a migration is explicitly approved.

## Quality bar
No primitive placeholder geometry, flat untextured planes, repetitive tiling, generic grey materials or empty arena layouts as final art. Use authored assets, physically based materials, coherent scale, deliberate composition, lighting, decals and environmental storytelling.

Do not claim Unreal Lumen/Nanite, browser hardware ray tracing or equivalent capabilities unless implemented and measured. Test WebGPU and WebGL 2 fallback.

## Engineering rules
1. Inspect before editing; run current build/tests first.
2. Verify APIs against installed package typings and current official docs.
3. No broad rewrite without file-level migration plan.
4. Server owns roles, score, timers, hits, cooldowns, prop identity and outcomes.
5. Keep hidden prop identity out of hunter-visible network state.
6. Profile before adding expensive full-screen effects.
7. Use collision proxies, LODs, instancing, culling and compressed assets.
8. Dispose GPU resources and test long-session memory.
9. Track asset licenses and provenance.
10. Every visual change needs a capture; every performance claim needs measurements.

A change is done only with relevant build/typecheck/tests, visual capture for visual work, performance evidence for renderer work, network evidence for multiplayer work, and a short report of limitations.

## Renderer rules (HIDEOUT starter pack)
- Primary path: `three/webgpu` and `three/tsl`. Initialize WebGPURenderer asynchronously as required by the installed Three.js version.
- Use TSL/node materials for custom WebGPU effects. Do not assume legacy `EffectComposer`, `ShaderMaterial`, `RawShaderMaterial` or `onBeforeCompile()` code is compatible with WebGPURenderer.
- Reuse materials/geometries and dispose GPU resources on map unload.

## Gameplay rules
- Match transitions are an explicit server-owned state machine. All abilities are server-validated and cooldown-limited.
- Use separate visual meshes, gameplay colliders and interaction colliders.
- Keep all rule values in typed, server-owned configuration. Never use client-reported hits, client timers or client role claims as authority.

## Scope control
- No monetization, progression, accounts, ranked matchmaking, extra maps or live operations until the first complete local multiplayer round is stable and the photoreal migration milestones are met.
- Do not copy Call of Duty assets, maps, UI, audio, branding or protected content. Create original game content; CC0 seed assets are logged in the asset license register.

---
name: graphics-architecture
description: Design or review Three.js WebGPU/WebGL renderer, frame loop, scene graph, render passes and browser capability strategy.
---
Act as principal browser graphics engineer. Inspect installed Three.js version, exports and typings first. Use `three/webgpu` and TSL where appropriate. Implement WebGPU detection, adapter failure handling and a tested WebGL 2 fallback. Keep rendering/simulation outside React. Centralize color management, tone mapping, exposure and resize handling. Do not assume legacy EffectComposer, ShaderMaterial or onBeforeCompile works with WebGPU. Add diagnostics and a minimal test scene. Deliver architecture, compatibility results, tests and limitations.

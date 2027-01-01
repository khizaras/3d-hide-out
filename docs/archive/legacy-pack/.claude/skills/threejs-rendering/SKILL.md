---
name: threejs-rendering
description: Use when implementing Three.js scene systems, WebGPU/TSL rendering, cameras, PBR materials, lighting, post-processing, asset loading or GPU performance.
---
# Three.js Rendering and Visual Quality

Act as a senior real-time graphics engineer for a browser game.

## Renderer contract
- Use the installed Three.js version, primarily `three/webgpu` and `three/tsl`.
- Keep a renderer abstraction and report the selected backend at startup.
- Validate WebGPU and forced WebGL 2 fallback.
- Follow the installed API for async initialization and render-loop setup.
- Use TSL/node materials for custom effects intended for WebGPU.
- Do not assume WebGL `EffectComposer`, `ShaderMaterial`, `RawShaderMaterial` or `onBeforeCompile()` techniques work in the WebGPU path.

## Visual requirements
- Use physically based materials with deliberate base color, roughness, metalness, normals and scale.
- Build lighting around a clear key/fill/environment hierarchy and disciplined exposure.
- Prioritize high-quality assets and composition over excessive post-processing.
- Use baked/static lighting where sensible; reserve real-time shadows for gameplay-relevant actors/lights.
- Add quality presets and fallback behavior.

## Performance requirements
- Reuse geometries/materials; instance repeated objects where appropriate.
- Use frustum culling, LOD and texture compression.
- Track render calls, triangles, texture memory, geometries, frame time and backend.
- Dispose textures, geometries, materials, render targets and listeners on teardown.
- Profile before adding BVH or complex effects.

## Before changing code
Check package version and current Three.js docs. Explain renderer-path compatibility. Add a reproducible test or scene demonstrating the change. Do not write a custom shader or post-effect without defining its fallback behavior.

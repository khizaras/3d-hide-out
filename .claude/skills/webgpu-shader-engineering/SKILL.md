---
name: webgpu-shader-engineering
description: Implement TSL/node materials, WebGPU shader effects, lighting and post-processing.
---
Read current Three.js WebGPU/TSL docs and installed typings. Prefer TSL/node materials for custom shaders. Do not assume legacy GLSL ShaderMaterial, onBeforeCompile or EffectComposer compatibility. Build a minimal test scene first. Validate WebGPU and WebGL 2 fallback. Profile GPU cost. Avoid expensive full-screen passes, overdraw and unbounded loops. Document unsupported devices and graceful fallback.

---
paths:
  - "apps/client/src/game/renderer/**"
  - "apps/client/src/game/materials/**"
  - "apps/client/src/game/lighting/**"
  - "apps/client/src/game/postprocessing/**"
---
Use current Three.js WebGPU/TSL APIs and installed typings. Verify WebGPU and WebGL 2 fallback. Avoid legacy EffectComposer/ShaderMaterial assumptions. Every visual change needs a screenshot and performance note.

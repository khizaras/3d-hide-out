---
name: performance-audit
description: Profile Three.js browser rendering, memory, asset loading, CPU/GPU frame time and client performance.
---
Capture baseline first. Measure CPU and GPU separately; report percentiles and 1% lows. Test representative scenes at 1080p/1440p/4K and record browser/backend. Inspect draw calls, triangles, texture memory, shadows, transparency and post passes. Apply LOD, instancing, culling, streaming and compression based on evidence. Check allocations and GPU disposal during map changes and long sessions. Do not promise 4K/120 without reproducible representative multiplayer measurements.

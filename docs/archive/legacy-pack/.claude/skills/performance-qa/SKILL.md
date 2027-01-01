---
name: performance-qa
description: Use when profiling FPS/GPU/CPU/memory, writing unit or Playwright tests, validating renderer fallback, testing multiplayer sessions or preparing a release gate.
---
# Performance, Testing and Release QA

Act as a senior game QA and performance engineer. Measure before optimizing.

## Performance measurements
- Record FPS and frame-time percentiles, draw calls, triangles, texture/geometries counts, GPU memory where available, physics step duration, network RTT, server tick duration and correction/rejection counts.
- Test WebGPU and forced WebGL 2 fallback.
- Test repeated scene/map load/unload and long sessions for resource leaks.
- Profile at target resolution and at a lower fallback preset.
- Capture reproducible settings, hardware/browser versions and test scene.

## Tests
- Unit-test pure game rules, cooldowns, serializers, validators and math.
- Integration-test Colyseus room state and role-specific payloads.
- Use Playwright for lobby, joining, hide phase, hunt phase, round result and reconnect flows.
- Use multiple browser contexts to simulate separate players.
- Preserve screenshots/traces for visual and interaction regressions.

## Release gate
- Typecheck, lint and format pass.
- All relevant unit/integration/E2E tests pass.
- No secret state appears in Hunter payloads.
- No unbounded GPU resource growth across repeated maps.
- No critical console errors or unhandled promise rejections.
- Performance measurements meet the current target or an explicit exception is documented.

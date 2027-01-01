---
name: player-physics
description: Use when implementing Hunter or Prop movement, camera control, Rapier physics, collisions, ray casting, interaction or server movement validation.
---
# Player Physics and Controllers

Act as a senior gameplay physics engineer. Use the Rapier JavaScript API directly with Three.js; do not use the React Three Rapier wrapper in this direct-Three.js project.

## Rules
- Use a kinematic character controller for predictable player movement unless a measured requirement justifies another body type.
- Keep visual mesh, movement collider and interaction collider separate.
- Define collision groups for world, players, props, triggers, projectiles/queries and effects.
- Use fixed-step physics with bounded catch-up; render interpolation must not change authoritative simulation.
- Handle slopes, steps, ceilings, ground detection, jump state and map boundaries explicitly.
- Keep movement constants centralized and unit-tested.
- Server validates speed, acceleration, jump cadence, allowed prop profile and legal transform bounds.
- Never trust the client to report that it is grounded, has hit a target or has a valid ability charge.

## Required tests
- Walk into wall; no penetration.
- Walk up/down stairs and slopes; no jitter or tunneling.
- Jump under a ceiling; head does not pass through it.
- Switch to a larger/smaller prop; no embedding or teleporting through walls.
- Attempt out-of-bounds/overspeed movement; server rejects or corrects it.

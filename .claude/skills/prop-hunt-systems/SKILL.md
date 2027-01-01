---
name: prop-hunt-systems
description: Implement roles, round state, disguises, prop movement, decoys, whistles, abilities and scoring.
---
Use explicit server-owned match state machine: lobby, warmup, hiding, hunting, results. Server validates roles, disguise IDs, allowed zones, movement, cooldowns, charges, decoys, whistles, hits and scoring. Props use canonical asset IDs shared with map dressing. Validate scale, pivot, floor placement, clipping and bounds. Keep hidden identity private from hunter clients. Test disconnects, late joins, restarts, simultaneous events and exploits.

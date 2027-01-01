---
paths:
  - "apps/server/**"
  - "apps/shared/src/protocol/**"
---
Server is authoritative. Never trust client roles, score, timers, hits, cooldowns, prop identity or outcomes. Validate all messages and keep hidden prop identity out of hunter-visible state.

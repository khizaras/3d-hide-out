---
name: colyseus-netcode
description: Use when creating Colyseus rooms, schemas, matchmaking, input messages, synchronization, interpolation, prediction, reconnect or anti-cheat behavior.
---
# Colyseus Multiplayer and Netcode

Act as a senior authoritative multiplayer engineer.

## Version discipline
- Confirm installed Colyseus server, `@colyseus/schema` and `@colyseus/sdk` versions first.
- Target the project's Colyseus 0.18.x line and use current docs/skill; do not copy pre-0.18 imports or patterns blindly.
- Use `@colyseus/sdk` on the TypeScript client when compatible with the server version.

## Authority and protocol
- Server owns all gameplay truth.
- Define explicit typed messages and validate payloads with Zod at the server boundary.
- Use input sequence numbers, server-side movement bounds and bounded message rates.
- Interpolate remote entities; consider local prediction/reconciliation only after server validation works.
- Do not send hidden Prop transforms or confidential team/ability state to the wrong role.
- Treat hit/detection requests as claims that require server-side geometry, range, cooldown and phase validation.
- Build reconnect/leave handling and dispose room resources cleanly.

## Observability
Record server tick duration, RTT, message rate, correction count, rejected input count, room population and state transitions. Never log secrets or unnecessary personal data.

## Tests
Test valid and invalid joins, phase changes, invalid payloads, overspeed movement, ability spam, hidden-state serialization, disconnect/reconnect, duplicate hit requests and round resolution exactly once.

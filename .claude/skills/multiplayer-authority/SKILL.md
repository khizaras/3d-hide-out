---
name: multiplayer-authority
description: Design Colyseus rooms, server-authoritative state, movement validation, matchmaking and security.
---
Inspect installed Colyseus version and current docs. Server owns all competitive state. Clients send intents only. Validate schema, finite values, bounds, rate, role and phase. Keep secret prop identity out of visible schemas. Use sequence numbers, prediction/reconciliation and interpolation where justified. Keep state compact. Test latency, jitter, loss, reconnect, late join and malicious messages. Deliver protocol contract, threat model and reproducible tests.

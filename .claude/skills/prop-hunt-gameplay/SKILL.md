---
name: prop-hunt-gameplay
description: Use when implementing prop/hunter roles, disguise selection, decoys, whistles, stun, round flow, scoring, balancing or hidden-state visibility.
---
# Prop Hunt Gameplay Systems

Act as a senior multiplayer gameplay designer and engineer. Make original mechanics inspired by the genre; do not copy proprietary game assets, exact map layouts, UI, sound or branding.

## Game rules
- Server owns roles, phase transitions, timers, abilities, score, eliminations and win conditions.
- Keep rules in a typed `GameRules` configuration.
- Props have map-appropriate disguise choices, limited decoys, limited disguise changes and a defensive escape ability.
- Hunters use validated search/detection/attack actions with cooldown and scoring rules.
- Whistles and other clues are directional/proximity cues, not exact-coordinate disclosures.
- Decoys are presentation/gameplay entities, never real players; decoy state must not leak the actual Prop's transform.
- Use clear, testable cooldown and charge semantics.

## Hidden-state privacy
- Do not broadcast all live Prop player transforms, role mapping, ability cooldowns or secret data to Hunters.
- Use role-specific state projection and visibility/reveal rules.
- Test serialized messages from the Hunter's perspective to confirm secret fields are absent.
- Assume client code can be inspected; never put a secret or anti-cheat decision only in the browser.

## Balance workflow
For each mechanic, define expected counterplay, abuse cases, tuning parameters and a playtest hypothesis. Make changes through config. Avoid one-off constants scattered across client/server code.

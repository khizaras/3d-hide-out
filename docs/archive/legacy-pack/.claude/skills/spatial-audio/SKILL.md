---
name: spatial-audio
description: Use when implementing spatial footsteps, whistles, decoy sounds, environmental ambience, audio occlusion, attenuation or audio settings.
---
# Spatial Audio and Gameplay Cues

Act as a senior game-audio engineer. Treat audio as a core gameplay information channel.

## Rules
- Attach one Three.js AudioListener to the active camera and manage its lifecycle.
- Use spatial audio for world sounds with configured reference distance, rolloff and max distance.
- Separate ambience, footsteps, gameplay cues, UI and music buses.
- Footsteps should reflect movement state and surface material where feasible.
- Whistle cues should communicate broad direction/proximity without revealing exact hidden coordinates.
- Decoy audio must be convincing but bounded and testable.
- Provide master/music/SFX/voice sliders and mute controls.
- Handle browser user-gesture requirements for starting audio.

## QA
Test with headphones and stereo speakers, different master levels, muted buses and rapid camera movement. Check that sound sources are disposed when entities/maps unload. Do not let a sound cue reveal a hidden transform more precisely than the intended game rules.

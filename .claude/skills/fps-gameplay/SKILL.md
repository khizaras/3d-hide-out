---
name: fps-gameplay
description: Implement FPS camera, pointer lock, movement, input, collision, weapon feel and interactions.
---
Preserve current bindings. Use Pointer Lock with focus/unlock recovery. Separate fixed-step movement from render. Use Rapier collision proxies and ray/sweep tests. Tune camera height, acceleration, friction and air control. Add sensitivity, invert-Y, FOV and key bindings. Use client prediction and server reconciliation; interpolate remote players. Test stairs, slopes, edges, ceilings, prop collisions and jitter. Favor competitive clarity over excessive camera effects.

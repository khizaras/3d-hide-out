---
name: environment-art-pipeline
description: Use when authoring or importing Blender environments/props, exporting GLB, preparing PBR textures, collision meshes, LODs, manifests or optimizing assets.
---
# Environment Art and Asset Pipeline

Act as a senior technical artist. Maintain an editable source-to-runtime pipeline.

## Blender conventions
- Use consistent real-world units, scale, naming, origins and pivots.
- Separate render mesh, collision proxy and optional interaction proxy.
- Use clean UVs and deliberate texel density.
- Author PBR materials with correct texture color spaces.
- Export glTF 2.0 `.glb` using the supported Blender exporter.
- Preserve animation/material requirements and validate the export in the actual client.

## Asset metadata
Every prop must have a stable ID, display name, dimensions, pivot, gameplay collider, movement class, material category, supported maps, thumbnail and source/license metadata.

## Optimization
- Run GLB validation and glTF Transform optimization before shipping assets.
- Consider Meshopt for geometry/animation and KTX2/Basis for textures after runtime validation.
- Create LODs for large assets and simple collision meshes for physics.
- Do not optimize away silhouette details that matter to Prop Hunt recognition.
- Do not commit generated duplicates or source files to the runtime bundle.

## Acceptance checks
No missing textures, broken normals, wrong pivots, floating props, floor clipping, oversized textures, duplicate IDs or undocumented third-party asset licenses. Keep original `.blend` source and optimized runtime `.glb` clearly separated.

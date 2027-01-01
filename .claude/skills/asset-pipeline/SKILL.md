---
name: asset-pipeline
description: Maintain Blender to GLB runtime pipeline, LODs, collision proxies, KTX2, Meshopt and asset manifests.
---
Keep Blender/source textures separate from runtime exports. Export glTF/GLB with stable naming, scale, transforms and pivots. Create LODs and simple collision proxies. Use KTX2/Basis and Meshopt where appropriate; Draco only when justified. Configure GLTFLoader, KTX2Loader and MeshoptDecoder for installed Three.js version. Manifest must include ID, path/hash, dimensions, pivot, materials, LODs, collision, gameplay tags, license and memory estimate. Validate missing textures, normals, scale, file size and provenance.

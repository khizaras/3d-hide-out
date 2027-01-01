# Asset License Register

One row per `ASSET_MANIFEST` entry (`packages/shared/src/assetManifest.ts`).
`tools/asset-pipeline/validate.mjs` cross-checks this file against the
manifest **both ways** (decision D13): every manifest entry has exactly one
row here, keyed by the `file` column, with matching license and source; and
every row here maps back to exactly one manifest entry. The register never
over- or under-counts (CLAUDE.md rule 9) — when an entry is removed, delete
its row in the same commit (decision D10).

Attribution policy (D13): any CC-BY-4.0 fetch must record author + license
URL in its row and be credited on the `?gallery=1` route label. An in-game
credits screen is deferred (recorded limitation if first used). `original`
(code-authored) entries use `repo:`-prefixed in-repo paths as their source.

Fixed columns (the validator parses them by position):
`entry | name | author | license | source | file | date`

- `entry` — manifest key: the `propId` for props, `kind` or `kind:label` for
  obstacle entries.
- `file` — the manifest `file` value, relative to
  `apps/client/public/assets/props/` (props) or `.../obstacles/` (obstacles).
- `date` — date the row was added (ISO).

| entry | name | author | license | source | file | date |
|---|---|---|---|---|---|---|
| prop_crate_wood_a | Wooden Military Crate | Poly Haven contributors | CC0-1.0 | https://polyhaven.com/a/wooden_military_crate | wooden_military_crate/wooden_military_crate_1k.gltf | 2027-01-01 |
| prop_barrel_rust | Wine Barrel 01 | Poly Haven contributors | CC0-1.0 | https://polyhaven.com/a/wine_barrel_01 | wine_barrel_01/wine_barrel_01_1k.gltf | 2027-01-01 |
| prop_table_wood | Dining Table | Poly Haven contributors | CC0-1.0 | https://polyhaven.com/a/dining_table | dining_table/dining_table_1k.gltf | 2027-01-01 |
| obstacle:crate | Wooden Military Crate (obstacle seed) | Poly Haven contributors | CC0-1.0 | https://polyhaven.com/a/wooden_military_crate | ../props/wooden_military_crate/wooden_military_crate_1k.gltf | 2027-01-01 |
| obstacle:barrel | Wine Barrel 01 (obstacle seed) | Poly Haven contributors | CC0-1.0 | https://polyhaven.com/a/wine_barrel_01 | ../props/wine_barrel_01/wine_barrel_01_1k.gltf | 2027-01-01 |
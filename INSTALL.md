# Install

1. Extract this pack into the root of your existing game repository.
2. Merge (do not blindly overwrite) `CLAUDE.md` and `.claude/` with existing project instructions.
3. Keep `.claude/skills/`, `.claude/agents/` and `.claude/rules/` at repository root.
4. Open Claude Code from that root.
5. Start with the Phase 0 audit prompt in `AAA_PROP_HUNT_PHOTOREAL_BLUEPRINT.md`.

## Skills
`/graphics-architecture`, `/photoreal-environment`, `/pbr-material-authoring`, `/asset-pipeline`, `/webgpu-shader-engineering`, `/fps-gameplay`, `/prop-hunt-systems`, `/multiplayer-authority`, `/performance-audit`, `/visual-qa`.

Claude Code discovers project skills from `.claude/skills/<skill-name>/SKILL.md`. Agent definitions are in `.claude/agents/`; path rules are in `.claude/rules/`.

Local Muse Glimmer and Qwen models are optional assistants for bounded work such as review, test generation, docs and asset metadata. The skill pack does not automatically connect local models to Claude Code tools; configure routing separately. Avoid concurrent edits to the same files; use isolated branches/worktrees.

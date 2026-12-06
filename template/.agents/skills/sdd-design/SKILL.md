---
name: sdd-design
description: Use in an interactive session to plan and review product screens with the human product owner, using any design tool.
---

# Product design

The human is the product owner and decides product behavior. Propose design options; ask only about decisions that change scope or risk. Follow `.agents/skills/sdd/SKILL.md` for the business contract.

Use `node .sdd/sdd.ts find "words"` and `show ID` to identify relevant capabilities and acceptance criteria before designing screens.

## Record and review designs

- Keep `docs/design/README.md` current with the design tool, source-file location, and export convention.
- Put the relevant AC IDs on each screen or frame, for example `Catalog / Grid [CAT-AC-003]`.
- Export one PNG snapshot per screen to `docs/design/<capability>/<screen>.png`. Reference each snapshot from the change's `design.md`.
- Review the design with the proposal. A design never overrides a business rule; return conflicts or missing behavior to the product owner as a proposed change.
- Have developers compare the built UI with the snapshot side by side. Reviewers check the comparison and confirm any `MANUAL` criteria.

## Optional: FigCraft

- Use `design_context` to read frames, `export` or `export_assets` for snapshots and assets, and `compare_design` to compare a built-page capture with a frame.
- Use `sync_mappings` with `figcraft.connect.json` for component mappings.
- The MCP server reads and writes only its configured folders: export there, then copy the snapshots into `docs/design/`.
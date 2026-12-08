---
name: sdd-design
description: Use in an interactive session to plan and review product screens with the human product owner, using any design tool.
---

# Product design

The human is the product owner and decides product behavior. Propose design options; ask only about decisions that change scope or risk. Follow `.agents/skills/sdd/SKILL.md` for the business contract.

Use `node .sdd/sdd.ts find "words"` and `show ID` to identify relevant capabilities and acceptance criteria before designing screens.

## Record and review designs

- Keep `docs/design/README.md` current with the design tool, source-file location, and export convention.
- Keep the editable design source in the repository (`docs/design/<product>.<ext>`), versioned with the specs it shows. It is the UI the developers implement; a file outside the repository is invisible to reviewers and to the factory.
- Put the relevant AC IDs on each screen or frame, for example `Catalog / Grid [CAT-AC-003]`.
- Export one PNG snapshot per screen to `docs/design/<capability>/<screen>.png` and reference it from the change's `design.md`: people review the design on GitHub without the design tool.
- Export images, icons and vectors the product ships into the product's asset folder named in `docs/design/README.md`, never by hand-copying.
- Review the design with the proposal. A design never overrides a business rule; return conflicts or missing behavior to the product owner as a proposed change.
- Have developers compare the built UI with the snapshot side by side. Reviewers check the comparison and confirm any `MANUAL` criteria.

## Optional: FigCraft

- `.omp/mcp.json` starts FigCraft's MCP server (`figcraft-cli`) confined to the repository, on your computer and in the factory's container alike, so the source file, snapshots and assets are all read and written here.
- Use `open_file` on the source, `design_context` to read frames, `export` for snapshots, `export_assets` (`dir` relative to the repository root) for shipped assets, and `compare_design` to compare a capture of the built UI with a frame.
- `sync_mappings` keeps `figcraft.connect.json` at the repository root: which code component implements which design component. Export it after creating components, import it before building screens.
- Save the source with `save_file` to `docs/design/<product>.figcraft` and commit it with the snapshots.

## Delegate

When you delegate, send screen and design-file work to the `designer` agent and its review to `design-reviewer`; the default `task` agent is for code.

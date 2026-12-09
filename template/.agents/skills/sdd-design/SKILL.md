---
name: sdd-design
description: Use in an interactive session to plan and review product screens with the human product owner, using any design tool.
---

# Product design

The human is the product owner and decides product behavior. Propose design options; ask only about decisions that change scope or risk. Follow `.agents/skills/sdd/SKILL.md` for the business contract.

Use `node .sdd/sdd.ts find "words"` and `show ID` to identify relevant capabilities and acceptance criteria before designing screens.

## Record and review designs

- Keep `docs/design/README.md` current with the design tool, source-file location, and frame-reference convention.
- Keep the editable design source in the repository (`docs/design/<product>.<ext>`), versioned with the specs it shows. It is the UI the developers implement; a file outside the repository is invisible to reviewers and to the factory.
- Name each frame with the AC IDs it shows, for example `Catalog / Grid [CAT-AC-003]`.
- In the change's `design.md`, record the repository-relative source path and each exact frame name, with its stable node ID when the tool provides one. Add the page or layer path if needed to identify the frame unambiguously.
- Render review screenshots on demand and keep UI comparison captures temporary. Do not commit or upload either to GitHub, even if an older product template asks for one PNG per screen. Report frame references and findings as text.
- Export images, icons and vectors the product ships into the product's asset folder named in `docs/design/README.md`, never by hand-copying.
- Review the design with the proposal. A design never overrides a business rule; return conflicts or missing behavior to the product owner as a proposed change.
- Have developers compare the built UI with the referenced frames. Reviewers render the frames on demand and report any `MANUAL` criteria still requiring the product owner's verification.

## Optional: FigCraft

- `.omp/mcp.json` starts FigCraft's MCP server (`figcraft-cli`) confined to the repository, on your computer and in the factory's container alike, so the source file and shipped assets are read and written here.
- Open the source with `open_file`; use the recorded node ID with `design_context` and `screenshot` to read and render that frame. Write the ID in `design.md` as, for example, `Catalog / Grid [CAT-AC-003]` (`figcraft://node/20756`).
- Use `export_assets` (`dir` relative to the repository root) for shipped assets. Use `compare_design` with the frame ID and a temporary capture of the built UI inside the worktree; remove the capture before staging changes.
- `sync_mappings` keeps `figcraft.connect.json` at the repository root: which code component implements which design component. Export it after creating components, import it before building screens.
- Save the source with `save_file` to `docs/design/<product>.figcraft` and commit it.

## Delegate

When you delegate, send screen and design-file work to the `designer` agent and its review to `design-reviewer`; the default `task` agent is for code.

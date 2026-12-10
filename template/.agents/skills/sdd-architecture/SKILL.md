---
name: sdd-architecture
description: Use in an interactive session to shape product architecture, acceptance-test strategy, and technical decisions with the human architect.
---

# Product architecture

The human is the architect and decides technical direction. Present trade-offs; ask only about decisions that change scope or risk. Follow `.agents/skills/sdd/SKILL.md` for shared SDD rules and acceptance-test conventions.

Use `node .sdd/sdd.ts find "words"` and `show ID` to identify affected capabilities and business rules before proposing technical changes.

## Maintain the architecture record

- Keep `docs/architecture/README.md` current: context and boundaries, building blocks, runtime and deployment view, quality goals mapped to NFR IDs, constraints, and acceptance-test strategy.
- Record durable technical decisions in `docs/adr/NNNN-title.md` with status, context, decision, consequences, and when to revisit.
- Never put technical decisions in OpenSpec proposals. Put per-change technical notes in that change's `design.md`.

## Make acceptance tests runnable

- Define a small driver that reaches the product through its public interface; keep test assertions separate from how the system is started and called.
- Keep AC IDs literal in test names or data, as described in the `sdd` skill.
- Set `test_command` in `.sdd/settings.json` to run the acceptance suite and write JUnit or TRX results under `.sdd/results/`.
- Add the product toolchain and test prerequisites to `.paseo/factory/Dockerfile`. Configure `worktree.setup` in `paseo.json` to install product dependencies; keep `npm ci --prefix .sdd` in that setup.
- Design for the Linux container. A desktop UI needs a headless-capable stack or a separate CI runner; record the chosen approach and trade-offs in an ADR.

## Start with a walking skeleton

Make the first implementation a thin end-to-end slice that proves one acceptance criterion through the real product interface. Build it in an interactive session, because it fixes the stack, the test driver, `test_command` and the factory's Dockerfile: for a greenfield baseline it is code-only work that ends with `node .sdd/sdd.ts check --require <that AC>` green; for a new capability it is a change delivered like any other. After the walking skeleton and factory setup, set `"plan": "auto"` in `.sdd/factory.json` to let the planner deliver the remaining untested criteria. Once every criterion has acceptance coverage, recommend `require_all_criteria: true` and `frozen_acceptance: true` in `.sdd/settings.json`.

## Delegate

When you delegate, send architecture documents and ADRs to the `analyst` agent; the default `task` agent is for code, including the walking skeleton.

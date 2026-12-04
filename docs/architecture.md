# Architecture and decisions

## Decision 1: OpenSpec owns requirements

A living spec is a canonical, current behavioral contract. A change contains only proposed deltas, tasks and optional design. Native OpenSpec validates and archives the completed delta into the canonical spec. History is kept for audit but is not current context. We choose OpenSpec for its capability model and native delta lifecycle rather than implementing a second merger or layering BMAD and Spec Kit on top.

Upstream: [CLI](https://openspec.dev/docs/cli), [agent contract](https://github.com/Fission-AI/OpenSpec/blob/main/docs/agent-contract.md). OpenSpec is pinned to 2.2.0; upgrade only after running the integration test. The npm install pins the top-level version, not all transitive package dependencies.

## Decision 2: Progressive disclosure without a second truth store

Catalog scans canonical specs on disk, extracting only a bounded Purpose summary and ID for the agent. Search is lexical and returns the highest matching entries (default 30). It does not need a maintained duplicate search index. Context produces explicit file paths, not a bulk concatenation. Delta directories identify capabilities being changed; the per-change context.json adds relevant unchanged capability IDs. Optional direct neighbors are suggestions, not recursively loaded. The agent must inspect full relevant contracts and expand its scope when dependencies are discovered. An empty or weak search is not proof of no relevant requirement. Archive access is explicitly opt-in. Current implementation details come from source and tests, not historical design notes.

A capability is a cohesive observable responsibility, not a ticket, class, technical measurement or arbitrary file-size unit. Keep names stable; change boundaries only in a dedicated reviewed migration. Prefer splitting genuinely independent business responsibilities as they grow. Flat IDs simplify v0.1 path validation; nested domains, semantic retrieval and automated dependency extraction are deferred until measured need. Context is not hard-enforced by the harness. A skill can guide discovery but cannot stop another tool or system prompt from loading files. A separate agent receives a change ID and relevant paths, not a copy of the whole conversation.

## Decision 3: Branch-local change state and independent gate

Default branch contains living specs and immutable historical archives, not an active backlog. Keep unapproved or unfinished work on its own branch or in an external tracker. One active change per delivery branch and one archived delivery per PR avoid ambiguity and nondeterministic ordering. A partial implementation is not an excuse to archive a larger plan; split independently accepted work before finalizing.

The finish wrapper fails on zero tasks, incomplete tasks, missing artifacts, invalid context IDs and strict validation errors. It then invokes native archive without skip flags and checks postconditions. The user/agent must run real product tests and review first; the wrapper does not run arbitrary product commands or attest their results. No automatic rollback is attempted after a failed archive: inspect and reconcile the Git diff, preserving unrelated work.

The required PR job checks the resulting tree, rejects active changes and changes to prior archive entries, and requires a new archived delivery for configured product paths. It reconstructs the merge-base canonical snapshot in an isolated temporary directory and replays the one new archived delta using the pinned upstream CLI. The replayed specs must equal the PR living specs (CRLF normalized). Canonical edits without an archive fail. This catches skipped synchronization and direct canonical edits without implementing another merger. Re-run after rebase/merge-base changes. Configure branch protection and up-to-date merges; otherwise CI is advisory and a stale PR can still land. Do not use the gate for initial baseline import before establishing that baseline. This policy deliberately rejects archived-history edits; exceptional migrations require explicit reviewed policy changes.

CI cannot prove semantic alignment with code or stop a dishonest author who edits the policy itself. Protect tooling/config/workflow via review rules; run actual product tests in independent CI. Product paths must cover all desired behavior surfaces. The provided check runs on PRs, not arbitrary local chat. This is a workflow guardrail, not an authorization or sandbox boundary.

## Decision 4: portable layer, minimal adapters

Python standard library provides cross-platform commands and a copy installer. AGENTS.md and Copilot instructions contain a small always-read entry point; the same skill carries the lifecycle. Product-specific stack, commands, architecture and tests remain local. Generated OpenSpec skills may coexist but do not own completion policy. No custom agent harness or mandatory multi-agent topology. For harnesses that ignore repository instructions, configure an adapter explicitly and verify with a real session.

## Evaluation and future changes

Measure actual harness behavior against representative changes: documents/tokens read, requirements missed, completion without archive, verification quality, review iterations. Compare against vanilla OpenSpec; do not claim token reductions before measurement. Consider persistent indexes or requirement-level retrieval only after profiling large repositories. Add stronger CI integration or harness hooks only if needed; avoid extra artifacts by default.

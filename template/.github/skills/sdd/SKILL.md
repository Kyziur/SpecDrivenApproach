---
name: sdd
description: Manage product changes from normal conversation through scoped capability discovery, OpenSpec planning, implementation, verification, sync and archive. Use for feature requests, bug fixes, refactors, and product specification maintenance.
---

# Product delivery

Use this workflow for product changes, even when the user does not mention SDD. Do not start a change for questions, read-only investigations or brainstorming unless asked. If interrupted, inspect status and Git diff before resuming; never infer completion from chat history.

## Discover and propose

1. Run `python .sdd/sdd.py status` and inspect the current branch/diff. Resume the matching change or report an unrelated active change; never silently switch, close, or overwrite it.
2. Run `python .sdd/sdd.py catalog "keywords"`. It returns only IDs and bounded Purpose summaries. Try synonyms or browse the catalog if results are weak. Pick the smallest relevant set; run `python .sdd/sdd.py context <id> ...`. Read those living specs in full; consider suggested neighbors only if their contracts can be affected. Inspect current source/tests and local instructions in affected areas. Expand when evidence requires it, not to an arbitrary token budget. Do not search archives or unrelated changes by default.
3. Create one OpenSpec change using the `spec-driven` schema. Draft a concise proposal, delta specs for actual behavioral changes, and checkable tasks. Optional design only for real technical choices. For behavior-neutral work set `skip_specs: true` in `.openspec.yaml` (no fake requirements). Store extra relevant existing capability IDs in `context.json` as `{"read": ["id"]}`; changed capability IDs are inferred from delta paths. New capabilities need a durable Purpose. Do not edit canonical specs directly.
4. Show scope, proposed behavioral changes, and verification plan. Obtain user approval before ambiguous, breaking, or significant design decisions; a clear request to implement an already agreed small change is sufficient. A planning-only request stops here. Keep proposals on their branch, not in the default branch.

## Implement and review

5. Run `python .sdd/sdd.py context --change <id>` and load the returned paths. Consider `consider_related` only when relevant. Recompute context when scope expands and update `context.json` if another contract matters. Delegate using the change ID and relevant path references, not the whole conversation. Reviewer must inspect original user intent, delta, relevant canonicals, diff and tests, independently when available. Archive and other changes are opt-in history, never baseline truth.
6. Implement tasks, execute relevant tests, and check completed tasks only after verification. Record actual commands, results, review and any limitations in `verification.md` (concise, no invented results). If tests fail, evidence is absent, scope is unresolved, or requested review is pending, leave the change active and report the blocker. Do not archive partially delivered work; split a separately approved follow-up into its own branch/change.

## Finish and resume

7. For successful delivery run `python .sdd/sdd.py finish <id>`. This checks all task boxes, required artifacts, context references and strict OpenSpec validation; native OpenSpec archive merges deltas and moves the change. Never pass skip/no-validate flags or bypass the wrapper. Review the resulting canonical diff and archive. If archive or subsequent validation fails, inspect Git diff; do not claim delivery, do not blindly retry, and do not discard unrelated edits.
8. Commit product, tests, updated canonicals, and archived change together. Run `python .sdd/sdd.py gate --base <target-branch>` after commit; the PR check independently replays the archived delta against the merge base. Resolve discrepancies rather than suppressing the gate. Report result, remaining work and verification limits. Do not merge without permission.

Read `.sdd/settings.json` for product path coverage and capability hints. Product-specific verification rules remain in repository instructions and CI. The CLI provides navigation and checks, not semantic proof or control over the model's entire context.

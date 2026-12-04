---
name: sdd
description: Drive product changes from normal conversation with scoped requirements, stable identifiers, traceable implementation/tests, and verified OpenSpec archive. Use for feature requests, fixes, refactors and spec maintenance.
---

# Product delivery

Work from the product root. Use `node .sdd/sdd.ts <command>` (or installed `sdd`). Read-only questions need no change. Never assume chat history is the delivery state.

## Discover and specify
1. Run `status` and inspect Git diff; resume the matching change or report an unrelated active change. No silent switches or deletion. The state derives from OpenSpec artifacts, checkboxes and verification gates. Follow `allowedNextAction`; blockers must be resolved, not waived implicitly.
2. Use `catalog "keywords"` then `search "keywords"` for bounded requirement metadata, `show ID` for one complete requirement/scenario, `related ID` for its family/neighbor suggestions, and `trace ID` for implementation/test locations. Use synonyms or browse IDs if search is weak. Read relevant living contracts in full when necessary, inspect affected source/tests and local instructions. Expand on evidence, not by reading all specs. Archives are opt-in history, never baseline truth.
3. Use `new CHANGE`, then `status` and `instructions CHANGE ARTIFACT` to follow native OpenSpec artifact dependencies. Write a concise proposal, delta, required design (short if no technical trade-off), checkable tasks, and `context.json` with `{"read":["unchanged-related-capability"]}`. Changed capability IDs are inferred from delta paths. For behavior-neutral changes use native `skip_specs: true` in change metadata; do not invent requirements. Keep unfinished work on its branch; split separately approved follow-ups before delivery.
4. Use headings `### Requirement: [DOMAIN-BR-001] Title` (FR/BR/NFR), `#### Scenario: [DOMAIN-AC-001] Title`. IDs are globally unique, permanent and never renumbered/recycled. Use `next-id DOMAIN KIND` to suggest new IDs without loading history into context (candidate, not a reservation; revalidate after rebase); preserve full headings and scenario names for native merge, use native RENAMED for title changes. No separate AC/BR documents. Show scope, delta and verification plan; get explicit approval for ambiguous, significant or breaking decisions. Planning-only stops here. Approval is conversational, not a fabricated machine state.

## Implement and verify
5. Run `context --change CHANGE`. Read relevant delta and canonical requirements, not all project documents; consider suggested neighbors only if contracts may be affected. Use `show` for individual canonical requirements when safe, read the full relevant spec when interactions matter. Delegate change ID and relevant references, not chat history. Expand context manifest if scope expands.
6. Implement and annotate code with standalone comments `// sdd:implements DOMAIN-BR-001` near the owning behavior; annotate tests with `// sdd:tests DOMAIN-AC-001` near the actual test (adapt comment syntax to language). Multiple IDs can be space/comma separated. Use configured source/test paths. Remove stale references for retired behavior. Manual AC verification requires a reviewed reason/procedure in settings and actual execution recorded in evidence. Do not add dummy markers or tests just to pass coverage.
7. Execute real product tests (including relevant boundary cases); mark tasks complete only after work is verified. Record commands, actual results, reviewer findings/limitations in `verification.md`. Reviewer inspects original intent, delta, relevant canonicals, diff, tests and mapping independently when available; required review must be complete before archive. A failed test or unresolved review is a blocker.
8. Run `verify CHANGE`: strict native validation + temporary replay previews resulting canonicals, checks stable IDs and full resulting trace coverage against actual working code/tests. Resolve missing/stale IDs or mapping errors. It does not execute product tests; no fabricated evidence. Run `status` to see blockers and next action.

## Finish
9. Run `finish CHANGE` only after successful product verification; it re-verifies, invokes native archive and compares real canonicals to preview. Inspect canonical and archive diffs. Never use native archive shortcuts, skip flags, direct canonical edits or bypass the gate. If failure partially modifies files, inspect Git diff before recovery; do not discard unrelated edits.
10. Commit product, tests, canonicals and archive together; run `gate --base TARGET` on clean committed checkout. Required CI independently replays the archived delta against merge base, validates stable IDs and trace coverage, and checks delivery paths. Keep product CI/review required. Report result/limitations; do not merge without permission.

This is a guardrail, not a context sandbox or semantic proof. The tool cannot independently attest human approval, test adequacy or whether a model actually read only the suggested files.

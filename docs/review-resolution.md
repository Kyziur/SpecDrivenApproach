# Review findings — resolution in v0.4

v0.4 changes the model: the business specification and its acceptance tests are the contract; code is not traced. Many earlier findings disappear with the mechanisms they were about. Regression tests in `tests/sdd.test.ts` cover the rows marked with a test.

## Tightening after the hands-on trial

| Topic | Resolution |
| --- | --- |
| Loosening a test to get green | Edited or removed tests of unchanged rules are listed; `frozen_acceptance` fails them. Test |
| Expected values duplicated in tests | Scenario examples tables, written to `.sdd/examples.json` for tests in any language. Test |
| Ledger in CI cache could expire | Removed; literal-ID rule instead. Test |

## Review of v0.4 (a4d0faa)

| Finding | Resolution |
| --- | --- |
| P1 non-zero test exit passed CI | Exit code ≠ 0 or a signal fails `check`/`ci`; reports are still evaluated for diagnostics. Test |
| P1 CI accepted an archive with unchecked tasks | Delivery replays read native status and task progress of the archive as written; only work-in-progress previews tick tasks. Test |
| P2 coverage proven only by reports could be lost | Criteria may only be named literally (a runtime-built test name is an error), so the base/PR text search catches every dropped test. Replaced the short-lived CI-cache ledger. Test |
| P2 empty run under-reported untested criteria | One evaluation path for empty and non-empty runs. Test |
| P2 invalid anchor disabled conflict checks; rebase moved the anchor early | Delivery requires a valid ancestor anchor; `rebase` keeps the old anchor until `--resolved`. Tests |
| Changed-criterion rule gave false passes and blocks | Now a review hint in `check` and the PR summary; the changed criterion must still pass |

## Second review of v0.3 (77de1dd)

| Finding | v0.4 |
| --- | --- |
| N1 `SDD-Skip` only on the last commit, invisible | Removed. Code-only work needs no declaration; acceptance tests protect the business. Test: rewrite from scratch, dropped test |
| N2 status spoofable, `pull_request_target` adds nothing | One `pull_request` job with base-owned tool and settings, no write token; CI summary in the job. Workflow protection documented |
| N3 agent self-signs manual verification | Manual marker lives in the scenario text, so it is a reviewed business change; listed in the CI summary. Test |
| N4 draft with code always red | Drafts run report-only; proposals are detected from the diff, not the draft flag |
| N5 whole AGENTS.md/CLAUDE.md are policy | Removed; only the base-owned `.sdd/` matters |
| N6 every unclassified path needs a policy PR | Removed; no path classification |
| N7 `new` binds to HEAD | `new` anchors on the merge-base with the configured base branch. Test |
| N8 tests run twice | Tests run once per check; no baseline worktree |
| N9 OpenSpec calls grow with capabilities | Code-only PRs run no OpenSpec; parity only for touched capabilities |
| N10 duplicate skills | One skill plus an identical Claude Code copy; vendor wrappers removed |
| N11 documentation drift | Documentation rewritten for v0.4 |

## First review of v0.2 (c7f8427)

| Finding | v0.4 |
| --- | --- |
| F1 fail-open defaults | No path scopes to leave empty; required criteria come from specs and tests |
| F2 gate runs PR code | Base-owned tool and settings (see N2) |
| F3 declarations as evidence | Fresh JUnit/TRX results only; manual marker in the spec |
| F4 test markers not tied to tests | IDs in test names, proven by reports |
| F5 malformed markers | No markers |
| F6 silent loss of criteria | Removal requires `REMOVED`; native MODIFIED refuses dropped scenarios. Test |
| F7 whole-repo coverage blocks work | Only changed and test-named criteria are required. Test |
| F8 ceremony for every change | Code-only work: no artifacts |
| F9 no recovery after rebase | `rebase CHANGE` re-anchors or reopens. Tests |
| F10 no proposal PRs | Change-folder-only PRs pass. Test |
| F11 harness support | `.agents` skill + Claude Code copy + `AGENTS.md`/`CLAUDE.md`; live runs still pending |
| F12 duplicated instructions | One skill, short entry block |
| F13 second source of truth | No related map, no `context.json` |
| F14 unbounded output | Bounded lists; empty sections omitted |
| F15/F16 path and marker limits | No paths or markers |
| F17 updates | Manifest-based `update`, v0.3 migration. Test |
| F18 upstream stable IDs | Still tracked (OpenSpec #2167) |
| F19 readability | 6 small modules, strict TypeScript, fewer concepts |
| F20 expensive status | `status` reads native progress only |
| F21 archive name collision | `new` rejects IDs already archived |

## Still open

Live harness runs, token measurements and long-running parallel use are unmeasured. Assertion quality and behavior outside the specification are left to review.

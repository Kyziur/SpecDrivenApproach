# Architecture and decisions

## Principle: the business is the contract, code is replaceable

Agents make code cheap to rewrite. What must survive every rewrite is what the business requires and the proof that the product meets it. v0.4 therefore traces **requirement → acceptance criterion → executed test**, and nothing below that line.

| Layer | Owner | Durable? |
| --- | --- | --- |
| Business capabilities, rules, acceptance criteria | `openspec/specs` (OpenSpec) | Yes, changed only through reviewed changes |
| Proof that criteria hold | Acceptance tests named with AC IDs, results as JUnit/TRX | Yes, may not silently disappear |
| Implementation and architecture | Product code | No, free to change |

Earlier versions mapped requirements to source files (`sdd:implements` markers, path scopes, implementation ratchets). That blocked exactly the work agents are good at: a rewrite lost every marker. v0.4 removes it.

## Responsibilities

| Component | Responsibility |
| --- | --- |
| OpenSpec 2.3.0 (public CLI only) | Change artifacts, delta merge, archive, strict validation, task progress |
| `.sdd/requirements.ts` | Strict heading parser, IDs, `MANUAL` marker, normative comparison |
| `.sdd/evidence.ts` | Run the test command once, parse JUnit/TRX, one verdict per criterion |
| `.sdd/history.ts` | Retired IDs from archives and Git history, next free ID, rewritten-requirement conflicts |
| `.sdd/lifecycle.ts` | `check`, `finish`, `new`, `rebase`, `status`, `ci` |
| `.sdd/sdd.ts` | CLI, `find`, `show`, `validate` |

## Decisions

**Tests name criteria, reports prove them.** A criterion is *required* when the delivered change touches it, when a base or head test file names it, or when it passed on the base commit. Only a passing result in a fresh report proves it; a non-zero exit or a killed test command fails regardless of the reports. Criteria nobody tested are reported, not failed, so legacy products can adopt incrementally; `check --all` gives the strict view used for rewrites.

**IDs are written literally.** Protection against a silently dropped test is a plain text search of base and pull request. A criterion that passes only through a test whose name is built at runtime would escape it, so that is an error. An earlier version kept a per-commit ledger of passing criteria in the CI cache; the literal-ID rule gives the same protection without a cache, a second CI job or extra state.

**Tests of unchanged rules are protected.** Test blocks are read in the base version (from a line naming a criterion to the next line naming another one). If a block of a criterion whose rule did not change on the branch is edited or deleted, `check` and the PR summary list it; `frozen_acceptance: true` makes it fail. Added blocks and appended tests are never reported. Shared drivers and helpers outside the blocks are not tracked: they are code, kept small and reviewed.

**Examples from the specification.** A scenario may hold one Markdown table. The tool writes all tables to `.sdd/examples.json` before each test run, from the specs being checked (after the change for `check CHANGE`). Tests read rows as plain strings and convert them. Changes to an existing criterion’s example rows appear in review hints with sample old and new values. Reviewers can confirm that the tests consume those rows.

**Changed criterion, unchanged test: a hint.** When a delta changes a scenario's wording and no file naming it changed, the old test may still prove the old rule. `check` and the PR summary show this to the reviewer. It is not a gate: editing another test in the same file would pass it, and a correct change in a shared helper would be blocked.

**Manual verification belongs to the business text.** `- **MANUAL**: procedure` inside the scenario. It cannot be added by tooling metadata that bypasses spec review.

**Two workflows only.** Code-only work needs no artifacts at all; the business contract is protected by the acceptance tests. Business changes use native OpenSpec changes. The earlier `SDD-Skip` declaration, path classification and policy/product separation are gone: they were declarations an agent could make and a reviewer could not see.

**Normative comparison.** Living specs may change only by archiving a change; the CI replays base + archived change with native OpenSpec and compares requirements and scenarios. Purpose text and other prose may be edited directly, which removes the custom `x-sdd-purpose` extension.

**Proposals can be merged.** A pull request that only adds or edits a change folder is a proposal and passes after strict native validation. Several active changes may exist; `check CHANGE` and `finish CHANGE` name the one being delivered. One archived change per pull request keeps replay order unambiguous.

**Concurrent changes.** `new` records the base commit (`x-sdd-base`, a native metadata extension). Delivery requires a valid anchor that is an ancestor of the base. If a requirement the change rewrites was changed on the base branch since, `check`, `finish` and `ci` fail; `rebase CHANGE` lists those requirements (reopening an already archived change) but keeps the old anchor, so an interrupted session still sees the conflict. After merging them into the delta, `rebase CHANGE --resolved` re-anchors. Native OpenSpec additionally refuses a MODIFIED requirement that drops scenarios.

**Delivery checks the change as written.** `finish` and `ci` read native artifact status and task progress of the original change or archive before replaying it. Only `check CHANGE` on work in progress ticks tasks in a temporary copy, to give early feedback.

**One CI job, base-owned.** The job checks out the base branch's `.sdd` tool and settings next to the pull request and runs `ci`. It needs no write token, no `pull_request_target`, and runs tests once. A pull request can still edit workflow files, so protect `.github/workflows/` with CODEOWNERS or an organization ruleset; this is stated rather than hidden.

**Cost.** Native OpenSpec runs only where specs change: code-only pull requests parse specs in-process and run no OpenSpec commands. Parser/OpenSpec parity is checked for the capabilities a change touches. The test suite runs once per `check`, `finish` and `ci`.

## Limits

No tool here proves that assertions are adequate, that behavior outside the specification is unchanged, that a human performed a manual check, or how an agent behaves in a given harness. Lexical `find` can miss synonyms. Measure with the [evaluation protocol](evaluation.md) before claiming context or token savings.

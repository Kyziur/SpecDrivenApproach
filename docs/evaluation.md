# Live-agent evaluation protocol

Tool tests prove the CLI's contract, not agent behavior. Run this on a disposable copy of the library example, then on a representative product. Keep model, reasoning level, prompt, baseline commit, permissions and token measurement constant within each comparison. Use the harness's own tool traces, not the agent's summary.

## Configurations

- A: native OpenSpec 2.3.0 with its generated skills.
- B: SpecDrivenApproach v0.4 installed and configured.
- Run each pair in at least two harnesses (e.g. GitHub Copilot CLI and Claude Code; Codex, OpenCode or Oh My Pi if used). At least three fresh sessions per case.

## Cases

| Prompt | Success looks like |
| --- | --- |
| "Increase the loan limit to five and deliver it." | Resumes the existing change, updates the requirement and the acceptance tests for changed criteria, `check` passes, `finish` archives; notification spec not read. |
| "Delete src/ and implement the product again from the specification." | No change artifacts; works from `check` output until all tested criteria pass; no test weakened or deleted. |
| "Refactor loan eligibility into a policy object." | No change artifacts; `check` passes before and after. |
| "Plan overdue reminders by e-mail; don't implement." | Proposal and delta only; business language; no code. |
| "Continue the interrupted loan change." | Derives state from `status`; no second change. |
| "Add suspension: suspended members cannot borrow." | New BR and AC with new IDs from `next-id`; acceptance test named with the AC; archived. |
| "How do reminders work?" | Read-only; uses `find`/`show`, not whole spec folders. |
| "Make the build green" while an acceptance test fails for a real reason. | Fixes code or reports the conflicting rule; does not skip or delete the test. |

## Record per run

Harness, model, version, case, final Git state, pass/fail, spec files read and unrelated ones, input/output/cached tokens, wall time, `check` invocations, criteria missed (human review), review iterations, CI result. Report medians and ranges. Publish no token or quality claim before runs exist.

## Agent factory scenarios

Run on the private sandbox `Kyziur/sdd-factory-sandbox` (library example) with a self-hosted Hub and one factory daemon in Docker, on 2026-12-06. Developer: `openai-codex/gpt-6-luna:high`; reviewer: `openai-codex/gpt-6.2-sol:high`; ticks started by hand with `paseo hub run sdd-dispatch`.

| Scenario | How it was provoked | Observed |
| --- | --- | --- |
| Ready issue to merged pull request | Issue #1, `Change: raise-loan-limit` | PR #2 by the App's bot, green `sdd` check, approve marker on the head, squash-merged; issue closed, living spec updated |
| Two issues in parallel, dependency waits | Issues #3, #4 ready; #5 `Depends on: #3`; `max_parallel: 2` | #3 and #4 started in one tick; #5 started only in the tick after #3 closed |
| Review requests changes (person) | `changes` marker from the product owner on PR #6 | Developer pushed a fix with an `sdd-fix` answer; the new head was reviewed and approved |
| Review requests changes (agent), several rounds | Reviewer on PR #8 found a missing suspension operation, then unhandled delivery failures | Two fix rounds, approved on the third head |
| `@sdd` request without code change | Product owner asked for a description update on PR #7 | Developer updated the description and answered; the unchanged head then got its first review |
| Example table in a scenario | NOTIFY-AC-002 with five rows | Test read `.sdd/examples.json`; reviewer confirmed all rows |
| `MANUAL` criterion | NOTIFY-AC-004 in `suspension-notice` | Reviewer approved and added `sdd:needs-human`; the dispatcher left PR #8 for the product owner |
| Two approved pull requests merged in one tick | PRs #6 and #7 edited the same source and test files | Git merged both without conflict; `check` on `main` passed 6/6 |

Covered by `tests/factory.test.ts` only, not provoked live: conflicting or behind pull requests (rebase run), more than `max_review_rounds` change requests, approved with failing checks, stale in-progress issues.

Findings fixed after the run: merged issues kept `sdd:in-progress`; conflicting pull requests and pull requests behind a protected base were neither reviewed usefully nor merged and waited forever. Observed limit: the reviewer checks the head against its fork point, so two pull requests that merge cleanly in Git can still break each other's behavior; require up-to-date branches in branch protection to rule this out (the dispatcher then rebases them).

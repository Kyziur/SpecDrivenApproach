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

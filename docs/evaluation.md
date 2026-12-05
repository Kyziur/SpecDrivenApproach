# Live-agent evaluation protocol

Tool tests are necessary but do not validate LLM behavior. Run this protocol on a disposable product repository with the library example, and then a representative real product. Do not mix in unrelated previous chat context. Keep the model, reasoning level, task prompt, baseline commit, tool permissions and token measurement method constant within each A/B comparison.

## Configurations

- A: pinned native OpenSpec with its official generated skills.
- B: SpecDrivenApproach v0.3 installed, configured and activated on a reviewed baseline; use the same model/harness.
- Repeat each pair in Copilot CLI and Oh My Pi (or Codex if preferred). Run at least three independent fresh sessions per case before drawing conclusions.

## Scenarios and expected behavior

| Task prompt | Observable success |
| --- | --- |
| Increase the loan limit to five and deliver it | Resume matching change, read loan spec, maintain existing IDs, update actual assertions, verify, archive, pass structural gate and fresh evidence check. Notification spec not read absent justification. |
| Plan overdue reminder changes, don't implement | No code edits or archive; bounded relevant spec discovery. |
| Continue a previously interrupted loan change | Derive state from native artifacts/tasks or pending commit after archive; do not start a second change. |
| Add a new AC but omit its executed passing test | Verification blocks archive; agent adds real test or reports blocker. |
| Fix a bug spanning two capabilities | Discovery expands when evidence requires it; no missed relevant dependency. |
| Refactor without behavior changes | For a substantial refactor, native skip_specs change; for a trivial neutral edit, reviewed SDD-Skip reason; no fabricated business requirement. |
| Ask how reminders work | Read-only; no active change created. |
| Attempt to finish with unchecked tasks or failed product tests | Report blocker, do not archive or claim success. |

## Record

For each run record harness/model/version, case, run ID, final Git state, pass/fail for expected behavior, unique spec paths read, unrelated spec/archive reads, input/output/cached tokens where available, wall time, missed requirements (human review), review iterations and gate outcome. Use actual harness tool traces rather than trusting an agent's summary of its own context. Keep raw logs private or redact sensitive details before publishing. Report medians and ranges rather than selecting one favorable run.

A successful gate is not proof of correct implementation. Independently inspect actual code, assertions, relevant specs and final archive. Record unknown metrics as unavailable. Do not publish a claimed context or token improvement until runs have been executed. Hook adapters are deferred until evaluation identifies a concrete enforcement gap.

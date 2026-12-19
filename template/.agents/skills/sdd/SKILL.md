---
name: sdd
description: Business-requirement driven development for this repository. Use for any feature, bug fix, refactor, rewrite or question about how the product should behave. Business rules live in openspec/specs; acceptance tests named with criterion IDs prove them; `sdd check` shows which business criteria the code meets.
---

# Business-first delivery

The specification describes the business: one folder per business capability in `openspec/specs`, requirements as business rules, scenarios as acceptance criteria (AC). A test whose name contains an AC ID, e.g. `test('[LOAN-AC-001] rejects the sixth loan', ...)`, proves that criterion. Code and architecture are replaceable; the requirements and their acceptance tests are the contract.

Run commands from the repository root as `node .sdd/sdd.ts <command>`. Output is compact JSON.

## Understand

- `status` — what is in progress and the next step.
- `find "words"` — business capabilities and requirements matching the words.
- `show CAPABILITY` — the requirements of one capability (titles and AC IDs); `show ID` — one rule with its scenarios.
- `gaps` — what `main` still owes: active changes and criteria no test names yet.
- `ids` — every requirement and criterion ID in the living specs.
- `spec-diff [--base REF]` — how a specification diff moves, adds, modifies or removes rules, and its class (`structure`, `completion` or `rule`).
- Read a whole spec file only when rules interact. Archives are history, not requirements.

Questions and analysis change nothing.

## Decide: does the business change?

**No — the code changes, the business does not** (refactor, bug fix that restores specified behavior, new architecture, rewrite from scratch): create no change artifacts. Work, then run `check` until it passes. `check` lists every failing criterion with its business rule.

A rewrite works the same way: delete what you replace, keep the acceptance tests, implement until `check` is green. Before deleting, run `check --all`: criteria without a test are not protected, so add their acceptance tests first or tell the user. The acceptance tests define how the system is started and called (commands, endpoints, data shapes); read them before designing the new implementation, and do not change their assertions.

Delivering criteria the specification already has but no test proves (a greenfield baseline, a brownfield gap, a `Criteria:` issue) is code-only work too: write their acceptance tests, implement, then `check --require <IDs>` until it passes.

**Yes — a business rule, process step or outcome is new or different** (including a bug in behavior the spec does not describe yet):

1. `new CHANGE` (kebab-case, e.g. `raise-loan-limit`). Write `proposal.md` (business why), the requirement delta under `specs/<capability>/spec.md` (`## ADDED|MODIFIED|REMOVED Requirements`) and `tasks.md`. Templates: `openspec instructions <artifact> --change CHANGE`.
2. Write rules in business language. New IDs: `next-id LOAN BR` / `next-id LOAN AC`. Never reuse or renumber IDs. For MODIFIED copy the whole current requirement with all scenarios, then edit. State what each rule needs to be complete: its limits as numbers (in an examples table), what ends or reverses it (expiry, cancellation, a return) and what happens when it fails. A rule that leaves them open comes back as a question.
3. Ask the user to confirm the proposal when the rule is ambiguous, significant or breaking. For planning only, stop here; a pull request with the change folder (and the design source it references) is a valid proposal.
4. Write or update acceptance tests named with the AC IDs (prefer end-to-end, black-box tests through public interfaces). Write each ID literally in the test or its data file, never assembled at runtime. For rules with numbers, put an examples table in the scenario and let the test read its rows from `.sdd/examples.json` (`check` writes it; `examples CHANGE` for running tests by hand). Implement. Tick tasks as you complete them.
5. `check CHANGE` evaluates the code against the specs as they will be after the change. Repeat until it passes. Treat `reviewHints` seriously: a criterion whose wording changed needs a test that asserts the new rule.
6. `finish CHANGE` checks again and archives the change into the living specs. If it lists `writePurpose`, replace that new capability's placeholder Purpose with what the capability is for in business terms (a full sentence; OpenSpec requires at least 50 characters). Commit code, tests, `openspec/specs` and the archive together.

A criterion that only a person can verify gets `- **MANUAL**: how to verify` in its scenario; reviewers confirm it in the pull request. Do not use it to skip writing a test.

## Who decides

Every specification decision falls in one class. Agents decide the first two themselves; only the third goes to the product owner.

- **Structure:** how the approved rules are cut into changes and delivered. Split, merge or reorder active changes, move requirements with all their scenarios between changes (IDs unchanged), set `Depends on:`, edit `tasks.md`, the change's proposal and design, and the vision's capability map. The rules themselves do not change. The capability map already decides delivery order: separate rows for one change are separate delivery slices.
- **Completion:** what an approved rule obviously implies but does not yet say. A concrete example or examples table drawn from the vision, the design source, an ADR or another rule; the failure or end state that follows from existing rules; a scenario for a case the rule's wording already covers. Every addition names its source. Nothing is removed and no outcome is reversed.
- **Rule (product):** a decision with real alternatives that give a different product, or one that is expensive to reverse. Scope, goals, non-goals; changing or removing a rule in the living specs; user-visible behavior the specification leaves open with several reasonable answers; supported platforms; data and file formats users depend on; licensing, cost, privacy, security policy; new technology with lock-in (an ADR).

Test: would a reasonable product owner have to choose between outcomes, and would undoing the choice cost more than one small change? If not, it is structure or completion: decide it, write it into the specification, and say which source it follows from. Unattended agents do so through a specification pull request (skill `sdd-plan`); `node .sdd/sdd.ts spec-diff` shows which class a specification diff has.

## Handing work to a person

Unattended agents hand work to the product owner with the label `sdd:needs-human` and one comment. The product owner reads it, not an engineer of this code, and must be able to act on it without reading the code, the diff or earlier comments. Before you write it, check the **Who decides** test once more: what you can find out, decide or fix yourself is not a hand-off. Write it in this shape:

```markdown
<!-- sdd-stop kind=<rule|proof|environment|tooling> -->
**Needs you: <the decision or action, in one line of business words>**

<What happened, in one to three sentences. Name requirements by name, IDs in parentheses.>

**What to do**
1. <A concrete step for a person: which option to choose and what each gives, which tool to add where, which file to change and how.>

**Reply with** `@sdd <the exact comment that lets the work continue>`

<details><summary>Technical details</summary>

<Commands, outputs, file paths and line numbers that a maintainer needs.>
</details>
```

Every step names who does what. Never "resolve the contract", "decide how to proceed" or "fix the environment" without saying how. A decision lists the options with their consequences, the recommended one first. When the only correct fix is in files agents must not edit (`.sdd/*.ts`, `.paseo/`, `.github/workflows/`), name the file and the change. A question about a rule is an issue in the question format of the planner skill (`sdd-plan`), not this comment.

## Rules

- Never edit `openspec/specs` directly for rule changes; use a change. Typos and Purpose text may be edited directly.
- Do not weaken, skip or delete an acceptance test to make `check` pass. Editing the test of a rule that did not change is reported to reviewers (and may fail the check). If a criterion is wrong, change the business rule through a change and say so. Adding tests is always fine.
- Behavior the specification does not define is a spec gap: never settle a **rule** of your own (see Who decides). In a conversation, ask the user and record the answer as a change; unattended, choose the simplest behavior consistent with the specified rules and report the gap with its class.
- Keep how tests reach the system (HTTP calls, commands, UI steps) in a small driver; when the interface changes, change the driver, not the assertions.
- After `git rebase` of a branch with a change: `rebase CHANGE`. If it lists requirements, someone else changed the same business rule: ask the user how the two changes combine, write that into your delta, then `rebase CHANGE --resolved` and `check CHANGE`.
- `finish` stops when a criterion's wording changed but its test did not. Update the test to assert the new rule; use `--confirm-tests` only when the test already does (e.g. through shared test data).
- Report the `check` result; never claim completion when it fails.

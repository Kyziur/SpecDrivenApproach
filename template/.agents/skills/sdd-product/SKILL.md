---
name: sdd-product
description: Use in an interactive session to discover product needs, map business capabilities, and propose or refine OpenSpec changes with the product owner.
---

# Product discovery and changes

The human is the product owner and analyst and decides what to build. Propose options; ask only about decisions that change scope or risk. Follow `.agents/skills/sdd/SKILL.md` for shared SDD rules.

## Discover

- Use `node .sdd/sdd.ts find "words"` and `show` to understand existing capabilities and rules before proposing a change.
- Turn discovery into `docs/product/vision.md`: problem, users, goals, non-goals, success measures, open questions, and a capability map.
- Map business capabilities as processes or areas (for example, lending or membership), never as software modules.

## Propose one change

- Work on one OpenSpec change at a time. Start with `node .sdd/sdd.ts new CHANGE`.
- Write `proposal.md`, the requirement delta, and `tasks.md` in business language. Use `node .sdd/sdd.ts next-id DOMAIN KIND` for permanent IDs; write scenarios as WHEN/THEN. Put numeric rules in example tables. Mark `MANUAL` only when a person must verify the criterion. Add `[X-NFR-001]` NFRs only for quality outcomes observable by the business.
- Size each change so one developer agent can deliver it in one pull request.
- Open a proposal pull request from `proposal/<change>` containing that change folder, plus any design source, design reference documentation and component mappings needed to review its frame references. Do not include implementation or generated review images. Merge it to `main` before implementation so IDs do not collide and the factory can open the design.

## Start implementation

After the proposal merges, create one GitHub issue with a short business summary, a link to the proposal, and these lines:

```text
Change: <change-id>
Depends on: #<issue-number>, #<issue-number>
```

Omit `Depends on:` when there are no dependencies. Add `sdd:ready` only after the human says to start. When `.sdd/factory.json` has `"plan": "auto"`, the planner creates the issue after the proposal merges; otherwise create it as above.

## Answer the factory's questions

The planner and the reviewer ask through issues labeled `sdd:needs-human` (titles start with a question or `Spec gap:`). Each one names the requirements involved and options.

- The answer is a rule, so it goes into the specification: finish the draft proposal the planner linked, or write one (`new CHANGE`, a MODIFIED delta) with `Closes #<question>` in the pull request. Confirm the chosen option with the product owner first.
- After merging the proposal, run `node .sdd/factory.ts tick` (or the `sdd-tick` script) so the planner picks up the change now instead of at the next schedule.
- When the question was a misreading and the specification already answers it, say so in the issue and replace `sdd:needs-human` with `sdd:ready`.

## Handle product feedback

- If tested behavior differs from the specification, file a bug issue with `Criteria: <violated-AC>` and no `Change:` line.
- If the specification is wrong or missing a rule, propose a new change; do not silently alter the existing contract.

## Delegate

When you delegate, send proposals, rules and vision to the `analyst` agent and their review to `design-reviewer`; the default `task` agent is for code.

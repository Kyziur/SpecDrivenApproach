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
- Size each change so one developer agent can deliver it in one pull request: at most `max_slice_criteria` criteria (`.sdd/factory.json`, default 10; `node .sdd/sdd.ts validate` warns above it) and one risk area (UI, device behavior, a platform, an external service).
- A change may only need what the capability map puts before it. When a requirement needs a later capability (album filters need the album tree), put it in its own change and its own map row.
- A criterion only hardware, a native display or another platform can prove gets a headless scenario plus a `MANUAL` qualification, so the factory can deliver the rest.
- Open a proposal pull request from `proposal/<change>` containing that change folder, plus any design source, design reference documentation and component mappings needed to review its frame references. Do not include implementation or generated review images. Merge it to `main` before implementation so IDs do not collide and the factory can open the design.

## Start implementation

After the proposal merges, create one GitHub issue with a short business summary, a link to the proposal, and these lines:

```text
Change: <change-id>
Depends on: #<issue-number>, #<issue-number>
```

Omit `Depends on:` when there are no dependencies. Add `sdd:ready` only after the human says to start. When `.sdd/factory.json` has `"plan": "auto"`, the planner creates the issue after the proposal merges; otherwise create it as above.

## Answer the factory's questions

The factory decides structure and completion itself (**Who decides** in the sdd skill) and asks only about rules, through issues labeled `sdd:needs-human` with a `Blocks:` line, options, and a draft specification pull request of the recommended option.

- Answer with one comment on the question or its pull request: `@sdd accept` merges the draft, `@sdd option 2` has the planner rewrite it to that option, `@sdd <instructions>` describes your own answer. Confirm the chosen option with the product owner before writing it.
- To answer in a session instead, edit the draft pull request and merge it, then run `node .sdd/factory.ts tick` (or the `sdd-tick` script).
- Never add `sdd:ready` to a question (the dispatcher refuses questions as work items) or factory labels to a proposal pull request you wrote; to hand your proposal to the factory, comment `@sdd` on a question that it answers.
- `node .sdd/factory.ts decisions` lists the specification changes the factory merged on its own. To reverse one, open an issue labeled `sdd:spec-gap` describing the correction, or write a change.

## Handle product feedback

- If tested behavior differs from the specification, file a bug issue with `Criteria: <violated-AC>` and no `Change:` line.
- If the specification is wrong or missing a rule, propose a new change; do not silently alter the existing contract.

## Delegate

When you delegate, send proposals, rules and vision to the `analyst` agent and their review to `design-reviewer`; the default `task` agent is for code.

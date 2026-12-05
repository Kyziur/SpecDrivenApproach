# SpecDrivenApproach — business-first SDD v0.4

Let coding agents rebuild and evolve a product while the business stays under control.

- **The specification is the business.** `openspec/specs` holds one folder per business capability (a process or area such as lending or membership). Requirements are business rules; scenarios are acceptance criteria (AC) with permanent IDs.
- **Acceptance tests are the proof.** A test whose name contains an AC ID, e.g. `test('[LOAN-AC-001] rejects the sixth loan', ...)`, proves that criterion. Prefer end-to-end, black-box tests.
- **Code is replaceable.** Refactor, re-architect or delete the implementation and rewrite it: as long as the acceptance tests pass, the business is intact. No code annotations, no implementation mapping.

OpenSpec (pinned 2.3.0) owns living specs, change deltas and archives. A small TypeScript CLI adds stable IDs, business-level checks and one pull-request check. Node.js 22.20+ and Git are the only requirements; the product can use any stack.

## Install

```console
node bin/sdd.mjs init /path/to/product      # from a checkout of this repository
cd /path/to/product && npm ci --prefix .sdd
```

Then set `test_command` in `.sdd/settings.json` so that it writes JUnit or TRX reports to `.sdd/results/`, run `node .sdd/sdd.ts validate`, and see [adoption](docs/adoption.md) for CI and existing products.

## Work with an agent

Ask in plain language. The installed skill (`.agents/skills/sdd/SKILL.md`, copied for Claude Code) tells the agent which path to take:

| Situation | What happens |
| --- | --- |
| Question, analysis | `find` / `show`; nothing changes |
| Code changes, business does not (refactor, fix, rewrite from scratch) | No artifacts. Change code, run `check` until every tested criterion passes |
| Business rule or process changes | `new CHANGE` → proposal, requirement delta, tasks → acceptance tests → `check CHANGE` → `finish CHANGE` |
| Planning only | A pull request containing just the change folder is a reviewable proposal |

Rewrite example: delete `src/`, keep the acceptance tests, ask the agent to implement the product from the specification. `check` lists every failing criterion with its business rule; the agent works until it is green.

## Commands

Run as `node .sdd/sdd.ts <command>` from the product root. Output is compact JSON.

| Command | Purpose |
| --- | --- |
| `status` | Changes in progress, last check, next step |
| `find "words"` | Capabilities and requirements matching words (metadata only) |
| `show ID` / `show CAPABILITY` / `show CHANGE` | One rule with scenarios, a capability outline, or a change |
| `check [--all]` | Run acceptance tests; report criteria that fail, are missing or untested |
| `new CHANGE` | Start an OpenSpec change anchored to the base branch |
| `check CHANGE` | Check code against the specs as they will be after the change |
| `finish CHANGE` | Check, then archive the change into the living specs |
| `rebase CHANGE` | After `git rebase`: re-anchor (or reopen) a change, list requirements changed meanwhile |
| `next-id DOMAIN KIND` | Next unused ID, e.g. `next-id LOAN AC` |
| `validate` | Validate all living specs |
| `ci --base SHA` | The pull-request check (see below) |
| `openspec ...` | The pinned OpenSpec CLI, e.g. `openspec instructions proposal --change X` |

## What is enforced

`check`, `finish` and `ci` fail when:

- a required acceptance criterion does not pass. Required = criteria changed by the delivered change, plus every criterion any test names in the base branch or in the pull request. Deleting or skipping a test therefore fails; criteria nobody has tested yet are listed as `untested`, not failed (`check --all` requires every criterion);
- any test fails, or a test names an unknown or retired criterion;
- a criterion's wording changed but no test naming it changed (the old test proves the old rule);
- living requirements changed without an archived OpenSpec change, or differ from base + archived change;
- an ID was removed without `REMOVED`, reused after retirement, or a requirement the change rewrites was changed on the base branch meanwhile.

Scenarios that only a person can verify carry `- **MANUAL**: procedure`; they are not test-required and are listed in the pull-request summary for reviewers. Because the marker lives in the specification, adding it is itself a reviewed business change.

The `ci` command runs in one `pull_request` job using the SDD tool and settings from the **base** branch, so a pull request cannot weaken its own check. It runs the acceptance tests once and writes a summary (changed business rules, failing criteria, manual checks) to the job summary. Workflow files must be protected by CODEOWNERS.

Not proven by any tool: that a test's assertions really express its criterion, that unspecified behavior did not change, or how agents behave. Review and the [evaluation protocol](docs/evaluation.md) cover those.

## More

- [Adoption, CI and migration from v0.3](docs/adoption.md)
- [Architecture and decisions](docs/architecture.md)
- [Library example](examples/library/README.md)
- [Review findings and how v0.4 resolves them](docs/review-resolution.md)
- [Live-agent evaluation protocol](docs/evaluation.md)

Development: `npm ci`, `npm run typecheck`, `npm test`, `npm run test:package`.

# SpecDrivenApproach — business-first SDD v0.7.1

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

`init` adds role skills for agent harnesses, factory files and documentation templates. User-owned factory and documentation files are created only when missing and are never overwritten; `.sdd/settings.json` retains its existing v3 migration. Then set `test_command` in `.sdd/settings.json` so that it writes JUnit or TRX reports to `.sdd/results/`, run `node .sdd/sdd.ts validate`, and see [adoption](docs/adoption.md) for CI and existing products.

## Work with an agent

Ask in plain language. The installed skill (`.agents/skills/sdd/SKILL.md`, copied for Claude Code) tells the agent which path to take:

| Situation | What happens |
| --- | --- |
| Question, analysis | `find` / `show`; nothing changes |
| Code changes, business does not (refactor, fix, rewrite from scratch) | No artifacts. Change code, run `check` until every tested criterion passes |
| Business rule or process changes | `new CHANGE` → proposal, requirement delta, tasks → acceptance tests → `check CHANGE` → `finish CHANGE` |
| Planning only | A proposal pull request contains the change folder and any design source and references needed for review |
| Deliver or prove specified criteria | An issue with `Criteria: ID[, ID…]` (bug, or a slice of a baseline spec): tests for those criteria, then code; `check --require ID…` until green. With `plan: "auto"` the factory's planner creates these issues |

Rewrite example: delete `src/`, keep the acceptance tests, ask the agent to implement the product from the specification. `check` lists every failing criterion with its business rule; the agent works until it is green.

## Agent factory

The factory delivers OpenSpec changes and untested living-spec criteria as pull requests, with a different agent reviewing each change and a deterministic dispatcher managing GitHub state. The planner turns unplanned work into ready issues. [The agent factory guide](docs/factory.md) explains roles, work state and limits; setting it up has a part [once per computer](docs/factory-setup-computer.md) (Hub, GitHub App) and a part [per product](docs/factory-setup-product.md) (daemon in Docker, triggers, first run).

## Commands

Run as `node .sdd/sdd.ts <command>` from the product root. Output is compact JSON.

| Command | Purpose |
| --- | --- |
| `status` | Changes in progress, last check, next step |
| `find "words"` | Capabilities and requirements matching words (metadata only) |
| `show ID` / `show CAPABILITY` / `show CHANGE` | One rule with scenarios, a capability outline, or a change |
| `check [--all]` | Run acceptance tests; report criteria that fail, are missing or untested |
| `gaps` | List active changes, living requirements with automated criteria not named by tests, and untested count; does not run tests |
| `check [CHANGE] --require ID[,ID…]` | Require the listed criteria; missing or failing tests fail the check |
| `new CHANGE` | Start an OpenSpec change anchored to the base branch |
| `check CHANGE` | Check code against the specs as they will be after the change |
| `finish CHANGE` | Check, then archive the change into the living specs |
| `rebase CHANGE [--resolved]` | After `git rebase`: reopen an archived change, list requirements changed meanwhile; re-anchor once merged |
| `next-id DOMAIN KIND` | Next unused ID, e.g. `next-id LOAN AC` |
| `validate` | Validate all living specs; warn about active changes with more criteria than one work item should deliver |
| `ids` | Every requirement and criterion ID in the living specs |
| `spec-diff [--base REF]` | Requirements and scenarios moved, added, modified or removed against the base, and the decision class: `structure`, `completion` or `rule` |
| `examples [CHANGE]` | Write scenario example tables to `.sdd/examples.json` for tests (`check` does this too) |
| `ci --base SHA` | The pull-request check (see below) |
| `openspec ...` | The pinned OpenSpec CLI, e.g. `openspec instructions proposal --change X` |

## What is enforced

`check`, `finish` and `ci` fail when:

- a required acceptance criterion does not pass. Required = criteria changed on the branch, plus every criterion any test names in the base branch or in the pull request. Deleting or skipping such a test therefore fails; criteria nobody has tested yet are listed as `untested`, not failed (`check --all` or `require_all_criteria` requires every criterion);
- a criterion is proven only by a test whose name is built at runtime: write the ID literally in the test or its data file, so that dropping the test is visible;
- any test fails, the test command exits non-zero or is killed, or a test names an unknown or retired criterion;
- living requirements changed without an archived OpenSpec change, or differ from base + archived change; the archived change's artifacts or tasks are incomplete;
- an ID was removed without `REMOVED` or reused after retirement; the change has no valid base anchor, or a requirement it rewrites was changed on the base branch since.

**Tests of unchanged rules are protected.** When a test block of a criterion whose rule did not change is edited or removed (from the line naming the criterion to the next criterion), `check` and the PR summary show it; with `frozen_acceptance: true` it fails. New tests are always welcome. This stops a green result bought by loosening assertions during refactors and rewrites.

**Expected values can come from the specification.** A scenario may contain one Markdown examples table; `check` writes all tables to `.sdd/examples.json` (for a change: as they will be after it), and a test in any language reads the rows instead of repeating the numbers. When the business changes a value in the table, the test expects the new value immediately, and no test edit is needed.

When a criterion's wording changed but no test block naming it changed (from the line naming the criterion to the next criterion), the old test may still prove the old rule. `finish` stops until the test is updated or the agent confirms with `--confirm-tests`; CI shows it to the reviewer as a hint, because shared helpers or data files can legitimately carry the change.

Scenarios that only a person can verify carry `- **MANUAL**: procedure`; they are not test-required and are listed in the pull-request summary for reviewers. Because the marker lives in the specification, adding it is itself a reviewed business change.

The `ci` command runs in one `pull_request` job using the SDD tool and settings from the **base** branch, so a pull request cannot weaken its own check. It runs the acceptance tests once and writes a summary (changed business rules, failing criteria, manual checks, review hints) to the job summary. Workflow files must be protected by CODEOWNERS.

Not proven by any tool: that a test's assertions really express its criterion, that unspecified behavior did not change, or how agents behave. Review and the [evaluation protocol](docs/evaluation.md) cover those.

## More

- [Adoption, CI and migration from v0.3](docs/adoption.md)
- [Architecture and decisions](docs/architecture.md)
- [Library example](examples/library/README.md)
- [Review findings and how v0.4 resolves them](docs/review-resolution.md)
- [Live-agent evaluation protocol](docs/evaluation.md)

Development: `npm ci`, `npm run typecheck`, `npm test`, `npm run test:package`.

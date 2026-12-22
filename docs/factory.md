# Agent factory

Agents deliver a product the way a development team does: a developer takes a ready work item, implements it with acceptance tests, opens a pull request, and another agent reviews it before it reaches the main branch. You act as product owner, analyst, architect and final tester: you decide what is built, the factory builds it, and you look at the result when you choose to.

The factory adds no new source of truth. Everything on `main` is the source: living requirements in `openspec/specs`, active changes, and acceptance tests proving them. GitHub issues, pull requests and labels hold the work state, so every agent is stateless and every step is visible on GitHub. The planner finds unplanned work from the specs and tests and turns it into ready issues; developers implement only work whose specification is already on `main`.

## Roles

| Role | Who | Skill | Output |
| --- | --- | --- | --- |
| Product owner, analyst | You with an interactive agent | `sdd-product` | Vision, capabilities, OpenSpec change proposals merged to `main`, one ready issue per change |
| Architect | You with an interactive agent | `sdd-architecture` | `docs/architecture`, ADRs, acceptance-test driver and `test_command` (walking skeleton) |
| Designer | You with an interactive agent (any design tool) | `sdd-design` | Frames named with AC IDs, referenced by source and frame in `design.md` |
| Developer | Factory agent (`sdd-deliver` trigger) | `sdd-deliver` | Pull request: code, acceptance tests, archived change, green `check` |
| Reviewer | Factory agent (`sdd-review` trigger), a different model | `sdd-review` | Review comment with a verdict on the exact head commit (and the decision class of a specification pull request); `Spec gap:` issues |
| Planner | Factory agent (`sdd-<product>-plan` trigger) | `sdd-plan` | Ready issues, specification pull requests (slicing and completion), questions about product rules, and the specification answers to them |
| Dispatcher | `node .sdd/factory.ts dispatch` on a schedule | — | Labels, runs, merges; deterministic, no model decisions |

Requirements are written one change at a time on `main` (proposal pull requests), so requirement IDs never collide. The planner uses `main` as its source: active changes are work, as are living automated acceptance criteria not yet named by a test. Developers only implement changes that are already on `main`.

## Who decides

Every specification decision has a class (skill `sdd`, **Who decides**):

| Class | Examples | Decided by |
| --- | --- | --- |
| `structure` | Split a change too large for one pull request, move requirements with their scenarios (IDs unchanged) into a change that can wait for its prerequisite, reorder delivery along the capability map | The factory: planner writes, reviewer checks, dispatcher merges |
| `completion` | An examples table drawn from the vision and design frames, the failure state an existing rule implies, a `MANUAL` qualification for hardware-only proof; each addition names its source | The factory, like structure |
| `rule` | Scope, a changed or removed rule, user-visible behavior with several reasonable answers, platforms, formats, licensing, cost, privacy, new technology | You |

The factory writes its decisions as **specification pull requests** (`sdd:factory` + `sdd:spec`, branch `spec/<slug>`): they change only active changes in `openspec/changes` and the vision's capability map. `node .sdd/sdd.ts spec-diff --base origin/main` reports what moved, was added, modified or removed, and the lowest class the diff can have: moving requirements unchanged is `structure`; new criteria and edits that only add lines to a criterion (an example row) are `completion`; a new or changed requirement statement, a changed or removed line of a criterion, a removal, or anything outside active changes and the capability map is `rule`; the reviewer may raise it and records it in its marker. `autonomy` in `.sdd/factory.json` says which classes merge without you. Merged specification pull requests are the decision log: `node .sdd/factory.ts decisions [--since 7d]` lists them with their class, and the questions and specification pull requests waiting for you.

Only rules reach you, as a **question**: an issue with `sdd:needs-human`, a `Blocks:` line, options with the recommended one first, and a specification pull request drafting that option. Answer with one comment on the question or the pull request:

| Comment | Effect |
| --- | --- |
| `@sdd accept` | The draft merges once the reviewer approved it |
| `@sdd option 2` | The planner rewrites the draft to that option; it merges after review |
| `@sdd <instructions>` | The planner rewrites the draft; it waits for your `@sdd accept` or merge |

Merging the pull request yourself works too.

Every other stop hands you work the same way: `sdd:needs-human` and one comment starting with `<!-- sdd-stop kind=… -->` and **Needs you:** — what is needed in one line, what happened, numbered steps, and the exact reply that continues the work (usually `@sdd continue` or `@sdd <instructions>`). Technical evidence for a maintainer sits in a collapsed **Technical details** block. Kinds: `rule`, `proof`, `environment` and `tooling` from the developer, `manual` and `environment`/`tooling` from the reviewer, and `rounds`, `progress`, `checks`, `runs`, `spec` and `question` from the dispatcher. Your `@sdd` comment on the pull request, or on the issue when the work has no pull request yet, resumes it and removes the label; it also gives the item a fresh budget of review rounds, retries and continuations.

## Work state on GitHub

A **work item** is an issue. Its body names the change it delivers, criteria it delivers or proves, and what it waits for:

```markdown
Change: raise-loan-limit
Criteria: LOAN-AC-001, LOAN-AC-002
Depends on: #12, #14
```

`Change:` delivers an OpenSpec change. `Criteria:` delivers or proves criteria already in living specs: greenfield baseline criteria, brownfield untested criteria, or a bug fix that violates them. An issue with neither line is still a bug fix restoring specified behavior. `Depends on:` is optional.

Questions and spec gaps are not work items. Instead of `Change:` or `Criteria:` they carry `Blocks: <change-id or AC IDs>`: the work held back until they are answered, so the planner neither plans it nor asks twice. A specification pull request's body starts with `Spec change: structure|completion|rule` and `Closes #N` when it answers an issue.

| Label | Set by | Meaning |
| --- | --- | --- |
| `sdd:ready` | You, planner | Start this issue when its dependencies are closed and a slot is free |
| `sdd:in-progress` | Dispatcher | A developer run was started for the issue |
| `sdd:factory` | Developer, planner | Pull request made by the factory; a draft while its developer run is still working |
| `sdd:spec` | Planner | Specification pull request (with `sdd:factory`): fixed and continued by the planner, merged within `autonomy` |
| `sdd:spec-gap` | Reviewer, you | A gap the planner resolves itself with a specification pull request; also how you ask the factory to correct a decision |
| `sdd:approved` | Reviewer | The reviewer approved the current head commit |
| `sdd:changes-requested` | Reviewer | The reviewer asked for changes on the current head commit |
| `sdd:needs-human` | Any | The factory stopped or asks you: read the newest **Needs you** comment and reply as it says. An `@sdd` comment from you continues the work and removes the label |
| `sdd:env` | Developer | With `sdd:needs-human`: the developer stopped because the factory image or access lacks something named in its comment. Removed with `sdd:needs-human` once the image is rebuilt |

The reviewer starts its comment with a marker for the commit it reviewed; a developer who answers a review without new commits (for example, to dispute a finding) starts its reply with a marker too:

```markdown
<!-- sdd-review sha=<full head sha> verdict=approve|changes -->
<!-- sdd-review sha=<full head sha> verdict=approve class=structure|completion|rule -->
<!-- sdd-fix for=<sha the review was about> -->
<!-- sdd-progress sha=<full head sha> -->
<!-- sdd-retry -->
```

The `class` appears on specification pull requests; a missing class counts as `rule`. A pull request needs a review whenever its head commit has no marker, so new commits always get a new review and labels cannot go stale unnoticed. Only markers written by the pull request's author (the App's bot, `<slug>[bot]`, a login no person can register) or by a person listed in `humans` count. A developer that runs out of time writes `sdd-progress` for the head it pushed, with what is done and what is left; the next run continues from it. The dispatcher writes `sdd-retry` when it starts a run again; it counts the attempts.

If the change contains `MANUAL` criteria, the reviewer adds `sdd:needs-human` with its approval: you perform the checks and merge.

## Dispatcher

`node .sdd/factory.ts dispatch` reads issues and factory pull requests with `gh`, decides, and acts. `--dry-run` prints the plan only. Each tick, in this order:

1. **Request.** A comment from a person in `humans` containing `@sdd` that the factory has not answered yet starts a developer run on that pull request (also with `sdd:approved`, and with `sdd:needs-human`, which it removes). `@sdd accept` alone is not a request.
   **Continue.** An `sdd-progress` comment for the head commit, with no review of that commit yet, starts the next developer run on that pull request, draft or not. After more than `max_continuations` of them since your last `@sdd` comment, the pull request gets `sdd:needs-human` instead.
2. **Conflict.** A factory pull request that conflicts with `main`, or is behind it while branch protection requires up-to-date branches, gets a developer run to rebase it, before any review or merge; the rebased head then gets a new review.
3. **Review.** A factory pull request that is not a draft and has no marker for its head commit gets a review run. A developer fixing review findings turns the pull request into a draft while it pushes step by step and marks it ready when it is done, so the reviewer sees only finished rounds.
4. **Merge.** An `approve` marker on the head commit, all checks passed, no conflict and `merge: "auto"`: squash-merge and delete the branch. With `merge: "human"` it waits for you. Approved with failed checks: `sdd:needs-human`. A specification pull request also merges when no check ran on it at all (CI filtered by path), and only when its class is `structure` or `completion` and `autonomy` allows that class, or when you accepted it (`@sdd accept` or `@sdd option N` on it or on the issue it closes); otherwise it gets `sdd:needs-human` with what you decide.
5. **Fix.** A `changes` marker on the head commit starts a developer run on the same pull request; an `sdd-fix` answer newer than the marker sends the same commit back to the reviewer. After more than `max_review_rounds` change requests since your last `@sdd` comment on it, the pull request gets `sdd:needs-human` instead.
   On a specification pull request every developer-role run of steps 1, 2, 5 and 6 starts the planner (`issue`, `pr`) instead of the developer.
6. **Retry.** The developer opens a draft pull request as soon as it starts. An `sdd:in-progress` issue with no factory pull request after `start_minutes` (Hub failed the run, or it died before opening the draft), or a draft that has not changed for `stale_hours` (its run died mid-way), gets the developer started again with an `sdd-retry` comment. After `max_retries` retries since the issue was last started (or since you last removed `sdd:needs-human` from the draft, or commented `@sdd` on it), it gets `sdd:needs-human` instead (an issue also loses `sdd:in-progress` and frees its slot): read the comment, fix the cause, then reply `@sdd continue`.
   The same holds for every run of steps 1, 3, 5 and 8 that **ended without effect**: Hub answers a repeated delivery key with the state of the run it already started, so when that run has ended and the state still asks for it (it crashed, hit `max_runtime`, or outlived its GitHub token), the dispatcher starts it again under a new key with an `sdd-retry` comment, and after `max_retries` such runs in a row hands the pull request or issue to you. Any other comment of the factory in between (a review, an answer, a progress note) restarts the count.
7. **Start.** Open `sdd:ready` issues whose dependencies are closed start in issue order while fewer than `max_parallel` issues are in progress. The dispatcher starts a developer run and swaps `sdd:ready` for `sdd:in-progress`. A ready issue with a `Blocks:` line, or with `Criteria:` IDs that are not in the living specs, is a question, not work: it gets `sdd:needs-human` and a comment on how to answer it instead.
8. **Answer.** An unanswered `@sdd` comment from a person on a question or spec-gap issue starts the planner for that issue (`issue`); it writes the answer into the question's specification pull request. On a work item the factory stopped before it had a pull request (`sdd:needs-human` with `sdd:in-progress`, or an `sdd-stop` comment), it removes `sdd:needs-human` and starts the developer again.
9. **Plan.** When `plan: "auto"` and `test_command` is configured, count open issues labeled `sdd:ready` or `sdd:in-progress` (excluding `sdd:needs-human`). If the count is below `2 × max_parallel` and `node .sdd/factory.ts unplanned` reports work, start the planner with `slots` equal to `2 × max_parallel − queued`. Open `sdd:spec-gap` issues without a pull request start it too, whatever the queue. Work named by any open issue's `Change:`, `Criteria:` or `Blocks:` is already planned, regardless of labels.
10. **Environment.** When the rebuild notice closes because the image is fresh again, items labeled `sdd:env` lose it and `sdd:needs-human`, and continue.

Other drafts and pull requests with `sdd:needs-human` are skipped. Runs are started with `paseo hub run <trigger> -i issue=N -i pr=M --delivery-key <key>`; Hub starts one run per key. Keys are derived from the issue, pull request, commit or comment and the retry number, so repeated ticks never start the same work twice; the planner's keys also carry a `stale_hours` time window, so a planner that ended without result starts again in the next window.

Hub lends each run the GitHub App's token for 60 minutes; it cannot be renewed, so a run that works longer cannot push or comment any more. The deliver, review and plan triggers therefore end runs after one hour (`max_runtime: 1h`). The developer pushes after every commit that passes its checks and, when the hour runs short, hands the rest to the next run with `sdd-progress`.

Every run finishes with a structured output that Hub checks against the trigger's `output.schema` (the developer's ready pull request or the comment that stops it, the reviewer's verdict comment, the planner's issues). Hub ends a run and revokes its GitHub token as soon as the agent calls `finish_execution`, so a call without that output is refused instead of ending the run early.

`node .sdd/factory.ts unplanned` prints the planner's JSON work list. It reports active changes (flagged `oversized` above `max_slice_criteria` criteria) and living requirements with automated criteria not named by tests; requirements modified or removed by an active change are left to that change. MANUAL-only requirements are not included. It also lists open spec gaps without a pull request and open questions.

Runs start a dispatcher tick when they end, so the flow need not wait for the two-hour schedule. The developer, reviewer and planner use `node .sdd/factory.ts tick --here` from inside the factory container, and a tick that merged a pull request starts the next tick itself, so dependent issues and new work on `main` start at once. The schedule remains a safety net: if a run cannot start the tick, the schedule catches up.

When a slice is not ready (a change too large or needing a later capability, a missing example, no `MANUAL` line for hardware-only proof), the planner fixes the specification with a specification pull request and plans the slice after it merges. Only a missing **rule** becomes a question for you (see [Who decides](#who-decides)).

The reviewer blocks a pull request only for a violated specified rule (by ID), a regression, a security, data-loss or crash defect, or broken proof and scope rules, and reports every blocking finding in its first review. What the environment cannot run (another platform, physical devices) is listed under Not checked or MANUAL checks, never a finding. Behavior the specification does not define never blocks: the reviewer opens one `Spec gap:` issue with `Blocks:`, labeled `sdd:spec-gap` when the answer follows from the vision, design or another rule (the planner resolves it) or `sdd:needs-human` when it is a rule (a question for you).

The developer stops only for a rule decision, a proof that would need a weaker test, or the environment (with `sdd:env`, naming the missing tool). Unfinished work is not a stop: it continues in the next run, and `max_review_rounds` and `max_continuations` bound it.

`node .sdd/factory.ts status` prints the work items and the plan without acting; `node .sdd/factory.ts labels` creates the labels.

Settings live in `.sdd/factory.json`:

```json
{
  "version": 1,
  "max_parallel": 2,
  "max_review_rounds": 3,
  "stale_hours": 2,
  "start_minutes": 30,
  "max_retries": 2,
  "max_continuations": 4,
  "merge": "auto",
  "plan": "off",
  "autonomy": { "structure": "auto", "completion": "auto" },
  "max_slice_criteria": 10,
  "humans": ["your-github-login"]
}
```

The dispatcher starts the triggers named in `.paseo/triggers/sdd-deliver.yml`, `sdd-review.yml` and, with `plan: "auto"`, `sdd-plan.yml`; factory runs start `sdd-dispatch.yml` when they end.

### Factory settings

| Key | Default | Meaning |
| --- | --- | --- |
| `version` | `1` | Format of the file. Leave it. |
| `max_parallel` | `2` | Most issues of this product in progress (`sdd:in-progress`) at once. Further `sdd:ready` issues wait for a free slot. Reviews and fixes of open pull requests do not count. |
| `max_review_rounds` | `3` | Change requests a pull request may receive since your last `@sdd` comment on it. One more (the fourth by default) stops it with `sdd:needs-human` instead of another fix run. |
| `stale_hours` | `2` | Hours a draft factory pull request may go unchanged before its developer is started again (see `max_retries`). Runs last at most an hour, so two hours without a change means its run is gone. It is also the time window of the planner's delivery keys. |
| `start_minutes` | `30` | Minutes an `sdd:in-progress` issue may go without a factory pull request (the developer's draft) before its developer run is started again. |
| `max_retries` | `2` | Runs started again for one work item whose run ended without effect (no draft, a stalled draft, no marker, no answer) before it gets `sdd:needs-human`. `0` hands it to you at once. |
| `max_continuations` | `4` | Runs a developer that ran out of time may hand its work on to (`sdd-progress`) before the pull request gets `sdd:needs-human`. One work item gets at most `max_continuations + 1` hours of developer runs between your `@sdd` comments. |
| `merge` | `"auto"` | `"auto"`: the dispatcher squash-merges a pull request whose head commit is approved, whose checks passed and which does not conflict. `"human"`: approved pull requests wait for you to merge. |
| `humans` | `[]` | GitHub logins of the people who steer the factory: only their `@sdd` comments start a developer run, and only their review markers count besides the factory's own. Put at least your login here. |
| `autonomy` | `{"structure": "human", "completion": "human"}` when missing; new products get `"auto"` for both | Which classes of specification pull requests the dispatcher merges after the reviewer's approval without you. `"human"`: such a pull request waits for your `@sdd accept` or merge. Rules always wait for you. |
| `max_slice_criteria` | `10` | Most acceptance criteria one work item should deliver. The planner splits larger changes first (`unplanned` flags them `oversized`) and `sdd validate` warns about them. |
| `plan` | `"off"` | `"auto"` enables planning on each tick when `test_command` is configured, the ready/in-progress queue is below `2 × max_parallel`, and unplanned work exists. Missing means `"off"`. One planner starts per `main` head commit and `stale_hours` window; a failed planner can retry in the next window. |

Changes take effect at the next tick, once they are on `main`.

## Several products

One Hub and one GitHub App serve every product on the machine; each product brings its own factory daemon:

| Shared | Per product |
| --- | --- |
| Hub, its database and dashboard (`factory/hub`) | Daemon container from `.paseo/factory` with its own image (the product's toolchain), volumes, `COMPOSE_PROJECT_NAME`, `FACTORY_PORT` and daemon slug |
| GitHub App installation: add each repository to it | Clone in its container, model login (`/login` once per container), `omp-settings.json` |
| | Triggers named `sdd-<product>-deliver`, `-review`, `-plan`, `-dispatch`: Hub keeps one trigger per name in an organization, so equal names would overwrite each other's triggers on deploy |
| | Labels, `factory.json` limits, dispatcher schedule |

`max_parallel` applies per product; agents of all products run on the same computer at the same time.

## Greenfield and brownfield

Both use `main` as the source of work. For a greenfield product, merge one baseline PR with living specs, architecture and design before enabling the `sdd.yml` workflow. Build a walking skeleton interactively, set `test_command`, then set `plan: "auto"`; the planner and developers deliver the remaining criteria. Later business changes go through proposal PRs and bugs use `Criteria:` issues. For a brownfield product, migrate the baseline, enable CI, then let the planner find untested criteria and active changes. Once every criterion is tested, recommend `require_all_criteria` and `frozen_acceptance`.

## Runtime

```text
GitHub ◄── gh (GitHub App token per run) ──┐
   ▲                                        │
   │ polling (schedule.tick)                │
Paseo Hub (self-hosted, Docker) ──► factory daemon (Docker: Paseo + OMP + product toolchain)
   ▲                                        └─ worktree per run from /workspace/<repository>
   └── you: dashboard, labels, reviews, tests of the result
```

- **Hub** runs once per machine: `factory/hub/compose.yml` in this repository (PostgreSQL, dashboard on `http://localhost:3000`).
- **Factory daemon** runs once per product: `.paseo/factory/` in the product (Dockerfile with the product toolchain, compose file, `.env`). It joins the `sdd-factory` network and reaches Hub at `http://localhost:3000` through a local forward, because Paseo accepts plain HTTP only for a loopback Hub.
- **Agents** run as the GitHub App bot with a short-lived token per run. The App needs contents, issues and pull requests (read and write) plus checks and commit statuses (read), and no workflow access, so agents cannot change CI.
- **Polling** needs no public address. The dispatcher also runs every two hours (`rule` in `.paseo/triggers/sdd-dispatch.yml`) as a safety net. Runs start a tick when they end via `tick --here`; you can also run `node .sdd/factory.ts tick` (or the `sdd-tick` script in Paseo) from the host. GitHub webhooks need a public HTTPS Hub origin; with them, event triggers can replace the schedule.

## Agent settings

The factory's agents are OMP sessions started by the daemon. Their behavior comes from three places, all in the product repository:

| What | Where | Applies to |
| --- | --- | --- |
| Model and thinking level of each role's main agent | `run.agent` in `.paseo/triggers/sdd-deliver.yml`, `sdd-review.yml`, `sdd-plan.yml`, `sdd-dispatch.yml` | One run of that trigger |
| OMP settings: models of subagents and helpers, memory, retries, LSP | SDD's defaults in `.paseo/factory/configure-daemon.mjs` (managed, updated by `sdd update`), overridden by the product's `.paseo/factory/omp-settings.json`; applied with `omp config set` at every daemon start | Every agent in this product's container only |
| Instructions and helper agents | `AGENTS.md`, `.agents/skills/`, `.omp/agents/` (see [helper agents](#helper-agents)) | Every agent in the repository, also your interactive sessions |

OMP settings live in the container on purpose, not in a project `.omp/config.yml`: that file would also change your own OMP sessions in the repository (and receive their `/model` changes when `modelRoleStorage` is `project`).

Defaults and why (override any of them in `omp-settings.json`):

| Setting | Default | Reason |
| --- | --- | --- |
| `modelRoles` | `default`, `task`: GPT-6 Luna high; `smol`: Luna medium; `tiny`, `commit`: Luna low; `slow`, `design`, `analysis`, `review`: GPT-6.2 Sol high; `vision`: GPT-6.1 Terra medium | OMP's built-in subagents resolve through roles: `scout` uses `smol`, `task` uses `task`, `reviewer` uses `slow`; the [helper agents](#helper-agents) use `design`, `analysis` and `review`; `vision` describes images such as design screenshots for text-only models. Without roles every subagent inherits its parent's model. |
| `task.agentModelOverrides` | `security-reviewer`: GPT-6.2 Sol high; `sonic`: Luna low | `security-reviewer` has no role; `sonic` does strictly mechanical work, so its default level is the lowest. |
| `task.maxRecursionDepth` | `1` | Subagents cannot start their own subagents; bounds cost. |
| `task.enableEffort` | `true` | The delegating agent may give each subagent `lo`, `med` or `hi` effort. The hint wins over the level in the role or override, which is only the default when no hint is given; `task.maxEffort` caps the hint. A subagent never thinks harder than its parent (`task.capEffortAtParent`, OMP's default): subagents of the dispatcher, which runs at `low`, stay at `low`. |
| `task.maxRuntimeMs` | `1800000` | A hung subagent is stopped after 30 minutes instead of holding the run until Hub's `max_runtime`. |
| `gc.stale` | `true` | Prunes old sessions in the container (OMP keeps the newest 20 and the last 30 days); every run leaves one. |
| `task.isolation.enabled` | `false` | The run already has its own worktree. |
| `memory.backend`, `memories.enabled`, `autolearn.enabled` | off | What the factory learns belongs in the repository's skills and ADRs, reviewed like code, not in memory hidden in a container. |
| `checkpoint.enabled` | `false` | Nobody rewinds an unattended run. |
| `bash.gitGuard` | `false` | The guard protects a main checkout shared by concurrent agents; it would refuse the dispatcher's `git checkout main && git pull` in the container's clone, and every developer run has its own worktree anyway. |
| `lsp.diagnosticsOnEdit` | `true` | Type errors right after each edit, once the product's language servers are in the Dockerfile. |
| `mcp.namespaceThreshold` | `0` | MCP tools stay separate tools, as the agents' instructions name them (FigCraft: `screenshot`, `inspect_document`, …). By default OMP turns a server with more than 12 tools into one `mcp-<server>` shell command. |
| `retry.waitForUsageReset` | `false` | A run that hits a usage limit fails; the dispatcher retries after `stale_hours` instead of a run blocking until Hub's `max_runtime`. |
| `codexResets.autoRedeem5h`, `autoRedeemWeekly` | `no` | An unattended run never spends your banked usage resets. |
| `update.auto`, `startup.checkUpdate` | `false` | OMP is pinned in the image (`OMP_VERSION`); upgrade by rebuilding. |

Keys are OMP setting names (`omp config list` in the container shows all of them with types and defaults). Records such as `modelRoles` merge with the defaults key by key, so `{"modelRoles": {"review": "…"}}` changes one role; any other value replaces the default. Removing a key from the file brings back SDD's default at the next start; a key SDD has no default for keeps its last value in the container. A wrong key or value stops the container with `omp-settings.json: cannot set …` in its log. Model selectors must be available to the account you signed in with (`paseo provider models omp`).

## Helper agents

Main agents delegate work to subagents. OMP's built-in ones cover code: `task` implements, `scout` explores, `sonic` makes mechanical edits, `reviewer` reviews diffs. Design and specification work would otherwise also land on `task` and its implementation model. SDD installs three agents for it in `.omp/agents/` (user-owned, edit freely), and the instruction block in `AGENTS.md` and the skills `sdd-design`, `sdd-product` and `sdd-architecture` tell the delegating agent which one to pick:

| Agent | Model role | Use |
| --- | --- | --- |
| `designer` | `design` | Screens, mockups and components in the design tool; frame references and shipped assets |
| `analyst` | `analysis` | OpenSpec proposals, business rules, vision, architecture, ADRs |
| `design-reviewer` | `review` | Review of designs and specifications against acceptance criteria, UX and accessibility; read-only built-in tools, MCP tools limited by its instructions only (OMP cannot remove them per agent) |

The agents name a role, not a model, so each OMP installation chooses the model: the factory through SDD's defaults (or `omp-settings.json`), your computer in `~/.omp/agent/config.yml` under `modelRoles` (`design`, `analysis`, `review`). Define these roles on your computer too; the setup guide for the computer lists them. Keep `review` on a different model than `design` when your accounts allow it.

## MCP servers

MCP servers are configured per OMP installation, so the container and your computer each have their own:

| Server | Your sessions (Windows) | Factory agents (container) |
| --- | --- | --- |
| Design tool (FigCraft) | `.omp/mcp.json` in the product, installed by SDD, starts `figcraft-cli mcp` confined to the repository. It takes precedence over a same-named server in your user `mcp.json`. Needs the FigCraft folder on `PATH` ([setup](factory-setup-computer.md#1-install-the-prerequisites)). | The same entry: the image ships the Linux FigCraft CLI (`FIGCRAFT_VERSION` in the Dockerfile, checksum-verified), headless and confined to the run's worktree. Developers read exact layout, colors and text from the design source, export assets, and compare the built UI with a frame; reviewers check against the same source. |
| Your own servers (e.g. Grafana) | User `~/.omp/agent/mcp.json`, unchanged. | Not available. The container has no Docker and none of your tokens, on purpose. If a product's agents need one, run it as a separate container on the `sdd-factory` network with an HTTP transport and add it with a `url` to the product's `.omp/mcp.json`; give it a token scoped to that product only. |

The UI to implement lives in the repository, reviewed with the specification: the editable source (for example `docs/design/<product>.figcraft`), its path and frame references in `design.md`, shipped assets in the product's asset folder, and `figcraft.connect.json` at the root for FigCraft. Reviewers render frames on demand. Pull requests contain text findings, not screenshots, captures or visual diffs. See the skill `sdd-design`.

## Set up

Two guides, step by step with a success signal for each step:

1. [Once per computer](factory-setup-computer.md): prerequisites, the Hub, the GitHub App, optional role profiles.
2. [Per product](factory-setup-product.md): App access, the product's daemon, logins, clone, configuration, triggers, a first run, day-to-day operation and troubleshooting.

## Limits

- Agents run with full access inside the container. The container, its volumes and the App's repository list are the boundary; keep host secrets out of them.
- The reviewer is a model too. Acceptance tests are the only mechanical proof; criteria marked `MANUAL` always wait for you.
- Hub runs only while the machine is on. Moving the factory to a server changes nothing but the Hub origin.

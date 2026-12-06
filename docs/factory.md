# Agent factory

Agents deliver a product the way a development team does: a developer takes a ready work item, implements it with acceptance tests, opens a pull request, and another agent reviews it before it reaches the main branch. You act as product owner, analyst, architect and final tester: you decide what is built, the factory builds it, and you look at the result when you choose to.

The factory adds no new source of truth. Requirements stay in `openspec/specs`, acceptance tests prove them, and `sdd check` / `sdd ci` remain the gate. GitHub issues, pull requests and labels hold the work state, so every agent is stateless and every step is visible on GitHub.

## Roles

| Role | Who | Skill | Output |
| --- | --- | --- | --- |
| Product owner, analyst | You with an interactive agent | `sdd-product` | Vision, capabilities, OpenSpec change proposals merged to `main`, one ready issue per change |
| Architect | You with an interactive agent | `sdd-architecture` | `docs/architecture`, ADRs, acceptance-test driver and `test_command` (walking skeleton) |
| Designer | You with an interactive agent (any design tool) | `sdd-design` | Screens named with AC IDs, snapshots in `docs/design` |
| Developer | Factory agent (`sdd-deliver` trigger) | `sdd-deliver` | Pull request: code, acceptance tests, archived change, green `check` |
| Reviewer | Factory agent (`sdd-review` trigger), a different model | `sdd-review` | Review comment with a verdict on the exact head commit |
| Dispatcher | `node .sdd/factory.ts dispatch` on a schedule | — | Labels, runs, merges; deterministic, no model decisions |

Requirements are written one change at a time on `main` (proposal pull requests), so requirement IDs never collide. Developers only implement changes that are already on `main`.

## Work state on GitHub

A **work item** is an issue. Its body names the change it delivers and what it waits for:

```markdown
Change: raise-loan-limit
Depends on: #12, #14
```

A bug fix that restores specified behavior has no `Change:` line.

| Label | Set by | Meaning |
| --- | --- | --- |
| `sdd:ready` | You | Start this issue when its dependencies are closed and a slot is free |
| `sdd:in-progress` | Dispatcher | A developer run was started for the issue |
| `sdd:factory` | Developer | Pull request made by the factory |
| `sdd:approved` | Reviewer | The reviewer approved the current head commit |
| `sdd:changes-requested` | Reviewer | The reviewer asked for changes on the current head commit |
| `sdd:needs-human` | Any | The factory stopped; read the last comment. Remove the label to let it continue |

The reviewer starts its comment with a marker for the commit it reviewed; a developer who answers a review without new commits (for example, to dispute a finding) starts its reply with a marker too:

```markdown
<!-- sdd-review sha=<full head sha> verdict=approve|changes -->
<!-- sdd-fix for=<sha the review was about> -->
```

A pull request needs a review whenever its head commit has no marker, so new commits always get a new review and labels cannot go stale unnoticed. Only markers written by the pull request's author (the App's bot, `<slug>[bot]`, a login no person can register) or by a person listed in `humans` count.

If the change contains `MANUAL` criteria, the reviewer adds `sdd:needs-human` with its approval: you perform the checks and merge.

## Dispatcher

`node .sdd/factory.ts dispatch` reads issues and factory pull requests with `gh`, decides, and acts. `--dry-run` prints the plan only. Each tick, in this order:

1. **Request.** A comment from a person in `humans` containing `@sdd` that the factory has not answered yet starts a developer run on that pull request (also with `sdd:approved`).
2. **Review.** A factory pull request that is not a draft and has no marker for its head commit gets a review run.
3. **Merge.** An `approve` marker on the head commit, all checks passed and `merge: "auto"`: squash-merge and delete the branch. With `merge: "human"` it waits for you. Approved with failed checks: `sdd:needs-human`.
4. **Fix.** A `changes` marker on the head commit starts a developer run on the same pull request; an `sdd-fix` answer newer than the marker sends the same commit back to the reviewer. After more than `max_review_rounds` change requests the pull request gets `sdd:needs-human` instead.
5. **Stale.** An `sdd:in-progress` issue without an open factory pull request for `stale_hours` gets `sdd:needs-human`.
6. **Start.** Open `sdd:ready` issues whose dependencies are closed start in issue order while fewer than `max_parallel` issues are in progress. The dispatcher starts a developer run and swaps `sdd:ready` for `sdd:in-progress`.

Pull requests with `sdd:needs-human` or in draft are skipped. Runs are started with `paseo hub run <trigger> -i issue=N -i pr=M --delivery-key <key>`; Hub starts one run per key. Keys are derived from the issue, pull request, commit and a `stale_hours` time window, so repeated ticks never start the same work twice, and a run that died without leaving its marker is retried in the next window.

`node .sdd/factory.ts status` prints the work items and the plan without acting; `node .sdd/factory.ts labels` creates the labels.

Settings live in `.sdd/factory.json`:

```json
{
  "version": 1,
  "max_parallel": 2,
  "max_review_rounds": 3,
  "stale_hours": 6,
  "merge": "auto",
  "humans": ["your-github-login"],
  "triggers": { "deliver": "sdd-deliver", "review": "sdd-review" }
}
```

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
- **Polling** needs no public address. The dispatcher runs every two hours (`rule` in `.paseo/triggers/sdd-dispatch.yml`), so each step of a work item (start, review, merge) waits up to that long; `paseo hub run sdd-dispatch` runs a tick at once. GitHub webhooks need a public HTTPS Hub origin; with them, event triggers can replace the schedule.

## Set up

Commands marked *container* run as `docker exec --user paseo -w /workspace/<repository> <container> …`.

1. **Hub.** In `factory/hub` of this repository: copy `.env.example` to `.env`, set the bootstrap owner, `docker compose up -d`, sign in at `http://localhost:3000` and change the password.
2. **GitHub App.** Hub → **Apps → GitHub**: create the App. In its GitHub settings add the repository permissions **Checks** and **Commit statuses** (read-only); without them the dispatcher cannot see CI results and never merges. Then **Connect GitHub** in Hub and install the App on the product repository only. The connection slug (for example `<account>-github`) is listed under **Integrations**; it is not the App's name.
3. **Factory daemon.** In the product's `.paseo/factory`: copy `.env.example` to `.env`, set `COMPOSE_PROJECT_NAME` (also the daemon's hostname, from which Hub derives its slug), `PASEO_PASSWORD` and `FACTORY_PORT`; add the product toolchain to the Dockerfile; `docker compose up -d --build`.
4. **Logins.** `docker exec -it --user paseo <container> omp`, then `/login` for the model providers. *Container:* `paseo hub login http://localhost:3000` and approve the printed link within ten minutes, then `paseo hub connect` and `paseo hub permissions grant hub.execute`.
5. **Product clone.** The daemon has no GitHub credentials of its own; Hub lends the App's token to each run. Clone once with yours, which is not stored: `docker exec --user paseo -e GH_TOKEN="$(gh auth token)" <container> gh repo clone <owner>/<repository> /workspace/<repository> -- -c core.autocrlf=false`, then *container:* `npm ci --prefix .sdd`. The dispatcher fast-forwards this clone on every tick.
6. **Settings.** Put your GitHub login into `humans` in `.sdd/factory.json`; replace the `REPLACE_*` values in `.paseo/triggers/*.yml` (daemon slug, connection slug, repository); commit and push to `main`.
7. **GitHub.** `node .sdd/factory.ts labels`; copy `.sdd/ci/github-sdd.yml` to `.github/workflows/sdd.yml`; protect `main` (required `sdd` check, up-to-date branches, CODEOWNERS for `.github/`, `.sdd/`, `.paseo/`).
8. **Triggers.** *Container*, again with `-e GH_TOKEN="$(gh auth token)"`: `git -c credential.helper='!gh auth git-credential' pull`, then without it `paseo hub deploy --dry-run` and `paseo hub deploy`. Hub validates the agent settings against the daemon, but the GitHub connection only when a run starts. `paseo hub run sdd-dispatch` runs a tick now.

Work then flows by itself: label an issue `sdd:ready` and watch Hub → **Activity**, the pull requests, and the `sdd:needs-human` label.

## Limits

- Agents run with full access inside the container. The container, its volumes and the App's repository list are the boundary; keep host secrets out of them.
- The reviewer is a model too. Acceptance tests are the only mechanical proof; criteria marked `MANUAL` always wait for you.
- Hub runs only while the machine is on. Moving the factory to a server changes nothing but the Hub origin.

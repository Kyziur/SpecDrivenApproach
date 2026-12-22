# Set up the factory for a product

Do this for every product (repository) the factory should deliver, after [setting up the computer](factory-setup-computer.md) once. It takes the product from a GitHub repository to `sdd:ready` issues delivered as reviewed, merged pull requests. What the factory does and why is explained in [the factory guide](factory.md).

Plan about half an hour. Commands run in a terminal on your computer unless marked *container*. Replace values in angle brackets; `<sda>` is your SpecDrivenApproach checkout. To generate a random secret:

```console
node -e "console.log(require('crypto').randomBytes(18).toString('base64url'))"
```

## 1. Prepare the repository

The product needs a **GitHub repository** (private repositories work). Skip what it already has.

```console
cd <product>
node <sda>/bin/sdd.mjs init .        # or `update .` for an existing SDD installation
npm ci --prefix .sdd
```

`init` adds SDD, the role skills and the factory files (`.sdd/factory.*`, `.paseo/`, `paseo.json`, `.omp/mcp.json`); files you own are never overwritten later. Then:

1. Set `test_command` in `.sdd/settings.json` so the acceptance tests write JUnit or TRX reports to `.sdd/results/` ([adoption guide](adoption.md#2-tell-sdd-how-to-run-the-acceptance-tests)). A new product gets this from its walking skeleton (skill `sdd-architecture`).
2. Copy `.sdd/ci/github-sdd.yml` to `.github/workflows/sdd.yml` and add what the acceptance tests need at its marked step.
3. Commit and push to `main`.

**Success:** `node .sdd/sdd.ts check` prints `"result":"pass"`.

## 2. Give the GitHub App access

GitHub → **Settings → Applications → Installed GitHub Apps** → your factory App → **Configure** → **Repository access**: add the repository. (The first product was selected when the App was installed.)

**Success:** the repository is listed there. The connection slug in Hub → **Integrations** stays the same for every product.

## 3. Start the factory daemon

```console
cd <product>/.paseo/factory
cp .env.example .env
```

In `.env`:

| Value | Meaning |
| --- | --- |
| `COMPOSE_PROJECT_NAME` | Unique on this computer, e.g. `sdd-<product>`. Also the container hostname, from which Hub derives the daemon slug. |
| `PASEO_PASSWORD` | A generated secret; protects the daemon API. |
| `FACTORY_PORT` | Host port of this daemon, unique on this computer (default `6768`). |

Add the tools the product's build and acceptance tests need to the marked section of `Dockerfile` (SDKs, browsers, services, system libraries, and the language servers OMP uses for diagnostics after edits). The workflow `.github/workflows/sdd-factory-image.yml`, which `init` and `update` install, builds this image on pull requests that change it, the toolchain manifests or tests, and runs `npm ci --prefix .sdd` and `node .sdd/sdd.ts check` in it as the agents' `paseo` user, so a missing tool fails the pull request instead of a factory run (it needs a `test_command` in `.sdd/settings.json`). The factory's agents get SDD's OMP defaults ([agent settings](factory.md#agent-settings)); put only your own choices into `omp-settings.json`. Every model in the defaults and your file must exist for the provider you sign in with in step 4. Then:

```console
docker compose up -d --build
```

The container is named `<COMPOSE_PROJECT_NAME>-daemon-1`. Set it and the repository name once in the terminal you use for the next steps; the commands below refer to them as `$C` and `$R`:

```console
# PowerShell
$C = "<COMPOSE_PROJECT_NAME>-daemon-1"; $R = "<repository>"
# bash
C="<COMPOSE_PROJECT_NAME>-daemon-1"; R="<repository>"
```

A new terminal needs them again.

**Success:** `docker compose ps` shows the daemon `healthy`, and `docker exec --user paseo $C paseo provider ls` shows `omp` as `Enabled` (other providers are disabled on purpose).

## 4. Sign in inside the container

**Model provider.** Open OMP in the container and sign in:

```console
docker exec -it --user paseo $C omp
```

Type `/login`, choose the provider (e.g. OpenAI Codex) and complete the sign-in in your browser. If the browser cannot return to `localhost` after the sign-in, copy the full address from its address bar and paste it into OMP. Leave with `/exit`. The login is stored in the container's `home` volume and survives restarts and rebuilds.

**Success:** `docker exec --user paseo $C paseo provider models omp` lists models.

**Hub.** Enroll the daemon:

```console
docker exec --user paseo $C paseo hub login http://localhost:3000
```

Open the printed link while signed in to the Hub and approve within ten minutes (the command waits). Then:

```console
docker exec --user paseo $C paseo hub connect
docker exec --user paseo $C paseo hub permissions grant hub.execute
```

**Success:** `docker exec --user paseo $C paseo hub status` shows `connected` with `hub.execute`. Hub → **Daemons** lists the daemon with its **slug**: normally your `COMPOSE_PROJECT_NAME`, but Hub adds a suffix when that slug is already taken (for example by an earlier registration of the same product). Use the slug shown there.

## 5. Clone the product into the container

The daemon has no GitHub credentials of its own; Hub lends the App's token to each run. Clone once with your token, which is passed to this one command and not stored:

```console
docker exec --user paseo -e GH_TOKEN="$(gh auth token)" $C gh repo clone "<owner>/$R" "/workspace/$R" -- -c core.autocrlf=false
docker exec --user paseo -w "/workspace/$R" $C npm ci --prefix .sdd
```

**Success:** `docker exec --user paseo -w "/workspace/$R" $C node .sdd/sdd.ts check` passes as in step 1.

## 6. Configure the factory in the repository

On your computer, in the product:

1. `.sdd/factory.json`: put your GitHub login into `humans`; check the other values. Each one is explained in [factory settings](factory.md#factory-settings).
2. `.paseo/triggers/*.yml`: replace every `REPLACE_*` value:

   | Placeholder | Value |
   | --- | --- |
   | `REPLACE_PRODUCT` | Short lowercase product name, unique on this Hub, e.g. `imager`: triggers become `sdd-imager-deliver`, `sdd-imager-review`, `sdd-imager-plan`, `sdd-imager-dispatch` |
   | `REPLACE_DAEMON` | Daemon slug as shown in Hub → **Daemons** (step 4) |
   | `REPLACE_REPOSITORY_NAME` | Repository name, e.g. `my-product` (the clone is `/workspace/<name>`) |
   | `REPLACE_REPOSITORY` | `<owner>/<repository>` |
   | `REPLACE_GITHUB_CONNECTION` | Connection slug from Hub → **Integrations** |

   Models and thinking levels are set under `agent:` in `sdd-deliver.yml` (developer), `sdd-review.yml` (reviewer), and `sdd-plan.yml` (planner); keep the reviewer on a different model. The dispatcher cadence is `rule:` in `sdd-dispatch.yml` (default every two hours).
3. Create the labels: `node .sdd/factory.ts labels`.
4. Commit and push to `main`.
5. Recommended: protect `main` (**Settings → Branches** or **Rules**): require the `sdd` check and up-to-date branches; add CODEOWNERS for `.github/`, `.sdd/` and `.paseo/`. On a private repository of a free personal account GitHub may not offer branch protection; the factory then still merges only approved pull requests with passing checks, but people with push access are not restricted.
6. If the repository uses Dependabot for npm, keep `.sdd` out of it: `sdd update` owns `.sdd/package.json` and its lockfile, and an update fails with `Existing file differs` once Dependabot changed them. List only the product's own manifest directories in `directory` / `directories` of `.github/dependabot.yml`; when they use a glob that matches `.sdd`, add `exclude-paths: [".sdd/**"]` to that update entry.

## 7. Deploy the triggers

Open a shell in the container with your token for the pull only:

```console
docker exec -it --user paseo -e GH_TOKEN="$(gh auth token)" -w "/workspace/$R" $C bash
```

*Container:*

```console
git -c credential.helper='!gh auth git-credential' pull --ff-only
unset GH_TOKEN
paseo hub deploy --dry-run
paseo hub deploy
exit
```

`--dry-run` validates every trigger against the daemon (provider, model, mode). The GitHub connection slug is checked only when a run starts.

**Success:** `deploy` lists the product's four triggers (`sdd-<product>-deliver`, `-review`, `-plan`, `-dispatch`); Hub → **Triggers** shows them next to other products' triggers.

## 8. First run

1. Either create an issue for a change already on `main` (a merged proposal) with `Change: <change-id>`, or a bug with `Criteria: <violated-AC>` (or neither line for a bug restoring specified behavior); add `sdd:ready`. Or set `"plan": "auto"` in `.sdd/factory.json` and start a tick to let the planner create issues.
2. Start a dispatcher tick instead of waiting for the schedule, on your computer in the product:

   ```console
   node .sdd/factory.ts tick
   ```

3. Expected sequence (each step after the next tick, or after another `tick`):
   - the issue gets `sdd:in-progress`; a developer run appears in Hub → **Activity**;
   - a pull request by `<app>[bot]` with label `sdd:factory`, `Closes #<issue>`, and a green `sdd` check;
   - a review comment starting with `<!-- sdd-review sha=… verdict=… -->` and label `sdd:approved` or `sdd:changes-requested`;
   - with `merge: "auto"`: the pull request is squash-merged and the issue closes.

`node .sdd/factory.ts status` (on your computer, in the product) shows the work items and what the next tick will do, without acting.

## Optional

- **Run ticks from the Paseo app:** add the checkout you configured above (the one with `.paseo/factory/.env`) as a project in Paseo and use its **project directory** workspace; it lists the `sdd-tick` script from `paseo.json`. A new worktree workspace also lists the script, but it fails there: `.env` is not in Git, and `tick` reads the container name from it.
- **See the factory's agents in the Paseo app:** add a host `localhost:<FACTORY_PORT>` with `PASEO_PASSWORD`.

## Operate

| Task | How |
| --- | --- |
| Run a tick now | Paseo app → the product's project directory workspace → **Scripts** → `sdd-tick`, or `node .sdd/factory.ts tick` in the product. Both start the product's dispatch trigger in its container; Hub's dashboard has no run button for manual triggers. |
| Pause the factory | Set `enabled: false` in `.paseo/triggers/sdd-dispatch.yml`, push, deploy as in step 7. Or stop the daemon: `docker compose stop` in `.paseo/factory`. |
| Change the cadence | Edit `rule:` in `sdd-dispatch.yml` (RFC 5545, e.g. `FREQ=HOURLY;INTERVAL=2`), push, deploy. |
| Update SDD (and OpenSpec) | Pull or check out a newer release in `<sda>`, then in the product `node <sda>/bin/sdd.mjs update .`, `npm ci --prefix .sdd`, `node .sdd/sdd.ts validate` and `check`, and merge it as a pull request. Factory worktrees install the new version by themselves; then `docker compose up -d --build` in `.paseo/factory` so the daemon gets the new OMP defaults. `update` keeps your `.paseo/triggers/`: compare them with the template's and carry over what changed (from 0.6.2: the `output:` blocks and the `finish_execution` lines of the prompts), then `paseo hub deploy`. `update` also keeps a `.paseo/factory/Dockerfile` with your toolchain: carry over the template's `ARG … _VERSION` lines (from 0.7.4: OMP 19.8.9, Paseo 0.22.3, FigCraft 0.21.0), then `node .sdd/factory.ts upgrade`. In `<sda>/factory/hub`, `docker compose up -d` starts services the Hub gained (from 0.6.2: `clock`) and moves Hub to the version SDD pins (from 0.7.4: 0.12.0). |
| Adopt factory autonomy (0.7) in an existing product | After `update`: `node .sdd/factory.ts labels` (creates `sdd:spec`, `sdd:spec-gap`, `sdd:env`), add `"autonomy": {"structure": "auto", "completion": "auto"}` and `"max_slice_criteria": 10` to `.sdd/factory.json` (missing means `"human"`), carry over the `issue` and `pr` inputs and prompt lines of the template's `sdd-plan.yml`, `paseo hub deploy`. Open questions with a `Criteria:` line still hold their work back; answer them with `@sdd accept` or `@sdd option N`. |
| Give the developers a tool (encoder, cross-compiler, fixture generator) | Add it to `.paseo/factory/Dockerfile` and merge. The dispatcher opens the rebuild notice; `node .sdd/factory.ts upgrade` rebuilds the image, and work stopped with `sdd:env` continues by itself. |
| Upgrade OMP, Paseo or FigCraft in the container | Change `OMP_VERSION` / `PASEO_VERSION` / `FIGCRAFT_VERSION` in `Dockerfile`, `docker compose up -d --build`. Logins and clones live in volumes and stay. |
| Change OMP settings of the agents | Edit `.paseo/factory/omp-settings.json` (only what differs from SDD's defaults), then `docker compose restart` in `.paseo/factory`. The log shows `omp-settings: applied N settings (M from omp-settings.json)`. |
| Remove the product's factory | Set `enabled: false` in all four triggers and deploy, then `docker compose down` in `.paseo/factory` (`-v` also deletes the agent login and the clone), and remove the repository from the App installation. |

When upgrading a product that used FigCraft snapshots, update its `docs/design/README.md` and any generated `.omp/agents/designer.md` and `.omp/agents/design-reviewer.md` instructions to match the new templates while keeping local customizations. `update` does not overwrite these user-owned files. Replace snapshot links in active proposals with source and frame references; remove obsolete review PNGs only if no remaining documents refer to them. Keep shipped assets.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `Hub URL must be an HTTPS origin … HTTP is allowed only for localhost` | Use `http://localhost:3000` inside the container, not `http://hub:3000`; the daemon forwards it to the Hub. |
| `Hub CLI login expired` | The approval link is valid for ten minutes. Run `paseo hub login` again and approve at once. |
| Run fails with `github connection is unavailable: <slug>` | The trigger names the App, not the connection. Use the slug from Hub → **Integrations**. |
| `could not read Username for 'https://github.com'` in the container | Expected outside Hub runs: use your token as in steps 5 and 7. |
| `ERR_MODULE_NOT_FOUND` for `yaml` in a run | `.sdd/node_modules` is missing in the worktree; keep `npm ci --prefix .sdd` in `worktree.setup` of `paseo.json`. |
| `MCP server "figcraft" failed to connect` in a factory run | Rebuild the image (`docker compose up -d --build`). |
| Image build fails with `omp <version> has no valid release signature … refusing to install it` | The OMP installer accepts only signed releases, 19.4.11 and later. Set `ARG OMP_VERSION` in `.paseo/factory/Dockerfile` to the template's value (at least `19.4.11`), then rebuild. |
| `still has REPLACE_* placeholders` from `factory.ts` | Step 6 was skipped for a trigger file. |
| Daemon restarts, log shows `omp-settings: cannot set <key>` | Unknown key or invalid value in `omp-settings.json`. List valid keys with their types: `docker run --rm --entrypoint omp <COMPOSE_PROJECT_NAME>-daemon config list`. Fix the file, then `docker compose restart`. |
| An issue got `sdd:needs-human` without a pull request | The developer opened no draft pull request, also after `max_retries` retries (each one an `sdd-retry` comment). Read the runs in Hub → **Activity**, fix the cause, then add `sdd:ready`. An issue stopped by SDD 0.5.0 also kept `sdd:in-progress`: remove that label too. |
| A run shows **Succeeded** but left no pull request, comment or pushed branch; the agent's log shows `401 Bad credentials` | The agent called `finish_execution` before its last GitHub write: Hub ends the run and revokes its GitHub token at once. Triggers from SDD 0.6.2 declare an `output.schema`, so Hub refuses such a call; older product triggers do not, and `update` does not overwrite them. Copy the `output:` blocks and the `finish_execution` lines of the prompts from the template's `.paseo/triggers/`, then `paseo hub deploy`. The dispatcher retries the issue. |
| A run worked for over an hour, then its log shows `401 Bad credentials` on `git push` or `gh` | Hub's GitHub token for a run lasts 60 minutes and cannot be renewed. Triggers from SDD 0.7.2 end runs after one hour (`max_runtime: 1h`) and the developer pushes as it goes and hands the rest on with `sdd-progress`. `update` brings these lines into triggers you did not edit beyond the setup values and lists the others to merge by hand; then `paseo hub deploy`. A commit the run made but could not push is still in the daemon's clone (`git -C /workspace/<repo> branch --contains <sha>` in the container); push it with your token. |
| A run shows **Failed** after 0 s; the Hub log shows `daemon.dispatch failed` with a `RequestError` | Hub could not create the run's GitHub token, so no agent started; the dispatcher retries the issue after `start_minutes`. Repeated failures usually mean the Docker clock is ahead of GitHub's (see [computer setup](factory-setup-computer.md#troubleshooting)). |
| A specification pull request waits with `sdd:needs-human` after approval | Its class is `rule`, or `autonomy` is `"human"` for its class. Comment `@sdd accept` on it (or on the question it closes) or merge it. |
| A question was labeled `sdd:ready` and got `sdd:needs-human` back | Questions are not work items. Comment `@sdd accept`, `@sdd option N` or instructions on it. |
| Planner does not start | Check that `plan` is `"auto"`, `test_command` is configured, the `sdd:ready` / `sdd:in-progress` queue is below `2 × max_parallel`, and there is unplanned work: `node .sdd/factory.ts unplanned`. |

## Not verified

- Several products on one Hub at the same time; tested with one.

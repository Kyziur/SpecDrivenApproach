# Set up the agent factory

This guide takes one product from a plain GitHub repository to a running factory on your own computer: a self-hosted Paseo Hub and a factory daemon in Docker that deliver `sdd:ready` issues as reviewed, merged pull requests. What the factory does and why is explained in [the factory guide](factory.md).

Plan about an hour for the first product; most of it is one-time setup of the Hub and the GitHub App.

## What you need

- **Docker** with Linux containers (on Windows: Docker Desktop with the WSL 2 backend).
- **Git**, **Node.js 22.20 or newer**, and the **GitHub CLI** signed in (`gh auth status` shows your account).
- **FigCraft**, when the product's UI is designed in it: its folder on your `PATH`, so that `figcraft-cli --version` works in a new terminal (on Windows `C:\Program Files\ArtCraft\FigCraft`; restart OMP and Paseo afterwards). The factory image has its own copy.
- A **GitHub repository** for the product. Private repositories work.
- A **checkout of this repository** (SpecDrivenApproach), referred to below as `<sda>`.
- An account for the model provider the agents use (the triggers default to OpenAI Codex models through OMP).
- Free local ports **3000** (Hub) and one port per product for its daemon (default **6768**).

Commands run in a terminal on your computer unless marked *container*. Replace values in angle brackets. To generate a random secret anywhere below:

```console
node -e "console.log(require('crypto').randomBytes(18).toString('base64url'))"
```

## 1. Prepare the product repository

Skip what the product already has.

```console
cd <product>
node <sda>/bin/sdd.mjs init .        # or `update .` for an existing SDD installation
npm ci --prefix .sdd
```

`init` adds SDD, the role skills and the factory files (`.sdd/factory.*`, `.paseo/`, `paseo.json`); files you own are never overwritten later. Then:

1. Set `test_command` in `.sdd/settings.json` so the acceptance tests write JUnit or TRX reports to `.sdd/results/` ([adoption guide](adoption.md#2-tell-sdd-how-to-run-the-acceptance-tests)). A new product gets this from its walking skeleton (skill `sdd-architecture`).
2. Copy `.sdd/ci/github-sdd.yml` to `.github/workflows/sdd.yml` and add what the acceptance tests need at its marked step.
3. Commit and push to `main`.

**Success:** `node .sdd/sdd.ts check` prints `"result":"pass"`.

## 2. Start the Hub (once per computer)

```console
cd <sda>/factory/hub
cp .env.example .env
```

In `.env` set `PASEO_BOOTSTRAP_ORGANIZATION` (any name), `PASEO_BOOTSTRAP_OWNER_EMAIL` (your e-mail) and `PASEO_BOOTSTRAP_OWNER_PASSWORD` (a generated secret, at least 12 characters). Leave `PASEO_HUB_APP_URL=http://localhost:3000`.

```console
docker compose up -d
```

This starts PostgreSQL and the Hub and creates the Docker network `sdd-factory` that product daemons join.

**Success:** `http://localhost:3000/health` answers `200`; you can sign in at `http://localhost:3000` with the bootstrap e-mail and password. Change the password in the dashboard, then delete the value of `PASEO_BOOTSTRAP_OWNER_PASSWORD` from `.env`.

## 3. Create the GitHub App

The agents act on GitHub as this App's bot, with a short-lived token per run; your own account is not used.

1. Hub → **Apps → GitHub**: follow the form to create the App on your GitHub account. Webhooks are shown as unavailable on `http://localhost`; that is expected, the factory polls.
2. On GitHub → **Settings → Developer settings → GitHub Apps → your App → Permissions & events → Repository permissions**, add **Checks: Read-only** and **Commit statuses: Read-only** and save. Without them the dispatcher cannot see CI results and never merges.
3. Hub → **Integrations → Connect GitHub** (start from Hub, not from GitHub): install the App on your account with **Only select repositories** → the product repository.
4. If GitHub shows a pending permission request for the installation (**Settings → Applications → Installed GitHub Apps**), accept it.

**Success:** Hub → **Integrations** lists the connection. Note its **slug** (for example `<account>-github`); it is not the App's name.

For another product later, only add its repository to the same installation.

## 4. Start the product's factory daemon

```console
cd <product>/.paseo/factory
cp .env.example .env
```

In `.env`:

| Value | Meaning |
| --- | --- |
| `COMPOSE_PROJECT_NAME` | Unique per product, e.g. `sdd-<product>`. Also the container hostname, from which Hub derives the daemon slug. |
| `PASEO_PASSWORD` | A generated secret; protects the daemon API. |
| `FACTORY_PORT` | Host port of this daemon, unique per product (default `6768`). |

Add the tools the product's build and acceptance tests need to the marked section of `Dockerfile` (SDKs, browsers, services, and the language servers OMP uses for diagnostics after edits). Check `omp-settings.json`: the OMP settings of the factory's agents, applied at every start; its model selectors must exist for the provider you sign in with in step 5 ([agent settings](factory.md#agent-settings)). Then:

```console
docker compose up -d --build
```

The container is named `<COMPOSE_PROJECT_NAME>-daemon-1`; below it is `<container>`.

**Success:** `docker compose ps` shows the daemon `healthy`, and `docker exec --user paseo <container> paseo provider ls` shows `omp` as `Enabled` (other providers are disabled on purpose).

## 5. Sign in inside the container

**Model provider.** Open OMP in the container and sign in:

```console
docker exec -it --user paseo <container> omp
```

Type `/login`, choose the provider (e.g. OpenAI Codex) and complete the sign-in in your browser. If the browser cannot return to `localhost` after the sign-in, copy the full address from its address bar and paste it into OMP. Leave with `/exit`. The login is stored in the container's `home` volume and survives restarts and rebuilds.

**Success:** `docker exec --user paseo <container> paseo provider models omp` lists models.

**Hub.** Enroll the daemon:

```console
docker exec --user paseo <container> paseo hub login http://localhost:3000
```

Open the printed link while signed in to the Hub and approve within ten minutes (the command waits). Then:

```console
docker exec --user paseo <container> paseo hub connect
docker exec --user paseo <container> paseo hub permissions grant hub.execute
```

**Success:** `docker exec --user paseo <container> paseo hub status` shows `connected` with `hub.execute`. Hub → **Daemons** lists the daemon; its slug is your `COMPOSE_PROJECT_NAME`.

## 6. Clone the product into the container

The daemon has no GitHub credentials of its own; Hub lends the App's token to each run. Clone once with your token, which is passed to this one command and not stored:

```console
docker exec --user paseo -e GH_TOKEN="$(gh auth token)" <container> gh repo clone <owner>/<repository> /workspace/<repository> -- -c core.autocrlf=false
docker exec --user paseo -w /workspace/<repository> <container> npm ci --prefix .sdd
```

**Success:** `docker exec --user paseo -w /workspace/<repository> <container> node .sdd/sdd.ts check` passes as in step 1.

## 7. Configure the factory in the repository

On your computer, in the product:

1. `.sdd/factory.json`: put your GitHub login into `humans` (only these people can steer the factory with `@sdd` comments). Adjust `max_parallel`, `max_review_rounds`, `stale_hours` and `merge` (`auto` merges approved pull requests with passing checks; `human` leaves merging to you). See [settings](factory.md#dispatcher).
2. `.paseo/triggers/*.yml`: replace every `REPLACE_*` value:

   | Placeholder | Value |
   | --- | --- |
   | `REPLACE_PRODUCT` | Short lowercase product name, unique on this Hub, e.g. `imager`: triggers become `sdd-imager-deliver`, `sdd-imager-review`, `sdd-imager-dispatch` |
   | `REPLACE_DAEMON` | Daemon slug from step 5 |
   | `REPLACE_REPOSITORY_NAME` | Repository name, e.g. `my-product` (the clone is `/workspace/<name>`) |
   | `REPLACE_REPOSITORY` | `<owner>/<repository>` |
   | `REPLACE_GITHUB_CONNECTION` | Connection slug from step 3 |

   Models and thinking levels are set under `agent:` in `sdd-deliver.yml` (developer) and `sdd-review.yml` (reviewer); keep the reviewer on a different model. The dispatcher cadence is `rule:` in `sdd-dispatch.yml` (default every two hours).
3. Create the labels: `node .sdd/factory.ts labels`.
4. Commit and push to `main`.
5. Recommended: protect `main` (**Settings → Branches** or **Rules**): require the `sdd` check and up-to-date branches; add CODEOWNERS for `.github/`, `.sdd/` and `.paseo/`. On a private repository of a free personal account GitHub may not offer branch protection; the factory then still merges only approved pull requests with passing checks, but people with push access are not restricted.

## 8. Deploy the triggers

Open a shell in the container with your token for the pull only:

```console
docker exec -it --user paseo -e GH_TOKEN="$(gh auth token)" -w /workspace/<repository> <container> bash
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

**Success:** `deploy` lists the product's three triggers (`sdd-<product>-deliver`, `-review`, `-dispatch`); Hub → **Triggers** shows them next to other products' triggers.

## 9. First run

1. Create an issue for a change that is already on `main` (a merged proposal) with the line `Change: <change-id>` in its body, or a bug without that line. Add the label `sdd:ready`.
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

- **See the factory's agents in the Paseo app:** add a host `localhost:<FACTORY_PORT>` with `PASEO_PASSWORD`.
- **Interactive role profiles** (product, architect, design) for your own Paseo daemon: `node .sdd/factory.ts profiles` merges `.paseo/profiles.json` into `~/.paseo/config.json` by profile id, then run `paseo reload`.

## Operate

| Task | How |
| --- | --- |
| After the computer starts | Nothing, if Docker Desktop starts at sign-in (**Settings → General → Start Docker Desktop when you sign in**): the Hub, PostgreSQL and every factory daemon use `restart: unless-stopped` and come back with Docker, and the daemon reconnects to Hub by itself. Hub runs one catch-up tick for a schedule missed while it was down. Check with `docker ps` and Hub → **Daemons**. |
| Run a tick now | Paseo app → the product's workspace → **Scripts** → `sdd-tick` (from `paseo.json`), or `node .sdd/factory.ts tick` in the product. Both start the product's dispatch trigger in its container; Hub's dashboard has no run button for manual triggers. |
| Pause the factory | Set `enabled: false` in `.paseo/triggers/sdd-dispatch.yml`, push, deploy as in step 8. Or stop the daemon: `docker compose stop` in `.paseo/factory`. |
| Change the cadence | Edit `rule:` in `sdd-dispatch.yml` (RFC 5545, e.g. `FREQ=HOURLY;INTERVAL=2`), push, deploy. |
| Upgrade OMP or Paseo | Change `OMP_VERSION` / `PASEO_VERSION` in `Dockerfile`, `docker compose up -d --build`. Logins and clones live in volumes and stay. |
| Change OMP settings of the agents | Edit `.paseo/factory/omp-settings.json`, then `docker compose restart` in `.paseo/factory`. The log shows `omp-settings.json: applied N settings`. |
| Upgrade the Hub | Back up the `sdd-hub_hub-db` volume, then `docker compose pull && docker compose up -d` in `<sda>/factory/hub`. |
| Add a product | Steps 1, 4–9 for that product with its own `COMPOSE_PROJECT_NAME`, `FACTORY_PORT` and `REPLACE_PRODUCT`; in step 3 only add the repository to the App installation. See [several products](factory.md#several-products). |
| Stop everything | `docker compose down` in each product's `.paseo/factory` and in `<sda>/factory/hub`. Add `-v` only to delete data: Hub accounts and triggers, agent logins, clones. |

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `Hub URL must be an HTTPS origin … HTTP is allowed only for localhost` | Use `http://localhost:3000` inside the container, not `http://hub:3000`; the daemon forwards it to the Hub. |
| `Hub CLI login expired` | The approval link is valid for ten minutes. Run `paseo hub login` again and approve at once. |
| Run fails with `github connection is unavailable: <slug>` | The trigger names the App, not the connection. Use the slug from Hub → **Integrations**. |
| Dispatcher prints `checks unknown, nothing merges` | The App lacks Checks / Commit statuses read access, or the installation has not accepted it (step 3). |
| `could not read Username for 'https://github.com'` in the container | Expected outside Hub runs: use your token as in steps 6 and 8. |
| `ERR_MODULE_NOT_FOUND` for `yaml` in a run | `.sdd/node_modules` is missing in the worktree; keep `npm ci --prefix .sdd` in `worktree.setup` of `paseo.json`. |
| `MCP server "figcraft" failed to connect: … figcraft-cli: program not found` | On Windows the FigCraft folder is not on `PATH`, or OMP / the Paseo daemon started before it was added: restart them. In the container, rebuild the image. |
| Daemon restarts, log shows `omp-settings.json: cannot set <key>` | Unknown key or invalid value in `omp-settings.json`. List valid keys with their types: `docker run --rm --entrypoint omp <COMPOSE_PROJECT_NAME>-daemon config list`. Fix the file, then `docker compose restart`. |
| An issue stays `sdd:in-progress` without a pull request | After `stale_hours` it gets `sdd:needs-human`; read the run in Hub → **Activity**, then remove the label and add `sdd:ready`. |

## Not verified

- GitHub webhooks (needs a public HTTPS Hub origin); this guide uses polling.
- Several products on one Hub at the same time; tested with one.
- Hub upgrades with existing data.

# Set up the factory on a computer

Do this once per computer that runs the agent factory. Afterwards each product is added with [Set up the factory for a product](factory-setup-product.md). What the factory does and why is explained in [the factory guide](factory.md).

Plan about half an hour. Commands run in a terminal on your computer. Replace values in angle brackets. To generate a random secret anywhere below:

```console
node -e "console.log(require('crypto').randomBytes(18).toString('base64url'))"
```

## What the whole setup needs

| Area | Requirement |
| --- | --- |
| Computer | Windows, macOS or Linux that can run Docker with Linux containers, kept on while the factory should work. Disk: about 1 GB for the Hub images, about 1.7 GB per product image plus its toolchain, and about 1 GB per product for agent sessions and worktrees. Memory, measured idle: about 300 MB for the Hub and 600 MB per product daemon; running agents and the product's tests and builds come on top. |
| Software on the computer | Docker (Docker Desktop with WSL 2 on Windows), Git, Node.js 22.20 or newer, GitHub CLI, a checkout of SpecDrivenApproach. Optional: the Paseo app (role profiles, `sdd-tick` button, watching agents), FigCraft (UI design). |
| GitHub | An account that owns or administers the product repositories: it creates the GitHub App, installs it on the repositories and sets branch protection. Private repositories work. |
| Model provider | A subscription or API account for the models the agents use, signed in once per product container (default: OpenAI Codex through OMP). The factory's usage counts against it. |
| Network | Outgoing HTTPS only, no incoming connections (the Hub polls GitHub): GitHub (`github.com`, `api.github.com` and its release and package downloads), container registries (`ghcr.io`, Docker Hub for `postgres`), `registry.npmjs.org` (SDD packages), `deb.debian.org` and `cli.github.com` (packages in the factory image), `omp.sh` and `build.stencil.so` (OMP), and the model provider. With an allowlist, also allow the download hosts these redirect to. |

Everything else (Paseo daemon, OMP, GitHub CLI and FigCraft inside the factory, Hub, PostgreSQL) runs in containers built or pulled by the setup.

## 1. Install the prerequisites

- **Docker** with Linux containers. On Windows: Docker Desktop with the WSL 2 backend, and **Settings → General → Start Docker Desktop when you sign in**, so the factory comes back after a restart.
- **Git**, **Node.js 22.20 or newer**, and the **GitHub CLI** signed in (`gh auth status` shows your account).
- A **checkout of this repository** (SpecDrivenApproach), referred to below as `<sda>`. Check out a release tag or keep `main` pulled; product updates come from here.
- An account for the model provider the agents use (the triggers default to OpenAI Codex models through OMP). Each product's container signs in to it separately.
- **FigCraft**, when products design their UI in it: its folder on your `PATH`, so that `figcraft-cli --version` works in a new terminal (on Windows `C:\Program Files\ArtCraft\FigCraft`; restart OMP and Paseo afterwards). Factory containers bring their own copy.
- Free local port **3000** for the Hub.

## 2. Start the Hub

```console
cd <sda>/factory/hub
cp .env.example .env
```

In `.env` set `PASEO_BOOTSTRAP_ORGANIZATION` (any name), `PASEO_BOOTSTRAP_OWNER_EMAIL` (your e-mail) and `PASEO_BOOTSTRAP_OWNER_PASSWORD` (a generated secret, at least 12 characters). Leave `PASEO_HUB_APP_URL=http://localhost:3000`.

```console
docker compose up -d
```

This starts PostgreSQL, the Hub and a `clock` service, and creates the Docker network `sdd-factory` that product daemons join. The `clock` service keeps the Docker VM's clock on NTP time for every container: Docker Desktop's clock drifts, most after the computer sleeps, and GitHub rejects Hub's App tokens when it runs ahead.

**Success:** `http://localhost:3000/health` answers `200`; you can sign in at `http://localhost:3000` with the bootstrap e-mail and password. Change the password in the dashboard, then delete the value of `PASEO_BOOTSTRAP_OWNER_PASSWORD` from `.env`: it is read only on the first start with an empty database.

## 3. Create the GitHub App

The agents act on GitHub as this App's bot, with a short-lived token per run; your own account is not used.

1. Hub → **Apps → GitHub**: follow the form to create the App on your GitHub account. Webhooks are shown as unavailable on `http://localhost`; that is expected, the factory polls.
2. On GitHub → **Settings → Developer settings → GitHub Apps → your App → Permissions & events → Repository permissions**, add **Checks: Read-only** and **Commit statuses: Read-only** and save. Without them the dispatcher cannot see CI results and never merges.
3. Hub → **Integrations → Connect GitHub** (start from Hub, not from GitHub): install the App on your account with **Only select repositories**. Pick the first product's repository; later products are added to the same installation.
4. If GitHub shows a pending permission request for the installation (**Settings → Applications → Installed GitHub Apps**), accept it.

**Success:** Hub → **Integrations** lists the connection. Note its **slug** (for example `<account>-github`); it is not the App's name. Every product's triggers use it.

## 4. Model roles for your own sessions

Your interactive OMP sessions delegate design and specification work to the helper agents in each product's `.omp/agents/` ([helper agents](factory.md#helper-agents)). They name model roles, which your OMP resolves from `~/.omp/agent/config.yml`. Add them there, next to your other roles (values are examples):

```yaml
modelRoles:
  design: openai-codex/gpt-6.2-sol:high
  analysis: openai-codex/gpt-6.2-sol:high
  review: openai-codex/gpt-6.2-sol:high
task:
  enableEffort: true   # the delegating agent may set lo/med/hi per subagent (off by default)
```

The level after a model (`:high`) is the default when the delegating agent gives no effort hint; with `enableEffort` a hint wins over it, also over a level in `task.agentModelOverrides`. A role without a helper agent's name falls back to the delegating agent's model, so define all three.

**Success:** in a product, ask OMP to delegate one design task and one specification task without naming an agent; the subagent list shows `designer` and `analyst` on the models of their roles.

## 5. Optional: role profiles in the Paseo app

The interactive roles (product, architect, design) can be one-click profiles in your Paseo app. From any product with SDD installed:

```console
node .sdd/factory.ts profiles
paseo reload
```

`profiles` merges `.paseo/profiles.json` into `~/.paseo/config.json` by profile id; other profiles stay.

## Operate

| Task | How |
| --- | --- |
| After the computer starts | Nothing, if Docker Desktop starts at sign-in: the Hub, PostgreSQL and every factory daemon use `restart: unless-stopped` and come back with Docker, and daemons reconnect to Hub by themselves. Hub runs one catch-up tick for a schedule missed while it was down. Check with `docker ps` and Hub → **Daemons**. |
| Upgrade the Hub | Back up the `sdd-hub_hub-db` volume, then `docker compose pull && docker compose up -d` in `<sda>/factory/hub`. |
| Stop the Hub | `docker compose stop` in `<sda>/factory/hub`; `docker compose start` brings it back. |
| Remove the Hub | Stop every product's daemon first (`docker compose down` in its `.paseo/factory`), because they are attached to the Hub's `sdd-factory` network, then `docker compose down` in `<sda>/factory/hub`. Add `-v` only to delete its data: accounts, App credentials, triggers and run history. |

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `http://localhost:3000` does not answer | `docker compose ps` in `<sda>/factory/hub`; `docker compose logs hub`. Another program may use port 3000. |
| Runs fail after 0 s; the Hub log shows `daemon.dispatch failed`, and `'Expiration time' claim ('exp') is too far in the future` when GitHub's answer is visible | The Docker clock is ahead of GitHub's, and Hub signs its App token with the longest expiry GitHub accepts ([getpaseo/hub#272](https://github.com/getpaseo/hub/issues/272)). `docker compose ps` in `<sda>/factory/hub` must show `clock` as `healthy`; `docker compose logs clock` shows its NTP sources. A network that blocks NTP (UDP 123) keeps it unhealthy. |
| Dispatcher prints `checks unknown, nothing merges` | The App lacks Checks / Commit statuses read access, or the installation has not accepted it (step 3). |
| `MCP server "figcraft" failed to connect: … figcraft-cli: program not found` on your computer | The FigCraft folder is not on `PATH`, or OMP / the Paseo daemon started before it was added: restart them. |

## Not verified

- GitHub webhooks (needs a public HTTPS Hub origin); this setup polls.
- Hub upgrades with existing data.

# SpecDrivenApproach — portable SDD v0.1

An opinionated, repository-local delivery layer for coding agents. OpenSpec owns living specifications and delta semantics; a small Python CLI owns context discovery and lifecycle policy. No model-specific SDK, vector database, background service or custom merge engine is required.

## Install in a product

Requirements: Python 3.10+, Git, Node.js 22.20+ and the pinned OpenSpec CLI. On Windows use PowerShell or a standard terminal with these tools on PATH.

```console
npm install -g @fission-ai/openspec@2.2.0
python install.py /path/to/product
```

Run the installer from this distribution. Existing product instructions are preserved and extended with an SDD entry block. Existing OpenSpec config and `.sdd/settings.json` are preserved; conflicting managed files cause an error rather than being overwritten. Review the installed files and commit the setup separately from product behavior changes. For an existing product with active changes, reconcile and archive verified deliveries, move unfinished proposals to feature branches and establish a baseline before enabling the required CI check. The installer does not migrate specs or invent requirements.

Set `.sdd/settings.json` `product_paths` to tracked product directories/files (for example `src/`, `tests/`, `contracts/`). An empty array intentionally disables product-path enforcement. `related` optionally maps a capability ID to suggested neighboring capabilities. Keep product build/test commands in your existing AGENTS.md and product CI. Require the SDD lifecycle / sdd check in branch rules and retain normal product test/review gates.

For Copilot the installer adds `.github/copilot-instructions.md` and `.github/skills/sdd/SKILL.md`; agents honoring AGENTS.md receive the same entry point. For harnesses that do not read either automatically (or override them), configure the installed entry explicitly. If desired, generate OpenSpec's native skills separately with its init/update workflow; the SDD entry remains the delivery policy. Never use native archive shortcuts to bypass it.

## Daily use

Open the product repository in your coding agent and speak normally: “Add an export feature”, “Fix the calculation”, “Plan the next change”, or “Continue the current task”. No slash command is mandatory. Read-only questions must not create changes. The workflow loads a small catalog and resolves relevant canonical/delta paths before implementation, then checks the result before delivery.

| Command (from product root) | What it does |
| --- | --- |
| `python .sdd/sdd.py status` | Compact active change progress |
| `python .sdd/sdd.py catalog "search words"` | Ranked IDs and bounded purpose snippets; no requirement bodies |
| `python .sdd/sdd.py context loan-policy` | Relevant paths and optional neighboring IDs |
| `python .sdd/sdd.py context --change raise-loan-limit` | Selected change artifacts, delta specs and relevant living specs |
| `python .sdd/sdd.py finish raise-loan-limit` | Validate prerequisites and call native archive |
| `python .sdd/sdd.py gate --base main` | After commit, check delivery and replay archived delta against merge base |

## Design and verification

- [Architecture and decisions](docs/architecture.md)
- [Worked example](examples/library/README.md)
- [Agent workflow](template/.github/skills/sdd/SKILL.md)

Run distribution tests with `python -m unittest discover -s tests -v`. Without the pinned OpenSpec binary, the real CLI integration test is skipped; install it to run the full suite. The included distribution CI installs OpenSpec and runs tests. Product CI is separate and installed into the target repository.

This is v0.1: flat capability IDs, one delivered change per PR, no active changes on the default branch. The system cannot guarantee an agent follows prompts or sees only selected tokens; scope accuracy and real model behavior must be evaluated with actual harnesses. The gate checks artifacts and replay, not semantic equivalence of code and requirements. Do not treat verification.md as cryptographic proof of tests.

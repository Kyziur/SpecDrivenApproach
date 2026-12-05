# Adoption

## 1. Install

```console
node bin/sdd.mjs init /path/to/product
cd /path/to/product
npm ci --prefix .sdd
```

The installer adds `.sdd/` (CLI, pinned OpenSpec, settings), the skill in `.agents/skills/sdd/` and an identical copy in `.claude/skills/sdd/`, a short block in `AGENTS.md` and `CLAUDE.md` (`@AGENTS.md`), and `openspec/config.yaml` with business-language rules if none exists. Existing files are never overwritten.

## 2. Tell SDD how to run the acceptance tests

`.sdd/settings.json`:

```json
{
  "version": 4,
  "base_branch": "main",
  "test_command": ["npm", "run", "test:acceptance"],
  "test_timeout_minutes": 30,
  "acceptance_paths": []
}
```

- `test_command` is an argument array (no shell). It must leave JUnit XML or TRX files under `.sdd/results/`. Examples: Node `node --test --test-reporter=junit --test-reporter-destination=.sdd/results/junit.xml tests/`; Playwright `npx playwright test --reporter=junit` with `PLAYWRIGHT_JUNIT_OUTPUT_NAME=.sdd/results/e2e.xml` set in a script; .NET `dotnet test --logger trx --results-directory .sdd/results`; pytest `pytest --junitxml=.sdd/results/junit.xml`. Wrap setup (dependencies, starting the app for e2e) in a script and call the script.
- Leave `test_command` empty if another CI step produces the reports; `check` then reads whatever is in `.sdd/results/`.
- `acceptance_paths` limits where test names are searched for AC IDs. Empty means the whole repository except `openspec/`, `.sdd/` and Markdown.
- `require_all_criteria: true` makes every non-manual criterion required in `check` and CI. Use it once the specification is fully covered: then the code can be deleted and rebuilt from the specification and its acceptance tests alone.
- Put AC IDs in test names (or JUnit property / TRX category or trait `AcceptanceCriteria`). Check one report once to see the ID survives.

## 3. Write or migrate the specification

One folder per business capability. Requirements are business rules; scenarios are acceptance criteria:

```markdown
### Requirement: [LOAN-BR-001] Concurrent loan limit
The library SHALL refuse a new loan to a member who already has five active loans.

#### Scenario: [LOAN-AC-001] Member at the limit
- **WHEN** a member with five active loans borrows a book
- **THEN** the loan is refused
```

For an existing product: describe current behavior, give every requirement and scenario an ID, then add acceptance tests over time. Untested criteria do not block work; `node .sdd/sdd.ts check --all` shows the gap. Run `node .sdd/sdd.ts validate` until it passes, and merge this baseline before enabling CI.

## 4. Enable the pull-request check

Copy `.sdd/ci/github-sdd.yml` to `.github/workflows/sdd.yml` in a pull request after the baseline is on the main branch. Set the `push` branch to your base branch and add whatever your acceptance tests need (SDKs, services, app start) at the marked step. The workflow runs on pull requests (the check) and on pushes to the base branch (it records which criteria pass, in the Actions cache keyed by commit). Then:

- require the `sdd` check and up-to-date branches;
- protect `.github/workflows/`, `.sdd/` and `openspec/config.yaml` with CODEOWNERS (a pull request can edit workflow files; settings and the tool are always taken from the base branch);
- draft pull requests run in report-only mode.

Other CI systems: check out the base commit's `.sdd/` separately, `npm ci --prefix` it, and run `node <base>/.sdd/sdd.ts ci --root <checkout> --base <base-sha> --baseline <ledger>` with full Git history. Produce the ledger on the base branch with `sdd baseline --out <ledger>` and store it by commit SHA in any cache or artifact store.

## 5. Update

```console
node bin/sdd.mjs update /path/to/product
```

Managed files you never edited are replaced; edited ones cause a conflict instead of data loss.

**From v0.3:** `update` migrates settings to version 4 (keeps `test_command`, uses `test_paths` as `acceptance_paths`), removes unedited files v0.4 no longer uses (`trace.ts`, the second workflow, vendor skill wrappers, the Copilot instruction block) and replaces an unedited activated `.github/workflows/sdd.yml` with the single new job. Afterwards you may delete `// sdd:implements` comments and `.sdd/implementation-links.json`; they are no longer read. Change metadata keys `x-sdd-id`, `x-sdd-purpose` and `x-sdd-manual` are ignored; move manual checks into the scenario as `- **MANUAL**: ...`.

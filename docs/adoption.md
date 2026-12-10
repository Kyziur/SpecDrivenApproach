# Adoption

## 1. Install

```console
node bin/sdd.mjs init /path/to/product
cd /path/to/product
npm ci --prefix .sdd
```

The installer adds managed `.sdd/` tools, role skills under `.agents/skills/` with matching `.claude/skills/` copies, and factory daemon helpers. It also creates user-owned factory configuration, trigger and documentation templates only when missing; `init` and `update` never overwrite or remove them, and a deleted file is restored on the next install. It adds short entry blocks to `AGENTS.md` and `CLAUDE.md` (`@AGENTS.md`) and creates `openspec/config.yaml` only when none exists. `.sdd/settings.json` retains its existing v3 migration.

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
- Configure `test_command` to run the acceptance suite when evidence is required. With an empty command, existing reports are ignored and required automated criteria fail.
- `acceptance_paths` limits where test names are searched for AC IDs. Empty means the whole repository except `openspec/`, `.sdd/` and Markdown.
- `frozen_acceptance: true` fails a check when the test of a rule that did not change is edited or removed (default: shown to the reviewer).
- `require_all_criteria: true` makes every non-manual criterion required in `check` and CI. Use it once the specification is fully covered: then the code can be deleted and rebuilt from the specification and its acceptance tests alone.
- Put AC IDs in test names (or JUnit property / TRX category or trait `AcceptanceCriteria`), written literally in the test file or its data file, never assembled at runtime. Check one report once to see the ID survives.
- Keep assertions in the acceptance tests and the way they reach the system (HTTP calls, CLI, UI steps) in a small driver module. A rewrite with a new interface then changes the driver, not the tests of the business rules.
- For rules with numbers or tables, put the examples in the scenario and let the test read `.sdd/examples.json`:

```markdown
#### Scenario: [PRICE-AC-005] Member discount examples
- **WHEN** a member orders books
- **THEN** the total matches the examples

| copies | unit price | member | total |
| --- | --- | --- | --- |
| 1 | 20.00 | yes | 18.60 |
```

```js
const rows = JSON.parse(readFileSync('.sdd/examples.json', 'utf8'))['PRICE-AC-005'];
for (const row of rows) test('[PRICE-AC-005] ' + row.copies + ' copies', async () => { /* call the system, compare row.total */ });
```

  Run `node .sdd/sdd.ts examples` once before running tests from an IDE.


## Greenfield

Before enabling CI, merge one baseline PR with the living specifications, architecture and design. Build a walking skeleton interactively: set `test_command`, add the product toolchain to the factory Dockerfile, and make the first acceptance criterion pass. Set up the factory, then set `"plan": "auto"` in `.sdd/factory.json`; the planner creates issues for remaining untested criteria and active changes. Business changes afterwards use proposal PRs, and bugs use issues with `Criteria: <violated-AC>`. Once every criterion is tested, recommend `require_all_criteria` and `frozen_acceptance`.
## 3. Write or migrate the specification

One folder per business capability. Requirements are business rules; scenarios are acceptance criteria:

```markdown
### Requirement: [LOAN-BR-001] Concurrent loan limit
The library SHALL refuse a new loan to a member who already has five active loans.

#### Scenario: [LOAN-AC-001] Member at the limit
- **WHEN** a member with five active loans borrows a book
- **THEN** the loan is refused
```

For an existing product: describe current behavior, give every requirement and scenario an ID, then add acceptance tests over time. Untested criteria do not block work; `node .sdd/sdd.ts gaps` reports living requirements and criteria not named by tests, while `node .sdd/sdd.ts check --all` shows the test gap. Run `node .sdd/sdd.ts validate` until it passes, and merge this baseline before enabling CI.

## 4. Enable the pull-request check

Copy `.sdd/ci/github-sdd.yml` to `.github/workflows/sdd.yml` in a pull request after the baseline is on the main branch. Add whatever your acceptance tests need (SDKs, services, app start) at the marked step. Then:

- require the `sdd` check and up-to-date branches;
- protect `.github/workflows/`, `.sdd/` and `openspec/config.yaml` with CODEOWNERS (a pull request can edit workflow files; settings and the tool are always taken from the base branch);
- draft pull requests run in report-only mode.

Other CI systems: check out the base commit's `.sdd/` separately, `npm ci --prefix` it, and run `node <base>/.sdd/sdd.ts ci --root <checkout> --base <base-sha>` with full Git history.

## 5. Update

```console
node bin/sdd.mjs update /path/to/product
```

Managed files you never edited are replaced; edited ones cause a conflict instead of data loss.

**From v0.3:** `update` migrates settings to version 4 (keeps `test_command`, uses `test_paths` as `acceptance_paths`), removes unedited files v0.4 no longer uses (`trace.ts`, the second workflow, vendor skill wrappers, the Copilot instruction block) and replaces an unedited activated `.github/workflows/sdd.yml` with the single new job. Afterwards you may delete `// sdd:implements` comments and `.sdd/implementation-links.json`; they are no longer read. Change metadata keys `x-sdd-id`, `x-sdd-purpose` and `x-sdd-manual` are ignored; move manual checks into the scenario as `- **MANUAL**: ...`.

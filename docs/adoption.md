# Adoption guide

## 1. Install without enabling required checks

Run the installer from a checkout of the distribution:

```console
node bin/sdd.mjs init /path/to/product
```

From the product repository root:

```console
npm ci --prefix .sdd
```

The installer adds managed CLI files, a single canonical skill, thin harness adapters and short entry references. It preserves existing product instructions and either OpenSpec config extension. It does not activate workflows or rewrite specifications.

## 2. Configure and establish the baseline

Edit .sdd/settings.json. Example for the included Node library:

```json
{
  "version": 3,
  "source_paths": ["src/"],
  "test_paths": ["tests/"],
  "product_paths": [".github/workflows/deploy.yml"],
  "source_extensions": [".mjs", ".js", ".ts", ".json", ".html"],
  "test_extensions": [".mjs", ".js", ".ts"],
  "test_command": ["node", "--test", "--test-reporter=junit", "--test-reporter-destination=.sdd/results/junit.xml", "tests/library.test.mjs"],
  "test_reports": [".sdd/results/junit.xml"]
}
```

Set optional `excluded_paths` for reviewed non-product paths (for example documentation). Unknown changed paths block delivery until classified. Configure **all** relevant product paths, including contracts and deployment. Paths are Git-relative, canonical, and may start with a dot. Do not configure overlapping source/test paths. An empty scope is rejected by verify/gate/activate.

The command is an executable and argument array, not a shell string. Configure stack-specific setup (e.g. .NET SDK, restore, npm ci) in a reviewed product CI workflow or a test script. The command must work in a fresh detached Git worktree of the baseline as well as the proposed checkout. Include required repository-local dependency restore in the command or its reviewed script. Test command must emit fresh JUnit XML or TRX beneath the ignored .sdd/results directory. For example, .NET can use dotnet test with a TRX logger and results directory; choose an AC name/category or supported property that actually survives into the report. Check the report for the exact ID before relying on it. Multiple reports are supported. Do not commit generated reports.

For existing products:

1. Inventory living specs; give every current requirement/scenario a durable ID. Reconcile already delivered changes and isolate unfinished proposals on branches. Existing archives must not have unfinished native tasks.
2. Keep the existing effective config. Only native spec-driven/local OpenSpec is supported in this release; custom schemas, stores and remote references need a separately reviewed adapter.
3. Add source navigation and test IDs incrementally. A legacy coverage gap is reported but does not block unrelated work. Existing mapped ACs and affected/new ACs must be verified; do not lower existing coverage.
4. Run node .sdd/sdd.ts validate. Resolve invalid IDs, native-parser discrepancies and stale references. Review this baseline independently, including policy files and the scope configuration. Commit and merge it before activation.

There is deliberately no permanent bootstrap-skip option.

## 3. Activate separately

On the reviewed baseline:

```console
node .sdd/sdd.ts activate
```

Review and commit the two generated workflows in a separate activation PR. The trusted workflow first becomes effective when it is on the target branch. Review this bootstrap/activation step manually, then enable protected checks:

- Require the commit status **sdd/trusted-structure** and the **SDD evidence / evidence** job, plus existing product build, test and review checks.
- Require branches to be up to date; dismiss stale approvals and require appropriate independent review.
- Protect .sdd/** (except explicitly reviewed product links), openspec/config.y*ml, openspec/schemas/**, SDD workflows, agent instruction/skill files and test policy. Configure CODEOWNERS with real maintainers; this distribution cannot select owners or mutate repo administration. Policy changes must be separate, reviewed PRs.
- Restrict who can change workflows or write commit statuses. Where strong adversarial protection is required, use an organization-enforced trusted required workflow or a dedicated status-producing GitHub App. A same-app status may otherwise be spoofable by another workflow with statuses:write. Do not rely on a status name alone as an authorization boundary.

The trusted structure workflow uses pull_request_target only to run the base-owned validator on exact PR Git objects. It never checks out or executes PR code; the write-capable token is used only to publish the head status. **Never add product code or product tests to that workflow.** The separate pull_request evidence job executes the proposed product code without elevated permissions or secrets, using the base-owned test command. Test reports are freshly generated, not read from the PR tree. Require review of product test code: arbitrary code can fabricate output, so these checks are not cryptographic attestation.

The evidence workflow is a template: add appropriate SDK/setup in a reviewed policy PR. For non-GitHub CI, invoke the trusted base distribution's gate with exact base/head commits, and evidence on the clean reviewed head in an unprivileged runner.

## 4. Update

From a newer checkout of this distribution:

```console
node bin/sdd.mjs update /path/to/product
```

The managed-file manifest allows replacing unmodified managed files and entry blocks; divergent files or customized active workflows cause a conflict rather than data loss. Product settings and OpenSpec config stay user-owned. Review changes and update dependencies with npm ci --prefix .sdd. Update policy on its own PR.

Legacy v0.1/v0.2 installations predate the manifest: migrate explicitly by reconciling/removing old managed files and old SDD marker blocks, converting settings to v3, replacing test comments with runner-visible identifiers, removing global manual/related maps, and reinstalling in a reviewed baseline. Do not discard existing product requirements or history.

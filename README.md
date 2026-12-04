# SpecDrivenApproach — portable SDD v0.2

An opinionated, repository-local delivery layer for coding agents. OpenSpec owns living specifications, delta semantics and artifact dependencies; TypeScript owns context discovery, stable requirement IDs, traceability and completion policy. No Python, vector database, background service or custom merge engine.

## Install into a product

Requirements: Node.js 22.20+ (native erasable TypeScript), npm and Git. No runtime dependency on the product's technology stack.

From a checkout of this distribution:

```console
node bin/sdd.mjs init /path/to/product
```

From the product root:

```console
npm install --prefix .sdd
node .sdd/sdd.ts status
```

Commit the generated `.sdd/package-lock.json` so product CI uses `npm ci --prefix .sdd`. The installer preserves existing product instructions, settings and OpenSpec config; it refuses conflicting managed files. It does not automatically migrate existing specs or update existing v0.1 installations. Adopt v0.2 as a reviewed baseline in a separate PR. Use the native `spec-driven` schema (custom schemas are not supported by this release).

Set `.sdd/settings.json`:

```json
{
  "version": 2,
  "source_paths": ["src/"],
  "test_paths": ["tests/"],
  "product_paths": ["contracts/"],
  "related": {},
  "manual": {}
}
```

The union of all three path lists defines product delivery coverage. Adapt them to your repository, including deployment/configuration files when they affect product behavior. Source/test paths also define where trace markers are discovered. Empty lists are installer placeholders, not meaningful product coverage. Establish a clean canonical baseline: reconcile completed changes, move future proposals to branches, annotate existing requirements/tests, and review the baseline before requiring the gate. Enable the **SDD lifecycle / sdd** required PR check with up-to-date branch protection alongside existing product tests and reviews. Protect policy/tool/config changes by review.

The installer adds a common entry block to AGENTS.md and Copilot instructions, one skill, the CLI, settings, and CI. Harnesses that do not honor these entry points need an explicit adapter. This package has an npm bin entry for `sdd`, but is not published to a registry; run the repository-local CLI today. OpenSpec is pinned to 2.3.0 in the local package, with security overrides for cross-spawn and tar. Use its public CLI, not internal APIs. New projects also receive native Lifecycle Actions as advisory checkpoints for upstream skills. Existing OpenSpec config is preserved; if desired, merge the lifecycle block from the template manually. These actions do not enforce policy; the SDD gate does.

## Daily use

Ask the agent naturally: “Add an export feature”, “Fix the calculation”, “Plan the next change”, or “Continue the current task”. No slash command is mandatory. Read-only questions must not create changes. The agent follows the installed skill.

All commands below use the prefix `node .sdd/sdd.ts` (or `sdd` when the distribution bin is installed).

| Command | Purpose |
| --- | --- |
| `status` | Derived state, OpenSpec artifact status, next action, blockers |
| `catalog "loan"` | Compact capability IDs and purpose summaries |
| `search "loan limit"` | Ranked requirement/AC IDs and titles; no bulk bodies |
| `show LOAN-BR-001` | Exact requirement block with scenarios |
| `related LOAN-AC-001` | Requirement family and related capability hints |
| `trace LOAN-BR-001` | Code markers, scenario/test markers and source paths |
| `next-id LOAN AC` | Suggest next unused ID using current/active/history; not a reservation |
| `coverage` | Generated mapping report, missing/stale references |
| `context --change raise-loan-limit` | Relevant canonical/delta paths and IDs |
| `new raise-loan-limit` | Create one native OpenSpec change |
| `instructions raise-loan-limit specs` | Native artifact instructions and dependencies |
| `validate` | Validate current canonical IDs, mappings and OpenSpec format |
| `verify raise-loan-limit` | Preview archive and validate resulting IDs/traceability |
| `finish raise-loan-limit` | Re-verify, native archive and compare to preview |
| `gate --base main` | On a clean committed checkout, replay and enforce delivery |

## Stable identifiers and traceability

Use globally unique, permanent IDs inside normal OpenSpec headings:

```markdown
### Requirement: [LOAN-BR-001] Concurrent loan limit
The system SHALL reject new loans when the member has five active loans.

#### Scenario: [LOAN-AC-001] At the limit
- **WHEN** a member with five active loans requests another loan
- **THEN** the request is rejected
```

Use FR for functional requirements, BR for business rules, NFR for non-functional requirements, AC for scenarios. IDs are local conventions compatible with OpenSpec's heading-based merger, not an upstream native stable-ID feature. Preserve full heading names on modifications; use the native rename operation for title changes where supported. Never reuse IDs. Use `next-id DOMAIN KIND` for a candidate; concurrent branches may pick the same candidate, so revalidate after rebasing.

Use standalone markers near the owning code and the actual test (adapt comment syntax):

```ts
// sdd:implements LOAN-BR-001
export const canBorrow = (active: number) => active < 5;

// sdd:tests LOAN-AC-001
test('reject at limit', () => assert.equal(canBorrow(5), false));
```

Multiple IDs can be separated by spaces or commas. Marker discovery is language-neutral, not AST-aware. Use comments beginning with //, #, --, /* or * (HTML/XML comment markers are not supported in v0.2). Manual acceptance verification requires a reviewed reason and procedure in settings, plus actual execution evidence. A link is not proof of test quality or passing tests.

## Design, example and verification

- [Architecture and decisions](docs/architecture.md)
- [Library worked example](examples/library/README.md)
- [Agent workflow](template/.github/skills/sdd/SKILL.md)
- [Live-agent evaluation protocol](docs/evaluation.md)

Run `npm install`, `npm run typecheck`, `npm test`. Distribution CI runs on Ubuntu and Windows with real OpenSpec. The included scenario demonstrates a normal delivery and negative cases; actual harness conversations and token savings still require empirical evaluation.

v0.2 keeps flat capability IDs, one change per branch/PR, no active changes on the default branch and immutable archives. Gates verify artifacts, marker coverage and replay; real product CI and independent review remain necessary. The CLI cannot sandbox a model's context, prove approval or prove semantic alignment.

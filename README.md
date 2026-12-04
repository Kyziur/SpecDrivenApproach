# SpecDrivenApproach — portable SDD v0.3

Develop a product through normal conversations with coding agents. OpenSpec owns living specifications, delta semantics, artifact dependencies and task progress. A small TypeScript layer adds scoped retrieval, stable IDs, traceability, actual test evidence and independent delivery checks.

## Start here

Requirements: Node.js 22.20+, npm, Git with full history. Product technology and model provider are unrestricted; the product must expose its own test command and test results. OpenSpec 2.3.0 is pinned. The package is private/unpublished.

From a checkout of this distribution:

```console
node bin/sdd.mjs init /path/to/product
```

From the product root:

```console
npm ci --prefix .sdd
node .sdd/sdd.ts status
```

**Install is not activation.** Configure product paths and test execution; establish a reviewed baseline in a separate PR. Then activate the workflows and required checks. Follow [the adoption guide](docs/adoption.md). This supports existing products without requiring all legacy test mappings at once.

## Daily use

Ask naturally: “Add an export feature”, “Fix the calculation”, “Plan the next change”, or “Continue the current task”. No slash command is mandatory. Read-only questions create no change.

| Work | Process |
| --- | --- |
| Trivial, behavior-neutral | Direct change, applicable tests, reviewed SDD-Skip reason; no spec artifacts |
| Meaningful internal refactor | Lightweight native skip_specs change, concise artifacts |
| Changed product contract | Full OpenSpec delta, tests, verification and archive |

The agent uses a single [SDD skill](template/.agents/skills/sdd/SKILL.md) with generated discovery adapters for Codex/AGENTS.md, Copilot, Claude Code, OpenCode and Oh My Pi. Actual harness activation and token savings are not yet benchmarked.

## CLI reference

Prefix commands with `node .sdd/sdd.ts` from the product root, or use the installed distribution bin.

| Command | Purpose |
| --- | --- |
| `status --base main` | Derived state, next action, blockers; no replay |
| `catalog "loan"`, `search "loan limit"` | Bounded capability and requirement discovery |
| `show LOAN-BR-001`, `related LOAN-AC-001` | One requirement or related IDs |
| `trace LOAN-BR-001`, `coverage` | Static navigation and summary, not proof |
| `coverage --capability loan-policy` | Bounded mapping details |
| `next-id LOAN AC` | Candidate ID from live/active/history; not a reservation |
| `context --change raise-loan-limit` | Relevant paths and dependency hints |
| `new CHANGE --base main` | Create and bind a native change |
| `bind CHANGE --base main` | Bind an existing native change |
| `instructions CHANGE specs` | Native artifact instructions |
| `verify CHANGE`, `finish CHANGE` | Native archive preview, actual test execution, then archive |
| `gate --base main` | Independent structural check of committed Git trees |
| `evidence --base main` | Run product tests and verify fresh results for the committed head |
| `reconcile --base main` | Preview safe canonical reconciliation; use --apply after review or --reopen for a conflicting delivery |
| `validate`, `activate` | Check baseline and enable workflows explicitly |

## Requirements and traceability

```markdown
### Requirement: [LOAN-BR-001] Concurrent loan limit
The system SHALL reject new loans when a member has five active loans.

#### Scenario: [LOAN-AC-001] At the limit
- **WHEN** a member with five active loans requests another loan
- **THEN** the request is rejected
```

FR = functional requirement; BR = business rule; NFR = non-functional requirement; AC = acceptance criterion. IDs are permanent. Our bracketed format is a local convention, not a native OpenSpec stable-ID feature.

```js
// sdd:implements LOAN-BR-001
export const canBorrow = active => active < 5;

test('[LOAN-AC-001] rejects at limit', () => assert.equal(canBorrow(5), false));
```

Implementation comments and test-name/trait literals are navigation only. Fresh JUnit or TRX results from the configured product test runner establish linked/executed/passed outcomes. A report cannot prove the adequacy of assertions; human review and protected product checks remain necessary. A change-bound manual attestation is explicitly reported as requiring review, not as automated proof.

## Read next

- [Adopt, configure and protect a product](docs/adoption.md)
- [Architecture and decisions](docs/architecture.md)
- [Runnable library example](examples/library/README.md)
- [Review findings and regressions](docs/review-resolution.md)
- [Live-agent evaluation protocol](docs/evaluation.md)

Run `npm ci`, `npm run typecheck`, `npm test`. Distribution CI covers Windows and Ubuntu, with real OpenSpec.

The tool is a guardrail, not an authorization boundary, context sandbox, semantic proof or replacement for product CI. See the architecture and adoption guide for exact guarantees.

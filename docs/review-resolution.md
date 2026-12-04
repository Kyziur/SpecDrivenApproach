# PR #1 independent review — resolution tracking

Scope: both independent reviews of c7f8427 (v0.2). This table is a review checklist, not proof that all findings are resolved. Regression tests and final CI are the verification authority.

| Review 1 | Treatment in v0.3 |
| --- | --- |
| F1 empty scope | Reject unconfigured verify/gate/activate; status unconfigured |
| F2 mutable gate | Base-owned pull_request_target structure status; exact Git blobs; separate unprivileged evidence; protect workflows/status provenance (administrative setup required) |
| F3 declaration as evidence | Real runner and fresh JUnit/TRX; manual change-bound and review-required; remove mandatory verification.md |
| F4 dummy test comments | Test IDs in actual runner results; source literals only navigation; restrict candidate extensions |
| F5 malformed markers | Broad malformed/obsolete marker detection; reject legacy test comments in configured source/test files |
| F6 loss on modification | Native scenario-loss protection, explicit requirement removal, stable ID continuity and baseline conflicts |
| F7 global coverage | Affected-ID ratchet, preserve previously mapped IDs, NFR implementation exemption |
| F8 ceremony | Direct reviewed SDD-Skip, lightweight native skip_specs, full change |
| F9 rebase/reconcile | Baseline binding, conflict rejection, clean-branch replay preview/optional apply |
| F10 proposal review | Draft-only proposal check, no product/canonical edits |
| F11 harnesses | Single .agents skill; thin Claude/Copilot/OpenCode/OMP adapters; live smoke tests pending |
| F12 duplicate instructions | Short entry references and lifecycle pointers, one workflow |
| F13 related/context | Remove global map; derive links from specs/proposal; optional context.json |
| F14 output | Bounded search, catalog, coverage, errors and trace results |
| F15 paths | Validate canonical components; legal dotfiles allowed |
| F16 commentless files | HTML/XML/XAML markers and optional explicit links for JSON/config |
| F17 update | Managed manifest and safe update from v0.3; legacy migration explicit |
| F18 upstream ID | Track upstream proposal; migration when released, no false compatibility claim |
| F19 readability | Split responsibilities, descriptive functions, editorconfig, unused-code checks |
| F20 status replay | Native artifact/progress status and Git diff, no full replay |
| F21 archive collision | Unique change check and actual newly created archive discovery |

| Review 2 | Treatment in v0.3 |
| --- | --- |
| Native task parity | Native apply progress before archive, archived validation after |
| Native parser parity | Strict subset + exact public show JSON comparison |
| Unconfigured | See F1 |
| config.yml precedence | Respect both extensions and upstream precedence in installer and replay |
| Baseline migration | Install, review migrated baseline, activate separately |
| Resume after finish | commit-and-gate state derived from Git |
| Preview vs publication | Input fingerprint, archive digest, actual new archive directory |
| Committed gate | Exact Git objects only; ignored working files cannot satisfy checks |
| Purpose evolution | Explicit x-sdd-purpose metadata replay, normative equality retained |
| Paths | See F15 |
| History grammar and shallow clone | Fence-aware real snapshots; shallow history fails |

## Verification approach

Distribution CI runs TypeScript checks, the regression suite against the pinned OpenSpec on Ubuntu and Windows, dependency audit, and actual installation from a packed npm distribution. The suite covers empty bootstrap scope, policy tampering, malformed markers, failed/skipped/missing test results, mixed unchecked task syntax, ratchet behavior, direct edits and proposal-only drafts, post-archive resume, two-branch conflicts (including a concurrently added AC), reconciliation, capability move/retirement, effective config.yml, ignored local files, shallow history, and managed upgrade. Installer tests cover generated harness adapters, not real agent sessions.

The fixes and regression tests were developed together; the new tests have not all been run as red tests against v0.2. The independent reviews remain the evidence for the original reproductions.

## Open empirical and operational work

Actual harness activation, token usage, completeness, semantic quality and long-running parallel development remain unmeasured. Use the evaluation protocol. Strong authorization against arbitrary malicious writers requires independently configured workflow/status protection, not just repository files. Test report and manual attestation cannot prove assertion quality or honest execution against hostile test code. The goal is reliable agent delivery with explicit trust boundaries and minimal extra ceremony.

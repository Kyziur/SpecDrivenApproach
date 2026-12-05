# Architecture and decisions

## Responsibilities

| Owner | Responsibility |
| --- | --- |
| OpenSpec 2.3.0 | Living specs, delta semantics, artifact graph, task progress, native validation and archive |
| SDD TypeScript CLI | Stable IDs, context retrieval, Git baseline binding, traceability ratchet and replay |
| Product test runner | Actual behavior verification and fresh JUnit/TRX reports |
| Review and protected CI | Decision approval, assertion quality, trusted structural status and product evidence |

Use the pinned public OpenSpec CLI; no private imports and no second normative merger. Node is already required by OpenSpec; TypeScript runs with native erasable syntax, without a Python runtime. Dependencies and both lockfiles are pinned. The only added direct dependencies are YAML (already used by OpenSpec) and a small streaming XML parser for runner reports.

## Context: progressive disclosure

Catalog extracts a bounded Purpose summary. Search ranks requirement and AC metadata; show retrieves one family/AC. Trace identifies owning code/test candidates. Related follows explicit ID references in living specs. Context derives changed capabilities from delta paths, proposal references and optional extra read hints. No global related map, persistent duplicate index, embedding store or archive search by default.

The CLI may scan local specs/source files; scanned bytes are not model input. Bounded outputs include total/truncated flags. A weak lexical result is not proof no requirement exists. Expand when evidence requires it, and read full relevant contracts when interactions matter. One authoritative skill is reached through minimal harness adapters. Lifecycle actions point to the skill and remain advisory. Actual harness execution is not proven.

## Identity and native parser parity

Use FR/BR/NFR and AC IDs in canonical headings, globally unique and permanent. Require a strict heading subset and reject noncanonical headings instead of silently omitting them. During verification compare each parsed requirement/scenario with OpenSpec's public show JSON, so the two catalogs cannot silently disagree. Use the same fence-aware heading recognition for history; pickaxe selects commits but real snapshots are inspected. Shallow history is rejected. Native OpenSpec matches full headings, so preserve scenario names when modifying and use native rename/retirement semantics. OpenSpec deterministic archive merge is in maintenance mode (upstream issue #2033); test compatibility before upgrading. Track upstream stable-ID proposal #2167; do not assume future format compatibility.

The baseline binding is a native extension in .openspec.yaml: x-sdd-id and x-sdd-base. On replay compare touched requirement bodies (including scenarios) against their originally bound baseline. Same-ID concurrent changes are conflicts even if the native merger would accept them. Lost IDs must correspond to explicit native REMOVED operations; native MODIFIED refuses dropped scenarios. A requirement move must preserve its IDs and ACs. A split can explicitly retire the original parent and distribute its existing AC IDs among newly added requirements; retaining the original parent while dropping a scenario remains constrained by native MODIFIED semantics; deliberate retirement uses native rules. This conservative policy may require human reconciliation rather than silently dropping a contract.

Native OpenSpec ignores a delta Purpose for an existing capability. x-sdd-purpose is an explicit, narrow replayable extension for Purpose metadata only, not a second requirement merger. Validate the entire resulting spec and compare all content with replay.

## Traceability and evidence

Source comments and optional commentless-file links are navigation. NFRs do not need artificial single-file markers. Test names or supported metadata carry AC IDs; source scanning identifies candidates, not execution. Fresh JUnit/TRX results distinguish linked, executed, passed and skipped tests; missing required passes and reported failures block verification. Manual-only exceptions live in the change metadata (reason, procedure, actor, date, result), must refer to an affected AC and require human review. They are declarations, not automated proof.

Incremental ratchet: affected/new requirements require implementation navigation (except NFR); no regression for previously mapped implementation. Previously passing ACs are also discovered by running the base test command in a temporary detached worktree. Affected/new and previously mapped ACs must have actual passed reports unless change-bound manual review is declared. Legacy unrelated gaps do not block unrelated work. The initial baseline must have valid unique IDs and no malformed/stale references. The ratchet is per ID, not percentage.

## Lifecycle

Status reads native artifact status and native apply progress; it does not replay. After archive it checks Git state and directs commit/gate. No mutable status file. A draft proposal contains only one active change directory and is reviewable without being mergeable. A direct neutral change has a specific reviewed SDD-Skip commit trailer; the tool cannot prove semantic neutrality. Meaningful technical changes use native skip_specs (native design may be brief). Full changes use deltas. One delivery per PR/branch; parallel branches are supported with current-base checks.

Verify operates on the working tree: native strict validation, native progress (including ordered/nested tasks), temporary native archive, continuity/conflict checks, prospective traceability, actual test command and fresh reports. Check that the input fingerprint and change artifacts have not changed during verification. Finish repeats verification, archives natively, identifies the actual newly created directory, checks artifact digest and exact expected canonical snapshot. If interrupted after archive, review the Git diff and complete commit/gate.

Gate operates on exact committed Git blobs of the base and head. No checkout filters, ignored local files or PR code participate. It uses base-owned policy and config, rejects mixed policy/product edits, requires an up-to-date base, replays the archived delta in an isolated temp directory and checks exact canonical equality plus traceability ratchet. The separate evidence job runs product tests on the clean head. An authorized policy PR may update the rules only after independent review. Historical archives are immutable.

Reconcile previews a replay on the updated base and optionally applies only the expected canonicals on a clean committed branch. Same-ID conflicts are never overwritten silently: use reconcile --base REF --reopen (preview) and --reopen --apply on the clean feature branch, resolve delta/tasks against the restored current baseline, explicitly rebind, then verify and archive again. Review the resulting diff. No automatic rollback of unrelated working files.

## Trust boundaries and limitations

See adoption guide for activation, required statuses and protection. Trusted structure checks run on the base, treating proposed files only as data; product code runs in a separate unprivileged PR job. No claim that a required status name alone is tamper-proof against arbitrary malicious writers. Protect policy/workflows and status provenance; for stronger threat models use a centrally enforced workflow or dedicated App. The validator cannot prove semantic neutrality, human approval, test adequacy or honest test code. Product CI and independent review remain essential.

Local status is inexpensive relative to replay. Native parity and exact tree materialization cost time; Git blob extraction writes directly to disk per file; Git metadata commands retain bounded output. Measure performance on real larger products before adding a persistent index. See [evaluation](evaluation.md). No token savings or harness behavior have been measured.

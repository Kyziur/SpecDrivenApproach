---
name: sdd
description: Guide product development from normal conversation using living specs, scoped retrieval, stable requirement IDs, traceable verification and native OpenSpec.
---

# Product delivery

Work from the product Git root. Use `node .sdd/sdd.ts <command>` (or installed `sdd`). Read-only questions need no change.

## 1. Discover and classify

Run `status --base TARGET` and inspect Git status/diff. Resume the matching change; never silently replace an active change. If unconfigured, configure and review the baseline before claiming protected delivery. Use `catalog`, `search`, `show ID`, `trace ID` and `related ID` to retrieve relevant requirements and navigation. Search synonyms, inspect source/tests, and expand on actual dependencies. Read relevant full specs where interactions matter. Archives are opt-in history, not baseline truth. Delegate IDs and paths, not chat history.

Choose the least ceremony that preserves the contract:

- **Direct:** comments, formatting and genuinely behavior-neutral trivial changes. No change artifacts; inspect requirements if relevant, run appropriate product tests, use a commit trailer `SDD-Skip: specific reason` and request review. No spec/changes/policy edits. A declaration is not proof of neutrality.
- **Lightweight:** meaningful internal refactor or other technical change preserving contracts. Native `skip_specs: true`, concise proposal/design/tasks, no invented requirements.
- **Full:** new or changed product contracts. Native proposal, delta, design and tasks. Create with `new CHANGE --base TARGET` (or `bind CHANGE --base TARGET` for native-created changes). Follow `status` and `instructions CHANGE ARTIFACT`.

Use a draft PR for proposal-only review; it must change only the active change directory and must not be merged as a draft. Obtain user approval for ambiguous, significant or breaking decisions. Planning-only stops before implementation. Split independently approved follow-ups instead of archiving incomplete work.

## 2. Specify

Keep durable flat capabilities; use native ADDED/MODIFIED/REMOVED/RENAMED semantics. Heading convention: `### Requirement: [DOMAIN-BR-001] Title` (FR/BR/NFR), `#### Scenario: [DOMAIN-AC-001] Title`. Use `next-id DOMAIN KIND` for candidates; never renumber or recycle. Preserve full requirement and scenario names when modifying; use native rename/retirement semantics. OpenSpec refuses a MODIFIED that drops a scenario: deliberate retirement requires a reviewed native-compatible change, never bypass it. Cite related IDs as `[DOMAIN-BR-002]` in specs where a real dependency exists. Optional `context.json` with `{"read":["unchanged-capability"]}` only when needed. For explicit Purpose-only edits use `x-sdd-purpose` in change metadata. Do not edit canon directly.

## 3. Implement and verify

Run `context --change CHANGE`; read the returned delta and relevant canonical requirements. Implement small vertical changes; source markers `// sdd:implements DOMAIN-BR-001` are navigation. For commentless configuration use optional `.sdd/implementation-links.json` with ID-to-path references. NFRs need not have artificial single-file markers. Identify actual tests by AC ID in the test name or supported runner metadata, e.g. `test('[DOMAIN-AC-001] rejects at limit', ...)`. No dummy links or obsolete test comments. Use real assertions and product CI.

Manual-only verification is exceptional: `x-sdd-manual` in the change metadata records affected ID, reason, actual procedure, performer, date and result. This is a declaration requiring human review, never automated proof. Run product tests, address failures, complete required review and tick tasks only when done. Verification checks actual configured test command and fresh reports; do not manufacture evidence.

## 4. Finish and resume

Run `verify CHANGE` to preview native archive and check affected/previously mapped criteria (ratchet). Resolve blockers. Run `finish CHANGE` to reverify and archive. Inspect Git diff; never bypass task checks, edit canonical requirements directly, or discard unrelated work. If interrupted after archive, `status --base TARGET` returns commit-and-gate. Commit product, tests, living specs and archive together; `gate --base TARGET` checks committed Git trees and structural integrity. `evidence --base TARGET` executes configured product tests for the committed head. Required protected CI independently performs these checks. If stale base, rebase; `reconcile --base TARGET` previews safe replay, `--apply` writes only after explicit review on a clean branch. For same-ID conflicts preview `reconcile --reopen --base TARGET`, explicitly apply reopening after review, refresh the delta/tasks and resolve conflicts before `bind --rebind`. Never blindly overwrite a conflicting delta. Report evidence and any limitations; no merge without permission.

This skill is guidance, not a context sandbox or semantic proof. Preserve repository-specific testing, review, security and approval rules.

# Example — library lending

Two business capabilities (`loan-policy`, `notifications`), acceptance tests named with criterion IDs, and one prepared business change: raise the loan limit from three to five.

## Set up a scratch product

1. Copy this folder somewhere, run `node bin/sdd.mjs init <folder>` from the distribution, then `npm ci --prefix .sdd` inside it.
2. In `.sdd/settings.json` set `"test_command": ["node", "--test", "--test-reporter=junit", "--test-reporter-destination=.sdd/results/junit.xml", "tests/library.test.mjs"]`.
3. Move `openspec/changes/raise-loan-limit` out, `git init`, commit on `main`, create a branch, move the change back.

## Try it

```console
node .sdd/sdd.ts status
node .sdd/sdd.ts find "loan limit"
node .sdd/sdd.ts show loan-policy
node .sdd/sdd.ts check
```

**Business change.** Ask an agent: "Increase the concurrent loan limit to five and deliver it." `check raise-loan-limit` first shows a review hint: the criteria changed but their tests did not, so the old tests still prove the old limit. After the agent updates `MAX_LOANS` and the boundary tests (4 and 5) and ticks the tasks, `check raise-loan-limit` passes and `finish raise-loan-limit` archives the change into `openspec/specs/loan-policy/spec.md`.

**Rewrite.** Delete `src/library.mjs` and ask: "Implement the product again from the specification." `check` lists LOAN-AC-001, LOAN-AC-002 and NOTIFY-AC-001 with their rules until a new implementation passes them.

The distribution tests automate both flows.

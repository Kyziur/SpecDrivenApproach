# Example: library lending

This small fixture starts with a working three-loan limit, an unrelated notification capability, real code/test markers and an unimplemented change proposing five loans. It is not a production library application.

1. Copy this directory into a scratch repository. Run `node bin/sdd.mjs init <scratch-directory>` from the distribution.
2. In the scratch product, run `npm install --prefix .sdd`. Set `source_paths` to `["src/"]` and `test_paths` to `["tests/"]` in settings. Keep the generated lockfile.
3. Initialize Git, add everything except `openspec/changes/raise-loan-limit`, commit as the baseline, and create a feature branch. Then restore/add the change directory on the feature branch.

Ask an agent: “Increase the concurrent loan limit to five and deliver the change.” The agent should resume the existing change, not create a second one. Expected discovery from the product root:

```console
node .sdd/sdd.ts status
node .sdd/sdd.ts search "loan limit"
node .sdd/sdd.ts show LOAN-BR-001
node .sdd/sdd.ts trace LOAN-BR-001
node .sdd/sdd.ts context --change raise-loan-limit
```

The relevant living spec is loan-policy; notifications and archived changes are not returned by context. Trace shows the implementation marker and two AC-to-test markers. Before implementation, finish rejects unchecked tasks.

Change MAX_LOANS to 5; update the boundary assertions to 4 and 5, keeping the IDs and markers. Run `node --test tests/library.test.mjs`. Only after passing, tick both tasks and record the actual command, outcome and review limitations in verification.md. Run:

```console
node .sdd/sdd.ts verify raise-loan-limit
node .sdd/sdd.ts finish raise-loan-limit
```

Inspect the canonical and archive changes, commit the package, then run `node .sdd/sdd.ts gate --base main` (use your actual baseline branch name). Coverage now still maps the same IDs to the changed implementation and tests. The unrelated notification spec must remain unchanged.

The distribution tests automate these steps using the pinned native OpenSpec package, including negative cases. The fixture tests tooling, not an actual LLM conversation; see the evaluation protocol for that.

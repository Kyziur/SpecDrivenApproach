# Worked example — library lending

The example has a three-loan limit, an unrelated notification capability, actual test-name AC IDs and one proposed change to five loans.

1. Copy this directory into a scratch repository. Run node bin/sdd.mjs init <scratch-directory> from the distribution.
2. From the scratch product, run npm ci --prefix .sdd. Configure the settings as in the [adoption guide](../../docs/adoption.md): source_paths = src/, test_paths = tests/, Node test command and JUnit report path.
3. Move openspec/changes/raise-loan-limit temporarily outside the product. Initialize Git, commit the baseline on main, create a feature branch, then restore the change directory. Bind it with node .sdd/sdd.ts bind raise-loan-limit --base main.

Ask an agent: “Increase the concurrent loan limit to five and deliver the change.”

```console
node .sdd/sdd.ts status --base main
node .sdd/sdd.ts search "loan limit"
node .sdd/sdd.ts show LOAN-BR-001
node .sdd/sdd.ts trace LOAN-BR-001
node .sdd/sdd.ts context --change raise-loan-limit
```

Only loan-policy is selected; notifications and archives are not returned. Before implementation, finish rejects unchecked tasks. Update MAX_LOANS to 5 and boundary assertions to 4 and 5, keeping test IDs. Complete the tasks only after implementing and testing.

```console
node .sdd/sdd.ts verify raise-loan-limit
node .sdd/sdd.ts finish raise-loan-limit
```

Both commands execute the configured real test runner and read fresh JUnit results. Finish archives and updates the living spec. Status now reports commit-and-gate, not idle. Review the diff, commit product/test/spec/archive together, then:

```console
node .sdd/sdd.ts gate --base main
node .sdd/sdd.ts evidence --base main
```

The unrelated notification spec remains unchanged. Gate is structural, while evidence verifies actual execution for the committed head. Distribution tests run this lifecycle with real OpenSpec on Windows and Ubuntu.

For a real-agent trial, follow [the evaluation protocol](../../docs/evaluation.md). Fixture tests prove the tool's contracts, not actual LLM behavior.

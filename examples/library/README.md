# Example: library lending

This intentionally small fixture starts with a working three-loan limit, an unrelated notification spec, and an unimplemented change proposing five loans. It is not a finished production application.

Copy this directory into a scratch repository. Install the SDD layer from the project root using `python install.py <scratch-directory>`. Set `product_paths` in `.sdd/settings.json` to `["src/", "tests/"]`. Initialize Git, add everything except `openspec/changes/raise-loan-limit`, commit as the baseline, and create a feature branch. Then add the change folder from this example (or keep it untracked until the feature commit).

Ask an agent: “Increase the concurrent loan limit to five and deliver the change.” The agent should resume the existing change, not create a second one. Expected discovery:

```console
python .sdd/sdd.py catalog "loan"
python .sdd/sdd.py context --change raise-loan-limit
```

The returned living spec is `openspec/specs/loan-policy/spec.md`; notification requirements and archived changes are not returned. Before implementation, finish must reject the unchecked tasks.

Change MAX_LOANS to 5; update the boundary tests to 4 and 5. Run `python -m unittest discover -s tests -v`. Only after passing, tick the two tasks and record the command, outcome and review limitations in verification.md. Run `python .sdd/sdd.py finish raise-loan-limit`, inspect the canonical and archive changes, commit the package, then run `python .sdd/sdd.py gate --base main` (use your actual baseline branch name).

The integration test in the distribution automates these steps against real OpenSpec when the pinned CLI is installed. It exercises tooling, not an actual LLM conversation. For a live agent trial, also ask it to propose an unrelated reminder change and verify that it does not load the loan spec unless necessary.

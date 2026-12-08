<!-- sdd:start -->
Business requirements live in `openspec/specs` (one folder per business capability); tests named with acceptance-criterion IDs such as `[LOAN-AC-001]` prove them. Code may change freely; the requirements and their acceptance tests are the contract.
Follow `.agents/skills/sdd/SKILL.md` before changing behavior or code, and verify every code change with `node .sdd/sdd.ts check`.
When delegating, pick the agent by the work: `designer` for screens and the design file, `analyst` for specifications, vision, architecture and ADRs, `design-reviewer` to review either; `task` is for code.
<!-- sdd:end -->

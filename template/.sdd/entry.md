<!-- sdd:start -->
## Spec-driven delivery

For every requested product behavior/code/spec change (including bug fixes and refactors), first read `.github/skills/sdd/SKILL.md`. Run `node .sdd/sdd.ts status` and follow its next action. Use `catalog`/`search`, `show` and `context` to select relevant requirements; do not read all specs or archives by default. Keep stable FR/BR/NFR/AC IDs and code/test markers. Do not report completion until product verification, review as required, `verify`, native archive via `finish`, and committed `gate` succeed. For questions or read-only investigations do not create a change. Existing product verification and safety rules apply.
<!-- sdd:end -->

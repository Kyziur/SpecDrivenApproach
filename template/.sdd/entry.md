<!-- sdd:start -->
## Spec-driven delivery

For every requested product code, behavior, or specification change (including bug fixes and refactors), first read `.github/skills/sdd/SKILL.md` and follow its lifecycle. Start with `python .sdd/sdd.py status`; use `catalog` and `context` before reading specifications. Never load the entire spec or archive tree by default. A delivery is not done until verification, native delta synchronization, archive, and the lifecycle gate succeed. For questions or read-only investigations, do not create a change. Existing product verification and safety rules still apply.
<!-- sdd:end -->

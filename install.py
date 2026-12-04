"""Copy the portable SDD layer into an existing or new product repository."""
import argparse
from pathlib import Path
import sys

TEMPLATE = Path(__file__).resolve().parent / 'template'
START = '<!-- sdd:start -->'
END = '<!-- sdd:end -->'


def install(target):
    target = target.resolve()
    pending = {}
    for source in TEMPLATE.rglob('*'):
        if not source.is_file() or '__pycache__' in source.parts or source.suffix == '.pyc':
            continue
        rel = source.relative_to(TEMPLATE).as_posix()
        if rel in ('.sdd/entry.md', '.sdd/openspec-config.yaml'):
            continue
        path = target / rel
        content = source.read_bytes()
        if path.exists():
            if rel == '.sdd/settings.json' or path.read_bytes() == content:
                continue
            raise ValueError(f'Existing file differs: {path}; review and merge manually')
        pending[path] = content
    config = target / 'openspec/config.yaml'
    if not config.exists():
        pending[config] = (TEMPLATE / '.sdd/openspec-config.yaml').read_bytes()
    entry = (TEMPLATE / '.sdd/entry.md').read_text(encoding='utf-8').strip()
    for rel in ('AGENTS.md', '.github/copilot-instructions.md'):
        path = target / rel
        old = path.read_text(encoding='utf-8') if path.exists() else ''
        if START in old or END in old:
            if old.count(START) != 1 or old.count(END) != 1 or entry not in old:
                raise ValueError(f'Existing SDD instruction block differs: {path}; review manually')
            continue
        pending[path] = (old.rstrip() + '\n\n' + entry + '\n').lstrip('\n').encode('utf-8')
    for path in pending:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(pending[path])
    for rel in ('openspec/specs', 'openspec/changes'):
        (target / rel).mkdir(parents=True, exist_ok=True)
    return len(pending)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('target', type=Path)
    try:
        print(f'Installed {install(parser.parse_args().target)} files')
    except (ValueError, OSError) as exc:
        print(exc, file=sys.stderr)
        sys.exit(1)

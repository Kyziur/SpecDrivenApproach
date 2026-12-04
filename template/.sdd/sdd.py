#!/usr/bin/env python3
"""Small policy layer over the OpenSpec CLI; does not implement delta merging."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

VERSION = '2.2.0'
ID = re.compile(r'^[a-z0-9]+(?:-[a-z0-9]+)*$')
ARCHIVE = re.compile(r'^\d{4}-\d{2}-\d{2}-(.+)$')
TASK = re.compile(r'^\s*[-*+]\s+\[([ xX])\]\s+\S', re.M)
PURPOSE = re.compile(r'^## Purpose\s*\n(.*?)(?=^## |\Z)', re.M | re.S)


class PolicyError(Exception):
    pass


def require(condition, message):
    if not condition:
        raise PolicyError(message)


def identifier(value):
    require(isinstance(value, str) and ID.fullmatch(value), f'Invalid flat kebab-case ID: {value!r}')
    return value


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'))


def settings(root):
    data = read_json(root / '.sdd/settings.json')
    require(data.get('version') == 1, 'Unsupported settings version')
    related = data.get('related', {})
    require(isinstance(related, dict), 'related must be an object')
    for key, values in related.items():
        identifier(key)
        require(isinstance(values, list), f'related.{key} must be a list')
        for value in values:
            identifier(value)
            require(value != key, f'Self-dependency: {key}')
    prefixes = data.get('product_paths', [])
    require(isinstance(prefixes, list), 'product_paths must be a list')
    for prefix in prefixes:
        require(isinstance(prefix, str) and prefix and not prefix.startswith(('/', '.'))
                and '\\' not in prefix and ':' not in prefix and '..' not in prefix.split('/'),
                f'Invalid product path: {prefix!r}')
    return data


def spec_files(base):
    if not base.exists():
        return {}
    result = {}
    for path in sorted(base.rglob('spec.md')):
        require(not path.is_symlink() and not path.parent.is_symlink(), f'Symlink not supported: {path}')
        rel = path.relative_to(base)
        require(len(rel.parts) == 2, f'v1 supports flat capability IDs only: {rel}')
        result[identifier(rel.parts[0])] = path
    return result


def live(root):
    return spec_files(root / 'openspec/specs')


def changes(root):
    base = root / 'openspec/changes'
    if not base.exists():
        return []
    return sorted(p for p in base.iterdir() if p.is_dir() and p.name != 'archive')


def counts(change):
    file = change / 'tasks.md'
    marks = TASK.findall(file.read_text(encoding='utf-8')) if file.is_file() else []
    return sum(mark.lower() == 'x' for mark in marks), len(marks)


def status(root):
    result = []
    for change in changes(root):
        identifier(change.name)
        done, total = counts(change)
        result.append({'change': change.name, 'tasks': f'{done}/{total}', 'state':
                       'draft' if not total else 'ready-to-verify' if done == total else 'incomplete'})
    return result


def catalog(root, query='', limit=30):
    words = query.casefold().split()
    hits = []
    for cap, file in live(root).items():
        match = PURPOSE.search(file.read_text(encoding='utf-8'))
        purpose = ' '.join(match.group(1).split())[:320] if match else ''
        haystack = (cap + ' ' + purpose).casefold()
        score = sum(word in haystack for word in words)
        if not words or score:
            hits.append((score, {'id': cap, 'purpose': purpose}))
    hits.sort(key=lambda hit: (-hit[0], hit[1]['id']))
    return {'matches': len(hits), 'returned': [hit[1] for hit in hits[:limit]],
            'truncated': len(hits) > limit}


def change_dir(root, name):
    path = root / 'openspec/changes' / identifier(name)
    require(name != 'archive' and path.is_dir() and not path.is_symlink(), f'Unknown active change: {name}')
    return path


def context(root, selected=(), change=None):
    specs = live(root)
    config = settings(root)
    delta = {}
    explicit = set(identifier(cap) for cap in selected)
    artifacts = []
    if change:
        path = change_dir(root, change)
        delta = spec_files(path / 'specs')
        manifest = path / 'context.json'
        if manifest.is_file():
            reads = read_json(manifest).get('read')
            require(isinstance(reads, list), 'context.json requires a read list')
            explicit.update(identifier(cap) for cap in reads)
        for name in ('proposal.md', 'design.md', 'tasks.md', 'context.json', '.openspec.yaml'):
            if (path / name).is_file():
                artifacts.append((path / name).relative_to(root).as_posix())
    require(explicit <= (specs.keys() | delta.keys()), f'Unknown capabilities: {sorted(explicit - (specs.keys() | delta.keys()))}')
    primary = explicit | delta.keys()
    require(primary or change, 'Select capability IDs or a change')
    related = {r for cap in primary for r in config.get('related', {}).get(cap, [])} - primary
    require(related <= (specs.keys() | delta.keys()), f'Unknown related capabilities: {sorted(related - (specs.keys() | delta.keys()))}')
    return {'living': [specs[cap].relative_to(root).as_posix() for cap in sorted(primary & specs.keys())],
            'deltas': [delta[cap].relative_to(root).as_posix() for cap in sorted(delta)],
            'artifacts': artifacts, 'consider_related': sorted(related),
            'new_capabilities': sorted(delta.keys() - specs.keys())}


def run(command, cwd, capture=False):
    result = subprocess.run(command, cwd=cwd, check=True, stdout=subprocess.PIPE if capture else None,
                            stderr=subprocess.PIPE if capture else None, timeout=180)
    return result.stdout if capture else None


def native(root, *args):
    executable = shutil.which('openspec') or shutil.which('openspec.cmd')
    require(executable, f'Install OpenSpec {VERSION} and put openspec on PATH')
    version = run([executable, '--version'], root, True).decode().strip()
    require(version == VERSION, f'Expected OpenSpec {VERSION}; found {version}')
    return run([executable, *args], root)


def validate_graph(root):
    ids = set(live(root))
    for change in changes(root):
        ids.update(spec_files(change / 'specs'))
    for cap, related in settings(root).get('related', {}).items():
        require(cap in ids and set(related) <= ids, f'Stale related mapping: {cap}')


def ready(change):
    done, total = counts(change)
    require(total > 0 and done == total, f'{change.name}: tasks not complete ({done}/{total})')
    for name in ('proposal.md', '.openspec.yaml', 'context.json', 'verification.md'):
        p = change / name
        require(p.is_file() and p.read_text(encoding='utf-8').strip(), f'{change.name}: missing {name}')
    reads = read_json(change / 'context.json').get('read')
    require(isinstance(reads, list), 'context.json requires a read list')
    for cap in reads:
        identifier(cap)


def finish(root, name):
    change = change_dir(root, name)
    require(len(changes(root)) == 1, 'Keep exactly one active delivery change on the branch')
    ready(change)
    context(root, change=name)
    validate_graph(root)
    native(root, 'validate', name, '--strict')
    native(root, 'archive', name, '--yes')
    require(not change.exists(), 'Archive did not remove the active change')
    require(any(p.name.endswith('-' + name) for p in (root / 'openspec/changes/archive').iterdir()),
            'Archive output missing')
    validate_graph(root)
    if live(root):
        native(root, 'validate', '--specs', '--strict')


def git(root, *args):
    return run(['git', *args], root, True)


def git_paths(root, revision, prefix):
    return [p.decode('utf-8') for p in git(root, 'ls-tree', '-r', '-z', '--name-only', revision, '--', prefix).split(b'\0') if p]


def normalize(data):
    return data.replace(b'\r\n', b'\n')


def snapshot(root):
    return {cap: normalize(path.read_bytes()) for cap, path in live(root).items()}


def base_specs(root, base):
    result = {}
    for path in git_paths(root, base, 'openspec/specs'):
        parts = path.split('/')
        if parts[-1] != 'spec.md':
            continue
        require(len(parts) == 4, f'Nested capability at base: {path}')
        result[identifier(parts[2])] = normalize(git(root, 'show', f'{base}:{path}'))
    return result


def gate(root, base):
    require(not changes(root), 'Active change on delivery PR: finish/archive it before merge')
    validate_graph(root)
    if live(root):
        native(root, 'validate', '--specs', '--strict')
    base = git(root, 'merge-base', base, 'HEAD').decode().strip()
    prior = base_specs(root, base)
    current = snapshot(root)
    archive_prefix = 'openspec/changes/archive/'
    old_paths = set(git_paths(root, base, archive_prefix))
    old_names = {p[len(archive_prefix):].split('/')[0] for p in old_paths if '/' in p[len(archive_prefix):]}
    diff = {p.decode('utf-8') for p in git(root, 'diff', '--name-only', '--no-renames', '-z', base, 'HEAD').split(b'\0') if p}
    archive_changes = {p[len(archive_prefix):].split('/')[0] for p in diff if p.startswith(archive_prefix) and '/' in p[len(archive_prefix):]}
    require(not (archive_changes & old_names), 'Existing archived changes are immutable')
    require(len(archive_changes) <= 1, 'One archived delivery change per PR')
    prefixes = set(settings(root).get('product_paths', []))
    if '.sdd/settings.json' in git_paths(root, base, '.sdd/settings.json'):
        prefixes.update(json.loads(git(root, 'show', f'{base}:.sdd/settings.json')).get('product_paths', []))
    product_edit = any(p == prefix.rstrip('/') or p.startswith(prefix.rstrip('/') + '/') for p in diff for prefix in prefixes)
    if not archive_changes:
        require(current == prior, 'Living specs changed without an archived delta')
        require(not product_edit, 'Product paths changed without an archived delivery change')
        return
    archive_name = next(iter(archive_changes))
    match = ARCHIVE.fullmatch(archive_name)
    require(match, f'Invalid archive folder: {archive_name}')
    name = identifier(match.group(1))
    source = root / archive_prefix / archive_name
    require(source.is_dir() and not source.is_symlink(), 'Archive directory missing')
    ready(source)
    # Reconstruct the exact pre-change state, then delegate merging to the pinned CLI.
    with tempfile.TemporaryDirectory(prefix='sdd-replay-') as tmp:
        replay = Path(tmp)
        (replay / 'openspec/specs').mkdir(parents=True)
        for cap, data in prior.items():
            path = replay / 'openspec/specs' / cap / 'spec.md'
            path.parent.mkdir()
            path.write_bytes(data)
        shutil.copy2(root / 'openspec/config.yaml', replay / 'openspec/config.yaml')
        target = replay / 'openspec/changes' / name
        target.parent.mkdir()
        shutil.copytree(source, target)
        native(replay, 'validate', name, '--strict')
        native(replay, 'archive', name, '--yes')
        require(snapshot(replay) == current, 'Living specs do not equal base + archived delta; rebase/reconcile and re-run archive')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=Path.cwd())
    sub = parser.add_subparsers(dest='command', required=True)
    p = sub.add_parser('catalog'); p.add_argument('query', nargs='?', default=''); p.add_argument('--limit', type=int, default=30)
    p = sub.add_parser('context'); p.add_argument('capabilities', nargs='*'); p.add_argument('--change')
    sub.add_parser('status')
    p = sub.add_parser('finish'); p.add_argument('change')
    p = sub.add_parser('gate'); p.add_argument('--base', required=True)
    args = parser.parse_args()
    root = args.root.resolve()
    try:
        settings(root)
        if args.command == 'catalog':
            require(1 <= args.limit <= 200, 'Limit must be 1..200')
            output = catalog(root, args.query, args.limit)
        elif args.command == 'context':
            output = context(root, args.capabilities, args.change)
        elif args.command == 'status':
            output = status(root)
        elif args.command == 'finish':
            finish(root, args.change); output = {'archived': args.change}
        else:
            gate(root, args.base); output = {'gate': 'passed'}
        print(json.dumps(output, indent=2, ensure_ascii=False))
    except (PolicyError, OSError, ValueError, subprocess.SubprocessError) as exc:
        print(f'SDD: {exc}', file=sys.stderr)
        if isinstance(exc, subprocess.CalledProcessError) and exc.stderr:
            print(exc.stderr.decode(errors='replace'), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())

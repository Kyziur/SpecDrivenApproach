import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


sdd = load('sdd', ROOT / 'template/.sdd/sdd.py')
installer = load('installer', ROOT / 'install.py')


class Fixture(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / 'product'
        shutil.copytree(ROOT / 'examples/library', self.root, ignore=shutil.ignore_patterns('__pycache__'))
        installer.install(self.root)
        self.change = self.root / 'openspec/changes/raise-loan-limit'
        self.spec = self.root / 'openspec/specs/loan-policy/spec.md'
        self.config = self.root / '.sdd/settings.json'
        self.config.write_text(json.dumps({'version': 1, 'product_paths': ['src/', 'tests/'], 'related': {}}), encoding='utf-8')

    def git(self, *args):
        return subprocess.check_output(['git', *args], cwd=self.root, stderr=subprocess.STDOUT).decode().strip()

    def baseline(self):
        pending = self.root.parent / 'pending'
        self.change.rename(pending)
        self.git('init', '-b', 'main')
        self.git('config', 'user.email', 'test@example.invalid')
        self.git('config', 'user.name', 'SDD tests')
        self.commit('Baseline')
        self.git('checkout', '-b', 'feature')
        pending.rename(self.change)

    def commit(self, message):
        self.git('add', '.')
        self.git('commit', '-m', message)

    def mark_ready(self):
        tasks = self.change / 'tasks.md'
        tasks.write_text(tasks.read_text(encoding='utf-8').replace('[ ]', '[x]'), encoding='utf-8')
        (self.change / 'verification.md').write_text('Test fixture verification record.\n', encoding='utf-8')

    def fake_native(self, root, *args):
        # A controlled test double only; native semantics are exercised separately.
        if args[0] == 'archive':
            name = args[1]
            source = root / 'openspec/changes' / name
            canonical = root / 'openspec/specs/loan-policy/spec.md'
            canonical.write_text(canonical.read_text(encoding='utf-8').replace('three', 'five').replace('two', 'four'), encoding='utf-8')
            target = source.parent / 'archive' / ('2026-01-01-' + name)
            target.parent.mkdir(exist_ok=True)
            source.rename(target)

    def test_installer_is_idempotent_and_preserves_settings(self):
        self.assertEqual(installer.install(self.root), 0)
        self.assertEqual(json.loads(self.config.read_text())['product_paths'], ['src/', 'tests/'])
        self.assertIn('sdd:start', (self.root / 'AGENTS.md').read_text())

    def test_installer_refuses_conflict_before_writing(self):
        target = self.root.parent / 'conflict'
        (target / '.sdd').mkdir(parents=True)
        (target / '.sdd/sdd.py').write_text('different')
        with self.assertRaises(ValueError):
            installer.install(target)
        self.assertFalse((target / 'AGENTS.md').exists())

    def test_catalog_and_context_exclude_unrelated_and_history(self):
        archive = self.root / 'openspec/changes/archive/2026-01-01-obsolete/specs/loan-policy'
        archive.mkdir(parents=True)
        (archive / 'spec.md').write_text('obsolete loan contract')
        self.assertEqual([x['id'] for x in sdd.catalog(self.root, 'loan')['returned']], ['loan-policy'])
        context = sdd.context(self.root, change='raise-loan-limit')
        self.assertEqual(context['living'], ['openspec/specs/loan-policy/spec.md'])
        self.assertEqual(len(context['deltas']), 1)
        self.assertNotIn('archive', json.dumps(context))
        self.assertNotIn('notifications', json.dumps(context))
        self.assertEqual(sdd.status(self.root)[0]['state'], 'incomplete')

    def test_neighbors_are_suggestions_until_selected(self):
        self.config.write_text(json.dumps({'version': 1, 'related': {'loan-policy': ['notifications']}}))
        context = sdd.context(self.root, ['loan-policy'])
        self.assertEqual(context['consider_related'], ['notifications'])
        self.assertEqual(len(context['living']), 1)
        self.assertEqual(len(sdd.context(self.root, ['loan-policy', 'notifications'])['living']), 2)

    def test_unknown_reference_and_traversal_fail(self):
        for value in ('missing', '../archive'):
            with self.assertRaises(sdd.PolicyError):
                sdd.context(self.root, [value])

    def test_finish_refuses_unchecked_and_empty_tasks(self):
        with patch.object(sdd, 'native') as native:
            with self.assertRaisesRegex(sdd.PolicyError, 'tasks not complete'):
                sdd.finish(self.root, self.change.name)
            (self.change / 'tasks.md').write_text('plain text')
            with self.assertRaisesRegex(sdd.PolicyError, 'tasks not complete'):
                sdd.finish(self.root, self.change.name)
            native.assert_not_called()

    def test_finish_requires_verification(self):
        self.mark_ready()
        (self.change / 'verification.md').unlink()
        with self.assertRaisesRegex(sdd.PolicyError, 'verification.md'):
            sdd.finish(self.root, self.change.name)

    def test_gate_refuses_active_change(self):
        self.baseline()
        with self.assertRaisesRegex(sdd.PolicyError, 'Active change'):
            sdd.gate(self.root, 'main')

    def test_gate_refuses_product_edit_without_archive(self):
        self.baseline()
        shutil.rmtree(self.change)
        (self.root / 'src/library.py').write_text('MAX_LOANS = 5\n')
        self.commit('Untracked behavior')
        with patch.object(sdd, 'native'):
            with self.assertRaisesRegex(sdd.PolicyError, 'Product paths changed'):
                sdd.gate(self.root, 'main')

    def test_gate_refuses_direct_living_edit(self):
        self.baseline()
        shutil.rmtree(self.change)
        self.spec.write_text(self.spec.read_text().replace('three', 'five'))
        self.commit('Direct edit')
        with patch.object(sdd, 'native'):
            with self.assertRaisesRegex(sdd.PolicyError, 'Living specs changed'):
                sdd.gate(self.root, 'main')

    def test_archive_replay_detects_drift(self):
        self.baseline()
        self.mark_ready()
        with patch.object(sdd, 'native', side_effect=self.fake_native):
            sdd.finish(self.root, self.change.name)
            self.commit('Delivered')
            sdd.gate(self.root, 'main')
            self.spec.write_text(self.spec.read_text().replace('five', 'six'))
            self.commit('Drift')
            with self.assertRaisesRegex(sdd.PolicyError, 'do not equal'):
                sdd.gate(self.root, 'main')

    def test_real_openspec_end_to_end(self):
        if not (shutil.which('openspec') or shutil.which('openspec.cmd')):
            if os.environ.get('SDD_REQUIRE_OPENSPEC') == '1':
                self.fail('OpenSpec required by CI but missing')
            self.skipTest('Pinned OpenSpec CLI not installed')
        self.baseline()
        subprocess.run([sys.executable, '-m', 'unittest', 'discover', '-s', 'tests', '-v'], cwd=self.root, check=True, env={**os.environ, 'PYTHONDONTWRITEBYTECODE': '1'})
        source = self.root / 'src/library.py'
        source.write_text(source.read_text().replace('MAX_LOANS = 3', 'MAX_LOANS = 5'))
        tests = self.root / 'tests/test_library.py'
        tests.write_text(tests.read_text().replace('can_borrow(2)', 'can_borrow(4)').replace('can_borrow(3)', 'can_borrow(5)'))
        subprocess.run([sys.executable, '-m', 'unittest', 'discover', '-s', 'tests', '-v'], cwd=self.root, check=True, env={**os.environ, 'PYTHONDONTWRITEBYTECODE': '1'})
        self.mark_ready()
        (self.change / 'verification.md').write_text('Product unittest suite passed before and after the change in the integration fixture. No independent review.\n')
        unrelated = (self.root / 'openspec/specs/notifications/spec.md').read_bytes()
        sdd.finish(self.root, self.change.name)
        self.assertIn('five active loans', self.spec.read_text())
        self.assertEqual(unrelated, (self.root / 'openspec/specs/notifications/spec.md').read_bytes())
        self.commit('Delivered loan limit')
        sdd.gate(self.root, 'main')


if __name__ == '__main__':
    unittest.main()

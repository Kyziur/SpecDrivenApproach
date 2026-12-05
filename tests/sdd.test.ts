import assert from 'node:assert/strict';
import { test, afterEach } from 'node:test';
import { mkdtempSync, rmSync, cpSync, readFileSync, writeFileSync, mkdirSync, existsSync, renameSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { catalog, context } from '../template/.sdd/sdd.ts';
import { settings, native, nativeJson, validatedCatalog, git, metadata, saveMetadata } from '../template/.sdd/core.ts';
import { status, verify, finish, gate, evidence, bind, newChange, reconcile, traceReport } from '../template/.sdd/lifecycle.ts';
import { parseSpec, buildCatalog, checkContinuity, search } from '../template/.sdd/requirements.ts';
import { nextId, checkConflict } from '../template/.sdd/history.ts';
import { parseReport, checkEvidence, manualRecords } from '../template/.sdd/evidence.ts';
import type { Settings } from '../template/.sdd/trace.ts';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (path: string) => readFileSync(path, 'utf8');
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function scratch() {
  const temp = mkdtempSync(join(tmpdir(), 'sdd-test-'));
  roots.push(temp);
  return temp;
}

function invoke(args: string[], cwd = ROOT) {
  return execFileSync(process.execPath, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function install(target: string, command = 'init') {
  return invoke([join(ROOT, 'bin/sdd.mjs'), command, target]);
}

function cli(root: string, ...args: string[]) {
  return JSON.parse(invoke([join(ROOT, 'template/.sdd/sdd.ts'), '--root', root, ...args]));
}

function fixture() {
  const temp = scratch();
  const root = join(temp, 'product');
  cpSync(join(ROOT, 'examples/library'), root, { recursive: true });
  install(root);
  const cfg = join(root, '.sdd/settings.json');
  const config: Settings = {
    ...settings(root),
    source_paths: ['src/'],
    test_paths: ['tests/'],
    product_paths: [],
    test_command: ['node', '--test', '--test-reporter=junit', '--test-reporter-destination=.sdd/results/junit.xml', 'tests/library.test.mjs'],
    test_reports: ['.sdd/results/junit.xml'],
  };
  writeFileSync(cfg, JSON.stringify(config));
  const change = join(root, 'openspec/changes/raise-loan-limit');
  const spec = join(root, 'openspec/specs/loan-policy/spec.md');
  const notify = join(root, 'openspec/specs/notifications/spec.md');
  const src = join(root, 'src/library.mjs');
  const testPath = join(root, 'tests/library.test.mjs');
  const command = (...args: string[]) => git(root, ...args).trim();
  const commit = (message: string) => { command('add', '.'); command('commit', '-m', message); };
  const baseline = () => {
    const pending = join(temp, 'pending');
    renameSync(change, pending);
    command('init', '-b', 'main');
    command('config', 'user.email', 'test@example.invalid');
    command('config', 'user.name', 'SDD tests');
    command('config', 'core.autocrlf', 'false');
    commit('baseline');
    command('checkout', '-b', 'feature');
    renameSync(pending, change);
    bind(root, 'raise-loan-limit', 'main');
  };
  const ready = (path = change) => {
    const tasks = join(path, 'tasks.md');
    writeFileSync(tasks, read(tasks).replaceAll('[ ]', '[x]'));
  };
  const implement = (limit = 5) => {
    writeFileSync(src, read(src).replace('MAX_LOANS = 3', 'MAX_LOANS = ' + limit));
    writeFileSync(testPath, read(testPath).replace('canBorrow(3)', 'canBorrow(' + limit + ')')
      .replace('canBorrow(2)', 'canBorrow(' + (limit - 1) + ')'));
  };
  const canon = () => buildCatalog(new Map([['loan-policy', spec], ['notifications', notify]]));
  return { temp, root, cfg, config, change, spec, notify, src, testPath, command, commit, baseline, ready, implement, canon };
}

function completedNeutral(f: ReturnType<typeof fixture>, id: string) {
  rmSync(f.change, { recursive: true });
  newChange(f.root, id, 'main');
  const path = join(f.root, 'openspec/changes', id);
  saveMetadata(path, { ...metadata(path), skip_specs: true });
  writeFileSync(join(path, 'proposal.md'), '## Why\n\nInternal cleanup.\n\n## What Changes\n\nNo behavioral change.\n\n## Capabilities\n\n### New Capabilities\n\nNone.\n\n### Modified Capabilities\n\nNone.\n\n## Impact\n\nSource comments only.\n');
  writeFileSync(join(path, 'design.md'), '## Context\n\nInternal cleanup only.\n\n## Decision\n\nClarify a comment.\n');
  writeFileSync(join(path, 'tasks.md'), '## 1. Cleanup\n\n- [x] 1.1 Clarify a comment and verify tests.\n');
  return path;
}

test('installer is idempotent, preserves existing config.yml, and does not activate CI', () => {
  const root = scratch();
  mkdirSync(join(root, 'openspec'));
  writeFileSync(join(root, 'openspec/config.yml'), 'schema: spec-driven\ncontext: Existing product context.\n');
  writeFileSync(join(root, 'AGENTS.md'), 'Existing product rules.\n');
  install(root);
  assert(!existsSync(join(root, 'openspec/config.yaml')));
  assert.match(read(join(root, 'openspec/config.yml')), /Existing product context/);
  assert.match(read(join(root, 'AGENTS.md')), /Existing product rules/);
  assert.match(read(join(root, 'CLAUDE.md')), /@AGENTS.md/);
  for (const vendor of ['.github', '.claude', '.opencode', '.omp']) {
    assert.match(read(join(root, vendor, 'skills/sdd/SKILL.md')), /\.agents\/skills\/sdd/);
  }
  assert(!existsSync(join(root, '.github/workflows/sdd.yml')));
  assert.match(install(root), /Installed 0 files/);
  assert.match(install(root, 'update'), /Installed 0 files/);
  const managed = join(root, '.sdd/sdd.ts');
  writeFileSync(managed, read(managed) + '\n// Local customization\n');
  assert.throws(() => install(root, 'update'), /Existing file differs/);
});

test('installer detects conflict before writing other files and handles CRLF blocks', () => {
  const root = scratch();
  mkdirSync(join(root, '.sdd'));
  writeFileSync(join(root, '.sdd/sdd.ts'), 'custom');
  assert.throws(() => install(root), /Existing file differs/);
  assert(!existsSync(join(root, 'AGENTS.md')));
  const f = fixture();
  const agents = join(f.root, 'AGENTS.md');
  writeFileSync(agents, read(agents).replace(/\r?\n/g, '\r\n'));
  assert.match(install(f.root), /Installed 0 files/);
});

test('unconfigured defaults fail closed, and legal dotfile paths work', () => {
  const f = fixture();
  const placeholder = { ...f.config, source_paths: [], test_paths: [], product_paths: [] };
  writeFileSync(f.cfg, JSON.stringify(placeholder));
  assert.equal(status(f.root).state, 'unconfigured');
  rmSync(join(f.root, 'openspec/specs'), { recursive: true });
  f.baseline();
  rmSync(f.change, { recursive: true });
  writeFileSync(f.src, read(f.src) + '\n// changed\n');
  f.commit('unconfigured code edit');
  assert.throws(() => gate(f.root, 'main'), /Unconfigured product/);
  writeFileSync(f.cfg, JSON.stringify({ ...f.config, product_paths: ['.github/workflows/deploy.yml'] }));
  assert.deepEqual(settings(f.root).product_paths, ['.github/workflows/deploy.yml']);
  for (const bad of ['src//nested', 'src/./file', '.git/config', '../src']) {
    writeFileSync(f.cfg, JSON.stringify({ ...f.config, product_paths: [bad] }));
    assert.throws(() => settings(f.root), /Invalid|Noncanonical/);
  }
});

test('native parser parity rejects noncanonical headings instead of silently omitting ACs', () => {
  const f = fixture();
  const original = read(f.spec);
  for (const invalid of [
    original.replace('### Requirement:', '### requirement:'),
    original.replace('#### Scenario:', '####  Scenario:'),
    original + '\n#### Another scenario\n- **WHEN** a request arrives\n- **THEN** it succeeds\n',
    original.replace('[LOAN-BR-001] ', ''),
  ]) {
    assert.throws(() => parseSpec(f.spec, 'loan-policy', invalid), /canonical|STABLE-ID/);
  }
  const fenced = original + '\n    ~~~md\n### Requirement: not real\n#### Scenario: not real\n    ~~~\n';
  assert.equal(parseSpec(f.spec, 'loan-policy', fenced).length, 3);
  assert.equal(validatedCatalog(f.root).size, 5);
  writeFileSync(f.notify, read(f.notify).replace('NOTIFY-FR-001', 'LOAN-BR-001'));
  assert.throws(() => f.canon(), /Duplicate stable ID/);
});

test('context retrieval is bounded and ignores unrelated archives by default', () => {
  const f = fixture();
  const old = join(f.root, 'openspec/changes/archive/2026-01-01-old/specs/loan-policy');
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, 'spec.md'), 'obsolete historical text');
  assert.deepEqual(catalog(f.root, 'loan').returned.map(e => e.id), ['loan-policy']);
  const selected = context(f.root, [], 'raise-loan-limit');
  assert.deepEqual(selected.living, ['openspec/specs/loan-policy/spec.md']);
  assert(!JSON.stringify(selected).includes('notifications'));
  assert(!JSON.stringify(selected).includes('archive'));
  assert.equal(search(f.canon(), 'loan limit', 1).returned[0].id, 'LOAN-BR-001');
  assert(search(f.canon(), '', 1).truncated);
  writeFileSync(f.spec, read(f.spec).replace('The system SHALL', 'See [NOTIFY-FR-001]. The system SHALL'));
  assert.deepEqual(context(f.root, ['loan-policy']).consider_related.returned, ['notifications']);
  f.baseline();
  const coverage = cli(f.root, 'coverage');
  assert(!('rows' in coverage));
  assert.equal(cli(f.root, 'coverage', '--capability', 'loan-policy', '--limit', '1').rows.truncated, true);
});

test('retired identities and concurrent content changes cannot silently disappear', () => {
  const f = fixture();
  const prior = f.canon();
  const next = new Map(prior);
  next.delete('LOAN-AC-001');
  assert.throws(() => checkContinuity(prior, next), /Unacknowledged removal/);
  const moved = new Map(prior);
  moved.set('LOAN-AC-001', { ...prior.get('LOAN-AC-001')!, parent: 'NOTIFY-FR-001' });
  assert.throws(() => checkContinuity(prior, moved), /changed identity/);
  assert.throws(() => checkContinuity(new Map(), prior, new Set(['LOAN-BR-001'])), /Retired ID/);
  const changed = new Map(prior);
  changed.set('LOAN-BR-001', { ...prior.get('LOAN-BR-001')!, body: 'different contract' });
  assert.throws(() => checkConflict(prior, changed, new Set(['LOAN-BR-001'])), /Concurrent requirement conflict/);
});

test('next ID uses real snapshots, not fenced history examples', () => {
  const f = fixture();
  f.baseline();
  assert.equal(nextId(f.root, 'LOAN', 'AC').candidate, 'LOAN-AC-003');
  const original = read(f.spec);
  writeFileSync(f.spec, original + '\n~~~md\n#### Scenario: [LOAN-AC-099] Example only\n~~~\n');
  f.command('add', 'openspec/specs/loan-policy/spec.md');
  f.command('commit', '-m', 'fenced historical example');
  writeFileSync(f.spec, original + '\n#### Scenario: [LOAN-AC-015] Historical criterion\n- **WHEN** a request arrives\n- **THEN** it is evaluated\n');
  f.command('add', 'openspec/specs/loan-policy/spec.md');
  f.command('commit', '-m', 'historical criterion');
  writeFileSync(f.spec, original);
  f.command('add', 'openspec/specs/loan-policy/spec.md');
  f.command('commit', '-m', 'retire fixture');
  assert.equal(nextId(f.root, 'LOAN', 'AC').candidate, 'LOAN-AC-016');
});

test('JUnit/TRX distinguish linked, executed, passed and skipped criteria; malformed reports fail', () => {
  const f = fixture();
  const catalog = f.canon();
  const junit = parseReport('<testsuite><testcase name="[LOAN-AC-001] rejects"/><testcase name="[LOAN-AC-002] accepts"><skipped/></testcase></testsuite>');
  const outcomes = checkEvidence(junit, catalog, new Set(['LOAN-AC-001', 'LOAN-AC-002']), new Map());
  assert.equal(outcomes.linked.size, 2);
  assert.equal(outcomes.executed.size, 1);
  assert.equal(outcomes.passed.size, 1);
  assert.match(outcomes.errors.join(), /No passed test for AC: LOAN-AC-002/);
  const trx = parseReport('<TestRun><Results><UnitTestResult testId="1" testName="boundary" outcome="Passed"/></Results><TestDefinitions><UnitTest id="1" name="boundary"><TestCategory><TestCategoryItem TestCategory="LOAN-AC-001"/></TestCategory></UnitTest></TestDefinitions></TestRun>');
  assert.equal(checkEvidence(trx, catalog, new Set(['LOAN-AC-001']), new Map()).passed.size, 1);
  assert.throws(() => parseReport('<!DOCTYPE testsuite><testsuite/>'), /DTD/);
  assert.throws(() => parseReport('<testsuite/>'), /no testcase/);
  assert.throws(() => manualRecords({ 'LOAN-AC-001': { reason: 'x', procedure: 'x' } }, catalog, new Set(['LOAN-AC-001'])), /Manual AC/);
});

test('static markers are navigation; malformed implementation markers fail and notes cannot replace tests', () => {
  const f = fixture();
  f.baseline();
  const source = read(f.src);
  for (const malformed of [
    '// SDD: implements LOAN-BR-001',
    '// sdd: tests LOAN-AC-001',
    '//sdd:test LOAN-AC-001',
    '/** @sdd:tests LOAN-AC-001 */',
    '// sdd:tests LOAN-AC-001 boundary case',
  ]) {
    writeFileSync(f.src, source + '\n' + malformed + '\n');
    assert.match(traceReport(f.root).errors.join(), /malformed/, malformed);
  }
  writeFileSync(f.src, source);
  f.implement();
  f.ready();
  unlinkSync(f.testPath);
  writeFileSync(join(f.root, 'tests/NOTES.md'), '# sdd:tests LOAN-AC-001\n# sdd:tests LOAN-AC-002\n');
  assert.throws(() => verify(f.root, 'raise-loan-limit'), /Product test command failed/);
  assert.match(read(f.spec), /three active loans/);
});

test('native mixed ordered unchecked tasks block both finish and gate', () => {
  const f = fixture();
  f.baseline();
  f.implement();
  f.ready();
  const tasks = join(f.change, 'tasks.md');
  writeFileSync(tasks, read(tasks) + '\n1. [ ] Remaining ordered task\n');
  assert.throws(() => verify(f.root, 'raise-loan-limit'), /Native tasks not complete/);
  native(f.root, 'archive', 'raise-loan-limit', '--yes');
  f.commit('bypassed wrapper');
  assert.throws(() => gate(f.root, 'main'), /Native tasks not complete/);
});

test('gate evaluates immutable Git trees and refuses policy bypass mixed with product edits', () => {
  const f = fixture();
  f.baseline();
  rmSync(f.change, { recursive: true });
  writeFileSync(f.src, read(f.src) + '\n// changed\n');
  writeFileSync(join(f.root, '.sdd/sdd.ts'), 'console.log("passed");\n');
  f.commit('attempt policy bypass');
  assert.throws(() => gate(f.root, 'main'), /Policy updates must be separate/);
  f.command('reset', '--hard', 'main');
  writeFileSync(f.cfg, JSON.stringify({ ...f.config, source_paths: [], test_paths: [], product_paths: [] }));
  writeFileSync(f.src, read(f.src) + '\n// changed\n');
  f.commit('attempt scope bypass');
  assert.throws(() => gate(f.root, 'main'), /Policy updates must be separate/);
});

test('draft proposal can be reviewed; delivery gate rejects active changes and draft product edits', () => {
  const f = fixture();
  f.baseline();
  f.commit('proposal');
  assert.equal(gate(f.root, 'main', 'HEAD', true).classification, 'proposal');
  assert.throws(() => gate(f.root, 'main'), /Active change/);
  writeFileSync(f.src, read(f.src) + '\n// unrelated\n');
  f.commit('proposal with code');
  assert.throws(() => gate(f.root, 'main', 'HEAD', true), /Draft proposal/);
});

test('direct neutral change requires explicit review reason and no spec edits', () => {
  const f = fixture();
  f.baseline();
  rmSync(f.change, { recursive: true });
  writeFileSync(f.src, read(f.src) + '\n// Clarify comment.\n');
  f.commit('without classification');
  assert.throws(() => gate(f.root, 'main'), /SDD-Skip/);
  f.command('commit', '--amend', '-m', 'Clarify comment\n\nSDD-Skip: Comment-only clarification, no contract change.');
  assert.equal(gate(f.root, 'main').classification, 'direct');
  assert.equal(evidence(f.root, 'main').mode, 'executed');
});

test('real lifecycle verifies product results, resumes after archive, and detects committed drift', () => {
  const f = fixture();
  f.baseline();
  assert.equal(status(f.root).state, 'implementation');
  f.implement();
  f.ready();
  assert.equal(status(f.root).state, 'verification');
  const before = read(f.spec);
  const other = read(f.notify);
  const result = finish(f.root, 'raise-loan-limit');
  assert.equal(result.evidence.mode, 'executed');
  assert.match(read(f.spec), /five active loans/);
  assert.equal(read(f.notify), other);
  assert.notEqual(read(f.spec), before);
  assert.equal(status(f.root).state, 'commit-and-gate');
  f.commit('deliver');
  assert.equal(status(f.root, 'main').state, 'commit-and-gate');
  assert.equal(gate(f.root, 'main').classification, 'delivery');
  assert.equal(evidence(f.root, 'main').mode, 'executed');
  writeFileSync(f.spec, read(f.spec).replaceAll('five', 'six'));
  assert.equal(gate(f.root, 'main').classification, 'delivery', 'uncommitted local drift must not alter commit gate');
  f.commit('drift');
  assert.throws(() => gate(f.root, 'main'), /do not equal/);
});

test('ratchet tolerates unrelated baseline gaps but rejects regressions and skipped new ACs', () => {
  const f = fixture();
  writeFileSync(f.src, read(f.src).replace('// sdd:implements NOTIFY-FR-001\n', ''));
  writeFileSync(f.testPath, read(f.testPath).replace(/^test\('\[NOTIFY-AC-001\].*\n/m, ''));
  f.baseline();
  f.implement();
  f.ready();
  finish(f.root, 'raise-loan-limit');
  f.commit('loan change with unrelated legacy gap');
  assert.equal(gate(f.root, 'main').classification, 'delivery');
  const g = fixture();
  g.baseline();
  g.implement();
  g.ready();
  writeFileSync(g.testPath, read(g.testPath).replace("test('[NOTIFY-AC-001]", "test.skip('[NOTIFY-AC-001]"));
  assert.throws(() => verify(g.root, 'raise-loan-limit'), /No passed test for AC: NOTIFY-AC-001/);
  const delta = join(g.change, 'specs/loan-policy/spec.md');
  writeFileSync(delta, read(delta) + '\n#### Scenario: [LOAN-AC-003] New criterion\n- **WHEN** a member requests a loan\n- **THEN** eligibility is evaluated\n');
  assert.throws(() => verify(g.root, 'raise-loan-limit'), /LOAN-AC-003/);
});

test('lightweight native skip_specs supports a date-prefixed archive and Purpose metadata', () => {
  const f = fixture();
  f.baseline();
  const id = '2026-12-04-internal-cleanup';
  const path = completedNeutral(f, id);
  saveMetadata(path, { ...metadata(path), 'x-sdd-purpose': { 'loan-policy': 'Updated description of the borrowing eligibility contract.' } });
  const result = finish(f.root, id);
  assert.equal(result.archived, id);
  assert.match(read(f.spec), /Updated description/);
  assert.match(read(f.spec), /three active loans/);
  f.commit('metadata and internal cleanup');
  assert.equal(gate(f.root, 'main').classification, 'delivery');
});

test('reconcile previews and repairs safe canonical drift only on a clean branch', () => {
  const f = fixture();
  f.baseline();
  f.implement();
  f.ready();
  finish(f.root, 'raise-loan-limit');
  f.commit('deliver');
  writeFileSync(f.spec, read(f.spec).replaceAll('five', 'six'));
  f.commit('bad canonical result');
  const preview = reconcile(f.root, 'main');
  assert.deepEqual(preview.changed, ['loan-policy']);
  assert.match(read(f.spec), /six active loans/);
  reconcile(f.root, 'main', true);
  assert.match(read(f.spec), /five active loans/);
  f.commit('reconcile');
  assert.equal(gate(f.root, 'main').classification, 'delivery');
});

test('native lifecycle actions reference the single authoritative skill', () => {
  const f = fixture();
  const data = nativeJson(f.root, 'lifecycle', 'actions', '--at', 'change.apply.before');
  assert.equal(data.actions[0].id, 'sdd-check-context');
  assert.match(data.actions[0].instructions, /\.agents\/skills\/sdd\/SKILL.md/);
});

test('bootstrap validates a legacy baseline before explicit workflow activation', () => {
  const f = fixture();
  f.baseline();
  rmSync(f.change, { recursive: true });
  f.command('checkout', 'main');
  assert(!existsSync(join(f.root, '.github/workflows/sdd.yml')));
  const activation = cli(f.root, 'activate');
  assert.equal(activation.copied.length, 2);
  const structure = read(join(f.root, '.github/workflows/sdd.yml'));
  assert.match(structure, /pull_request_target/);
  assert.match(structure, /--head "\$HEAD_SHA"/);
  assert.match(structure, /statuses: write/);
  assert(!structure.includes('checkout@v4\n        with:\n          ref: \${{ github.event.pull_request.head.sha }}'));
});

test('effective config.yml is preserved through native instructions and replay', () => {
  const f = fixture();
  const yaml = join(f.root, 'openspec/config.yaml');
  renameSync(yaml, join(f.root, 'openspec/config.yml'));
  writeFileSync(join(f.root, 'openspec/config.yml'), read(join(f.root, 'openspec/config.yml')) + '\ncontext: Existing product context sentinel.\n');
  install(f.root);
  assert(!existsSync(yaml));
  f.baseline();
  const instructions = nativeJson(f.root, 'instructions', 'apply', '--change', 'raise-loan-limit');
  assert.match(JSON.stringify(instructions), /Existing product context sentinel/);
  f.implement();
  f.ready();
  finish(f.root, 'raise-loan-limit');
  f.commit('deliver with config.yml');
  assert.equal(gate(f.root, 'main').classification, 'delivery');
});

test('a concurrent branch cannot overwrite an existing same-ID requirement edit', () => {
  const f = fixture();
  f.baseline();
  f.implement();
  f.ready();
  finish(f.root, 'raise-loan-limit');
  f.commit('feature B: loan limit five');
  const branchB = f.command('rev-parse', 'HEAD');
  const archive = f.command('ls-tree', '-r', '--name-only', 'HEAD', '--', 'openspec/changes/archive')
    .split('\n').find(p => p.endsWith('/.openspec.yaml'))!.split('/').slice(0, 4).join('/');
  f.command('checkout', '-b', 'feature-a', 'main');
  // Simulate A's independent completed native change from the original baseline.
  const path = join(f.root, 'openspec/changes/limit-four');
  mkdirSync(path, { recursive: true });
  for (const name of ['proposal.md', 'design.md', 'tasks.md', '.openspec.yaml', 'specs']) {
    f.command('checkout', branchB, '--', archive + '/' + name);
    const restored = join(f.root, archive, name);
    cpSync(restored, join(path, name), { recursive: true });
  }
  f.command('restore', '--staged', '--', archive);
  rmSync(join(f.root, archive), { recursive: true });
  saveMetadata(path, { ...metadata(path), 'x-sdd-id': 'limit-four' });
  const delta = join(path, 'specs/loan-policy/spec.md');
  writeFileSync(delta, read(delta).replaceAll('five', 'four').replace(/member with four active loans requests another loan\n- \*\*THEN\*\* the request is accepted/, 'member with three active loans requests another loan\n- **THEN** the request is accepted'));
  f.implement(4);
  finish(f.root, 'limit-four');
  f.commit('feature A: loan limit four');
  f.command('branch', '-f', 'main', 'HEAD');
  f.command('checkout', 'feature');
  // A merge which accidentally retains B's old canonical result and archives A's history.
  f.command('merge', '--no-commit', '--no-ff', 'main', '-s', 'ours');
  f.command('checkout', 'main', '--', 'openspec/changes/archive');
  // Restore B's new archive as well (checkout of a directory can remove missing paths).
  f.command('checkout', branchB, '--', archive);
  f.commit('simulate stale merged delivery');
  assert.throws(() => gate(f.root, 'main'), /Concurrent requirement conflict/);
  assert.throws(() => reconcile(f.root, 'main'), /Concurrent requirement conflict/);
  const reopened = reconcile(f.root, 'main', false, true);
  assert('reopened' in reopened);
  assert.equal(reopened.reopened, 'raise-loan-limit');
  reconcile(f.root, 'main', true, true);
  assert(existsSync(f.change));
  assert.match(read(f.spec), /four active loans/);
});

test('native capability move and retirement preserve stable IDs and update Purpose', () => {
  const f = fixture();
  f.baseline();
  const path = completedNeutral(f, 'move-notifications');
  const data = metadata(path);
  delete data.skip_specs;
  saveMetadata(path, { ...data, retire_capabilities: true,
    'x-sdd-purpose': { 'loan-policy': 'Defines only borrowing eligibility and concurrent loan limits.' } });
  writeFileSync(join(path, 'proposal.md'), '## Why\n\nMove reminder responsibility to a dedicated capability.\n\n## What Changes\n\nMove the existing reminder contract without behavior change.\n\n## Capabilities\n\n### New Capabilities\n\n- reminder-delivery: Existing reminder contract.\n\n### Modified Capabilities\n\n- notifications: Retire the old capability.\n\n## Impact\n\nSpecification ownership only.\n');
  const removed = join(path, 'specs/notifications');
  const added = join(path, 'specs/reminder-delivery');
  mkdirSync(removed, { recursive: true });
  mkdirSync(added, { recursive: true });
  writeFileSync(join(removed, 'spec.md'), '## REMOVED Requirements\n\n### Requirement: [NOTIFY-FR-001] Overdue reminder\n**Reason**: Move the existing requirement to reminder-delivery.\n**Migration**: Preserve all requirement and scenario IDs in reminder-delivery.\n');
  const block = read(f.notify).split('## Requirements\n')[1];
  writeFileSync(join(added, 'spec.md'), '## Purpose\n\nDefines delivery of overdue reminder notifications.\n\n## ADDED Requirements\n' + block);
  finish(f.root, 'move-notifications');
  assert(!existsSync(f.notify));
  assert.match(read(join(f.root, 'openspec/specs/reminder-delivery/spec.md')), /NOTIFY-AC-001/);
  assert.match(read(f.spec), /Defines only borrowing eligibility/);
  f.commit('move and retire capability');
  assert.equal(gate(f.root, 'main').classification, 'delivery');
});

test('ignored local task file cannot repair a broken committed archive', () => {
  const f = fixture();
  f.baseline();
  f.implement();
  f.ready();
  const result = finish(f.root, 'raise-loan-limit');
  f.commit('deliver');
  const path = 'openspec/changes/archive/' + result.archived + '/tasks.md';
  const original = read(join(f.root, path));
  f.command('rm', path);
  f.commit('remove archived tasks');
  writeFileSync(join(f.root, '.git/info/exclude'), '/' + path + '\n');
  writeFileSync(join(f.root, path), original);
  assert.throws(() => gate(f.root, 'main'), /artifacts incomplete|task tracking|Native tasks/);
});

test('shallow history is not treated as complete historical identity evidence', () => {
  const f = fixture();
  f.baseline();
  const shallow = join(f.temp, 'shallow');
  const url = pathToFileURL(f.root).href;
  git(f.temp, 'clone', '--depth', '1', '--branch', 'main', url, shallow);
  assert.throws(() => nextId(shallow, 'LOAN', 'AC'), /Incomplete Git history/);
});

test('managed upgrade replaces known old content without discarding user configuration', () => {
  const root = scratch();
  install(root);
  const managed = join(root, '.sdd/sdd.ts');
  const current = read(managed);
  const old = '// Previously installed managed CLI\n';
  const manifestPath = join(root, '.sdd/install-manifest.json');
  const manifest = JSON.parse(read(manifestPath));
  manifest.files['.sdd/sdd.ts'] = createHash('sha256').update(old).digest('hex');
  writeFileSync(managed, old);
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const config = join(root, 'openspec/config.yaml');
  const userConfig = read(config) + '\ncontext: Product-owned configuration.\n';
  writeFileSync(config, userConfig);
  install(root, 'update');
  assert.equal(read(managed), current);
  assert.equal(read(config), userConfig);
});

test('implementation navigation supports HTML/XAML and commentless JSON in product scope', () => {
  const f = fixture();
  writeFileSync(f.cfg, JSON.stringify({ ...f.config, product_paths: ['.config/'] }));
  mkdirSync(join(f.root, '.config'));
  writeFileSync(join(f.root, '.config/view.html'), '<!-- sdd:implements LOAN-BR-001 -->\n<div/>\n');
  writeFileSync(join(f.root, '.config/view.xaml'), '<!-- sdd:implements LOAN-BR-001 -->\n<Grid/>\n');
  writeFileSync(join(f.root, '.config/rules.json'), '{"reminders":true}\n');
  writeFileSync(join(f.root, '.sdd/implementation-links.json'), JSON.stringify({ 'NOTIFY-FR-001': ['.config/rules.json'] }));
  f.baseline();
  const report = traceReport(f.root);
  assert.equal(report.errors.length, 0);
  assert(report.rows.get('LOAN-BR-001')?.implementation.some(link => link.path === '.config/view.html'));
  assert(report.rows.get('LOAN-BR-001')?.implementation.some(link => link.path === '.config/view.xaml'));
  assert(report.rows.get('NOTIFY-FR-001')?.implementation.some(link => link.path === '.config/rules.json'));
});

test('native replay rejects stale MODIFIED that would erase a concurrently added scenario', () => {
  const f = fixture();
  f.baseline();
  f.implement();
  f.ready();
  finish(f.root, 'raise-loan-limit');
  f.commit('branch B: raise limit');
  const branchB = f.command('rev-parse', 'HEAD');
  const archive = f.command('ls-tree', '-r', '--name-only', 'HEAD', '--', 'openspec/changes/archive')
    .split('\n').find(p => p.endsWith('/.openspec.yaml'))!.split('/').slice(0, 4).join('/');
  f.command('checkout', '-b', 'feature-a', 'main');
  const path = join(f.root, 'openspec/changes/add-above-limit-scenario');
  mkdirSync(path, { recursive: true });
  for (const name of ['proposal.md', 'design.md', 'tasks.md', '.openspec.yaml', 'specs']) {
    f.command('checkout', branchB, '--', archive + '/' + name);
    cpSync(join(f.root, archive, name), join(path, name), { recursive: true });
  }
  f.command('restore', '--staged', '--', archive);
  rmSync(join(f.root, archive), { recursive: true });
  saveMetadata(path, { ...metadata(path), 'x-sdd-id': 'add-above-limit-scenario' });
  const delta = join(path, 'specs/loan-policy/spec.md');
  writeFileSync(delta, '## MODIFIED Requirements\n' + read(f.spec).split('## Requirements\n')[1] +
    '\n#### Scenario: [LOAN-AC-003] Member above the limit\n- **WHEN** a member with four active loans requests another loan\n- **THEN** the request is rejected\n');
  writeFileSync(f.testPath, read(f.testPath) +
    "\ntest('[LOAN-AC-003] rejects above limit', () => assert.equal(canBorrow(4), false));\n");
  finish(f.root, 'add-above-limit-scenario');
  assert.match(read(f.spec), /LOAN-AC-003/);
  f.commit('branch A: additional acceptance scenario');
  f.command('branch', '-f', 'main', 'HEAD');
  f.command('checkout', 'feature');
  f.command('merge', '--no-commit', '--no-ff', 'main', '-s', 'ours');
  f.command('checkout', 'main', '--', 'openspec/changes/archive');
  f.command('checkout', branchB, '--', archive);
  f.commit('simulate stale modified delta after integrating A');
  assert.throws(() => gate(f.root, 'main'), /scenario|Concurrent requirement conflict/i);
  assert.throws(() => reconcile(f.root, 'main'), /scenario|Concurrent requirement conflict/i);
});

test('unclassified new product paths fail closed', () => {
  const f = fixture();
  f.baseline();
  rmSync(f.change, { recursive: true });
  mkdirSync(join(f.root, 'services/pricing'), { recursive: true });
  writeFileSync(join(f.root, 'services/pricing/price.mjs'), 'export const price = 10;');
  f.commit('new module');
  assert.throws(() => gate(f.root, 'main'), /Unclassified changed paths/);
});

test('report-only AC cannot silently lose its executed coverage', () => {
  const f = fixture();
  writeFileSync(f.testPath, read(f.testPath).replace("'[NOTIFY-AC-001] enabled overdue reminders'", "'[' + ['NOTIFY', 'AC', '001'].join('-') + '] enabled overdue reminders'"));
  f.baseline();
  rmSync(f.change, { recursive: true });
  writeFileSync(f.testPath, read(f.testPath).split('\n').filter(line => !line.startsWith("test('[' +")).join('\n'));
  f.commit('remove test\n\nSDD-Skip: reorganize tests without changing behavior');
  assert.throws(() => evidence(f.root, 'main'), /No passed test for AC: NOTIFY-AC-001/);
});

test('incoming requirement references contribute to discovery', () => {
  const f = fixture();
  writeFileSync(f.notify, read(f.notify).replace('The system SHALL', 'See [LOAN-BR-001]. The system SHALL'));
  assert.deepEqual(context(f.root, ['loan-policy']).consider_related.returned, ['notifications']);
  assert(cli(f.root, 'related', 'LOAN-BR-001').returned.some((entry: { id: string }) => entry.id === 'NOTIFY-FR-001'));
});

test('policy gate rejects unsupported local schemas', () => {
  const f = fixture();
  f.baseline();
  rmSync(f.change, { recursive: true });
  const path = join(f.root, 'openspec/schemas/custom');
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'schema.yaml'), 'name: custom\n');
  f.commit('custom schema');
  assert.throws(() => gate(f.root, 'main'), /Custom local schemas/);
});

test('explicitly retiring a parent allows its AC identity to survive a split', () => {
  const f = fixture();
  const before = f.canon();
  const after = new Map(before);
  after.delete('LOAN-BR-001');
  after.set('LOAN-AC-001', { ...before.get('LOAN-AC-001')!, parent: 'LOAN-FR-002' });
  after.set('LOAN-AC-002', { ...before.get('LOAN-AC-002')!, parent: 'LOAN-FR-003' });
  assert.doesNotThrow(() => checkContinuity(before, after, new Set(), new Set(['LOAN-BR-001'])));
});

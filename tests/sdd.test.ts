import assert from 'node:assert/strict';
import { test, afterEach } from 'node:test';
import { mkdtempSync, rmSync, cpSync, readFileSync, writeFileSync, mkdirSync, existsSync, renameSync, unlinkSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { git, metadata, saveMetadata, catalogOf } from '../template/.sdd/core.ts';
import { checkCommand, finish, gaps, newChange, rebase, status, ci, examplesCommand } from '../template/.sdd/lifecycle.ts';
import { find, show, validate, ids as livingIds } from '../template/.sdd/sdd.ts';
import { specDiff } from '../template/.sdd/specdiff.ts';
import { parseSpec, buildCatalog, checkContinuity, sameRequirements } from '../template/.sdd/requirements.ts';
import { nextId } from '../template/.sdd/history.ts';
import { parseReport, evaluate } from '../template/.sdd/evidence.ts';
import { parse as parseYaml } from 'yaml';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TEMPLATE = join(ROOT, 'template');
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
function templatePaths(directory = TEMPLATE, prefix = ''): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory()
      ? (entry.name === 'node_modules' ? [] : templatePaths(join(directory, entry.name), path))
      : [path];
  });
}

function install(target: string, command = 'init', bin = join(ROOT, 'bin/sdd.mjs')) {
  return execFileSync(process.execPath, [bin, command, target], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
function isolatedInstaller() {
  const temp = scratch();
  const sda = join(temp, 'sda');
  mkdirSync(sda);
  cpSync(join(ROOT, 'package.json'), join(sda, 'package.json'));
  cpSync(join(ROOT, 'bin'), join(sda, 'bin'), { recursive: true });
  cpSync(TEMPLATE, join(sda, 'template'), { recursive: true });
  return { bin: join(sda, 'bin/sdd.mjs'), template: join(sda, 'template') };
}

const PRODUCT_VALUES = {
  product: 'library',
  daemon: 'library-daemon',
  repositoryName: 'library',
  githubConnection: 'github-app',
  repository: 'owner/library',
};

function configureTrigger(text: string, values = PRODUCT_VALUES) {
  return text.replaceAll('REPLACE_PRODUCT', values.product)
    .replaceAll('REPLACE_DAEMON', values.daemon)
    .replaceAll('REPLACE_REPOSITORY_NAME', values.repositoryName)
    .replaceAll('REPLACE_GITHUB_CONNECTION', values.githubConnection)
    .replaceAll('REPLACE_REPOSITORY', values.repository);
}

const TEST_COMMAND = ['node', '--test', '--test-reporter=junit', '--test-reporter-destination=.sdd/results/junit.xml', 'tests/library.test.mjs'];

type Options = { testCommand?: string[]; settings?: Record<string, unknown>; prepare?: (root: string) => void };

/** The library example on `main`, with its prepared change waiting on a `feature` branch. */
function fixture(options: Options = {}) {
  const temp = scratch();
  const root = join(temp, 'product');
  cpSync(join(ROOT, 'examples/library'), root, { recursive: true });
  install(root);
  writeFileSync(join(root, '.sdd/settings.json'), JSON.stringify({
    version: 4, base_branch: 'main', test_command: options.testCommand ?? TEST_COMMAND, test_timeout_minutes: 5, acceptance_paths: [],
    ...options.settings,
  }));
  options.prepare?.(root);
  const change = join(root, 'openspec/changes/raise-loan-limit');
  const spec = join(root, 'openspec/specs/loan-policy/spec.md');
  const src = join(root, 'src/library.mjs');
  const tests = join(root, 'tests/library.test.mjs');
  const command = (...args: string[]) => git(root, ...args).trim();
  const commit = (message: string) => { command('add', '-A'); command('commit', '-q', '-m', message); };
  const pending = join(temp, 'pending');
  renameSync(change, pending);
  command('init', '-q', '-b', 'main');
  command('config', 'user.email', 'test@example.invalid');
  command('config', 'user.name', 'SDD tests');
  command('config', 'core.autocrlf', 'false');
  commit('baseline');
  command('checkout', '-q', '-b', 'feature');
  const restoreChange = () => {
    renameSync(pending, change);
    saveMetadata(change, { ...metadata(change), 'x-sdd-base': command('rev-parse', 'main') });
  };
  const implement = (limit = 5) => {
    writeFileSync(src, read(src).replace('MAX_LOANS = 3', 'MAX_LOANS = ' + limit));
    writeFileSync(tests, read(tests).replace('canBorrow(3)', 'canBorrow(' + limit + ')').replace('canBorrow(2)', 'canBorrow(' + (limit - 1) + ')'));
  };
  const tick = () => writeFileSync(join(change, 'tasks.md'), read(join(change, 'tasks.md')).replaceAll('[ ]', '[x]'));
  return { temp, root, change, spec, src, tests, command, commit, restoreChange, implement, tick };
}

const ids = (list?: { items: { id: string }[] }) => (list?.items ?? []).map(x => x.id);

function writeSpecDelta(root: string, change: string, source: string) {
  const path = join(root, `openspec/changes/${change}/specs/loan-policy/spec.md`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source);
  return path;
}

/** A rule that existed before SDD tests were written: legacy, untested. */
function legacyRule(root: string, extra = '') {
  const spec = join(root, 'openspec/specs/loan-policy/spec.md');
  writeFileSync(spec, read(spec).replace('## Requirements\n', '## Requirements\n\n### Requirement: [LOAN-BR-002] Suspension\nThe system SHALL refuse loans to suspended members' + extra + '.\n\n#### Scenario: [LOAN-AC-003] Suspended member\n- **WHEN** a suspended member borrows\n- **THEN** the loan is refused\n'));
}

/* ---------- installation ---------- */

test('install creates every managed role skill copy and user-owned templates; repeat is a no-op', () => {
  const root = scratch();
  const paths = templatePaths();
  writeFileSync(join(root, 'AGENTS.md'), 'Existing product rules.\n');
  const initial = install(root);
  assert.match(initial, /Manual:[\s\S]*\.paseo\/triggers\/sdd-deliver\.yml/);
  assert.match(read(join(root, 'AGENTS.md')), /Existing product rules[\s\S]*openspec\/specs/);
  assert.match(read(join(root, 'CLAUDE.md')), /@AGENTS\.md/);
  const manifest = JSON.parse(read(join(root, '.sdd/install-manifest.json')));
  const skills = paths.filter(path => /^\.agents\/skills\/[^/]+\/SKILL\.md$/.test(path));
  assert.ok(skills.length > 0, 'template should include role skills');
  for (const path of skills) {
    const claudePath = path.replace('.agents/skills/', '.claude/skills/');
    assert.equal(read(join(root, claudePath)), read(join(root, path)));
    assert.ok(manifest.files[path], path + ' should be managed');
    assert.ok(manifest.files[claudePath], claudePath + ' should be managed');
  }
  // Harnesses load a skill only when its frontmatter is valid YAML with a name and description.
  for (const path of skills) {
    const frontmatter = parseYaml(read(join(root, path)).split(/^---$/m)[1]) as { name?: unknown; description?: unknown };
    assert.equal(frontmatter.name, path.split('/')[2], path);
    assert.equal(typeof frontmatter.description, 'string', path);
  }
  // OMP discovers an agent only with valid frontmatter; the helper agents must name a model role, not a model.
  const agents = paths.filter(path => /^\.omp\/agents\/[^/]+\.md$/.test(path));
  assert.ok(agents.length > 0, 'template should include helper agents');
  for (const path of agents) {
    const frontmatter = parseYaml(read(join(root, path)).split(/^---$/m)[1]) as { name?: unknown; description?: unknown; model?: unknown };
    assert.equal(frontmatter.name, path.split('/')[2].replace(/\.md$/, ''), path);
    assert.equal(typeof frontmatter.description, 'string', path);
    assert.match(String(frontmatter.model), /^@[a-z]+$/, path);
  }
  const userOwned = paths.filter(path => path === '.sdd/factory.json'
    || path === '.github/workflows/sdd-factory-image.yml'
    || path.startsWith('.paseo/triggers/') || path.startsWith('.omp/agents/') || path.startsWith('docs/'));
  assert.ok(userOwned.length > 0, 'template should include user-owned factory or documentation files');
  for (const path of userOwned) {
    assert.equal(read(join(root, path)), read(join(TEMPLATE, path)));
    assert.equal(manifest.files[path], undefined, path + ' should not be managed');
  }
  assert.match(read(join(root, '.gitignore')), /^\/\.paseo\/factory\/\.env$/m);
  assert(existsSync(join(root, '.github/workflows/sdd-factory-image.yml')));
  for (const absent of ['.github/skills', '.sdd/trace.ts']) assert(!existsSync(join(root, absent)));
  assert.equal(JSON.parse(read(join(root, '.sdd/settings.json'))).version, 4);
  const repeat = install(root);
  assert.match(repeat, /0 files written/);
  assert.match(repeat, new RegExp(`^SDD ${manifest.sdaVersion}$`, 'm'));
  writeFileSync(join(root, '.sdd/sdd.ts'), read(join(root, '.sdd/sdd.ts')) + '\n// local edit\n');
  assert.throws(() => install(root), /Existing file differs/);
  assert.throws(() => install(root, 'update'), /Existing file differs/);
});

test('user-owned files survive init and update; update recreates a deleted file', () => {
  const root = scratch();
  const rel = '.github/workflows/sdd-factory-image.yml';
  const source = join(TEMPLATE, rel);
  assert.ok(existsSync(source), 'template should include the factory image workflow');
  const original = read(source);
  install(root);
  const destination = join(root, rel);
  const manifest = JSON.parse(read(join(root, '.sdd/install-manifest.json')));
  assert.equal(manifest.sdaVersion, JSON.parse(read(join(ROOT, 'package.json'))).version);
  assert.equal(manifest.files[rel], undefined);
  assert.ok(manifest.owned[rel], 'the created user-owned file is tracked');
  writeFileSync(destination, '{"team":"local"}\n');
  install(root, 'update');
  install(root);
  assert.equal(read(destination), '{"team":"local"}\n');
  unlinkSync(destination);
  install(root, 'update');
  assert.equal(read(destination), original);
});

test('factory settings template changes are reported but never applied', () => {
  const { bin, template } = isolatedInstaller();
  const root = scratch();
  install(root, 'init', bin);
  const rel = '.sdd/factory.json';
  const original = read(join(root, rel));
  const source = join(template, rel);
  writeFileSync(source, read(source) + '\nTemplate change\n');
  const output = install(root, 'update', bin);
  assert.equal(read(join(root, rel)), original);
  assert.match(output, /Manual:[\s\S]*\.sdd\/factory\.json/);
});
test('installer updates unedited user-owned templates and reports edited ones', () => {
  const { bin, template } = isolatedInstaller();
  const root = scratch();
  install(root, 'init', bin);
  const designer = '.omp/agents/designer.md';
  const pullRequest = '.github/pull_request_template.md';
  const edited = join(root, pullRequest);
  writeFileSync(edited, read(edited) + '\nLocal section\n');
  const designerSource = join(template, designer);
  writeFileSync(designerSource, read(designerSource) + '\nTemplate improvement\n');
  const pullRequestSource = join(template, pullRequest);
  writeFileSync(pullRequestSource, read(pullRequestSource) + '\nTemplate improvement\n');
  const output = install(root, 'update', bin);
  assert.equal(read(join(root, designer)), read(designerSource));
  assert.match(read(edited), /Local section/);
  assert.doesNotMatch(read(edited), /Template improvement/);
  assert.match(output, /Updated:[\s\S]*\.omp\/agents\/designer\.md/);
  assert.match(output, /Manual:[\s\S]*\.github\/pull_request_template\.md/);
});

test('installer updates legacy user-owned files with a known release digest', () => {
  const { bin, template } = isolatedInstaller();
  const root = scratch();
  install(root, 'init', bin);
  const rel = '.omp/agents/designer.md';
  const old = execFileSync('git', ['show', `v0.6.1:template/${rel}`], { cwd: ROOT, encoding: 'utf8' });
  writeFileSync(join(root, rel), old);
  const manifestPath = join(root, '.sdd/install-manifest.json');
  const manifest = JSON.parse(read(manifestPath));
  delete manifest.owned;
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  const source = join(template, rel);
  writeFileSync(source, read(source) + '\nReleased template improvement\n');
  const output = install(root, 'update', bin);
  assert.equal(read(join(root, rel)), read(source));
  assert.match(output, /Updated:[\s\S]*\.omp\/agents\/designer\.md/);
});

test('installer recognizes a known release for managed files despite a stale manifest digest', () => {
  const { bin, template } = isolatedInstaller();
  const root = scratch();
  install(root, 'init', bin);
  const rel = '.sdd/sdd.ts';
  const old = execFileSync('git', ['show', `v0.6.1:template/${rel}`], { cwd: ROOT, encoding: 'utf8' });
  writeFileSync(join(root, rel), old);
  const manifestPath = join(root, '.sdd/install-manifest.json');
  const manifest = JSON.parse(read(manifestPath));
  manifest.files[rel] = '0'.repeat(64);
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  const source = join(template, rel);
  writeFileSync(source, read(source) + '\nReleased template improvement\n');
  install(root, 'update', bin);
  assert.equal(read(join(root, rel)), read(source));
});

test('installer fills and updates triggers with agreed sibling product values', () => {
  const { bin, template } = isolatedInstaller();
  const root = scratch();
  install(root, 'init', bin);
  const triggerDir = join(root, '.paseo/triggers');
  for (const role of ['deliver', 'review', 'dispatch']) {
    const path = join(triggerDir, `sdd-${role}.yml`);
    writeFileSync(path, configureTrigger(read(path)));
  }
  const plan = join(triggerDir, 'sdd-plan.yml');
  rmSync(plan);
  const createdOutput = install(root, 'update', bin);
  const createdPlan = read(plan);
  assert.match(createdOutput, /Created:[\s\S]*\.paseo\/triggers\/sdd-plan\.yml/);
  assert.doesNotMatch(createdPlan, /(?:name: sdd-REPLACE_PRODUCT|daemon: REPLACE_DAEMON|cwd: \/workspace\/REPLACE_REPOSITORY_NAME|connection: REPLACE_GITHUB_CONNECTION|repositories: \[REPLACE_REPOSITORY\])/);
  assert.match(createdPlan, /name: sdd-library-plan/);
  assert.match(createdPlan, /daemon: library-daemon/);
  assert.match(createdPlan, /cwd: \/workspace\/library/);
  assert.match(createdPlan, /connection: github-app/);
  assert.match(createdPlan, /repositories: \[owner\/library\]/);
  const source = join(template, '.paseo/triggers/sdd-plan.yml');
  writeFileSync(source, read(source) + '    Template improvement.\n');
  const updatedOutput = install(root, 'update', bin);
  assert.match(read(plan), /Template improvement\./);
  assert.match(read(plan), /name: sdd-library-plan/);
  assert.match(read(plan), /daemon: library-daemon/);
  assert.match(read(plan), /repositories: \[owner\/library\]/);
  assert.match(updatedOutput, /Updated:[\s\S]*\.paseo\/triggers\/sdd-plan\.yml/);
  assert.match(updatedOutput, /after merging, run node \.sdd\/factory\.ts upgrade/);
});

test('installer leaves new triggers unresolved and reports conflicting sibling values', () => {
  const { bin } = isolatedInstaller();
  const root = scratch();
  install(root, 'init', bin);
  const triggerDir = join(root, '.paseo/triggers');
  for (const role of ['deliver', 'review']) {
    const values = role === 'deliver' ? PRODUCT_VALUES : { ...PRODUCT_VALUES, product: 'another-product' };
    const path = join(triggerDir, `sdd-${role}.yml`);
    writeFileSync(path, configureTrigger(read(path), values));
  }
  const plan = join(triggerDir, 'sdd-plan.yml');
  rmSync(plan);
  const output = install(root, 'update', bin);
  assert.match(read(plan), /REPLACE_PRODUCT/);
  assert.match(read(plan), /REPLACE_DAEMON/);
  assert.match(output, /Manual:[\s\S]*\.paseo\/triggers\/sdd-plan\.yml/);
});

test('init skips .env files beside template examples', () => {
  const templateRoot = join(ROOT, 'template');
  const fixture = mkdtempSync(join(templateRoot, '.sdd-test-env-'));
  const rel = relative(templateRoot, fixture).replaceAll('\\', '/');
  try {
    writeFileSync(join(fixture, '.env.example'), 'EXAMPLE=value\n');
    writeFileSync(join(fixture, '.env'), 'LOCAL_SECRET=value\n');
    const root = scratch();
    install(root);
    assert(!existsSync(join(root, rel, '.env')));
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test('update migrates a real v0.3 installation and keeps user edits', () => {
  const temp = scratch();
  const old = join(temp, 'v03');
  mkdirSync(old);
  execFileSync('git', ['-C', ROOT, 'archive', '-o', join(temp, 'v03.tar'), '77de1dd', 'bin', 'template']);
  execFileSync('tar', ['-xf', join(temp, 'v03.tar'), '-C', old]);
  const root = join(temp, 'product');
  mkdirSync(root);
  install(root, 'init', join(old, 'bin/sdd.mjs'));
  const settings = JSON.parse(read(join(root, '.sdd/settings.json')));
  writeFileSync(join(root, '.sdd/settings.json'), JSON.stringify({ ...settings, test_command: TEST_COMMAND, test_reports: ['.sdd/results/junit.xml'], test_paths: ['tests/'] }));
  mkdirSync(join(root, '.github/workflows'), { recursive: true });
  for (const name of ['sdd.yml', 'sdd-evidence.yml']) cpSync(join(root, '.sdd/workflows', name), join(root, '.github/workflows', name));
  writeFileSync(join(root, '.opencode/skills/sdd/SKILL.md'), 'customized by the team\n');
  install(root, 'update');
  const migrated = JSON.parse(read(join(root, '.sdd/settings.json')));
  assert.equal(migrated.version, 4);
  assert.deepEqual(migrated.test_command, TEST_COMMAND);
  assert.deepEqual(migrated.acceptance_paths, ['tests/']);
  for (const gone of ['.sdd/trace.ts', '.sdd/workflows/sdd.yml', '.github/workflows/sdd-evidence.yml', '.github/skills/sdd/SKILL.md']) {
    assert(!existsSync(join(root, gone)), gone + ' should be removed');
  }
  assert.match(read(join(root, '.github/workflows/sdd.yml')), /pull_request:/);
  assert.doesNotMatch(read(join(root, '.github/workflows/sdd.yml')), /pull_request_target/);
  assert.equal(read(join(root, '.opencode/skills/sdd/SKILL.md')), 'customized by the team\n');
  assert(!existsSync(join(root, '.github/copilot-instructions.md')) || !read(join(root, '.github/copilot-instructions.md')).includes('sdd:start'));
});

/* ---------- specs, reports, identities ---------- */

test('manual criteria live in the spec; Purpose edits are not requirement changes', () => {
  const source = '# Lending\n\n## Purpose\n\nLending rules.\n\n## Requirements\n\n### Requirement: [LEND-BR-001] Signed contract\nThe system SHALL require a signed contract.\n\n#### Scenario: [LEND-AC-001] Contract signed on paper\n- **WHEN** a member signs on paper\n- **THEN** the branch archives the contract\n- **MANUAL**: branch manager checks the paper archive monthly\n';
  const entries = parseSpec('lending/spec.md', 'lending', source);
  assert.match(entries[1].manual!, /branch manager/);
  const a = new Map(entries.map(e => [e.id, e]));
  const b = new Map(parseSpec('lending/spec.md', 'lending', source.replace('Lending rules.', 'How lending works.')).map(e => [e.id, e]));
  assert.deepEqual(sameRequirements(a, b), []);
  const c = new Map(parseSpec('lending/spec.md', 'lending', source.replace('signed contract.', 'signed contract and ID.')).map(e => [e.id, e]));
  assert.deepEqual(sameRequirements(a, c), ['LEND-BR-001']);
});

test('reports give one verdict per criterion: failed beats passed, unknown IDs are reported', () => {
  const f = fixture();
  const catalog = catalogOf(f.root);
  const junit = parseReport('<testsuite><testcase name="[LOAN-AC-001] at limit"/><testcase name="[LOAN-AC-001] again"><failure/></testcase>' +
    '<testcase name="[LOAN-AC-002] below"><skipped/></testcase><testcase name="[LOAN-AC-777] typo"/><testcase name="[LOAN-AC-900] next"/></testsuite>');
  const result = evaluate(junit, catalog, new Set(['LOAN-AC-900']));
  assert.equal(result.verdicts.get('LOAN-AC-001'), 'failed');
  assert.equal(result.verdicts.get('LOAN-AC-002'), 'skipped');
  assert.equal(result.verdicts.get('NOTIFY-AC-001'), 'missing');
  assert.deepEqual(result.unknown, ['LOAN-AC-777']);
  assert.deepEqual(result.pending, ['LOAN-AC-900']);
  const trx = parseReport('<TestRun><Results><UnitTestResult testId="1" testName="boundary" outcome="Passed"/></Results><TestDefinitions><UnitTest id="1" name="boundary"><TestCategory><TestCategoryItem TestCategory="LOAN-AC-001"/></TestCategory></UnitTest></TestDefinitions></TestRun>');
  assert.equal(evaluate(trx, catalog, new Set()).verdicts.get('LOAN-AC-001'), 'passed');
  assert.throws(() => parseReport('<!DOCTYPE testsuite><testsuite/>'), /DTD/);
});

test('identities: removal needs REMOVED, retired IDs cannot return, next-id reads history', () => {
  const f = fixture();
  const before = catalogOf(f.root);
  const after = new Map(before);
  after.delete('LOAN-AC-002');
  assert.throws(() => checkContinuity(before, after), /Unacknowledged removal of stable ID: LOAN-AC-002/);
  assert.throws(() => checkContinuity(new Map(), before, new Set(['LOAN-BR-001'])), /Retired ID/);
  const original = read(f.spec);
  writeFileSync(f.spec, original + '\n#### Scenario: [LOAN-AC-015] Historical criterion\n- **WHEN** a request arrives\n- **THEN** it is evaluated\n');
  f.commit('historical criterion');
  writeFileSync(f.spec, original);
  f.commit('retire it');
  assert.equal(nextId(f.root, 'LOAN', 'AC').candidate, 'LOAN-AC-016');
});

/* ---------- code-only work: the business contract stays, the code may go ---------- */

test('rewrite from scratch: delete the implementation, keep acceptance tests, check lists the business rules to meet', () => {
  const f = fixture();
  assert.equal(checkCommand(f.root).result.result, 'pass');
  unlinkSync(f.src);
  const broken = checkCommand(f.root).result;
  assert.equal(broken.result, 'fail');
  assert.deepEqual(ids(broken.failing).sort(), ['LOAN-AC-001', 'LOAN-AC-002', 'NOTIFY-AC-001']);
  const first = broken.failing!.items.find(x => x.id === 'LOAN-AC-001')!;
  assert.equal(first.capability, 'loan-policy');
  assert.match(first.requirement!, /LOAN-BR-001 Concurrent loan limit/);
  writeFileSync(f.src, [
    'const limits = { concurrentLoans: 3 };',
    'export const canBorrow = active => active < limits.concurrentLoans;',
    'export const shouldSendReminder = (enabled, overdue) => Boolean(enabled && overdue);',
  ].join('\n') + '\n');
  assert.equal(checkCommand(f.root).result.result, 'pass');
  f.commit('rewritten from scratch');
  assert.equal(ci(f.root, 'main').result, 'pass');
});

test('code-only work cannot silently drop an acceptance test; untested criteria are only reported', () => {
  const f = fixture();
  writeFileSync(f.tests, read(f.tests).replace(/^test\('\[NOTIFY-AC-001\].*$/m, ''));
  const result = checkCommand(f.root).result;
  assert.equal(result.result, 'fail');
  assert.deepEqual(ids(result.failing), ['NOTIFY-AC-001']);
  f.commit('drop a test');
  assert.throws(() => ci(f.root, 'main'), /NOTIFY-AC-001/);
  const report = ci(f.root, 'main', true);
  assert.equal(report.result, 'fail');

  const g = fixture({ prepare: root => legacyRule(root) });
  const untested = checkCommand(g.root).result;
  assert.equal(untested.result, 'pass');
  assert.deepEqual(ids(untested.untested), ['LOAN-AC-003']);
  assert.equal(checkCommand(g.root, undefined, { all: true }).result.result, 'fail');
});

/* ---------- business change: new rule, tests, archive ---------- */

test('business change: a changed criterion needs a changed test, then finish archives into living specs', () => {
  const f = fixture();
  f.restoreChange();
  assert.equal(status(f.root).activeChanges[0].stage, 'implement');
  const early = checkCommand(f.root, 'raise-loan-limit').result;
  assert.match(JSON.stringify(early.reviewHints), /LOAN-AC-001 wording changed but no test block naming it changed/);
  assert.throws(() => finish(f.root, 'raise-loan-limit'), /tasks not complete/);
  f.implement();
  f.tick();
  assert.equal(checkCommand(f.root, 'raise-loan-limit').result.result, 'pass');
  const done = finish(f.root, 'raise-loan-limit');
  assert.equal(done.archived, 'raise-loan-limit');
  assert.match(read(f.spec), /five active loans/);
  assert.equal(status(f.root).uncommittedDelivery, true);
  f.commit('deliver raise-loan-limit');
  const summary = join(f.temp, 'summary.md');
  process.env.GITHUB_STEP_SUMMARY = summary;
  try {
    const result = ci(f.root, 'main');
    assert.equal(result.result, 'pass');
    assert.match(result.classification, /business change raise-loan-limit/);
  } finally {
    delete process.env.GITHUB_STEP_SUMMARY;
  }
  assert.match(read(summary), /Changed business requirements[\s\S]*LOAN-BR-001/);
  writeFileSync(f.spec, read(f.spec).replaceAll('five', 'six'));
  f.commit('edit the rule without a change');
  assert.throws(() => ci(f.root, 'main'), /do not match base \+ archived change/);
});

test('ci uses base-owned settings, accepts proposals and Purpose edits, rejects direct rule edits', () => {
  const f = fixture();
  writeFileSync(join(f.root, '.sdd/settings.json'), JSON.stringify({ version: 4, test_command: ['node', '-e', '0'] }));
  writeFileSync(f.tests, read(f.tests).replace('canBorrow(3), false', 'canBorrow(3), true'));
  f.commit('weaken the check and break a rule');
  assert.throws(() => ci(f.root, 'main'), /LOAN-AC-001/);

  const g = fixture();
  g.restoreChange();
  g.commit('proposal only');
  const proposal = ci(g.root, 'main');
  assert.equal(proposal.result, 'pass');
  assert.match(proposal.classification, /proposal raise-loan-limit/);

  const h = fixture();
  writeFileSync(h.spec, read(h.spec).replace('Defines concurrent book loan limits', 'Describes how many books a member may borrow'));
  h.commit('clarify purpose');
  assert.equal(ci(h.root, 'main').result, 'pass');
  writeFileSync(h.spec, read(h.spec).replace('three active loans.', 'four active loans.'));
  h.commit('change the rule directly');
  assert.throws(() => ci(h.root, 'main'), /Business requirements changed without an OpenSpec change/);

  const k = fixture();
  writeFileSync(k.src, read(k.src) + '\n// clarified\n');
  k.commit('code-only work');
  k.command('checkout', '-q', 'main');
  writeFileSync(join(k.root, 'README.md'), 'main moved on\n');
  k.commit('unrelated work on main');
  k.command('checkout', '-q', 'feature');
  const behind = ci(k.root, 'main');
  assert.equal(behind.result, 'pass');
  assert.match(String(behind.notes), /behind the base branch/);
});

test('manual criteria are not test-required and are listed for reviewers', () => {
  const f = fixture();
  f.restoreChange();
  const delta = join(f.change, 'specs/loan-policy/spec.md');
  writeFileSync(delta, read(delta).replace('- **THEN** the request is rejected', '- **THEN** the request is rejected\n- **MANUAL**: librarian confirms the refusal letter wording'));
  writeFileSync(f.tests, read(f.tests).replace(/^test\('\[LOAN-AC-001\].*$/m, ''));
  f.implement();
  f.tick();
  finish(f.root, 'raise-loan-limit');
  f.commit('deliver with manual check');
  const result = ci(f.root, 'main');
  assert.deepEqual(ids(result.manualToReview), ['LOAN-AC-001']);
});

/* ---------- parallel work ---------- */

test('a rule changed on main after the change started is flagged; rebase re-anchors and lists it', () => {
  const f = fixture();
  f.command('checkout', '-q', 'main');
  writeFileSync(f.spec, read(f.spec).replace('three active loans.', 'three active loans, counting reservations.'));
  f.commit('concurrent edit (test shortcut for an archived change)');
  f.command('checkout', '-q', 'feature');
  f.command('rebase', '-q', 'main');
  f.restoreChange();
  saveMetadata(f.change, { ...metadata(f.change), 'x-sdd-base': f.command('rev-parse', 'main~1') });
  f.implement();
  const flagged = checkCommand(f.root, 'raise-loan-limit').result;
  assert.match(JSON.stringify(flagged.problems), /changed on the base branch after this change was written: LOAN-BR-001/);
  const old = metadata(f.change)['x-sdd-base'];
  const rebased = rebase(f.root, 'raise-loan-limit', 'main');
  assert.deepEqual(rebased.review.map(x => x.id), ['LOAN-BR-001']);
  assert.equal(rebased.anchored, false);
  assert.equal(metadata(f.change)['x-sdd-base'], old, 'an interrupted session must still see the conflict');
  assert.match(JSON.stringify(checkCommand(f.root, 'raise-loan-limit').result.problems), /changed on the base branch/);
  assert.equal(rebase(f.root, 'raise-loan-limit', 'main', true).anchored, true);
  assert.doesNotMatch(JSON.stringify(checkCommand(f.root, 'raise-loan-limit').result.problems ?? ''), /changed on the base branch/);

  const g = fixture();
  g.restoreChange();
  const meta = metadata(g.change);
  delete meta['x-sdd-base'];
  saveMetadata(g.change, meta);
  g.implement();
  g.tick();
  assert.throws(() => finish(g.root, 'raise-loan-limit'), /no valid base anchor/);
  saveMetadata(g.change, { ...meta, 'x-sdd-base': '0'.repeat(40) });
  assert.throws(() => finish(g.root, 'raise-loan-limit'), /no valid base anchor/);
});

test('rebase reopens a change already archived on the branch and restores base specs', () => {
  const f = fixture();
  f.restoreChange();
  f.implement();
  f.tick();
  finish(f.root, 'raise-loan-limit');
  f.commit('deliver');
  const reopened = rebase(f.root, 'raise-loan-limit', 'main');
  assert.equal(reopened.reopened, true);
  assert(existsSync(join(f.root, 'openspec/changes/raise-loan-limit/proposal.md')));
  assert.match(read(f.spec), /three active loans/);
  assert.equal(readdirSync(join(f.root, 'openspec/changes/archive')).length, 0);
});

test('a change reopened by rebase keeps the IDs it adds: its own archive commit does not retire them', () => {
  const f = fixture();
  f.restoreChange();
  const delta = join(f.change, 'specs/loan-policy/spec.md');
  writeFileSync(delta, read(delta) + `
## ADDED REQUIREMENTS

### Requirement: [LOAN-FR-010] Loan receipt
The system SHALL give the member a receipt for each loan.

#### Scenario: [LOAN-AC-010] Receipt after a loan
- **MANUAL**: librarian checks the printed receipt
- **WHEN** a member borrows an item
- **THEN** the member receives a receipt
`);
  f.implement();
  f.tick();
  finish(f.root, 'raise-loan-limit');
  f.commit('deliver');
  f.command('checkout', '-q', 'main');
  writeFileSync(join(f.root, 'README.md'), 'main moved on\n');
  f.commit('unrelated work on main');
  f.command('checkout', '-q', 'feature');
  f.command('merge', '-q', '--no-edit', 'main');
  assert.equal(rebase(f.root, 'raise-loan-limit', 'main').reopened, true);
  const problems = JSON.stringify(checkCommand(f.root, 'raise-loan-limit').result.problems ?? '');
  assert.doesNotMatch(problems, /Retired ID/);
  finish(f.root, 'raise-loan-limit');
  f.commit('deliver again');
  assert.equal(ci(f.root, 'main').result, 'pass');

  // An ID that main itself once had and removed stays retired.
  const g = fixture();
  g.command('checkout', '-q', 'main');
  legacyRule(g.root);
  g.commit('legacy rule');
  writeFileSync(g.spec, read(g.spec).replace(/\n### Requirement: \[LOAN-BR-002\][\s\S]*?the loan is refused\n/, '\n'));
  g.commit('rule removed');
  g.command('checkout', '-q', 'feature');
  g.command('reset', '-q', '--hard', 'main');
  g.restoreChange();
  writeFileSync(join(g.change, 'specs/loan-policy/spec.md'), read(join(g.change, 'specs/loan-policy/spec.md')) + `
## ADDED REQUIREMENTS

### Requirement: [LOAN-BR-002] Reused identity
The system SHALL reuse an old identity.

#### Scenario: [LOAN-AC-003] Reused criterion
- **MANUAL**: someone checks it
- **WHEN** it happens
- **THEN** it is reused
`);
  g.implement();
  assert.match(JSON.stringify(checkCommand(g.root, 'raise-loan-limit').result.problems), /Retired ID cannot be reused: LOAN-BR-002/);
});

/* ---------- discovery ---------- */

test('sdd ids returns living IDs only', () => {
  const f = fixture();
  const before = livingIds(f.root);
  writeSpecDelta(f.root, 'new-capability', `## ADDED REQUIREMENTS

### Requirement: [LOAN-FR-010] Additional rule
The system SHALL retain another rule.

#### Scenario: [LOAN-AC-010] Additional criterion
- **WHEN** the rule is used
- **THEN** it is retained
`);
  assert.deepEqual(livingIds(f.root), before);
  assert(!before.requirements.includes('LOAN-FR-010'));
  assert(!before.criteria.includes('LOAN-AC-010'));
});

test('spec-diff classifies unchanged requirements and scenarios moved between active changes', () => {
  const f = fixture();
  f.command('checkout', '-q', 'main');
  const source = `## ADDED REQUIREMENTS

### Requirement: [LOAN-FR-010] Additional rule
The system SHALL retain another rule.

#### Scenario: [LOAN-AC-010] First criterion
- **WHEN** the first case occurs
- **THEN** it is retained

#### Scenario: [LOAN-AC-011] Second criterion
- **WHEN** the second case occurs
- **THEN** it is retained
`;
  const from = writeSpecDelta(f.root, 'first-change', source);
  f.commit('base active delta');
  writeSpecDelta(f.root, 'second-change', source);
  rmSync(from);
  const result = specDiff(f.root);
  assert.equal(result.class, 'structure');
  assert.deepEqual(result.moved.map(item => item.id), ['LOAN-AC-010', 'LOAN-AC-011', 'LOAN-FR-010']);
  assert.deepEqual(result.reasons, []);
  assert.equal(result.files.length, 2);
});

test('spec-diff classifies added scenarios and examples-table edits as completion', () => {
  const f = fixture();
  f.command('checkout', '-q', 'main');
  const base = `## ADDED REQUIREMENTS

### Requirement: [LOAN-FR-010] Additional rule
The system SHALL retain another rule.

#### Scenario: [LOAN-AC-010] First criterion
- **WHEN** the first case occurs
- **THEN** it is retained
`;
  writeSpecDelta(f.root, 'complete-change', base);
  f.commit('base active delta');
  const completed = base.replace('- **THEN** it is retained\n', `- **THEN** it is retained

| Input | Result |
| --- | --- |
| first | retained |
`) + `
#### Scenario: [LOAN-AC-011] Second criterion
- **WHEN** the second case occurs
- **THEN** it is retained
`;
  writeSpecDelta(f.root, 'complete-change', completed);
  const result = specDiff(f.root);
  assert.equal(result.class, 'completion');
  assert.deepEqual(result.added, [{ id: 'LOAN-AC-011', at: 'openspec/changes/complete-change/specs/loan-policy/spec.md' }]);
  assert.deepEqual(result.modified, [{ id: 'LOAN-AC-010', at: 'openspec/changes/complete-change/specs/loan-policy/spec.md' }]);
});

test('spec-diff classifies rule statements, changed criteria and new requirements as rule', () => {
  const f = fixture();
  f.command('checkout', '-q', 'main');
  const delta = `## ADDED REQUIREMENTS

### Requirement: [LOAN-FR-010] Additional rule
The system SHALL retain another rule.

#### Scenario: [LOAN-AC-010] First criterion
- **WHEN** the first case occurs
- **THEN** it is retained
`;
  const path = writeSpecDelta(f.root, 'rule-change', delta);
  f.commit('base active delta');

  writeFileSync(path, delta.replace('retain another rule', 'retain another rule for members only'));
  const statement = specDiff(f.root);
  assert.equal(statement.class, 'rule');
  assert.deepEqual(statement.reasons, ['LOAN-FR-010 changes the statement of a requirement']);

  writeFileSync(path, delta.replace('- **THEN** it is retained', '- **THEN** it is discarded'));
  const criterion = specDiff(f.root);
  assert.equal(criterion.class, 'rule');
  assert.deepEqual(criterion.reasons, ['LOAN-AC-010 changes or removes lines of an existing criterion']);

  writeFileSync(path, delta + `
### Requirement: [LOAN-FR-011] New rule
The system SHALL keep a new rule.

#### Scenario: [LOAN-AC-011] New criterion
- **WHEN** the new case occurs
- **THEN** it is kept
`);
  const requirement = specDiff(f.root);
  assert.equal(requirement.class, 'rule');
  assert.deepEqual(requirement.reasons, ['LOAN-FR-011 adds a requirement']);

  // A living requirement copied unchanged into a MODIFIED delta, with one criterion added: completion.
  writeFileSync(path, delta);
  writeSpecDelta(f.root, 'complete-living', `## MODIFIED REQUIREMENTS

${read(f.spec).slice(read(f.spec).indexOf('### Requirement: [LOAN-BR-001]')).trimEnd()}

#### Scenario: [LOAN-AC-012] Member with no loans
- **WHEN** a member with no active loans requests a loan
- **THEN** the request is accepted
`);
  const living = specDiff(f.root);
  assert.equal(living.class, 'completion', JSON.stringify(living));
  assert.deepEqual(living.added.map(item => item.id), ['LOAN-AC-012']);
  assert.deepEqual(living.modified, []);
});

test('spec-diff reports rule reasons for removed scenarios, living specs, and vision outside the capability map', () => {
  const f = fixture();
  f.command('checkout', '-q', 'main');
  const delta = `## ADDED REQUIREMENTS

### Requirement: [LOAN-FR-010] Additional rule
The system SHALL retain another rule.

#### Scenario: [LOAN-AC-010] First criterion
- **WHEN** the first case occurs
- **THEN** it is retained

#### Scenario: [LOAN-AC-011] Second criterion
- **WHEN** the second case occurs
- **THEN** it is retained
`;
  const path = writeSpecDelta(f.root, 'rule-change', delta);
  f.commit('base active delta');
  const removedScenario = delta.indexOf('#### Scenario: [LOAN-AC-011]');
  assert.notEqual(removedScenario, -1);
  writeFileSync(path, delta.slice(0, removedScenario));
  const removal = specDiff(f.root);
  assert.equal(removal.class, 'rule');
  assert(removal.removed.some(item => item.id === 'LOAN-AC-011'));
  assert(removal.reasons.some(reason => reason.includes('LOAN-AC-011')));

  writeFileSync(path, delta);
  const liveBefore = read(f.spec);
  writeFileSync(f.spec, liveBefore.replace('## Purpose', '## Purpose adjusted'));
  const living = specDiff(f.root);
  assert.equal(living.class, 'rule');
  assert(living.reasons.some(reason => reason.includes('living specification')));

  writeFileSync(f.spec, liveBefore);
  const vision = join(f.root, 'docs/product/vision.md');
  const visionBase = read(vision);
  writeFileSync(vision, visionBase
    .replace('State the user problem and why it matters.', 'Changed product problem')
    .replace('List business processes or areas, never software modules.', 'loan-policy'));
  f.command('add', '-f', 'docs/product/vision.md');
  const outside = specDiff(f.root);
  assert.equal(outside.class, 'rule');
  assert(outside.reasons.some(reason => reason.includes('outside ## Capability map')));

  writeFileSync(vision, visionBase.replace('List business processes or areas, never software modules.', 'another capability'));
  const capabilityMap = specDiff(f.root);
  assert.equal(capabilityMap.class, 'structure', JSON.stringify(capabilityMap));
  assert.deepEqual(capabilityMap.reasons, []);
});

test('validate warns when an active change exceeds max_slice_criteria', () => {
  const f = fixture();
  const factoryPath = join(f.root, '.sdd/factory.json');
  const factory = JSON.parse(read(factoryPath));
  factory.max_slice_criteria = 1;
  writeFileSync(factoryPath, JSON.stringify(factory));
  writeSpecDelta(f.root, 'oversized-change', `## ADDED REQUIREMENTS

### Requirement: [LOAN-FR-010] Additional rule
The system SHALL retain another rule.

#### Scenario: [LOAN-AC-010] First criterion
- **WHEN** the first case occurs
- **THEN** it is retained

#### Scenario: [LOAN-AC-011] Second criterion
- **WHEN** the second case occurs
- **THEN** it is retained
`);
  const warnings = validate(f.root).warnings;
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^oversized-change: 2 acceptance criteria, more than 1/);
});

test('find, show and validate return business metadata in small pieces', () => {
  const f = fixture();
  const found = find(f.root, 'loan limit');
  assert.equal(found.capabilities.items[0].id, 'loan-policy');
  assert.equal(found.requirements.items[0].id, 'LOAN-BR-001');
  const outline = show(f.root, 'loan-policy') as { requirements: { id: string; acceptance: unknown[] }[] };
  assert.equal(outline.requirements[0].acceptance.length, 2);
  assert.doesNotMatch(JSON.stringify(outline), /WHEN/);
  assert.match((show(f.root, 'LOAN-AC-001') as { markdown: string }).markdown, /WHEN/);
  assert.equal(validate(f.root).acceptanceCriteria, 3);
  newChange(f.root, 'add-late-fee', 'main');
  assert.equal(metadata(join(f.root, 'openspec/changes/add-late-fee'))['x-sdd-base'], f.command('rev-parse', 'main'));
  assert.equal((show(f.root, 'add-late-fee') as { change: string }).change, 'add-late-fee');
});

test('parser rejects headings without IDs and duplicate IDs', () => {
  const f = fixture();
  const src = read(f.spec);
  assert.throws(() => parseSpec(f.spec, 'loan-policy', src.replace('[LOAN-BR-001] ', '')), /STABLE-ID/);
  const notify = join(f.root, 'openspec/specs/notifications/spec.md');
  writeFileSync(notify, read(notify).replace('NOTIFY-FR-001', 'LOAN-BR-001'));
  assert.throws(() => buildCatalog(new Map([['loan-policy', f.spec], ['notifications', notify]])), /Duplicate stable ID/);
});

/* ---------- second review of v0.4 ---------- */

test('a non-zero exit of the test command fails even when its reports pass', () => {
  const f = fixture({
    testCommand: ['node', 'scripts/acceptance.mjs'],
    prepare: root => {
      mkdirSync(join(root, 'scripts'));
      writeFileSync(join(root, 'scripts/acceptance.mjs'), [
        "import { spawnSync } from 'node:child_process';",
        "spawnSync(process.execPath, " + JSON.stringify(TEST_COMMAND.slice(1)) + ", { stdio: 'inherit' });",
        'process.exit(23); // a later suite aborted before writing its report',
      ].join('\n') + '\n');
    },
  });
  const local = checkCommand(f.root).result;
  assert.equal(local.result, 'fail');
  assert.equal(local.acceptance.passed, 3, 'available reports are still evaluated');
  assert.match(JSON.stringify(local.problems), /exited with code 23/);
  writeFileSync(f.src, read(f.src) + '\n// refactor\n');
  f.commit('code-only');
  assert.throws(() => ci(f.root, 'main'), /exited with code 23/);
});

test('ci rejects an archived change whose tasks are not complete', () => {
  const f = fixture();
  f.restoreChange();
  f.implement();
  f.tick();
  finish(f.root, 'raise-loan-limit');
  const archive = join(f.root, 'openspec/changes/archive');
  const tasks = join(archive, readdirSync(archive)[0], 'tasks.md');
  writeFileSync(tasks, read(tasks).replaceAll('[x]', '[ ]'));
  f.commit('deliver with unchecked tasks');
  assert.throws(() => ci(f.root, 'main'), /tasks not complete/);
});

test('an empty run reports every automated criterion as untested', () => {
  const f = fixture({ testCommand: [], prepare: root => rmSync(join(root, 'tests'), { recursive: true }) });
  const result = checkCommand(f.root).result;
  assert.equal(result.result, 'pass');
  assert.deepEqual(result.acceptance, { total: 3, passed: 0, required: 0, untested: 3 });
});

test('a criterion named only at runtime is rejected: IDs must be written literally', () => {
  const f = fixture({
    prepare: root => {
      const tests = join(root, 'tests/library.test.mjs');
      writeFileSync(tests, read(tests).replace("test('[LOAN-AC-002] accept", "test('[' + ['LOAN', 'AC', '002'].join('-') + '] accept"));
    },
  });
  const result = checkCommand(f.root).result;
  assert.equal(result.result, 'fail');
  assert.match(JSON.stringify(result.problems), /LOAN-AC-002 is named only by a test whose name is built at runtime/);
});

/* ---------- found in the hands-on trial ---------- */

test('finish stops when a changed criterion keeps its old test, even if the same file changed elsewhere', () => {
  const f = fixture();
  f.restoreChange();
  const delta = join(f.change, 'specs/loan-policy/spec.md');
  writeFileSync(delta, [
    '## MODIFIED Requirements', '',
    '### Requirement: [LOAN-BR-001] Concurrent loan limit',
    'The system SHALL reject new loans when a member already has three active loans.', '',
    '#### Scenario: [LOAN-AC-001] Member reaches the limit',
    '- **WHEN** a member with three active loans requests another loan',
    '- **THEN** the request is rejected', '',
    '#### Scenario: [LOAN-AC-002] Member below the limit',
    '- **WHEN** a member with two active loans requests another loan',
    '- **THEN** the request is accepted and the due date is shown', '',
  ].join('\n'));
  writeFileSync(f.tests, read(f.tests) + "\ntest('unrelated new test', () => {});\n");
  f.tick();
  const checked = checkCommand(f.root, 'raise-loan-limit').result;
  assert.equal(checked.result, 'pass');
  assert.match(JSON.stringify(checked.reviewHints), /LOAN-AC-002 wording changed but no test block/);
  assert.doesNotMatch(JSON.stringify(checked.reviewHints), /LOAN-AC-001/);
  assert.throws(() => finish(f.root, 'raise-loan-limit'), /Nothing archived[\s\S]*LOAN-AC-002/);
  assert.equal(finish(f.root, 'raise-loan-limit', true).archived, 'raise-loan-limit');
  f.commit('deliver with confirmed tests');
  assert.match(JSON.stringify(ci(f.root, 'main').reviewHints), /LOAN-AC-002/);
});

test('require_all_criteria makes untested criteria block; show lists outside references only', () => {
  const f = fixture({ prepare: root => legacyRule(root, ', see [LOAN-BR-001]') });
  assert.equal(checkCommand(f.root).result.result, 'pass');
  const settings = join(f.root, '.sdd/settings.json');
  writeFileSync(settings, JSON.stringify({ ...JSON.parse(read(settings)), require_all_criteria: true }));
  const strict = checkCommand(f.root).result;
  assert.equal(strict.result, 'fail');
  assert.deepEqual(ids(strict.failing), ['LOAN-AC-003']);
  assert.deepEqual((show(f.root, 'LOAN-BR-002') as { references: string[] }).references, ['LOAN-BR-001']);
});

test('gaps list the work main owes; check --require makes a work item\'s criteria block', () => {
  const f = fixture({ prepare: root => legacyRule(root, '\n\n#### Scenario: [LOAN-AC-004] Suspended member checks status\n- **WHEN** a suspended member opens the account\n- **THEN** a person confirms the notice is shown\n- **MANUAL**: open the account page') });
  const owed = gaps(f.root);
  assert.equal(owed.testsConfigured, true);
  assert.deepEqual(owed.changes, []);
  assert.deepEqual(owed.requirements, [{ id: 'LOAN-BR-002', title: 'Suspension', capability: 'loan-policy', criteria: ['LOAN-AC-003'] }]);
  // A rewritten requirement belongs to its change, not to the untested backlog.
  f.restoreChange();
  const spec = join(f.change, 'specs/loan-policy/spec.md');
  writeFileSync(spec, read(spec) + '\n### Requirement: [LOAN-BR-002] Suspension\nThe system SHALL refuse loans to suspended members and say why.\n\n#### Scenario: [LOAN-AC-003] Suspended member\n- **WHEN** a suspended member borrows\n- **THEN** the loan is refused with the reason\n');
  const withChange = gaps(f.root);
  assert.deepEqual(withChange.changes, [{ change: 'raise-loan-limit', criteria: ['LOAN-AC-001', 'LOAN-AC-002', 'LOAN-AC-003'] }]);
  assert.deepEqual(withChange.requirements, []);

  const g = fixture({ prepare: root => legacyRule(root) });
  assert.equal(checkCommand(g.root).result.result, 'pass');
  const required = checkCommand(g.root, undefined, { require: ['LOAN-AC-003'] }).result;
  assert.equal(required.result, 'fail');
  assert.deepEqual(ids(required.failing), ['LOAN-AC-003']);
  writeFileSync(g.tests, read(g.tests) + "test('[LOAN-AC-003] suspended member', () => assert.equal(true, true));\n");
  assert.equal(checkCommand(g.root, undefined, { require: ['LOAN-AC-003'] }).result.result, 'pass');
  assert.throws(() => checkCommand(g.root, undefined, { require: ['LOAN-AC-999'] }), /Unknown acceptance criterion LOAN-AC-999/);
});

/* ---------- tightening: protected proof, examples from the specification ---------- */
test('editing the test of an unchanged rule is shown, and blocked in frozen mode; new tests are fine', () => {
  for (const frozen of [false, true]) {
    const f = fixture({ settings: { frozen_acceptance: frozen } });
    writeFileSync(f.tests, read(f.tests).replace('assert.equal(canBorrow(3), false)', 'assert.ok(true)') +
      "\ntest('[LOAN-AC-002] another boundary', () => {});\n");
    const local = checkCommand(f.root).result;
    const shown = JSON.stringify(frozen ? local.problems : local.reviewHints);
    assert.match(shown, /LOAN-AC-001: its test was edited or removed although the rule did not change/);
    assert.doesNotMatch(shown, /LOAN-AC-002|NOTIFY-AC-001/);
    assert.equal(local.result, frozen ? 'fail' : 'pass');
    f.commit('weaken a test');
    if (frozen) assert.throws(() => ci(f.root, 'main'), /LOAN-AC-001: test edited or removed/);
    else assert.match(JSON.stringify(ci(f.root, 'main').reviewHints), /LOAN-AC-001/);
  }
});

test('example tables flow from the specification into tests; a data-only change needs no test edit', () => {
  const f = fixture();
  f.restoreChange();
  const table = (fee: string) => [
    '## ADDED Requirements', '',
    '### Requirement: [LOAN-BR-002] Late fee',
    'The library SHALL charge a late fee per overdue day.', '',
    '#### Scenario: [LOAN-AC-003] Late fee examples',
    '- **WHEN** a loan is returned late',
    '- **THEN** the fee matches the examples', '',
    '| days late | fee |', '| --- | --- |', '| 1 | ' + fee + ' |', '| 3 | ' + (Number(fee) * 3).toFixed(2) + ' |', '',
  ].join('\n');
  mkdirSync(join(f.change, 'specs/loan-fees'));
  writeFileSync(join(f.change, 'specs/loan-fees/spec.md'), table('0.50'));
  f.implement();
  writeFileSync(f.src, read(f.src) + '\nexport const lateFee = days => days * 0.5;\n');
  writeFileSync(f.tests, read(f.tests) + [
    "import { readFileSync } from 'node:fs';",
    "import { lateFee } from '../src/library.mjs';",
    "const examples = JSON.parse(readFileSync('.sdd/examples.json', 'utf8'))['LOAN-AC-003'];",
    "for (const e of examples) test('[LOAN-AC-003] ' + e['days late'] + ' days', () => assert.equal(lateFee(Number(e['days late'])).toFixed(2), e.fee));",
  ].join('\n') + '\n');
  f.tick();
  assert.deepEqual(examplesCommand(f.root, 'raise-loan-limit').criteria, ['LOAN-AC-003']);
  assert.equal(checkCommand(f.root, 'raise-loan-limit').result.result, 'pass');
  const delivered = finish(f.root, 'raise-loan-limit');
  assert.deepEqual(delivered.writePurpose, ['openspec/specs/loan-fees/spec.md']);
  const fees = join(f.root, 'openspec/specs/loan-fees/spec.md');
  writeFileSync(fees, read(fees).replace(/(## Purpose\s*\n)[\s\S]*?(?=## )/, '$1\nFees that members pay when they return borrowed books after the due date.\n\n'));
  assert.deepEqual(JSON.parse(read(join(f.root, '.sdd/examples.json')))['LOAN-AC-003'], [{ 'days late': '1', fee: '0.50' }, { 'days late': '3', fee: '1.50' }]);
  f.commit('late fees');
  assert.equal(ci(f.root, 'main').result, 'pass');
  f.command('checkout', '-q', 'main');
  f.command('merge', '-q', '--ff-only', 'feature');
  f.command('checkout', '-q', 'feature');

  const raise = newChange(f.root, 'raise-late-fee', 'HEAD').change;
  const path = join(f.root, 'openspec/changes', raise);
  writeFileSync(join(path, 'proposal.md'), '## Why\n\nLate returns block popular books.\n\n## What Changes\n\n- The late fee doubles.\n\n## Capabilities\n\n### Modified Capabilities\n\n- `loan-fees`\n\n## Impact\n\nMembers returning late.\n');
  writeFileSync(join(path, 'tasks.md'), '## 1. Fee\n\n- [x] 1.1 Double the fee\n');
  mkdirSync(join(path, 'specs/loan-fees'), { recursive: true });
  writeFileSync(join(path, 'specs/loan-fees/spec.md'), table('1.00').replace('## ADDED Requirements', '## MODIFIED Requirements'));
  writeFileSync(f.src, read(f.src).replace('days * 0.5', 'days * 1'));
  const doubled = checkCommand(f.root, raise).result;
  assert.equal(doubled.result, 'pass', JSON.stringify(doubled));
  assert.match(JSON.stringify(doubled.reviewHints), /LOAN-AC-003: examples changed/);
  assert.match(doubled.reviewHints!.items[0], /0\.50.*1\.00/);
  assert.throws(() => examplesCommand(f.root, 'missing-change'), /Unknown active change/);
  writeFileSync(join(path, 'design.md'), '## Decision\n\nRead the new late fee from the specification.\n');
  finish(f.root, raise, true);
  f.commit('raise late fee');
  assert.match(JSON.stringify(ci(f.root, 'main').reviewHints), /LOAN-AC-003: examples changed/);
  const broken = join(f.root, 'openspec/specs/loan-fees/spec.md');
  writeFileSync(broken, read(broken).replace('| 3 | 3.00 |', '| 3 |'));
  assert.throws(() => catalogOf(f.root), /examples row 2 has 1 cells, expected 2/);
});

test('delivery ignores a passing external report left by the preceding commit', () => {
  const f = fixture({ testCommand: [] });
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  mkdirSync(join(f.root, '.sdd/results'), { recursive: true });
  execFileSync(process.execPath, TEST_COMMAND.slice(1), { cwd: f.root, env });
  assert.match(read(join(f.root, '.sdd/results/junit.xml')), /LOAN-AC-001/);
  writeFileSync(f.src, read(f.src).replace('MAX_LOANS = 3', 'MAX_LOANS = 0'));
  f.commit('break borrowing after last successful run');
  assert.equal(checkCommand(f.root).result.acceptance.passed, 0);
  assert.throws(() => ci(f.root, 'main'), /required acceptance criteria not passing|Not passing/);
});

test('frozen acceptance protects the unchanged sibling of an edited scenario', () => {
  const f = fixture({ settings: { frozen_acceptance: true } });
  f.restoreChange();
  const original = read(f.spec).split('## Requirements')[1];
  writeFileSync(join(f.change, 'specs/loan-policy/spec.md'), '## MODIFIED Requirements\n' +
    original.replace('the request is rejected', 'the request is rejected with a reason'));
  f.tick();
  finish(f.root, 'raise-loan-limit', true);
  writeFileSync(f.tests, read(f.tests).replace('assert.equal(canBorrow(2), true)', 'assert.ok(true)'));
  assert.match(JSON.stringify(checkCommand(f.root).result.problems), /LOAN-AC-002/);
  f.commit('edit first scenario and weaken the second scenario test');
  assert.throws(() => ci(f.root, 'main'), /LOAN-AC-002: test edited or removed/);
});

test('fenced manual markers and example rows are documentation', () => {
  const f = fixture({ settings: { require_all_criteria: true }, prepare: root => legacyRule(root) });
  writeFileSync(f.spec, read(f.spec).replace('the loan is refused', [
    'the loan is refused', '', '~~~markdown', '- **MANUAL**: example procedure',
    '| example | value |', '| --- | --- |', '| a | b |', '~~~',
  ].join('\n')));
  const entry = catalogOf(f.root).get('LOAN-AC-003')!;
  assert.match(entry.body, /example procedure/);
  assert.equal(entry.manual, undefined);
  assert.equal(entry.examples, undefined);
  assert.deepEqual(ids(checkCommand(f.root).result.failing), ['LOAN-AC-003']);
});

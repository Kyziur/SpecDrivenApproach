import {
  existsSync, mkdirSync, cpSync, rmSync, rmdirSync, renameSync, readFileSync, writeFileSync, lstatSync,
} from 'node:fs';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import {
  json, identifier, settings, scope, requireConfigured, file, dir, live, changes, archives,
  deltas, changeDir, projectConfig, metadata, saveMetadata, copyConfig, native, nativeStatus,
  nativeProgress, validatedCatalog, snapshot, same, fromSnapshot, commitSpecs, git, resolveCommit,
  requireFullHistory, rootCheck, workingPaths, dirty, diffPaths, extractTree, temp, digestTree,
  nameOf, applyPurpose,
} from './core.ts';
import type { Snapshot } from './core.ts';
import { check, buildCatalog, changedIds, checkContinuity } from './requirements.ts';
import type { Catalog } from './requirements.ts';
import { report, under, ratchet, bounded } from './trace.ts';
import type { Settings, TraceReport } from './trace.ts';
import { catalogOf, knownRetired, touchedByDelta, checkConflict } from './history.ts';
import { executeTests, checkEvidence, manualRecords } from './evidence.ts';
import type { Manual } from './evidence.ts';

const ARCHIVE_PREFIX = 'openspec/changes/archive/';
const LINK_FILE = '.sdd/implementation-links.json';

function contextRead(path: string): string[] {
  const manifest = join(path, 'context.json');
  if (!file(manifest)) return [];
  const data = json(manifest);
  check(Array.isArray(data?.read), 'Optional context.json requires a read array');
  return data.read.map(identifier);
}

export function explicitRead(path: string, before: Snapshot) {
  for (const cap of contextRead(path)) {
    check(before.has(cap) || deltas(path).has(cap), 'Unknown context capability: ' + cap);
  }
}

function mapping(root: string, config: Settings, catalog: Catalog, paths: string[]): TraceReport {
  const result = report(root, config, catalog, paths);
  const links = join(root, LINK_FILE);
  if (!existsSync(links)) return result;
  check(file(links), 'Implementation links must be a regular file');
  const data = json(links);
  check(data && typeof data === 'object' && !Array.isArray(data), 'Implementation links must be a mapping');
  for (const [id, values] of Object.entries(data)) {
    const row = result.rows.get(id);
    check(row && row.kind !== 'AC', 'Implementation link references unknown/retired or wrong-kind ID: ' + id);
    check(Array.isArray(values) && values.length, 'Implementation links require nonempty path array: ' + id);
    for (const path of values) {
      check(typeof path === 'string' && paths.includes(path) && file(join(root, path)) &&
        under(path, [...config.source_paths, ...config.product_paths]) && !under(path, config.test_paths),
        'Implementation link must refer to a real scoped product file: ' + String(path));
      // Commentless/configuration files are explicit navigation references, not proof.
      row.implementation.push({ path, line: 1 });
    }
  }
  result.missingImplementation = [...result.rows.values()]
    .filter(row => row.kind !== 'AC' && row.kind !== 'NFR' && !row.implementation.length).map(row => row.id);
  result.counts.implementationMapped = [...result.rows.values()].filter(row => row.kind !== 'AC' && row.implementation.length).length;
  return result;
}

export function traceReport(root: string, catalog = buildCatalog(live(root))) {
  return mapping(root, settings(root), catalog, workingPaths(root));
}

function checkErrors(errors: string[], label: string) {
  const summary = bounded(errors, 20);
  check(!errors.length, label + ': ' + JSON.stringify(summary));
}

function selectedInputs(config: Settings, path: string): boolean {
  return path.startsWith('openspec/specs/') || path.startsWith('openspec/changes/') ||
    ['openspec/config.yaml', 'openspec/config.yml', '.sdd/settings.json', LINK_FILE].includes(path) ||
    under(path, [...config.source_paths, ...config.test_paths, ...config.product_paths]);
}

function archiveNames(paths: string[]): Set<string> {
  return new Set(paths.filter(p => p.startsWith(ARCHIVE_PREFIX) && p.slice(ARCHIVE_PREFIX.length).includes('/'))
    .map(p => p.slice(ARCHIVE_PREFIX.length).split('/')[0]));
}

function requireReady(root: string, id: string) {
  const status = nativeStatus(root, id);
  check(status.isComplete, 'OpenSpec required artifacts incomplete: ' +
    status.artifacts.filter(a => a.status !== 'done' && a.status !== 'skipped').map(a => a.id + ':' + a.status).join(', '));
  const progress = nativeProgress(root, id);
  check(progress.total > 0 && progress.remaining === 0,
    'Native tasks not complete (' + progress.complete + '/' + progress.total + ')');
}

function changeId(path: string): string {
  return identifier(metadata(path)['x-sdd-id']);
}

function binding(root: string, source: string): string {
  const data = metadata(source);
  const base = data['x-sdd-base'];
  check(typeof base === 'string' && /^[0-9a-f]{40,64}$/.test(base),
    'Change is not bound to a baseline; run bind CHANGE --base REF');
  return resolveCommit(root, base);
}

export function bind(root: string, id: string, baseRef: string, rebind = false) {
  rootCheck(root);
  requireFullHistory(root);
  const path = changeDir(root, id);
  const data = metadata(path);
  const base = resolveCommit(root, baseRef);
  const head = resolveCommit(root, 'HEAD');
  check(git(root, 'merge-base', base, head).trim() === base, 'Binding baseline must be an ancestor of HEAD');
  check(!data['x-sdd-id'] || data['x-sdd-id'] === id, 'Change ID metadata does not match directory');
  check(!data['x-sdd-base'] || data['x-sdd-base'] === base || rebind,
    'Existing baseline differs; use --rebind only after reviewed conflict resolution');
  data['x-sdd-id'] = id;
  data['x-sdd-base'] = base;
  saveMetadata(path, data);
  return { change: id, base };
}

export function newChange(root: string, id: string, baseRef: string) {
  requireConfigured(settings(root));
  projectConfig(root);
  check(!changes(root).length, 'An active change already exists');
  check(!archives(root).some(p => nameOf(p) === id || nameOf(p).replace(/^\d{4}-\d{2}-\d{2}-/, '') === id ||
    (file(join(p, '.openspec.yaml')) && metadata(p)['x-sdd-id'] === id)), 'Change ID already archived: ' + id);
  native(root, 'new', 'change', identifier(id));
  return bind(root, id, baseRef);
}

type Replay = { after: Snapshot; beforeCatalog: Catalog; afterCatalog: Catalog };
function replay(configRoot: string, before: Snapshot, source: string, id: string): Replay {
  return temp('sdd-replay-', root => {
    fromSnapshot(root, before);
    copyConfig(configRoot, root);
    const prior = validatedCatalog(root);
    explicitRead(source, before);
    check(changeId(source) === id, 'Archive/active change ID mismatch');
    digestTree(source);
    const target = join(root, 'openspec/changes', identifier(id));
    mkdirSync(dirname(target), { recursive: true });
    cpSync(source, target, { recursive: true });
    requireReady(root, id);
    native(root, 'validate', id, '--strict');
    native(root, 'archive', id, '--yes');
    check(!existsSync(target), 'OpenSpec archive did not move change');
    const archived = archives(root);
    check(archived.length === 1 && changeId(archived[0]) === id, 'Unexpected native archive result');
    native(root, 'validate', '--archived');
    applyPurpose(root, metadata(source)['x-sdd-purpose']);
    const afterCatalog = validatedCatalog(root);
    return { after: snapshot(root), beforeCatalog: prior, afterCatalog };
  });
}

function integrity(
  gitRoot: string, base: string, historyRoot: string, source: string, result: Replay,
) {
  const bound = binding(gitRoot, source);
  check(git(gitRoot, 'merge-base', bound, base).trim() === bound,
    'Bound baseline is not an ancestor of the delivery base; review and rebind');
  const operations = touchedByDelta(source);
  const original = catalogOf(commitSpecs(gitRoot, bound));
  checkConflict(original, result.beforeCatalog, operations.touched);
  // A metadata-only edit can conflict with a concurrent Purpose edit too.
  const originalSpecs = commitSpecs(gitRoot, bound);
  const currentSpecs = commitSpecs(gitRoot, base);
  for (const cap of contextRead(source)) {
    check(originalSpecs.get(cap) === currentSpecs.get(cap), 'Concurrent context capability conflict: ' + cap);
  }
  const purposes = metadata(source)['x-sdd-purpose'];
  if (purposes && typeof purposes === 'object') {
    for (const cap of Object.keys(purposes)) {
      const purpose = (value: string | undefined) => value?.match(/^## Purpose\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1]?.trim();
      check(purpose(originalSpecs.get(cap)) === purpose(currentSpecs.get(cap)),
        'Concurrent capability Purpose conflict: ' + cap);
    }
  }
  checkContinuity(
    result.beforeCatalog, result.afterCatalog,
    knownRetired(gitRoot, result.beforeCatalog, result.afterCatalog, base, historyRoot),
    operations.removed,
  );
  return changedIds(result.beforeCatalog, result.afterCatalog);
}

type Assessment = {
  catalog: Catalog;
  required: Set<string>;
  manual: Map<string, Manual>;
  classification: 'delivery' | 'direct' | 'policy-only' | 'proposal' | 'unchanged';
  reason?: string;
};

function assess(
  baseRoot: string, targetRoot: string, config: Settings, before: Catalog, after: Catalog,
  basePaths: string[], targetPaths: string[], changed: Set<string>, manual: Map<string, Manual>,
): Pick<Assessment, 'catalog' | 'required' | 'manual'> {
  const old = mapping(baseRoot, config, before, basePaths);
  const current = mapping(targetRoot, config, after, targetPaths);
  const result = ratchet(old, current, changed);
  checkErrors(result.errors, 'Traceability validation failed');
  return { catalog: after, required: result.required, manual };
}

function checkReportsNotTracked(root: string, config: Settings) {
  const tracked = new Set(git(root, 'ls-files', '-z').split('\0').filter(Boolean));
  for (const path of config.test_reports) {
    check(!tracked.has(path), 'Test report path is tracked; reports must be generated, not committed: ' + path);
    let cursor = dirname(join(root, path));
    while (cursor !== root) {
      if (existsSync(cursor)) check(lstatSync(cursor).isDirectory(), 'Report ancestor must be regular directory');
      cursor = dirname(cursor);
    }
  }
}

function runEvidence(root: string, config: Settings, assessment: Assessment) {
  if (assessment.classification === 'proposal' || assessment.classification === 'policy-only') {
    return { mode: 'not-applicable', classification: assessment.classification };
  }
  checkReportsNotTracked(root, config);
  const requiredAutomated = [...assessment.required].filter(id => !assessment.manual.has(id));
  check(config.test_command.length || !requiredAutomated.length,
    'Configure actual test execution/report for affected AC: ' + JSON.stringify(bounded(requiredAutomated)));
  const results = executeTests(root, config);
  const evidence = checkEvidence(results, assessment.catalog, assessment.required, assessment.manual);
  checkErrors(evidence.errors, 'Test execution evidence failed');
  return {
    mode: config.test_command.length ? 'executed' : 'no-automated-tests-configured',
    linked: evidence.linked.size,
    executed: evidence.executed.size,
    passed: evidence.passed.size,
    outcomes: {
      linked: bounded([...evidence.linked].sort()),
      executed: bounded([...evidence.executed].sort()),
      passed: bounded([...evidence.passed].sort()),
      skippedOnly: bounded([...evidence.linked].filter(id => !evidence.executed.has(id)).sort()),
    },
    required: assessment.required.size,
    manualReviewRequired: bounded(evidence.manualReviewRequired),
  };
}

function workingFingerprint(root: string, config: Settings): string {
  // Snapshot exactly the tracked/unignored product and OpenSpec inputs; generated results are ignored.
  const entries = workingPaths(root).filter(path => selectedInputs(config, path) && !path.startsWith('.sdd/results/'));
  const hash = createHash('sha256');
  for (const path of entries) {
    const full = join(root, path);
    hash.update(path + '\0');
    if (!existsSync(full)) { hash.update('missing\0'); continue; }
    check(file(full), 'Nonregular working input: ' + path);
    const bytes = readFileSync(full);
    hash.update(String(bytes.length) + '\0').update(bytes);
  }
  return hash.digest('hex');
}

export function verify(root: string, id: string) {
  rootCheck(root);
  requireFullHistory(root);
  const config = settings(root);
  requireConfigured(config);
  projectConfig(root);
  const source = changeDir(root, id);
  check(changes(root).length === 1, 'Keep exactly one active delivery change on the branch');
  const head = resolveCommit(root, 'HEAD');
  const before = commitSpecs(root, head);
  check(same(before, snapshot(root)), 'Direct canonical edits before finish are not allowed');
  const digest = digestTree(source);
  const result = replay(root, before, source, id);
  const changed = integrity(root, head, root, source, result);
  const manual = manualRecords(metadata(source)['x-sdd-manual'], result.afterCatalog, changed);
  const assessment = temp('sdd-before-', baseRoot => {
    extractTree(root, head, baseRoot, p => selectedInputs(config, p));
    return {
      ...assess(baseRoot, root, config, result.beforeCatalog, result.afterCatalog,
        commitPaths(root, head),
        workingPaths(root), changed, manual),
      classification: 'delivery' as const,
    };
  });
  preserveExecutedCoverage(root, head, config, assessment);
  const fingerprint = workingFingerprint(root, config);
  const evidence = runEvidence(root, config, assessment);
  check(fingerprint === workingFingerprint(root, config), 'Product tests changed delivery inputs; inspect diff before continuing');
  check(digestTree(source) === digest, 'Change artifacts modified during verification');
  return { expected: result.after, digest, evidence, head, fingerprint };
}

export function finish(root: string, id: string) {
  const checked = verify(root, id);
  const source = changeDir(root, id);
  check(resolveCommit(root, 'HEAD') === checked.head && digestTree(source) === checked.digest &&
    workingFingerprint(root, settings(root)) === checked.fingerprint,
    'Delivery inputs changed after verification');
  const old = new Set(archives(root).map(nameOf));
  native(root, 'archive', id, '--yes');
  check(!existsSync(source), 'Native archive did not remove the active change');
  const created = archives(root).filter(p => !old.has(nameOf(p)));
  check(created.length === 1 && changeId(created[0]) === id, 'Unable to identify newly created archive');
  check(digestTree(created[0]) === checked.digest, 'Archived artifacts differ from verified input');
  applyPurpose(root, metadata(created[0])['x-sdd-purpose']);
  check(same(checked.expected, snapshot(root)), 'Archive differs from verified preview; inspect Git diff');
  native(root, 'validate', '--archived');
  return { archived: nameOf(created[0]), evidence: checked.evidence, next: 'commit-and-gate' };
}

function isPolicy(path: string) {
  return (path.startsWith('.sdd/') && path !== LINK_FILE) ||
    path.startsWith('openspec/schemas/') || /^openspec\/config\.ya?ml$/.test(path) ||
    /^\.github\/workflows\/sdd(?:-evidence)?\.yml$/.test(path) ||
    ['AGENTS.md', 'CLAUDE.md', '.github/copilot-instructions.md'].includes(path) ||
    /^\.(?:agents|github|claude|opencode|omp)\/skills\/sdd\//.test(path);
}

function commitPaths(root: string, revision: string): string[] {
  return git(root, 'ls-tree', '-r', '-z', '--name-only', revision).split('\0').filter(Boolean);
}

function trustedConfig(root: string, base: string): Settings {
  return temp('sdd-policy-', path => {
    extractTree(root, base, path, p => p === '.sdd/settings.json');
    const config = settings(path);
    requireConfigured(config);
    return config;
  });
}

function classifyDirect(root: string, head: string): string | undefined {
  const trailers = git(root, 'show', '-s', '--format=%(trailers:key=SDD-Skip,valueonly,unfold)', head)
    .trim().split(/\r?\n/).filter(Boolean);
  if (trailers.length !== 1) return undefined;
  const reason = trailers[0].trim();
  return reason.length >= 12 ? reason : undefined;
}

export function gateAssessment(root: string, baseRef: string, headRef = 'HEAD', proposal = false): Assessment {
  rootCheck(root);
  requireFullHistory(root);
  const base = resolveCommit(root, baseRef);
  const head = resolveCommit(root, headRef);
  check(git(root, 'merge-base', base, head).trim() === base, 'Delivery branch is behind the required base; rebase first');
  const config = trustedConfig(root, base);
  const diff = diffPaths(root, base, head);
  const oldPaths = commitPaths(root, base);
  const paths = commitPaths(root, head);
  const oldNames = archiveNames(oldPaths);
  const touched = archiveNames(diff);
  check(![...touched].some(n => oldNames.has(n)), 'Existing archive changed or same archive name collided; choose a unique change ID');
  check(touched.size <= 1, 'One archived delivery change per PR');
  const unknown = diff.filter(p => !isPolicy(p) && !selectedInputs(config, p) &&
    !under(p, config.excluded_paths ?? []));
  check(!unknown.length, 'Unclassified changed paths: ' + JSON.stringify(bounded(unknown)));
  check(!paths.some(p => p.startsWith('openspec/schemas/')), 'Custom local schemas are not supported by this policy');
  const productEdited = diff.some(p => !isPolicy(p) && (under(p, scope(config)) || p === LINK_FILE));
  const specEdited = diff.some(p => p.startsWith('openspec/specs/'));
  const changeEdited = diff.some(p => p.startsWith('openspec/changes/'));
  const policyEdited = diff.some(isPolicy);
  if (policyEdited) {
    check(!productEdited && !specEdited && !changeEdited,
      'Policy updates must be separate, reviewed PRs; base policy cannot be weakened by a delivery');
  }

  return temp('sdd-base-', baseRoot => temp('sdd-head-', headRoot => {
    extractTree(root, base, baseRoot, p => selectedInputs(config, p));
    extractTree(root, head, headRoot, p => selectedInputs(config, p));
    projectConfig(baseRoot);
    if (policyEdited) {
      // Candidate policy is data: reject an obviously invalid next baseline, without executing its code.
      requireConfigured(settings(headRoot));
      projectConfig(headRoot);
    }
    // Evaluate only base-owned OpenSpec config. Never load PR config or local schemas.
    for (const path of ['openspec/config.yaml', 'openspec/config.yml']) {
      if (existsSync(join(headRoot, path))) rmSync(join(headRoot, path));
    }
    copyConfig(baseRoot, headRoot);
    const prior = snapshot(baseRoot);
    const current = snapshot(headRoot);
    const priorCatalog = validatedCatalog(baseRoot);
    const currentCatalog = validatedCatalog(headRoot);

    if (proposal) {
      check(!productEdited && !specEdited && !policyEdited && !touched.size && changes(headRoot).length === 1,
        'Draft proposal may change only one active change directory');
      const path = changes(headRoot)[0];
      const id = nameOf(path);
      check(diff.length > 0 && diff.every(p => p.startsWith('openspec/changes/' + id + '/')),
        'Draft proposal contains unrelated changes');
      metadata(path);
      const status = nativeStatus(headRoot, id);
      if (status.isComplete) native(headRoot, 'validate', id, '--strict');
      return { classification: 'proposal', catalog: currentCatalog, required: new Set<string>(), manual: new Map<string, Manual>() };
    }

    check(!changes(headRoot).length, 'Active change on delivery PR: finish/archive or keep PR draft');
    if (!touched.size) {
      check(same(prior, current), 'Living specs changed without an archived delta');
      const reason = productEdited ? classifyDirect(root, head) : undefined;
      check(!productEdited || reason, 'Product paths changed without an archived delivery or reviewed SDD-Skip reason');
      const assessment = assess(baseRoot, headRoot, config, priorCatalog, currentCatalog, oldPaths, paths, new Set(), new Map());
      return { ...assessment, classification: policyEdited ? 'policy-only' : productEdited ? 'direct' : 'unchanged', reason };
    }
    const archiveName = [...touched][0];
    const source = join(headRoot, ARCHIVE_PREFIX, archiveName);
    check(dir(source), 'Missing new archive directory');
    const id = changeId(source);
    check(!archives(baseRoot).some(p => nameOf(p) === id || nameOf(p).replace(/^\d{4}-\d{2}-\d{2}-/, '') === id ||
      (file(join(p, '.openspec.yaml')) && metadata(p)['x-sdd-id'] === id)), 'Change ID already archived: ' + id);
    check(archiveName === id || archiveName.endsWith('-' + id), 'Native archive directory does not match change ID');
    const result = replay(baseRoot, prior, source, id);
    const changed = integrity(root, base, baseRoot, source, result);
    check(same(result.after, current), 'Living specs do not equal base + archived delta; run reconcile after rebase');
    native(headRoot, 'validate', '--archived');
    const manual = manualRecords(metadata(source)['x-sdd-manual'], result.afterCatalog, changed);
    const assessment = assess(baseRoot, headRoot, config, priorCatalog, currentCatalog, oldPaths, paths, changed, manual);
    return { ...assessment, classification: 'delivery' };
  }));
}

export function gate(root: string, baseRef: string, headRef = 'HEAD', proposal = false) {
  const result = gateAssessment(root, baseRef, headRef, proposal);
  return {
    gate: 'structural-passed',
    classification: result.classification,
    reason: result.reason,
    automatedEvidenceRequired: bounded([...result.required].filter(id => !result.manual.has(id)).sort()),
    manualReviewRequired: bounded([...result.manual.keys()].sort()),
  };
}

function preserveExecutedCoverage(root: string, base: string, config: Settings, assessment: Assessment) {
  if (config.test_command.length && assessment.classification !== 'policy-only') {
    temp('sdd-baseline-tests-', baseline => {
      git(root, 'worktree', 'add', '--detach', baseline, base);
      try {
        const prior = buildCatalog(live(baseline));
        const results = executeTests(baseline, config);
        const previous = checkEvidence(results, prior, new Set(), new Map());
        checkErrors(previous.errors, 'Baseline test evidence failed');
        for (const id of previous.passed) if (assessment.catalog.has(id)) assessment.required.add(id);
      } finally {
        git(root, 'worktree', 'remove', '--force', baseline);
      }
    });
  }
}

export function evidence(root: string, baseRef: string) {
  rootCheck(root);
  check(!dirty(root), 'Evidence requires a clean checkout of the reviewed head');
  const base = resolveCommit(root, baseRef);
  const head = resolveCommit(root, 'HEAD');
  const config = trustedConfig(root, base);
  const assessment = gateAssessment(root, base, head);
  preserveExecutedCoverage(root, base, config, assessment);
  const result = runEvidence(root, config, assessment);
  check(resolveCommit(root, 'HEAD') === head && !dirty(root), 'Test execution changed committed checkout');
  return { head, classification: assessment.classification, ...result };
}

export function reconcile(root: string, baseRef: string, apply = false, reopen = false) {
  rootCheck(root);
  requireFullHistory(root);
  check(!dirty(root), 'Reconcile requires clean committed branch; resolve Git conflicts first');
  const base = resolveCommit(root, baseRef);
  const head = resolveCommit(root, 'HEAD');
  check(git(root, 'merge-base', base, head).trim() === base, 'Rebase onto the target baseline first');
  const touched = archiveNames(diffPaths(root, base, head));
  check(touched.size === 1 && !changes(root).length, 'Reconcile expects exactly one new archived delivery');
  const name = [...touched][0];
  const old = archiveNames(commitPaths(root, base));
  check(!old.has(name), 'Cannot reconcile previously merged archive');
  const source = join(root, ARCHIVE_PREFIX, name);
  const id = changeId(source);
  const before = commitSpecs(root, base);
  if (reopen) {
    const current = snapshot(root);
    const changed = canonicalDifferences(current, before);
    if (apply) {
      const active = join(root, 'openspec/changes', id);
      check(!existsSync(active), 'Active change already exists');
      renameSync(source, active);
      writeCanonicalChanges(root, before, changed);
    }
    return {
      changed, applied: apply, reopened: id,
      next: apply ? 'refresh delta/tasks against baseline, review and bind --rebind' : 'inspect; rerun --reopen --apply if expected',
    };
  }
  return temp('sdd-reconcile-base-', baseRoot => {
    const config = trustedConfig(root, base);
    extractTree(root, base, baseRoot, p => selectedInputs(config, p));
    const result = replay(baseRoot, before, source, id);
    integrity(root, base, baseRoot, source, result);
    const changed = canonicalDifferences(snapshot(root), result.after);
    if (apply) writeCanonicalChanges(root, result.after, changed);
    return { changed, applied: apply, next: apply ? 'review, commit and gate' : 'inspect; rerun --apply if expected' };
  });
}

function canonicalDifferences(current: Snapshot, expected: Snapshot): string[] {
  return [...new Set([...current.keys(), ...expected.keys()])]
    .filter(cap => current.get(cap) !== expected.get(cap)).sort();
}

function writeCanonicalChanges(root: string, expected: Snapshot, changed: string[]) {
  // A clean branch and a single new delivery are required by the caller.
  for (const cap of changed) {
    const path = join(root, 'openspec/specs', cap, 'spec.md');
    const text = expected.get(cap);
    if (text === undefined) {
      if (file(path)) rmSync(path);
      if (dir(dirname(path))) rmdirSync(dirname(path));
    } else {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text, 'utf8');
    }
  }
}

export function status(root: string, baseRef?: string) {
  const config = settings(root);
  if (!scope(config).length) {
    return { state: 'unconfigured', allowedNextAction: 'configure-and-activate', blockers: ['Configure product paths'] };
  }
  rootCheck(root);
  projectConfig(root);
  const active = changes(root);
  if (active.length > 1) return { state: 'blocked', allowedNextAction: 'resolve-active-changes', blockers: ['Multiple active changes'] };
  if (!active.length) {
    const productWork = git(root, 'status', '--porcelain', '--untracked-files=all', '--', ...scope(config));
    const work = git(root, 'status', '--porcelain', '--untracked-files=all', '--', 'openspec/specs', ARCHIVE_PREFIX);
    if (work.trim()) return { state: 'commit-and-gate', allowedNextAction: 'review-commit-and-gate', blockers: [] };
    if (productWork.trim()) return { state: 'working-tree-edits', allowedNextAction: 'inspect-product-diff', blockers: [] };
    const base = baseRef ?? ['origin/main', 'main'].find(ref => {
      try { resolveCommit(root, ref); return true; } catch { return false; }
    });
    if (base) {
      const baseSha = resolveCommit(root, base);
      const common = git(root, 'merge-base', baseSha, 'HEAD').trim();
      const diff = diffPaths(root, common);
      if (diff.some(p => under(p, scope(config)) || p.startsWith(ARCHIVE_PREFIX))) {
        if (baseSha !== common) return { state: 'rebase-required', allowedNextAction: 'rebase and reconcile', blockers: ['Target baseline advanced'] };
        return { state: 'commit-and-gate', allowedNextAction: 'gate --base ' + base, blockers: [] };
      }
    }
    return { state: 'idle', allowedNextAction: 'discover', blockers: [] };
  }
  const path = active[0];
  const id = nameOf(path);
  try {
    const nativeState = nativeStatus(root, id);
    if (!nativeState.isComplete) {
      const next = nativeState.artifacts.find(a => a.status === 'ready');
      return {
        change: id, state: 'specification',
        allowedNextAction: next ? 'instructions ' + id + ' ' + next.id : 'resolve-artifacts',
        artifacts: nativeState.artifacts.map(({ id, status, missingDeps }) => ({ id, status, missingDeps })),
        blockers: nativeState.artifacts.filter(a => a.status !== 'done' && a.status !== 'skipped').map(a => a.id + ': ' + a.status),
      };
    }
    if (!metadata(path)['x-sdd-base']) return { change: id, state: 'specification', allowedNextAction: 'bind ' + id + ' --base REF', blockers: ['Missing baseline binding'] };
    const progress = nativeProgress(root, id);
    if (!progress.total) return { change: id, state: 'specification', allowedNextAction: 'specify-tasks', blockers: ['No native tasks'] };
    return {
      change: id, completedTasks: progress.complete, totalTasks: progress.total,
      state: progress.remaining ? 'implementation' : 'verification',
      allowedNextAction: progress.remaining ? 'implement' : 'verify-and-finish',
      blockers: [],
    };
  } catch (error) {
    return { change: id, state: 'blocked', allowedNextAction: 'resolve-blockers', blockers: [(error as Error).message.slice(0, 4000)] };
  }
}

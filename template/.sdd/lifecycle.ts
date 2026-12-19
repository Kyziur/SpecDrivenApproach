import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  RESULTS, settings, parseSettings, identifier, file, dir, changes, archives, deltas, changeDir,
  projectConfig, copyConfig, metadata, saveMetadata, native, nativeStatus, nativeProgress, validateNative,
  snapshot, same, fromSnapshot, commitSpecs, snapshotCatalog, catalogOf, git, gitGrep, resolveCommit,
  tryCommit, baseCommit, requireFullHistory, rootCheck, diffPaths, treePaths, extractTree, temp, nameOf, read,
} from './core.ts';
import type { Settings, Snapshot } from './core.ts';
import { check, changedIds, checkContinuity, headingIds, sameRequirements, withoutExamples } from './requirements.ts';
import type { Catalog, Entry } from './requirements.ts';
import { knownRetired, touchedByDelta, conflicts } from './history.ts';
import { AC_TOKEN, runTests, readReports, hasReports, evaluate } from './evidence.ts';
import type { TestResult } from './evidence.ts';
import type { Verdict } from './evidence.ts';

const ARCHIVE = 'openspec/changes/archive/';
const LIMIT = 50;

export function bounded<T>(values: T[], limit = LIMIT) {
  return { total: values.length, items: values.slice(0, limit), ...(values.length > limit ? { truncated: true } : {}) };
}

/** Like bounded, but omitted from JSON output when empty, so agents read only what matters. */
const some = <T>(values: T[], limit = LIMIT) => values.length ? bounded(values, limit) : undefined;

/* ---------- acceptance references: where tests name acceptance criteria ---------- */

function pathspecs(config: Settings): string[] {
  return config.acceptance_paths.length ? config.acceptance_paths
    : ['.', ':(exclude)openspec', ':(exclude).sdd', ':(exclude)*.md'];
}

/** AC IDs mentioned by tests (static). A test referenced here must keep passing: no silent deletion. */
export function referencedAcs(root: string, config: Settings, revision?: string): Set<string> {
  const args = ['-I', '-h', '-o', ...(revision ? [] : ['--untracked']), '-E', '[A-Z][A-Z0-9-]*-AC-[0-9]{3,}', ...(revision ? [revision] : [])];
  const output = gitGrep(root, [...args, '--', ...pathspecs(config)]);
  return new Set(output.match(AC_TOKEN) ?? []);
}

function pendingIds(root: string, except?: string): Set<string> {
  const ids = new Set<string>();
  for (const change of changes(root)) {
    if (nameOf(change) === except) continue;
    for (const path of deltas(change).values()) for (const id of headingIds(read(path))) ids.add(id);
  }
  return ids;
}

/* ---------- native preview of a change, never touching the working tree ---------- */

type Preview = { before: Catalog; after: Catalog; specs: Snapshot; touched: Set<string>; removed: Set<string>; created: string[] };

/** Replace the text of a spec's Purpose section. */
function setPurpose(path: string, text: string) {
  const source = read(path);
  const next = source.replace(/(^##\s+Purpose\s*\n)[\s\S]*?(?=^##\s|(?![\s\S]))/m, '$1\n' + text + '\n\n');
  writeFileSync(path, next);
}

/** Native artifact and task completion of a change as written, never a modified copy. */
function requireComplete(root: string, id: string) {
  const state = nativeStatus(root, id);
  check(state.isComplete, 'Change ' + id + ' artifacts incomplete: ' +
    state.artifacts.filter(a => a.status !== 'done' && a.status !== 'skipped').map(a => a.id).join(', '));
  const progress = nativeProgress(root, id);
  check(progress.total > 0 && progress.remaining === 0, 'Change ' + id + ' tasks not complete (' + progress.complete + '/' + progress.total + ')');
}

/**
 * Merge a change into a temporary copy of the specs with native OpenSpec.
 * `delivery` checks the original artifacts and tasks; otherwise (work in progress) unfinished
 * tasks are ticked in the copy so the merged requirements can be checked early.
 */
function preview(configRoot: string, specs: Snapshot, source: string, id: string, delivery = false): Preview {
  return temp('sdd-preview-', root => {
    fromSnapshot(root, specs);
    copyConfig(configRoot, root);
    const before = catalogOf(root);
    const target = join(root, 'openspec/changes', identifier(id));
    mkdirSync(join(root, 'openspec/changes'), { recursive: true });
    cpSync(source, target, { recursive: true });
    const tasks = join(target, 'tasks.md');
    if (delivery) requireComplete(root, id);
    else if (file(tasks)) writeFileSync(tasks, read(tasks).replace(/^(\s*[-*]\s+)\[ \]/gm, '$1[x]'));
    native(root, 'validate', id, '--strict');
    native(root, 'archive', id, '--yes');
    check(!existsSync(target), 'OpenSpec archive did not move change ' + id);
    const after = catalogOf(root);
    const { touched, removed } = touchedByDelta(source);
    const specsAfter = snapshot(root);
    // OpenSpec writes a placeholder Purpose for a new capability; people write the real one after archiving.
    const created = [...specsAfter.keys()].filter(cap => !specs.has(cap));
    for (const cap of created) setPurpose(join(root, 'openspec/specs', cap, 'spec.md'), 'Temporary purpose of a new capability, replaced by people after the change is archived.');
    validateNative(root, after, [...deltas(source).keys()]);
    return { before, after, specs: specsAfter, touched, removed, created };
  });
}

/** Stable identities: no silent removal, no reuse, no edit of a requirement someone changed meanwhile. */
function integrity(gitRoot: string, revision: string, historyRoot: string, source: string, p: Preview): string[] {
  const errors: string[] = [];
  try {
    checkContinuity(p.before, p.after, knownRetired(gitRoot, p.before, p.after, revision, historyRoot), p.removed);
  } catch (error) {
    errors.push((error as Error).message);
  }
  const id = nameOf(source).replace(/^\d{4}-\d{2}-\d{2}-/, '');
  const value = metadata(source)['x-sdd-base'];
  const bound = typeof value === 'string' ? tryCommit(gitRoot, value) : undefined;
  if (!bound) {
    errors.push('Change ' + id + ' has no valid base anchor (x-sdd-base); run `sdd rebase ' + id + '`');
  } else if (git(gitRoot, 'merge-base', bound, revision).trim() !== bound) {
    errors.push('Change ' + id + ' is anchored to a commit that is not in the base history; run `sdd rebase ' + id + '`');
  } else {
    const changed = conflicts(snapshotCatalog(commitSpecs(gitRoot, bound)), p.before, p.touched);
    if (changed.length) {
      errors.push('Requirements changed on the base branch after this change was written: ' + changed.join(', ') +
        '. Run `sdd rebase ' + id + '`, merge them into the delta, then `sdd rebase ' + id + ' --resolved`.');
    }
  }
  return errors;
}

/** New-file line numbers touched by the diff, or 'all' for a new file. */
function changedLines(root: string, base: string, path: string, head?: string): Set<number> | 'all' {
  if (!head && git(root, 'ls-files', '-o', '--exclude-standard', '--', path).trim()) return 'all';
  const diff = git(root, 'diff', '-U0', '--no-color', '--no-renames', base, ...(head ? [head] : []), '--', path);
  if (/^new file mode/m.test(diff)) return 'all';
  const lines = new Set<number>();
  for (const hunk of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const from = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    for (let line = from; line < from + count; line++) lines.add(line);
  }
  return lines;
}

/**
 * Criteria whose wording changed while no test block naming them changed: the old test may still
 * prove the old rule. A block runs from a line naming the criterion to the next line naming another
 * criterion. A review hint, not a gate: shared helpers and data files can legitimately carry the change.
 */
function unchangedTests(root: string, config: Settings, before: Catalog, after: Catalog, base: string, head?: string): string[] {
  // A change only in the examples table reaches tests through .sdd/examples.json, so it needs no test edit.
  const modified = [...after.values()].filter(e => e.kind === 'AC' && !e.manual && before.has(e.id) &&
    withoutExamples(before.get(e.id)!.body) !== withoutExamples(e.body));
  return modified.map(e => e.id).filter(id => {
    const args = ['-l', ...(head ? [] : ['--untracked']), '-F', '-e', id, ...(head ? [head] : []), '--', ...pathspecs(config)];
    const files = gitGrep(root, args).split(/\r?\n/).filter(Boolean).map(line => head ? line.slice(head.length + 1) : line);
    // No test names it at all: the acceptance check reports it as missing instead.
    if (!files.length) return false;
    return !files.some(path => {
      const changed = changedLines(root, base, path, head);
      if (changed === 'all') return true;
      const text = head ? git(root, 'show', head + ':' + path) : read(join(root, path));
      const lines = text.split(/\r?\n/);
      return lines.some((line, index) => {
        if (!line.includes(id)) return false;
        let last = index + 1;
        while (last < lines.length && !(lines[last].match(AC_TOKEN) ?? []).some(other => other !== id)) last++;
        for (let n = index + 1; n <= last; n++) if (changed.has(n)) return true;
        return false;
      });
    });
  });
}

/** Show a bounded sample of changed example rows, including late changes in a large table. */
function exampleHints(before: Catalog, after: Catalog): string[] {
  const hints: string[] = [];
  for (const entry of after.values()) {
    const prior = before.get(entry.id);
    if (!prior || (!prior.examples && !entry.examples)) continue;
    const oldRows = prior.examples ?? [];
    const newRows = entry.examples ?? [];
    const edits: string[] = [];
    for (let i = 0; i < Math.max(oldRows.length, newRows.length); i++) {
      const oldRow = JSON.stringify(oldRows[i]);
      const newRow = JSON.stringify(newRows[i]);
      if (oldRow === newRow) continue;
      edits.push('row ' + (i + 1) + ': ' + (oldRow ?? '(absent)').slice(0, 200) + ' → ' + (newRow ?? '(absent)').slice(0, 200));
      if (edits.length === 3) break;
    }
    if (edits.length) hints.push(entry.id + ': examples changed; verify that its tests use the current values. ' + edits.join('; '));
  }
  return hints;
}

/**
 * Criteria whose rule did not change but whose test block was edited or removed: the proof of an
 * unchanged business rule moved. Blocks are read in the base version, from a line naming the criterion
 * to the next line naming another one. New tests (added blocks, appended files) are not reported.
 */
function proofChanges(root: string, config: Settings, catalog: Catalog, changed: Set<string>, base: string, head?: string): string[] {
  const output = gitGrep(root, ['-n', '-o', '-E', '[A-Z][A-Z0-9-]*-AC-[0-9]{3,}', base, '--', ...pathspecs(config)]);
  const files = new Map<string, Map<number, Set<string>>>();
  for (const line of output.split(/\r?\n/).filter(Boolean)) {
    const match = line.slice(base.length + 1).match(/^(.*):(\d+):(.*)$/);
    if (!match) continue;
    const [, path, number, token] = match;
    for (const id of token.match(AC_TOKEN) ?? []) {
      if (!files.has(path)) files.set(path, new Map());
      const at = files.get(path)!;
      if (!at.has(Number(number))) at.set(Number(number), new Set());
      at.get(Number(number))!.add(id);
    }
  }
  const moved = new Set<string>();
  for (const [path, at] of files) {
    const diff = git(root, 'diff', '-U0', '--no-color', '--no-renames', base, ...(head ? [head] : []), '--', path);
    if (!diff.trim()) continue;
    const edited = new Set<number>();
    const insertedAfter = new Set<number>();
    for (const hunk of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/gm)) {
      const from = Number(hunk[1]);
      const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      if (count === 0) insertedAfter.add(from);
      for (let n = from; n < from + count; n++) edited.add(n);
    }
    const lines = [...at.keys()].sort((a, b) => a - b);
    const text = git(root, 'show', base + ':' + path);
    const count = text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length;
    const total = count + 1;
    lines.forEach((start, index) => {
      const end = lines.slice(index + 1).find(n => [...at.get(n)!].some(id => !at.get(start)!.has(id))) ?? total;
      let touched = false;
      for (const n of edited) if (n >= start && n < end) touched = true;
      for (const n of insertedAfter) if (n >= start && n < end - 1) touched = true;
      if (touched) for (const id of at.get(start)!) moved.add(id);
    });
  }
  return [...moved].filter(id => catalog.has(id) && !changed.has(id) && !catalog.get(id)!.manual).sort();
}

/* ---------- evidence: one test run, verdict per acceptance criterion ---------- */

export const EXAMPLES = '.sdd/examples.json';

/** Expected values for tests, from the specs being checked (after the change when previewing one). */
export function writeExamples(root: string, catalog: Catalog): string[] {
  const data: Record<string, Record<string, string>[]> = {};
  for (const entry of [...catalog.values()].sort((a, b) => a.id.localeCompare(b.id))) if (entry.examples) data[entry.id] = entry.examples;
  writeFileSync(join(root, EXAMPLES), JSON.stringify(data, null, 2) + '\n');
  return Object.keys(data);
}

type Item = { id: string; title: string; requirement?: string; capability: string; verdict: Verdict | 'manual' };
function item(entry: Entry, catalog: Catalog, verdict: Item['verdict']): Item {
  const parent = entry.parent ? catalog.get(entry.parent) : undefined;
  return { id: entry.id, title: entry.title, requirement: parent ? parent.id + ' ' + parent.title : undefined, capability: entry.capability, verdict };
}

type EvidenceOptions = { all?: boolean; require?: Set<string>; changed: Set<string>; referenced: Set<string>; literal: Set<string>; pending: Set<string> };
function acceptance(root: string, config: Settings, catalog: Catalog, options: EvidenceOptions) {
  const criteria = [...catalog.values()].filter(e => e.kind === 'AC');
  const all = options.all || config.require_all_criteria;
  const required = criteria.filter(e => !e.manual && (all || options.changed.has(e.id) || options.referenced.has(e.id) || options.require?.has(e.id)));
  writeExamples(root, catalog);
  const run = runTests(root, config);
  const available = run.ran && hasReports(root);
  const results: TestResult[] = available ? readReports(root) : [];
  const evaluation = evaluate(results, catalog, options.pending);
  const failing = required.filter(e => evaluation.verdicts.get(e.id) !== 'passed').map(e => item(e, catalog, evaluation.verdicts.get(e.id)!));
  const untested = criteria.filter(e => !e.manual && !required.includes(e) && evaluation.verdicts.get(e.id) === 'missing').map(e => item(e, catalog, 'missing'));
  const manual = criteria.filter(e => e.manual && options.changed.has(e.id)).map(e => item(e, catalog, 'manual'));
  const errors = [
    ...(run.problem ? [run.problem] : []),
    ...(!run.ran && required.length ? ['Configure test_command to produce fresh evidence for required criteria'] : []),
    ...(run.ran && !available ? ['No JUnit/TRX reports in ' + RESULTS + '/; configure test_command to write them there'] : []),
    ...(failing.length ? [failing.length + ' required acceptance criteria not passing'] : []),
    ...(evaluation.failedTests.length ? [evaluation.failedTests.length + ' failing tests'] : []),
    ...evaluation.unknown.map(id => 'Test names unknown or retired acceptance criterion ' + id),
    // Protection against silently dropped tests is a text search, so IDs must be written literally.
    ...[...evaluation.verdicts].filter(([id, v]) => v !== 'missing' && !options.literal.has(id))
      .map(([id]) => id + ' is named only by a test whose name is built at runtime; write the ID literally in the test or its data file'),
  ];
  return {
    ran: run.ran, errors, failing, untested, manual,
    // Failing tests that name a criterion already appear under `failing`.
    failedTests: results.filter(t => t.outcome === 'failed' && !t.ids.length).map(t => t.name),
    passed: criteria.filter(e => evaluation.verdicts.get(e.id) === 'passed').length,
    required: required.length, total: criteria.length,
  };
}

/* ---------- commands ---------- */

/** Write .sdd/examples.json for running tests by hand, for the living specs or the specs after CHANGE. */
export function examplesCommand(root: string, id?: string) {
  rootCheck(root);
  projectConfig(root);
  const catalog = id ? preview(root, snapshot(root), changeDir(root, id), id).after : catalogOf(root);
  return { path: EXAMPLES, criteria: writeExamples(root, catalog) };
}

/** The agent's main loop: are the business acceptance criteria met by the current code? `require` names criteria a work item delivers. */
export function checkCommand(root: string, id?: string, options: { all?: boolean; require?: string[] } = {}) {
  rootCheck(root);
  const config = settings(root);
  projectConfig(root);
  const specs = snapshot(root);
  let catalog = catalogOf(root);
  let changed = new Set<string>();
  let p: Preview | undefined;
  const errors: string[] = [];
  const hints: string[] = [];
  const base = baseCommit(root);
  if (id) {
    const source = changeDir(root, id);
    p = preview(root, specs, source, id);
    catalog = p.after;
    changed = changedIds(p.before, p.after);
    // Retired IDs come from the base history: this branch's own earlier delivery (a change reopened by rebase)
    // put the change's new IDs into openspec/specs, which would otherwise read as their retirement.
    errors.push(...integrity(root, base, root, source, p));
    hints.push(...exampleHints(p.before, p.after));
    hints.push(...unchangedTests(root, config, p.before, p.after, base)
      .map(ac => ac + ' wording changed but no test block naming it changed: make sure its test asserts the new rule'));
  }
  for (const rid of options.require ?? []) check(catalog.get(rid)?.kind === 'AC', 'Unknown acceptance criterion ' + rid);
  // Rules changed anywhere on this branch (e.g. a change already archived here) count as changed too.
  for (const rid of changedIds(snapshotCatalog(commitSpecs(root, base)), catalog)) changed.add(rid);
  const moved = proofChanges(root, config, catalog, changed, base)
    .map(ac => ac + ': its test was edited or removed although the rule did not change; make sure it still proves the rule');
  (config.frozen_acceptance ? errors : hints).push(...moved);
  const literal = referencedAcs(root, config);
  const referenced = new Set([...literal, ...referencedAcs(root, config, base)]);
  const evidence = acceptance(root, config, catalog, {
    all: options.all, require: new Set(options.require), changed, referenced, literal, pending: pendingIds(root, id),
  });
  errors.push(...evidence.errors);
  const result = {
    result: errors.length ? 'fail' : 'pass',
    change: id ?? null,
    acceptance: { total: evidence.total, passed: evidence.passed, required: evidence.required, untested: evidence.untested.length },
    failing: some(evidence.failing),
    failedTests: some(evidence.failedTests, 20),
    problems: some(errors.filter(e => !/^\d+ (required|failing)/.test(e)), 20),
    untested: some(evidence.untested, 20),
    reviewHints: some(hints, 20),
    next: errors.length
      ? 'Make the failing acceptance criteria pass (sdd show ID for the business rule), then run check again'
      : hints.length ? 'Resolve reviewHints first: every rule needs a test that asserts its current wording'
        : id ? 'sdd finish ' + id : 'Done. Untested criteria are candidates for new acceptance tests.',
  };
  mkdirSync(join(root, RESULTS), { recursive: true });
  writeFileSync(join(root, RESULTS, 'last-check.json'), JSON.stringify({ at: new Date().toISOString(), ...result }, null, 2));
  return { result, preview: p };
}

/**
 * Work the main branch still owes, without running tests: active changes, and requirements whose automated
 * criteria no test names yet. Requirements an active change rewrites are left to that change.
 */
export function gaps(root: string) {
  rootCheck(root);
  const config = settings(root);
  projectConfig(root);
  const catalog = catalogOf(root);
  const tested = referencedAcs(root, config);
  const active = changes(root).map(path => ({
    change: nameOf(path), touched: touchedByDelta(path).touched,
    criteria: [...new Set([...deltas(path).values()].flatMap(p => [...headingIds(read(p))]))].filter(rid => /-AC-\d+$/.test(rid)).sort(),
  }));
  const rewritten = new Set(active.flatMap(c => [...c.touched]));
  const open = new Map<string, string[]>();
  for (const entry of catalog.values()) {
    if (entry.kind !== 'AC' || entry.manual || tested.has(entry.id) || !entry.parent || rewritten.has(entry.parent)) continue;
    open.set(entry.parent, [...open.get(entry.parent) ?? [], entry.id]);
  }
  const requirements = [...open].map(([rid, criteria]) => {
    const requirement = catalog.get(rid)!;
    return { id: rid, title: requirement.title, capability: requirement.capability, criteria };
  });
  return {
    testsConfigured: config.test_command.length > 0,
    changes: active.map(({ change, criteria }) => ({ change, criteria })),
    requirements,
    untested: requirements.reduce((sum, r) => sum + r.criteria.length, 0),
  };
}

export function finish(root: string, id: string, confirmTests = false) {
  requireFullHistory(root);
  const source = changeDir(root, id);
  requireComplete(root, id);
  const { result, preview: p } = checkCommand(root, id);
  check(result.result === 'pass', 'Check failed; nothing archived: ' + JSON.stringify({ failing: result.failing, problems: result.problems }));
  // The most common slip: a rule changed, its old test still passes. Stop the agent; a reviewer sees it in CI.
  check(!result.reviewHints || confirmTests, 'Nothing archived. ' + result.reviewHints?.items.join('; ') +
    '. Fix those tests, or run finish ' + id + ' --confirm-tests if they already prove the current rules.');
  native(root, 'archive', id, '--yes');
  check(!existsSync(source), 'Native archive did not remove the change');
  check(same(p!.specs, snapshot(root)), 'Archived specs differ from the checked preview; inspect git diff');
  const purpose = p!.created.map(cap => 'openspec/specs/' + cap + '/spec.md');
  return {
    archived: id, acceptance: result.acceptance,
    ...(purpose.length ? { writePurpose: purpose } : {}),
    next: (purpose.length ? 'Replace the placeholder Purpose of the new capability (' + purpose.join(', ') + ') with what it is for in business terms, then commit' : 'Commit')
      + ' code, tests, openspec/specs and the archive together',
  };
}

export function newChange(root: string, id: string, baseRef?: string) {
  rootCheck(root);
  projectConfig(root);
  identifier(id);
  check(!archives(root).some(p => nameOf(p).replace(/^\d{4}-\d{2}-\d{2}-/, '') === id), 'Change ID already used in archive: ' + id);
  native(root, 'new', 'change', id);
  const path = changeDir(root, id);
  const base = baseCommit(root, baseRef);
  saveMetadata(path, { ...metadata(path), 'x-sdd-base': base });
  return {
    change: id, base,
    next: 'Write proposal.md (business why), the requirement delta and tasks.md. Templates: sdd openspec instructions proposal --change ' + id,
  };
}

/** After `git rebase`: re-anchor the change on the new base, reopening it if it was already archived. */
export function rebase(root: string, id: string, baseRef?: string, resolved = false) {
  rootCheck(root);
  requireFullHistory(root);
  const base = baseCommit(root, baseRef);
  let path = join(root, 'openspec/changes', identifier(id));
  let reopened = false;
  if (!dir(path)) {
    check(!git(root, 'status', '--porcelain', '--', 'openspec').trim(), 'Commit or discard openspec/ changes first');
    const baseArchives = new Set(treePaths(root, base, ARCHIVE).map(p => p.slice(ARCHIVE.length).split('/')[0]));
    const archived = archives(root).find(p => !baseArchives.has(nameOf(p)) && nameOf(p).replace(/^\d{4}-\d{2}-\d{2}-/, '') === id);
    check(archived, 'No active or branch-archived change named ' + id);
    renameSync(archived, path);
    rmSync(join(root, 'openspec/specs'), { recursive: true, force: true });
    extractTree(root, base, root, p => p.startsWith('openspec/specs/'));
    reopened = true;
  }
  const meta = metadata(path);
  const old = typeof meta['x-sdd-base'] === 'string' ? tryCommit(root, meta['x-sdd-base']) : undefined;
  const { touched } = touchedByDelta(path);
  const current = snapshotCatalog(commitSpecs(root, base));
  const review = old ? conflicts(snapshotCatalog(commitSpecs(root, old)), current, touched) : [];
  // Keep the old anchor until conflicts are resolved, so an interrupted session still sees them.
  const anchored = !review.length || resolved;
  if (anchored) saveMetadata(path, { ...meta, 'x-sdd-base': base });
  return {
    change: id, base, reopened, anchored,
    review: review.map(rid => ({ id: rid, title: current.get(rid)?.title ?? '(removed on base)' })),
    next: anchored
      ? (old ? '' : 'First anchor: compare your delta with the current requirements. ') + 'sdd check ' + id + ', then sdd finish ' + id
      : 'These requirements changed on the base branch. Merge their current wording into your delta, then sdd rebase ' + id + ' --resolved',
  };
}

export function status(root: string) {
  const config = settings(root);
  projectConfig(root);
  const active = changes(root).map(path => {
    const id = nameOf(path);
    try {
      const state = nativeStatus(root, id);
      if (!state.isComplete) {
        const next = state.artifacts.find(a => a.status === 'ready');
        return { id, stage: 'specify', next: next ? 'sdd openspec instructions ' + next.id + ' --change ' + id : 'complete the change artifacts' };
      }
      const progress = nativeProgress(root, id);
      return progress.remaining || !progress.total
        ? { id, stage: 'implement', tasks: progress.complete + '/' + progress.total, next: 'implement, then sdd check ' + id }
        : { id, stage: 'finish', tasks: progress.complete + '/' + progress.total, next: 'sdd finish ' + id };
    } catch (error) {
      const message = (error as Error).message;
      return { id, stage: 'blocked', problem: (message.match(/Error: [^\n]+/)?.[0] ?? message.split('\n')[0]).slice(0, 300) };
    }
  });
  let pendingArchive = '';
  let repository = true;
  try { pendingArchive = git(root, 'status', '--porcelain', '--', ARCHIVE, 'openspec/specs').trim(); }
  catch { repository = false; }
  const lastPath = join(root, RESULTS, 'last-check.json');
  const last = file(lastPath) ? JSON.parse(readFileSync(lastPath, 'utf8')) : undefined;
  return {
    testsConfigured: config.test_command.length > 0,
    activeChanges: active,
    uncommittedDelivery: Boolean(pendingArchive),
    lastCheck: last ? { at: last.at, change: last.change, result: last.result, acceptance: last.acceptance } : null,
    next: !repository ? 'Initialize a Git repository: SDD compares changes against Git history'
      : pendingArchive ? 'Commit the delivered change (code, tests, specs, archive)'
      : active.length ? 'Continue a change above, or work code-only and run sdd check'
        : 'Code-only work: change code, run sdd check. Business change: sdd new CHANGE',
  };
}

/* ---------- CI: base-owned policy, exact Git trees, one test run ---------- */

function archiveNames(paths: string[]): Set<string> {
  return new Set(paths.filter(p => p.startsWith(ARCHIVE) && p.slice(ARCHIVE.length).includes('/'))
    .map(p => p.slice(ARCHIVE.length).split('/')[0]));
}

export function ci(root: string, baseRef: string, reportOnly = false) {
  rootCheck(root);
  requireFullHistory(root);
  const target = resolveCommit(root, baseRef);
  const head = resolveCommit(root, 'HEAD');
  const errors: string[] = [];
  check(treePaths(root, target, '.sdd/settings.json').length, 'SDD is not installed on the base branch yet');
  // Policy always comes from the newest base; the comparison uses the fork point so a branch that is
  // merely behind is not failed. Requiring up-to-date branches makes the fork point the base tip.
  const config = parseSettings(git(root, 'show', target + ':.sdd/settings.json'));
  const base = git(root, 'merge-base', target, head).trim();
  const notes = base === target ? [] : ['Branch is behind the base branch; checked against the fork point. Rebase to check the merged result.'];
  const hints: string[] = [];
  const diff = diffPaths(root, base, head);
  const outcome = temp('sdd-base-', baseRoot => temp('sdd-head-', headRoot => {
    const openspec = (p: string) => p.startsWith('openspec/');
    extractTree(root, base, baseRoot, openspec);
    extractTree(root, head, headRoot, openspec);
    copyConfig(baseRoot, headRoot);
    const baseCatalog = catalogOf(baseRoot);
    const headCatalog = catalogOf(headRoot);
    let classification = diff.some(p => !p.startsWith('openspec/')) ? 'code' : 'specification';
    let changed = new Set<string>();
    const oldNames = archiveNames(treePaths(root, base, ARCHIVE));
    const touched = archiveNames(diff);
    if ([...touched].some(n => oldNames.has(n))) errors.push('Archived changes are history and must not be edited');
    const added = [...touched].filter(n => !oldNames.has(n));
    if (added.length > 1) errors.push('Deliver one change per pull request (found ' + added.join(', ') + ')');
    if (added.length === 1) {
      const name = added[0];
      const id = name.replace(/^\d{4}-\d{2}-\d{2}-/, '');
      classification = 'business change ' + id;
      const source = join(headRoot, ARCHIVE, name);
      let p: Preview | undefined;
      try { p = preview(baseRoot, snapshot(baseRoot), source, id, true); }
      catch (error) { errors.push('Archived change ' + id + ': ' + (error as Error).message.slice(0, 1000)); }
      // Living specs as committed must pass strict validation too (e.g. a new capability's Purpose was written).
      try { validateNative(headRoot, headCatalog, diff.filter(x => x.startsWith('openspec/specs/')).map(x => x.split('/')[2])); }
      catch (error) { errors.push('Living specs: ' + (error as Error).message.slice(0, 600)); }
      if (p) {
        const drift = sameRequirements(p.after, headCatalog);
        if (drift.length) errors.push('Living specs do not match base + archived change for ' + drift.slice(0, 10).join(', ') + '; run sdd rebase ' + id);
        errors.push(...integrity(root, base, baseRoot, source, p));
      }
      changed = changedIds(baseCatalog, headCatalog);
      hints.push(...exampleHints(baseCatalog, headCatalog));
      hints.push(...unchangedTests(root, config, baseCatalog, headCatalog, base, head)
        .map(ac => ac + ' wording changed but no test block naming it changed: confirm its test asserts the new rule'));
    } else {
      const drift = sameRequirements(baseCatalog, headCatalog);
      if (drift.length) errors.push('Business requirements changed without an OpenSpec change (' + drift.slice(0, 10).join(', ') + '); use sdd new');
      const edited = diff.filter(p => p.startsWith('openspec/specs/')).map(p => p.split('/')[2]);
      validateNative(headRoot, headCatalog, edited);
    }
    const proposals = [...new Set(diff.filter(p => p.startsWith('openspec/changes/') && !p.startsWith(ARCHIVE))
      .map(p => p.split('/')[2]))].filter(cap => dir(join(headRoot, 'openspec/changes', cap)));
    for (const proposal of proposals) {
      try { native(headRoot, 'validate', proposal, '--strict'); }
      catch (error) { errors.push('Proposal ' + proposal + ' is invalid: ' + (error as Error).message.slice(0, 500)); }
    }
    if (proposals.length) classification = (classification === 'specification' ? '' : classification + ' + ') + 'proposal ' + proposals.join(', ');
    const moved = proofChanges(root, config, headCatalog, changed, base, head)
      .map(ac => ac + ': test edited or removed although the rule did not change');
    (config.frozen_acceptance ? errors : hints).push(...moved);
    const literal = referencedAcs(root, config, head);
    const referenced = new Set([...referencedAcs(root, config, base), ...literal]);
    const evidence = acceptance(root, config, headCatalog, { changed, referenced, literal, pending: pendingIds(headRoot) });
    errors.push(...evidence.errors);
    return { classification, changed, evidence, headCatalog };
  }));
  const { classification, evidence, changed, headCatalog } = outcome;
  const summary = renderSummary(errors, classification, evidence, [...changed].map(id => headCatalog.get(id)!).filter(Boolean), notes, hints);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  const result = {
    result: errors.length ? 'fail' : 'pass', classification, ...(notes.length ? { notes } : {}),
    acceptance: { total: evidence.total, passed: evidence.passed, required: evidence.required, untested: evidence.untested.length },
    failing: some(evidence.failing), manualToReview: some(evidence.manual), reviewHints: some(hints, 20), problems: some(errors, 20),
  };
  if (errors.length && !reportOnly) throw Object.assign(new Error(summary), { result });
  return result;
}

function renderSummary(errors: string[], classification: string, evidence: ReturnType<typeof acceptance>, changed: Entry[], notes: string[], hints: string[]) {
  const lines = [
    '## SDD ' + (errors.length ? '❌' : '✅') + ' ' + classification, '',
    ...notes.map(n => '> ' + n), ...(notes.length ? [''] : []),
    '| Acceptance criteria | Count |', '| --- | --- |',
    '| Required by this PR | ' + evidence.required + ' |',
    '| Passing | ' + evidence.passed + ' / ' + evidence.total + ' |',
    '| Without any test | ' + evidence.untested.length + ' |', '',
  ];
  if (changed.length) {
    lines.push('### Changed business requirements', '');
    for (const e of changed.slice(0, LIMIT)) lines.push('- `' + e.id + '` ' + e.title + ' (' + e.capability + ')');
    lines.push('');
  }
  if (evidence.manual.length) {
    lines.push('### Confirm manually before approving', '');
    for (const m of evidence.manual) lines.push('- `' + m.id + '` ' + m.title);
    lines.push('');
  }
  if (hints.length) {
    lines.push('### Review hints', '');
    for (const h of hints.slice(0, 20)) lines.push('- ' + h);
    lines.push('');
  }
  if (evidence.failing.length) {
    lines.push('### Not passing', '');
    for (const f of evidence.failing.slice(0, LIMIT)) lines.push('- `' + f.id + '` ' + f.title + ' — ' + f.verdict + ' (' + f.capability + ')');
    lines.push('');
  }
  const other = errors.filter(e => !/^\d+ required/.test(e));
  if (other.length) {
    lines.push('### Problems', '');
    for (const e of other.slice(0, 20)) lines.push('- ' + e);
    lines.push('');
  }
  return lines.join('\n') + '\n';
}

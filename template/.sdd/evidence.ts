import { existsSync, lstatSync, readFileSync, readdirSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { SaxesParser } from 'saxes';
import { check } from './requirements.ts';
import type { Catalog } from './requirements.ts';
import { RESULTS } from './core.ts';
import type { Settings } from './core.ts';

type Outcome = 'passed' | 'failed' | 'skipped';
export type TestResult = { name: string; ids: string[]; outcome: Outcome };
export const AC_TOKEN = /\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-AC-\d{3,}\b/g;

function ids(text: string): string[] {
  return [...new Set(text.match(AC_TOKEN) ?? [])];
}

function attr(tag: { attributes: Record<string, unknown> }, name: string): string {
  const value = tag.attributes[name];
  return typeof value === 'string' ? value : '';
}

/** JUnit test names/properties and TRX names/categories/traits. DTDs are rejected. */
export function parseReport(xml: string): TestResult[] {
  const results: TestResult[] = [];
  const definitions = new Map<string, string[]>();
  const trx: { testId: string; result: TestResult }[] = [];
  let current: TestResult | undefined;
  let definition: { id: string; ids: string[] } | undefined;
  let root = '';
  const parser = new SaxesParser({ xmlns: false });
  parser.on('doctype', () => { throw new Error('DTD is not allowed in test reports'); });
  parser.on('error', error => { throw error; });
  parser.on('opentag', tag => {
    const name = tag.name.split(':').at(-1)!;
    root ||= name;
    if (name === 'testcase') {
      check(!current, 'Nested JUnit testcase');
      const testName = attr(tag, 'name');
      check(testName, 'JUnit testcase missing name');
      const status = attr(tag, 'status').toLowerCase();
      current = {
        name: testName, ids: ids(testName + ' ' + attr(tag, 'classname')),
        outcome: ['notrun', 'disabled', 'skipped', 'notexecuted'].includes(status) ? 'skipped' : 'passed',
      };
    } else if (current && (name === 'failure' || name === 'error')) {
      current.outcome = 'failed';
    } else if (current && name === 'skipped' && current.outcome !== 'failed') {
      current.outcome = 'skipped';
    } else if (current && name === 'property' && ['AcceptanceCriteria', 'sdd:ac'].includes(attr(tag, 'name'))) {
      current.ids.push(...ids(attr(tag, 'value')));
    } else if (name === 'UnitTest') {
      definition = { id: attr(tag, 'id'), ids: ids(attr(tag, 'name')) };
    } else if (definition && name === 'TestCategoryItem') {
      definition.ids.push(...ids(attr(tag, 'TestCategory')));
    } else if (definition && name === 'Trait' && ['AcceptanceCriteria', 'sdd:ac'].includes(attr(tag, 'Name'))) {
      definition.ids.push(...ids(attr(tag, 'Value')));
    } else if (name === 'UnitTestResult') {
      const testName = attr(tag, 'testName');
      const outcome = attr(tag, 'outcome').toLowerCase();
      check(testName && outcome, 'Malformed TRX result');
      trx.push({
        testId: attr(tag, 'testId'),
        result: {
          name: testName, ids: ids(testName),
          outcome: outcome === 'passed' ? 'passed' : ['notexecuted', 'skipped', 'inconclusive'].includes(outcome) ? 'skipped' : 'failed',
        },
      });
    }
  });
  parser.on('closetag', tag => {
    const name = tag.name.split(':').at(-1);
    if (name === 'testcase' && current) {
      current.ids = [...new Set(current.ids)];
      results.push(current);
      current = undefined;
    }
    if (name === 'UnitTest' && definition) {
      definitions.set(definition.id, definition.ids);
      definition = undefined;
    }
  });
  parser.write(xml).close();
  check(['testsuite', 'testsuites', 'TestRun'].includes(root), 'Unsupported test report root: ' + root);
  for (const item of trx) {
    item.result.ids = [...new Set([...item.result.ids, ...(definitions.get(item.testId) ?? [])])];
    results.push(item.result);
  }
  return results;
}

function reportFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    check(!entry.isSymbolicLink(), 'Symlink in test results: ' + path);
    if (entry.isDirectory()) return reportFiles(path);
    return /\.(xml|trx)$/i.test(entry.name) ? [path] : [];
  });
}

export type TestRun = { ran: boolean; problem?: string };

/**
 * Run the configured acceptance test command (argv, no shell) into a clean results directory.
 * A non-zero exit or a signal is a failure even when reports were written: a later suite may have
 * aborted before producing its report. Available reports are still evaluated for diagnostics.
 */
export function runTests(root: string, config: Settings): TestRun {
  if (!config.test_command.length) return { ran: false };
  const results = join(root, RESULTS);
  if (existsSync(results)) {
    check(lstatSync(results).isDirectory(), RESULTS + ' must be a directory');
    rmSync(results, { recursive: true, force: true });
  }
  mkdirSync(results, { recursive: true });
  const [command, ...args] = config.test_command;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  // Test output goes to stderr so stdout stays a small JSON result for agents.
  const run = spawnSync(command === 'node' ? process.execPath : command, args, {
    cwd: root, env, stdio: ['ignore', 2, 2], timeout: config.test_timeout_minutes * 60_000,
    windowsHide: true, shell: process.platform === 'win32' && command !== 'node',
  });
  if (run.error && !run.signal) throw run.error;
  if (run.signal) return { ran: true, problem: 'Acceptance test command was terminated (' + run.signal + '); limit is test_timeout_minutes = ' + config.test_timeout_minutes };
  if (run.status !== 0) return { ran: true, problem: 'Acceptance test command exited with code ' + run.status };
  return { ran: true };
}

export function hasReports(root: string): boolean {
  return reportFiles(join(root, RESULTS)).length > 0;
}

export function readReports(root: string): TestResult[] {
  const files = reportFiles(join(root, RESULTS));
  check(files.length, 'No JUnit/TRX reports in ' + RESULTS + '/. Configure test_command to write them there (see .sdd/settings.json).');
  return files.flatMap(path => {
    check(lstatSync(path).size <= 64 * 1024 * 1024, 'Test report exceeds 64 MiB: ' + path);
    return parseReport(readFileSync(path, 'utf8'));
  });
}

export type Verdict = 'passed' | 'failed' | 'skipped' | 'missing';
export type Evaluation = {
  verdicts: Map<string, Verdict>;
  failedTests: string[];
  unknown: string[];
  pending: string[];
};

/**
 * Per acceptance criterion: passed only if at least one test naming it passed and none failed.
 * `pending` are IDs that belong to not-yet-archived changes (fine); `unknown` are typos or retired IDs.
 */
export function evaluate(results: TestResult[], catalog: Catalog, pendingIds: Set<string>): Evaluation {
  const verdicts = new Map<string, Verdict>();
  const failedTests: string[] = [];
  const unknown = new Set<string>();
  const pending = new Set<string>();
  for (const entry of catalog.values()) if (entry.kind === 'AC') verdicts.set(entry.id, 'missing');
  const rank: Record<Verdict, number> = { missing: 0, skipped: 1, passed: 2, failed: 3 };
  for (const test of results) {
    if (test.outcome === 'failed') failedTests.push(test.name);
    for (const id of test.ids) {
      if (!verdicts.has(id)) {
        (pendingIds.has(id) ? pending : unknown).add(id);
        continue;
      }
      const next: Verdict = test.outcome;
      if (rank[next] > rank[verdicts.get(id)!]) verdicts.set(id, next);
    }
  }
  return { verdicts, failedTests, unknown: [...unknown].sort(), pending: [...pending].sort() };
}

import { existsSync, lstatSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { SaxesParser } from 'saxes';
import { check } from './requirements.ts';
import type { Catalog } from './requirements.ts';
import type { Settings } from './trace.ts';

type Outcome = 'passed' | 'failed' | 'skipped';
type TestResult = { name: string; ids: string[]; outcome: Outcome };
export type Manual = { reason: string; procedure: string; performed_by: string; date: string; result: 'passed' };
const AC = /\b[A-Z][A-Z0-9-]*-AC-\d{3,}\b/g;

function ids(text: string): string[] {
  return [...new Set(text.match(AC) ?? [])];
}

function attr(tag: { attributes: Record<string, unknown> }, name: string): string {
  const value = tag.attributes[name];
  return typeof value === 'string' ? value : '';
}

/** JUnit test names/properties and TRX names/categories. No external entities or DTDs. */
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
      current = { name: testName, ids: ids(testName + ' ' + attr(tag, 'classname')),
        outcome: ['notrun', 'disabled', 'skipped', 'notexecuted'].includes(status) ? 'skipped' : 'passed' };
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
  check(results.length > 0, 'Test report contains no testcase results');
  return results;
}

export function manualRecords(value: unknown, catalog: Catalog, changed: Set<string>): Map<string, Manual> {
  const result = new Map<string, Manual>();
  if (value === undefined) return result;
  check(value && typeof value === 'object' && !Array.isArray(value), 'x-sdd-manual must be a mapping');
  for (const [id, raw] of Object.entries(value)) {
    const entry = raw as Manual;
    check(catalog.get(id)?.kind === 'AC' && changed.has(id), 'Manual attestation must refer to an affected current AC: ' + id);
    check(entry && typeof entry.reason === 'string' && entry.reason.trim().length >= 10 &&
      typeof entry.procedure === 'string' && entry.procedure.trim().length >= 10 &&
      typeof entry.performed_by === 'string' && entry.performed_by.trim().length >= 3 &&
      typeof entry.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(entry.date) &&
      Number.isFinite(Date.parse(entry.date + 'T00:00:00Z')) &&
      new Date(entry.date + 'T00:00:00Z').toISOString().slice(0, 10) === entry.date &&
      entry.date <= new Date().toISOString().slice(0, 10) && entry.result === 'passed',
      'Manual AC requires reason, performed procedure, actor, date and result: ' + id);
    result.set(id, entry);
  }
  return result;
}

export function checkEvidence(
  results: TestResult[],
  catalog: Catalog,
  required: Set<string>,
  manual: Map<string, Manual>,
) {
  const errors: string[] = [];
  const passed = new Set<string>();
  const executed = new Set<string>();
  const linked = new Set<string>();
  for (const test of results) {
    if (test.outcome === 'failed') errors.push('Failed test: ' + test.name);
    for (const id of test.ids) {
      if (catalog.get(id)?.kind !== 'AC') {
        errors.push('Test report references unknown/retired AC: ' + id);
        continue;
      }
      linked.add(id);
      if (test.outcome !== 'skipped') executed.add(id);
      if (test.outcome === 'passed') passed.add(id);
    }
  }
  for (const id of required) {
    if (!passed.has(id) && !manual.has(id)) errors.push('No passed test for AC: ' + id);
  }
  return { errors, linked, executed, passed, manualReviewRequired: [...manual.keys()] };
}

/** Run the configured argv directly (no shell), deleting stale reports first. */
export function executeTests(root: string, config: Settings): TestResult[] {
  if (!config.test_command.length) return [];
  check(config.test_reports.length, 'Configured test command requires at least one report path');
  for (const path of config.test_reports) {
    const full = join(root, path);
    // Reports are confined to the ignored .sdd/results subtree by settings validation.
    if (existsSync(full)) {
      check(lstatSync(full).isFile(), 'Report must be a regular file: ' + path);
      rmSync(full);
    }
    mkdirSync(dirname(full), { recursive: true });
  }
  const [command, ...args] = config.test_command;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(command === 'node' ? process.execPath : command, args, {
    cwd: root, env, stdio: 'inherit', timeout: 15 * 60 * 1000, windowsHide: true,
  });
  if (result.error) throw result.error;
  check(result.status === 0, 'Product test command failed: ' + result.status);
  const results: TestResult[] = [];
  for (const path of config.test_reports) {
    const full = join(root, path);
    check(existsSync(full) && lstatSync(full).isFile(), 'Missing fresh test report: ' + path);
    check(lstatSync(full).size <= 32 * 1024 * 1024, 'Test report exceeds 32 MiB: ' + path);
    results.push(...parseReport(readFileSync(full, 'utf8')));
  }
  return results;
}

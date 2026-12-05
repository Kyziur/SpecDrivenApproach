#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  changes, changeDir, deltas, live, read, rel, settings, file, json,
  identifier, native, nativeJson, projectConfig, requireConfigured, rootCheck,
  validatedCatalog, requireFullHistory, dirty,
} from './core.ts';
import { buildCatalog, check, lookup, references, search, visibleLines } from './requirements.ts';
import { bounded } from './trace.ts';
import { nextId } from './history.ts';
import { bind, newChange, status, verify, finish, gate, evidence, reconcile, traceReport } from './lifecycle.ts';
import type { Entry } from './requirements.ts';

export { native, nextId, status, verify, finish, gate };

/** Read metadata, not full requirement content, into the model's context. */
export function catalog(root: string, query = '', limit = 20) {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const hits = [...live(root)].map(([id, path]) => {
    const source = read(path);
    const lines = visibleLines(source);
    const start = lines.find(x => /^##\s+Purpose(?:\s+#+)?\s*$/i.test(x.text));
    const end = start && lines.find(x => x.index > start.index && /^#{1,2}\s+/.test(x.text));
    const purpose = start ? lines.filter(x => x.index > start.index && (!end || x.index < end.index))
      .map(x => x.text).join(' ').replace(/\s+/g, ' ').trim().slice(0, 320) : '';
    const score = terms.filter(term => (id + ' ' + purpose).toLowerCase().includes(term)).length;
    return { id, purpose, score };
  }).filter(x => !terms.length || x.score > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return { matches: hits.length, truncated: hits.length > limit,
    returned: hits.slice(0, limit).map(({ id, purpose }) => ({ id, purpose })) };
}

export function context(root: string, selected: string[] = [], change?: string) {
  const specs = live(root);
  const entries = buildCatalog(specs);
  const primary = new Set(selected.map(identifier));
  let delta = new Map<string, string>();
  const artifacts: string[] = [];
  const related = new Set<string>();
  const referenced = new Set<string>();
  if (change) {
    const source = changeDir(root, change);
    delta = deltas(source);
    for (const id of delta.keys()) primary.add(id);
    const manifest = join(source, 'context.json');
    if (file(manifest)) {
      const data = json(manifest);
      check(Array.isArray(data?.read), 'Optional context.json requires a read array');
      for (const cap of data.read) primary.add(identifier(cap));
    }
    for (const name of ['proposal.md', 'design.md', 'tasks.md', 'context.json', '.openspec.yaml']) {
      const path = join(source, name);
      if (file(path)) {
        artifacts.push(rel(root, path));
        if (name === 'proposal.md') {
          // Explicit capability references and requirement IDs in the actual proposal are useful hints.
          for (const cap of specs.keys()) if (read(path).includes('\x60' + cap + '\x60')) related.add(cap);
          for (const id of references(read(path))) referenced.add(id);
        }
      }
    }
    for (const path of delta.values()) for (const id of references(read(path))) referenced.add(id);
  }
  check(primary.size || change, 'Select capability IDs or a change');
  for (const cap of primary) check(specs.has(cap) || delta.has(cap), 'Unknown capability: ' + cap);
  for (const entry of entries.values()) {
    if (primary.has(entry.capability)) for (const id of references(entry.body)) referenced.add(id);
    else if (references(entry.body).some(id => primary.has(entries.get(id)?.capability ?? ''))) related.add(entry.capability);
  }
  for (const id of referenced) {
    const entry = entries.get(id);
    if (entry && !primary.has(entry.capability)) related.add(entry.capability);
  }
  for (const cap of primary) related.delete(cap);
  return {
    living: [...primary].sort().filter(cap => specs.has(cap)).map(cap => rel(root, specs.get(cap)!)),
    deltas: [...delta.values()].map(path => rel(root, path)), artifacts,
    consider_related: bounded([...related].sort()),
    referenced_requirement_ids: bounded([...referenced].sort()),
    new_capabilities: [...delta.keys()].filter(cap => !specs.has(cap)),
  };
}

function displayEntry(root: string, entry: Entry) {
  const { body, ...meta } = entry;
  return { ...meta, path: rel(root, entry.path) };
}

/** Installation does not activate a required gate. Establish and review the baseline first. */
function activate(root: string) {
  rootCheck(root);
  requireFullHistory(root);
  check(!dirty(root), 'Activation requires a clean, committed, reviewed baseline');
  const config = settings(root);
  requireConfigured(config);
  projectConfig(root);
  check(!changes(root).length, 'Reconcile or move active changes before baseline activation');
  const current = validatedCatalog(root);
  const trace = traceReport(root, current);
  check(!trace.errors.length, 'Invalid trace references: ' + JSON.stringify(bounded(trace.errors)));
  native(root, 'validate', '--archived');
  const copied: string[] = [];
  const pending = new Map<string, Buffer>();
  for (const name of ['sdd.yml', 'sdd-evidence.yml']) {
    const path = join(root, '.github/workflows', name);
    const bytes = readFileSync(join(root, '.sdd/workflows', name));
    if (existsSync(path)) {
      check(readFileSync(path).equals(bytes), 'Existing workflow differs: ' + name + '; review manually');
    } else {
      pending.set(path, bytes);
    }
  }
  for (const [path, bytes] of pending) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
    copied.push(rel(root, path));
  }
  return {
    activation: 'review-and-commit-workflows',
    copied,
    legacyCoverageGaps: {
      implementation: trace.missingImplementation.length,
      acceptance: trace.missingVerification.length,
    },
    next: 'Merge reviewed baseline first; enable trusted status and evidence checks in branch protection',
  };
}

function usage() {
  return [
    'sdd [--root PATH] COMMAND',
    '  status [--base REF] | catalog [query] | search [query] | show ID | related ID',
    '  context [capability...] [--change id] | trace ID | next-id DOMAIN KIND',
    '  coverage [--capability ID | --id ID] | validate | activate',
    '  new CHANGE [--base REF] | bind CHANGE --base REF [--rebind]',
    '  instructions CHANGE ARTIFACT | verify CHANGE | finish CHANGE',
    '  gate --base REF [--head REF] [--proposal] | evidence --base REF',
    '  reconcile --base REF [--apply] [--reopen]',
  ].join('\n');
}

export function main(argv = process.argv.slice(2)) {
  try {
    if (!argv.length || argv.includes('--help') || argv.includes('-h')) {
      console.log(usage());
      return 0;
    }
    const { values, positionals } = parseArgs({
      args: argv, allowPositionals: true,
      options: {
        root: { type: 'string' }, change: { type: 'string' }, base: { type: 'string' },
        head: { type: 'string' }, limit: { type: 'string' }, capability: { type: 'string' },
        id: { type: 'string' }, proposal: { type: 'boolean' }, apply: { type: 'boolean' },
        rebind: { type: 'boolean' }, reopen: { type: 'boolean' },
      },
    });
    const root = resolve(values.root ?? '.');
    const [command, ...args] = positionals;
    const max = Number(values.limit ?? 20);
    check(Number.isInteger(max) && max >= 1 && max <= 100, 'Limit must be 1..100');
    const one = () => {
      check(args.length === 1, 'Expected one argument for ' + command);
      return args[0];
    };
    const base = () => {
      check(values.base, 'Provide --base REF');
      return values.base;
    };
    const canon = () => buildCatalog(live(root));
    let out: unknown;
    switch (command) {
      case 'catalog':
        out = catalog(root, args.join(' '), max);
        break;
      case 'search':
        out = search(canon(), args.join(' '), max);
        break;
      case 'show': {
        const entry = lookup(canon(), one());
        out = { ...displayEntry(root, entry), markdown: entry.body };
        break;
      }
      case 'related': {
        const c = canon();
        const entry = lookup(c, one());
        const family = entry.parent ?? entry.id;
        const refs = new Set(references(entry.body));
        out = bounded([...c.values()].filter(e => e.id !== entry.id &&
          (e.id === family || e.parent === family || refs.has(e.id) || references(e.body).includes(entry.id))).map(e => displayEntry(root, e)), max);
        break;
      }
      case 'context':
        out = context(root, args, values.change);
        break;
      case 'trace': {
        const c = canon();
        const entry = lookup(c, one());
        const r = traceReport(root, c);
        const row = (id: string) => {
          const value = r.rows.get(id)!;
          return { ...value, implementation: bounded(value.implementation, max), candidates: bounded(value.candidates, max) };
        };
        out = {
          ...row(entry.id), requirement: displayEntry(root, entry),
          scenarios: bounded([...c.values()].filter(e => e.parent === entry.id).map(e => row(e.id)), max),
          note: 'Static candidates are navigation, not executed or passed tests.',
        };
        break;
      }
      case 'next-id':
        check(args.length === 2, 'Usage: sdd next-id DOMAIN KIND');
        out = nextId(root, args[0], args[1]);
        break;
      case 'coverage': {
        const r = traceReport(root);
        check(!values.id || !values.capability, 'Choose --id or --capability, not both');
        const rows = [...r.rows.values()].filter(row =>
          (!values.id || row.id === values.id) && (!values.capability || row.capability === values.capability));
        out = {
          counts: r.counts, missingImplementation: bounded(r.missingImplementation, max),
          missingTestCandidates: bounded(r.missingVerification, max), errors: bounded(r.errors, max),
          ...((values.id || values.capability) ? { rows: bounded(rows.map(row => ({
            ...row, implementation: bounded(row.implementation, max), candidates: bounded(row.candidates, max),
          })), max) } : {}),
          note: 'Coverage is static navigation; execution is reported by verify/evidence.',
        };
        break;
      }
      case 'status':
        out = status(root, values.base);
        break;
      case 'validate': {
        projectConfig(root);
        const c = validatedCatalog(root);
        const r = traceReport(root, c);
        check(!r.errors.length, 'Invalid trace references: ' + JSON.stringify(bounded(r.errors, max)));
        out = { validated: true, counts: r.counts, legacyGaps: {
          implementation: r.missingImplementation.length, acceptance: r.missingVerification.length,
        } };
        break;
      }
      case 'activate':
        out = activate(root);
        break;
      case 'new':
        out = newChange(root, one(), values.base ?? 'HEAD');
        break;
      case 'bind':
        out = bind(root, one(), base(), values.rebind);
        break;
      case 'instructions':
        check(args.length === 2, 'Usage: sdd instructions CHANGE ARTIFACT');
        changeDir(root, args[0]);
        out = nativeJson(root, 'instructions', identifier(args[1]), '--change', args[0]);
        break;
      case 'verify': {
        const id = one();
        const result = verify(root, id);
        out = { verified: id, evidence: result.evidence, next: 'finish' };
        break;
      }
      case 'finish':
        out = finish(root, one());
        break;
      case 'gate':
        out = gate(root, base(), values.head, values.proposal);
        break;
      case 'evidence':
        out = evidence(root, base());
        break;
      case 'reconcile':
        out = reconcile(root, base(), values.apply, values.reopen);
        break;
      default:
        throw new Error(usage());
    }
    console.log(JSON.stringify(out, null, 2));
    return 0;
  } catch (error) {
    console.error('SDD: ' + (error as Error).message.slice(0, 8000));
    return 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main();
}

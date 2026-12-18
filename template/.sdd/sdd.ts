#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  catalogOf, changeDir, changes, deltas, file, live, nameOf, nativeProgress, nativeRaw, projectConfig, read, rel,
  validateNative,
} from './core.ts';
import { check, headingIds, lookup, references, requirementId, search, visibleLines } from './requirements.ts';
import { activeCriteriaCount, livingIds, specDiff } from './specdiff.ts';
import { nextId, touchedByDelta } from './history.ts';
import { bounded, checkCommand, ci, examplesCommand, finish, gaps, newChange, rebase, status } from './lifecycle.ts';

function purposeOf(path: string): string {
  const lines = visibleLines(read(path));
  const start = lines.find(x => /^##\s+Purpose\s*$/i.test(x.text));
  if (!start) return '';
  const end = lines.find(x => x.index > start.index && /^#{1,2}\s/.test(x.text));
  return lines.filter(x => x.index > start.index && (!end || x.index < end.index)).map(x => x.text)
    .join(' ').replace(/\s+/g, ' ').trim().slice(0, 320);
}

/** Business capabilities and requirements matching a query: metadata only, never whole documents. */
export function find(root: string, query: string, limit = 20) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const capabilities = [...live(root)].map(([id, path]) => {
    const purpose = purposeOf(path);
    const text = (id + ' ' + purpose).toLowerCase();
    return { id, purpose, score: terms.filter(t => text.includes(t)).length };
  }).filter(c => !terms.length || c.score > 0).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const requirements = search(catalogOf(root), query, limit);
  return {
    capabilities: bounded(capabilities.map(({ id, purpose }) => ({ id, purpose })), limit),
    requirements: { total: requirements.matches, items: requirements.returned, ...(requirements.truncated ? { truncated: true } : {}) },
    next: 'sdd show CAPABILITY or sdd show ID',
  };
}

/** One requirement (with its scenarios), one capability outline, or one active change. */
export function show(root: string, target: string) {
  if (/^[A-Z]/.test(target)) {
    const catalog = catalogOf(root);
    const entry = lookup(catalog, requirementId(target));
    return {
      id: entry.id, kind: entry.kind, title: entry.title, capability: entry.capability, parent: entry.parent,
      manual: entry.manual, path: rel(root, entry.path), markdown: entry.body,
      references: references(entry.body).filter(id => id !== entry.id && catalog.get(id)?.parent !== entry.id),
      referencedBy: [...catalog.values()].filter(e => e.kind !== 'AC' && e.id !== entry.id && references(e.body).includes(entry.id)).map(e => e.id),
    };
  }
  const spec = live(root).get(target);
  if (spec) {
    const catalog = catalogOf(root);
    const requirements = [...catalog.values()].filter(e => e.capability === target && e.kind !== 'AC').map(r => ({
      id: r.id, title: r.title,
      acceptance: [...catalog.values()].filter(a => a.parent === r.id).map(a => ({ id: a.id, title: a.title, ...(a.manual ? { manual: true } : {}) })),
    }));
    return { capability: target, path: rel(root, spec), purpose: purposeOf(spec), requirements, next: 'sdd show ID for full wording' };
  }
  const path = changeDir(root, target);
  const { removed } = touchedByDelta(path);
  const ids = [...deltas(path).values()].flatMap(p => [...headingIds(read(p))]);
  let tasks: string | undefined;
  try { const p = nativeProgress(root, target); tasks = p.complete + '/' + p.total; } catch { tasks = undefined; }
  return {
    change: target,
    files: ['proposal.md', 'design.md', 'tasks.md'].filter(n => file(join(path, n))).map(n => rel(root, join(path, n))),
    deltas: [...deltas(path)].map(([cap, p]) => ({ capability: cap, path: rel(root, p), living: live(root).has(cap) ? rel(root, live(root).get(cap)!) : null })),
    requirementIds: [...new Set(ids)].sort(), removed: [...removed].sort(), tasks,
    next: 'Read the deltas and the living specs they modify; sdd check ' + target + ' while implementing',
  };
}

export function ids(root: string) {
  return livingIds(root);
}

export function validate(root: string) {
  projectConfig(root);
  const catalog = catalogOf(root);
  validateNative(root, catalog, live(root).keys());
  const entries = [...catalog.values()];
  const factoryPath = join(root, '.sdd/factory.json');
  let threshold = 10;
  if (file(factoryPath)) {
    const configured = JSON.parse(read(factoryPath)).max_slice_criteria;
    if (configured !== undefined) {
      check(Number.isInteger(configured) && configured > 0, '.sdd/factory.json max_slice_criteria must be a positive integer');
      threshold = configured;
    }
  }
  const warnings = changes(root).flatMap(path => {
    const id = nameOf(path);
    const count = activeCriteriaCount(root, id);
    return count > threshold
      ? [`${id}: ${count} acceptance criteria, more than ${threshold} for one work item; split it along the capability map`]
      : [];
  });
  return {
    valid: true, capabilities: live(root).size,
    requirements: entries.filter(e => e.kind !== 'AC').length,
    acceptanceCriteria: entries.filter(e => e.kind === 'AC').length,
    manual: entries.filter(e => e.manual).length,
    activeChanges: changes(root).map(nameOf), warnings,
  };
}

const USAGE = `sdd [--root PATH] COMMAND

Understand the business
  status                     what is in progress and what to do next
  find QUERY                 capabilities and requirements matching words
  show ID|CAPABILITY|CHANGE  one requirement, a capability outline or a change
  ids                        list living requirement and acceptance-criterion IDs
  spec-diff [--base REF]     classify specification changes from the base to the working tree

Change code only (refactor, fix, rewrite)
  check [--all]              run acceptance tests; list business criteria that fail
  check --require ID,...     also require these criteria (a work item that delivers them)

Change the business
  new CHANGE                 start an OpenSpec change (proposal, requirement delta, tasks)
  check CHANGE               check the code against the specs as they will be after CHANGE
  finish CHANGE              check, then archive CHANGE into the living specs
                             (stops when a changed criterion's test did not change; --confirm-tests)
  rebase CHANGE [--resolved] after git rebase: reopen if archived, list requirements changed on the
                             base; re-anchor once they are merged into the delta

Other
  gaps                       work main still owes: active changes, criteria no test names yet
  next-id DOMAIN KIND        next free ID, e.g. next-id LOAN AC
  examples [CHANGE]          write scenario example tables to .sdd/examples.json (check does this too)
  validate                   validate all living specs
  ci --base SHA [--report-only]   pull-request check (base-owned)
  openspec ARGS...           run the pinned OpenSpec CLI`;

export function main(argv = process.argv.slice(2)) {
  let root = resolve('.');
  const args = [...argv];
  const at = args.indexOf('--root');
  if (at >= 0) {
    root = resolve(args[at + 1] ?? '.');
    args.splice(at, 2);
  }
  if (args[0] === 'openspec') {
    const run = nativeRaw(root, args.slice(1));
    process.stdout.write(run.stdout);
    process.stderr.write(run.stderr);
    return run.status ?? 1;
  }
  try {
    if (!args.length || args.includes('--help') || args.includes('-h')) {
      console.log(USAGE);
      return 0;
    }
    const { values, positionals } = parseArgs({
      args, allowPositionals: true,
      options: {
        base: { type: 'string' }, all: { type: 'boolean' }, 'report-only': { type: 'boolean' }, limit: { type: 'string' },
        resolved: { type: 'boolean' }, 'confirm-tests': { type: 'boolean' }, require: { type: 'string', multiple: true },
      },
    });
    const [command, ...rest] = positionals;
    const one = () => {
      check(rest.length === 1, 'Usage: sdd ' + command + ' NAME');
      return rest[0];
    };
    const limit = Number(values.limit ?? 20);
    check(Number.isInteger(limit) && limit >= 1 && limit <= 100, 'Limit must be 1..100');
    let out: unknown;
    let failed = false;
    switch (command) {
      case 'status': out = status(root); break;
      case 'find': out = find(root, rest.join(' '), limit); break;
      case 'show': out = show(root, one()); break;
      case 'ids':
        check(rest.length === 0, 'Usage: sdd ids');
        out = ids(root);
        break;
      case 'spec-diff':
        check(rest.length === 0, 'Usage: sdd spec-diff [--base REF]');
        out = specDiff(root, values.base);
        break;
      case 'new': out = newChange(root, one(), values.base); break;
      case 'check': {
        check(rest.length <= 1, 'Usage: sdd check [CHANGE] [--all] [--require ID,...]');
        const require = (values.require ?? []).flatMap(v => v.split(/[\s,]+/)).filter(Boolean);
        const { result } = checkCommand(root, rest[0], { all: values.all, require });
        out = result;
        failed = result.result !== 'pass';
        break;
      }
      case 'gaps': out = gaps(root); break;
      case 'finish': out = finish(root, one(), values['confirm-tests']); break;
      case 'rebase': out = rebase(root, one(), values.base, values.resolved); break;
      case 'next-id':
        check(rest.length === 2, 'Usage: sdd next-id DOMAIN KIND');
        out = nextId(root, rest[0], rest[1]);
        break;
      case 'validate': out = validate(root); break;
      case 'examples':
        check(rest.length <= 1, 'Usage: sdd examples [CHANGE]');
        out = examplesCommand(root, rest[0]);
        break;
      case 'ci': {
        check(values.base, 'Usage: sdd ci --base SHA');
        const result = ci(root, values.base, values['report-only']);
        out = result;
        break;
      }
      default: throw new Error(USAGE);
    }
    // Agents read piped output: compact JSON costs fewer tokens; people at a terminal get it indented.
    console.log(JSON.stringify(out, null, process.stdout.isTTY ? 2 : undefined));
    return failed ? 1 : 0;
  } catch (error) {
    console.error('SDD: ' + (error as Error).message.slice(0, 8000));
    return 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main();
}

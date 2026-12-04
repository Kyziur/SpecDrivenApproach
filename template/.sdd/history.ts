import { join } from 'node:path';
import {
  archives, deltas, read, changes, git, requireFullHistory, commitSpecs,
  temp, fromSnapshot, identifier,
} from './core.ts';
import { buildCatalog, headingIds, check, deltaOperations } from './requirements.ts';
import type { Catalog } from './requirements.ts';
import type { Snapshot } from './core.ts';

export function catalogOf(specs: Snapshot): Catalog {
  return temp('sdd-catalog-', root => {
    fromSnapshot(root, specs);
    return buildCatalog(new Map([...specs.keys()].map(cap => [cap, join(root, 'openspec/specs', cap, 'spec.md')])));
  });
}

function historicalIds(root: string, revision: string, prefix: string): Set<string> {
  requireFullHistory(root);
  // Pickaxe only selects candidate revisions. Inspect their full spec snapshots with the
  // fence-aware heading reader; a match in an example is not a retired requirement.
  const pattern = '^(### Requirement:|#### Scenario:)[[:space:]]+\\[' + prefix;
  const commits = git(root, 'log', '--full-history', '--root', '--format=%H', '-G', pattern,
    revision, '--', 'openspec/specs').trim().split(/\r?\n/).filter(Boolean);
  const ids = new Set<string>();
  for (const sha of commits) {
    for (const source of commitSpecs(root, sha).values()) {
      for (const id of headingIds(source)) if (id.startsWith(prefix.replace(/\\\]$/, ''))) ids.add(id);
    }
  }
  return ids;
}

export function archiveIds(root: string): Set<string> {
  const ids = new Set<string>();
  for (const archive of archives(root)) {
    for (const path of deltas(archive).values()) {
      const source = read(path);
      for (const id of headingIds(source)) ids.add(id);
      for (const id of deltaOperations(source).touched) ids.add(id);
    }
  }
  return ids;
}

export function knownRetired(
  gitRoot: string, prior: Catalog, next: Catalog, base: string, historyRoot: string,
): Set<string> {
  const ids = archiveIds(historyRoot);
  for (const id of next.keys()) {
    if (!prior.has(id) && historicalIds(gitRoot, base, id + '\\]').has(id)) ids.add(id);
  }
  return ids;
}

export function nextId(root: string, domain: string, kind: string) {
  check(/^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*$/.test(domain), 'Domain must use uppercase kebab-case');
  check(['FR', 'BR', 'NFR', 'AC'].includes(kind), 'Kind must be FR, BR, NFR or AC');
  const prefix = domain + '-' + kind + '-';
  const ids = new Set([...archiveIds(root), ...historicalIds(root, 'HEAD', prefix)]);
  const specs = commitSpecs(root, 'HEAD');
  for (const value of specs.values()) for (const id of headingIds(value)) ids.add(id);
  for (const change of changes(root)) {
    for (const path of deltas(change).values()) for (const id of headingIds(read(path))) ids.add(id);
  }
  let max = 0;
  for (const id of ids) {
    const suffix = id.slice(prefix.length);
    if (id.startsWith(prefix) && /^\d{3,}$/.test(suffix)) max = Math.max(max, Number(suffix));
  }
  check(Number.isSafeInteger(max + 1), 'Identifier sequence exceeds safe integer range');
  return {
    candidate: prefix + String(max + 1).padStart(3, '0'),
    reserved: false,
    warning: 'Candidate only; add it to the delta and revalidate after rebasing',
  };
}

export function touchedByDelta(source: string): { touched: Set<string>; removed: Set<string> } {
  const touched = new Set<string>();
  const removed = new Set<string>();
  for (const path of deltas(source).values()) {
    const operations = deltaOperations(read(path));
    for (const id of operations.touched) touched.add(id);
    for (const id of operations.removed) removed.add(id);
  }
  return { touched, removed };
}

/** A same-ID content edit on another branch is a conflict even when native replay could overwrite it. */
export function checkConflict(original: Catalog, current: Catalog, touched: Set<string>) {
  for (const id of touched) {
    const a = original.get(id);
    const b = current.get(id);
    check((!a && !b) || (a && b && a.body === b.body && a.capability === b.capability && a.parent === b.parent),
      'Concurrent requirement conflict: ' + id + '; reconcile the delta against current baseline, then explicitly bind again');
  }
}

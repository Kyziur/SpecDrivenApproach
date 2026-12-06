import { archives, deltas, read, changes, git, requireFullHistory, commitSpecs } from './core.ts';
import { headingIds, check, deltaOperations } from './requirements.ts';
import type { Catalog } from './requirements.ts';

/** IDs that ever appeared as headings in living specs, found with pickaxe and read from real snapshots. */
function historicalIds(root: string, revision: string, prefix: string): Set<string> {
  requireFullHistory(root);
  const pattern = '^(### Requirement:|#### Scenario:)[[:space:]]+\\[' + prefix;
  const commits = git(root, 'log', '--full-history', '--root', '--format=%H', '-G', pattern,
    revision, '--', 'openspec/specs').trim().split(/\r?\n/).filter(Boolean);
  const plain = prefix.replace(/\\\]$/, '');
  const ids = new Set<string>();
  for (const sha of commits) {
    for (const source of commitSpecs(root, sha).values()) {
      for (const id of headingIds(source)) if (id.startsWith(plain)) ids.add(id);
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

/** Newly introduced IDs must never have existed before (archives or living-spec history). */
export function knownRetired(gitRoot: string, prior: Catalog, next: Catalog, revision: string, historyRoot: string): Set<string> {
  const ids = archiveIds(historyRoot);
  for (const id of next.keys()) {
    if (!prior.has(id) && historicalIds(gitRoot, revision, id + '\\]').has(id)) ids.add(id);
  }
  return ids;
}

export function nextId(root: string, domain: string, kind: string) {
  check(/^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*$/.test(domain), 'Domain must be uppercase, e.g. LOAN');
  check(['FR', 'BR', 'NFR', 'AC'].includes(kind), 'Kind must be FR, BR, NFR or AC');
  const prefix = domain + '-' + kind + '-';
  const ids = new Set([...archiveIds(root), ...historicalIds(root, 'HEAD', prefix)]);
  for (const value of commitSpecs(root, 'HEAD').values()) for (const id of headingIds(value)) ids.add(id);
  for (const change of changes(root)) {
    for (const path of deltas(change).values()) for (const id of headingIds(read(path))) ids.add(id);
  }
  let max = 0;
  for (const id of ids) {
    const suffix = id.slice(prefix.length);
    if (id.startsWith(prefix) && /^\d{3,}$/.test(suffix)) max = Math.max(max, Number(suffix));
  }
  return { candidate: prefix + String(max + 1).padStart(3, '0'), note: 'Candidate only; parallel branches may pick the same one' };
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

/** Requirements the change rewrites that someone else changed after the change was started. */
export function conflicts(original: Catalog, current: Catalog, touched: Set<string>): string[] {
  return [...touched].filter(id => {
    const a = original.get(id);
    const b = current.get(id);
    return !((!a && !b) || (a && b && a.body === b.body && a.capability === b.capability));
  }).sort();
}

import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { Catalog } from './requirements.ts';

export type Settings = {
  version: 3;
  excluded_paths?: string[];
  source_paths: string[];
  test_paths: string[];
  product_paths: string[];
  source_extensions: string[];
  test_extensions: string[];
  test_command: string[];
  test_reports: string[];
};
export type Link = { path: string; line: number };
export type Trace = { id: string; kind: string; title: string; capability: string; implementation: Link[]; candidates: Link[] };

// Implementation references are navigation, never evidence of semantics.
const MARKER = /^\s*(?:\/\/|#|--|\/\*|\*|<!--)\s*sdd:implements\s+([A-Z0-9-]+(?:[ ,]+[A-Z0-9-]+)*)\s*(?:\*\/|-->)?\s*$/;
const LOOKS_LIKE_MARKER = /^\s*(?:\/\/|#|--|\/\*|\*|<!--)\s*(?:\*\s*)?@?sdd\s*:\s*\w+/i;
const TEST_ID = /(?:\[(?<bracket>[A-Z][A-Z0-9-]*-AC-\d{3,})\]|["'](?<quoted>[A-Z][A-Z0-9-]*-AC-\d{3,})["'])/g;

export function under(path: string, prefixes: string[]): boolean {
  return prefixes.some(prefix => {
    const canonical = prefix.replace(/\/$/, '');
    return path === canonical || path.startsWith(canonical + '/');
  });
}

function extensionAllowed(path: string, extensions: string[]): boolean {
  return extensions.includes(extname(path).toLowerCase());
}

export function report(root: string, config: Settings, catalog: Catalog, paths: string[]) {
  const rows = new Map<string, Trace>([...catalog.values()].map(e => [
    e.id, { id: e.id, kind: e.kind, title: e.title, capability: e.capability, implementation: [], candidates: [] },
  ]));
  const errors: string[] = [];
  for (const path of paths) {
    const test = under(path, config.test_paths) && extensionAllowed(path, config.test_extensions);
    const source = under(path, [...config.source_paths, ...config.product_paths]) && extensionAllowed(path, config.source_extensions);
    if (!source && !test) continue;
    const full = join(root, path);
    if (!existsSync(full) || !lstatSync(full).isFile()) continue;
    const bytes = readFileSync(full);
    if (bytes.includes(0)) continue;
    for (const [index, text] of bytes.toString('utf8').split(/\r?\n/).entries()) {
      const link = { path, line: index + 1 };
      const label = path + ':' + link.line + ': ';
      const marker = text.match(MARKER);
      if (marker) {
        if (!source || test) {
          errors.push(label + 'implementation marker outside configured source paths');
        } else {
          for (const id of marker[1].split(/[ ,]+/)) {
            const row = rows.get(id);
            if (!row || row.kind === 'AC') errors.push(label + 'unknown/retired or wrong-kind implementation ID ' + id);
            else row.implementation.push(link);
          }
        }
      } else if (LOOKS_LIKE_MARKER.test(text)) {
        errors.push(label + 'malformed or obsolete SDD marker; test evidence comes from runner reports');
      }
      // A test-name/trait literal is only a navigation candidate; comments do not count as candidates.
      if (test && !/^\s*(?:\/\/|#|--|\/\*|\*|<!--)/.test(text)) {
        for (const match of text.matchAll(TEST_ID)) {
          const id = match.groups!.bracket ?? match.groups!.quoted;
          const row = rows.get(id);
          if (!row || row.kind !== 'AC') errors.push(label + 'unknown/retired AC reference ' + id);
          else row.candidates.push(link);
        }
      }
    }
  }
  const requirements = [...rows.values()].filter(row => row.kind !== 'AC');
  const acceptance = [...rows.values()].filter(row => row.kind === 'AC');
  return {
    rows, errors,
    missingImplementation: requirements.filter(row => row.kind !== 'NFR' && !row.implementation.length).map(row => row.id),
    missingVerification: acceptance.filter(row => !row.candidates.length).map(row => row.id),
    counts: {
      requirements: requirements.length,
      implementationMapped: requirements.filter(row => row.implementation.length).length,
      acceptance: acceptance.length,
      testCandidates: acceptance.filter(row => row.candidates.length).length,
    },
  };
}

export type TraceReport = ReturnType<typeof report>;

/** Require coverage of changed requirements and prevent loss of previously mapped implementation. */
export function ratchet(before: TraceReport, after: TraceReport, changed: Set<string>) {
  const errors = [...after.errors];
  for (const id of after.missingImplementation) {
    if (changed.has(id) || before.rows.get(id)?.implementation.length) {
      errors.push('Missing implementation mapping: ' + id);
    }
  }
  // Existing mapped acceptance criteria and affected/new criteria must appear in real test reports,
  // except for explicit, change-bound manual verification. Static candidates are not proof.
  const required = new Set<string>();
  for (const row of after.rows.values()) {
    if (row.kind === 'AC' && (changed.has(row.id) || before.rows.get(row.id)?.candidates.length || row.candidates.length)) {
      required.add(row.id);
    }
  }
  return { errors, required };
}

export function bounded<T>(values: T[], limit = 20) {
  return { total: values.length, returned: values.slice(0, limit), truncated: values.length > limit };
}

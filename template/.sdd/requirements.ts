import { readFileSync } from 'node:fs';

export type Kind = 'FR' | 'BR' | 'NFR' | 'AC';
export type Entry = {
  id: string;
  kind: Kind;
  title: string;
  capability: string;
  path: string;
  line: number;
  end: number;
  body: string;
  parent?: string;
  /** Requirement heading and prose before its first scenario. */
  ruleText?: string;
  /** Business-approved manual verification procedure (scenario line `- **MANUAL**: ...`). */
  manual?: string;
  /** Rows of the scenario's examples table, keyed by column header. Tests read them from .sdd/examples.json. */
  examples?: Record<string, string>[];
};
export type Catalog = Map<string, Entry>;

const ID = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-(FR|BR|NFR|AC)-[0-9]{3,}$/;
const REQUIREMENT = /^### Requirement: \[([^\]]+)\] (.+)$/;
const SCENARIO = /^#### Scenario: \[([^\]]+)\] (.+)$/;
const MANUAL = /^\s*[-*]\s+\*\*MANUAL:?\*\*:?\s*(\S.*)$/m;

export function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

export function requirementId(value: unknown): string {
  check(typeof value === 'string' && ID.test(value), 'Invalid requirement ID: ' + String(value));
  return value;
}

export function normalized(source: string): string {
  return source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

/** Match the upstream fence boundaries; parser parity is independently checked via public show JSON. */
export function visibleLines(source: string): { text: string; index: number }[] {
  let fence: { marker: string; length: number } | undefined;
  const result: { text: string; index: number }[] = [];
  for (const [index, text] of normalized(source).split('\n').entries()) {
    if (fence) {
      const closing = text.match(/^\s*([\x60]{3,}|~{3,})\s*$/);
      if (closing && closing[1][0] === fence.marker && closing[1].length >= fence.length) {
        fence = undefined;
      }
      continue;
    }
    const opening = text.match(/^\s*([\x60]{3,}|~{3,})(.*)/);
    if (opening && !(opening[1][0] === '\x60' && opening[2].includes('\x60'))) {
      fence = { marker: opening[1][0], length: opening[1].length };
      continue;
    }
    result.push({ text, index });
  }
  return result;
}

function headingTitle(value: string): string {
  return value.replace(/[ \t]+#+[ \t]*$/, '').trim();
}

export function parseSpec(path: string, capability: string, source = readFileSync(path, 'utf8')): Entry[] {
  const lines = normalized(source).split('\n');
  const entries: Entry[] = [];
  let inRequirements = false;
  let sectionCount = 0;
  let parent: Entry | undefined;
  let scenario: Entry | undefined;

  const closeScenario = (index: number) => {
    if (scenario) scenario.end = index;
    scenario = undefined;
  };
  const closeRequirement = (index: number) => {
    closeScenario(index);
    if (parent) parent.end = index;
    parent = undefined;
  };

  for (const { text, index } of visibleLines(source)) {
    const header = text.match(/^(#{1,6})\s+(.+)$/);
    if (header && header[1].length <= 2) {
      closeRequirement(index);
      inRequirements = header[1].length === 2 && headingTitle(header[2]).toLowerCase() === 'requirements';
      if (inRequirements) sectionCount++;
      continue;
    }
    // A native-looking noncanonical header must fail, not disappear from coverage.
    const nativeRequirement = /^###\s*Requirement:/i.test(text);
    const nativeScenario = /^####\s*Scenario:/i.test(text);
    if (!inRequirements) {
      check(!nativeRequirement && !nativeScenario, path + ':' + (index + 1) + ': requirement outside Requirements section');
      continue;
    }
    const level = header?.[1].length;
    if (level !== 3 && level !== 4 && !nativeRequirement && !nativeScenario) {
      if (level && level > 4) {
        check(scenario, path + ':' + (index + 1) + ': nested heading requires a scenario');
      }
      continue;
    }

    const isScenario = level === 4 || nativeScenario;
    const match = text.match(isScenario ? SCENARIO : REQUIREMENT);
    check(match, path + ':' + (index + 1) + ': canonical requirement/scenario heading needs [STABLE-ID] and a title');
    const id = requirementId(match[1]);
    const kind = id.match(ID)![1] as Kind;
    check(isScenario === (kind === 'AC'), path + ':' + (index + 1) + ': scenarios use AC, requirements use FR/BR/NFR');
    if (isScenario) {
      closeScenario(index);
      check(parent, path + ':' + (index + 1) + ': orphan scenario ' + id);
      parent.ruleText ??= lines.slice(parent.line - 1, index).join('\n').trimEnd();
    } else {
      closeRequirement(index);
    }
    const title = headingTitle(match[2]);
    check(title.length > 0, path + ':' + (index + 1) + ': missing title');
    const entry: Entry = {
      id, kind, title, capability, path, line: index + 1, end: 0, body: '',
      ...(isScenario ? { parent: parent!.id } : {}),
    };
    entries.push(entry);
    if (isScenario) scenario = entry;
    else parent = entry;
  }
  closeRequirement(lines.length);
  check(sectionCount === 1, path + ': expected exactly one Requirements section');
  check(entries.some(e => e.kind !== 'AC'), 'No requirements in ' + path);
  for (const entry of entries) {
    entry.body = lines.slice(entry.line - 1, entry.end).join('\n').trimEnd();
    if (entry.kind === 'AC') {
      check(entry.body.split('\n').slice(1).join('\n').trim(), entry.id + ': empty scenario');
      const visible = visibleLines(entry.body).map(line => line.text).join('\n');
      const manual = visible.match(MANUAL);
      if (manual) entry.manual = manual[1].trim();
      const examples = examplesTable(entry.id, visible);
      if (examples) entry.examples = examples;
    } else {
      check(entries.some(e => e.parent === entry.id), entry.id + ': no acceptance criteria');
    }
  }
  return entries;
}

export function buildCatalog(files: Map<string, string>): Catalog {
  const result: Catalog = new Map();
  for (const [capability, path] of files) {
    for (const entry of parseSpec(path, capability)) {
      check(!result.has(entry.id), 'Duplicate stable ID: ' + entry.id + ' in ' + result.get(entry.id)?.path + ' and ' + path);
      result.set(entry.id, entry);
    }
  }
  return result;
}

export function checkContinuity(
  before: Catalog,
  after: Catalog,
  retired = new Set<string>(),
  explicitlyRemoved = new Set<string>(),
) {
  for (const entry of after.values()) {
    const old = before.get(entry.id);
    check(old || !retired.has(entry.id), 'Retired ID cannot be reused: ' + entry.id);
    check(!old || (old.kind === entry.kind && (old.parent === entry.parent || (old.parent && explicitlyRemoved.has(old.parent) && !after.has(old.parent)))), 'Stable ID changed identity/parent: ' + entry.id);
  }
  for (const entry of before.values()) {
    if (after.has(entry.id)) continue;
    check(explicitlyRemoved.has(entry.id) || (entry.parent && explicitlyRemoved.has(entry.parent) && !after.has(entry.parent)),
      'Unacknowledged removal of stable ID: ' + entry.id);
  }
}

const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
const isRow = (line: string) => line.trim().startsWith('|');

/** One Markdown table per scenario: header, separator, rows. Values stay strings; tests convert them. */
export function examplesTable(id: string, body: string): Record<string, string>[] | undefined {
  const lines = body.split('\n');
  const starts = lines.flatMap((line, index) => isRow(line) && !isRow(lines[index - 1] ?? '') ? [index] : []);
  if (!starts.length) return undefined;
  check(starts.length === 1, id + ': use one examples table per scenario');
  const rows: string[] = [];
  for (let n = starts[0]; n < lines.length && isRow(lines[n]); n++) rows.push(lines[n]);
  const [header, separator, ...data] = rows;
  const names = cells(header);
  check(names.every(Boolean) && new Set(names).size === names.length, id + ': examples need unique, non-empty column names');
  check(separator && cells(separator).length === names.length && cells(separator).every(c => /^:?-{3,}:?$/.test(c)),
    id + ': examples table needs a separator row like | --- | --- |');
  check(data.length > 0, id + ': examples table has no rows');
  return data.map((row, index) => {
    const values = cells(row);
    check(values.length === names.length, id + ': examples row ' + (index + 1) + ' has ' + values.length + ' cells, expected ' + names.length);
    return Object.fromEntries(names.map((name, i) => [name, values[i]]));
  });
}

/** Scenario text without its examples table: a change only in the table changes data, not the rule's wording. */
export function withoutExamples(body: string): string {
  const rows = new Set(visibleLines(body).filter(line => isRow(line.text)).map(line => line.index));
  return body.split('\n').filter((_, index) => !rows.has(index)).join('\n').trim();
}

/** Normative equality: the same requirements and scenarios, ignoring Purpose and other prose. */
export function sameRequirements(a: Catalog, b: Catalog): string[] {
  const differences: string[] = [];
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(id);
    const y = b.get(id);
    if (!x || !y || x.body !== y.body || x.capability !== y.capability || x.parent !== y.parent) differences.push(id);
  }
  return differences.sort();
}

export function lookup(catalog: Catalog, id: string): Entry {
  const entry = catalog.get(requirementId(id));
  check(entry, 'Unknown current requirement: ' + id);
  return entry;
}

export function search(catalog: Catalog, query: string, limit = 20) {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const hits = [...catalog.values()].map(entry => {
    const title = entry.title.toLowerCase();
    const id = entry.id.toLowerCase();
    const capability = entry.capability.toLowerCase();
    const body = entry.body.toLowerCase();
    const exact = query.trim().toLowerCase();
    const score = terms.reduce((sum, term) =>
      sum + (id === term ? 10 : title.includes(term) ? 5 : id.includes(term) || capability.includes(term) ? 2 : body.includes(term) ? 1 : 0),
    0) + (exact && title.includes(exact) ? 8 : 0);
    return { entry, score };
  }).filter(hit => hit.score > 0 || !terms.length)
    .sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id));
  return {
    matches: hits.length,
    truncated: hits.length > limit,
    returned: hits.slice(0, limit).map(({ entry: e }) => ({
      id: e.id, kind: e.kind, title: e.title, capability: e.capability, parent: e.parent,
    })),
  };
}

/** History uses real file snapshots and the same fence/heading recognition, not patch fragments. */
export function headingIds(source: string): Set<string> {
  const ids = new Set<string>();
  let section = '';
  let parent = false;
  for (const { text } of visibleLines(source)) {
    const top = text.match(/^##\s+(.+)$/);
    if (top) {
      section = headingTitle(top[1]).toUpperCase();
      parent = false;
      continue;
    }
    if (!['REQUIREMENTS', 'ADDED REQUIREMENTS', 'MODIFIED REQUIREMENTS', 'REMOVED REQUIREMENTS'].includes(section)) continue;
    if (/^###\s/.test(text)) {
      parent = false;
      const match = text.match(REQUIREMENT);
      if (match && ID.test(match[1])) { ids.add(match[1]); parent = true; }
    } else if (parent) {
      const match = text.match(SCENARIO);
      if (match && ID.test(match[1])) ids.add(match[1]);
    }
  }
  return ids;
}

/** Explicit requirement operations only; scenario removal within MODIFIED is prohibited upstream. */
export function deltaOperations(source: string) {
  const touched = new Set<string>();
  const removed = new Set<string>();
  let section = '';
  for (const { text } of visibleLines(source)) {
    const top = text.match(/^##\s+(.+)$/);
    if (top) section = headingTitle(top[1]).toUpperCase();
    const heading = text.match(/^###\s*Requirement:\s*\[([A-Z0-9-]+)\]/i);
    const bullet = text.match(/^\s*[-*+]\s+(?:(?:FROM|TO):\s*)?[\x60]?(?:###\s*Requirement:\s*)?\[([A-Z0-9-]+)\]/i);
    const id = heading?.[1] ?? (section === 'REMOVED REQUIREMENTS' || section === 'RENAMED REQUIREMENTS' ? bullet?.[1] : undefined);
    if (!id || !ID.test(id)) continue;
    touched.add(id);
    if (section === 'REMOVED REQUIREMENTS') removed.add(id);
  }
  return { touched, removed };
}

export function references(source: string): string[] {
  const result = new Set<string>();
  for (const { text } of visibleLines(source)) {
    for (const match of text.matchAll(/\[([A-Z0-9-]+)\]/g)) {
      if (ID.test(match[1])) result.add(match[1]);
    }
  }
  return [...result].sort();
}

export function changedIds(before: Catalog, after: Catalog): Set<string> {
  const changed = new Set<string>();
  for (const e of after.values()) {
    const old = before.get(e.id);
    if (!old || (old.ruleText ?? old.body) !== (e.ruleText ?? e.body) || old.capability !== e.capability || old.parent !== e.parent) changed.add(e.id);
  }
  for (const e of after.values()) {
    if (e.parent && changed.has(e.parent)) changed.add(e.id);
  }
  return changed;
}

export function checkNativeCatalog(catalog: Catalog, capability: string, data: unknown) {
  const native = data as { requirements?: { name: string; scenarios?: { name: string }[] }[] };
  check(Array.isArray(native.requirements), 'Unexpected OpenSpec show response for ' + capability);
  const actual = native.requirements.map(r => ({
    name: r.name,
    scenarios: (r.scenarios ?? []).map(s => s.name),
  }));
  const ours = [...catalog.values()].filter(e => e.capability === capability && e.kind !== 'AC').map(e => ({
    name: '[' + e.id + '] ' + e.title,
    scenarios: [...catalog.values()].filter(s => s.parent === e.id).map(s => '[' + s.id + '] ' + s.title),
  }));
  check(JSON.stringify(ours) === JSON.stringify(actual), 'OpenSpec/SDD requirement or scenario mismatch: ' + capability);
}

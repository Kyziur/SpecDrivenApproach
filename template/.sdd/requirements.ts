import { readFileSync } from 'node:fs';

export type Kind = 'FR' | 'BR' | 'NFR' | 'AC';
export type Entry = {
  id: string; kind: Kind; title: string; capability: string; path: string;
  line: number; end: number; body: string; parent?: string;
};
export type Catalog = Map<string, Entry>;
const ID = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-(FR|BR|NFR|AC)-[0-9]{3,}$/;
const HEADING = /^(### Requirement:|#### Scenario:)\s+\[([^\]]+)\]\s+(.+?)\s*$/;
export function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}
export function requirementId(value: unknown): string {
  check(typeof value === 'string' && ID.test(value), 'Invalid requirement ID: ' + String(value));
  return value;
}
export function parseSpec(path: string, capability: string, source = readFileSync(path, 'utf8')): Entry[] {
  const lines = source.split(/\r?\n/);
  const entries: Entry[] = [];
  let parent: Entry | undefined;
  let fence: {char:string; length:number} | undefined;
  for (let i=0; i<lines.length; i++) {
    const line = lines[i];
    const token = line.match(/^ {0,3}([~]{3,}|[\x60]{3,})(.*)$/);
    if (token) {
      if (!fence) fence = {char:token[1][0],length:token[1].length};
      else if (token[1][0] === fence.char && token[1].length >= fence.length && !token[2].trim()) fence = undefined;
      continue;
    }
    if (fence) continue;
    if (/^#{1,2}\s/.test(line)) {
      if (parent) { parent.end = i; parent = undefined; }
      const last = entries.at(-1);
      if (last?.kind === 'AC' && !last.end) last.end = i;
    }
    if (!/^(### Requirement:|#### Scenario:)/.test(line)) continue;
    const match = line.match(HEADING);
    check(match, path + ':' + (i+1) + ': requirement/scenario heading needs [STABLE-ID] and a title');
    const id = requirementId(match[2]), kind = id.match(ID)![1] as Kind;
    const scenario = match[1] === '#### Scenario:';
    check(scenario === (kind === 'AC'), path + ':' + (i+1) + ': scenarios use AC, requirements use FR/BR/NFR');
    const last = entries.at(-1);
    if (last?.kind === 'AC' && !last.end) last.end = i;
    if (!scenario && parent) parent.end = i;
    check(!scenario || parent, path + ':' + (i+1) + ': orphan scenario ' + id);
    const entry: Entry = {id,kind,title:match[3],capability,path,line:i+1,end:0,body:'',...(scenario ? {parent:parent!.id} : {})};
    entries.push(entry);
    if (!scenario) parent = entry;
  }
  for (const entry of entries) {
    entry.end ||= lines.length;
    entry.body = lines.slice(entry.line-1,entry.end).join('\n').trimEnd();
  }
  check(entries.some(e => e.kind !== 'AC'), 'No requirements in ' + path);
  for (const entry of entries.filter(e => e.kind !== 'AC')) check(entries.some(e => e.parent === entry.id), entry.id + ': no acceptance criteria');
  return entries;
}
export function buildCatalog(files: Map<string,string>): Catalog {
  const result: Catalog = new Map();
  for (const [cap,path] of files) for (const entry of parseSpec(path,cap)) {
    check(!result.has(entry.id), 'Duplicate stable ID: ' + entry.id + ' in ' + result.get(entry.id)?.path + ' and ' + path);
    result.set(entry.id,entry);
  }
  return result;
}
export function checkContinuity(before: Catalog, after: Catalog, retired = new Set<string>()) {
  for (const entry of after.values()) {
    const old = before.get(entry.id);
    check(old || !retired.has(entry.id), 'Retired ID cannot be reused: ' + entry.id);
    check(!old || old.kind === entry.kind && old.parent === entry.parent, 'Stable ID changed identity/parent: ' + entry.id);
  }
}
export function lookup(catalog: Catalog, id: string): Entry {
  const entry = catalog.get(requirementId(id));
  check(entry, 'Unknown current requirement: ' + id);
  return entry;
}
export function search(catalog: Catalog, query: string, limit = 20) {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return [...catalog.values()].map(e => {
    const head = (e.id+' '+e.title+' '+e.capability).toLowerCase(), body = e.body.toLowerCase();
    return {entry:e, score:terms.reduce((s,t)=>s+(head.includes(t)?3:body.includes(t)?1:0),0)};
  }).filter(e=>e.score>0 || !terms.length).sort((a,b)=>b.score-a.score || a.entry.id.localeCompare(b.entry.id))
    .slice(0,limit).map(({entry:e})=>({id:e.id,kind:e.kind,title:e.title,capability:e.capability,parent:e.parent}));
}

import { existsSync, readFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { check, requirementId } from './requirements.ts';
import type { Catalog } from './requirements.ts';

export type Manual = {reason:string; procedure:string};
export type Settings = {version:2; source_paths:string[]; test_paths:string[]; product_paths:string[]; related:Record<string,string[]>; manual:Record<string,Manual>};
export type Link = {path:string; line:number};
export type Trace = {id:string; kind:string; title:string; implementation:Link[]; tests:Link[]; manual?:Manual};
const MARKER = /^\s*(?:\/\/|#|--|\/\*|\*)\s*sdd:(implements|tests)\s+([A-Z0-9-]+(?:[ ,]+[A-Z0-9-]+)*)\s*(?:\*\/)?\s*$/;
export function under(path: string, prefixes: string[]) {
  return prefixes.some(p=>path===p.replace(/\/$/,'') || path.startsWith(p.replace(/\/$/,'')+'/'));
}
export function report(root: string, config: Settings, catalog: Catalog, paths: string[]) {
  const rows = new Map<string,Trace>([...catalog.values()].map(e=>[e.id,{id:e.id,kind:e.kind,title:e.title,implementation:[],tests:[]}]));
  const errors: string[] = [];
  for (const [id,manual] of Object.entries(config.manual)) {
    const row = rows.get(id);
    if (!row || row.kind !== 'AC') errors.push('Manual verification references unknown/non-AC ID: '+id);
    else row.manual = manual;
  }
  for (const path of paths) {
    const source = under(path,config.source_paths), test = under(path,config.test_paths);
    if (!source && !test) continue;
    const full = join(root,path);
    if (!existsSync(full) || !lstatSync(full).isFile()) continue;
    const bytes = readFileSync(full);
    if (bytes.includes(0)) continue; // binary assets cannot contain source markers
    const lines = bytes.toString('utf8').split(/\r?\n/);
    for (let i=0;i<lines.length;i++) {
      const m = lines[i].match(MARKER);
      if (!m) {
        if (/^\s*(?:\/\/|#|--|\/\*|\*)\s*sdd:(?:implements|tests)\b/.test(lines[i])) errors.push(path+':'+(i+1)+': malformed SDD marker');
        continue;
      }
      const mode = m[1];
      if (mode === 'implements' ? !source : !test) { errors.push(path+':'+(i+1)+': marker outside configured '+mode+' paths'); continue; }
      for (const id of m[2].split(/[ ,]+/)) {
        const row = rows.get(id);
        if (!row) { errors.push(path+':'+(i+1)+': unknown/retired ID '+id); continue; }
        if (mode === 'implements' ? row.kind === 'AC' : row.kind !== 'AC') { errors.push(path+':'+(i+1)+': wrong marker kind for '+id); continue; }
        (mode === 'implements' ? row.implementation : row.tests).push({path,line:i+1});
      }
    }
  }
  const requirements = [...rows.values()].filter(r=>r.kind!=='AC');
  const acceptance = [...rows.values()].filter(r=>r.kind==='AC');
  const missingImplementation = requirements.filter(r=>!r.implementation.length).map(r=>r.id);
  const missingVerification = acceptance.filter(r=>!r.tests.length && !r.manual).map(r=>r.id);
  return {rows, errors, missingImplementation, missingVerification,
    counts:{requirements:requirements.length,implementationMapped:requirements.length-missingImplementation.length,
      acceptance:acceptance.length,testMapped:acceptance.filter(r=>r.tests.length).length,
      manualOnly:acceptance.filter(r=>!r.tests.length && r.manual).length}};
}
export function validateManual(manual: unknown): asserts manual is Record<string,Manual> {
  check(manual && typeof manual==='object' && !Array.isArray(manual),'manual must be an object');
  for (const [id,entry] of Object.entries(manual)) {
    requirementId(id);
    check(entry && typeof entry.reason==='string' && entry.reason.trim() && typeof entry.procedure==='string' && entry.procedure.trim(),'Manual verification requires reason and procedure: '+id);
  }
}

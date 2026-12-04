#!/usr/bin/env node
import { existsSync, lstatSync, readFileSync, readdirSync, mkdirSync, writeFileSync, cpSync, copyFileSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { check, buildCatalog, parseSpec, lookup, search, checkContinuity, requirementId } from './requirements.ts';
import type { Catalog } from './requirements.ts';
import { report, under, validateManual } from './trace.ts';
import type { Settings } from './trace.ts';

const VERSION = '2.3.0';
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ARCHIVE = /^\d{4}-\d{2}-\d{2}-(.+)$/;
const TASK = /^\s*[-*+]\s+\[([ xX])\]\s+\S/gm;
const PURPOSE = /^## Purpose[^\S\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m;
const here = dirname(fileURLToPath(import.meta.url));
const read = (p:string) => readFileSync(p,'utf8');
const json = (p:string) => JSON.parse(read(p));
const posix = (p:string) => p.replaceAll('\\','/');
const rel = (root:string,p:string) => posix(relative(root,p));
const normalized = (s:string) => s.replaceAll('\r\n','\n');
const file = (p:string) => existsSync(p) && lstatSync(p).isFile();
const dir = (p:string) => existsSync(p) && lstatSync(p).isDirectory();
const identifier = (v:unknown):string => { check(typeof v==='string' && ID.test(v),'Invalid flat kebab-case ID: '+String(v)); return v; };
function prefixes(values:unknown, key:string): asserts values is string[] {
  check(Array.isArray(values),key+' must be an array');
  for (const p of values) check(typeof p==='string' && p.length && !p.startsWith('/') && !p.startsWith('.') && !p.includes('\\') && !p.includes(':') && !p.split('/').includes('..'), 'Invalid '+key+' path: '+String(p));
}
export function settings(root:string):Settings {
  const d = json(join(root,'.sdd/settings.json'));
  check(d?.version===2,'Unsupported settings version; use v0.2 settings');
  for (const key of ['source_paths','test_paths','product_paths']) prefixes(d[key],key);
  check(d.related && typeof d.related==='object' && !Array.isArray(d.related),'related must be an object');
  for (const [cap,neighbors] of Object.entries(d.related)) {
    identifier(cap); check(Array.isArray(neighbors),'related.'+cap+' must be an array');
    for (const id of neighbors) check(identifier(id)!==cap,'Self dependency: '+cap);
  }
  validateManual(d.manual);
  return d as Settings;
}
function list(base:string):string[] {
  if (!existsSync(base)) return [];
  check(dir(base),'Expected directory: '+base);
  const items = readdirSync(base,{withFileTypes:true});
  for (const x of items) check(!x.isSymbolicLink(),'Symlink unsupported: '+join(base,x.name));
  return items.filter(x=>x.isDirectory()).map(x=>join(base,x.name)).sort();
}
function specFiles(base:string):Map<string,string> {
  const result = new Map<string,string>();
  for (const folder of list(base)) {
    const cap = identifier(folder.split(/[\\/]/).at(-1)!);
    check(list(folder).length===0,'Nested capability directory: '+folder);
    const path = join(folder,'spec.md');
    check(file(path),'Missing spec.md: '+folder);
    result.set(cap,path);
  }
  return result;
}
const live = (root:string) => specFiles(join(root,'openspec/specs'));
const changes = (root:string) => list(join(root,'openspec/changes')).filter(p=>!p.endsWith('/archive')&&!p.endsWith('\\archive'));
const nameOf = (p:string) => p.split(/[\\/]/).at(-1)!;
const deltas = (p:string) => specFiles(join(p,'specs'));
function changeDir(root:string,id:string) {
  const p = join(root,'openspec/changes',identifier(id));
  check(id!=='archive' && dir(p),'Unknown active change: '+id); return p;
}
function counts(p:string) {
  const tasks = file(join(p,'tasks.md')) ? [...read(join(p,'tasks.md')).matchAll(TASK)] : [];
  return {completed:tasks.filter(m=>m[1].toLowerCase()==='x').length,total:tasks.length};
}
export function catalog(root:string, query='', limit=30) {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matches = [...live(root)].map(([id,path])=>{
    const purpose = (normalized(read(path)).match(PURPOSE)?.[1] ?? '').replace(/\s+/g,' ').trim().slice(0,320);
    const score = terms.filter(t=>(id+' '+purpose).toLowerCase().includes(t)).length;
    return {id,purpose,score};
  }).filter(x=>!terms.length||x.score>0).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
  return {matches:matches.length,returned:matches.slice(0,limit).map(({id,purpose})=>({id,purpose})),truncated:matches.length>limit};
}
function manifest(p:string):{read:string[]} {
  const data = json(join(p,'context.json'));
  check(Array.isArray(data?.read),'context.json requires a read array');
  return {read:data.read.map(identifier)};
}
export function context(root:string, selected:string[]=[], change?:string) {
  const config=settings(root), specs=live(root), primary=new Set(selected.map(identifier));
  let delta = new Map<string,string>();
  const artifacts:string[]=[];
  if (change) {
    const p=changeDir(root,change);
    delta=deltas(p);
    for(const id of delta.keys()) primary.add(id);
    if(file(join(p,'context.json'))) for(const id of manifest(p).read) primary.add(id);
    for(const artifact of ['proposal.md','design.md','tasks.md','context.json','.openspec.yaml','verification.md']) if(file(join(p,artifact))) artifacts.push(rel(root,join(p,artifact)));
  }
  check(primary.size||change,'Select capability IDs or a change');
  for(const id of primary) check(specs.has(id)||delta.has(id),'Unknown capability: '+id);
  const related=new Set<string>();
  for(const id of primary) for(const neighbor of config.related[id]??[]) if(!primary.has(neighbor)) {
    check(specs.has(neighbor)||delta.has(neighbor),'Unknown related capability: '+neighbor); related.add(neighbor);
  }
  const touched = [...delta.values()].flatMap(p=>[...read(p).matchAll(/\[(\w[\w-]*-(?:FR|BR|NFR|AC)-\d{3,})\]/g)].map(m=>m[1]));
  return {living:[...primary].sort().filter(id=>specs.has(id)).map(id=>rel(root,specs.get(id)!)),
    deltas:[...delta.values()].map(p=>rel(root,p)),artifacts,consider_related:[...related].sort(),
    new_capabilities:[...delta.keys()].filter(id=>!specs.has(id)),touched_requirement_ids:[...new Set(touched)].sort()};
}
function run(command:string,args:string[],cwd:string):string {
  const r=spawnSync(command,args,{cwd,encoding:'utf8',timeout:180000,maxBuffer:32*1024*1024,env:{...process.env,NO_COLOR:'1'},windowsHide:true});
  if(r.error) throw r.error;
  check(r.status===0,command+' '+args.join(' ')+' failed ('+r.status+'): '+(r.stderr||r.stdout).trim());
  return r.stdout;
}
export function native(root:string,...args:string[]):string {
  // Resolve the pinned npm package relative to the installed script, not the product's unrelated dependencies or PATH.
  let cursor=here;
  while(true) {
    const pkg=join(cursor,'node_modules/@fission-ai/openspec/package.json');
    if(file(pkg)) {
      const data=json(pkg);
      check(data.version===VERSION,'Expected OpenSpec '+VERSION+'; found '+data.version);
      const bin=typeof data.bin==='string'?data.bin:data.bin?.openspec;
      check(typeof bin==='string','OpenSpec package does not expose a CLI');
      return run(process.execPath,[join(dirname(pkg),bin),...args],root);
    }
    const parent=dirname(cursor); if(parent===cursor) break; cursor=parent;
  }
  throw new Error('Install pinned OpenSpec with npm install --prefix .sdd (or npm install in distribution)');
}
const git = (root:string,...args:string[])=>run('git',args,root);
const gitPaths=(root:string,revision:string,prefix:string)=>git(root,'ls-tree','-r','-z','--name-only',revision,'--',prefix).split('\0').filter(Boolean);
const workingPaths=(root:string)=>[...new Set(git(root,'ls-files','-c','-o','--exclude-standard','-z').split('\0').filter(Boolean))].sort();
function graph(root:string, ids:Set<string>) {
  for(const [cap,neighbors] of Object.entries(settings(root).related)) check(ids.has(cap)&&neighbors.every(n=>ids.has(n)),'Stale related mapping: '+cap);
}
function snapshot(root:string):Map<string,string> {
  return new Map([...live(root)].map(([id,p])=>[id,normalized(read(p))]));
}
function same(a:Map<string,string>,b:Map<string,string>) {
  return a.size===b.size&&[...a].every(([id,value])=>b.get(id)===value);
}
function baseSpecs(root:string,base:string) {
  const result=new Map<string,string>();
  for(const p of gitPaths(root,base,'openspec/specs')) {
    if(!p.endsWith('/spec.md')) continue;
    const parts=p.split('/');
    check(parts.length===4,'Nested capability at base: '+p);
    result.set(identifier(parts[2]),normalized(git(root,'show',base+':'+p)));
  }
  return result;
}
function fromSnapshot(root:string, specs:Map<string,string>) {
  mkdirSync(join(root,'openspec/specs'),{recursive:true});
  for(const [id,body] of specs) {
    const p=join(root,'openspec/specs',identifier(id)); mkdirSync(p,{recursive:true}); writeFileSync(join(p,'spec.md'),body);
  }
}
function archiveIds(root:string,archiveNames?:Set<string>) {
  const ids=new Set<string>();
  for(const p of list(join(root,'openspec/changes/archive'))) {
    if(archiveNames&&!archiveNames.has(nameOf(p))) continue;
    for(const path of deltas(p).values()) {
      // Historical deltas can repeat IDs and contain removals/renames; only collect heading references.
      for(const m of normalized(read(path)).matchAll(/^(?:### Requirement:|#### Scenario:|- (?:FROM|TO):\s*[\x60]?(?:### Requirement:|#### Scenario:))\s+\[([A-Z0-9-]+)\]/gm)) ids.add(m[1]);
    }
  }
  return ids;
}
// Read historical headings inside the tool, never load archive/history into agent context.
function headingIds(text:string) {
  return [...normalized(text).matchAll(/^[+-]?(?:### Requirement:|#### Scenario:)\s+\[([A-Z0-9-]+)\]/gm)].map(m=>m[1]);
}
function historyIds(root:string, revision:string, prefix:string) {
  // A targeted pickaxe query avoids materializing all history for an individual ID.
  const pattern='^(### Requirement:|#### Scenario:)[[:space:]]+\\['+prefix;
  const patch=git(root,'log','--full-history','--format=','--no-ext-diff','--no-renames','-p','-G',pattern,revision,'--','openspec/specs');
  return new Set(headingIds(patch));
}
function knownRetired(root:string, before:Catalog, after:Catalog, revision:string, archiveNames?:Set<string>) {
  const historical=archiveIds(root,archiveNames);
  for(const id of after.keys()) if(!before.has(id) && historyIds(root,revision,id+'\\]').has(id)) historical.add(id);
  return historical;
}
export function nextId(root:string, domain:string, kind:string) {
  check(/^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*$/.test(domain),'Domain must use uppercase kebab-case');
  check(['FR','BR','NFR','AC'].includes(kind),'Kind must be FR, BR, NFR or AC');
  const prefix=domain+'-'+kind+'-', ids=new Set([...buildCatalog(live(root)).keys(),...archiveIds(root)]);
  for(const p of changes(root)) for(const delta of deltas(p).values()) for(const id of headingIds(read(delta))) ids.add(id);
  for(const id of historyIds(root,'HEAD',prefix)) ids.add(id);
  let max=0;
  for(const id of ids) if(id.startsWith(prefix)&&/^\d{3,}$/.test(id.slice(prefix.length))) max=Math.max(max,Number(id.slice(prefix.length)));
  check(Number.isSafeInteger(max+1),'Identifier sequence exceeds safe integer range');
  return {candidate:prefix+String(max+1).padStart(3,'0'),reserved:false,warning:'Candidate only; add it to the delta and revalidate after rebasing'};
}
function traceReport(root:string, catalog:Catalog) {
  return report(root,settings(root),catalog,workingPaths(root));
}
function traceErrors(root:string, catalog:Catalog) {
  const r=traceReport(root,catalog);
  return [...r.errors,...r.missingImplementation.map(id=>'Missing implementation mapping: '+id),...r.missingVerification.map(id=>'Missing test/manual mapping: '+id)];
}
function assertTrace(root:string,catalog:Catalog) {
  const errors=traceErrors(root,catalog); check(!errors.length,errors.join('\n'));
}
function requiredArtifacts(p:string) {
  const missing=['proposal.md','.openspec.yaml','context.json','verification.md'].filter(n=>!file(join(p,n))||!read(join(p,n)).trim());
  return missing;
}
function ready(p:string) {
  const c=counts(p);
  check(c.total>0&&c.completed===c.total,nameOf(p)+': tasks not complete ('+c.completed+'/'+c.total+')');
  const missing=requiredArtifacts(p);
  check(!missing.length,'Missing required artifacts: '+missing.join(', '));
  manifest(p);
}
type NativeArtifact = {id:string;status:string;requires?:string[];missingDeps?:string[]};
type NativeStatus = {isComplete?:boolean;artifacts?:NativeArtifact[]};
function nativeStatus(root:string,id:string):NativeStatus {
  const data=JSON.parse(native(root,'status','--change',id,'--json'));
  check(Array.isArray(data.artifacts),'Unexpected OpenSpec status response');
  return data;
}
function replay(root:string,before:Map<string,string>, source:string,id:string, fn:(after:Map<string,string>,prior:Catalog,next:Catalog)=>void) {
  const temp=mkdtempSync(join(tmpdir(),'sdd-replay-'));
  try {
    fromSnapshot(temp,before);
    const prior=buildCatalog(live(temp));
    copyFileSync(join(root,'openspec/config.yaml'),join(temp,'openspec/config.yaml'));
    for(const cap of manifest(source).read) check(before.has(cap)||deltas(source).has(cap),'Unknown context capability: '+cap);
    const target=join(temp,'openspec/changes',identifier(id));
    mkdirSync(dirname(target),{recursive:true}); cpSync(source,target,{recursive:true});
    const s=nativeStatus(temp,id);
    check(s.isComplete===true,'OpenSpec required artifacts incomplete: '+(s.artifacts??[]).filter(a=>a.status!=='done'&&a.status!=='skipped').map(a=>a.id+':'+a.status).join(', '));
    native(temp,'validate',id,'--strict');
    native(temp,'archive',id,'--yes');
    check(!existsSync(target),'OpenSpec archive did not move change');
    const next=buildCatalog(live(temp));
    if(next.size) native(temp,'validate','--specs','--strict');
    fn(snapshot(temp),prior,next);
  } finally { rmSync(temp,{recursive:true,force:true}); }
}
export function verify(root:string,id:string) {
  const p=changeDir(root,id);
  check(changes(root).length===1,'Keep exactly one active delivery change on the branch');
  ready(p); context(root,[],id);
  native(root,'lifecycle','actions','--json');
  let result=new Map<string,string>();
  replay(root,snapshot(root),p,id,(after,prior,next)=>{
    checkContinuity(prior,next,knownRetired(root,prior,next,'HEAD'));
    graph(root,new Set(after.keys()));
    assertTrace(root,next);
    result=after;
  });
  return result;
}
export function finish(root:string,id:string) {
  const expected=verify(root,id);
  const p=changeDir(root,id);
  native(root,'archive',id,'--yes');
  check(!existsSync(p)&&list(join(root,'openspec/changes/archive')).some(a=>nameOf(a).endsWith('-'+id)),'Archive output missing');
  check(same(expected,snapshot(root)),'Archive differs from verified preview; inspect Git diff');
}
export function status(root:string) {
  const active=changes(root);
  if(!active.length) return {state:'idle',allowedNextAction:'discover',blockers:[],changes:[]};
  if(active.length>1) return {state:'blocked',allowedNextAction:'resolve-active-changes',blockers:['Multiple active changes; select and isolate before delivery'],changes:active.map(nameOf)};
  const p=active[0], id=identifier(nameOf(p)), c=counts(p);
  const result={change:id,completedTasks:c.completed,totalTasks:c.total,artifacts:[] as NativeArtifact[],state:'specification',allowedNextAction:'specify',blockers:[] as string[]};
  try {
    const s=nativeStatus(root,id);
    result.artifacts=(s.artifacts??[]).map(({id,status,missingDeps})=>({id,status,missingDeps}));
    if(s.isComplete!==true) {
      result.blockers=result.artifacts.filter(a=>a.status!=='done'&&a.status!=='skipped').map(a=>'OpenSpec '+a.id+': '+a.status);
      const next=result.artifacts.find(a=>a.status==='ready');
      if(next) result.allowedNextAction='instructions '+id+' '+next.id;
      return result;
    }
    if(!file(join(p,'context.json'))) {result.blockers=['Missing context.json'];return result;}
    context(root,[],id);
    if(!c.total) {result.blockers=['No checkable tasks'];return result;}
    if(c.completed<c.total) {
      native(root,'validate',id,'--strict');
      return {...result,state:'implementation',allowedNextAction:'implement'};
    }
    result.state='verification'; result.allowedNextAction='verify';
    verify(root,id);
    return {...result,state:'ready-to-archive',allowedNextAction:'finish'};
  } catch(e) {result.blockers=[String((e as Error).message)];return result;}
}
export function gate(root:string,baseRef:string) {
  check(!changes(root).length,'Active change on delivery PR: finish/archive before merge');
  check(!git(root,'status','--porcelain','--untracked-files=normal').trim(),'Gate requires a clean committed checkout');
  const base=git(root,'merge-base',baseRef,'HEAD').trim();
  const prior=baseSpecs(root,base), current=snapshot(root);
  const currentCatalog=buildCatalog(live(root));
  graph(root,new Set(current.keys())); assertTrace(root,currentCatalog);
  native(root,'lifecycle','actions','--json');
  if(current.size) native(root,'validate','--specs','--strict');
  const prefix='openspec/changes/archive/';
  const archivedNames=(paths:string[])=>new Set(paths.filter(p=>p.startsWith(prefix)&&p.slice(prefix.length).includes('/')).map(p=>p.slice(prefix.length).split('/')[0]));
  const oldNames=archivedNames(gitPaths(root,base,prefix));
  const diff=git(root,'diff','--name-only','--no-renames','-z',base,'HEAD').split('\0').filter(Boolean);
  const touched=archivedNames(diff);
  check(![...touched].some(n=>oldNames.has(n)),'Existing archived changes are immutable');
  check(touched.size<=1,'One archived delivery change per PR');
  const config=settings(root), paths=[...config.product_paths,...config.source_paths,...config.test_paths];
  if(gitPaths(root,base,'.sdd/settings.json').includes('.sdd/settings.json')) {
    const old=JSON.parse(git(root,'show',base+':.sdd/settings.json'));
    paths.push(...(old.product_paths??[]),...(old.source_paths??[]),...(old.test_paths??[]));
  }
  if(!touched.size) {
    check(same(prior,current),'Living specs changed without an archived delta');
    check(!diff.some(p=>under(p,paths)),'Product paths changed without an archived delivery change');
    return;
  }
  const archiveName=[...touched][0], match=archiveName.match(ARCHIVE);
  check(match,'Invalid archive folder: '+archiveName);
  const id=identifier(match[1]), source=join(root,prefix,archiveName);
  check(dir(source),'Archive directory missing'); ready(source);
  replay(root,prior,source,id,(after,before,next)=>{
    checkContinuity(before,next,knownRetired(root,before,next,base,oldNames));
    check(same(after,current),'Living specs do not equal base + archived delta; rebase/reconcile and re-run archive');
  });
}
function displayEntry(root:string,e:ReturnType<typeof lookup>) {
  const {body,...meta}=e;
  return {...meta,path:rel(root,e.path)};
}
function usage() {
  return 'sdd [--root PATH] status | catalog [query] | context [capability...] [--change id] | search [query] | show ID | related ID | trace ID | next-id DOMAIN KIND | coverage | validate | new CHANGE | instructions CHANGE ARTIFACT | verify CHANGE | finish CHANGE | gate --base REF';
}
export function main(argv=process.argv.slice(2)) {
  try {
    if(!argv.length||argv.includes('--help')||argv.includes('-h')) {console.log(usage());return 0;}
    const {values,positionals}=parseArgs({args:argv,allowPositionals:true,options:{root:{type:'string'},change:{type:'string'},base:{type:'string'},limit:{type:'string'}}});
    const root=resolve(values.root??'.'),[command,...args]=positionals;
    const config=settings(root);
    const max=Number(values.limit??20);
    check(Number.isInteger(max)&&max>=1&&max<=200,'Limit must be 1..200');
    const one=()=>{check(args.length===1,'Expected one argument for '+command);return args[0];};
    const canon=()=>buildCatalog(live(root));
    let out:unknown;
    switch(command) {
      case 'catalog': out=catalog(root,args.join(' '),max);break;
      case 'context': out=context(root,args,values.change);break;
      case 'status': out=status(root);break;
      case 'search': out=search(canon(),args.join(' '),max);break;
      case 'show': {const e=lookup(canon(),one());out={...displayEntry(root,e),markdown:e.body};break;}
      case 'related': {const c=canon(),e=lookup(c,one()),family=e.parent??e.id;out={requirements:[...c.values()].filter(x=>x.id!==e.id&&(x.id===family||x.parent===family)).map(x=>displayEntry(root,x)),consider_capabilities:config.related[e.capability]??[]};break;}
      case 'trace': {const c=canon(),e=lookup(c,one()),r=traceReport(root,c);out={...r.rows.get(e.id),requirement:displayEntry(root,e),scenarios:[...c.values()].filter(x=>x.parent===e.id).map(x=>r.rows.get(x.id))};break;}
      case 'next-id': {check(args.length===2,'Usage: sdd next-id DOMAIN KIND');out=nextId(root,args[0],args[1]);break;}
      case 'coverage': {const r=traceReport(root,canon());out={...r,rows:[...r.rows.values()]};break;}
      case 'validate': {const c=canon();graph(root,new Set(live(root).keys()));assertTrace(root,c);if(c.size)native(root,'validate','--specs','--strict');out={validated:true};break;}
      case 'new': {const id=identifier(one());check(!changes(root).length,'An active change already exists');out={created:id,result:native(root,'new','change',id)};break;}
      case 'instructions': {check(args.length===2,'Usage: sdd instructions CHANGE ARTIFACT');changeDir(root,args[0]);out=JSON.parse(native(root,'instructions',identifier(args[1]),'--change',args[0],'--json'));break;}
      case 'verify': {const id=one();verify(root,id);out={verified:id,next:'finish'};break;}
      case 'finish': {const id=one();finish(root,id);out={archived:id,next:'commit and gate'};break;}
      case 'gate': {check(values.base,'Provide --base');gate(root,values.base);out={gate:'passed'};break;}
      default: throw new Error(usage());
    }
    console.log(JSON.stringify(out,null,2));return 0;
  } catch(error) {console.error('SDD: '+(error as Error).message);return 1;}
}
if(process.argv[1]&&realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url)))process.exitCode=main();

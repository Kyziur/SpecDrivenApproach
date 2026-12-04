import assert from 'node:assert/strict';
import { test, afterEach } from 'node:test';
import { mkdtempSync, rmSync, cpSync, readFileSync, writeFileSync, mkdirSync, existsSync, renameSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { catalog, context, status, verify, finish, gate, native, nextId } from '../template/.sdd/sdd.ts';
import { parseSpec, buildCatalog, checkContinuity, search } from '../template/.sdd/requirements.ts';
import { report } from '../template/.sdd/trace.ts';
import type { Settings } from '../template/.sdd/trace.ts';

const ROOT=dirname(dirname(fileURLToPath(import.meta.url)));
const read=(p:string)=>readFileSync(p,'utf8');
const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
function runProductTests(root:string) {
  // node:test sets NODE_TEST_CONTEXT in its worker; nested test runner must not inherit it.
  const env={...process.env};delete env.NODE_TEST_CONTEXT;
  const output=execFileSync(process.execPath,['--test','tests/library.test.mjs'],{cwd:root,encoding:'utf8',env});
  assert.match(output,/# tests 3\b/);assert.match(output,/# pass 3\b/);assert.match(output,/# fail 0\b/);
}
const config:Settings={version:2,source_paths:['src/'],test_paths:['tests/'],product_paths:[],related:{},manual:{}};
function scratch(){
  const temp=mkdtempSync(join(tmpdir(),'sdd-test-')); roots.push(temp);return temp;
}
function fixture(){
  const temp=scratch(),root=join(temp,'product');
  cpSync(join(ROOT,'examples/library'),root,{recursive:true});
  const install=()=>execFileSync(process.execPath,[join(ROOT,'bin/sdd.mjs'),'init',root],{encoding:'utf8'});
  install();
  const cfg=join(root,'.sdd/settings.json');
  writeFileSync(cfg,JSON.stringify(config));
  const change=join(root,'openspec/changes/raise-loan-limit'), spec=join(root,'openspec/specs/loan-policy/spec.md');
  const notify=join(root,'openspec/specs/notifications/spec.md');
  const git=(...args:string[])=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  const commit=(message:string)=>{git('add','.');git('commit','-m',message);};
  const baseline=()=>{
    const pending=join(temp,'pending');renameSync(change,pending);
    git('init','-b','main');git('config','user.email','test@example.invalid');git('config','user.name','SDD tests');git('config','core.autocrlf','false');commit('baseline');git('checkout','-b','feature');renameSync(pending,change);
  };
  const ready=()=>{
    const tasks=join(change,'tasks.md');writeFileSync(tasks,read(tasks).replaceAll('[ ]','[x]'));
    writeFileSync(join(change,'verification.md'),'Fixture: product tests executed; independent review not recorded.\n');
  };
  const implement=()=>{
    const src=join(root,'src/library.mjs'),test=join(root,'tests/library.test.mjs');
    writeFileSync(src,read(src).replace('MAX_LOANS = 3','MAX_LOANS = 5'));
    writeFileSync(test,read(test).replace('canBorrow(3)','canBorrow(5)').replace('canBorrow(2)','canBorrow(4)'));
    runProductTests(root);
  };
  const canon=()=>buildCatalog(new Map([['loan-policy',spec],['notifications',notify]]));
  return {temp,root,cfg,change,spec,notify,install,git,commit,baseline,ready,implement,canon};
}
test('installer is idempotent and preserves project settings and instructions',()=>{
  const f=fixture();assert.match(f.install(),/Installed 0 files/);assert.deepEqual(JSON.parse(read(f.cfg)),config);
  assert.match(read(join(f.root,'AGENTS.md')),/sdd:start/);
});
test('installer is idempotent with CRLF-managed instructions',()=>{
  const f=fixture();
  const path=join(f.root,'AGENTS.md');
  writeFileSync(path,read(path).replace(/\r?\n/g,'\r\n'));
  assert.match(f.install(),/Installed 0 files/);
});
test('installer refuses conflicts before writing other files',()=>{
  const root=scratch();mkdirSync(join(root,'.sdd'));writeFileSync(join(root,'.sdd/sdd.ts'),'other');
  assert.throws(()=>execFileSync(process.execPath,[join(ROOT,'bin/sdd.mjs'),'init',root],{stdio:'pipe'}));
  assert.equal(existsSync(join(root,'AGENTS.md')),false);
});
test('catalog, search, show model and context exclude unrelated archive',()=>{
  const f=fixture(),old=join(f.root,'openspec/changes/archive/2026-01-01-old/specs/loan-policy');
  mkdirSync(old,{recursive:true});writeFileSync(join(old,'spec.md'),'obsolete historical text');
  assert.deepEqual(catalog(f.root,'loan').returned.map(x=>x.id),['loan-policy']);
  assert.deepEqual(context(f.root,[],'raise-loan-limit').living,['openspec/specs/loan-policy/spec.md']);
  assert(!JSON.stringify(context(f.root,[],'raise-loan-limit')).includes('notifications'));
  assert(!JSON.stringify(context(f.root,[],'raise-loan-limit')).includes('archive'));
  assert.deepEqual(search(f.canon(),'concurrent loan limit')[0].id,'LOAN-BR-001');
  const req=f.canon().get('LOAN-BR-001')!;assert.match(req.body,/LOAN-AC-002/);assert(!req.body.includes('NOTIFY'));
  assert.equal(f.canon().get('LOAN-AC-001')!.parent,'LOAN-BR-001');
});
test('related capabilities are suggestions, not automatically loaded',()=>{
  const f=fixture();writeFileSync(f.cfg,JSON.stringify({...config,related:{'loan-policy':['notifications']}}));
  assert.deepEqual(context(f.root,['loan-policy']).consider_related,['notifications']);assert.equal(context(f.root,['loan-policy']).living.length,1);
  assert.throws(()=>context(f.root,['../archive']),/Invalid/);assert.throws(()=>context(f.root,['missing']),/Unknown/);
});
test('stable ID validation rejects missing, duplicate, orphan and wrong-kind headings',()=>{
  const f=fixture(),src=read(f.spec);
  assert.throws(()=>parseSpec(f.spec,'loan-policy',src.replace('[LOAN-BR-001] ','')),/STABLE-ID/);
  assert.throws(()=>parseSpec(f.spec,'loan-policy',src.replace('LOAN-AC-001','LOAN-BR-002')),/scenarios use AC/);
  assert.throws(()=>parseSpec(f.spec,'loan-policy','#### Scenario: [LOAN-AC-001] Orphan'),/orphan/);
  writeFileSync(f.notify,read(f.notify).replace('NOTIFY-FR-001','LOAN-BR-001'));
  assert.throws(()=>f.canon(),/Duplicate stable ID/);
});
test('parser ignores fenced examples and isolates individual scenarios',()=>{
  const f=fixture(),src=read(f.spec)+'\n~~~md\n### Requirement: fake example\n~~~\n';
  const entries=parseSpec(f.spec,'loan-policy',src);
  assert.equal(entries.length,3);assert(!entries[1].body.includes('LOAN-AC-002'));
});
test('continuity rejects reuse and reparenting',()=>{
  const f=fixture(),before=f.canon(),after=f.canon(),ac=after.get('LOAN-AC-001')!;
  after.set(ac.id,{...ac,parent:'NOTIFY-FR-001'});assert.throws(()=>checkContinuity(before,after),/changed identity/);
  assert.throws(()=>checkContinuity(new Map(),before,new Set(['LOAN-BR-001'])),/Retired ID/);
});
test('next ID uses current, active and historical IDs without reserving them',()=>{
  const f=fixture();f.baseline();
  assert.equal(nextId(f.root,'LOAN','AC').candidate,'LOAN-AC-003');
  const delta=join(f.change,'specs/loan-policy/spec.md');
  writeFileSync(delta,read(delta)+'\n#### Scenario: [LOAN-AC-009] New criterion\n- **WHEN** a request arrives\n- **THEN** it is evaluated\n');
  assert.equal(nextId(f.root,'LOAN','AC').candidate,'LOAN-AC-010');
  const original=read(f.spec);
  writeFileSync(f.spec,original+'\n#### Scenario: [LOAN-AC-015] Historical criterion\n- **WHEN** a request arrives\n- **THEN** it is evaluated\n');
  f.git('add','openspec/specs/loan-policy/spec.md');f.git('commit','-m','historical fixture');
  writeFileSync(f.spec,original);f.git('add','openspec/specs/loan-policy/spec.md');f.git('commit','-m','retire fixture');
  const next=nextId(f.root,'LOAN','AC');assert.equal(next.candidate,'LOAN-AC-016');assert.equal(next.reserved,false);
});
test('traceability detects missing, stale, wrong-role and malformed references',()=>{
  const f=fixture(),src=join(f.root,'src/library.mjs'),tests=join(f.root,'tests/library.test.mjs');
  const paths=['src/library.mjs','tests/library.test.mjs'];
  const good=report(f.root,config,f.canon(),paths);
  assert.equal(good.counts.implementationMapped,2);assert.equal(good.counts.testMapped,3);assert.deepEqual(good.errors,[]);
  writeFileSync(tests,read(tests).replace('// sdd:tests LOAN-AC-001','// sdd:tests OLD-AC-001')+'\n// sdd:implements LOAN-BR-001\n// sdd:tests nonsense\n');
  writeFileSync(src,read(src).replace('// sdd:implements LOAN-BR-001','// sdd:implements LOAN-AC-001'));
  const bad=report(f.root,config,f.canon(),paths);
  assert(bad.errors.some(e=>e.includes('unknown/retired')));assert(bad.errors.some(e=>e.includes('wrong marker kind')));
  assert(bad.errors.some(e=>e.includes('outside configured')));assert(bad.errors.some(e=>e.includes('malformed')));
  assert(bad.missingImplementation.includes('LOAN-BR-001'));assert(bad.missingVerification.includes('LOAN-AC-001'));
  const manual=report(f.root,{...config,manual:{'LOAN-AC-001':{reason:'external service',procedure:'inspect service manually'}}},f.canon(),paths);
  assert(!manual.missingVerification.includes('LOAN-AC-001'));assert.equal(manual.counts.manualOnly,1);
});
test('finish refuses incomplete tasks and missing evidence',()=>{
  const f=fixture();f.baseline();
  assert.throws(()=>finish(f.root,'raise-loan-limit'),/tasks not complete/);
  f.ready();unlinkSync(join(f.change,'verification.md'));assert.throws(()=>verify(f.root,'raise-loan-limit'),/verification.md/);
});
test('gate rejects active changes and unarchived product/canonical changes',()=>{
  const f=fixture();f.baseline();assert.throws(()=>gate(f.root,'main'),/Active change/);
  rmSync(f.change,{recursive:true});writeFileSync(join(f.root,'src/library.mjs'),read(join(f.root,'src/library.mjs')).replace('MAX_LOANS = 3','MAX_LOANS = 5'));
  f.commit('code without change');assert.throws(()=>gate(f.root,'main'),/Product paths changed/);
  writeFileSync(f.spec,read(f.spec).replaceAll('three','five'));f.commit('direct canonical edit');
  assert.throws(()=>gate(f.root,'main'),/Living specs changed/);
});
test('real OpenSpec lifecycle: resume, verify, finish, replay, reject drift',()=>{
  const f=fixture();f.baseline();assert.equal(status(f.root).state,'implementation');
  f.implement();f.ready();assert.equal(status(f.root).state,'ready-to-archive');
  const old=read(f.spec),unrelated=read(f.notify);
  verify(f.root,'raise-loan-limit');assert.equal(read(f.spec),old);
  finish(f.root,'raise-loan-limit');assert.match(read(f.spec),/five active loans/);assert.equal(read(f.notify),unrelated);
  assert.equal(status(f.root).state,'idle');
  f.commit('deliver');gate(f.root,'main');
  writeFileSync(f.spec,read(f.spec).replaceAll('five','six'));f.commit('drift');assert.throws(()=>gate(f.root,'main'),/do not equal/);
});
test('prospective coverage blocks newly introduced acceptance criteria before archive',()=>{
  const f=fixture();f.baseline();f.implement();f.ready();
  const delta=join(f.change,'specs/loan-policy/spec.md');
  writeFileSync(delta,read(delta)+'\n#### Scenario: [LOAN-AC-003] New criterion\n- **WHEN** a member requests a loan\n- **THEN** eligibility is evaluated\n');
  assert.throws(()=>verify(f.root,'raise-loan-limit'),/Missing test\/manual mapping: LOAN-AC-003/);
  assert.equal(status(f.root).state,'verification');assert.match(JSON.stringify(status(f.root)),/LOAN-AC-003/);
  assert.match(read(f.spec),/three active loans/);
});
test('native lifecycle actions are delivered to agents at relevant checkpoints',()=>{
  const f=fixture();
  const data=JSON.parse(native(f.root,'lifecycle','actions','--at','change.apply.before','--json'));
  assert.equal(data.actions[0].id,'sdd-check-context');
  const archive=JSON.parse(native(f.root,'lifecycle','actions','--at','change.archive.before','--json'));
  assert.equal(archive.actions[0].id,'sdd-check-delivery');
  assert.match(archive.actions[0].instructions,/sdd\.ts verify/);
});
test('native instructions are callable for active change',()=>{
  const f=fixture();const data=JSON.parse(native(f.root,'instructions','tasks','--change','raise-loan-limit','--json'));
  assert.equal(typeof data,'object');
});
test('behavior-neutral native skip_specs change can be delivered without fake requirements',()=>{
  const f=fixture();f.baseline();rmSync(f.change,{recursive:true});
  native(f.root,'new','change','internal-cleanup');
  const p=join(f.root,'openspec/changes/internal-cleanup');
  writeFileSync(join(p,'.openspec.yaml'),'schema: spec-driven\nskip_specs: true\n');
  writeFileSync(join(p,'proposal.md'),'## Why\n\nInternal cleanup.\n\n## What Changes\n\nNo behavioral change.\n\n## Capabilities\n\n### New Capabilities\n\nNone.\n\n### Modified Capabilities\n\nNone.\n\n## Impact\n\nSource comments only.\n');
  writeFileSync(join(p,'design.md'),'## Context\n\nInternal cleanup only.\n\n## Decision\n\nClarify a comment.\n');
  writeFileSync(join(p,'tasks.md'),'## 1. Cleanup\n\n- [x] 1.1 Clarify a comment and verify tests.\n');
  writeFileSync(join(p,'context.json'),'{"read":["loan-policy"]}\n');writeFileSync(join(p,'verification.md'),'Fixture evidence: product tests executed.\n');
  const src=join(f.root,'src/library.mjs');writeFileSync(src,read(src)+'\n// Internal note.\n');
  runProductTests(f.root);
  const original=read(f.spec);finish(f.root,'internal-cleanup');assert.equal(read(f.spec),original);
  f.commit('neutral cleanup');gate(f.root,'main');
});

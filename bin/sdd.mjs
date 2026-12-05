#!/usr/bin/env node
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const template = fileURLToPath(new URL('../template/', import.meta.url));
const START = '<!-- sdd:start -->';
const END = '<!-- sdd:end -->';
const MANIFEST = '.sdd/install-manifest.json';
const normalize = text => text.replace(/\r\n?/g, '\n');
const digest = value => createHash('sha256').update(normalize(value.toString('utf8'))).digest('hex');

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? (entry.name === 'node_modules' ? [] : files(join(dir, entry.name))) : [join(dir, entry.name)]);
}

function ensureSafe(target, path) {
  let cursor = path;
  while (cursor !== target) {
    if (existsSync(cursor) && lstatSync(cursor).isSymbolicLink()) throw new Error('Symlink conflict: ' + cursor);
    cursor = dirname(cursor);
  }
}

function managedFiles() {
  const result = new Map();
  for (const source of files(template)) {
    const rel = relative(template, source).replaceAll('\\', '/');
    if (['.sdd/entry.md', '.sdd/openspec-config.yaml', '.sdd/settings.json'].includes(rel)) continue;
    result.set(rel, readFileSync(source));
  }
  // One authoritative skill; vendor-specific discovery files are small generated adapters.
  const wrapper = Buffer.from(
    '---\nname: sdd\ndescription: Product spec-driven delivery and verification.\n---\n\n' +
    'Read and follow .agents/skills/sdd/SKILL.md. It is the authoritative workflow.\n');
  for (const root of ['.github/skills', '.claude/skills', '.opencode/skills', '.omp/skills']) {
    result.set(root + '/sdd/SKILL.md', wrapper);
  }
  return result;
}

export function install(target, upgrade = false) {
  target = resolve(target);
  const manifestPath = join(target, MANIFEST);
  const oldManifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null;
  if (upgrade && !oldManifest) throw new Error('No managed installation manifest; migrate a legacy installation manually');
  if (oldManifest && oldManifest.version !== 1) throw new Error('Unsupported installation manifest version');
  const pending = new Map();
  const nextManifest = { version: 1, files: {}, blocks: {} };
  const managed = managedFiles();

  for (const [rel, bytes] of managed) {
    const dest = join(target, rel);
    ensureSafe(target, dest);
    nextManifest.files[rel] = digest(bytes);
    if (existsSync(dest)) {
      const current = digest(readFileSync(dest));
      if (current === digest(bytes)) continue;
      if (!upgrade || oldManifest.files[rel] !== current) throw new Error('Existing file differs: ' + rel + '; review and merge manually');
    }
    pending.set(dest, bytes);
  }

  // Activated workflow copies are updated only if they still match the old managed template.
  for (const name of ['sdd.yml', 'sdd-evidence.yml']) {
    const rel = '.github/workflows/' + name;
    const dest = join(target, rel);
    ensureSafe(target, dest);
    if (!existsSync(dest) || !upgrade) continue;
    const bytes = managed.get('.sdd/workflows/' + name);
    const current = digest(readFileSync(dest));
    if (current !== digest(bytes)) {
      if (oldManifest.files['.sdd/workflows/' + name] !== current) {
        throw new Error('Activated workflow was customized: ' + rel + '; review manually');
      }
      pending.set(dest, bytes);
    }
  }

  const settings = join(target, '.sdd/settings.json');
  ensureSafe(target, settings);
  if (!existsSync(settings)) pending.set(settings, readFileSync(join(template, '.sdd/settings.json')));
  else if (JSON.parse(readFileSync(settings, 'utf8')).version !== 3) {
    throw new Error('Legacy settings schema; migrate explicitly before installing v0.3');
  }
  const yaml = join(target, 'openspec/config.yaml');
  const yml = join(target, 'openspec/config.yml');
  ensureSafe(target, yaml);
  ensureSafe(target, yml);
  if (!existsSync(yaml) && !existsSync(yml)) pending.set(yaml, readFileSync(join(template, '.sdd/openspec-config.yaml')));

  const mainEntry = normalize(readFileSync(join(template, '.sdd/entry.md'), 'utf8')).trim();
  const blocks = new Map([
    ['AGENTS.md', mainEntry],
    ['.github/copilot-instructions.md', START + '\nFollow the SDD workflow in .agents/skills/sdd/SKILL.md.\n' + END],
    ['CLAUDE.md', START + '\n@AGENTS.md\n' + END],
  ]);
  for (const [rel, block] of blocks) {
    const dest = join(target, rel);
    ensureSafe(target, dest);
    const old = existsSync(dest) ? normalize(readFileSync(dest, 'utf8')) : '';
    nextManifest.blocks[rel] = digest(Buffer.from(block));
    if (old.includes(START) || old.includes(END)) {
      const first = old.indexOf(START);
      const last = old.indexOf(END);
      if (first < 0 || last <= first || old.split(START).length !== 2 || old.split(END).length !== 2) {
        throw new Error('Malformed existing SDD block: ' + rel);
      }
      const existing = old.slice(first, last + END.length);
      if (existing === block) continue;
      if (!upgrade || oldManifest.blocks[rel] !== digest(Buffer.from(existing))) {
        throw new Error('Existing SDD instruction block differs: ' + rel);
      }
      pending.set(dest, Buffer.from(old.slice(0, first) + block + old.slice(last + END.length)));
    } else {
      pending.set(dest, Buffer.from((old.trimEnd() + '\n\n' + block + '\n').trimStart()));
    }
  }

  const ignore = join(target, '.gitignore');
  ensureSafe(target, ignore);
  const previous = existsSync(ignore) ? normalize(readFileSync(ignore, 'utf8')) : '';
  const additions = ['/.sdd/node_modules/', '/.sdd/results/'].filter(line => !previous.split('\n').includes(line));
  if (additions.length) pending.set(ignore, Buffer.from(previous.trimEnd() + '\n\n' + additions.join('\n') + '\n'));

  const manifest = Buffer.from(JSON.stringify(nextManifest, null, 2) + '\n');
  if (!existsSync(manifestPath) || digest(readFileSync(manifestPath)) !== digest(manifest)) pending.set(manifestPath, manifest);
  for (const [path, content] of pending) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  for (const path of ['openspec/specs', 'openspec/changes']) mkdirSync(join(target, path), { recursive: true });
  return pending.size;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const [command, ...args] = process.argv.slice(2);
    if (command === 'init' || command === 'update') {
      if (args.length > 1) throw new Error('Usage: sdd ' + command + ' [target]');
      const target = resolve(args[0] ?? '.');
      const count = install(target, command === 'update');
      console.log('Installed ' + count + ' files. Next: npm ci --prefix .sdd; review product baseline and activate separately.');
    } else {
      const cli = resolve('.sdd/sdd.ts');
      if (!existsSync(cli)) throw new Error('Run sdd init [target] first, then work from the product root.');
      const result = spawnSync(process.execPath, [cli, ...(command ? [command, ...args] : [])], { stdio: 'inherit' });
      if (result.error) throw result.error;
      process.exitCode = result.status ?? 1;
    }
  } catch (error) {
    console.error('SDD: ' + error.message);
    process.exitCode = 1;
  }
}

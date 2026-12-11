#!/usr/bin/env node
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const template = fileURLToPath(new URL('../template/', import.meta.url));
const START = '<!-- sdd:start -->';
const END = '<!-- sdd:end -->';
const MANIFEST = '.sdd/install-manifest.json';
const normalize = text => text.replace(/\r\n?/g, '\n');
const digest = value => createHash('sha256').update(normalize(value.toString('utf8'))).digest('hex');
const USER_OWNED_PATHS = new Set([
  '.sdd/entry.md',
  '.sdd/openspec-config.yaml',
  '.sdd/settings.json',
  '.sdd/factory.json',
  '.paseo/factory/Dockerfile',
  '.paseo/factory/compose.yml',
  '.paseo/factory/.env.example',
  '.paseo/factory/omp-settings.json',
  '.omp/mcp.json',
  '.paseo/profiles.json',
  'paseo.json',
  '.github/pull_request_template.md',
  '.github/workflows/sdd-factory-image.yml',
]);
const USER_OWNED_PREFIXES = ['.paseo/triggers/', '.omp/agents/', 'docs/'];
const USER_OWNED_SPECIAL = new Set(['.sdd/entry.md', '.sdd/openspec-config.yaml', '.sdd/settings.json']);
const isUserOwned = rel => USER_OWNED_PATHS.has(rel) || USER_OWNED_PREFIXES.some(prefix => rel.startsWith(prefix));
const isSecretFile = rel => basename(rel) === '.env';

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? (entry.name === 'node_modules' ? [] : files(join(dir, entry.name))) : [join(dir, entry.name)]);
}
function templateFiles() {
  return files(template).map(source => [relative(template, source).replaceAll('\\', '/'), source]);
}

function ensureSafe(target, path) {
  for (let cursor = path; cursor !== target; cursor = dirname(cursor)) {
    if (existsSync(cursor) && lstatSync(cursor).isSymbolicLink()) throw new Error('Symlink conflict: ' + cursor);
  }
}

function managedFiles(sources) {
  const result = new Map();
  for (const [rel, source] of sources) {
    if (isSecretFile(rel) || isUserOwned(rel)) continue;
    const bytes = readFileSync(source);
    result.set(rel, bytes);
    const skill = /^\.agents\/skills\/([^/]+)\/SKILL\.md$/.exec(rel);
    if (skill) result.set(`.claude/skills/${skill[1]}/SKILL.md`, bytes);
  }
  return result;
}

/** v0.3 settings carried paths and markers that v0.4 no longer needs; keep the test command. */
function migrateSettings(old) {
  return {
    version: 4,
    base_branch: 'main',
    test_command: Array.isArray(old.test_command) ? old.test_command : [],
    test_timeout_minutes: 30,
    acceptance_paths: Array.isArray(old.test_paths) ? old.test_paths : [],
  };
}

function replaceBlock(text, block) {
  const first = text.indexOf(START);
  const last = text.indexOf(END);
  if (first < 0 || last <= first || text.split(START).length !== 2 || text.split(END).length !== 2) return undefined;
  return { existing: text.slice(first, last + END.length), before: text.slice(0, first), after: text.slice(last + END.length) };
}

export function install(target, upgrade = false) {
  target = resolve(target);
  const manifestPath = join(target, MANIFEST);
  const oldManifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null;
  if (upgrade && !oldManifest) throw new Error('No installation manifest; install v0.3+ first or migrate manually');
  if (oldManifest && oldManifest.version !== 1) throw new Error('Unsupported installation manifest version');
  const known = rel => oldManifest?.files?.[rel];
  const pending = new Map();
  const removals = [];
  const nextManifest = { version: 1, files: {}, blocks: {} };
  const sources = templateFiles();
  const managed = managedFiles(sources);

  for (const [rel, bytes] of managed) {
    const dest = join(target, rel);
    ensureSafe(target, dest);
    nextManifest.files[rel] = digest(bytes);
    if (existsSync(dest)) {
      const current = digest(readFileSync(dest));
      if (current === digest(bytes)) continue;
      if (!upgrade || known(rel) !== current) throw new Error('Existing file differs: ' + rel + '; review and merge manually');
    }
    pending.set(dest, bytes);
  }
  for (const [rel, source] of sources) {
    if (!isUserOwned(rel) || USER_OWNED_SPECIAL.has(rel) || isSecretFile(rel)) continue;
    const dest = join(target, rel);
    ensureSafe(target, dest);
    if (!existsSync(dest)) pending.set(dest, readFileSync(source));
  }

  // Files an older version managed and this one does not: remove them only if the user never edited them.
  for (const [rel, old] of Object.entries(oldManifest?.files ?? {})) {
    if (managed.has(rel) || isUserOwned(rel)) continue;
    const dest = join(target, rel);
    if (existsSync(dest) && digest(readFileSync(dest)) === old) removals.push(dest);
  }
  // v0.3 activated two workflows; v0.4 uses one pull_request job. Replace unedited copies.
  if (upgrade) {
    for (const name of ['sdd.yml', 'sdd-evidence.yml']) {
      const dest = join(target, '.github/workflows', name);
      if (!existsSync(dest) || digest(readFileSync(dest)) !== known('.sdd/workflows/' + name)) continue;
      if (name === 'sdd.yml') pending.set(dest, managed.get('.sdd/ci/github-sdd.yml'));
      else removals.push(dest);
    }
  }

  const settings = join(target, '.sdd/settings.json');
  ensureSafe(target, settings);
  if (!existsSync(settings)) pending.set(settings, readFileSync(join(template, '.sdd/settings.json')));
  else {
    const current = JSON.parse(readFileSync(settings, 'utf8'));
    if (current.version === 3) pending.set(settings, Buffer.from(JSON.stringify(migrateSettings(current), null, 2) + '\n'));
    else if (current.version !== 4) throw new Error('Unsupported settings version ' + current.version + '; migrate manually');
  }
  const config = ['openspec/config.yaml', 'openspec/config.yml'].map(p => join(target, p));
  config.forEach(p => ensureSafe(target, p));
  if (!config.some(existsSync)) pending.set(config[0], readFileSync(join(template, '.sdd/openspec-config.yaml')));

  const blocks = new Map([
    ['AGENTS.md', normalize(readFileSync(join(template, '.sdd/entry.md'), 'utf8')).trim()],
    ['CLAUDE.md', START + '\n@AGENTS.md\n' + END],
  ]);
  for (const [rel, old] of Object.entries(oldManifest?.blocks ?? {})) {
    if (blocks.has(rel)) continue;
    const dest = join(target, rel);
    const text = existsSync(dest) ? normalize(readFileSync(dest, 'utf8')) : '';
    const found = replaceBlock(text, '');
    if (found && digest(Buffer.from(found.existing)) === old) {
      const rest = (found.before.trimEnd() + '\n' + found.after.trimStart()).trim();
      if (rest) pending.set(dest, Buffer.from(rest + '\n'));
      else removals.push(dest);
    }
  }
  for (const [rel, block] of blocks) {
    const dest = join(target, rel);
    ensureSafe(target, dest);
    const old = existsSync(dest) ? normalize(readFileSync(dest, 'utf8')) : '';
    nextManifest.blocks[rel] = digest(Buffer.from(block));
    if (old.includes(START) || old.includes(END)) {
      const found = replaceBlock(old, block);
      if (!found) throw new Error('Malformed existing SDD block: ' + rel);
      if (found.existing === block) continue;
      if (!upgrade || oldManifest.blocks?.[rel] !== digest(Buffer.from(found.existing))) {
        throw new Error('Existing SDD instruction block differs: ' + rel);
      }
      pending.set(dest, Buffer.from(found.before + block + found.after));
    } else {
      pending.set(dest, Buffer.from((old.trimEnd() + '\n\n' + block + '\n').trimStart()));
    }
  }

  const ignore = join(target, '.gitignore');
  ensureSafe(target, ignore);
  const previous = existsSync(ignore) ? normalize(readFileSync(ignore, 'utf8')) : '';
  const additions = ['/.sdd/node_modules/', '/.sdd/results/', '/.sdd/examples.json', '/.paseo/factory/.env'].filter(line => !previous.split('\n').includes(line));
  if (additions.length) pending.set(ignore, Buffer.from(previous.trimEnd() + '\n\n' + additions.join('\n') + '\n'));

  const manifest = Buffer.from(JSON.stringify(nextManifest, null, 2) + '\n');
  if (!existsSync(manifestPath) || digest(readFileSync(manifestPath)) !== digest(manifest)) pending.set(manifestPath, manifest);
  for (const [path, content] of pending) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  for (const path of removals) rmSync(path);
  for (const path of ['openspec/specs', 'openspec/changes']) mkdirSync(join(target, path), { recursive: true });
  return { written: pending.size, removed: removals.length };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const [command, ...args] = process.argv.slice(2);
    if (command === 'init' || command === 'update') {
      if (args.length > 1) throw new Error('Usage: sdd ' + command + ' [target]');
      const result = install(resolve(args[0] ?? '.'), command === 'update');
      console.log('SDD ' + command + ': ' + result.written + ' files written, ' + result.removed + ' removed. ' +
        'Next: npm ci --prefix .sdd, set test_command in .sdd/settings.json, run node .sdd/sdd.ts validate.');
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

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
const knownTemplates = JSON.parse(readFileSync(fileURLToPath(new URL('./known-templates.json', import.meta.url)), 'utf8'));
const sdaVersion = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')).version;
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
const TRIGGER_FILES = ['sdd-deliver.yml', 'sdd-review.yml', 'sdd-plan.yml', 'sdd-dispatch.yml'];
const TRIGGER_VALUES = [
  ['REPLACE_PRODUCT', 'product'],
  ['REPLACE_DAEMON', 'daemon'],
  ['REPLACE_REPOSITORY_NAME', 'repositoryName'],
  ['REPLACE_GITHUB_CONNECTION', 'githubConnection'],
  ['REPLACE_REPOSITORY', 'repository'],
];
const TRIGGER_KEYS = TRIGGER_VALUES.map(([, key]) => key);
const cleanManualReason = 'Current file has local changes; kept it instead of replacing it.';

function triggerValues(target) {
  const found = Object.fromEntries(TRIGGER_KEYS.map(key => [key, new Set()]));
  for (const name of TRIGGER_FILES) {
    const path = join(target, '.paseo/triggers', name);
    if (!existsSync(path)) continue;
    ensureSafe(target, path);
    const text = readFileSync(path, 'utf8');
    const values = {
      product: text.match(/^[ \t]*name:[ \t]*sdd-(.+?)-(?:deliver|review|plan|dispatch)[ \t]*$/m)?.[1],
      daemon: text.match(/^[ \t]*daemon:[ \t]*([^\s#]+)/m)?.[1],
      repositoryName: text.match(/^[ \t]*cwd:[ \t]*\/workspace\/([^\s#]+)/m)?.[1],
      githubConnection: text.match(/^[ \t]*connection:[ \t]*([^\s#]+)/m)?.[1],
      repository: text.match(/^[ \t]*repositories:[ \t]*\[[ \t]*([^\s,\]]+)[ \t]*\]/m)?.[1],
    };
    for (const [key, value] of Object.entries(values)) {
      if (value && !value.startsWith('REPLACE_')) found[key].add(value);
    }
  }
  const conflict = Object.values(found).some(values => values.size > 1);
  return {
    conflict,
    hasValues: Object.values(found).some(values => values.size),
    values: conflict ? {} : Object.fromEntries(Object.entries(found).flatMap(([key, values]) =>
      values.size === 1 ? [[key, [...values][0]]] : [])),
  };
}

function fillTrigger(text, values) {
  for (const [placeholder, key] of TRIGGER_VALUES) {
    if (values[key]) text = text.replaceAll(placeholder, values[key]);
  }
  return text;
}
function hasTriggerPlaceholders(text) {
  return /^(?:[ \t]*name:[ \t]*sdd-REPLACE_PRODUCT-(?:deliver|review|plan|dispatch)|[ \t]*daemon:[ \t]*REPLACE_DAEMON|[ \t]*cwd:[ \t]*\/workspace\/REPLACE_REPOSITORY_NAME|[ \t]*connection:[ \t]*REPLACE_GITHUB_CONNECTION|[ \t]*repositories:[ \t]*\[[ \t]*REPLACE_REPOSITORY)/m.test(text);
}

function unfillValue(text, pattern, value, placeholder) {
  if (!value) return text;
  return text.replace(pattern, (line, before, current, after) => current === value ? before + placeholder + after : line);
}

function unfillTrigger(text, rel, values) {
  const role = basename(rel).match(/^sdd-(deliver|review|plan|dispatch)\.yml$/)?.[1];
  if (role) {
    text = unfillValue(text, new RegExp(`^([ \\t]*name:[ \\t]*sdd-)(.*?)(-${role}[ \\t]*)$`, 'm'), values.product, 'REPLACE_PRODUCT');
  }
  text = unfillValue(text, /^([ \t]*daemon:[ \t]*)([^ \t#]+)([ \t]*)$/m, values.daemon, 'REPLACE_DAEMON');
  text = unfillValue(text, /^([ \t]*cwd:[ \t]*\/workspace\/)([^ \t#]+)([ \t]*)$/m, values.repositoryName, 'REPLACE_REPOSITORY_NAME');
  text = unfillValue(text, /^([ \t]*connection:[ \t]*)([^ \t#]+)([ \t]*)$/m, values.githubConnection, 'REPLACE_GITHUB_CONNECTION');
  return unfillValue(text, /^([ \t]*repositories:[ \t]*\[\s*)([^\s,\]]+)(\s*\][ \t]*)$/m, values.repository, 'REPLACE_REPOSITORY');
}

function triggerManualReason(state) {
  if (state.conflict) return 'Existing trigger values conflict; make the sibling trigger values agree before deploying.';
  if (!state.hasValues) return 'No configured sibling trigger values; replace the REPLACE_* placeholders before deploying.';
  return 'Some trigger values are missing from siblings; replace the remaining REPLACE_* placeholders before deploying.';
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
  const oldOwned = oldManifest?.owned ?? {};
  const pending = new Map();
  const removals = [];
  const created = new Set();
  const updated = new Set();
  const manual = [];
  const manualPaths = new Set();
  const reportManual = (path, reason) => {
    if (manualPaths.has(path)) return;
    manualPaths.add(path);
    manual.push({ path, reason });
  };
  const nextManifest = { version: 1, sdaVersion, files: {}, owned: { ...oldOwned }, blocks: {} };
  const sources = templateFiles();
  const managed = managedFiles(sources);
  const products = triggerValues(target);

  for (const [rel, bytes] of managed) {
    const dest = join(target, rel);
    ensureSafe(target, dest);
    nextManifest.files[rel] = digest(bytes);
    if (existsSync(dest)) {
      const current = digest(readFileSync(dest));
      if (current === digest(bytes)) continue;
      if (!upgrade || (known(rel) !== current && !knownTemplates[rel]?.includes(current))) {
        throw new Error('Existing file differs: ' + rel + '; review and merge manually');
      }
    }
    pending.set(dest, bytes);
  }
  for (const [rel, source] of sources) {
    if (!isUserOwned(rel) || USER_OWNED_SPECIAL.has(rel) || isSecretFile(rel)) continue;
    const dest = join(target, rel);
    ensureSafe(target, dest);
    const bytes = readFileSync(source);
    const isTrigger = rel.startsWith('.paseo/triggers/');
    const rendered = isTrigger ? Buffer.from(fillTrigger(bytes.toString('utf8'), products.values)) : bytes;
    const renderedDigest = digest(rendered);
    if (!existsSync(dest)) {
      pending.set(dest, rendered);
      created.add(rel);
      nextManifest.owned[rel] = renderedDigest;
      if (isTrigger && hasTriggerPlaceholders(rendered.toString('utf8'))) reportManual(rel, triggerManualReason(products));
      continue;
    }
    if (!upgrade) continue;
    const currentBytes = readFileSync(dest);
    const currentDigest = digest(currentBytes);
    if (rel === '.sdd/factory.json') {
      const previous = oldOwned[rel];
      const releases = knownTemplates[rel] ?? [];
      const templateChanged = previous !== undefined ? previous !== digest(bytes) : releases.length > 0 && !releases.includes(digest(bytes));
      if (templateChanged && currentDigest !== digest(bytes)) {
        reportManual(rel, 'The factory settings template changed; review and merge it manually.');
      }
      continue;
    }
    let clean;
    if (isTrigger) {
      const normalizedDigest = digest(Buffer.from(unfillTrigger(currentBytes.toString('utf8'), rel, products.values)));
      clean = currentDigest === oldOwned[rel] || normalizedDigest === oldOwned[rel] || normalizedDigest === digest(bytes)
        || knownTemplates[rel]?.includes(normalizedDigest) || knownTemplates[rel]?.includes(currentDigest);
    } else {
      clean = currentDigest === oldOwned[rel] || knownTemplates[rel]?.includes(currentDigest);
    }
    if (clean) {
      if (currentDigest !== renderedDigest) {
        pending.set(dest, rendered);
        updated.add(rel);
      }
      nextManifest.owned[rel] = renderedDigest;
      if (isTrigger && hasTriggerPlaceholders(rendered.toString('utf8'))) reportManual(rel, triggerManualReason(products));
    } else if (currentDigest !== renderedDigest) {
      reportManual(rel, isTrigger && hasTriggerPlaceholders(rendered.toString('utf8')) ? triggerManualReason(products) : cleanManualReason);
    }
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
  if (!existsSync(settings)) {
    const bytes = readFileSync(join(template, '.sdd/settings.json'));
    pending.set(settings, bytes);
    created.add('.sdd/settings.json');
    nextManifest.owned['.sdd/settings.json'] = digest(bytes);
  } else {
    const current = JSON.parse(readFileSync(settings, 'utf8'));
    if (current.version === 3) {
      const bytes = Buffer.from(JSON.stringify(migrateSettings(current), null, 2) + '\n');
      pending.set(settings, bytes);
      updated.add('.sdd/settings.json');
      nextManifest.owned['.sdd/settings.json'] = digest(bytes);
    } else if (current.version !== 4) throw new Error('Unsupported settings version ' + current.version + '; migrate manually');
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
  const next = ['npm ci --prefix .sdd'];
  if (!oldManifest) next.push('set test_command in .sdd/settings.json');
  next.push('node .sdd/sdd.ts validate');
  if ([...pending.keys(), ...removals].some(path => relative(target, path).replaceAll('\\', '/').startsWith('.paseo/'))) {
    next.push('after merging, run node .sdd/factory.ts upgrade');
  }
  return { written: pending.size, removed: removals.length, updated: [...updated], created: [...created], manual, next };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const [command, ...args] = process.argv.slice(2);
    if (command === 'init' || command === 'update') {
      if (args.length > 1) throw new Error('Usage: sdd ' + command + ' [target]');
      const result = install(resolve(args[0] ?? '.'), command === 'update');
      console.log(`SDD ${command}: ${result.written} files written, ${result.removed} removed.`);
      console.log('SDD ' + sdaVersion);
      console.log('Updated: ' + (result.updated.length ? result.updated.join(', ') : 'none'));
      console.log('Created: ' + (result.created.length ? result.created.join(', ') : 'none'));
      console.log('Manual: ' + (result.manual.length ? result.manual.map(item => item.path + ' — ' + item.reason).join('\n  ') : 'none'));
      console.log('Next: ' + result.next.join('; '));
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

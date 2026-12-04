#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const template = fileURLToPath(new URL('../template/', import.meta.url));
const START = '<!-- sdd:start -->', END = '<!-- sdd:end -->';
const normalize = text => text.replaceAll('\r\n', '\n');

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? (entry.name === 'node_modules' ? [] : files(join(dir, entry.name))) : [join(dir, entry.name)]);
}
export function install(target) {
  target = resolve(target);
  const pending = new Map();
  for (const source of files(template)) {
    const rel = relative(template, source).replaceAll('\\', '/');
    if (['.sdd/entry.md', '.sdd/openspec-config.yaml'].includes(rel)) continue;
    const dest = join(target, rel), bytes = readFileSync(source);
    if (existsSync(dest)) {
      if (rel === '.sdd/settings.json' || normalize(readFileSync(dest, 'utf8')) === normalize(bytes.toString('utf8'))) continue;
      throw new Error('Existing file differs: ' + dest + '; review and merge manually');
    }
    pending.set(dest, bytes);
  }
  const config = join(target, 'openspec/config.yaml');
  if (!existsSync(config)) pending.set(config, readFileSync(join(template, '.sdd/openspec-config.yaml')));
  const entry = normalize(readFileSync(join(template, '.sdd/entry.md'), 'utf8')).trim();
  for (const rel of ['AGENTS.md', '.github/copilot-instructions.md']) {
    const dest = join(target, rel), old = existsSync(dest) ? readFileSync(dest, 'utf8') : '';
    if (old.includes(START) || old.includes(END)) {
      if (old.split(START).length !== 2 || old.split(END).length !== 2 || !normalize(old).includes(entry)) throw new Error('Existing SDD instruction block differs: ' + dest);
      continue;
    }
    pending.set(dest, Buffer.from((old.trimEnd() + '\n\n' + entry + '\n').trimStart()));
  }
  const ignore = join(target, '.gitignore');
  const old = existsSync(ignore) ? readFileSync(ignore, 'utf8') : '';
  if (!old.split(/\r?\n/).includes('/.sdd/node_modules/')) pending.set(ignore, Buffer.from(old.trimEnd() + '\n\n/.sdd/node_modules/\n'));
  for (const [path, content] of pending) {
    mkdirSync(dirname(path), {recursive:true});
    writeFileSync(path, content);
  }
  for (const rel of ['openspec/specs','openspec/changes']) mkdirSync(join(target, rel), {recursive:true});
  return pending.size;
}
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const [command, ...args] = process.argv.slice(2);
    if (command === 'init') {
      if (args.length > 1) throw new Error('Usage: sdd init [target]');
      const target = resolve(args[0] ?? '.');
      console.log('Installed ' + install(target) + ' files. Next: npm install --prefix .sdd (in the product); configure .sdd/settings.json.');
    } else {
      const cli = resolve('.sdd/sdd.ts');
      if (!existsSync(cli)) throw new Error('Run sdd init [target] first, then work from the product root.');
      const result = spawnSync(process.execPath, [cli, ...(command ? [command, ...args] : [])], {stdio:'inherit'});
      if (result.error) throw result.error;
      process.exitCode = result.status ?? 1;
    }
  } catch (error) { console.error('SDD: ' + error.message); process.exitCode = 1; }
}

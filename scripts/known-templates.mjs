#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const normalize = text => text.replace(/\r\n?/g, '\n');
const digest = text => createHash('sha256').update(normalize(text)).digest('hex');
const tags = git('tag', '-l', 'v*', '--sort=version:refname').trim().split('\n').filter(Boolean);
const templates = new Map();

for (const tag of tags) {
  const paths = git('ls-tree', '-r', '--name-only', tag, '--', 'template/').trim().split('\n').filter(Boolean);
  for (const path of paths) {
    const rel = path.slice('template/'.length);
    const versions = templates.get(rel) ?? new Set();
    versions.add(digest(git('show', `${tag}:${path}`)));
    templates.set(rel, versions);
  }
}
function templatePaths(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory()
      ? (entry.name === 'node_modules' ? [] : templatePaths(join(directory, entry.name), path))
      : [path];
  });
}

for (const path of templatePaths(join(root, 'template'))) {
  if (!templates.has(path)) templates.set(path, new Set());
}


const output = '{\n' + [...templates.entries()]
  .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  .map(([path, versions], index, entries) => `  ${JSON.stringify(path)}: ${JSON.stringify([...versions].sort())}${index === entries.length - 1 ? '' : ','}`)
  .join('\n') + '\n}\n';
writeFileSync(join(root, 'bin/known-templates.json'), output);

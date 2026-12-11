import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
function templateFiles(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? templateFiles(join(directory, entry.name), path) : [path];
  });
}
const scratch = mkdtempSync(join(tmpdir(), 'sdd-pack-'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
function runNpm(args, cwd = root) {
  // On Windows npm.cmd is a shell shim; use the installed npm CLI through Node instead.
  const cli = process.env.npm_execpath;
  return cli
    ? execFileSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' })
    : execFileSync(npm, args, { cwd, encoding: 'utf8', shell: process.platform === 'win32' });
}
try {
  // npm 10 prints an array of packages, npm 12 an object keyed by package name.
  const output = JSON.parse(runNpm(['pack', '--json', '--pack-destination', scratch]));
  const packed = Array.isArray(output) ? output[0] : Object.values(output)[0];
  // `files` lists whole directories, which overrides .gitignore: a local `.env` beside an example would ship.
  assert.deepEqual(packed.files.map(f => f.path).filter(path => path.split('/').at(-1) === '.env'), []);
  const consumer = join(scratch, 'consumer');
  const product = join(scratch, 'product');
  mkdirSync(consumer);
  mkdirSync(product);
  runNpm(['install', '--ignore-scripts', '--no-audit', '--no-fund', join(scratch, packed.filename)], consumer);
  const packageRoot = join(consumer, 'node_modules/spec-driven-approach');
  const bin = join(packageRoot, 'bin/sdd.mjs');
  execFileSync(process.execPath, [bin, 'init', product], { stdio: 'inherit' });
  const template = join(packageRoot, 'template');
  const skills = templateFiles(template).filter(path => /^\.agents\/skills\/[^/]+\/SKILL\.md$/.test(path));
  assert(skills.length > 0);
  for (const path of skills) {
    const claudePath = path.replace('.agents/skills/', '.claude/skills/');
    assert.deepEqual(readFileSync(join(product, claudePath)), readFileSync(join(product, path)));
  }
  const userOwned = '.sdd/factory.json';
  assert.deepEqual(readFileSync(join(product, userOwned)), readFileSync(join(template, userOwned)));
  const manifest = JSON.parse(readFileSync(join(product, '.sdd/install-manifest.json'), 'utf8'));
  const workflow = '.github/workflows/sdd-factory-image.yml';
  assert(existsSync(join(product, workflow)));
  assert.equal(manifest.files[workflow], undefined);
  assert.equal(manifest.files[userOwned], undefined);
  assert(existsSync(join(product, '.agents/skills/sdd/SKILL.md')));
  assert(existsSync(join(product, '.claude/skills/sdd/SKILL.md')));
  assert(existsSync(join(product, '.sdd/package-lock.json')));
  runNpm(['ci', '--ignore-scripts', '--no-audit', '--no-fund'], join(product, '.sdd'));
  const status = JSON.parse(execFileSync(process.execPath, [join(product, '.sdd/sdd.ts'), '--root', product, 'status'], { encoding: 'utf8' }));
  assert.equal(status.testsConfigured, false);
  assert.deepEqual(status.activeChanges, []);
  console.log('Packed distribution installed and executable.');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

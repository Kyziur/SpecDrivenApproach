import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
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
  const packed = JSON.parse(runNpm(['pack', '--json', '--pack-destination', scratch]))[0];
  const consumer = join(scratch, 'consumer');
  const product = join(scratch, 'product');
  mkdirSync(consumer);
  mkdirSync(product);
  runNpm(['install', '--ignore-scripts', '--no-audit', '--no-fund', join(scratch, packed.filename)], consumer);
  const bin = join(consumer, 'node_modules/spec-driven-approach/bin/sdd.mjs');
  execFileSync(process.execPath, [bin, 'init', product], { stdio: 'inherit' });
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

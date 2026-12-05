import {
  openSync, closeSync, existsSync, lstatSync, readFileSync, readdirSync, mkdirSync, writeFileSync,
  mkdtempSync, rmSync, copyFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parse, stringify } from 'yaml';
import { check, normalized, buildCatalog, checkNativeCatalog } from './requirements.ts';
import type { Catalog } from './requirements.ts';

export const OPENSPEC_VERSION = '2.3.0';
export const HERE = dirname(fileURLToPath(import.meta.url));
export const RESULTS = '.sdd/results';
export const read = (path: string) => readFileSync(path, 'utf8');
export const json = (path: string) => JSON.parse(read(path));
export const posix = (path: string) => path.replaceAll('\\', '/');
export const rel = (root: string, path: string) => posix(relative(root, path));
export const nameOf = (path: string) => path.split(/[\\/]/).at(-1)!;
export const file = (path: string) => existsSync(path) && lstatSync(path).isFile();
export const dir = (path: string) => existsSync(path) && lstatSync(path).isDirectory();

export type Settings = {
  version: 4;
  base_branch: string;
  test_command: string[];
  test_timeout_minutes: number;
  acceptance_paths: string[];
  require_all_criteria: boolean;
  frozen_acceptance: boolean;
};

export function identifier(value: unknown): string {
  check(typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value),
    'Invalid change/capability ID (use kebab-case): ' + String(value));
  return value;
}

export function safePath(path: unknown, key = 'path'): string {
  check(typeof path === 'string' && path.length > 0 && !path.includes('\\') &&
    !path.includes(':') && !/[\x00-\x1f]/.test(path), 'Invalid ' + key + ': ' + String(path));
  const canonical = path.replace(/\/$/, '');
  check(canonical.split('/').every(part => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git'),
    'Noncanonical or forbidden ' + key + ': ' + path);
  return canonical;
}

/** Settings are small on purpose: how to run the acceptance tests, and where the main branch is. */
export function parseSettings(text: string): Settings {
  const data = JSON.parse(text);
  check(data?.version === 4, 'Unsupported .sdd/settings.json version; run the installer update to migrate');
  const command = data.test_command ?? [];
  check(Array.isArray(command) && command.every((v: unknown) => typeof v === 'string' && v.trim()),
    'test_command must be an argument array, e.g. ["npm", "run", "test:acceptance"]');
  const timeout = data.test_timeout_minutes ?? 30;
  check(Number.isInteger(timeout) && timeout >= 1 && timeout <= 240, 'test_timeout_minutes must be 1..240');
  const paths = data.acceptance_paths ?? [];
  check(Array.isArray(paths), 'acceptance_paths must be an array');
  const all = data.require_all_criteria ?? false;
  check(typeof all === 'boolean', 'require_all_criteria must be true or false');
  const frozen = data.frozen_acceptance ?? false;
  check(typeof frozen === 'boolean', 'frozen_acceptance must be true or false');
  const base = data.base_branch ?? 'main';
  check(typeof base === 'string' && base && !base.startsWith('-'), 'Invalid base_branch');
  return {
    version: 4, base_branch: base, test_command: command, test_timeout_minutes: timeout,
    acceptance_paths: paths.map((p: unknown) => safePath(p, 'acceptance_paths')),
    require_all_criteria: all,
    frozen_acceptance: frozen,
  };
}

export function settings(root: string): Settings {
  const path = join(root, '.sdd/settings.json');
  check(file(path), 'Missing .sdd/settings.json; install SDD first');
  return parseSettings(read(path));
}

export function list(base: string): string[] {
  if (!existsSync(base)) return [];
  check(dir(base), 'Expected directory: ' + base);
  const items = readdirSync(base, { withFileTypes: true });
  for (const item of items) check(!item.isSymbolicLink(), 'Symlink unsupported: ' + join(base, item.name));
  return items.filter(item => item.isDirectory()).map(item => join(base, item.name)).sort();
}

export function specFiles(base: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const folder of list(base)) {
    const capability = identifier(nameOf(folder));
    const path = join(folder, 'spec.md');
    check(file(path), 'Missing spec.md: ' + folder);
    check(list(folder).length === 0, 'Nested capability directories are not supported: ' + folder);
    result.set(capability, path);
  }
  return result;
}

export const live = (root: string) => specFiles(join(root, 'openspec/specs'));
export const changes = (root: string) => list(join(root, 'openspec/changes')).filter(p => nameOf(p) !== 'archive');
export const archives = (root: string) => list(join(root, 'openspec/changes/archive'));
export const deltas = (path: string) => specFiles(join(path, 'specs'));
export const catalogOf = (root: string) => buildCatalog(live(root));

export function changeDir(root: string, id: string): string {
  const path = join(root, 'openspec/changes', identifier(id));
  check(id !== 'archive' && dir(path), 'Unknown active change: ' + id + ' (see: sdd status)');
  return path;
}

export function configPath(root: string): string {
  for (const name of ['config.yaml', 'config.yml']) {
    const path = join(root, 'openspec', name);
    if (existsSync(path)) {
      check(file(path), 'OpenSpec config must be a regular file');
      return path;
    }
  }
  throw new Error('Missing openspec/config.yaml');
}

export function projectConfig(root: string) {
  const result = parse(read(configPath(root)));
  check(result && typeof result === 'object' && !Array.isArray(result), 'OpenSpec config must be a mapping');
  check(!result.schema || result.schema === 'spec-driven', 'Only the native spec-driven schema is supported');
  check(!existsSync(join(root, 'openspec/schemas')), 'Custom local OpenSpec schemas are not supported');
  return result;
}

export function copyConfig(from: string, to: string) {
  projectConfig(from);
  const source = configPath(from);
  mkdirSync(join(to, 'openspec'), { recursive: true });
  copyFileSync(source, join(to, 'openspec', nameOf(source)));
}

export function metadata(path: string): Record<string, unknown> {
  const meta = join(path, '.openspec.yaml');
  check(file(meta), 'Missing change metadata: ' + meta);
  const result = parse(read(meta));
  check(result && typeof result === 'object' && !Array.isArray(result), 'Invalid change metadata: ' + meta);
  return result;
}

export function saveMetadata(path: string, data: Record<string, unknown>) {
  writeFileSync(join(path, '.openspec.yaml'), stringify(data), 'utf8');
}

type Run = { status: number | null; stdout: Buffer; stderr: Buffer };
function spawn(command: string, args: string[], cwd: string): Run {
  const env = { ...process.env, NO_COLOR: '1', GIT_OPTIONAL_LOCKS: '0' };
  const result = spawnSync(command, args, { cwd, timeout: 180_000, maxBuffer: 128 * 1024 * 1024, env, windowsHide: true });
  if (result.error) throw result.error;
  return result;
}

function runBuffer(command: string, args: string[], cwd: string): Buffer {
  const result = spawn(command, args, cwd);
  check(result.status === 0,
    command + ' ' + args.slice(0, 5).join(' ') + ' failed (' + result.status + '): ' +
    (result.stderr.length ? result.stderr : result.stdout).toString('utf8').trim().slice(0, 4000));
  return result.stdout;
}

export function git(root: string, ...args: string[]): string {
  return runBuffer('git', args, root).toString('utf8');
}

/** git grep exits with 1 when nothing matches; that is an empty result, not an error. */
export function gitGrep(root: string, args: string[]): string {
  const result = spawn('git', ['grep', ...args], root);
  if (result.status === 1) return '';
  check(result.status === 0, 'git grep failed: ' + result.stderr.toString('utf8').trim().slice(0, 2000));
  return result.stdout.toString('utf8');
}

export function resolveCommit(root: string, ref: string): string {
  check(ref && !ref.startsWith('-'), 'Invalid Git revision');
  return git(root, 'rev-parse', '--verify', ref + '^{commit}').trim();
}

export function tryCommit(root: string, ref: string): string | undefined {
  try { return resolveCommit(root, ref); } catch { return undefined; }
}

/** The branch a change is delivered into: explicit ref, configured base branch, its remote, then HEAD. */
export function baseCommit(root: string, ref?: string): string {
  if (ref) return resolveCommit(root, ref);
  const name = settings(root).base_branch;
  const found = tryCommit(root, 'origin/' + name) ?? tryCommit(root, name);
  return found ? git(root, 'merge-base', found, 'HEAD').trim() : resolveCommit(root, 'HEAD');
}

export function requireFullHistory(root: string) {
  check(git(root, 'rev-parse', '--is-shallow-repository').trim() === 'false',
    'Shallow Git history; fetch full history (actions/checkout fetch-depth: 0)');
}

export function rootCheck(root: string) {
  check(git(root, 'rev-parse', '--show-prefix').trim() === '', 'Run from the product Git repository root');
}

export function diffPaths(root: string, base: string, head: string): string[] {
  return git(root, 'diff', '--name-only', '--no-renames', '-z', base, head).split('\0').filter(Boolean);
}

export function treePaths(root: string, revision: string, prefix?: string): string[] {
  const args = ['ls-tree', '-r', '-z', '--name-only', '--full-tree', revision];
  if (prefix) args.push('--', prefix);
  return git(root, ...args).split('\0').filter(Boolean);
}

/** Extract exact Git blobs as data: no checkout filters, hooks, symlinks or submodules. */
export function extractTree(root: string, revision: string, target: string, include: (path: string) => boolean) {
  const lines = git(root, 'ls-tree', '-r', '-z', '--full-tree', revision).split('\0').filter(Boolean);
  for (const line of lines) {
    const match = line.match(/^(\d+) (\w+) ([0-9a-f]+)\t([\s\S]+)$/);
    check(match, 'Malformed Git tree entry');
    const [, mode, type, sha, path] = match;
    if (!include(path)) continue;
    safePath(path);
    check(type === 'blob' && (mode === '100644' || mode === '100755'), 'Unsupported tracked entry: ' + path);
    const full = join(target, path);
    mkdirSync(dirname(full), { recursive: true });
    const fd = openSync(full, 'w');
    try {
      const result = spawnSync('git', ['cat-file', 'blob', sha], { cwd: root, stdio: ['ignore', fd, 'pipe'], windowsHide: true });
      if (result.error) throw result.error;
      check(result.status === 0, 'Unable to extract Git blob: ' + path);
    } finally {
      closeSync(fd);
    }
  }
}

export function temp<T>(prefix: string, fn: (path: string) => T): T {
  const root = mkdtempSync(join(tmpdir(), prefix));
  try { return fn(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
}

function openspecBin(): string {
  for (let cursor = HERE; ; cursor = dirname(cursor)) {
    const pkg = join(cursor, 'node_modules/@fission-ai/openspec/package.json');
    if (file(pkg)) {
      const data = json(pkg);
      check(data.version === OPENSPEC_VERSION, 'Expected OpenSpec ' + OPENSPEC_VERSION + '; found ' + data.version);
      const bin = typeof data.bin === 'string' ? data.bin : data.bin?.openspec;
      check(typeof bin === 'string', 'OpenSpec package does not expose a CLI');
      return join(dirname(pkg), bin);
    }
    if (dirname(cursor) === cursor) break;
  }
  throw new Error('Install the pinned OpenSpec: npm ci --prefix .sdd');
}

export function native(root: string, ...args: string[]): string {
  return runBuffer(process.execPath, [openspecBin(), ...args], root).toString('utf8');
}

/** Pass-through for agents: native output, no wrapping. */
export function nativeRaw(root: string, args: string[]): Run {
  return spawn(process.execPath, [openspecBin(), ...args], root);
}

export function nativeJson(root: string, ...args: string[]): any {
  return JSON.parse(native(root, ...args, '--json'));
}

export type NativeArtifact = { id: string; status: string };
export function nativeStatus(root: string, id: string): { isComplete: boolean; artifacts: NativeArtifact[] } {
  const data = nativeJson(root, 'status', '--change', id);
  check(typeof data.isComplete === 'boolean' && Array.isArray(data.artifacts), 'Unexpected OpenSpec status response');
  return data;
}

export function nativeProgress(root: string, id: string): { total: number; complete: number; remaining: number } {
  const data = nativeJson(root, 'instructions', 'apply', '--change', id);
  const progress = data.progress;
  check(data.taskTrackingConfigured === true && progress && Number.isInteger(progress.total) &&
    Number.isInteger(progress.complete) && progress.total === progress.complete + progress.remaining,
    'Native OpenSpec task tracking is missing or invalid for ' + id);
  return progress;
}

/** Strict native validation plus parser parity, limited to the capabilities that actually changed. */
export function validateNative(root: string, catalog: Catalog, capabilities: Iterable<string>) {
  const selected = [...new Set(capabilities)].filter(cap => live(root).has(cap));
  if (!selected.length) return;
  native(root, 'validate', '--specs', '--strict');
  for (const cap of selected) checkNativeCatalog(catalog, cap, nativeJson(root, 'show', cap, '--type', 'spec'));
}

export type Snapshot = Map<string, string>;
export const snapshot = (root: string): Snapshot => new Map([...live(root)].map(([id, path]) => [id, normalized(read(path))]));
export function same(a: Snapshot, b: Snapshot): boolean {
  return a.size === b.size && [...a].every(([id, value]) => b.get(id) === value);
}

export function fromSnapshot(root: string, specs: Snapshot) {
  mkdirSync(join(root, 'openspec/specs'), { recursive: true });
  for (const [id, body] of specs) {
    const path = join(root, 'openspec/specs', identifier(id));
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'spec.md'), body, 'utf8');
  }
}

export function commitSpecs(root: string, revision: string): Snapshot {
  return temp('sdd-specs-', target => {
    extractTree(root, revision, target, path => path.startsWith('openspec/specs/'));
    return snapshot(target);
  });
}

export function snapshotCatalog(specs: Snapshot): Catalog {
  return temp('sdd-catalog-', root => {
    fromSnapshot(root, specs);
    return catalogOf(root);
  });
}

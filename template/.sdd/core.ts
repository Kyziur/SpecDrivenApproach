import {
  existsSync, lstatSync, readFileSync, readdirSync, mkdirSync, writeFileSync,
  mkdtempSync, rmSync, copyFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { parse, stringify } from 'yaml';
import { check, normalized, buildCatalog, checkNativeCatalog, visibleLines, references } from './requirements.ts';
import { under } from './trace.ts';
import type { Settings } from './trace.ts';
import type { Catalog } from './requirements.ts';

export const OPENSPEC_VERSION = '2.3.0';
export const HERE = dirname(fileURLToPath(import.meta.url));
export const read = (path: string) => readFileSync(path, 'utf8');
export const json = (path: string) => JSON.parse(read(path));
export const posix = (path: string) => path.replaceAll('\\', '/');
export const rel = (root: string, path: string) => posix(relative(root, path));
export const nameOf = (path: string) => path.split(/[\\/]/).at(-1)!;
export const file = (path: string) => existsSync(path) && lstatSync(path).isFile();
export const dir = (path: string) => existsSync(path) && lstatSync(path).isDirectory();

export function identifier(value: unknown): string {
  check(typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value),
    'Invalid flat kebab-case ID: ' + String(value));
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

function strings(value: unknown, key: string): string[] {
  check(Array.isArray(value) && value.every(v => typeof v === 'string' && v.trim()),
    key + ' must be a string array');
  return value;
}

export function settings(root: string): Settings {
  const path = join(root, '.sdd/settings.json');
  check(file(path), 'Missing .sdd/settings.json');
  const data = json(path);
  check(data?.version === 3, 'Unsupported settings version; migrate to v0.3 explicitly');
  for (const key of ['source_paths', 'test_paths', 'product_paths']) {
    data[key] = strings(data[key], key).map(p => safePath(p, key));
    check(new Set(data[key]).size === data[key].length, 'Duplicate ' + key);
  }
  for (const key of ['source_extensions', 'test_extensions']) {
    data[key] = strings(data[key], key);
    check(data[key].every((v: string) => /^\.[a-z0-9]+$/.test(v)), 'Invalid extension in ' + key);
  }
  data.test_command = strings(data.test_command, 'test_command');
  data.test_reports = strings(data.test_reports, 'test_reports').map(p => safePath(p, 'test_reports'));
  for (const path of data.test_reports) {
    check(path.startsWith('.sdd/results/') && /\.(xml|trx)$/i.test(path),
      'Reports must be XML/TRX files under .sdd/results/');
  }
  check(new Set(data.test_reports).size === data.test_reports.length, 'Duplicate test report paths');
  check(Boolean(data.test_command.length) === Boolean(data.test_reports.length),
    'Configure both test_command and test_reports, or neither');
  check(!('manual' in data) && !('related' in data), 'Remove global manual/related settings; use change metadata and spec references');
  return data as Settings;
}

export function scope(config: Settings): string[] {
  return [...new Set([...config.source_paths, ...config.test_paths, ...config.product_paths])];
}

export function requireConfigured(config: Settings) {
  check(scope(config).length > 0, 'Unconfigured product: set nonempty source_paths, test_paths or product_paths before activation');
  check(scope(config).every(p => !under(p, ['.sdd', 'openspec'])), 'Product scope must not include SDD policy or specification storage');
  check(config.source_paths.every(p => !under(p, config.test_paths)) &&
    config.test_paths.every(p => !under(p, config.source_paths)),
    'Source and test path scopes must not overlap');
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
  if (existsSync(base)) {
    check(readdirSync(base, { withFileTypes: true }).every(item => item.isDirectory()), 'Unexpected file in spec root: ' + base);
  }
  for (const folder of list(base)) {
    const capability = identifier(nameOf(folder));
    check(readdirSync(folder, { withFileTypes: true }).every(item => item.name === 'spec.md' && item.isFile()), 'Unexpected file or nested capability: ' + folder);
    const path = join(folder, 'spec.md');
    check(file(path), 'Missing spec.md: ' + folder);
    result.set(capability, path);
  }
  return result;
}

export const live = (root: string) => specFiles(join(root, 'openspec/specs'));
export const changes = (root: string) => list(join(root, 'openspec/changes')).filter(p => nameOf(p) !== 'archive');
export const archives = (root: string) => list(join(root, 'openspec/changes/archive'));
export const deltas = (path: string) => specFiles(join(path, 'specs'));

export function changeDir(root: string, id: string): string {
  const path = join(root, 'openspec/changes', identifier(id));
  check(id !== 'archive' && dir(path), 'Unknown active change: ' + id);
  return path;
}

export function configPath(root: string): string {
  const yaml = join(root, 'openspec/config.yaml');
  const yml = join(root, 'openspec/config.yml');
  if (existsSync(yaml)) {
    check(file(yaml), 'OpenSpec config must be regular file');
    return yaml;
  }
  check(file(yml), 'Missing openspec/config.yaml or config.yml');
  return yml;
}

export function projectConfig(root: string): Record<string, unknown> {
  const result = parse(read(configPath(root)));
  check(result && typeof result === 'object' && !Array.isArray(result), 'OpenSpec config must be a mapping');
  check(!result.schema || result.schema === 'spec-driven', 'Only native spec-driven schema is supported');
  check(!result.store && !result.references?.length, 'External OpenSpec stores/references require a separate reviewed adapter');
  check(!existsSync(join(root, 'openspec/schemas')), 'Custom local schemas are not supported by this policy');
  return result;
}

export function metadata(path: string): Record<string, unknown> {
  const result = parse(read(join(path, '.openspec.yaml')));
  check(result && typeof result === 'object' && !Array.isArray(result), 'Missing or invalid change metadata');
  check(!result.schema || result.schema === 'spec-driven', 'Only native spec-driven schema is supported');
  return result;
}

export function saveMetadata(path: string, data: Record<string, unknown>) {
  writeFileSync(join(path, '.openspec.yaml'), stringify(data), 'utf8');
}

function runBuffer(command: string, args: string[], cwd: string, input?: Buffer): Buffer {
  const env = { ...process.env, NO_COLOR: '1', GIT_OPTIONAL_LOCKS: '0' };
  const result = spawnSync(command, args, {
    cwd, input, timeout: 180_000, maxBuffer: 128 * 1024 * 1024, env, windowsHide: true,
  });
  if (result.error) throw result.error;
  check(result.status === 0,
    command + ' ' + args.slice(0, 5).join(' ') + ' failed (' + result.status + '): ' +
    (result.stderr.length ? result.stderr : result.stdout).toString('utf8').trim().slice(0, 6000));
  return result.stdout;
}

export function git(root: string, ...args: string[]): string {
  return runBuffer('git', args, root).toString('utf8');
}

export function resolveCommit(root: string, ref: string): string {
  check(ref && !ref.startsWith('-'), 'Invalid Git revision');
  const sha = git(root, 'rev-parse', '--verify', ref + '^{commit}').trim();
  check(/^[0-9a-f]{40,64}$/.test(sha), 'Invalid Git commit result');
  return sha;
}

export function requireFullHistory(root: string) {
  check(git(root, 'rev-parse', '--is-shallow-repository').trim() === 'false',
    'Incomplete Git history; fetch --unshallow before checking stable IDs');
}

export function rootCheck(root: string) {
  check(git(root, 'rev-parse', '--is-inside-work-tree').trim() === 'true' &&
    git(root, 'rev-parse', '--show-prefix').trim() === '',
    'Run from the product Git repository root');
}

export function workingPaths(root: string): string[] {
  return [...new Set(git(root, 'ls-files', '-c', '-o', '--exclude-standard', '-z').split('\0').filter(Boolean))].sort();
}

export function dirty(root: string): boolean {
  return Boolean(git(root, 'status', '--porcelain', '--untracked-files=normal').trim());
}

export function diffPaths(root: string, base: string, head = 'HEAD'): string[] {
  return git(root, 'diff', '--name-only', '--no-renames', '-z', base, head).split('\0').filter(Boolean);
}

type GitEntry = { mode: string; type: string; sha: string; path: string };
export function treeEntries(root: string, revision: string, prefix?: string): GitEntry[] {
  const args = ['ls-tree', '-r', '-z', '--full-tree', resolveCommit(root, revision)];
  if (prefix) args.push('--', prefix);
  return git(root, ...args).split('\0').filter(Boolean).map(line => {
    const match = line.match(/^(\d+) (\w+) ([0-9a-f]+)\t([\s\S]+)$/);
    check(match, 'Malformed Git tree entry');
    return { mode: match[1], type: match[2], sha: match[3], path: match[4] };
  });
}

/** Extract exact Git blobs as data. No PR checkout filters, symlinks, submodules, code, or config execution. */
export function extractTree(root: string, revision: string, target: string, include: (path: string) => boolean) {
  const entries = treeEntries(root, revision).filter(e => include(e.path));
  for (const entry of entries) {
    safePath(entry.path);
    check(entry.type === 'blob' && ['100644', '100755'].includes(entry.mode), 'Nonregular tracked input: ' + entry.path);
  }
  if (!entries.length) return;
  const input = Buffer.from(entries.map(e => e.sha + '\n').join(''));
  const output = runBuffer('git', ['cat-file', '--batch'], root, input);
  let offset = 0;
  for (const entry of entries) {
    const end = output.indexOf(10, offset);
    check(end >= offset, 'Truncated Git blob header');
    const header = output.subarray(offset, end).toString('utf8').match(/^([0-9a-f]+) blob (\d+)$/);
    check(header && header[1] === entry.sha, 'Unexpected Git blob: ' + entry.path);
    const size = Number(header[2]);
    check(Number.isSafeInteger(size) && size >= 0 && end + 1 + size < output.length, 'Truncated Git blob: ' + entry.path);
    const full = join(target, entry.path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, output.subarray(end + 1, end + 1 + size));
    offset = end + 1 + size;
    check(output[offset] === 10, 'Malformed Git blob terminator');
    offset++;
  }
  check(offset === output.length, 'Unexpected bytes in Git blob stream');
}

export function temp<T>(prefix: string, fn: (path: string) => T): T {
  const root = mkdtempSync(join(tmpdir(), prefix));
  try { return fn(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
}

export function native(root: string, ...args: string[]): string {
  let cursor = HERE;
  while (true) {
    const pkg = join(cursor, 'node_modules/@fission-ai/openspec/package.json');
    if (file(pkg)) {
      const data = json(pkg);
      check(data.version === OPENSPEC_VERSION, 'Expected OpenSpec ' + OPENSPEC_VERSION + '; found ' + data.version);
      const bin = typeof data.bin === 'string' ? data.bin : data.bin?.openspec;
      check(typeof bin === 'string', 'OpenSpec package does not expose a CLI');
      return runBuffer(process.execPath, [join(dirname(pkg), bin), ...args], root).toString('utf8');
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  throw new Error('Install pinned OpenSpec with npm ci --prefix .sdd (or npm ci in distribution)');
}

export function nativeJson(root: string, ...args: string[]): any {
  return JSON.parse(native(root, ...args, '--json'));
}

export type NativeArtifact = { id: string; status: string; missingDeps?: string[] };
export function nativeStatus(root: string, id: string): { isComplete: boolean; artifacts: NativeArtifact[] } {
  const data = nativeJson(root, 'status', '--change', id);
  check(typeof data.isComplete === 'boolean' && Array.isArray(data.artifacts), 'Unexpected OpenSpec status response');
  return data;
}

export function nativeProgress(root: string, id: string): { total: number; complete: number; remaining: number } {
  const data = nativeJson(root, 'instructions', 'apply', '--change', id);
  const progress = data.progress;
  check(data.taskTrackingConfigured === true && !data.unavailableTrackingFiles?.length &&
    progress && Number.isInteger(progress.total) && Number.isInteger(progress.complete) &&
    Number.isInteger(progress.remaining) && progress.total === progress.complete + progress.remaining,
    'Native OpenSpec task tracking is missing or invalid');
  return progress;
}

export function validatedCatalog(root: string): Catalog {
  const specs = live(root);
  const catalog = buildCatalog(specs);
  for (const entry of catalog.values()) {
    for (const id of references(entry.body)) check(catalog.has(id), 'Stale specification reference: ' + entry.id + ' -> ' + id);
  }
  if (specs.size) {
    native(root, 'validate', '--specs', '--strict');
    for (const capability of specs.keys()) {
      checkNativeCatalog(catalog, capability, nativeJson(root, 'show', capability, '--type', 'spec'));
    }
  }
  return catalog;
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

export function copyConfig(from: string, to: string) {
  projectConfig(from);
  const source = configPath(from);
  mkdirSync(join(to, 'openspec'), { recursive: true });
  copyFileSync(source, join(to, 'openspec', nameOf(source)));
}

export function digestTree(root: string): string {
  const hash = createHash('sha256');
  function visit(path: string) {
    for (const entry of readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(path, entry.name);
      check(!entry.isSymbolicLink(), 'Symlink in change: ' + full);
      if (entry.isDirectory()) visit(full);
      else {
        check(entry.isFile(), 'Nonregular change input: ' + full);
        hash.update(rel(root, full) + '\0');
        const bytes = readFileSync(full);
        hash.update(String(bytes.length) + '\0').update(bytes);
      }
    }
  }
  visit(root);
  return hash.digest('hex');
}

/** Apply only explicitly declared Purpose metadata, never edit normative requirements here. */
export function applyPurpose(root: string, value: unknown) {
  if (value === undefined) return;
  check(value && typeof value === 'object' && !Array.isArray(value), 'x-sdd-purpose must map capability IDs to descriptions');
  for (const [cap, text] of Object.entries(value)) {
    identifier(cap);
    check(typeof text === 'string' && text.trim().length >= 10 &&
      !text.split(/\r?\n/).some(line => /^\s*#/.test(line) || /^\s*[\x60~]{3}/.test(line)),
      'Purpose must be plain prose for ' + cap);
    const path = join(root, 'openspec/specs', cap, 'spec.md');
    check(file(path), 'Purpose target missing: ' + cap);
    const source = normalized(read(path));
    const lines = source.split('\n');
    const headings = visibleLines(source);
    const start = headings.find(x => /^##\s+Purpose(?:\s+#+)?\s*$/i.test(x.text));
    check(start, 'No Purpose section in ' + cap);
    const end = headings.find(x => x.index > start.index && /^#{1,2}\s+/.test(x.text))?.index ?? lines.length;
    const updated = [...lines.slice(0, start.index + 1), '', text.trim(), '', ...lines.slice(end)].join('\n');
    writeFileSync(path, updated, 'utf8');
  }
}

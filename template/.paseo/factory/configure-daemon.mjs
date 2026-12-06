// Runs as `paseo` before every daemon start.
// 1. The factory daemon offers only the OMP provider. Other Paseo settings (profiles, other keys) are kept.
// 2. OMP settings from omp-settings.json (mounted by compose.yml) are applied with `omp config set`, so the
//    factory's agents behave the same on every machine. Keys absent from the file keep OMP's value.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const config = join(process.env.PASEO_HOME ?? join(process.env.HOME, '.paseo'), 'config.json');
const data = existsSync(config) ? JSON.parse(readFileSync(config, 'utf8')) : { version: 1 };
const providers = (data.agents ??= {}).providers ??= {};
for (const id of ['claude', 'codex', 'copilot', 'opencode', 'pi', 'antigravity', 'muse']) {
  providers[id] = { ...providers[id], enabled: false };
}
providers.omp = { ...providers.omp, enabled: true };
mkdirSync(dirname(config), { recursive: true });
writeFileSync(config, JSON.stringify(data, null, 2) + '\n');

const settings = '/usr/local/lib/sdd-factory/omp-settings.json';
if (existsSync(settings)) {
  // Keys are OMP setting names (`omp config list`); records such as modelRoles are set as a whole.
  const entries = Object.entries(JSON.parse(readFileSync(settings, 'utf8')));
  for (const [key, value] of entries) {
    try {
      execFileSync('omp', ['config', 'set', key, typeof value === 'string' ? value : JSON.stringify(value)], { stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (error) {
      // A wrong key or value stops the container: the factory must not run with settings other than the file's.
      console.error(`omp-settings.json: cannot set ${key}: ${String(error.stderr ?? error.message).trim()}`);
      process.exit(1);
    }
  }
  console.log(`omp-settings.json: applied ${entries.length} settings`);
}

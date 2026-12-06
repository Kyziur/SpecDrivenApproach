// Runs before every daemon start: the factory daemon offers only the OMP provider.
// Settings the operator changes later (profiles, other keys) are kept; only the provider switches are enforced.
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

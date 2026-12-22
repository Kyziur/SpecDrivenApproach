// Runs as `paseo` before every daemon start (start-daemon.sh).
// 1. The factory daemon offers only the OMP provider. Other Paseo settings (profiles, other keys) are kept.
// 2. OMP settings: the defaults below, overridden by the product's omp-settings.json (mounted by compose.yml),
//    are applied with `omp config set`, so the factory's agents behave the same on every machine. The defaults
//    belong to SDD and arrive with `sdd update` and an image rebuild; omp-settings.json holds only the product's
//    own choices. Records such as modelRoles merge key by key, every other value replaces the default.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Reasons for each value: SpecDrivenApproach docs/factory.md, "Agent settings". */
export const DEFAULTS = {
  modelRoles: {
    default: 'openai-codex/gpt-6-luna:high',
    task: 'openai-codex/gpt-6-luna:high',
    smol: 'openai-codex/gpt-6-luna:medium',
    tiny: 'openai-codex/gpt-6-luna:low',
    commit: 'openai-codex/gpt-6-luna:low',
    slow: 'openai-codex/gpt-6.2-sol:high',
    vision: 'openai-codex/gpt-6.1-terra:medium',
    design: 'openai-codex/gpt-6.2-sol:high',
    analysis: 'openai-codex/gpt-6.2-sol:high',
    review: 'openai-codex/gpt-6.2-sol:high',
  },
  'task.agentModelOverrides': {
    'security-reviewer': 'openai-codex/gpt-6.2-sol:high',
    sonic: 'openai-codex/gpt-6-luna:low',
  },
  'task.maxRecursionDepth': 1,
  'task.enableEffort': true,
  'task.maxRuntimeMs': 1800000,
  'gc.stale': true,
  'task.isolation.enabled': false,
  'memory.backend': 'off',
  'memories.enabled': false,
  'autolearn.enabled': false,
  'checkpoint.enabled': false,
  'bash.gitGuard': false,
  'lsp.diagnosticsOnEdit': true,
  'mcp.namespaceThreshold': 0,
  'retry.waitForUsageReset': false,
  'codexResets.autoRedeem5h': 'no',
  'codexResets.autoRedeemWeekly': 'no',
  'update.auto': false,
  'startup.checkUpdate': false,
};

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The settings to apply: defaults overridden by the product's file, records merged key by key. */
export function effectiveSettings(defaults, product) {
  const result = { ...defaults };
  for (const [key, value] of Object.entries(product)) {
    result[key] = isRecord(value) && isRecord(defaults[key]) ? { ...defaults[key], ...value } : value;
  }
  return result;
}

function main() {
  const config = join(process.env.PASEO_HOME ?? join(process.env.HOME, '.paseo'), 'config.json');
  const data = existsSync(config) ? JSON.parse(readFileSync(config, 'utf8')) : { version: 1 };
  const providers = (data.agents ??= {}).providers ??= {};
  for (const id of ['claude', 'codex', 'copilot', 'opencode', 'pi', 'antigravity', 'muse']) {
    providers[id] = { ...providers[id], enabled: false };
  }
  providers.omp = { ...providers.omp, enabled: true };
  mkdirSync(dirname(config), { recursive: true });
  writeFileSync(config, JSON.stringify(data, null, 2) + '\n');

  const file = '/usr/local/lib/sdd-factory/omp-settings.json';
  const product = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const entries = Object.entries(effectiveSettings(DEFAULTS, product));
  for (const [key, value] of entries) {
    try {
      execFileSync('omp', ['config', 'set', key, typeof value === 'string' ? value : JSON.stringify(value)], { stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (error) {
      // A wrong key or value stops the container: the factory must not run with other settings than configured.
      console.error(`omp-settings: cannot set ${key}: ${String(error.stderr ?? error.message).trim()}`);
      process.exit(1);
    }
  }
  console.log(`omp-settings: applied ${entries.length} settings (${Object.keys(product).length} from omp-settings.json)`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();

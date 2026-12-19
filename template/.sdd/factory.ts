#!/usr/bin/env node
/**
 * Agent factory dispatcher. Reads issues and factory pull requests with `gh`, decides deterministically,
 * then merges, labels and starts Paseo Hub runs. All state lives on GitHub (see docs/factory.md).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Config = {
  version: 1;
  max_parallel: number;
  max_review_rounds: number;
  stale_hours: number;
  /** Minutes a started issue may go without a factory pull request before its developer run is started again. */
  start_minutes: number;
  /** Runs started again for one work item whose run ended without effect, before it is handed to a person. */
  max_retries: number;
  /** Runs a developer may hand its unfinished work to (an `sdd-progress` comment) before a person must step in. */
  max_continuations: number;
  merge: 'auto' | 'human';
  humans: string[];
  /** `auto`: the dispatcher starts the planner when main owes work and the queue is short. */
  plan: 'off' | 'auto';
  autonomy: { structure: 'auto' | 'human'; completion: 'auto' | 'human' };
  max_slice_criteria: number;
  triggers: { deliver: string; review: string; plan?: string };
};
export type Comment = { id: string; author: string; body: string; createdAt: string };
export type Checks = 'pass' | 'fail' | 'pending' | 'none';
export type Pull = {
  number: number; author: string; headSha: string; draft: boolean; updatedAt: string;
  /**
   * GitHub's merge state against the base branch: `behind` only when branch protection requires up-to-date
   * branches; `unknown` while GitHub is still computing it.
   */
  mergeable: 'clean' | 'conflict' | 'behind' | 'unknown';
  labels: string[]; body: string; comments: Comment[]; checks: Checks;
  /** Comments on the issue this pull closes, gathered only for specification pull requests. */
  issueComments?: Comment[];
  /** Drafts only: when a person last removed `sdd:needs-human`; retries before it no longer count. */
  resetAt?: string;
};
export type Issue = {
  number: number; title: string; labels: string[]; body: string; updatedAt: string;
  /** Started issues without a pull request only: their comments, and when `sdd:in-progress` was last added. */
  comments?: Comment[]; resetAt?: string;
};
export type ImageState = 'fresh' | 'stale' | 'unknown';
/** Output of `sdd gaps` on main: active changes, and requirements whose automated criteria no test names yet. */
export type Work = {
  testsConfigured: boolean;
  changes: { change: string; criteria: string[] }[];
  requirements: { id: string; title: string; capability: string; criteria: string[] }[];
};
/** `issues` are all open issues; `work` and `head` (main's commit) are gathered only when planning is on. */
/** `image` and the optional open notice are gathered for the image-upgrade guard. */
export type State = {
  issues: Issue[]; pulls: Pull[]; closed: Set<number>; now: Date; work?: Work; head?: string;
  image: ImageState; notice?: Issue; criteriaIds?: string[];
};
export type Action =
  | { kind: 'merge'; pr: number; reason: string }
  /**
   * `fallback` runs instead when Hub reports that the run of this delivery key already ended: the state still asks
   * for the run, so it ended without effect (it crashed, timed out, or lost its GitHub token).
   */
  | { kind: 'run'; trigger: string; inputs: Record<string, number>; key: string; reason: string; fallback?: Action[] }
  | { kind: 'label'; target: 'issue' | 'pr'; number: number; add: string[]; remove: string[]; reason: string }
  | { kind: 'comment'; target: 'issue' | 'pr'; number: number; body: string }
  | { kind: 'create-issue'; title: string; body: string; labels: string[]; reason: string }
  | { kind: 'edit-issue'; number: number; body: string; reason: string }
  | { kind: 'close-issue'; number: number; comment: string; reason: string };

export const LABELS = {
  ready: 'sdd:ready', inProgress: 'sdd:in-progress', factory: 'sdd:factory',
  approved: 'sdd:approved', changes: 'sdd:changes-requested', human: 'sdd:needs-human',
  spec: 'sdd:spec', specGap: 'sdd:spec-gap', env: 'sdd:env',
} as const;
const LABEL_INFO: Record<string, [string, string]> = {
  [LABELS.ready]: ['0e8a16', 'Factory: start this issue when its dependencies are closed'],
  [LABELS.inProgress]: ['1d76db', 'Factory: a developer run was started'],
  [LABELS.factory]: ['5319e7', 'Factory: pull request made by the factory'],
  [LABELS.approved]: ['0e8a16', 'Factory: reviewer approved the head commit'],
  [LABELS.changes]: ['d93f0b', 'Factory: reviewer requested changes on the head commit'],
  [LABELS.human]: ['b60205', 'Needs you: read the newest "Needs you" comment and reply as it says'],
  [LABELS.spec]: ['1d76db', 'Factory specification pull request; dispatcher applies the autonomy policy'],
  [LABELS.specGap]: ['5319e7', 'Factory: specification gap for the planner to resolve'],
  [LABELS.env]: ['fbca04', 'Factory stopped because the environment needs attention'],
};

const REVIEW = /<!--\s*sdd-review\s+sha=([0-9a-f]{40})\s+verdict=(approve|changes)(?:\s+class=(structure|completion|rule))?\s*-->/;
const FIXED = /<!--\s*sdd-fix\s+for=([0-9a-f]{40})\s*-->/;
const PROGRESS = /<!--\s*sdd-progress\s+sha=([0-9a-f]{40})\s*-->/;
const STOP = /<!--\s*sdd-stop\b/;
const RETRY = /<!--\s*sdd-retry\s*-->/;
type Role = 'developer' | 'reviewer' | 'planner';

const IMAGE_FILES = ['Dockerfile', 'compose.yml', 'configure-daemon.mjs', 'start-daemon.sh'];
const IMAGE_MARKER = join(homedir(), '.sdd-factory/image.json');
/**
 * A comment that hands work to a person. The product owner reads it, not an engineer of the code: one line of
 * what is needed, what happened, numbered steps, and the exact reply that lets the factory continue.
 * The `sdd-stop` marker makes the newest hand-off easy to find; the agents' own stops use the same shape.
 */
export function handoff(kind: string, need: string, happened: string, steps: string[], replies: string[]): string {
  return [
    `<!-- sdd-stop kind=${kind} -->`,
    `**Needs you: ${need}**`, '', happened, '', '**What to do**',
    ...steps.map((step, index) => `${index + 1}. ${step}`), '',
    `**Reply with** ${replies.join(' or ')}`,
  ].join('\n');
}

const IMAGE_NOTICE = 'Factory: rebuild the daemon image';
const IMAGE_NOTICE_BODY = 'Run `node .sdd/factory.ts upgrade` on the host to rebuild the factory daemon image.';

export type ImageHashes = { imageHash: string; settingsHash: string };
export type ImageMarker = ImageHashes;
export type UpgradeDecision = 'rebuild' | 'restart' | 'none';

function normalizedHash(entries: [string, string][]) {
  const hash = createHash('sha256');
  for (const [name, content] of entries) {
    hash.update(name + '\0');
    hash.update(content.replace(/\r\n?/g, '\n'));
    hash.update('\0');
  }
  return hash.digest('hex');
}

export function hashImageInputs(factoryDir: string) {
  return normalizedHash(IMAGE_FILES.map(name => [name, readFileSync(join(factoryDir, name), 'utf8')]));
}

export function imageHashes(factoryDir: string): ImageHashes {
  return {
    imageHash: hashImageInputs(factoryDir),
    settingsHash: normalizedHash([['omp-settings.json', readFileSync(join(factoryDir, 'omp-settings.json'), 'utf8')]]),
  };
}

export function upgradeDecision(marker: ImageMarker | undefined, current: ImageHashes): UpgradeDecision {
  if (!marker || marker.imageHash !== current.imageHash) return 'rebuild';
  return marker.settingsHash === current.settingsHash ? 'none' : 'restart';
}

export function imageState(imageHash: string, marker: ImageMarker | undefined): ImageState {
  if (!marker) return 'unknown';
  return marker.imageHash === imageHash ? 'fresh' : 'stale';
}

function readImageMarker(): ImageMarker | undefined {
  try {
    const marker = JSON.parse(readFileSync(IMAGE_MARKER, 'utf8')) as Partial<ImageMarker>;
    return typeof marker.imageHash === 'string' && typeof marker.settingsHash === 'string'
      ? { imageHash: marker.imageHash, settingsHash: marker.settingsHash }
      : undefined;
  } catch {
    return undefined;
  }
}

function imageStateFor(root: string) {
  try {
    return imageState(hashImageInputs(join(root, '.paseo/factory')), readImageMarker());
  } catch {
    return 'unknown' as const;
  }
}

const noticeComment = 'The daemon image has been rebuilt and matches the current factory files. This notice is closed.';
type ListedAgent = { status?: string };

function agentRunning(agent: ListedAgent) {
  const status = String(agent.status ?? '').toLowerCase();
  return !['', 'closed', 'archived', 'stopped', 'failed', 'error', 'idle', 'complete', 'completed', 'cancelled', 'canceled'].includes(status);
}


export type WatchSnapshot = {
  head: string;
  issues: { number: number; labels: string[]; comments?: { author: string }[] }[];
  pulls: { number: number; headSha: string; draft: boolean; labels: string[]; comments: { author: string }[] }[];
};

/** Fingerprint only dispatcher-relevant state; ready -> in-progress remains one queued issue. */
export function watchFingerprint(snapshot: WatchSnapshot, humans: string[]) {
  const issues = snapshot.issues.map(issue => ({
    number: issue.number,
    queued: issue.labels.includes(LABELS.ready) || issue.labels.includes(LABELS.inProgress),
    human: issue.labels.includes(LABELS.human),
    humanComments: (issue.comments ?? []).filter(comment => isHuman(humans, comment.author)).length,
  })).sort((a, b) => a.number - b.number);
  const pulls = snapshot.pulls.map(pull => ({
    number: pull.number, headSha: pull.headSha, draft: pull.draft,
    human: pull.labels.includes(LABELS.human),
    humanComments: pull.comments.filter(comment => isHuman(humans, comment.author)).length,
  })).sort((a, b) => a.number - b.number);
  return JSON.stringify({ head: snapshot.head, issues, pulls });
}

export function roleForFolder(folder: string, repositoryPath: string) {
  const path = folder.replaceAll('\\', '/').toLowerCase();
  const repository = basename(repositoryPath.replaceAll('\\', '/')).toLowerCase();
  if (/(^|[-/])sdd-plan-/.test(path)) return 'planner';
  if (/(^|[-/])sdd-review-/.test(path)) return 'reviewer';
  if (path.includes(`/workspace/${repository}`) || path.includes(`/workspace-${repository}`)) return 'dispatcher';
  if (/(^|[-/])sdd-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:-\d+)?(?:[/.-]|$)/i.test(path)) return 'developer';
  return 'other';
}

export function readConfig(root: string): Config {
  const path = join(root, '.sdd/factory.json');
  if (!existsSync(path)) throw new Error('Missing .sdd/factory.json');
  const data = JSON.parse(readFileSync(path, 'utf8')) as Partial<Config>;
  const positive = (value: unknown, name: string) => {
    if (!Number.isInteger(value) || (value as number) < 1) throw new Error(name + ' must be a positive integer');
    return value as number;
  };
  if (data.version !== 1) throw new Error('Unsupported factory.json version');
  if (data.merge !== 'auto' && data.merge !== 'human') throw new Error('merge must be "auto" or "human"');
  if (!Array.isArray(data.humans) || data.humans.some(h => typeof h !== 'string')) throw new Error('humans must be GitHub logins');
  const planning = data.plan ?? 'off';
  if (planning !== 'off' && planning !== 'auto') throw new Error('plan must be "off" or "auto"');
  const retries = data.max_retries ?? 2;
  if (!Number.isInteger(retries) || retries < 0) throw new Error('max_retries must be a non-negative integer');
  const rawAutonomy = data.autonomy as unknown;
  if (rawAutonomy !== undefined && (!rawAutonomy || typeof rawAutonomy !== 'object' || Array.isArray(rawAutonomy))) {
    throw new Error('autonomy must be an object');
  }
  const autonomyData = rawAutonomy as Record<string, unknown> | undefined;
  const autonomyValue = (key: 'structure' | 'completion') => {
    const value = autonomyData?.[key] ?? 'human';
    if (value !== 'auto' && value !== 'human') throw new Error(`autonomy.${key} must be "auto" or "human"`);
    return value;
  };
  const maxSliceCriteria = positive(data.max_slice_criteria ?? 10, 'max_slice_criteria');
  // Planning needs the planner; answers and specification pull requests use it whenever its trigger is filled in.
  const planPath = join(root, '.paseo/triggers/sdd-plan.yml');
  const planTrigger = planning === 'auto'
    || existsSync(planPath) && !/^name:\s*\S*REPLACE_/m.test(readFileSync(planPath, 'utf8'))
    ? triggerFile(root, 'sdd-plan').name : undefined;
  return {
    version: 1, merge: data.merge, humans: data.humans.map(login => login.toLowerCase()), plan: planning,
    autonomy: { structure: autonomyValue('structure'), completion: autonomyValue('completion') },
    max_slice_criteria: maxSliceCriteria,
    max_parallel: positive(data.max_parallel, 'max_parallel'),
    max_review_rounds: positive(data.max_review_rounds, 'max_review_rounds'),
    stale_hours: positive(data.stale_hours, 'stale_hours'),
    start_minutes: positive(data.start_minutes ?? 30, 'start_minutes'),
    max_retries: retries,
    max_continuations: positive(data.max_continuations ?? 4, 'max_continuations'),
    triggers: {
      deliver: triggerFile(root, 'sdd-deliver').name, review: triggerFile(root, 'sdd-review').name,
      ...(planTrigger ? { plan: planTrigger } : {}),
    },
  };
}

/**
 * Name and working directory of one of the product's triggers. Hub trigger names are unique per organization,
 * so each product names its triggers itself (`sdd-<product>-deliver`); the file names stay fixed.
 */
export function triggerFile(root: string, file: 'sdd-deliver' | 'sdd-review' | 'sdd-plan' | 'sdd-dispatch') {
  const path = '.paseo/triggers/' + file + '.yml';
  const text = readFileSync(join(root, path), 'utf8');
  const name = text.match(/^name:\s*(\S+)/m)?.[1];
  const cwd = text.match(/^\s+cwd:\s*(\S+)/m)?.[1];
  if (!name || !cwd) throw new Error('name or run.target.cwd missing in ' + path);
  if (name.includes('REPLACE_')) throw new Error(path + ' still has REPLACE_* placeholders (SpecDrivenApproach docs/factory-setup-product.md, step 6)');
  return { name, cwd };
}

/** Issue numbers listed on the issue's `Depends on:` line. */
export function dependencies(body: string): number[] {
  const line = body.match(/^\s*Depends on:(.*)$/im)?.[1] ?? '';
  return [...line.matchAll(/#(\d+)/g)].map(m => Number(m[1]));
}

/** The OpenSpec change an issue delivers (`Change: id`). */
export function changeOf(body: string): string | undefined {
  return body.match(/^\s*Change:\s*([a-z0-9][a-z0-9-]*)\s*$/im)?.[1];
}

/** Acceptance criteria an issue delivers or proves (`Criteria: LOAN-AC-001, LOAN-AC-002`). */
export function criteriaOf(body: string): string[] {
  const line = body.match(/^\s*Criteria:(.*)$/im)?.[1] ?? '';
  return line.match(/\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-AC-\d{3,}\b/g) ?? [];
}

/** Values named by an issue's `Blocks:` line: change ids and acceptance criterion ids. */
export function blockedOf(body: string): string[] {
  const line = body.match(/^\s*Blocks:(.*)$/im)?.[1] ?? '';
  return [...new Set(line.match(/\b(?:[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-AC-\d{3,}|[a-z0-9][a-z0-9-]*)\b/g) ?? [])];
}

function hasBlocksLine(body: string) {
  return /^\s*Blocks\s*:/im.test(body);
}

const ACCEPT_ONLY = /^\s*@sdd\s+accept\b[\s.!]*$/i;
const ACCEPTANCE = /@sdd\s+(?:accept|option\s+\d+)\b/i;

/** GitHub logins are case-insensitive; `humans` is stored lowercased by readConfig. */
function isHuman(humans: string[], author: string) {
  return humans.includes(author.toLowerCase());
}

/** A person accepted when their latest `@sdd` comment (on the pull request or its question) is an acceptance. */
function acceptedByHuman(comments: Comment[], humans: string[]) {
  const last = comments.filter(comment => isHuman(humans, comment.author) && /@sdd\b/i.test(comment.body))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1);
  return last !== undefined && ACCEPTANCE.test(last.body);
}

/** When a person last steered the item with `@sdd`: retries and review rounds before it no longer count. */
function lastRequest(comments: Comment[], humans: string[]) {
  return comments.filter(comment => isHuman(humans, comment.author) && /@sdd\b/i.test(comment.body))
    .map(comment => comment.createdAt).sort().at(-1) ?? '';
}

function isQuestionIssue(issue: Issue) {
  return issue.labels.includes(LABELS.human)
    && (hasBlocksLine(issue.body) || /^Spec gap:/i.test(issue.title));
}

function gathersQuestionComments(issue: Issue) {
  return issue.labels.includes(LABELS.specGap) || isQuestionIssue(issue);
}

/** Work on main that no open issue names yet, whatever the issue's labels. */
export function unplanned(issues: Issue[], work: Work, maxSliceCriteria = 10, pulls: Pull[] = []) {
  const blocks = issues.map(issue => blockedOf(issue.body));
  const changes = new Set(issues.flatMap((issue, index) => [
    changeOf(issue.body), ...blocks[index].filter(value => !/-AC-\d{3,}$/.test(value)),
  ]).filter((value): value is string => value !== undefined));
  const claimed = new Set(issues.flatMap((issue, index) => [
    ...criteriaOf(issue.body), ...blocks[index].filter(value => /-AC-\d{3,}$/.test(value)),
  ]));
  const linked = new Set(pulls.filter(pull => pull.labels.includes(LABELS.factory))
    .map(pull => closedIssue(pull.body)).filter((number): number is number => number !== undefined));
  const openGaps = issues.filter(issue => issue.labels.includes(LABELS.specGap) && !linked.has(issue.number));
  const questions = issues.filter(isQuestionIssue);
  return {
    max_slice_criteria: maxSliceCriteria,
    changes: work.changes.filter(change => !changes.has(change.change))
      .map(change => ({ ...change, ...(change.criteria.length > maxSliceCriteria ? { oversized: true } : {}) })),
    requirements: work.requirements.map(requirement => ({
      ...requirement, criteria: requirement.criteria.filter(id => !claimed.has(id)),
    })).filter(requirement => requirement.criteria.length),
    gaps: openGaps.map(issue => ({ number: issue.number, title: issue.title })),
    questions: questions.map(issue => ({ number: issue.number, title: issue.title, blocks: blockedOf(issue.body) })),
  };
}

/** Rolling-wave planning: keep about two issues per developer slot queued, no more. */
export function planSlots(state: State, config: Config): number {
  const imageResume = state.image === 'fresh'
    && (state.notice !== undefined || state.issues.some(issue => issue.title === IMAGE_NOTICE));
  const queued = state.issues.filter(issue => (issue.labels.includes(LABELS.ready) || issue.labels.includes(LABELS.inProgress))
    && (!issue.labels.includes(LABELS.human) || imageResume && issue.labels.includes(LABELS.env)));
  return Math.max(0, 2 * config.max_parallel - queued.length);
}

/** The issue a pull request closes (`Closes #N`, `Fixes #N` or `Resolves #N`). */
export function closedIssue(body: string): number | undefined {
  const match = body.match(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/i);
  return match ? Number(match[1]) : undefined;
}

type Marker = { sha: string; verdict: 'approve' | 'changes'; class?: 'structure' | 'completion' | 'rule'; at: string };
/** Review markers written by the pull request author (the factory bot) or a listed human, oldest first. */
function markers(pull: Pull, config: Config): Marker[] {
  return pull.comments
    .filter(c => c.author === pull.author || isHuman(config.humans, c.author))
    .flatMap(c => {
      const m = c.body.match(REVIEW);
      return m ? [{
        sha: m[1], verdict: m[2] as Marker['verdict'], class: m[3] as Marker['class'], at: c.createdAt,
      }] : [];
    });
}

function lastApprovedClass(comments: Comment[], author: string, humans: string[]) {
  let decisionClass: 'structure' | 'completion' | 'rule' = 'rule';
  for (const comment of comments) {
    if (comment.author !== author && !isHuman(humans, comment.author)) continue;
    const marker = comment.body.match(REVIEW);
    if (marker?.[2] === 'approve') decisionClass = marker[3] as typeof decisionClass ?? 'rule';
  }
  return decisionClass;
}

export function plan(state: State, config: Config): Action[] {
  const actions: Action[] = [];
  const window = Math.floor(state.now.getTime() / (config.stale_hours * 3_600_000));
  const key = (...parts: (string | number)[]) => [...parts, window].join('-');
  const short = (sha: string) => sha.slice(0, 12);
  const notices = [
    ...(state.notice ? [state.notice] : []),
    ...state.issues.filter(issue => issue.title === IMAGE_NOTICE && issue.number !== state.notice?.number),
  ].sort((a, b) => a.number - b.number);
  const imageResume = state.image === 'fresh' && notices.length > 0;
  const resumedIssues = new Set<number>();

  if (state.image === 'fresh') {
    for (const notice of notices) actions.push({
      kind: 'close-issue', number: notice.number, comment: noticeComment, reason: 'factory image is fresh',
    });
  } else if (state.image === 'stale') {
    if (!notices.length) actions.push({
      kind: 'create-issue', title: IMAGE_NOTICE, body: IMAGE_NOTICE_BODY, labels: [LABELS.human],
      reason: 'factory image inputs changed',
    });
    else {
      const notice = notices[0];
      if (!notice.labels.includes(LABELS.human)) actions.push({
        kind: 'label', target: 'issue', number: notice.number, add: [LABELS.human], remove: [],
        reason: 'factory image rebuild notice',
      });
      if (notice.body !== IMAGE_NOTICE_BODY) actions.push({
        kind: 'edit-issue', number: notice.number, body: IMAGE_NOTICE_BODY, reason: 'factory image rebuild notice',
      });
      for (const duplicate of notices.slice(1)) actions.push({
        kind: 'close-issue', number: duplicate.number, comment: `Duplicate notice; keeping #${notice.number} open.`,
        reason: 'duplicate factory image rebuild notice',
      });
    }
  }

  if (imageResume) {
    for (const issue of state.issues.filter(item => item.labels.includes(LABELS.env))) {
      resumedIssues.add(issue.number);
      actions.push({
        kind: 'label', target: 'issue', number: issue.number, add: [],
        remove: [LABELS.env, LABELS.human], reason: `#${issue.number}: factory image rebuilt`,
      });
      actions.push({
        kind: 'comment', target: 'issue', number: issue.number,
        body: 'The factory image was rebuilt; continuing.',
      });
    }
    for (const pull of state.pulls.filter(item => item.labels.includes(LABELS.factory) && item.labels.includes(LABELS.env))) {
      actions.push({
        kind: 'label', target: 'pr', number: pull.number, add: [],
        remove: [LABELS.env, LABELS.human], reason: `#${pull.number}: factory image rebuilt`,
      });
      actions.push({
        kind: 'comment', target: 'pr', number: pull.number,
        body: 'The factory image was rebuilt; continuing.',
      });
    }
  }

  /** Retries count from the last restart or `@sdd` request of a person. */
  const retryBudget = (comments: Comment[], resetAt: string | undefined) => {
    const request = lastRequest(comments, config.humans);
    const since = resetAt && resetAt > request ? resetAt : request;
    return { since, done: comments.filter(c => RETRY.test(c.body) && c.createdAt > since).length };
  };
  const retried = (target: 'issue' | 'pr', number: number, role: Role, why: string, done: number): Action => ({
    kind: 'comment', target, number,
    body: `<!-- sdd-retry -->\nThe ${role} run ${why}. Starting it again (retry ${done + 1} of ${config.max_retries}).`,
  });
  const givenUp = (target: 'issue' | 'pr', number: number, trigger: string | undefined, role: Role, why: string,
    done: number): Action[] => [{
    kind: 'label', target, number, add: [LABELS.human],
    remove: target === 'issue' ? [LABELS.inProgress] : [],
    reason: `#${number}: ${why} after ${done} retries`,
  }, {
    kind: 'comment', target, number,
    body: handoff('runs', `the ${role} run keeps failing`,
      `The ${role} run ${why}, also after ${done} retries. This is usually the factory itself (Hub, the daemon, `
        + 'its image or the trigger), not the work: a run that crashed, hit its time limit, or outlived the '
        + 'GitHub token Hub gives it for 60 minutes.',
      [`Open the latest runs of \`${trigger ?? 'the trigger'}\` in Hub and read how they ended.`,
        'Fix the cause: restart the daemon, rebuild its image with `node .sdd/factory.ts upgrade`, or fix the trigger.'],
      [`\`@sdd continue\` (starts the ${role} again with a fresh retry budget)`]),
  }];
  const retry = (
    target: 'issue' | 'pr', number: number, inputs: Record<string, number>, trigger: string | undefined,
    comments: Comment[], resetAt: string | undefined, why: string, role: Role = 'developer',
  ) => {
    const { since, done } = retryBudget(comments, resetAt);
    if (done < config.max_retries) {
      if (!trigger || state.image === 'stale') return;
      actions.push({
        kind: 'run', trigger, inputs,
        key: ['retry', target, number, since ? Date.parse(since) : 0, done + 1].join('-'),
        reason: `#${number}: ${why}, retry ${done + 1} of ${config.max_retries}`,
      });
      actions.push(retried(target, number, role, why, done));
      return;
    }
    actions.push(...givenUp(target, number, trigger, role, why, done));
  };
  /**
   * Starts a run the state asks for. Its key includes the retries so far: when Hub reports that the run of this key
   * already ended, the state still asking for it means the run ended without effect, so the fallback starts the
   * next retry under the next key, or hands the work to a person after `max_retries`. Retries count the runs
   * without effect in a row: any other comment of the factory (a review, an answer, a progress note) restarts them.
   */
  const attempt = (
    target: 'issue' | 'pr', number: number, trigger: string, inputs: Record<string, number>, comments: Comment[],
    resetAt: string | undefined, role: Role, keyParts: (string | number)[], reason: string,
    isFactory: (author: string) => boolean,
  ) => {
    const effect = comments.filter(c => isFactory(c.author) && !RETRY.test(c.body)).map(c => c.createdAt).sort().at(-1);
    const { since, done } = retryBudget(comments, effect && (!resetAt || effect > resetAt) ? effect : resetAt);
    // The first attempt keeps the plain key, so runs already started under it are recognized after an upgrade.
    const attemptKey = (n: number) => n ? key(...keyParts, 'retry', since ? Date.parse(since) : 0, n) : key(...keyParts);
    const why = 'ended without effect';
    const fallback: Action[] = done < config.max_retries
      ? [{ kind: 'run', trigger, inputs, key: attemptKey(done + 1), reason: `${reason}, retry ${done + 1} of ${config.max_retries}` },
        retried(target, number, role, why, done)]
      : givenUp(target, number, trigger, role, why, done);
    actions.push({ kind: 'run', trigger, inputs, key: attemptKey(done), reason, fallback });
  };

  const specPull = (pull: Pull) => pull.labels.includes(LABELS.factory) && pull.labels.includes(LABELS.spec);
  const developerRun = (pull: Pull, issue: number, reason: string, keyParts: (string | number)[]) => {
    const isSpec = specPull(pull);
    const trigger = isSpec ? config.triggers.plan : config.triggers.deliver;
    if (!trigger || state.image === 'stale') return;
    attempt('pr', pull.number, trigger, isSpec ? { slots: 0, issue, pr: pull.number } : { issue, pr: pull.number },
      pull.comments, pull.resetAt, isSpec ? 'planner' : 'developer', keyParts, reason, author => author === pull.author);
  };
  const reviewRun = (pull: Pull, issue: number, reason: string, keyParts: (string | number)[]) => {
    if (state.image === 'stale') return;
    attempt('pr', pull.number, config.triggers.review, { issue, pr: pull.number }, pull.comments, pull.resetAt,
      'reviewer', keyParts, reason, author => author === pull.author);
  };
  // A retry notice is not an answer: the request stays open until a run answers it.
  const answeredHumanComments = (comments: Comment[], replyAuthor: (author: string) => boolean) =>
    comments.filter(comment => isHuman(config.humans, comment.author) && /@sdd\b/i.test(comment.body)
      && !comments.some(reply => replyAuthor(reply.author) && !RETRY.test(reply.body) && reply.createdAt > comment.createdAt));
  const linked = new Set(state.pulls.map(pull => closedIssue(pull.body)).filter((number): number is number => number !== undefined));

  for (const pull of state.pulls) {
    const isSpec = specPull(pull);
    const issue = closedIssue(pull.body) ?? 0;
    const resumedForImage = imageResume && pull.labels.includes(LABELS.factory) && pull.labels.includes(LABELS.env);
    const accepted = isSpec && acceptedByHuman([...pull.comments, ...pull.issueComments ?? []], config.humans);
    const pending = answeredHumanComments(pull.comments, author => author === pull.author);
    const requests = pending.filter(comment => !ACCEPT_ONLY.test(comment.body));
    const all = markers(pull, config);
    const head = all.filter(marker => marker.sha === pull.headSha).at(-1);
    // A specification pull request changes no code: path-filtered CI may start no check for it at all.
    const checksPassed = pull.checks === 'pass' || isSpec && pull.checks === 'none';
    const mergeable = config.merge === 'auto' && checksPassed && pull.mergeable === 'clean';

    if (pull.labels.includes(LABELS.human) && !resumedForImage) {
      // A person's `@sdd` request resumes the pull request. An acceptance only merges an approved specification
      // pull request that waits for it; any other stop keeps waiting, so a stop is never re-announced each tick.
      const acceptedMerge = !requests.length && accepted && !pull.draft && head?.verdict === 'approve' && mergeable;
      if (!requests.length && !acceptedMerge) continue;
      actions.push({
        kind: 'label', target: 'pr', number: pull.number, add: [], remove: [LABELS.human],
        reason: `#${pull.number}: ${requests.length ? 'request from a person' : 'accepted by a person'}`,
      });
      if (acceptedMerge) {
        actions.push({ kind: 'merge', pr: pull.number, reason: `#${pull.number}: approved and accepted, checks passed` });
        continue;
      }
    }
    if (requests.length) {
      const last = requests.at(-1)!;
      developerRun(pull, issue, `#${pull.number}: request from ${last.author}`, ['comment', pull.number, last.id]);
      continue;
    }
    // A developer that ran out of time pushed its work and handed the rest to the next run (`sdd-progress`).
    const progress = pull.comments.filter(comment => comment.author === pull.author
      && comment.body.match(PROGRESS)?.[1] === pull.headSha).at(-1);
    if (progress && !head) {
      const steered = lastRequest(pull.comments, config.humans);
      const parts = pull.comments.filter(comment => comment.author === pull.author && PROGRESS.test(comment.body)
        && comment.createdAt > steered).length;
      if (parts > config.max_continuations) {
        actions.push({
          kind: 'label', target: 'pr', number: pull.number, add: [LABELS.human], remove: [],
          reason: `#${pull.number}: ${parts} developer runs without finishing`,
        });
        actions.push({
          kind: 'comment', target: 'pr', number: pull.number,
          body: handoff('progress', `the work has not finished after ${parts} developer runs`,
            `Each developer run may work for up to an hour; this work item has needed ${parts} of them (limit `
              + `${config.max_continuations + 1}) and is not done yet. The factory does not keep going by itself, so `
              + 'one work item does not keep consuming runs without anyone noticing.',
            ['Read the newest comment starting with **Progress**: it says what is done and what is left.',
              `If the remaining work is worth it, reply \`@sdd continue\`: it gets ${config.max_continuations + 1} more runs.`,
              'If it is too big, reply with instructions to cut it down (for example, which part to leave for a later issue).'],
            ['`@sdd continue`', '`@sdd <instructions>`']),
        });
        continue;
      }
      developerRun(pull, issue, `#${pull.number}: developer continues its work (run ${parts + 1})`,
        ['continue', pull.number, short(pull.headSha)]);
      continue;
    }
    if (pull.draft) {
      const idle = (state.now.getTime() - Date.parse(pull.updatedAt)) / 3_600_000;
      if (idle >= config.stale_hours) {
        const inputs: Record<string, number> = isSpec
          ? { slots: 0, issue, pr: pull.number } : { issue, pr: pull.number };
        retry('pr', pull.number, inputs, isSpec ? config.triggers.plan : config.triggers.deliver,
          pull.comments, pull.resetAt, `made no progress for ${Math.floor(idle)} h`, isSpec ? 'planner' : 'developer');
      }
      continue;
    }
    if (pull.mergeable === 'conflict' || pull.mergeable === 'behind') {
      developerRun(pull, issue,
        `#${pull.number}: ${pull.mergeable === 'conflict' ? 'conflicts with' : 'is behind'} the base branch`,
        ['rebase', pull.number, short(pull.headSha)]);
      continue;
    }

    if (!head) {
      reviewRun(pull, issue, `#${pull.number}: head ${short(pull.headSha)} not reviewed`,
        ['review', pull.number, short(pull.headSha)]);
      continue;
    }
    if (head.verdict === 'approve') {
      const decisionClass = isSpec ? head.class ?? 'rule' : undefined;
      const autonomous = !isSpec || ((decisionClass === 'structure' || decisionClass === 'completion')
        && config.autonomy[decisionClass] === 'auto');
      if (isSpec && !accepted && (!autonomous || config.merge !== 'auto')) {
        actions.push({
          kind: 'label', target: 'pr', number: pull.number, add: [LABELS.human], remove: [],
          reason: `#${pull.number}: spec change class ${decisionClass} needs human approval`,
        });
        const why = decisionClass === 'rule' ? 'decides a product rule'
          : config.merge !== 'auto' ? 'waits for you because `merge` is "human"'
            : `is \`${decisionClass}\`, and \`autonomy.${decisionClass}\` is "human"`;
        actions.push({
          kind: 'comment', target: 'pr', number: pull.number,
          body: handoff('spec', decisionClass === 'rule' ? 'a product decision' : 'your approval of a specification change',
            `The reviewer approved this specification pull request; it ${why}.`,
            ['Read the pull request description: it says what changes in the specification and why.',
              'To take it as it is, reply `@sdd accept` (or merge it yourself).',
              'To change it, reply with instructions; the planner rewrites it and it waits for you again.',
              'To reject it, close the pull request.'],
            ['`@sdd accept`', '`@sdd <instructions>`']),
        });
        continue;
      }
      if (mergeable) {
        actions.push({ kind: 'merge', pr: pull.number, reason: `#${pull.number}: approved, checks passed` });
        if (issue) actions.push({
          kind: 'label', target: 'issue', number: issue, add: [], remove: [LABELS.inProgress],
          reason: `#${issue}: delivered`,
        });
      } else if (pull.checks === 'fail') {
        actions.push({
          kind: 'label', target: 'pr', number: pull.number, add: [LABELS.human], remove: [],
          reason: `#${pull.number}: approved but checks failed`,
        });
        actions.push({
          kind: 'comment', target: 'pr', number: pull.number,
          body: handoff('checks', 'failing checks on an approved pull request',
            `The reviewer approved \`${short(pull.headSha)}\`, but required checks failed, so it cannot merge.`,
            ['Open the failed check in the pull request\'s **Checks** tab.',
              'If the code is at fault, reply `@sdd fix the failing checks`.',
              'If the check itself is broken (CI setup, a flaky service), fix it on `main`, then reply `@sdd continue`.'],
            ['`@sdd fix the failing checks`', '`@sdd continue`']),
        });
      }
      continue;
    }

    const answer = pull.comments.filter(comment => comment.author === pull.author
      && comment.body.match(FIXED)?.[1] === pull.headSha).at(-1);
    if (answer && answer.createdAt > head.at) {
      reviewRun(pull, issue, `#${pull.number}: developer answered the review`,
        ['review', pull.number, short(pull.headSha), answer.id]);
      continue;
    }
    // A person's `@sdd` request grants a fresh budget of review rounds.
    const steered = lastRequest(pull.comments, config.humans);
    const rounds = all.filter(marker => marker.verdict === 'changes' && marker.at > steered).length;
    if (rounds > config.max_review_rounds) {
      actions.push({
        kind: 'label', target: 'pr', number: pull.number, add: [LABELS.human], remove: [],
        reason: `#${pull.number}: ${rounds} change requests`,
      });
      actions.push({
        kind: 'comment', target: 'pr', number: pull.number,
        body: handoff('rounds', `the review has not converged after ${rounds} rounds`,
          `The reviewer requested changes ${rounds} times (limit ${config.max_review_rounds}). The factory does not `
            + 'start another fix round by itself, so the pull request does not keep consuming runs without anyone noticing.',
          ['Read the **Blocking** list of the latest review (the newest comment starting with **Verdict: changes**).',
            `If the findings are right and the developer should keep fixing them, reply \`@sdd continue\`: it gets ${config.max_review_rounds} more rounds.`,
            'If the work should change (split part of it off, defer a finding, accept a limitation), reply with instructions instead.',
            'If the pull request should not continue, close it.'],
          ['`@sdd continue`', '`@sdd <instructions>`']),
      });
      continue;
    }
    developerRun(pull, issue, `#${pull.number}: changes requested on ${short(pull.headSha)}`,
      ['fix', pull.number, short(pull.headSha), rounds]);
  }

  // A person's `@sdd` on a stopped work item resumes its developer. Questions and gaps go to the planner instead;
  // an item with a pull request is steered on the pull request.
  const requested = new Set<number>();
  if (config.triggers.deliver && state.image !== 'stale') for (const issue of state.issues) {
    if (!issue.labels.includes(LABELS.human) || gathersQuestionComments(issue) || linked.has(issue.number)
      || resumedIssues.has(issue.number) || issue.title === IMAGE_NOTICE) continue;
    // Only work the factory started: in progress, or handed back after its retries (an `sdd-stop` comment).
    const started = issue.labels.includes(LABELS.inProgress) || (issue.comments ?? []).some(c => STOP.test(c.body));
    const request = answeredHumanComments(issue.comments ?? [], author => author.endsWith('[bot]')).at(-1);
    if (!started || !request) continue;
    requested.add(issue.number);
    actions.push({
      kind: 'label', target: 'issue', number: issue.number,
      add: issue.labels.includes(LABELS.inProgress) ? [] : [LABELS.inProgress], remove: [LABELS.human, LABELS.ready],
      reason: `#${issue.number}: request from ${request.author}`,
    });
    attempt('issue', issue.number, config.triggers.deliver, { issue: issue.number, pr: 0 }, issue.comments ?? [],
      issue.resetAt, 'developer', ['resume', issue.number, request.id], `#${issue.number}: request from ${request.author}`,
      author => author.endsWith('[bot]'));
  }

  const open = new Set(state.issues.map(issue => issue.number));
  const busy = state.issues.filter(issue => issue.labels.includes(LABELS.inProgress)
    && (!issue.labels.includes(LABELS.human) || resumedIssues.has(issue.number)) || requested.has(issue.number));
  for (const issue of busy) {
    const idle = (state.now.getTime() - Date.parse(issue.updatedAt)) / 3_600_000;
    if (!linked.has(issue.number) && !requested.has(issue.number) && idle * 60 >= config.start_minutes) {
      retry('issue', issue.number, { issue: issue.number, pr: 0 }, config.triggers.deliver,
        issue.comments ?? [], issue.resetAt, `opened no pull request within ${Math.floor(idle * 60)} min`);
    }
  }

  let slots = config.max_parallel - busy.length;
  const invalidReady = new Set<number>();
  const ready = state.issues
    .filter(issue => issue.labels.includes(LABELS.ready) && !issue.labels.includes(LABELS.inProgress))
    .sort((a, b) => a.number - b.number);
  const knownCriteria = new Set(state.criteriaIds ?? []);
  for (const issue of ready) {
    const unknown = criteriaOf(issue.body).filter(id => !knownCriteria.has(id));
    if (!hasBlocksLine(issue.body) && !unknown.length) continue;
    invalidReady.add(issue.number);
    actions.push({
      kind: 'label', target: 'issue', number: issue.number, add: [LABELS.human], remove: [LABELS.ready],
      reason: `#${issue.number}: question or unknown acceptance criteria`,
    });
    actions.push({
      kind: 'comment', target: 'issue', number: issue.number,
      body: handoff('question', 'an answer to this question, not `sdd:ready`',
        unknown.length
          ? `This issue names acceptance criteria that are not in the living specifications yet (${unknown.join(', ')}), so it is a question about a change, not work the developer can start.`
          : 'This issue is a question (it has a `Blocks:` line), so it was not started as work.',
        ['Read the options in the issue; the first one is recommended.'],
        ['`@sdd accept`', '`@sdd option N`', '`@sdd <instructions>`']),
    });
  }
  if (state.image !== 'stale') for (const issue of ready) {
    if (slots <= 0) break;
    if (invalidReady.has(issue.number) || issue.labels.includes(LABELS.human) && !resumedIssues.has(issue.number)
      || issue.labels.includes(LABELS.specGap)) continue;
    const waiting = dependencies(issue.body).filter(dependency => open.has(dependency) || !state.closed.has(dependency));
    if (waiting.length) continue;
    slots--;
    actions.push({
      kind: 'run', trigger: config.triggers.deliver, inputs: { issue: issue.number, pr: 0 },
      key: `deliver-${issue.number}-${Date.parse(issue.updatedAt)}`, reason: `#${issue.number}: ready`,
    });
    actions.push({
      kind: 'label', target: 'issue', number: issue.number, add: [LABELS.inProgress], remove: [LABELS.ready],
      reason: `#${issue.number}: started`,
    });
  }

  const answeredQuestionIssues = new Set<number>();
  if (config.triggers.plan && state.image !== 'stale') {
    const linkedSpecIssues = new Set(state.pulls.filter(pull => pull.labels.includes(LABELS.factory)
      && pull.labels.includes(LABELS.spec)).map(pull => closedIssue(pull.body))
      .filter((number): number is number => number !== undefined));
    for (const issue of state.issues.filter(gathersQuestionComments)) {
      const pending = answeredHumanComments(issue.comments ?? [], author => author.endsWith('[bot]'));
      const request = pending.filter(comment => !ACCEPT_ONLY.test(comment.body)
        || !linkedSpecIssues.has(issue.number)).at(-1);
      if (request) {
        answeredQuestionIssues.add(issue.number);
        attempt('issue', issue.number, config.triggers.plan, { slots: 0, issue: issue.number, pr: 0 },
          issue.comments ?? [], issue.resetAt, 'planner', ['answer', issue.number, request.id],
          `#${issue.number}: answer from ${request.author}`, author => author.endsWith('[bot]'));
      }
    }
  }

  if (config.triggers.plan) {
    const gaps = state.issues.filter(issue => issue.labels.includes(LABELS.specGap)
      && !linked.has(issue.number) && !answeredQuestionIssues.has(issue.number));
    const room = planSlots(state, config);
    const todo = state.work && unplanned(state.issues, state.work, config.max_slice_criteria, state.pulls);
    const owed = todo ? todo.changes.length + todo.requirements.length : 0;
    const plannedWork = config.plan === 'auto' && room > 0 && owed > 0
      && state.work?.testsConfigured && state.head;
    if (plannedWork || gaps.length) {
      const head = state.head ? short(state.head) : 'no-main';
      const gapKey = gaps.length ? ['gaps', ...gaps.map(issue => issue.number)] : [];
      actions.push({
        kind: 'run', trigger: config.triggers.plan, inputs: { slots: room },
        key: key('plan', head, ...gapKey),
        reason: gaps.length
          ? `${gaps.length} specification gap(s); ${todo?.changes.length ?? 0} changes and ${todo?.requirements.length ?? 0} requirements unplanned`
          : `main ${head}: ${todo!.changes.length} changes and ${todo!.requirements.length} requirements without an issue`,
      });
    }
  }
  return actions;
}

/* ---------- GitHub and Hub I/O ---------- */

function run(command: string, args: string[], cwd: string, timeout?: number): string {
  return execFileSync(command, args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    maxBuffer: 64 * 1024 * 1024, ...(timeout ? { timeout } : {}),
  });
}
const gh = (cwd: string, ...args: string[]) => run('gh', args, cwd);
function runNpm(args: string[], cwd: string, timeout?: number) {
  const command = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  return execFileSync(command, args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    maxBuffer: 64 * 1024 * 1024, ...(timeout ? { timeout } : {}),
    ...(process.platform === 'win32' ? { shell: true } : {}),
  });
}

/** A failed command's stderr (gh and paseo explain failures there), else the error message. */
function errorText(error: unknown): string {
  const stderr = error && typeof error === 'object' && 'stderr' in error ? String(error.stderr ?? '') : '';
  return (stderr || (error instanceof Error ? error.message : String(error))).trim();
}

type RestComment = { node_id: string; user: { login: string } | null; body: string | null; created_at: string };
type RestEvent = { event?: string; label?: { name: string }; created_at?: string };
type GhCheck = { status?: string; conclusion?: string; state?: string };

function issueComments(cwd: string, number: number): Comment[] {
  return (JSON.parse(gh(cwd, 'api', `repos/{owner}/{repo}/issues/${number}/comments`, '--paginate', '--slurp')) as RestComment[][])
    .flat().map(comment => ({
      id: comment.node_id, author: comment.user?.login ?? '', body: comment.body ?? '', createdAt: comment.created_at,
    }));
}

export function checksOf(rollup: GhCheck[]): Checks {
  if (!rollup.length) return 'none';
  const results = rollup.map(c => (c.conclusion || c.state || '').toUpperCase());
  if (results.some(r => ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(r))) return 'fail';
  if (rollup.some((c, i) => (c.status && c.status.toUpperCase() !== 'COMPLETED') || ['', 'PENDING', 'EXPECTED'].includes(results[i]))) return 'pending';
  return 'pass';
}

/**
 * Read the factory's state from GitHub. With `work`, also what main owes (`sdd gaps` in `cwd`, which the
 * dispatcher trigger fast-forwards to main first) and main's commit.
 */
export function gather(cwd: string, now = new Date(), work = false): State {
  // All open issues: any of them may name work (`Change:`, `Criteria:`), whatever its labels.
  const list = JSON.parse(gh(cwd, 'issue', 'list', '--state', 'open', '--limit', '1000',
    '--json', 'number,title,labels,body,updatedAt')) as { number: number; title: string; labels: { name: string }[]; body: string; updatedAt: string }[];
  const issues = new Map<number, Issue>(list.map(i => [i.number, {
    number: i.number, title: i.title, labels: i.labels.map(l => l.name), body: i.body, updatedAt: i.updatedAt,
  }]));
  const commentCache = new Map<number, Comment[]>();
  const comments = (number: number) => {
    let value = commentCache.get(number);
    if (!value) {
      value = issueComments(cwd, number);
      commentCache.set(number, value);
    }
    return value;
  };
  // REST comments preserve the bot's `[bot]` author suffix for issue-answer tracking.
  /** When `label` was last added (`labeled`) or removed (`unlabeled`) on the issue or pull request. */
  const lastLabelEvent = (n: number, event: 'labeled' | 'unlabeled', label: string) =>
    (JSON.parse(gh(cwd, 'api', `repos/{owner}/{repo}/issues/${n}/timeline`, '--paginate', '--slurp')) as RestEvent[][])
      .flat().filter(e => e.event === event && e.label?.name === label).at(-1)?.created_at;
  const raw = JSON.parse(gh(cwd, 'pr', 'list', '--state', 'open', '--label', LABELS.factory, '--limit', '100',
    '--json', 'number,author,headRefOid,isDraft,mergeable,mergeStateStatus,labels,body,updatedAt')) as {
    number: number; author: { login: string; is_bot?: boolean }; headRefOid: string; isDraft: boolean;
    mergeable: string; mergeStateStatus: string;
    labels: { name: string }[]; body: string; updatedAt: string;
  }[];
  const pulls: Pull[] = raw.map(p => {
    // REST needs only checks: read and statuses: read; `gh pr view --json statusCheckRollup` asks for more.
    let checks: Checks = 'pending';
    try {
      const runs = JSON.parse(gh(cwd, 'api', `repos/{owner}/{repo}/commits/${p.headRefOid}/check-runs`, '--paginate', '--slurp')) as
        { check_runs: { status: string; conclusion: string | null }[] }[];
      const statuses = JSON.parse(gh(cwd, 'api', `repos/{owner}/{repo}/commits/${p.headRefOid}/statuses`, '--paginate', '--slurp')) as
        { context: string; state: string }[][];
      // Statuses are listed newest first; only the latest per context counts.
      const latest = new Map<string, string>();
      for (const s of statuses.flat()) if (!latest.has(s.context)) latest.set(s.context, s.state);
      checks = checksOf([
        ...runs.flatMap(page => page.check_runs).map(r => ({ status: r.status, conclusion: r.conclusion ?? '' })),
        ...[...latest.values()].map(state => ({ state })),
      ]);
    } catch (error) {
      if (!/not accessible by integration|HTTP 403/i.test(errorText(error))) throw error;
      console.error(`#${p.number}: checks unknown, nothing merges. Grant the GitHub App read access to Checks and Commit statuses, and request checks: read, statuses: read in the sdd-dispatch trigger.`);
    }
    return {
      number: p.number, headSha: p.headRefOid, draft: p.isDraft, updatedAt: p.updatedAt,
      mergeable: p.mergeable === 'CONFLICTING' || p.mergeStateStatus === 'DIRTY' ? 'conflict'
        : p.mergeStateStatus === 'BEHIND' ? 'behind' : p.mergeable === 'MERGEABLE' ? 'clean' : 'unknown',
      author: p.author.is_bot ? p.author.login.replace(/^app\//, '') + '[bot]' : p.author.login,
      labels: p.labels.map(l => l.name), body: p.body, checks, comments: comments(p.number),
      ...(p.labels.some(label => label.name === LABELS.spec) && closedIssue(p.body)
        ? { issueComments: comments(closedIssue(p.body)!) } : {}),
      ...(p.isDraft ? { resetAt: lastLabelEvent(p.number, 'unlabeled', LABELS.human) } : {}),
    };
  });
  // Started issues without a pull request: the dispatcher retries their run, counting its own comments since
  // the issue was last started.
  const linked = new Set(pulls.map(p => closedIssue(p.body)));
  for (const issue of issues.values()) {
    const retryable = issue.labels.includes(LABELS.inProgress) && !issue.labels.includes(LABELS.human)
      && !linked.has(issue.number);
    if (retryable) issue.resetAt = lastLabelEvent(issue.number, 'labeled', LABELS.inProgress);
    // A stopped work item without a pull request resumes on a person's `@sdd` comment.
    const stopped = issue.labels.includes(LABELS.human) && !linked.has(issue.number);
    if (retryable || stopped || gathersQuestionComments(issue)) issue.comments = comments(issue.number);
  }
  const closed = new Set<number>();
  const ready = [...issues.values()].filter(i => i.labels.includes(LABELS.ready));
  for (const n of new Set(ready.flatMap(i => dependencies(i.body)))) {
    if (issues.has(n)) continue;
    const { state: issueState } = JSON.parse(gh(cwd, 'issue', 'view', String(n), '--json', 'state')) as { state: string };
    if (issueState === 'CLOSED') closed.add(n);
  }
  const allIssues = [...issues.values()];
  const state: State = {
    issues: allIssues, pulls, closed, now, image: imageStateFor(cwd),
    notice: allIssues.find(issue => issue.title === IMAGE_NOTICE),
  };
  const needsCriteria = allIssues.some(issue => issue.labels.includes(LABELS.ready)
    && /^\s*Criteria:/im.test(issue.body));
  if (needsCriteria) {
    const ids = JSON.parse(run(process.execPath, [join(cwd, '.sdd/sdd.ts'), 'ids'], cwd)) as {
      requirements: string[]; criteria: string[];
    };
    state.criteriaIds = ids.criteria;
  }
  if (work) {
    state.work = JSON.parse(run(process.execPath, [join(cwd, '.sdd/sdd.ts'), 'gaps'], cwd)) as Work;
    state.head = run('git', ['rev-parse', 'HEAD'], cwd).trim();
  }
  return state;
}

/** Hub run states after which a delivery key starts nothing new. */
const ENDED: Record<string, true> = { succeeded: true, failed: true, timed_out: true, rejected: true };

/** Perform the actions; count failures and merges (a merge changes main, so the caller ticks again). */
export function apply(cwd: string, actions: Action[], log: (line: string) => void) {
  let failures = 0;
  let merged = 0;
  for (const action of actions) {
    try {
      if (action.kind === 'merge') gh(cwd, 'pr', 'merge', String(action.pr), '--squash', '--delete-branch');
      else if (action.kind === 'run') {
        const inputs = Object.entries(action.inputs).flatMap(([k, v]) => ['-i', `${k}=${v}`]);
        const started = JSON.parse(run('paseo', ['hub', 'run', action.trigger, ...inputs,
          '--delivery-key', action.trigger + '-' + action.key, '--json'], cwd)) as { workflowStatus?: string };
        // Hub starts one run per key and answers a repeated key with that run's state.
        if (action.fallback && ENDED[started.workflowStatus ?? ''] === true) {
          log(`done ${describe(action)}: its run already ${started.workflowStatus} without effect`);
          const result = apply(cwd, action.fallback, log);
          failures += result.failures;
          merged += result.merged;
          continue;
        }
      } else if (action.kind === 'label') {
        gh(cwd, action.target, 'edit', String(action.number),
          ...action.add.flatMap(l => ['--add-label', l]), ...action.remove.flatMap(l => ['--remove-label', l]));
      } else if (action.kind === 'comment') gh(cwd, action.target, 'comment', String(action.number), '--body', action.body);
      else if (action.kind === 'create-issue') {
        gh(cwd, 'issue', 'create', '--title', action.title, '--body', action.body,
          ...action.labels.flatMap(label => ['--label', label]));
      } else if (action.kind === 'edit-issue') {
        gh(cwd, 'issue', 'edit', String(action.number), '--body', action.body);
      } else gh(cwd, 'issue', 'close', String(action.number), '--comment', action.comment);
      if (action.kind === 'merge') merged++;
      log('ok   ' + describe(action));
    } catch (error) {
      failures++;
      log('FAIL ' + describe(action) + ': ' + errorText(error).slice(0, 500));
    }
  }
  return { failures, merged };
}

function describe(action: Action): string {
  if (action.kind === 'run') return `run ${action.trigger} ${JSON.stringify(action.inputs)} (${action.reason})`;
  if (action.kind === 'comment') return `comment ${action.target} #${action.number}`;
  if (action.kind === 'create-issue') return `create issue "${action.title}" (${action.reason})`;
  if (action.kind === 'edit-issue') return `edit issue #${action.number} (${action.reason})`;
  if (action.kind === 'close-issue') return `close issue #${action.number} (${action.reason})`;
  return `${action.kind} ${'reason' in action ? action.reason : ''}`;
}

/** Merge `.paseo/profiles.json` into the local Paseo daemon config by profile id. */
export function syncProfiles(root: string, configPath: string) {
  const profiles = JSON.parse(readFileSync(join(root, '.paseo/profiles.json'), 'utf8')) as { id: string }[];
  if (!Array.isArray(profiles) || profiles.some(p => typeof p.id !== 'string')) throw new Error('.paseo/profiles.json must be an array of profiles with an id');
  const config = JSON.parse(readFileSync(configPath, 'utf8')) as { daemon?: { agentProfiles?: { id: string }[] } };
  const daemon = config.daemon ??= {};
  const kept = (daemon.agentProfiles ?? []).filter(p => !profiles.some(n => n.id === p.id));
  daemon.agentProfiles = [...kept, ...profiles];
  writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
  return { updated: profiles.map(p => p.id), path: configPath, next: 'paseo reload' };
}

/**
 * Start the Hub's dispatcher trigger now. From the computer running the factory daemon (for example as a Paseo
 * workspace script) it enters the daemon container; with `here`, a factory run inside the container starts it
 * directly when it ends. Container, working directory and trigger name come from the files that define them.
 */
export function tick(root: string, here = false) {
  const { name, cwd } = triggerFile(root, 'sdd-dispatch');
  if (here) return run('paseo', ['hub', 'run', name, '--json'], root);
  const env = readFileSync(join(root, '.paseo/factory/.env'), 'utf8');
  const project = env.match(/^COMPOSE_PROJECT_NAME=(.+)$/m)?.[1].trim();
  if (!project) throw new Error('COMPOSE_PROJECT_NAME missing in .paseo/factory/.env');
  return run('docker', ['exec', '--user', 'paseo', '-w', cwd, `${project}-daemon-1`, 'paseo', 'hub', 'run', name], root);
}

function parseJsonOutput(text: string): unknown {
  const start = text.search(/[{\[]/);
  if (start < 0) throw new Error('command did not return JSON');
  return JSON.parse(text.slice(start));
}

function waitMs(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function step(text: string) {
  console.log('\n== ' + text);
}

function show(text: string) {
  if (text.trim()) process.stdout.write(text.endsWith('\n') ? text : text + '\n');
}

function containerName(root: string) {
  const env = readFileSync(join(root, '.paseo/factory/.env'), 'utf8');
  const project = env.match(/^COMPOSE_PROJECT_NAME\s*=\s*(.+)$/m)?.[1].trim().replace(/^['"]|['"]$/g, '');
  if (!project) throw new Error('COMPOSE_PROJECT_NAME missing in .paseo/factory/.env');
  return project + '-daemon-1';
}

function containerExec(
  root: string, container: string, args: string[], cwd?: string, environment?: Record<string, string>, timeout = 120_000,
) {
  const options = ['exec', '--user', 'paseo'];
  for (const [key, value] of Object.entries(environment ?? {})) options.push('-e', `${key}=${value}`);
  if (cwd) options.push('-w', cwd);
  options.push(container, ...args);
  return run('docker', options, root, timeout);
}

function inspectContainer(root: string, container: string) {
  const data = JSON.parse(run('docker', ['inspect', container], root)) as { State: {
    Status: string; Health?: { Status: string };
  } }[];
  return data[0].State;
}

function waitHealthy(root: string, container: string, timeout = 10 * 60_000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const state = inspectContainer(root, container);
    if (state.Status === 'running' && state.Health?.Status === 'healthy') return;
    waitMs(5_000);
  }
  const state = inspectContainer(root, container);
  throw new Error(`daemon did not become healthy (status ${state.Status}, health ${state.Health?.Status ?? 'missing'})`);
}

function listContainerAgents(root: string, container: string, cwd: string) {
  const listed = parseJsonOutput(containerExec(root, container, ['paseo', 'ls', '--json', '--background'], cwd));
  if (!Array.isArray(listed)) throw new Error('paseo ls --json did not return an array');
  return listed as ListedAgent[];
}

function factoryIdle(root: string, container: string, cwd: string) {
  return !listContainerAgents(root, container, cwd).some(agentRunning);
}

function waitForIdle(root: string, container: string, cwd: string, force: boolean, timeout = 10 * 60_000) {
  if (force) {
    console.log('Force: skipping the agent wait.');
    return;
  }
  const until = Date.now() + timeout;
  let announced = false;
  while (Date.now() < until) {
    if (factoryIdle(root, container, cwd)) {
      console.log('No active agent runs.');
      return;
    }
    if (!announced) {
      console.log('Waiting for active agent runs to finish (use --force to skip).');
      announced = true;
    }
    waitMs(5_000);
  }
  throw new Error('timed out waiting for factory agent runs; use --force to upgrade anyway');
}

function markerFromContainer(root: string, container: string): ImageMarker | undefined {
  const script = `const fs=require('node:fs');const p='/home/paseo/.sdd-factory/image.json';process.stdout.write(fs.existsSync(p)?fs.readFileSync(p,'utf8'):'null')`;
  const value = JSON.parse(containerExec(root, container, ['node', '-e', script]));
  return value && typeof value.imageHash === 'string' && typeof value.settingsHash === 'string' ? value : undefined;
}

function writeMarkerToContainer(root: string, container: string, marker: ImageMarker) {
  const data = Buffer.from(JSON.stringify(marker) + '\n').toString('base64');
  const script = `const fs=require('node:fs');const p='/home/paseo/.sdd-factory';fs.mkdirSync(p,{recursive:true});fs.writeFileSync(p+'/image.json',Buffer.from(process.argv[1],'base64'))`;
  containerExec(root, container, ['node', '-e', script, data]);
}

function archiveFactory(root: string) {
  const temporary = mkdtempSync(join(tmpdir(), 'sdd-factory-build-'));
  try {
    const archive = execFileSync('git', ['archive', 'origin/main', '.paseo/factory'], {
      cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, maxBuffer: 64 * 1024 * 1024,
    });
    execFileSync('tar', ['-x', '-f', '-', '-C', temporary], {
      cwd: root, input: archive, stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true,
    });
    const factoryDir = join(temporary, '.paseo/factory');
    copyFileSync(join(root, '.paseo/factory/.env'), join(factoryDir, '.env'));
    const settings = join(root, '.paseo/factory/omp-settings.json').replaceAll('\\', '/');
    writeFileSync(join(factoryDir, 'upgrade.compose.yml'), JSON.stringify({
      services: { daemon: { volumes: [{
        type: 'bind', source: settings, target: '/usr/local/lib/sdd-factory/omp-settings.json', read_only: true,
      }] } },
    }));
    return { temporary, factoryDir };
  } catch (error) {
    rmSync(temporary, { recursive: true, force: true });
    throw error;
  }
}

function compose(root: string, factoryDir: string, project: string, args: string[], timeout = 10 * 60_000) {
  return run('docker', [
    'compose', '--project-directory', factoryDir, '--project-name', project,
    '-f', join(factoryDir, 'compose.yml'), '-f', join(factoryDir, 'upgrade.compose.yml'), ...args,
  ], root, timeout);
}

function remoteImageHash(root: string, ref = 'origin/main') {
  return normalizedHash(IMAGE_FILES.map(name => [
    name, run('git', ['show', `${ref}:.paseo/factory/${name}`], root),
  ]));
}

export function upgrade(root: string, force = false): number {
  let archive: ReturnType<typeof archiveFactory> | undefined;
  try {
    step('Fetch origin');
    show(run('git', ['fetch'], root));
    step('Prepare isolated build context from origin/main');
    archive = archiveFactory(root);
    const hashes: ImageHashes = {
      imageHash: hashImageInputs(archive.factoryDir),
      settingsHash: normalizedHash([['omp-settings.json', readFileSync(join(root, '.paseo/factory/omp-settings.json'), 'utf8')]]),
    };
    const container = containerName(root);
    const { cwd } = triggerFile(root, 'sdd-dispatch');
    const project = container.replace(/-daemon-1$/, '');

    step('Ensure the daemon is running and healthy');
    if (inspectContainer(root, container).Status !== 'running') show(run('docker', ['start', container], root));
    waitHealthy(root, container);
    step('Wait for agent runs to finish');
    waitForIdle(root, container, cwd, force);

    const marker = markerFromContainer(root, container);
    const decision = upgradeDecision(marker, hashes);
    step(`Image decision: ${decision}`);
    if (decision === 'rebuild') show(compose(root, archive.factoryDir, project, ['up', '-d', '--build']));
    else if (decision === 'restart') show(compose(root, archive.factoryDir, project, ['restart']));
    else console.log('Factory image and OMP settings are unchanged.');
    if (decision !== 'none') {
      step('Wait for the daemon to become healthy');
      waitHealthy(root, container);
      writeMarkerToContainer(root, container, hashes);
    }

    step('Pull origin/main in the container');
    const token = gh(root, 'auth', 'token').trim();
    show(containerExec(root, container, [
      'git', '-c', 'credential.helper=!gh auth git-credential', 'pull', '--ff-only', 'origin', 'main',
    ], cwd, { GH_TOKEN: token }));
    step('Install .sdd dependencies');
    show(containerExec(root, container, ['npm', 'ci', '--prefix', '.sdd'], cwd, undefined, 15 * 60_000));
    step('Validate Hub trigger deployment');
    show(containerExec(root, container, ['paseo', 'hub', 'deploy', '--dry-run'], cwd));
    step('Deploy Hub triggers');
    show(containerExec(root, container, ['paseo', 'hub', 'deploy'], cwd));
    step('Doctor');
    const result = doctor(root);
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  } catch (error) {
    console.error('upgrade: ' + errorText(error).slice(0, 4000));
    return 1;
  } finally {
    if (archive) rmSync(archive.temporary, { recursive: true, force: true });
  }
}

type DoctorCheck = { id: string; ok: boolean; detail: string; fix: string };
export type DoctorResult = { ok: boolean; checks: DoctorCheck[] };

export function doctor(root: string, runTests = false): DoctorResult {
  const checks: DoctorCheck[] = [];
  const check = (id: string, fix: string, action: () => string) => {
    try {
      checks.push({ id, ok: true, detail: action(), fix });
    } catch (error) {
      checks.push({ id, ok: false, detail: errorText(error).slice(0, 800), fix });
    }
  };
  let triggerFiles: Record<string, string> = {};
  let triggerReadError = '';
  try {
    const triggersDir = join(root, '.paseo/triggers');
    triggerFiles = Object.fromEntries(readdirSync(triggersDir).filter(name => name.endsWith('.yml'))
      .map(name => [name, readFileSync(join(triggersDir, name), 'utf8')]));
  } catch (error) {
    triggerReadError = errorText(error);
  }
  const required = ['sdd-deliver.yml', 'sdd-review.yml', 'sdd-dispatch.yml'];
  check('trigger-placeholders', 'Replace every REPLACE_* value in .paseo/triggers/*.yml.', () => {
    if (triggerReadError) throw new Error(triggerReadError);
    const missing = required.filter(name => !triggerFiles[name]);
    const placeholders = Object.keys(triggerFiles).filter(name =>
      triggerFiles[name].split(/\r?\n/).some(line => !/^\s*#/.test(line) && line.includes('REPLACE_')));
    if (missing.length || placeholders.length) throw new Error(`missing ${missing.join(', ') || 'none'}; placeholders ${placeholders.join(', ') || 'none'}`);
    return `${Object.keys(triggerFiles).length} trigger files have no placeholders`;
  });

  let container = '';
  let cwd = '';
  try {
    container = containerName(root);
    cwd = triggerFile(root, 'sdd-dispatch').cwd;
  } catch {
    // The corresponding checks report the invalid local configuration.
  }
  check('triggers-deployed', 'Deploy the product triggers with `paseo hub deploy` in the container.', () => {
    if (!container || !cwd) throw new Error('container name or dispatcher cwd is unavailable');
    if (triggerReadError) throw new Error(triggerReadError);
    const script = `
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{execFileSync}=require('node:child_process'),{isDeepStrictEqual}=require('node:util');
const yaml=require('./.sdd/node_modules/yaml'),sources=JSON.parse(Buffer.from(process.argv[1],'base64').toString('utf8'));
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sdd-doctor-'));
try {
  execFileSync('paseo',['hub','export',dir,'--json'],{encoding:'utf8',stdio:['ignore','pipe','pipe']});
  const actual=new Map(fs.readdirSync(dir).filter(name=>fs.statSync(path.join(dir,name)).isFile())
    .map(name=>yaml.parse(fs.readFileSync(path.join(dir,name),'utf8'))).map(doc=>[doc.name,doc]));
  const expected=new Map(Object.values(sources).map(text=>{const doc=yaml.parse(text);return[doc.name,doc]}));
  const missing=[],different=[];
  for(const [name,doc] of expected) {
    const deployed=actual.get(name);
    if(!deployed) missing.push(name);
    else if(!isDeepStrictEqual(doc,deployed)) different.push(name);
  }
  const dispatch=[...expected.keys()].find(name=>name.endsWith('-dispatch'));
  const prefix=dispatch?.slice(0,-'dispatch'.length);
  const extra=[...actual.keys()].filter(name=>prefix&&name.startsWith(prefix)&&!expected.has(name));
  const problems=[...missing.map(name=>'missing '+name),...different.map(name=>'different '+name),...extra.map(name=>'unexpected '+name)];
  process.stdout.write(JSON.stringify({ok:!problems.length,detail:problems.length?problems.join(', '):expected.size+' product triggers match'}));
} finally { fs.rmSync(dir,{recursive:true,force:true}); }`;
    const payload = Buffer.from(JSON.stringify(triggerFiles)).toString('base64');
    const result = parseJsonOutput(containerExec(root, container, ['node', '-e', script, payload], cwd)) as { ok: boolean; detail: string };
    if (!result.ok) throw new Error(result.detail);
    return result.detail;
  });
  check('deploy-dry-run', 'Run `node .sdd/factory.ts upgrade` to redeploy valid triggers.', () => {
    if (!container || !cwd) throw new Error('container name or dispatcher cwd is unavailable');
    return containerExec(root, container, ['paseo', 'hub', 'deploy', '--dry-run'], cwd).trim() || 'Hub dry-run passed';
  });
  check('container-health', 'Start the daemon with `docker compose up -d` and resolve its health check.', () => {
    if (!container) throw new Error('COMPOSE_PROJECT_NAME is unavailable');
    const state = inspectContainer(root, container);
    if (state.Status !== 'running' || state.Health?.Status !== 'healthy') throw new Error(`status ${state.Status}; health ${state.Health?.Status ?? 'missing'}`);
    return 'container running and healthy';
  });
  check('hub-connection', 'Connect the daemon to Hub and grant `hub.execute`.', () => {
    if (!container) throw new Error('COMPOSE_PROJECT_NAME is unavailable');
    const status = parseJsonOutput(containerExec(root, container, ['paseo', 'hub', 'status', '--json']));
    const text = JSON.stringify(status).toLowerCase();
    if (!text.includes('connected') || !text.includes('hub.execute')) throw new Error(JSON.stringify(status));
    return 'connected with hub.execute';
  });
  check('omp-provider', 'Enable the OMP provider in the daemon config and sign in to OMP.', () => {
    if (!container) throw new Error('COMPOSE_PROJECT_NAME is unavailable');
    const providers = parseJsonOutput(containerExec(root, container, ['paseo', 'provider', 'ls', '--json'])) as { provider: string; enabled: string }[];
    const omp = providers.find(provider => provider.provider === 'omp');
    if (!omp || omp.enabled.toLowerCase() !== 'enabled') throw new Error('OMP provider is not enabled');
    const models = parseJsonOutput(containerExec(root, container, ['paseo', 'provider', 'models', 'omp', '--json'])) as unknown[];
    if (!Array.isArray(models) || !models.length) throw new Error('OMP has no available models');
    return `${models.length} OMP models available`;
  });

  let originHead = '';
  check('origin-main', 'Fetch the host repository and make sure origin/main is available.', () => {
    show(run('git', ['fetch'], root));
    originHead = run('git', ['rev-parse', 'origin/main'], root).trim();
    return `origin/main ${originHead}`;
  });
  check('clone-main', 'Fast-forward the container clone to the host origin/main and keep it clean.', () => {
    if (!container || !cwd || !originHead) throw new Error('host origin/main or container clone is unavailable');
    const branch = containerExec(root, container, ['git', 'branch', '--show-current'], cwd).trim();
    const head = containerExec(root, container, ['git', 'rev-parse', 'HEAD'], cwd).trim();
    const dirty = containerExec(root, container, ['git', 'status', '--porcelain'], cwd).trim();
    if (branch !== 'main' || dirty || head !== originHead) throw new Error(`branch ${branch}; clean ${!dirty}; HEAD ${head}; origin/main ${originHead}`);
    return `clean main at ${head}`;
  });
  check('sdd-dependencies', 'Run `npm ci --prefix .sdd` in the container clone.', () => {
    if (!container || !cwd) throw new Error('container clone is unavailable');
    containerExec(root, container, ['test', '-d', '.sdd/node_modules'], cwd);
    return '.sdd/node_modules is present';
  });
  check('image-marker', 'Run `node .sdd/factory.ts upgrade` on the host.', () => {
    if (!container) throw new Error('COMPOSE_PROJECT_NAME is unavailable');
    const marker = markerFromContainer(root, container);
    const current: ImageHashes = {
      imageHash: remoteImageHash(root),
      settingsHash: normalizedHash([['omp-settings.json', readFileSync(join(root, '.paseo/factory/omp-settings.json'), 'utf8')]]),
    };
    const decision = upgradeDecision(marker, current);
    if (decision !== 'none') throw new Error(`image marker requires ${decision}`);
    return 'daemon image and OMP settings match the current inputs';
  });
  check('github-labels', 'Run `node .sdd/factory.ts labels` to create the factory labels.', () => {
    if (!container) throw new Error('COMPOSE_PROJECT_NAME is unavailable');
    const token = gh(root, 'auth', 'token').trim();
    const labels = parseJsonOutput(containerExec(root, container, ['gh', 'label', 'list', '--json', 'name', '--limit', '1000'],
      cwd || undefined, { GH_TOKEN: token })) as { name: string }[];
    const names = new Set(labels.map(label => label.name));
    const missing = Object.values(LABELS).filter(name => !names.has(name));
    if (missing.length) throw new Error(`missing ${missing.join(', ')}`);
    return `${Object.values(LABELS).length} factory labels exist`;
  });
  check('factory-config', 'Set `.sdd/factory.json` humans and configure `.sdd/settings.json` before enabling planning.', () => {
    const factory = readConfig(root);
    const settings = JSON.parse(readFileSync(join(root, '.sdd/settings.json'), 'utf8')) as { test_command?: unknown };
    if (!factory.humans.length) throw new Error('.sdd/factory.json humans is empty');
    if (factory.plan === 'auto' && (!Array.isArray(settings.test_command) || !settings.test_command.length)) {
      throw new Error('plan: auto requires a non-empty test_command in .sdd/settings.json');
    }
    return `valid; ${factory.humans.length} human(s); plan ${factory.plan}`;
  });
  if (runTests) check('sdd-check', 'Fix the failing SDD criteria or acceptance tests.', () => {
    if (!container || !cwd) throw new Error('container clone is unavailable');
    return containerExec(root, container, ['node', '.sdd/sdd.ts', 'check'], cwd, undefined, 30 * 60_000).trim() || 'sdd check passed';
  });
  return { ok: checks.every(result => result.ok), checks };
}

export function sinceTimestamp(value: string, now = Date.now()) {
  const match = value.match(/^(\d+)([smhdw])$/i);
  if (!match) throw new Error('--since must be a duration such as 7d, 12h or 30m');
  const amount = Number(match[1]);
  const units: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
  return now - amount * units[match[2].toLowerCase()];
}

function decisions(root: string, since = '7d', now = Date.now()) {
  const config = readConfig(root);
  const cutoff = new Date(sinceTimestamp(since, now)).toISOString().slice(0, 10);
  const merged = JSON.parse(gh(root, 'pr', 'list', '--state', 'merged', '--label', LABELS.spec,
    '--search', `merged:>=${cutoff}`, '--limit', '1000', '--json', 'number,title,url,mergedAt,author')) as {
      number: number; title: string; url: string; mergedAt: string; author: { login: string; is_bot?: boolean };
    }[];
  const accepted = merged.map(pull => {
    const author = pull.author.is_bot ? pull.author.login.replace(/^app\//, '') + '[bot]' : pull.author.login;
    return {
      number: pull.number, title: pull.title, url: pull.url, mergedAt: pull.mergedAt,
      class: lastApprovedClass(issueComments(root, pull.number), author, config.humans),
    };
  });
  const openPulls = JSON.parse(gh(root, 'pr', 'list', '--state', 'open', '--label', LABELS.factory, '--label', LABELS.spec,
    '--limit', '1000', '--json', 'number,title,url')) as { number: number; title: string; url: string }[];
  const openQuestions = JSON.parse(gh(root, 'issue', 'list', '--state', 'open', '--label', LABELS.human,
    '--limit', '1000', '--json', 'number,title,body,labels')) as {
      number: number; title: string; body: string; labels: { name: string }[];
    }[];
  return {
    since, merged: accepted, openSpecPulls: openPulls,
    questions: openQuestions.filter(issue => isQuestionIssue({
      number: issue.number, title: issue.title, body: issue.body, labels: issue.labels.map(label => label.name),
      updatedAt: '',
    })).map(issue => ({ number: issue.number, title: issue.title, blocks: blockedOf(issue.body) })),
  };
}

type StatsBucket = {
  folder?: string; model?: string; provider?: string; timestamp?: number;
  totalRequests?: number; successfulRequests?: number; failedRequests?: number;
  totalInputTokens?: number; totalOutputTokens?: number; totalCacheReadTokens?: number; totalCacheWriteTokens?: number;
  totalCost?: number; unpricedRequests?: number; requests?: number; cost?: number;
};

function sumMetrics(target: Record<string, number>, bucket: StatsBucket) {
  for (const key of ['totalRequests', 'successfulRequests', 'failedRequests', 'totalInputTokens', 'totalOutputTokens',
    'totalCacheReadTokens', 'totalCacheWriteTokens', 'unpricedRequests', 'requests', 'cost', 'totalCost'] as const) {
    if (typeof bucket[key] === 'number') target[key] = (target[key] ?? 0) + bucket[key]!;
  }
}

export function costReport(stats: { byFolder?: StatsBucket[]; costSeries?: StatsBucket[] }, usage: unknown, repositoryPath: string, since: string, now = Date.now()) {
  const cutoff = sinceTimestamp(since, now);
  const roleBuckets = new Map<string, { role: string; folders: string[]; metrics: Record<string, number> }>();
  for (const folder of stats.byFolder ?? []) {
    const role = roleForFolder(folder.folder ?? '', repositoryPath);
    const value = roleBuckets.get(role) ?? { role, folders: [], metrics: {} };
    if (folder.folder) value.folders.push(folder.folder);
    sumMetrics(value.metrics, folder);
    roleBuckets.set(role, value);
  }
  const byModel = new Map<string, { model: string; provider: string; requests: number; cost: number; unpricedRequests: number }>();
  const byDay = new Map<string, { day: string; requests: number; cost: number; unpricedRequests: number; models: Map<string, { model: string; provider: string; requests: number; cost: number }> }>();
  for (const row of stats.costSeries ?? []) {
    if (typeof row.timestamp !== 'number' || row.timestamp < cutoff) continue;
    const model = row.model ?? 'unknown';
    const provider = row.provider ?? 'unknown';
    const key = provider + '/' + model;
    const requests = row.requests ?? 0;
    const cost = row.cost ?? 0;
    const unpricedRequests = row.unpricedRequests ?? 0;
    const modelTotal = byModel.get(key) ?? { model, provider, requests: 0, cost: 0, unpricedRequests: 0 };
    modelTotal.requests += requests;
    modelTotal.cost += cost;
    modelTotal.unpricedRequests += unpricedRequests;
    byModel.set(key, modelTotal);
    const day = new Date(row.timestamp).toISOString().slice(0, 10);
    const dayTotal = byDay.get(day) ?? { day, requests: 0, cost: 0, unpricedRequests: 0, models: new Map() };
    dayTotal.requests += requests;
    dayTotal.cost += cost;
    dayTotal.unpricedRequests += unpricedRequests;
    const dailyModel = dayTotal.models.get(key) ?? { model, provider, requests: 0, cost: 0 };
    dailyModel.requests += requests;
    dailyModel.cost += cost;
    dayTotal.models.set(key, dailyModel);
    byDay.set(day, dayTotal);
  }
  return {
    since, sinceTimestamp: cutoff,
    rolePeriod: 'all-time folder totals (OMP does not expose a folder-by-day series)',
    byRole: [...roleBuckets.values()].sort((a, b) => a.role.localeCompare(b.role)),
    byModel: [...byModel.values()].sort((a, b) => (a.provider + a.model).localeCompare(b.provider + b.model)),
    byDay: [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)).map(day => ({
      ...day, models: [...day.models.values()].sort((a, b) => (a.provider + a.model).localeCompare(b.provider + b.model)),
    })),
    paseoUsage: usage,
  };
}

function statsFromContainer(root: string, container: string, args: string[], cwd?: string, environment?: Record<string, string>) {
  return containerExec(root, container, args, cwd, environment);
}

export function costs(root: string, since = '7d') {
  const container = containerName(root);
  const stats = parseJsonOutput(statsFromContainer(root, container, ['omp', 'stats', '--json'])) as {
    byFolder?: StatsBucket[]; costSeries?: StatsBucket[];
  };
  let usage: unknown;
  try {
    usage = parseJsonOutput(statsFromContainer(root, container, ['paseo', 'usage', '--json']));
  } catch (error) {
    usage = { error: errorText(error) };
  }
  const repositoryPath = triggerFile(root, 'sdd-dispatch').cwd;
  return costReport(stats, usage, repositoryPath, since);
}

type WatchRepository = { owner: string; name: string };
function watchRepository(root: string): WatchRepository {
  const data = JSON.parse(gh(root, 'repo', 'view', '--json', 'owner,name')) as { owner: { login: string }; name: string };
  return { owner: data.owner.login, name: data.name };
}

function readWatchSnapshot(root: string, repository: WatchRepository): WatchSnapshot {
  const query = `query($owner:String!,$name:String!){
    repository(owner:$owner,name:$name){
      defaultBranchRef{target{oid}}
      issues(states:OPEN,first:100){nodes{number labels(first:100){nodes{name}} comments(first:100){nodes{author{login}}}}}
      pullRequests(states:OPEN,first:100){nodes{number headRefOid isDraft labels(first:100){nodes{name}} comments(first:100){nodes{author{login}}}}}
    }
  }`;
  const response = JSON.parse(gh(root, 'api', 'graphql', '-F', `owner=${repository.owner}`, '-F', `name=${repository.name}`, '-f', `query=${query}`)) as {
    errors?: { message: string }[];
    data: { repository: {
      defaultBranchRef: { target: { oid: string } };
      issues: { nodes: {
        number: number; labels: { nodes: { name: string }[] };
        comments: { nodes: { author: { login: string } | null }[] };
      }[] };
      pullRequests: { nodes: {
        number: number; headRefOid: string; isDraft: boolean; labels: { nodes: { name: string }[] };
        comments: { nodes: { author: { login: string } | null }[] };
      }[] };
    } };
  };
  if (response.errors?.length) throw new Error(response.errors.map(error => error.message).join('; '));
  const data = response.data.repository;
  return {
    head: data.defaultBranchRef.target.oid,
    issues: data.issues.nodes.map(issue => ({
      number: issue.number, labels: issue.labels.nodes.map(label => label.name),
      comments: issue.comments.nodes.map(comment => ({ author: comment.author?.login ?? '' })),
    })),
    pulls: data.pullRequests.nodes.filter(pull => pull.labels.nodes.some(label => label.name === LABELS.factory))
      .map(pull => ({
        number: pull.number, headSha: pull.headRefOid, draft: pull.isDraft,
        labels: pull.labels.nodes.map(label => label.name),
        comments: pull.comments.nodes.map(comment => ({ author: comment.author?.login ?? '' })),
      })),
  };
}

function mainChangesFactoryFiles(root: string, from: string, to: string) {
  run('git', ['fetch', 'origin', 'main'], root);
  return run('git', ['diff', '--name-only', from, to], root).split(/\r?\n/)
    .some(file => file.startsWith('.sdd/') || file.startsWith('.paseo/'));
}

export function watch(root: string, noUpgrade = false): never {
  const repository = watchRepository(root);
  const config = readConfig(root);
  const container = containerName(root);
  const dispatchCwd = triggerFile(root, 'sdd-dispatch').cwd;
  let previous: WatchSnapshot | undefined;
  let previousFingerprint = '';
  let tickPending = false;
  let quietSince = 0;
  let lastTick = 0;
  let pendingMainDiff: { from: string; to: string } | undefined;
  let pendingUpgrade = false;

  const observe = (snapshot: WatchSnapshot) => {
    const fingerprint = watchFingerprint(snapshot, config.humans);
    if (previous && fingerprint !== previousFingerprint) {
      tickPending = true;
      quietSince = Date.now();
      if (snapshot.head !== previous.head) pendingMainDiff = { from: previous.head, to: snapshot.head };
      console.log(`watch: factory state changed at main ${snapshot.head.slice(0, 12)}`);
    }
    previous = snapshot;
    previousFingerprint = fingerprint;
  };

  while (true) {
    try {
      observe(readWatchSnapshot(root, repository));
      if (tickPending && Date.now() - quietSince < 20_000) {
        waitMs(20_000 - (Date.now() - quietSince));
        observe(readWatchSnapshot(root, repository));
      }
      if (pendingMainDiff) {
        const diff = pendingMainDiff;
        try {
          if (mainChangesFactoryFiles(root, diff.from, diff.to)) {
            if (noUpgrade) console.log('watch: main changed .sdd/ or .paseo/; run `node .sdd/factory.ts upgrade` on the host.');
            else pendingUpgrade = true;
          }
          pendingMainDiff = undefined;
        } catch (error) {
          console.error('watch: main diff failed; retrying next cycle: ' + errorText(error).slice(0, 500));
        }
      }
      if (pendingUpgrade && factoryIdle(root, container, dispatchCwd)) {
        console.log('watch: factory idle; upgrading the daemon.');
        if (upgrade(root) === 0) pendingUpgrade = false;
        else console.error('watch: upgrade failed; retrying next cycle.');
      }
      if (tickPending && Date.now() - quietSince >= 20_000 && Date.now() - lastTick >= 120_000) {
        try {
          console.log('watch: starting dispatcher tick.');
          show(tick(root));
          lastTick = Date.now();
          tickPending = false;
        } catch (error) {
          console.error('watch: tick failed; retrying next cycle: ' + errorText(error).slice(0, 500));
        }
      }
    } catch (error) {
      console.error('watch: ' + errorText(error).slice(0, 1000));
    }
    waitMs(60_000);
  }
}

export type SddUpdateDecision = 'up-to-date' | 'update';
export function sddUpdateDecision(installed: string | undefined, target: string, explicitRef = false): SddUpdateDecision {
  return !explicitRef && installed !== undefined
    && installed.replace(/^v/i, '') === target.replace(/^v/i, '') ? 'up-to-date' : 'update';
}

export function buildSddUpdateBody(repository: string, tag: string, output: string) {
  const release = `https://github.com/${repository}/releases/tag/${encodeURIComponent(tag)}`;
  return `Updates SpecDrivenApproach to ${tag}.

Release notes: ${release}

#### Update output
\`\`\`text
${output.trim()}
\`\`\`

After merging, \`watch\` (or \`node .sdd/factory.ts upgrade\`) deploys it.
`;
}

export function sddUpdate(root: string, args: string[]): number {
  const refAt = args.indexOf('--ref');
  const fromAt = args.indexOf('--from');
  const repository = fromAt >= 0 ? args[fromAt + 1] : 'Kyziur/SpecDrivenApproach';
  const explicitRef = refAt >= 0;
  const dryRun = args.includes('--dry-run');
  if (!repository || !/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('--from must be owner/repository');
  let tag = refAt >= 0 ? args[refAt + 1] : '';
  if (refAt >= 0 && !tag) throw new Error('--ref requires a release tag');
  if (!explicitRef) {
    step(`Find latest release of ${repository}`);
    const release = JSON.parse(gh(root, 'release', 'view', '--repo', repository, '--json', 'tagName')) as { tagName: string };
    tag = release.tagName;
  }
  if (!/^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)) throw new Error(`unsupported release tag: ${tag}`);
  const manifestPath = join(root, '.sdd/install-manifest.json');
  let installed: string | undefined;
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { sdaVersion?: unknown };
    if (typeof manifest.sdaVersion === 'string') installed = manifest.sdaVersion;
  } catch {
    // Older installs did not record the installed release.
  }
  if (sddUpdateDecision(installed, tag, explicitRef) === 'up-to-date') {
    console.log(`SpecDrivenApproach ${tag} is up to date.`);
    return 0;
  }

  const releaseDir = mkdtempSync(join(tmpdir(), 'sdd-update-release-'));
  let worktreeParent = '';
  let worktree = '';
  let worktreeAdded = false;
  let keepWorktree = false;
  let branch = '';
  try {
    step(`Download ${repository}@${tag}`);
    const tarball = execFileSync('gh', ['api', `repos/${repository}/tarball/${tag}`], {
      cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, maxBuffer: 128 * 1024 * 1024,
    });
    const archivePath = join(releaseDir, 'release.tar.gz');
    writeFileSync(archivePath, tarball);
    execFileSync('tar', ['-xzf', archivePath, '-C', releaseDir, '--strip-components=1'], {
      cwd: root, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
    });

    step('Fetch product origin/main');
    show(run('git', ['fetch'], root));
    branch = `sdd/update-${tag}`;
    const remoteBranch = run('git', ['ls-remote', '--heads', 'origin', `refs/heads/${branch}`], root).trim();
    const currentRepo = JSON.parse(gh(root, 'repo', 'view', '--json', 'owner,name')) as { owner: { login: string } };
    if (remoteBranch) {
      const open = JSON.parse(gh(root, 'pr', 'list', '--state', 'open', '--head', `${currentRepo.owner.login}:${branch}`, '--json', 'url')) as { url: string }[];
      if (open.length) {
        for (const pr of open) console.log(pr.url);
        throw new Error(`${branch} already has an open pull request`);
      }
      throw new Error(`${branch} already exists on origin without an open pull request`);
    }

    worktreeParent = mkdtempSync(join(tmpdir(), 'sdd-update-worktree-'));
    worktree = join(worktreeParent, 'checkout');
    step(`Create ${branch} from origin/main`);
    run('git', ['worktree', 'add', '-b', branch, worktree, 'origin/main'], root);
    worktreeAdded = true;

    step(`Install SpecDrivenApproach ${tag}`);
    const output = run(process.execPath, [join(releaseDir, 'bin/sdd.mjs'), 'update', worktree], root, 15 * 60_000);
    show(output);
    step('Install product SDD dependencies');
    show(runNpm(['ci', '--prefix', '.sdd'], worktree, 15 * 60_000));
    step('Validate product specifications');
    show(run(process.execPath, ['.sdd/sdd.ts', 'validate'], worktree, 15 * 60_000));
    if (!run('git', ['status', '--porcelain', '--untracked-files=normal'], worktree).trim()) {
      console.log('No product files changed by the update.');
      return 0;
    }

    step('Commit the update');
    run('git', ['add', '--all'], worktree);
    show(run('git', ['commit', '-m', `chore(sdd): update SDD to ${tag}`], worktree));
    const title = `chore(sdd): update SDD to ${tag}`;
    const body = buildSddUpdateBody(repository, tag, output);
    if (dryRun) {
      console.log('Dry run: push and pull request creation skipped.');
      console.log(`Worktree retained: ${worktree}`);
      console.log('Pull request body:\n' + body);
      keepWorktree = true;
      return 0;
    }
    step('Push update branch');
    show(run('git', ['push', '--set-upstream', 'origin', branch], worktree, 15 * 60_000));
    step('Open the update pull request');
    const url = gh(worktree, 'pr', 'create', '--base', 'main', '--title', title, '--body', body).trim();
    console.log(url);
    return 0;
  } finally {
    rmSync(releaseDir, { recursive: true, force: true });
    if (worktreeParent && !keepWorktree) {
      if (worktreeAdded) {
        try {
          run('git', ['worktree', 'remove', '--force', worktree], root);
          run('git', ['branch', '-D', branch], root);
        } catch (error) {
          console.error('sdd-update: could not remove temporary worktree: ' + errorText(error).slice(0, 500));
        }
      }
      rmSync(worktreeParent, { recursive: true, force: true });
    }
  }
}

const USAGE = `factory COMMAND (run from the product root)

  dispatch [--dry-run]   one dispatcher tick: merge, review, fix, retry, start, plan (docs/factory.md)
  tick [--here]          start the product's dispatcher trigger in Hub now: on the computer running the factory
                         daemon, or --here inside its container (factory runs do this when they end)
  upgrade [--force]      rebuild/restart the daemon from origin/main and deploy triggers
  doctor [--tests]       check factory setup; optionally run sdd check in the container
  watch [--no-upgrade]   poll GitHub for changes and tick the dispatcher
  costs [--since 7d]     report OMP costs by role, model and day as JSON
  sdd-update [--ref T] [--from O/R] [--dry-run]  open a manual SDD update pull request
  status                 work items and factory pull requests as JSON
  unplanned              work main owes that no open issue names yet, and free planning slots
  decisions [--since 7d] show merged spec decisions and open items waiting for a person
  labels                 create or update the factory labels on GitHub
  profiles [--config P]  merge .paseo/profiles.json into the Paseo daemon config`;

export function main(argv = process.argv.slice(2)) {
  const root = resolve('.');
  const [command, ...rest] = argv;
  try {
    if (command === 'dispatch') {
      const config = readConfig(root);
      const actions = plan(gather(root, new Date(), config.plan === 'auto'), config);
      if (rest.includes('--dry-run')) {
        console.log(JSON.stringify(actions, null, 2));
        return 0;
      }
      if (!actions.length) console.log('Nothing to do.');
      const { failures, merged } = apply(root, actions, line => console.log(line));
      // A merge closes issues and moves main: dependents may start and the planner may have new work. Nothing else
      // would tick until the schedule, so start the next tick now.
      if (merged) {
        try {
          tick(root, true);
          console.log('ok   tick after ' + merged + ' merge(s)');
        } catch (error) {
          console.log('FAIL tick after merge: ' + errorText(error).slice(0, 500));
        }
      }
      return failures ? 1 : 0;
    }
    if (command === 'upgrade') return upgrade(root, rest.includes('--force'));
    if (command === 'doctor') {
      const result = doctor(root, rest.includes('--tests'));
      console.log(JSON.stringify(result, null, 2));
      return result.ok ? 0 : 1;
    }
    if (command === 'watch') return watch(root, rest.includes('--no-upgrade'));
    if (command === 'costs') {
      const at = rest.indexOf('--since');
      console.log(JSON.stringify(costs(root, at >= 0 ? rest[at + 1] : '7d'), null, 2));
      return 0;
    }
    if (command === 'sdd-update') return sddUpdate(root, rest);
    if (command === 'status') {
      const config = readConfig(root);
      const state = gather(root, new Date(), config.plan === 'auto');
      const todo = state.work && unplanned(state.issues, state.work, config.max_slice_criteria, state.pulls);
      console.log(JSON.stringify({
        issues: state.issues.filter(i => i.labels.some(l => l.startsWith('sdd:'))).map(i => ({ number: i.number, labels: i.labels })),
        pulls: state.pulls.map(p => ({ number: p.number, issue: closedIssue(p.body), labels: p.labels, checks: p.checks, head: p.headSha.slice(0, 12) })),
        ...(todo ? { unplanned: { changes: todo.changes.length, requirements: todo.requirements.length, slots: planSlots(state, config) } } : {}),
        plan: plan(state, config),
      }, null, 2));
      return 0;
    }
    if (command === 'unplanned') {
      const config = readConfig(root);
      const state = gather(root, new Date(), true);
      console.log(JSON.stringify({
        slots: planSlots(state, config),
        ...unplanned(state.issues, state.work!, config.max_slice_criteria, state.pulls),
      }));
      return 0;
    }
    if (command === 'decisions') {
      const at = rest.indexOf('--since');
      console.log(JSON.stringify(decisions(root, at >= 0 ? rest[at + 1] : '7d'), null, 2));
      return 0;
    }
    if (command === 'tick') {
      process.stdout.write(tick(root, rest.includes('--here')));
      return 0;
    }
    if (command === 'labels') {
      for (const [name, [color, description]] of Object.entries(LABEL_INFO)) {
        gh(root, 'label', 'create', name, '--color', color, '--description', description, '--force');
      }
      console.log('Labels ready: ' + Object.keys(LABEL_INFO).join(', '));
      return 0;
    }
    if (command === 'profiles') {
      const at = rest.indexOf('--config');
      const home = process.env.PASEO_HOME ?? join(homedir(), '.paseo');
      console.log(JSON.stringify(syncProfiles(root, at >= 0 ? resolve(rest[at + 1]) : join(home, 'config.json'))));
      return 0;
    }
    console.log(USAGE);
    return command ? 1 : 0;
  } catch (error) {
    console.error('factory: ' + errorText(error).slice(0, 4000));
    return 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main();
}

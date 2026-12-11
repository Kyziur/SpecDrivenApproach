#!/usr/bin/env node
/**
 * Agent factory dispatcher. Reads issues and factory pull requests with `gh`, decides deterministically,
 * then merges, labels and starts Paseo Hub runs. All state lives on GitHub (see docs/factory.md).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Config = {
  version: 1;
  max_parallel: number;
  max_review_rounds: number;
  stale_hours: number;
  /** Minutes a started issue may go without a factory pull request before its developer run is started again. */
  start_minutes: number;
  /** Developer runs started again for one issue or draft before it is handed to a person. */
  max_retries: number;
  merge: 'auto' | 'human';
  humans: string[];
  /** `auto`: the dispatcher starts the planner when main owes work and the queue is short. */
  plan: 'off' | 'auto';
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
  /** Drafts only: when a person last removed `sdd:needs-human`; retries before it no longer count. */
  resetAt?: string;
};
export type Issue = {
  number: number; labels: string[]; body: string; updatedAt: string;
  /** Started issues without a pull request only: their comments, and when `sdd:in-progress` was last added. */
  comments?: Comment[]; resetAt?: string;
};
/** Output of `sdd gaps` on main: active changes, and requirements whose automated criteria no test names yet. */
export type Work = {
  testsConfigured: boolean;
  changes: { change: string; criteria: string[] }[];
  requirements: { id: string; title: string; capability: string; criteria: string[] }[];
};
/** `issues` are all open issues; `work` and `head` (main's commit) are gathered only when planning is on. */
export type State = { issues: Issue[]; pulls: Pull[]; closed: Set<number>; now: Date; work?: Work; head?: string };
export type Action =
  | { kind: 'merge'; pr: number; reason: string }
  | { kind: 'run'; trigger: string; inputs: Record<string, number>; key: string; reason: string }
  | { kind: 'label'; target: 'issue' | 'pr'; number: number; add: string[]; remove: string[]; reason: string }
  | { kind: 'comment'; target: 'issue' | 'pr'; number: number; body: string };

export const LABELS = {
  ready: 'sdd:ready', inProgress: 'sdd:in-progress', factory: 'sdd:factory',
  approved: 'sdd:approved', changes: 'sdd:changes-requested', human: 'sdd:needs-human',
} as const;
const LABEL_INFO: Record<string, [string, string]> = {
  [LABELS.ready]: ['0e8a16', 'Factory: start this issue when its dependencies are closed'],
  [LABELS.inProgress]: ['1d76db', 'Factory: a developer run was started'],
  [LABELS.factory]: ['5319e7', 'Factory: pull request made by the factory'],
  [LABELS.approved]: ['0e8a16', 'Factory: reviewer approved the head commit'],
  [LABELS.changes]: ['d93f0b', 'Factory: reviewer requested changes on the head commit'],
  [LABELS.human]: ['b60205', 'Factory stopped: read the last comment, remove the label to continue'],
};

const REVIEW = /<!--\s*sdd-review\s+sha=([0-9a-f]{40})\s+verdict=(approve|changes)\s*-->/;
const FIXED = /<!--\s*sdd-fix\s+for=([0-9a-f]{40})\s*-->/;
const RETRY = /<!--\s*sdd-retry\s*-->/;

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
  return {
    version: 1, merge: data.merge, humans: data.humans, plan: planning,
    max_parallel: positive(data.max_parallel, 'max_parallel'),
    max_review_rounds: positive(data.max_review_rounds, 'max_review_rounds'),
    stale_hours: positive(data.stale_hours, 'stale_hours'),
    start_minutes: positive(data.start_minutes ?? 30, 'start_minutes'),
    max_retries: retries,
    triggers: {
      deliver: triggerFile(root, 'sdd-deliver').name, review: triggerFile(root, 'sdd-review').name,
      ...(planning === 'auto' ? { plan: triggerFile(root, 'sdd-plan').name } : {}),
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

/** Work on main that no open issue names yet, whatever the issue's labels. */
export function unplanned(issues: Issue[], work: Work) {
  const changes = new Set(issues.map(i => changeOf(i.body)));
  const claimed = new Set(issues.flatMap(i => criteriaOf(i.body)));
  return {
    changes: work.changes.filter(c => !changes.has(c.change)),
    requirements: work.requirements.map(r => ({ ...r, criteria: r.criteria.filter(id => !claimed.has(id)) })).filter(r => r.criteria.length),
  };
}

/** Rolling-wave planning: keep about two issues per developer slot queued, no more. */
export function planSlots(state: State, config: Config): number {
  const queued = state.issues.filter(i => (i.labels.includes(LABELS.ready) || i.labels.includes(LABELS.inProgress)) && !i.labels.includes(LABELS.human));
  return Math.max(0, 2 * config.max_parallel - queued.length);
}

/** The issue a pull request closes (`Closes #N`, `Fixes #N` or `Resolves #N`). */
export function closedIssue(body: string): number | undefined {
  const match = body.match(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/i);
  return match ? Number(match[1]) : undefined;
}

type Marker = { sha: string; verdict: 'approve' | 'changes'; at: string };
/** Review markers written by the pull request author (the factory bot) or a listed human, oldest first. */
function markers(pull: Pull, config: Config): Marker[] {
  return pull.comments
    .filter(c => c.author === pull.author || config.humans.includes(c.author))
    .flatMap(c => {
      const m = c.body.match(REVIEW);
      return m ? [{ sha: m[1], verdict: m[2] as Marker['verdict'], at: c.createdAt }] : [];
    });
}

export function plan(state: State, config: Config): Action[] {
  const actions: Action[] = [];
  // Hub starts one run per delivery key. Pull request keys also carry a stale_hours window, so a run that died
  // without leaving its marker is retried in the next window instead of never.
  const window = Math.floor(state.now.getTime() / (config.stale_hours * 3_600_000));
  const key = (...parts: (string | number)[]) => [...parts, window].join('-');
  const short = (sha: string) => sha.slice(0, 12);
  /**
   * Start the developer again on work whose run left nothing behind (Hub failed it, or it died), at most
   * `max_retries` times since the person last (re)started it; then hand it to a person. The `sdd-retry` comment
   * counts the attempts and, by updating the item, restarts its idle clock.
   */
  const retry = (target: 'issue' | 'pr', number: number, inputs: { issue: number; pr: number },
    comments: Comment[], resetAt: string | undefined, why: string) => {
    const done = comments.filter(c => RETRY.test(c.body) && (!resetAt || c.createdAt > resetAt)).length;
    if (done < config.max_retries) {
      actions.push({ kind: 'run', trigger: config.triggers.deliver, inputs,
        key: ['retry', target, number, resetAt ? Date.parse(resetAt) : 0, done + 1].join('-'),
        reason: `#${number}: ${why}, retry ${done + 1} of ${config.max_retries}` });
      actions.push({ kind: 'comment', target, number,
        body: `<!-- sdd-retry -->\nThe developer run ${why}. Starting it again (retry ${done + 1} of ${config.max_retries}).` });
      return;
    }
    actions.push({ kind: 'label', target, number, add: [LABELS.human], remove: target === 'issue' ? [LABELS.inProgress] : [],
      reason: `#${number}: ${why} after ${done} retries` });
    actions.push({ kind: 'comment', target, number,
      body: `The developer run ${why}, also after ${done} retries. Check the runs in Hub, fix the cause, then remove \`sdd:needs-human\``
        + (target === 'issue' ? ' and add `sdd:ready` to start it again.' : ' to let the factory continue.') });
  };

  for (const pull of state.pulls) {
    if (pull.labels.includes(LABELS.human)) continue;
    const issue = closedIssue(pull.body) ?? 0;
    if (pull.draft) {
      // The developer opens a draft when it starts and marks it ready when done: a draft that has not moved for
      // stale_hours lost its run.
      const idle = (state.now.getTime() - Date.parse(pull.updatedAt)) / 3_600_000;
      if (idle >= config.stale_hours) {
        retry('pr', pull.number, { issue, pr: pull.number }, pull.comments, pull.resetAt, `made no progress for ${Math.floor(idle)} h`);
      }
      continue;
    }
    const all = markers(pull, config);
    const head = all.filter(m => m.sha === pull.headSha).at(-1);
    const pending = pull.comments.filter(c => config.humans.includes(c.author) && /@sdd\b/i.test(c.body)
      && !pull.comments.some(r => r.author === pull.author && r.createdAt > c.createdAt));

    if (pending.length) {
      const last = pending.at(-1)!;
      actions.push({ kind: 'run', trigger: config.triggers.deliver, inputs: { issue, pr: pull.number },
        key: key('comment', pull.number, last.id), reason: `#${pull.number}: request from ${last.author}` });
      continue;
    }
    // A head that cannot merge as it is (conflict, or behind a base that requires up-to-date branches) would be
    // reviewed in vain: the developer rebases first, and the new head gets the review.
    if (pull.mergeable === 'conflict' || pull.mergeable === 'behind') {
      actions.push({ kind: 'run', trigger: config.triggers.deliver, inputs: { issue, pr: pull.number },
        key: key('rebase', pull.number, short(pull.headSha)), reason: `#${pull.number}: ${pull.mergeable === 'conflict' ? 'conflicts with' : 'is behind'} the base branch` });
      continue;
    }
    if (!head) {
      actions.push({ kind: 'run', trigger: config.triggers.review, inputs: { issue, pr: pull.number },
        key: key('review', pull.number, short(pull.headSha)), reason: `#${pull.number}: head ${short(pull.headSha)} not reviewed` });
      continue;
    }
    if (head.verdict === 'approve') {
      if (config.merge === 'auto' && pull.checks === 'pass' && pull.mergeable === 'clean') {
        actions.push({ kind: 'merge', pr: pull.number, reason: `#${pull.number}: approved, checks passed` });
        // The merge closes the issue; drop its work label so closed issues do not look busy.
        if (issue) actions.push({ kind: 'label', target: 'issue', number: issue, add: [], remove: [LABELS.inProgress], reason: `#${issue}: delivered` });
      } else if (pull.checks === 'fail') {
        actions.push({ kind: 'label', target: 'pr', number: pull.number, add: [LABELS.human], remove: [],
          reason: `#${pull.number}: approved but checks failed` });
        actions.push({ kind: 'comment', target: 'pr', number: pull.number,
          body: 'The reviewer approved this commit but required checks failed. Fix the checks or comment `@sdd` with instructions, then remove `sdd:needs-human`.' });
      }
      continue;
    }
    // The developer answered this review without new commits (e.g. disputes a finding): review the same commit again.
    const answer = pull.comments.filter(c => c.author === pull.author && c.body.match(FIXED)?.[1] === pull.headSha).at(-1);
    if (answer && answer.createdAt > head.at) {
      actions.push({ kind: 'run', trigger: config.triggers.review, inputs: { issue, pr: pull.number },
        key: key('review', pull.number, short(pull.headSha), answer.id), reason: `#${pull.number}: developer answered the review` });
      continue;
    }
    const rounds = all.filter(m => m.verdict === 'changes').length;
    if (rounds > config.max_review_rounds) {
      actions.push({ kind: 'label', target: 'pr', number: pull.number, add: [LABELS.human], remove: [],
        reason: `#${pull.number}: ${rounds} change requests` });
      actions.push({ kind: 'comment', target: 'pr', number: pull.number,
        body: `The factory stopped after ${rounds} change requests. Decide how to proceed (comment \`@sdd\` with instructions), then remove \`sdd:needs-human\`.` });
      continue;
    }
    actions.push({ kind: 'run', trigger: config.triggers.deliver, inputs: { issue, pr: pull.number },
      key: key('fix', pull.number, short(pull.headSha), rounds), reason: `#${pull.number}: changes requested on ${short(pull.headSha)}` });
  }

  const linked = new Set(state.pulls.map(p => closedIssue(p.body)).filter((n): n is number => n !== undefined));
  const open = new Set(state.issues.map(i => i.number));
  // An issue stopped for a person no longer holds a slot.
  const busy = state.issues.filter(i => i.labels.includes(LABELS.inProgress) && !i.labels.includes(LABELS.human));
  for (const issue of busy) {
    // The developer opens a draft pull request right after it starts; none after start_minutes means the run
    // never started or died.
    const idle = (state.now.getTime() - Date.parse(issue.updatedAt)) / 3_600_000;
    if (!linked.has(issue.number) && idle * 60 >= config.start_minutes) {
      retry('issue', issue.number, { issue: issue.number, pr: 0 }, issue.comments ?? [], issue.resetAt,
        `opened no pull request within ${Math.floor(idle * 60)} min`);
    }
  }

  let slots = config.max_parallel - busy.length;
  const ready = state.issues
    .filter(i => i.labels.includes(LABELS.ready) && !i.labels.includes(LABELS.inProgress) && !i.labels.includes(LABELS.human))
    .sort((a, b) => a.number - b.number);
  for (const issue of ready) {
    if (slots <= 0) break;
    const waiting = dependencies(issue.body).filter(d => open.has(d) || !state.closed.has(d));
    if (waiting.length) continue;
    slots--;
    actions.push({ kind: 'run', trigger: config.triggers.deliver, inputs: { issue: issue.number, pr: 0 },
      key: `deliver-${issue.number}-${Date.parse(issue.updatedAt)}`, reason: `#${issue.number}: ready` });
    actions.push({ kind: 'label', target: 'issue', number: issue.number, add: [LABELS.inProgress], remove: [LABELS.ready],
      reason: `#${issue.number}: started` });
  }

  // Plan: main owes work no open issue names, and the queue is short. One planner per main commit; a planner
  // that died is retried in the next stale_hours window.
  if (config.plan === 'auto' && config.triggers.plan && state.work?.testsConfigured && state.head) {
    const room = planSlots(state, config);
    const todo = unplanned(state.issues, state.work);
    const owed = todo.changes.length + todo.requirements.length;
    if (room > 0 && owed) {
      actions.push({ kind: 'run', trigger: config.triggers.plan, inputs: { slots: room }, key: key('plan', short(state.head)),
        reason: `main ${short(state.head)}: ${todo.changes.length} changes and ${todo.requirements.length} requirements without an issue` });
    }
  }
  return actions;
}

/* ---------- GitHub and Hub I/O ---------- */

function run(command: string, args: string[], cwd: string): string {
  return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
}
const gh = (cwd: string, ...args: string[]) => run('gh', args, cwd);

/** A failed command's stderr (gh and paseo explain failures there), else the error message. */
function errorText(error: unknown): string {
  const stderr = error && typeof error === 'object' && 'stderr' in error ? String(error.stderr ?? '') : '';
  return (stderr || (error instanceof Error ? error.message : String(error))).trim();
}

type RestComment = { node_id: string; user: { login: string } | null; body: string | null; created_at: string };
type RestEvent = { event?: string; label?: { name: string }; created_at?: string };
type GhCheck = { status?: string; conclusion?: string; state?: string };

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
    '--json', 'number,labels,body,updatedAt')) as { number: number; labels: { name: string }[]; body: string; updatedAt: string }[];
  const issues = new Map<number, Issue>(list.map(i => [i.number, { number: i.number, labels: i.labels.map(l => l.name), body: i.body, updatedAt: i.updatedAt }]));
  // Comments come from the REST API, which names an App's bot `<slug>[bot]`: no person can take that login,
  // so a review marker cannot be forged by a user who registers the App's slug as a username.
  const comments = (n: number): Comment[] => (JSON.parse(gh(cwd, 'api', `repos/{owner}/{repo}/issues/${n}/comments`, '--paginate', '--slurp')) as RestComment[][])
    .flat().map(c => ({ id: c.node_id, author: c.user?.login ?? '', body: c.body ?? '', createdAt: c.created_at }));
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
      ...(p.isDraft ? { resetAt: lastLabelEvent(p.number, 'unlabeled', LABELS.human) } : {}),
    };
  });
  // Started issues without a pull request: the dispatcher retries their run, counting its own comments since
  // the issue was last started.
  const linked = new Set(pulls.map(p => closedIssue(p.body)));
  for (const issue of issues.values()) {
    if (!issue.labels.includes(LABELS.inProgress) || issue.labels.includes(LABELS.human) || linked.has(issue.number)) continue;
    issue.comments = comments(issue.number);
    issue.resetAt = lastLabelEvent(issue.number, 'labeled', LABELS.inProgress);
  }
  const closed = new Set<number>();
  const ready = [...issues.values()].filter(i => i.labels.includes(LABELS.ready));
  for (const n of new Set(ready.flatMap(i => dependencies(i.body)))) {
    if (issues.has(n)) continue;
    const { state: issueState } = JSON.parse(gh(cwd, 'issue', 'view', String(n), '--json', 'state')) as { state: string };
    if (issueState === 'CLOSED') closed.add(n);
  }
  const state: State = { issues: [...issues.values()], pulls, closed, now };
  if (work) {
    state.work = JSON.parse(run(process.execPath, [join(cwd, '.sdd/sdd.ts'), 'gaps'], cwd)) as Work;
    state.head = run('git', ['rev-parse', 'HEAD'], cwd).trim();
  }
  return state;
}

/** Perform the actions; count failures and merges (a merge changes main, so the caller ticks again). */
export function apply(cwd: string, actions: Action[], log: (line: string) => void) {
  let failures = 0;
  let merged = 0;
  for (const action of actions) {
    try {
      if (action.kind === 'merge') gh(cwd, 'pr', 'merge', String(action.pr), '--squash', '--delete-branch');
      else if (action.kind === 'run') {
        const inputs = Object.entries(action.inputs).flatMap(([k, v]) => ['-i', `${k}=${v}`]);
        run('paseo', ['hub', 'run', action.trigger, ...inputs, '--delivery-key', action.trigger + '-' + action.key, '--json'], cwd);
      } else if (action.kind === 'label') {
        gh(cwd, action.target, 'edit', String(action.number),
          ...action.add.flatMap(l => ['--add-label', l]), ...action.remove.flatMap(l => ['--remove-label', l]));
      } else gh(cwd, action.target, 'comment', String(action.number), '--body', action.body);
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

const USAGE = `factory COMMAND (run from the product root)

  dispatch [--dry-run]   one dispatcher tick: merge, review, fix, retry, start, plan (docs/factory.md)
  tick [--here]          start the product's dispatcher trigger in Hub now: on the computer running the factory
                         daemon, or --here inside its container (factory runs do this when they end)
  status                 work items and factory pull requests as JSON
  unplanned              work main owes that no open issue names yet, and free planning slots, as JSON
  labels                 create or update the factory labels on GitHub
  profiles [--config P]  merge .paseo/profiles.json into the Paseo daemon config (default ~/.paseo/config.json)`;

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
    if (command === 'status') {
      const config = readConfig(root);
      const state = gather(root, new Date(), config.plan === 'auto');
      const todo = state.work && unplanned(state.issues, state.work);
      console.log(JSON.stringify({
        issues: state.issues.filter(i => i.labels.some(l => l.startsWith('sdd:'))).map(i => ({ number: i.number, labels: i.labels })),
        pulls: state.pulls.map(p => ({ number: p.number, issue: closedIssue(p.body), labels: p.labels, checks: p.checks, head: p.headSha.slice(0, 12) })),
        ...(todo ? { unplanned: { changes: todo.changes.length, requirements: todo.requirements.length, slots: planSlots(state, config) } } : {}),
        plan: plan(state, config),
      }, null, 2));
      return 0;
    }
    if (command === 'unplanned') {
      const state = gather(root, new Date(), true);
      console.log(JSON.stringify({ slots: planSlots(state, readConfig(root)), ...unplanned(state.issues, state.work!) }));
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

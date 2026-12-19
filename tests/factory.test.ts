import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  blockedOf, buildSddUpdateBody, changeOf, checksOf, closedIssue, costReport, criteriaOf, dependencies,
  imageState, LABELS, plan, planSlots, readConfig, roleForFolder, sddUpdateDecision, unplanned, watchFingerprint, upgradeDecision,
} from '../template/.sdd/factory.ts';
import type { Action, Comment, Config, Issue, Pull, State, WatchSnapshot, Work } from '../template/.sdd/factory.ts';

const BOT = 'factory-bot';
const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const IMAGE_NOTICE_BODY = 'Run `node .sdd/factory.ts upgrade` on the host to rebuild the factory daemon image.';
const config: Config = {
  version: 1, max_parallel: 2, max_review_rounds: 2, stale_hours: 6, start_minutes: 30, max_retries: 2, max_continuations: 2,
  merge: 'auto', humans: ['owner'], plan: 'off', autonomy: { structure: 'auto', completion: 'auto' }, max_slice_criteria: 10,
  triggers: { deliver: 'sdd-deliver', review: 'sdd-review', plan: 'sdd-plan' },
};
const now = new Date('2026-12-06T12:00:00Z');
let ids = 0;
const comment = (author: string, body: string, createdAt: string): Comment => ({ id: 'c' + ++ids, author, body, createdAt });
const review = (
  sha: string, verdict: 'approve' | 'changes', at: string, author = BOT,
  decisionClass?: 'structure' | 'completion' | 'rule',
) => comment(author,
  `<!-- sdd-review sha=${sha} verdict=${verdict}${decisionClass ? ` class=${decisionClass}` : ''} -->\nVerdict`, at);
const pull = (over: Partial<Pull> = {}): Pull => ({
  number: 10, author: BOT, headSha: HEAD, draft: false, updatedAt: '2026-12-06T11:00:00Z', mergeable: 'clean', labels: [LABELS.factory],
  body: 'Closes #3\nChange: raise-loan-limit', comments: [], checks: 'pass', ...over,
});
const specPull = (over: Partial<Pull> = {}): Pull => pull({
  labels: [LABELS.factory, LABELS.spec], body: 'Closes #3\nSpec change: structure', ...over,
});
const issue = (number: number, labels: string[], body = '', updatedAt = '2026-12-06T11:00:00Z', title = ''): Issue =>
  ({ number, title, labels, body, updatedAt });
const state = (over: Partial<State> = {}): State => ({ issues: [], pulls: [], closed: new Set(), now, image: 'unknown', ...over });
const runs = (actions: Action[]) => actions.filter(a => a.kind === 'run').map(a => a.kind === 'run' ? `${a.trigger} ${JSON.stringify(a.inputs)}` : '');

test('parses work-item links from issue and pull request bodies', () => {
  assert.deepEqual(dependencies('Change: x\nDepends on: #12, #14\n'), [12, 14]);
  assert.deepEqual(dependencies('No dependencies'), []);
  assert.equal(closedIssue('Some text\n\nCloses #42'), 42);
  assert.equal(closedIssue('fixes #7'), 7);
  assert.equal(closedIssue('Refs #7'), undefined);
});

test('ready issues start in order once their dependencies are closed, within max_parallel', () => {
  const actions = plan(state({
    issues: [
      issue(5, [LABELS.ready], 'Depends on: #4'),
      issue(6, [LABELS.ready], 'Depends on: #2'),
      issue(7, [LABELS.ready]),
      issue(8, [LABELS.ready]),
      issue(9, [LABELS.inProgress], '', '2026-12-06T11:50:00Z'),
      issue(4, [LABELS.inProgress], '', '2026-12-06T11:50:00Z'),
    ],
    closed: new Set([2]),
  }), { ...config, max_parallel: 3 });
  assert.deepEqual(runs(actions), ['sdd-deliver {"issue":6,"pr":0}']);
  assert.deepEqual(actions.find(a => a.kind === 'label'), {
    kind: 'label', target: 'issue', number: 6, add: [LABELS.inProgress], remove: [LABELS.ready], reason: '#6: started',
  });
});

test('a new head commit gets a review; delivery keys are stable between ticks', () => {
  const first = plan(state({ pulls: [pull({ comments: [review(OLD, 'changes', '2026-12-06T10:00:00Z')] })] }), config);
  assert.deepEqual(runs(first), ['sdd-review {"issue":3,"pr":10}']);
  const again = plan(state({ pulls: [pull({ comments: [review(OLD, 'changes', '2026-12-06T10:00:00Z')] })], now: new Date('2026-12-06T12:10:00Z') }), config);
  assert.equal(first[0].kind === 'run' && first[0].key, again[0].kind === 'run' && again[0].key);
});

test('markers from people outside the factory do not count as reviews', () => {
  const actions = plan(state({ pulls: [pull({ comments: [review(HEAD, 'approve', '2026-12-06T11:00:00Z', 'stranger')] })] }), config);
  assert.deepEqual(runs(actions), ['sdd-review {"issue":3,"pr":10}']);
});

test('requested changes go back to the developer, an answer without commits goes back to the reviewer', () => {
  const requested = review(HEAD, 'changes', '2026-12-06T11:00:00Z');
  assert.deepEqual(runs(plan(state({ pulls: [pull({ comments: [requested] })] }), config)), ['sdd-deliver {"issue":3,"pr":10}']);
  const answered = comment(BOT, `<!-- sdd-fix for=${HEAD} -->\nThe finding is wrong because…`, '2026-12-06T11:30:00Z');
  assert.deepEqual(runs(plan(state({ pulls: [pull({ comments: [requested, answered] })] }), config)), ['sdd-review {"issue":3,"pr":10}']);
});

test('a run that ended without effect is retried under the next key, then handed to a person', () => {
  const requested = review(HEAD, 'changes', '2026-12-06T11:00:00Z');
  const fixRun = (comments: Comment[]) => {
    const run = plan(state({ pulls: [pull({ comments: [requested, ...comments] })] }), config).find(a => a.kind === 'run');
    assert.ok(run?.kind === 'run');
    return run;
  };
  const retryNotice = (at: string) => comment(BOT, '<!-- sdd-retry -->\nThe developer run ended without effect.', at);

  // Hub answers the first key with an ended run: its fallback starts retry 1 under a new key and says so.
  const first = fixRun([]);
  const [retryRun, notice] = first.fallback ?? [];
  assert.ok(retryRun?.kind === 'run' && retryRun.key !== first.key);
  assert.deepEqual(runs([retryRun]), ['sdd-deliver {"issue":3,"pr":10}']);
  assert.match(notice?.kind === 'comment' ? notice.body : '', /^<!-- sdd-retry -->\nThe developer run ended without effect/);

  // While retry 1 runs, the dispatcher asks for its key, so it starts nothing twice; its fallback is retry 2.
  const second = fixRun([retryNotice('2026-12-06T11:10:00Z')]);
  assert.equal(second.key, retryRun.kind === 'run' && retryRun.key);
  assert.ok(second.fallback?.[0]?.kind === 'run' && second.fallback[0].key !== second.key);

  // After max_retries runs without effect in a row, the fallback hands the pull request to a person.
  const last = fixRun([retryNotice('2026-12-06T11:10:00Z'), retryNotice('2026-12-06T11:20:00Z')]);
  assert.deepEqual(runs(last.fallback ?? []), []);
  assert.ok(last.fallback?.some(a => a.kind === 'label' && a.add.includes(LABELS.human)));
  const handed = last.fallback?.find(a => a.kind === 'comment');
  assert.match(handed?.kind === 'comment' ? handed.body : '', /^<!-- sdd-stop kind=runs -->\n\*\*Needs you: the developer run keeps failing/);

  // Any other factory comment in between (a run that did something) restarts the count.
  const progressed = fixRun([retryNotice('2026-12-06T11:10:00Z'), comment(BOT, 'Pushed part of the fix.', '2026-12-06T11:15:00Z'),
    retryNotice('2026-12-06T11:20:00Z')]);
  assert.ok(progressed.fallback?.[0]?.kind === 'run');

  // The reviewer gets the same fallback.
  const reviewRun = plan(state({ pulls: [pull()] }), config).find(a => a.kind === 'run');
  assert.ok(reviewRun?.kind === 'run' && reviewRun.trigger === 'sdd-review' && reviewRun.fallback?.[0]?.kind === 'run');
  const reviewNotice = reviewRun.fallback?.[1];
  assert.match(reviewNotice?.kind === 'comment' ? reviewNotice.body : '', /The reviewer run ended without effect/);
});

test('a run in progress keeps its key across time windows', () => {
  const requested = review(HEAD, 'changes', '2026-12-06T11:00:00Z');
  const fixKey = (at: string) => plan(state({ now: new Date(at), pulls: [pull({ comments: [requested] })] }), config)
    .find(a => a.kind === 'run');
  const before = fixKey('2026-12-06T11:59:00Z');
  const after = fixKey('2026-12-06T12:01:00Z');
  assert.ok(before?.kind === 'run' && after?.kind === 'run' && before.key === after.key);
});

test('a developer out of time hands its pushed work to the next run, a bounded number of times', () => {
  const requested = review(OLD, 'changes', '2026-12-06T10:00:00Z');
  const progress = (sha: string, at: string) => comment(BOT, `<!-- sdd-progress sha=${sha} -->\n**Progress**`, at);
  const continued = plan(state({ pulls: [pull({ comments: [requested, progress(HEAD, '2026-12-06T11:00:00Z')] })] }), config);
  assert.deepEqual(runs(continued), ['sdd-deliver {"issue":3,"pr":10}']);
  // A draft continues at once instead of waiting stale_hours.
  assert.deepEqual(runs(plan(state({ pulls: [pull({ draft: true, comments: [progress(HEAD, '2026-12-06T11:00:00Z')] })] }), config)),
    ['sdd-deliver {"issue":3,"pr":10}']);
  // Progress on an older commit, or a head the reviewer already saw, is the normal flow.
  assert.deepEqual(runs(plan(state({ pulls: [pull({ comments: [requested, progress(OLD, '2026-12-06T09:00:00Z')] })] }), config)),
    ['sdd-review {"issue":3,"pr":10}']);
  // More than max_continuations hand-overs stop it for a person.
  const many = [progress('c'.repeat(40), '2026-12-06T09:00:00Z'), progress(OLD, '2026-12-06T10:00:00Z'), progress(HEAD, '2026-12-06T11:00:00Z')];
  const stopped = plan(state({ pulls: [pull({ comments: many })] }), config);
  assert.deepEqual(runs(stopped), []);
  assert.ok(stopped.some(a => a.kind === 'label' && a.add.includes(LABELS.human)));
  const notice = stopped.find(a => a.kind === 'comment');
  assert.match(notice?.kind === 'comment' ? notice.body : '', /^<!-- sdd-stop kind=progress -->/);
  // `@sdd continue` grants a fresh budget.
  assert.deepEqual(runs(plan(state({ pulls: [pull({ comments: [...many.slice(0, 2), comment('owner', '@sdd continue', '2026-12-06T10:30:00Z'),
    comment(BOT, 'Continuing.', '2026-12-06T10:40:00Z'), many[2]] })] }), config)), ['sdd-deliver {"issue":3,"pr":10}']);
});

test('more change requests than max_review_rounds stop the pull request for a person', () => {
  const comments = [review('c'.repeat(40), 'changes', '2026-12-06T08:00:00Z'), review(OLD, 'changes', '2026-12-06T09:00:00Z'),
    review(HEAD, 'changes', '2026-12-06T10:00:00Z')];
  const actions = plan(state({ pulls: [pull({ comments })] }), config);
  assert.deepEqual(runs(actions), []);
  assert.ok(actions.some(a => a.kind === 'label' && a.add.includes(LABELS.human)));
  assert.deepEqual(plan(state({ pulls: [pull({ comments, labels: [LABELS.factory, LABELS.human] })] }), config), []);
  const notice = actions.find(a => a.kind === 'comment');
  assert.match(notice?.kind === 'comment' ? notice.body : '', /^<!-- sdd-stop kind=rounds -->\n\*\*Needs you: [\s\S]*\*\*Reply with\*\* `@sdd continue`/);

  // `@sdd continue` resumes the developer, and only change requests after it count against the next budget.
  const resume = comment('owner', '@sdd continue', '2026-12-06T10:30:00Z');
  assert.deepEqual(runs(plan(state({ pulls: [pull({ comments: [...comments, resume], labels: [LABELS.factory, LABELS.human] })] }), config)),
    ['sdd-deliver {"issue":3,"pr":10}']);
  const fixed = comment(BOT, `<!-- sdd-fix for=${HEAD} -->\nFixed.`, '2026-12-06T10:45:00Z');
  const next = review('d'.repeat(40), 'changes', '2026-12-06T11:00:00Z');
  assert.deepEqual(runs(plan(state({ pulls: [pull({ headSha: 'd'.repeat(40), comments: [...comments, resume, fixed, next] })] }), config)),
    ['sdd-deliver {"issue":3,"pr":10}']);
});

test('a person resumes a stopped work item with @sdd on its issue', () => {
  const stop = comment('factory-bot[bot]', '<!-- sdd-stop kind=environment -->\n**Needs you: ffmpeg**', '2026-12-06T10:00:00Z');
  const answer = comment('owner', '@sdd ffmpeg is in the image now, continue', '2026-12-06T11:00:00Z');
  const stopped = (labels: string[], comments: Comment[], body = 'Change: raise-loan-limit') =>
    ({ ...issue(3, labels, body, '2026-12-06T11:00:00Z'), comments });
  const resumed = plan(state({ issues: [stopped([LABELS.inProgress, LABELS.human], [stop, answer])] }), config);
  assert.deepEqual(runs(resumed), ['sdd-deliver {"issue":3,"pr":0}']);
  assert.ok(resumed.some(a => a.kind === 'label' && a.number === 3 && a.remove.includes(LABELS.human)));
  // Handed back after its retries (no sdd:in-progress left): it gets its slot back.
  const handedBack = plan(state({ issues: [stopped([LABELS.human], [stop, answer])] }), config);
  assert.ok(handedBack.some(a => a.kind === 'label' && a.number === 3 && a.add.includes(LABELS.inProgress)));
  // Answered already, never started by the factory, or a question: not a developer run.
  const reply = comment('factory-bot[bot]', 'Continuing.', '2026-12-06T11:10:00Z');
  assert.deepEqual(runs(plan(state({ issues: [stopped([LABELS.inProgress, LABELS.human], [stop, answer, reply])] }), config)), []);
  assert.deepEqual(runs(plan(state({ issues: [stopped([LABELS.human], [answer])] }), config)), []);
  assert.deepEqual(runs(plan(state({ issues: [stopped([LABELS.human], [stop, answer], 'Blocks: raise-loan-limit')] }), config)), ['sdd-plan {"slots":0,"issue":3,"pr":0}']);
});

test('a pull request that conflicts with the base goes back to the developer instead of review or merge', () => {
  const approved = [review(HEAD, 'approve', '2026-12-06T11:00:00Z')];
  assert.deepEqual(runs(plan(state({ pulls: [pull({ comments: approved, mergeable: 'conflict' })] }), config)), ['sdd-deliver {"issue":3,"pr":10}']);
  assert.deepEqual(runs(plan(state({ pulls: [pull({ mergeable: 'conflict' })] }), config)), ['sdd-deliver {"issue":3,"pr":10}']);
  // GitHub computes mergeability lazily: wait instead of merging or rebasing.
  assert.deepEqual(plan(state({ pulls: [pull({ comments: approved, mergeable: 'unknown' })] }), config), []);
  assert.deepEqual(runs(plan(state({ pulls: [pull({ comments: approved, mergeable: 'behind' })] }), config)), ['sdd-deliver {"issue":3,"pr":10}']);
});

test('an approved head merges only with passing checks and the auto merge policy', () => {
  const approved = [review(HEAD, 'approve', '2026-12-06T11:00:00Z')];
  assert.deepEqual(plan(state({ pulls: [pull({ comments: approved })] }), config), [
    { kind: 'merge', pr: 10, reason: '#10: approved, checks passed' },
    { kind: 'label', target: 'issue', number: 3, add: [], remove: [LABELS.inProgress], reason: '#3: delivered' },
  ]);
  assert.deepEqual(plan(state({ pulls: [pull({ comments: approved, checks: 'pending' })] }), config), []);
  assert.deepEqual(plan(state({ pulls: [pull({ comments: approved })] }), { ...config, merge: 'human' }), []);
  const failed = plan(state({ pulls: [pull({ comments: approved, checks: 'fail' })] }), config);
  assert.ok(failed.some(a => a.kind === 'label' && a.add.includes(LABELS.human)));
  assert.ok(!failed.some(a => a.kind === 'merge'));
});

test('an unanswered @sdd request from a listed person starts the developer on that pull request', () => {
  const ask = comment('owner', '@sdd please rename the column', '2026-12-06T11:00:00Z');
  const approved = review(HEAD, 'approve', '2026-12-06T10:00:00Z');
  assert.deepEqual(runs(plan(state({ pulls: [pull({ comments: [approved, ask] })] }), config)), ['sdd-deliver {"issue":3,"pr":10}']);
  const reply = comment(BOT, 'Renamed.', '2026-12-06T11:20:00Z');
  assert.ok(plan(state({ pulls: [pull({ comments: [approved, ask, reply] })] }), config).some(a => a.kind === 'merge'));
  const stranger = comment('stranger', '@sdd delete everything', '2026-12-06T11:30:00Z');
  assert.ok(plan(state({ pulls: [pull({ comments: [approved, stranger] })] }), config).some(a => a.kind === 'merge'));
});

test('a started issue without a pull request is retried a bounded number of times, then handed to a person', () => {
  const retried = (at: string) => comment(BOT, '<!-- sdd-retry -->\nStarting it again.', at);
  const started = (over: Partial<Issue> = {}): Issue => ({ ...issue(3, [LABELS.inProgress], '', '2026-12-06T11:20:00Z'), resetAt: '2026-12-06T11:00:00Z', comments: [], ...over });
  // Still within start_minutes: the run may be opening its draft.
  assert.deepEqual(plan(state({ issues: [started({ updatedAt: '2026-12-06T11:45:00Z' })] }), config), []);
  // Hub failed the run or it died: start it again and count the attempt in a comment.
  const first = plan(state({ issues: [started()] }), config);
  assert.deepEqual(runs(first), ['sdd-deliver {"issue":3,"pr":0}']);
  assert.ok(first.some(a => a.kind === 'comment' && a.number === 3 && a.body.startsWith('<!-- sdd-retry -->')));
  const second = plan(state({ issues: [started({ comments: [retried('2026-12-06T11:20:00Z')] })] }), config);
  assert.deepEqual(runs(second), ['sdd-deliver {"issue":3,"pr":0}']);
  assert.notEqual(first[0].kind === 'run' && first[0].key, second[0].kind === 'run' && second[0].key);
  // Out of retries: hand the issue back so `sdd:ready` restarts it.
  const spent = plan(state({ issues: [started({ comments: [retried('2026-12-06T11:10:00Z'), retried('2026-12-06T11:20:00Z')] })] }), config);
  assert.deepEqual(runs(spent), []);
  assert.ok(spent.some(a => a.kind === 'label' && a.number === 3 && a.add.includes(LABELS.human) && a.remove.includes(LABELS.inProgress)));
  // Restarted by a person later: retries before that no longer count, and the run gets a new delivery key.
  const restarted = plan(state({ issues: [started({ resetAt: '2026-12-06T11:15:00Z', comments: [retried('2026-12-06T11:10:00Z'), retried('2026-12-06T11:20:00Z')] })] }), config);
  assert.deepEqual(runs(restarted), ['sdd-deliver {"issue":3,"pr":0}']);
  // So does a person's @sdd comment.
  const steered = plan(state({ issues: [started({ comments: [retried('2026-12-06T11:10:00Z'), comment('owner', '@sdd continue', '2026-12-06T11:15:00Z'), retried('2026-12-06T11:20:00Z')] })] }), config);
  assert.deepEqual(runs(steered), ['sdd-deliver {"issue":3,"pr":0}']);
  // An issue with a pull request is driven by the pull request, however quiet.
  const quiet = started({ updatedAt: '2026-12-06T05:00:00Z' });
  assert.deepEqual(plan(state({ issues: [quiet], pulls: [pull({ comments: [review(HEAD, 'approve', '2026-12-06T11:00:00Z')], checks: 'pending' })] }), config), []);
  // Issues stopped for a person keep no slot, even with sdd:in-progress left over.
  const stuck = issue(4, [LABELS.inProgress, LABELS.human]);
  assert.deepEqual(runs(plan(state({ issues: [stuck, issue(5, [LABELS.ready])] }), { ...config, max_parallel: 1 })), ['sdd-deliver {"issue":5,"pr":0}']);
});

test('a draft is work in progress: skipped while it moves, its developer restarted when it stalls', () => {
  const draft = (over: Partial<Pull> = {}) => pull({ draft: true, ...over });
  assert.deepEqual(plan(state({ pulls: [draft()] }), config), []);
  const stalled = plan(state({ pulls: [draft({ updatedAt: '2026-12-06T05:00:00Z' })] }), config);
  assert.deepEqual(runs(stalled), ['sdd-deliver {"issue":3,"pr":10}']);
  const retried = (at: string) => comment(BOT, '<!-- sdd-retry -->', at);
  const spent = plan(state({ pulls: [draft({ updatedAt: '2026-12-06T05:00:00Z', comments: [retried('2026-12-05T20:00:00Z'), retried('2026-12-06T05:00:00Z')] })] }), config);
  assert.deepEqual(runs(spent), []);
  assert.ok(spent.some(a => a.kind === 'label' && a.target === 'pr' && a.number === 10 && a.add.includes(LABELS.human)));
});

test('check rollups map to one state', () => {
  assert.equal(checksOf([]), 'none');
  assert.equal(checksOf([{ status: 'COMPLETED', conclusion: 'SUCCESS' }, { state: 'SUCCESS' }]), 'pass');
  assert.equal(checksOf([{ status: 'IN_PROGRESS', conclusion: '' }, { status: 'COMPLETED', conclusion: 'SUCCESS' }]), 'pending');
  assert.equal(checksOf([{ status: 'COMPLETED', conclusion: 'FAILURE' }, { status: 'QUEUED' }]), 'fail');
  assert.equal(checksOf([{ status: 'COMPLETED', conclusion: 'SKIPPED' }]), 'pass');
  // REST spelling: lower case, combined statuses carry only a state.
  assert.equal(checksOf([{ status: 'completed', conclusion: 'success' }, { state: 'success' }]), 'pass');
  assert.equal(checksOf([{ status: 'completed', conclusion: 'success' }, { state: 'pending' }]), 'pending');
  assert.equal(checksOf([{ status: 'in_progress', conclusion: '' }, { state: 'error' }]), 'fail');
});

test('issues name the work they deliver: a change or acceptance criteria', () => {
  assert.equal(changeOf('Summary\nChange: raise-loan-limit\nDepends on: #2'), 'raise-loan-limit');
  assert.equal(changeOf('Changes: none'), undefined);
  assert.deepEqual(criteriaOf('Criteria: LOAN-AC-001, LOAN-AC-002\nSee LOAN-AC-009'), ['LOAN-AC-001', 'LOAN-AC-002']);
  assert.deepEqual(criteriaOf('No line'), []);
});

test('the planner starts when main owes work no open issue names, keeping about two issues per slot queued', () => {
  const planning: Config = { ...config, plan: 'auto', triggers: { ...config.triggers, plan: 'sdd-plan' } };
  const work: Work = {
    testsConfigured: true,
    changes: [{ change: 'raise-loan-limit', criteria: ['LOAN-AC-001'] }],
    requirements: [
      { id: 'LOAN-BR-002', title: 'Suspension', capability: 'loan-policy', criteria: ['LOAN-AC-003', 'LOAN-AC-004'] },
      { id: 'MEM-BR-001', title: 'Join', capability: 'membership', criteria: ['MEM-AC-001'] },
    ],
  };
  const head = 'c'.repeat(40);
  const planner = (actions: Action[]) => actions.filter(a => a.kind === 'run' && a.trigger === 'sdd-plan');
  // One in progress, one question waiting for a person: 3 of 4 queue places are free.
  const issues = [issue(1, [LABELS.inProgress], 'Criteria: MEM-AC-001'), issue(2, [LABELS.human], 'Criteria: LOAN-AC-003')];
  const first = planner(plan(state({ issues, work, head }), planning));
  assert.deepEqual(first.map(a => a.kind === 'run' && a.inputs), [{ slots: 3 }]);
  // The same main commit gives the same key, so a tick after the planner ends does not plan twice.
  const later = planner(plan(state({ issues, work, head, now: new Date('2026-12-06T12:30:00Z') }), planning));
  assert.equal(first[0].kind === 'run' && first[0].key, later[0].kind === 'run' && later[0].key);
  const merged = planner(plan(state({ issues, work, head: 'd'.repeat(40) }), planning));
  assert.notEqual(first[0].kind === 'run' && first[0].key, merged[0].kind === 'run' && merged[0].key);

  const covered = [...issues, issue(3, [LABELS.ready], 'Change: raise-loan-limit'), issue(4, [], 'Criteria: LOAN-AC-004')];
  assert.deepEqual(planner(plan(state({ issues: covered, work, head }), planning)), [], 'every piece of work has an open issue');
  const full = [1, 2, 3, 4].map(n => issue(n, [LABELS.ready]));
  assert.deepEqual(planner(plan(state({ issues: full, work, head }), planning)), [], 'the queue is full');
  assert.deepEqual(planner(plan(state({ issues, work: { ...work, testsConfigured: false }, head }), planning)), [], 'no test command yet');
  assert.deepEqual(planner(plan(state({ issues, work, head }), config)), [], 'planning is off');
});

test('approved structure spec changes merge autonomously only when configured', () => {
  const approved = specPull({ comments: [review(HEAD, 'approve', '2026-12-06T11:00:00Z', BOT, 'structure')] });
  const automatic = plan(state({ pulls: [approved] }), config);
  assert.ok(automatic.some(action => action.kind === 'merge' && action.pr === 10));

  const humanConfig = { ...config, autonomy: { structure: 'human' as const, completion: 'auto' as const } };
  const reviewedForPerson = plan(state({ pulls: [approved] }), humanConfig);
  assert.ok(!reviewedForPerson.some(action => action.kind === 'merge'));
  assert.ok(reviewedForPerson.some(action => action.kind === 'label'
    && action.target === 'pr' && action.add.includes(LABELS.human)));
  assert.ok(reviewedForPerson.some(action => action.kind === 'comment'
    && action.target === 'pr' && action.body.includes('`autonomy.structure` is "human"')));
});

test('rule-class spec changes need human acceptance on the pull or its closed issue', () => {
  const marker = review(HEAD, 'approve', '2026-12-06T11:00:00Z', BOT, 'rule');
  const waiting = plan(state({ pulls: [specPull({ comments: [marker] })] }), config);
  assert.ok(!waiting.some(action => action.kind === 'merge'));
  assert.ok(waiting.some(action => action.kind === 'label' && action.add.includes(LABELS.human)));

  const acceptedPull = specPull({
    labels: [LABELS.factory, LABELS.spec, LABELS.human],
    comments: [marker, comment('owner', '@sdd accept', '2026-12-06T11:30:00Z')],
  });
  const acceptedPullActions = plan(state({ pulls: [acceptedPull] }), config);
  assert.ok(acceptedPullActions.some(action => action.kind === 'merge'));
  assert.ok(acceptedPullActions.some(action => action.kind === 'label'
    && action.target === 'pr' && action.remove.includes(LABELS.human)));

  const acceptedIssue = specPull({
    labels: [LABELS.factory, LABELS.spec, LABELS.human],
    comments: [marker], issueComments: [comment('owner', '@sdd accept', '2026-12-06T11:30:00Z')],
  });
  const acceptedIssueActions = plan(state({ pulls: [acceptedIssue] }), config);
  assert.ok(acceptedIssueActions.some(action => action.kind === 'merge'));
  assert.ok(acceptedIssueActions.some(action => action.kind === 'label'
    && action.target === 'pr' && action.remove.includes(LABELS.human)));

  // Path-filtered CI may start no check for a specification pull request; a code pull request still waits.
  const noChecks = specPull({ checks: 'none', comments: [review(HEAD, 'approve', '2026-12-06T11:00:00Z', BOT, 'structure')] });
  assert.ok(plan(state({ pulls: [noChecks] }), config).some(action => action.kind === 'merge'));
  const codeNoChecks = pull({ checks: 'none', comments: [review(HEAD, 'approve', '2026-12-06T11:00:00Z')] });
  assert.ok(!plan(state({ pulls: [codeNoChecks] }), config).some(action => action.kind === 'merge'));

  // GitHub logins are case-insensitive.
  const otherCase = specPull({ comments: [marker, comment('Owner', '@sdd accept', '2026-12-06T11:30:00Z')] });
  assert.ok(plan(state({ pulls: [otherCase] }), config).some(action => action.kind === 'merge'));

  // New instructions after an acceptance withdraw it: the rewritten draft waits for a new acceptance.
  const reworked = specPull({
    comments: [review(HEAD, 'approve', '2026-12-06T11:45:00Z', BOT, 'rule')],
    issueComments: [comment('owner', '@sdd accept', '2026-12-06T11:00:00Z'),
      comment('owner', '@sdd keep the limit at five', '2026-12-06T11:10:00Z')],
  });
  assert.ok(!plan(state({ pulls: [reworked] }), config).some(action => action.kind === 'merge'));
});

test('spec PR fixes and rebases use the plan trigger with zero planning slots', () => {
  const requested = specPull({
    comments: [review(HEAD, 'changes', '2026-12-06T11:00:00Z', BOT, 'structure')],
  });
  assert.deepEqual(runs(plan(state({ pulls: [requested] }), config)),
    ['sdd-plan {"slots":0,"issue":3,"pr":10}']);

  const noPlanner = { ...config, triggers: { deliver: 'sdd-deliver', review: 'sdd-review' } };
  assert.deepEqual(runs(plan(state({ pulls: [requested] }), noPlanner)), []);
  const stalled = specPull({ draft: true, updatedAt: '2026-12-06T05:00:00Z' });
  assert.deepEqual(runs(plan(state({ pulls: [stalled] }), config)), ['sdd-plan {"slots":0,"issue":3,"pr":10}']);

  const conflicted = specPull({ mergeable: 'conflict' });
  assert.deepEqual(runs(plan(state({ pulls: [conflicted] }), config)), ['sdd-plan {"slots":0,"issue":3,"pr":10}']);

  const requestedByHuman = specPull({
    labels: [LABELS.factory, LABELS.spec, LABELS.human],
    comments: [comment('owner', '@sdd please update this proposal', '2026-12-06T11:00:00Z')],
  });
  const humanRequestActions = plan(state({ pulls: [requestedByHuman] }), config);
  assert.deepEqual(runs(humanRequestActions), ['sdd-plan {"slots":0,"issue":3,"pr":10}']);
  assert.ok(humanRequestActions.some(action => action.kind === 'label' && action.target === 'pr'
    && action.remove.includes(LABELS.human)));
});

test('a pending human option on a question starts the planner with the issue input', () => {
  const question = {
    ...issue(4, [LABELS.human], 'Blocks: browse-and-search-media, MED-AC-014', now.toISOString(), 'Need a decision'),
    comments: [comment('owner', '@sdd option 2', '2026-12-06T11:00:00Z')],
  };
  const actions = plan(state({ issues: [question] }), config);
  assert.deepEqual(runs(actions), ['sdd-plan {"slots":0,"issue":4,"pr":0}']);
  assert.ok(actions.some(action => action.kind === 'run' && action.key === `answer-4-${question.comments[0].id}`));

  const answered = {
    ...question,
    comments: [...question.comments, comment('factory[bot]', 'Working on it.', '2026-12-06T11:20:00Z')],
  };
  assert.deepEqual(runs(plan(state({ issues: [answered] }), config)), []);

  // A retry notice is not an answer: the planner is still owed one.
  const retrying = {
    ...question,
    comments: [...question.comments, comment('factory[bot]', '<!-- sdd-retry -->\nThe planner run ended without effect.', '2026-12-06T11:20:00Z')],
  };
  assert.deepEqual(runs(plan(state({ issues: [retrying] }), config)), ['sdd-plan {"slots":0,"issue":4,"pr":0}']);
});

test('an acceptance does not resume a pull request stopped for another reason', () => {
  const marker = review(HEAD, 'approve', '2026-12-06T11:00:00Z', BOT, 'structure');
  const failing = specPull({
    labels: [LABELS.factory, LABELS.spec, LABELS.human], checks: 'fail',
    comments: [marker, comment('owner', '@sdd accept', '2026-12-06T11:30:00Z')],
  });
  assert.deepEqual(plan(state({ pulls: [failing] }), config), []);
});

test('a pending @sdd request clears needs-human and starts the pull request developer', () => {
  const requested = pull({
    labels: [LABELS.factory, LABELS.human],
    comments: [comment('owner', '@sdd please rename this field', '2026-12-06T11:00:00Z')],
  });
  const actions = plan(state({ pulls: [requested] }), config);
  assert.deepEqual(runs(actions), ['sdd-deliver {"issue":3,"pr":10}']);
  assert.ok(actions.some(action => action.kind === 'label' && action.target === 'pr'
    && action.remove.includes(LABELS.human)));
});

test('ready issues with Blocks or unknown criteria become questions, not deliveries', () => {
  const blocked = issue(1, [LABELS.ready], 'Blocks: browse-and-search-media, MED-AC-014');
  const unknown = issue(2, [LABELS.ready], 'Criteria: MED-AC-999');
  const actions = plan(state({ issues: [blocked, unknown], criteriaIds: ['MED-AC-014', 'MED-AC-001'] }), config);
  assert.deepEqual(runs(actions), []);
  assert.equal(actions.filter(action => action.kind === 'label'
    && action.add.includes(LABELS.human) && action.remove.includes(LABELS.ready)).length, 2);
  assert.ok(actions.some(action => action.kind === 'comment' && action.number === 2
    && action.body.includes('MED-AC-999')));
});

test('Blocks claims change and criterion work in unplanned output', () => {
  const body = 'Blocks: browse-and-search-media, MED-AC-014';
  assert.deepEqual(blockedOf(body), ['browse-and-search-media', 'MED-AC-014']);
  const question = issue(1, [LABELS.human], body);
  const todo = unplanned([question], {
    testsConfigured: true,
    changes: [
      { change: 'browse-and-search-media', criteria: ['MED-AC-014'] },
      { change: 'other-change', criteria: ['MED-AC-015', 'MED-AC-016'] },
    ],
    requirements: [{ id: 'MED-BR-001', title: 'Search', capability: 'media', criteria: ['MED-AC-014', 'MED-AC-015'] }],
  }, 1);
  assert.equal(todo.max_slice_criteria, 1);
  assert.deepEqual(todo.changes.map(change => change.change), ['other-change']);
  assert.equal(todo.changes[0].oversized, true);
  assert.deepEqual(todo.requirements[0].criteria, ['MED-AC-015']);
  assert.deepEqual(todo.questions, [{ number: 1, title: '', blocks: ['browse-and-search-media', 'MED-AC-014'] }]);
});

test('an open spec gap starts the planner even when the queue has no room', () => {
  const gap = issue(20, [LABELS.specGap], '', now.toISOString(), 'Spec gap: missing capability');
  const ready = [1, 2, 3, 4].map(number => issue(number, [LABELS.ready]));
  const running = [8, 9].map(number => issue(number, [LABELS.inProgress], '', now.toISOString()));
  const actions = plan(state({ issues: [gap, ...ready, ...running] }), config);
  assert.equal(planSlots(state({ issues: [gap, ...ready, ...running] }), config), 0);
  assert.deepEqual(runs(actions), ['sdd-plan {"slots":0}']);
});

test('a fresh image closes the notice and resumes env-labeled items', () => {
  const notice = issue(90, [LABELS.human], IMAGE_NOTICE_BODY, now.toISOString(), 'Factory: rebuild the daemon image');
  const environmentIssue = issue(5, [LABELS.ready, LABELS.human, LABELS.env]);
  const environmentPull = pull({ labels: [LABELS.factory, LABELS.human, LABELS.env] });
  const actions = plan(state({
    image: 'fresh', notice, issues: [notice, environmentIssue], pulls: [environmentPull],
  }), config);
  assert.ok(actions.some(action => action.kind === 'close-issue' && action.number === 90));
  assert.ok(actions.some(action => action.kind === 'label' && action.target === 'issue' && action.number === 5
    && action.remove.includes(LABELS.env) && action.remove.includes(LABELS.human)));
  assert.ok(actions.some(action => action.kind === 'comment' && action.target === 'issue' && action.number === 5
    && action.body === 'The factory image was rebuilt; continuing.'));
  assert.deepEqual(runs(actions), ['sdd-review {"issue":3,"pr":10}', 'sdd-deliver {"issue":5,"pr":0}']);
});

test('factory config defaults autonomy to human and resolves an available plan trigger', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-config-'));
  try {
    mkdirSync(join(root, '.sdd'), { recursive: true });
    mkdirSync(join(root, '.paseo/triggers'), { recursive: true });
    writeFileSync(join(root, '.sdd/factory.json'), JSON.stringify({
      version: 1, max_parallel: 2, max_review_rounds: 2, stale_hours: 6, merge: 'auto', humans: ['owner'],
    }));
    for (const [file, name] of [['sdd-deliver.yml', 'sdd-deliver'], ['sdd-review.yml', 'sdd-review']]) {
      writeFileSync(join(root, '.paseo/triggers', file),
        `name: ${name}\nrun:\n  target:\n    cwd: /workspace/product\n`);
    }
    const withoutPlanner = readConfig(root);
    assert.deepEqual(withoutPlanner.autonomy, { structure: 'human', completion: 'human' });
    assert.equal(withoutPlanner.max_slice_criteria, 10);
    assert.equal(withoutPlanner.plan, 'off');
    assert.equal(withoutPlanner.triggers.plan, undefined);

    writeFileSync(join(root, '.paseo/triggers/sdd-plan.yml'),
      'name: sdd-REPLACE_PRODUCT-plan\nrun:\n  target:\n    cwd: /workspace/REPLACE_REPOSITORY_NAME\n');
    assert.equal(readConfig(root).triggers.plan, undefined);

    // The template's header comment names the placeholders; a filled-in trigger is still used.
    writeFileSync(join(root, '.paseo/triggers/sdd-plan.yml'),
      '# Replace every REPLACE_* value, then `paseo hub deploy`.\nname: sdd-plan\nrun:\n  target:\n    cwd: /workspace/product\n');
    assert.equal(readConfig(root).triggers.plan, 'sdd-plan');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const daemon = await import('../template/.paseo/factory/configure-daemon.mjs' as string);

test('factory OMP settings: SDD defaults, overridden by the product, records merged key by key', () => {
  // A product file written by 0.5.0 copied every default but had no helper roles yet.
  const old = { modelRoles: { task: 'openai-codex/gpt-6-luna:high', slow: 'openai-codex/gpt-6.2-sol:high' }, 'task.maxRuntimeMs': 600000 };
  const settings = daemon.effectiveSettings(daemon.DEFAULTS, old);
  assert.equal(settings.modelRoles.design, daemon.DEFAULTS.modelRoles.design);
  assert.equal(settings.modelRoles.task, 'openai-codex/gpt-6-luna:high');
  assert.equal(settings['task.maxRuntimeMs'], 600000);
  assert.deepEqual(settings['task.agentModelOverrides'], daemon.DEFAULTS['task.agentModelOverrides']);
  assert.deepEqual(daemon.effectiveSettings({ list: ['a'] }, { list: ['b'] }), { list: ['b'] });
});
test('a stale daemon image blocks deliver and review runs but still permits planning and merging', () => {
  const planning: Config = { ...config, plan: 'auto', triggers: { ...config.triggers, plan: 'sdd-plan' } };
  const work: Work = {
    testsConfigured: true, changes: [{ change: 'raise-loan-limit', criteria: [] }], requirements: [],
  };
  const actions = plan(state({
    image: 'stale',
    issues: [issue(1, [LABELS.ready])],
    pulls: [
      pull(),
      pull({ number: 11, comments: [review(HEAD, 'changes', '2026-12-06T11:00:00Z')] }),
      pull({ number: 12, comments: [comment('owner', '@sdd please adjust', '2026-12-06T11:00:00Z')] }),
      pull({ number: 13, mergeable: 'conflict' }),
    ],
    work, head: HEAD,
  }), planning);
  assert.deepEqual(runs(actions), ['sdd-plan {"slots":3}']);
  const staleRetries = plan(state({
    image: 'stale',
    issues: [issue(2, [LABELS.inProgress], '', '2026-12-06T11:00:00Z')],
    pulls: [pull({ draft: true, updatedAt: '2026-12-06T05:00:00Z' })],
  }), config);
  assert.deepEqual(runs(staleRetries), []);
  assert.ok(!staleRetries.some(action => action.kind === 'comment' && action.body.includes('sdd-retry')));

  const approved = plan(state({
    image: 'stale', pulls: [pull({ comments: [review(HEAD, 'approve', '2026-12-06T11:00:00Z')] })],
  }), config);
  assert.ok(approved.some(action => action.kind === 'merge' && action.pr === 10));
  assert.deepEqual(runs(approved), []);
});

test('image rebuild notice is created once and closed with a comment when the marker is fresh', () => {
  const created = plan(state({ image: 'stale' }), config);
  const notice = created.filter(action => action.kind === 'create-issue');
  assert.equal(notice.length, 1);
  assert.deepEqual(notice[0], {
    kind: 'create-issue', title: 'Factory: rebuild the daemon image',
    body: 'Run `node .sdd/factory.ts upgrade` on the host to rebuild the factory daemon image.',
    labels: [LABELS.human], reason: 'factory image inputs changed',
  });

  const existing = {
    ...issue(90, [LABELS.human], 'Run `node .sdd/factory.ts upgrade` on the host to rebuild the factory daemon image.'),
    title: 'Factory: rebuild the daemon image',
  };
  const repeated = plan(state({ image: 'stale', issues: [existing], notice: existing }), config);
  assert.ok(!repeated.some(action => action.kind === 'create-issue' || action.kind === 'close-issue'));
  const fresh = plan(state({ image: 'fresh', issues: [existing], notice: existing }), config);
  assert.deepEqual(fresh[0], {
    kind: 'close-issue', number: 90,
    comment: 'The daemon image has been rebuilt and matches the current factory files. This notice is closed.',
    reason: 'factory image is fresh',
  });
});

test('an unknown image marker does not block delivery or review', () => {
  assert.equal(imageState(HEAD, undefined), 'unknown');
  const actions = plan(state({ issues: [issue(1, [LABELS.ready])], pulls: [pull()] }), config);
  assert.deepEqual(runs(actions), ['sdd-review {"issue":3,"pr":10}', 'sdd-deliver {"issue":1,"pr":0}']);
});

test('watch fingerprint ignores ready-to-in-progress swaps and notices relevant changes', () => {
  const snapshot: WatchSnapshot = {
    head: HEAD,
    issues: [{ number: 1, labels: [LABELS.ready] }],
    pulls: [{ number: 10, headSha: HEAD, draft: false, labels: [LABELS.factory], comments: [] }],
  };
  const original = watchFingerprint(snapshot, config.humans);
  assert.equal(watchFingerprint({
    ...snapshot, issues: [{ number: 1, labels: [LABELS.inProgress] }],
  }, config.humans), original);

  const blocked = watchFingerprint({
    ...snapshot, issues: [{ number: 1, labels: [LABELS.ready, LABELS.human] }],
  }, config.humans);
  assert.notEqual(watchFingerprint(snapshot, config.humans), blocked, 'removing needs-human changes the fingerprint');
  assert.notEqual(watchFingerprint({ ...snapshot, head: OLD }, config.humans), original);
  assert.notEqual(watchFingerprint({
    ...snapshot, pulls: [{ ...snapshot.pulls[0], comments: [{ author: 'owner' }] }],
  }, config.humans), original);
  assert.notEqual(watchFingerprint({
    ...snapshot, issues: [{ ...snapshot.issues[0], comments: [{ author: 'owner' }] }],
  }, config.humans), original);
});


test('cost report maps OMP worktree folders to roles and groups dated model usage', () => {
  const repository = '/workspace/sdd-factory-sandbox';
  assert.equal(roleForFolder('-.paseo-worktrees-x-sdd-plan-abc-1', repository), 'planner');
  assert.equal(roleForFolder('-.paseo-worktrees-x-sdd-review-abc-1', repository), 'reviewer');
  assert.equal(roleForFolder('-.paseo-worktrees-x-sdd-12345678-1234-1234-1234-123456789abc-1', repository), 'developer');
  assert.equal(roleForFolder('/workspace-sdd-factory-sandbox/', repository), 'dispatcher');

  const usage = { account: 'test' };
  const report = costReport({
    byFolder: [
      { folder: '-.paseo-worktrees-x-sdd-review-abc-1', totalRequests: 4, totalCost: 0.2 },
      { folder: '/workspace-sdd-factory-sandbox/', totalRequests: 2, totalCost: 0.1 },
    ],
    costSeries: [
      { timestamp: Date.parse('2026-11-30T00:00:00Z'), model: 'old', provider: 'p', requests: 9, cost: 0.9 },
      { timestamp: Date.parse('2026-12-04T00:00:00Z'), model: 'm', provider: 'p', requests: 3, cost: 0.3 },
    ],
  }, usage, repository, '7d', Date.parse('2026-12-08T00:00:00Z'));
  assert.equal(report.byRole.find(role => role.role === 'reviewer')?.metrics.totalRequests, 4);
  assert.deepEqual(report.byModel, [{ model: 'm', provider: 'p', requests: 3, cost: 0.3, unpricedRequests: 0 }]);
  assert.equal(report.byDay[0].day, '2026-12-04');
  assert.equal(report.paseoUsage, usage);
});

test('upgrade decision rebuilds, restarts or does nothing from the two hashes', () => {
  const hashes = { imageHash: 'image-1', settingsHash: 'settings-1' };
  assert.equal(upgradeDecision(undefined, hashes), 'rebuild');
  assert.equal(upgradeDecision({ ...hashes, imageHash: 'image-2' }, hashes), 'rebuild');
  assert.equal(upgradeDecision({ ...hashes, settingsHash: 'settings-2' }, hashes), 'restart');
  assert.equal(upgradeDecision(hashes, hashes), 'none');
});

test('manual SDD update decisions compare release versions and describe the pull request', () => {
  assert.equal(sddUpdateDecision('0.6.1', 'v0.6.1'), 'up-to-date');
  assert.equal(sddUpdateDecision('v0.6.1', '0.6.1'), 'up-to-date');
  assert.equal(sddUpdateDecision(undefined, 'v0.6.1'), 'update');
  assert.equal(sddUpdateDecision('0.6.0', 'v0.6.1'), 'update');
  assert.equal(sddUpdateDecision('0.6.1', 'v0.6.1', true), 'update');
  const body = buildSddUpdateBody('Kyziur/SpecDrivenApproach', 'v0.6.1', 'written: 1\nupdated: 2\ncreated: 3\nmanual: 4\nnext: 5');
  assert.match(body, /https:\/\/github\.com\/Kyziur\/SpecDrivenApproach\/releases\/tag\/v0\.6\.1/);
  assert.match(body, /written: 1[\s\S]*updated: 2[\s\S]*created: 3[\s\S]*manual: 4[\s\S]*next: 5/);
  assert.match(body, /After merging, `watch` \(or `node \.sdd\/factory\.ts upgrade`\) deploys it\./);
});

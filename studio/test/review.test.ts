/** The whole-project review: the toolkit's reviewers on a whole project, joined findings, batches, duplicates, resume. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadCatalog, playbook } from '../src/catalog.ts';
import { foldDuplicates, parseVerdicts, type Finding } from '../src/inspect.ts';
import { DEFAULT_LIMITS } from '../src/judge.ts';
import { VENDOR_DIR } from '../src/lens.ts';
import { createLoop, loadState, reopen, runLoop, type LoopDeps, type RoleCall, type RoleResult } from '../src/loop.ts';
import { checkNextRun, nextArgs, prepareNextRun } from '../src/nextRun.ts';
import { defaultOptions } from '../src/projects.ts';
import { batches, joinFindings, notCovered, reviewerCap, reviewerPrompt, REVIEWERS, reviewersOf } from '../src/review.ts';
import type { RunRecord } from '../src/record.ts';
import { openRunDir } from '../src/runDir.ts';

const finding = (id: string, severity: string, title: string) => `### ${id}. ${title}\n- 説明: 困ります。\n- Severity: ${severity}\n- Where: app.swift:1\n- What happens: a -> b (expected: c)\n- Evidence: read it\n- Confidence: high\n- Cost of fixing: none\n`;
const f = (id: string, by?: Finding['by']): Finding => ({ id, title: id, severity: 'major', where: 'a:1', what: '', evidence: '', confidence: 'high', plain: '', ...(by ? { by } : {}) });

test('the toolkit is vendored whole, with its licence, and each reviewer gets its procedure under the whole-project rules', () => {
  const dir = path.join(VENDOR_DIR, 'pr-review-toolkit');
  assert.match(fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8'), /Apache License/);
  for (const r of REVIEWERS) {
    const p = reviewerPrompt(r, 'Look at everything.');
    assert.doesNotMatch(p, /\{\{/);
    assert.doesNotMatch(p, /^model: /m, 'the front matter is stripped');
    assert.ok(p.indexOf('this page wins') < p.indexOf('----------'), 'the rules come before the procedure');
    assert.match(p, /Look at everything\./);
    assert.match(p, /^## Findings$/m);
  }
  const roles = loadCatalog().roles;
  for (const r of REVIEWERS) assert.ok(roles.some((x) => x.runsAs.includes(r.role) && x.permissions.files === 'copy'), r.id);
  assert.equal(playbook(loadCatalog(), 'review').status, 'active');
});

test('reviewers, the budget split and the joined list', () => {
  assert.equal(reviewersOf(undefined).length, 5);
  assert.deepEqual(reviewersOf(['types', 'code']).map((r) => r.id), ['code', 'types']);
  assert.throws(() => reviewersOf(['simplify']), /unknown reviewer/);
  // Whatever the reviewers spend, the verifier's part (35%) is still there after the last one.
  assert.ok(Math.abs(5 * reviewerCap(10, 10, 5) - 6.5) < 1e-9);
  assert.ok(reviewerCap(10, 2, 1) > 0, 'a little even when nothing else is left');
  const joined = joinFindings([{ role: 'review-code', findings: [{ ...f('F1'), severity: 'minor' }] }, { role: 'review-errors', findings: [{ ...f('F1'), title: 'worst', severity: 'critical' }] }]);
  assert.deepEqual(joined.map((x) => [x.id, x.title, x.by]), [['F1', 'worst', ['review-errors']], ['F2', 'F1', ['review-code']]]);
  assert.deepEqual(batches([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.equal(notCovered('## Findings\nNone.\n\n## Not covered\n- None.\n'), null);
  assert.equal(notCovered('## Not covered\n- 画面の部品\n- 古い移行の処理\n'), '画面の部品、古い移行の処理');
});

test('duplicates: only an earlier finding with the same verdict takes one in, and chains end at the first', () => {
  const v = (id: string, verdict: string, sameAs?: string) => ({ id, verdict, note: '', ...(sameAs ? { sameAs } : {}) });
  const all = ['F1', 'F2', 'F3', 'F4'];
  const p = parseVerdicts(JSON.stringify({ verdicts: [v('F1', 'confirmed', 'F3'), v('F2', 'confirmed', 'F1'), v('F3', 'confirmed', 'F2'), v('F4', 'not-reproduced', 'F1')] }), all);
  assert.equal(p.verdicts[0]!.sameAs, undefined, 'a finding cannot be the same as a later one');
  const r = foldDuplicates([f('F1', ['review-code']), f('F2', ['review-errors']), f('F3', ['review-code']), f('F4', ['review-tests'])], p.verdicts);
  assert.deepEqual(r.findings.map((x) => [x.id, x.by]), [['F1', ['review-code', 'review-errors']], ['F4', ['review-tests']]]);
  assert.deepEqual(r.merged, [{ id: 'F2', into: 'F1' }, { id: 'F3', into: 'F1' }]);
  assert.deepEqual(r.verdicts.map((x) => x.id), ['F1', 'F4']);
});

function rec(c: RoleCall, cost: number): RunRecord {
  return {
    schema: 1, role: c.role, runId: 'rid', round: 1, cli: 'fake', cliVersion: null, models: [], authMode: 'subscription', authSource: null,
    durationMs: 1000, turns: 3, tokens: { input: 1, output: 2, cacheRead: 3, cacheCreation: 4 }, costUsd: cost, costBasis: 'list', endReason: 'completed',
    isError: false, toolCalls: 1, outsideAttempts: [], escapes: [], deniedOps: [], secretScan: { workdir: [], log: [], clean: true }, parseWarnings: 0, allowedRead: [],
  };
}

test('review run: each reviewer in its own copy, a failed one is redone alone, findings verified in batches, one card per problem', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-review-'));
  const workdir = path.join(root, 'work'); fs.mkdirSync(workdir);
  fs.writeFileSync(path.join(workdir, 'app.swift'), 'let x = 1\n');
  const p = { schema: 1 as const, name: 'work', createdAt: 't', workdir, runsRoot: path.join(root, 'projects', 'work'), options: defaultOptions() };
  // The next run as the GUI starts it: no request needed, reviewers of one's choice.
  const cat = loadCatalog();
  assert.match(checkNextRun({ playbook: 'review', title: '全体', request: '', maxCostUsd: 10, reviewers: [] }, cat, p).problems.join(), /1つ以上/);
  assert.match(checkNextRun({ playbook: 'review', title: '全体', request: '', maxCostUsd: 10, reviewers: ['x'] }, cat, p).problems.join(), /1つ以上/);
  const n = checkNextRun({ playbook: 'review', title: '全体', request: '', maxCostUsd: 10, reviewers: ['errors', 'code'] }, cat, p).next!;
  const files = prepareNextRun(p, n, 'rid', cat);
  const args = nextArgs(p, 'rid', n, files, cat);
  assert.deepEqual(args.flatMap((a, i) => (a === '--reviewer' ? [args[i + 1]] : [])), ['code', 'errors']);

  const dir = openRunDir(p.runsRoot, 'rid');
  const trial = (x: string) => path.join(import.meta.dirname, '..', 'trials', 'inspect', x);
  createLoop({
    dir, specFile: trial('spec.md'), criteriaFile: trial('criteria.json'), requestFile: files.request, now: 't0',
    config: { workdir, snapshotsRoot: path.join(root, 'snaps'), limits: { ...DEFAULT_LIMITS, maxCostUsd: 10 }, roleTimeoutMs: 1000,
      build: { model: 'b', auth: 'subscription' }, audit: { model: 'a', auth: 'subscription' }, cli: 'fake', council: { off: true }, playbook: 'review', reviewers: ['code', 'errors'], learn: false },
  });
  const calls: string[] = []; const copies = new Set<string>(); let errorsWork = false;
  const deps: LoopDeps = {
    now: () => 'tN', log: () => {},
    async runRole(c): Promise<RoleResult> {
      calls.push(c.role); copies.add(c.workdir);
      assert.ok(path.relative(workdir, c.workdir).startsWith('..'), 'roles work in copies');
      const done = (reportText: string): RoleResult => ({ status: 'done', record: rec(c, 0.5), recordPath: '/r/x.json', reportText });
      if (c.role === 'review-code') return done('## Findings\n' + Array.from({ length: 8 }, (_, i) => finding(`F${i + 1}`, 'minor', `小さな問題${i + 1}`)).join('') + '\n## Not covered\n- 画面の部品\n');
      if (c.role === 'review-errors') return done(errorsWork ? '## Findings\n' + finding('F1', 'critical', '保存の失敗が見えない') + finding('F2', 'minor', '同じ問題') + finding('F3', 'minor', '別の問題') : 'I ran out of time');
      const ids = [...c.prompt.matchAll(/^### (F\d+)\./gm)].map((m) => m[1]!);
      return done('```json\n' + JSON.stringify({ verdicts: ids.map((id) => ({ id, verdict: 'confirmed', note: '再現した', ...(id === 'F11' ? { sameAs: 'F2' } : {}) })) }) + '\n```');
    },
  };
  let { state } = await runLoop(dir, deps);
  assert.equal(state.final?.reason, 'inspection-failed', 'a reviewer without an answer never reads as "nothing found"');
  assert.match(state.final!.detail, /^review-errors:/);
  assert.ok(reopen(dir)); errorsWork = true;
  ({ state } = await runLoop(dir, deps));
  assert.deepEqual(calls, ['review-code', 'review-errors', 'review-errors', 'verify', 'verify'], 'the finished reviewer is not paid for twice; 11 findings make two batches');
  assert.equal(copies.size, calls.length, 'a fresh copy each time');
  const ins = JSON.parse(fs.readFileSync(path.join(dir.root, 'loop', 'inspection.json'), 'utf8'));
  assert.equal(ins.findings[0].title, '保存の失敗が見えない', 'worst first');
  assert.equal(ins.findings.length, 10);
  assert.deepEqual(ins.merged, [{ id: 'F11', into: 'F2' }]);
  assert.deepEqual(ins.findings[1].by, ['review-code', 'review-errors']);
  assert.match(ins.problems.join(), /コード全般の役が読めなかった部分: 画面の部品/);
  assert.match(state.waiting!.questions, /見つけた役: レビュー（コード全般）、レビュー（エラー処理）/);
  assert.match(fs.readFileSync(path.join(dir.root, 'loop', 'INSPECTION.md'), 'utf8'), /^# 全体レビューの結果/);
  assert.equal(fs.readFileSync(path.join(workdir, 'app.swift'), 'utf8'), 'let x = 1\n');
  assert.ok(Math.abs(loadState(dir)!.costUsd - 2.5) < 1e-9);
});

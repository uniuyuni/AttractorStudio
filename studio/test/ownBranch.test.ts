/** A run on its own branch: the person's branch stays as it was, and the way back. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { explainRun } from '../src/explain.ts';
import { branchWork, goBack, push, pushTarget, takeIn } from '../src/branchWork.ts';
import { branchOf, commitAll, gitCheck } from '../src/gitOps.ts';
import { DEFAULT_LIMITS } from '../src/judge.ts';
import { createLoop, reopen, runLoop, type LoopDeps } from '../src/loop.ts';
import type { LoopConfig } from '../src/loopState.ts';
import { nextArgs } from '../src/nextRun.ts';
import { checkOptions, fixArgs, loopArgs, updateOptions, type Project } from '../src/projects.ts';
import type { RunRecord } from '../src/record.ts';
import { openRunDir } from '../src/runDir.ts';
import { serve } from '../src/serve.ts';
import { importFolder } from '../src/importFolder.ts';
import { audit } from './auditkit.ts';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-branch-')));
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...a], { cwd: dir, encoding: 'utf8' }).trim();
const CRIT = { schema: 1, title: 't', items: [{ id: 'A', text: 'a', required: true, how: 'h' }, { id: 'B', text: 'b', required: true, how: 'h' }, { id: 'C', text: 'c', required: false, how: 'h' }] };

/** A folder on `main` with one commit, and a loop in it whose builder writes b.txt. */
function setup(config: Partial<LoopConfig> = {}, prepare: (w: string) => void = () => {}) {
  const root = tmp(); const workdir = path.join(root, 'work'); fs.mkdirSync(workdir);
  git(workdir, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(workdir, 'a.txt'), 'a'); const base = commitAll(workdir, 'mine');
  prepare(workdir);
  const dir = openRunDir(path.join(root, 'projects', 'work'), 'app-1');
  fs.writeFileSync(path.join(root, 'spec.md'), 'SPEC'); fs.writeFileSync(path.join(root, 'criteria.json'), JSON.stringify(CRIT));
  createLoop({ dir, specFile: path.join(root, 'spec.md'), criteriaFile: path.join(root, 'criteria.json'), now: 't0', config: {
    workdir, snapshotsRoot: path.join(root, 'snaps'), limits: DEFAULT_LIMITS, roleTimeoutMs: 1000, build: { model: 'b', auth: 'subscription' }, audit: { model: 'a', auth: 'subscription' },
    cli: 'fake', council: { off: true }, selfCheck: false, ownBranch: true, ...config } });
  let n = 0;
  const deps: LoopDeps = { now: () => 'tN', log: () => {}, async runRole(c) {
    if (c.role === 'build') { assert.equal(branchOf(workdir), config.ownBranch === false ? 'main' : 'studio/app-1'); fs.writeFileSync(path.join(workdir, 'b.txt'), 'b'); }
    if (c.role === 'audit') fs.writeFileSync(path.join(c.workdir, 'audit.json'), JSON.stringify(audit({ A: 'pass', B: 'pass' })));
    const record: RunRecord = { schema: 1, role: c.role, runId: 'app-1', round: 1, cli: 'fake', cliVersion: null, models: [], authMode: 'subscription', authSource: null, durationMs: 1, turns: 1, tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
      costUsd: 0.1, costBasis: 'list', endReason: 'completed', isError: false, toolCalls: 0, outsideAttempts: [], escapes: [], deniedOps: [], secretScan: { workdir: [], log: [], clean: true }, parseWarnings: 0, allowedRead: [] };
    return { status: 'done', record, recordPath: path.join(dir.root, 'rounds', `${++n}.record.json`), reportText: 'r' };
  } };
  return { workdir, dir, deps, base };
}

test('the work goes to studio/<run id>; the branch it came from stays, then takes it in', async () => {
  const f = setup({}, (w) => fs.writeFileSync(path.join(w, 'a.txt'), 'not committed'));
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  assert.deepEqual([state.branch, state.fromBranch, branchOf(f.workdir)], ['studio/app-1', 'main', 'studio/app-1']);
  assert.equal(git(f.workdir, 'rev-parse', 'main'), f.base);
  const w = () => branchWork(f.workdir, 'studio/app-1', 'main')!;
  assert.ok(w().commits >= 2 && w().behind === 0 && w().clean && w().size.files === 2);
  goBack(f.workdir, w());
  assert.deepEqual([branchOf(f.workdir), fs.readFileSync(path.join(f.workdir, 'a.txt'), 'utf8'), fs.existsSync(path.join(f.workdir, 'b.txt'))], ['main', 'a', false]);
  const got = takeIn(f.workdir, w(), { message: 'm' });
  assert.deepEqual([got.how, got.before, git(f.workdir, 'rev-parse', 'main')], ['forward', f.base, got.head]);
  assert.equal(fs.readFileSync(path.join(f.workdir, 'b.txt'), 'utf8'), 'b');
  assert.equal(w().commits, 0);
  assert.equal(branchWork(f.workdir, 'studio/none', 'main'), null);
});

test('no way back over uncommitted work, from a third branch or over an ignored file', async () => {
  const f = setup(); await runLoop(f.dir, f.deps);
  const w = () => branchWork(f.workdir, 'studio/app-1', 'main')!;
  fs.writeFileSync(path.join(f.workdir, 'c.txt'), 'c');
  assert.throws(() => goBack(f.workdir, w()), /未コミット/); assert.throws(() => takeIn(f.workdir, w(), { message: 'm' }), /未コミット/);
  fs.unlinkSync(path.join(f.workdir, 'c.txt'));
  git(f.workdir, 'checkout', '-q', '-b', 'other'); assert.throws(() => goBack(f.workdir, w()), /別のブランチ/);
  git(f.workdir, 'checkout', '-q', 'main');
  fs.appendFileSync(path.join(f.workdir, '.git', 'info', 'exclude'), 'b.txt\n'); fs.writeFileSync(path.join(f.workdir, 'b.txt'), 'my own');
  assert.throws(() => takeIn(f.workdir, w(), { message: 'm' }));
  assert.equal(fs.readFileSync(path.join(f.workdir, 'b.txt'), 'utf8'), 'my own');
});

test('both branches moved on: a merge commit, or one squashed commit; a clash puts everything back', async () => {
  const f = setup(); await runLoop(f.dir, f.deps);
  const w = () => branchWork(f.workdir, 'studio/app-1', 'main')!;
  git(f.workdir, 'checkout', '-q', 'main'); fs.writeFileSync(path.join(f.workdir, 'mine.txt'), 'x'); const before = commitAll(f.workdir, 'mine too');
  git(f.workdir, 'checkout', '-q', 'studio/app-1');
  const m = takeIn(f.workdir, w(), { message: 'took it in' });
  assert.deepEqual([m.how, git(f.workdir, 'log', '-1', '--format=%s'), fs.existsSync(path.join(f.workdir, 'mine.txt')) && fs.existsSync(path.join(f.workdir, 'b.txt'))], ['merge', 'took it in', true]);
  git(f.workdir, 'reset', '-q', '--hard', before);
  const s = takeIn(f.workdir, w(), { squash: true, message: 'one' });
  assert.deepEqual([s.how, git(f.workdir, 'rev-list', '--count', `${before}..main`)], ['squash', '1']);
  git(f.workdir, 'reset', '-q', '--hard', before); fs.writeFileSync(path.join(f.workdir, 'b.txt'), 'other'); const mine = commitAll(f.workdir, 'my b');
  git(f.workdir, 'checkout', '-q', 'studio/app-1');
  for (const squash of [false, true]) {
    assert.throws(() => takeIn(f.workdir, w(), { squash, message: 'm' }), /ぶつかる[\s\S]*b\.txt/);
    assert.deepEqual([branchOf(f.workdir), git(f.workdir, 'rev-parse', 'main'), git(f.workdir, 'status', '--porcelain')], ['studio/app-1', mine, '']);
  }
});

test('push: only what is ahead, to the named place, never forced, and not past a pre-push hook', async () => {
  const f = setup(); await runLoop(f.dir, f.deps);
  const remote = path.join(tmp(), 'far.git'); git(f.workdir, 'init', '-q', '--bare', remote);
  assert.equal(pushTarget(f.workdir, 'main'), null, 'no remote');
  git(f.workdir, 'remote', 'add', 'origin', remote);
  const first = pushTarget(f.workdir, 'main')!;
  assert.deepEqual([first.isNew, first.ahead, first.url, first.remoteBranch, first.hook], [true, 1, remote, 'main', false]);
  await push(f.workdir, first);
  assert.equal(git(remote, 'rev-parse', 'main'), f.base);
  assert.deepEqual(branchWork(f.workdir, 'studio/app-1', 'main')!.pushes.map((p) => p.branch), ['studio/app-1'], 'main has nothing to send');
  // Someone else pushed meanwhile: refused, and said how to go on.
  const other = path.join(tmp(), 'other'); git(f.workdir, 'clone', '-q', '-b', 'main', remote, other); git(other, 'commit', '-q', '--allow-empty', '-m', 'theirs'); git(other, 'push', '-q', 'origin', 'HEAD:main');
  const theirs = git(remote, 'rev-parse', 'main');
  takeIn(f.workdir, branchWork(f.workdir, 'studio/app-1', 'main')!, { message: 'm' });
  await assert.rejects(push(f.workdir, pushTarget(f.workdir, 'main')!), /git pull/);
  assert.equal(git(remote, 'rev-parse', 'main'), theirs);
  fs.mkdirSync(path.join(f.workdir, '.git', 'hooks'), { recursive: true }); fs.writeFileSync(path.join(f.workdir, '.git', 'hooks', 'pre-push'), '#!/bin/sh\n', { mode: 0o755 });
  assert.equal(pushTarget(f.workdir, 'studio/app-1')!.hook, true);
  await assert.rejects(push(f.workdir, pushTarget(f.workdir, 'studio/app-1')!), /pre-push/);
});

test('the page: the report, a later run on the same branch finds where it came from, and only what was shown is taken in or sent', async () => {
  const root = tmp(); const w = path.join(root, 'App'); fs.mkdirSync(w); git(w, 'init', '-q', '-b', 'trunk'); fs.writeFileSync(path.join(w, 'a.txt'), 'a'); const base = commitAll(w, 'one');
  git(w, 'checkout', '-q', '-b', 'studio/app-1'); fs.writeFileSync(path.join(w, 'b.txt'), 'b\nb\n'); const head = commitAll(w, 'work');
  const runs = path.join(root, 'projects', 'app', 'runs');
  const put = (id: string, more: object, a = audit({ A: 'pass', B: 'pass', C: 'unverifiable' })) => {
    const loop = path.join(runs, id, 'loop'); fs.mkdirSync(path.join(loop, 'audits'), { recursive: true });
    fs.writeFileSync(path.join(loop, 'criteria.json'), JSON.stringify({ ...CRIT, items: CRIT.items.map((i) => (i.id === 'A' ? { ...i, text: 'The request is done' } : i)) }));
    fs.writeFileSync(path.join(loop, 'audits', 'r1-a1.json'), JSON.stringify(a));
    const run = (role: string, x = {}) => ({ role, endReason: 'completed', escapes: 0, ...x });
    fs.writeFileSync(path.join(loop, 'state.json'), JSON.stringify({ runId: id, createdAt: 't', config: { workdir: w, limits: { maxCostUsd: 9 }, build: { model: 'b', auth: 'subscription' }, audit: { model: 'a', auth: 'subscription' } }, branch: 'studio/app-1', costUsd: 1, elapsedMs: 60000, passHistory: [2],
      attempts: [{ round: 1, attempt: 1, phase: 'judged', baseCommit: base, buildCommit: head, auditFile: 'loop/audits/r1-a1.json', runs: [run('build'), run('lens-code-review', { failed: true, endReason: 'budget_exhausted' }), run('audit')] }],
      accepted: { round: 1, attempt: 1, commit: head, auditFile: 'loop/audits/r1-a1.json' }, final: { kind: 'done', reason: 'done', detail: '', at: 't' }, ...more }));
  };
  put('app-1', { fromBranch: 'trunk' });
  put('app-2', { final: { kind: 'aborted', reason: 'limit', detail: '', at: 't' } }, { ...audit({ A: 'pass', B: 'pass' }), forPerson: { summary: '直りました。', items: [{ id: 'A', text: '画面で見ました。' }], fixed: [], left: ['遅い'], unchecked: [] } });
  const { url, server } = await serve({ root, port: 0, token: 'T' });
  try {
    const at = url.split(/[?#]/)[0]!.replace(/\/$/, '');
    const call = async (p: string, body?: object) => { const r = await fetch(at + p, { headers: { 'x-studio-token': 'T', 'content-type': 'application/json' }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) }); return { code: r.status, data: await r.json() as any }; };
    const view = async (id: string) => (await call(`/api/run?project=app&id=${id}`)).data;
    const one = (await view('app-1')).report;
    assert.deepEqual([one.passed, one.total, one.plain, one.gaps, one.unchecked, one.items[0].text, one.change.files, one.change.added], [2, 2, false, ['1巡目のコードレビュー（費用切れ）'], ['c'], '依頼したことが済んでいる', 1, 2]);
    const d = await view('app-2');
    assert.deepEqual([d.report.summary, d.report.items[0].note, d.report.left, d.work.from, d.work.checked], ['直りました。', '画面で見ました。', ['遅い'], 'trunk', false]);
    const ask = { project: 'app', id: 'app-2', action: 'merge', head, fromHead: base };
    assert.match((await call('/api/run-branch', ask)).data.error, /完了していません/);
    assert.match((await call('/api/run-branch', { ...ask, unchecked: true, head: base })).data.error, /変わりました/);
    assert.equal((await call('/api/run-branch', { ...ask, unchecked: true, squash: true })).code, 200);
    const after = (await view('app-2')).work;
    assert.deepEqual([after.taken.how, after.taken.undo, after.current], ['squash', true, 'trunk']);
    assert.match((await call('/api/run-branch', { ...ask, unchecked: true, fromHead: after.fromHead })).data.error, /もう取り込んで/);
    const remote = path.join(root, 'far.git'); git(w, 'init', '-q', '--bare', remote); git(w, 'remote', 'add', 'origin', remote);
    const p = (await view('app-2')).work.pushes[0];
    assert.equal((await call('/api/run-push', { project: 'app', id: 'app-2', ...p, url: 'elsewhere' })).code, 409);
    assert.equal((await call('/api/run-push', { project: 'app', id: 'app-2', ...p })).code, 200);
    assert.equal(git(remote, 'rev-parse', 'trunk'), git(w, 'rev-parse', 'trunk'));
  } finally { server.close(); }
});

test('a taken name stops the run before any role; it goes on once the name is free. Off, or a review: no branch', async () => {
  const f = setup({}, (w) => git(w, 'branch', 'studio/app-1'));
  const s = (await runLoop(f.dir, f.deps)).state;
  assert.deepEqual([s.final?.reason, s.costUsd, branchOf(f.workdir)], ['workdir-changed', 0, 'main']);
  assert.match(explainRun(s, 'aborted', null)!.title, /専用のブランチ/);
  git(f.workdir, 'branch', '-D', 'studio/app-1'); assert.ok(reopen(f.dir));
  assert.equal((await runLoop(f.dir, f.deps)).state.final?.kind, 'done');
  const off = setup({ ownBranch: false }); await runLoop(off.dir, off.deps);
  assert.equal(git(off.workdir, 'branch', '--format=%(refname:short)'), 'main');
  const r = setup({ playbook: 'review' }); await runLoop(r.dir, r.deps);
  assert.equal(git(r.workdir, 'branch', '--format=%(refname:short)'), 'main');
});

test('the setting: kept apart from the other settings, given to every run that changes files, told in the git check, switched over HTTP', async () => {
  assert.equal(checkOptions({}).ownBranch, undefined);
  const home = tmp(); const had = process.env.HOME; process.env.HOME = home; const root = path.join(home, 'studio', 'projects'); fs.mkdirSync(root, { recursive: true });
  const w = path.join(home, 'code', 'App'); fs.mkdirSync(w, { recursive: true }); git(w, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(w, 'a.txt'), 'a'); commitAll(w, 'one'); fs.writeFileSync(path.join(w, 'a.txt'), 'b');
  const { project } = await importFolder(root, { name: 'app', source: w, inPlace: true });
  const { url, server } = await serve({ root, port: 0, token: 'T' });
  try {
    const base = url.split(/[?#]/)[0]!.replace(/\/$/, '');
    const get = async () => (await fetch(`${base}/api/git-check?project=app`, { headers: { 'x-studio-token': 'T' } })).json() as Promise<any>;
    const before = await get();
    assert.equal(before.ownBranch, false);
    const p = updateOptions(project.runsRoot, { ownBranch: true });
    const after = await get();
    assert.equal(after.ownBranch, true); assert.match(after.check.info.join(), /専用のブランチ/); assert.notEqual(after.check.fingerprint, before.check.fingerprint);
    assert.equal(updateOptions(project.runsRoot, { maxRounds: 2 }).options.ownBranch, true);
    const own = (a: string[]) => a.includes('--own-branch');
    const plan = { runId: 'x', request: 'r', spec: 's', criteria: 'c' };
    const n = (playbook: string) => nextArgs(p, 'x', { playbook, title: 't', request: 'r', maxCostUsd: 1 }, { request: 'r' });
    const build: Project = { ...p, options: checkOptions({ ownBranch: true }) };
    assert.deepEqual([own(fixArgs(p, plan, 1)), own(loopArgs(build, 'x')), own(n('refactor')), own(n('review')), own(n('inspect'))], [true, true, true, false, false]);
  } finally { server.close(); process.env.HOME = had; }
  assert.match(gitCheck(w, true).confirm.join(), /元のブランチに戻ると/);
});

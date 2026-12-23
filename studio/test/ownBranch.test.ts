/** A run on its own branch: the person's branch stays as it was, and the way back. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { explainRun } from '../src/explain.ts';
import { branchOf, commitAll, gitCheck, leaveOwnBranch, ownBranchState } from '../src/gitOps.ts';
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
  const dir = openRunDir(path.join(root, 'work-studio-runs'), 'app-1');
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
  const o = ownBranchState(f.workdir, 'studio/app-1', 'main')!;
  assert.ok(o.commits >= 2 && o.canMerge && o.clean);
  leaveOwnBranch(f.workdir, o, false);
  assert.deepEqual([branchOf(f.workdir), fs.readFileSync(path.join(f.workdir, 'a.txt'), 'utf8'), fs.existsSync(path.join(f.workdir, 'b.txt'))], ['main', 'a', false]);
  leaveOwnBranch(f.workdir, ownBranchState(f.workdir, 'studio/app-1', 'main')!, true);
  assert.equal(fs.readFileSync(path.join(f.workdir, 'b.txt'), 'utf8'), 'b');
  assert.equal(ownBranchState(f.workdir, 'studio/app-1', 'main')!.commits, 0);
  assert.equal(ownBranchState(f.workdir, 'studio/none', 'main'), null);
});

test('no way back over uncommitted work, from a third branch, over an ignored file, or into a branch that moved on', async () => {
  const f = setup(); await runLoop(f.dir, f.deps);
  const st = () => ownBranchState(f.workdir, 'studio/app-1', 'main')!;
  fs.writeFileSync(path.join(f.workdir, 'c.txt'), 'c');
  assert.throws(() => leaveOwnBranch(f.workdir, st(), false), /未コミット/);
  fs.unlinkSync(path.join(f.workdir, 'c.txt'));
  git(f.workdir, 'checkout', '-q', '-b', 'other'); assert.throws(() => leaveOwnBranch(f.workdir, st(), false), /別のブランチ/);
  git(f.workdir, 'checkout', '-q', 'main');
  fs.appendFileSync(path.join(f.workdir, '.git', 'info', 'exclude'), 'b.txt\n'); fs.writeFileSync(path.join(f.workdir, 'b.txt'), 'my own');
  assert.throws(() => leaveOwnBranch(f.workdir, st(), true));
  assert.equal(fs.readFileSync(path.join(f.workdir, 'b.txt'), 'utf8'), 'my own');
  fs.writeFileSync(path.join(f.workdir, 'a.txt'), 'later'); commitAll(f.workdir, 'mine too');
  assert.equal(st().canMerge, false); assert.throws(() => leaveOwnBranch(f.workdir, st(), true), /先に進んで/);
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

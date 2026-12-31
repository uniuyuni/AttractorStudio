/** A run in a copy of the person's folder: the folder stays as it was until it takes the work in. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { branchWork } from '../src/branchWork.ts';
import { chainFolder, folderProblem, type FixChain } from '../src/fixChain.ts';
import { branchOf, commitAll, gitCheck, headOf } from '../src/gitOps.ts';
import { importFolder } from '../src/importFolder.ts';
import { DEFAULT_LIMITS } from '../src/judge.ts';
import { createLoop, runLoop, type LoopDeps } from '../src/loop.ts';
import { nextArgs } from '../src/nextRun.ts';
import { checkOptions, fixArgs, loopArgs, updateOptions } from '../src/projects.ts';
import type { RunRecord } from '../src/record.ts';
import { openRunDir } from '../src/runDir.ts';
import { serve } from '../src/serve.ts';
import { bringBranch, copyDirFor, copyProblem, makeCopy, runFolder, takeFromCopy } from '../src/workCopy.ts';
import { audit } from './auditkit.ts';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-copy-')));
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...a], { cwd: dir, encoding: 'utf8' }).trim();
const CRIT = { schema: 1, title: 't', items: [{ id: 'A', text: 'a', required: true, how: 'h' }, { id: 'B', text: 'b', required: true, how: 'h' }, { id: 'C', text: 'c', required: false, how: 'h' }] };
const read = (d: string, f: string) => fs.readFileSync(path.join(d, f), 'utf8');

/** The person's folder on `main` with one commit and one change that is not committed. */
function folder() {
  const root = tmp(); const mine = path.join(root, 'mine'); fs.mkdirSync(mine);
  git(mine, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(mine, 'a.txt'), 'a\n'); fs.writeFileSync(path.join(mine, '.gitignore'), 'built/\n'); const base = commitAll(mine, 'mine');
  fs.mkdirSync(path.join(mine, 'built')); fs.writeFileSync(path.join(mine, 'built', 'x'), 'x');
  return { root, mine, base };
}

/** A whole run in a copy of `mine`, whose builder writes b.txt. */
async function runInCopy(f: ReturnType<typeof folder>, id = 'app-1') {
  const runsRoot = path.join(f.root, 'projects', 'app');
  const copy = copyDirFor(runsRoot, id);
  const { of } = makeCopy(f.mine, copy);
  const dir = openRunDir(runsRoot, id);
  fs.writeFileSync(path.join(f.root, 'spec.md'), 'SPEC'); fs.writeFileSync(path.join(f.root, 'criteria.json'), JSON.stringify(CRIT));
  createLoop({ dir, specFile: path.join(f.root, 'spec.md'), criteriaFile: path.join(f.root, 'criteria.json'), now: 't0', config: {
    workdir: copy, snapshotsRoot: path.join(f.root, 'snaps'), limits: DEFAULT_LIMITS, roleTimeoutMs: 1000, build: { model: 'b', auth: 'subscription' }, audit: { model: 'a', auth: 'subscription' },
    cli: 'fake', council: { off: true }, selfCheck: false, ownBranch: true, copyOf: of } });
  let n = 0;
  const deps: LoopDeps = { now: () => 'tN', log: () => {}, async runRole(c) {
    if (c.role === 'build') fs.writeFileSync(path.join(copy, 'b.txt'), 'b\n');
    if (c.role === 'audit') fs.writeFileSync(path.join(c.workdir, 'audit.json'), JSON.stringify(audit({ A: 'pass', B: 'pass' })));
    const record: RunRecord = { schema: 1, role: c.role, runId: id, round: 1, cli: 'fake', cliVersion: null, models: [], authMode: 'subscription', authSource: null, durationMs: 1, turns: 1, tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
      costUsd: 0.1, costBasis: 'list', endReason: 'completed', isError: false, toolCalls: 0, outsideAttempts: [], escapes: [], deniedOps: [], secretScan: { workdir: [], log: [], clean: true }, parseWarnings: 0, allowedRead: [] };
    return { status: 'done', record, recordPath: path.join(dir.root, 'rounds', `${++n}.record.json`), reportText: 'r' };
  } };
  const { state } = await runLoop(dir, deps);
  return { copy, of, dir, state, runsRoot };
}

test('the copy: the last commit of the branch, no way back to the folder, and the folder untouched', () => {
  const f = folder(); fs.writeFileSync(path.join(f.mine, 'a.txt'), 'not committed\n');
  const before = git(f.mine, 'status', '--porcelain');
  const dest = path.join(f.root, 'home', 'copies', 'app', 'app-1');
  const made = makeCopy(f.mine, dest);
  assert.deepEqual(made, { of: { dir: f.mine, branch: 'main', head: f.base }, left: 1 });
  assert.deepEqual([read(dest, 'a.txt'), branchOf(dest), headOf(dest), git(dest, 'remote'), fs.existsSync(path.join(dest, 'built'))], ['a\n', 'main', f.base, '', false]);
  assert.deepEqual([git(f.mine, 'status', '--porcelain'), git(f.mine, 'branch', '--format=%(refname:short)'), read(f.mine, 'a.txt')], [before, 'main', 'not committed\n']);
  assert.throws(() => makeCopy(f.mine, dest), /空ではありません/);
});

test('no copy of a folder without git, without a commit or without a branch; nothing is left behind', () => {
  const root = tmp(); const plain = path.join(root, 'plain'); fs.mkdirSync(plain); fs.writeFileSync(path.join(plain, 'a'), 'a');
  assert.match(copyProblem(plain)!, /git のリポジトリ/);
  git(plain, 'init', '-q', '-b', 'main'); assert.match(copyProblem(plain)!, /コミットが1つ以上/);
  commitAll(plain, 'one'); assert.equal(copyProblem(plain), null);
  git(plain, 'checkout', '-q', '--detach'); assert.match(copyProblem(plain)!, /detached/);
  assert.throws(() => makeCopy(plain, path.join(root, 'c')), /detached/); assert.equal(fs.existsSync(path.join(root, 'c')), false);
});

test('a run in the copy: the folder has nothing of it until it takes the work in, then all of it', async () => {
  const f = folder();
  const r = await runInCopy(f);
  assert.equal(r.state.final?.kind, 'done', JSON.stringify(r.state.final));
  assert.deepEqual([r.state.branch, r.state.fromBranch, branchOf(r.copy)], ['studio/app-1', 'main', 'studio/app-1']);
  assert.deepEqual([headOf(f.mine), git(f.mine, 'branch', '--format=%(refname:short)'), fs.existsSync(path.join(f.mine, 'b.txt')), git(f.mine, 'status', '--porcelain')], [f.base, 'main', false, '']);
  const shown = branchWork(r.copy, 'studio/app-1', 'main', r.of)!;
  assert.deepEqual([shown.origin, shown.commits > 0, shown.pushes], [{ dir: f.mine, copy: r.copy, branch: 'main', there: true, current: 'main', clean: true, behind: 0 }, true, []]);
  const got = takeFromCopy(r.copy, r.of, shown, { message: 'm' });
  assert.deepEqual([got.how, got.into, got.before, headOf(f.mine), read(f.mine, 'b.txt'), branchOf(f.mine)], ['forward', 'main', f.base, shown.head, 'b\n', 'main']);
  assert.ok(fs.existsSync(path.join(f.mine, 'built', 'x'))); // what git ignores there stays
  assert.throws(() => takeFromCopy(r.copy, r.of, shown, { message: 'm' }), /もう「main」に入っています/);
});

test('the folder moved on meanwhile: both are joined; a clash, uncommitted work or another branch there leave it as it was', async () => {
  const f = folder();
  const r = await runInCopy(f);
  fs.writeFileSync(path.join(f.mine, 'c.txt'), 'c\n'); const moved = commitAll(f.mine, 'meanwhile');
  const shown = () => branchWork(r.copy, 'studio/app-1', 'main', r.of)!;
  assert.equal(shown().origin!.behind, 1);
  fs.writeFileSync(path.join(f.mine, 'd.txt'), 'd'); assert.equal(shown().origin!.clean, false);
  assert.throws(() => takeFromCopy(r.copy, r.of, shown(), { message: 'm' }), /未コミット/);
  assert.equal(git(f.mine, 'branch', '--format=%(refname:short)'), 'main'); // not even the branch came over
  fs.unlinkSync(path.join(f.mine, 'd.txt'));
  git(f.mine, 'checkout', '-q', '-b', 'other'); assert.throws(() => takeFromCopy(r.copy, r.of, shown(), { message: 'm' }), /別のブランチ/); git(f.mine, 'checkout', '-q', 'main');
  assert.throws(() => takeFromCopy(r.copy, r.of, { ...shown(), head: f.base }, { message: 'm' }), /変わりました/);
  const got = takeFromCopy(r.copy, r.of, shown(), { message: 'joined' });
  assert.deepEqual([got.how, got.before, read(f.mine, 'b.txt'), read(f.mine, 'c.txt')], ['merge', moved, 'b\n', 'c\n']);

  const g = folder(); const q = await runInCopy(g);
  fs.writeFileSync(path.join(g.mine, 'b.txt'), 'mine\n'); const theirs = commitAll(g.mine, 'the same file');
  assert.throws(() => takeFromCopy(q.copy, q.of, branchWork(q.copy, 'studio/app-1', 'main', q.of)!, { message: 'm' }), /ぶつかる/);
  assert.deepEqual([headOf(g.mine), read(g.mine, 'b.txt'), git(g.mine, 'status', '--porcelain')], [theirs, 'mine\n', '']);
  fs.rmSync(g.mine, { recursive: true }); assert.equal(branchWork(q.copy, 'studio/app-1', 'main', q.of)!.origin!.there, false);
  assert.throws(() => bringBranch(q.copy, q.of, 'studio/app-1'), /見つからない/);
});

test('the setting: given to every run that changes files, not in the cloud, told in the git check', async () => {
  assert.equal(checkOptions({}).workCopy, undefined); assert.equal(checkOptions({ workCopy: true }).workCopy, true);
  const home = tmp(); const had = process.env.HOME; process.env.HOME = home; const root = path.join(home, 'studio', 'projects'); fs.mkdirSync(root, { recursive: true });
  const w = path.join(home, 'code', 'App'); fs.mkdirSync(w, { recursive: true }); git(w, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(w, 'a.txt'), 'a'); commitAll(w, 'one'); fs.writeFileSync(path.join(w, 'a.txt'), 'b');
  const { project } = await importFolder(root, { name: 'app', source: w, inPlace: true });
  const { url, server } = await serve({ root, port: 0, token: 'T' });
  try {
    const base = url.split(/[?#]/)[0]!.replace(/\/$/, '');
    const get = async () => (await fetch(`${base}/api/git-check?project=app`, { headers: { 'x-studio-token': 'T' } })).json() as Promise<any>;
    const before = await get();
    assert.equal(before.workCopy, false); assert.match(before.check.confirm.join(), /最初のコミット/);
    const r = await fetch(`${base}/api/project-options`, { method: 'POST', headers: { 'x-studio-token': 'T', 'content-type': 'application/json' }, body: JSON.stringify({ project: 'app', options: { workCopy: true } }) });
    assert.equal(r.status, 200);
    const after = await get();
    assert.equal(after.workCopy, true); assert.match(after.check.confirm.join(), /写しに入りません/); assert.match(after.check.info.join(), /写しを作り/); assert.notEqual(after.check.fingerprint, before.check.fingerprint);
    const p = updateOptions(project.runsRoot, { ownBranch: true });
    const flags = (a: string[]) => a.filter((x) => x === '--in-copy' || x === '--own-branch');
    const plan = { runId: 'x', request: 'r', spec: 's', criteria: 'c' };
    const n = (playbook: string) => nextArgs(p, 'x', { playbook, title: 't', request: 'r', maxCostUsd: 1 }, { request: 'r' });
    assert.deepEqual([flags(fixArgs(p, plan, 1)), flags(n('quick-fix')), flags(n('inspect'))], [['--in-copy'], ['--in-copy'], []]);
    const cloud = { ...p, options: { ...p.options, place: 'cloud' as const } };
    assert.deepEqual(flags(fixArgs(cloud, plan, 1)), ['--own-branch']);
    assert.deepEqual(flags(loopArgs({ ...p, options: { ...p.options, playbook: undefined } }, 'x')), ['--in-copy']);
  } finally { server.close(); process.env.HOME = had; }
  const plain = tmp(); fs.writeFileSync(path.join(plain, 'a'), 'a');
  assert.match(gitCheck(plain, false, true).blocking.join(), /写しを作れません/);
});

test('the groups of a fix chain work in the first group\'s copy', async () => {
  const f = folder();
  const r = await runInCopy(f, 'fix-1');
  const reviewRoot = path.join(r.runsRoot, 'runs', 'review-1');
  const c = { baseCommit: f.base, batches: [{ runId: 'fix-1', ids: ['F1'] }, { runId: 'fix-2', ids: ['F2'] }] } as unknown as FixChain;
  assert.equal(chainFolder(reviewRoot, c, f.mine), r.copy);
  assert.equal(chainFolder(reviewRoot, { ...c, batches: [{ runId: 'none', ids: [] }] } as unknown as FixChain, f.mine), f.mine);
  fs.writeFileSync(path.join(f.mine, 'a.txt'), 'not committed\n');
  assert.match(folderProblem(f.mine, c)!, /未コミット/); assert.equal(folderProblem(f.mine, c, true), null); // the first group copies the last commit
  assert.equal(folderProblem(r.copy, { ...c, head: headOf(r.copy), branch: 'studio/fix-1' } as FixChain, true), null);
});

test('where a run works: its own new copy, the copy it began in, the copy of the run it follows, or the folder', () => {
  const f = folder(); const runsRoot = path.join(f.root, 'projects', 'app');
  assert.deepEqual(runFolder({ folder: f.mine, runsRoot, runId: 'a-1', inCopy: false }), { workdir: f.mine, fresh: null, left: 0 });
  const made = runFolder({ folder: f.mine, runsRoot, runId: 'a-1', inCopy: true });
  assert.deepEqual([made.workdir, made.fresh, made.copyOf, headOf(made.workdir)], [fs.realpathSync(copyDirFor(runsRoot, 'a-1')), made.workdir, { dir: f.mine, branch: 'main', head: f.base }, f.base]);
  const begun = { workdir: made.workdir, copyOf: made.copyOf };
  assert.deepEqual(runFolder({ folder: f.mine, runsRoot, runId: 'a-1', inCopy: true, begun }), { workdir: made.workdir, fresh: null, left: 0 }); // no second copy
  assert.deepEqual(runFolder({ folder: f.mine, runsRoot, runId: 'a-1', inCopy: true, begun: { workdir: f.mine } }).workdir, f.mine); // it began in the folder: it stays there
  assert.deepEqual(runFolder({ folder: made.workdir, runsRoot, runId: 'a-2', inCopy: false, sameAs: { id: 'a-1', config: begun } }), { workdir: made.workdir, copyOf: made.copyOf, fresh: null, left: 0 });
  assert.throws(() => runFolder({ folder: f.mine, runsRoot, runId: 'a-2', inCopy: false, sameAs: { id: 'a-1', config: begun } }), /did not work in this copy/);
  assert.throws(() => runFolder({ folder: f.mine, runsRoot, runId: 'a-2', inCopy: false, sameAs: { id: 'a-0' } }), /did not work in this copy/);
});

test('the page: shows the folder the copy came from, takes in only what was shown, and is about that folder afterwards', async () => {
  const f = folder();
  const r = await runInCopy(f);
  const { url, server } = await serve({ root: f.root, port: 0, token: 'T' });
  try {
    const at = url.split(/[?#]/)[0]!.replace(/\/$/, '');
    const call = async (p: string, body?: object) => { const x = await fetch(at + p, { headers: { 'x-studio-token': 'T', 'content-type': 'application/json' }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) }); return { code: x.status, data: await x.json() as any }; };
    const work = async () => (await call('/api/run?project=app&id=app-1')).data.work;
    const w = await work();
    assert.deepEqual([w.name, w.from, w.origin.dir, w.origin.branch, w.origin.clean, w.taken, w.checked], ['studio/app-1', 'main', f.mine, 'main', true, null, true]);
    const ask = { project: 'app', id: 'app-1', action: 'merge', head: w.head, fromHead: w.fromHead };
    assert.match((await call('/api/run-branch', { ...ask, action: 'back' })).data.error, /戻すブランチがありません/);
    assert.match((await call('/api/run-branch', { ...ask, head: f.base })).data.error, /変わりました/);
    assert.equal(fs.existsSync(path.join(f.mine, 'b.txt')), false);
    assert.equal((await call('/api/run-branch', ask)).code, 200);
    assert.deepEqual([read(f.mine, 'b.txt'), headOf(f.mine), branchOf(f.mine)], ['b\n', w.head, 'main']);
    const after = await work();
    assert.deepEqual([after.origin, after.taken.into, after.taken.how, after.commits, after.current], [undefined, 'main', 'forward', 0, 'main']);
    assert.equal((await call('/api/run-branch', ask)).code, 409); // a second press changes nothing
    assert.equal(headOf(f.mine), w.head);
  } finally { server.close(); }
});

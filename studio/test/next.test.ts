import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadCatalog } from '../src/catalog.ts';
import { adoptInspection, createProject, createBlank, nextRunId, updateOptions, type Project } from '../src/projects.ts';
import { builtOver, changesSince, checkNextRun, guardNote, guardViolations, isTestPath, nextArgs, nextSteps, prepareNextRun, startable } from '../src/nextRun.ts';
import { explainRun, parsePreflightDetail } from '../src/explain.ts';
import type { LoopState } from '../src/loopState.ts';

const CRIT = { schema: 1, title: 't', items: [{ id: 'F1', text: 'prints hello', required: true, how: 'run it' }, { id: 'F2', text: 'prints bye', required: true, how: 'run it' }] };
const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' });

function specProject(): Project {
  return createProject(tmp('next-'), { name: 'hello', spec: 'Print hello.', criteria: CRIT, options: { maxCostUsd: 4, testCmd: 'npm test' } });
}
function existingProject(): Project {
  const root = tmp('next-');
  fs.mkdirSync(path.join(root, 'work', 'app'), { recursive: true });
  return adoptInspection(root, { name: 'app', request: 'look at it', options: { vm: 'studio-swift', testCmd: 'swift test' } });
}

/** A finished run folder with one audit. */
function fakeRun(p: Project, id: string, s: Partial<LoopState>, audit?: object): string {
  const root = path.join(p.runsRoot, 'runs', id);
  fs.mkdirSync(path.join(root, 'loop', 'audits'), { recursive: true });
  fs.writeFileSync(path.join(root, 'loop', 'criteria.json'), JSON.stringify(CRIT));
  if (audit) fs.writeFileSync(path.join(root, 'loop', 'audits', 'r1-a1.json'), JSON.stringify(audit));
  const state = {
    schema: 1, runId: id, createdAt: '2026-12-19T00:00:00Z', attempts: [{ round: 1, attempt: 1, phase: 'judged', auditFile: audit ? 'loop/audits/r1-a1.json' : null, runs: [] }],
    accepted: null, passHistory: [1], knownMutations: [], costUsd: 5, elapsedMs: 0, final: null,
    config: { workdir: p.workdir, limits: { maxRounds: 3, maxCostUsd: 6, maxTotalMs: 1 }, playbook: 'build' }, ...s,
  };
  fs.writeFileSync(path.join(root, 'loop', 'state.json'), JSON.stringify(state));
  return root;
}

test('a next run is checked against what this project can start; playbooks for existing code bring their own spec and file rule', () => {
  const c = loadCatalog();
  const sp = specProject();
  const ex = existingProject();
  assert.ok(startable(c, sp).some((b) => b.id === 'build'));
  assert.ok(!startable(c, ex).some((b) => b.id === 'build'), 'no build without a specification');
  assert.deepEqual([startable(c, sp).some((b) => b.id === 'auto'), startable(c, ex).some((b) => b.id === 'auto')], [true, false], 'nor the same goal with a free way');
  const free = checkNextRun({ playbook: 'auto', title: 'x', request: '', maxCostUsd: 3 }, c, sp).next!;
  const own = prepareNextRun(sp, free, 'sp-2', c);
  assert.deepEqual([path.basename(own.spec!), path.basename(own.criteria!), nextArgs(sp, 'sp-2', free, own, c).slice(0, 3)], ['spec.md', 'criteria.json', ['loop', '--playbook', 'auto']]);
  assert.equal(own.spec, prepareNextRun(sp, { ...free, playbook: 'build' }, 'sp-3', c).spec, 'the project\'s own specification, as for a build');
  for (const id of ['refactor', 'add-tests', 'restructure', 'diagnose', 'define', 'quick-fix', 'inspect']) assert.ok(startable(c, ex).some((b) => b.id === id), id);
  assert.match(checkNextRun({ playbook: 'build', title: 'x', request: 'y', maxCostUsd: 3 }, c, ex).problems.join(), /始められません/);
  assert.match(checkNextRun({ playbook: 'refactor', title: 'x', request: '', maxCostUsd: 3 }, c, ex).problems.join(), /依頼の文が要ります/);
  assert.match(checkNextRun({ playbook: 'refactor', title: 'x', request: 'y', maxCostUsd: 99 }, c, ex).problems.join(), /費用の上限/);
  const ok = checkNextRun({ playbook: 'refactor', title: ' 長い関数を分ける ', request: 'split f()', maxCostUsd: 3.456, from: 'app-1' }, c, ex);
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.next!.title, '長い関数を分ける'); assert.equal(ok.next!.maxCostUsd, 3.46);

  const f = prepareNextRun(ex, ok.next!, 'app-2', c);
  assert.match(fs.readFileSync(f.request, 'utf8'), /^# 長い関数を分ける\n\nsplit f\(\)/);
  assert.match(fs.readFileSync(f.spec!, 'utf8'), /Refactor an existing project/);
  assert.ok(JSON.parse(fs.readFileSync(f.criteria!, 'utf8')).items.some((i: { id: string }) => i.id === 'G1'));
  const a = nextArgs(ex, 'app-2', ok.next!, f, c);
  assert.deepEqual(a.slice(0, 3), ['loop', '--playbook', 'refactor']);
  for (const x of ['--compare-base', '--vm', '--test-cmd']) assert.ok(a.includes(x), x);
  assert.equal(a[a.indexOf('--max-cost') + 1], '3.46');

  // a quick fix on a project with its own spec is judged by that spec and criteria
  const q = checkNextRun({ playbook: 'quick-fix', title: 'x', request: 'fix F2', maxCostUsd: 2 }, c, sp).next!;
  const fq = prepareNextRun(sp, q, 'hello-2', c);
  assert.equal(fq.spec, path.join(sp.runsRoot, 'project', 'spec.md'));
  // an inspection gets only the request; the default inspection spec is the loop's
  const d = checkNextRun({ playbook: 'diagnose', title: 'x', request: 'why does it hang', maxCostUsd: 2 }, c, ex).next!;
  const fd = prepareNextRun(ex, d, 'app-3', c);
  assert.equal(fd.spec, undefined);
  assert.ok(!nextArgs(ex, 'app-3', d, fd, c).includes('--compare-base'));
});

test('the file rule: tests-only allows only tests; tests-unchanged allows new tests but not edits to old ones', () => {
  for (const f of ['test/a.test.ts', 'Tests/AppTests/GitTests.swift', 'src/x.spec.js', 'pkg/foo_test.go', 'tests/test_x.py', 'app/__tests__/a.js']) assert.ok(isTestPath(f), f);
  for (const f of ['src/a.ts', 'Sources/App/Git.swift', 'README.md', 'testing.md']) assert.ok(!isTestPath(f), f);
  const dir = tmp('guard-');
  fs.mkdirSync(path.join(dir, 'test')); fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'test', 'old.test.ts'), 'a'); fs.writeFileSync(path.join(dir, 'src', 'a.ts'), 'a');
  git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'base');
  const base = git(dir, 'rev-parse', 'HEAD').trim();
  fs.writeFileSync(path.join(dir, 'test', 'new.test.ts'), 'b');
  assert.deepEqual(guardViolations('tests-only', changesSince(dir, base)), []);
  assert.deepEqual(guardViolations('tests-unchanged', changesSince(dir, base)), []);
  fs.writeFileSync(path.join(dir, 'src', 'a.ts'), 'changed');
  fs.writeFileSync(path.join(dir, 'test', 'old.test.ts'), 'changed');
  assert.deepEqual(guardViolations('tests-only', changesSince(dir, base)).map((c) => c.path), ['src/a.ts']);
  const bad = guardViolations('tests-unchanged', changesSince(dir, base));
  assert.deepEqual(bad.map((c) => c.path), ['test/old.test.ts']);
  assert.match(guardNote('tests-unchanged', bad), /G1[\s\S]*M `test\/old\.test\.ts`/);
  assert.match(guardNote('tests-only', []), /- none/);
});

test('after a run: what is still open becomes a quick fix; a finished run offers a check and tests; a stuck one a diagnosis', () => {
  const p = specProject();
  const audit = { schema: 1, items: [{ id: 'F1', verdict: 'pass', evidence: '' }, { id: 'F2', verdict: 'fail', evidence: '' }], findings: [{ severity: 'major', text: 'crashes on empty input' }, { severity: 'minor', text: 'style' }, { severity: 'critical', text: 'outside', beyondSpec: true }], claimChecks: [], mutations: [] };
  const limit = fakeRun(p, 'hello-1', { final: { kind: 'aborted', reason: 'limit', detail: 'cost cap', at: '2026-12-19T01:00:00Z' } }, audit);
  const steps = nextSteps(limit, p);
  assert.equal(steps[0]!.playbook, 'quick-fix');
  assert.match(steps[0]!.request, /F2（fail）: prints bye/);
  assert.match(steps[0]!.request, /crashes on empty input/);
  assert.doesNotMatch(steps[0]!.request, /style|outside/);
  assert.ok(steps.every((s) => checkNextRun(s, loadCatalog(), p).next), 'every candidate passes the same checks as a proposal');
  const done = fakeRun(p, 'hello-2', { final: { kind: 'done', reason: 'done', detail: '', at: '2026-12-19T02:00:00Z' } }, { ...audit, items: audit.items.map((i) => ({ ...i, verdict: 'pass' })), findings: [] });
  assert.deepEqual(nextSteps(done, p).map((s) => s.playbook), ['inspect', 'add-tests']);
  const stuck = fakeRun(p, 'hello-3', { final: { kind: 'aborted', reason: 'stalled', detail: 'no progress', at: '2026-12-19T03:00:00Z' } }, audit);
  assert.ok(nextSteps(stuck, p).some((s) => s.playbook === 'diagnose'));
  const pf = fakeRun(p, 'hello-4', { final: { kind: 'aborted', reason: 'preflight-failed', detail: 'build: x', at: '2026-12-19T04:00:00Z' } });
  assert.deepEqual(nextSteps(pf, p), [], 'the environment comes first');
});

test('why a run stopped, in Japanese, with the buttons that help', () => {
  const base = { costUsd: 0.12, config: { limits: { maxCostUsd: 6, maxRounds: 3 } }, passHistory: [] } as unknown as LoopState;
  assert.deepEqual(parsePreflightDetail('audit: preflight failed: 2 probes (home-list, cmd-1)'), { role: 'audit', probes: ['home-list', 'cmd-1'] });
  const pf = explainRun({ ...base, final: { kind: 'aborted', reason: 'preflight-failed', detail: 'audit: preflight failed (home-list, toolkit-swift)', at: '' } }, 'aborted:preflight-failed')!;
  assert.match(pf.title, /監査役は動かしていません/);
  assert.match(pf.lines.join('\n'), /ホームフォルダ/); assert.match(pf.lines.join('\n'), /道具の組 swift/);
  assert.deepEqual(pf.actions.map((a) => a.kind), ['preflight', 'settings', 'resume']);
  const sf = explainRun({ ...base, final: { kind: 'aborted', reason: 'safety', detail: 'inspect run: 1 outside-folder operation(s) not refused, secrets clean=true; see x', at: '' } }, 'aborted:safety')!;
  assert.match(sf.lines[0]!, /点検役/); assert.equal(sf.actions[0]!.kind, 'recheck');
  const late = { ...base, branch: 'studio/x', attempts: [{ round: 1, attempt: 1, auditFile: null, buildCommit: 'abcdef1234', runs: [{ role: 'build', escapes: 0, endReason: 'timeout' }, { role: 'audit', escapes: 1, flagged: ['cat ~/x'], endReason: 'timeout' }] }] } as any;
  const said = explainRun({ ...late, final: { kind: 'aborted', reason: 'safety', detail: 'audit run: 1 outside-folder operation(s) not refused, secrets clean=true; see x', at: '' } }, 'aborted:safety')!.lines.join('\n');
  for (const want of [/まだ済んでいません/, /時間切れになった役: 作る役、監査役/, /studio\/x/, /abcdef12/, /引っかかったコマンド: cat ~\/x/]) assert.match(said, want);
  const stopped = explainRun({ ...base, final: null }, 'stopped', 'round 1\nerror: spawn claude ENOENT\n')!;
  assert.match(stopped.lines.join('\n'), /最後のエラー: error: spawn claude ENOENT/);
  assert.equal(explainRun({ ...base, final: null }, 'running'), null);
  // The reason first, then whether the work can be used, how to go on, where it is, and the money last.
  const kinds = explainRun({ ...late, final: { kind: 'aborted', reason: 'limit', detail: 'cost 12 >= 12', at: '' } }, 'aborted:limit')!.points.map((p) => p.kind);
  assert.deepEqual([...new Set(kinds)], ['why', 'state', 'next', 'place', 'cost']);
  assert.equal(explainRun({ ...base, final: { kind: 'aborted', reason: 'limit', detail: 'cost cap reached', at: '' } }, 'aborted:limit')!.actions[0]!.kind, 'next');
});

test('settings change in the screen; the kind of project stays; a blank project starts from a wish', () => {
  const ex = existingProject();
  const u = updateOptions(ex.runsRoot, { maxCostUsd: 9, playbook: undefined, toolkits: ['swift'] });
  assert.equal(u.options.maxCostUsd, 9); assert.equal(u.options.playbook, 'inspect'); assert.deepEqual(u.options.toolkits, ['swift']);
  assert.throws(() => updateOptions(ex.runsRoot, { maxCostUsd: 500 }), /費用の上限/);
  assert.throws(() => updateOptions(ex.runsRoot, { testCmd: 'a\nb' }), /1行/);
  const root = tmp('blank-');
  const b = createBlank(root, 'wish', { maxCostUsd: 2 });
  assert.equal(b.options.playbook, undefined);
  assert.ok(startable(loadCatalog(), b).some((x) => x.id === 'define'));
  assert.ok(!startable(loadCatalog(), b).some((x) => x.id === 'build'));
  assert.throws(() => createBlank(root, 'wish', {}), /もうあります/);
});

test("a run's name: the project, then the playbook or the person's word; a number only when the name is taken, from 2", () => {
  const p = existingProject(); const runs = path.join(p.runsRoot, 'runs');
  const make = (tag: string) => { const id = nextRunId(p, tag); fs.mkdirSync(path.join(runs, id), { recursive: true }); return id; };
  assert.deepEqual([make('review'), make('review'), make('review'), make('Review'), make('git-badges')], ['app-review', 'app-review-2', 'app-review-3', 'app-Review-4', 'app-git-badges']);
  fs.mkdirSync(path.join(runs, 'app-1')); // an older run stays as it is
  assert.equal(make('1'), 'app-1-2');
  assert.equal(make('review-fix'), 'app-review-fix-other', '<run>-fix, <run>-fix-2... are kept for the fixes of that run');
  for (const bad of ['', '-x', 'x-', 'a..b', 'a/b', '日本語', 'x.lock', 'x'.repeat(41)]) assert.throws(() => nextRunId(p, bad), /実行の名前/, bad);
  const c = loadCatalog(); const n = { playbook: 'refactor', title: 't', request: 'r', maxCostUsd: 1 };
  assert.equal(checkNextRun({ ...n, tag: 'tidy' }, c, p).next!.tag, 'tidy');
  assert.match(checkNextRun({ ...n, tag: '../x' }, c, p).problems.join(), /実行の名前/);
});

test('a merge the person undid in the terminal no longer holds an older run back', () => {
  const dir = tmp('undone-');
  const work = path.join(dir, 'work'), runs = path.join(dir, 'runs');
  fs.mkdirSync(work);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', ...args], { cwd: work, encoding: 'utf8' }).trim();
  const commit = (m: string) => { git('commit', '-q', '--allow-empty', '-m', m); return git('rev-parse', 'HEAD'); };
  git('init', '-q', '-b', 'main');
  const before = commit('start');
  const after = commit('taken in');
  const s = { config: { workdir: work }, createdAt: '2026-01-02', branch: 'main', attempts: [{ runs: [{}] }] };
  for (const [id, state] of [['a', s], ['own', { ...s, branch: 'studio/own' }]] as const) {
    fs.mkdirSync(path.join(runs, id, 'loop'), { recursive: true });
    fs.writeFileSync(path.join(runs, id, 'loop', 'state.json'), JSON.stringify(state));
  }
  fs.writeFileSync(path.join(runs, 'own', 'loop', 'taken-in.json'), JSON.stringify({ into: 'main', at: '2026-01-03', after }));
  const over = () => builtOver(path.join(runs, 'a'), s as unknown as LoopState);
  assert.equal(over(), 'own');
  git('checkout', '-q', '-b', 'elsewhere', before);
  assert.equal(over(), 'own', 'still in the branch of the run, whatever is checked out');
  git('branch', '-q', '-f', 'main', before);
  assert.equal(over(), null);
});

test('an older run is built over once another branch was taken into its own, not before', () => {
  const runs = path.join(tmp('over-'), 'runs');
  const s = { config: {}, createdAt: '2026-01-02', branch: 'main', attempts: [{ runs: [{}] }] };
  const save = (id: string, o: object) => { fs.mkdirSync(path.join(runs, id, 'loop'), { recursive: true }); fs.writeFileSync(path.join(runs, id, 'loop', 'state.json'), JSON.stringify({ ...s, ...o })); };
  save('a', {});
  // Thirty runs on branches of their own, older and later, none taken in.
  for (let i = 0; i < 30; i++) save(`own-${i}`, { createdAt: i % 2 ? '2026-01-03' : '2026-01-01', branch: `studio/own-${i}` });
  const over = () => builtOver(path.join(runs, 'a'), s as unknown as LoopState);
  const take = (into: string, at: string) => fs.writeFileSync(path.join(runs, 'own-0', 'loop', 'taken-in.json'), JSON.stringify({ into, at }));
  assert.equal(over(), null);
  take('other', '2026-01-03');
  assert.equal(over(), null, 'taken into a branch this run is not on');
  take('main', '2026-01-01');
  assert.equal(over(), null, 'taken in before this run started: it began on top of it');
  take('main', '2026-01-03');
  assert.equal(over(), 'own-0');
});

test('the file rule sees test files whose names are not plain ASCII, also renamed and new ones', () => {
  const dir = tmp('guard-ja-');
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.writeFileSync(path.join(dir, 'tests', '日本語.py'), 'a'); fs.writeFileSync(path.join(dir, 'tests', '移す 前.py'), 'moved as it is\n');
  git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'base');
  const base = git(dir, 'rev-parse', 'HEAD').trim();
  fs.writeFileSync(path.join(dir, 'tests', '日本語.py'), 'changed');
  git(dir, 'mv', 'tests/移す 前.py', 'tests/移した "後".py');
  fs.writeFileSync(path.join(dir, 'tests', '新しい.py'), 'n');
  const changes = changesSince(dir, base);
  assert.deepEqual(guardViolations('tests-unchanged', changes).map((c) => [c.status, c.from, c.path]).sort(), [['M', undefined, 'tests/日本語.py'], ['R', 'tests/移す 前.py', 'tests/移した "後".py']]);
  assert.deepEqual(guardViolations('tests-only', changes), []);
});

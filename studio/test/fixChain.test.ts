/** Many chosen findings, fixed in groups one run after another. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chainOf, chainView, childStart, groupFindings, newChain, readChain, recallHead, runChain, saveChain, type ChainDeps } from '../src/fixChain.ts';
import { chosenIn } from '../src/fixFromInspection.ts';
import { commitAll } from '../src/gitOps.ts';
import { importFolder } from '../src/importFolder.ts';
import type { Finding, Severity } from '../src/inspect.ts';
import { nextRunId, updateOptions } from '../src/projects.ts';

const F = (id: string, severity: Severity, where: string): Finding => ({ id, title: `t-${id}`, severity, where, what: 'x', evidence: 'y', confidence: 'high', plain: '' });
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...a], { cwd: dir, encoding: 'utf8' }).trim();
const ids = (g: Finding[][]) => g.map((x) => x.map((f) => f.id));

test('groups: worst first, the same file together, the rest filled with the same severity, nothing lost', () => {
  const list = [F('F1', 'minor', 'A.swift:1'), F('F2', 'critical', 'B.swift:9'), F('F3', 'major', '`C.swift:3`'), F('F4', 'minor', 'B.swift:20'), F('F5', 'critical', 'D.swift:1'), F('F6', 'major', 'C.swift:80')];
  assert.deepEqual(ids(groupFindings(list, [], 3)), [['F2', 'F4', 'F5'], ['F3', 'F6'], ['F1']]);
  assert.deepEqual(ids(groupFindings(list, [{ id: 'F1', verdict: 'confirmed', note: '', severity: 'critical' }], 2))[0], ['F1', 'F2'], 'the verifier\'s severity counts');
  const many = Array.from({ length: 26 }, (_, i) => F(`F${i + 1}`, i < 5 ? 'critical' : i < 14 ? 'major' : 'minor', `f${i}.swift:1`));
  const g = groupFindings(many);
  assert.deepEqual(g.map((x) => x.length), [5, 5, 4, 5, 5, 2]);
  assert.equal(new Set(ids(g).flat()).size, 26);
});

/** A review of a git folder with 7 chosen findings (3 major, 4 minor), and a stand-in for the runs. */
async function setup(ownBranch = false) {
  process.env.HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-chain-'))); // this file's process only
  const root = path.join(process.env.HOME, 'a', 'projects'); const w = path.join(process.env.HOME, 'a', 'src', 'app');
  fs.mkdirSync(root, { recursive: true }); fs.mkdirSync(w, { recursive: true });
  git(w, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(w, 'a'), 'a'); const base = commitAll(w, 'one');
  const { project: p } = await importFolder(root, { name: 'app', source: w, inPlace: true } as Parameters<typeof importFolder>[1]);
  if (ownBranch) updateOptions(p.runsRoot, { ownBranch: true });
  const review = path.join(p.runsRoot, 'runs', 'app-review');
  const findings = Array.from({ length: 7 }, (_, i) => F(`F${i + 1}`, i < 3 ? 'major' : 'minor', `f${i}.ts:1`));
  fs.mkdirSync(path.join(review, 'loop', 'answers'), { recursive: true });
  const config = { workdir: w, playbook: 'review', limits: { maxRounds: 1, maxCostUsd: 20 } };
  fs.writeFileSync(path.join(review, 'loop', 'state.json'), JSON.stringify({ config, final: { kind: 'done', reason: 'done' }, attempts: [{ baseCommit: base, runs: [] }], costUsd: 5 }));
  fs.writeFileSync(path.join(review, 'loop', 'inspection.json'), JSON.stringify({ findings, verdicts: findings.map((f) => ({ id: f.id, verdict: 'confirmed', note: 'n' })) }));
  fs.writeFileSync(path.join(review, 'loop', 'answers', 'r1-a1-fix.md'), findings.map((f, i) => `- Q${i + 1}. ${f.id}（中）${f.title}\n  Answer: 直す`).join('\n') + '\n');
  const started: { id: string; args: string[] }[] = [];
  let stopping = false;
  /** What each run does, by its place in the order of starts. */
  const acts: ((id: string, args: string[]) => void)[] = [];
  const end = (id: string, o: { kind?: string; reason?: string; pass?: string[]; accept?: boolean; cost?: number; final?: boolean; waiting?: boolean } = {}) => {
    const run = path.join(p.runsRoot, 'runs', id); fs.mkdirSync(path.join(run, 'loop'), { recursive: true });
    const before = git(w, 'rev-parse', 'HEAD');
    fs.writeFileSync(path.join(w, `${id}.txt`), id); const commit = commitAll(w, id);
    fs.writeFileSync(path.join(run, 'loop', 'audit.json'), JSON.stringify({ schema: 1, items: (o.pass ?? []).map((x) => ({ id: x, verdict: 'pass', evidence: 'e' })), findings: [], claimChecks: [], mutations: [] }));
    fs.writeFileSync(path.join(run, 'loop', 'state.json'), JSON.stringify({ config: { ...config, playbook: 'quick-fix' }, attempts: [{ round: 1, attempt: 1, baseCommit: before, runs: [] }], passHistory: [], costUsd: o.cost ?? 2,
      final: o.final === false ? null : { kind: o.kind ?? 'done', reason: o.reason ?? 'done', detail: '', at: '' }, ...(o.waiting ? { waiting: { questions: '' } } : {}), ...(o.accept === false ? {} : { accepted: { round: 1, attempt: 1, commit, auditFile: 'loop/audit.json' } }) }));
  };
  const deps: ChainDeps = { now: () => 'tN', log: () => {}, stopping: () => stopping, start: async (r, args) => { const id = path.basename(r); started.push({ id, args }); (acts.shift() ?? ((x) => end(x)))(id, args); } };
  const c = chosenIn(review);
  saveChain(review, newChain('app-review', c.baseCommit, ids(groupFindings(c.chosen, c.verdicts, 3)), 20));
  const arg = (n: number, k: string) => { const a = started[n]!.args; return a[a.indexOf(k) + 1]!; };
  return { p, w, review, base, started, acts, end, deps, arg, stop: () => { stopping = true; } };
}

test('each group is a run of its own on top of the one before; a group that is not all fixed does not stop the rest', async () => {
  const f = await setup(true);
  f.acts.push((id) => f.end(id, { pass: ['F1', 'F2', 'F3'] }), (id) => f.end(id, { kind: 'aborted', reason: 'stalled', pass: ['F4'], cost: 3 }), (id) => f.end(id, { pass: ['F7'] }));
  assert.equal(await runChain(f.review, f.deps), true);
  assert.deepEqual(f.started.map((s) => s.id), ['app-review-fix', 'app-review-fix-2', 'app-review-fix-3']);
  assert.deepEqual(f.started.map((s) => s.args.includes('--own-branch')), [true, false, false], 'one branch for all');
  assert.deepEqual([0, 1, 2].map((n) => f.arg(n, '--max-cost')), ['20', '18', '15'], 'one cap for all');
  const crit = (n: number) => (JSON.parse(fs.readFileSync(f.arg(n, '--criteria'), 'utf8')) as { items: { id: string }[] }).items.map((i) => i.id);
  assert.deepEqual([crit(0), crit(1), crit(2)], [['F1', 'F2', 'F3', 'T1', 'S1', 'R1'], ['F4', 'F5', 'F6', 'T1', 'S1', 'R1'], ['F7', 'T1', 'S1', 'R1']]);
  assert.match(fs.readFileSync(f.arg(1, '--request'), 'utf8'), /F4\. t-F4/);
  assert.doesNotMatch(fs.readFileSync(f.arg(1, '--request'), 'utf8'), /t-F1/);
  assert.doesNotMatch(fs.readFileSync(f.arg(0, '--spec'), 'utf8'), /one of several runs/);
  assert.match(fs.readFileSync(f.arg(1, '--spec'), 'utf8'), /one of several runs/);
  const v = chainView(f.review)!;
  assert.deepEqual([v.finished, v.costUsd, v.batches.map((b) => b.fixed)], [true, 7, [['F1', 'F2', 'F3'], ['F4'], ['F7']]]);
  assert.deepEqual([chainOf(path.join(f.p.runsRoot, 'runs', 'app-review-fix-2'))!.n, chainOf(f.review)], [2, null]);
  assert.equal(nextRunId(f.p, 'review-fix-9'), 'app-review-fix-9-other', 'names of the fixes are kept free');
});

test('a group that waits, or was cut off, stops the chain; started again it resumes that group and goes on', async () => {
  const f = await setup();
  f.acts.push((id) => f.end(id), (id) => f.end(id, { final: false, waiting: true, accept: false }));
  assert.equal(await runChain(f.review, f.deps), false);
  assert.deepEqual([readChain(f.review)!.stopped!.why, readChain(f.review)!.stopped!.runId, f.started.length], ['waiting', 'app-review-fix-2', 2]);
  assert.equal(await runChain(f.review, f.deps), true);
  assert.deepEqual(f.started.slice(2).map((s) => s.id), ['app-review-fix-2', 'app-review-fix-3'], 'the finished group is not run again');
  assert.ok(!f.started[2]!.args.includes('--playbook'), 'resumed, not started anew');
  assert.equal(readChain(f.review)!.stopped, undefined);
});

test('the chain stops at its cap, on a safety stop, on work no audit accepted, and when asked', async () => {
  const a = await setup();
  a.acts.push((id) => a.end(id, { cost: 19.5 }));
  assert.equal(await runChain(a.review, a.deps), false);
  assert.deepEqual([readChain(a.review)!.stopped!.why, a.started.length], ['cost', 1]);
  const b = await setup();
  b.acts.push((id) => b.end(id, { kind: 'aborted', reason: 'safety' }));
  assert.equal(await runChain(b.review, b.deps), false);
  assert.equal(readChain(b.review)!.stopped!.why, 'run');
  const c = await setup();
  c.acts.push((id) => c.end(id, { kind: 'aborted', reason: 'stalled', accept: false }));
  assert.equal(await runChain(c.review, c.deps), false);
  assert.equal(readChain(c.review)!.stopped!.why, 'unchecked');
  const e = await setup(); // an audit that never got through is taken up again in the same run
  e.acts.push((id) => e.end(id, { kind: 'aborted', reason: 'audit-invalid', accept: false }));
  assert.equal(await runChain(e.review, e.deps), false);
  assert.equal(readChain(e.review)!.stopped!.why, 'run');
  const d = await setup();
  d.acts.push((id) => { d.end(id); d.stop(); });
  assert.equal(await runChain(d.review, d.deps), false);
  assert.deepEqual([readChain(d.review)!.stopped!.why, d.started.length], ['stopped', 1]);
});

test('a new group needs the folder as the last one left it, or further on in the same branch', async () => {
  const f = await setup();
  fs.writeFileSync(path.join(f.w, 'a'), 'mine'); commitAll(f.w, 'moved');
  assert.equal(await runChain(f.review, f.deps), false);
  assert.match(readChain(f.review)!.stopped!.text, /点検した版/);
  git(f.w, 'reset', '-q', '--hard', f.base);
  f.acts.push((id) => { f.end(id); fs.writeFileSync(path.join(f.w, 'a'), 'edited meanwhile'); });
  await runChain(f.review, f.deps);
  const s = readChain(f.review)!.stopped!;
  assert.ok(s.why === 'folder' || s.why === 'unchecked', s.why);
  assert.match(s.text, /未コミット/);
  commitAll(f.w, 'mine'); git(f.w, 'checkout', '-q', '-b', 'other');
  await runChain(f.review, f.deps);
  assert.match(readChain(f.review)!.stopped!.text, /「main」にいません/);
  git(f.w, 'checkout', '-q', 'main');
  assert.equal(await runChain(f.review, f.deps), true, 'the person\'s own later commit is no obstacle');
});

test('a first group that left unaudited work, or stopped for safety, does not keep the others from going on', async () => {
  for (const reason of ['stalled', 'safety']) {
    const f = await setup();
    f.acts.push((id) => f.end(id, { kind: 'aborted', reason, accept: false }));
    assert.equal(await runChain(f.review, f.deps), false, reason);
    assert.equal(await runChain(f.review, f.deps), true, reason);
    assert.deepEqual(f.started.map((s) => s.id), ['app-review-fix', 'app-review-fix-2', 'app-review-fix-3'], reason);
  }
});

test('a chain that stopped without recording its first group goes on from what that group saved', async () => {
  const f = await setup();
  f.end('app-review-fix', { kind: 'aborted', reason: 'stalled', accept: false });
  const file = path.join(path.dirname(f.review), 'app-review-fix', 'loop', 'state.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), branch: 'main' }));
  assert.equal(readChain(f.review)!.head, undefined);
  assert.equal(await runChain(f.review, f.deps), true);
  assert.deepEqual(f.started.map((s) => s.id), ['app-review-fix-2', 'app-review-fix-3']);
});

test('a group that was cut off is not resumed over a run that came after it', async () => {
  const f = await setup();
  f.acts.push((id) => f.end(id, { final: false, accept: false }));
  assert.equal(await runChain(f.review, f.deps), false);
  const runs = path.dirname(f.review);
  const file = path.join(runs, 'app-review-fix', 'loop', 'state.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), createdAt: '1' }));
  fs.mkdirSync(path.join(runs, 'app-later', 'loop'), { recursive: true });
  fs.writeFileSync(path.join(runs, 'app-later', 'loop', 'state.json'), JSON.stringify({ config: {}, createdAt: '2', attempts: [{ runs: [{}] }] }));
  assert.equal(await runChain(f.review, f.deps), false);
  assert.match(readChain(f.review)!.stopped!.text, /app-later/);
  assert.equal(f.started.length, 1, 'nothing was started');
});

test('the real start runs the studio, waits for it and keeps its output with the run', async () => {
  const run = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-child-'));
  const pids: (number | null)[] = [];
  await childStart((pid) => pids.push(pid))(run, ['no-such-command']);
  assert.ok(pids.length === 2 && typeof pids[0] === 'number' && pids[1] === null);
  assert.ok(fs.readFileSync(path.join(run, 'console.log'), 'utf8').length > 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(run, 'gui.json'), 'utf8')).pid, pids[0]);
});

test('a group that is not over does not say where the folder was left', () => {
  const runs = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-recall-'));
  fs.mkdirSync(path.join(runs, 'r-fix', 'loop'), { recursive: true });
  const save = (final: object | null) => fs.writeFileSync(path.join(runs, 'r-fix', 'loop', 'state.json'), JSON.stringify({ config: {}, final, branch: 'main', attempts: [{ baseCommit: 'abc', runs: [] }] }));
  const recalled = () => { const c = newChain('r', 'base', [['F1']], 1); recallHead(path.join(runs, 'r'), c); return [c.branch, c.head]; };
  save(null); // cut off: it will be resumed and may still move the folder
  assert.deepEqual(recalled(), [undefined, undefined]);
  save({ kind: 'aborted', reason: 'stalled' });
  assert.deepEqual(recalled(), ['main', 'abc']);
});

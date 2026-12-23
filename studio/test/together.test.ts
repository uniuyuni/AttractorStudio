/** Roles side by side: nothing shared, the cap holds, order, safety, stop, the subscription's windows. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runActivities } from '../src/activity.ts';
import { councilViews } from '../src/councilView.ts';
import { runProcess, type Executor, type ProcessSpec } from '../src/exec.ts';
import { DEFAULT_LIMITS } from '../src/judge.ts';
import { createLoop, loadState, reopen, runLoop, saveState, type LoopDeps, type RoleCall, type RoleResult } from '../src/loop.ts';
import { realDeps } from '../src/loopDeps.ts';
import type { LoopConfig } from '../src/loopState.ts';
import { keepPct, lowWindow, planHit, planLow, saveKeepPct } from '../src/planGate.ts';
import { runBrief } from '../src/projects.ts';
import type { RunRecord } from '../src/record.ts';
import { openRunDir, takeSeat } from '../src/runDir.ts';
import type { PlanUsage } from '../src/usage.ts';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-together-')));
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const trial = (x: string) => path.join(import.meta.dirname, '..', 'trials', 'inspect', x);
const finding = (id: string) => `### ${id}. 題${id}\n- 説明: 困る。\n- Severity: minor\n- Where: a:1\n- What happens: a -> b (expected: c)\n- Evidence: read\n- Confidence: high\n- Cost of fixing: none\n`;
const three = '## Findings\n' + [1, 2, 3].map((n) => finding(`F${n}`)).join('');
const verdicts = (prompt: string) => '```json\n' + JSON.stringify({ verdicts: [...prompt.matchAll(/^### (F\d+)\./gm)].map((m) => ({ id: m[1], verdict: 'not-reproduced', note: '' })) }) + '\n```';

type Reply = { text?: string; cost?: number; rec?: Partial<RunRecord>; extra?: Partial<RoleResult> };
/** A whole-project review with five reviewers whose answers come from `say`. */
function review(say: (c: RoleCall) => Promise<Reply> | Reply, config: Partial<LoopConfig> = {}) {
  const root = tmp(); const workdir = path.join(root, 'work'); fs.mkdirSync(workdir); fs.writeFileSync(path.join(workdir, 'a'), 'x');
  const dir = openRunDir(path.join(root, 'projects', 'work'), 'rid');
  createLoop({ dir, specFile: trial('spec.md'), criteriaFile: trial('criteria.json'), now: '2026-01-01T00:00:00Z', config: {
    workdir, snapshotsRoot: path.join(root, 'snaps'), limits: { ...DEFAULT_LIMITS, maxCostUsd: 10 }, roleTimeoutMs: 1000, build: { model: 'claude-sonnet-5-6', auth: 'subscription' }, audit: { model: 'claude-opus-5-6', auth: 'subscription' },
    cli: 'fake', council: { off: true }, playbook: 'review', learn: false, askPerson: false, ...config } });
  const f = { calls: [] as RoleCall[], now: 0, most: 0, stopping: false, reserved: [] as number[] };
  const deps: LoopDeps = {
    now: () => '2026-01-01T00:00:00Z', log: () => {}, stopping: () => f.stopping,
    async runRole(c): Promise<RoleResult> {
      f.calls.push(c); f.now++; f.most = Math.max(f.most, f.now);
      const s = loadState(dir)!;
      f.reserved.push(s.costUsd + s.running!.reduce((a, r) => a + r.capUsd, 0));
      try {
        const a = await say(c);
        const record: RunRecord = { schema: 1, role: c.role, runId: 'rid', round: 1, cli: 'fake', cliVersion: null, models: [], authMode: 'subscription', authSource: null, durationMs: 1000, turns: 1, tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
          costUsd: a.cost ?? 0.1, costBasis: 'list', endReason: 'completed', isError: false, toolCalls: 0, outsideAttempts: [], escapes: [], deniedOps: [], secretScan: { workdir: [], log: [], clean: true }, parseWarnings: 0, allowedRead: [], ...a.rec };
        return { status: 'done', record, recordPath: path.join(dir.root, 'rounds', `${String(c.seat).padStart(2, '0')}-${c.role}.record.json`), reportText: a.text ?? '', ...a.extra } as RoleResult;
      } finally { f.now--; }
    },
  };
  return { dir, deps, f };
}
const roles = (cs: RoleCall[]) => cs.map((c) => c.role);

test('all reviewers work at once, then all verifier batches; numbers and findings follow the given order; the caps never add up to more than the total', async () => {
  const wait: Record<string, number> = { 'review-code': 40, 'review-errors': 5, 'review-tests': 30, 'review-types': 1, 'review-comments': 15 };
  const { dir, deps, f } = review(async (c) => { await tick(wait[c.role] ?? 5); return { text: c.role === 'verify' ? verdicts(c.prompt) : three, cost: c.budgetUsd }; });
  const { state } = await runLoop(dir, deps);
  assert.equal(state.final?.kind, 'done');
  assert.equal(f.most, 5);
  assert.deepEqual(f.calls.map((c) => c.seat), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(roles(f.calls).slice(0, 5), ['review-code', 'review-errors', 'review-tests', 'review-types', 'review-comments']);
  assert.equal(new Set(f.calls.map((c) => c.workdir)).size, 7);
  const ins = JSON.parse(fs.readFileSync(path.join(dir.root, 'loop', 'inspection.json'), 'utf8'));
  assert.deepEqual([0, 3, 6, 9, 12].map((i) => ins.findings[i].by[0]), roles(f.calls).slice(0, 5));
  assert.ok(f.reserved.every((x) => x <= 10 + 1e-9), String(f.reserved));
  assert.ok(state.costUsd <= 10 + 1e-9 && state.costUsd > 9.9);
  assert.equal(state.elapsedMs, 2000, 'side by side, the longest one of each group counts');
  assert.deepEqual(state.running, []);
});

test('one reviewer without an answer: the others end first and are kept; only that one is done again', async () => {
  let ok = false;
  const { dir, deps, f } = review(async (c) => { if (c.role === 'review-errors') return { text: ok ? three : 'nothing' }; await tick(); return { text: c.role === 'verify' ? verdicts(c.prompt) : three }; });
  const first = (await runLoop(dir, deps)).state;
  assert.equal(first.final?.reason, 'inspection-failed');
  assert.equal(first.attempts[0]!.runs.length, 5);
  ok = true; assert.ok(reopen(dir));
  assert.equal((await runLoop(dir, deps)).state.final?.kind, 'done');
  assert.deepEqual(roles(f.calls).slice(5), ['review-errors', 'verify', 'verify']);
});

test('a role that got out of its folder ends the run and takes down the ones beside it', async () => {
  let stopped = 0;
  const { dir, deps } = review((c) => c.role === 'review-code'
    ? { rec: { escapes: [{} as any] } }
    : new Promise<Reply>((resolve) => c.signal!.addEventListener('abort', () => { stopped++; resolve({ cost: 0.2, rec: { isError: true, endReason: 'no-result' } }); })));
  const { state } = await runLoop(dir, deps);
  assert.equal(state.final?.reason, 'safety');
  assert.match(state.final!.detail, /^review-code run/);
  assert.equal(stopped, 4);
  assert.ok(Math.abs(state.costUsd - 0.9) < 1e-9, 'what the stopped ones spent is counted');
});

test('a stop: every cost is booked, answers that were through are kept', async () => {
  const { dir, deps, f } = review(async (c) => {
    if (c.role === 'verify') return { text: verdicts(c.prompt) };
    if (c.role === 'review-code' || f.calls.length > 5) return { text: three };
    await tick(); f.stopping = true; return { rec: { isError: true, endReason: 'no-result' } };
  });
  const s = (await runLoop(dir, deps)).state;
  assert.equal(s.final, null);
  assert.ok(Math.abs(s.costUsd - 0.5) < 1e-9);
  f.stopping = false;
  assert.equal((await runLoop(dir, deps)).state.final?.kind, 'done');
  assert.deepEqual(roles(f.calls).slice(5, 9), ['review-errors', 'review-tests', 'review-types', 'review-comments']);
});

test('the subscription limit is not a failure: the run waits, then does that role alone again; too long a wait ends it', async () => {
  let hits = 1; const waits: string[] = [];
  const until = new Date(Date.now() + 3600_000).toISOString();
  const mk = (at: string) => {
    const r = review((c) => (c.role === 'review-tests' && hits-- > 0 ? { text: "You've hit your limit", rec: { isError: true }, extra: { planHit: { until: at, why: 'Claude の枠' } } } : { text: c.role === 'verify' ? verdicts(c.prompt) : three }));
    r.deps.waitUntil = async (iso) => { waits.push(iso); assert.equal(loadState(r.dir)!.planWait?.why, 'Claude の枠'); };
    return r;
  };
  const a = mk(until);
  const { state } = await runLoop(a.dir, a.deps);
  assert.equal(state.final?.kind, 'done');
  assert.equal(waits.length, 1);
  assert.ok(Date.parse(waits[0]!) >= Date.parse(until) && state.waitedMs! > 3500_000 && state.planWait === undefined);
  assert.deepEqual(roles(a.f.calls).slice(5), ['review-tests', 'verify', 'verify']);
  hits = 1;
  const b = mk(new Date(Date.now() + 3 * 86400_000).toISOString());
  assert.equal((await runLoop(b.dir, b.deps)).state.final?.reason, 'plan-window');
  assert.equal(waits.length, 1);
  assert.ok(reopen(b.dir));
  assert.equal((await runLoop(b.dir, b.deps)).state.final?.kind, 'done');
  // Too little left before a role starts: nothing is launched until there is enough.
  const c = mk(until); let asked = 0;
  c.deps.planLow = async () => (++asked <= 5 ? { until, why: 'Claude の枠' } : null);
  assert.equal((await runLoop(c.dir, c.deps)).state.final?.kind, 'done');
  assert.equal(c.f.calls.length, 7);
});

test('planGate: which window holds a model back, and what a limit looks like in a log', async () => {
  const now = Date.parse('2026-01-01T00:00:00Z'); const at = '2026-01-01T00:00:00Z';
  const w = (kind: '5h' | 'week', leftPct: number, resetsAt: string | null, scope: string | null = null) => ({ kind, leftPct, resetsAt, scope, minutes: null });
  const u = (...windows: PlanUsage['windows']): PlanUsage => ({ at, plan: 'max', windows, note: null, triedAt: at });
  const later = '2026-01-01T03:00:00Z';
  assert.equal(lowWindow(u(w('5h', 10, later)), 'claude-opus-5-6', 10, now), null);
  assert.match(lowWindow(u(w('5h', 9, later)), 'claude-opus-5-6', 10, now)!.why, /Claude の5時間枠の残りが 9%/);
  assert.equal(lowWindow(u(w('5h', 9, '2025-12-31T23:00:00Z')), 'claude-opus-5-6', 10, now), null, 'already back');
  assert.equal(lowWindow(u(w('week', 1, later, 'Sonnet')), 'claude-opus-5-6', 10, now), null, 'another model');
  assert.ok(lowWindow(u(w('week', 1, later, 'Opus')), 'claude-opus-5-6', 10, now));
  assert.equal(lowWindow(u(w('5h', 1, later)), 'claude-opus-5-6', 10, now + 3600_000), null, 'old figures hold nothing back');
  assert.equal(lowWindow(u(w('5h', 0, later)), 'claude-opus-5-6', 0, now), null, 'switched off');
  const root = tmp();
  assert.equal(keepPct(root), 10); saveKeepPct(root, 25); assert.equal(keepPct(root), 25);
  assert.throws(() => saveKeepPct(root, 95)); assert.throws(() => saveKeepPct(root, NaN));
  assert.equal(await planLow({ model: 'claude-opus-5-6', auth: 'apiKey' }, root, async () => { throw new Error('must not be asked'); }), null);

  const log = (...l: object[]) => l.map((x) => JSON.stringify(x)).join('\n');
  const refused = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1767236400, rateLimitType: 'five_hour' } };
  assert.equal(planHit(log(refused, { type: 'result', is_error: true, result: 'x' }), 'claude-opus-5-6')!.until, '2026-01-01T03:00:00.000Z');
  assert.equal(planHit(log(refused, { type: 'result', is_error: false, result: 'done' }), 'claude-opus-5-6'), null);
  assert.ok(planHit(log({ type: 'turn.failed', error: { message: "You've hit your usage limit. Try again later." } }), 'gpt-6.2-sol'));
  assert.equal(planHit(log({ type: 'result', is_error: true, result: "You've hit your monthly spend limit" }), 'claude-opus-5-6'), null);
  assert.equal(planHit(log({ type: 'result', is_error: true, result: 'Overloaded' }), 'claude-opus-5-6'), null);
});

test('real launches side by side: each has its own settings, canary and prompt, and the settings name its own folder', async () => {
  const runsRoot = path.join(tmp(), 'w-studio-runs'); const specs: ProcessSpec[] = [];
  const exec: Executor = async (spec) => {
    const settings = spec.args[spec.args.indexOf('--settings') + 1]!;
    const before = fs.readFileSync(settings, 'utf8');
    specs.push(spec); await tick(20);
    assert.equal(fs.readFileSync(settings, 'utf8'), before, 'nobody rewrites the settings of a role at work');
    assert.ok(before.includes(spec.cwd), 'the settings are for this folder');
    fs.writeFileSync(spec.stdoutPath, ''); fs.writeFileSync(spec.stderrPath, '');
    return { exitCode: 1, signal: null, timedOut: false, startedAt: new Date().toISOString(), endedAt: new Date().toISOString() };
  };
  const deps = realDeps({ exec, runsRoot, runId: 'rid', log: () => {} });
  const wds = [tmp(), tmp(), tmp()];
  await Promise.all(wds.map((workdir, i) => deps.runRole({ role: 'council', workdir, prompt: `PROMPT ${i}`, cfg: { model: 'claude-sonnet-5-6', auth: 'subscription' }, budgetUsd: 1, timeoutMs: 1000, allowRead: [], requireCmds: [] })));
  assert.equal(specs.length, 9); // three tries of the preflight each
  assert.equal(new Set(specs.map((s) => s.args[s.args.indexOf('--settings') + 1])).size, 3);
  for (const n of ['01', '02', '03']) assert.match(fs.readFileSync(path.join(runsRoot, 'runs', 'rid', 'seats', n, 'prompt.txt'), 'utf8'), new RegExp(`^PROMPT ${Number(n) - 1}\\n`));
});

test('takeSeat never gives a number twice and goes on after older records; an aborted process ends alone', async () => {
  const d = openRunDir(tmp(), 'x');
  fs.mkdirSync(path.join(d.root, 'rounds')); fs.writeFileSync(path.join(d.root, 'rounds', '07-build.jsonl'), '');
  assert.deepEqual([takeSeat(d), takeSeat(d)], [8, 9]);
  const t = tmp(); const stop = new AbortController();
  const go = (n: string, secs: string, signal?: AbortSignal) => runProcess({ bin: '/bin/sleep', args: [secs], env: {}, cwd: t, timeoutMs: 10_000, stdoutPath: path.join(t, n), stderrPath: path.join(t, n + 'e'), ...(signal ? { signal } : {}) });
  const a = go('a', '8', stop.signal); const b = go('b', '0.4');
  await tick(100); stop.abort();
  const [ra, rb] = await Promise.all([a, b]);
  assert.deepEqual([ra.signal, ra.timedOut, rb.exitCode], ['SIGTERM', false, 0]);
  await assert.rejects(go('c', '1', stop.signal), /stopped together/);
});

test('the screen: every role at work with its own activity, council seats by name whatever their order', () => {
  const { dir } = review(() => ({}));
  const s = loadState(dir)!; const rounds = path.join(dir.root, 'rounds'); fs.mkdirSync(rounds);
  const log = (n: string, ...l: object[]) => fs.writeFileSync(path.join(rounds, n), l.map((x) => JSON.stringify(x)).join('\n') + '\n');
  const seat = (n: number, part: string) => ({ n, role: 'council' as const, seat: `council/${part}`, model: `m${n}`, startedAt: '2026-01-01T00:00:00Z', capUsd: 1 });
  log('03-council.jsonl', { type: 'system', subtype: 'init', model: 'real-3' }); log('02-council.jsonl', { type: 'result', result: '要点: B案' });
  s.running = [seat(1, 'm1-first'), seat(3, 'm3-first')];
  s.councilNow = { round: 1, attempt: 1, question: 'q', triggers: [], members: ['x', 'y', 'z'], chair: 'c', at: 't' };
  s.attempts = [{ round: 1, attempt: 1, runs: [{ role: 'council', seat: 'council/m2-first', recordPath: 'rounds/02-council.record.json' }] } as any];
  saveState(dir, s);
  const [v] = councilViews(dir.root, s, true);
  assert.deepEqual(v!.members.map((m) => [m.first.state, m.first.gist]), [['now', null], ['done', 'B案'], ['now', null]]);
  assert.deepEqual(runBrief(dir.root).active.map((a) => [a.seat, a.model, !!a.checking]), [['council/m1-first', 'm1', true], ['council/m3-first', 'real-3', false]]);
  log('01-council.jsonl', { type: 'system', subtype: 'init', model: 'real-1' });
  assert.deepEqual(runActivities(dir.root, null, true, s.running).map((a) => a.log), ['01-council', '03-council']);
  assert.equal(runActivities(dir.root, null, false, s.running).length, 1);
});

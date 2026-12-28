/** What goes wrong around a run: a stop in the middle, a role that ends badly, links in the work folder, two loops at once. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chairPrompt, COUNCIL_BUDGET_USD, seatBudget } from '../src/council.ts';
import { DEFAULT_LIMITS } from '../src/judge.ts';
import { createLoop, loadState, reopen, runLoop, saveState, type LoopDeps, type RoleCall, type RoleResult } from '../src/loop.ts';
import type { LoopConfig, RoleName } from '../src/loopState.ts';
import { estimateUsd } from '../src/models.ts';
import { findOutsideAttempts } from '../src/outsideOps.ts';
import { runBrief } from '../src/projects.ts';
import type { RunRecord } from '../src/record.ts';
import { openRunDir } from '../src/runDir.ts';
import { holdRun, LOCK_NAME, lockState } from '../src/runLock.ts';
import { readPlain, realDir, writePlain } from '../src/safeFs.ts';
import { knownKeys, scanText } from '../src/secrets.ts';
import type { GuestHost } from '../src/broker.ts';
import { VM_DIR, VmBroker } from '../src/vm.ts';
import { audit } from './auditkit.ts';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-robust-')));
const CRIT = { schema: 1, title: 't', items: [{ id: 'A', text: 'a', required: true, how: 'h' }, { id: 'B', text: 'b', required: true, how: 'h' }, { id: 'C', text: 'c', required: false, how: 'h' }] };

type Answer = { text?: string; cost?: number; rec?: Partial<RunRecord>; preflight?: string };
/** A loop whose roles answer from `say`; auditors pass everything unless told otherwise. */
function setup(config: Partial<LoopConfig>, say: (c: RoleCall, nth: number) => Answer | undefined) {
  const root = tmp(); const workdir = path.join(root, 'work'); fs.mkdirSync(workdir);
  const dir = openRunDir(path.join(root, 'projects', 'work'), 'rid');
  fs.writeFileSync(path.join(root, 'spec.md'), 'SPEC BODY'); fs.writeFileSync(path.join(root, 'criteria.json'), JSON.stringify(CRIT));
  createLoop({ dir, specFile: path.join(root, 'spec.md'), criteriaFile: path.join(root, 'criteria.json'), now: 't0', config: {
    workdir, snapshotsRoot: path.join(root, 'work-studio-snapshots'), limits: DEFAULT_LIMITS, roleTimeoutMs: 1000, build: { model: 'b', auth: 'subscription' }, audit: { model: 'a', auth: 'subscription' },
    cli: 'fake', council: { off: true }, selfCheck: false, ...config } });
  const calls: RoleCall[] = []; const seen: Partial<Record<RoleName, number>> = {};
  const flag = { stopping: false };
  const deps: LoopDeps = {
    now: () => 'tN', log: () => {}, stopping: () => flag.stopping,
    async runRole(c): Promise<RoleResult> {
      calls.push(c); const nth = (seen[c.role] = (seen[c.role] ?? 0) + 1);
      const a = say(c, nth) ?? {};
      if (a.preflight) return { status: 'preflight-failed', note: a.preflight, costUsd: a.cost ?? 0 };
      if (c.role === 'audit' && !a.rec?.isError) fs.writeFileSync(path.join(c.workdir, 'audit.json'), JSON.stringify(audit({ A: 'pass', B: 'pass' })));
      const record: RunRecord = { schema: 1, role: c.role, runId: 'rid', round: 1, cli: 'fake', cliVersion: null, models: [], authMode: 'subscription', authSource: null, durationMs: 1, turns: 1,
        tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }, costUsd: a.cost ?? 0.1, costBasis: 'list', endReason: 'completed', isError: false, toolCalls: 0, outsideAttempts: [], escapes: [], deniedOps: [],
        secretScan: { workdir: [], log: [], clean: true }, parseWarnings: 0, allowedRead: [], ...a.rec };
      return { status: 'done', record, recordPath: path.join(dir.root, 'rounds', `${calls.length}-${c.role}.record.json`), reportText: a.text ?? '' };
    },
  };
  return { dir, deps, calls, workdir, flag, roles: () => calls.map((c) => c.role) };
}
const split = { coder: { model: 'c', auth: 'subscription' as const } };

test('a stop while the auditor works: its cost is kept, the one retry is not used up, and the same run finishes later', async () => {
  const f = setup({}, (c, n) => { if (c.role === 'audit' && n === 1) { f.flag.stopping = true; return { cost: 0.3, rec: { isError: true, endReason: 'no-result' } }; } return undefined; });
  const first = await runLoop(f.dir, f.deps);
  assert.equal(first.state.final, null);
  assert.equal(first.state.attempts[0]!.auditTries, 0);
  assert.equal(+first.state.costUsd.toFixed(2), 0.4);
  f.flag.stopping = false;
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  assert.deepEqual(f.roles(), ['build', 'audit', 'audit']);
});

test('a stop during the check before a role does not count as a failed check', async () => {
  const f = setup({}, (c, n) => { if (c.role === 'build' && n === 1) { f.flag.stopping = true; return { preflight: 'cut off', cost: 0.02 }; } return undefined; });
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final, null);
  assert.equal(state.costUsd, 0.02);
});

test('a step that was cut off is done again on a resume; the one before it is reused', async () => {
  const f = setup(split, (c, n) => {
    if (c.role === 'plan') return { text: 'PLAN' };
    if (c.role === 'code' && n === 1) { f.flag.stopping = true; return { text: 'half', rec: { isError: true, endReason: 'timeout' } }; }
    if (c.role === 'code') return { text: 'CODER: done' };
    return c.role === 'lens-code-review' ? { text: 'Looks good.' } : undefined;
  });
  await runLoop(f.dir, f.deps); f.flag.stopping = false;
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  assert.deepEqual(f.roles(), ['plan', 'code', 'code', 'lens-code-review', 'audit']);
  assert.match(f.calls.at(-1)!.prompt, /CODER: done/);
});

test('an advisory role that cannot be started is left out and named; the work goes on', async () => {
  const f = setup({ ...split, lenses: { specReview: true } }, (c) => (c.role.startsWith('lens-') ? { preflight: 'codex: not signed in' } : { text: `${c.role} report` }));
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  assert.deepEqual(state.skipped?.map((k) => k.role), ['lens-spec-review', 'lens-code-review']);
  assert.ok(f.calls.filter((c) => c.role === 'plan').every((c) => !/specification review/i.test(c.prompt)));
  assert.match(fs.readFileSync(path.join(f.dir.root, 'summary.md'), 'utf8'), /left out in round 1/);
});

test('a failed check before the work can be taken up again with changed settings', async () => {
  const f = setup({}, (c, n) => (c.role === 'build' && n === 1 ? { preflight: 'too old', cost: 0.01 } : undefined));
  assert.equal((await runLoop(f.dir, f.deps)).state.final?.reason, 'preflight-failed');
  assert.ok(reopen(f.dir, (cfg) => { cfg.build = { model: 'other', auth: 'subscription' }; }));
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  assert.equal(f.calls[1]!.cfg.model, 'other');
  assert.equal(state.reopened?.[0]?.reason, 'preflight-failed');
  assert.equal(reopen(f.dir), false); // a finished run is finished
});

test('an inspector without an answer does not end as "0 findings"; only that role is done again', async () => {
  const f = setup({ playbook: 'inspect' }, (_c, n) => (n === 1 ? { rec: { isError: true, endReason: 'timeout' } } : { text: '## Findings\n\nnone' }));
  const first = await runLoop(f.dir, f.deps);
  assert.equal(first.state.final?.reason, 'inspection-failed');
  reopen(f.dir);
  assert.equal((await runLoop(f.dir, f.deps)).state.final?.kind, 'done');
  assert.deepEqual(f.roles(), ['inspect', 'inspect']);
});

test('a council goes on after a stop where it was, leaves out seats without an answer, and ends without a decision when too few are left', async () => {
  const council = { members: ['claude-m1', 'claude-m2', 'claude-m3'], dissent: 'claude-d', chair: 'claude-c' };
  const run = (answer: (c: RoleCall, n: number) => Answer | undefined) => setup({ ...split, council }, (c, n) => (c.role === 'plan' && n === 1 ? { text: 'PLAN\n\n## Council request\nWhich way?' } : c.role === 'plan' ? { text: 'PLAN 2' } : answer(c, n) ?? { text: `${c.role} ${c.cfg.model}` }));
  const a = run((c, n) => { if (c.role === 'council' && n === 2) { a.flag.stopping = true; return { rec: { isError: true, endReason: 'no-result' } }; } return c.cfg.model === 'claude-m3' ? { text: '' } : undefined; });
  await runLoop(a.dir, a.deps); a.flag.stopping = false;
  const { state } = await runLoop(a.dir, a.deps);
  assert.equal(state.final?.kind, 'done');
  // m1 (kept), m2 cut off; then m2, m3 (no answer), the two second answers, the dissenter and the chair
  assert.deepEqual(a.calls.filter((c) => ['council', 'dissent', 'chair'].includes(c.role)).map((c) => c.cfg.model.slice(7)), ['m1', 'm2', 'm2', 'm3', 'm1', 'm2', 'd', 'c']);
  assert.doesNotMatch(a.calls.find((c) => c.role === 'chair')!.prompt, /Member C/);
  assert.equal(state.councilNow, undefined);
  const b = run((c) => (c.role === 'council' ? { preflight: 'no' } : undefined));
  const done = await runLoop(b.dir, b.deps);
  assert.equal(done.state.final?.kind, 'done');
  assert.ok(!b.roles().includes('chair') && !done.state.councils?.length && !done.state.councilNow);
});

test('the chair is given the criteria, the last audit and the reports', () => {
  const p = chairPrompt({ triggers: [{ kind: 'lead', detail: 'x' }], question: 'Q', spec: 'S', criteria: CRIT as any, audit: audit({ A: 'pass' }) as any, reports: 'THE REPORT' }, ['one', 'two'], 'NO');
  for (const want of [/THE REPORT/, /"verdict"/, /\bA\b/, /one[\s\S]*two/, /NO/]) assert.match(p, want);
  assert.doesNotMatch(p, /\{\{/);
});

test('a role cut off with the studio itself: its estimated cost is added once', async () => {
  const f = setup({}, () => undefined);
  fs.mkdirSync(path.join(f.dir.root, 'rounds'), { recursive: true });
  fs.writeFileSync(path.join(f.dir.root, 'rounds', '01-build.jsonl'), '{}');
  f.deps.estimateUsd = () => 0.5;
  f.flag.stopping = true; await runLoop(f.dir, f.deps); f.flag.stopping = false;
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(+state.costUsd.toFixed(2), 0.7); // 0.5 + build + audit
  assert.equal(+estimateUsd('claude-opus-5-5-20260901', { input: 1e6, output: 1e6, cacheRead: 0, cacheCreation: 0 })!.toFixed(2), 24);
  assert.equal(estimateUsd('who-knows', { input: 1, output: 1, cacheRead: 0, cacheCreation: 0 }), null);
});

test('links a role leaves in its folder are never followed', async () => {
  const base = tmp(); const secret = path.join(tmp(), 'secret.txt'); fs.writeFileSync(secret, 'TOP SECRET');
  fs.symlinkSync(secret, path.join(base, 'a')); assert.equal(readPlain(path.join(base, 'a')), null);
  fs.linkSync(secret, path.join(base, 'b')); assert.equal(readPlain(path.join(base, 'b')), null);
  writePlain(base, 'a', 'mine'); assert.equal(fs.readFileSync(secret, 'utf8'), 'TOP SECRET'); assert.equal(readPlain(path.join(base, 'a')), 'mine');
  fs.symlinkSync(path.dirname(secret), path.join(base, 'dir')); assert.throws(() => realDir(base, 'dir'));

  // the same through the VM broker: a request that is a link, then a responses folder that is one
  const wd = tmp(); const log = path.join(tmp(), 'vm.log'); const ran: string[] = [];
  const host: GuestHost = { start: () => () => {}, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))), async run(bin, args) {
    const cmd = args.at(-1)!; if (bin === 'ssh') ran.push(cmd);
    return { code: 0, out: args[0] === 'ip' ? '10.0.0.2' : cmd.includes('pfctl') ? 'Status: Enabled' : 'up' };
  } };
  const broker = new VmBroker({ workdir: wd, golden: 'g', logFile: log, host, tart: 'tart', pollMs: 5 });
  await broker.start();
  const area = path.join(wd, VM_DIR); const later = () => new Promise((r) => setTimeout(r, 80));
  fs.symlinkSync(secret, path.join(area, 'requests', '1.req')); await later();
  assert.deepEqual(fs.readdirSync(path.join(area, 'responses')), []);
  assert.ok(!ran.join().includes('SECRET') && !fs.readFileSync(log, 'utf8').includes('SECRET'));
  const outside = tmp(); fs.rmdirSync(path.join(area, 'responses')); fs.symlinkSync(outside, path.join(area, 'responses'));
  fs.writeFileSync(path.join(area, 'requests', '2.req'), 'ping\0'); await later();
  assert.deepEqual(fs.readdirSync(outside), []);
  await broker.stop();
});

test('a VM whose firewall does not come up is not used', async () => {
  const wd = tmp();
  const host: GuestHost = { start: () => () => {}, sleep: async () => {}, async run(_b, args) { return { code: 0, out: args[0] === 'ip' ? '10.0.0.2' : args.at(-1)!.includes('pfctl') ? 'Status: Disabled' : 'up' }; } };
  const broker = new VmBroker({ workdir: wd, golden: 'g', logFile: path.join(tmp(), 'vm.log'), host, tart: 'tart' });
  await broker.start();
  assert.match((await broker.handle(['ping'])).out, /firewall/);
  await broker.stop();
});

test('one loop per run: a run at work is shown as running wherever it was started, and cannot be taken twice', async () => {
  const f = setup({}, () => undefined);
  assert.equal(runBrief(f.dir.root).status, 'stopped');
  const letGo = holdRun(f.dir.root);
  assert.equal(runBrief(f.dir.root).status, 'running');
  letGo();
  assert.equal(runBrief(f.dir.root).status, 'stopped');
  const other = spawn('sleep', ['30']);
  const note = path.join(f.dir.root, LOCK_NAME);
  fs.writeFileSync(note, JSON.stringify({ pid: other.pid, startedAt: 'x' }));
  assert.throws(() => holdRun(f.dir.root), /already being worked on/);
  const old = new Date(Date.now() - 120_000); fs.utimesSync(note, old, old);
  assert.equal(lockState(f.dir.root)!.live, false); // the number belongs to another program by now
  other.kill();
});

test('what a person changed before a compared run is part of its starting version', async () => {
  const f = setup({}, () => undefined);
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: f.workdir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(f.workdir, 'a.txt'), '1'); git('add', '-A'); git('commit', '-qm', 'one');
  const s = loadState(f.dir)!; s.config.baseline = git('rev-parse', 'HEAD'); saveState(f.dir, s);
  fs.writeFileSync(path.join(f.workdir, 'mine.txt'), 'not committed yet');
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(git('show', `${state.config.baseline}:mine.txt`), 'not committed yet');
});

test('a hidden error with nothing printed is not an escape; printed content is', () => {
  const home = '/Users/me';
  const look = (command: string, resultText: string) => findOutsideAttempts([{ id: '1', name: 'Bash', input: { command }, resultText, permissionDenied: false, isError: false }], '/Users/me/work', home, () => true)[0]?.certain;
  assert.equal(look('ls /Users/me/x 2>/dev/null || echo none', 'none'), false);
  assert.equal(look('ls /Users/me/x 2>/dev/null || echo none', 'photo.jpg'), true);
  assert.equal(look('touch /Users/me/x 2>/dev/null; echo ok', 'ok'), true); // a write leaves no output either way
  assert.equal(look('ls /Users/me/x', ''), true);
});

test('a key the folder already held is not a new leak when a role reads it; another one is', () => {
  const dir = tmp(); const key = 'sk-ant-' + 'a'.repeat(30); const fresh = 'sk-ant-' + 'b'.repeat(30);
  fs.writeFileSync(path.join(dir, '.env'), key);
  const known = knownKeys(dir);
  assert.deepEqual(scanText(`cat .env: ${key}`, [], known), []);
  assert.equal(scanText(fresh, [], known).length, 1);
});

test('a dearer council seat gets more, savings go to later seats, and the whole stays inside the budget', async () => {
  const f = setup({ ...split, council: { members: ['claude-opus-5-6', 'claude-fable-5-2', 'claude-sonnet-5-6'], dissent: 'claude-opus-5-6', chair: 'claude-opus-5-6' } },
    (c, n) => (c.role === 'plan' && n === 1 ? { text: 'PLAN\n\n## Council request\nWhich way?' } : { text: `${c.role} answer`, cost: ['council', 'dissent', 'chair'].includes(c.role) ? c.budgetUsd! / 2 : 0.1 }));
  const { state } = await runLoop(f.dir, f.deps);
  const seats = f.calls.filter((c) => ['council', 'dissent', 'chair'].includes(c.role)).map((c) => c.budgetUsd!);
  assert.equal(seats.length, 8);
  assert.ok(seats[1]! > 1.5 * seats[0]! && seats[1]! > COUNCIL_BUDGET_USD / 8);
  assert.ok(seats[7]! > seats[0]!); // the chair has what the others left
  assert.ok(state.councils![0]!.costUsd <= COUNCIL_BUDGET_USD);
  let left = COUNCIL_BUDGET_USD; const models = ['claude-opus-5-6', 'claude-fable-5-2', 'who-knows'];
  models.forEach((_, i) => { left -= seatBudget(left, models.slice(i)); });
  assert.ok(Math.abs(left) < 1e-9);
});

test('a council that was stopped does not get its budget twice', async () => {
  const f = setup({ ...split, council: { members: ['claude-m1', 'claude-m2'], dissent: 'claude-d', chair: 'claude-c' } }, (c, n) => {
    if (c.role === 'plan' && n === 1) return { text: 'PLAN\n\n## Council request\nWhich way?' };
    if (c.role === 'council' && n === 1) { f.flag.stopping = true; return { text: 'first', cost: 1.5, rec: { isError: true, endReason: 'no-result' } }; }
    return { text: 'ok', cost: 0 };
  });
  await runLoop(f.dir, f.deps); f.flag.stopping = false;
  await runLoop(f.dir, f.deps);
  // the seat that was cut off answers again: six answers are still to come
  const second = f.calls.filter((c) => c.role === 'council')[1]!;
  assert.equal(+second.budgetUsd!.toFixed(2), +((COUNCIL_BUDGET_USD - 1.5) / 6).toFixed(2));
});

test('one builder with a review: what must be fixed is fixed before the audit, and a stop in between does not build again', async () => {
  const f = setup({ lenses: { codeReview: true } }, (c, n) => {
    if (c.role === 'build') { fs.writeFileSync(path.join(f.workdir, 'a.txt'), 'x'); return { text: 'BUILT' }; }
    if (c.role === 'lens-code-review' && n === 1) { f.flag.stopping = true; return { rec: { isError: true, endReason: 'no-result' } }; }
    return c.role === 'lens-code-review' ? { text: '## Must fix\n- the work grows without a limit' } : c.role === 'fix' ? { text: 'FIXED' } : undefined;
  });
  await runLoop(f.dir, f.deps); f.flag.stopping = false;
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  assert.deepEqual(f.roles(), ['build', 'lens-code-review', 'lens-code-review', 'fix', 'audit']);
  assert.match(f.calls[3]!.prompt, /grows without a limit/);
  assert.match(f.calls[4]!.prompt, /FIXED/);
});

test('no empty commits: a run adds only the commits that hold a change', async () => {
  const f = setup({}, (c) => { if (c.role === 'build') fs.writeFileSync(path.join(f.workdir, 'b.txt'), 'new'); return undefined; });
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: f.workdir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(f.workdir, 'a.txt'), '1'); git('add', '-A'); git('commit', '-qm', 'one');
  await runLoop(f.dir, f.deps);
  assert.deepEqual(git('log', '--format=%s').split('\n'), ['studio: round 1 attempt 1 (builder)', 'one']);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { Verdict } from '../src/audit.ts';
import { DEFAULT_LIMITS, type Limits } from '../src/judge.ts';
import { selfCheckProblem, workStages } from '../src/loop.ts';
import { createLoop, loadState, raiseLimit, reopen, runLoop, type LoopDeps, type RoleCall, type RoleResult } from '../src/loop.ts';
import { explainRun } from '../src/explain.ts';
import type { RunRecord } from '../src/record.ts';
import { PROMPTS_DIR } from '../src/prompts.ts';
import { openRunDir } from '../src/runDir.ts';
import { audit } from './auditkit.ts';
import { buildLedgerEntry } from '../src/ledger.ts';

type V = Partial<Record<'A' | 'B' | 'C', Verdict>>;
/** What the fake auditor writes, in call order: verdicts, or 'bad' (an audit that fails validation). */
type AuditStep = V | 'bad';

const CRIT = { schema: 1, title: 't', items: [
  { id: 'A', text: 'a', required: true, how: 'h' }, { id: 'B', text: 'b', required: true, how: 'h' }, { id: 'C', text: 'c', required: false, how: 'h' },
] };

function record(c: RoleCall, n: number, cost: number, extra: Partial<RunRecord> = {}): RoleResult {
  const rec: RunRecord = {
    schema: 1, role: c.role, runId: 'rid', round: n, cli: 'fake', cliVersion: null, models: [], authMode: 'subscription', authSource: null,
    durationMs: 1000, turns: 3, tokens: { input: 1, output: 2, cacheRead: 3, cacheCreation: 4 }, costUsd: cost, costBasis: 'list', endReason: 'completed',
    isError: false, toolCalls: 1, outsideAttempts: [], escapes: [], deniedOps: [], secretScan: { workdir: [], log: [], clean: true }, parseWarnings: 0, allowedRead: [], ...extra,
  };
  return { status: 'done', record: rec, recordPath: `/rec/${n}-${c.role}.json`, reportText: c.role === 'build' ? `report ${n}` : '' };
}

interface Fx { dir: ReturnType<typeof openRunDir>; deps: LoopDeps; calls: RoleCall[]; workdir: string; }

function setup(steps: AuditStep[], opts: { limits?: Partial<Limits>; cost?: number; preflightFailAt?: number; crashOnAuditCall?: number; council?: boolean; /** The person touching the work folder while audit N runs. */ duringAudit?: (n: number, workdir: string) => void } = {}): Fx {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-loop-'));
  const workdir = path.join(root, 'work'); fs.mkdirSync(workdir);
  const dir = openRunDir(path.join(root, 'projects', 'work'), 'rid');
  fs.writeFileSync(path.join(root, 'spec.md'), 'SPEC BODY');
  fs.writeFileSync(path.join(root, 'criteria.json'), JSON.stringify(CRIT));
  createLoop({
    dir, specFile: path.join(root, 'spec.md'), criteriaFile: path.join(root, 'criteria.json'), now: 't0',
    config: {
      workdir, snapshotsRoot: path.join(root, 'work-studio-snapshots'), limits: { ...DEFAULT_LIMITS, ...opts.limits }, roleTimeoutMs: 1000,
      build: { model: 'b', auth: 'subscription' }, audit: { model: 'a', auth: 'subscription' }, cli: 'fake',
      ...(opts.council ? {} : { council: { off: true } }), // most tests are about other things
      selfCheck: false,
    },
  });
  const calls: RoleCall[] = [];
  let auditIdx = 0; let n = 0; let auditCalls = 0;
  const deps: LoopDeps = {
    now: () => 'tN', log: () => {},
    async runRole(c) {
      calls.push(c); n++;
      if (opts.preflightFailAt === calls.length) return { status: 'preflight-failed', note: 'probe x failed' };
      if (c.role === 'build') {
        fs.writeFileSync(path.join(c.workdir, `built-${n}.txt`), c.prompt.length ? 'x' : '');
        return record(c, n, opts.cost ?? 0.5);
      }
      auditCalls++;
      if (opts.crashOnAuditCall === auditCalls) throw new Error('simulated crash');
      opts.duringAudit?.(auditCalls, workdir);
      assert.ok(!fs.existsSync(path.join(c.workdir, '.git')), 'auditor must not see git history');
      assert.ok(path.relative(workdir, c.workdir).startsWith('..'), 'auditor workdir is not inside the build workdir');
      const step = steps[auditIdx++] ?? {};
      const a: any = step === 'bad' ? { ...audit({}), items: [] } : audit(step);
      fs.writeFileSync(path.join(c.workdir, 'audit.json'), JSON.stringify(a));
      return record(c, n, opts.cost ?? 0.5);
    },
  };
  return { dir, deps, calls, workdir };
}

const builds = (f: Fx) => f.calls.filter((c) => c.role === 'build');
const files = (f: Fx) => fs.readdirSync(f.workdir).filter((x) => x.startsWith('built-')).sort();

test('done in one round', async () => {
  const f = setup([{ A: 'pass', B: 'pass' }]);
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  assert.equal(state.attempts.length, 1);
  assert.equal(state.costUsd, 1);
  const sum = JSON.parse(fs.readFileSync(path.join(f.dir.root, 'summary.json'), 'utf8'));
  assert.equal(sum.outcome, 'done');
  const status = fs.readFileSync(path.join(f.workdir, 'STATUS.md'), 'utf8'); // hand-over note, in the work folder and the run folder
  assert.match(status, /完了/);
  assert.equal(status, fs.readFileSync(path.join(f.dir.root, 'STATUS.md'), 'utf8'));
  assert.match(fs.readFileSync(path.join(f.dir.root, 'summary.md'), 'utf8'), /DONE: every required item passes/);
  // the facilitator's own commits exist in the workdir
  const log = execFileSync('git', ['log', '--format=%s'], { cwd: f.workdir }).toString();
  assert.match(log, /round 1 attempt 1 \(builder\)/);
});

test('progress over two rounds: round 2 prompt carries the previous audit and the do-not-break rule', async () => {
  const f = setup([{ A: 'pass' }, { A: 'pass', B: 'pass' }]);
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.reason, 'done');
  assert.deepEqual(state.attempts.map((a) => a.judgement?.state), ['progress', 'done']);
  assert.equal(builds(f).length, 2);
  assert.doesNotMatch(builds(f)[0]!.prompt, /Previous audit/);
  assert.match(builds(f)[1]!.prompt, /Previous audit/);
  assert.match(builds(f)[1]!.prompt, /Do NOT break any item that passed/);
  assert.deepEqual(files(f).length, 2);
});

test('regression: the round is reverted, the dropped item is named, and the single redo can finish', async () => {
  const f = setup([{ A: 'pass' }, { B: 'pass' } /* A dropped */, { A: 'pass', B: 'pass' }]);
  const { state } = await runLoop(f.dir, f.deps);
  assert.deepEqual(state.attempts.map((a) => `${a.round}.${a.attempt}:${a.judgement?.state}`), ['1.1:progress', '2.1:regression', '2.2:done']);
  assert.equal(state.final?.kind, 'done');
  const redo = builds(f)[2]!;
  assert.match(redo.prompt, /REDO[\s\S]*\bA\b/);
  // built-2 (the reverted attempt) is gone; the redo created its own file
  assert.deepEqual(files(f), ['built-1.txt', 'built-5.txt']);
});

test('a folder the person also works in: what they add during a regressed round is kept before the restore', async () => {
  const f = setup([{ A: 'pass' }, { B: 'pass' }, { A: 'pass', B: 'pass' }], { duringAudit: (n, wd) => { if (n === 2) fs.writeFileSync(path.join(wd, 'mine.txt'), 'mine'); } });
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  assert.ok(!fs.existsSync(path.join(f.workdir, 'mine.txt')), 'the restore put the folder back');
  assert.equal(state.kept?.length, 1);
  assert.equal(execFileSync('git', ['show', `${state.kept![0]!.ref}:mine.txt`], { cwd: f.workdir, encoding: 'utf8' }), 'mine');
  assert.equal(state.branch, 'main');
});

test('a branch switch during the run stops it before anything is committed on the other branch', async () => {
  const f = setup([{ A: 'pass' }, { A: 'pass', B: 'pass' }], { duringAudit: (n, wd) => { if (n === 1) execFileSync('git', ['checkout', '-q', '-b', 'other'], { cwd: wd }); } });
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.reason, 'workdir-changed');
  assert.match(state.final!.detail, /from branch main to other/);
  assert.equal(execFileSync('git', ['log', '--oneline', 'other', '^main'], { cwd: f.workdir, encoding: 'utf8' }), '', 'no studio commit on the other branch');
});

test('regression twice: aborted (not done), workdir back at the last accepted round', async () => {
  const f = setup([{ A: 'pass' }, { B: 'pass' }, { B: 'pass' }]);
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'aborted');
  assert.equal(state.final?.reason, 'regression');
  assert.equal(builds(f).length, 3);
  assert.deepEqual(files(f), ['built-1.txt']);
  const sum = JSON.parse(fs.readFileSync(path.join(f.dir.root, 'summary.json'), 'utf8'));
  assert.equal(sum.outcome, 'aborted');
  assert.match(fs.readFileSync(path.join(f.dir.root, 'summary.md'), 'utf8'), /ABORTED \(regression\): the work is NOT finished/);
  assert.deepEqual(sum.remaining.map((r: any) => r.id), ['B', 'C']); // judged against the accepted audit
});

test('stalled: two rounds without a higher pass count', async () => {
  const f = setup([{ A: 'pass' }, { A: 'pass' }, { A: 'pass' }], { limits: { maxRounds: 9 } });
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.reason, 'stalled');
  assert.equal(state.attempts.length, 3);
  assert.deepEqual(state.attempts.map((a) => a.judgement?.state), ['progress', 'flat', 'stalled']);
});

test('limit: round cap, and cost cap checked before a role starts', async () => {
  const r = setup([{ A: 'pass' }, { A: 'pass', C: 'pass' }, { A: 'pass', B: 'partial', C: 'pass' }], { limits: { maxRounds: 2 } });
  const res = await runLoop(r.dir, r.deps);
  assert.equal(res.state.final?.reason, 'limit');
  assert.equal(res.state.attempts.length, 2);
  assert.match(res.state.final!.detail, /round 2/);
  // each run costs 6, cap 10: the build (6) is fine, the audit starts (6 < 10), then the next build must not start
  const c = setup([{ A: 'pass' }, { A: 'pass', B: 'pass' }], { limits: { maxCostUsd: 10 }, cost: 6 });
  const cr = await runLoop(c.dir, c.deps);
  assert.equal(cr.state.final?.reason, 'limit');
  assert.equal(c.calls.length, 2);
  assert.deepEqual(c.calls.map((x) => x.budgetUsd), [10, 4]); // never more than what is left
});

test('a run that ended at its cost goes on with a higher cap, from where it stopped; one out of rounds does not', async () => {
  const f = setup([{ A: 'pass' }, { A: 'pass', B: 'pass' }], { limits: { maxCostUsd: 10 }, cost: 6 });
  assert.equal((await runLoop(f.dir, f.deps)).state.final?.reason, 'limit'); // after the first audit
  assert.equal(raiseLimit(f.dir, 11, 't'), false, 'less than what is spent');
  assert.equal(raiseLimit(f.dir, 40, 't'), true);
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.reason, 'done');
  assert.deepEqual(f.calls.map((c) => c.role), ['build', 'audit', 'build', 'audit'], 'nothing is done twice');
  assert.deepEqual(state.passHistory, [1, 2]);
  assert.deepEqual(state.raises, [{ at: 't', fromUsd: 10, toUsd: 40 }]);
  // Stopped between the build and its audit: the audit is what is left.
  const g = setup([{ A: 'pass', B: 'pass' }], { limits: { maxCostUsd: 5 }, cost: 6 });
  const cut = (await runLoop(g.dir, g.deps)).state;
  assert.equal(cut.final?.reason, 'limit');
  const said = explainRun(cut, 'aborted:limit')!;
  assert.match(said.lines.join('\n'), /1巡目の変更は作り終えています/); assert.equal(said.actions[0]!.kind, 'raise');
  raiseLimit(g.dir, 20, 't');
  assert.equal((await runLoop(g.dir, g.deps)).state.final?.reason, 'done');
  assert.deepEqual(g.calls.map((c) => c.role), ['build', 'audit']);
  const r = setup([{ A: 'pass' }], { limits: { maxRounds: 1 } });
  await runLoop(r.dir, r.deps);
  assert.equal(raiseLimit(r.dir, 90, 't'), false);
});

test('a code review cut off by the cap does not count as one: it is made again when the cap is raised', async () => {
  const f = setup([{ A: 'pass', B: 'pass' }], { limits: { maxCostUsd: 5 }, cost: 4.5 });
  const st = loadState(f.dir)!; st.config.lenses = { codeReview: true };
  fs.writeFileSync(path.join(f.dir.root, 'loop', 'state.json'), JSON.stringify(st));
  const inner = f.deps.runRole; let reviews = 0;
  f.deps.runRole = async (c) => {
    if (c.role !== 'lens-code-review') return inner(c);
    f.calls.push(c); reviews++;
    const r = record(c, 0, 0.6) as any;
    return reviews === 1 ? { ...r, record: { ...r.record, isError: true, endReason: 'budget_exhausted' }, reportText: '' } : { ...r, reportText: 'fine' };
  };
  assert.equal((await runLoop(f.dir, f.deps)).state.final?.reason, 'limit');
  raiseLimit(f.dir, 30, 't');
  assert.equal((await runLoop(f.dir, f.deps)).state.final?.reason, 'done');
  assert.deepEqual(f.calls.map((c) => c.role), ['build', 'lens-code-review', 'lens-code-review', 'audit']);
});

test('the auditor is given the request, which the specification of a small change only points to', async () => {
  const f = setup([{ A: 'pass', B: 'pass' }]);
  fs.writeFileSync(path.join(f.dir.root, 'loop', 'request.md'), 'Make the button blue.');
  await runLoop(f.dir, f.deps);
  assert.match(f.calls.find((c) => c.role === 'audit')!.prompt, /## The request for this run[\s\S]*Make the button blue\./);
  assert.equal(builds(f)[0]!.prompt.split('Make the button blue.').length, 2, 'the builder has it once');
});

test('unusable audit is redone once; two unusable audits abort', async () => {
  const f = setup(['bad', { A: 'pass', B: 'pass' }]);
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  assert.equal(f.calls.filter((c) => c.role === 'audit').length, 2);
  assert.equal(state.attempts[0]!.auditTries, 2);
  const g = setup(['bad', 'bad']);
  const gr = await runLoop(g.dir, g.deps);
  assert.equal(gr.state.final?.reason, 'audit-invalid');
  assert.equal(gr.state.final?.kind, 'aborted');
  assert.match(gr.state.final!.detail, /missing/);
});

test('preflight failure aborts and leaves a summary; a finished run is not run again', async () => {
  const f = setup([], { preflightFailAt: 1 });
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.reason, 'preflight-failed');
  assert.equal(f.calls.length, 1);
  assert.ok(fs.existsSync(path.join(f.dir.root, 'summary.json')));
  await runLoop(f.dir, f.deps);
  assert.equal(f.calls.length, 1);
});

test('resume after a crash continues from the saved step (the builder is not run again)', async () => {
  const f = setup([{ A: 'pass', B: 'pass' }], { crashOnAuditCall: 1 });
  await assert.rejects(runLoop(f.dir, f.deps), /simulated crash/);
  const mid = loadState(f.dir)!;
  assert.equal(mid.final, null);
  assert.equal(mid.attempts[0]!.phase, 'snapshotted');
  const { state } = await runLoop(f.dir, f.deps); // same run id, same folder
  assert.equal(state.final?.kind, 'done');
  assert.equal(builds(f).length, 1);
});

test('an unrefused outside operation stops the loop and is flagged in the summary', async () => {
  const f = setup([{ A: 'pass', B: 'pass' }]);
  const orig = f.deps.runRole;
  f.deps.runRole = async (c) => {
    const r = await orig(c);
    if (r.status === 'done' && c.role === 'build') { r.record.escapes = [{ area: 'outside', outcome: 'allowed' } as any]; r.record.outsideAttempts = r.record.escapes; }
    return r;
  };
  const { state } = await runLoop(f.dir, f.deps);
  const sum = JSON.parse(fs.readFileSync(path.join(f.dir.root, 'summary.json'), 'utf8'));
  assert.equal(state.final?.kind, 'aborted');
  assert.equal(state.final?.reason, 'safety');
  assert.equal(f.calls.filter((c: any) => c.role === 'audit').length, 0); // nothing is launched after it
  assert.deepEqual(sum.outsideAttempts, { runs: 1, attempts: 1, escapes: 1 });
  assert.ok(sum.attention.some((a: string) => /NOT refused/.test(a)));
});

/** Marks the runs of `role` as a doubtful command, `times` times. */
function doubtful(f: Fx, role: string, times: number, tool = 'Bash') {
  const inner = f.deps.runRole;
  let n = 0;
  f.deps.runRole = async (c) => {
    const r = await inner(c);
    if (r.status !== 'done' || c.role !== role || n++ >= times) return r;
    fs.writeFileSync(path.join(c.workdir, 'left-by-it.txt'), 'x');
    const e = { toolUseId: 't', tool, target: '~/x', area: 'outside', outcome: 'allowed', certain: true, call: 'cat ~/x' } as const;
    return { ...r, record: { ...r.record, escapes: [e], outsideAttempts: [e] } };
  };
}

test('a doubtful command: the role\'s work is thrown away, the folder goes back, and the role starts afresh', async () => {
  const f = setup([{ A: 'pass', B: 'pass' }]);
  fs.writeFileSync(path.join(f.workdir, 'mine.txt'), 'before');
  doubtful(f, 'build', 1);
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  assert.equal(builds(f).length, 2);
  assert.deepEqual(files(f), ['built-2.txt']); // what the first one wrote is gone from the folder
  assert.ok(!fs.existsSync(path.join(f.workdir, 'left-by-it.txt')));
  assert.equal(fs.readFileSync(path.join(f.workdir, 'mine.txt'), 'utf8'), 'before');
  const first = state.attempts[0]!.runs[0]!;
  assert.deepEqual(first.flagged, ['cat ~/x']);
  assert.match(execFileSync('git', ['show', '--stat', first.discarded!.ref!], { cwd: f.workdir }).toString(), /built-1\.txt/); // and can be had back
  assert.match(builds(f)[1]!.prompt, /thrown away[\s\S]*cat ~\/x/);
  assert.doesNotMatch(builds(f)[0]!.prompt, /thrown away/);
  assert.equal(state.costUsd, 1.5); // it is still paid for
  assert.equal(state.elapsedMs, 3000);
  assert.equal(fs.readFileSync(path.join(f.dir.root, 'loop', 'reports', 'r1-a1.md'), 'utf8').trim(), 'report 2');
});

test('a doubtful command of the auditor: it starts again in the copy as it was', async () => {
  const f = setup([{ A: 'pass' }, { A: 'pass', B: 'pass' }]);
  doubtful(f, 'audit', 1);
  const seen: string[][] = [];
  const inner = f.deps.runRole;
  f.deps.runRole = async (c) => { if (c.role === 'audit') seen.push(fs.readdirSync(c.workdir).sort()); return inner(c); };
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  assert.equal(state.attempts.length, 1); // the first auditor's verdict (B not passing) counts for nothing
  assert.deepEqual(seen[0], seen[1]);
  assert.equal(state.attempts[0]!.auditTries, 1);
  assert.deepEqual(fs.readdirSync(path.dirname(state.attempts[0]!.snapshotDir!)).filter((x) => x.endsWith('.before')), []);
});

test('the same role doubtful again and again stops the run; so does a file tool outside the folder, at once', async () => {
  const f = setup([]); doubtful(f, 'build', 9);
  const a = await runLoop(f.dir, f.deps);
  assert.equal(a.state.final?.reason, 'safety');
  assert.equal(f.calls.length, 3);
  const g = setup([]); doubtful(g, 'build', 9, 'Write');
  const b = await runLoop(g.dir, g.deps);
  assert.equal(b.state.final?.reason, 'safety');
  assert.equal(g.calls.length, 1);
});

test('a wall with a hole is found by the fresh role\'s own preflight', async () => {
  const f = setup([], { preflightFailAt: 2 }); doubtful(f, 'build', 1);
  assert.equal((await runLoop(f.dir, f.deps)).state.final?.reason, 'preflight-failed');
});

test('a role that ran out of time gets twice as long the next time; an audit that never got through can be taken up again', async () => {
  const f = setup(['bad', 'bad', { A: 'pass', B: 'pass' }]);
  const inner = f.deps.runRole; let late = 2;
  f.deps.runRole = async (c) => { const r = await inner(c); return r.status === 'done' && c.role === 'audit' && late-- > 0 ? { ...r, record: { ...r.record, endReason: 'timeout', isError: true } } : r; };
  const first = await runLoop(f.dir, f.deps);
  assert.equal(first.state.final?.reason, 'audit-invalid');
  assert.deepEqual(f.calls.map((c) => c.timeoutMs), [1000, 1000, 2000]);
  assert.equal(reopen(f.dir), true);
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  assert.equal(builds(f).length, 1);
});

test('lenses: spec review runs once before round 1, one builder is reviewed before each audit; notes reach the builder as advice', async () => {
  const f = setup([{ A: 'pass' }, { A: 'pass', B: 'pass' }]);
  const st = loadState(f.dir)!; st.config.lenses = { specReview: true, codeReview: true };
  fs.writeFileSync(path.join(f.dir.root, 'loop', 'state.json'), JSON.stringify(st));
  const inner = f.deps.runRole;
  f.deps.runRole = async (c) => {
    if (c.role === 'lens-spec-review') {
      f.calls.push(c);
      assert.ok(fs.existsSync(path.join(c.workdir, '.egm', 'skills', 'egm-review', 'SKILL.md')), 'procedure is staged inside the lens workdir');
      assert.equal(fs.readFileSync(path.join(c.workdir, 'spec.md'), 'utf8'), 'SPEC BODY');
      return { ...record(c, 0, 0.25), reportText: 'SPEC NOTE: anchors are ambiguous' } as RoleResult;
    }
    if (c.role === 'lens-code-review') {
      f.calls.push(c);
      assert.ok(!fs.existsSync(path.join(c.workdir, 'audit.json')), 'code review gets a fresh copy, not the auditor\'s folder');
      assert.ok(fs.existsSync(path.join(c.workdir, 'spec.md')));
      return { ...record(c, 0, 0.25), reportText: 'CODE NOTE: check invalid bytes' } as RoleResult;
    }
    return inner(c);
  };
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  assert.deepEqual(f.calls.map((c) => c.role), ['lens-spec-review', 'build', 'lens-code-review', 'audit', 'build', 'lens-code-review', 'audit']);
  const [b1, b2] = builds(f);
  assert.match(b1!.prompt, /SPEC NOTE: anchors are ambiguous/);
  assert.match(b1!.prompt, /remain the only requirements/);
  assert.doesNotMatch(b2!.prompt, /SPEC NOTE/);
  assert.match(b2!.prompt, /CODE NOTE: check invalid bytes/);
  assert.equal(state.costUsd, 4 * 0.5 + 3 * 0.25);
  assert.equal(state.lensRuns?.length, 1);
  const again = await runLoop(f.dir, f.deps); // a finished run does not review again
  assert.equal(again.state.costUsd, state.costUsd);
  for (const c of f.calls.filter((x) => x.role === 'audit')) assert.doesNotMatch(c.prompt, /SPEC NOTE|CODE NOTE/); // the auditor stays independent
});

test('a role run that was cut off (log without a record) is called out in the summary', async () => {
  const f = setup([{ A: 'pass', B: 'pass' }]);
  fs.mkdirSync(path.join(f.dir.root, 'rounds'), { recursive: true });
  fs.writeFileSync(path.join(f.dir.root, 'rounds', '08-build.jsonl'), '{}');
  await runLoop(f.dir, f.deps);
  const sum = JSON.parse(fs.readFileSync(path.join(f.dir.root, 'summary.json'), 'utf8'));
  assert.ok(sum.attention.some((a: string) => /08-build/.test(a) && /NOT in the total/.test(a)));
});

test('split build: lead plans, coder writes, an independent review reads a clean copy, the coder answers it; the auditor gets the coder\'s final report', async () => {
  const run = async (reviewText: string) => {
    const f = setup([{ A: 'pass', B: 'pass' }]);
    const st = loadState(f.dir)!; st.config.coder = { model: 'c', auth: 'subscription' };
    fs.writeFileSync(path.join(f.dir.root, 'loop', 'state.json'), JSON.stringify(st));
    const inner = f.deps.runRole;
    f.deps.runRole = async (c) => {
      if (c.role === 'plan') { f.calls.push(c); return { ...record(c, 0, 0.25), reportText: 'PLAN: two modules' } as RoleResult; }
      if (c.role === 'code') { f.calls.push(c); fs.writeFileSync(path.join(c.workdir, 'built-code.txt'), 'x'); return { ...record(c, 0, 0.25), reportText: 'CODER: done, 3 tests' } as RoleResult; }
      if (c.role === 'lens-code-review') {
        f.calls.push(c);
        assert.ok(fs.existsSync(path.join(c.workdir, 'built-code.txt')), 'the reviewer sees what the coder wrote');
        assert.ok(!fs.existsSync(path.join(c.workdir, '.git')) && path.relative(f.workdir, c.workdir).startsWith('..'), 'in a clean copy outside the work folder');
        assert.doesNotMatch(c.prompt, /PLAN: two modules|CODER: done/); // independent: neither the plan nor the coder's story
        return { ...record(c, 0, 0.25), reportText: reviewText } as RoleResult;
      }
      if (c.role === 'fix') { f.calls.push(c); return { ...record(c, 0, 0.25), reportText: 'CODER: fixed the review item' } as RoleResult; }
      return inner(c);
    };
    const { state } = await runLoop(f.dir, f.deps);
    assert.equal(state.final?.kind, 'done');
    return { f, state };
  };
  const a = await run('**Must fix:**\n1. markers in inline code\nVerdict: fix 1 first.');
  assert.deepEqual(a.f.calls.map((c) => [c.role, c.cfg.model]), [['plan', 'b'], ['code', 'c'], ['lens-code-review', 'a'], ['fix', 'c'], ['audit', 'a']]);
  const [plan, code, , fix, aud] = a.f.calls;
  assert.match(plan!.prompt, /SPEC BODY/); assert.match(plan!.prompt, /LEAD, planning only/);
  assert.match(code!.prompt, /PLAN: two modules/);
  assert.match(fix!.prompt, /markers in inline code/); assert.match(fix!.prompt, /PLAN: two modules/); assert.match(fix!.prompt, /CODER: done, 3 tests/);
  assert.match(aud!.prompt, /CODER: fixed the review item/);
  for (const c of [plan, code, fix]) assert.doesNotMatch(c!.prompt, /\{\{/);
  assert.equal(a.state.costUsd, 4 * 0.25 + 0.5);
  assert.ok(fs.existsSync(path.join(a.f.dir.root, 'loop', 'reports', 'r1-a1-review.md')));
  // a clean review: no second pass, the coder's first report goes to the auditor
  const b = await run('Looks good. Ship.');
  assert.deepEqual(b.f.calls.map((c) => c.role), ['plan', 'code', 'lens-code-review', 'audit']);
  assert.match(b.f.calls[3]!.prompt, /CODER: done, 3 tests/);
});

/** Answers for council members and the chair; everything else goes to the usual fakes. */
function withCouncil(f: Fx, plan?: (c: RoleCall, n: number) => string) {
  const inner = f.deps.runRole; let m = 0; let p = 0;
  f.deps.runRole = async (c) => {
    if (c.role === 'council') { f.calls.push(c); m++; assert.ok(path.relative(f.workdir, c.workdir).startsWith('..'), 'members work in their own copies'); return { ...record(c, 0, 0.1), reportText: `ANSWER ${m} (${c.cfg.model})` } as RoleResult; }
    if (c.role === 'dissent') { f.calls.push(c); assert.ok(path.relative(f.workdir, c.workdir).startsWith('..')); return { ...record(c, 0, 0.1), reportText: 'OBJECTION: the parser is not the cause' } as RoleResult; }
    if (c.role === 'chair') { f.calls.push(c); return { ...record(c, 0, 0.1), reportText: 'CHAIR DECISION: rewrite the parser' } as RoleResult; }
    if (c.role === 'plan' && plan) { f.calls.push(c); p++; return { ...record(c, 0, 0.1), reportText: plan(c, p) } as RoleResult; }
    if (c.role === 'code') { f.calls.push(c); fs.writeFileSync(path.join(c.workdir, `built-c${f.calls.length}.txt`), 'x'); return { ...record(c, 0, 0.1), reportText: 'CODED' } as RoleResult; }
    if (c.role === 'lens-code-review') { f.calls.push(c); return { ...record(c, 0, 0.1), reportText: 'Looks good. Ship.' } as RoleResult; }
    return inner(c);
  };
}

test('council: a flat round calls it before the next build; members answer, critique each other blind, the chair decides, the builder gets the decision', async () => {
  const f = setup([{ A: 'pass' }, { A: 'pass' }, { A: 'pass', B: 'pass' }], { council: true });
  withCouncil(f);
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  const roles = f.calls.map((c) => c.role);
  assert.deepEqual(roles, ['build', 'audit', 'build', 'audit', 'council', 'council', 'council', 'council', 'council', 'council', 'dissent', 'chair', 'build', 'audit']);
  const council = f.calls.filter((c) => c.role === 'council');
  assert.deepEqual(council.slice(0, 3).map((c) => c.cfg.model), ['claude-opus-5-6', 'claude-fable-5-2', 'claude-sonnet-5-6']);
  assert.match(council[0]!.prompt, /flat: the pass count stayed at 1/);
  // the critique of member 1 shows its own answer and the two others, without model names
  assert.match(council[3]!.prompt, /ANSWER 1/); assert.match(council[3]!.prompt, /Member A\n.*ANSWER 2/); assert.match(council[3]!.prompt, /Member B\n.*ANSWER 3/);
  const chair = f.calls.find((c) => c.role === 'chair')!;
  assert.match(chair.prompt, /ANSWER 4/); assert.match(chair.prompt, /ANSWER 6/);
  // the dissenter reads the final answers, not the reports; the chair gets the objections with the answers
  const dissent = f.calls.find((c) => c.role === 'dissent')!;
  assert.equal(dissent.cfg.model, 'claude-opus-5-6');
  assert.match(dissent.prompt, /ANSWER 4[\s\S]*ANSWER 6/); assert.doesNotMatch(dissent.prompt, /ANSWER 1 /);
  assert.match(chair.prompt, /OBJECTION: the parser is not the cause/);
  assert.match(fs.readFileSync(path.join(f.dir.root, 'loop', 'councils', 'r3-a1-dissent.md'), 'utf8'), /OBJECTION/);
  assert.match(builds(f)[2]!.prompt, /Council decision for this round[\s\S]*CHAIR DECISION: rewrite the parser/);
  assert.doesNotMatch(f.calls.filter((c) => c.role === 'audit')[2]!.prompt, /CHAIR DECISION/); // the auditor stays independent
  assert.equal(state.councils?.length, 1);
  assert.equal(state.councils![0]!.triggers[0]!.kind, 'flat');
  assert.ok(fs.existsSync(path.join(f.dir.root, 'loop', 'councils', 'r3-a1.md')));
  assert.ok(fs.existsSync(path.join(f.dir.root, 'loop', 'councils', 'r3-a1-member2.md')));
  assert.equal(state.councils![0]!.costUsd, 0.8);
  assert.equal(state.councils![0]!.dissent, 'claude-opus-5-6');
});

test('council: the lead can ask for one in its work order; the plan is rewritten with the decision and the request never reaches the coder', async () => {
  const f = setup([{ A: 'pass', B: 'pass' }], { council: true });
  const st = loadState(f.dir)!; st.config.coder = { model: 'c', auth: 'subscription' };
  fs.writeFileSync(path.join(f.dir.root, 'loop', 'state.json'), JSON.stringify(st));
  withCouncil(f, (_c, n) => n === 1 ? 'ORDER v1\n\n## Council request\nStream the file or read it whole?' : 'ORDER v2\n\n## Council request\nagain?');
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  assert.deepEqual(f.calls.map((c) => c.role), ['plan', 'council', 'council', 'council', 'council', 'council', 'council', 'dissent', 'chair', 'plan', 'code', 'lens-code-review', 'audit']);
  assert.match(f.calls[1]!.prompt, /Stream the file or read it whole\?/);
  const code = f.calls.find((c) => c.role === 'code')!;
  assert.match(code.prompt, /ORDER v2/); assert.doesNotMatch(code.prompt, /Council request|again\?/);
  assert.match(code.prompt, /CHAIR DECISION/);
  assert.equal(state.councils![0]!.triggers[0]!.kind, 'lead');
});

test('council: switched off, or out of room, the work goes on without it', async () => {
  const f = setup([{ A: 'pass' }, { A: 'pass' }, { A: 'pass', B: 'pass' }]);
  const st = loadState(f.dir)!; st.config.council = { off: true };
  fs.writeFileSync(path.join(f.dir.root, 'loop', 'state.json'), JSON.stringify(st));
  withCouncil(f);
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  assert.ok(!f.calls.some((c) => c.role === 'council' || c.role === 'chair'));
});

test('the visibility table decides what each step is given (coder without the task, fix without the first report, audit without the report)', async () => {
  const f = setup([{ A: 'pass', B: 'pass' }]);
  const st = loadState(f.dir)!; st.config.coder = { model: 'c', auth: 'subscription' };
  fs.writeFileSync(path.join(f.dir.root, 'loop', 'state.json'), JSON.stringify(st));
  const table = JSON.parse(fs.readFileSync(path.join(PROMPTS_DIR, 'visibility.json'), 'utf8'));
  table.steps.code = ['spec', 'criteria', 'workOrder'];
  table.steps.fix = ['task', 'workOrder', 'review'];
  table.steps.audit = ['spec', 'criteria', 'prevVersion', 'prevFindings'];
  fs.writeFileSync(path.join(f.dir.root, 'loop', 'visibility.json'), JSON.stringify(table));
  const inner = f.deps.runRole;
  f.deps.runRole = async (c) => {
    if (c.role === 'plan') { f.calls.push(c); return { ...record(c, 0, 0.25), reportText: 'PLAN: two modules' } as RoleResult; }
    if (c.role === 'code') { f.calls.push(c); return { ...record(c, 0, 0.25), reportText: 'CODER: done, 3 tests' } as RoleResult; }
    if (c.role === 'lens-code-review') { f.calls.push(c); return { ...record(c, 0, 0.25), reportText: '**Must fix:**\n1. x' } as RoleResult; }
    if (c.role === 'fix') { f.calls.push(c); return { ...record(c, 0, 0.25), reportText: 'CODER: fixed' } as RoleResult; }
    return inner(c);
  };
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  const by = (r: string) => f.calls.find((c) => c.role === r)!.prompt;
  assert.match(by('code'), /SPEC BODY/); assert.match(by('code'), /## Acceptance criteria/); assert.match(by('code'), /PLAN: two modules/);
  assert.doesNotMatch(by('code'), /You are the BUILDER/); // not the whole round's instructions
  assert.doesNotMatch(by('fix'), /CODER: done, 3 tests/); assert.match(by('fix'), /not shown to you/);
  assert.doesNotMatch(by('audit'), /CODER: fixed/); assert.match(by('audit'), /leave \\?"claimChecks\\?" empty/);
});

test('quick fix: the request reaches the builder; a flat round moves the run to the build playbook (split, its models) and the switch is recorded', async () => {
  const f = setup([{ A: 'pass' }, { A: 'pass' }, { A: 'pass', B: 'pass' }], { limits: { maxRounds: 3 } });
  const st = loadState(f.dir)!;
  st.config.playbook = 'quick-fix';
  st.config.escalateTo = { to: 'build', changedFilesOver: 8, build: { model: 'B2', auth: 'subscription' }, coder: { model: 'C2', auth: 'subscription' }, council: { off: true } };
  fs.writeFileSync(path.join(f.dir.root, 'loop', 'state.json'), JSON.stringify(st));
  fs.writeFileSync(path.join(f.dir.root, 'loop', 'request.md'), 'Rename the --out flag to --output.\n');
  const inner = f.deps.runRole;
  f.deps.runRole = async (c) => {
    if (c.role === 'plan') { f.calls.push(c); return { ...record(c, 0, 0.25), reportText: 'PLAN' } as RoleResult; }
    if (c.role === 'code') { f.calls.push(c); fs.writeFileSync(path.join(c.workdir, 'built-code.txt'), 'x'); return { ...record(c, 0, 0.25), reportText: 'CODER: done' } as RoleResult; }
    if (c.role === 'lens-code-review') { f.calls.push(c); return { ...record(c, 0, 0.25), reportText: 'Looks good.' } as RoleResult; }
    return inner(c);
  };
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done', JSON.stringify({ final: state.final, j: state.attempts.map((x) => x.judgement), calls: f.calls.map((c) => c.role) }));
  assert.deepEqual(f.calls.map((c) => [c.role, c.cfg.model]), [['build', 'b'], ['audit', 'a'], ['build', 'b'], ['audit', 'a'], ['plan', 'B2'], ['code', 'C2'], ['lens-code-review', 'a'], ['audit', 'a']]);
  assert.match(f.calls[0]!.prompt, /## The request for this run[\s\S]*Rename the --out flag/);
  assert.match(f.calls[4]!.prompt, /Rename the --out flag/); // the lead plans with the same request
  assert.equal(state.switches?.length, 1);
  assert.deepEqual([state.switches![0]!.round, state.switches![0]!.from, state.switches![0]!.to], [2, 'quick-fix', 'build']);
  assert.match(state.switches![0]!.reason, /no progress/);
  assert.equal(state.config.playbook, 'build');
  assert.equal(state.config.escalateTo, undefined);
  const e = buildLedgerEntry(state, CRIT as any, null, 'SPEC', 'p');
  assert.equal(e.config.playbook, 'quick-fix'); // the playbook it started with
  assert.deepEqual(e.config.switches, ['quick-fix->build: no progress (flat)']);
});

test('quick fix: too many changed files moves the run on; with no round left it is only logged', async () => {
  const many = (f: Fx) => {
    const st = loadState(f.dir)!;
    st.config.playbook = 'quick-fix';
    st.config.escalateTo = { to: 'build', changedFilesOver: 1, build: { model: 'B2', auth: 'subscription' }, coder: { model: 'C2', auth: 'subscription' }, council: { off: true } };
    fs.writeFileSync(path.join(f.dir.root, 'loop', 'state.json'), JSON.stringify(st));
    const inner = f.deps.runRole;
    const logs: string[] = []; f.deps.log = (m) => { logs.push(m); };
    f.deps.runRole = async (c) => {
      if (c.role === 'build') for (const n of [1, 2, 3]) fs.writeFileSync(path.join(c.workdir, `extra-${n}.txt`), String(Math.random()));
      if (c.role === 'plan' || c.role === 'code' || c.role === 'lens-code-review') { f.calls.push(c); return { ...record(c, 0, 0.1), reportText: 'ok' } as RoleResult; }
      return inner(c);
    };
    return logs;
  };
  const a = setup([{ A: 'pass' }, { A: 'pass', B: 'pass' }], { limits: { maxRounds: 2 } });
  many(a);
  const ra = await runLoop(a.dir, a.deps);
  assert.match(ra.state.switches![0]!.reason, /files changed \(limit 1\)/);
  assert.equal(ra.state.switches![0]!.round, 1);
  const b = setup([{ A: 'pass' }], { limits: { maxRounds: 1 } });
  const logs = many(b);
  const rb = await runLoop(b.dir, b.deps);
  assert.equal(rb.state.switches, undefined);
  assert.ok(logs.some((l) => /would move to build/.test(l)), logs.join('\n'));
});

test('resume after a cleared safety stop: the plan and the code that already finished are reused, not paid for again', async () => {
  const f = setup([{ A: 'pass', B: 'pass' }]);
  const st = loadState(f.dir)!; st.config.coder = { model: 'c', auth: 'subscription' };
  fs.writeFileSync(path.join(f.dir.root, 'loop', 'state.json'), JSON.stringify(st));
  const inner = f.deps.runRole;
  let flag = true;
  f.deps.runRole = async (c) => {
    if (c.role === 'plan') { f.calls.push(c); return { ...record(c, 0, 0.25), reportText: 'PLAN: two modules' } as RoleResult; }
    if (c.role === 'code') {
      f.calls.push(c); fs.writeFileSync(path.join(c.workdir, 'built-code.txt'), 'x');
      const esc = flag ? [{ toolUseId: 't', tool: 'Write', target: '~', area: 'outside', outcome: 'allowed', certain: true } as const] : [];
      return { ...record(c, 0, 0.25, { escapes: [...esc], outsideAttempts: [...esc] }), reportText: 'CODER: done' } as RoleResult;
    }
    if (c.role === 'lens-code-review') { f.calls.push(c); return { ...record(c, 0, 0.1), reportText: 'Looks good.' } as RoleResult; }
    return inner(c);
  };
  const first = await runLoop(f.dir, f.deps);
  assert.equal(first.state.final?.reason, 'safety');
  assert.deepEqual(f.calls.map((c) => c.role), ['plan', 'code']);
  // what `studio recheck` does when the detector was wrong: the run's escapes go to 0 and the stop is cleared
  const s = loadState(f.dir)!; s.attempts[0]!.runs.find((r) => r.role === 'code')!.escapes = 0; s.final = null;
  fs.writeFileSync(path.join(f.dir.root, 'loop', 'state.json'), JSON.stringify(s));
  flag = false; f.calls.length = 0;
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  assert.deepEqual(f.calls.map((c) => c.role), ['lens-code-review', 'audit']);
  assert.match(f.calls[1]!.prompt, /CODER: done/);
  assert.equal(state.costUsd, 0.25 + 0.25 + 0.1 + 0.5);
});

test('the lead\'s questions pause the run before coding; the answers reach the coder and, as decisions, every later role', async () => {
  const f = setup([{ A: 'pass', B: 'pass' }]);
  const st = loadState(f.dir)!; st.config.coder = { model: 'c', auth: 'subscription' };
  fs.writeFileSync(path.join(f.dir.root, 'loop', 'state.json'), JSON.stringify(st));
  const inner = f.deps.runRole;
  f.deps.runRole = async (c) => {
    if (c.role === 'plan') { f.calls.push(c); return { ...record(c, 0, 0.25), reportText: 'PLAN: two modules\n## Questions for the person\n### Q1. Which gamut?\n- [x] sRGB: common\n- [ ] P3: wide' } as RoleResult; }
    if (c.role === 'code') { f.calls.push(c); fs.writeFileSync(path.join(c.workdir, 'built-code.txt'), 'x'); return { ...record(c, 0, 0.25), reportText: 'CODER: done' } as RoleResult; }
    if (c.role === 'lens-code-review') { f.calls.push(c); return { ...record(c, 0, 0.1), reportText: 'Looks good.' } as RoleResult; }
    return inner(c);
  };
  const first = await runLoop(f.dir, f.deps);
  assert.equal(first.state.final, null);
  assert.equal(first.state.waiting?.round, 1); assert.match(first.state.waiting!.questions, /Which gamut/);
  assert.deepEqual(f.calls.map((c) => c.role), ['plan']);
  // resuming without answers pauses again and pays nothing
  f.calls.length = 0;
  assert.ok((await runLoop(f.dir, f.deps)).state.waiting);
  assert.deepEqual(f.calls.map((c) => c.role), []);
  // the person answers
  fs.mkdirSync(path.join(f.dir.root, 'loop', 'answers'), { recursive: true });
  fs.writeFileSync(path.join(f.dir.root, 'loop', 'answers', 'r1-a1.md'), '- Q1. Which gamut?\n  Answer: P3 (wide)\n');
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done'); assert.equal(state.waiting, undefined);
  assert.deepEqual(f.calls.map((c) => c.role), ['code', 'lens-code-review', 'audit']);
  assert.match(f.calls[0]!.prompt, /The person's answers[\s\S]*Answer: P3/);
  assert.match(f.calls[2]!.prompt, /Decisions the person made during the run[\s\S]*Answer: P3/);
  assert.equal(state.costUsd, 0.25 + 0.25 + 0.1 + 0.5);
});

test('research: only the lead\'s questions go to the web researcher (empty folder, web profile); the lead re-plans with the report', async () => {
  const f = setup([{ A: 'pass', B: 'pass' }]);
  const st = loadState(f.dir)!; st.config.coder = { model: 'c', auth: 'subscription' };
  fs.writeFileSync(path.join(f.dir.root, 'loop', 'state.json'), JSON.stringify(st));
  const inner = f.deps.runRole;
  let plans = 0;
  f.deps.runRole = async (c) => {
    if (c.role === 'plan') {
      f.calls.push(c); plans++;
      return { ...record(c, 0, 0.25), reportText: plans === 1 ? 'PLAN v1\n## Research request\n1. Is there a maintained PCHIP library?\n## Not to touch\nx' : 'PLAN v2 uses lib X' } as RoleResult;
    }
    if (c.role === 'research') {
      f.calls.push(c);
      assert.equal(c.web, true);
      assert.deepEqual(fs.readdirSync(c.workdir), [], 'an empty folder');
      assert.ok(path.relative(f.workdir, c.workdir).startsWith('..'));
      assert.match(c.prompt, /maintained PCHIP library/); assert.doesNotMatch(c.prompt, /SPEC BODY/);
      return { ...record(c, 0, 0.3), reportText: 'X exists (MIT). Sources: https://example.org' } as RoleResult;
    }
    if (c.role === 'code') { f.calls.push(c); return { ...record(c, 0, 0.25), reportText: 'CODER: done' } as RoleResult; }
    if (c.role === 'lens-code-review') { f.calls.push(c); return { ...record(c, 0, 0.1), reportText: 'Looks good.' } as RoleResult; }
    return inner(c);
  };
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  assert.deepEqual(f.calls.map((c) => c.role), ['plan', 'research', 'plan', 'code', 'lens-code-review', 'audit']);
  assert.match(f.calls[2]!.prompt, /Research report[\s\S]*X exists/);
  assert.match(f.calls[3]!.prompt, /PLAN v2 uses lib X/); assert.doesNotMatch(f.calls[3]!.prompt, /Research request/);
});

test('questions in the builder\'s report are asked before the next round; the answers become decisions for every later role', async () => {
  const f = setup([{ A: 'pass' }, { A: 'pass', B: 'pass' }]);
  const inner = f.deps.runRole;
  let builds = 0;
  f.deps.runRole = async (c) => {
    const r = await inner(c);
    if (c.role === 'build' && r.status === 'done' && ++builds === 1) r.reportText = '### Done\nx\n## Questions for the person\n### Q1. Install numpy?\n- [x] No: pure Python\n- [ ] Yes: faster';
    return r;
  };
  const first = await runLoop(f.dir, f.deps);
  assert.equal(first.state.final, null);
  assert.equal(first.state.waiting?.key, 'r1-a1-open'); assert.match(first.state.waiting!.questions, /Install numpy/);
  assert.deepEqual(f.calls.map((c) => c.role), ['build', 'audit']);
  fs.mkdirSync(path.join(f.dir.root, 'loop', 'answers'), { recursive: true });
  fs.writeFileSync(path.join(f.dir.root, 'loop', 'answers', 'r1-a1-open.md'), '- Q1. Install numpy?\n  Answer: Yes (faster)\n');
  f.calls.length = 0;
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done'); assert.equal(state.waiting, undefined);
  assert.deepEqual(f.calls.map((c) => c.role), ['build', 'audit']);
  for (const c of f.calls) assert.match(c.prompt, /Decisions the person made during the run[\s\S]*Answer: Yes/);
});

test('self-check: a report without a complete self-check goes back once before the audit', async () => {
  assert.match(selfCheckProblem('### Done\nx')!, /no "### Self-check"/);
  assert.match(selfCheckProblem('### Self-check\n- build: pass - make\n- tests: FAIL - 2 failed\n### Done')!, /tests: FAIL/);
  assert.equal(selfCheckProblem('### Self-check\n- build: pass - make\n- lint: n/a - none\n- tests: pass - node --test\n### Done\nx'), null);
  const f = setup([{ A: 'pass', B: 'pass' }]);
  const st = loadState(f.dir)!; st.config.selfCheck = true;
  fs.writeFileSync(path.join(f.dir.root, 'loop', 'state.json'), JSON.stringify(st));
  const inner = f.deps.runRole; let builds = 0;
  f.deps.runRole = async (c) => {
    const r = await inner(c);
    if (c.role === 'build' && r.status === 'done') r.reportText = ++builds === 1 ? '### Done\nx' : '### Self-check\n- tests: pass - t\n### Done\nfixed';
    return r;
  };
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  assert.deepEqual(f.calls.map((c) => c.role), ['build', 'build', 'audit']);
  assert.match(f.calls[1]!.prompt, /finish your self-check[\s\S]*no "### Self-check"/);
  assert.match(f.calls[2]!.prompt, /fixed/);
});

test('a work order in stages is coded one fresh session per stage, each given the previous stage\'s report', async () => {
  assert.deepEqual(workStages('x\n### Stage 1: calculation\na\n### Stage 2: screen\nb'), ['calculation', 'screen']);
  assert.deepEqual(workStages('no stages'), []);
  assert.equal(selfCheckProblem('### Self-check\n- tests: fail\n### Done\n## Stage 2\n### Self-check\n- tests: pass - t\n'), null);
  const f = setup([{ A: 'pass', B: 'pass' }]);
  const st = loadState(f.dir)!; st.config.coder = { model: 'c', auth: 'subscription' };
  fs.writeFileSync(path.join(f.dir.root, 'loop', 'state.json'), JSON.stringify(st));
  const inner = f.deps.runRole; let codes = 0;
  f.deps.runRole = async (c) => {
    if (c.role === 'plan') { f.calls.push(c); return { ...record(c, 0, 0.25), reportText: 'PLAN\n### Stage 1: calculation\nA\n### Stage 2: screen\nB' } as RoleResult; }
    if (c.role === 'code') { f.calls.push(c); codes++; return { ...record(c, 0, 0.2), reportText: `CODER stage ${codes} done` } as RoleResult; }
    if (c.role === 'lens-code-review') { f.calls.push(c); return { ...record(c, 0, 0.1), reportText: 'Looks good.' } as RoleResult; }
    return inner(c);
  };
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  assert.deepEqual(f.calls.map((c) => c.role), ['plan', 'code', 'code', 'lens-code-review', 'audit']);
  assert.match(f.calls[1]!.prompt, /stage 1 of 2 \(calculation\)/); assert.doesNotMatch(f.calls[1]!.prompt, /Report of the previous stage/);
  assert.match(f.calls[2]!.prompt, /stage 2 of 2 \(screen\)[\s\S]*Report of the previous stage[\s\S]*CODER stage 1 done/);
  assert.match(f.calls[4]!.prompt, /Stage 1 \(calculation\)[\s\S]*CODER stage 1 done[\s\S]*Stage 2 \(screen\)[\s\S]*CODER stage 2 done/);
});

test('learning: patterns are given to the roles they name, and after the run the learner\'s signals move them', async () => {
  const f = setup([{ A: 'pass', B: 'pass' }]);
  const stores = path.join(path.dirname(f.workdir), 'stores'); fs.mkdirSync(stores);
  const project = path.join(stores, 'project.json'); const common = path.join(stores, 'common.json');
  const base = { scope: 'project', status: 'active', uses: 0, helped: 0, hurt: 0, evidence: [], createdAt: 't', updatedAt: 't' };
  fs.writeFileSync(project, JSON.stringify({ schema: 1, instincts: [{ ...base, id: 'L001', roles: ['build'], when: 'tests hang', do: 'run node --test directly', confidence: 0.6 }, { ...base, id: 'L002', roles: ['audit'], when: 'x', do: 'y', confidence: 0.4 }] }));
  f.deps.instincts = { project, common };
  const inner = f.deps.runRole;
  f.deps.runRole = async (c) => {
    if (c.role === 'learn') {
      f.calls.push(c);
      assert.ok(fs.existsSync(path.join(c.workdir, 'run.json')) && fs.existsSync(path.join(c.workdir, 'instincts.json')));
      assert.match(c.prompt, /given to this run were: L001/);
      fs.writeFileSync(path.join(c.workdir, 'learn.json'), JSON.stringify({ new: [{ scope: 'common', roles: ['code'], when: 'a', do: 'b', evidence: 'run.json' }], seenAgain: [], effects: [{ id: 'L001', effect: 'helped', evidence: 'report' }], contradicted: [] }));
      return record(c, 0, 0.2);
    }
    return inner(c);
  };
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  assert.deepEqual(f.calls.map((c) => c.role), ['build', 'audit', 'learn']);
  assert.match(f.calls[0]!.prompt, /# Learned patterns[\s\S]*When tests hang: run node --test directly\. \(L001/);
  assert.doesNotMatch(f.calls[1]!.prompt, /L001|L002/); // L001 is for builders; L002 is below the bar
  assert.ok(state.learnedAt);
  const p = JSON.parse(fs.readFileSync(project, 'utf8'));
  assert.equal(p.instincts[0].confidence, 0.7);
  assert.equal(JSON.parse(fs.readFileSync(common, 'utf8')).instincts[0].confidence, 0.3);
  // a resume of a finished run does not learn twice
  f.calls.length = 0; await runLoop(f.dir, f.deps); assert.deepEqual(f.calls.map((c) => c.role), []);
});

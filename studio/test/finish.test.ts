/** How a run ends for the person: work that is done but not fully checked, the second look at it, and the app to open. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { explainRun } from '../src/explain.ts';
import { commitAll } from '../src/gitOps.ts';
import type { Executor } from '../src/exec.ts';
import { swiftStandIn } from '../src/hostTests.ts';
import { DEFAULT_LIMITS } from '../src/judge.ts';
import { auditAgain, createLoop, loadState, runLoop, type LoopDeps } from '../src/loop.ts';
import { buildProduct, findApp, readProduct } from '../src/product.ts';
import { checkOptions, loopArgs, type Project } from '../src/projects.ts';
import type { RunRecord } from '../src/record.ts';
import { recheckSafety } from '../src/recheck.ts';
import type { CliAdapter } from '../src/adapter.ts';
import { leftToCheck } from '../src/report.ts';
import { openRunDir } from '../src/runDir.ts';
import { audit } from './auditkit.ts';
import type { Verdict } from '../src/audit.ts';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-finish-')));
const CRIT = { schema: 1, title: 't', items: [{ id: 'A', text: 'a', required: true, how: 'h' }, { id: 'B', text: 'b', required: true, how: 'h' }, { id: 'C', text: 'c', required: false, how: 'h' }] };

/** One round allowed; the audits answer in turn. */
function setup(audits: Partial<Record<'A' | 'B' | 'C', Verdict>>[], evidence = "the Mac's screen is locked") {
  const root = tmp(); const workdir = path.join(root, 'work'); fs.mkdirSync(workdir);
  execFileSync('git', ['init', '-q', '-b', 'main', workdir]); fs.writeFileSync(path.join(workdir, 'a.txt'), 'a'); commitAll(workdir, 'mine');
  const dir = openRunDir(path.join(root, 'projects', 'work'), 'app-1');
  fs.writeFileSync(path.join(root, 'spec.md'), 'SPEC'); fs.writeFileSync(path.join(root, 'criteria.json'), JSON.stringify(CRIT));
  createLoop({ dir, specFile: path.join(root, 'spec.md'), criteriaFile: path.join(root, 'criteria.json'), now: 't0', config: {
    workdir, snapshotsRoot: path.join(root, 'snaps'), limits: { ...DEFAULT_LIMITS, maxRounds: 1 }, roleTimeoutMs: 1000, build: { model: 'b', auth: 'subscription' }, audit: { model: 'a', auth: 'subscription' },
    cli: 'fake', council: { off: true }, selfCheck: false } });
  const calls: { role: string; prompt: string }[] = [];
  const deps: LoopDeps = { now: () => 'tN', log: () => {}, async runRole(c) {
    calls.push({ role: c.role, prompt: c.prompt });
    if (c.role === 'build') fs.writeFileSync(path.join(workdir, 'b.txt'), 'b');
    if (c.role === 'audit') {
      const a = audit(audits.shift()!); for (const i of a.items) if (i.verdict === 'unverifiable') i.evidence = evidence;
      fs.writeFileSync(path.join(c.workdir, 'audit.json'), JSON.stringify(a));
    }
    const record: RunRecord = { schema: 1, role: c.role, runId: 'app-1', round: 1, cli: 'fake', cliVersion: null, models: [], authMode: 'subscription', authSource: null, durationMs: 1, turns: 1, tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
      costUsd: 0.1, costBasis: 'list', endReason: 'completed', isError: false, toolCalls: 0, outsideAttempts: [], escapes: [], deniedOps: [], secretScan: { workdir: [], log: [], clean: true }, parseWarnings: 0, allowedRead: [] };
    return { status: 'done', record, recordPath: path.join(dir.root, 'rounds', `${calls.length}.record.json`), reportText: 'r' };
  } };
  return { root, workdir, dir, deps, calls };
}

test('an audit that ended, and was then stopped by a false alarm, is read after the re-check instead of being made again', async () => {
  const f = setup([{ A: 'pass', B: 'pass' }]);
  const plain = f.deps.runRole;
  f.deps.runRole = async (c) => {
    const r = await plain(c);
    if (c.role !== 'audit' || r.status !== 'done') return r;
    const t = path.join(c.workdir, '.studio-tmp', 't'); fs.mkdirSync(t, { recursive: true }); fs.writeFileSync(path.join(t, 'leak.txt'), 'x');
    const record = { ...r.record, workdir: c.workdir, secretScan: { workdir: [{ file: '.studio-tmp/t/leak.txt', pattern: 'anthropic-key', count: 1 }], log: [], clean: false } };
    fs.mkdirSync(path.dirname(r.recordPath), { recursive: true }); fs.writeFileSync(r.recordPath, JSON.stringify(record)); fs.writeFileSync(r.recordPath.replace('.record.json', '.jsonl'), '');
    return { ...r, record };
  };
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.reason, 'safety');
  assert.equal(recheckSafety(f.dir, { parseLog: () => ({ toolCalls: [], cwd: null }) } as unknown as CliAdapter, 't2').cleared, true);
  const n = f.calls.length;
  const { state: s } = await runLoop(f.dir, f.deps);
  assert.deepEqual([s.final?.kind, f.calls.length, s.attempts[0]!.auditTries, s.attempts[0]!.auditKept], ['done', n, 1, undefined]);
});

test('nothing wrong, something not checked: said so, and the second look ends the run without building', async () => {
  const f = setup([{ A: 'pass', B: 'unverifiable' }, { A: 'pass', B: 'pass' }]);
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.reason, 'limit');
  const left = leftToCheck(f.dir.root, state)!;
  assert.deepEqual(left.map((l) => l.text), ['b']);
  const ex = explainRun(state, 'aborted:limit', null, left)!;
  assert.match(ex.title, /直しは終わっています.*1 つ/); assert.match(ex.lines.join('\n'), /画面がロック/); assert.deepEqual(ex.actions.map((a) => a.kind), ['audit-again']);
  assert.ok(auditAgain(f.dir, 4));
  const before = f.calls.length;
  const { state: s } = await runLoop(f.dir, f.deps);
  assert.deepEqual(f.calls.slice(before).map((c) => c.role), ['audit']);
  assert.match(f.calls.at(-1)!.prompt, /second look at the same version/); assert.doesNotMatch(f.calls[1]!.prompt, /second look/);
  assert.deepEqual([s.final?.kind, s.accepted?.commit, s.passHistory], ['done', state.accepted!.commit, [2]]);
  assert.equal(leftToCheck(f.dir.root, s), null);
});

test('a second look that finds a fault stops there: nothing is built, redone or taken back', async () => {
  const f = setup([{ A: 'pass', B: 'unverifiable' }, { A: 'fail', B: 'fail' }]);
  await runLoop(f.dir, f.deps); auditAgain(f.dir, 4);
  const { state: s } = await runLoop(f.dir, f.deps);
  assert.deepEqual([f.calls.map((c) => c.role), s.final?.reason, fs.existsSync(path.join(f.workdir, 'b.txt'))], [['build', 'audit', 'audit'], 'limit', true]);
  assert.equal(leftToCheck(f.dir.root, s), null);
});

test('with a failed item the run is not called done', async () => {
  const f = setup([{ A: 'fail', B: 'unverifiable' }]);
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(leftToCheck(f.dir.root, state), null);
  assert.doesNotMatch(explainRun(state, 'aborted:limit')!.title, /直しは終わって/);
});

test('the app: built on a copy of the accepted version, found, with its version; a failure is on record', async () => {
  const f = setup([{ A: 'pass', B: 'pass' }]);
  await runLoop(f.dir, f.deps); const s = loadState(f.dir)!;
  fs.writeFileSync(path.join(f.workdir, 'later.txt'), 'not part of it');
  const fake = (code: number): Executor => async (c) => {
    const script = c.args[4]!;
    const probe = script.includes('/dev/tcp');
    fs.mkdirSync(path.dirname(c.stdoutPath!), { recursive: true });
    if (!probe) {
      assert.ok(fs.existsSync(path.join(c.cwd, 'b.txt')) && !fs.existsSync(path.join(c.cwd, 'later.txt'))); assert.notEqual(c.cwd, f.workdir); assert.match(script, /build\.sh/);
      const app = path.join(c.cwd, 'dist/X.app/Contents'); fs.mkdirSync(path.join(app, 'Helper.app'), { recursive: true });
      fs.writeFileSync(path.join(app, 'Info.plist'), '<key>CFBundleShortVersionString</key>\n<string>1.15.2</string><key>CFBundleVersion</key><string>52</string>');
    }
    fs.writeFileSync(c.stdoutPath!, probe ? 'probed' : 'said');
    return { exitCode: probe ? 0 : code, signal: null, timedOut: false, startedAt: 't', endedAt: 't' };
  };
  const o = { command: 'scripts/build.sh', now: 't', log: () => {}, platform: 'darwin', home: path.join(f.root, 'cache') };
  const p = await buildProduct(f.dir.root, s, { ...o, exec: fake(0) });
  assert.deepEqual([p.ok, p.isApp, p.version, p.path!.endsWith('/dist/X.app'), p.commit], [true, true, '1.15.2（ビルド 52）', true, s.accepted!.commit]);
  assert.deepEqual(readProduct(f.dir.root), p);
  const bad = await buildProduct(f.dir.root, s, { ...o, exec: fake(1) });
  assert.deepEqual([bad.ok, bad.path, readProduct(f.dir.root)?.ok], [false, null, false]); assert.match(bad.log, /said/);
  assert.equal(findApp(tmp()), null);
});

test('the setting reaches every run; a script\'s own swift gets the flags the confinement needs', () => {
  const p: Project = { schema: 1, name: 'x', createdAt: 't', workdir: tmp(), runsRoot: tmp(), options: checkOptions({ buildCmd: 'scripts/b.sh' }) };
  assert.ok(loopArgs(p, 'r').includes('--build-cmd=scripts/b.sh'));
  assert.equal(checkOptions({ buildCmd: '' }).buildCmd, undefined); assert.throws(() => checkOptions({ buildCmd: 'a\nb' }), /1行/);
  const d = tmp(); fs.writeFileSync(path.join(d, 'swift'), swiftStandIn('/w o').replaceAll('/usr/bin/swift', 'printf "%s|"'));
  const run = (...a: string[]) => execFileSync('bash', [path.join(d, 'swift'), ...a], { encoding: 'utf8' });
  assert.equal(run('--version'), '--version|');
  assert.match(run('build', '-c', 'release'), /^build\|--disable-sandbox\|--cache-path\|\/w o\/.*\|-c\|release\|$/);
  assert.equal(run('build', '--disable-sandbox'), 'build|--disable-sandbox|');
});

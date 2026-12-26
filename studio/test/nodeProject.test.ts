/** A project written for Node: its roles must find Node, and made-up keys in its tests must not stop a run. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeAdapter } from '../src/adapters/claude.ts';
import type { CliAdapter } from '../src/adapter.ts';
import { commitAll, ensureRepo, headOf } from '../src/gitOps.ts';
import { DEFAULT_LIMITS } from '../src/judge.ts';
import { createLoop, loadState, saveState } from '../src/loop.ts';
import { createBlank, projectFile, readProject, resumeArgs } from '../src/projects.ts';
import { recheckSafety } from '../src/recheck.ts';
import { recordFromLog } from '../src/recordFile.ts';
import { openRunDir } from '../src/runDir.ts';
import { committedKeys, scanDir } from '../src/secrets.ts';
import { missingNode } from '../src/serve.ts';
import { explainRun } from '../src/explain.ts';
import { syntheticLog } from './fixtures.ts';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-node-')));
const OLD = 'sk-ant-' + 'a'.repeat(30); const NEW = 'sk-ant-' + 'b'.repeat(30); // both made up
const HEAD_OF_KEY = '-----BEGIN ' + 'PRIVATE KEY-----';

/** A repository with a made-up key in a test, and another in an ignored file. */
function repo(): string {
  const d = path.join(tmp(), 'repo'); fs.mkdirSync(path.join(d, 'test'), { recursive: true });
  fs.writeFileSync(path.join(d, '.gitignore'), '.env\n'); fs.writeFileSync(path.join(d, '.env'), `KEY=${NEW}\n`);
  fs.writeFileSync(path.join(d, 'test', 'a.test.ts'), `const k = '${OLD}';\n// ${HEAD_OF_KEY}\n`);
  ensureRepo(d); commitAll(d, 'start');
  return d;
}

test('a copy of a key-shaped string from the history is no finding; an ignored key, or a new one, still is', () => {
  const d = repo(); const known = committedKeys(d);
  const copy = tmp(); fs.mkdirSync(path.join(copy, '.audit-work'));
  fs.writeFileSync(path.join(copy, '.audit-work', 'a.test.ts'), `'${OLD}'`);
  assert.deepEqual(scanDir(copy, [], known), []);
  assert.equal(scanDir(copy).length, 1);
  fs.appendFileSync(path.join(copy, '.audit-work', 'a.test.ts'), ` '${NEW}'`);
  assert.deepEqual(scanDir(copy, [], known).map((f) => f.count), [1], 'what .env held is not in the history');
  fs.writeFileSync(path.join(copy, 'id'), HEAD_OF_KEY);
  assert.ok(scanDir(copy, [], known).some((f) => f.pattern === 'private-key-block'), 'every private key begins alike: never known');
  assert.ok(scanDir(copy, [OLD], known).some((f) => f.pattern === 'exact-secret-value'), 'a key handed to the CLI always counts');
  assert.equal(committedKeys(tmp()).size, 0);
});

test('a new key beside a known one in the same file is found', () => {
  const d = repo(); const committed = committedKeys(d);
  const before = scanDir(d, [], committed);
  fs.appendFileSync(path.join(d, 'test', 'a.test.ts'), `'${NEW}'\n`);
  const log = path.join(tmp(), 'l.jsonl'); fs.writeFileSync(log, syntheticLog({ workdir: d }));
  const rec = recordFromLog({ adapter: claudeAdapter, logPath: log, outPath: `${log}.json`, workdir: d, role: 'code', runId: 'r', round: 1, before, committed });
  assert.deepEqual(rec.secretScan.workdir.filter((f) => f.pattern === 'anthropic-key').map((f) => f.file), ['test/a.test.ts']);
});

test('a key that a test made in the scratch folder is no leak, also when its output shows it; a key given to the CLI is', () => {
  const d = repo(); const before = scanDir(d); const t = path.join(d, '.studio-tmp', 't'); fs.mkdirSync(t, { recursive: true }); fs.writeFileSync(path.join(t, 'leak.txt'), OLD + 'x');
  const log = path.join(tmp(), 'l.jsonl'); fs.writeFileSync(log, `${syntheticLog({ workdir: d })}\n${JSON.stringify({ type: 'other', text: OLD + 'x' })}\n`);
  const rec = (secrets: string[] = []) => recordFromLog({ adapter: claudeAdapter, logPath: log, outPath: `${log}.json`, workdir: d, role: 'audit', runId: 'r', round: 1, before, secrets }).secretScan;
  assert.equal(rec().clean, true);
  assert.ok(rec([OLD + 'x']).workdir.some((f) => f.file === '.studio-tmp/t/leak.txt' && f.pattern === 'exact-secret-value'));
  fs.mkdirSync(path.join(d, 'src', '.studio-tmp'), { recursive: true }); fs.writeFileSync(path.join(d, 'src', '.studio-tmp', 'a'), OLD + 'x');
  assert.equal(rec().clean, false, 'only the scratch folder itself');
});

function stopped(content: string) {
  const d = repo(); const root = path.dirname(d);
  fs.writeFileSync(path.join(root, 'spec.md'), 'S'); fs.writeFileSync(path.join(root, 'c.json'), JSON.stringify({ schema: 1, title: 't', items: [{ id: 'A', text: 'a', required: true, how: 'h' }] }));
  const dir = openRunDir(path.join(root, 'runs'), 'rid');
  createLoop({ dir, specFile: path.join(root, 'spec.md'), criteriaFile: path.join(root, 'c.json'), now: 't0', config: {
    workdir: d, snapshotsRoot: path.join(root, 'snaps'), limits: DEFAULT_LIMITS, roleTimeoutMs: 1000, build: { model: 'b', auth: 'subscription' }, audit: { model: 'a', auth: 'subscription' }, cli: 'fake', council: { off: true } } });
  const copy = path.join(root, 'snaps', 's'); fs.mkdirSync(copy, { recursive: true }); fs.writeFileSync(path.join(copy, 'x.ts'), content);
  const recordPath = 'rounds/07-audit.record.json'; fs.mkdirSync(path.join(dir.root, 'rounds'), { recursive: true });
  fs.writeFileSync(path.join(dir.root, recordPath), JSON.stringify({ workdir: copy, escapes: [], outsideAttempts: [], allowedRead: [], secretScan: { workdir: [{ file: 'x.ts', pattern: 'anthropic-key', count: 1 }], log: [], clean: false } }));
  fs.writeFileSync(path.join(dir.root, 'rounds', '07-audit.jsonl'), 'log');
  const s = loadState(dir)!;
  s.attempts.push({ round: 1, attempt: 1, phase: 'snapshotted', baseCommit: headOf(d), auditTries: 0, runs: [{ role: 'audit', round: 1, attempt: 1, recordPath, escapes: 0, outsideAttempts: 0, secretsClean: false, secretsIn: ['x.ts (anthropic-key)'], costUsd: 1, turns: 1, durationMs: 1, endReason: 'completed' }] } as any);
  s.final = { kind: 'aborted', reason: 'safety', detail: `audit run: 0 outside-folder operation(s) not refused, secrets clean=false; see ${recordPath}`, at: 't1' };
  saveState(dir, s);
  return { dir, copy, check: () => recheckSafety(dir, { parseLog: () => ({ toolCalls: [], cwd: copy }) } as unknown as CliAdapter, 't2') };
}

test('a stop over copied test data is explained and can be cleared; one over an unknown string, or a file that is gone, stays', () => {
  const f = stopped(`'${OLD}'`);
  const said = explainRun(loadState(f.dir), 'aborted:safety')!.lines.join('\n');
  assert.match(said, /見つかった場所: x\.ts/); assert.doesNotMatch(said, /0件/);
  const r = f.check();
  assert.equal(r.cleared, true); assert.match(r.message, /試験用の作り物/);
  assert.equal(loadState(f.dir)!.attempts[0]!.runs[0]!.secretsClean, true);
  assert.equal(stopped(`'${NEW}'`).check().cleared, false);
  const gone = stopped(`'${OLD}'`); fs.rmSync(path.join(gone.copy, 'x.ts'));
  assert.equal(gone.check().cleared, false);
});

test('Node is offered only where a Node project would find none, and a resumed run takes it', () => {
  const home = tmp(); const env = path.join(home, 'Projects', 'studio', '.pixi', 'envs', 'default'); const execPath = path.join(env, 'bin', 'node');
  const w = path.join(home, 'w'); fs.mkdirSync(path.join(w, 'studio'), { recursive: true });
  const at = (allowRead: string[] = [], envPath = path.dirname(execPath)) => missingNode({ workdir: w, options: { allowRead } }, { execPath, home, envPath });
  assert.equal(at(), null, 'not a Node project');
  fs.writeFileSync(path.join(w, 'studio', 'package.json'), '{}');
  assert.equal(at(), env);
  assert.equal(at([env]), null);
  const sys = tmp(); fs.writeFileSync(path.join(sys, 'node'), ''); assert.equal(at([], sys), null, 'one outside the home folder is seen anyway');
  const root = tmp(); const p = createBlank(root, 'n', { allowRead: [env], requireCmds: ['node'] });
  const args = resumeArgs(p.workdir, p.runsRoot, 'r');
  assert.ok(args.includes('--tools-now')); assert.equal(args[args.indexOf('--allow-read') + 1], env); assert.equal(args[args.indexOf('--require-cmd') + 1], 'node');
  assert.ok(fs.existsSync(projectFile(p.runsRoot)) && readProject(p.runsRoot));
});

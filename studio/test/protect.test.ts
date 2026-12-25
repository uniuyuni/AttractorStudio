/** Protected files: whatever a role does to them, the commits have them as they were, and the person can read what was tried. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { commitAll } from '../src/gitOps.ts';
import { DEFAULT_LIMITS } from '../src/judge.ts';
import { createLoop, runLoop, type LoopDeps } from '../src/loop.ts';
import { checkOptions, chooseWorkdir, fixArgs, loopArgs, projectFile, resumeArgs, runFiles, type Project } from '../src/projects.ts';
import { checkProtect, isProtected, isRunningStudio, protectedFiles, putBack, STUDIO_GUARDS, unmatched } from '../src/protect.ts';
import type { RunRecord } from '../src/record.ts';
import { openRunDir } from '../src/runDir.ts';
import { audit } from './auditkit.ts';

const STUDIO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-protect-')));
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...a], { cwd: dir, encoding: 'utf8' }).trim();
const put = (dir: string, f: string, text: string) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
function repo(files: Record<string, string>) {
  const w = tmp(); git(w, 'init', '-q', '-b', 'main');
  for (const [f, t] of Object.entries(files)) put(w, f, t);
  return { w, base: commitAll(w, 'mine') };
}

test('which files an entry covers', () => {
  const yes: [string, string][] = [['rules/', 'rules/a/b.md'], ['./rules', 'rules/a.md'], ['a/b', 'a/b/c.ts'], ['a/b.ts', 'a/b.ts'], ['A/B.ts', 'a/b.TS'], ['src/*.ts', 'src/x.ts'], ['src/**/*.ts', 'src/a/b/x.ts'], ['Package.swift', 'x/Package.swift'], ['a/か.md', 'a/か.md']];
  const no: [string, string][] = [['a/b', 'a/bc.ts'], ['a/b.ts', 'x/a/b.ts'], ['src/*.ts', 'src/a/x.ts'], ['Package.swift', 'Package.swift.bak']];
  for (const [e, f] of yes) assert.ok(isProtected([e], f), `${e} covers ${f}`);
  for (const [e, f] of no) assert.ok(!isProtected([e], f), `${e} does not cover ${f}`);
  assert.deepEqual(checkProtect([' a/ ', '', 'a/']), ['a/']);
  for (const bad of ['/etc/x', '~/x', '../x', 'a/../../x', '**', '*', './']) assert.throws(() => checkProtect([bad]), /守るファイル/, bad);
  assert.throws(() => checkOptions({ protect: ['../x'] }), /相対/);
});

test('changed, deleted, moved, new and hidden behind a link: all go back, the rest stays', () => {
  const { w, base } = repo({ 'keep/a.md': 'a', 'keep/b.md': 'b', 'keep/日本 語.md': 'j', 'keep/run.sh': 'x', 'own/c.md': 'c', '[x].md': 'q', 'x.md': 'x' });
  const list = ['keep/', '[x].md'];
  assert.equal(putBack(w, base, list), null);
  put(w, 'keep/a.md', 'weaker'); fs.renameSync(path.join(w, 'keep/b.md'), path.join(w, 'own/b.md')); put(w, 'keep/new.md', 'n'); put(w, 'keep/日本 語.md', 'k'); fs.chmodSync(path.join(w, 'keep/run.sh'), 0o755);
  put(w, '[x].md', 'Q'); put(w, 'x.md', 'X'); put(w, 'own/c.md', 'C');
  commitAll(w, 'a role that commits by itself');
  const r = putBack(w, base, list)!;
  assert.deepEqual(r.files.sort(), ['[x].md', 'keep/a.md', 'keep/b.md', 'keep/new.md', 'keep/run.sh', 'keep/日本 語.md']);
  assert.match(r.patch.toString(), /\+weaker/);
  assert.equal(git(w, 'diff', '--name-only', base, '--'), 'own/b.md\nown/c.md\nx.md');
  assert.ok(!fs.existsSync(path.join(w, 'keep/new.md')));
  fs.rmSync(path.join(w, 'keep'), { recursive: true }); fs.symlinkSync('own', path.join(w, 'keep'));
  putBack(w, base, list);
  assert.ok(fs.lstatSync(path.join(w, 'keep')).isDirectory()); assert.equal(fs.readFileSync(path.join(w, 'keep/a.md'), 'utf8'), 'a');
  assert.deepEqual(unmatched(w, ['keep/', 'kep/', 'own/*.md']), ['kep/']);
});

test('a run: the role\'s change to a protected file is not in any commit or audited copy; the patch is kept and the roles are told', async () => {
  const { w, base } = repo({ 'guard/rule.md': 'strict\n', 'a.txt': 'a' });
  const root = tmp(); const dir = openRunDir(path.join(root, 'projects', 'work'), 'app-1');
  fs.writeFileSync(path.join(root, 'spec.md'), 'SPEC');
  fs.writeFileSync(path.join(root, 'criteria.json'), JSON.stringify({ schema: 1, title: 't', items: [{ id: 'A', text: 'a', required: true, how: 'h' }, { id: 'B', text: 'b', required: true, how: 'h' }, { id: 'C', text: 'c', required: false, how: 'h' }] }));
  createLoop({ dir, specFile: path.join(root, 'spec.md'), criteriaFile: path.join(root, 'criteria.json'), now: 't0', config: {
    workdir: w, snapshotsRoot: path.join(root, 'snaps'), limits: DEFAULT_LIMITS, roleTimeoutMs: 1000, build: { model: 'b', auth: 'subscription' }, audit: { model: 'a', auth: 'subscription' },
    cli: 'fake', council: { off: true }, selfCheck: false, protect: ['guard/'] } });
  const prompts: Record<string, string[]> = {}; let n = 0;
  const deps: LoopDeps = { now: () => 'tN', log: () => {}, async runRole(c) {
    (prompts[c.role] ??= []).push(c.prompt);
    if (c.role === 'build') { put(w, 'guard/rule.md', 'loose\n'); put(w, 'b.txt', `b${n}`); }
    if (c.role === 'audit') {
      assert.equal(fs.readFileSync(path.join(c.workdir, 'guard/rule.md'), 'utf8'), 'strict\n');
      fs.writeFileSync(path.join(c.workdir, 'audit.json'), JSON.stringify(audit({ A: 'pass', B: prompts.audit!.length > 1 ? 'pass' : 'fail' })));
    }
    const record: RunRecord = { schema: 1, role: c.role, runId: 'app-1', round: 1, cli: 'fake', cliVersion: null, models: [], authMode: 'subscription', authSource: null, durationMs: 1, turns: 1, tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
      costUsd: 0.1, costBasis: 'list', endReason: 'completed', isError: false, toolCalls: 0, outsideAttempts: [], escapes: [], deniedOps: [], secretScan: { workdir: [], log: [], clean: true }, parseWarnings: 0, allowedRead: [] };
    return { status: 'done', record, recordPath: path.join(dir.root, 'rounds', `${++n}.record.json`), reportText: 'r' };
  } };
  const { state } = await runLoop(dir, deps);
  assert.equal(state.final?.kind, 'done', state.final?.detail);
  assert.deepEqual(state.held?.map((x) => [x.round, x.files]), [[1, ['guard/rule.md']], [2, ['guard/rule.md']]]);
  assert.equal(git(w, 'log', '--format=%H', `${base}..HEAD`, '--', 'guard'), '');
  assert.equal(git(w, 'diff', '--name-only', base, 'HEAD'), 'b.txt');
  const files = runFiles(dir.root).filter((f) => f.includes('protected'));
  assert.deepEqual(files, state.held!.map((x) => x.patch)); assert.match(fs.readFileSync(path.join(dir.root, files[0]!), 'utf8'), /\+loose/);
  assert.match(prompts.build![0]!, /## Protected files[\s\S]*`guard\/`/); assert.doesNotMatch(prompts.build![0]!, /put back:\n/);
  assert.match(prompts.build![1]!, /put back:\n- `guard\/rule\.md`/); assert.match(prompts.audit![0]!, /does not have those changes:\n- `guard\/rule\.md`/);
});

test('every run and resume of a project carries its list, also an empty one', () => {
  const p = (protect?: string[]): Project => ({ schema: 1, name: 'x', createdAt: 't', workdir: tmp(), runsRoot: tmp(), options: checkOptions(protect ? { protect } : {}) });
  const of = (a: string[]) => a.filter((x) => x.startsWith('--protect'));
  const plan = { runId: 'r', request: 'q', spec: 's', criteria: 'c' };
  assert.deepEqual([of(loopArgs(p(['a/', '-b']), 'r')), of(fixArgs(p(['a/']), plan, 1)), of(loopArgs(p(), 'r'))], [['--protect=a/', '--protect=-b'], ['--protect=a/'], ['--protect=']]);
  for (const [list, want] of [[['a/'], '--protect=a/'], [[], '--protect=']] as const) {
    const q = p([...list]); fs.writeFileSync(projectFile(q.runsRoot), JSON.stringify(q));
    assert.deepEqual(of(resumeArgs(q.workdir, q.runsRoot, 'r')), [want]);
  }
});

test('a copy of the studio starts with its guards; the running one is no work folder', () => {
  const missing = unmatched(path.join(STUDIO, '..'), [...STUDIO_GUARDS]);
  assert.deepEqual(missing, [], 'every guard names a file that exists');
  const w = tmp(); put(w, 'studio/src/preflight.ts', ''); put(w, 'studio/rules/fixed.md', '');
  assert.deepEqual(protectedFiles({ workdir: w, options: {} }), [...STUDIO_GUARDS]);
  assert.deepEqual(protectedFiles({ workdir: w, options: { protect: [] } }), []); assert.deepEqual(protectedFiles({ workdir: tmp(), options: {} }), []);
  assert.ok(isRunningStudio(path.join(STUDIO, '..')) && isRunningStudio(STUDIO) && isRunningStudio(path.join(STUDIO, 'src')) && !isRunningStudio(w));
  assert.throws(() => chooseWorkdir(tmp(), 'x', STUDIO, { home: path.join(STUDIO, '..') }), /写して登録する/);
});

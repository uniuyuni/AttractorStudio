import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chooseWorkdir, createBlank, createProject, listProjects, readProject, setTitle, inputsDir } from '../src/projects.ts';
import { studioHome } from '../src/places.ts';
import { snapshotsRootOf } from '../src/runDir.ts';
import { approveDefinition, currentDefinition, defineDraft, givenDir } from '../src/drafts.ts';
import { branchOf, changedSince, commitAll, ensureRepo, exportSnapshot, gitCheck, headOf, keepBeforeRestore, restoreTo } from '../src/gitOps.ts';
import { createServer, serve } from '../src/serve.ts';
import { execFileSync } from 'node:child_process';
import { Readable } from 'node:stream';

const CRIT = { schema: 1, title: 't', items: [{ id: 'F1', text: 'prints hello', required: true, how: 'run it' }] };
const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));

/** A fake home with a projects root inside, as on the Mac. HOME is set so os.homedir() agrees. */
function home() {
  const h = tmp('home-');
  const root = path.join(h, 'Prototype', 'projects'); fs.mkdirSync(root, { recursive: true });
  const before = process.env.HOME; process.env.HOME = h;
  return { h, root, done: () => { process.env.HOME = before; } };
}

test('a work folder can be anywhere sensible, existing ones are used in place; never home, its settings, system folders or the records', () => {
  const { h, root, done } = home();
  try {
    const at = (f?: string, o: { emptyOnly?: boolean } = {}) => chooseWorkdir(root, 'a', f, { home: h, ...o });
    assert.deepEqual(at(), { workdir: path.join(root, 'work', 'a'), existing: false });
    const want = path.join(h, 'Projects', 'New'); fs.mkdirSync(path.dirname(want));
    assert.deepEqual(at(want), { workdir: want, existing: false }); // a new folder in an existing parent
    fs.mkdirSync(want); fs.writeFileSync(path.join(want, '.DS_Store'), '');
    assert.deepEqual(at(want), { workdir: want, existing: false }); // empty (Finder's file does not count)
    fs.writeFileSync(path.join(want, 'main.swift'), '');
    assert.deepEqual(at(want), { workdir: want, existing: true }); // the person's own folder, used in place
    assert.throws(() => at(want, { emptyOnly: true }), /空ではありません/); // but never as the destination of a copy
    assert.throws(() => at('Projects/X'), /絶対パス/);
    assert.throws(() => at(path.join(h, 'nope', 'X')), /場所がありません/);
    for (const bad of [h, path.dirname(h), path.join(h, 'Library', 'X'), path.join(h, '.claude', 'X'), path.join(h, '.ssh', 'k'), '/usr/local/x', '/System/x/y', path.join(root, 'projects', 'b', 'x')]) {
      if (fs.existsSync(path.dirname(bad))) assert.throws(() => at(bad), /作業フォルダにできません/, bad);
    }
    // one folder, one project
    createProject(root, { name: 'first', folder: want, spec: 's', criteria: CRIT, options: {} });
    assert.throws(() => at(want), /別のプロジェクト（first）/);
  } finally { done(); }
});

test('a project made in its own folder keeps its records in the studio folder, and the copies for the roles in its cache', () => {
  const { h, root, done } = home();
  try {
    const folder = path.join(h, 'Projects', 'Hello');
    fs.mkdirSync(path.dirname(folder));
    const p = createProject(root, { name: 'hello', title: 'こんにちは', folder, spec: 'Print hello.', criteria: CRIT, options: {} });
    assert.equal(p.workdir, folder);
    assert.equal(p.runsRoot, path.join(root, 'projects', 'hello'));
    assert.equal(p.title, 'こんにちは');
    assert.equal(snapshotsRootOf(p.runsRoot), path.join(root, 'cache', 'snapshots', 'hello'));
    assert.ok(fs.existsSync(folder));
    assert.equal(listProjects(root)[0]!.workdir, folder); // the list finds it from the records
    assert.throws(() => createBlank(root, 'hello', {}), /もうあります/);
    // records kept elsewhere: their copies go to the usual studio folder, and never into each other's
    assert.notEqual(snapshotsRootOf('/x/app-studio-runs'), snapshotsRootOf('/y/app-studio-runs'));
    assert.ok(snapshotsRootOf('/x/app-studio-runs').startsWith(studioHome()));
    // the usual studio folder is hidden, so a new project's own folder goes to ~/Projects
    const usual = path.join(h, '.attractorstudio'); fs.mkdirSync(usual);
    assert.equal(chooseWorkdir(usual, 'new').workdir, path.join(h, 'Projects', 'new'));
  } finally { done(); }
});

test('the name shown changes; the fixed key, folders and records do not', () => {
  const root = tmp('title-');
  const p = createBlank(root, 'wish', {});
  assert.equal(p.title, undefined);
  const t = setTitle(p.runsRoot, '  色補正ツール ');
  assert.equal(t.title, '色補正ツール'); assert.equal(t.name, 'wish'); assert.equal(t.workdir, p.workdir);
  assert.equal(readProject(p.runsRoot)!.title, '色補正ツール');
  assert.equal(setTitle(p.runsRoot, 'wish').title, undefined); // back to the key: no separate name
  for (const bad of ['', '  ', 'a\nb', 'x'.repeat(61)]) assert.throws(() => setTitle(p.runsRoot, bad), /1行/);
});

test('the interviewer starts from what the person wrote; approving puts the draft away', () => {
  const root = tmp('given-');
  const blank = createBlank(root, 'wish', {});
  assert.match(currentDefinition(blank.runsRoot), /None/);
  fs.mkdirSync(givenDir(blank.runsRoot), { recursive: true });
  fs.writeFileSync(path.join(givenDir(blank.runsRoot), 'spec.md'), '# 書きかけ\n- 写真を読む');
  const c = currentDefinition(blank.runsRoot);
  assert.match(c, /書きかけ/); assert.match(c, /No acceptance criteria yet/); assert.match(c, /Do not start over/);
  fs.mkdirSync(defineDraft(blank.runsRoot), { recursive: true });
  fs.writeFileSync(path.join(defineDraft(blank.runsRoot), 'spec.md'), '# draft');
  approveDefinition(blank.runsRoot, '# 決定', CRIT);
  assert.ok(!fs.existsSync(defineDraft(blank.runsRoot)), 'the screen stops offering an approved draft');
  assert.ok(!fs.existsSync(givenDir(blank.runsRoot)));
  assert.match(currentDefinition(blank.runsRoot), /決定[\s\S]*criteria\.json/); // now the project's own, with its criteria
});

test('one form: a wish, a specification, or both; the name shown can be changed from the screen', async () => {
  const root = tmp('form-');
  const { url, server } = await serve({ root, port: 0, token: 'T', spawner: () => 0 });
  const call = async (p: string, body: unknown) => {
    const r = await fetch(url + p.slice(1), { method: 'POST', headers: { 'content-type': 'application/json', 'x-studio-token': 'T' }, body: JSON.stringify(body) });
    return { code: r.status, data: await r.json() as any };
  };
  try {
    assert.match((await call('/api/projects-new', { name: 'x', options: {} })).data.error, /要望か仕様/);
    assert.match((await call('/api/projects-new', { name: 'x', spec: 'half', options: {} })).data.error, /合格基準が無い/);
    assert.match((await call('/api/projects-new', { name: 'x', spec: 'half', criteria: '{bad', options: {} })).data.error, /JSON/);
    assert.deepEqual(fs.readdirSync(path.join(root, 'projects')), []);
    // both: a project that can be built now, and the interviewer refines it
    const both = await call('/api/projects-new', { name: 'both', title: '両方', wish: '速くしたい', spec: 'Print hello.', criteria: JSON.stringify(CRIT), options: { maxCostUsd: 3 } });
    assert.equal(both.code, 200, JSON.stringify(both.data)); assert.equal(both.data.define, true);
    assert.ok(fs.existsSync(path.join(root, 'projects', 'both', 'project', 'criteria.json')));
    assert.equal(both.data.project.title, '両方'); assert.equal(both.data.project.options.maxCostUsd, 3);
    // a half specification and a wish: the interviewer gets the specification to start from
    const half = await call('/api/projects-new', { name: 'half', wish: '色を補正', spec: '# 書きかけ', rules: 'Python', options: { toolkits: [] } });
    assert.equal(half.code, 200, JSON.stringify(half.data));
    assert.ok(fs.existsSync(path.join(root, 'projects', 'half', 'define', 'given', 'spec.md')));
    assert.ok(fs.existsSync(path.join(root, 'projects', 'half', 'project', 'rules.md')));
    assert.ok(!fs.existsSync(path.join(root, 'projects', 'half', 'project', 'spec.md')), 'not the project\'s own until approved');
    // specification and criteria only: no interviewer
    assert.equal((await call('/api/projects-new', { name: 'spec', spec: 'Print.', criteria: JSON.stringify(CRIT), options: {} })).data.define, false);
    // rename
    const r = await call('/api/project-title', { project: 'half', title: '半分' });
    assert.equal(r.code, 200); assert.equal(r.data.title, '半分');
    assert.equal((await call('/api/project-title', { project: 'half', title: '' })).code, 400);
    assert.equal((await call('/api/project-title', { project: '../x', title: 'a' })).code, 400);
    const list = await (await fetch(url + 'api/projects')).json() as any;
    assert.equal(list.projects.find((p: any) => p.name === 'half').project.title, '半分');
    assert.equal(list.projects.find((p: any) => p.name === 'half').define, null);
  } finally { server.close(); }
});

test('an imported copy can go to a chosen empty folder, never inside the source', async () => {
  const { importFolder } = await import('../src/importFolder.ts');
  const { h, root, done } = home();
  try {
    const src = path.join(h, 'Projects', 'App'); fs.mkdirSync(src, { recursive: true }); fs.writeFileSync(path.join(src, 'a.txt'), 'a');
    await assert.rejects(importFolder(root, { name: 'app', source: src, folder: path.join(src, 'copy') }), /元のフォルダの中/);
    const dest = path.join(h, 'Work', 'App'); fs.mkdirSync(dest, { recursive: true });
    const r = await importFolder(root, { name: 'app', source: src, folder: dest, title: 'アプリ', rules: '画面の文言は日本語\n' });
    assert.equal(fs.readFileSync(path.join(inputsDir(r.project.runsRoot), 'rules.md'), 'utf8'), '画面の文言は日本語\n');
    assert.equal(r.project.workdir, dest); assert.equal(r.project.title, 'アプリ');
    assert.equal(fs.readFileSync(path.join(dest, 'a.txt'), 'utf8'), 'a');
    assert.equal(r.project.runsRoot, path.join(root, 'projects', 'app'));
  } finally { done(); }
});

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });

test('the git check of a folder in use: what stops a start, what must be accepted, what is good to know', () => {
  const dir = tmp('gc-');
  let c = gitCheck(dir);
  assert.equal(c.repo, false); assert.equal(c.blocking.length, 0); assert.match(c.confirm.join(), /git init/);
  git(dir, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'a.txt'), 'a'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'one');
  c = gitCheck(dir);
  assert.deepEqual([c.blocking, c.confirm], [[], []]); assert.equal(c.branch, 'main'); assert.match(c.info.join(), /ブランチ「main」/);
  const clean = c.fingerprint;
  fs.writeFileSync(path.join(dir, 'a.txt'), 'b'); fs.writeFileSync(path.join(dir, '.env'), 'KEY=x'); fs.writeFileSync(path.join(dir, '写真.txt'), '');
  c = gitCheck(dir);
  assert.deepEqual(c.changed, ['a.txt']); assert.deepEqual(c.untracked.sort(), ['.env', '写真.txt']); assert.deepEqual(c.secretLike, ['.env']);
  assert.match(c.confirm.join(), /未コミットの変更 1 件/); assert.match(c.confirm.join(), /秘密らしい/);
  assert.notEqual(c.fingerprint, clean);
  // a nested folder of a repository, a detached HEAD, a merge half done: no start
  fs.mkdirSync(path.join(dir, 'sub'));
  assert.match(gitCheck(path.join(dir, 'sub')).blocking.join(), /別のリポジトリ/);
  git(dir, 'stash', '-u', '-q'); git(dir, 'checkout', '-q', '--detach');
  assert.match(gitCheck(dir).blocking.join(), /detached/);
  git(dir, 'checkout', '-q', 'main');
  fs.writeFileSync(path.join(fs.realpathSync(dir), '.git', 'MERGE_HEAD'), git(dir, 'rev-parse', 'HEAD'));
  assert.match(gitCheck(dir).blocking.join(), /マージの途中/);
});

test('a restore never loses what the studio did not make: it is kept under refs/studio/kept', () => {
  const dir = tmp('keep-');
  git(dir, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
  const base = commitAll(dir, 'base');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'studio');
  const built = commitAll(dir, 'built');
  assert.equal(keepBeforeRestore(dir, built, 'x0'), null); // already there, nothing changed: nothing to keep
  assert.equal(keepBeforeRestore(dir, base, 'x1'), 'refs/studio/kept/x1'); // an edit of the person may be inside this commit
  fs.writeFileSync(path.join(dir, 'mine.txt'), 'the person wrote this during the run');
  const ref = keepBeforeRestore(dir, base, 'x2');
  assert.equal(ref, 'refs/studio/kept/x2');
  restoreTo(dir, base);
  assert.ok(!fs.existsSync(path.join(dir, 'mine.txt')));
  assert.match(git(dir, 'show', `${ref}:mine.txt`), /the person wrote this/);
  assert.equal(branchOf(dir), 'main'); // no branch moved
  assert.equal(git(dir, 'rev-parse', 'HEAD').trim(), base);
});

test('a project in a folder of the person: starts wait for a safe, accepted git state', async () => {
  const { h, root, done } = home();
  const { url, server } = await serve({ root, port: 0, token: 'T', spawner: () => 0 });
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(url + p.slice(1), { method, headers: { 'content-type': 'application/json', 'x-studio-token': 'T' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { code: r.status, data: await r.json() as any };
  };
  try {
    const mine = path.join(h, 'Projects', 'Mine'); fs.mkdirSync(mine, { recursive: true });
    fs.writeFileSync(path.join(mine, 'a.txt'), 'a'); git(mine, 'init', '-q', '-b', 'main'); git(mine, 'add', '-A'); git(mine, 'commit', '-qm', 'one');
    fs.writeFileSync(path.join(mine, 'draft.txt'), 'half done');
    const made = await call('POST', '/api/import', { name: 'mine', source: mine, inPlace: true, options: {} });
    assert.equal(made.code, 200, JSON.stringify(made.data)); assert.equal(made.data.project.inPlace, true); assert.equal(made.data.project.workdir, fs.realpathSync(mine));
    assert.equal(git(mine, 'status', '--porcelain').trim(), '?? draft.txt'); // registering changed nothing
    const g = await call('GET', '/api/git-check?project=mine');
    assert.equal(g.data.accepted, false); assert.match(g.data.check.confirm.join(), /まだ追加していないファイル 1 件/);
    const start = await call('POST', '/api/start', { project: 'mine', maxCostUsd: 1 });
    assert.equal(start.code, 409); assert.match(start.data.error, /この状態で始めてよい/);
    assert.equal((await call('POST', '/api/git-ack', { project: 'mine', fingerprint: 'stale' })).code, 409);
    assert.equal((await call('POST', '/api/git-ack', { project: 'mine', fingerprint: g.data.check.fingerprint })).code, 200);
    assert.equal((await call('GET', '/api/git-check?project=mine')).data.accepted, true);
    assert.equal((await call('POST', '/api/start', { project: 'mine', maxCostUsd: 1 })).code, 200);
    // the state changes after the acceptance: accept again
    fs.writeFileSync(path.join(mine, 'more.txt'), '');
    fs.rmSync(path.join(root, 'projects', 'mine', 'runs'), { recursive: true, force: true });
    assert.equal((await call('POST', '/api/start', { project: 'mine', maxCostUsd: 1 })).code, 409);
    // a project made by the studio is never gated
    assert.equal((await call('GET', '/api/git-check?project=nope')).code, 404);
  } finally { server.close(); done(); }
});

test('keys that were already in a person\'s folder do not stop a run; new ones still do', async () => {
  const { newFindings } = await import('../src/recordFile.ts');
  const before = [{ file: '.env', pattern: 'github-token', count: 1 }];
  assert.deepEqual(newFindings([{ file: '.env', pattern: 'github-token', count: 1 }], before), []);
  assert.equal(newFindings([{ file: '.env', pattern: 'github-token', count: 2 }], before).length, 1);
  assert.equal(newFindings([{ file: 'notes.md', pattern: 'github-token', count: 1 }], before).length, 1);
  assert.equal(newFindings([{ file: 'x', pattern: 'anthropic-key', count: 1 }]).length, 1);
});

test('the copy for a reviewer or an auditor has every file of the version, also those marked export-ignore, and leaves the project\'s own index alone', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-export-')); const w = path.join(d, 'w'); fs.mkdirSync(path.join(w, 'test'), { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', w]);
  fs.writeFileSync(path.join(w, '.gitattributes'), 'test export-ignore\n'); fs.writeFileSync(path.join(w, 'test', 'a.txt'), 'a'); fs.writeFileSync(path.join(w, 'run.sh'), '#!/bin/sh\n', { mode: 0o755 }); fs.symlinkSync('run.sh', path.join(w, 'link'));
  const c = commitAll(w, 'one');
  fs.writeFileSync(path.join(w, 'later.txt'), 'x'); execFileSync('git', ['add', 'later.txt'], { cwd: w });
  const dest = path.join(d, 'copy'); exportSnapshot(w, c, dest);
  assert.deepEqual(fs.readdirSync(dest).sort(), ['.gitattributes', 'link', 'run.sh', 'test']);
  assert.equal(fs.readFileSync(path.join(dest, 'test', 'a.txt'), 'utf8'), 'a'); assert.ok(fs.statSync(path.join(dest, 'run.sh')).mode & 0o100); assert.equal(fs.readlinkSync(path.join(dest, 'link')), 'run.sh');
  assert.match(execFileSync('git', ['status', '--porcelain'], { cwd: w, encoding: 'utf8' }), /^A {2}later\.txt$/m);
});

test('changed files keep their names, also Japanese ones and ones with a space', () => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'names-')));
  ensureRepo(d); fs.writeFileSync(path.join(d, '設定.md'), 'a'); commitAll(d, 'one'); const from = headOf(d);
  fs.writeFileSync(path.join(d, '設定.md'), 'b'); fs.writeFileSync(path.join(d, '新しい 表.txt'), 'x');
  assert.deepEqual(changedSince(d, from), ['新しい 表.txt', '設定.md'].sort());
});

test('a note to the running run is offered only for a run whose roles read it, not for an inspection or a review', { timeout: 20_000 }, async () => {
  const root = tmp('note-');
  createProject(root, { name: 'p', spec: 's', criteria: { schema: 1, title: 't', items: [{ id: 'F1', text: 'x', required: true, how: 'y' }] }, options: {} });
  const run = path.join(root, 'projects', 'p', 'runs', 'p-1');
  fs.mkdirSync(path.join(run, 'loop'), { recursive: true });
  fs.writeFileSync(path.join(run, 'running.json'), JSON.stringify({ pid: process.pid, startedAt: 't' }));
  const { server } = createServer({ root, port: 0, token: 'T', spawner: () => 0 });
  // Handed to the server directly: this needs no port.
  const call = (method: string, url: string, body?: unknown) => new Promise<{ status: number; body: any }>((ok) => {
    const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { method, url, headers: { host: '127.0.0.1:0', 'x-studio-token': 'T' } });
    let status = 0;
    server.emit('request', req, { setHeader() {}, writeHead(code: number) { status = code; }, end(text: string) { ok({ status, body: JSON.parse(text) }); } });
  });
  const send = (body: unknown) => call('POST', '/api/chat', body);
  const offered = async () => (await call('GET', '/api/chat?project=p')).body.runningRun;
  // No state yet: what kind of run it is cannot be known.
  assert.equal(await offered(), null);
  assert.equal((await send({ project: 'p', text: 'hi', toRun: true, answer: false })).status, 409);
  assert.equal(fs.existsSync(path.join(run, 'loop', 'answers')), false);
  for (const playbook of ['inspect', 'review', 'diagnose', 'build']) {
    const takes = playbook === 'build';
    fs.writeFileSync(path.join(run, 'loop', 'state.json'), JSON.stringify({ schema: 1, runId: 'p-1', attempts: [], passHistory: [], costUsd: 0, final: null, config: { playbook, limits: {} } }));
    assert.equal(await offered(), takes ? 'p-1' : null, playbook);
    assert.equal((await send({ project: 'p', text: 'hi', toRun: true, answer: false })).status, takes ? 200 : 409, playbook);
  }
  assert.deepEqual(fs.readdirSync(path.join(run, 'loop', 'answers')), ['r1-a1-note-1.md']);
});

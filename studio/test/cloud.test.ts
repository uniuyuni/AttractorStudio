import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { askCloud, cloudProblems, cloudRepo, cloudView, connectCloud, followCloud, needsMac, openFollows, readFollow, repoPage, sendJob } from '../src/cloud.ts';
import { argsHere, runJob, unpackJob, TOKEN, type JobDeps } from '../src/cloudJob.ts';
import { receiveRecords, workState, type CloudJob } from '../src/cloudWork.ts';
import { createProject, readProject, type Project } from '../src/projects.ts';
import { serve, type Spawner } from '../src/serve.ts';

const sh = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const quiet = () => undefined;
const CRIT = { schema: 1, title: 't', items: [{ id: 'F1', text: 'x', required: true, how: 'run' }] };

/** A Mac with one project, a repository that stands in for GitHub, and a machine that gets the Mac's paths for a while. */
function setUp(options: object = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-')));
  const bin = path.join(base, 'claude'); fs.writeFileSync(bin, '#!/bin/sh\necho "2.1.300 (Claude Code)"\n', { mode: 0o755 });
  process.env.STUDIO_CLAUDE_BIN = bin; process.env[TOKEN] = 'tok-made-up-for-the-test';
  const home = path.join(base, 'home'); const hub = path.join(base, 'hub.git');
  fs.mkdirSync(path.join(home, 'settings'), { recursive: true }); fs.mkdirSync(hub); sh(hub, 'init', '-q', '--bare', '-b', 'main');
  fs.writeFileSync(path.join(home, 'settings', 'cloud.json'), JSON.stringify({ repo: hub }));
  const p = createProject(home, { name: 'app', spec: 's', criteria: CRIT, options: { place: 'cloud', ...options } } as never);
  const w = p.workdir;
  sh(w, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(w, 'a.txt'), 'one\n'); fs.writeFileSync(path.join(w, '.gitignore'), 'node_modules/\n.env\n'); sh(w, 'add', '-A'); sh(w, 'commit', '-qm', 'first');
  fs.writeFileSync(path.join(w, 'new.txt'), 'not committed\n'); fs.writeFileSync(path.join(w, '.env'), 'X=1\n');
  const run = path.join(p.runsRoot, 'runs', 'r1'); fs.mkdirSync(run, { recursive: true });
  const other = path.join(p.runsRoot, 'runs', 'old'); fs.mkdirSync(path.join(other, 'loop'), { recursive: true }); fs.writeFileSync(path.join(other, 'loop', 'state.json'), '{"kept":true}');
  const away = path.join(base, 'away'); fs.mkdirSync(away);
  let n = 0;
  /** The next machine: the Mac's folders are out of its sight. */
  const machine = async (deps: Partial<JobDeps> & Pick<JobDeps, 'start'>, look: () => void = quiet) => {
    const job = readFollow(run)!.job!; const from = path.join(base, `machine${++n}`);
    fs.renameSync(home, path.join(away, 'home')); // the work folder is in it
    try {
      sh(base, 'clone', '-q', '-b', `job/${job.id}`, hub, from);
      await unpackJob(from); look();
      await runJob(from, { again: async () => undefined, syncMs: 30, log: quiet, ...deps });
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
      fs.renameSync(path.join(away, 'home'), home);
    }
  };
  const send = async (args = ['loop', '--id', 'r1']) => { askCloud(p.runsRoot, run, args); const f = readFollow(run)!; f.job = await sendJob(run, f); fs.writeFileSync(path.join(run, 'cloud', 'job.json'), JSON.stringify(f)); return f.job; };
  const follow = (stopping = () => false) => followCloud(run, { stopping, log: quiet, pollMs: 20 });
  return { base, home, hub, p, w, run, other, machine, send, follow, branches: () => sh(hub, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/').split('\n').filter(Boolean) };
}
const at = (run: string, f: string) => path.join(run, f);
const put = (f: string, t: string) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };
const quick = (work: () => void): JobDeps['start'] => () => ({ done: (async () => { work(); await new Promise((r) => setTimeout(r, 60)); })(), stop: quiet });

test('a run goes to the cloud and comes back: records, commits, uncommitted files; nothing stays on GitHub', async () => {
  const s = setUp();
  await s.send();
  assert.deepEqual(s.branches().map((b) => b.split('/')[0]).sort(), ['job', 'main']); // the workflow is on the default branch
  assert.match(sh(s.hub, 'show', 'main:.github/workflows/studio.yml'), /workflow_dispatch/);
  const job = readFollow(s.run)!.job!;
  const sent = sh(s.hub, 'ls-tree', '-r', '--name-only', `job/${job.id}`);
  assert.ok(sent.includes('studio/src/cli.ts')); assert.ok(!/node_modules|\.env$/m.test(sent));
  assert.equal(cloudView(s.run)!.step, 'waiting');
  await s.machine({ start: quick(() => {
    assert.equal(fs.readFileSync(path.join(s.w, 'new.txt'), 'utf8'), 'not committed\n'); // as it was, and still not committed
    fs.writeFileSync(path.join(s.w, 'a.txt'), 'two\n'); sh(s.w, 'add', 'a.txt'); sh(s.w, 'commit', '-qm', 'cloud'); sh(s.w, 'branch', 'side');
    fs.writeFileSync(path.join(s.w, 'new.txt'), 'changed there\n');
    put(at(s.run, 'loop/state.json'), '{"done":1}'); put(at(s.run, 'loop/deep/x.log'), 'log');
    put(at(s.other, 'loop/state.json'), '{"kept":false}'); // not this job's
  }) }, () => {
    assert.ok(!fs.existsSync(path.join(s.w, '.env')));
    const p = readProject(s.p.runsRoot)!; assert.equal(p.options.place, undefined);
  });
  assert.equal(fs.readFileSync(path.join(s.w, 'a.txt'), 'utf8'), 'one\n'); // nothing here has changed yet
  assert.equal(await s.follow(), true);
  assert.equal(fs.readFileSync(path.join(s.w, 'a.txt'), 'utf8'), 'two\n');
  assert.equal(sh(s.w, 'log', '-1', '--format=%s'), 'cloud'); assert.equal(sh(s.w, 'rev-parse', 'side'), sh(s.w, 'rev-parse', 'HEAD'));
  assert.equal(sh(s.w, 'status', '--porcelain'), '?? new.txt'); assert.equal(fs.readFileSync(path.join(s.w, 'new.txt'), 'utf8'), 'changed there\n');
  assert.ok(fs.existsSync(path.join(s.w, '.env')));
  assert.equal(fs.readFileSync(at(s.run, 'loop/state.json'), 'utf8'), '{"done":1}'); assert.equal(fs.readFileSync(at(s.run, 'loop/deep/x.log'), 'utf8'), 'log');
  assert.equal(fs.readFileSync(at(s.other, 'loop/state.json'), 'utf8'), '{"kept":true}');
  assert.deepEqual(s.branches(), ['main']); assert.equal(sh(s.w, 'for-each-ref', 'refs/studio/'), '');
  assert.deepEqual(openFollows(s.p.runsRoot), []); assert.equal(cloudView(s.run), null);
  assert.equal(readProject(s.p.runsRoot)!.options.place, 'cloud');
});

test('when a machine\'s time is up a second one goes on from there', async () => {
  const s = setUp(); await s.send(['loop', '--id', 'r1', '--audit-again', 'F1']); let asked = 0; const seen: string[][] = [];
  const until = (work: () => void): JobDeps['start'] => (args) => { seen.push(args); work(); let end = quiet as () => void; return { done: new Promise<void>((r) => { end = r; }), stop: () => end() }; };
  await s.machine({ workMs: 100, again: async () => { asked++; }, start: until(() => { put(at(s.run, 'loop/state.json'), '1'); fs.writeFileSync(path.join(s.w, 'half.txt'), 'half'); fs.writeFileSync(path.join(s.w, 'a.txt'), 'c1\n'); sh(s.w, 'commit', '-qam', 'c1'); }) });
  assert.equal(asked, 1);
  await s.machine({ start: quick(() => { fs.writeFileSync(path.join(s.w, 'a.txt'), 'c2\n'); sh(s.w, 'commit', '-qam', 'c2'); put(at(s.run, 'loop/state.json'), '2'); }) }, () => {
    assert.equal(fs.readFileSync(at(s.run, 'loop/state.json'), 'utf8'), '1');
    assert.equal(fs.readFileSync(path.join(s.w, 'half.txt'), 'utf8'), 'half'); assert.equal(sh(s.w, 'log', '-1', '--format=%s'), 'c1');
  });
  assert.equal(await s.follow(), true);
  assert.equal(sh(s.w, 'log', '--format=%s'), 'c2\nc1\nfirst'); assert.equal(fs.readFileSync(path.join(s.w, 'half.txt'), 'utf8'), 'half');
  assert.deepEqual(seen[0], ['loop', '--id', 'r1', '--audit-again', 'F1']);
});

test('the word to stop reaches the run, and what there is comes back', async () => {
  const s = setUp(); const job = await s.send(); let stopped = false;
  const machine = s.machine({ start: () => {
    put(at(s.run, 'loop/state.json'), 'half'); let end = quiet as () => void;
    setTimeout(() => sh(s.hub, 'update-ref', `refs/heads/stop/${job.id}`, 'main'), 50);
    return { done: new Promise<void>((r) => { end = r; }), stop: () => { stopped = true; end(); } };
  } });
  await machine; assert.ok(stopped);
  assert.equal(await s.follow(), true); assert.equal(fs.readFileSync(at(s.run, 'loop/state.json'), 'utf8'), 'half');
  assert.deepEqual(s.branches(), ['main']);
});

test('a folder changed on the Mac in the meantime is left alone until the person has put it right', async () => {
  const s = setUp(); await s.send();
  await s.machine({ start: quick(() => { fs.writeFileSync(path.join(s.w, 'a.txt'), 'two\n'); sh(s.w, 'commit', '-qam', 'cloud'); }) });
  fs.writeFileSync(path.join(s.w, 'mine.txt'), 'mine');
  assert.equal(await s.follow(), false);
  assert.equal(fs.readFileSync(path.join(s.w, 'a.txt'), 'utf8'), 'one\n'); assert.equal(fs.readFileSync(path.join(s.w, 'mine.txt'), 'utf8'), 'mine');
  assert.equal(cloudView(s.run)!.step, 'stuck'); assert.match(cloudView(s.run)!.problem!, /変わっています/);
  assert.throws(() => askCloud(s.p.runsRoot, s.run, ['loop']), /まだ取り込んでいない/);
  assert.match(sh(s.w, 'for-each-ref', '--format=%(refname)', 'refs/studio/cloud/'), /\/main$/m); // the commits are here all the same
  fs.rmSync(path.join(s.w, 'mine.txt'));
  assert.equal(await s.follow(), true); assert.equal(fs.readFileSync(path.join(s.w, 'a.txt'), 'utf8'), 'two\n');
});

test('without the sign-in on GitHub the page says so; a record that holds the sign-in never leaves the machine', async () => {
  const s = setUp(); await s.send();
  const token = process.env[TOKEN]!; delete process.env[TOKEN];
  await s.machine({ start: () => { throw new Error('must not start'); } });
  assert.equal(await s.follow(), false); assert.match(readFollow(s.run)!.problem!, new RegExp(TOKEN)); assert.ok(readFollow(s.run)!.done);
  process.env[TOKEN] = token;
  await s.send();
  await s.machine({ start: quick(() => { put(at(s.run, 'loop/bad.log'), `x ${token} y`); put(at(s.run, 'loop/good.log'), 'fine'); }) });
  assert.equal(sh(s.hub, 'log', '--all', '-S', token, '--format=%s'), '');
  assert.equal(await s.follow(), true);
  assert.ok(!fs.existsSync(at(s.run, 'loop/bad.log'))); assert.ok(fs.existsSync(at(s.run, 'loop/good.log')));
});

test('records from the cloud land only where this run may write, and never as links', async () => {
  const s = setUp(); const job: CloudJob = await s.send();
  const git = path.join(s.home, 'cache', 'cloud', `${job.id}.git`); const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: git, input: 'evil', encoding: 'utf8' }).trim();
  const env = { ...process.env, GIT_INDEX_FILE: path.join(git, 'evil-index') };
  const add = (mode: string, f: string) => execFileSync('git', ['update-index', '--add', '--cacheinfo', `${mode},${blob},${f}`], { cwd: git, env });
  const r = 'projects/app/runs';
  for (const f of ['settings/evil.json', 'projects/app/project.json', `${r}/old/loop/state.json`, `${r}/r1/running.json`, `${r}/r1/cloud/job.json`, 'projects/other/runs/r1/x', `${r}/r1/ok.txt`, `${r}/fresh/ok.txt`]) add('100644', f);
  add('120000', `${r}/r1/link`);
  const tree = execFileSync('git', ['write-tree'], { cwd: git, env, encoding: 'utf8' }).trim();
  const before = fs.readFileSync(path.join(s.p.runsRoot, 'project.json'), 'utf8');
  await receiveRecords(git, job, sh(git, 'commit-tree', tree, '-m', 'x'), null);
  assert.ok(!fs.existsSync(path.join(s.home, 'settings', 'evil.json'))); assert.ok(!fs.existsSync(path.join(s.home, 'projects', 'other')));
  assert.equal(fs.readFileSync(path.join(s.p.runsRoot, 'project.json'), 'utf8'), before); assert.equal(fs.readFileSync(at(s.other, 'loop/state.json'), 'utf8'), '{"kept":true}');
  assert.ok(!fs.existsSync(at(s.run, 'running.json'))); assert.ok(!fs.existsSync(at(s.run, 'link'))); assert.notEqual(fs.readFileSync(at(s.run, 'cloud/job.json'), 'utf8'), 'evil');
  assert.equal(fs.readFileSync(at(s.run, 'ok.txt'), 'utf8'), 'evil'); assert.ok(fs.existsSync(path.join(s.p.runsRoot, 'runs', 'fresh', 'ok.txt')));
});

test('what cannot go to the cloud is said before anything is sent', async () => {
  const s = setUp(); const bad = (over: object): string => cloudProblems({ ...s.p, options: { ...s.p.options, ...over } } as Project).join(' ');
  assert.equal(bad({}), '');
  assert.match(bad({ hostTests: true }), /Mac が要る/); assert.match(bad({ buildModel: 'gpt-5.5' }), /Claude のサブスクだけ/);
  fs.writeFileSync(path.join(s.w, 'id_rsa'), 'x'); assert.match(bad({}), /秘密らしい/); fs.rmSync(path.join(s.w, 'id_rsa'));
  fs.writeFileSync(path.join(s.w, '.gitmodules'), ''); assert.match(bad({}), /サブモジュール/); fs.rmSync(path.join(s.w, '.gitmodules'));
  sh(s.w, 'checkout', '-q', '--detach'); assert.throws(() => workState(s.w), /ブランチ/); sh(s.w, 'checkout', '-q', 'main');
  await assert.rejects(connectCloud(s.home, 'https://example.com/a/b'), /GitHub/);
  assert.equal(await connectCloud(s.home, ''), null); assert.equal(cloudRepo(s.home), null); assert.match(bad({}), /リポジトリが、まだ/);
  assert.equal(repoPage('git@github.com:me/x.git'), 'https://github.com/me/x'); assert.equal(needsMac(s.run), false);
  const job = { studioDir: '/mac/studio' } as CloudJob;
  assert.deepEqual(argsHere(['loop', '--roles', '/mac/studio/config/r.json', '--allow-read', '/opt/x', '--new-settings', '--audit-again', 'F1'], job, '/m/studio', true), ['loop', '--roles', '/m/studio/config/r.json']);
});

test('the screen starts the stand-in for a cloud project, refuses what cannot go, and picks up what is still to be fetched', async () => {
  const s = setUp({ maxCostUsd: 3 }); const calls: string[][] = []; const spawner: Spawner = (args) => { calls.push(args); return 2 ** 22 + 7; }; // no such process
  const open = async () => { const { url, server } = await serve({ root: s.home, port: 0, token: 'T', spawner }); const call = async (m: string, p: string, b?: unknown) => { const r = await fetch(url + p, { method: m, headers: { 'content-type': 'application/json', 'x-studio-token': 'T' }, body: b ? JSON.stringify(b) : undefined }); return { code: r.status, data: await r.json() as any }; }; return { call, server }; };
  sh(s.w, 'add', '-A'); sh(s.w, 'commit', '-qm', 'all'); fs.rmSync(path.join(s.p.runsRoot, 'runs'), { recursive: true });
  const a = await open();
  try {
    const no = await a.call('POST', 'api/start', { project: 'app', maxCostUsd: 3 }); assert.equal(no.code, 200, JSON.stringify(no.data));
    const go = calls.at(-1);
    assert.equal(go?.[0], 'cloud', JSON.stringify([no, calls])); assert.equal(readFollow(go![2]!)!.args[0], 'loop');
  } finally { a.server.close(); }
  calls.length = 0; const dir = openFollows(s.p.runsRoot)[0]!; for (const f of ['gui.json']) fs.rmSync(path.join(dir, f), { force: true });
  const b = await open();
  try { assert.deepEqual(calls, [['cloud', '--run', dir]]); } finally { b.server.close(); }
});

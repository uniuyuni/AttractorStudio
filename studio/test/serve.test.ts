import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { adoptInspection, loopArgs, readRunFile, type Project } from '../src/projects.ts';
import { execFileSync } from 'node:child_process';
import { serve, suggestedAllowRead, type Spawner } from '../src/serve.ts';

const CRIT = { schema: 1, title: 't', items: [{ id: 'F1', text: 'prints hello', required: true, how: 'run it' }] };

async function start(spawner: Spawner) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'serve-')));
  const { url, server } = await serve({ root, port: 0, token: 'T0K', spawner });
  const call = async (method: string, p: string, body?: unknown, headers: Record<string, string> = { 'x-studio-token': 'T0K' }) => {
    const res = await fetch(url + p.replace(/^\//, ''), { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { code: res.status, data: await res.json().catch(() => null) as any };
  };
  return { root, url, server, call };
}

/** A real, harmless process to stand in for a run (so "running" and "stop" are real). */
const sleeper = (calls: { args: string[]; log: string }[]): Spawner => (args, log) => {
  calls.push({ args, log });
  const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: 'ignore' });
  c.unref();
  return c.pid!;
};

test('the GUI answers only its own host, needs the token for changes, and never serves files outside a run', async () => {
  const calls: { args: string[]; log: string }[] = [];
  const { root, url, server, call } = await start(sleeper(calls));
  try {
    const page = await fetch(url);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /content="T0K"/);
    assert.match(page.headers.get('content-security-policy') ?? '', /script-src 'self'/);
    // a foreign Host header (DNS rebinding) is refused
    const port = (server.address() as { port: number }).port;
    const foreign = await new Promise<number>((resolve) => http.get({ host: '127.0.0.1', port, path: '/api/projects', headers: { host: 'evil.example:' + port } }, (r) => { r.resume(); resolve(r.statusCode!); }));
    assert.equal(foreign, 403);
    // changes need the token, and a foreign Origin is refused even with it
    assert.equal((await call('POST', '/api/projects', { name: 'x' }, {})).code, 403);
    assert.equal((await call('POST', '/api/projects', { name: 'x' }, { 'x-studio-token': 'T0K', origin: 'http://evil.example' })).code, 403);
    // bad input is explained, nothing is created
    const bad = await call('POST', '/api/projects', { name: 'Bad Name', spec: '', criteria: { schema: 1, title: 't', items: [] }, options: { maxCostUsd: 500 } });
    assert.equal(bad.code, 400);
    assert.match(bad.data.error, /名前/); assert.match(bad.data.error, /仕様が空/); assert.match(bad.data.error, /費用の上限/);
    assert.deepEqual(fs.readdirSync(path.join(root, 'projects')), []);

    const made = await call('POST', '/api/projects', { name: 'hello', spec: 'Print hello.', criteria: CRIT, rules: 'Use Node.', options: { maxCostUsd: 4, requireCmds: ['node'], codeReview: true } });
    assert.equal(made.code, 200, JSON.stringify(made.data));
    assert.deepEqual(fs.readdirSync(path.join(root, 'work', 'hello')), []); // an empty work folder
    for (const f of ['project.json', 'project/spec.md', 'project/criteria.json', 'project/rules.md']) assert.ok(fs.existsSync(path.join(root, 'projects', 'hello', f)), f);
    assert.equal((await call('POST', '/api/projects', { name: 'hello', spec: 'again', criteria: CRIT, options: {} })).code, 400); // never overwrites

    // start: one detached process with the project's arguments and the cap typed on the screen
    const st = await call('POST', '/api/start', { project: 'hello', maxCostUsd: 2.5 });
    assert.equal(st.code, 200, JSON.stringify(st.data));
    assert.equal(st.data.id, 'hello-build');
    const a = calls[0]!.args;
    assert.deepEqual(a.slice(0, 2), ['loop', '--workdir']);
    assert.equal(a[a.indexOf('--max-cost') + 1], '2.5');
    assert.ok(!a.includes('--auth') && !a.includes('--roles')); // billing comes from config/roles.json until the person chooses
    assert.ok(a.includes('--code-review') && a.includes('--rules') && a.includes('--require-cmd'));
    assert.equal((await call('POST', '/api/start', { project: 'hello' })).code, 409); // one run at a time per work folder

    const list = await call('GET', '/api/projects');
    assert.equal(list.data.projects[0].runs[0].status, 'running');
    const run = await call('GET', '/api/run?project=hello&id=hello-build');
    assert.equal(run.data.stoppable, true);
    // files: only inside the run, never hidden ones, never through ..
    fs.writeFileSync(path.join(root, 'projects', 'hello', 'runs', 'hello-build', 'STATUS.md'), '# ok');
    assert.equal((await call('GET', '/api/file?project=hello&id=hello-build&path=STATUS.md')).data.text, '# ok');
    assert.equal((await call('GET', '/api/file?project=hello&id=hello-build&path=../../project.json')).code, 400);
    assert.equal((await call('GET', '/api/file?project=..&id=hello-build&path=STATUS.md')).code, 400);

    const stop = await call('POST', '/api/stop', { project: 'hello', id: 'hello-build' });
    assert.equal(stop.code, 200);
    await new Promise((r) => setTimeout(r, 300));
    const gone = (await call('GET', '/api/run?project=hello&id=hello-build')).data; // stopped before it saved any state: it says so
    assert.equal(gone.brief.status, 'stopped'); assert.match(gone.explain.title, /始まる前に/);
  } finally { server.close(); }
});

test('a run started from the command line is listed and can be resumed with only its place and id', async () => {
  const calls: { args: string[]; log: string }[] = [];
  const { root, server, call } = await start(sleeper(calls));
  try {
    const runRoot = path.join(root, 'projects', 'old', 'runs', 'old-1');
    fs.mkdirSync(path.join(runRoot, 'loop'), { recursive: true });
    fs.writeFileSync(path.join(runRoot, 'loop', 'state.json'), JSON.stringify({ final: null, costUsd: 1.2, passHistory: [5], attempts: [{ round: 1, runs: [] }], config: { workdir: path.join(root, 'old'), limits: { maxCostUsd: 8 } } }));
    const list = await call('GET', '/api/projects');
    const p = list.data.projects.find((x: any) => x.name === 'old');
    assert.equal(p.managed, false);
    assert.equal(p.runs[0].status, 'stopped');
    assert.equal((await call('POST', '/api/start', { project: 'old' })).code, 400); // not created here
    const r = await call('POST', '/api/resume', { project: 'old', id: 'old-1' });
    assert.equal(r.code, 200, JSON.stringify(r.data));
    assert.deepEqual(calls[0]!.args, ['loop', '--workdir', path.join(root, 'old'), '--runs-root', path.join(root, 'projects', 'old'), '--id', 'old-1']);
    await call('POST', '/api/stop', { project: 'old', id: 'old-1' });
  } finally { server.close(); }
});

test('project helpers: arguments follow the options; a file outside the run is refused; the toolchain suggestion is never the home folder', () => {
  const p: Project = { schema: 1, name: 'n', createdAt: 't', workdir: '/w/n', runsRoot: '/w/projects/n', options: { buildModel: 'B', coderModel: 'C', auditModel: '', singleBuilder: true, specReview: true, codeReview: false, council: false, maxCostUsd: 6, maxRounds: 4, allowRead: ['/x/env'], requireCmds: [], toolkits: ['swift'], vm: 'vm-x', vmNote: 'python 3.11' } };
  assert.deepEqual(loopArgs(p, 'n-1').slice(loopArgs(p, 'n-1').indexOf('--toolkit'), loopArgs(p, 'n-1').indexOf('--toolkit') + 2), ['--toolkit', 'swift']);
  const a = loopArgs(p, 'n-1');
  assert.ok(a.includes('--no-council') && a.includes('--single-builder') && a.includes('--spec-review') && !a.includes('--coder-model') && !a.includes('--audit-model'));
  assert.equal(a[a.indexOf('--max-rounds') + 1], '4');
  assert.deepEqual(a.slice(a.indexOf('--vm'), a.indexOf('--vm') + 4), ['--vm', 'vm-x', '--vm-note', 'python 3.11']);
  assert.equal(a[a.indexOf('--allow-read') + 1], '/x/env');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-'));
  assert.throws(() => readRunFile(dir, '/etc/hosts'));
  assert.throws(() => readRunFile(dir, '.git/config'));
  assert.deepEqual(suggestedAllowRead('/Users/u/node', '/Users/u'), []);
  assert.deepEqual(suggestedAllowRead('/Users/u/P/A/.pixi/envs/default/bin/node', '/Users/u'), ['/Users/u/P/A/.pixi/envs/default']);
});

test('a finished inspection starts a quick fix of the chosen findings, only on the inspected version', async () => {
  const calls: { args: string[]; log: string }[] = [];
  const { root, server, call } = await start((args, log) => { calls.push({ args, log }); return 2 ** 22 + 7; }); // a pid that is not running
  try {
    const wd = path.join(root, 'work', 'qa'); fs.mkdirSync(wd, { recursive: true });
    fs.writeFileSync(path.join(wd, 'a.swift'), 'let x = 1\n');
    const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@y', ...a], { cwd: wd, encoding: 'utf8' }).trim();
    g('init', '-q'); g('add', '-A'); g('commit', '-qm', 's');
    const p = adoptInspection(root, { name: 'qa', request: 'Look at git.', options: { toolkits: ['swift'] } });
    const run = path.join(p.runsRoot, 'runs', 'qa-1');
    fs.mkdirSync(path.join(run, 'loop', 'answers'), { recursive: true });
    const finding = { id: 'F1', title: 'バッジが出ない', severity: 'major', where: 'G.swift:1', what: 'x', evidence: 'y', confidence: 'high', plain: '説明' };
    fs.writeFileSync(path.join(run, 'loop', 'state.json'), JSON.stringify({ runId: 'qa-1', config: { workdir: wd, playbook: 'inspect', limits: { maxCostUsd: 8 } }, final: { kind: 'done', reason: 'done', detail: 'd', at: 't' }, attempts: [{ round: 1, attempt: 1, baseCommit: g('rev-parse', 'HEAD'), runs: [] }], costUsd: 2 }));
    fs.writeFileSync(path.join(run, 'loop', 'inspection.json'), JSON.stringify({ findings: [finding], verdicts: [{ id: 'F1', verdict: 'confirmed', note: 'n' }] }));
    fs.writeFileSync(path.join(run, 'loop', 'answers', 'r1-a1-fix.md'), '- Q1. F1（中）バッジが出ない\n  Answer: 直す\n');
    // The work folder moved since the inspection: refused.
    fs.writeFileSync(path.join(wd, 'a.swift'), 'let x = 2\n'); g('commit', '-qam', 'moved');
    assert.equal((await call('POST', '/api/fix', { project: 'qa', id: 'qa-1', maxCostUsd: 6 })).code, 409);
    g('reset', '-q', '--hard', 'HEAD~1');
    const r = await call('POST', '/api/fix', { project: 'qa', id: 'qa-1', maxCostUsd: 6 });
    assert.equal(r.code, 200, JSON.stringify(r.data));
    assert.deepEqual([r.data.id, r.data.groups], ['qa-1-fix', 1]);
    assert.deepEqual(calls[0]!.args, ['fix-chain', '--run', run]);
    const chain = () => JSON.parse(fs.readFileSync(path.join(run, 'loop', 'fix', 'chain.json'), 'utf8'));
    assert.deepEqual([chain().capUsd, chain().batches], [6, [{ runId: 'qa-1-fix', ids: ['F1'] }]]);
    // A group that was cut off is resumed through the chain, so that the groups after it follow.
    const fix = path.join(p.runsRoot, 'runs', 'qa-1-fix'); fs.mkdirSync(path.join(fix, 'loop'), { recursive: true });
    const state = { runId: 'qa-1-fix', config: { workdir: wd, playbook: 'quick-fix', limits: { maxCostUsd: 6 } }, final: null as unknown, attempts: [], costUsd: 4 };
    fs.writeFileSync(path.join(fix, 'loop', 'state.json'), JSON.stringify(state));
    assert.equal((await call('POST', '/api/resume', { project: 'qa', id: 'qa-1-fix' })).code, 200);
    assert.deepEqual(calls[1]!.args, ['fix-chain', '--run', run]);
    // Ended at its cap: only more money takes it up again, and then it goes on by itself.
    fs.writeFileSync(path.join(fix, 'loop', 'state.json'), JSON.stringify({ ...state, costUsd: 6.1, createdAt: '2026-01-01', final: { kind: 'aborted', reason: 'limit', detail: 'cost', at: '2026-01-02' } }));
    const more = (usd?: number) => call('POST', '/api/resume', { project: 'qa', id: 'qa-1-fix', ...(usd ? { maxCostUsd: usd } : {}) });
    assert.deepEqual([(await more()).code, (await more(6.2)).code, (await more(12)).code], [409, 400, 200]);
    assert.deepEqual([calls.at(-1)!.args[0], ...calls.at(-1)!.args.slice(-2)], ['loop', '--max-cost', '12']);
    const next = path.join(p.runsRoot, 'runs', 'qa-later', 'loop'); fs.mkdirSync(next, { recursive: true });
    fs.writeFileSync(path.join(next, 'state.json'), JSON.stringify({ ...state, createdAt: '2026-01-03', attempts: [{ runs: [{}] }] }));
    assert.match((await more(12)).data.error, /qa-later/);
    fs.rmSync(path.dirname(next), { recursive: true });
    calls.length = 2; fs.writeFileSync(path.join(fix, 'loop', 'state.json'), JSON.stringify(state));
    // Asked again, the cap is for what is left; once all groups are over there is nothing to go on with.
    assert.equal((await call('POST', '/api/fix', { project: 'qa', id: 'qa-1', maxCostUsd: 5 })).code, 200);
    assert.equal(chain().capUsd, 9);
    fs.writeFileSync(path.join(fix, 'loop', 'state.json'), JSON.stringify({ ...state, final: { kind: 'done', reason: 'done' } }));
    assert.equal((await call('POST', '/api/fix', { project: 'qa', id: 'qa-1' })).code, 409);
    assert.equal((await call('POST', '/api/fix-stop', { project: 'qa', id: 'qa-1' })).code, 409, 'nothing is running');
  } finally { server.close(); }
});

test('the screen starts a next run, talks in the project chat, changes settings, and prepares VMs only through its own scripts', async () => {
  const calls: { args: string[]; log: string }[] = [];
  const scripts: { cmd: string; args: string[]; env: Record<string, string> }[] = [];
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'serve-')));
  const { url, server } = await serve({ root, port: 0, token: 'T0K', spawner: sleeper(calls), scriptSpawner: (cmd, args, env) => { scripts.push({ cmd, args, env }); return sleeper([])(args, path.join(root, 'x.log')); } });
  const call = async (method: string, p: string, body?: unknown) => {
    const res = await fetch(url + p.replace(/^\//, ''), { method, headers: { 'content-type': 'application/json', 'x-studio-token': 'T0K' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { code: res.status, data: await res.json().catch(() => null) as any };
  };
  try {
    fs.mkdirSync(path.join(root, 'work', 'app'), { recursive: true });
    adoptInspection(root, { name: 'app', request: 'look' });
    // a refactor on existing code: its own spec and criteria, the starting version for the auditor
    const bad = await call('POST', '/api/next', { project: 'app', proposal: { playbook: 'build', title: 't', request: 'r', maxCostUsd: 2 } });
    assert.equal(bad.code, 400); assert.match(bad.data.error, /始められません/);
    const r = await call('POST', '/api/next', { project: 'app', proposal: { playbook: 'refactor', title: '分ける', request: 'split', maxCostUsd: 2 } });
    assert.equal(r.code, 200, JSON.stringify(r.data));
    assert.equal(r.data.id, 'app-refactor');
    const a = calls[0]!.args;
    assert.ok(a.includes('--compare-base') && a[a.indexOf('--playbook') + 1] === 'refactor');
    assert.ok(fs.existsSync(path.join(root, 'projects', 'app', 'next', 'app-refactor', 'criteria.json')));
    assert.equal((await call('POST', '/api/next', { project: 'app', proposal: { playbook: 'inspect', title: 't', request: 'r', maxCostUsd: 2 } })).code, 409, 'one run at a time');
    // settings wait for the run to stop
    assert.equal((await call('POST', '/api/project-options', { project: 'app', options: { maxCostUsd: 7 } })).code, 409);
    process.kill(JSON.parse(fs.readFileSync(path.join(root, 'projects', 'app', 'runs', 'app-refactor', 'gui.json'), 'utf8')).pid);
    await new Promise((res) => setTimeout(res, 200));
    const o = await call('POST', '/api/project-options', { project: 'app', options: { maxCostUsd: 7, playbook: undefined } });
    assert.equal(o.code, 200); assert.equal(o.data.options.maxCostUsd, 7); assert.equal(o.data.options.playbook, 'inspect');
    // the chat: the person's message is kept and the concierge is started; one answer at a time
    const c1 = await call('POST', '/api/chat', { project: 'app', text: '次はテストを足したい' });
    assert.equal(c1.code, 200);
    assert.deepEqual(calls.at(-1)!.args.slice(0, 2), ['chat', '--project']);
    assert.equal((await call('POST', '/api/chat', { project: 'app', text: 'もう一つ' })).code, 409);
    const tl = await call('GET', '/api/chat?project=app');
    assert.ok(tl.data.thinking); assert.ok(tl.data.entries.some((e: any) => e.from === 'person' && /テスト/.test(e.text)));
    assert.ok(tl.data.entries.some((e: any) => e.run?.id === 'app-refactor'));
    // the run's page explains and offers next steps
    const run = await call('GET', '/api/run?project=app&id=app-refactor');
    assert.equal(run.code, 200); assert.ok('explain' in run.data);
    // VMs: a recipe runs scripts/vm-prepare.sh; deleting anything but a leftover is refused
    const vp = await call('POST', '/api/vm-prepare', { name: 'studio-x', recipe: 'swift-clt' });
    assert.equal(vp.code, 200, JSON.stringify(vp.data));
    assert.match(scripts[0]!.args[0]!, /scripts\/vm-prepare\.sh$/); assert.equal(scripts[0]!.args[1], 'studio-x');
    assert.equal((await call('POST', '/api/vm-prepare', { name: 'studio-x', recipe: 'swift-clt' })).code, 409);
    assert.equal((await call('POST', '/api/vm-prepare', { name: 'x', recipe: 'nope' })).code, 400);
    assert.equal((await call('POST', '/api/vm-delete', { name: 'studio-swift' })).code, 409);
    const v = await call('GET', '/api/version');
    assert.equal(v.code, 200); assert.equal(v.data.changed, false);
  } finally {
    for (const f of [path.join(root, 'projects', 'app', 'chat', 'gui.json'), path.join(root, 'cache', 'vm-jobs', 'studio-x.json')]) try { process.kill(JSON.parse(fs.readFileSync(f, 'utf8')).pid); } catch { /* gone */ }
    server.close();
  }
});

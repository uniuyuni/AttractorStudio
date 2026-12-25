import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pressView } from '../src/press.ts';
import { runBrief } from '../src/projects.ts';
import { atWork } from '../src/runLock.ts';
import { serve } from '../src/serve.ts';

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

async function setup() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'press-')));
  const pids: number[] = [];
  const spawner = () => { const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' }); pids.push(c.pid!); return c.pid!; };
  const { url, server } = await serve({ root, port: 0, token: 'T', spawner });
  const call = async (method: string, p: string, body?: unknown) => {
    const res = await fetch(url + p, { method, headers: { 'content-type': 'application/json', 'x-studio-token': 'T' }, body: body ? JSON.stringify(body) : undefined });
    return { code: res.status, data: await res.json() as any };
  };
  const wd = path.join(root, 'work'); fs.mkdirSync(wd);
  const run = (id: string, state: object) => {
    const r = path.join(root, 'projects', 'p', 'runs', id); fs.mkdirSync(path.join(r, 'loop'), { recursive: true });
    fs.writeFileSync(path.join(r, 'loop', 'state.json'), JSON.stringify({ runId: id, config: { workdir: wd, limits: { maxCostUsd: 6 } }, attempts: [], costUsd: 1, final: null, ...state }));
    return r;
  };
  const end = () => { for (const p of pids) try { process.kill(p); } catch { /* gone */ } server.close(); };
  return { root, run, call, pids, end };
}

test('a refused resume names the run in the way and stays on the page; pressed again on a run that goes, it is no error', async () => {
  const e = await setup();
  try {
    const a = e.run('a', {}); const b = e.run('b', {});
    assert.equal((await e.call('POST', 'api/resume', { project: 'p', id: 'a' })).code, 200);
    assert.equal(pressView(a)!.phase, 'working');
    assert.deepEqual((await e.call('POST', 'api/resume', { project: 'p', id: 'a' })).data, { already: true });
    assert.equal(e.pids.length, 1, 'not started twice');
    const no = await e.call('POST', 'api/resume', { project: 'p', id: 'b' });
    assert.equal(no.code, 409); assert.match(no.data.error, /「a」が動いています/);
    const seen = (await e.call('GET', 'api/run?project=p&id=b')).data.press;
    assert.deepEqual([seen.phase, seen.other], ['refused', 'a']);
    assert.equal(pressView(b)!.phase, 'refused');
  } finally { e.end(); }
});

test('what came of a press: it ran and ended, or it never got going', async () => {
  const e = await setup();
  try {
    const r = e.run('a', { waiting: { questions: '' } });
    const press = (at: string) => fs.writeFileSync(path.join(r, 'press.json'), JSON.stringify({ at }));
    fs.writeFileSync(path.join(r, 'running.json'), JSON.stringify({ pid: 1, startedAt: ago(20_000), endedAt: ago(11_000) }));
    press(ago(21_000));
    const v = pressView(r)!;
    assert.deepEqual([v.phase, Math.round(v.ranMs! / 1000)], ['ended', 9]);
    press(ago(5_000));
    fs.writeFileSync(path.join(r, 'console.log'), 'error: no such folder\n');
    assert.equal(pressView(r)!.phase, 'never-started');
    assert.match(pressView(r)!.reason!, /no such folder/);
  } finally { e.end(); }
});

test('a process number alone does not make a run look alive, and a run taken up again counts as running', async () => {
  const e = await setup();
  try {
    const r = e.run('a', { final: { kind: 'aborted', reason: 'safety', detail: '', at: ago(100_000) } });
    fs.writeFileSync(path.join(r, 'running.json'), JSON.stringify({ pid: 1, startedAt: ago(900_000), endedAt: ago(800_000) }));
    const old = new Date(Date.now() - 800_000); fs.utimesSync(path.join(r, 'running.json'), old, old);
    assert.equal(atWork(r, { pid: process.pid, startedAt: ago(700_000) }), null, 'the number belongs to another program by now');
    assert.ok(atWork(r, { pid: process.pid, startedAt: ago(5_000) }), 'just started, no note yet');
    assert.equal(runBrief(r).status, 'aborted:safety');
    fs.writeFileSync(path.join(r, 'gui.json'), JSON.stringify({ pid: process.pid, startedAt: ago(5_000), log: '', action: 'resume' }));
    assert.equal(runBrief(r).status, 'running');
  } finally { e.end(); }
});

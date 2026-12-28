import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { serve } from '../src/serve.ts';
import { situationOf } from '../src/situation.ts';

const iso = (agoMs = 0) => new Date(Date.now() - agoMs).toISOString();
const final = (kind: string, reason: string) => ({ kind, reason, detail: 'cost 6 >= 6', at: iso(60_000) });

function setup() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'situation-')));
  const wd = path.join(root, 'work'); fs.mkdirSync(wd);
  const kids: ReturnType<typeof spawn>[] = [];
  const run = (id: string, state: object) => {
    const r = path.join(root, 'projects', 'p', 'runs', id); fs.mkdirSync(path.join(r, 'loop'), { recursive: true });
    fs.writeFileSync(path.join(r, 'loop', 'state.json'), JSON.stringify({ runId: id, config: { workdir: wd, limits: { maxCostUsd: 6, maxRounds: 3, maxTotalMs: 1e8 }, roleTimeoutMs: 1000 }, attempts: [], passHistory: [], costUsd: 6, elapsedMs: 1, final: null, ...state }));
    return r;
  };
  /** A live process with a fresh note in `dir`, like a loop or a fix chain at work. */
  const work = (dir: string, startedAt = iso()) => {
    const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' }); kids.push(c);
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'running.json'), JSON.stringify({ pid: c.pid, startedAt }));
    return c;
  };
  return { root, run, work, end: () => { for (const k of kids) k.kill(); } };
}

test('what is said follows the process: at work, told to stop, finishing off, and gone', () => {
  const e = setup();
  try {
    const a = e.run('a', { running: [{ n: 1, role: 'fix', seat: 'fix', model: 'm', startedAt: iso(1000), capUsd: 1 }] });
    assert.deepEqual([situationOf(a).tone, situationOf(a).word], ['stop', '停止'], 'the state says a role runs, but no process is there');
    const kid = e.work(a);
    assert.deepEqual([situationOf(a).word, situationOf(a).title], ['実行中', 'レビューの指摘を直しています']);
    fs.writeFileSync(path.join(a, 'stop.json'), JSON.stringify({ pid: kid.pid }));
    assert.equal(situationOf(a).word, '停止中');
    fs.writeFileSync(path.join(a, 'stop.json'), JSON.stringify({ pid: 1 }));
    assert.equal(situationOf(a).word, '実行中', 'an earlier process was told, not this one');
    const b = e.run('b', { final: { ...final('done', 'done'), at: iso() } });
    e.work(b, iso(60_000));
    assert.deepEqual([situationOf(b).tone, situationOf(b).word], ['work', '仕上げ中'], 'not "done" while the process is still at it');
  } finally { e.end(); }
});

test('what waits for the person, and what goes on by itself', async () => {
  const e = setup();
  const { url, server } = await serve({ root: e.root, port: 0, token: 'T' });
  const seen = async () => (await (await fetch(url + 'api/projects')).json() as any).projects[0];
  try {
    const q = e.run('q', { waiting: { kind: 'questions', round: 1, attempt: 1, at: iso(), questions: '### Q1. A?\n- [x] a: b\n- [ ] c: d\n' } });
    assert.deepEqual([situationOf(q).tone, situationOf(q).title], ['you', 'あなたに質問が 1 件あります']);
    fs.rmSync(q, { recursive: true });
    const review = e.run('r', { final: final('done', 'done') });
    const fix = e.run('r-fix', { final: final('aborted', 'limit') });
    fs.mkdirSync(path.join(review, 'loop', 'fix'));
    fs.writeFileSync(path.join(review, 'loop', 'fix', 'chain.json'), JSON.stringify({ schema: 1, capUsd: 9, baseCommit: 'x', batches: [{ runId: 'r-fix', ids: ['F1'] }, { runId: 'r-fix-2', ids: ['F2'] }] }));
    assert.equal(situationOf(fix).word, '上限で停止');
    assert.equal((await seen()).attention.length, 1);
    e.work(path.join(review, 'loop', 'fix'));
    assert.equal(situationOf(fix).tone, 'work'); assert.equal(situationOf(review).word, '修正中');
    const p = await seen();
    assert.deepEqual(p.attention, [], 'between two groups nothing is asked of the person');
    assert.ok(p.runs.every((r: any) => r.situation.tone === 'work'));
  } finally { e.end(); server.close(); }
});

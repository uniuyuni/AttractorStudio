import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { aside } from '../src/aside.ts';
import { once, readingOnce } from '../src/once.ts';
import { createServer } from '../src/serve.ts';
import { claudeProjectKey } from '../src/outsideOps.ts';
import { listTranscripts } from '../src/transcripts.ts';

test('slow reading beside the server: the same answer, errors come back, and this thread stays free', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aside-'));
  let ticks = 0;
  const timer = setInterval(() => ticks++, 1);
  const [use, check] = await Promise.all([aside('skillUse', dir), aside('gitCheck', dir)]);
  clearInterval(timer);
  assert.deepEqual(use, { chosen: [], seats: [] });
  assert.equal(check.repo, false);
  assert.ok(ticks > 5, 'the server could have answered others meanwhile');
  await assert.rejects(aside('gitCheck', path.join(dir, 'none')), /ENOENT/);
  assert.equal((await aside('gitCheck', dir)).repo, false); // and it goes on after an error
});

test('a file is read once while one answer is put together, and again for the next', async () => {
  let reads = 0;
  const read = () => once('f', () => ++reads);
  assert.equal(readingOnce(() => { read(); return read(); }), 1);
  assert.equal(readingOnce(read), 2);
  read(); read();
  assert.equal(reads, 4);
  await readingOnce(async () => { read(); await null; read(); read(); }); // after a wait nothing is remembered
  assert.equal(reads, 7);
  assert.throws(() => readingOnce(() => { throw new Error('x'); }));
  read(); read();
  assert.equal(reads, 9);
});

test('a conversation that grew is read again', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aside-home-'));
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'aside-src-'));
  const d = path.join(home, '.claude', 'projects', claudeProjectKey(src));
  fs.mkdirSync(d, { recursive: true });
  const f = path.join(d, 'a.jsonl');
  fs.writeFileSync(f, '');
  assert.equal(listTranscripts(src, home)[0]!.title, '(題なし)');
  fs.writeFileSync(f, JSON.stringify({ type: 'user', message: { content: '直して' } }) + '\n');
  assert.equal(listTranscripts(src, home)[0]!.title, '直して');
  const x = path.join(home, '.codex', 'sessions', '2026');
  fs.mkdirSync(x, { recursive: true });
  const r = path.join(x, 'rollout-1.jsonl');
  fs.writeFileSync(r, '');
  assert.equal(listTranscripts(src, home).length, 1);
  fs.writeFileSync(r, JSON.stringify({ payload: { cwd: src } }) + '\n');
  assert.equal(listTranscripts(src, home).length, 2);
});

test('the page of a finished run is there before git has answered, and the rest follows', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aside-studio-'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aside-work-'));
  const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: work });
  g('init', '-q', '-b', 'main'); g('commit', '-q', '--allow-empty', '-m', 'a'); g('branch', 'studio/r1');
  const run = path.join(root, 'projects', 'demo', 'runs', 'r1');
  fs.mkdirSync(path.join(run, 'loop'), { recursive: true });
  fs.writeFileSync(path.join(run, 'loop', 'state.json'), JSON.stringify({ schema: 1, runId: 'r1', branch: 'studio/r1', fromBranch: 'main', costUsd: 0, passHistory: [], attempts: [{ round: 1, attempt: 1, runs: [] }],
    config: { workdir: work, limits: {}, build: { model: 'claude-opus-5-6', auth: 'subscription' }, audit: { model: 'claude-opus-5-6', auth: 'subscription' } }, final: { kind: 'done', reason: 'done', at: new Date().toISOString() } }));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'aside-bin-'));
  const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nsleep 0.2\nexec ${real} "$@"\n`, { mode: 0o755 });
  const before = process.env.PATH;
  const { server } = createServer({ root, port: 0, spawner: () => 1 });
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); });
  const get = async (soon: string) => (await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/run?project=demo&id=r1${soon}`)).json() as Promise<any>;
  try {
    process.env.PATH = `${bin}:${before}`;
    const first = await get('&soon=1');
    assert.equal(first.error, undefined);
    assert.equal(first.pending, true);
    assert.equal(first.work, null);
    const whole = await get('');
    assert.equal(whole.pending, undefined);
    assert.equal(whole.work.name, 'studio/r1');
  } finally { process.env.PATH = before; server.close(); }
});

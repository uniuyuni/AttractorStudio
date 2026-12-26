import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runProcess } from '../src/exec.ts';

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const waitDead = async (pid: number, ms = 3000) => { const end = Date.now() + ms; while (alive(pid) && Date.now() < end) await new Promise((r) => setTimeout(r, 50)); return !alive(pid); };

function spec(dir: string, script: string, timeoutMs: number) {
  return { bin: 'sh', args: ['-c', script], env: { PATH: process.env.PATH ?? '' }, cwd: dir, timeoutMs, killGraceMs: 300,
    stdoutPath: path.join(dir, 'out'), stderrPath: path.join(dir, 'err') };
}

test('timeout stops the child and its grandchild (real sleep processes)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-exec-'));
  const pidFile = path.join(dir, 'pid');
  const t0 = Date.now();
  const r = await runProcess(spec(dir, `sleep 60 & echo $! > ${pidFile}; wait`, 600));
  assert.equal(r.timedOut, true);
  assert.ok(Date.now() - t0 < 10_000, 'must return soon after the timeout, not when the grandchild ends by itself');
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.ok(pid > 1);
  assert.ok(await waitDead(pid), 'grandchild sleep must be gone');
});

test('a grandchild that ignores SIGTERM is killed by the SIGKILL that follows', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-exec-'));
  const pidFile = path.join(dir, 'pid');
  const r = await runProcess(spec(dir, `trap '' TERM; sleep 60 & echo $! > ${pidFile}; wait`, 600));
  assert.equal(r.timedOut, true);
  assert.ok(await waitDead(Number(fs.readFileSync(pidFile, 'utf8'))));
});

test('a normal exit is not a timeout', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-exec-'));
  const r = await runProcess(spec(dir, 'echo hi', 5000));
  assert.equal(r.timedOut, false);
  assert.equal(r.exitCode, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'out'), 'utf8'), 'hi\n');
});

test('what a role leaves running ends with it, also after a normal exit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-exec-'));
  const pidFile = path.join(dir, 'pid');
  const r = await runProcess(spec(dir, `sleep 60 >/dev/null 2>&1 & echo $! > ${pidFile}`, 5000));
  assert.equal(r.exitCode, 0);
  assert.ok(await waitDead(Number(fs.readFileSync(pidFile, 'utf8'))));
});

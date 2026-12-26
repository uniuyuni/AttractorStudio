import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { runProcess } from '../src/exec.ts';
import { grow } from '../src/family.ts';
import { isAlive } from '../src/runLock.ts';

const row = (pid: number, ppid: number, pgid: number, start = 'a') => ({ pid, ppid, pgid, start });
const until = async (f: () => boolean) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 50)); return f(); };

test('a family: children of children and their groups; never a reused number, nor the studio\'s own group', () => {
  const known = new Map([[10, 'a']]);
  grow(known, [row(1, 0, 1), row(5, 1, 5), row(10, 5, 10), row(11, 10, 11), row(12, 11, 11), row(13, 1, 11), row(20, 1, 20)], 5);
  assert.deepEqual([...known.keys()].sort(), [10, 11, 12, 13]);
  // The CLI and the shell have ended; the test it ran is an orphan. Number 12 now belongs to another program.
  grow(known, [row(1, 0, 1), row(5, 1, 5), row(12, 1, 30, 'b'), row(13, 1, 11), row(14, 12, 30)], 5);
  assert.deepEqual([...known.keys()], [13]);
  const inOurs = new Map([[10, 'a']]);
  grow(inOurs, [row(5, 1, 5), row(6, 1, 5), row(10, 5, 5)], 5);
  assert.deepEqual([...inOurs.keys()], [10]);
});

test('what a role left running in a group of its own ends with the role; others go on', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'family-'));
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', detached: true });
  // A shell with a group of its own starts a test that never ends, and is gone before the role is.
  const note = path.join(dir, 'pid');
  const role = `const { spawn } = require('node:child_process');
    const inner = "const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); require('node:fs').writeFileSync(" + JSON.stringify(${JSON.stringify(note)}) + ", String(c.pid)); setTimeout(() => process.exit(), 1800)";
    spawn(process.execPath, ['-e', inner], { detached: true, stdio: 'ignore' }).unref();
    setTimeout(() => {}, 2500);`;
  try {
    const r = await runProcess({ bin: process.execPath, args: ['-e', role], env: { PATH: process.env.PATH! }, cwd: dir, timeoutMs: 20_000, stdoutPath: path.join(dir, 'o'), stderrPath: path.join(dir, 'e') });
    assert.equal(r.exitCode, 0);
    const left = Number(fs.readFileSync(note, 'utf8'));
    assert.ok(left > 0);
    assert.ok(await until(() => !isAlive(left)), 'the orphan is gone');
    assert.ok(isAlive(other.pid!), 'a process of someone else is not touched');
  } finally { other.kill('SIGKILL'); }
});

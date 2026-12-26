import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RoleCall } from '../src/loop.ts';
import { realDeps } from '../src/loopDeps.ts';
import { clearLeftovers, clearScratch } from '../src/scratch.ts';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scratch-')));

test('the scratch folder is cleared, the tool caches and everything outside it stay', async () => {
  const wd = tmp(); const cache = tmp(); const s = path.join(wd, '.studio-tmp'); const mine = tmp();
  fs.writeFileSync(path.join(mine, 'keep.txt'), 'x'); fs.writeFileSync(path.join(wd, 'a.txt'), 'x');
  fs.mkdirSync(path.join(s, 't', 'deep'), { recursive: true }); fs.writeFileSync(path.join(s, 't', 'deep', 'f'), 'x');
  fs.mkdirSync(path.join(s, 'swiftpm', 'cache'), { recursive: true }); fs.mkdirSync(path.join(s, 'clang-module-cache'));
  fs.symlinkSync(mine, path.join(s, 'link')); fs.symlinkSync(mine, path.join(s, 't', 'link'));
  fs.chmodSync(path.join(s, 't', 'deep'), 0o555); // a test's read-only folder
  const r = clearScratch(wd, cache);
  assert.equal(r.moved, 2);
  assert.deepEqual(fs.readdirSync(s).sort(), ['clang-module-cache', 'swiftpm'], 'gone at once, before the deletion has ended');
  await r.gone;
  assert.deepEqual(fs.readdirSync(path.join(cache, 'scratch-old')), []);
  assert.deepEqual([fs.readdirSync(mine), fs.readdirSync(wd).sort()], [['keep.txt'], ['.studio-tmp', 'a.txt']]);
  assert.equal(clearScratch(wd, cache).moved, 0);
});

test('a scratch folder that is a link is left alone; what a dead studio had moved is deleted, a living one\'s is not', async () => {
  const wd = tmp(); const cache = tmp(); const mine = tmp(); fs.writeFileSync(path.join(mine, 'keep.txt'), 'x');
  fs.symlinkSync(mine, path.join(wd, '.studio-tmp'));
  assert.equal(clearScratch(wd, cache).moved, 0);
  assert.deepEqual(fs.readdirSync(mine), ['keep.txt']);
  const old = path.join(cache, 'scratch-old'); for (const n of ['99999999-a', `${process.pid}-b`]) fs.mkdirSync(path.join(old, n), { recursive: true });
  await clearLeftovers(cache);
  assert.deepEqual(fs.readdirSync(old), [`${process.pid}-b`]);
});

test('a role starts with an empty scratch folder, unless another one is at work in the same folder', async () => {
  const root = tmp(); const wd = tmp(); const s = path.join(wd, '.studio-tmp'); const said: string[] = [];
  const deps = realDeps({ exec: async () => { throw new Error('no CLI in this test'); }, runsRoot: path.join(root, 'projects', 'p'), runId: 'p-1', ledgerFile: path.join(root, 'l'), log: (l) => said.push(l) });
  const call = () => deps.runRole({ role: 'code', workdir: wd, prompt: 'x', cfg: { model: 'claude-sonnet-5-6', auth: 'subscription' }, budgetUsd: 1, timeoutMs: 1000, allowRead: [] } as unknown as RoleCall).catch(() => null);
  const leave = (n: string) => { fs.mkdirSync(s, { recursive: true }); fs.writeFileSync(path.join(s, n), 'x'); };
  leave('old');
  const first = call(); assert.ok(!fs.existsSync(path.join(s, 'old')));
  leave('of-the-first');
  const second = call(); assert.ok(fs.existsSync(path.join(s, 'of-the-first')), 'the first is still at work');
  await Promise.all([first, second]);
  await call(); assert.ok(!fs.existsSync(path.join(s, 'of-the-first')));
  assert.match(said.join('\n'), /cleared the scratch folder/);
});

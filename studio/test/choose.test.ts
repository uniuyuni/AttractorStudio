import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { serve } from '../src/serve.ts';

test('the open panel: the chosen place, a closed panel, one at a time, and never without the token', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'choose-'))); const file = path.join(root, 'a.sh'); fs.writeFileSync(file, '');
  const asked: string[][] = []; let answer: (p: string) => void = () => {};
  const { url, server } = await serve({ root, port: 0, token: 'T', chooser: (...a) => { asked.push(a); return new Promise((r) => { answer = r; }); } });
  const post = (body: object, token = 'T') => fetch(url + 'api/choose', { method: 'POST', headers: { 'content-type': 'application/json', 'x-studio-token': token }, body: JSON.stringify(body) });
  const until = async (n: number) => { while (asked.length < n) await new Promise((r) => setTimeout(r, 5)); };
  try {
    assert.equal((await post({ kind: 'folder' }, 'wrong')).status, 403);
    assert.equal((await post({ kind: 'x' })).status, 400);
    assert.equal(asked.length, 0);
    const first = post({ kind: 'folder', start: root, message: 'm' }); await until(1);
    assert.equal((await post({ kind: 'folder' })).status, 400, 'a second panel is not opened over the first');
    answer(root); assert.deepEqual(await (await first).json(), { path: root, folder: true });
    assert.deepEqual(asked, [['folder', root, 'm']]);
    const second = post({ kind: 'any', start: '/no/such/place' }); await until(2);
    assert.equal(asked[1]![1], os.homedir()); answer(file); assert.deepEqual(await (await second).json(), { path: file, folder: false });
    const third = post({ kind: 'file' }); await until(3); answer(''); assert.deepEqual(await (await third).json(), { path: null });
  } finally { server.close(); }
});

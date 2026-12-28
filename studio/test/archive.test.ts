import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { archiveProject, archivesDir, deleteArchive, deleteProject, listArchives, projectParts, restoreProject, tidyArchives } from '../src/archive.ts';
import { ensureHome, projectsDir } from '../src/places.ts';
import { createProject, guiFile, listProjects, readProject } from '../src/projects.ts';
import { snapshotsRootOf, vmCacheDir } from '../src/runDir.ts';
import { serve } from '../src/serve.ts';

const CRIT = { schema: 1, title: 't', items: [{ id: 'F1', text: 'prints hello', required: true, how: 'run it' }] };
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'archive-test-')));
function make(home = ensureHome(tmp()), name = 'app') {
  const p = createProject(home, { name, title: '見本', spec: 'x', criteria: CRIT, options: {} });
  const put = (f: string, t: string) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };
  put(path.join(p.workdir, 'main.swift'), 'the work');
  put(path.join(p.runsRoot, 'runs', 'app-build', 'console.log'), 'log\n'.repeat(5000)); put(path.join(p.runsRoot, 'runs', 'app-build', 'メモ 1.md'), '記録');
  fs.symlinkSync('console.log', path.join(p.runsRoot, 'runs', 'app-build', 'latest'));
  put(path.join(snapshotsRootOf(p.runsRoot), 'app-build', 'copy.txt'), 'copy'); put(path.join(vmCacheDir(p.runsRoot), 'x.o'), 'o');
  return { home, p };
}
const files = (d: string): string[] => (fs.readdirSync(d, { recursive: true }) as string[]).sort();

test('archive and restore: the records come back the same, the work folder is never touched, the caches are gone', async () => {
  const { home, p } = make();
  const before = files(p.runsRoot); const settings = readProject(p.runsRoot);
  const parts = await projectParts(home, 'app');
  assert.deepEqual([parts.runs, parts.workdirExists, parts.caches], [1, true, 5]); assert.ok(parts.records > 20_000);
  const packing = archiveProject(home, 'app');
  assert.throws(() => createProject(home, { name: 'app', spec: 'x', criteria: CRIT, options: {}, folder: path.join(home, 'elsewhere') }), /アーカイブしているか/, 'its name is taken while it is packed');
  const a = await packing;
  assert.ok(a.bytes < a.originalBytes / 5); assert.equal(a.title, '見本');
  assert.deepEqual(listProjects(home), []); assert.deepEqual(fs.readdirSync(projectsDir(home)), []);
  assert.ok(!fs.existsSync(snapshotsRootOf(p.runsRoot)) && !fs.existsSync(vmCacheDir(p.runsRoot)));
  assert.deepEqual(files(archivesDir(home)), [`${a.id}.json`, `${a.id}.tar.gz`]);
  assert.equal(fs.readFileSync(path.join(p.workdir, 'main.swift'), 'utf8'), 'the work');
  assert.equal(await restoreProject(home, a.id), 'app');
  assert.deepEqual(files(p.runsRoot), before); assert.deepEqual(readProject(p.runsRoot), settings);
  assert.equal(fs.readFileSync(path.join(p.runsRoot, 'runs', 'app-build', 'メモ 1.md'), 'utf8'), '記録');
  assert.equal(fs.readlinkSync(path.join(p.runsRoot, 'runs', 'app-build', 'latest')), 'console.log');
  assert.deepEqual(files(archivesDir(home)), []);
});

test('restore refuses a taken name, a work folder in use, a damaged file and an id that is a path; the archive stays', async () => {
  const { home, p } = make(); const a = await archiveProject(home, 'app');
  const other = (name: string, workdir: string) => { const runsRoot = path.join(projectsDir(home), name); fs.mkdirSync(runsRoot); fs.writeFileSync(path.join(runsRoot, 'project.json'), JSON.stringify({ ...p, name, workdir, runsRoot })); return { runsRoot }; };
  const again = other('app', path.join(home, 'work', 'x'));
  await assert.rejects(restoreProject(home, a.id), /同じ名前/);
  fs.rmSync(again.runsRoot, { recursive: true });
  const user = other('b', p.workdir);
  await assert.rejects(restoreProject(home, a.id), /別のプロジェクト（b）/);
  fs.rmSync(user.runsRoot, { recursive: true });
  for (const id of ['../projects/app', '', undefined, 'nope']) await assert.rejects(restoreProject(home, id), /ありません/);
  fs.appendFileSync(path.join(archivesDir(home), `${a.id}.tar.gz`), 'x');
  await assert.rejects(restoreProject(home, a.id), /作ったときと違います/);
  assert.equal(listArchives(home).length, 1);
  const trash = tmp(); const to = deleteArchive(home, a.id, new Date(), trash);
  assert.equal(fs.readdirSync(to).length, 2); assert.equal(listArchives(home).length, 0);
});

test('delete: everything the studio kept goes to one folder in the Trash; also when the work folder is gone', () => {
  const { home, p } = make(); const trash = tmp(); const now = new Date();
  const to = deleteProject(home, 'app', now, trash);
  assert.deepEqual(fs.readdirSync(to).sort(), ['records', 'snapshots', 'vm']); assert.deepEqual(listProjects(home), []);
  assert.ok(fs.existsSync(path.join(p.workdir, 'main.swift')));
  fs.renameSync(path.join(to, 'records'), p.runsRoot); fs.rmSync(p.workdir, { recursive: true });
  assert.notEqual(deleteProject(home, 'app', now, trash), to, 'an earlier one in the same second is not mixed in');
});

test('a Trash that cannot be written, or a work folder mixed with the records, changes nothing', () => {
  const { home, p } = make(); const file = path.join(tmp(), 'file'); fs.writeFileSync(file, '');
  assert.throws(() => deleteProject(home, 'app', new Date(), file), /何も変えていません/); assert.ok(readProject(p.runsRoot));
  const f = path.join(p.runsRoot, 'project.json'); const inside = path.join(p.runsRoot, 'runs');
  fs.writeFileSync(f, JSON.stringify({ ...p, workdir: inside }));
  assert.throws(() => deleteProject(home, 'app', new Date(), tmp()), /重なっている/); assert.ok(fs.existsSync(inside));
});

test('a studio that died half way: the unfinished is taken back, the finished cleared away', () => {
  const { home, p } = make(); const dir = projectsDir(home);
  fs.renameSync(p.runsRoot, path.join(dir, '.archiving-app'));
  fs.mkdirSync(path.join(dir, '.done-old')); fs.mkdirSync(path.join(dir, '.restoring-old'));
  fs.mkdirSync(archivesDir(home)); fs.writeFileSync(path.join(archivesDir(home), 'app-1.tar.gz.part'), '');
  tidyArchives(home);
  assert.deepEqual(fs.readdirSync(dir), ['app']); assert.deepEqual(fs.readdirSync(archivesDir(home)), []);
});

test('the screen: refuses while something of the project runs, needs the token, and lists what was archived', async () => {
  const { home, p } = make();
  const { url, server } = await serve({ root: home, port: 0, token: 'T0K' });
  const call = async (method: string, at: string, body?: unknown, token = 'T0K') => { const r = await fetch(url + at, { method, headers: { 'x-studio-token': token }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { code: r.status, data: await r.json() as any }; };
  const busy = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)']);
  try {
    const gui = guiFile(path.join(p.runsRoot, 'chat')); fs.mkdirSync(path.dirname(gui), { recursive: true });
    fs.writeFileSync(gui, JSON.stringify({ pid: busy.pid, startedAt: new Date().toISOString(), log: '', action: 'start' }));
    for (const what of ['archive', 'delete']) assert.equal((await call('POST', `api/project-${what}`, { project: 'app' })).code, 409);
    assert.equal((await call('GET', 'api/project-parts?project=app')).data.going, true);
    fs.rmSync(gui);
    assert.equal((await call('POST', 'api/project-archive', { project: 'app' }, 'no')).code, 403);
    assert.equal((await call('POST', 'api/project-archive', { project: 'app' })).code, 200);
    const { archives } = (await call('GET', 'api/archives')).data; assert.equal(archives[0].name, 'app');
    assert.equal((await call('POST', 'api/archive-restore', { id: archives[0].id })).data.project, 'app');
    assert.equal((await fetch(url + 'archive.js')).status, 200);
  } finally { busy.kill(); server.close(); }
});

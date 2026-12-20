import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chooseWorkdir, createBlank, createProject, listProjects, readProject, setTitle } from '../src/projects.ts';
import { snapshotsRootOf } from '../src/runDir.ts';
import { approveDefinition, currentDefinition, defineDraft, givenDir } from '../src/drafts.ts';
import { serve } from '../src/serve.ts';

const CRIT = { schema: 1, title: 't', items: [{ id: 'F1', text: 'prints hello', required: true, how: 'run it' }] };
const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));

/** A fake home with a projects root inside, as on the Mac. HOME is set so os.homedir() agrees. */
function home() {
  const h = tmp('home-');
  const root = path.join(h, 'Prototype', 'projects'); fs.mkdirSync(root, { recursive: true });
  const before = process.env.HOME; process.env.HOME = h;
  return { h, root, done: () => { process.env.HOME = before; } };
}

test('a work folder can be anywhere sensible, but only new or empty; never home, its settings, system folders or the records', () => {
  const { h, root, done } = home();
  try {
    assert.equal(chooseWorkdir(root, 'a', undefined, h), path.join(root, 'a'));
    const want = path.join(h, 'Projects', 'New'); fs.mkdirSync(path.dirname(want));
    assert.equal(chooseWorkdir(root, 'a', want, h), want); // a new folder in an existing parent
    fs.mkdirSync(want); fs.writeFileSync(path.join(want, '.DS_Store'), '');
    assert.equal(chooseWorkdir(root, 'a', want, h), want); // empty (Finder's file does not count)
    fs.writeFileSync(path.join(want, 'main.swift'), '');
    assert.throws(() => chooseWorkdir(root, 'a', want, h), /not empty.*フォルダを取り込む/);
    assert.throws(() => chooseWorkdir(root, 'a', 'Projects/X', h), /absolute/);
    assert.throws(() => chooseWorkdir(root, 'a', path.join(h, 'nope', 'X'), h), /does not exist/);
    for (const bad of [h, path.dirname(h), path.join(h, 'Library', 'X'), path.join(h, '.claude', 'X'), path.join(h, '.ssh', 'k'), '/usr/local/x', '/System/x/y', path.join(root, 'b-studio-runs', 'x')]) {
      if (fs.existsSync(path.dirname(bad))) assert.throws(() => chooseWorkdir(root, 'a', bad, h), /not a place|records|not empty/, bad);
    }
  } finally { done(); }
});

test('a project made in its own folder keeps its records under the projects root, with snapshots beside them', () => {
  const { h, root, done } = home();
  try {
    const folder = path.join(h, 'Projects', 'Hello');
    fs.mkdirSync(path.dirname(folder));
    const p = createProject(root, { name: 'hello', title: 'こんにちは', folder, spec: 'Print hello.', criteria: CRIT, options: {} });
    assert.equal(p.workdir, folder);
    assert.equal(p.runsRoot, path.join(root, 'hello-studio-runs'));
    assert.equal(p.title, 'こんにちは');
    assert.equal(snapshotsRootOf(p.runsRoot, p.workdir), path.join(root, 'hello-studio-snapshots'));
    assert.ok(fs.existsSync(folder));
    assert.equal(listProjects(root)[0]!.workdir, folder); // the list finds it from the records
    assert.throws(() => createBlank(root, 'hello', {}), /already exists/);
    // the old rule for records made from the command line still holds
    assert.equal(snapshotsRootOf('/x/other-runs', '/x/app'), '/x/app-studio-snapshots');
  } finally { done(); }
});

test('the name shown changes; the fixed key, folders and records do not', () => {
  const root = tmp('title-');
  const p = createBlank(root, 'wish', {});
  assert.equal(p.title, undefined);
  const t = setTitle(p.runsRoot, '  色補正ツール ');
  assert.equal(t.title, '色補正ツール'); assert.equal(t.name, 'wish'); assert.equal(t.workdir, p.workdir);
  assert.equal(readProject(p.runsRoot)!.title, '色補正ツール');
  assert.equal(setTitle(p.runsRoot, 'wish').title, undefined); // back to the key: no separate name
  for (const bad of ['', '  ', 'a\nb', 'x'.repeat(61)]) assert.throws(() => setTitle(p.runsRoot, bad), /one line/);
});

test('the interviewer starts from what the person wrote; approving puts the draft away', () => {
  const root = tmp('given-');
  const blank = createBlank(root, 'wish', {});
  assert.match(currentDefinition(blank.runsRoot), /None/);
  fs.mkdirSync(givenDir(blank.runsRoot), { recursive: true });
  fs.writeFileSync(path.join(givenDir(blank.runsRoot), 'spec.md'), '# 書きかけ\n- 写真を読む');
  const c = currentDefinition(blank.runsRoot);
  assert.match(c, /書きかけ/); assert.match(c, /No acceptance criteria yet/); assert.match(c, /Do not start over/);
  fs.mkdirSync(defineDraft(blank.runsRoot), { recursive: true });
  fs.writeFileSync(path.join(defineDraft(blank.runsRoot), 'spec.md'), '# draft');
  approveDefinition(blank.runsRoot, '# 決定', CRIT);
  assert.ok(!fs.existsSync(defineDraft(blank.runsRoot)), 'the screen stops offering an approved draft');
  assert.ok(!fs.existsSync(givenDir(blank.runsRoot)));
  assert.match(currentDefinition(blank.runsRoot), /決定[\s\S]*criteria\.json/); // now the project's own, with its criteria
});

test('one form: a wish, a specification, or both; the name shown can be changed from the screen', async () => {
  const root = tmp('form-');
  const { url, server } = await serve({ root, port: 0, token: 'T', spawner: () => 0 });
  const call = async (p: string, body: unknown) => {
    const r = await fetch(url + p.slice(1), { method: 'POST', headers: { 'content-type': 'application/json', 'x-studio-token': 'T' }, body: JSON.stringify(body) });
    return { code: r.status, data: await r.json() as any };
  };
  try {
    assert.match((await call('/api/projects-new', { name: 'x', options: {} })).data.error, /要望か仕様/);
    assert.match((await call('/api/projects-new', { name: 'x', spec: 'half', options: {} })).data.error, /合格基準が無い/);
    assert.match((await call('/api/projects-new', { name: 'x', spec: 'half', criteria: '{bad', options: {} })).data.error, /JSON/);
    assert.deepEqual(fs.readdirSync(root), []);
    // both: a project that can be built now, and the interviewer refines it
    const both = await call('/api/projects-new', { name: 'both', title: '両方', wish: '速くしたい', spec: 'Print hello.', criteria: JSON.stringify(CRIT), options: { maxCostUsd: 3 } });
    assert.equal(both.code, 200, JSON.stringify(both.data)); assert.equal(both.data.define, true);
    assert.ok(fs.existsSync(path.join(root, 'both-studio-runs', 'project', 'criteria.json')));
    assert.equal(both.data.project.title, '両方'); assert.equal(both.data.project.options.maxCostUsd, 3);
    // a half specification and a wish: the interviewer gets the specification to start from
    const half = await call('/api/projects-new', { name: 'half', wish: '色を補正', spec: '# 書きかけ', rules: 'Python', options: { toolkits: [] } });
    assert.equal(half.code, 200, JSON.stringify(half.data));
    assert.ok(fs.existsSync(path.join(root, 'half-studio-runs', 'define', 'given', 'spec.md')));
    assert.ok(fs.existsSync(path.join(root, 'half-studio-runs', 'project', 'rules.md')));
    assert.ok(!fs.existsSync(path.join(root, 'half-studio-runs', 'project', 'spec.md')), 'not the project\'s own until approved');
    // specification and criteria only: no interviewer
    assert.equal((await call('/api/projects-new', { name: 'spec', spec: 'Print.', criteria: JSON.stringify(CRIT), options: {} })).data.define, false);
    // rename
    const r = await call('/api/project-title', { project: 'half', title: '半分' });
    assert.equal(r.code, 200); assert.equal(r.data.title, '半分');
    assert.equal((await call('/api/project-title', { project: 'half', title: '' })).code, 400);
    assert.equal((await call('/api/project-title', { project: '../x', title: 'a' })).code, 400);
    const list = await (await fetch(url + 'api/projects')).json() as any;
    assert.equal(list.projects.find((p: any) => p.name === 'half').project.title, '半分');
    assert.equal(list.projects.find((p: any) => p.name === 'half').define, null);
  } finally { server.close(); }
});

test('an imported copy can go to a chosen empty folder, never inside the source', async () => {
  const { importFolder } = await import('../src/importFolder.ts');
  const { h, root, done } = home();
  try {
    const src = path.join(h, 'Projects', 'App'); fs.mkdirSync(src, { recursive: true }); fs.writeFileSync(path.join(src, 'a.txt'), 'a');
    await assert.rejects(importFolder(root, { name: 'app', source: src, folder: path.join(src, 'copy') }), /inside the source/);
    const dest = path.join(h, 'Work', 'App'); fs.mkdirSync(dest, { recursive: true });
    const r = await importFolder(root, { name: 'app', source: src, folder: dest, title: 'アプリ' });
    assert.equal(r.project.workdir, dest); assert.equal(r.project.title, 'アプリ');
    assert.equal(fs.readFileSync(path.join(dest, 'a.txt'), 'utf8'), 'a');
    assert.equal(r.project.runsRoot, path.join(root, 'app-studio-runs'));
  } finally { done(); }
});

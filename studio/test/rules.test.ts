/** The person's rules: reading the files, which of them a run gets, the text for the roles, and the pages' API. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkOptions, createProject, loopArgs, readProject, ruleArgs } from '../src/projects.ts';
import { composeRules, globMatches, libraryRules, ownLibraryDir, localRules, parseChoices, parseRule, pickRules, readLocalRule, readRules, removeRule, ruleNotes, saveRule, workFiles } from '../src/rules.ts';
import { serve } from '../src/serve.ts';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rules-')));
const rule = (globs: string, body = 'Do it.') => `---\ndescription: d\nglobs: ${globs}\n---\n${body}\n`;
const used = (r: { name: string; used: boolean }[]) => r.filter((x) => x.used).map((x) => x.name);

test('a rule file: rulesync, Claude Code and plain Markdown forms', () => {
  const r = parseRule('x', '---\nroot: true\ndescription: "All of it"\nglobs:\n  - "**/*.metal"\n  - "**/image/**"\nsources:\n  - https://a.example/\n---\n\nBody\n');
  assert.deepEqual([r.description, r.globs, r.sources, r.body], ['All of it', ['**/*.metal', '**/image/**'], ['https://a.example/'], 'Body']);
  assert.deepEqual(parseRule('x', rule('["**/*.{ts,tsx}", "src/**"]')).globs, ['**/*.{ts,tsx}', 'src/**']);
  assert.deepEqual(parseRule('x', rule('**/*.py, **/*.pyi')).globs, ['**/*.py', '**/*.pyi']);
  assert.deepEqual(parseRule('x', '---\npaths:\n  - "a/*.go"\n---\nB').globs, ['a/*.go']);
  assert.deepEqual([parseRule('x', 'Only text').body, parseRule('x', 'Only text').globs], ['Only text', []]);
});

test('glob patterns', () => {
  for (const [g, f, want] of [['**/*.swift', 'A.swift', true], ['**/*.swift', 'Sources/App/A.swift', true], ['**/*.swift', 'A.swiftx', false], ['*.py', 'pkg/a.py', true], ['src/*.ts', 'src/a/b.ts', false],
    ['**/*.{ts,tsx}', 'a/b.tsx', true], ['**/*.{ts,tsx}', 'a/b.js', false], ['**/image/**', 'x/image/a.c', true], ['**/image/**', 'x/images/a.c', false], ['a.(b', 'a.(b', true], ['**/*.{spec.*,x}', 'a.spec.js', true]] as const) assert.equal(globMatches(g, f), want, `${g} ${f}`);
});

test('a run gets the rules its files call for; the project changes that; a new project gets all until its language shows', () => {
  const shared = [parseRule('all', rule('["**/*"]')), parseRule('python', rule('["**/*.py"]')), parseRule('swift', rule('["**/*.swift"]', 'SHARED SWIFT'))];
  const files = ['Package.swift', 'README.md'];
  assert.deepEqual(used(pickRules(shared, [], {}, files)), ['all', 'swift']);
  assert.deepEqual(used(pickRules(shared, [], { python: 'always', all: 'never' }, files)), ['python', 'swift']);
  assert.deepEqual(used(pickRules(shared, [], {}, ['README.md', '.gitignore'])), ['all', 'python', 'swift']);
  assert.deepEqual(used(pickRules(shared, [], {}, ['main.go'])), ['all']);
  const own = pickRules(shared, [parseRule('swift', rule('["**/*.swift"]', 'OWN SWIFT'))], {}, files);
  assert.equal(own.at(-1)!.replaces, true);
  const c = composeRules(own, 'Texts are Japanese.\n');
  assert.match(c.text!, /OWN SWIFT[\s\S]*own notes\n\nTexts are Japanese\./);
  assert.doesNotMatch(c.text!, /SHARED SWIFT|python/);
  assert.match(c.text!, /## swift \(project rule\)\nFiles: \*\*\/\*\.swift/);
  assert.deepEqual(c.used.map((u) => u.split('@')[0]), ['all', 'swift']);
  assert.deepEqual(composeRules([], 'Only notes'), { text: 'Only notes', used: [] });
  assert.deepEqual(composeRules([], null), { text: null, used: [] });
});

test('the work folder is read without build output, hidden folders and links', () => {
  const d = tmp();
  for (const f of ['Sources/A.swift', 'build/x.py', '.build/y.py', 'node_modules/z.js']) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), ''); }
  fs.symlinkSync('/etc', path.join(d, 'etc'));
  assert.deepEqual(workFiles(d), ['Sources/A.swift']);
});

test('saving, replacing and removing; names cannot leave the folder', () => {
  const d = path.join(tmp(), 'rules');
  saveRule(d, 'swift', rule('["**/*.swift"]'), false);
  assert.throws(() => saveRule(d, 'swift', 'x', false), /もうあります/);
  saveRule(d, 'swift', 'new text', true);
  assert.deepEqual(readRules(d).map((r) => r.body), ['new text']);
  assert.throws(() => saveRule(d, '../x', 'x', false), /名前/);
  assert.throws(() => saveRule(d, 'x', '---\nglobs: a\n---\n', false), /空/);
  removeRule(d, 'swift');
  assert.throws(() => removeRule(d, 'swift'), /ありません/);
  assert.throws(() => parseChoices(['swift=maybe']), /always or/);
  assert.match(ruleNotes(parseRule('x', 'a\u200bb')).join(), /目に見えない/);
});

test('the samples: each names its files, is short, and has nothing to warn about', () => {
  const all = libraryRules(tmp());
  assert.deepEqual(all.map((r) => r.name), ['common', 'kotlin-android', 'python', 'swift', 'typescript']);
  for (const r of all) { assert.ok(r.description && r.globs.length, r.name); assert.deepEqual(ruleNotes(r), [], r.name); }
});

test("the person's samples: a changed one takes the place of the studio's, and removing it brings that back", () => {
  const root = tmp();
  const came = libraryRules(root).find((r) => r.name === 'swift')!;
  saveRule(ownLibraryDir(root), 'swift', rule('["**/*.swift"]'), true);
  saveRule(ownLibraryDir(root), 'rust', rule('["**/*.rs"]'), false);
  const now = libraryRules(root);
  assert.deepEqual(now.map((r) => [r.name, r.origin]), [['common', 'studio'], ['kotlin-android', 'studio'], ['python', 'studio'], ['rust', 'own'], ['swift', 'changed'], ['typescript', 'studio']]);
  assert.notEqual(now.find((r) => r.name === 'swift')!.body, came.body);
  removeRule(ownLibraryDir(root), 'swift');
  assert.deepEqual(libraryRules(root).find((r) => r.name === 'swift'), came);
});

test("other tools' rules are listed and read, only from their folders", () => {
  const home = tmp(); const d = path.join(home, '.aiglobal/.rulesync/rules');
  fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'Image_Quality.md'), rule('["**/*.metal"]'));
  const [r] = localRules(home);
  assert.deepEqual([r!.name, r!.place, r!.globs], ['image-quality', '~/.aiglobal/.rulesync/rules', ['**/*.metal']]);
  assert.match(readLocalRule(r!.place, r!.file, home), /Do it/);
  assert.throws(() => readLocalRule(r!.place, '../../../.ssh/id', home), /一覧/);
});

test('the pages: shared rules, a project of its own, and what the next run is started with', async () => {
  const root = tmp();
  const p = createProject(root, { name: 'app', spec: 'S', criteria: { schema: 1, title: 't', items: [{ id: 'A1', text: 't', required: true, how: 'test' }] }, options: {} });
  fs.writeFileSync(path.join(p.workdir, 'a.py'), '');
  const { url, server } = await serve({ root, port: 0, token: 'T' });
  try {
    const get = async (u: string) => (await fetch(url + u.slice(1))).json() as Promise<any>;
    const post = async (u: string, b: unknown) => (await fetch(url + u.slice(1), { method: 'POST', headers: { 'content-type': 'application/json', 'x-studio-token': 'T' }, body: JSON.stringify(b) })).status;
    for (const m of (await (await fetch(url)).text()).matchAll(/<script src="\/([^"]+)"/g)) assert.equal((await fetch(url + m[1])).status, 200, m[1]);
    for (const r of (await get('/api/rules')).library) assert.equal(await post('/api/rule-save', { name: r.name, text: r.text }), 200);
    assert.ok((await get('/api/rules')).library.every((r: any) => r.added));
    const seen = async () => (await get('/api/project-rules?project=app')).rules.filter((r: any) => r.used).map((r: any) => `${r.layer}:${r.name}`);
    assert.deepEqual(await seen(), ['shared:common', 'shared:python']);
    assert.equal(await post('/api/rule-save', { project: 'app', name: 'python', text: 'Mine.' }), 200);
    assert.equal(await post('/api/rule-choice', { project: 'app', name: 'common', choice: 'never' }), 200);
    assert.equal(await post('/api/rule-choice', { project: 'app', name: 'common', choice: 'sometimes' }), 400);
    assert.equal(await post('/api/project-rules', { project: 'app', text: 'Notes.' }), 200);
    assert.deepEqual(await seen(), ['project:python']);
    const args = loopArgs(readProject(p.runsRoot)!, 'r1');
    assert.ok(args.join('\n').includes(ruleArgs(readProject(p.runsRoot)!).join('\n')));
    assert.ok(args.includes('common=never') && args.includes(path.join(root, 'settings', 'rules')));
    assert.equal(await post('/api/rule-choice', { project: 'app', name: 'common', choice: 'auto' }), 200);
    assert.equal(readProject(p.runsRoot)!.options.rules, undefined);
    assert.equal(await post('/api/rule-remove', { project: 'app', name: 'python' }), 200);
    assert.deepEqual(await seen(), ['shared:common', 'shared:python']);
  } finally { server.close(); }
  assert.throws(() => checkOptions({ rules: { '../x': 'always' } as never }), /ルール/);
});

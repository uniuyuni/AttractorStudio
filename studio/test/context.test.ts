import { test } from 'node:test';
import { scratchName } from '../src/adapters/claude.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { contextVersion, frame, FIXED_RULES_JA, loadFixedRules, loadInstructions, saveInstructions, loadSkill } from '../src/context.ts';
import { parseRoles } from '../src/roles.ts';

test('frame: fixed rules first and recalled last; project rules and skills only when given', () => {
  const bare = frame('DO THE TASK', { fixed: 'FIXED', projectRules: null, skills: [] });
  assert.ok(bare.indexOf('FIXED') < bare.indexOf('DO THE TASK'));
  assert.ok(bare.lastIndexOf('fixed rules at the top') > bare.indexOf('DO THE TASK'));
  assert.doesNotMatch(bare, /Project rules|Skill:/);
  const full = frame('DO THE TASK', { fixed: 'FIXED', projectRules: 'use pixi', skills: [{ name: 'rethink', text: 'step back' }] });
  const order = ['FIXED', 'use pixi', 'Skill: rethink', 'step back', 'DO THE TASK'].map((s) => full.indexOf(s));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.ok(order.every((i) => i >= 0));
});

test('the person\'s standing instructions come after the fixed rules, for every project, until they are emptied', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'person-'));
  assert.equal(loadInstructions(root), '');
  saveInstructions(root, ' 報告は日本語で \n');
  const text = frame('DO THE TASK', { fixed: 'FIXED', person: loadInstructions(root), projectRules: 'use pixi', skills: [] });
  const order = ['FIXED', '報告は日本語で', 'use pixi', 'DO THE TASK'].map((x) => text.indexOf(x));
  assert.deepEqual([...order].sort((a, b) => a - b), order); assert.ok(order[0]! >= 0);
  assert.throws(() => saveInstructions(root, 'x'.repeat(8001)), /長すぎ/);
  saveInstructions(root, ' ');
  assert.deepEqual(fs.readdirSync(path.join(root, 'settings')), []);
});

test('the Japanese reading copy of the fixed rules has the same number of rules', () => {
  const n = (t: string) => (t.match(/^\d+\. /gm) ?? []).length;
  assert.equal(n(fs.readFileSync(FIXED_RULES_JA, 'utf8')), n(loadFixedRules()));
});

test('the shipped fixed rules load and are not empty', () => {
  assert.match(loadFixedRules(), /working directory/);
});

test('loadSkill: reads skills/<name>.md, rejects odd names and missing skills', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-'));
  fs.writeFileSync(path.join(dir, 'rethink.md'), 'step back\n');
  assert.deepEqual(loadSkill('rethink', dir), { name: 'rethink', text: 'step back' });
  assert.throws(() => loadSkill('../secret', dir));
  assert.throws(() => loadSkill('nope', dir));
});

test('contextVersion changes when any layer changes', () => {
  const a = contextVersion('F', 'R', { build: [{ name: 's', text: 't' }], audit: [] });
  assert.notEqual(a.fixedSha, contextVersion('F2', 'R', { build: [], audit: [] }).fixedSha);
  assert.equal(contextVersion('F', null, { build: [], audit: [] }).rulesSha, null);
  assert.match(a.skills.build[0]!, /^s@[0-9a-f]{12}$/);
});

test('roles: skills are optional lists of names', () => {
  const base = { schema: 1, build: { cli: 'claude', model: 'm', auth: 'apiKey' }, audit: { cli: 'claude', model: 'm', auth: 'apiKey' }, preflight: { model: 'h' } };
  assert.deepEqual(parseRoles(base).skills, { build: [], audit: [] });
  assert.deepEqual(parseRoles({ ...base, skills: { build: ['rethink'] } }).skills, { build: ['rethink'], audit: [] });
  assert.throws(() => parseRoles({ ...base, skills: { build: 'rethink' } }));
});

test('every role is told about the scratch folder, and the confinement gives it one with npm kept offline', async () => {
  const { frame, ENVIRONMENT_NOTE } = await import('../src/context.ts');
  const { claudeAdapter, SCRATCH_DIR } = await import('../src/adapters/claude.ts');
  assert.ok(frame('do x', { fixed: 'F', projectRules: null, skills: [] }).includes(ENVIRONMENT_NOTE));
  const c = claudeAdapter.buildConfinement({ workdir: '/w/d', extraWritable: [], extraReadable: [], env: {}, configDir: '/cfg', auth: 'subscription' });
  assert.equal(c.env.TMPDIR, `/w/d/${SCRATCH_DIR}`);
  // Linux: a socket's path has room for 107 characters, so a long folder is named by a short link.
  const long = '/Users/x/' + 'd'.repeat(80);
  assert.equal(scratchName(long, 'darwin'), `${long}/${SCRATCH_DIR}`); assert.match(scratchName(long, 'linux'), /^\/tmp\/studio-[0-9a-f]{16}$/);
  assert.equal(c.env.npm_config_offline, 'true');
});

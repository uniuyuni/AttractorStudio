import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readLook, saveLook } from '../src/look.ts';
import { attentionOf, payInfo } from '../src/overview.ts';
import { createProject, listProjects, runBrief } from '../src/projects.ts';
import { loadRoles } from '../src/roles.ts';

const criteria = { schema: 1, title: 't', items: [{ id: 'F1', text: 'x', required: true, how: 'y' }] };
const root = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ov-')));
const put = (runsRoot: string, id: string, state: object, logs: Record<string, object[]> = {}, records: string[] = []) => {
  const d = path.join(runsRoot, 'runs', id);
  fs.mkdirSync(path.join(d, 'loop'), { recursive: true }); fs.mkdirSync(path.join(d, 'rounds'), { recursive: true });
  fs.writeFileSync(path.join(d, 'loop', 'state.json'), JSON.stringify({ attempts: [], passHistory: [], costUsd: 0, config: { limits: { maxCostUsd: 5 }, build: { model: 'claude-opus-5-5' }, coder: { model: 'claude-sonnet-5-5' }, audit: { model: 'claude-opus-5-5' } }, ...state }));
  for (const [n, ev] of Object.entries(logs)) fs.writeFileSync(path.join(d, 'rounds', `${n}.jsonl`), ev.map((e) => JSON.stringify(e)).join('\n') + '\n');
  for (const n of records) fs.writeFileSync(path.join(d, 'rounds', `${n}.record.json`), '{}');
  return d;
};

test('look: colour, icon and pin are checked, kept in the records, and taken away with null', () => {
  const r = root();
  assert.deepEqual(readLook(r), {});
  saveLook(r, { color: 'teal', icon: '👩‍💻', pinned: true });
  assert.deepEqual(saveLook(r, { seen: 'x-1' }), { color: 'teal', icon: '👩‍💻', pinned: true, seen: 'x-1' });
  assert.deepEqual(saveLook(r, { color: null, icon: null, pinned: false }), { seen: 'x-1' });
  assert.throws(() => saveLook(r, { color: 'url(x)' }), /色/);
  for (const bad of ['ab', ' ', '\n', 3]) assert.throws(() => saveLook(r, { icon: bad }), /1つ/, String(bad));
  assert.deepEqual(readLook(r), { seen: 'x-1' });
});

test('the running role: the newest log only, with the model its log names, else the configured one', () => {
  const r = root();
  // 01-plan was left open by a crash; after the resume 02-code runs
  const d = put(r, 'a-1', {}, { '01-plan': [{ type: 'system', subtype: 'init', model: 'claude-opus-5-5' }], '02-code': [{ type: 'system', subtype: 'init', model: 'claude-sonnet-5-6' }] });
  assert.deepEqual([runBrief(d).active[0]?.role, runBrief(d).active[0]?.model], ['code', 'claude-sonnet-5-6']);
  const e = put(r, 'a-2', {}, { '01-plan': [{ type: 'assistant' }] });
  assert.equal(runBrief(e).active[0]?.model, 'claude-opus-5-5');
  const f = put(r, 'a-3', {}, { '01-plan': [{ type: 'studio.header', model: 'gpt-6.2-sol' }] }, ['01-plan']);
  assert.deepEqual(runBrief(f).active, []);
});

test('attention: every waiting run, also behind a newer one; an ended run until it was seen', () => {
  const r = root();
  const p = createProject(r, { name: 'p', spec: 's', criteria, options: {} });
  put(p.runsRoot, 'p-1', { waiting: { round: 1, attempt: 1, key: 'plan', questions: '' } });
  put(p.runsRoot, 'p-2', { final: { kind: 'done', reason: 'done', detail: '' } });
  const old = new Date(Date.now() - 60_000);
  const age = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const x = path.join(d, e.name); if (e.isDirectory()) age(x); fs.utimesSync(x, old, old); } fs.utimesSync(d, old, old); };
  age(path.join(p.runsRoot, 'runs', 'p-1'));
  const brief = () => listProjects(r)[0]!;
  assert.deepEqual(attentionOf(brief(), {}).map((a) => [a.kind, a.run]), [['question', 'p-1'], ['done', 'p-2']]);
  assert.deepEqual(attentionOf(brief(), { seen: 'p-2' }).map((a) => a.kind), ['question']);
  assert.deepEqual(attentionOf(brief(), {}, Date.now() + 3 * 86_400_000).map((a) => a.kind), ['question']);
  fs.mkdirSync(path.join(p.runsRoot, 'define', 'draft'), { recursive: true });
});

test('payInfo: what a start is paid with follows from the models and the billing of their vendors', () => {
  const roles = loadRoles();
  const sub = { ...roles, billing: { anthropic: 'subscription', openai: 'apiKey', google: 'apiKey' } } as typeof roles;
  assert.equal(payInfo(sub).run, 'subscription');
  assert.equal(payInfo(sub, { coderModel: 'gpt-6.2-sol' }).run, 'mixed');
  assert.equal(payInfo({ ...sub, billing: { ...sub.billing, anthropic: 'apiKey' } }).chat, 'apiKey');
});

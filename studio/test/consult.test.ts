import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { answerConsult, askConsult, checkConsult, clearTalk, consultDir, handOver, readTalk } from '../src/consult.ts';
import { lookingUp } from '../src/lookup.ts';
import { readChat, type ConciergeLaunch } from '../src/chat.ts';
import { layout } from '../src/runDir.ts';
import { createBlank } from '../src/projects.ts';
import type { RunOutcome } from '../src/run.ts';

const home = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'consult-')));
const CRIT = [{ id: 'F1', text: 'メモを残せる', how: '書いて開き直す', required: true }];

/** A stand-in for the confined concierge: `during` is what happens while it thinks. */
const fake = (reply: unknown, seen: { prompt?: string; workdir?: string; budget?: number; web?: boolean } = {}, record: object = {}, during = () => {}): ConciergeLaunch => async (o) => {
  Object.assign(seen, { prompt: fs.readFileSync(o.promptFile, 'utf8'), workdir: o.workdir, budget: o.budgetUsd, web: o.web });
  if (reply !== undefined) fs.writeFileSync(path.join(o.workdir, 'reply.json'), JSON.stringify(reply));
  during();
  return { status: 'done', recordPath: layout.roundRecord({ root: path.join(o.runsRoot, 'runs', o.runId), id: o.runId }, 1, 'concierge'), record: { costUsd: 0.02, escapes: [], secretScan: { clean: true }, ...record } } as unknown as RunOutcome;
};

test('a talk before the project exists: the concierge sees the fields, drafts them, and the talk goes on in the project', async () => {
  const dir = home();
  askConsult(dir, 'メモ帳がほしい', { wish: '軽いもの', criteria: [{ id: '', text: '書きかけ', how: '' }] }, '2026-12-26T08:00:00Z');
  const seen: Parameters<typeof fake>[1] = {};
  const e = await answerConsult({ home: dir, model: 'm', launch: fake({ reply: 'こうします。', question: { q: 'どこで使う?', options: ['Mac', 'ブラウザ'] }, draft: { name: 'memo', spec: 'メモを残す', criteria: CRIT } }, seen) });
  assert.deepEqual(e!.draft, { name: 'memo', spec: 'メモを残す', criteria: CRIT }); assert.equal(e!.question!.options.length, 2);
  assert.match(seen.prompt!, /メモ帳がほしい/); assert.match(seen.prompt!, /軽いもの/); assert.match(seen.prompt!, /書きかけ/);
  assert.ok(seen.budget! <= 0.6); assert.ok(!fs.existsSync(seen.workdir!), 'the scratch folder is removed');
  const p = createBlank(dir, 'memo', {});
  handOver(dir, p.runsRoot);
  assert.deepEqual(readChat(p.runsRoot).map((x) => [x.from, x.text]), [['person', 'メモ帳がほしい'], ['concierge', 'こうします。']]);
  assert.deepEqual(readTalk(dir), []);
});

test('an answer that may not be used says why; one that comes after the talk was cleared is not kept', async () => {
  const dir = home();
  const ask = () => askConsult(dir, 'x', {}, new Date().toISOString());
  ask(); const bad = await answerConsult({ home: dir, model: 'm', launch: fake(undefined) });
  assert.equal(bad!.from, 'studio'); assert.match(bad!.text, /読めませんでした/);
  ask(); const out = await answerConsult({ home: dir, model: 'm', launch: fake({ reply: '使わせない' }, {}, { escapes: ['/etc'] }) });
  assert.equal(out!.from, 'studio'); assert.doesNotMatch(out!.text, /使わせない/);
  ask(); assert.equal(await answerConsult({ home: dir, model: 'm', launch: fake({ reply: '遅い' }, {}, {}, () => clearTalk(dir)) }), null);
  assert.deepEqual(readTalk(dir), []);
});

test('a wrong field of a draft is dropped with its reason, the others stay', () => {
  const { entry } = checkConsult({ reply: 'はい', draft: { name: '../x', title: 'メモ', criteria: [{ id: 'F1', text: '', how: 'x', required: true }] } });
  assert.deepEqual(entry!.draft, { title: 'メモ' }); assert.equal(entry!.problems!.length, 2);
  assert.equal(checkConsult({ reply: 'はい', draft: {} }).entry!.draft, undefined);
  assert.equal(checkConsult({ draft: { title: 'x' } }).entry, null);
});

test('it may read the web; only pages it really opened stand as sources, and the page can say what is being looked up', async () => {
  const dir = home();
  askConsult(dir, '写真の現像に使える部品は?', {}, '2026-12-26T09:00:00Z');
  const seen: Parameters<typeof fake>[1] = {};
  const use = (id: string, name: string, input: object, failed = false) => [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'x', is_error: failed }] } }];
  const log = [...use('1', 'WebSearch', { query: 'raw library' }), ...use('2', 'WebFetch', { url: 'https://a.example/lib/' }), ...use('3', 'WebFetch', { url: 'https://b.example/' }, true)];
  const launch = fake({ reply: '見つけました。', sources: [{ title: 'A', url: 'https://a.example/lib#use' }, { title: 'B', url: 'https://b.example/' }, { title: 'x', url: 'javascript:alert(1)' }] }, seen);
  const e = await answerConsult({ home: dir, model: 'm', launch: async (o) => {
    const file = layout.roundLog({ root: path.join(consultDir(dir), 'runs', o.runId), id: o.runId }, 1, 'concierge');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, log.map((x) => JSON.stringify(x)).join('\n') + '\n');
    return launch(o);
  } });
  assert.equal(seen.web, true);
  assert.deepEqual(e!.sources, [{ title: 'A', url: 'https://a.example/lib#use' }]); assert.match(e!.problems!.join(), /開いていない/);
  assert.equal(lookingUp(consultDir(dir)), 'ページ: https://b.example/');
});

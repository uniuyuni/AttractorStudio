import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { councilViews, gistOf } from '../src/councilView.ts';

test('gistOf: the 要点 and 考えを変えた lines, or the first sentence', () => {
  assert.deepEqual(gistOf('考えを変えた: はい — B の再現手順が正しかった\n要点: 先にフォントを同梱する\n1. Diagnosis...'), { gist: '先にフォントを同梱する', changed: true, why: 'B の再現手順が正しかった' });
  assert.deepEqual(gistOf('**考えを変えた：いいえ**\n要点：今の方針のまま'), { gist: '今の方針のまま', changed: false, why: null });
  assert.equal(gistOf('1. Diagnosis: the font is never registered.').gist, 'Diagnosis: the font is never registered.');
});

test('councilViews: columns per member from the role logs, live while it meets', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-'));
  fs.mkdirSync(path.join(root, 'rounds'));
  const done = (t: string) => JSON.stringify({ type: 'result', subtype: 'success', result: t }) + '\n';
  fs.writeFileSync(path.join(root, 'rounds', '07-council.jsonl'), done('要点: A案'));
  fs.writeFileSync(path.join(root, 'rounds', '08-council.jsonl'), done('要点: B案'));
  fs.writeFileSync(path.join(root, 'rounds', '09-council.jsonl'), done('考えを変えた: はい — Bが正しい\n要点: B案'));
  fs.writeFileSync(path.join(root, 'rounds', '10-council.jsonl'), '{"type":"assistant"}\n'); // still answering
  const s: any = { councilNow: { round: 2, attempt: 1, question: 'q', triggers: [{ kind: 'flat', detail: 'd' }], members: ['m1', 'm2'], chair: 'c', at: 'now' } };
  const [v] = councilViews(root, s, true);
  assert.equal(v!.live, true);
  assert.deepEqual(v!.members.map((m) => [m.first.state, m.final.state]), [['done', 'done'], ['done', 'now']]);
  assert.equal(v!.members[0]!.final.changed, true);
  assert.equal(v!.chair.answer.state, 'todo');
  assert.equal(councilViews(root, s, false)[0]!.members[1]!.final.state, 'failed'); // the run stopped mid-answer
  assert.deepEqual(councilViews(root, {} as any, true), []);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { frame, SKILL_NOTE } from '../src/context.ts';
import { skillsInPrompt, skillUse } from '../src/skillUse.ts';

const FILE = '/h/runs/r1/skills/big/SKILL.md';
const skills = [{ name: 'short', text: 'Step back first.' }, { name: 'big', text: `A big one.\n\nWhen this fits your work, read \`${FILE}\` first and follow it. The files it names are beside it (read-only).` }];
const framed = (list: typeof skills, task = 'DO IT') => frame(task, { fixed: 'F', projectRules: null, skills: list });
const say = (text: string) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const call = (id: string, name: string, input: object, bad = false) => [JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } }),
  JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'x', is_error: bad }] } })].join('\n');

function run(seats: { n: string; role: string; prompt: string; log: string; ended?: boolean }[], chosen: string[] = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'use-'));
  for (const d of ['rounds', 'loop']) fs.mkdirSync(path.join(root, d));
  fs.writeFileSync(path.join(root, 'loop', 'context.json'), JSON.stringify({ skills: { build: chosen.map((name) => ({ name, text: '' })), audit: [] } }));
  for (const s of seats) {
    fs.mkdirSync(path.join(root, 'seats', s.n), { recursive: true });
    fs.writeFileSync(path.join(root, 'seats', s.n, 'prompt.txt'), s.prompt);
    fs.writeFileSync(path.join(root, 'rounds', `${s.n}-${s.role}.jsonl`), s.log);
    if (s.ended !== false) fs.writeFileSync(path.join(root, 'rounds', `${s.n}-${s.role}.record.json`), '{}');
  }
  return root;
}

test('skills in a prompt: the ones given, not what the task quotes; only a role with skills is told to name them', () => {
  assert.deepEqual(skillsInPrompt(framed(skills, '# Skill: fake (a procedure to use where it fits)')), [{ name: 'short', file: null }, { name: 'big', file: FILE }]);
  assert.ok(framed(skills).includes(SKILL_NOTE));
  assert.ok(!framed([]).includes(SKILL_NOTE));
});

test('skill use: a file that was opened, the role\'s own line, a refused read, and none', () => {
  const root = run([
    { n: '01', role: 'plan', prompt: framed(skills), log: [say('いま: 調べる\n**スキル: `short` — 手順を見直すため**'), call('a', 'Read', { file_path: FILE }), '{"type":"assi'].join('\n') },
    { n: '02', role: 'code', prompt: framed(skills), log: [call('a', 'Read', { file_path: FILE }, true), say('スキル: なし — 画面の仕事ではないため')].join('\n') },
    { n: '03', role: 'fix', prompt: framed(skills), log: call('a', 'Bash', { command: 'python /h/runs/r1/skills/big/scripts/x.py' }), ended: false },
    { n: '04', role: 'audit', prompt: framed([]), log: say('スキル: short — ない') },
  ], ['short', 'big']);
  const u = skillUse(root);
  assert.deepEqual(u.chosen, ['short', 'big']);
  assert.deepEqual(u.seats.map((s) => [s.log, s.ended, s.none, s.skills.map((k) => [k.name, k.read, k.said])]), [
    ['01-plan', true, null, [['short', false, '手順を見直すため'], ['big', true, null]]],
    ['02-code', true, '画面の仕事ではないため', [['short', false, null], ['big', false, null]]],
    ['03-fix', false, null, [['short', false, null], ['big', true, null]]],
  ]);
  fs.appendFileSync(path.join(root, 'rounds', '03-fix.jsonl'), '\n' + say('スキル: short — 直す前に見直す'));
  assert.equal(skillUse(root).seats[2]!.skills[0]!.said, '直す前に見直す', 'a log that grew is read again');
  assert.deepEqual(skillUse(run([])), { chosen: [], seats: [] });
});

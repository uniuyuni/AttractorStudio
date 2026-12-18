import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseActivity, runActivity } from '../src/activity.ts';

const line = (o: unknown) => JSON.stringify(o);
const use = (name: string, input: Record<string, unknown>, parent?: string) => line({ type: 'assistant', parent_tool_use_id: parent ?? null, message: { content: [{ type: 'tool_use', id: 'x', name, input }] } });

test('activity: tools, words, errors and VM steps become short lines; keys are masked; a half-written line is skipped', () => {
  const wd = '/w/proj';
  const log = [
    line({ type: 'system', subtype: 'init' }),
    line({ type: 'assistant', message: { content: [{ type: 'text', text: 'I will start with the colour module.\n\nThen tests.' }] } }),
    use('Read', { file_path: '/w/proj/spec.md' }),
    use('Write', { file_path: '/w/proj/app/main.py', content: 'x' }),
    use('Bash', { command: 'python -m pytest -q' }),
    line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', is_error: true, content: 'Exit code 1\n2 failed' }] } }),
    use('Bash', { command: '.studio-vm/vm shot main-1' }),
    use('Grep', { pattern: 'def k_max', path: '/w/proj/core' }, 'parent-1'),
    line({ type: 'assistant', message: { content: [{ type: 'text', text: 'key is sk-ant-api03-abcdefghijkl' }] } }),
    line({ type: 'result', subtype: 'success', total_cost_usd: 0.42 }),
    '{"type":"assistant","message":{"content":[{"type":"te',
  ].join('\n');
  const items = parseActivity(log, wd);
  assert.deepEqual(items.map((i) => i.kind), ['say', 'read', 'write', 'run', 'error', 'vm', 'search', 'say', 'done']);
  assert.equal(items[0]!.text, 'I will start with the colour module. Then tests.');
  assert.equal(items[1]!.text, '読む spec.md');
  assert.equal(items[3]!.text, '$ python -m pytest -q');
  assert.match(items[4]!.text, /2 failed/);
  assert.equal(items[5]!.text, 'VM の画面を撮影 main-1');
  assert.equal(items[6]!.sub, true); assert.match(items[6]!.text, /core/);
  assert.doesNotMatch(items[7]!.text, /abcdefghijkl/);
  assert.match(items[8]!.text, /\$0\.42/);
  assert.equal(parseActivity(log, wd, 3).length, 3); // only the newest
});

test('runActivity: the open role log of a run, and the newest VM screenshot of its work folder', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'act-'));
  const run = path.join(root, 'run'); const wd = path.join(root, 'work');
  fs.mkdirSync(path.join(run, 'rounds'), { recursive: true });
  assert.equal(runActivity(run, wd, true).log, null);
  fs.writeFileSync(path.join(run, 'rounds', '01-plan.jsonl'), use('Read', { file_path: path.join(wd, 'a.py') }) + '\n');
  fs.writeFileSync(path.join(run, 'rounds', '01-plan.record.json'), '{}');
  const later = new Date(Date.now() + 2000);
  fs.writeFileSync(path.join(run, 'rounds', '02-code.jsonl'), use('Edit', { file_path: path.join(wd, 'b.py') }) + '\n');
  fs.utimesSync(path.join(run, 'rounds', '02-code.jsonl'), later, later);
  let a = runActivity(run, wd, true);
  assert.equal(a.log, '02-code'); assert.equal(a.role, 'code'); assert.equal(a.running, true);
  assert.equal(a.items[0]!.text, '直す b.py');
  assert.equal(a.shot, null);
  fs.mkdirSync(path.join(wd, '.studio-vm', 'shots'), { recursive: true });
  fs.writeFileSync(path.join(wd, '.studio-vm', 'shots', 'one.png'), 'png');
  fs.writeFileSync(path.join(wd, '.studio-vm', 'shots', 'notes.txt'), 'x');
  a = runActivity(run, wd, false);
  assert.equal(a.shot?.name, 'one.png'); assert.equal(a.running, false);
});

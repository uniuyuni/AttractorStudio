import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseActivity, runActivity, summarizeActivity } from '../src/activity.ts';
import { defaultOptions } from '../src/projects.ts';
import { createServer } from '../src/serve.ts';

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

test('summary: steps of one kind fold into a block; now, words, to-do list, written files and refusals are picked out', async () => {
  const { summarizeActivity, commandKind } = await import('../src/activity.ts');
  const wd = '/w/p';
  const log = [
    line({ type: 'assistant', message: { content: [{ type: 'text', text: 'Reading the spec first.' }] } }),
    use('Read', { file_path: '/w/p/spec.md' }), use('Grep', { pattern: 'def curve' }), use('Read', { file_path: '/w/p/core/curve.py' }),
    use('TodoWrite', { todos: [{ content: 'Curve module', status: 'completed' }, { content: 'Preset list', status: 'in_progress' }, { content: 'Tests', status: 'pending' }] }),
    use('Edit', { file_path: '/w/p/core/curve.py' }), use('Edit', { file_path: '/w/p/core/curve.py' }), use('Write', { file_path: '/w/p/ui/presets.py' }),
    line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'cd /w/p && python -m pytest -q' } }] } }),
    line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'Exit code 1\n1 failed, 41 passed in 2.1s' }] } }),
    line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', is_error: true, content: 'ls: /Users/x: Operation not permitted' }] } }),
    use('Bash', { command: '.studio-vm/vm shot main' }),
  ].join('\n');
  const sm = summarizeActivity(parseActivity(log, wd, 100));
  assert.deepEqual(sm.steps.map((s) => [s.group, s.count]), [['look', 3], ['edit', 3], ['test', 1], ['trouble', 1], ['screen', 1]]);
  assert.deepEqual(sm.steps[0]!.targets, ['spec.md', 'def curve', 'curve.py']);
  assert.deepEqual(sm.steps[2]!.targets, ['41件合格・1件失敗']); assert.equal(sm.steps[2]!.failed, true); // the test result sits on the test block
  assert.equal(sm.steps[3]!.targets[0], 'フォルダ外は拒否（想定どおり）'); assert.equal(sm.steps[3]!.refusedOnly, true);
  assert.equal(sm.said, 'Reading the spec first.');
  assert.deepEqual(sm.todos.map((t) => t.state), ['done', 'now', 'todo']);
  assert.deepEqual(sm.files, [{ file: 'core/curve.py', times: 2 }, { file: 'ui/presets.py', times: 1 }]);
  assert.equal(sm.errors, 1); assert.equal(sm.refused, 1);
  assert.equal(sm.now?.group, 'screen'); assert.match(sm.now!.text, /VM/);
  assert.equal(sm.mix.edit, 3);
  assert.equal(commandKind('node --experimental-strip-types --test test/a.test.ts').group, 'test');
  assert.equal(commandKind('npm test').group, 'test');
  for (const c of ['mkdir -p .studio-tmp && swift test --no-parallel', 'cd /a && mkdir -p x; swift test', 'mkdir -p x\nswift test 2>&1 | tail', 'FOO=1 swift test']) assert.equal(commandKind(c).label, 'テスト', c);
  assert.equal(commandKind('mkdir -p x && swift build').label, 'ビルド'); assert.equal(commandKind('mkdir -p x').label, 'mkdir'); assert.equal(commandKind('A=1; ls x').group, 'look');
  const call = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'mkdir -p x && swift test' } }] } });
  const back = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } });
  assert.equal(summarizeActivity(parseActivity(call, null)).waiting, '$ mkdir -p x && swift test'); assert.equal(summarizeActivity(parseActivity(`${call}\n${back}`, null)).waiting, null);
  assert.equal(commandKind('ls -la src').group, 'look');
  assert.equal(commandKind('git diff --stat').label, 'git diff');
  const { testTally } = await import('../src/activity.ts');
  assert.deepEqual(testTally('# tests 12\n# pass 12\n# fail 0'), { text: '12件合格', failed: false });
  assert.equal(testTally('nothing here'), null);
});

test('intent: the role\'s own "いま:" line leads; it goes stale when the role moves on without a new one', async () => {
  const { summarizeActivity, statusLine } = await import('../src/activity.ts');
  assert.equal(statusLine('Plan done.\n**いま: フォントの読み込みを調べる**'), 'フォントの読み込みを調べる');
  assert.equal(statusLine('今：テストを書く'), 'テストを書く');
  assert.equal(statusLine('nothing'), null);
  const log = [line({ type: 'assistant', message: { content: [{ type: 'text', text: 'いま: 文字化けの原因を確かめるため、フォントを調べる' }] } }), use('Read', { file_path: '/w/p/a.py' })].join('\n');
  let sm = summarizeActivity(parseActivity(log, '/w/p'));
  assert.equal(sm.intent, '文字化けの原因を確かめるため、フォントを調べる');
  assert.equal(sm.said, null, 'a bare status line is not repeated as a speech bubble');
  const long = [log, ...Array.from({ length: 30 }, () => use('Read', { file_path: '/w/p/b.py' }))].join('\n');
  sm = summarizeActivity(parseActivity(long, '/w/p', 100));
  assert.equal(sm.intent, null);
});

test('activity: grep finding nothing is an answer, an unapproved command is harmless, and a stumble says what was tried', () => {
  const call = (id: string, command: string) => line({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
  const res = (id: string, content: string) => line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content }] } });
  const log = [
    call('a', ".studio-vm/vm run 'grep -c FIXMARK Sources/QuadFinder/GitMenu.swift'"),
    res('a', 'Exit code 1\n/Users/admin/work/Sources/QuadFinder/GitMenu.swift:0'),
    call('b', 'for i in 1 2 3; do .studio-vm/vm log tests; done'),
    res('b', 'This command requires approval'),
    call('c', 'swift build'),
    res('c', 'Exit code 1\nerror: no such module Foo'),
  ].join('\n');
  const items = parseActivity(log, '/w');
  assert.deepEqual(items.map((i) => i.kind), ['vm', 'vm', 'error', 'run', 'error']);
  assert.equal(items[0]!.target, '見つからず');
  assert.equal(items[2]!.refused, true);
  assert.match(items[2]!.target!, /承認が要る形/);
  assert.match(items[4]!.target!, /→ error: no such module Foo/);
});

test('activity: a line keeps a reference to its step, and the whole step can be read back with keys masked', async () => {
  const { activityDetail } = await import('../src/activity.ts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'act-detail-'));
  fs.mkdirSync(path.join(root, 'rounds'));
  const long = 'x'.repeat(500);
  const log = [
    line({ type: 'assistant', message: { content: [{ type: 'text', text: `いま: 調べる ${long}` }] } }),
    line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'swift test --no-parallel' } }] } }),
    line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: 'Exit code 1\nkey sk-ant-api03-abcdefghijkl\n' + 'y'.repeat(30000) } ] } }),
  ].join('\n');
  fs.writeFileSync(path.join(root, 'rounds', '03-build.jsonl'), log);
  const items = parseActivity(log, '/w');
  assert.equal(items[0]!.full!.length > 300, true);
  assert.equal(items[1]!.ref, 'toolu_1');
  assert.equal(items[2]!.ref, 'toolu_1');
  const d = activityDetail(root, '03-build', 'toolu_1')!;
  assert.equal(d.input, 'swift test --no-parallel');
  assert.doesNotMatch(d.output, /abcdefghijkl/);
  assert.ok(d.output.length < 21_000 && /中略/.test(d.output));
  assert.equal(activityDetail(root, '../x', 'toolu_1'), null);
  assert.equal(activityDetail(root, '03-build', 'nope'), null);
});

test('GET /api/activity with a log: the work of one ended role; an unknown or odd name is refused', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'act-one-'));
  const runs = path.join(root, 'projects', 'p');
  const rounds = path.join(runs, 'runs', 'p-1', 'rounds');
  fs.mkdirSync(rounds, { recursive: true });
  fs.writeFileSync(path.join(runs, 'project.json'), JSON.stringify({ schema: 1, name: 'p', title: 'p', createdAt: new Date().toISOString(), workdir: root, runsRoot: runs, options: defaultOptions() }));
  fs.writeFileSync(path.join(rounds, '01-plan.jsonl'), use('Read', { file_path: `${root}/spec.md` }) + '\n');
  fs.writeFileSync(path.join(rounds, '01-plan.record.json'), '{}');
  fs.writeFileSync(path.join(rounds, '02-code.jsonl'), use('Write', { file_path: `${root}/a.ts` }) + '\n');
  const { server } = createServer({ root, port: 0, spawner: () => 1 });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  try {
    const get = async (log: string) => { const r = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/activity?project=p&id=p-1&log=${encodeURIComponent(log)}`); return { status: r.status, body: await r.json() as { roles: { log: string; role: string; running: boolean; items: { text: string }[] }[] } }; };
    const one = await get('01-plan');
    assert.equal(one.status, 200);
    assert.deepEqual(one.body.roles.map((x) => [x.log, x.role, x.running]), [['01-plan', 'plan', false]]);
    assert.match(one.body.roles[0]!.items[0]!.text, /spec\.md/);
    assert.equal((await get('09-audit')).status, 404);
    assert.equal((await get('../../project')).status, 404);
  } finally { server.close(); }
});

test('summary: a skill stands once in the flow, where the role first read it or said that it follows it', () => {
  const say = (text: string) => line({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
  const items = parseActivity([use('Read', { file_path: '/w/a.ts' }), use('Read', { file_path: '/s/skills/tdd/SKILL.md' }), say('スキル: tdd — 先にテストを書く'), use('Write', { file_path: '/w/a.test.ts' }), say('スキル: なし — 合うものがない'), say('スキル: naming — 名前をそろえる')].join('\n'), '/w', 100);
  assert.deepEqual(summarizeActivity(items).steps.map((s) => [s.group, s.targets]), [['look', ['a.ts']], ['skill', ['tdd']], ['edit', ['a.test.ts']], ['skill', ['naming']]]);
});

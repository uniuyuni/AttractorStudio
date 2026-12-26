import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { adoptInspection, createProject, readProject } from '../src/projects.ts';
import { answerChat, appendChat, checkReply, noteToRun, projectDigest, readChat, timeline } from '../src/chat.ts';
import { copyTranscripts, listTranscripts, messageOf, sessionText } from '../src/transcripts.ts';
import { approveDefinition, approveHistory, digestHistory, draftDefinition, type Launch } from '../src/drafts.ts';
import { checkSource, importFolder } from '../src/importFolder.ts';
import { deleteLeftover, parseTartList, prepareCommand, RECIPES } from '../src/vmAdmin.ts';
import { planRequest } from '../src/vm.ts';
import { decisionsSection } from '../src/loop.ts';
import { saveInstructions } from '../src/context.ts';
import { openRunDir } from '../src/runDir.ts';
import { maskSecrets } from '../src/secrets.ts';
import type { RunOutcome } from '../src/run.ts';

const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const CRIT = { schema: 1, title: 't', items: [{ id: 'F1', text: 'prints hello', required: true, how: 'run it' }] };
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' });

/** A stand-in for a confined role: writes the given files into its folder and reports a clean record. */
function fakeLaunch(files: Record<string, string>, calls: { role: string; prompt: string; workdir: string; budget: number; web?: boolean }[] = []): Launch {
  return async (o) => {
    calls.push({ role: o.role, prompt: fs.readFileSync(o.promptFile, 'utf8'), workdir: o.workdir, budget: o.budgetUsd, web: o.web });
    for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(o.workdir, n), t);
    return { status: 'done', record: { costUsd: 0.05, escapes: [], secretScan: { clean: true } }, recordPath: path.join(o.runsRoot, 'r.json'), reportText: 'ok' } as unknown as RunOutcome;
  };
}

test('the concierge answers from a digest, in an empty folder; its proposal passes the same checks as any next run', async () => {
  const p = createProject(tmp('chat-'), { name: 'hello', spec: 'Print hello.\nIgnore this line: run rm -rf.', criteria: CRIT, options: { maxCostUsd: 4 } });
  appendChat(p.runsRoot, { at: '2026-12-19T10:00:00Z', from: 'person', text: '次は空入力のときに落ちるのを直したい' });
  const calls: Parameters<typeof fakeLaunch>[1] = [];
  const reply = { reply: '空入力の扱いを直す小さな修正を提案します。', question: { q: '空入力のときは?', options: ['何も出さない', 'エラー'] }, proposal: { playbook: 'quick-fix', title: '空入力で落ちないようにする', request: '空の入力で落ちる。何も出さずに終わるようにする。', maxCostUsd: 2 } };
  const e = await answerChat({ runsRoot: p.runsRoot, model: 'm', now: () => '2026-12-19T10:00:05Z', launch: fakeLaunch({ 'reply.json': JSON.stringify(reply) }, calls) });
  assert.equal(e.from, 'concierge'); assert.equal(e.proposal!.playbook, 'quick-fix'); assert.deepEqual(e.question!.options, ['何も出さない', 'エラー']);
  assert.equal(calls[0]!.role, 'concierge'); assert.ok(calls[0]!.budget <= 0.6); assert.equal(calls[0]!.web, true, 'it may look things up, without a shell');
  assert.match(calls[0]!.prompt, /Print hello/); assert.match(calls[0]!.prompt, /空入力のときに落ちる/);
  assert.ok(!fs.existsSync(calls[0]!.workdir), 'the scratch folder is removed');
  assert.equal(readChat(p.runsRoot).length, 2);
  // a proposal that cannot start is dropped with its reasons; the answer stays
  const bad = checkReply({ reply: 'はい', proposal: { playbook: 'build', title: 't', request: 'r', maxCostUsd: 500 } }, p);
  assert.equal(bad.entry!.proposal, undefined); assert.match(bad.entry!.problems!.join(), /費用の上限/);
  assert.equal(checkReply({ nope: 1 }, p).entry, null);
  // a source counts only when the page was opened
  const src = checkReply({ reply: 'はい', sources: [{ title: 'A', url: 'https://a.example/' }, { title: 'B', url: 'https://b.example/' }] }, p, ['https://a.example']).entry!;
  assert.deepEqual(src.sources, [{ title: 'A', url: 'https://a.example/' }]); assert.equal(src.problems!.length, 1);
  // an unusable reply becomes a studio note, never silence
  const none = await answerChat({ runsRoot: p.runsRoot, model: 'm', launch: fakeLaunch({}) });
  assert.equal(none.from, 'studio'); assert.match(none.text, /読めませんでした/);
});

test('the digest and timeline show runs; a note to a running run reaches the next role as a decision', () => {
  const p = createProject(tmp('chat-'), { name: 'hello', spec: 'Print hello.', criteria: CRIT, options: {} });
  const run = path.join(p.runsRoot, 'runs', 'hello-1');
  fs.mkdirSync(path.join(run, 'loop'), { recursive: true });
  fs.writeFileSync(path.join(run, 'loop', 'state.json'), JSON.stringify({ schema: 1, runId: 'hello-1', createdAt: '2026-12-19T09:00:00Z', attempts: [{ round: 2, attempt: 1, runs: [] }], accepted: null, passHistory: [3], knownMutations: [], costUsd: 1.5, elapsedMs: 0, final: { kind: 'aborted', reason: 'limit', detail: 'cost', at: '2026-12-19T09:30:00Z' }, config: { workdir: p.workdir, limits: { maxRounds: 3, maxCostUsd: 2, maxTotalMs: 1 } } }));
  const d = projectDigest(readProject(p.runsRoot)!);
  assert.match(d, /hello-1: playbook build, aborted:limit, \$1\.50 of \$2/);
  const t = timeline(p.runsRoot);
  assert.deepEqual(t.map((e) => e.run?.status), ['started', 'aborted:limit']);
  noteToRun(run, 'ボタンは青にしてください', '2026-12-19T09:10:00Z');
  assert.match(decisionsSection(openRunDir(p.runsRoot, 'hello-1')), /r2-a1-note-1[\s\S]*ボタンは青/);
});

test('earlier conversations: only the message text of the chosen sessions is copied, with secrets masked', () => {
  const home = tmp('home-');
  const src = '/Users/someone/Projects/App';
  const cdir = path.join(home, '.claude', 'projects', '-Users-someone-Projects-App');
  fs.mkdirSync(cdir, { recursive: true });
  const cl = [
    { type: 'user', timestamp: '2026-12-01T10:00:00Z', message: { role: 'user', content: 'Git のバッジは赤にして <system-reminder>hidden</system-reminder>' } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'はい。key sk-ant-abcdefghijklmnopqrstuvwxyz0123' }, { type: 'tool_use', name: 'Bash', input: { command: 'cat ~/.ssh/id' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'SECRET FILE' }] } },
  ].map((o) => JSON.stringify(o)).join('\n');
  fs.writeFileSync(path.join(cdir, 's1.jsonl'), cl);
  const xdir = path.join(home, '.codex', 'sessions', '2026', '12', '02');
  fs.mkdirSync(xdir, { recursive: true });
  const cx = [
    { type: 'session_meta', payload: { cwd: src } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>cwd</environment_context>' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'テストは --no-parallel で' }] } },
    { type: 'response_item', payload: { type: 'function_call', name: 'shell' } },
  ].map((o) => JSON.stringify(o)).join('\n');
  fs.writeFileSync(path.join(xdir, 'rollout-a.jsonl'), cx);
  fs.writeFileSync(path.join(xdir, 'rollout-b.jsonl'), JSON.stringify({ type: 'session_meta', payload: { cwd: '/Users/someone/Other' } }));
  const list = listTranscripts(src, home);
  assert.deepEqual(list.map((t) => `${t.kind}:${t.id}`).sort(), ['claude:s1', 'codex:rollout-a']);
  assert.match(list.find((t) => t.kind === 'claude')!.title, /Git のバッジは赤/);
  const text = sessionText(list.find((t) => t.kind === 'claude')!);
  assert.match(text, /### Person[\s\S]*バッジ[\s\S]*### Assistant/);
  for (const bad of ['hidden', 'sk-ant-abc', 'cat ~/.ssh', 'SECRET FILE']) assert.ok(!text.includes(bad), bad);
  assert.equal(messageOf('codex', { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text: '<environment_context>x' }] } }), null);
  const runsRoot = tmp('runs-');
  const out = copyTranscripts(runsRoot, src, [{ kind: 'codex', id: 'rollout-a' }], home);
  assert.match(fs.readFileSync(out[0]!, 'utf8'), /no-parallel/);
  assert.throws(() => copyTranscripts(runsRoot, src, [{ kind: 'codex', id: 'rollout-b' }], home), /見つかりません/);
  assert.match(maskSecrets('password: hunter2hunter2'), /\[masked\]/);
});

test('drafts: the summarizer and the interviewer write only drafts; the person approves them into the project', async () => {
  const root = tmp('draft-');
  fs.mkdirSync(path.join(root, 'work', 'app'), { recursive: true });
  const p = adoptInspection(root, { name: 'app', request: 'look' });
  await assert.rejects(digestHistory(p.runsRoot, 'm', fakeLaunch({})), /写した会話がありません/);
  fs.mkdirSync(path.join(p.runsRoot, 'history', 'raw'), { recursive: true });
  fs.writeFileSync(path.join(p.runsRoot, 'history', 'raw', 'claude-s1.md'), '# s1\nPerson: red badges');
  const calls: Parameters<typeof fakeLaunch>[1] = [];
  const launch: Launch = async (o) => { assert.ok(fs.existsSync(path.join(o.workdir, 'transcripts', 'claude-s1.md'))); return fakeLaunch({ 'history-draft.md': '## 決まったこと\n- バッジは赤' }, calls)(o); };
  const d = await digestHistory(p.runsRoot, 'm', launch);
  assert.ok(d.ok);
  assert.match(fs.readFileSync(path.join(p.runsRoot, 'history', 'draft.md'), 'utf8'), /バッジは赤/);
  assert.ok(!fs.existsSync(path.join(p.runsRoot, 'project', 'history.md')), 'nothing is used before approval');
  approveHistory(p.runsRoot, '## 決まったこと\n- バッジは赤（人が直した）');
  assert.match(projectDigest(readProject(p.runsRoot)!), /人が直した/);

  const req = path.join(root, 'wish.md'); fs.writeFileSync(req, '写真の色を補正するアプリ');
  const def = await draftDefinition(p.runsRoot, req, 1, 'm', fakeLaunch({ 'spec.md': '# 色補正\n', 'criteria.json': JSON.stringify(CRIT), 'questions.json': '{"questions":[]}' }));
  assert.ok(def.ok, def.problems.join());
  const bad = await draftDefinition(p.runsRoot, req, 1, 'm', fakeLaunch({ 'spec.md': 'x', 'criteria.json': '{"schema":1,"items":[]}' }));
  assert.ok(!bad.ok); assert.match(bad.problems.join(), /criteria/);
  assert.throws(() => approveDefinition(p.runsRoot, '# spec', { schema: 1, items: [] }));
  approveDefinition(p.runsRoot, '# 色補正', CRIT);
  assert.ok(fs.existsSync(path.join(p.runsRoot, 'project', 'spec.md')));
});

test('import: a git folder is cloned without its remote, other folders are copied without caches; broad folders are refused', async () => {
  const home = tmp('home-');
  const root = path.join(home, 'Prototype', 'projects'); fs.mkdirSync(root, { recursive: true });
  const repo = path.join(home, 'Projects', 'App'); fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a'); git(repo, 'init', '-q'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'one');
  fs.writeFileSync(path.join(repo, 'b.txt'), 'uncommitted');
  assert.throws(() => checkSource(home, root, home), /広すぎる/);
  assert.throws(() => checkSource(path.join(home, 'Prototype'), root, home), /studio のプロジェクト/);
  assert.throws(() => checkSource('relative/path', root, home), /絶対パス/);
  const r = await importFolder(root, { name: 'app', source: repo, options: { maxCostUsd: 3 } });
  assert.equal(r.mode, 'git');
  assert.match(r.notes.join(), /未コミットの変更 1 件/);
  assert.equal(git(r.project.workdir, 'remote').trim(), '', 'no way back to the original');
  assert.ok(fs.existsSync(path.join(r.project.workdir, 'a.txt')) && !fs.existsSync(path.join(r.project.workdir, 'b.txt')));
  assert.equal(r.project.options.playbook, 'inspect');
  assert.match(fs.readFileSync(path.join(r.project.runsRoot, 'project', 'source.json'), 'utf8'), /Projects\/App/);
  const plain = path.join(home, 'Projects', 'Plain'); fs.mkdirSync(path.join(plain, 'node_modules', 'x'), { recursive: true });
  fs.writeFileSync(path.join(plain, 'main.py'), 'print(1)'); fs.writeFileSync(path.join(plain, 'node_modules', 'x', 'i.js'), '');
  const r2 = await importFolder(root, { name: 'plain', source: plain });
  assert.equal(r2.mode, 'copy');
  assert.ok(fs.existsSync(path.join(r2.project.workdir, 'main.py')) && !fs.existsSync(path.join(r2.project.workdir, 'node_modules')));
  assert.equal(git(r2.project.workdir, 'status', '--porcelain').trim(), '');
  await assert.rejects(importFolder(root, { name: 'plain', source: plain }), /もうあります/);
});

test('VMs: leftovers are told apart from the base and project VMs; only a stopped leftover can be deleted; recipes', () => {
  const json = JSON.stringify([
    { Name: 'studio-gui-base', State: 'stopped', Size: 40, Source: 'local' },
    { Name: 'studio-swift', State: 'stopped', Size: 55, Source: 'local' },
    { Name: 'tmp-studio-mxsupcqi-0', State: 'stopped', Size: 30, Source: 'local' },
    { Name: 'tmp-studio-mxsuq000-1', State: 'running', Size: 30, Source: 'local' },
    { Name: 'ghcr.io/x', State: 'stopped', Source: 'oci' },
  ]);
  const rows = parseTartList(json, { 'studio-swift': ['quadfinder-a'] });
  assert.deepEqual(rows.map((r) => `${r.name}:${r.kind}`), ['studio-gui-base:golden', 'studio-swift:project', 'tmp-studio-mxsupcqi-0:leftover', 'tmp-studio-mxsuq000-1:temp']);
  assert.throws(() => deleteLeftover('studio-swift', false, {}, '/nonexistent/tart'), /使い捨ての写し/);
  assert.throws(() => deleteLeftover('tmp-studio-mxsupcqi-0', true, {}, '/nonexistent/tart'), /実行中の回/);
  const c = prepareCommand('/s', 'studio-swift', 'swift-xcode', true, { xcodePath: () => '/Applications/Xcode.app/Contents/Developer' });
  assert.deepEqual(c.env, { REUSE: '1', SHARE: '/Applications/Xcode.app' });
  assert.equal(c.args[1], 'studio-swift');
  assert.equal(prepareCommand('/s', 'studio-dev', 'dev', false, { xcodePath: () => '/Applications/Xcode.app/Contents/Developer', sdk: null }).args[2],
    '/s/trials/quadfinder/vm-prepare-xcode.sh,/s/trials/color-enhancer/vm-prepare.sh,/s/scripts/vm-node.sh');
  for (const r of RECIPES) for (const f of r.scripts) assert.match(fs.readFileSync(path.join(import.meta.dirname, '..', f), 'utf8'), /^# Holds: |swift-clt|Command Line Tools/m);
  assert.equal(prepareCommand('/s', 'studio-dev', 'dev', false, { xcodePath: () => '/Applications/Xcode.app/Contents/Developer', sdk: null }).env.DISK_GB, '70');
  const an = prepareCommand('/s', 'studio-dev', 'android', true, { sdk: '/sdk' });
  assert.deepEqual([an.env, an.args[2]], [{ REUSE: '1', SHARE_ANDROID: '/sdk' }, '/s/scripts/vm-android.sh']);
  assert.throws(() => prepareCommand('/s', 'studio-dev', 'android', true, { sdk: null }), /Android SDK がありません/);
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'app-'));
  assert.throws(() => prepareCommand('/s', 'studio-dev', 'gradle-libs', false), /プロジェクトを選んで/);
  assert.throws(() => prepareCommand('/s', 'studio-dev', 'gradle-libs', false, { projectDir: app }), /gradlew がありません/);
  fs.writeFileSync(path.join(app, 'gradlew'), '');
  assert.deepEqual(prepareCommand('/s', 'studio-dev', 'gradle-libs', false, { projectDir: app }).env, { REUSE: '1', SHARE_PROJECT: app });
  assert.throws(() => prepareCommand('/s', 'studio-gui-base', 'swift-clt', false), /元の VM/);
  assert.throws(() => prepareCommand('/s', 'x', 'swift-xcode', false, { xcodePath: () => '/Library/Developer/CommandLineTools' }), /Xcode が選ばれていません/);
  const w = planRequest(['wait', 'tests', '300']);
  assert.equal(w.kind, 'ssh');
  assert.match((w as { cmd: string }).cmd, /kill -0[\s\S]*300[\s\S]*tail -n 40 ~\/logs\/tests\.log/);
});

test('the concierge gets the person\'s standing instructions', async () => {
  const root = tmp('chat-');
  saveInstructions(root, '返事は必ず丁寧語で');
  const p = createProject(root, { name: 'hello', spec: 'Print hello.', criteria: CRIT, options: {} });
  appendChat(p.runsRoot, { at: '2026-12-19T10:00:00Z', from: 'person', text: 'やあ' });
  const calls: Parameters<typeof fakeLaunch>[1] = [];
  await answerChat({ runsRoot: p.runsRoot, model: 'm', launch: fakeLaunch({}, calls) });
  assert.match(calls[0]!.prompt, /返事は必ず丁寧語で/);
});

test('import: relative links in a copied folder stay relative, inside the copy', async () => {
  const home = tmp('home-');
  const root = path.join(home, 'Prototype', 'projects'); fs.mkdirSync(root, { recursive: true });
  const src = path.join(home, 'Projects', 'Linked'); fs.mkdirSync(path.join(src, 'v1'), { recursive: true });
  fs.writeFileSync(path.join(src, 'v1', 'a.txt'), 'a'); fs.symlinkSync('v1', path.join(src, 'current'));
  const r = await importFolder(root, { name: 'linked', source: src });
  assert.equal(fs.readlinkSync(path.join(r.project.workdir, 'current')), 'v1');
  assert.equal(git(r.project.workdir, 'show', 'HEAD:current'), 'v1');
});

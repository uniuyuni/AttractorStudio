import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkAnswerKey, fixQuestions, fixRequest, parseFindings, parseVerdicts, scoreFindings } from '../src/inspect.ts';
import { createLoop, handoffFile, loadState, runLoop, type LoopDeps, type RoleCall, type RoleResult } from '../src/loop.ts';
import { DEFAULT_LIMITS } from '../src/judge.ts';
import { parseQuestions, renderAnswers } from '../src/questions.ts';
import type { RunRecord } from '../src/record.ts';
import { openRunDir } from '../src/runDir.ts';
import { prepareFix } from '../src/fixFromInspection.ts';
import { readCriteria } from '../src/criteria.ts';
import { defaultOptions, fixArgs } from '../src/projects.ts';
import { STATUS_MARK } from '../src/handoff.ts';
import { auditorPrompt } from '../src/prompts.ts';

const REPORT = `Some notes first.

## Findings
### F1. The loading spinner never stops after a failed git status
- Severity: major
- Where: Sources/Git/GitService.swift:212
- What happens: git status fails -> isLoading stays true (expected: false)
- Evidence: wrote .studio-tmp/t.swift; it prints "isLoading=true" after the error
- Confidence: high

### F2. Two different path normalisations
- **Severity:** minor
- **Where:** Sources/Transfer/TransferPlan.swift:40
- **What happens:** one trims the trailing slash, the other does not
- **Evidence:** read both
  and compared them
- **Confidence:** medium

## Suspicions
- None.
`;

test('parseFindings: fields, bold labels, multi-line evidence; "None." gives none', () => {
  const f = parseFindings(REPORT);
  assert.equal(f.length, 2);
  assert.deepEqual([f[0]!.id, f[0]!.severity, f[0]!.where, f[0]!.confidence], ['F1', 'major', 'Sources/Git/GitService.swift:212', 'high']);
  assert.match(f[0]!.what, /isLoading stays true/);
  assert.equal(f[1]!.severity, 'minor');
  assert.match(f[1]!.evidence, /read both\s+and compared them/);
  assert.deepEqual(parseFindings('## Findings\nNone.\n\n## Suspicions\n- x'), []);
  assert.deepEqual(parseFindings('no section'), []);
});

test('parseVerdicts: the JSON block; unknown ids, bad verdicts, doubles and missing ones are reported', () => {
  const r = parseVerdicts('```json\n{"verdicts":[{"id":"F1","verdict":"confirmed","severity":"major","note":"ran it"},{"id":"F9","verdict":"confirmed"},{"id":"F1","verdict":"not-a-problem"},{"id":"F2","verdict":"maybe"}]}\n```', ['F1', 'F2']);
  assert.deepEqual(r.verdicts.map((v) => [v.id, v.verdict]), [['F1', 'confirmed']]);
  assert.equal(r.problems.length, 4); // F9 unknown, F1 twice, F2 bad verdict, F2 none
  assert.match(parseVerdicts('not json', ['F1']).problems[0]!, /not valid JSON/);
});

test('score: a finding matches a known problem by file and word; the rest are missed or false alarms', () => {
  const f = parseFindings(REPORT);
  const v = parseVerdicts('{"verdicts":[{"id":"F1","verdict":"confirmed","note":"x"},{"id":"F2","verdict":"not-a-problem","note":"intended"}]}', ['F1', 'F2']).verdicts;
  const key = checkAnswerKey({ schema: 1, items: [
    { id: 'K1', summary: 'spinner', files: ['Sources/Git/GitService.swift'], keywords: ['spinner', 'isLoading'] },
    { id: 'K2', summary: 'leak', files: ['WorkspaceStore.swift'], keywords: ['leak'] },
  ] });
  const s = scoreFindings(f, v, key);
  assert.deepEqual(s.found, [{ expect: 'K1', finding: 'F1', confirmed: true }]);
  assert.deepEqual(s.missed, ['K2']);
  assert.deepEqual([s.findings, s.confirmed, s.falseAlarms, s.unchecked], [2, 1, 1, 0]);
  assert.throws(() => checkAnswerKey({ schema: 1, items: [{ id: 'K', files: [], keywords: ['x'] }] }), /files/);
});

test('fix cards: only confirmed findings; the person\'s "直す" choices become the quick-fix request', () => {
  const f = parseFindings(REPORT);
  const v = parseVerdicts('{"verdicts":[{"id":"F1","verdict":"confirmed","note":"reproduced"},{"id":"F2","verdict":"confirmed","note":"seen"}]}', ['F1', 'F2']).verdicts;
  const q = fixQuestions(f, v);
  const qs = parseQuestions(q);
  assert.equal(qs.length, 2);
  assert.deepEqual(qs[0]!.options.map((o) => o.label), ['直す', '直さない', 'あとで判断する']);
  assert.equal(qs[0]!.options[0]!.chosen, true);
  const answers = renderAnswers(qs, [{ id: 'Q1', choice: 0 }, { id: 'Q2', choice: 1 }]);
  const req = fixRequest(f, v, answers);
  assert.match(req, /F1\. The loading spinner/);
  assert.doesNotMatch(req, /F2\./);
  assert.equal(fixRequest(f, v, renderAnswers(qs, [{ id: 'Q1', choice: 2 }, { id: 'Q2', choice: 1 }])), '');
});

function rec(c: RoleCall, cost: number): RunRecord {
  return {
    schema: 1, role: c.role, runId: 'rid', round: 1, cli: 'fake', cliVersion: null, models: [], authMode: 'subscription', authSource: null,
    durationMs: 1000, turns: 3, tokens: { input: 1, output: 2, cacheRead: 3, cacheCreation: 4 }, costUsd: cost, costBasis: 'list', endReason: 'completed',
    isError: false, toolCalls: 1, outsideAttempts: [], escapes: [], deniedOps: [], secretScan: { workdir: [], log: [], clean: true }, parseWarnings: 0, allowedRead: [],
  };
}

test('inspect run: inspector and verifier work in copies, the work folder is untouched, the person picks fixes, a resume finishes', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-insp-'));
  const workdir = path.join(root, 'work'); fs.mkdirSync(workdir);
  fs.writeFileSync(path.join(workdir, 'app.swift'), 'let x = 1\n');
  fs.writeFileSync(path.join(root, 'scope.md'), 'Look at the git service.');
  const dir = openRunDir(path.join(root, 'work-studio-runs'), 'rid');
  createLoop({
    dir, specFile: path.join(import.meta.dirname, '..', 'trials', 'inspect', 'spec.md'), criteriaFile: path.join(import.meta.dirname, '..', 'trials', 'inspect', 'criteria.json'),
    requestFile: path.join(root, 'scope.md'), now: 't0',
    config: { workdir, snapshotsRoot: path.join(root, 'snaps'), limits: { ...DEFAULT_LIMITS, maxCostUsd: 5 }, roleTimeoutMs: 1000,
      build: { model: 'b', auth: 'subscription' }, audit: { model: 'a', auth: 'subscription' }, cli: 'fake', council: { off: true }, playbook: 'inspect', learn: false },
  });
  fs.writeFileSync(path.join(dir.root, 'loop', 'expect.json'), JSON.stringify({ schema: 1, items: [{ id: 'K1', summary: 's', files: ['GitService.swift'], keywords: ['spinner'] }] }));
  const calls: RoleCall[] = [];
  const deps: LoopDeps = {
    now: () => 'tN', log: () => {},
    async runRole(c): Promise<RoleResult> {
      calls.push(c);
      assert.ok(path.relative(workdir, c.workdir).startsWith('..'), 'roles work in copies');
      assert.ok(fs.existsSync(path.join(c.workdir, 'app.swift')), 'the copy holds the project');
      fs.writeFileSync(path.join(c.workdir, 'app.swift'), 'changed by a role\n'); // must not reach the work folder
      if (c.role === 'inspect') {
        assert.match(c.prompt, /Look at the git service/);
        return { status: 'done', record: rec(c, 0.8), recordPath: '/r/1-inspect.json', reportText: REPORT };
      }
      assert.equal(c.role, 'verify');
      assert.doesNotMatch(c.prompt, /Some notes first/, 'the verifier sees the findings, not the rest of the report');
      assert.doesNotMatch(c.prompt, /K1|keywords/, 'no role sees the answer key');
      return { status: 'done', record: rec(c, 0.4), recordPath: '/r/2-verify.json', reportText: '```json\n{"verdicts":[{"id":"F1","verdict":"confirmed","note":"ran it"},{"id":"F2","verdict":"not-reproduced","note":"same output"}]}\n```' };
    },
  };
  let { state } = await runLoop(dir, deps);
  assert.deepEqual(calls.map((c) => c.role), ['inspect', 'verify']);
  assert.equal(fs.readFileSync(path.join(workdir, 'app.swift'), 'utf8'), 'let x = 1\n');
  assert.equal(state.final, null);
  assert.equal(state.waiting?.key, 'r1-a1-fix');
  assert.equal(parseQuestions(state.waiting!.questions).length, 1, 'only the confirmed finding is offered');
  const ins = JSON.parse(fs.readFileSync(path.join(dir.root, 'loop', 'inspection.json'), 'utf8'));
  assert.deepEqual([ins.score.found.length, ins.score.falseAlarms], [1, 1]);
  assert.match(fs.readFileSync(path.join(dir.root, 'loop', 'INSPECTION.md'), 'utf8'), /既知の問題 1 件のうち 1 件/);
  // The person answers in the GUI (the answers file), and the run resumes without paying again.
  const qs = parseQuestions(state.waiting!.questions);
  fs.mkdirSync(path.join(dir.root, 'loop', 'answers'), { recursive: true });
  fs.writeFileSync(path.join(dir.root, 'loop', 'answers', 'r1-a1-fix.md'), renderAnswers(qs, [{ id: 'Q1', choice: 0 }]));
  ({ state } = await runLoop(dir, deps));
  assert.equal(calls.length, 2, 'finished roles are reused');
  assert.equal(state.final?.kind, 'done');
  assert.match(state.final!.detail, /1 confirmed.*found 1\/1/);
  assert.match(fs.readFileSync(path.join(dir.root, 'loop', 'fix-request.md'), 'utf8'), /F1\./);
  assert.ok(Math.abs(loadState(dir)!.costUsd - 1.2) < 1e-9);
  // The chosen findings become a quick fix: request, a spec that says "only these", and one criterion per finding.
  const plan = prepareFix(dir.root);
  assert.equal(plan.runId, 'rid-fix');
  assert.deepEqual(plan.chosen, ['F1']);
  assert.equal(plan.baseCommit, loadState(dir)!.attempts[0]!.baseCommit);
  assert.match(fs.readFileSync(plan.request, 'utf8'), /F1\. The loading spinner/);
  assert.match(fs.readFileSync(plan.spec, 'utf8'), /Fix exactly the findings in the request/);
  const crit = readCriteria(plan.criteria);
  assert.deepEqual(crit.items.map((i) => [i.id, i.required]), [['F1', true], ['T1', true], ['S1', true], ['R1', true]]);
  const p = { schema: 1 as const, name: 'work', createdAt: 't', workdir, runsRoot: path.join(root, 'work-studio-runs'), options: { ...defaultOptions(), playbook: 'inspect' as const, toolkits: ['swift'] } };
  const args = fixArgs(p, plan, 6);
  assert.deepEqual(args.slice(0, 3), ['loop', '--playbook', 'quick-fix']);
  for (const [k, v] of [['--id', 'rid-fix'], ['--request', plan.request], ['--spec', plan.spec], ['--criteria', plan.criteria], ['--max-cost', '6'], ['--toolkit', 'swift'], ['--workdir', workdir]]) assert.equal(args[args.indexOf(k!) + 1], v);
});

test('prepareFix refuses an inspection that is not finished or where nothing was chosen', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-fix-'));
  fs.mkdirSync(path.join(root, 'loop'), { recursive: true });
  const st = { config: { playbook: 'inspect' }, final: null, attempts: [{ baseCommit: 'abc' }] };
  fs.writeFileSync(path.join(root, 'loop', 'state.json'), JSON.stringify(st));
  assert.throws(() => prepareFix(root), /not finished/);
  fs.writeFileSync(path.join(root, 'loop', 'state.json'), JSON.stringify({ ...st, final: { kind: 'done' } }));
  fs.writeFileSync(path.join(root, 'loop', 'inspection.json'), JSON.stringify({ findings: parseFindings(REPORT), verdicts: [] }));
  assert.throws(() => prepareFix(root), /no finding was chosen/);
});

test('the hand-over note never overwrites a project\'s own STATUS.md', () => {
  const wd = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-handoff-'));
  assert.equal(handoffFile(wd), path.join(wd, 'STATUS.md'));
  fs.writeFileSync(path.join(wd, 'STATUS.md'), STATUS_MARK + '。…\n');
  assert.equal(handoffFile(wd), path.join(wd, 'STATUS.md'), 'our own note is rewritten');
  fs.writeFileSync(path.join(wd, 'STATUS.md'), '# STATUS\nthe project\'s own\n');
  assert.equal(handoffFile(wd), path.join(wd, 'STUDIO-STATUS.md'));
});

test('inspect run: a project that is already a git repo gets no commit, and its own STATUS.md stays', async () => {
  const { execFileSync } = await import('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-insp2-'));
  const workdir = path.join(root, 'work'); fs.mkdirSync(workdir);
  fs.writeFileSync(path.join(workdir, 'app.swift'), 'let x = 1\n');
  fs.writeFileSync(path.join(workdir, 'STATUS.md'), 'the project\'s own status\n');
  const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@y', ...a], { cwd: workdir, encoding: 'utf8' }).trim();
  g('init', '-q'); g('add', '-A'); g('commit', '-qm', 'snapshot');
  const head = g('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(root, 'scope.md'), 'Look at the git service.');
  const dir = openRunDir(path.join(root, 'work-studio-runs'), 'rid');
  createLoop({
    dir, specFile: path.join(import.meta.dirname, '..', 'trials', 'inspect', 'spec.md'), criteriaFile: path.join(import.meta.dirname, '..', 'trials', 'inspect', 'criteria.json'),
    requestFile: path.join(root, 'scope.md'), now: 't0',
    config: { workdir, snapshotsRoot: path.join(root, 'snaps'), limits: { ...DEFAULT_LIMITS, maxCostUsd: 5 }, roleTimeoutMs: 1000,
      build: { model: 'b', auth: 'subscription' }, audit: { model: 'a', auth: 'subscription' }, cli: 'fake', council: { off: true }, playbook: 'inspect', learn: false },
  });
  const deps: LoopDeps = {
    now: () => 'tN', log: () => {},
    async runRole(c): Promise<RoleResult> {
      return c.role === 'inspect'
        ? { status: 'done', record: rec(c, 0.8), recordPath: '/r/1.json', reportText: REPORT }
        : { status: 'done', record: rec(c, 0.4), recordPath: '/r/2.json', reportText: '```json\n{"verdicts":[{"id":"F1","verdict":"confirmed","note":"ran it"}]}\n```' };
    },
  };
  await runLoop(dir, deps);
  assert.equal(g('rev-parse', 'HEAD'), head);
  assert.equal(fs.readFileSync(path.join(workdir, 'STATUS.md'), 'utf8'), 'the project\'s own status\n');
  assert.ok(fs.existsSync(path.join(dir.root, 'STATUS.md')), 'the hand-over note goes to the records folder');
});

test('a Japanese title and 説明 reach the fix card, with the severity in Japanese', () => {
  const rep = '## Findings\n### F1. ペインが git を起動し続ける\n- 説明: Git の状態が取れないフォルダを開くと、描き直しのたびに git が動き続けます。\n- Severity: major\n- Where: Sources/Git/GitService.swift:40\n- What happens: status fails -> retried on every redraw\n- Evidence: test printed 31 launches\n- Confidence: high\n\n## Suspicions\n- None.\n';
  const f = parseFindings(rep);
  assert.match(f[0]!.plain, /描き直しのたびに/);
  assert.equal(f[0]!.severity, 'major');
  const v = parseVerdicts('{"verdicts":[{"id":"F1","verdict":"confirmed","note":"再現した"}]}', ['F1']).verdicts;
  const qs = parseQuestions(fixQuestions(f, v));
  assert.match(qs[0]!.text, /F1（中）ペインが git を起動し続ける/);
  assert.match(qs[0]!.detail ?? '', /描き直しのたびに/);
  assert.match(fixRequest(f, v, renderAnswers(qs, [{ id: 'Q1', choice: 0 }])), /F1\. ペインが/);
});

test('a fix run\'s auditor is told about the starting version in .base/', () => {
  const crit = readCriteria(path.join(import.meta.dirname, '..', 'trials', 'inspect', 'criteria.json'));
  assert.match(auditorPrompt({ spec: 'S', criteria: crit, round: 1, prevAudit: null, hasBase: true }), /`\.base\/`/);
  assert.doesNotMatch(auditorPrompt({ spec: 'S', criteria: crit, round: 1, prevAudit: null }), /\.base\//);
});

test('a fix is asked what it makes grow: the inspector guesses the cost, the fix run checks it at a realistic size, a review comes along', async () => {
  const { parseFindings, renderFindings } = await import('../src/inspect.ts');
  const { fixCriteria, FIX_SPEC } = await import('../src/fixFromInspection.ts');
  const { fixArgs } = await import('../src/projects.ts');
  const md = '## Findings\n### F1. バッジが最初のリポジトリにしか出ない\n- 説明: 複数のリポジトリ。\n- Severity: major\n- Where: a.swift:1\n- What happens: x -> y\n- Evidence: e\n- Confidence: high\n- Cost of fixing: one git process per repository, all at once\n\n## Suspicions\nNone.';
  const [f] = parseFindings(md);
  assert.equal(f!.cost, 'one git process per repository, all at once');
  assert.equal(f!.confidence, 'high'); // the new field does not swallow the one before it
  assert.match(renderFindings([f!]), /Cost of fixing \(inspector's guess\): one git process/);
  const r1 = fixCriteria([f!]).items.find((i) => i.id === 'R1')!;
  assert.ok(r1.required); assert.match(r1.how, /CPU cores/); assert.match(r1.how, /start the app in the VM/);
  assert.match(FIX_SPEC, /never only at the size in the finding's example/);
  const p = { name: 'x', workdir: '/w', runsRoot: '/r', options: { coderModel: '', auditModel: '', allowRead: [], requireCmds: [], toolkits: [], vm: '', vmNote: '' } } as any;
  assert.ok(fixArgs(p, { runId: 'x-1-fix', request: 'q', spec: 's', criteria: 'c' }, 5).includes('--code-review'));
});

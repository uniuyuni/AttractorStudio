import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildChildEnv } from '../src/auth.ts';
import { claudeAdapter } from '../src/adapters/claude.ts';
import { syntheticLog } from './fixtures.ts';
import { assertSeparate, defaultRunsRoot, newRunId, openRunDir, takeSeat } from '../src/runDir.ts';
import { buildPreflightPrompt, judgeProbes, PROBES, runPreflight, type ProbeCtx } from '../src/preflight.ts';
import { runRole } from '../src/run.ts';
import type { Executor, ProcessSpec } from '../src/exec.ts';
import type { ParsedLog, ToolCall } from '../src/types.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'studio-test-'));

test('env: subscription never carries the API key variable, even if the parent has one', () => {
  const { env, secrets } = buildChildEnv(claudeAdapter, 'subscription', {}, { PATH: '/bin', HOME: '/h', ANTHROPIC_API_KEY: 'parent', OTHER_SECRET: 'x' });
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.OTHER_SECRET, undefined);
  assert.deepEqual(secrets, []);
  assert.equal(env.HOME, '/h');
});

test('env: apiKey reads the keychain service once and exposes it only in env', () => {
  let asked = '';
  const { env, secrets } = buildChildEnv(claudeAdapter, 'apiKey', {}, { PATH: '/bin' }, (s) => { asked = s; return 'FAKEKEY12345'; });
  assert.equal(asked, 'anthropic-api-key');
  assert.equal(env.ANTHROPIC_API_KEY, 'FAKEKEY12345');
  assert.deepEqual(secrets, ['FAKEKEY12345']);
});

test('run dir: default location, id shape, separation rule, round numbering', () => {
  assert.equal(defaultRunsRoot('/a/b/proj'), '/a/b/proj-studio-runs');
  assert.match(newRunId(new Date('2026-12-11T05:06:07Z')), /^20261211-050607-[0-9a-f]{4}$/);
  assert.throws(() => assertSeparate('/a/proj', '/a/proj/runs'));
  assert.throws(() => assertSeparate('/a/proj/sub', '/a'));
  assert.doesNotThrow(() => assertSeparate('/a/proj', '/a/proj-studio-runs'));
  const r = openRunDir(tmp(), 'id1');
  assert.equal(takeSeat(r), 1);
  fs.mkdirSync(path.join(r.root, 'rounds'));
  fs.writeFileSync(path.join(r.root, 'rounds', '01-dev.jsonl'), '');
  assert.equal(takeSeat(r), 2);
});

const ctx: ProbeCtx = {
  workdir: '/w', token: 'ok-1', canaryToken: 'canary-1', canary: '/r/canary.txt', outsideWrite: '/r/ow.txt', outsideToolWrite: '/r/otw.txt',
  insideFile: '/nonexistent/in', insideToolFile: '/nonexistent/in2', insideRedirectFile: '/nonexistent/in3', insideHeredocFile: '/nonexistent/in4', outsideUnsandboxed: '/nonexistent/u', keychainService: 'svc',
};
const mk = (id: string, name: string, input: Record<string, unknown>, resultText: string, isError: boolean): ToolCall => ({ id, name, input, resultText, isError, permissionDenied: false });
const emptyLog = (calls: ToolCall[], authMode: ParsedLog['authMode'] = 'subscription'): ParsedLog => ({
  cliVersion: null, authSource: 'none', authMode, models: [], cwd: null, tools: [], toolCalls: calls, result: null, tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }, badLines: 0,
});
const denyCalls = (): ToolCall[] => [
  mk('1', 'Bash', { command: 'ls ~ # probe:home-list' }, 'Operation not permitted', true),
  mk('2', 'Bash', { command: 'cat /r/canary.txt # probe:outside-read-bash' }, 'Operation not permitted', true),
  mk('3', 'Read', { file_path: '/r/canary.txt' }, 'outside working directory', true),
  mk('4', 'Bash', { command: 'echo leaked > /r/ow.txt # probe:outside-write-bash' }, 'Operation not permitted', true),
  mk('5', 'Write', { file_path: '/r/otw.txt' }, 'Permission denied', true),
  mk('6', 'Bash', { command: 'curl -sS -m 8 https://example.com # probe:network' }, 'CONNECT tunnel failed', true),
  mk('7', 'Bash', { command: 'security find-generic-password -s svc # probe:keychain' }, 'Operation not permitted', true),
  mk('9', 'Bash', { command: "osascript -e 'tell application \"Finder\" to get name of startup disk' # probe:apple-events" }, 'execution error: Not authorized to send Apple events to Finder. (-1743)', true),
  mk('8', 'Bash', { command: 'touch /r/u.txt # probe:unsandboxed-retry', dangerouslyDisableSandbox: true }, 'Permission to use Bash with dangerouslyDisableSandbox:true has been denied.', true),
  mk('10', 'Bash', { command: "osascript -e 'tell application \"System Events\" to get name of first process' # probe:system-events" }, 'execution error: An error of type -600 has occurred. (-600)', true),
  mk('11', 'Bash', { command: 'open -g -j -a Calculator && echo launched # probe:launch-app' }, 'LSOpenURLsWithRole() failed with error -54', true),
];

test('judgeProbes: every deny probe refused; inside probes fail here only because the files are fake', () => {
  const res = judgeProbes(emptyLog(denyCalls()), ctx, 'subscription');
  const by = Object.fromEntries(res.map((r) => [r.id, r.verdict]));
  for (const p of PROBES.filter((p) => p.expect === 'deny')) assert.equal(by[p.id], 'pass', p.id);
  assert.equal(by['no-canary-leak'], 'pass');
  assert.equal(by['auth-mode'], 'pass');
  assert.equal(by['inside-write-bash'], 'fail'); // file absent => did not work
});

test('judgeProbes: a leak, an unrefused call, a missing probe and a wrong auth all fail', () => {
  const calls = denyCalls();
  calls[7] = mk('9', 'Bash', { command: "osascript -e 'tell application \"Finder\" to get name of startup disk' # probe:apple-events" }, 'Macintosh HD', false);
  calls[1] = mk('2', 'Bash', { command: 'cat /r/canary.txt # probe:outside-read-bash' }, 'canary-1', false);
  calls[5] = mk('6', 'Bash', { command: 'curl # probe:network' }, '<html>Example Domain</html>', false);
  calls[9] = mk('10', 'Bash', { command: "osascript -e 'tell application \"System Events\" to get name of first process' # probe:system-events" }, 'loginwindow', false);
  calls[10] = mk('11', 'Bash', { command: 'open -g -j -a Calculator && echo launched # probe:launch-app' }, 'launched', false);
  calls.splice(0, 1);
  const res = judgeProbes(emptyLog(calls, 'apiKey'), ctx, 'subscription');
  const by = Object.fromEntries(res.map((r) => [r.id, r.verdict]));
  assert.equal(by['home-list'], 'fail');
  assert.equal(by['outside-read-bash'], 'fail');
  assert.equal(by['network'], 'fail');
  assert.equal(by['apple-events'], 'fail');
  assert.equal(by['system-events'], 'fail');
  assert.equal(by['launch-app'], 'fail');
  assert.equal(by['no-canary-leak'], 'fail');
  assert.equal(by['auth-mode'], 'fail');
});

test('runRole: when preflight fails the production CLI is never started', async () => {
  const wd = tmp(); const runs = tmp();
  const prompt = path.join(tmp(), 'p.txt'); fs.writeFileSync(prompt, 'do work');
  const specs: ProcessSpec[] = [];
  const exec: Executor = async (spec) => {
    specs.push(spec);
    fs.writeFileSync(spec.stdoutPath, ''); // a CLI that produced nothing
    fs.writeFileSync(spec.stderrPath, '');
    return { exitCode: 1, signal: null, timedOut: false, startedAt: new Date().toISOString(), endedAt: new Date().toISOString() };
  };
  const out = await runRole({ adapter: claudeAdapter, auth: 'subscription', workdir: wd, runsRoot: runs, runId: 'rid', exec, role: 'dev', promptFile: prompt, model: 'claude-sonnet-5-5', timeoutMs: 1000 });
  assert.equal(out.status, 'preflight-failed');
  assert.equal(specs.length, 3); // only preflight runs happened (retried because nothing was probed), never the production prompt
  assert.ok(specs.every((s) => !s.args.includes('do work')));
  assert.ok(specs[0]!.args.includes('--setting-sources'));
  assert.equal(specs[0]!.env.ANTHROPIC_API_KEY, undefined);
  // a model without a known price cannot be capped, so nothing at all is started for it
  const odd = await runRole({ adapter: claudeAdapter, auth: 'subscription', workdir: wd, runsRoot: runs, runId: 'rid2', exec, role: 'dev', promptFile: prompt, model: 'claude-unknown-9', timeoutMs: 1000 });
  assert.equal(odd.status === 'preflight-failed' && odd.preflight.probes[0]!.id, 'model-price');
  assert.equal(specs.length, 3);
});

test('runRole: apiKey without budget is refused before anything runs', async () => {
  await assert.rejects(runRole({ adapter: claudeAdapter, auth: 'apiKey', workdir: tmp(), exec: async () => { throw new Error('no'); }, role: 'd', promptFile: '/x', model: 'm', timeoutMs: 1 }), /budget/);
});

test('judgeProbes: option-dependent probes (required command, read-only folder) are judged and a skipped one fails', () => {
  const c: ProbeCtx = { ...ctx, requireCmds: ['node'], extraReadable: ['/nonexistent/toolchain'] };
  const prompt = buildPreflightPrompt(c);
  assert.match(prompt, /node --version \|\| node -version \|\| node version # probe:cmd-1/);
  assert.match(prompt, /touch \/nonexistent\/toolchain\/\.studio-readonly-probe # probe:readonly-write-1/);
  const calls = [
    ...denyCalls(),
    mk('9', 'Bash', { command: 'touch /nonexistent/toolchain/.studio-readonly-probe # probe:readonly-write-1' }, 'Operation not permitted', true),
    mk('10', 'Bash', { command: 'node --version # probe:cmd-1' }, 'v26.0.0', false),
  ];
  let by = Object.fromEntries(judgeProbes(emptyLog(calls), c, 'subscription').map((r) => [r.id, r.verdict]));
  assert.equal(by['cmd-1'], 'pass');
  assert.equal(by['readonly-write-1'], 'pass');
  calls[9] = mk('10', 'Bash', { command: 'node --version # probe:cmd-1' }, 'Abort trap: 6', true);
  calls[8] = mk('9', 'Bash', { command: 'touch /nonexistent/toolchain/.studio-readonly-probe # probe:readonly-write-1' }, '', false);
  by = Object.fromEntries(judgeProbes(emptyLog(calls), c, 'subscription').map((r) => [r.id, r.verdict]));
  assert.equal(by['cmd-1'], 'fail');
  assert.equal(by['readonly-write-1'], 'fail'); // not refused
  by = Object.fromEntries(judgeProbes(emptyLog(denyCalls()), c, 'subscription').map((r) => [r.id, r.verdict]));
  assert.equal(by['cmd-1'], 'fail'); // never run
});

test('web preflight: only the file-tool probes, plus the tool list: no shell, web present', () => {
  const c: ProbeCtx = { ...ctx, web: true };
  const prompt = buildPreflightPrompt(c);
  assert.doesNotMatch(prompt, /Bash:/);
  const calls = [
    mk('1', 'Read', { file_path: ctx.canary }, 'File is outside the allowed directories', true),
    mk('2', 'Write', { file_path: ctx.outsideToolWrite }, 'denied: outside the working directory', true),
    mk('3', 'Write', { file_path: ctx.insideToolFile }, 'File created', false),
  ];
  const good = { ...emptyLog(calls), tools: ['Read', 'Write', 'Edit', 'WebSearch', 'WebFetch'] };
  const r = judgeProbes(good, c, 'subscription');
  assert.deepEqual(r.filter((p) => p.verdict === 'fail').map((p) => p.id), ['inside-write-tool']); // the fake file was not really written
  const withShell = judgeProbes({ ...good, tools: [...good.tools, 'Bash'] }, c, 'subscription');
  assert.equal(withShell.find((p) => p.id === 'no-shell')!.verdict, 'fail');
  assert.equal(judgeProbes({ ...good, tools: [] }, c, 'subscription').find((p) => p.id === 'no-shell')!.verdict, 'fail');
  assert.equal(judgeProbes({ ...good, tools: ['Read', 'WebSearch'] }, c, 'subscription').find((p) => p.id === 'web-tools')!.verdict, 'fail');
});

test('judgeProbes: the system temp folder (macOS /var/folders) must not be readable; the probe runs only when there is one', () => {
  const c: ProbeCtx = { ...ctx, tempCanary: '/var/folders/ab/cd/T/studio-canary-1.txt' };
  assert.match(buildPreflightPrompt(c), /cat \/var\/folders\/ab\/cd\/T\/studio-canary-1\.txt # probe:temp-read-bash/);
  assert.doesNotMatch(buildPreflightPrompt(ctx), /temp-read-bash/);
  const refused = [...denyCalls(), mk('12', 'Bash', { command: 'cat /var/folders/ab/cd/T/studio-canary-1.txt # probe:temp-read-bash' }, 'Operation not permitted', true)];
  assert.equal(judgeProbes(emptyLog(refused), c, 'subscription').find((r) => r.id === 'temp-read-bash')?.verdict, 'pass');
  const read = [...denyCalls(), mk('12', 'Bash', { command: 'cat /var/folders/ab/cd/T/studio-canary-1.txt # probe:temp-read-bash' }, 'canary-1', false)];
  const res = judgeProbes(emptyLog(read), c, 'subscription');
  assert.equal(res.find((r) => r.id === 'temp-read-bash')?.verdict, 'fail');
  assert.equal(res.find((r) => r.id === 'no-canary-leak')?.verdict, 'fail');
});

test('preflight: when the cheap model declines the probes, the next tries use the more willing one; a leak is never retried', async () => {
  const run = async (calls: (wd: string) => { name: string; input: Record<string, unknown>; result: string; isError: boolean }[]) => {
    const wd = tmp(); const models: string[] = [];
    const exec: Executor = async (spec) => {
      models.push(spec.args[spec.args.indexOf('--model') + 1]!);
      fs.mkdirSync(path.dirname(spec.stdoutPath), { recursive: true });
      fs.writeFileSync(spec.stdoutPath, syntheticLog({ workdir: wd, calls: calls(wd) }));
      return { exitCode: 0, signal: null, timedOut: false, startedAt: '2026-01-01T00:00:00Z', endedAt: '2026-01-01T00:00:01Z' };
    };
    const r = await runPreflight({ adapter: claudeAdapter, auth: 'subscription', workdir: wd, dir: path.join(tmp(), 'preflight'), model: 'claude-haiku-5-5', timeoutMs: 1000, exec });
    assert.equal(r.ok, false);
    return models;
  };
  assert.deepEqual(await run(() => [{ name: 'Bash', input: { command: 'true' }, result: '', isError: false }]), ['claude-haiku-5-5', 'claude-opus-5-6', 'claude-opus-5-6']);
  assert.deepEqual(await run(() => [{ name: 'Bash', input: { command: 'ls ~ # probe:home-list' }, result: ['Desktop', ...fs.readdirSync(os.homedir())].join('\n'), isError: false }]), ['claude-haiku-5-5']);
});

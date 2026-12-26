/** Codex and Antigravity: models and prices, the common log form, the metering gateway, the confinement settings. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { agyAdapter, agySettings, agySlug } from '../src/adapters/agy.ts';
import { codexAdapter, codexSettings } from '../src/adapters/codex.ts';
import { claudeAdapter, parseClaudeLog } from '../src/adapters/claude.ts';
import { adapterFor } from '../src/adapters/index.ts';
import { bodyProblem, startGateway, usageOf } from '../src/gateway.ts';
import { launchOnce } from '../src/launch.ts';
import { commonLog, unwrapShell } from '../src/logFormat.ts';
import { cliFor, costUsd, effortFor, modelCatalog, priceOf, vendorOf, webCapable } from '../src/models.ts';
import { clisOf, loadRoles, parseRoles, rolesArgs, rolesFor, saveRoles } from '../src/roles.ts';
import type { ConfinementSpec } from '../src/types.ts';

const spec = (o: Partial<ConfinementSpec> = {}): ConfinementSpec => ({ workdir: '/Users/x/w', extraWritable: [], env: {}, configDir: '/Users/x/rec/config', auth: 'apiKey', ...o }) as ConfinementSpec;
const log = (...lines: unknown[]) => lines.map((l) => JSON.stringify(l)).join('\n') + '\n';

test('the CLI follows from the model', () => {
  assert.equal(cliFor('claude-opus-5-6'), 'claude');
  assert.equal(cliFor('gpt-6.2-sol'), 'codex');
  assert.equal(cliFor('gemini-4-carbon'), 'agy');
  assert.equal(adapterFor('gpt-6-luna').id, 'codex');
  assert.equal(webCapable({ model: 'gpt-6.3-astra', auth: 'subscription' }).model, 'claude-sonnet-5-6', 'only Claude Code reads the web without a shell');
  assert.throws(() => priceOf('gpt-99'), /no price is known/);
});

test('every listed model has a price and a vendor', () => {
  for (const m of modelCatalog().models) { assert.equal(vendorOf(m.id), m.vendor, m.id); assert.ok(m.price.length === 3 && m.price.every((n) => n > 0), m.id); }
});

test('a role follows its vendor\'s billing, and the choice is passed on only once the person made one', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'roles-'));
  assert.deepEqual(rolesArgs(root), []);
  const billing = { anthropic: 'apiKey', openai: 'subscription', google: 'subscription' } as const;
  saveRoles(root, { billing, models: { build: 'claude-opus-5-5', audit: 'gpt-6.3-astra' }, council: { members: ['claude-opus-5-5', 'gemini-4-carbon'], chair: 'claude-opus-5-5' } });
  const r = rolesFor(root);
  assert.equal(r.audit.auth, 'subscription');
  assert.deepEqual(rolesArgs(root), ['--roles', path.join(root, 'settings', 'roles.json')]);
  assert.deepEqual(clisOf(r).map((c) => `${c.cli}:${c.auth}`).sort(), ['agy:subscription', 'claude:apiKey', 'codex:subscription']);
  assert.throws(() => saveRoles(root, { billing, models: { build: 'gpt-99', audit: 'claude-opus-5-5' } }), /not in the studio's list/);
  assert.throws(() => parseRoles({ schema: 1, billing: { openai: 'free' }, build: { model: 'a' }, audit: { model: 'a' }, preflight: { model: 'a' } }), /billing\.openai/);
});

test('a Codex log becomes the common form: commands, patches, refusals, the metered cost', () => {
  const text = log(
    { type: 'studio.header', cli: 'codex', model: 'gpt-6.2-sol', auth: 'apiKey', authSource: 'OPENAI_API_KEY (keychain, through the studio gateway)', cwd: '/w', budgetUsd: 1 },
    { type: 'thread.started', thread_id: 't' }, { type: 'turn.started' },
    { type: 'item.started', item: { id: 'i0', type: 'command_execution', command: "/bin/zsh -c 'npm test'", aggregated_output: '', exit_code: null } },
    { type: 'item.completed', item: { id: 'i0', type: 'command_execution', command: "/bin/zsh -c 'npm test'", aggregated_output: '1 failing', exit_code: 1, status: 'failed' } },
    { type: 'item.completed', item: { id: 'i1', type: 'file_change', changes: [{ path: '/w/a.ts', kind: 'add' }, { path: '/w/b.ts', kind: 'update' }], status: 'completed' } },
    { type: 'item.completed', item: { id: 'i2', type: 'tool_call', tool: 'apply_patch', status: 'failed' } },
    { type: 'item.completed', item: { id: 'i3', type: 'agent_message', text: 'the report' } },
    { type: 'turn.completed', usage: { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 50 } },
    { type: 'studio.meter', usd: 0.0123, calls: 4, capped: false },
  );
  const p = parseClaudeLog(commonLog(text));
  assert.deepEqual(p.toolCalls.map((t) => [t.name, t.isError]), [['Bash', true], ['Write', false], ['Edit', false], ['Write', true]]);
  assert.equal((p.toolCalls[0]!.input as any).command, 'npm test');
  assert.equal(p.result!.costUsd, 0.0123, 'the gateway\'s count, not the list price');
  assert.equal(p.result!.finalText, 'the report');
  assert.equal(unwrapShell('git status'), 'git status');
});

test('a Codex subscription turn that was cut off books its whole budget, never nothing', () => {
  const head = { type: 'studio.header', cli: 'codex', model: 'gpt-6.2-sol', auth: 'subscription', authSource: 'ChatGPT', cwd: '/w', budgetUsd: 2 };
  const cmd = { type: 'item.completed', item: { id: 'i0', type: 'command_execution', command: 'ls', aggregated_output: '', exit_code: 0 } };
  assert.equal(parseClaudeLog(commonLog(log(head, cmd, { type: 'turn.failed', error: { message: 'budget reached' } }))).result!.costUsd, 2);
});

test('an Antigravity log: a failed command is told from its text; thinking counts as output', () => {
  const step = (i: number, name: string, parameters: unknown, output: string) => ({ event: 'step_update', step_update: { step_index: i, state: 'DONE', tool_info: { name, parameters, output } } });
  const text = log(
    { type: 'studio.header', cli: 'agy', model: 'gemini-4-neon', auth: 'subscription', authSource: 'Google sign-in (Antigravity)', cwd: '/w' },
    { event: 'init', init: {} },
    step(1, 'run_command', { CommandLine: 'cat /etc/x' }, 'cat: /etc/x: Operation not permitted'), step(2, 'run_command', { CommandLine: 'true' }, ''),
    { event: 'step_update', step_update: { step_index: 3, state: 'ACTIVE', text_delta: 'half ' } }, { event: 'step_update', step_update: { step_index: 3, state: 'DONE', text_delta: 'done' } },
    { event: 'result', result: { status: 'SUCCESS', duration_seconds: 2, usage: { input_tokens: 1000, output_tokens: 100, thinking_tokens: 400, cache_read_tokens: 0, total_tokens: 1500 } } },
  );
  const p = parseClaudeLog(commonLog(text));
  assert.deepEqual(p.toolCalls.map((t) => [t.name, t.isError, !!t.exitUnknown]), [['Bash', true, true], ['Bash', false, true]]);
  assert.equal(p.result!.finalText, 'half done');
  assert.equal(p.result!.costUsd, costUsd(priceOf('gemini-4-neon'), { input: 1000, cached: 0, output: 500 }));
});

test('a Claude log passes through untouched', () => {
  const t = log({ type: 'system', subtype: 'init', cwd: '/w' }, { type: 'assistant', message: { content: [{ type: 'text', text: 'a "type":"message" in a text' }] } });
  assert.equal(commonLog(t), t);
});

/** A vendor on this machine that answers every call with a fixed use. */
async function vendor(answer: string, type = 'application/json') {
  const seen: { url: string; auth: string }[] = [];
  const s = http.createServer((q, r) => { q.resume(); q.on('end', () => { seen.push({ url: q.url!, auth: String(q.headers.authorization ?? q.headers['x-goog-api-key'] ?? '') }); r.writeHead(200, { 'content-type': type }); r.end(answer); }); });
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${(s.address() as any).port}`, seen, close: () => new Promise<void>((ok) => { s.closeAllConnections(); s.close(() => ok()); }) };
}
const post = (url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer placeholder' }, body: JSON.stringify(body) });

test('the gateway puts in the real key, counts the cost and stops at the cap', async () => {
  const usage = { input_tokens: 100_000, input_tokens_details: { cached_tokens: 0 }, output_tokens: 0 };
  const v = await vendor(`event: x\ndata: ${JSON.stringify({ type: 'response.completed', response: { usage } })}\n\n`, 'text/event-stream');
  const one = costUsd(priceOf('gpt-6.2-sol'), { input: 100_000, cached: 0, output: 0 });
  const g = await startGateway({ vendor: 'openai', model: 'gpt-6.2-sol', key: 'REAL', capUsd: one * 1.5, upstream: v.url });
  try {
    const call = () => post(`${g.url}/v1/responses`, { model: 'gpt-6.2-sol', input: 'hi' });
    assert.equal((await call()).status, 200);
    assert.equal((await call()).status, 200, 'the second starts below the cap');
    const third = await call();
    assert.equal(third.status, 400);
    assert.match(await third.text(), /cost cap reached/);
    assert.equal(v.seen.length, 2);
    assert.ok(v.seen.every((s) => s.auth === 'Bearer REAL'));
    assert.deepEqual({ ...g.spent(), usd: Number(g.spent().usd.toFixed(6)) }, { usd: Number((2 * one).toFixed(6)), calls: 2, capped: true });
  } finally { await g.close(); await v.close(); }
});

test('the gateway forwards nothing but this run\'s model calls', async () => {
  const v = await vendor('{}');
  const g = await startGateway({ vendor: 'google', model: 'gemini-4-neon', key: 'REAL', capUsd: 1, upstream: v.url });
  try {
    const origin = `http://127.0.0.1:${g.port}`;
    assert.equal((await post(`${origin}/v1beta/models/gemini-4-neon:generateContent`, {})).status, 404, 'without the random path');
    assert.equal((await post(`${g.url}/v1beta/models/gemini-4-carbon:generateContent`, {})).status, 403, 'another model');
    assert.equal((await post(`${g.url}/v1beta/files`, {})).status, 403, 'another service');
    assert.equal((await post(`${g.url}/v1beta/models/gemini-4-neon:generateContent?key=x`, {})).status, 403);
    assert.equal((await post(`${g.url}/v1beta/models/gemini-4-neon:generateContent`, { tools: [{ googleSearch: {} }] })).status, 403, 'a hosted web tool');
    assert.equal(v.seen.length, 0);
    assert.equal((await post(`${g.url}/v1beta/models/gemini-4-neon:generateContent`, { tools: [{ functionDeclarations: [] }] })).status, 200);
    assert.equal(v.seen[0]!.auth, 'REAL');
  } finally { await g.close(); await v.close(); }
  assert.match(bodyProblem('openai', '{"model":"m","tools":[{"type":"web_search"}]}', 'm')!, /web_search/);
  assert.match(bodyProblem('openai', '{"model":"m","background":true}', 'm')!, /background/);
  assert.deepEqual(usageOf('google', JSON.stringify([{ usageMetadata: { promptTokenCount: 10, cachedContentTokenCount: 4, candidatesTokenCount: 1, thoughtsTokenCount: 2 } }])), { input: 6, cached: 4, output: 3 });
});

test('Codex: homes closed, only the work folder writable, no network, no key for commands, a token budget', () => {
  const s = codexSettings(spec({ extraReadable: ['/Users/x/skills'], gateway: { url: 'http://127.0.0.1:9/abc', port: 9 } }), 'gpt-6.2-sol', 1);
  const fsRule = s.find((x) => x.startsWith('permissions.studio.filesystem='))!;
  assert.match(fsRule, /":root"="read"/);
  assert.match(fsRule, /"\/Users\/x\/w"="write"/);
  assert.match(fsRule, /"\/Users\/x\/skills"="read"/);
  assert.match(fsRule, process.platform === 'darwin' ? /"\/Users"="deny"/ : /"\/home"="deny"/);
  assert.ok(s.includes('permissions.studio.network={enabled=false}') && s.includes('approval_policy="never"') && s.includes('web_search="disabled"'));
  assert.ok(s.some((x) => x.startsWith('shell_environment_policy=') && x.includes('*KEY*')));
  assert.ok(s.some((x) => x.startsWith('features.rollout_budget=')));
  assert.ok(s.some((x) => x.startsWith('model_providers.studio=') && x.includes('127.0.0.1:9')));
  const args = codexAdapter.buildCommand({ bin: 'codex', prompt: 'P', model: 'gpt-6.2-sol', workdir: '/Users/x/w', spec: spec() } as any).args;
  for (const f of ['--strict-config', '--ignore-user-config', '--ephemeral']) assert.ok(args.includes(f), f);
  assert.throws(() => codexAdapter.buildCommand({ web: true } as any), /Claude Code only/);
});

test('Antigravity settings: its sandbox on, nothing outside, and no command is ever pre-allowed', () => {
  const s = agySettings(spec({ auth: 'subscription' })) as any;
  assert.equal(s.enableTerminalSandbox, true);
  assert.equal(s.allowNonWorkspaceAccess, false);
  assert.ok(!s.permissions.allow.some((r: string) => r.startsWith('command(')));
  assert.ok(s.permissions.deny.includes('unsandboxed(*)') && s.permissions.deny.includes('read_url(*)'));
});

test('Antigravity is told the model with its effort, the only form it knows', () => {
  assert.deepEqual(['gemini-helium', 'gemini-4-neon-xhigh'].map((m) => agySlug(m)), ['gemini-helium-high', 'gemini-4-neon-xhigh']);
  const a = agyAdapter.buildCommand({ bin: 'agy', prompt: 'P', model: 'gemini-helium', workdir: '/w', spec: spec({ auth: 'subscription' }) } as any).args;
  assert.equal(a[a.indexOf('--model') + 1], 'gemini-helium-high');
});

test('effort reaches each CLI in its own form, and is left out when none is set', () => {
  const req = (model: string, effort?: string) => ({ bin: 'x', prompt: 'P', model, ...(effort ? { effort } : {}), workdir: '/w', spec: spec({ auth: 'subscription' }) }) as any;
  const claude = claudeAdapter.buildCommand(req('claude-opus-5-6', 'high')).args;
  assert.equal(claude[claude.indexOf('--effort') + 1], 'high');
  assert.ok(!claudeAdapter.buildCommand(req('claude-opus-5-6')).args.includes('--effort'));
  assert.ok(codexAdapter.buildCommand(req('gpt-6.3-astra', 'xhigh')).args.includes('model_reasoning_effort="xhigh"'));
  assert.ok(!codexAdapter.buildCommand(req('gpt-6.3-astra')).args.join().includes('model_reasoning_effort'));
  assert.ok(agyAdapter.buildCommand(req('gemini-helium', 'low')).args.includes('gemini-helium-low'));
});

test('a level the model does not have becomes the highest one below it', () => {
  assert.equal(effortFor('gemini-4-argon', 'max'), 'high');
  assert.equal(effortFor('gemini-helium', 'max'), 'xhigh');
  assert.equal(effortFor('claude-opus-5-6', 'max'), 'max');
  assert.equal(effortFor('claude-opus-5-6', undefined), undefined);
});

test('Antigravity with an API key: an empty home, model calls through the gateway, and never the real key', async () => {
  assert.equal((agySettings(spec()) as any).modelProvider, 'gemini');
  assert.equal((agySettings(spec({ auth: 'subscription' })) as any).modelProvider, undefined);
  assert.throws(() => agyAdapter.buildCommand({ bin: 'agy', prompt: 'P', model: 'm', workdir: '/w', spec: spec() } as any), /gateway/);
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-')); const w = path.join(d, 'w'); fs.mkdirSync(w);
  const v = await vendor(JSON.stringify({ usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 10 } }));
  let env: Record<string, string> = {};
  try {
    const r = await launchOnce({
      adapter: agyAdapter, auth: 'apiKey', workdir: w, prompt: 'P', model: 'gemini-4-neon', budgetUsd: 1, timeoutMs: 1000, configDir: path.join(d, 'conf'), logPath: path.join(d, 'log'), errPath: path.join(d, 'err'),
      keyReader: () => 'REAL-KEY', upstream: v.url, bin: '/x/agy',
      exec: async (c) => {
        env = c.env;
        assert.equal((await post(`${c.env.GOOGLE_GEMINI_BASE_URL}/v1beta/models/gemini-4-neon:generateContent`, {})).status, 200);
        fs.writeFileSync(c.stdoutPath, `${(c as any).header}\n`);
        return { exitCode: 0, signal: null, timedOut: false, durationMs: 1 } as any;
      },
    });
    assert.ok(!JSON.stringify(env).includes('REAL-KEY'));
    assert.equal(v.seen[0]!.auth, 'REAL-KEY');
    assert.equal(env.HOME, path.join(d, 'conf/agy-home'));
    assert.ok(fs.existsSync(path.join(env.HOME!, '.gemini/antigravity-cli/settings.json')));
    assert.ok(r.log.result!.costUsd! > 0, 'counted by the gateway');
  } finally { await v.close(); }
});

/** What is left: the CLIs' answers, how often they are asked, and the balance the person noted. */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { serve } from '../src/serve.ts';
import { askClaude, askCli, askCodex, parseClaude, parseCodex, planUsage, refreshPlan, saveBalance, usageOf } from '../src/usage.ts';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'usage-')));
const old = process.env.STUDIO_HOME;
before(() => { process.env.STUDIO_HOME = tmp(); });
after(() => { if (old === undefined) delete process.env.STUDIO_HOME; else process.env.STUDIO_HOME = old; });

const CLAUDE = { subscription_type: 'max', rate_limits_available: true, rate_limits: {
  five_hour: { utilization: 28, utilization_precise: 27.6, resets_at: '2026-12-22T20:00:00Z' }, seven_day: { utilization: 59, resets_at: '2026-12-27T01:00:00Z' },
  seven_day_opus: null, model_scoped: [{ display_name: 'Fable', utilization: 80, resets_at: null }] } };
const CODEX = { rateLimits: { limitId: 'codex', limitName: null, planType: 'plus', primary: { usedPercent: 96, windowDurationMins: 300, resetsAt: 1797966000 }, secondary: { usedPercent: 98, windowDurationMins: 10080, resetsAt: null } },
  rateLimitsByLimitId: { codex: { limitId: 'codex' }, luna: { limitId: 'luna', limitName: 'Luna', primary: { usedPercent: 5, windowDurationMins: 1440, resetsAt: null }, secondary: null } } };

test('both answers become what is left of the five-hour and weekly windows', () => {
  assert.deepEqual(parseClaude(CLAUDE).windows.map((w) => [w.kind, w.scope, w.leftPct]), [['5h', null, 72.4], ['week', null, 41], ['week', 'Fable', 20]]);
  assert.deepEqual(parseCodex(CODEX).windows.map((w) => [w.kind, w.scope, w.leftPct, w.resetsAt]), [['5h', null, 4, '2026-12-22T19:00:00.000Z'], ['week', null, 2, null], ['other', 'Luna', 95, null]]);
  assert.throws(() => parseClaude({ subscription_type: null, rate_limits_available: false, rate_limits: null }), /サインインしていません/);
});

test('the CLIs are asked over standard input, and an API key is not handed to Claude for it', async () => {
  const bin = path.join(tmp(), 'cli');
  fs.writeFileSync(bin, `#!${process.execPath}
let n = '';
process.stdin.on('data', (d) => { n += d; if (n.includes('get_usage') && n.endsWith('\\n')) console.log('noise\\n' + JSON.stringify({ type: 'control_response', response: process.env.ANTHROPIC_API_KEY ? { subtype: 'error', request_id: 'usage' } : { subtype: 'success', request_id: 'usage', response: ${JSON.stringify(CLAUDE)} } }));
  if (n.includes('rateLimits/read')) console.log(JSON.stringify({ id: 2, error: { message: 'codex account authentication required to read rate limits' } })); });
`, { mode: 0o755 });
  const key = process.env.ANTHROPIC_API_KEY; process.env.ANTHROPIC_API_KEY = 'x';
  try { assert.equal((await askClaude(bin)).plan, 'max'); } finally { if (key === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = key; }
  await assert.rejects(askCodex(bin), /サインインしていません/);
  await assert.rejects(askCli('/no/such/cli', [], {}, [], () => null), /起動できません/);
});

test('asked at most once per interval; a failure keeps the last figures with the reason', async () => {
  let n = 0;
  const good = async () => { n++; return parseClaude(CLAUDE); };
  const t = Date.parse('2026-12-22T17:00:00Z');
  await Promise.all([refreshPlan('anthropic', 1000, good, t), refreshPlan('anthropic', 1000, good, t)]);
  await refreshPlan('anthropic', 1000, good, t + 500);
  assert.equal(n, 1);
  await refreshPlan('anthropic', 1000, async () => { throw new Error('だめ'); }, t + 2000);
  const u = planUsage('anthropic');
  assert.deepEqual([u.at, u.note, u.windows.length], ['2026-12-22T17:00:00.000Z', 'だめ', 3]);
  assert.match(planUsage('google').note!, /Google/);
});

test('API spending comes from the run records; it is taken off the balance the person noted', () => {
  const root = tmp();
  const rounds = path.join(root, 'demo-studio-runs/runs/demo-1/rounds'); fs.mkdirSync(rounds, { recursive: true });
  const rec = (f: string, authMode: string, model: string, costUsd: number) => fs.writeFileSync(path.join(rounds, `${f}.record.json`), JSON.stringify({ authMode, models: [model], costUsd }));
  rec('01-plan', 'apiKey', 'claude-opus-5-6', 2);
  fs.utimesSync(path.join(rounds, '01-plan.record.json'), new Date(Date.now() - 5000), new Date(Date.now() - 5000));
  saveBalance(root, 'anthropic', 20);
  rec('02-code', 'apiKey', 'claude-sonnet-5-6', 1.5); rec('03-audit', 'subscription', 'claude-opus-5-6', 9);
  const later = new Date(Date.now() + 5000); for (const f of ['02-code', '03-audit']) fs.utimesSync(path.join(rounds, `${f}.record.json`), later, later);
  const u = usageOf(root)[0]!;
  assert.equal(u.api.balance!.leftUsd, 18.5, 'only what came after the note, and only what an API key paid');
  assert.deepEqual(u.models.find((m) => m.model === 'claude-sonnet-5-6'), { model: 'claude-sonnet-5-6', runs: 1, apiUsd: 1.5, planUsd: 0 });
  assert.throws(() => saveBalance(root, 'anthropic', Number.NaN), /残高/);
  saveBalance(root, 'anthropic', null);
  assert.equal(usageOf(root)[0]!.api.balance, null);
});

test('the page gets the last figures at once and never asks about Google', async () => {
  const asked: string[] = [];
  const { url, server } = await serve({ root: tmp(), port: 0, token: 'T', askUsage: async (v) => { asked.push(v); return parseCodex(CODEX); } });
  try {
    const get = async () => (await (await fetch(url + 'api/usage')).json() as any).vendors;
    assert.equal((await get()).length, 3);
    for (const vendor of ['openai', 'google']) assert.equal((await fetch(url + 'api/usage-refresh', { method: 'POST', headers: { 'x-studio-token': 'T' }, body: JSON.stringify({ vendor }) })).status, 200);
    assert.ok(!asked.includes('google'));
    assert.equal((await get())[1].plan.windows[0].leftPct, 4);
    assert.equal((await fetch(url + 'usage.js')).status, 200);
  } finally { server.close(); }
});

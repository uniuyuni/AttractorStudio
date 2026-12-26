/** Keeping the model list current: what the vendors list, what counts as new, the drafted next list, and too old a CLI. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeAdapter } from '../src/adapters/claude.ts';
import { cliTooOld, olderThan } from '../src/bins.ts';
import { catalogChanges, catalogDraft, catalogProblems, checkModels, decideCatalog, freshIds, modelNews, offeredBy, parseAgy, parseAnthropic, parseCodex, refreshModels, saveCheck, versionOf } from '../src/modelCheck.ts';
import { modelCatalog, modelInfo, ownCatalogFile, type ModelCatalog } from '../src/models.ts';
import { rolesFor } from '../src/roles.ts';
import { runRole } from '../src/run.ts';
import { serve } from '../src/serve.ts';

const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const old = process.env.STUDIO_HOME;
before(() => { process.env.STUDIO_HOME = tmp('home-'); });
after(() => { if (old === undefined) delete process.env.STUDIO_HOME; else process.env.STUDIO_HOME = old; });

/** The list with one more model. */
function next(edit: (c: ModelCatalog) => void = () => {}): ModelCatalog {
  const c = structuredClone(modelCatalog());
  c.checkedAt = '2027-02-01';
  c.models.push({ id: 'claude-opus-6', vendor: 'anthropic', label: 'Opus 6', price: [4, 0.2, 20], use: '設計と監査', priceSource: 'https://claude.com/pricing' });
  edit(c);
  return c;
}

test('a newer version or a new line is news; an older, dated, ignored or other vendor\'s model is not', () => {
  const known = modelCatalog().models;
  assert.deepEqual(versionOf('claude-opus-5-6'), { line: 'claude-opus', version: [5, 6] });
  assert.deepEqual(versionOf('gpt-6.3-astra'), { line: 'gpt-astra', version: [6, 3] });
  assert.equal(versionOf('claude-opus-5-20260401'), null);
  assert.deepEqual(freshIds('anthropic', ['claude-opus-5-6', 'claude-opus-5-7', 'claude-opus-4-8', 'claude-sonnet-4-5-20250929', 'claude-verse-6'], known), ['claude-opus-5-7', 'claude-verse-6']);
  assert.deepEqual(freshIds('anthropic', ['claude-opus-5-7'], known, ['claude-opus-5-7']), []);
  assert.deepEqual(freshIds('openai', ['gpt-5.5', 'gpt-5.6-sol', 'gpt-6-sol', 'gpt-6.4-sol', 'text-embedding-9'], known), ['gpt-6.4-sol']);
  assert.deepEqual(freshIds('google', ['gemini-4-neon', 'gemini-4.5-neon', 'gemini-2.5-pro', 'gemini-5-flash-preview'], known), ['gemini-4.5-neon']);
  assert.deepEqual(freshIds('google', ['gemini-4-hydrogen-high', 'gemini-4-hydrogen-low', 'gemini-5-neon-high', 'gemini-5-neon-low'], known), ['gemini-5-neon']); // settings are not models
  assert.deepEqual(freshIds('google', ['gemini-helium', 'gemini-xenon', 'gemini-flash-latest'], known), ['gemini-xenon'], 'a name without a number');
});

test('each vendor\'s list is read in its own form', () => {
  const now = Date.parse('2026-12-22');
  assert.deepEqual(parseAnthropic({ data: [{ id: 'a', lifecycle: 'active', retires_at: '2028-01-01' }, { id: 'b', lifecycle: 'deprecated', retires_at: '2027-01-01' }] }, now), { ids: ['a'], retiring: [{ id: 'b', at: '2027-01-01' }] });
  assert.deepEqual(parseCodex({ models: [{ slug: 'x', visibility: 'list', upgrade: null }, { slug: 'y', visibility: 'hide' }, { slug: 'z', visibility: 'list', upgrade: { model: 'x' } }] }), { ids: ['x'], retiring: [{ id: 'z', at: null }] });
  assert.deepEqual(parseAgy('gemini-helium-high\tGemini Helium (High)\ngemini-helium-xhigh\tGemini Helium (XHigh)\ngemini-4-hydrogen-low\tGemini Hydrogen (Low)\n'), ['gemini-helium', 'gemini-4-hydrogen']);
});

test('the check sends a key only to its own vendor, and one vendor failing does not stop the others', async () => {
  const asked: [string, Record<string, string>][] = [];
  const c = await checkModels({
    key: (s) => { if (s === 'anthropic-api-key') return 'KEY-A'; throw new Error('none'); },
    find: (id) => (id === 'agy' ? '/x/agy' : null),
    run: async () => ({ code: 0, out: 'gemini-5-neon-high\tGemini Neon (High)\n' }),
    get: async (url, h) => { asked.push([new URL(url).hostname, h]); return { data: [{ id: 'claude-opus-5-7', lifecycle: 'active' }] }; },
  });
  assert.deepEqual(asked.map(([h, x]) => [h, x['x-api-key']]), [['api.anthropic.com', 'KEY-A']]);
  assert.deepEqual(c.vendors.map((v) => v.ok), [true, false, true]);
  assert.ok(!JSON.stringify(c).includes('KEY-A'));
  saveCheck(c);
  assert.deepEqual(modelNews().fresh.map((f) => f.id), ['claude-opus-5-7', 'gemini-5-neon']);
  assert.deepEqual([offeredBy('google'), offeredBy('openai')], [['gemini-5-neon'], null]);
  const both = await checkModels({ key: () => 'K', find: () => '/x/agy', run: async () => ({ code: 0, out: 'gemini-helium-high\tGemini Helium (High)' }), get: async () => ({ models: [{ name: 'models/gemini-4-argon' }] }) });
  const g = both.vendors.find((v) => v.vendor === 'google')!;
  assert.deepEqual([g.ids, g.offered], [['gemini-4-argon', 'gemini-helium'], ['gemini-helium']], 'what Google has, and what this subscription offers');
});

test('a drafted list is refused when a price has no official source, or a model is gone', () => {
  const now = modelCatalog();
  assert.deepEqual(catalogProblems(next(), now), []);
  const bad = (edit: (c: ModelCatalog) => void, re: RegExp) => assert.match(catalogProblems(next(edit), now).join('\n'), re);
  bad((c) => { c.models.at(-1)!.priceSource = 'https://claude.com.example.net/pricing'; }, /公式のページではありません/);
  bad((c) => { c.models[0]!.price = [0.1, 0.01, 0.5]; }, /公式のページではありません/);
  bad((c) => { c.models.at(-1)!.price = [4, 5, 20]; }, /価格が正しくありません/);
  bad((c) => { c.models.shift(); }, /消えています/);
  assert.ok(catalogProblems({}, now).length > 3);
  const d = catalogChanges(next(), now);
  assert.deepEqual(d.added.map((m) => m.id), ['claude-opus-6']);
});

test('the refreshed list is used only after approval, and approving changes no assignment', async () => {
  const root = tmp('models-');
  const launch = async (o: any) => {
    assert.equal(o.web, true);
    assert.ok(!fs.readFileSync(o.promptFile, 'utf8').includes('{{'));
    fs.writeFileSync(path.join(o.workdir, 'models.json'), JSON.stringify(next()));
    return { status: 'done', record: { costUsd: 0.3, escapes: [], secretScan: { clean: true } }, reportText: 'Opus 6 を足しました' } as any;
  };
  const calls: string[][] = [];
  const { url, server } = await serve({ root, port: 0, token: 'T', spawner: (args, log) => { calls.push(args); fs.writeFileSync(log, ''); return 999_999_99; }, cliStatus: async () => [{ cli: 'claude', vendor: 'anthropic', bin: '/x/claude', version: '2.1.332', signedIn: true, hasKey: true }] });
  const call = async (method: string, p: string, body?: unknown) => { const r = await fetch(url + p.slice(1), { method, headers: { 'x-studio-token': 'T' }, body: body === undefined ? undefined : JSON.stringify(body) }); return { code: r.status, data: await r.json() as any }; };
  try {
    assert.deepEqual(await refreshModels(root, 'claude-sonnet-5-6', launch), { ok: true, problems: [], costUsd: 0.3 });
    assert.equal(modelInfo('claude-opus-6'), undefined, 'a draft is not the list');
    const n = (await call('GET', '/api/models-news')).data;
    assert.equal(n.draft.summary, 'Opus 6 を足しました');
    assert.deepEqual(n.draft.changes.added.map((m: any) => m.id), ['claude-opus-6']);
    assert.deepEqual((await call('GET', '/api/ai')).data.clis[0].outdated, { need: '2.1.354', models: ['Opus 5.6', 'Sonnet 5.6'].map((l) => modelCatalog().models.find((m) => m.label.endsWith(l))!.label) });
    assert.equal((await call('POST', '/api/models-decide', { accept: true })).code, 200);
    assert.equal(modelInfo('claude-opus-6')!.label, 'Opus 6');
    assert.equal(rolesFor(root).build.model, 'claude-opus-5-6');
    assert.equal(catalogDraft(), null);
    assert.equal((await call('POST', '/api/models-decide', { accept: true })).code, 400);
    assert.deepEqual([(await call('POST', '/api/models-check', { auto: true })).data.started, (await call('POST', '/api/models-check', { auto: true })).data.started], [true, false], 'not asked again within the hour');
    assert.deepEqual(calls.at(-1), ['models-check']);
  } finally { server.close(); fs.rmSync(ownCatalogFile(), { force: true }); }
  const broke = async (o: any) => ({ ...(await launch(o)), record: { costUsd: 0.1, escapes: [{}], secretScan: { clean: true } } }) as any;
  assert.equal((await refreshModels(tmp('models-'), 'm', broke)).ok, false);
  assert.equal(catalogDraft(), null);
});

test('an approved list older than the studio\'s own adds its models but does not undo newer entries', () => {
  const own = next((c) => { c.checkedAt = '2026-01-01'; c.models.find((m) => m.id === 'claude-opus-5-6')!.use = 'old text'; });
  fs.writeFileSync(ownCatalogFile(), JSON.stringify(own));
  try {
    assert.ok(modelInfo('claude-opus-6'));
    assert.notEqual(modelInfo('claude-opus-5-6')!.use, 'old text');
  } finally { fs.rmSync(ownCatalogFile(), { force: true }); }
});

test('a CLI too old for the model stops the run before anything is started', async () => {
  assert.deepEqual([olderThan('2.1.332', '2.1.354'), olderThan('2.1.354', '2.1.354'), olderThan('2.2.0', '2.1.354'), olderThan('1.9.999', '2.1.354')], [true, false, false, true]);
  const dir = tmp('cli-'); const work = path.join(dir, 'w'); fs.mkdirSync(work);
  const bin = path.join(dir, 'claude'); fs.writeFileSync(bin, '#!/bin/sh\necho "2.1.332 (Claude Code)"\n', { mode: 0o755 });
  assert.equal(cliTooOld('claude', 'claude-opus-5-5', bin), null, 'the older model still runs');
  const promptFile = path.join(dir, 'p.txt'); fs.writeFileSync(promptFile, 'x');
  const r = await runRole({ adapter: claudeAdapter, auth: 'apiKey', workdir: work, runsRoot: path.join(dir, 'runs'), role: 'build', promptFile, model: 'claude-opus-5-6', budgetUsd: 1, timeoutMs: 1000, bin, exec: async () => { throw new Error('nothing may start'); } } as any);
  assert.equal(r.status, 'preflight-failed');
  assert.match((r as any).preflight.note, /2\.1\.354 or later; 2\.1\.332/);
});

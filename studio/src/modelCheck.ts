/**
 * Keeping the model list current. Two steps, because a vendor's list has names but no prices:
 *   1. check    free, no model runs: ask each vendor which models exist and compare them with ours. `studio models-check`
 *   2. refresh  one web reader (at most $1) looks up price, benchmark and use, and drafts the next list and presets.
 * Nothing changes until the person approves the draft in the GUI. The approved list lives in the studio's home
 * (~/.attractorstudio/models.json), so every run finds it, wherever its project is.
 */
import fs from 'node:fs';
import path from 'node:path';
import { runQuick } from './accounts.ts';
import { codexEnv } from './adapters/codex.ts';
import { readKeychain } from './auth.ts';
import { findBin } from './bins.ts';
import type { Launch } from './drafts.ts';
import { OFFICIAL } from './guidance.ts';
import { modelCatalog, ownCatalogFile, studioHome, VENDORS, vendorOf, type ModelCatalog, type ModelInfo, type Vendor } from './models.ts';
import { PROMPTS_DIR, renderTemplate } from './prompts.ts';

export const REFRESH_BUDGET_USD = 1;

// ---- 1. what the vendors have ----

export interface VendorCheck { vendor: Vendor; ok: boolean; /** Where the names came from, or why there are none. */ note: string; ids: string[]; retiring: { id: string; at: string | null }[] }
export interface ModelCheck { at: string; vendors: VendorCheck[] }
export interface ModelNews { at: string | null; vendors: VendorCheck[]; fresh: { vendor: Vendor; id: string }[]; retiring: { id: string; at: string | null }[] }

/** `claude-opus-5-6` -> line `claude-opus`, version [5, 6]. null for dated, preview and "latest" names. */
export function versionOf(id: string): { line: string; version: number[] } | null {
  if (/\d{6,}|preview|latest|exp|image|tts|audio|live|embedding|realtime|transcribe/.test(id)) return null;
  const parts = id.split('-');
  const nums = parts.filter((p) => /^\d+(\.\d+)?$/.test(p)).flatMap((p) => p.split('.').map(Number));
  return nums.length ? { line: parts.filter((p) => !/^\d/.test(p)).join('-'), version: nums } : null;
}
export function newer(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] ?? 0) - (b[i] ?? 0); if (d) return d; }
  return 0;
}

/** `gemini-4-hydrogen-high` is `gemini-4-hydrogen` with a setting (how long it thinks), not another model. */
const baseId = (id: string) => id.replace(/-(minimal|low|medium|high|xhigh)$/, '');

/** Names worth telling the person about: a newer version of a line we list, or a line we do not list yet. */
export function freshIds(vendor: Vendor, ids: string[], known: ModelInfo[], ignored: string[] = []): string[] {
  const mine = known.filter((m) => m.vendor === vendor);
  const ours = mine.map((m) => versionOf(m.id)).filter((v) => !!v);
  const oldest = ours.map((v) => v.version).sort(newer)[0] ?? [0];
  return [...new Set(ids.map(baseId))].filter((id) => {
    if (vendorOf(id) !== vendor || !/^(claude|gpt|gemini)-/.test(id) || ignored.includes(id) || mine.some((m) => m.id === id)) return false;
    const v = versionOf(id);
    if (!v) return false;
    const same = ours.filter((o) => o.line === v.line).map((o) => o.version).sort(newer).at(-1);
    return newer(v.version, same ?? oldest) > (same ? 0 : -1);
  });
}

/** An end date further away than this is not news yet. */
const SOON_MS = 120 * 86_400_000;
export function parseAnthropic(j: any, now = Date.now()): Pick<VendorCheck, 'ids' | 'retiring'> {
  const data: any[] = Array.isArray(j?.data) ? j.data : [];
  return { ids: data.filter((m) => m.lifecycle !== 'deprecated').map((m) => String(m.id)), retiring: data.filter((m) => m.lifecycle === 'deprecated' || (m.retires_at && Date.parse(m.retires_at) - now < SOON_MS)).map((m) => ({ id: String(m.id), at: m.retires_at ?? null })) };
}
/** `upgrade` is Codex's own advice to move on from a model. */
export function parseCodex(j: any): Pick<VendorCheck, 'ids' | 'retiring'> {
  const list: any[] = (Array.isArray(j?.models) ? j.models : []).filter((m: any) => m.visibility === 'list');
  return { ids: list.filter((m) => !m.upgrade).map((m) => String(m.slug)), retiring: list.filter((m) => m.upgrade).map((m) => ({ id: String(m.slug), at: null })) };
}
export function parseGoogle(j: any): string[] {
  return (Array.isArray(j?.models) ? j.models : []).filter((m: any) => (m.supportedGenerationMethods ?? ['generateContent']).includes('generateContent')).map((m: any) => String(m.name).replace(/^models\//, ''));
}
/** `agy models` prints a list for people: take ids as they are, and "Gemini 4 Carbon" as gemini-4-carbon. */
export function parseAgy(text: string): string[] {
  const ids = text.match(/\bgemini-\d[\w.-]*/g) ?? [];
  const names = [...text.matchAll(/\bGemini (\d+(?:\.\d+)?) ([A-Z][a-z]+)(?: ([A-Z][a-z]+))?/g)].map((m) => ['gemini', m[1], m[2], m[3]].filter(Boolean).join('-').toLowerCase());
  return [...new Set([...ids, ...names])];
}

export interface CheckDeps { run?: typeof runQuick; find?: typeof findBin; key?: (service: string) => string; get?: (url: string, headers: Record<string, string>) => Promise<unknown> }
const getJson = async (url: string, headers: Record<string, string>): Promise<unknown> => {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`); // never the body or the headers
  return r.json();
};

/** Only reads lists, which cost nothing. A key goes to its own vendor's list address and nowhere else. */
export async function checkModels(d: CheckDeps = {}, now = new Date().toISOString()): Promise<ModelCheck> {
  const { run = runQuick, find = findBin, key = readKeychain, get = getJson } = d;
  const one = async (vendor: Vendor, f: () => Promise<{ note: string; ids: string[]; retiring?: VendorCheck['retiring'] }>): Promise<VendorCheck> => {
    try {
      const r = await f();
      if (!r.ids.length) throw new Error('一覧が空でした');
      return { vendor, ok: true, retiring: [], ...r };
    } catch (e) { return { vendor, ok: false, note: (e as Error).message, ids: [], retiring: [] }; }
  };
  const keyOf = (service: string) => { try { return key(service); } catch { return null; } };
  return {
    at: now,
    vendors: await Promise.all([
      one('anthropic', async () => {
        const k = keyOf('anthropic-api-key');
        if (!k) throw new Error('一覧を取るには API キーが要ります（取得に費用はかかりません）');
        return { note: 'Anthropic の一覧', ...parseAnthropic(await get('https://api.anthropic.com/v1/models?limit=100', { 'x-api-key': k, 'anthropic-version': '2023-06-01' })) };
      }),
      one('openai', async () => {
        const bin = find('codex');
        if (!bin) throw new Error('Codex CLI が見つかりません');
        const r = await run(bin, ['debug', 'models'], codexEnv());
        let j: unknown;
        try { j = JSON.parse(r.out.slice(r.out.indexOf('{"models"'), r.out.lastIndexOf('}') + 1)); } catch { throw new Error('この版の Codex からは一覧を取れませんでした'); }
        return { note: 'Codex CLI が知っている一覧（Codex を新しくすると増えます）', ...parseCodex(j) };
      }),
      one('google', async () => {
        const k = keyOf('gemini-api-key');
        if (k) return { note: 'Gemini API の一覧', ids: parseGoogle(await get('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { 'x-goog-api-key': k })) };
        const bin = find('agy');
        if (!bin) throw new Error('Antigravity CLI が見つかりません');
        return { note: 'Antigravity CLI の一覧', ids: parseAgy((await run(bin, ['models'])).out) };
      }),
    ]),
  };
}

const file = (name: string) => path.join(studioHome(), name);
export const checkFile = () => file('model-check.json');
const ignoredFile = () => file('model-ignored.json');
const draftFile = () => file('models.draft.json');
const readJson = <T>(f: string): T | null => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) as T; } catch { return null; } };
const writeJson = (f: string, v: unknown) => { fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\n'); };
/** A vendor that could not be asked this time keeps the list of the last time it could, with the reason beside it. */
export function saveCheck(c: ModelCheck): void {
  const last = readJson<ModelCheck>(checkFile());
  writeJson(checkFile(), { ...c, vendors: c.vendors.map((v) => { const o = v.ok ? null : last?.vendors.find((x) => x.vendor === v.vendor); return o?.ids.length ? { ...v, ids: o.ids, retiring: o.retiring } : v; }) });
}

/** The last check against the list in use now. */
export function modelNews(): ModelNews {
  const c = readJson<ModelCheck>(checkFile());
  const known = modelCatalog().models;
  const ignored = readJson<string[]>(ignoredFile()) ?? [];
  return {
    at: c?.at ?? null, vendors: c?.vendors ?? [],
    fresh: (c?.vendors ?? []).flatMap((v) => freshIds(v.vendor, v.ids, known, ignored).map((id) => ({ vendor: v.vendor, id }))),
    retiring: (c?.vendors ?? []).flatMap((v) => v.retiring).filter((r) => known.some((m) => m.id === r.id)),
  };
}
export function ignoreModels(ids: string[]): void {
  writeJson(ignoredFile(), [...new Set([...(readJson<string[]>(ignoredFile()) ?? []), ...ids.filter((i) => /^[\w.-]{1,80}$/.test(i))])]);
}

// ---- 2. the draft of the next list ----

export interface CatalogDraft { at: string; summary: string; catalog: ModelCatalog; problems: string[] }

const onHost = (url: unknown, hosts: string[]) => typeof url === 'string' && hosts.some((h) => url.startsWith(`https://${h}/`));

/** Why a drafted list cannot be used; empty = fine. Prices guard the cost caps, so each new one needs the vendor's own page. */
export function catalogProblems(next: any, now: ModelCatalog): string[] {
  const p: string[] = [];
  const models: any[] = Array.isArray(next?.models) ? next.models : [];
  const ids = new Set<string>();
  for (const m of models) {
    const id = String(m?.id ?? '');
    if (!/^[a-z0-9][a-z0-9.-]{2,60}$/.test(id) || ids.has(id)) { p.push(`モデルの名前が正しくないか、重なっています: ${id.slice(0, 60)}`); continue; }
    ids.add(id);
    if (m.vendor !== vendorOf(id) || !VENDORS.includes(m.vendor)) p.push(`${id}: 会社が合いません`);
    if (typeof m.label !== 'string' || !m.label || m.label.length > 40 || typeof m.use !== 'string' || !m.use || m.use.length > 80) p.push(`${id}: 表示名か説明がありません（説明は80文字まで）`);
    const x = m.price;
    if (!Array.isArray(x) || x.length !== 3 || !x.every((n) => typeof n === 'number' && n > 0 && n <= 500) || x[1] > x[0] || x[0] > x[2]) { p.push(`${id}: 価格が正しくありません`); continue; }
    if (m.bench !== undefined && !(typeof m.bench === 'number' && m.bench > 0 && m.bench <= 100)) p.push(`${id}: ベンチマークの点が正しくありません`);
    if (m.minCli !== undefined && !(typeof m.minCli === 'string' && /^\d+\.\d+\.\d+$/.test(m.minCli))) p.push(`${id}: 必要な CLI の版が正しくありません`);
    const old = now.models.find((o) => o.id === id);
    if ((!old || old.price.some((n, i) => n !== x[i])) && !onHost(m.priceSource, OFFICIAL[m.vendor as Vendor] ?? [])) p.push(`${id}: 価格の出典が公式のページではありません`);
  }
  for (const m of now.models) if (!ids.has(m.id)) p.push(`いまの一覧にあるモデルが消えています: ${m.id}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(next?.checkedAt))) p.push('確認日がありません');
  if (!Array.isArray(next?.sources) || !next.sources.length || !next.sources.every((s: unknown) => typeof s === 'string' && s.startsWith('https://'))) p.push('出典がありません');
  const presets: any[] = Array.isArray(next?.presets) ? next.presets : [];
  if (now.presets.some((o) => !presets.some((n) => n?.id === o.id))) p.push('いまの組み合わせが消えています');
  for (const s of presets) {
    if (typeof s?.id !== 'string' || typeof s.label !== 'string' || typeof s.summary !== 'string' || !s.roles) { p.push('組み合わせの形が正しくありません'); continue; }
    const { council, ...roles } = s.roles;
    const used = [...Object.values(roles), ...(council?.members ?? []), ...(council?.dissent ? [council.dissent] : []), council?.chair];
    if (!roles.build || !roles.audit || (council?.members ?? []).length < 2) p.push(`${s.id}: 役が足りません`);
    for (const u of new Set(used)) if (!ids.has(String(u))) p.push(`${s.id}: 一覧に無いモデルです: ${String(u)}`);
  }
  return p;
}

/** The differences the person decides on, worked out here and not taken from the reader's words. */
export function catalogChanges(next: ModelCatalog, now: ModelCatalog): { added: ModelInfo[]; changed: { id: string; label: string; what: string }[]; presets: { preset: string; role: string; from: string; to: string }[] } {
  const usd = (x: ModelInfo['price']) => `$${x[0]} / $${x[1]} / $${x[2]}`;
  const changed = next.models.flatMap((m) => {
    const o = now.models.find((k) => k.id === m.id);
    if (!o) return [];
    return [
      ...(usd(o.price) !== usd(m.price) ? [`価格 ${usd(o.price)} → ${usd(m.price)}`] : []),
      ...(o.bench !== m.bench ? [`ベンチマーク ${o.bench ?? '-'} → ${m.bench ?? '-'}`] : []),
      ...(o.use !== m.use ? [`説明「${m.use}」`] : []),
    ].map((what) => ({ id: m.id, label: m.label, what }));
  });
  const flat = (r: any): Record<string, string> => ({ ...Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'council')), ...Object.fromEntries((r.council?.members ?? []).map((m: string, i: number) => [`council${i + 1}`, m])), ...(r.council?.dissent ? { dissent: r.council.dissent } : {}), ...(r.council ? { chair: r.council.chair } : {}) });
  const presets = next.presets.flatMap((p) => {
    const a = flat(now.presets.find((o) => o.id === p.id)?.roles ?? {}); const b = flat(p.roles);
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).map((k) => ({ preset: p.label, role: k, from: a[k] ?? '-', to: b[k] ?? '-' }));
  });
  return { added: next.models.filter((m) => !now.models.some((o) => o.id === m.id)), changed, presets };
}

/** One web reader, confined like the external researcher, writes models.json in an empty folder. */
export async function refreshModels(root: string, model: string, launch: Launch, now = new Date().toISOString()): Promise<{ ok: boolean; problems: string[]; costUsd: number }> {
  const id = `models-${now.replace(/[^0-9]/g, '').slice(0, 14)}`;
  const records = path.join(root, 'guidance', 'records');
  const workdir = path.join(root, 'guidance', 'work', id);
  fs.mkdirSync(workdir, { recursive: true });
  fs.mkdirSync(records, { recursive: true });
  const current = modelCatalog();
  const promptFile = path.join(records, `${id}.prompt.txt`);
  fs.writeFileSync(promptFile, renderTemplate(fs.readFileSync(path.join(PROMPTS_DIR, 'models-refresh.md'), 'utf8'), {
    today: now.slice(0, 10), fresh: modelNews().fresh.map((f) => `- ${f.id} (${f.vendor})`).join('\n') || '- (none seen in the lists; look for newer ones yourself)',
    hosts: VENDORS.map((v) => `- ${v}: ${OFFICIAL[v].join(', ')}`).join('\n'), current: JSON.stringify(current, null, 1),
  }));
  const res = await launch({ workdir, runsRoot: records, runId: id, role: 'models', promptFile, model, budgetUsd: REFRESH_BUDGET_USD, web: true });
  if (res.status === 'preflight-failed') return { ok: false, problems: [`the reader was not started: ${res.preflight.note}`], costUsd: 0 };
  const costUsd = res.record.costUsd ?? 0;
  if (res.record.escapes.length || !res.record.secretScan.clean) return { ok: false, problems: ['the reader broke the confinement or left a secret behind; its draft is not used'], costUsd };
  const catalog = readJson<ModelCatalog>(path.join(workdir, 'models.json'));
  if (!catalog) return { ok: false, problems: ['models.json was not written, or is not JSON'], costUsd };
  const problems = catalogProblems(catalog, current);
  writeJson(draftFile(), { at: now, summary: res.reportText, catalog, problems } satisfies CatalogDraft);
  return { ok: !problems.length, problems, costUsd };
}

export function catalogDraft(): (CatalogDraft & { changes: ReturnType<typeof catalogChanges> | null }) | null {
  const d = readJson<CatalogDraft>(draftFile());
  if (!d) return null;
  const problems = catalogProblems(d.catalog, modelCatalog()); // against the list as it is now
  return { ...d, problems, changes: problems.length ? null : catalogChanges(d.catalog, modelCatalog()) };
}

/** The person's decision. What was found but not taken into the list is not brought up again. */
export function decideCatalog(accept: boolean): void {
  const d = catalogDraft();
  if (!d) throw new Error('下書きがありません');
  if (accept) {
    if (d.problems.length) throw new Error(d.problems.join(' / '));
    writeJson(ownCatalogFile(), d.catalog);
  }
  ignoreModels(modelNews().fresh.map((f) => f.id));
  fs.rmSync(draftFile(), { force: true });
}

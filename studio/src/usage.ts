/**
 * What is left of each vendor's subscription windows, and what the studio spent on API keys. For the bar at the bottom of the GUI.
 *
 * Subscriptions: the CLIs are asked, no model runs and nothing is spent.
 *   Claude   `get_usage`, the control request behind the Agent SDK's usage call (marked experimental there)
 *   Codex    `account/rateLimits/read` of `codex app-server`, with the studio's own sign-in
 *   Gemini   not asked: on personal plans Google's staff call reading /usage from another program unsupported (discuss.ai.google.dev, t/203283)
 * API keys: no vendor tells an ordinary key its balance. The person may note the balance they saw on the vendor's page; what the
 * studio spent since then is taken off. Use of the same key elsewhere is not in that figure.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codexEnv } from './adapters/codex.ts';
import { findBin, pathWithNode } from './bins.ts';
import { studioHome, vendorOf, VENDORS, type Vendor } from './models.ts';
import type { RunRecord } from './record.ts';

export interface UsageWindow { kind: '5h' | 'week' | 'other'; /** Which models it is for; null = all of them. */ scope: string | null; minutes: number | null; leftPct: number; resetsAt: string | null }
export interface PlanUsage { /** When the figures were read; null = never. */ at: string | null; plan: string | null; windows: UsageWindow[]; /** Why there are none, or why they are old. */ note: string | null; triedAt: string | null }

const left = (used: number) => Math.min(100, Math.max(0, Math.round((100 - used) * 10) / 10));
const kindOf = (minutes: number | null): UsageWindow['kind'] => (minutes === 300 ? '5h' : minutes === 10_080 ? 'week' : 'other');

/** The `response` of a get_usage reply. Throws when the account has no plan windows. */
export function parseClaude(r: any): Pick<PlanUsage, 'plan' | 'windows'> {
  const l = r?.rate_limits;
  if (!r?.rate_limits_available || !l) throw new Error(r?.subscription_type ? '枠の情報が返ってきませんでした' : 'サブスクでサインインしていません');
  const windows: UsageWindow[] = [];
  const add = (w: any, minutes: number, scope: string | null) => {
    const used = w?.utilization_precise ?? w?.utilization;
    if (typeof used === 'number') windows.push({ kind: kindOf(minutes), scope, minutes, leftPct: left(used), resetsAt: w.resets_at ?? null });
  };
  add(l.five_hour, 300, null); add(l.seven_day, 10_080, null);
  const scoped: any[] = Array.isArray(l.model_scoped) ? l.model_scoped : [];
  for (const w of scoped) add(w, 10_080, String(w.display_name));
  for (const [k, name] of [['seven_day_opus', 'Opus'], ['seven_day_sonnet', 'Sonnet']] as const) if (!scoped.some((w) => w.display_name === name)) add(l[k], 10_080, name);
  return { plan: r.subscription_type ?? null, windows };
}

/** The result of account/rateLimits/read. */
export function parseCodex(r: any): Pick<PlanUsage, 'plan' | 'windows'> {
  const main = r?.rateLimits;
  if (!main) throw new Error('枠の情報が返ってきませんでした');
  const more = Object.values(r.rateLimitsByLimitId ?? {}).filter((x: any) => x && x.limitId !== main.limitId);
  const windows = [main, ...more].flatMap((s: any) => [s.primary, s.secondary].filter((w) => typeof w?.usedPercent === 'number').map((w: any): UsageWindow => ({
    kind: kindOf(w.windowDurationMins), scope: s === main ? null : s.limitName ?? s.limitId, minutes: w.windowDurationMins ?? null,
    leftPct: left(w.usedPercent), resetsAt: w.resetsAt ? new Date(w.resetsAt * 1000).toISOString() : null,
  })));
  return { plan: main.planType ?? null, windows };
}

/** Starts a CLI, writes `lines` to it, and resolves with the first JSON line `pick` accepts. The process ends with the answer. */
export type Ask = (bin: string, args: string[], env: NodeJS.ProcessEnv, lines: object[], pick: (j: any) => unknown) => Promise<any>;
export const askCli: Ask = (bin, args, env, lines, pick) => new Promise((resolve, reject) => {
  const child = spawn(bin, args, { cwd: os.tmpdir(), env, stdio: ['pipe', 'pipe', 'ignore'] });
  let buf = '';
  const end = (f: () => void) => { clearTimeout(timer); child.kill('SIGTERM'); f(); };
  const timer = setTimeout(() => end(() => reject(new Error('答えが返ってきませんでした'))), 25_000);
  child.on('error', () => end(() => reject(new Error('道具を起動できませんでした'))));
  child.on('close', () => end(() => reject(new Error('答えの前に終わりました'))));
  child.stdin.on('error', () => undefined);
  child.stdout.setEncoding('utf8').on('data', (d: string) => {
    buf += d;
    const parts = buf.split('\n'); buf = parts.pop()!;
    for (const p of parts) {
      let j: any; try { j = JSON.parse(p); } catch { continue; }
      try { const got = pick(j); if (got) return end(() => resolve(got)); } catch (e) { return end(() => reject(e)); }
    }
  });
  child.stdin.write(lines.map((l) => JSON.stringify(l) + '\n').join(''));
});

export async function askClaude(bin: string, ask: Ask = askCli): Promise<Pick<PlanUsage, 'plan' | 'windows'>> {
  const { ANTHROPIC_API_KEY: _k, ANTHROPIC_AUTH_TOKEN: _t, ...env } = process.env;
  return parseClaude(await ask(bin, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence'],
    { ...env, PATH: pathWithNode() }, [{ type: 'control_request', request_id: 'usage', request: { subtype: 'get_usage', skip_behaviors: true } }],
    (j) => { if (j.type !== 'control_response' || j.response?.request_id !== 'usage') return null; if (j.response.subtype !== 'success') throw new Error('この版の Claude Code は枠の情報を返しません'); return j.response.response; }));
}

export async function askCodex(bin: string, ask: Ask = askCli): Promise<Pick<PlanUsage, 'plan' | 'windows'>> {
  return parseCodex(await ask(bin, ['app-server', '-c', 'cli_auth_credentials_store="file"', '-c', 'analytics.enabled=false'], { PATH: pathWithNode(), ...codexEnv() }, [
    { id: 1, method: 'initialize', params: { clientInfo: { name: 'attractor-studio', version: '1' } } }, { method: 'initialized' },
    { id: 2, method: 'account/rateLimits/read', params: { excludeResetCreditDetails: true } },
  ], (j) => { if (j.id !== 2) return null; if (j.error) throw new Error(/authentication required/.test(j.error.message) ? 'studio 用の Codex にサインインしていません（「AI とモデル」の画面でできます）' : '枠の情報を読めませんでした'); return j.result; }));
}

// ---- the last figures, kept so that every page shows them at once ----

const EMPTY: PlanUsage = { at: null, plan: null, windows: [], note: null, triedAt: null };
const NOT_ASKED = '個人の契約の残りを他のアプリから読むことは、Google の担当者が公式フォーラムで「対応していない」と答えているため、ここには出しません';
const planFile = () => path.join(studioHome(), 'usage.json');
const saved = (): Partial<Record<Vendor, PlanUsage>> => { try { return JSON.parse(fs.readFileSync(planFile(), 'utf8')); } catch { return {}; } };
export function planUsage(vendor: Vendor): PlanUsage { return vendor === 'google' ? { ...EMPTY, note: NOT_ASKED } : saved()[vendor] ?? EMPTY; }

export type Asker = (vendor: 'anthropic' | 'openai') => Promise<Pick<PlanUsage, 'plan' | 'windows'>>;
export const askVendor: Asker = async (vendor) => {
  const bin = findBin(vendor === 'anthropic' ? 'claude' : 'codex');
  if (!bin) throw new Error('道具がこの Mac に見つかりません');
  return vendor === 'anthropic' ? askClaude(bin) : askCodex(bin);
};

const busy = new Map<string, Promise<void>>();
/** Asks again when the last try is older than `maxAgeMs`. A failure keeps the last figures, with their time and the reason. */
export function refreshPlan(vendor: 'anthropic' | 'openai', maxAgeMs: number, ask: Asker = askVendor, now = Date.now()): Promise<void> {
  const last = planUsage(vendor);
  if (last.triedAt && now - Date.parse(last.triedAt) < maxAgeMs) return Promise.resolve();
  const running = busy.get(vendor);
  if (running) return running;
  const triedAt = new Date(now).toISOString();
  const keep = (u: PlanUsage) => { fs.mkdirSync(path.dirname(planFile()), { recursive: true }); fs.writeFileSync(planFile(), JSON.stringify({ ...saved(), [vendor]: u }, null, 2) + '\n'); };
  const p = ask(vendor).then((u) => keep({ ...u, at: triedAt, triedAt, note: null }), (e: Error) => keep({ ...planUsage(vendor), triedAt, note: e.message })).finally(() => busy.delete(vendor));
  busy.set(vendor, p);
  return p;
}

// ---- API keys ----

/** Build output kept beside the records: large, and never holds one. */
const HEAVY = new Set(['vm-cache', 'node_modules', '.git', '.build']);
interface Spent { at: number; vendor: Vendor; model: string; api: boolean; usd: number }
const seen = new Map<string, { mtime: number; spent: Spent | null }>();
/** One entry per finished role run anywhere under the projects root. A record is read once. */
export function spending(root: string): Spent[] {
  const out: Spent[] = [];
  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[]; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const f = path.join(dir, e.name);
      if (e.isDirectory() && depth > 0 && !HEAVY.has(e.name)) walk(f, depth - 1);
      else if (e.isFile() && e.name.endsWith('.record.json') && path.basename(dir) === 'rounds') {
        const mtime = fs.statSync(f).mtimeMs;
        let s = seen.get(f);
        if (s?.mtime !== mtime) { s = { mtime, spent: readSpent(f, mtime) }; seen.set(f, s); }
        if (s.spent) out.push(s.spent);
      }
    }
  };
  // Records only: the projects' own folders can be huge and hold none.
  for (const e of fs.readdirSync(root, { withFileTypes: true })) if (e.isDirectory() && (e.name.endsWith('-studio-runs') || e.name.startsWith('.'))) walk(path.join(root, e.name), 5);
  return out;
}
function readSpent(file: string, at: number): Spent | null {
  try {
    const r = JSON.parse(fs.readFileSync(file, 'utf8')) as RunRecord;
    const model = r.models[0];
    return model && r.costUsd ? { at, vendor: vendorOf(model), model, api: r.authMode === 'apiKey', usd: r.costUsd } : null;
  } catch { return null; }
}

export interface ApiUsage { monthUsd: number; /** The balance the person noted, and what is left of it by the studio's own records. */ balance: { usd: number; at: string; leftUsd: number } | null }
const balanceFile = (root: string) => path.join(root, 'studio-balance.json');
const balances = (root: string): Partial<Record<Vendor, { usd: number; at: string }>> => { try { return JSON.parse(fs.readFileSync(balanceFile(root), 'utf8')); } catch { return {}; } };
/** null takes the note away. */
export function saveBalance(root: string, vendor: Vendor, usd: unknown): void {
  const all = balances(root);
  if (usd === null) delete all[vendor];
  else if (typeof usd === 'number' && usd >= 0 && usd <= 100_000) all[vendor] = { usd, at: new Date().toISOString() };
  else throw new Error('残高は 0 以上のドルの数字で入れてください');
  fs.writeFileSync(balanceFile(root), JSON.stringify(all, null, 2) + '\n');
}

export interface VendorUsage { vendor: Vendor; plan: PlanUsage; api: ApiUsage; /** This month, by model. List prices; with a subscription nothing is charged. */ models: { model: string; runs: number; apiUsd: number; planUsd: number }[] }
export function usageOf(root: string, now = new Date()): VendorUsage[] {
  const all = spending(root); const noted = balances(root);
  const month = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const sum = (l: Spent[]) => l.reduce((a, s) => a + s.usd, 0);
  return VENDORS.map((vendor) => {
    const mine = all.filter((s) => s.vendor === vendor); const inMonth = mine.filter((s) => s.at >= month);
    const b = noted[vendor];
    return {
      vendor, plan: planUsage(vendor),
      api: { monthUsd: sum(inMonth.filter((s) => s.api)), balance: b ? { ...b, leftUsd: Math.max(0, b.usd - sum(mine.filter((s) => s.api && s.at > Date.parse(b.at)))) } : null },
      models: [...new Set(inMonth.map((s) => s.model))].sort().map((model) => { const l = inMonth.filter((s) => s.model === model); return { model, runs: l.length, apiUsd: sum(l.filter((s) => s.api)), planUsd: sum(l.filter((s) => !s.api)) }; }),
    };
  });
}

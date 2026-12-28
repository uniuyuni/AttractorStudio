/**
 * Subscription windows and the roles of a run. Two rules:
 *  - before a role starts: while less than `keepPct` of a window is left, no role is started. The person uses the same
 *    subscription outside the studio, and a run must not use it up. Only for vendors whose figures can be read.
 *  - a role that ran into the limit has not failed: the run waits for the window to come back and does that role again.
 * API keys are not covered: they have no windows, and every run has its spend cap.
 */
import { settingsDir, writeJson } from './places.ts';
import fs from 'node:fs';
import path from 'node:path';
import { vendorOf } from './models.ts';
import type { RoleConfig } from './loopState.ts';
import { planUsage, refreshPlan, type Asker, type PlanUsage, type UsageWindow } from './usage.ts';

export const DEFAULT_KEEP_PCT = 10;
export const MAX_KEEP_PCT = 90;
const keepFile = (root: string) => path.join(settingsDir(root), 'plan.json');
/** How much of each window the studio leaves alone, in percent; 0 = it may use everything. */
export function keepPct(root: string): number {
  try { const n = JSON.parse(fs.readFileSync(keepFile(root), 'utf8')).keepPct; return typeof n === 'number' ? n : DEFAULT_KEEP_PCT; } catch { return DEFAULT_KEEP_PCT; }
}
export function saveKeepPct(root: string, n: unknown): void {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MAX_KEEP_PCT) throw new Error(`残しておく割合は 0〜${MAX_KEEP_PCT} の整数で入れてください`);
  writeJson(keepFile(root), { keepPct: n });
}

/** Why no role can start now, and when that changes (null = the vendor did not say). `why` is shown to the person. */
export interface PlanLow { until: string | null; why: string }

/** Figures older than this say nothing about now (the vendor could not be asked again). */
const STALE_MS = 30 * 60_000;
const squash = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, '');
const covers = (w: UsageWindow, model: string) => !w.scope || squash(model).includes(squash(w.scope));
const VENDOR_NAME = { anthropic: 'Claude', openai: 'Codex', google: 'Gemini' } as const;
const NAME = { '5h': '5時間枠', week: '週の枠', other: '枠' } as const;

/** Pure: the window that is too low for this model, the one that comes back last; null = go ahead. */
export function lowWindow(u: PlanUsage, model: string, keep: number, now: number): PlanLow | null {
  if (keep <= 0 || !u.at || now - Date.parse(u.at) > STALE_MS) return null;
  const end = (w: UsageWindow) => (w.resetsAt ? Date.parse(w.resetsAt) : Infinity);
  const w = u.windows.filter((x) => x.leftPct < keep && covers(x, model) && end(x) > now).sort((a, b) => end(b) - end(a))[0];
  return w ? { until: w.resetsAt, why: `${VENDOR_NAME[vendorOf(model)]} の${NAME[w.kind]}の残りが ${w.leftPct}%（${keep}% は残す設定）` } : null;
}

/** Asks the vendor (at most once a minute; no model runs) and applies the rule. Figures that cannot be read never hold a role back. */
export async function planLow(cfg: RoleConfig, root: string, ask?: Asker): Promise<PlanLow | null> {
  const vendor = vendorOf(cfg.model);
  const keep = keepPct(root);
  if (cfg.auth !== 'subscription' || vendor === 'google' || keep <= 0) return null;
  await refreshPlan(vendor, 60_000, ask);
  return lowWindow(planUsage(vendor), cfg.model, keep, Date.now());
}

const LIMIT_TEXT = /\bhit your\b[^.\n]{0,40}\blimit\b|\busage limit\b/i;
/** The log of a role that ended in an error: did it run into the subscription's limit? A monthly spend limit does not come back by waiting. */
export function planHit(log: string, model: string): PlanLow | null {
  let until: string | null = null, refused = false, last = '';
  for (const line of log.split('\n')) {
    if (!/rate_limit|"result"|"error"|turn\.failed/.test(line)) continue;
    let e: any; try { e = JSON.parse(line); } catch { continue; }
    const info = e.type === 'rate_limit_event' ? e.rate_limit_info : null;
    if (info) { refused = info.status === 'rejected'; if (refused && typeof info.resetsAt === 'number') until = new Date(info.resetsAt * 1000).toISOString(); }
    if (e.type === 'result') { if (e.is_error !== true) return null; last = String(e.result ?? ''); }
    if (e.type === 'error' || e.type === 'turn.failed') last = String(e.error?.message ?? e.message ?? '');
  }
  if (/spend limit/i.test(last) || !(refused || LIMIT_TEXT.test(last))) return null;
  return { until, why: `${VENDOR_NAME[vendorOf(model)]} のサブスクの枠を使い切りました` };
}

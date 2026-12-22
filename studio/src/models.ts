/**
 * The models the studio knows (config/models.json): which vendor makes each, its list price, and which CLI runs it.
 * The CLI is never chosen by hand: it follows from the model's vendor.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AuthMode } from './types.ts';

export const VENDORS = ['anthropic', 'openai', 'google'] as const;
export type Vendor = (typeof VENDORS)[number];
export type Billing = Record<Vendor, AuthMode>;

/** How long a model thinks before it acts, in the words all three CLIs use. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];
export const isEffort = (v: unknown): v is Effort => EFFORTS.includes(v as Effort);

export interface ModelInfo {
  id: string;
  vendor: Vendor;
  label: string;
  /** USD per 1M tokens: input, cached input, output. */
  price: [number, number, number];
  /** Terminal-Bench 4.1 score, when an independent one exists. */
  bench?: number;
  /** What it suits, shown to the person. */
  use: string;
  /** What its CLI uses when none is set. */
  defaultEffort?: Effort;
  /** The levels it has, when they are not the usual ones of its vendor (effortsOf). */
  efforts?: Effort[];
  /** The oldest version of its CLI that can run it. */
  minCli?: string;
  /** The vendor's page the price came from (models added by a refresh). */
  priceSource?: string;
}
export interface ModelCatalog { checkedAt: string; sources: string[]; models: ModelInfo[] }

const MODELS_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'config', 'models.json');
/** Where the studio keeps what belongs to this Mac and not to one project: CLI sign-ins, the approved model list. */
export const studioHome = () => process.env.STUDIO_HOME ?? path.join(os.homedir(), '.attractorstudio');
/** The list the person approved after a refresh (modelCheck.ts). */
export const ownCatalogFile = () => path.join(studioHome(), 'models.json');

let cached: { key: string; catalog: ModelCatalog } | null = null;
/** The list in use: the built-in one and the approved one together; where both have an entry, the later check wins. */
export function modelCatalog(): ModelCatalog {
  const own = ownCatalogFile();
  const key = `${own}:${fs.statSync(own, { throwIfNoEntry: false })?.mtimeMs ?? 0}`;
  if (cached?.key === key) return cached.catalog;
  let [old, now] = [MODELS_FILE, own].map((f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) as ModelCatalog; } catch { return null; } });
  if (!now) now = old;
  else if (old!.checkedAt > now.checkedAt) [old, now] = [now, old];
  const catalog = { ...now!, models: [...now!.models, ...old!.models.filter((m) => !now!.models.some((n) => n.id === m.id))] };
  cached = { key, catalog };
  return catalog;
}
export const modelInfo = (id: string): ModelInfo | undefined => modelCatalog().models.find((m) => m.id === id);

/** By name, so a model newer than the list still goes to the right CLI. Anything unrecognised is Claude's, as before. */
export function vendorOf(model: string): Vendor {
  if (/^(gpt|codex|o\d)/.test(model)) return 'openai';
  if (/^gemini/.test(model)) return 'google';
  return 'anthropic';
}

export const effortsOf = (model: string): readonly Effort[] => modelInfo(model)?.efforts ?? (vendorOf(model) === 'google' ? EFFORTS.slice(0, 3) : EFFORTS);
/** The level to ask for: the one set, or the highest the model has below it (a role may have been given another model). */
export const effortFor = (model: string, effort: Effort | undefined): Effort | undefined =>
  effort && effortsOf(model).filter((e) => EFFORTS.indexOf(e) <= EFFORTS.indexOf(effort)).at(-1);

export const CLI_IDS = ['claude', 'codex', 'agy'] as const;
export type CliId = (typeof CLI_IDS)[number];
export const cliFor = (model: string): CliId => ({ anthropic: 'claude', openai: 'codex', google: 'agy' } as const)[vendorOf(model)];

/** The web researcher needs web tools without a shell, which only Claude Code offers: another vendor's lead hands over to Claude. */
export function webCapable<T extends { model: string; auth: AuthMode }>(cfg: T, billing?: Billing): { model: string; auth: AuthMode } {
  return vendorOf(cfg.model) === 'anthropic' ? cfg : { model: 'claude-sonnet-5-6', auth: billing?.anthropic ?? 'subscription' };
}

/** The price of a model, or a clear refusal: a run whose cost cannot be counted has no cap. */
export function priceOf(model: string): ModelInfo['price'] {
  const m = modelInfo(model);
  if (!m) throw new Error(`no price is known for "${model}"; add it to config/models.json so its cost can be capped`);
  return m.price;
}

/** What a run that ended without a bill (killed, timed out) cost by its token counts: at least this much. Null = unknown model. */
export function estimateUsd(model: string | undefined, t: { input: number; output: number; cacheRead: number; cacheCreation: number }): number | null {
  const p = model ? modelInfo(model.replace(/\[.*\]$/, '').replace(/-\d{8}$/, ''))?.price : undefined;
  return p ? costUsd(p, { input: t.input + 1.25 * t.cacheCreation, cached: t.cacheRead, output: t.output }) : null; // writing the cache costs a quarter more
}

/** `input` is the part that was not cached. */
export function costUsd(price: ModelInfo['price'], u: { input: number; cached: number; output: number }): number {
  return (u.input * price[0] + u.cached * price[1] + u.output * price[2]) / 1e6;
}

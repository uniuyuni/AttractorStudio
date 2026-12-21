/**
 * The models the studio knows (config/models.json): which vendor makes each, its list price, and which CLI runs it.
 * The CLI is never chosen by hand: it follows from the model's vendor and from how that vendor is paid.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AuthMode } from './types.ts';

export const VENDORS = ['anthropic', 'openai', 'google'] as const;
export type Vendor = (typeof VENDORS)[number];
export type Billing = Record<Vendor, AuthMode>;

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
}
export interface ModelCatalog { checkedAt: string; sources: string[]; models: ModelInfo[] }

const MODELS_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'config', 'models.json');
let cached: ModelCatalog | null = null;
export function modelCatalog(): ModelCatalog {
  return (cached ??= JSON.parse(fs.readFileSync(MODELS_FILE, 'utf8')) as ModelCatalog);
}
export const modelInfo = (id: string): ModelInfo | undefined => modelCatalog().models.find((m) => m.id === id);

/** By name, so a model newer than the list still goes to the right CLI. Anything unrecognised is Claude's, as before. */
export function vendorOf(model: string): Vendor {
  if (/^(gpt|codex|o\d)/.test(model)) return 'openai';
  if (/^gemini/.test(model)) return 'google';
  return 'anthropic';
}

export const CLI_IDS = ['claude', 'codex', 'gemini', 'agy'] as const;
export type CliId = (typeof CLI_IDS)[number];
/** Google serves its subscription only through the Antigravity CLI and its API key through the Gemini CLI. */
export function cliFor(model: string, auth: AuthMode): CliId {
  const v = vendorOf(model);
  if (v === 'openai') return 'codex';
  if (v === 'google') return auth === 'apiKey' ? 'gemini' : 'agy';
  return 'claude';
}

/** The web researcher needs web tools without a shell, which only Claude Code offers: another vendor's lead hands over to Claude. */
export function webCapable<T extends { model: string; auth: AuthMode }>(cfg: T, billing?: Billing): { model: string; auth: AuthMode } {
  return vendorOf(cfg.model) === 'anthropic' ? cfg : { model: 'claude-sonnet-5-5', auth: billing?.anthropic ?? 'apiKey' };
}

/** The price of a model, or a clear refusal: a run whose cost cannot be counted has no cap. */
export function priceOf(model: string): ModelInfo['price'] {
  const m = modelInfo(model);
  if (!m) throw new Error(`no price is known for "${model}"; add it to config/models.json so its cost can be capped`);
  return m.price;
}

/** `input` is the part that was not cached. */
export function costUsd(price: ModelInfo['price'], u: { input: number; cached: number; output: number }): number {
  return (u.input * price[0] + u.cached * price[1] + u.output * price[2]) / 1e6;
}

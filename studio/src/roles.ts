/**
 * Which model each role uses, and how each vendor is paid. Three layers, the later one wins:
 *   config/roles.json                 the studio's defaults
 *   <projects root>/studio-roles.json the person's choice in the GUI (a preset, or their own mix)
 *   flags on the command line         one run
 * The CLI is not a setting: it follows from the model (models.ts).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cliFor, modelCatalog, modelInfo, VENDORS, vendorOf, type Billing, type CliId, type Preset } from './models.ts';
import type { AuthMode } from './types.ts';

export interface CouncilSeats { members: string[]; dissent?: string; chair: string }
export const councilModels = (c: CouncilSeats | undefined): string[] => (c ? [...c.members, ...(c.dissent ? [c.dissent] : []), c.chair] : []);
export interface RoleDefault { model: string; auth: AuthMode }
export interface Roles {
  schema: 1;
  /** How each vendor is paid: the person's subscription, or the API key in their keychain. */
  billing: Billing;
  build: RoleDefault; audit: RoleDefault; preflight: { model: string };
  /** When present, the build step is split: `build` plans, `coder` writes the code. */
  coder?: RoleDefault;
  /** Reads the code before the audit. Absent = the auditor's model. */
  review?: RoleDefault;
  /** Chooses the playbook and the team before a run (catalog/, prompts/dispatcher.md). */
  dispatch?: RoleDefault;
  /** The project chat's concierge and the transcript summarizer: cheap, confined, reads digests only. */
  concierge?: RoleDefault;
  /** Who sits on the council, who argues against it (absent = the chair's model) and who chairs it. */
  council?: CouncilSeats;
  /** Names of skills (skills/<name>.md) given to each role. */
  skills: { build: string[]; audit: string[] };
  /** The preset the person picked, for the GUI. */
  preset?: string;
}

const CONFIG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'config');
export const DEFAULT_ROLES_FILE = path.join(CONFIG, 'roles.json');
export const ROLE_KEYS = ['build', 'coder', 'review', 'audit', 'dispatch', 'concierge'] as const;
const REQUIRED: readonly string[] = ['build', 'audit'];
const DEFAULT_BILLING: Billing = { anthropic: 'subscription', openai: 'subscription', google: 'apiKey' };
const isAuth = (v: unknown): v is AuthMode => v === 'subscription' || v === 'apiKey';

/** A role's `auth` may be left out in the file: it then follows its vendor's billing. */
export function parseRoles(raw: unknown): Roles {
  const o = raw as Record<string, any> | null;
  const errs: string[] = [];
  if (typeof o !== 'object' || o === null) throw new Error('roles: not a JSON object');
  if (o.schema !== 1) errs.push('schema must be 1');
  const billing = { ...DEFAULT_BILLING };
  for (const v of VENDORS) {
    const b = o.billing?.[v];
    if (isAuth(b)) billing[v] = b; else if (b !== undefined) errs.push(`billing.${v} must be subscription or apiKey`);
  }
  const roles: Partial<Record<(typeof ROLE_KEYS)[number], RoleDefault>> = {};
  for (const k of ROLE_KEYS) {
    const r = o[k];
    if (r === undefined && !REQUIRED.includes(k)) continue;
    if (typeof r?.model !== 'string' || !r.model) errs.push(`${k} needs a model`);
    else if (r.auth !== undefined && !isAuth(r.auth)) errs.push(`${k}.auth must be subscription or apiKey`);
    else roles[k] = { model: r.model, auth: r.auth ?? billing[vendorOf(r.model)] };
  }
  if (typeof o.preflight?.model !== 'string' || !o.preflight.model) errs.push('preflight.model is required');
  const names = (v: unknown, k: string): string[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) { errs.push(`skills.${k} must be a list of names`); return []; }
    return v as string[];
  };
  const skills = { build: names(o.skills?.build, 'build'), audit: names(o.skills?.audit, 'audit') };
  const c = o.council;
  if (c !== undefined && (!Array.isArray(c.members) || c.members.length < 2 || !c.members.every((m: unknown) => typeof m === 'string' && m) || typeof c.chair !== 'string' || !c.chair || (c.dissent !== undefined && (typeof c.dissent !== 'string' || !c.dissent)))) errs.push('council needs at least two members and a chair');
  if (errs.length) throw new Error('roles: ' + errs.join('; '));
  return {
    schema: 1, billing, ...(roles as Pick<Roles, 'build' | 'audit'>), ...(c ? { council: { members: c.members, ...(c.dissent ? { dissent: c.dissent } : {}), chair: c.chair } } : {}), preflight: { model: o.preflight.model }, skills,
    ...(typeof o.preset === 'string' ? { preset: o.preset } : {}),
  };
}

export function loadRoles(file?: string): Roles {
  return parseRoles(JSON.parse(fs.readFileSync(file ? path.resolve(file) : DEFAULT_ROLES_FILE, 'utf8')));
}

/** Every CLI these roles start, each with its billing: what a project's check has to try. */
export function clisOf(r: Roles): { cli: CliId; auth: AuthMode }[] {
  const all = [r.build, r.coder, r.review, r.audit, ...councilModels(r.council).map((m) => ({ model: m, auth: r.billing[vendorOf(m)] }))];
  const found = new Map<string, { cli: CliId; auth: AuthMode }>();
  for (const x of all) if (x) { const cli = cliFor(x.model); found.set(`${cli}:${x.auth}`, { cli, auth: x.auth }); }
  return [...found.values()];
}

// ---- the person's choice ----

export const rolesFile = (root: string) => path.join(root, 'studio-roles.json');
export const rolesFor = (root: string): Roles => loadRoles(fs.existsSync(rolesFile(root)) ? rolesFile(root) : undefined);
/** `--roles FILE` for a run of a project under this root; nothing while the person has not chosen. */
export const rolesArgs = (root: string): string[] => (fs.existsSync(rolesFile(root)) ? ['--roles', rolesFile(root)] : []);

export const loadPresets = (): Preset[] => modelCatalog().presets;
/** Follow a preset as it is now (after an approved change of the model list). */
export function usePreset(root: string, id: string): void {
  const p = loadPresets().find((x) => x.id === id);
  if (!p) throw new Error('その組み合わせはありません');
  const { council, ...models } = p.roles;
  saveRoles(root, { preset: id, billing: rolesFor(root).billing, models, council: council as RolesChoice['council'] });
}

export interface RolesChoice { preset?: string; billing: unknown; models: Record<string, unknown>; council?: { members: unknown; dissent?: unknown; chair: unknown } }
/** Saves the person's choice. Only models the studio knows the price of: a cap needs one. */
export function saveRoles(root: string, choice: RolesChoice): Roles {
  const out: Record<string, unknown> = { schema: 1, ...(choice.preset ? { preset: choice.preset } : {}), billing: choice.billing, preflight: loadRoles().preflight };
  for (const k of ROLE_KEYS) if (typeof choice.models?.[k] === 'string' && choice.models[k]) out[k] = { model: choice.models[k] };
  if (choice.council) out.council = choice.council;
  const r = parseRoles(out);
  const used = [...ROLE_KEYS.map((k) => r[k]?.model), ...councilModels(r.council)].filter((m): m is string => !!m);
  const unknown = [...new Set(used.filter((m) => !modelInfo(m)))];
  if (unknown.length) throw new Error(`these models are not in the studio's list: ${unknown.join(', ')}`);
  fs.writeFileSync(rolesFile(root), JSON.stringify(out, null, 2) + '\n');
  return r;
}

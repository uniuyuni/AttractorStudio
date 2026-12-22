/**
 * Which model each role uses, and how each vendor is paid. Three layers, the later one wins:
 *   config/roles.json                     the studio's defaults
 *   <projects root>/studio-roles.json     the person's choice in the GUI, for every project
 *   <projects root>/studio-presets/ID.json  a combination the person saved under a name; a project that names one uses it
 *                                         instead of studio-roles.json. Same form, plus `label`.
 *   flags on the command line             one run
 * The CLI is not a setting: it follows from the model (models.ts).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cliFor, modelCatalog, isEffort, modelInfo, VENDORS, vendorOf, type Billing, type CliId, type Effort } from './models.ts';
import type { AuthMode } from './types.ts';

export interface CouncilSeats { members: string[]; dissent?: string; chair: string; /** For every seat. Absent = each model's own default. */ effort?: Effort }
export const councilModels = (c: CouncilSeats | undefined): string[] => (c ? [...c.members, ...(c.dissent ? [c.dissent] : []), c.chair] : []);
export interface RoleDefault { model: string; auth: AuthMode; /** Absent = the model's own default. */ effort?: Effort }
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
  /** The saved combination this choice came from, for the GUI. */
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
    else if (r.effort !== undefined && !isEffort(r.effort)) errs.push(`${k}.effort is not a known level`);
    else roles[k] = { model: r.model, auth: r.auth ?? billing[vendorOf(r.model)], ...(r.effort ? { effort: r.effort } : {}) };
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
  if (c?.effort !== undefined && !isEffort(c.effort)) errs.push('council.effort is not a known level');
  if (errs.length) throw new Error('roles: ' + errs.join('; '));
  return {
    schema: 1, billing, ...(roles as Pick<Roles, 'build' | 'audit'>), ...(c ? { council: { members: c.members, ...(c.dissent ? { dissent: c.dissent } : {}), chair: c.chair, ...(c.effort ? { effort: c.effort } : {}) } } : {}), preflight: { model: o.preflight.model }, skills,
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
/** The roles of a project under this root: the combination it names, or else the person's choice for all projects. */
export const rolesFor = (root: string, preset?: string): Roles => loadRoles(preset ? presetPath(root, preset) : fs.existsSync(rolesFile(root)) ? rolesFile(root) : undefined);
/** The same as `--roles FILE` for a run; nothing while the person has not chosen. */
export const rolesArgs = (root: string, preset?: string): string[] => (preset ? ['--roles', presetPath(root, preset)] : fs.existsSync(rolesFile(root)) ? ['--roles', rolesFile(root)] : []);

export interface RolesChoice { preset?: string; billing: unknown; models: Record<string, unknown>; /** By role, like `models`; '' or absent = the model's own default. */ efforts?: Record<string, unknown>; council?: { members: unknown; dissent?: unknown; chair: unknown; effort?: unknown } }
/** The choice as a roles file. Only models the studio knows the price of: a cap needs one. */
function rolesJson(choice: RolesChoice, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = { schema: 1, ...extra, billing: choice.billing, preflight: loadRoles().preflight };
  for (const k of ROLE_KEYS) if (typeof choice.models?.[k] === 'string' && choice.models[k]) out[k] = { model: choice.models[k], ...(choice.efforts?.[k] ? { effort: choice.efforts[k] } : {}) };
  if (choice.council) { const { effort, ...seats } = choice.council; out.council = { ...seats, ...(effort ? { effort } : {}) }; }
  const r = parseRoles(out);
  const used = [...ROLE_KEYS.map((k) => r[k]?.model), ...councilModels(r.council)].filter((m): m is string => !!m);
  const unknown = [...new Set(used.filter((m) => !modelInfo(m)))];
  if (unknown.length) throw new Error(`these models are not in the studio's list: ${unknown.join(', ')}`);
  return out;
}
const write = (file: string, v: unknown) => fs.writeFileSync(file, JSON.stringify(v, null, 2) + '\n');
/** Saves the person's choice for all projects. */
export function saveRoles(root: string, choice: RolesChoice): Roles {
  const out = rolesJson(choice, choice.preset ? { preset: choice.preset } : {});
  write(rolesFile(root), out);
  return parseRoles(out);
}

// ---- combinations saved under a name ----

export const PRESET_ID = /^p-[a-z0-9]{1,20}$/;
const presetsDir = (root: string) => path.join(root, 'studio-presets');
/** The file of a saved combination, or a refusal: a project that names a missing one must not quietly run on other models. */
export function presetPath(root: string, id: string): string {
  const f = path.join(presetsDir(root), `${id}.json`);
  if (!PRESET_ID.test(id) || !fs.existsSync(f)) throw new Error('指定したモデルの組み合わせが見つかりません。プロジェクトの設定で選び直してください');
  return f;
}
export interface SavedPreset { id: string; label: string; roles: Roles }
export function listPresets(root: string): SavedPreset[] {
  const dir = presetsDir(root);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json') && PRESET_ID.test(f.slice(0, -5))).flatMap((f) => {
    try { const raw = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); return [{ id: f.slice(0, -5), label: String(raw.label), roles: parseRoles(raw) }]; } catch { return []; }
  }).sort((a, b) => a.label.localeCompare(b.label, 'ja'));
}
/** Saves a new combination, or changes the one with this id. The choice for all projects follows when it came from it. */
export function savePreset(root: string, choice: RolesChoice & { id?: string; label: unknown }): string {
  const label = typeof choice.label === 'string' ? choice.label.trim() : '';
  if (!label || label.length > 40 || /[\n\r]/.test(label)) throw new Error('組み合わせの名前は、1行で40文字までにしてください');
  if (choice.id) presetPath(root, choice.id);
  if (listPresets(root).some((p) => p.label === label && p.id !== choice.id)) throw new Error(`同じ名前の組み合わせがもうあります: ${label}`);
  const out = rolesJson(choice, { label });
  let n = Date.now();
  while (!choice.id && fs.existsSync(path.join(presetsDir(root), `p-${n.toString(36)}.json`))) n++;
  const id = choice.id ?? `p-${n.toString(36)}`;
  fs.mkdirSync(presetsDir(root), { recursive: true });
  write(path.join(presetsDir(root), `${id}.json`), out);
  if (fs.existsSync(rolesFile(root)) && rolesFor(root).preset === id) saveRoles(root, { ...choice, preset: id });
  return id;
}
export const removePreset = (root: string, id: string): void => fs.rmSync(presetPath(root, id));

/** config/roles.json: which CLI and model each role uses by default. Flags on the command line win. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AuthMode } from './types.ts';

export interface RoleDefault { cli: string; model: string; auth: AuthMode }
export interface Roles {
  schema: 1; build: RoleDefault; audit: RoleDefault; preflight: { model: string };
  /** When present, the build step is split: `build` plans, `coder` writes the code. */
  coder?: RoleDefault;
  /** Chooses the playbook and the team before a run (catalog/, prompts/dispatcher.md). */
  dispatch?: RoleDefault;
  /** The project chat's concierge and the transcript summarizer: cheap, confined, reads digests only. */
  concierge?: RoleDefault;
  /** Who sits on the council and who chairs it. */
  council?: { members: string[]; chair: string };
  /** Names of skills (skills/<name>.md) given to each role. */
  skills: { build: string[]; audit: string[] };
}

export const DEFAULT_ROLES_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'config', 'roles.json');

export function parseRoles(raw: unknown): Roles {
  const o = raw as Record<string, any> | null;
  const errs: string[] = [];
  if (typeof o !== 'object' || o === null) throw new Error('roles: not a JSON object');
  if (o.schema !== 1) errs.push('schema must be 1');
  for (const k of ['build', 'audit', 'coder', 'dispatch', 'concierge'] as const) {
    if ((k === 'coder' || k === 'dispatch' || k === 'concierge') && o[k] === undefined) continue;
    const r = o[k];
    if (typeof r?.cli !== 'string' || typeof r?.model !== 'string' || !r.model) errs.push(`${k} needs cli and model`);
    if (r?.auth !== 'subscription' && r?.auth !== 'apiKey') errs.push(`${k}.auth must be subscription or apiKey`);
  }
  if (typeof o.preflight?.model !== 'string' || !o.preflight.model) errs.push('preflight.model is required');
  const names = (v: unknown, k: string): string[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) { errs.push(`skills.${k} must be a list of names`); return []; }
    return v as string[];
  };
  const skills = { build: names(o.skills?.build, 'build'), audit: names(o.skills?.audit, 'audit') };
  if (errs.length) throw new Error('roles: ' + errs.join('; '));
  if (o.council !== undefined && (!Array.isArray(o.council.members) || o.council.members.length < 2 || !o.council.members.every((m: unknown) => typeof m === 'string' && m) || typeof o.council.chair !== 'string' || !o.council.chair)) throw new Error('roles: council needs at least two members and a chair');
  return { schema: 1, build: o.build, audit: o.audit, ...(o.coder ? { coder: o.coder } : {}), ...(o.dispatch ? { dispatch: o.dispatch } : {}), ...(o.concierge ? { concierge: o.concierge } : {}), ...(o.council ? { council: { members: o.council.members, chair: o.council.chair } } : {}), preflight: { model: o.preflight.model }, skills };
}

export function loadRoles(file?: string): Roles {
  return parseRoles(JSON.parse(fs.readFileSync(file ? path.resolve(file) : DEFAULT_ROLES_FILE, 'utf8')));
}

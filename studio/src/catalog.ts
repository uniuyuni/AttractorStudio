/**
 * The catalog: every role the studio can use (catalog/roles/*.json) and every way of running a job
 * (catalog/playbooks/*.json). A role says what it is for, what it sees, what it must hand back, what it may touch and
 * which model setting it uses; a playbook says which roles it uses and when to move to another playbook.
 * Roles and playbooks marked "planned" are described for the dispatcher but cannot be chosen yet.
 * Fixed here in code, whatever the files say: only a role that works in its own empty folder and has no shell may use
 * the web, and no active role may use it until the CLI adapter can confine such a role.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STEPS, type Step } from './visibility.ts';
import type { RoleName } from './loopState.ts';

export const CATALOG_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'catalog');
const PROMPTS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'prompts');

export const ROLE_MODELS = ['build', 'coder', 'audit', 'council', 'dissent', 'chair', 'dispatch', 'concierge'] as const;
export type RoleModel = (typeof ROLE_MODELS)[number];
export const FILE_ACCESS = ['workdir', 'copy', 'scratch'] as const;
const RUN_NAMES: readonly RoleName[] = ['build', 'plan', 'code', 'fix', 'council', 'dissent', 'chair', 'audit', 'lens-spec-review', 'lens-code-review', 'research', 'learn', 'inspect', 'verify', 'scenarios',
  'review-code', 'review-errors', 'review-tests', 'review-types', 'review-comments'];

export interface CatalogRole {
  schema: 1;
  id: string;
  /** Japanese name shown in the GUI. */
  name: string;
  status: 'active' | 'planned';
  purpose: string;
  /** Its row in prompts/visibility.json, when it is a step of the loop. */
  sees: Step | null;
  /** Its prompt templates in prompts/. */
  prompts: string[];
  /** What it must hand back. */
  output: string;
  permissions: { files: (typeof FILE_ACCESS)[number]; network: 'none' | 'web-read'; vm: boolean };
  /** When its run counts as finished. */
  done: string;
  /** Which entry of config/roles.json gives its model (null = none yet). */
  model: RoleModel | null;
  /** The run names the loop records for it. */
  runsAs: RoleName[];
}

export interface PlaybookSwitch { when: string; to: string; decidedBy: 'auto' | 'person' | 'council'; changedFilesOver?: number }
export interface Playbook {
  schema: 1;
  id: string;
  name: string;
  status: 'active' | 'planned';
  summary: string;
  /** For the dispatcher: when this playbook fits. */
  when: string;
  roles: string[];
  settings: {
    builder?: 'split' | 'single';
    /** The single builder's model setting (default: build). */
    builderModel?: 'build' | 'coder';
    /** 'free': the single builder decides how to work (plan or not, order, splitting); its prompt gives the usual way as reference only. */
    approach?: 'free';
    /** A role that reads only the specification writes usage scenarios no builder sees; the auditor tries them (src/scenarios.ts). */
    scenarios?: boolean;
    council?: boolean;
    maxRounds?: number;
    /** The run needs a written request (what to change) besides the specification. */
    needsRequest?: boolean;
    /** Works on an existing project: it has its own spec and criteria in catalog/specs/ when the project has none. */
    existing?: boolean;
    /** A rule on which files may change, checked by the studio before every audit (see src/nextRun.ts guardViolations). */
    guard?: 'tests-only' | 'tests-unchanged';
    /** 'draft': no loop and no auditor; one confined role writes a draft that the person edits and approves. */
    runner?: 'loop' | 'draft';
  };
  switches: PlaybookSwitch[];
}

export interface Catalog { roles: CatalogRole[]; playbooks: Playbook[] }

const ID_RE = /^[a-z][a-z0-9-]{0,39}$/;

function readDir<T>(dir: string): T[] {
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => {
    try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as T; } catch (e) { throw new Error(`catalog: ${f} is not valid JSON: ${(e as Error).message}`); }
  });
}

/** Checks the whole catalog; throws one Error listing every problem. */
export function checkCatalog(c: Catalog, promptsDir = PROMPTS): Catalog {
  const errs: string[] = [];
  const ids = new Set<string>();
  for (const r of c.roles) {
    const at = `role ${r?.id ?? '?'}`;
    if (r?.schema !== 1) errs.push(`${at}: schema must be 1`);
    if (typeof r?.id !== 'string' || !ID_RE.test(r.id)) { errs.push(`${at}: bad id`); continue; }
    if (ids.has(r.id)) errs.push(`${at}: duplicate id`);
    ids.add(r.id);
    if (r.status !== 'active' && r.status !== 'planned') errs.push(`${at}: status must be active or planned`);
    for (const k of ['name', 'purpose', 'output', 'done'] as const) if (typeof r[k] !== 'string' || !r[k].trim()) errs.push(`${at}: ${k} is required`);
    if (r.sees !== null && !STEPS.includes(r.sees)) errs.push(`${at}: sees must be a step of prompts/visibility.json or null`);
    if (!Array.isArray(r.prompts)) errs.push(`${at}: prompts must be a list`);
    else for (const p of r.prompts) if (!fs.existsSync(path.join(promptsDir, p))) errs.push(`${at}: prompt ${p} does not exist`);
    if (r.status === 'active' && (!Array.isArray(r.prompts) || r.prompts.length === 0)) errs.push(`${at}: an active role needs its prompt`);
    if (r.model !== null && !ROLE_MODELS.includes(r.model)) errs.push(`${at}: model must be one of ${ROLE_MODELS.join(', ')} or null`);
    if (!Array.isArray(r.runsAs) || !r.runsAs.every((n) => RUN_NAMES.includes(n))) errs.push(`${at}: runsAs must name loop runs`);
    const p = r.permissions;
    if (!p || !FILE_ACCESS.includes(p.files) || (p.network !== 'none' && p.network !== 'web-read') || typeof p.vm !== 'boolean') { errs.push(`${at}: bad permissions`); continue; }
    if (p.network === 'web-read') {
      if (p.files !== 'scratch') errs.push(`${at}: a role that uses the web must work in its own empty folder`);
      // The web profile (src/adapters/claude.ts) gives web search and fetch and takes every tool that runs a program.
      if (r.runsAs.some((n) => n !== 'research')) errs.push(`${at}: a role that uses the web can only run as "research"`);
    }
  }
  for (const n of RUN_NAMES) if (!c.roles.some((r) => r.status === 'active' && r.runsAs?.includes(n))) errs.push(`no active role runs as "${n}"`);
  const pids = new Set<string>();
  for (const p of c.playbooks) {
    const at = `playbook ${p?.id ?? '?'}`;
    if (p?.schema !== 1) errs.push(`${at}: schema must be 1`);
    if (typeof p?.id !== 'string' || !ID_RE.test(p.id)) { errs.push(`${at}: bad id`); continue; }
    if (pids.has(p.id)) errs.push(`${at}: duplicate id`);
    pids.add(p.id);
    if (p.status !== 'active' && p.status !== 'planned') errs.push(`${at}: status must be active or planned`);
    for (const k of ['name', 'summary', 'when'] as const) if (typeof p[k] !== 'string' || !p[k].trim()) errs.push(`${at}: ${k} is required`);
    if (!Array.isArray(p.roles) || !p.roles.length) errs.push(`${at}: roles are required`);
    else for (const id of p.roles) {
      const r = c.roles.find((x) => x.id === id);
      if (!r) errs.push(`${at}: unknown role ${id}`);
      else if (p.status === 'active' && r.status !== 'active') errs.push(`${at}: an active playbook cannot use the planned role ${id}`);
    }
    const s = p.settings ?? {};
    if (s.builder !== undefined && s.builder !== 'split' && s.builder !== 'single') errs.push(`${at}: builder must be split or single`);
    if (s.builderModel !== undefined && s.builderModel !== 'build' && s.builderModel !== 'coder') errs.push(`${at}: builderModel must be build or coder`);
    if (s.approach !== undefined && (s.approach !== 'free' || s.builder !== 'single')) errs.push(`${at}: approach can only be free, with a single builder`);
    if (s.maxRounds !== undefined && !(Number.isInteger(s.maxRounds) && s.maxRounds >= 1 && s.maxRounds <= 10)) errs.push(`${at}: maxRounds must be 1 to 10`);
    if (s.guard !== undefined && s.guard !== 'tests-only' && s.guard !== 'tests-unchanged') errs.push(`${at}: guard must be tests-only or tests-unchanged`);
    if (s.runner !== undefined && s.runner !== 'loop' && s.runner !== 'draft') errs.push(`${at}: runner must be loop or draft`);
    // A draft is approved by the person instead of an auditor; everything that changes code ends with the auditor.
    if (p.status === 'active' && s.runner !== 'draft' && !p.roles?.includes('auditor')) errs.push(`${at}: every active playbook ends with the auditor`);
    if (!Array.isArray(p.switches)) errs.push(`${at}: switches must be a list`);
  }
  for (const p of c.playbooks) for (const sw of p.switches ?? []) {
    if (!pids.has(sw.to)) errs.push(`playbook ${p.id}: switch to unknown playbook ${sw.to}`);
    if (!['auto', 'person', 'council'].includes(sw.decidedBy)) errs.push(`playbook ${p.id}: decidedBy must be auto, person or council`);
    if (sw.to === 'define' && sw.decidedBy !== 'person') errs.push(`playbook ${p.id}: going back to the specification is decided by a person`);
    if (sw.changedFilesOver !== undefined && !(Number.isInteger(sw.changedFilesOver) && sw.changedFilesOver > 0)) errs.push(`playbook ${p.id}: changedFilesOver must be a positive whole number`);
  }
  if (errs.length) throw new Error('catalog: ' + errs.join('; '));
  return c;
}

export function loadCatalog(dir = CATALOG_DIR): Catalog {
  return checkCatalog({ roles: readDir<CatalogRole>(path.join(dir, 'roles')), playbooks: readDir<Playbook>(path.join(dir, 'playbooks')) });
}

export function playbook(c: Catalog, id: string): Playbook {
  const p = c.playbooks.find((x) => x.id === id);
  if (!p) throw new Error(`no playbook "${id}"`);
  if (p.status !== 'active') throw new Error(`the playbook "${id}" is planned and cannot be used yet`);
  return p;
}

/** The automatic move out of a playbook when its work grows (the first switch decided "auto" with a file limit). */
export function escalation(p: Playbook): PlaybookSwitch | null {
  return p.switches.find((s) => s.decidedBy === 'auto' && s.changedFilesOver !== undefined) ?? null;
}

/** A short text of the catalog for the dispatcher. */
export function renderCatalog(c: Catalog): string {
  const pb = c.playbooks.map((p) => `- ${p.id} (${p.name}) [${p.status}]: ${p.summary} When: ${p.when} Roles: ${p.roles.join(', ')}.` +
    (p.settings.needsRequest ? ' Needs a written request.' : '') +
    (p.switches.length ? ' Moves: ' + p.switches.map((s) => `${s.when} -> ${s.to} (${s.decidedBy})`).join('; ') + '.' : '')).join('\n');
  const roles = c.roles.map((r) => `- ${r.id} (${r.name}) [${r.status}]: ${r.purpose}`).join('\n');
  return `### Playbooks\n${pb}\n\n### Roles\n${roles}\n`;
}

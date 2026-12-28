/**
 * The dispatcher: before a run, one confined role reads the project, the request and the ledger and proposes a team
 * (team.json): the playbook, the models, the optional reviews, the council and the rounds. A person sees it in the GUI
 * with a cost estimate and starts the run with it (or changes it). The checks here are fixed in code: only active
 * playbooks, only models the studio is configured with, and a request when the playbook needs one. An auditor weaker
 * than the builder is shown as a warning: the person decides.
 */
import fs from 'node:fs';
import path from 'node:path';
import { escalation, renderCatalog, type Catalog } from './catalog.ts';
import type { LedgerEntry } from './ledger.ts';
import { PROMPTS_DIR, renderTemplate } from './prompts.ts';
import { COUNCIL_BUDGET_USD } from './council.ts';
import { councilModels, type Roles } from './roles.ts';

export const TEAM_FILE = 'team.json';
export const DISPATCH_BUDGET_USD = 0.6;

export interface Team {
  schema: 1;
  playbook: string;
  models: { build: string; coder: string; audit: string };
  specReview: boolean;
  codeReview: boolean;
  council: boolean;
  maxRounds: number;
  reasons: string;
  notes: string;
}

/** Every model the studio is configured with (config/roles.json): the dispatcher may choose only from these. */
export function allowedModels(r: Roles): string[] {
  const all = [r.build.model, r.coder?.model, r.audit.model, r.dispatch?.model, ...councilModels(r.council)];
  return [...new Set(all.filter((m): m is string => !!m))];
}

export interface TeamCheck { team: Team | null; problems: string[]; warnings: string[] }

/** Checks a proposed team. Problems block the start; warnings are shown beside it. */
export function checkTeam(raw: unknown, c: Catalog, models: string[], hasRequest: boolean): TeamCheck {
  const problems: string[] = [];
  const warnings: string[] = [];
  const o = raw as Record<string, any> | null;
  if (typeof o !== 'object' || o === null) return { team: null, problems: ['team.json is not a JSON object'], warnings };
  if (o.schema !== 1) problems.push('schema must be 1');
  const p = c.playbooks.find((x) => x.id === o.playbook);
  if (!p) problems.push(`unknown playbook "${o.playbook}"`);
  else if (p.status !== 'active') problems.push(`the playbook "${p.id}" (${p.name}) is planned and cannot be used yet`);
  else if (p.settings.runner === 'draft') problems.push(`the playbook "${p.id}" (${p.name}) makes a draft and is started from the project chat`);
  else if (p.settings.needsRequest && !hasRequest) problems.push(`the playbook "${p.id}" (${p.name}) needs a written request`);
  for (const k of ['build', 'coder', 'audit'] as const) {
    const m = o.models?.[k];
    if (typeof m !== 'string' || !models.includes(m)) problems.push(`models.${k} must be one of: ${models.join(', ')}`);
  }
  for (const k of ['specReview', 'codeReview', 'council'] as const) if (typeof o[k] !== 'boolean') problems.push(`${k} must be true or false`);
  if (!(Number.isInteger(o.maxRounds) && o.maxRounds >= 1 && o.maxRounds <= 10)) problems.push('maxRounds must be a whole number from 1 to 10');
  if (typeof o.reasons !== 'string' || !o.reasons.trim()) problems.push('reasons are required');
  if (o.notes !== undefined && typeof o.notes !== 'string') problems.push('notes must be text');
  if (problems.length) return { team: null, problems, warnings };
  const rank = (m: string) => (/opus|fable/.test(m) ? 2 : /sonnet/.test(m) ? 1 : 0);
  if (rank(o.models.audit) < rank(o.models.build)) warnings.push('監査のモデルが設計のモデルより弱くなっています');
  const team: Team = {
    schema: 1, playbook: o.playbook, models: { build: o.models.build, coder: o.models.coder, audit: o.models.audit },
    specReview: o.specReview, codeReview: o.codeReview, council: o.council, maxRounds: o.maxRounds,
    reasons: o.reasons.trim().slice(0, 2000), notes: (o.notes ?? '').trim().slice(0, 2000),
  };
  return { team, problems, warnings };
}

/**
 * A rough cost estimate from the runs so far (mdtoc trials 4b-7): per round about $0.75 plan + $0.45 code + $0.35 review
 * + $0.3 fix, or $0.9 for a single Opus builder ($0.4 with Sonnet), plus $0.7 audit; $0.3 a round for the code review
 * after the audit; about $2.2 once for the specification review; a council costs at most COUNCIL_BUDGET_USD.
 */
export function estimateUsd(t: Pick<Team, 'playbook' | 'models' | 'specReview' | 'codeReview' | 'council' | 'maxRounds'>, c: Catalog): { typical: number; worst: number } {
  const p = c.playbooks.find((x) => x.id === t.playbook);
  if (p?.id === 'review') return { typical: 8, worst: 15 }; // five reviewers and the verifier; a guess from one inspection ($2.24)
  const single = p?.settings.builder === 'single';
  const singleModel = p?.settings.builderModel === 'coder' ? t.models.coder : t.models.build;
  const build = single ? (/sonnet|haiku/.test(singleModel) ? 0.4 : 0.9) : 1.85;
  const perRound = build + 0.7 + (t.codeReview ? 0.3 : 0);
  const once = t.specReview ? 2.2 : 0;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  let worst = once + perRound * t.maxRounds + (t.council ? COUNCIL_BUDGET_USD : 0);
  // A playbook that can move on by itself (a quick fix to a full build): the worst case is the move after round 1.
  const up = p && escalation(p) ? c.playbooks.find((x) => x.id === escalation(p)!.to) : undefined;
  if (up && t.maxRounds > 1) {
    const upPerRound = (up.settings.builder === 'single' ? build : 1.85) + 0.7 + (t.codeReview ? 0.3 : 0);
    worst = Math.max(worst, once + perRound + upPerRound * (t.maxRounds - 1) + (up.settings.council === false ? 0 : COUNCIL_BUDGET_USD));
  }
  return { typical: r2(once + perRound * Math.min(2, t.maxRounds)), worst: r2(worst) };
}

export interface DispatchInput {
  catalog: Catalog;
  /** Project name, the specification (cut), the criteria count, and what the work folder holds. */
  project: { name: string; spec: string; criteria: number; workFiles: number; workSample: string[] };
  request: string | null;
  history: LedgerEntry[];
  capUsd: number;
  models: string[];
  selection?: string;
}

const cut = (t: string, n: number) => (t.length > n ? t.slice(0, n) + '\n[...cut]' : t);

export function dispatchPrompt(i: DispatchInput): string {
  const project = `Name: ${i.project.name}\nAcceptance criteria: ${i.project.criteria} items\n` +
    `Work folder: ${i.project.workFiles} files${i.project.workSample.length ? ' (for example: ' + i.project.workSample.join(', ') + ')' : ''}\n\n` +
    `Specification:\n${cut(i.project.spec.trim(), 6000)}`;
  const history = i.history.length
    ? i.history.slice(0, 5).map((e) => `- ${e.runId}: ${e.outcome} (${e.reason}), rounds ${e.rounds}, passes ${e.passCounts.join(' -> ')} of ${e.task.criteria}, $${e.cost.totalUsd}` +
      `, build ${e.config.build.model}, audit ${e.config.audit.model}` + (e.config.playbook ? `, playbook ${e.config.playbook}` : '')).join('\n')
    : '(none)';
  return renderTemplate(fs.readFileSync(path.join(PROMPTS_DIR, 'dispatcher.md'), 'utf8'), {
    catalog: renderCatalog(i.catalog),
    selection: i.selection ?? fs.readFileSync(path.join(PROMPTS_DIR, 'selection.md'), 'utf8'),
    project,
    request: i.request?.trim() ? cut(i.request.trim(), 4000) : '(none: build what the specification asks)',
    history,
    cap: String(i.capUsd),
    models: i.models.join(', '),
  });
}

/** What the work folder holds, for the dispatcher (names only, no contents). */
export function workFolderSummary(workdir: string, max = 15): { workFiles: number; workSample: string[] } {
  const out: string[] = [];
  let n = 0;
  const walk = (d: string, depth: number) => {
    if (!fs.existsSync(d) || depth > 4) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === '__pycache__') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else { n++; if (out.length < max) out.push(path.relative(workdir, p)); }
    }
  };
  walk(workdir, 0);
  return { workFiles: n, workSample: out };
}

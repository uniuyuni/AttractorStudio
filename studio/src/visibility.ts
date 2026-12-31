/**
 * Who sees what: one table (prompts/visibility.json) says which pieces of information each step of a round
 * is given. The loop asks `sees(step, item)` instead of deciding case by case, the improver may propose edits
 * to the table, and its hash goes into the ledger with the prompts.
 *
 * What the table can NOT change is fixed here: every step gets what it cannot work without (MANDATORY), and the
 * steps whose value is their independence never get the other side's reasoning (FORBIDDEN). Those rules keep the
 * reviewer and the auditor independent of the builders, whatever the table says.
 */
import fs from 'node:fs';
import path from 'node:path';
import { PROMPTS_DIR } from './prompts.ts';

export const VISIBILITY_FILE = 'visibility.json';

export const STEPS = ['build', 'plan', 'code', 'fix', 'review', 'audit', 'council', 'dissent', 'chair'] as const;
export type Step = (typeof STEPS)[number];

/** Every piece of information a step can be given, with what it is. */
export const ITEMS = {
  task: "the round's instructions: specification, criteria, the previous audit and what to work on",
  spec: 'the specification (for the steps that do not get the whole task)',
  criteria: 'the acceptance criteria (for the steps that do not get the whole task)',
  prevAudit: 'the previous accepted audit (verdicts, findings, mutations)',
  specReview: 'notes of the specification review (first round only)',
  codeReview: 'notes of the code review of the previous accepted round',
  councilDecision: "the council's decision for this round",
  workOrder: "the lead's work order",
  coderReport: "the coder's report of what it did",
  review: 'the independent code review of this round',
  prevVersion: 'the previous accepted version of the files, beside the current ones (.prev/)',
  prevFindings: 'the findings of the previous audit, to re-check',
  changedFiles: 'the list of files that changed since the previous accepted version',
  builderReport: 'the final report of the build step, whose claims the auditor checks',
  reports: "the last accepted round's build report and work order",
  scenarios: 'usage scenarios written from the specification before the work began (src/scenarios.ts); no step that builds, reviews or advises ever sees them',
} as const;
export type Item = keyof typeof ITEMS;

export const MANDATORY: Record<Step, Item[]> = {
  build: ['task'],
  plan: ['task'],
  code: ['workOrder'],
  fix: ['review'],
  review: ['spec'],
  audit: ['spec', 'criteria', 'prevVersion', 'prevFindings'],
  council: ['spec', 'criteria', 'prevAudit'],
  dissent: ['spec', 'criteria'],
  chair: ['spec', 'criteria', 'prevAudit'],
};

/**
 * The reviewer judges the code, not the intentions; the auditor judges the result against the spec, nothing else.
 * The usage scenarios are the auditor's alone: a step that builds, or whose words reach a builder, never gets them.
 */
export const FORBIDDEN: Record<Step, Item[]> = {
  build: ['review', 'coderReport', 'workOrder', 'scenarios'],
  plan: ['review', 'coderReport', 'workOrder', 'scenarios'],
  code: ['review', 'coderReport', 'scenarios'],
  fix: ['scenarios'],
  review: ['task', 'workOrder', 'coderReport', 'councilDecision', 'specReview', 'codeReview', 'prevAudit', 'builderReport', 'reports', 'scenarios'],
  audit: ['task', 'workOrder', 'coderReport', 'review', 'codeReview', 'councilDecision', 'specReview', 'reports'],
  council: ['review', 'scenarios'],
  dissent: ['review', 'reports', 'scenarios'],
  chair: ['review', 'scenarios'],
};

/** Items a step can use at all (the loop has nothing else to give it). */
export const USABLE: Record<Step, Item[]> = {
  build: ['task', 'specReview', 'codeReview', 'councilDecision'],
  plan: ['task', 'specReview', 'codeReview', 'councilDecision'],
  code: ['task', 'spec', 'criteria', 'workOrder', 'specReview', 'codeReview', 'councilDecision'],
  fix: ['task', 'spec', 'criteria', 'workOrder', 'coderReport', 'review', 'specReview', 'codeReview', 'councilDecision'],
  review: ['spec', 'prevVersion'],
  audit: ['spec', 'criteria', 'prevVersion', 'prevFindings', 'changedFiles', 'builderReport', 'scenarios'],
  council: ['spec', 'criteria', 'prevAudit', 'reports'],
  dissent: ['spec', 'criteria', 'prevAudit'],
  chair: ['spec', 'criteria', 'prevAudit', 'reports'],
};

export interface Visibility { schema: 1; steps: Record<Step, Item[]> }

/** Returns the table, or throws one Error listing every problem. */
export function parseVisibility(raw: unknown): Visibility {
  const errs: string[] = [];
  const o = raw as { schema?: unknown; steps?: Record<string, unknown> } | null;
  if (typeof o !== 'object' || o === null || Array.isArray(o)) throw new Error('visibility: top level must be an object');
  if (o.schema !== 1) errs.push('schema must be 1');
  const steps = (typeof o.steps === 'object' && o.steps !== null ? o.steps : {}) as Record<string, unknown>;
  for (const k of Object.keys(steps)) if (!(STEPS as readonly string[]).includes(k)) errs.push(`unknown step "${k}"`);
  const out = {} as Record<Step, Item[]>;
  for (const step of STEPS) {
    // A run that began before the council had a dissenter keeps its own copy of the table, without that row.
    const list = step === 'dissent' ? steps[step] ?? USABLE.dissent : steps[step];
    if (!Array.isArray(list) || !list.every((x) => typeof x === 'string')) { errs.push(`steps.${step} must be a list of item names`); continue; }
    const items = list as string[];
    for (const it of items) {
      if (!(it in ITEMS)) errs.push(`steps.${step}: unknown item "${it}"`);
      else if (FORBIDDEN[step].includes(it as Item)) errs.push(`steps.${step}: "${it}" may never be shown to this step (it must stay independent)`);
      else if (!USABLE[step].includes(it as Item)) errs.push(`steps.${step}: "${it}" is not something this step can be given`);
    }
    for (const m of MANDATORY[step]) if (!items.includes(m)) errs.push(`steps.${step}: "${m}" is required`);
    if ((step === 'code' || step === 'fix') && !items.includes('task') && !(items.includes('spec') && items.includes('criteria'))) {
      errs.push(`steps.${step}: without "task" it needs both "spec" and "criteria"`);
    }
    if (new Set(items).size !== items.length) errs.push(`steps.${step}: an item is listed twice`);
    out[step] = items as Item[];
  }
  if (errs.length) throw new Error('visibility.json is invalid:\n- ' + errs.join('\n- '));
  return { schema: 1, steps: out };
}

export function loadVisibility(dir = PROMPTS_DIR): Visibility {
  const file = path.join(dir, VISIBILITY_FILE);
  return parseVisibility(JSON.parse(fs.readFileSync(file, 'utf8')));
}

export function sees(v: Visibility, step: Step, item: Item): boolean {
  return v.steps[step].includes(item);
}

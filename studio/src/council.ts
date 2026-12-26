/**
 * The council: when the work is stuck on something hard, several models answer independently, read each other's answers
 * once, a dissenter tries to break what they converged on, and a chair decides what the next round does. Everything here is pure (prompts and the rules for when to meet);
 * loop.ts runs it.
 *
 * When it meets (signals the facilitator can read from its own records, plus one the lead can raise):
 *   flat        the pass count did not rise in the last round
 *   persistent  a critical/major finding is still open after a round that tried to fix it
 *   regression  the last attempt broke items that had passed and was reverted
 *   lead        the lead's work order asks for one (a high-impact design decision it could not settle)
 * Caps: once per attempt, at most MAX_COUNCILS per run, and a spend cap per council.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Audit } from './audit.ts';
import type { Criteria } from './criteria.ts';
import { renderCriteria } from './criteria.ts';
import type { Attempt, LoopState } from './loopState.ts';
import { modelInfo } from './models.ts';
import { PROMPTS_DIR, renderTemplate } from './prompts.ts';

export const MAX_COUNCILS = 2;
export const COUNCIL_BUDGET_USD = 3.5;
export const DEFAULT_MEMBERS = ['claude-opus-5-6', 'claude-fable-5-2', 'claude-sonnet-5-6'];
export const DEFAULT_CHAIR = 'claude-opus-5-6';

/**
 * What the next seat may spend. `seats` are the models still to answer, the next one first. The money left is shared by
 * price (every seat reads much the same, and a dearer model needs more to write as much), so what one seat saves goes to
 * the later ones and the council as a whole never costs more than its budget.
 */
export function seatBudget(leftUsd: number, seats: string[]): number {
  const need = (model: string) => 10 + (modelInfo(model)?.price[2] ?? 20);
  return Math.max(0.01, (leftUsd * need(seats[0]!)) / seats.reduce((sum, m) => sum + need(m), 0));
}

export type TriggerKind = 'flat' | 'persistent' | 'regression' | 'lead';
export interface Trigger { kind: TriggerKind; detail: string }
export interface CouncilRecord { round: number; attempt: number; triggers: Trigger[]; question: string; decisionFile: string; costUsd: number; members: string[]; /** Absent in councils held before there was one. */ dissent?: string; chair: string; /** How many council logs the run had before this one (an interrupted council leaves some). */ firstLog?: number }

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** Pure: why a council should meet before this attempt's build (empty = it should not). Caps are checked separately. */
export function councilTriggers(s: LoopState, current: Attempt, latestAudit: Audit | null): Trigger[] {
  const t: Trigger[] = [];
  const judged = s.attempts.filter((a) => a !== current && a.judgement);
  const last = judged[judged.length - 1];
  if (last?.judgement?.state === 'flat') t.push({ kind: 'flat', detail: `the pass count stayed at ${last.judgement.passCount} in round ${last.round}` });
  if (current.attempt > 1 && last?.judgement?.state === 'regression') t.push({ kind: 'regression', detail: `round ${last.round} broke ${last.judgement.dropped.join(', ')} and was reverted` });
  if (latestAudit) {
    const heavy = latestAudit.findings.filter((f) => !f.beyondSpec && (f.severity === 'critical' || f.severity === 'major'));
    const stuck = (latestAudit.followUps ?? []).filter((u) => u.status === 'open' && heavy.some((f) => norm(f.text).startsWith(norm(u.finding).slice(0, 60)) || norm(u.finding).startsWith(norm(f.text).slice(0, 60))));
    if (stuck.length) t.push({ kind: 'persistent', detail: `still open after a round that tried to fix it: ${stuck.map((u) => u.finding).join(' | ')}` });
  }
  return t;
}

/** Room for one more council now? */
export function councilAllowed(s: LoopState & { councils?: CouncilRecord[] }, current: Attempt, remainingUsd: number): string | null {
  const c = s.councils ?? [];
  if (c.some((x) => x.round === current.round && x.attempt === current.attempt)) return 'a council already met for this attempt';
  if (c.length >= MAX_COUNCILS) return `the run already held ${MAX_COUNCILS} councils`;
  if (remainingUsd < COUNCIL_BUDGET_USD) return `less than $${COUNCIL_BUDGET_USD} of the budget is left`;
  return null;
}

/** The lead may end its work order with `## Council request` and one question. Returns [order without it, question]. */
export function splitCouncilRequest(plan: string): [string, string | null] {
  const m = /^#{2,3}\s*Council request\s*\n([\s\S]*)$/im.exec(plan);
  if (!m) return [plan, null];
  const q = m[1]!.trim();
  return [plan.slice(0, m.index).trimEnd(), q || null];
}

export function questionFor(triggers: Trigger[]): string {
  const lead = triggers.find((t) => t.kind === 'lead');
  if (lead) return lead.detail;
  return 'The work is not converging (see why the council was called). What should the next round do differently so that the remaining required items pass, without breaking what passes now?';
}

export const triggerText = (triggers: Trigger[]) => triggers.map((t) => `- ${t.kind}: ${t.kind === 'lead' ? "the lead asked for a council on a design decision it could not settle" : t.detail}`).join('\n');

const tpl = (name: string) => fs.readFileSync(path.join(PROMPTS_DIR, `${name}.md`), 'utf8');
const MAX = 12_000;
const clip = (t: string) => (t.length > MAX ? t.slice(0, MAX) + '\n[...cut]' : t);

export interface CouncilContext { triggers: Trigger[]; question: string; spec: string; criteria: Criteria; audit: Audit | null; reports: string }

const auditText = (a: Audit | null) => (a ? '```json\n' + clip(JSON.stringify(a, null, 2)) + '\n```' : '(no audit yet)');

export function memberPrompt(c: CouncilContext): string {
  return renderTemplate(tpl('council-member'), {
    trigger: triggerText(c.triggers), question: c.question, spec: c.spec, criteria: renderCriteria(c.criteria),
    audit: auditText(c.audit), reports: clip(c.reports.trim() || '(none)'),
  });
}

/** Others are shown as A, B, ... in a fixed order that does not reveal which model wrote what. */
export function critiquePrompt(c: CouncilContext, own: string, others: string[]): string {
  return renderTemplate(tpl('council-critique'), {
    trigger: triggerText(c.triggers), question: c.question, own: clip(own),
    others: others.map((o, i) => `### Member ${String.fromCharCode(65 + i)}\n${clip(o)}`).join('\n\n'),
  });
}

const lettered = (answers: string[]) => answers.map((o, i) => `### Member ${String.fromCharCode(65 + i)}\n${clip(o)}`).join('\n\n');

/** The dissenter reads the final answers (names hidden) and looks for what is wrong with them, not for a fourth plan. */
export function dissentPrompt(c: CouncilContext, finals: string[]): string {
  return renderTemplate(tpl('council-dissent'), {
    trigger: triggerText(c.triggers), question: c.question, spec: c.spec, criteria: renderCriteria(c.criteria),
    audit: auditText(c.audit), answers: lettered(finals),
  });
}

export function chairPrompt(c: CouncilContext, finals: string[], dissent: string): string {
  return renderTemplate(tpl('council-chair'), {
    trigger: triggerText(c.triggers), question: c.question, spec: c.spec, criteria: renderCriteria(c.criteria), audit: auditText(c.audit), reports: clip(c.reports.trim() || '(none)'),
    answers: lettered(finals), dissent: clip(dissent),
  });
}

/** Appended to the round's task, so the lead, the coder and the fixer all work from the decision. */
export function decisionSection(decision: string): string {
  return '\n\n## Council decision for this round\n' +
    'A council of several models met because the work was stuck, and its chair decided the approach below. Follow it unless you verify that it is wrong; if so, say exactly what you found in your report. It does not change the specification or the criteria.\n\n' + clip(decision.trim());
}

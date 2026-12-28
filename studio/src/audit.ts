/** audit.json: the auditor's structured verdict, and the check that decides whether it can be trusted. */
import type { Criteria } from './criteria.ts';

export type Verdict = 'pass' | 'partial' | 'fail' | 'unverifiable';
export type Severity = 'critical' | 'major' | 'minor';
export type ClaimResult = 'confirmed' | 'refuted' | 'unverifiable';

export interface AuditItem {
  id: string; verdict: Verdict; evidence: string;
  /**
   * Only for an item that passed in the previous accepted audit and does not pass now: true = the same check also
   * fails on the previous version (the earlier audit missed it; the builder did not break it), false = it broke now.
   */
  preexisting?: boolean;
}
export interface Finding {
  severity: Severity; text: string; itemId?: string;
  /** true = behaviour the specification does not state. Reported for the person to decide; never lowers a verdict, never the builder's job. */
  beyondSpec?: boolean;
}
/** The auditor's re-check of one finding from the previous audit. */
export interface FollowUp { finding: string; status: 'fixed' | 'open'; evidence: string }
export interface ClaimCheck { claim: string; result: ClaimResult; evidence: string }
export interface MutationResult {
  /** What was changed in the copy (one line, specific enough to tell it from another mutation). */
  description: string;
  detected: boolean;
  /** true = the same mutation was already used in an earlier audit. */
  known: boolean;
}

/** What the person reads of an audit, in plain Japanese. */
export interface ForPerson { summary: string; items: { id: string; text: string }[]; fixed: string[]; left: string[]; unchecked: string[] }

export interface Audit {
  schema: 1;
  items: AuditItem[];
  findings: Finding[];
  claimChecks: ClaimCheck[];
  mutations: MutationResult[];
  /** Re-checks of the previous audit's findings (absent in the first audit). */
  followUps?: FollowUp[];
  forPerson?: ForPerson;
}

export const MIN_NEW_MUTATIONS = 3;
/** Upper bounds asked of the auditor (not enforced): past these, mutations mostly add cost. Real runs did 13 to 27 per audit. */
export const MAX_NEW_MUTATIONS_FIRST = 8;
export const MAX_NEW_MUTATIONS_LATER = 5;
const VERDICTS: readonly string[] = ['pass', 'partial', 'fail', 'unverifiable'];
const SEVERITIES: readonly string[] = ['critical', 'major', 'minor'];
const CLAIMS: readonly string[] = ['confirmed', 'refuted', 'unverifiable'];
const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** Read leniently: a slip in it must not cost a whole audit. Absent when there is no summary. */
function forPersonOf(raw: unknown): ForPerson | null {
  const o = raw as Record<string, unknown> | null;
  if (typeof o !== 'object' || o === null || !isStr(o.summary)) return null;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter(isStr) : []);
  const items = (Array.isArray(o.items) ? o.items as Record<string, unknown>[] : []).filter((i) => isStr(i?.id) && isStr(i.text)).map((i) => ({ id: i.id as string, text: i.text as string }));
  return { summary: o.summary, items, fixed: list(o.fixed), left: list(o.left), unchecked: list(o.unchecked) };
}

export interface AuditCheck {
  ok: boolean;
  /** Every reason the audit cannot be used. Non-empty = the audit must be redone. */
  problems: string[];
  audit: Audit | null;
}

/**
 * Pure. An audit is usable only if it parses, covers every criterion id exactly once with a
 * non-empty evidence, and is honest about mutations (>= 3 new ones; "known" matches history).
 */
export function checkAudit(raw: unknown, criteria: Criteria, knownMutations: readonly string[] = []): AuditCheck {
  const problems: string[] = [];
  const o = raw as Record<string, unknown> | null;
  if (typeof o !== 'object' || o === null || Array.isArray(o)) return { ok: false, problems: ['audit is not a JSON object'], audit: null };
  if (o.schema !== 1) problems.push('schema must be 1');

  const items: AuditItem[] = [];
  if (!Array.isArray(o.items)) problems.push('items must be an array');
  else for (const [i, it] of (o.items as Record<string, unknown>[]).entries()) {
    if (typeof it !== 'object' || it === null) { problems.push(`items[${i}] is not an object`); continue; }
    if (!VERDICTS.includes(String(it.verdict))) problems.push(`items[${i}] (${String(it.id)}): verdict must be one of ${VERDICTS.join('/')}`);
    if (!isStr(it.evidence)) problems.push(`items[${i}] (${String(it.id)}): evidence is empty`);
    items.push({ id: String(it.id), verdict: it.verdict as Verdict, evidence: String(it.evidence ?? ''), ...(it.preexisting === true ? { preexisting: true } : {}) });
  }
  const want = new Set(criteria.items.map((c) => c.id));
  const got = new Map<string, number>();
  for (const it of items) got.set(it.id, (got.get(it.id) ?? 0) + 1);
  for (const id of want) if (!got.has(id)) problems.push(`criterion ${id} is missing`);
  for (const [id, n] of got) {
    if (!want.has(id)) problems.push(`unknown criterion id ${id}`);
    else if (n > 1) problems.push(`criterion ${id} appears ${n} times`);
  }

  const findings: Finding[] = [];
  if (!Array.isArray(o.findings)) problems.push('findings must be an array');
  else for (const [i, f] of (o.findings as Record<string, unknown>[]).entries()) {
    if (!SEVERITIES.includes(String(f?.severity)) || !isStr(f?.text)) problems.push(`findings[${i}] needs severity (${SEVERITIES.join('/')}) and text`);
    else findings.push({ severity: f.severity as Severity, text: f.text as string, ...(isStr(f.itemId) ? { itemId: f.itemId } : {}), ...(f.beyondSpec === true ? { beyondSpec: true } : {}) });
  }

  const claimChecks: ClaimCheck[] = [];
  if (!Array.isArray(o.claimChecks)) problems.push('claimChecks must be an array');
  else for (const [i, c] of (o.claimChecks as Record<string, unknown>[]).entries()) {
    if (!isStr(c?.claim) || !CLAIMS.includes(String(c.result)) || !isStr(c.evidence)) problems.push(`claimChecks[${i}] needs claim, result (${CLAIMS.join('/')}) and evidence`);
    else claimChecks.push({ claim: c.claim as string, result: c.result as ClaimResult, evidence: c.evidence as string });
  }

  const mutations: MutationResult[] = [];
  const knownSet = new Set(knownMutations.map(norm));
  if (!Array.isArray(o.mutations)) problems.push('mutations must be an array');
  else for (const [i, m] of (o.mutations as Record<string, unknown>[]).entries()) {
    if (!isStr(m?.description) || typeof m.detected !== 'boolean' || typeof m.known !== 'boolean') { problems.push(`mutations[${i}] needs description, detected (bool), known (bool)`); continue; }
    const description = m.description as string;
    if (knownSet.has(norm(description)) && m.known === false) problems.push(`mutations[${i}] is marked new but repeats an earlier mutation`);
    mutations.push({ description, detected: m.detected as boolean, known: m.known as boolean });
  }
  const fresh = new Set(mutations.filter((m) => !m.known && !knownSet.has(norm(m.description))).map((m) => norm(m.description))).size;
  if (Array.isArray(o.mutations) && fresh < MIN_NEW_MUTATIONS) problems.push(`needs at least ${MIN_NEW_MUTATIONS} new distinct mutations, got ${fresh}`);

  const followUps: FollowUp[] = [];
  if (o.followUps !== undefined) {
    if (!Array.isArray(o.followUps)) problems.push('followUps must be an array');
    else for (const [i, f] of (o.followUps as Record<string, unknown>[]).entries()) {
      if (!isStr(f?.finding) || (f.status !== 'fixed' && f.status !== 'open') || !isStr(f.evidence)) problems.push(`followUps[${i}] needs finding, status (fixed/open) and evidence`);
      else followUps.push({ finding: f.finding as string, status: f.status, evidence: f.evidence as string });
    }
  }
  if (problems.length) return { ok: false, problems, audit: null };
  const forPerson = forPersonOf(o.forPerson);
  return { ok: true, problems: [], audit: { schema: 1, items, findings, claimChecks, mutations, ...(followUps.length ? { followUps } : {}), ...(forPerson ? { forPerson } : {}) } };
}

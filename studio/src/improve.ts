/**
 * Self-improvement, first form: from the records of finished runs, a confined IMPROVER proposes small edits to the
 * instruction templates (the "policy"), a confined REVIEWER in a fresh session accepts or rejects each changed file,
 * and mechanical checks reject anything that breaks the templates. Nothing is applied here: the result is a folder
 * with the accepted files and a diff, which a person adopts (`improve-apply`) and commits.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { LoopState } from './loopState.ts';
import type { Audit } from './audit.ts';
import { readCriteria } from './criteria.ts';
import { auditorPrompt, builderPrompt, PROMPTS_DIR, renderTemplate } from './prompts.ts';
import { parseVisibility } from './visibility.ts';

/** The templates the improver may change. The improver's and reviewer's own instructions are not among them. */
/** What the improver may edit: three instruction templates and the table of who sees what (validated, fixed limits in visibility.ts). */
export const POLICY_FILES = ['builder-first.md', 'builder-next.md', 'auditor.md', 'visibility.json'] as const;
export const MAX_CHANGES = 2;
/** A proposal may not grow or shrink a template by more than this share of its length. */
export const MAX_SIZE_CHANGE = 0.3;

export interface ProposedChange { file: string; problem: string; evidence: string[]; expectedEffect: string; risk: string }
/** An idea the improver may not act on itself: a change to the fixed rules, a project rule, or a new skill. For the person. */
export interface Suggestion { kind: 'fixed-rule' | 'project-rule' | 'skill'; text: string; evidence: string[] }
export interface Proposal { changes: ProposedChange[]; noChangeReason?: string; suggestions?: Suggestion[] }
export interface ReviewEntry { file: string; decision: 'accept' | 'reject'; reasons: string }

const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const placeholders = (text: string): string[] => [...new Set([...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]!))].sort();

/** Copy the policy and the evidence of the given run folders into a fresh work folder for the improver. */
export function prepareImproveDir(dest: string, runRoots: string[], ledgerFile: string | null, promptsDir = PROMPTS_DIR): void {
  if (fs.existsSync(dest) && fs.readdirSync(dest).length) throw new Error(`improve folder is not empty: ${dest}`);
  fs.mkdirSync(path.join(dest, 'policy'), { recursive: true });
  for (const f of POLICY_FILES) fs.copyFileSync(path.join(promptsDir, f), path.join(dest, 'policy', f));
  for (const root of runRoots) {
    const loop = path.join(root, 'loop');
    const s = JSON.parse(fs.readFileSync(path.join(loop, 'state.json'), 'utf8')) as LoopState;
    const ev = path.join(dest, 'evidence', s.runId);
    fs.mkdirSync(ev, { recursive: true });
    for (const sub of ['audits', 'reports']) {
      const from = path.join(loop, sub);
      if (fs.existsSync(from)) fs.cpSync(from, path.join(ev, sub), { recursive: true });
    }
    for (const f of ['summary.md']) if (fs.existsSync(path.join(root, f))) fs.copyFileSync(path.join(root, f), path.join(ev, f));
    for (const f of ['spec.md', 'criteria.json']) if (fs.existsSync(path.join(loop, f))) fs.copyFileSync(path.join(loop, f), path.join(ev, f));
    const judgements = s.attempts.map((a) => ({ round: a.round, attempt: a.attempt, judgement: a.judgement, auditProblems: a.auditProblems }));
    fs.writeFileSync(path.join(ev, 'judgements.json'), JSON.stringify({ final: s.final, judgements }, null, 2) + '\n');
  }
  renderExample(dest, runRoots, promptsDir);
  if (ledgerFile && fs.existsSync(ledgerFile)) fs.copyFileSync(ledgerFile, path.join(dest, 'ledger.jsonl'));
  else fs.writeFileSync(path.join(dest, 'ledger.jsonl'), '');
}

/**
 * Parts of the round-2 prompts are put together by code (the comparison with the previous version, the follow-up list).
 * Show the improver one fully expanded example from real evidence, so it does not propose what is already there.
 */
function renderExample(dest: string, runRoots: string[], promptsDir: string): void {
  for (const root of runRoots) {
    const loop = path.join(root, 'loop');
    const audits = fs.existsSync(path.join(loop, 'audits')) ? fs.readdirSync(path.join(loop, 'audits')).filter((f) => f.endsWith('.json')).sort() : [];
    if (!audits.length || !fs.existsSync(path.join(loop, 'spec.md')) || !fs.existsSync(path.join(loop, 'criteria.json'))) continue;
    try {
      const input = {
        spec: fs.readFileSync(path.join(loop, 'spec.md'), 'utf8'), criteria: readCriteria(path.join(loop, 'criteria.json')), round: 2,
        prevAudit: JSON.parse(fs.readFileSync(path.join(loop, 'audits', audits[0]!), 'utf8')) as Audit, report: '(the builder\'s report of round 2 goes here)', templatesDir: promptsDir,
      };
      const out = path.join(dest, 'rendered-example');
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, 'builder-next.md'), builderPrompt(input));
      fs.writeFileSync(path.join(out, 'auditor.md'), auditorPrompt(input));
      return;
    } catch { /* an old or broken run: try the next one */ }
  }
}

/** After the improver ran: keep its edited policy, and put the original next to it for the reviewer. */
export function stageForReview(dir: string, promptsDir = PROMPTS_DIR): void {
  const before = path.join(dir, 'policy-before');
  fs.mkdirSync(before, { recursive: true });
  for (const f of POLICY_FILES) fs.copyFileSync(path.join(promptsDir, f), path.join(before, f));
}

export function parseProposal(raw: unknown): { proposal: Proposal | null; problems: string[] } {
  const o = raw as Record<string, unknown> | null;
  if (typeof o !== 'object' || o === null || !Array.isArray(o.changes)) return { proposal: null, problems: ['proposal.json needs a "changes" array'] };
  const problems: string[] = [];
  const changes: ProposedChange[] = [];
  for (const [i, c] of (o.changes as Record<string, unknown>[]).entries()) {
    if (!isStr(c?.file) || !isStr(c.problem) || !isStr(c.expectedEffect) || !isStr(c.risk) || !Array.isArray(c.evidence) || !c.evidence.length || !c.evidence.every(isStr)) {
      problems.push(`changes[${i}] needs file, problem, evidence (non-empty list), expectedEffect and risk`); continue;
    }
    changes.push({ file: c.file, problem: c.problem, evidence: c.evidence as string[], expectedEffect: c.expectedEffect, risk: c.risk });
  }
  const seen = new Set<string>(); // a file is accepted or rejected as a whole, so two problems in one file would sink each other
  for (const c of changes) { if (seen.has(c.file)) problems.push(`more than one change for ${c.file}: one problem and one edit per file`); seen.add(c.file); }
  const suggestions: Suggestion[] = [];
  for (const s of (Array.isArray(o.suggestions) ? o.suggestions : []) as Record<string, unknown>[]) {
    if ((s?.kind === 'fixed-rule' || s?.kind === 'project-rule' || s?.kind === 'skill') && isStr(s.text) && Array.isArray(s.evidence) && s.evidence.every(isStr)) suggestions.push({ kind: s.kind, text: s.text, evidence: s.evidence as string[] });
    else problems.push('each suggestion needs kind (fixed-rule/project-rule/skill), text and evidence');
  }
  return { proposal: problems.length ? null : { changes, ...(isStr(o.noChangeReason) ? { noChangeReason: o.noChangeReason } : {}), ...(suggestions.length ? { suggestions } : {}) }, problems };
}

export function parseReview(raw: unknown): { entries: ReviewEntry[]; problems: string[] } {
  const o = raw as Record<string, unknown> | null;
  if (typeof o !== 'object' || o === null || !Array.isArray(o.files)) return { entries: [], problems: ['review.json needs a "files" array'] };
  const problems: string[] = []; const entries: ReviewEntry[] = [];
  for (const [i, f] of (o.files as Record<string, unknown>[]).entries()) {
    if (!isStr(f?.file) || (f.decision !== 'accept' && f.decision !== 'reject') || !isStr(f.reasons)) { problems.push(`files[${i}] needs file, decision (accept/reject) and reasons`); continue; }
    entries.push({ file: f.file, decision: f.decision, reasons: f.reasons });
  }
  return { entries, problems };
}

export interface FileCheck { file: string; changed: boolean; problems: string[] }

/**
 * Mechanical checks, independent of any model: only policy files exist in policy/, placeholders are untouched,
 * the size change is bounded, every changed file is explained by the proposal and no more files changed than allowed.
 */
export function checkPolicyEdits(dir: string, proposal: Proposal, promptsDir = PROMPTS_DIR): { files: FileCheck[]; problems: string[] } {
  const problems: string[] = [];
  const pol = path.join(dir, 'policy');
  const present = fs.existsSync(pol) ? fs.readdirSync(pol) : [];
  for (const f of present) if (!(POLICY_FILES as readonly string[]).includes(f)) problems.push(`unexpected file in policy/: ${f}`);
  const explained = new Set(proposal.changes.map((c) => c.file));
  const files: FileCheck[] = POLICY_FILES.map((f) => {
    const p: string[] = [];
    const file = path.join(pol, f);
    if (!fs.existsSync(file)) return { file: f, changed: true, problems: ['the file was deleted'] };
    const before = fs.readFileSync(path.join(promptsDir, f), 'utf8');
    const after = fs.readFileSync(file, 'utf8');
    const changed = before !== after;
    if (changed) {
      if (f.endsWith('.json')) { // the visibility table: must still parse and keep the fixed limits
        try { parseVisibility(JSON.parse(after)); } catch (e) { p.push((e as Error).message); }
      } else {
        if (placeholders(before).join() !== placeholders(after).join()) p.push('placeholders were added, removed or renamed');
        if (Math.abs(after.length - before.length) > before.length * MAX_SIZE_CHANGE) p.push(`size changed by more than ${MAX_SIZE_CHANGE * 100}%`);
        try { renderTemplate(after, Object.fromEntries(placeholders(after).map((n) => [n, 'x']))); } catch (e) { p.push(`template does not render: ${(e as Error).message}`); }
      }
      if (!explained.has(f)) p.push('changed but not explained in proposal.json');
    } else if (explained.has(f)) p.push('listed in proposal.json but not changed');
    return { file: f, changed, problems: p };
  });
  const nChanged = files.filter((f) => f.changed).length;
  if (nChanged > MAX_CHANGES) problems.push(`${nChanged} files changed; at most ${MAX_CHANGES} are allowed`);
  for (const c of proposal.changes) if (!(POLICY_FILES as readonly string[]).includes(c.file)) problems.push(`proposal names a file that is not policy: ${c.file}`);
  return { files, problems };
}

export interface ImproveResult {
  /** Files that changed, passed every mechanical check and were accepted by the reviewer. */
  accepted: string[];
  rejected: { file: string; why: string }[];
  problems: string[];
  proposal: Proposal | null;
}

/** Pure decision: a file is adopted only if it is mechanically sound AND the reviewer accepted it. */
export function decide(checks: { files: FileCheck[]; problems: string[] }, proposal: Proposal | null, review: ReviewEntry[], reviewProblems: string[]): ImproveResult {
  const problems = [...checks.problems, ...reviewProblems];
  const accepted: string[] = []; const rejected: { file: string; why: string }[] = [];
  for (const f of checks.files.filter((x) => x.changed)) {
    const r = review.find((e) => e.file === f.file);
    if (problems.length) rejected.push({ file: f.file, why: 'the proposal as a whole failed a check: ' + problems[0] });
    else if (f.problems.length) rejected.push({ file: f.file, why: f.problems.join('; ') });
    else if (!r) rejected.push({ file: f.file, why: 'the reviewer gave no decision for this file' });
    else if (r.decision === 'reject') rejected.push({ file: f.file, why: 'reviewer: ' + r.reasons });
    else accepted.push(f.file);
  }
  return { accepted, rejected, problems, proposal };
}

/** Write result.json and, for accepted files, `accepted/<file>`; `improve-apply` copies those into prompts/. */
export function writeResult(dir: string, outDir: string, res: ImproveResult): string {
  fs.mkdirSync(path.join(outDir, 'accepted'), { recursive: true });
  for (const f of res.accepted) fs.copyFileSync(path.join(dir, 'policy', f), path.join(outDir, 'accepted', f));
  const file = path.join(outDir, 'result.json');
  fs.writeFileSync(file, JSON.stringify(res, null, 2) + '\n');
  return file;
}

export function applyAccepted(outDir: string, promptsDir = PROMPTS_DIR): string[] {
  const acc = path.join(outDir, 'accepted');
  const files = fs.existsSync(acc) ? fs.readdirSync(acc).filter((f) => (POLICY_FILES as readonly string[]).includes(f)) : [];
  for (const f of files) fs.copyFileSync(path.join(acc, f), path.join(promptsDir, f));
  return files;
}

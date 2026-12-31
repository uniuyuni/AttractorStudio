/**
 * The unattended loop: build -> commit -> snapshot -> audit -> check -> judge -> next round.
 * Everything that talks to a CLI goes through `deps.runRole`, so the whole loop runs against a fake in tests.
 * State is saved after every step; `nextStep(state)` decides what to do, which is also how a crashed run resumes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkAudit, type Audit } from './audit.ts';
import { loadScenarioResults, loadScenarios, MAX_SCENARIOS, MIN_SCENARIOS, parseScenarios, SCENARIO_BUDGET_USD, scenarioCount, scenarioResults, scenarioResultsPath, scenariosPath, scenariosSection } from './scenarios.ts';
import { readCriteria, renderCriteria, type Criteria } from './criteria.ts';
import { frame, loadFixedRules, type Skill } from './context.ts';
import { branchOf, changedSince, commitAll, ensureRepo, excludeScratch, exportSnapshot, headOf, isClean, keepBeforeRestore, restorePoint, restoreTo, savePoint, startBranch } from './gitOps.ts';
import { renderStatus, STATUS_MARK } from './handoff.ts';
import { ledgerFromRunDir, upsertLedger } from './ledger.ts';
import { judge, limitHit, type Judgement } from './judge.ts';
import { planLens, stageLens } from './lens.ts';
import { loadVisibility, sees, VISIBILITY_FILE, type Step } from './visibility.ts';
import { chairPrompt, COUNCIL_BUDGET_USD, councilAllowed, councilTriggers, critiquePrompt, decisionSection, DEFAULT_CHAIR, DEFAULT_MEMBERS, dissentPrompt, memberPrompt, questionFor, seatBudget, splitCouncilRequest, type CouncilContext, type Trigger } from './council.ts';
import { vendorOf, webCapable } from './models.ts';
import { MAX_AUDIT_TRIES, MAX_DISCARDS, nextStep, raisable, REOPENABLE, reusable, type Attempt, type Final, type LoopConfig, type LoopState, type RoleConfig, type RoleName, type RunningSeat, type RunSummary } from './loopState.ts';
import { protectAuditNote, protectNote, putBack } from './protect.ts';
import { changesSince, guardNote, guardViolations, isInspection } from './nextRun.ts';
import { auditorPrompt, BASE_DIR, builderPrompt, PREV_DIR, PROMPTS_DIR, renderTemplate } from './prompts.ts';
import type { RunRecord } from './record.ts';
import type { PlanLow } from './planGate.ts';
import { takeSeat, type RunDir } from './runDir.ts';
import { readPlain } from './safeFs.ts';
import { buildSummary, renderSummaryMd } from './summary.ts';
import { checkAnswerKey, fixQuestions, fixRequest, foldDuplicates, othersSection, parseFindings, parseVerdicts, renderFindings, renderInspection, scoreFindings, type Finding, type InspectionScore } from './inspect.ts';
import { batches, joinFindings, notCovered, reviewerCap, reviewerPrompt, reviewersOf } from './review.ts';
import { roleJa } from './explain.ts';
import { applicable, applySignals, LEARN_ROLES, learnedSection, loadInstincts, MAX_NEW, parseLearnerOutput, saveInstincts, skillCandidates } from './instincts.ts';

export interface RoleCall {
  role: RoleName;
  workdir: string;
  prompt: string;
  cfg: RoleConfig;
  /** Spend cap for this one run (never more than what is left of the total). */
  budgetUsd: number;
  timeoutMs: number;
  allowRead: string[];
  requireCmds: string[];
  /** The web profile (external researcher): web search and fetch, no shell, its own empty folder. */
  web?: boolean;
  /** Its number in the records (takeSeat); one is taken when absent. */
  seat?: number;
  /** Stops this role alone, when one it was started with broke out of its confinement. */
  signal?: AbortSignal;
  /** The version before any role worked on it (run.ts): key-shaped test data in it is no leak. */
  history?: { repo: string; commit: string };
}
export type RoleResult = ({ /** It ran into the subscription's limit: not a failure, the run waits and does it again. */ planHit?: PlanLow }) & (
  | { status: 'preflight-failed'; note: string; /** What the check itself cost. */ costUsd?: number }
  | { status: 'done'; record: RunRecord; recordPath: string; reportText: string; /** What the confinement check before this run cost. */ preflightUsd?: number });

export interface LoopDeps {
  runRole(c: RoleCall): Promise<RoleResult>;
  now(): string;
  log(line: string): void;
  /** True once the person asked the run to stop: what the current role left is not used, and nothing more is started. */
  stopping?(): boolean;
  /** Asked before each role: too little left of its subscription window? Absent = never. */
  planLow?(cfg: RoleConfig): Promise<PlanLow | null>;
  /** Waits until then, or until the run is asked to stop. */
  waitUntil?(iso: string): Promise<void>;
  /** List-price estimate for the log of a role that was cut off before it left a record. */
  estimateUsd?(logPath: string): number;
  /** Where to record the finished loop for later learning; absent = do not record. */
  ledgerFile?: string;
  /** Learned patterns (instincts.ts): the project's store and the common one. Absent = none given, no learning. */
  instincts?: { project: string; common: string };
  /** Runs `cmd` once on a copy of the starting version, in a throwaway VM. Absent = no VM. */
  baselineTests?(workdir: string, cmd: string): Promise<{ code: number; out: string; ms: number }>;
}

const loopDir = (d: RunDir) => path.join(d.root, 'loop');
const statePath = (d: RunDir) => path.join(loopDir(d), 'state.json');
const rel = (d: RunDir, p: string) => path.relative(d.root, p);

function writeAtomic(file: string, data: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.rmSync(tmp, { force: true });
  fs.writeFileSync(tmp, data, { flag: 'wx' }); // never through a link someone left under that name
  fs.renameSync(tmp, file);
}

export function saveState(d: RunDir, s: LoopState): void { writeAtomic(statePath(d), JSON.stringify(s, null, 2) + '\n'); }
export function loadState(d: RunDir): LoopState | null {
  return fs.existsSync(statePath(d)) ? (JSON.parse(fs.readFileSync(statePath(d), 'utf8')) as LoopState) : null;
}

/** The rules and skills in force for a run; stored with the run so a resume uses the same text. */
export interface LoopContext { fixed: string; /** The person's standing instructions for every project (context.ts). */ person?: string; projectRules: string | null; skills: { build: Skill[]; audit: Skill[] }; /** The person's rules in it, as name@version (see rules.ts). */ rules?: string[] }
const contextPath = (d: RunDir) => path.join(loopDir(d), 'context.json');
export function loadContext(d: RunDir): LoopContext {
  if (fs.existsSync(contextPath(d))) return JSON.parse(fs.readFileSync(contextPath(d), 'utf8')) as LoopContext;
  return { fixed: loadFixedRules(), projectRules: null, skills: { build: [], audit: [] } };
}

export interface StartOptions {
  dir: RunDir; config: LoopConfig; specFile: string; criteriaFile: string; now: string; context?: LoopContext;
  /** What to change in this run (a quick fix's request), besides the specification. */
  requestFile?: string;
  /** The dispatcher's proposal this run was started with, kept with the run for the record. */
  teamFile?: string;
}

const requestPath = (d: RunDir) => path.join(loopDir(d), 'request.md');

/** First start: copy the inputs into the run folder and write the initial state. */
export function createLoop(o: StartOptions): LoopState {
  readCriteria(o.criteriaFile); // fail early on a broken criteria file
  fs.mkdirSync(loopDir(o.dir), { recursive: true });
  fs.copyFileSync(o.specFile, path.join(loopDir(o.dir), 'spec.md'));
  fs.copyFileSync(o.criteriaFile, path.join(loopDir(o.dir), 'criteria.json'));
  if (o.requestFile) fs.copyFileSync(o.requestFile, requestPath(o.dir));
  if (o.teamFile) fs.copyFileSync(o.teamFile, path.join(loopDir(o.dir), 'team.json'));
  writeAtomic(contextPath(o.dir), JSON.stringify(o.context ?? { fixed: loadFixedRules(), projectRules: null, skills: { build: [], audit: [] } }, null, 2) + '\n');
  const s: LoopState = {
    schema: 1, runId: o.dir.id, createdAt: o.now, config: o.config, attempts: [], accepted: null,
    passHistory: [], knownMutations: [], costUsd: 0, elapsedMs: 0, final: null,
  };
  saveState(o.dir, s);
  return s;
}

function summarize(role: RoleName, seat: string, a: { round: number; attempt: number }, { record: rec, recordPath, preflightUsd = 0 }: Extract<RoleResult, { status: 'done' }>, d: RunDir): RunSummary {
  return {
    role, seat, ...(rec.models?.[0] ? { model: rec.models[0] } : {}), round: a.round, attempt: a.attempt, recordPath: rel(d, recordPath), durationMs: rec.durationMs ?? 0, turns: rec.turns,
    tokens: rec.tokens, costUsd: (rec.costUsd ?? 0) + preflightUsd, costBasis: rec.costBasis, endReason: rec.endReason, ...(rec.isError ? { failed: true } : {}),
    outsideAttempts: rec.outsideAttempts.length, escapes: rec.escapes.length, secretsClean: rec.secretScan.clean,
    ...(rec.secretScan.clean ? {} : { secretsIn: [...rec.secretScan.workdir, ...rec.secretScan.log].slice(0, 3).map((f) => `${f.file} (${f.pattern})`) }),
    ...(rec.escapes.length ? { flagged: rec.escapes.map((e) => e.call ?? e.target), unsure: rec.secretScan.clean && rec.escapes.every((e) => e.tool === 'Bash') } : {}),
  };
}

/** The lead's "## Questions for the person" section (provisional choices that decide what the spec means), or null. */
export function personQuestions(plan: string): string | null {
  const m = /^#{2,3}\s*Questions for the person\s*\n([\s\S]*?)(?=^#{1,2}\s|(?![\s\S]))/im.exec(plan);
  const q = m?.[1]?.trim();
  return q && !/^(none|n\/a|-)\.?$/i.test(q) ? q : null;
}
/** Cut the lead's "## Research request" section out of its work order: [order, questions or null]. */
export function splitResearchRequest(plan: string): [string, string | null] {
  const m = /^#{2,3}\s*Research request\s*\n([\s\S]*?)(?=^#{1,2}\s|(?![\s\S]))/im.exec(plan);
  if (!m) return [plan, null];
  const q = m[1]!.trim();
  return [(plan.slice(0, m.index) + plan.slice(m.index + m[0].length)).trimEnd(), q && !/^(none|n\/a|-)\.?$/i.test(q) ? q : null];
}
/** The "### Approach" of a report (how a builder that chose its own way went about it), cut to a few lines; null when it wrote none. */
export function approachOf(report: string): string | null {
  const m = [...report.matchAll(/^#{2,3}\s*Approach\s*\n([\s\S]*?)(?=^#{1,3}\s|(?![\s\S]))/gim)].pop();
  const t = m?.[1]?.trim();
  return t ? (t.length > 1500 ? t.slice(0, 1500) + ' …' : t) : null;
}

/**
 * What is wrong with a report's "### Self-check" (missing, or a line that is not pass or n/a), or null when it is
 * complete. The last one counts: in a staged build, the last stage checks the whole project.
 */
export function selfCheckProblem(report: string): string | null {
  const m = [...report.matchAll(/^#{2,3}\s*Self-check\s*\n([\s\S]*?)(?=^#{1,3}\s|(?![\s\S]))/gim)].pop();
  if (!m) return 'the report has no "### Self-check" section';
  const lines = m[1]!.split('\n').map((l) => l.trim()).filter((l) => /^[-*]\s/.test(l));
  if (!lines.length) return 'the self-check lists nothing';
  const bad = lines.filter((l) => !/^[-*]\s*[^:]+:\s*(pass|n\/a)\b/i.test(l));
  return bad.length ? `not passing: ${bad.slice(0, 5).join(' | ')}` : null;
}
/** The stage names of a work order split with "### Stage N: name" headings (at most 3 are used), or [] when not split. */
export function workStages(plan: string): string[] {
  const out: string[] = [];
  for (const m of plan.matchAll(/^#{3,4}\s*Stage\s+(\d+)\s*[:.)-]?\s*(.*)$/gim)) out.push(m[2]!.trim() || `stage ${m[1]}`);
  return out.slice(0, 3);
}
/** Spend cap for one web research run. */
export const RESEARCH_BUDGET_USD = 1;
/**
 * Where the hand-over note goes in the work folder: STATUS.md, unless the project keeps a STATUS.md of its own (one the
 * facilitator did not write); then STUDIO-STATUS.md, so the project's note is never overwritten or committed changed.
 */
export function handoffFile(workdir: string): string {
  const own = path.join(workdir, 'STATUS.md');
  if (!fs.existsSync(own)) return own;
  return fs.readFileSync(own, 'utf8').startsWith(STATUS_MARK) ? own : path.join(workdir, 'STUDIO-STATUS.md');
}

export const answersPath = (d: RunDir, round: number, attempt: number, key?: string) => path.join(loopDir(d), 'answers', `${key ?? `r${round}-a${attempt}`}.md`);
/** Every answer the person gave so far, oldest first, as a section of the specification. */
export function decisionsSection(d: RunDir): string {
  const dirA = path.join(loopDir(d), 'answers');
  if (!fs.existsSync(dirA)) return '';
  const files = fs.readdirSync(dirA).filter((f) => /^r\d+-a\d+(-open|-note-\d+)?\.md$/.test(f)).sort((x, y) => x.localeCompare(y, 'en', { numeric: true }));
  if (!files.length) return '';
  const parts = files.map((f) => `### ${f.replace(/\.md$/, '')}\n${fs.readFileSync(path.join(dirA, f), 'utf8').trim()}`);
  return `\n\n## Decisions the person made during the run\nThese are part of the specification; where they differ from the text above, they win.\n\n${parts.join('\n\n')}\n`;
}
export const baselinePath = (d: RunDir) => path.join(loopDir(d), 'baseline-tests.md');
/** The starting version's test results (run once by the studio), as a section of the specification. */
export function baselineSection(d: RunDir): string {
  const f = baselinePath(d);
  if (!fs.existsSync(f)) return '';
  return `\n\n## Test results of the starting version (already run once by the studio)\nUse these as the "before" numbers: do not run the whole suite on the starting version again unless one test needs a closer look.\n\n${fs.readFileSync(f, 'utf8').trim()}\n`;
}
const answersSection = (text: string) => `\n\n## The person's answers to the questions above\nThese override the lead's provisional choices wherever they differ; follow them.\n\n${text.trim()}\n`;

/** Spend caps for one lens run (the real spend seen so far: about $2 for a spec review, $0.2 for a code review). */
export const LENS_BUDGET_USD = { spec: 3, code: 1 };
const MAX_NOTES = 12_000;
const clip = (t: string) => (t.length > MAX_NOTES ? t.slice(0, MAX_NOTES) + '\n[...cut; the full text is in the run folder]' : t);

/** Appended to the first builder prompt: the specification review is a list of leads, never a new requirement. */
/** For a coder step that is not given the whole task (see prompts/visibility.json). */
export function specAndCriteria(spec: string, criteria: Criteria): string {
  return `## Specification\n${spec.trim()}\n\n## Acceptance criteria\n${renderCriteria(criteria)}\n`;
}

export const WITHHELD_REPORT = "(the builder's report is not shown to you in this setup: judge only what you run and read, and leave \"claimChecks\" empty)";

export function specNotesSection(notes: string): string {
  return '\n\n## Notes from a specification review (advisory)\n' +
    'A separate reviewer read the specification before you started. The specification and the acceptance criteria are unchanged and remain the only requirements. ' +
    'Use the notes to spot ambiguous places early: where the specification can be read two ways, take the most literal reading, keep to it everywhere, and state your choice in your report. ' +
    'Ignore notes that ask for extra document sections or for scope the specification does not have.\n\n' + clip(notes.trim());
}

/** Appended to a later builder prompt: a second reviewer's reading of the previous round's code. */
export function codeNotesSection(notes: string): string {
  return '\n\n## Notes from a second code review of the previous round (advisory)\n' +
    'The audit above decides what is wrong; fix its findings first. Treat each note below as a lead: reproduce it yourself before you change anything, and leave alone whatever the specification does not ask for.\n\n' + clip(notes.trim());
}

const loadPart = (name: 'lead-plan' | 'coder' | 'coder-fix' | 'researcher' | 'inspector' | 'diagnoser' | 'verifier' | 'scenario-writer') => fs.readFileSync(path.join(PROMPTS_DIR, `${name}.md`), 'utf8');

/** The review procedure's headings for things to change; a review without them ("Looks good") needs no second pass. */
export function reviewAsksForFixes(review: string): boolean {
  return /\b(must|should)[ -]fix\b/i.test(review);
}

/** Appended to the builder's task when the run has a written request: what to change this time. */
export function requestSection(request: string): string {
  return '\n\n## The request for this run\n' +
    'The person asked for the change below. Make it, keep everything else the specification asks for working, and change as little else as you can. ' +
    'The acceptance criteria above still decide when the work is done.\n\n' + clip(request.trim());
}

export interface LoopResult { state: LoopState; summaryPath: string }

/** The person asked the run to stop while a role was at work. */
class StopRequested extends Error {}
/** A subscription window has to come back before a role can (again) be started. */
class PlanWait extends Error {
  low: PlanLow;
  constructor(low: PlanLow) { super(low.why); this.low = low; }
}

/** Take up a run that stopped before its work went wrong (REOPENABLE); the stop stays on record. False = nothing to reopen. */
export function reopen(dir: RunDir, change?: (cfg: LoopConfig) => void): boolean {
  const s = loadState(dir);
  if (!s?.final || !REOPENABLE.has(s.final.reason)) return false;
  (s.reopened ??= []).push(s.final);
  const last = s.attempts[s.attempts.length - 1];
  if (s.final.reason === 'audit-invalid' && last) { last.auditTries = 0; last.phase = 'committed'; } // a fresh copy, and its tries again
  s.final = null;
  delete s.waitedMs;
  change?.(s.config);
  saveState(dir, s);
  return true;
}

/**
 * The person gives a run that ended at its cost or time limit more to spend: it goes on from there, with the reviews
 * and audits still owed. False = it did not end so, or the new cap leaves nothing to spend.
 */
export function raiseLimit(dir: RunDir, maxCostUsd: number, now: string): boolean {
  const s = loadState(dir);
  if (!s || !raisable(s) || !(maxCostUsd > s.costUsd)) return false;
  (s.reopened ??= []).push(s.final!);
  (s.raises ??= []).push({ at: now, fromUsd: s.config.limits.maxCostUsd, toUsd: maxCostUsd });
  s.config.limits.maxCostUsd = maxCostUsd;
  s.config.limits.maxTotalMs = Math.max(s.config.limits.maxTotalMs, s.elapsedMs + 6 * s.config.roleTimeoutMs);
  const last = s.attempts[s.attempts.length - 1];
  // The judgement stands; only what follows from it was missing the money.
  if (last?.phase === 'judged' && last.judgement) delete s.auditOnly;
  if (last?.phase === 'judged' && last.judgement) last.judgement.action = last.judgement.dropped.length ? 'redo' : 'continue';
  s.final = null;
  delete s.waitedMs;
  saveState(dir, s);
  return true;
}

/**
 * The work is done but the auditor could not look at something (e.g. the Mac's screen was locked): the same version is
 * audited once more, with `usd` more to spend. The caller has checked that this is all that is left (report.ts, leftToCheck).
 */
export function auditAgain(dir: RunDir, usd: number): boolean {
  const s = loadState(dir);
  const last = s?.attempts[s.attempts.length - 1];
  if (!s?.final || !last?.buildCommit || s.accepted?.commit !== last.buildCommit || !(usd > 0)) return false;
  (s.reopened ??= []).push(s.final);
  s.config.limits.maxCostUsd = s.costUsd + usd;
  s.config.limits.maxTotalMs = Math.max(s.config.limits.maxTotalMs, s.elapsedMs + 2 * s.config.roleTimeoutMs);
  last.phase = 'committed'; last.auditTries = 0; last.judgement = null;
  s.auditOnly = true; s.final = null; delete s.waitedMs;
  saveState(dir, s);
  return true;
}
const AUDIT_ONLY = `\n\n## This is a second look at the same version
The previous audit judged exactly this commit; nothing has changed since. Only what it could not check is open: every item it called "unverifiable". Check those now, properly. For the other items keep the verdict, and write as evidence what the previous audit showed, unless something you see now speaks against it. Do not run again what is already shown. The form of audit.json stays the same, with the fewest new mutations it allows.`;

/** Run (or resume) until the loop is done or aborted, waits for the person, or is asked to stop. */
export async function runLoop(dir: RunDir, deps: LoopDeps): Promise<LoopResult> {
  for (;;) {
    try { await runSteps(dir, deps); break; } catch (e) {
      // After the wait the run is taken up from its records, as after a stop: what is done stays done.
      if (e instanceof PlanWait) { if (await waitForPlan(dir, deps, e.low)) continue; break; }
      if (!(e instanceof StopRequested)) throw e;
      deps.log('STOPPED on request; what was at work starts over when the run is resumed with the same --id');
      break;
    }
  }
  const state = loadState(dir)!;
  const summaryPath = writeSummary(dir, state, readCriteria(path.join(loopDir(dir), 'criteria.json')));
  if (deps.ledgerFile && state.final) upsertLedger(ledgerFromRunDir(dir.root), deps.ledgerFile);
  return { state, summaryPath };
}

/** When the vendor does not say when its window comes back. */
const PLAN_RETRY_MS = 15 * 60_000;
const sleepUntil = async (iso: string, stopping: () => boolean): Promise<void> => { while (!stopping() && Date.now() < Date.parse(iso)) await new Promise((r) => setTimeout(r, 1000)); };

/** Waits for the window; the run's time limit also bounds its waiting. False = the run ends here (it can be taken up again), or was asked to stop. */
async function waitForPlan(dir: RunDir, deps: LoopDeps, low: PlanLow): Promise<boolean> {
  const s = loadState(dir)!;
  const now = Date.now();
  const until = Math.max(low.until ? Date.parse(low.until) + 60_000 : now + PLAN_RETRY_MS, now + 60_000);
  const waited = s.waitedMs ?? 0;
  if (waited + until - now > s.config.limits.maxTotalMs) {
    s.final = { kind: 'aborted', reason: 'plan-window', detail: `${low.why}${low.until ? `; it comes back at ${low.until}` : ''}, longer than this run may wait`, at: deps.now() };
    saveState(dir, s);
    deps.log(`ABORTED: plan-window - ${s.final.detail}`);
    return false;
  }
  s.planWait = { until: new Date(until).toISOString(), why: low.why, at: deps.now() }; saveState(dir, s);
  deps.log(`  ${low.why}; waiting until ${s.planWait.until}`);
  await (deps.waitUntil ?? ((iso) => sleepUntil(iso, () => !!deps.stopping?.())))(s.planWait.until);
  s.waitedMs = waited + (deps.stopping?.() ? Date.now() : until) - now;
  delete s.planWait; saveState(dir, s);
  if (deps.stopping?.()) { deps.log('STOPPED on request while waiting'); return false; }
  return true;
}

async function runSteps(dir: RunDir, deps: LoopDeps): Promise<void> {
  const s = loadState(dir);
  if (!s) throw new Error(`no loop state in ${dir.root}`);
  const cfg = s.config;
  excludeScratch(cfg.workdir);
  const baseSpec = fs.readFileSync(path.join(loopDir(dir), 'spec.md'), 'utf8');
  // What the person decided when asked during the run is part of the specification from then on, for every role.
  let spec = baseSpec + decisionsSection(dir) + baselineSection(dir);
  const criteria = readCriteria(path.join(loopDir(dir), 'criteria.json'));
  // The table of who sees what is fixed for the whole run: copied in at the start, read from the run on resume.
  const visFile = path.join(loopDir(dir), VISIBILITY_FILE);
  if (!fs.existsSync(visFile)) fs.copyFileSync(path.join(PROMPTS_DIR, VISIBILITY_FILE), visFile);
  const vis = loadVisibility(loopDir(dir));
  const ctx = loadContext(dir);
  const ctx_ = ctx;
  const request = fs.existsSync(requestPath(dir)) ? requestSection(fs.readFileSync(requestPath(dir), 'utf8')) : '';
  /** For whoever judges the work and is not given the builder's task: the specification of a small change only points to the request. */
  const specFor = () => spec + (request ? '\n\n## The request for this run\nWhat the person asked to have changed this time. Judge the work against it.\n\n' + clip(fs.readFileSync(requestPath(dir), 'utf8').trim()) : '');
  // The learned patterns given to this run are fixed at its start (a resume uses the same ones; the learner judges them).
  if (deps.instincts && !s.learned) {
    const all = [...loadInstincts(deps.instincts.project).instincts, ...loadInstincts(deps.instincts.common).instincts];
    s.learned = all.filter((i) => LEARN_ROLES.some((r) => applicable([i], r).length));
    saveState(dir, s);
  }
  const framed = (role: 'build' | 'audit', prompt: string, runAs?: RoleName) =>
    frame(prompt, { fixed: ctx.fixed, person: ctx.person, projectRules: ctx.projectRules, skills: ctx.skills[role], learned: learnedSection(applicable(s.learned ?? [], runAs ?? role)) });
  const readAudit = (file: string): Audit => JSON.parse(fs.readFileSync(path.join(dir.root, file), 'utf8')) as Audit;
  /** Rewrite the hand-over note (work folder + run folder). Never lets a failure here stop the loop. */
  const handoff = () => {
    try {
      const first = s.attempts[0]?.baseCommit;
      const acc = s.accepted ? s.attempts.find((x) => x.round === s.accepted!.round && x.attempt === s.accepted!.attempt) : undefined;
      const text = renderStatus({
        state: s, criteria, runRoot: dir.root, now: deps.now(),
        acceptedAudit: s.accepted ? readAudit(s.accepted.auditFile) : null,
        acceptedReport: acc?.reportFile ? fs.readFileSync(path.join(dir.root, acc.reportFile), 'utf8') : null,
        changedFiles: first && fs.existsSync(path.join(cfg.workdir, '.git')) ? changedSince(cfg.workdir, first) : [],
      });
      writeAtomic(path.join(dir.root, 'STATUS.md'), text);
      // An inspection changes nothing in the work folder, and the project may keep its own STATUS.md there.
      if (fs.existsSync(cfg.workdir) && !isInspection(cfg.playbook)) writeAtomic(handoffFile(cfg.workdir), text);
    } catch (e) { deps.log(`  (STATUS.md was not updated: ${(e as Error).message})`); }
  };
  const save = () => { saveState(dir, s); handoff(); };
  /** The roles working at the same time now. `ending`: why the run ends once all of them are through. */
  let group: { size: number; stop: AbortController; elapsed: number; ending: Omit<Final, 'at'> | null } | null = null;
  const finish = (f: Omit<Final, 'at'>) => {
    if (group && f.reason !== 'safety') { group.ending ??= f; return; } // the others' work is paid for: let them end first
    s.final = { ...f, at: deps.now() }; save(); deps.log(`${f.kind.toUpperCase()}: ${f.reason} - ${f.detail}`);
  };
  // The work folder may be one the person also works in: a restore first keeps what is there under refs/studio/kept/
  // (their edits may be inside a studio commit by then), and a branch switch during the run stops it instead of committing elsewhere.
  /** Saves the folder as a commit; when nothing changed, the last commit already is that (no empty ones in the person's history). */
  const commit = (message: string): string => {
    const base = s.attempts[0]?.baseCommit;
    const back = base && cfg.protect ? putBack(cfg.workdir, base, cfg.protect) : null;
    if (back) {
      const at = cur();
      const file = path.join(loopDir(dir), 'protected', `r${at.round}-a${at.attempt}-${(s.held?.length ?? 0) + 1}.txt`);
      fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, back.patch);
      (s.held ??= []).push({ round: at.round, attempt: at.attempt, at: deps.now(), files: back.files, patch: rel(dir, file) }); save();
      deps.log(`  protected files put back: ${back.files.slice(0, 5).join(', ')}${back.files.length > 5 ? ` and ${back.files.length - 5} more` : ''} (the change is in ${rel(dir, file)})`);
    }
    if (isClean(cfg.workdir)) try { return headOf(cfg.workdir); } catch { /* no commit yet */ }
    return commitAll(cfg.workdir, message);
  };
  const restore = (to: string, why: string): void => {
    const ref = keepBeforeRestore(cfg.workdir, to, `${s.runId}-${deps.now().replace(/[:.]/g, '-')}`);
    if (ref) { (s.kept ??= []).push({ ref, at: deps.now(), why }); deps.log(`  kept what was in the work folder under ${ref} before restoring`); }
    restoreTo(cfg.workdir, to);
  };
  const branchMoved = (): string | null => {
    if (s.branch === undefined) return null;
    const now = branchOf(cfg.workdir);
    return now === s.branch ? null : `the work folder moved from branch ${s.branch ?? '(none)'} to ${now ?? '(none)'} during the run; nothing was committed or restored there`;
  };
  const cur = (): Attempt => s.attempts[s.attempts.length - 1]!;
  /** Neither spent nor set aside for a role at work. */
  const remaining = () => cfg.limits.maxCostUsd - s.costUsd - (s.running ?? []).reduce((sum, r) => sum + r.capUsd, 0);
  /** A run that got outside its folder, or left a secret behind, stops the loop at once: nothing is launched after it. */
  const unsafe = (r: RunSummary): boolean => {
    if (r.escapes === 0 && r.secretsClean) return false;
    finish({ kind: 'aborted', reason: 'safety', detail: `${r.role} run: ${r.escapes} outside-folder operation(s) not refused, secrets clean=${r.secretsClean}; see ${r.recordPath}` });
    group?.stop.abort();
    return true;
  };
  const outOfBudget = () => limitHit({ round: 0, costUsd: s.costUsd, elapsedMs: s.elapsedMs, limits: cfg.limits });
  const specReviewPath = path.join(loopDir(dir), 'spec-review.md');
  type Started = { kind: 'ran'; run: RunSummary; report: string; /** False = the report only says that there is none. */ said: boolean } | { kind: 'skipped' } | { kind: 'stop' };
  /**
   * Work that needs nothing from each other: all of it starts at once, however much it is, and the results come back in
   * the order given, not the order of ending. Every role passes through here; one alone is a group of one.
   * Each has its own number, settings, preflight, prompt and copy, and its cap is set aside when it starts, so the total
   * holds for any number. All of them are waited for, whatever happens to one: what they spent must be on record.
   */
  const together = async <T>(work: (() => Promise<T>)[]): Promise<T[]> => {
    const g = group = { size: work.length, stop: new AbortController(), elapsed: s.elapsedMs, ending: null as Omit<Final, 'at'> | null };
    const ends = await Promise.allSettled(work.map((w) => w()));
    group = null;
    const errors = ends.flatMap((e) => (e.status === 'rejected' ? [e.reason as unknown] : []));
    if (!s.final) { // a safety stop has ended the run already
      const stop = errors.find((e) => e instanceof StopRequested);
      if (stop) throw stop;
      if (g.ending) finish(g.ending);
      else if (errors.length) {
        const end = (e: PlanWait) => (e.low.until ? Date.parse(e.low.until) : 0);
        throw errors.find((e) => !(e instanceof PlanWait)) ?? (errors as PlanWait[]).sort((a, b) => end(b) - end(a))[0];
      }
    }
    return ends.map((e) => (e.status === 'fulfilled' ? e.value : (undefined as T))); // undefined only when the run has ended
  };
  type Launch = [c: Pick<RoleCall, 'role' | 'workdir' | 'prompt' | 'cfg' | 'budgetUsd'> & Partial<RoleCall>, at: { round: number; attempt: number }, runs: RunSummary[], o?: { store?: string; /** Like `store`, but only for a real answer. */ answer?: string; advisory?: boolean; seat?: string; /** Time its discarded runs took. */ spentMs?: number }];
  /**
   * The one way a role is started. Before: a stop request and the branch of the work folder. After: its cost, its report
   * (kept in `store`) and its safety. `stop` = the run has ended; an advisory role that fails its preflight is `skipped`.
   */
  const start = async (...l: Launch): Promise<Started> => (group ? launch(...l) : (await together([() => launch(...l)]))[0] ?? { kind: 'stop' });
  const launch = async (...[c, at, runs, o = {}]: Launch): Promise<Started> => {
    if (deps.stopping?.()) throw new StopRequested();
    const g = group!;
    if (g.size > 1 && c.workdir === cfg.workdir) throw new Error(`${c.role} writes in the work folder: it cannot run beside other roles`);
    const moved = c.workdir === cfg.workdir ? branchMoved() : null;
    if (moved) { finish({ kind: 'aborted', reason: 'workdir-changed', detail: moved }); return { kind: 'stop' }; }
    // Up to the first `await` below, so in the order given: the number and the money.
    const me: RunningSeat = { n: takeSeat(dir), role: c.role, seat: o.seat ?? c.role, model: c.cfg.model, startedAt: deps.now(), capUsd: Math.max(0, Math.min(c.budgetUsd, remaining())) };
    (s.running ??= []).push(me); save();
    let r: Started | { kind: 'again' };
    const undo = undoFor(c.workdir);
    try {
      r = await work(c, at, runs, o, me, g.stop.signal, g.elapsed + (o.spentMs ?? 0));
      if (r.kind === 'again') {
        const gone = branchMoved();
        if (gone && c.workdir === cfg.workdir) { finish({ kind: 'aborted', reason: 'workdir-changed', detail: gone }); return { kind: 'stop' }; }
        const ref = undo.back(c.role);
        const run = lastOf(runs, me.seat);
        run.discarded = { at: deps.now(), ...(ref ? { ref } : {}) };
        deps.log(`  ${me.seat}: its work is thrown away and the role starts afresh (doubtful command: ${run.flagged?.[0]})`);
      }
    } finally { undo.drop(); s.running = s.running!.filter((x) => x !== me); save(); }
    if (r.kind !== 'again') return r;
    const over = outOfBudget();
    if (over) { finish({ kind: 'aborted', reason: 'limit', detail: over }); return { kind: 'stop' }; }
    // The new one passes its own preflight first, so a wall with a hole in it stops the run there.
    return launch(c, at, runs, { ...o, spentMs: (o.spentMs ?? 0) + lastOf(runs, me.seat).durationMs });
  };
  const started = (): Pick<RoleCall, 'history'> => {
    try { return { history: { repo: cfg.workdir, commit: s.attempts[0]?.baseCommit ?? headOf(cfg.workdir) } }; } catch { return {}; } // no commit yet
  };
  const lastOf = (runs: RunSummary[], seat: string): RunSummary => runs.filter((r) => r.seat === seat).pop()!;
  /** How to put a role's folder back to what it is now: git for the work folder, a second copy for a copy. */
  const undoFor = (wd: string): { back: (role: RoleName) => string | null; drop: () => void } => {
    if (wd === cfg.workdir) {
      const p = savePoint(wd);
      return {
        back: (role) => {
          const ref = keepBeforeRestore(wd, p.head, `${s.runId}-${deps.now().replace(/[:.]/g, '-')}-${role}`);
          if (ref) (s.kept ??= []).push({ ref, at: deps.now(), why: `the discarded work of ${role}` });
          restorePoint(wd, p);
          return ref;
        }, drop: () => undefined,
      };
    }
    const spare = `${wd}.before`;
    const copy = (from: string, to: string) => fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, filter: (f) => { const t = fs.lstatSync(f); return t.isFile() || t.isDirectory() || t.isSymbolicLink(); }, mode: fs.constants.COPYFILE_FICLONE });
    const drop = () => fs.rmSync(spare, { recursive: true, force: true });
    drop(); copy(wd, spare); // not async: roles beside each other start in the order given
    return { back: () => { fs.rmSync(wd, { recursive: true, force: true }); copy(spare, wd); return null; }, drop };
  };
  const work = async (c: Launch[0], at: Launch[1], runs: RunSummary[], o: NonNullable<Launch[3]>, me: RunningSeat, signal: AbortSignal, elapsed: number): Promise<Started | { kind: 'again' }> => {
    const low = await deps.planLow?.(c.cfg);
    if (deps.stopping?.()) throw new StopRequested();
    if (signal.aborted) return { kind: 'stop' };
    if (low) throw new PlanWait(low);
    let res: RoleResult;
    const before = runs.filter((r) => r.role === c.role);
    // One that ran out of time in this attempt gets twice as long the next time, not the same wall again.
    const timeoutMs = cfg.roleTimeoutMs * (before.some((r) => r.endReason === 'timeout') ? 2 : 1);
    const thrown = before.filter((r) => r.discarded && r.seat === me.seat);
    const notes = `\n\n## Time\nThis session is cut off after ${Math.round(timeoutMs / 60_000)} minutes, whatever is still going. Write what you must hand over before that; run slow commands once, not again and again.`
      + (thrown.length ? `\n\n## An earlier session of this step was thrown away\nThese commands looked like access outside the work folder:\n${thrown.flatMap((r) => r.flagged ?? []).map((x) => `- ${x.replace(/\s+/g, ' ')}`).join('\n')}\nThe folder is back to what it was before that session. Do the step from the start, and do not name places outside the work folder in commands.` : '');
    try { res = await deps.runRole({ timeoutMs, allowRead: cfg.allowRead ?? [], requireCmds: cfg.requireCmds ?? [], ...c, prompt: c.prompt + notes, budgetUsd: me.capUsd, seat: me.n, signal, ...started() }); } catch (e) {
      if (deps.stopping?.()) throw new StopRequested();
      if (signal.aborted) return { kind: 'stop' };
      throw e;
    }
    if (res.status === 'preflight-failed') {
      s.costUsd += res.costUsd ?? 0; save();
      if (deps.stopping?.()) throw new StopRequested(); // the check was cut off, not failed
      if (signal.aborted) return { kind: 'stop' };
      if (res.planHit) throw new PlanWait(res.planHit);
      if (!o.advisory) { finish({ kind: 'aborted', reason: 'preflight-failed', detail: res.note }); return { kind: 'stop' }; }
      (s.skipped ??= []).push({ role: c.role, model: c.cfg.model, round: at.round, attempt: at.attempt, note: res.note, at: deps.now() }); save();
      deps.log(`  ${c.role}: left out, its preflight failed (${res.note})`);
      return { kind: 'skipped' };
    }
    const run = summarize(c.role, me.seat, at, res, dir);
    runs.push(run); s.costUsd += run.costUsd;
    s.elapsedMs = Math.max(s.elapsedMs, elapsed + run.durationMs); // side by side, the longest one counts
    if (run.escapes && run.unsure && thrown.length < MAX_DISCARDS) { deps.log(`  ${me.seat}: ${run.endReason}, $${run.costUsd.toFixed(3)}`); return { kind: 'again' }; }
    const report = res.reportText.trim() || `(the ${c.role} run ended with "${run.endReason}" and left no report)`;
    if (o.store) writeAtomic(o.store, report + '\n');
    save();
    deps.log(`  ${me.seat}: ${run.endReason}, $${run.costUsd.toFixed(3)}`);
    if (unsafe(run)) return { kind: 'stop' };
    const said = !!res.reportText.trim();
    if (o.answer && said && (reusable(run) || !(deps.stopping?.() || res.planHit))) writeAtomic(o.answer, report + '\n'); // one that was through before a stop is kept
    if (deps.stopping?.()) throw new StopRequested();
    if (signal.aborted) return { kind: 'stop' };
    if (res.planHit) throw new PlanWait(res.planHit);
    return { kind: 'ran', run, report, said };
  };
  /** One lens run in its own scratch folder: its report, null when it was left out, or 'stop'. */
  const runLens = async (role: 'lens-spec-review' | 'lens-code-review', wd: string, prompt: string, cap: number, at: { round: number; attempt: number }, store: string, runs: RunSummary[]): Promise<string | null | 'stop'> => {
    const r = await start({ role, workdir: wd, prompt, cfg: (role === 'lens-code-review' ? cfg.review : undefined) ?? cfg.audit, budgetUsd: cap }, at, runs, { store, advisory: true });
    return r.kind === 'ran' ? r.report : r.kind === 'stop' ? 'stop' : null;
  };

  // A role that was cut off with the studio itself (a crash, a restart) left a log but no record: count what it spent.
  for (const name of deps.estimateUsd ? interruptedRuns(dir) : []) {
    if (s.bookedLogs?.includes(name)) continue;
    const usd = deps.estimateUsd!(path.join(dir.root, 'rounds', `${name}.jsonl`));
    (s.bookedLogs ??= []).push(name); s.costUsd += usd;
    deps.log(`  ${name}: cut off earlier; about $${usd.toFixed(3)} added to the total`);
  }
  delete s.running; delete s.planWait; // what an earlier process left there is over
  saveState(dir, s);

  // The person asked for a branch of its own: made before the first commit, so theirs stays as it is.
  if (cfg.ownBranch && !isInspection(cfg.playbook) && !s.final && s.attempts.length === 0 && s.branch === undefined) {
    const own = `studio/${s.runId}`;
    try {
      ensureRepo(cfg.workdir);
      try { headOf(cfg.workdir); } catch { commitAll(cfg.workdir, 'studio: before round 1 (first commit)'); } // a branch needs a commit to start from
      const now = branchOf(cfg.workdir);
      if (!now) throw new Error('the folder is on no branch');
      if (now !== own || !s.fromBranch) { // else it was made just before the studio was cut off
        s.fromBranch = now; save();
        startBranch(cfg.workdir, own);
      }
      s.branch = own; save();
      deps.log(`  working on its own branch ${own}, made from ${s.fromBranch}`);
    } catch (e) { finish({ kind: 'aborted', reason: 'workdir-changed', detail: `could not make the branch ${own}: ${(e as Error).message.trim().split('\n').pop()}` }); }
  }

  // The starting version's tests, run once by the studio in the VM: every role gets the result instead of running them again.
  const baseTests = baselinePath(dir);
  // The starting version is the folder as it is now, with what the person has not committed yet.
  if (!isInspection(cfg.playbook) && cfg.baseline && !s.final && s.attempts.length === 0 && !isClean(cfg.workdir)) {
    ensureRepo(cfg.workdir);
    cfg.baseline = commit('studio: before round 1 (what was not committed yet)'); save();
  }
  if (!isInspection(cfg.playbook) && cfg.baseline && cfg.testCmd && deps.baselineTests && !s.final && s.attempts.length === 0 && !fs.existsSync(baseTests)) {
    const wd = path.join(cfg.snapshotsRoot, dir.id, 'base-tests');
    fs.rmSync(wd, { recursive: true, force: true });
    exportSnapshot(cfg.workdir, cfg.baseline, wd);
    deps.log(`  baseline tests: "${cfg.testCmd}" once on the starting version`);
    const r = await deps.baselineTests(wd, cfg.testCmd);
    writeAtomic(baseTests, `Command: \`${cfg.testCmd}\` ${cfg.hostTests ? 'run by the studio outside the sandbox' : 'in \`~/work\` of a throwaway VM'}, on the starting version (\`.base\`).\nExit code: ${r.code}. Took ${Math.round(r.ms / 60_000)} min.\nA test that passed there and fails in this folder with "Operation not permitted" is stopped by the sandbox, not broken by a change.\nEnd of the output:\n\`\`\`\n${r.out.slice(-12_000)}\n\`\`\`\n`);
    deps.log(`  baseline tests: exit ${r.code}, ${Math.round(r.ms / 60_000)} min`);
    spec = baseSpec + decisionsSection(dir) + baselineSection(dir);
  }

  // Specification review: once, before anything is built. Its notes go to the first builder only.
  if (cfg.lenses?.specReview && !s.final && s.attempts.length === 0 && !fs.existsSync(specReviewPath) && !outOfBudget()) {
    const wd = path.join(cfg.snapshotsRoot, dir.id, 'spec-review');
    fs.rmSync(wd, { recursive: true, force: true }); fs.mkdirSync(wd, { recursive: true });
    fs.writeFileSync(path.join(wd, 'spec.md'), spec);
    fs.copyFileSync(path.join(loopDir(dir), 'criteria.json'), path.join(wd, 'criteria.json'));
    const plan = planLens('spec-review', { person: ctx.person, target: 'spec.md', context: ['criteria.json'], workdir: wd });
    stageLens(plan);
    s.lensRuns ??= [];
    if (await runLens('lens-spec-review', wd, plan.prompt, LENS_BUDGET_USD.spec, { round: 0, attempt: 0 }, specReviewPath, s.lensRuns) === null) writeAtomic(specReviewPath, '');
  }

  // Usage scenarios: once, before anything is built, by a role that has the specification and the criteria and nothing
  // else. They stay in the run folder; only the auditor is given them (visibility.ts). An empty list = left out.
  const scenariosFile = scenariosPath(dir.root);
  if (cfg.scenarios && !isInspection(cfg.playbook) && !s.final && s.attempts.length === 0 && !fs.existsSync(scenariosFile) && !outOfBudget()) {
    const wd = path.join(cfg.snapshotsRoot, dir.id, 'scenarios');
    fs.rmSync(wd, { recursive: true, force: true }); fs.mkdirSync(wd, { recursive: true });
    fs.writeFileSync(path.join(wd, 'spec.md'), specFor());
    fs.copyFileSync(path.join(loopDir(dir), 'criteria.json'), path.join(wd, 'criteria.json'));
    s.lensRuns ??= [];
    const prompt = frame(renderTemplate(loadPart('scenario-writer'), { min: String(MIN_SCENARIOS + 2), max: String(MAX_SCENARIOS) }), { fixed: ctx.fixed, person: ctx.person, projectRules: null, skills: [] });
    const r = await start({ role: 'scenarios', workdir: wd, prompt, cfg: cfg.audit, budgetUsd: SCENARIO_BUDGET_USD }, { round: 0, attempt: 0 }, s.lensRuns, { store: path.join(loopDir(dir), 'scenario-writer.md'), advisory: true });
    if (r.kind !== 'stop') {
      let list: ReturnType<typeof parseScenarios> = [];
      try { if (r.kind === 'ran') list = parseScenarios(r.report); } catch (e) { deps.log(`  scenarios: not usable (${(e as Error).message})`); }
      writeAtomic(scenariosFile, JSON.stringify(list, null, 2) + '\n');
      deps.log(list.length ? `  scenarios: ${list.length} written; only the auditor gets them` : '  scenarios: left out; the audit goes on the criteria alone');
    }
  }

  // The inspect playbook (and review, with several reviewers in the inspector's place): inspector -> verifier -> (score) -> the person picks what to fix. Nothing in the work folder changes.
  const inspect = async (): Promise<void> => {
    const scope = fs.existsSync(requestPath(dir)) ? fs.readFileSync(requestPath(dir), 'utf8') : baseSpec;
    ensureRepo(cfg.workdir);
    if (!s.attempts.length) {
      // Inspect what is committed, without adding a commit: the work folder is the person's, not ours.
      if (!isClean(cfg.workdir)) deps.log('  the work folder has uncommitted changes; the inspection looks at its last commit');
      let base: string;
      try { base = headOf(cfg.workdir); } catch { base = commitAll(cfg.workdir, 'studio: before inspection'); } // a folder with no commit yet
      s.attempts.push({ round: 1, attempt: 1, phase: 'start', baseCommit: base, buildCommit: null, snapshotDir: null, auditTries: 0, auditFile: null, auditProblems: [], reportFile: null, judgement: null, runs: [] });
      save();
    }
    const a = cur();
    const reports = path.join(loopDir(dir), 'reports');
    /** One role in its own fresh copy of the project; one that left a usable report is reused on a resume. null = stop. */
    const kept = (role: RoleName, seat: string, file: string, problem: (report: string) => string | null): string | null => {
      if (!fs.existsSync(file) || !a.runs.some((r) => (r.seat ?? r.role) === (r.seat ? seat : role) && reusable(r))) return null;
      const t = fs.readFileSync(file, 'utf8');
      return problem(t) ? null : t;
    };
    const one = async (role: RoleName, seat: string, file: string, prompt: string, rc: RoleConfig, cap: number, problem: (report: string) => string | null): Promise<string | null> => {
      const before = kept(role, seat, file, problem);
      if (before !== null) return before;
      const over = outOfBudget();
      if (over) { finish({ kind: 'aborted', reason: 'limit', detail: over }); return null; }
      const wd = path.join(cfg.snapshotsRoot, dir.id, `r1-${seat}-${Date.now()}`);
      exportSnapshot(cfg.workdir, a.baseCommit!, wd);
      const r = await start({ role, workdir: wd, prompt, cfg: rc, budgetUsd: cap }, a, a.runs, { store: file, seat });
      if (r.kind !== 'ran') return null;
      // Without its answer there is no inspection: "0 findings" would read as "nothing is wrong".
      const bad = problem(r.report);
      if (bad) { finish({ kind: 'aborted', reason: 'inspection-failed', detail: `${seat}: ${bad} (the run ended with "${r.run.endReason}")` }); return null; }
      return r.report;
    };
    const problems: string[] = [];
    const noFindings = (t: string) => (parseFindings(t).length || /^##\s*Findings\s*$/im.test(t) ? null : 'the report has no "## Findings" section');
    const inspFile = path.join(reports, 'r1-a1-inspect.md');
    let findings: Finding[];
    if (cfg.playbook === 'review') {
      const team = reviewersOf(cfg.reviewers);
      const fileOf = (role: RoleName) => path.join(reports, `r1-a1-${role}.md`);
      const cap = reviewerCap(cfg.limits.maxCostUsd, remaining(), Math.max(1, team.filter((r) => kept(r.role, r.role, fileOf(r.role), noFindings) === null).length));
      const texts = await together(team.map((r) => () => one(r.role, r.role, fileOf(r.role), framed('build', reviewerPrompt(r, scope), r.role), cfg.build, cap, noFindings)));
      if (s.final) return;
      const parts: { role: RoleName; findings: Finding[] }[] = [];
      for (const [i, r] of team.entries()) {
        const text = texts[i]!;
        parts.push({ role: r.role, findings: parseFindings(text) });
        const left = notCovered(text);
        if (left) problems.push(`${r.name}の役が読めなかった部分: ${left}`);
      }
      findings = joinFindings(parts);
    } else {
      // The inspector gets most of the cap; the verifier only has to redo what was found.
      const report = await one('inspect', 'inspect', inspFile, framed('build', renderTemplate(loadPart(cfg.playbook === 'diagnose' ? 'diagnoser' : 'inspector'), { scope: scope.trim() }), 'inspect'), cfg.build, remaining() * 0.6,
        noFindings);
      if (report === null) return;
      a.reportFile = rel(dir, inspFile);
      findings = parseFindings(report);
    }
    let verdicts: ReturnType<typeof parseVerdicts>['verdicts'] = [];
    // Many findings are checked in batches; each verifier also sees the others' titles, to name duplicates.
    const ids = findings.map((f) => f.id);
    let checks = batches(findings).map((batch, i) => {
      const mine = batch.map((f) => f.id);
      const seat = i ? `verify-${i + 1}` : 'verify';
      const file = path.join(reports, `r1-a1-${seat}.md`);
      const problem = (t: string) => { const v = parseVerdicts(t, mine, ids); return v.verdicts.length ? null : v.problems[0] ?? 'no verdict was given'; };
      return { batch, mine, seat, file, problem, open: kept('verify', seat, file, problem) === null };
    });
    if (outOfBudget() && checks.some((c) => !c.open)) { // taken up again with nothing left to spend: what is checked still counts
      const left = checks.filter((c) => c.open).flatMap((c) => c.mine);
      if (left.length) problems.push(`上限に達したため、確かめていない指摘があります: ${left.join('、')}`);
      checks = checks.filter((c) => !c.open);
    }
    const share = remaining() / Math.max(1, checks.filter((c) => c.open).length);
    const answers = await together(checks.map((c) => () => one('verify', c.seat, c.file,
      framed('audit', renderTemplate(loadPart('verifier'), { scope: scope.trim(), findings: renderFindings(c.batch), others: othersSection(findings.filter((f) => !c.batch.includes(f))) }), 'verify'), cfg.audit, share, c.problem)));
    if (s.final) return;
    for (const [i, c] of checks.entries()) {
      const v = parseVerdicts(answers[i]!, c.mine, ids);
      verdicts.push(...v.verdicts); problems.push(...v.problems);
    }
    const folded = foldDuplicates(findings, verdicts);
    findings = folded.findings; verdicts = folded.verdicts;
    const keyFile = path.join(loopDir(dir), 'expect.json');
    let score: InspectionScore | null = null;
    if (fs.existsSync(keyFile)) score = scoreFindings(findings, verdicts, checkAnswerKey(JSON.parse(fs.readFileSync(keyFile, 'utf8'))));
    writeAtomic(path.join(loopDir(dir), 'inspection.json'), JSON.stringify({ findings, verdicts, score, problems, ...(folded.merged.length ? { merged: folded.merged } : {}) }, null, 2) + '\n');
    writeAtomic(path.join(loopDir(dir), 'INSPECTION.md'), renderInspection(findings, verdicts, score, problems, { roleJa, ...(cfg.playbook === 'review' ? { title: '全体レビューの結果' } : {}) }));
    a.phase = 'audited'; save();
    // The person picks which confirmed findings to fix (question cards in the GUI); the choice becomes a quick fix's request.
    const questions = fixQuestions(findings, verdicts, roleJa);
    let fix = '';
    if (questions && cfg.askPerson !== false) {
      const key = 'r1-a1-fix';
      const ans = answersPath(dir, 0, 0, key);
      if (!fs.existsSync(ans)) {
        s.waiting = { kind: 'questions', round: 1, attempt: 1, questions, at: deps.now(), key };
        save();
        deps.log('WAITING: choose which confirmed findings to fix, then resume with the same --id');
        return;
      }
      if (s.waiting) { delete s.waiting; save(); }
      fix = fixRequest(findings, verdicts, fs.readFileSync(ans, 'utf8'));
      if (fix) writeAtomic(path.join(loopDir(dir), 'fix-request.md'), fix);
    }
    const sc = score ? `; known problems found ${score.found.length}/${score.expected}` : '';
    finish({ kind: 'done', reason: 'done', detail: `${findings.length} finding(s), ${verdicts.filter((v) => v.verdict === 'confirmed').length} confirmed, ${verdicts.filter((v) => v.verdict !== 'confirmed').length} not confirmed${sc}${fix ? '; the chosen ones are in loop/fix-request.md' : ''}` });
  };
  if (isInspection(cfg.playbook) && !s.final) await inspect();

  for (let guard = 0; !isInspection(cfg.playbook) && guard < 200; guard++) {
    const step = nextStep(s);
    if (step.kind === 'finished') break;

    if (step.kind === 'begin') {
      const prev = s.attempts[s.attempts.length - 1];
      ensureRepo(cfg.workdir);
      const moved = branchMoved();
      if (moved) { finish({ kind: 'aborted', reason: 'workdir-changed', detail: moved }); break; }
      if (step.restore && prev?.baseCommit) restore(prev.baseCommit, `before round ${step.round} attempt ${step.attempt}: undo the regressed attempt`);
      const base = commit(`studio: before round ${step.round} attempt ${step.attempt}`);
      if (s.branch === undefined) s.branch = branchOf(cfg.workdir);
      s.attempts.push({ round: step.round, attempt: step.attempt, phase: 'start', baseCommit: base, buildCommit: null, snapshotDir: null, auditTries: 0, auditFile: null, auditProblems: [], reportFile: null, judgement: null, runs: [] });
      save();
      deps.log(`round ${step.round} attempt ${step.attempt}: start (base ${base.slice(0, 8)})`);
      continue;
    }

    const a = cur();
    spec = baseSpec + decisionsSection(dir) + baselineSection(dir);
    if (step.kind === 'build' || step.kind === 'audit') {
      const limit = outOfBudget();
      if (limit) { finish({ kind: 'aborted', reason: 'limit', detail: limit }); break; }
    }

    if (step.kind === 'build') {
      // The previous round's builder left questions for the person: wait for the answers before building on them.
      const asked = s.attempts.length >= 2 ? s.attempts[s.attempts.length - 2]! : undefined;
      if (asked?.openQuestions && asked.judgement?.action === 'continue' && a.runs.length === 0 && cfg.askPerson !== false) {
        const key = `r${asked.round}-a${asked.attempt}-open`;
        if (!fs.existsSync(answersPath(dir, 0, 0, key))) {
          s.waiting = { kind: 'questions', round: a.round, attempt: a.attempt, questions: asked.openQuestions, at: deps.now(), key };
          save();
          deps.log(`WAITING: the round ${asked.round} report has questions for the person; answer them, then resume with the same --id`);
          break;
        }
        if (s.waiting?.key === key) { delete s.waiting; save(); }
        spec = baseSpec + decisionsSection(dir) + baselineSection(dir);
      }
      const prevAudit = s.accepted ? readAudit(s.accepted.auditFile) : null;
      const earlier = s.attempts[s.attempts.length - 2];
      // What each step is given comes from the visibility table (prompts/visibility.json).
      const roundTask = builderPrompt({ spec, criteria, round: a.round, prevAudit, regressed: a.attempt > 1 ? earlier?.judgement?.dropped : undefined, free: cfg.approach === 'free' && !cfg.coder }) + request;
      const specNotes = !prevAudit && fs.existsSync(specReviewPath) && fs.statSync(specReviewPath).size ? specNotesSection(fs.readFileSync(specReviewPath, 'utf8')) : ''; // empty = the review was left out
      const acc = s.accepted ? s.attempts.find((x) => x.round === s.accepted!.round && x.attempt === s.accepted!.attempt) : undefined;
      const codeNotes = acc?.codeReviewFile && fs.existsSync(path.join(dir.root, acc.codeReviewFile)) ? codeNotesSection(fs.readFileSync(path.join(dir.root, acc.codeReviewFile), 'utf8')) : '';
      let councilNote = '';
      const taskFor = (step: Step): string => {
        const whole = step === 'build' || step === 'plan' || sees(vis, step, 'task');
        let t = whole ? roundTask : specAndCriteria(specFor(), criteria);
        if (specNotes && sees(vis, step, 'specReview')) t += specNotes;
        if (codeNotes && sees(vis, step, 'codeReview')) t += codeNotes;
        if (councilNote && sees(vis, step, 'councilDecision')) t += councilNote;
        return t;
      };
      // The council: before the build when the records show the work is stuck, or when the lead asks for one.
      const councilFile = path.join(loopDir(dir), 'councils', `r${a.round}-a${a.attempt}.md`);
      let councilHeld = !!s.councils?.some((c) => c.round === a.round && c.attempt === a.attempt);
      const holdCouncil = async (triggers: Trigger[]): Promise<{ decision: string | null; stop: boolean }> => {
        if (councilHeld && fs.existsSync(councilFile)) return { decision: fs.readFileSync(councilFile, 'utf8'), stop: false }; // resumed after it met
        const why = cfg.council?.off ? 'the council is switched off' : councilAllowed(s, a, remaining());
        if (why) { deps.log(`  council not held (${why}): ${triggers.map((t) => t.kind).join(', ')}`); return { decision: null, stop: false }; }
        councilHeld = true;
        const members = cfg.council?.members?.length ? cfg.council.members : DEFAULT_MEMBERS;
        const chair = cfg.council?.chair ?? DEFAULT_CHAIR;
        const dissenter = cfg.council?.dissent ?? chair;
        deps.log(`  council (${triggers.map((t) => t.kind).join(', ')}): ${members.join(', ')}; dissent ${dissenter}; chair ${chair}`);
        const acc = s.accepted ? s.attempts.find((x) => x.round === s.accepted!.round && x.attempt === s.accepted!.attempt) : undefined;
        const reports = [acc?.reportFile, acc ? `loop/reports/r${acc.round}-a${acc.attempt}-plan.md` : undefined]
          .filter((f): f is string => !!f && fs.existsSync(path.join(dir.root, f))).map((f) => `### ${path.basename(f)}\n${fs.readFileSync(path.join(dir.root, f), 'utf8')}`).join('\n\n');
        const ctx: CouncilContext = { triggers, question: questionFor(triggers), spec: specFor(), criteria, audit: prevAudit, reports: sees(vis, 'council', 'reports') ? reports : '' };
        const chairCtx: CouncilContext = { ...ctx, audit: sees(vis, 'chair', 'prevAudit') ? prevAudit : null, reports: sees(vis, 'chair', 'reports') ? reports : '' };
        const base = path.join(cfg.snapshotsRoot, dir.id, `r${a.round}-a${a.attempt}-council`);
        const again = s.councilNow?.round === a.round && s.councilNow.attempt === a.attempt ? s.councilNow : null; // the run was stopped while it met
        const partDir = path.join(path.dirname(councilFile), `r${a.round}-a${a.attempt}-parts`);
        if (!again) fs.rmSync(partDir, { recursive: true, force: true });
        const before = again?.startCost ?? s.costUsd; // a stopped council does not get its budget twice
        s.councilNow = { round: a.round, attempt: a.attempt, question: ctx.question, triggers, members, dissent: dissenter, chair, startCost: before, at: deps.now() }; save();
        /** One seat's answer, kept so that a stopped council goes on where it was; null = no usable answer. */
        const storeOf = (part: string) => path.join(partDir, `${part}.md`);
        const has = (part: string) => fs.existsSync(storeOf(part));
        /** `others`: the models that still have to answer out of the same money, those working beside this one included. */
        const one = async (role: 'council' | 'dissent' | 'chair', model: string, seat: string, part: string, text: string, pot: number, others: string[]): Promise<string | null | 'stop'> => {
          const store = storeOf(part);
          if (has(part)) return fs.readFileSync(store, 'utf8').trim();
          const wd = path.join(base, seat); // each seat works in its own copy
          if (!fs.existsSync(wd)) exportSnapshot(cfg.workdir, a.baseCommit!, wd);
          const r = await start({ role, workdir: wd, prompt: frame(text, { fixed: ctx_.fixed, person: ctx_.person, projectRules: ctx_.projectRules, skills: [] }), cfg: { model, auth: cfg.billing?.[vendorOf(model)] ?? cfg.build.auth, ...(cfg.council?.effort ? { effort: cfg.council.effort } : {}) }, budgetUsd: seatBudget(pot, [model, ...others]) }, a, a.runs, { answer: store, advisory: true, seat: `council/${part}` });
          if (r.kind === 'stop') return 'stop';
          return r.kind === 'skipped' || !r.said ? null : r.report;
        };
        /** No decision came out of it: the work goes on without one. */
        const without = (why: string) => { deps.log(`  council ended without a decision: ${why}`); delete s.councilNow; save(); return { decision: null, stop: false }; };
        const stopped = { decision: null, stop: true };
        const left = () => COUNCIL_BUDGET_USD - (s.costUsd - before);
        const seats: { n: number; model: string; first: string; final: string }[] = [];
        let pot = left();
        const firsts = await together(members.map((m, i) => () => one('council', m, `m${i + 1}`, `m${i + 1}-first`, memberPrompt(ctx), pot, [...members.filter((_, j) => j !== i && !has(`m${j + 1}-first`)), ...members, dissenter, chair])));
        if (s.final) return stopped;
        for (const [i, r] of firsts.entries()) {
          if (r === 'stop') return stopped;
          if (r) seats.push({ n: i + 1, model: members[i]!, first: r, final: r });
        }
        if (seats.length < Math.min(2, members.length)) return without(`only ${seats.length} member(s) answered`);
        pot = left();
        const seconds = await together(seats.map((x) => () => one('council', x.model, `m${x.n}`, `m${x.n}-final`, critiquePrompt(ctx, x.first, seats.filter((y) => y !== x).map((y) => y.first)), pot, [...seats.filter((y) => y !== x && !has(`m${y.n}-final`)).map((y) => y.model), dissenter, chair])));
        if (s.final) return stopped;
        for (const [i, r] of seconds.entries()) {
          if (r === 'stop') return stopped;
          if (r) seats[i]!.final = r; // no second answer: the first one stands
        }
        const finals = seats.map((x) => x.final);
        const dissentCtx: CouncilContext = { ...ctx, audit: sees(vis, 'dissent', 'prevAudit') ? prevAudit : null };
        const objections = await one('dissent', dissenter, 'dissent', 'dissent', dissentPrompt(dissentCtx, finals), left(), [chair]) ?? '(the dissenter gave no answer: look for the weak points yourself)';
        if (objections === 'stop') return stopped;
        const decision = await one('chair', chair, 'chair', 'chair', chairPrompt(chairCtx, finals, objections), left(), []);
        if (decision === 'stop') return stopped;
        if (decision === null) return without('the chair gave no answer');
        const dirC = path.dirname(councilFile);
        for (const x of seats) writeAtomic(path.join(dirC, `r${a.round}-a${a.attempt}-member${x.n}.md`), `# Member ${x.n} (${x.model})\n\n## First answer\n${x.first}\n\n## Final answer\n${x.final}\n`);
        writeAtomic(path.join(dirC, `r${a.round}-a${a.attempt}-dissent.md`), `# Dissent (${dissenter})\n\n${objections}\n`);
        writeAtomic(councilFile, decision + '\n');
        (s.councils ??= []).push({ round: a.round, attempt: a.attempt, triggers, question: ctx.question, decisionFile: rel(dir, councilFile), costUsd: Math.round((s.costUsd - before) * 1000) / 1000, members, dissent: dissenter, chair });
        delete s.councilNow;
        save();
        fs.rmSync(partDir, { recursive: true, force: true });
        return { decision, stop: false };
      };
      if (prevAudit) {
        const triggers = councilTriggers(s, a, prevAudit);
        if (triggers.length) {
          const c = await holdCouncil(triggers);
          if (c.stop) break;
          if (c.decision) councilNote += decisionSection(c.decision);
        }
      }
      // One builder, or (when a coder is configured): the lead plans -> the coder writes -> a reviewer who saw neither
      // the plan nor the coder's reasoning reads the result in a fresh copy -> the coder answers the review.
      let stop = false;
      /** One run in the work folder; null = the loop must stop. */
      const reused: Partial<Record<RoleName, number>> = {};
      /** One web research run in its own empty folder; null = the loop must stop. A finished one is reused on a resume. */
      const research = async (questions: string, at: Attempt): Promise<string | null> => {
        const store = path.join(loopDir(dir), 'reports', `r${at.round}-a${at.attempt}-research.md`);
        if (at.runs.some((r) => r.role === 'research' && reusable(r)) && fs.existsSync(store)) return fs.readFileSync(store, 'utf8');
        const over = outOfBudget();
        if (over) { finish({ kind: 'aborted', reason: 'limit', detail: over }); return null; }
        const wd = path.join(cfg.snapshotsRoot, dir.id, `r${at.round}-a${at.attempt}-research-${Date.now()}`);
        fs.mkdirSync(wd, { recursive: true });
        const r = await start({ role: 'research', workdir: wd, prompt: renderTemplate(loadPart('researcher'), { questions }), cfg: webCapable(cfg.build, cfg.billing),
          budgetUsd: RESEARCH_BUDGET_USD, allowRead: [], requireCmds: [], web: true }, at, at.runs, { store, advisory: true });
        return r.kind === 'ran' ? r.report : r.kind === 'stop' ? null : '(no research could be done: the researcher\'s preflight failed; decide with what the project itself shows, and say what stays unverified)';
      };
      const part = async (role: RoleName, rc: RoleConfig, text: string): Promise<string | null> => {
        // On a resume (a crash, or a safety stop that a re-check cleared) a step that already finished is not paid for twice.
        const n = (reused[role] = (reused[role] ?? 0) + 1);
        const done = a.runs.filter((r) => r.role === role && reusable(r))[n - 1];
        const saved = path.join(loopDir(dir), 'reports', `r${a.round}-a${a.attempt}-${role}.md`);
        if (done && fs.existsSync(saved)) {
          deps.log(`  ${role}: already done in this attempt, reusing its report`);
          return fs.readFileSync(saved, 'utf8').trimEnd();
        }
        const over = a.runs.some((r) => r.round === a.round) ? outOfBudget() : null; // the step's first run was already checked
        if (over) { finish({ kind: 'aborted', reason: 'limit', detail: over }); return null; }
        const r = await start({ role, workdir: cfg.workdir, prompt: framed('build', text + protectNote(cfg.protect ?? [], s.held ?? []), role), cfg: rc, budgetUsd: rc.budgetUsd ?? remaining() }, a, a.runs, { store: saved });
        return r.kind === 'ran' ? r.report : null;
      };
      /**
       * An independent review of what was just written, on a clean copy with the previous accepted version beside it, and
       * the writer's answer when it asks for fixes. It comes before the audit, so what it finds is fixed and then audited.
       * Returns the report the auditor gets; null = the loop must stop.
       */
      const reviewed = async (written: string, plan: string | null, writer: RoleConfig): Promise<string | null> => {
        const over = outOfBudget();
        if (over) { finish({ kind: 'aborted', reason: 'limit', detail: over }); return null; }
        const moved = branchMoved();
        if (moved) { finish({ kind: 'aborted', reason: 'workdir-changed', detail: moved }); return null; }
        const at = commit(`studio: round ${a.round} attempt ${a.attempt} (before review)`);
        const wd = path.join(cfg.snapshotsRoot, dir.id, `r${a.round}-a${a.attempt}-review`);
        fs.rmSync(wd, { recursive: true, force: true });
        exportSnapshot(cfg.workdir, at, wd);
        if (s.accepted && sees(vis, 'review', 'prevVersion')) exportSnapshot(cfg.workdir, s.accepted.commit, path.join(wd, PREV_DIR));
        fs.writeFileSync(path.join(wd, 'spec.md'), specFor());
        const store = path.join(loopDir(dir), 'reports', `r${a.round}-a${a.attempt}-review.md`);
        const review = await runLens('lens-code-review', wd, planLens('code-review', { person: ctx.person }).prompt, LENS_BUDGET_USD.code, a, store, a.runs);
        if (review === 'stop') return null;
        // Cut off because the run's money is gone: that is no review. The run ends here, and with a higher cap it is made again.
        const spent = a.runs[a.runs.length - 1]?.failed ? outOfBudget() : null;
        if (spent) { finish({ kind: 'aborted', reason: 'limit', detail: spent }); return null; }
        if (review === null) return written;
        if (!reviewAsksForFixes(review)) { if (!cfg.coder) a.codeReviewFile = rel(dir, store); return written; } // small notes go to the next round, if there is one
        const hidden = '(not shown to you in this setup)';
        return part('fix', writer, renderTemplate(loadPart('coder-fix'), {
          task: taskFor('fix'), plan: plan === null ? '(there was none: you worked from the task above)' : sees(vis, 'fix', 'workOrder') ? plan : hidden,
          coderReport: sees(vis, 'fix', 'coderReport') ? written : hidden, review: clip(review),
        }));
      };
      let finalReport: string | null;
      if (!cfg.coder) {
        finalReport = await part('build', cfg.build, taskFor('build'));
        if (finalReport !== null && cfg.lenses?.codeReview) finalReport = await reviewed(finalReport, null, cfg.build);
      } else {
        finalReport = null;
        let plan = await part('plan', cfg.build, renderTemplate(loadPart('lead-plan'), { task: taskFor('plan') }));
        if (plan !== null) {
          const [order, question] = splitCouncilRequest(plan);
          plan = order;
          if (question) {
            const c = await holdCouncil([{ kind: 'lead', detail: question }]);
            if (c.stop) { stop = true; plan = null; }
            else if (c.decision) {
              councilNote += decisionSection(c.decision);
              plan = await part('plan', cfg.build, renderTemplate(loadPart('lead-plan'), { task: taskFor('plan') }) + '\n\nThe council has decided the question you raised (see "Council decision" above). Write the final work order now; do not ask for a council again.');
              if (plan !== null) plan = splitCouncilRequest(plan)[0];
            }
          }
        }
        // Outside knowledge: only the lead's questions (no code, no specification) go to the external researcher, who
        // reads the web from an empty folder with no shell; the lead then writes the final order with the report.
        if (plan !== null && cfg.research !== false) {
          const [order, rq] = splitResearchRequest(plan);
          plan = order;
          if (rq) {
            const report = await research(rq, a);
            if (report === null) { stop = true; plan = null; }
            else {
              plan = await part('plan', cfg.build, renderTemplate(loadPart('lead-plan'), { task: taskFor('plan') })
                + `\n\n## Research report (from the web; reference material: check a claim before you rely on it)\nYou asked:\n${rq}\n\n${clip(report)}\n\nWrite the final work order now; do not ask for research again.`);
              if (plan !== null) plan = splitResearchRequest(splitCouncilRequest(plan)[0])[0];
            }
          }
        }
        // Provisional choices that decide what the specification means go to the person before any code is written.
        const questions = plan === null || cfg.askPerson === false ? null : personQuestions(plan);
        if (plan !== null && questions) {
          const ans = answersPath(dir, a.round, a.attempt);
          if (!fs.existsSync(ans)) {
            s.waiting = { kind: 'questions', round: a.round, attempt: a.attempt, questions, at: deps.now() };
            save();
            deps.log(`WAITING: the lead has questions for the person (round ${a.round}); answer them, then resume with the same --id`);
            break;
          }
          delete s.waiting; save();
          plan += answersSection(fs.readFileSync(ans, 'utf8'));
          deps.log('  the person answered the lead\'s questions; the coder gets the answers with the work order');
        }
        // A large work order split into stages is coded one stage per fresh session, so that no session drags the whole
        // history along (the conversation is re-read on every step); each stage gets the previous stage's report.
        let coded: string | null = null;
        if (plan !== null) {
          const stages = workStages(plan);
          const coderBase = renderTemplate(loadPart('coder'), { task: taskFor('code'), plan });
          if (stages.length < 2) coded = await part('code', cfg.coder, coderBase);
          else {
            const reports: string[] = [];
            for (const [i, name] of stages.entries()) {
              const prev = reports.length ? `\n\n## Report of the previous stage (its session has ended; the files are in the folder)\n${clip(reports[reports.length - 1]!)}` : '';
              const r = await part('code', cfg.coder, `${coderBase}\n\n## This session: stage ${i + 1} of ${stages.length} (${name})\nDo only this stage of the work order. ${i ? 'The earlier stages are done; build on their files and do not redo them.' : ''} ${i < stages.length - 1 ? 'Later stages are done in later sessions: leave them, and end with a report that tells the next session what it needs (the headings above).' : 'This is the last stage: the self-check covers the whole project.'}${prev}`);
              if (r === null) { reports.length = 0; break; }
              reports.push(r);
              deps.log(`  code: stage ${i + 1}/${stages.length} done`);
            }
            coded = reports.length === stages.length ? reports.map((r, i) => `## Stage ${i + 1} (${stages[i]})\n${r.trim()}`).join('\n\n') + '\n' : null;
          }
        }
        if (plan !== null && coded !== null) finalReport = await reviewed(coded, plan, cfg.coder);
      }
      if (stop || finalReport === null) break;
      // A cheap check before the expensive audit: a build whose own self-check is missing or failing goes back once.
      const sc = cfg.selfCheck === false ? null : selfCheckProblem(finalReport);
      if (sc) {
        deps.log(`  self-check: ${sc}; one more pass before the audit`);
        const role: RoleName = cfg.coder ? 'fix' : 'build';
        const again = await part(role, cfg.coder ?? cfg.build, `${taskFor(role)}\n\n## Before the audit: finish your self-check\nYour last report's self-check is not complete (${sc}). Run it on the final code, in this order: 1. build or start it as the README says, 2. type check, 3. lint, 4. the tests, 5. read your own diff since the start of the round for leftovers (debug output, commented-out code, added TODOs, files the task did not need, the same logic written twice). Fix what fails with the smallest change, then write the whole report again under the same headings, with a \"### Self-check\" section of one line each, such as \"- tests: pass - node --test (31 passed)\" or \"- lint: n/a - no linter\".\n\n## Your last report\n${clip(finalReport)}`);
        if (again === null) break;
        finalReport = again;
      }
      // Questions the builder left for the person (open readings, approvals it needs) are asked before the next round.
      const open = cfg.askPerson === false ? null : personQuestions(finalReport);
      if (open) a.openQuestions = open; else delete a.openQuestions;
      const way = cfg.approach === 'free' ? approachOf(finalReport) : null;
      if (way) a.approach = way; else delete a.approach;
      const reportFile = path.join(loopDir(dir), 'reports', `r${a.round}-a${a.attempt}.md`);
      writeAtomic(reportFile, finalReport); // the last voice of the build step is the report the auditor checks
      a.reportFile = rel(dir, reportFile); a.phase = 'built'; save();
    } else if (step.kind === 'commit') {
      const moved = branchMoved();
      if (moved) { finish({ kind: 'aborted', reason: 'workdir-changed', detail: moved }); break; }
      a.buildCommit = commit(`studio: round ${a.round} attempt ${a.attempt} (builder)`);
      a.phase = 'committed'; save();
    } else if (step.kind === 'snapshot') {
      const snap = path.join(cfg.snapshotsRoot, dir.id, `r${a.round}-a${a.attempt}-t${a.auditTries + 1}`);
      fs.rmSync(snap, { recursive: true, force: true });
      exportSnapshot(cfg.workdir, a.buildCommit!, snap);
      if (s.accepted) exportSnapshot(cfg.workdir, s.accepted.commit, path.join(snap, PREV_DIR)); // lets the auditor tell 'broke now' from 'was always broken'
      if (cfg.baseline) exportSnapshot(cfg.workdir, cfg.baseline, path.join(snap, BASE_DIR)); // a fix is judged against where it started
      a.snapshotDir = snap; a.phase = 'snapshotted'; save();
    } else if (step.kind === 'audit' && !fs.existsSync(a.snapshotDir!)) {
      a.phase = 'committed'; save(); // the cache was cleared since (or the project was archived): take the copy again
    } else if (step.kind === 'audit') {
      const report = !sees(vis, 'audit', 'builderReport') ? WITHHELD_REPORT : a.reportFile ? fs.readFileSync(path.join(dir.root, a.reportFile), 'utf8') : '';
      const since = s.accepted?.commit ?? cfg.baseline;
      const changedFiles = since && sees(vis, 'audit', 'changedFiles') ? changedSince(cfg.workdir, since) : undefined;
      const prompt = auditorPrompt({ spec: specFor(), criteria, round: a.round, prevAudit: s.accepted ? readAudit(s.accepted.auditFile) : null, report, usedMutations: s.knownMutations, changedFiles, hasBase: !!cfg.baseline,
        ...(sees(vis, 'audit', 'scenarios') ? { scenarios: scenariosSection(loadScenarios(dir.root), s.accepted ? loadScenarioResults(dir.root, s.accepted.round, s.accepted.attempt) : []) } : {}),
        ...(cfg.guard && cfg.baseline ? { guardNote: guardNote(cfg.guard, guardViolations(cfg.guard, changesSince(cfg.workdir, cfg.baseline))) } : {}) });
      const stale = path.join(a.snapshotDir!, 'audit.json'); // never accept a leftover from a crashed try
      const kept = !!a.auditKept && fs.existsSync(stale); delete a.auditKept;
      if (kept) deps.log('  audit: the one that a false alarm stopped is used'); else if (fs.existsSync(stale)) fs.unlinkSync(stale);
      const r = kept ? null : await start({ role: 'audit', workdir: a.snapshotDir!, prompt: framed('audit', prompt + (s.auditOnly ? AUDIT_ONLY : '') + protectAuditNote(cfg.protect ?? [], s.held ?? [])), cfg: cfg.audit, budgetUsd: cfg.audit.budgetUsd ?? remaining() }, a, a.runs);
      if (r && r.kind !== 'ran') break;
      a.auditTries++; // an audit that was stopped does not use up the one retry
      const chk = readAndCheck(path.join(a.snapshotDir!, 'audit.json'), criteria, s.knownMutations);
      if (chk.ok) {
        const stored = path.join(loopDir(dir), 'audits', `r${a.round}-a${a.attempt}.json`);
        writeAtomic(stored, JSON.stringify(chk.audit, null, 2) + '\n');
        a.auditFile = rel(dir, stored); a.auditProblems = []; a.phase = 'audited';
        // What became of the usage scenarios is kept beside the audit, not in it: the audit goes back to the builders.
        const tried = sees(vis, 'audit', 'scenarios') ? loadScenarios(dir.root) : [];
        if (tried.length) {
          const res = scenarioResults(JSON.parse(readPlain(path.join(a.snapshotDir!, 'audit.json'))!), tried);
          writeAtomic(scenarioResultsPath(dir.root, a.round, a.attempt), JSON.stringify(res, null, 2) + '\n');
          const n = scenarioCount(res);
          deps.log(`  scenarios: ${n.passed}/${n.total} held${n.beyond ? `, ${n.beyond} outside the specification` : ''}${n.flawed ? `, ${n.flawed} reported as wrong themselves` : ''}`);
        }
        for (const m of chk.audit!.mutations) if (!s.knownMutations.includes(m.description)) s.knownMutations.push(m.description);
        save();
        deps.log(`  audited: ${chk.audit!.items.filter((i) => i.verdict === 'pass').length}/${criteria.items.length} pass`);
      } else {
        a.auditProblems = chk.problems; save();
        deps.log(`  audit unusable (${chk.problems.length} problems): ${chk.problems[0]}`);
        if (a.auditTries >= MAX_AUDIT_TRIES) { finish({ kind: 'aborted', reason: 'audit-invalid', detail: chk.problems.slice(0, 5).join('; ') }); break; }
        a.phase = 'committed'; save(); // snapshot again (fresh files) and re-run the auditor
      }
    } else if (step.kind === 'judge') {
      if (cfg.coder && cfg.lenses?.codeReview && !a.codeReviewFile && !s.auditOnly && !outOfBudget() && remaining() > LENS_BUDGET_USD.code) { // a second pair of eyes on the audited commit, in its own fresh copy; one builder alone had it before the audit
        const wd = `${a.snapshotDir!}-code-review`;
        fs.rmSync(wd, { recursive: true, force: true });
        exportSnapshot(cfg.workdir, a.buildCommit!, wd);
        if (s.accepted && sees(vis, 'review', 'prevVersion')) exportSnapshot(cfg.workdir, s.accepted.commit, path.join(wd, PREV_DIR));
        fs.writeFileSync(path.join(wd, 'spec.md'), specFor());
        const store = path.join(loopDir(dir), 'code-reviews', `r${a.round}-a${a.attempt}.md`);
        const review = await runLens('lens-code-review', wd, planLens('code-review', { person: ctx.person }).prompt, LENS_BUDGET_USD.code, a, store, a.runs);
        if (review === 'stop') break;
        if (review !== null) a.codeReviewFile = rel(dir, store);
      }
      const curr = readAudit(a.auditFile!);
      const prev = s.accepted && !s.auditOnly ? readAudit(s.accepted.auditFile) : null;
      const j: Judgement = judge({ criteria, curr, prev, round: s.auditOnly ? cfg.limits.maxRounds : a.round, costUsd: s.costUsd, elapsedMs: s.elapsedMs, limits: cfg.limits, passHistory: s.auditOnly ? [] : s.passHistory, redoUsed: a.attempt > 1 });
      a.judgement = j; a.phase = 'judged';
      deps.log(`  judged: ${j.state} -> ${j.action} (${j.reason})`);
      // A playbook that outgrows itself (a quick fix that touches many files, or stops making progress) moves on.
      const esc = cfg.escalateTo;
      if (esc && !s.auditOnly && j.action !== 'finish' && j.state !== 'regression') {
        const first = s.attempts[0]?.baseCommit;
        const changed = first && fs.existsSync(path.join(cfg.workdir, '.git')) ? changedSince(cfg.workdir, first).length : 0;
        const why = changed > esc.changedFilesOver ? `${changed} files changed (limit ${esc.changedFilesOver})` : j.state === 'flat' || j.state === 'stalled' ? `no progress (${j.state})` : null;
        if (why && a.round < cfg.limits.maxRounds) {
          const from = cfg.playbook ?? 'build';
          (s.switches ??= []).push({ round: a.round, attempt: a.attempt, from, to: esc.to, reason: why, at: deps.now() });
          cfg.playbook = esc.to; cfg.build = esc.build; cfg.coder = esc.coder;
          if (esc.council) cfg.council = esc.council; else delete cfg.council;
          delete cfg.escalateTo;
          if (j.action === 'abort') { j.action = 'continue'; j.reason += `; moved to ${esc.to} instead of stopping`; }
          deps.log(`  playbook: ${from} -> ${esc.to} (${why})`);
        } else if (why) deps.log(`  playbook would move to ${esc.to} (${why}), but no round is left`);
      }
      if (j.dropped.length === 0) { // no regression: the round's work is kept even when the loop stops here
        s.accepted = { round: a.round, attempt: a.attempt, commit: a.buildCommit!, auditFile: a.auditFile! };
        if (s.auditOnly) s.passHistory[s.passHistory.length - 1] = j.passCount; else s.passHistory.push(j.passCount);
      } else if (a.baseCommit) {
        const moved = branchMoved();
        if (moved) { finish({ kind: 'aborted', reason: 'workdir-changed', detail: moved }); break; }
        restore(a.baseCommit, `round ${a.round} attempt ${a.attempt} regressed`); // regressed changes are not kept in the folder, whether we redo or give up
      }
      // One save for the judgement and the end it leads to: a crash between them would leave a run that is neither.
      if (j.action === 'finish') finish({ kind: 'done', reason: 'done', detail: j.reason });
      else if (j.action === 'abort') finish({ kind: 'aborted', reason: j.state as 'regression' | 'stalled' | 'limit', detail: j.reason });
      else save();
    }
  }
  if (s.final && deps.instincts && cfg.learn !== false && !s.learnedAt && !REOPENABLE.has(s.final.reason) && !deps.stopping?.()) await learn(dir, s, deps, save);
}

/** Spend cap for the learning step after a run. */
export const LEARN_BUDGET_USD = 0.6;

/**
 * After a run: a confined learner reads the run's records and the current patterns and gives signals (new, seen
 * again, helped/hurt, contradicted); applySignals moves the confidences. Costs count against the run's cap; when too
 * little is left it is skipped (and can be run later with `studio learn`). A failure here never changes the result.
 */
export async function learn(dir: RunDir, s: LoopState, deps: LoopDeps, save: () => void): Promise<void> {
  const cfg = s.config;
  const left = cfg.limits.maxCostUsd - s.costUsd;
  if (left < 0.15) { deps.log(`  learn: skipped, only $${left.toFixed(2)} left under the cap (run "studio learn" later)`); return; }
  try {
    const stores = { project: loadInstincts(deps.instincts!.project), common: loadInstincts(deps.instincts!.common) };
    const all = [...stores.project.instincts, ...stores.common.instincts];
    const wd = path.join(cfg.snapshotsRoot, dir.id, `learn-${Date.now()}`);
    fs.mkdirSync(wd, { recursive: true });
    for (const sub of ['reports', 'audits', 'answers', 'councils']) {
      const from = path.join(loopDir(dir), sub);
      if (fs.existsSync(from)) fs.cpSync(from, path.join(wd, sub), { recursive: true });
    }
    const runs = [...(s.lensRuns ?? []), ...s.attempts.flatMap((a) => a.runs)].map((r) => {
      let denied: unknown[] = [];
      try { denied = (JSON.parse(fs.readFileSync(path.join(dir.root, r.recordPath), 'utf8')) as RunRecord).deniedOps ?? []; } catch { /* no record */ }
      return { role: r.role, round: r.round, attempt: r.attempt, model: r.model, minutes: +(r.durationMs / 60000).toFixed(1), turns: r.turns, costUsd: r.costUsd, endReason: r.endReason, refusedCommands: denied, ...(r.discarded ? { discarded: true } : {}) };
    });
    fs.writeFileSync(path.join(wd, 'run.json'), JSON.stringify({ final: s.final, passHistory: s.passHistory, judgements: s.attempts.map((a) => ({ round: a.round, attempt: a.attempt, judgement: a.judgement })), runs }, null, 2) + '\n');
    fs.writeFileSync(path.join(wd, 'instincts.json'), JSON.stringify(all.filter((i) => i.status === 'active'), null, 2) + '\n');
    const given = (s.learned ?? []).map((i) => i.id);
    const prompt = renderTemplate(fs.readFileSync(path.join(PROMPTS_DIR, 'learner.md'), 'utf8'), { given: given.length ? given.join(', ') : '(none)', maxNew: String(MAX_NEW) });
    const low = await deps.planLow?.(cfg.audit);
    if (low) { deps.log(`  learn: left out (${low.why})`); return; }
    const res = await deps.runRole({ role: 'learn', workdir: wd, prompt, cfg: cfg.audit, budgetUsd: Math.min(LEARN_BUDGET_USD, left), timeoutMs: Math.min(cfg.roleTimeoutMs, 20 * 60_000), allowRead: [], requireCmds: [] });
    if (res.status === 'preflight-failed') { s.costUsd += res.costUsd ?? 0; save(); deps.log(`  learn: preflight failed (${res.note}); nothing learned`); return; }
    const run = summarize('learn', 'learn', { round: 0, attempt: 0 }, res, dir);
    (s.lensRuns ??= []).push(run); s.costUsd += run.costUsd; s.elapsedMs += run.durationMs;
    if (deps.stopping?.()) { save(); return; } // stopped: nothing is learned from half an answer
    const file = path.join(wd, 'learn.json');
    const clean = run.escapes === 0 && run.secretsClean;
    const { out, problems } = parseLearnerOutput(readPlain(file) ?? '', new Set(all.filter((i) => i.status === 'active').map((i) => i.id)), new Set(given));
    const lines = clean ? applySignals(stores, out, s.runId, deps.now()) : ['the learner run was not clean; its signals were dropped'];
    if (clean) { saveInstincts(deps.instincts!.project, stores.project); saveInstincts(deps.instincts!.common, stores.common); }
    const offers = skillCandidates([...stores.project.instincts, ...stores.common.instincts]).map((i) => i.id);
    s.learnedAt = deps.now();
    s.learnLog = [...lines, ...problems.map((p) => `(dropped) ${p}`), ...(offers.length ? [`ready to become a skill (the person decides): ${offers.join(', ')}`] : [])];
    save();
    deps.log(`  learn: ${run.endReason}, $${run.costUsd.toFixed(3)}; ${lines.length} change(s)${offers.length ? `; skill candidates ${offers.join(', ')}` : ''}`);
  } catch (e) { deps.log(`  learn: failed (${(e as Error).message}); the run's result is unchanged`); }
}

function readAndCheck(file: string, criteria: Criteria, known: string[]) {
  const text = readPlain(file);
  if (text === null) return { ok: false as const, problems: ['audit.json was not written'], audit: null };
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) { return { ok: false as const, problems: [`audit.json is not valid JSON: ${(e as Error).message}`], audit: null }; }
  return checkAudit(raw, criteria, known);
}

/** Logs in rounds/ that have no record next to them: the process was killed mid-run (a crash, a lost session). */
export function interruptedRuns(dir: RunDir): string[] {
  const rounds = path.join(dir.root, 'rounds');
  if (!fs.existsSync(rounds)) return [];
  const names = fs.readdirSync(rounds);
  return names.filter((n) => n.endsWith('.jsonl') && !names.includes(n.replace(/\.jsonl$/, '.record.json'))).map((n) => n.replace(/\.jsonl$/, '')).sort();
}

export function writeSummary(dir: RunDir, s: LoopState, criteria: Criteria): string {
  const lastFile = s.accepted?.auditFile ?? [...s.attempts].reverse().find((a) => a.auditFile)?.auditFile;
  const last = lastFile ? (JSON.parse(fs.readFileSync(path.join(dir.root, lastFile), 'utf8')) as Audit) : null;
  const sum = buildSummary(s, criteria, last, interruptedRuns(dir));
  fs.writeFileSync(path.join(dir.root, 'summary.json'), JSON.stringify(sum, null, 2) + '\n');
  const md = path.join(dir.root, 'summary.md');
  fs.writeFileSync(md, renderSummaryMd(sum));
  return md;
}

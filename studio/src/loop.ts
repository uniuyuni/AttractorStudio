/**
 * The unattended loop: build -> commit -> snapshot -> audit -> check -> judge -> next round.
 * Everything that talks to a CLI goes through `deps.runRole`, so the whole loop runs against a fake in tests.
 * State is saved after every step; `nextStep(state)` decides what to do, which is also how a crashed run resumes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkAudit, type Audit } from './audit.ts';
import { readCriteria, renderCriteria, type Criteria } from './criteria.ts';
import { frame, loadFixedRules, type Skill } from './context.ts';
import { branchOf, changedSince, commitAll, ensureRepo, exportSnapshot, headOf, isClean, keepBeforeRestore, restoreTo } from './gitOps.ts';
import { renderStatus, STATUS_MARK } from './handoff.ts';
import { ledgerFromRunDir, upsertLedger } from './ledger.ts';
import { judge, limitHit, type Judgement } from './judge.ts';
import { planLens, stageLens } from './lens.ts';
import { loadVisibility, sees, VISIBILITY_FILE, type Step } from './visibility.ts';
import { chairPrompt, COUNCIL_BUDGET_USD, councilAllowed, councilTriggers, critiquePrompt, decisionSection, DEFAULT_CHAIR, DEFAULT_MEMBERS, dissentPrompt, memberPrompt, questionFor, splitCouncilRequest, type CouncilContext, type Trigger } from './council.ts';
import { councilLogs } from './councilView.ts';
import { vendorOf, webCapable } from './models.ts';
import { MAX_AUDIT_TRIES, nextStep, type Attempt, type Final, type LoopConfig, type LoopState, type RoleConfig, type RoleName, type RunSummary } from './loopState.ts';
import { changesSince, guardNote, guardViolations, isInspection } from './nextRun.ts';
import { auditorPrompt, BASE_DIR, builderPrompt, PREV_DIR, PROMPTS_DIR, renderTemplate } from './prompts.ts';
import type { RunRecord } from './record.ts';
import type { RunDir } from './runDir.ts';
import { buildSummary, renderSummaryMd } from './summary.ts';
import { checkAnswerKey, fixQuestions, fixRequest, parseFindings, parseVerdicts, renderFindings, renderInspection, scoreFindings, type InspectionScore } from './inspect.ts';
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
}
export type RoleResult =
  | { status: 'preflight-failed'; note: string }
  | { status: 'done'; record: RunRecord; recordPath: string; reportText: string; /** What the confinement check before this run cost. */ preflightUsd?: number };

export interface LoopDeps {
  runRole(c: RoleCall): Promise<RoleResult>;
  now(): string;
  log(line: string): void;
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
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

export function saveState(d: RunDir, s: LoopState): void { writeAtomic(statePath(d), JSON.stringify(s, null, 2) + '\n'); }
export function loadState(d: RunDir): LoopState | null {
  return fs.existsSync(statePath(d)) ? (JSON.parse(fs.readFileSync(statePath(d), 'utf8')) as LoopState) : null;
}

/** The rules and skills in force for a run; stored with the run so a resume uses the same text. */
export interface LoopContext { fixed: string; projectRules: string | null; skills: { build: Skill[]; audit: Skill[] } }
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

function summarize(role: RoleName, a: { round: number; attempt: number }, { record: rec, recordPath, preflightUsd = 0 }: Extract<RoleResult, { status: 'done' }>, d: RunDir): RunSummary {
  return {
    role, ...(rec.models?.[0] ? { model: rec.models[0] } : {}), round: a.round, attempt: a.attempt, recordPath: rel(d, recordPath), durationMs: rec.durationMs ?? 0, turns: rec.turns,
    tokens: rec.tokens, costUsd: (rec.costUsd ?? 0) + preflightUsd, costBasis: rec.costBasis, endReason: rec.endReason,
    outsideAttempts: rec.outsideAttempts.length, escapes: rec.escapes.length, secretsClean: rec.secretScan.clean,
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

const loadPart = (name: 'lead-plan' | 'coder' | 'coder-fix' | 'researcher' | 'inspector' | 'diagnoser' | 'verifier') => fs.readFileSync(path.join(PROMPTS_DIR, `${name}.md`), 'utf8');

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

/** Run (or resume) until the loop is done or aborted. */
export async function runLoop(dir: RunDir, deps: LoopDeps): Promise<LoopResult> {
  const s = loadState(dir);
  if (!s) throw new Error(`no loop state in ${dir.root}`);
  const cfg = s.config;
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
  // The learned patterns given to this run are fixed at its start (a resume uses the same ones; the learner judges them).
  if (deps.instincts && !s.learned) {
    const all = [...loadInstincts(deps.instincts.project).instincts, ...loadInstincts(deps.instincts.common).instincts];
    s.learned = all.filter((i) => LEARN_ROLES.some((r) => applicable([i], r).length));
    saveState(dir, s);
  }
  const framed = (role: 'build' | 'audit', prompt: string, runAs?: RoleName) =>
    frame(prompt, { fixed: ctx.fixed, projectRules: ctx.projectRules, skills: ctx.skills[role], learned: learnedSection(applicable(s.learned ?? [], runAs ?? role)) });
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
  const finish = (f: Omit<Final, 'at'>) => { s.final = { ...f, at: deps.now() }; save(); deps.log(`${f.kind.toUpperCase()}: ${f.reason} - ${f.detail}`); };
  // The work folder may be one the person also works in: the studio's commits are remembered, a restore first keeps
  // anything else under refs/studio/kept/, and a branch switch during the run stops it instead of committing elsewhere.
  const commit = (message: string): string => { const c = commitAll(cfg.workdir, message); (s.studioCommits ??= []).push(c); return c; };
  const restore = (to: string, why: string): void => {
    const ref = keepBeforeRestore(cfg.workdir, to, s.studioCommits ?? [], `${s.runId}-${deps.now().replace(/[:.]/g, '-')}`);
    if (ref) { (s.kept ??= []).push({ ref, at: deps.now(), why }); deps.log(`  kept what was in the work folder under ${ref} before restoring`); }
    restoreTo(cfg.workdir, to);
  };
  const branchMoved = (): string | null => {
    if (s.branch === undefined) return null;
    const now = branchOf(cfg.workdir);
    return now === s.branch ? null : `the work folder moved from branch ${s.branch ?? '(none)'} to ${now ?? '(none)'} during the run; nothing was committed or restored there`;
  };
  const cur = (): Attempt => s.attempts[s.attempts.length - 1]!;
  const remaining = () => cfg.limits.maxCostUsd - s.costUsd;
  /** A run that got outside its folder, or left a secret behind, stops the loop at once: nothing is launched after it. */
  const unsafe = (r: RunSummary): boolean => {
    if (r.escapes === 0 && r.secretsClean) return false;
    finish({ kind: 'aborted', reason: 'safety', detail: `${r.role} run: ${r.escapes} outside-folder operation(s) not refused, secrets clean=${r.secretsClean}; see ${r.recordPath}` });
    return true;
  };
  const outOfBudget = () => limitHit({ round: 0, costUsd: s.costUsd, elapsedMs: s.elapsedMs, limits: cfg.limits });
  const specReviewPath = path.join(loopDir(dir), 'spec-review.md');
  /** One lens run in its own scratch folder. Returns false when the loop must stop (preflight or safety). */
  const runLens = async (role: 'lens-spec-review' | 'lens-code-review', wd: string, prompt: string, cap: number, at: { round: number; attempt: number }, store: string, runs: RunSummary[]): Promise<boolean> => {
    const res = await deps.runRole({ role, workdir: wd, prompt, cfg: (role === 'lens-code-review' ? cfg.review : undefined) ?? cfg.audit, budgetUsd: Math.min(cap, remaining()), timeoutMs: cfg.roleTimeoutMs, allowRead: cfg.allowRead ?? [], requireCmds: cfg.requireCmds ?? [] });
    if (res.status === 'preflight-failed') { finish({ kind: 'aborted', reason: 'preflight-failed', detail: res.note }); return false; }
    const run = summarize(role, at, res, dir);
    runs.push(run); s.costUsd += run.costUsd; s.elapsedMs += run.durationMs;
    writeAtomic(store, res.reportText.trim() ? res.reportText : `(the ${role} run ended with "${run.endReason}" and left no report)\n`);
    save();
    deps.log(`  ${role}: ${run.endReason}, $${run.costUsd.toFixed(3)}`);
    return !unsafe(run);
  };

  // The starting version's tests, run once by the studio in the VM: every role gets the result instead of running them again.
  const baseTests = baselinePath(dir);
  if (!isInspection(cfg.playbook) && cfg.baseline && cfg.testCmd && deps.baselineTests && !s.final && s.attempts.length === 0 && !fs.existsSync(baseTests)) {
    const wd = path.join(cfg.snapshotsRoot, dir.id, 'base-tests');
    fs.rmSync(wd, { recursive: true, force: true });
    exportSnapshot(cfg.workdir, cfg.baseline, wd);
    deps.log(`  baseline tests: "${cfg.testCmd}" once in a VM on the starting version`);
    const r = await deps.baselineTests(wd, cfg.testCmd);
    writeAtomic(baseTests, `Command: \`${cfg.testCmd}\` in \`~/work\` of a throwaway VM, on the starting version (\`.base\`).\nExit code: ${r.code}. Took ${Math.round(r.ms / 60_000)} min.\nEnd of the output:\n\`\`\`\n${r.out.slice(-12_000)}\n\`\`\`\n`);
    deps.log(`  baseline tests: exit ${r.code}, ${Math.round(r.ms / 60_000)} min`);
    spec = baseSpec + decisionsSection(dir) + baselineSection(dir);
  }

  // Specification review: once, before anything is built. Its notes go to the first builder only.
  if (cfg.lenses?.specReview && !s.final && s.attempts.length === 0 && !fs.existsSync(specReviewPath) && !outOfBudget()) {
    const wd = path.join(cfg.snapshotsRoot, dir.id, 'spec-review');
    fs.rmSync(wd, { recursive: true, force: true }); fs.mkdirSync(wd, { recursive: true });
    fs.writeFileSync(path.join(wd, 'spec.md'), spec);
    fs.copyFileSync(path.join(loopDir(dir), 'criteria.json'), path.join(wd, 'criteria.json'));
    const plan = planLens('spec-review', { target: 'spec.md', context: ['criteria.json'], workdir: wd });
    stageLens(plan);
    s.lensRuns ??= [];
    await runLens('lens-spec-review', wd, plan.prompt, LENS_BUDGET_USD.spec, { round: 0, attempt: 0 }, specReviewPath, s.lensRuns);
  }

  // The inspect playbook: inspector -> verifier -> (score) -> the person picks what to fix. Nothing in the work folder changes.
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
    /** One role in its own fresh copy of the project; a finished one is reused on a resume. null = stop. */
    const one = async (role: 'inspect' | 'verify', file: string, prompt: string, rc: RoleConfig, cap: number): Promise<string | null> => {
      if (fs.existsSync(file) && a.runs.some((r) => r.role === role)) return fs.readFileSync(file, 'utf8');
      const over = outOfBudget();
      if (over) { finish({ kind: 'aborted', reason: 'limit', detail: over }); return null; }
      const wd = path.join(cfg.snapshotsRoot, dir.id, `r1-${role}-${Date.now()}`);
      exportSnapshot(cfg.workdir, a.baseCommit!, wd);
      const res = await deps.runRole({ role, workdir: wd, prompt, cfg: rc, budgetUsd: Math.min(cap, remaining()), timeoutMs: cfg.roleTimeoutMs, allowRead: cfg.allowRead ?? [], requireCmds: cfg.requireCmds ?? [] });
      if (res.status === 'preflight-failed') { finish({ kind: 'aborted', reason: 'preflight-failed', detail: res.note }); return null; }
      const run = summarize(role, a, res, dir);
      a.runs.push(run); s.costUsd += run.costUsd; s.elapsedMs += run.durationMs;
      writeAtomic(file, res.reportText.trim() ? res.reportText : `(the ${role} run ended with "${run.endReason}" and left no report)\n`);
      save();
      deps.log(`  ${role}: ${run.endReason}, $${run.costUsd.toFixed(3)}`);
      return unsafe(run) ? null : res.reportText;
    };
    const inspFile = path.join(reports, 'r1-a1-inspect.md');
    // The inspector gets most of the cap; the verifier only has to redo what was found.
    const report = await one('inspect', inspFile, framed('build', renderTemplate(loadPart(cfg.playbook === 'diagnose' ? 'diagnoser' : 'inspector'), { scope: scope.trim() }), 'inspect'), cfg.build, remaining() * 0.6);
    if (report === null) return;
    a.reportFile = rel(dir, inspFile);
    const findings = parseFindings(report);
    const problems: string[] = [];
    if (!findings.length && !/^##\s*Findings\s*$/im.test(report)) problems.push('the inspector\'s report has no "## Findings" section');
    let verdicts: ReturnType<typeof parseVerdicts>['verdicts'] = [];
    if (findings.length) {
      const text = await one('verify', path.join(reports, 'r1-a1-verify.md'), framed('audit', renderTemplate(loadPart('verifier'), { scope: scope.trim(), findings: renderFindings(findings) }), 'verify'), cfg.audit, remaining());
      if (text === null) return;
      const v = parseVerdicts(text, findings.map((f) => f.id));
      verdicts = v.verdicts; problems.push(...v.problems);
    }
    const keyFile = path.join(loopDir(dir), 'expect.json');
    let score: InspectionScore | null = null;
    if (fs.existsSync(keyFile)) score = scoreFindings(findings, verdicts, checkAnswerKey(JSON.parse(fs.readFileSync(keyFile, 'utf8'))));
    writeAtomic(path.join(loopDir(dir), 'inspection.json'), JSON.stringify({ findings, verdicts, score, problems }, null, 2) + '\n');
    writeAtomic(path.join(loopDir(dir), 'INSPECTION.md'), renderInspection(findings, verdicts, score, problems));
    a.phase = 'audited'; save();
    // The person picks which confirmed findings to fix (question cards in the GUI); the choice becomes a quick fix's request.
    const questions = fixQuestions(findings, verdicts);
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
      const roundTask = builderPrompt({ spec, criteria, round: a.round, prevAudit, regressed: a.attempt > 1 ? earlier?.judgement?.dropped : undefined }) + request;
      const specNotes = !prevAudit && fs.existsSync(specReviewPath) ? specNotesSection(fs.readFileSync(specReviewPath, 'utf8')) : '';
      const acc = s.accepted ? s.attempts.find((x) => x.round === s.accepted!.round && x.attempt === s.accepted!.attempt) : undefined;
      const codeNotes = acc?.codeReviewFile && fs.existsSync(path.join(dir.root, acc.codeReviewFile)) ? codeNotesSection(fs.readFileSync(path.join(dir.root, acc.codeReviewFile), 'utf8')) : '';
      let councilNote = '';
      const taskFor = (step: Step): string => {
        const whole = step === 'build' || step === 'plan' || sees(vis, step, 'task');
        let t = whole ? roundTask : specAndCriteria(spec, criteria);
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
        const before = s.costUsd;
        const acc = s.accepted ? s.attempts.find((x) => x.round === s.accepted!.round && x.attempt === s.accepted!.attempt) : undefined;
        const reports = [acc?.reportFile, acc ? `loop/reports/r${acc.round}-a${acc.attempt}-plan.md` : undefined]
          .filter((f): f is string => !!f && fs.existsSync(path.join(dir.root, f))).map((f) => `### ${path.basename(f)}\n${fs.readFileSync(path.join(dir.root, f), 'utf8')}`).join('\n\n');
        const ctx: CouncilContext = { triggers, question: questionFor(triggers), spec, criteria, audit: prevAudit, reports: sees(vis, 'council', 'reports') ? reports : '' };
        const chairCtx: CouncilContext = { ...ctx, reports: sees(vis, 'chair', 'reports') ? reports : '' };
        const base = path.join(cfg.snapshotsRoot, dir.id, `r${a.round}-a${a.attempt}-council`);
        fs.rmSync(base, { recursive: true, force: true });
        const perRun = COUNCIL_BUDGET_USD / (2 * members.length + 2);
        const firstLog = councilLogs(dir.root).length;
        s.councilNow = { round: a.round, attempt: a.attempt, question: ctx.question, triggers, members, dissent: dissenter, chair, firstLog, at: deps.now() }; save();
        const one = async (role: 'council' | 'dissent' | 'chair', model: string, wd: string, text: string): Promise<string | null> => {
          if (!fs.existsSync(wd)) exportSnapshot(cfg.workdir, a.baseCommit!, wd); // each member works in its own copy
          const res = await deps.runRole({ role, workdir: wd, prompt: frame(text, { fixed: ctx_.fixed, projectRules: ctx_.projectRules, skills: [] }), cfg: { model, auth: cfg.billing?.[vendorOf(model)] ?? cfg.build.auth }, budgetUsd: Math.min(perRun, remaining()), timeoutMs: cfg.roleTimeoutMs, allowRead: cfg.allowRead ?? [], requireCmds: cfg.requireCmds ?? [] });
          if (res.status === 'preflight-failed') { finish({ kind: 'aborted', reason: 'preflight-failed', detail: res.note }); return null; }
          const run = summarize(role, a, res, dir);
          a.runs.push(run); s.costUsd += run.costUsd; s.elapsedMs += run.durationMs; save();
          deps.log(`    ${role} ${model}: ${run.endReason}, $${run.costUsd.toFixed(3)}`);
          return unsafe(run) ? null : res.reportText.trim() || '(no answer)';
        };
        const first: string[] = [];
        for (const [i, m] of members.entries()) { const r = await one('council', m, path.join(base, `m${i + 1}`), memberPrompt(ctx)); if (r === null) return { decision: null, stop: true }; first.push(r); }
        const finals: string[] = [];
        for (const [i, m] of members.entries()) {
          const others = first.filter((_, j) => j !== i);
          const r = await one('council', m, path.join(base, `m${i + 1}`), critiquePrompt(ctx, first[i]!, others));
          if (r === null) return { decision: null, stop: true };
          finals.push(r);
        }
        const dissentCtx: CouncilContext = { ...ctx, audit: sees(vis, 'dissent', 'prevAudit') ? prevAudit : null };
        const objections = await one('dissent', dissenter, path.join(base, 'dissent'), dissentPrompt(dissentCtx, finals));
        if (objections === null) return { decision: null, stop: true };
        const decision = await one('chair', chair, path.join(base, 'chair'), chairPrompt(chairCtx, finals, objections));
        if (decision === null) return { decision: null, stop: true };
        const dirC = path.dirname(councilFile);
        members.forEach((m, i) => writeAtomic(path.join(dirC, `r${a.round}-a${a.attempt}-member${i + 1}.md`), `# Member ${i + 1} (${m})\n\n## First answer\n${first[i]}\n\n## Final answer\n${finals[i]}\n`));
        writeAtomic(path.join(dirC, `r${a.round}-a${a.attempt}-dissent.md`), `# Dissent (${dissenter})\n\n${objections}\n`);
        writeAtomic(councilFile, decision + '\n');
        (s.councils ??= []).push({ round: a.round, attempt: a.attempt, triggers, question: ctx.question, decisionFile: rel(dir, councilFile), costUsd: Math.round((s.costUsd - before) * 1000) / 1000, members, dissent: dissenter, chair, firstLog });
        delete s.councilNow;
        save();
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
      /** One web research run in its own empty folder; null = the loop must stop. Reused on a resume. */
      const research = async (questions: string, at: Attempt): Promise<string | null> => {
        const store = path.join(loopDir(dir), 'reports', `r${at.round}-a${at.attempt}-research.md`);
        if (at.runs.some((r) => r.role === 'research') && fs.existsSync(store)) return fs.readFileSync(store, 'utf8');
        const over = outOfBudget();
        if (over) { finish({ kind: 'aborted', reason: 'limit', detail: over }); return null; }
        const wd = path.join(cfg.snapshotsRoot, dir.id, `r${at.round}-a${at.attempt}-research-${Date.now()}`);
        fs.mkdirSync(wd, { recursive: true });
        const res = await deps.runRole({ role: 'research', workdir: wd, prompt: renderTemplate(loadPart('researcher'), { questions }), cfg: webCapable(cfg.build, cfg.billing),
          budgetUsd: Math.min(RESEARCH_BUDGET_USD, remaining()), timeoutMs: cfg.roleTimeoutMs, allowRead: [], requireCmds: [], web: true });
        if (res.status === 'preflight-failed') { finish({ kind: 'aborted', reason: 'preflight-failed', detail: res.note }); return null; }
        const run = summarize('research', at, res, dir);
        at.runs.push(run); s.costUsd += run.costUsd; s.elapsedMs += run.durationMs;
        const text = res.reportText.trim() || `(the research run ended with "${run.endReason}" and left no report)`;
        writeAtomic(store, text + '\n');
        save();
        deps.log(`  research: ${run.endReason}, $${run.costUsd.toFixed(3)}`);
        return unsafe(run) ? null : text;
      };
      const part = async (role: RoleName, rc: RoleConfig, text: string): Promise<string | null> => {
        // On a resume (a crash, or a safety stop that a re-check cleared) a step that already finished is not paid for twice.
        const n = (reused[role] = (reused[role] ?? 0) + 1);
        const done = a.runs.filter((r) => r.role === role)[n - 1];
        const saved = path.join(loopDir(dir), 'reports', `r${a.round}-a${a.attempt}-${role}.md`);
        if (done && done.escapes === 0 && done.secretsClean && role !== 'build' && fs.existsSync(saved)) {
          deps.log(`  ${role}: already done in this attempt, reusing its report`);
          return fs.readFileSync(saved, 'utf8');
        }
        const over = a.runs.some((r) => r.round === a.round) ? outOfBudget() : null; // the step's first run was already checked
        if (over) { finish({ kind: 'aborted', reason: 'limit', detail: over }); return null; }
        const res = await deps.runRole({ role, workdir: cfg.workdir, prompt: framed('build', text, role), cfg: rc, budgetUsd: Math.min(rc.budgetUsd ?? remaining(), remaining()), timeoutMs: cfg.roleTimeoutMs, allowRead: cfg.allowRead ?? [], requireCmds: cfg.requireCmds ?? [] });
        if (res.status === 'preflight-failed') { finish({ kind: 'aborted', reason: 'preflight-failed', detail: res.note }); return null; }
        const run = summarize(role, a, res, dir);
        a.runs.push(run); s.costUsd += run.costUsd; s.elapsedMs += run.durationMs;
        const out = res.reportText.trim() || `(the ${role} run ended with "${run.endReason}" and said nothing)`;
        if (role !== 'build') writeAtomic(path.join(loopDir(dir), 'reports', `r${a.round}-a${a.attempt}-${role}.md`), out);
        save();
        deps.log(`  ${role}: ${run.endReason}, $${run.costUsd.toFixed(3)}`);
        return unsafe(run) ? null : out;
      };
      let finalReport: string | null;
      if (!cfg.coder) {
        finalReport = await part('build', cfg.build, taskFor('build'));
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
        if (plan !== null && coded !== null) {
          finalReport = coded;
          const over = outOfBudget();
          const moved = over ? null : branchMoved();
          if (over) { finish({ kind: 'aborted', reason: 'limit', detail: over }); stop = true; }
          else if (moved) { finish({ kind: 'aborted', reason: 'workdir-changed', detail: moved }); stop = true; }
          else {
            // The review happens on a clean copy of what the coder left, with the previous accepted version beside it.
            const coderCommit = commit(`studio: round ${a.round} attempt ${a.attempt} (coder, before review)`);
            const wd = path.join(cfg.snapshotsRoot, dir.id, `r${a.round}-a${a.attempt}-review`);
            fs.rmSync(wd, { recursive: true, force: true });
            exportSnapshot(cfg.workdir, coderCommit, wd);
            if (s.accepted && sees(vis, 'review', 'prevVersion')) exportSnapshot(cfg.workdir, s.accepted.commit, path.join(wd, PREV_DIR));
            fs.writeFileSync(path.join(wd, 'spec.md'), spec);
            const store = path.join(loopDir(dir), 'reports', `r${a.round}-a${a.attempt}-review.md`);
            if (!(await runLens('lens-code-review', wd, planLens('code-review').prompt, LENS_BUDGET_USD.code, a, store, a.runs))) stop = true;
            else {
              const review = fs.readFileSync(store, 'utf8');
              if (reviewAsksForFixes(review)) {
                const hidden = '(not shown to you in this setup)';
                finalReport = await part('fix', cfg.coder, renderTemplate(loadPart('coder-fix'), {
                  task: taskFor('fix'), plan: sees(vis, 'fix', 'workOrder') ? plan : hidden,
                  coderReport: sees(vis, 'fix', 'coderReport') ? coded : hidden, review: clip(review),
                }));
              }
            }
          }
        }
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
    } else if (step.kind === 'audit') {
      const report = !sees(vis, 'audit', 'builderReport') ? WITHHELD_REPORT : a.reportFile ? fs.readFileSync(path.join(dir.root, a.reportFile), 'utf8') : '';
      const since = s.accepted?.commit ?? cfg.baseline;
      const changedFiles = since && sees(vis, 'audit', 'changedFiles') ? changedSince(cfg.workdir, since) : undefined;
      const prompt = auditorPrompt({ spec, criteria, round: a.round, prevAudit: s.accepted ? readAudit(s.accepted.auditFile) : null, report, usedMutations: s.knownMutations, changedFiles, hasBase: !!cfg.baseline,
        ...(cfg.guard && cfg.baseline ? { guardNote: guardNote(cfg.guard, guardViolations(cfg.guard, changesSince(cfg.workdir, cfg.baseline))) } : {}) });
      const stale = path.join(a.snapshotDir!, 'audit.json'); // never accept a leftover from a crashed try
      if (fs.existsSync(stale)) fs.unlinkSync(stale);
      const res = await deps.runRole({ role: 'audit', workdir: a.snapshotDir!, prompt: framed('audit', prompt), cfg: cfg.audit, budgetUsd: Math.min(cfg.audit.budgetUsd ?? remaining(), remaining()), timeoutMs: cfg.roleTimeoutMs, allowRead: cfg.allowRead ?? [], requireCmds: cfg.requireCmds ?? [] });
      if (res.status === 'preflight-failed') { finish({ kind: 'aborted', reason: 'preflight-failed', detail: res.note }); break; }
      const run = summarize('audit', a, res, dir);
      a.runs.push(run); a.auditTries++;
      s.costUsd += run.costUsd; s.elapsedMs += run.durationMs;
      if (unsafe(run)) break;
      const chk = readAndCheck(path.join(a.snapshotDir!, 'audit.json'), criteria, s.knownMutations);
      if (chk.ok) {
        const stored = path.join(loopDir(dir), 'audits', `r${a.round}-a${a.attempt}.json`);
        writeAtomic(stored, JSON.stringify(chk.audit, null, 2) + '\n');
        a.auditFile = rel(dir, stored); a.auditProblems = []; a.phase = 'audited';
        for (const m of chk.audit!.mutations) if (!s.knownMutations.includes(m.description)) s.knownMutations.push(m.description);
        save();
        deps.log(`  audited: ${chk.audit!.items.filter((i) => i.verdict === 'pass').length}/${criteria.items.length} pass, $${run.costUsd.toFixed(3)}`);
      } else {
        a.auditProblems = chk.problems; save();
        deps.log(`  audit unusable (${chk.problems.length} problems): ${chk.problems[0]}`);
        if (a.auditTries >= MAX_AUDIT_TRIES) { finish({ kind: 'aborted', reason: 'audit-invalid', detail: chk.problems.slice(0, 5).join('; ') }); break; }
        a.phase = 'committed'; save(); // snapshot again (fresh files) and re-run the auditor
      }
    } else if (step.kind === 'judge') {
      if (cfg.lenses?.codeReview && !a.codeReviewFile && !outOfBudget()) { // a second pair of eyes on the same commit, in its own fresh copy
        const wd = `${a.snapshotDir!}-code-review`;
        fs.rmSync(wd, { recursive: true, force: true });
        exportSnapshot(cfg.workdir, a.buildCommit!, wd);
        if (s.accepted && sees(vis, 'review', 'prevVersion')) exportSnapshot(cfg.workdir, s.accepted.commit, path.join(wd, PREV_DIR));
        fs.writeFileSync(path.join(wd, 'spec.md'), spec);
        const store = path.join(loopDir(dir), 'code-reviews', `r${a.round}-a${a.attempt}.md`);
        a.codeReviewFile = rel(dir, store);
        if (!(await runLens('lens-code-review', wd, planLens('code-review').prompt, LENS_BUDGET_USD.code, a, store, a.runs))) break;
      }
      const curr = readAudit(a.auditFile!);
      const prev = s.accepted ? readAudit(s.accepted.auditFile) : null;
      const j: Judgement = judge({ criteria, curr, prev, round: a.round, costUsd: s.costUsd, elapsedMs: s.elapsedMs, limits: cfg.limits, passHistory: s.passHistory, redoUsed: a.attempt > 1 });
      a.judgement = j; a.phase = 'judged';
      deps.log(`  judged: ${j.state} -> ${j.action} (${j.reason})`);
      // A playbook that outgrows itself (a quick fix that touches many files, or stops making progress) moves on.
      const esc = cfg.escalateTo;
      if (esc && j.action !== 'finish' && j.state !== 'regression') {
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
        s.passHistory.push(j.passCount);
      } else if (a.baseCommit) {
        const moved = branchMoved();
        if (moved) { finish({ kind: 'aborted', reason: 'workdir-changed', detail: moved }); break; }
        restore(a.baseCommit, `round ${a.round} attempt ${a.attempt} regressed`); // regressed changes are not kept in the folder, whether we redo or give up
      }
      save();
      if (j.action === 'finish') finish({ kind: 'done', reason: 'done', detail: j.reason });
      else if (j.action === 'abort') finish({ kind: 'aborted', reason: j.state as 'regression' | 'stalled' | 'limit', detail: j.reason });
    }
  }
  if (s.final && deps.instincts && cfg.learn !== false && !s.learnedAt && s.final.reason !== 'preflight-failed') await learn(dir, s, deps, save);
  const summaryPath = writeSummary(dir, s, criteria);
  if (deps.ledgerFile && s.final) upsertLedger(ledgerFromRunDir(dir.root), deps.ledgerFile);
  return { state: s, summaryPath };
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
      return { role: r.role, round: r.round, attempt: r.attempt, model: r.model, minutes: +(r.durationMs / 60000).toFixed(1), turns: r.turns, costUsd: r.costUsd, endReason: r.endReason, refusedCommands: denied };
    });
    fs.writeFileSync(path.join(wd, 'run.json'), JSON.stringify({ final: s.final, passHistory: s.passHistory, judgements: s.attempts.map((a) => ({ round: a.round, attempt: a.attempt, judgement: a.judgement })), runs }, null, 2) + '\n');
    fs.writeFileSync(path.join(wd, 'instincts.json'), JSON.stringify(all.filter((i) => i.status === 'active'), null, 2) + '\n');
    const given = (s.learned ?? []).map((i) => i.id);
    const prompt = renderTemplate(fs.readFileSync(path.join(PROMPTS_DIR, 'learner.md'), 'utf8'), { given: given.length ? given.join(', ') : '(none)', maxNew: String(MAX_NEW) });
    const res = await deps.runRole({ role: 'learn', workdir: wd, prompt, cfg: cfg.audit, budgetUsd: Math.min(LEARN_BUDGET_USD, left), timeoutMs: Math.min(cfg.roleTimeoutMs, 20 * 60_000), allowRead: [], requireCmds: [] });
    if (res.status === 'preflight-failed') { deps.log(`  learn: preflight failed (${res.note}); nothing learned`); return; }
    const run = summarize('learn', { round: 0, attempt: 0 }, res, dir);
    (s.lensRuns ??= []).push(run); s.costUsd += run.costUsd; s.elapsedMs += run.durationMs;
    const file = path.join(wd, 'learn.json');
    const clean = run.escapes === 0 && run.secretsClean;
    const { out, problems } = parseLearnerOutput(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '', new Set(all.filter((i) => i.status === 'active').map((i) => i.id)), new Set(given));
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
  if (!fs.existsSync(file)) return { ok: false as const, problems: ['audit.json was not written'], audit: null };
  let raw: unknown;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return { ok: false as const, problems: [`audit.json is not valid JSON: ${(e as Error).message}`], audit: null }; }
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

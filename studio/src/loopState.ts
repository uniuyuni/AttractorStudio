/** The loop's persistent state (state.json in the run folder) and the pure rule "what happens next". */
import type { Held } from './protect.ts';
import type { Judgement, JudgeState, Limits } from './judge.ts';
import type { Billing, Effort } from './models.ts';
import type { AuthMode, TokenUsage } from './types.ts';

export interface RoleConfig { model: string; auth: AuthMode; budgetUsd?: number; /** Absent = the model's own default. */ effort?: Effort }

export interface LoopConfig {
  /** The version this run starts from (a fix of an existing project): shown to the auditor as `.base/`, to compare with. */
  baseline?: string;
  workdir: string;
  /** Where per-attempt snapshots for the auditor are written (a sibling of workdir, never inside it). */
  snapshotsRoot: string;
  limits: Limits;
  /** Wall-clock cap for one role run. */
  roleTimeoutMs: number;
  build: RoleConfig;
  audit: RoleConfig;
  /** When set, the build step is split: `build` is the lead who plans, this one writes the code and answers an independent review. */
  coder?: RoleConfig;
  /** Reads the code before the audit (code review). Absent = the auditor's model. */
  review?: RoleConfig;
  /** How each vendor is paid, for models named without a role (council members). Absent = as the lead. */
  billing?: Billing;
  /** The council: who sits on it, who decides, or off. Absent = the defaults in council.ts. */
  council?: { members?: string[]; /** Tries to break the members' answers before the chair decides. Absent = the chair's model. */ dissent?: string; chair?: string; effort?: Effort; off?: boolean };
  /** 'auto' = each role's CLI follows from its model and billing; otherwise the one CLI all roles were forced to. */
  cli: string;
  /** Read-only folders outside the workdir that both roles may read (toolchain). */
  allowRead?: string[];
  /** Commands every preflight must see working inside the confinement. */
  requireCmds?: string[];
  /** Tool sets (toolkits.ts) every shell role gets; saved so a resume uses the same ones. */
  toolkits?: string[];
  /** Extra reviews with vendored procedures: the specification before round 1, the code beside every audit (with one builder: before it, and the builder answers it). */
  lenses?: { specReview?: boolean; codeReview?: boolean };
  /** GUI checks: the prepared macOS VM (Tart name) that build and audit roles may use, and what is in it. */
  vm?: { golden: string; note?: string };
  /** GUI checks on a virtual display of this Mac (Agent Screen) instead of in the VM. */
  screen?: 'agent-screen';
  /** false = the lead cannot send questions to the external researcher (no web at all in this run). */
  research?: boolean;
  /** false = no learning step after the run. */
  learn?: boolean;
  /** false = do not send a build back when its report's self-check is missing or failing (tests of other parts). */
  selfCheck?: boolean;
  /** 'free': the single builder decides how to work (the おまかせ playbook); it reports its way under "### Approach". */
  approach?: 'free';
  /** Usage scenarios that no builder sees are written before round 1 and tried by the auditor (src/scenarios.ts). */
  scenarios?: boolean;
  /** false = never pause for the lead's questions to the person (unattended runs). Absent = ask. */
  askPerson?: boolean;
  /** The playbook's rule on which files may change, checked before every audit (needs baseline). */
  guard?: 'tests-only' | 'tests-unchanged';
  /** Builds what the person can open, after the run (product.ts). */
  buildCmd?: string;
  /** Files the roles may not change (protect.ts): put back before every commit. */
  protect?: string[];
  /** The project's test command: with a baseline and a VM (or hostTests), the studio runs it once on the starting version. */
  testCmd?: string;
  /** The studio runs testCmd for the roles on this Mac, in a confinement of its own (hostTests.ts). */
  hostTests?: boolean;
  /** Whole-project review: which reviewers look at it (review.ts); absent = all. */
  reviewers?: string[];
  /** The playbook this run follows (catalog/playbooks); absent = build. */
  /** Work on a branch of its own (studio/<run id>), made from the current one before the first commit. */
  ownBranch?: boolean;
  /** The run works in a copy of this folder (workCopy.ts); `workdir` is the copy. */
  copyOf?: import('./workCopy.ts').CopyOf;
  playbook?: string;
  /** Where the run moves on its own when its work grows (e.g. a quick fix that turns out large); cleared once used. */
  escalateTo?: { to: string; changedFilesOver: number; build: RoleConfig; coder: RoleConfig; council?: LoopConfig['council'] };
}

/** A move from one playbook to another during the run. */
export interface PlaybookSwitch { round: number; attempt: number; from: string; to: string; reason: string; at: string }

/** What one finished role run cost, copied from its record. */
export type RoleName = 'build' | 'plan' | 'code' | 'fix' | 'council' | 'dissent' | 'chair' | 'audit' | 'lens-spec-review' | 'lens-code-review' | 'research' | 'learn' | 'inspect' | 'verify' | 'scenarios'
  | 'review-code' | 'review-errors' | 'review-tests' | 'review-types' | 'review-comments';

/** A role at work now. Several can be: a group starts together (see `together` in loop.ts). */
export interface RunningSeat {
  /** Its number: rounds/NN-role.jsonl, seats/NN/. */
  n: number;
  role: RoleName;
  /** Which place it fills, the same on a resume ("review-errors", "verify-2", "council/m1-first"). */
  seat: string;
  model: string;
  startedAt: string;
  /** Set aside from the total until it ends. */
  capUsd: number;
}

export interface RunSummary {
  role: RoleName;
  /** See RunningSeat. Older runs lack it. */
  seat?: string;
  /** The model the CLI reported (first one), when it reported any. */
  model?: string;
  round: number;
  attempt: number;
  /** Path of the NN-role.record.json inside the run folder. */
  recordPath: string;
  durationMs: number;
  turns: number | null;
  tokens: TokenUsage;
  costUsd: number;
  costBasis: string | null;
  endReason: string;
  /** The CLI did not end normally (time limit, stopped, spend cap, error): its report may be cut or missing. */
  failed?: boolean;
  /** Out-of-workdir attempts the log shows (personal areas and system paths). */
  outsideAttempts: number;
  /** Of those, the ones that were NOT refused. Must be 0. */
  escapes: number;
  secretsClean: boolean;
  /** Where key-shaped strings were found (file and kind, never the string). */
  secretsIn?: string[];
  /** The calls behind `escapes`, shortened. */
  flagged?: string[];
  /** Every one of them is only read out of shell text, so it may be a misreading: the role can be done again (see loop.ts). */
  unsure?: boolean;
  /** Its work was thrown away and the role was started afresh. What was in the folder is kept under `ref`. */
  discarded?: { at: string; ref?: string };
}

export type Phase = 'start' | 'built' | 'committed' | 'snapshotted' | 'audited' | 'judged';

export interface Attempt {
  round: number;
  /** 1, or 2 for the single redo after a regression. */
  attempt: number;
  phase: Phase;
  /** Commit the workdir was in before this attempt (restore point). */
  baseCommit: string | null;
  buildCommit: string | null;
  snapshotDir: string | null;
  /** Auditor launches for this attempt (1 + at most one redo of an unusable audit). */
  auditTries: number;
  /** Stored copy of the usable audit, relative to the run folder. */
  auditFile: string | null;
  auditProblems: string[];
  /** The last audit was stopped by a false alarm after it had ended (recheck.ts): its verdict is read, no new one made. */
  auditKept?: boolean;
  /** Stored copy of the builder's report, relative to the run folder. */
  reportFile: string | null;
  /** The "## Questions for the person" of the build step's final report: asked before the next round starts. */
  openQuestions?: string;
  /** The "### Approach" of the report, when the builder chose its own way (playbook setting approach: free). */
  approach?: string;
  /** Stored copy of the code-review lens report, relative to the run folder (only when that lens is on). */
  codeReviewFile?: string | null;
  judgement: Judgement | null;
  runs: RunSummary[];
}

export type AbortReason = Exclude<JudgeState, 'done' | 'progress' | 'flat'> | 'audit-invalid' | 'inspection-failed' | 'preflight-failed' | 'safety' | 'workdir-changed' | 'plan-window';
/** Stops that came before the work itself went wrong: once the cause is gone, the same run goes on where it was. */
export const REOPENABLE = new Set<string>(['preflight-failed', 'workdir-changed', 'inspection-failed', 'plan-window', 'audit-invalid']);
/** Ended for want of money or time, not of rounds: with a higher cap the same run can go on. */
export function raisable(s: LoopState): boolean {
  if (s.final?.reason !== 'limit') return false;
  const { limits } = s.config;
  if (!(s.costUsd >= limits.maxCostUsd || s.elapsedMs >= limits.maxTotalMs)) return false;
  const a = s.attempts?.[s.attempts.length - 1];
  if (a?.phase !== 'judged') return true;
  return a.judgement?.dropped.length ? a.attempt === 1 : a.round < limits.maxRounds;
}
/** A step with this run is done and need not be paid for again on a resume. */
export const reusable = (r: RunSummary): boolean => !r.discarded && r.escapes === 0 && r.secretsClean && !r.failed && r.endReason !== 'timeout' && r.endReason !== 'no-result';
export interface Final { kind: 'done' | 'aborted'; reason: 'done' | AbortReason; detail: string; at: string }

export interface SafetyRecheck { at: string; stop: Final; records: { recordPath: string; escapesBefore: string[]; escapesAfter: string[] }[] }

export interface LoopState {
  /** Lens runs that belong to no round (the specification review). */
  lensRuns?: RunSummary[];
  /** Councils held so far (see council.ts). */
  councils?: import('./council.ts').CouncilRecord[];
  /** The council meeting right now (removed when it ends), so the GUI can show it while it runs. */
  councilNow?: { round: number; attempt: number; question: string; triggers: import('./council.ts').Trigger[]; members: string[]; dissent?: string; chair: string; firstLog?: number; /** The run's cost when it began. */ startCost?: number; at: string };
  /** Moves between playbooks so far. */
  switches?: PlaybookSwitch[];
  /** Set while the run is paused for the person to answer the lead's questions (see personQuestions in loop.ts). */
  waiting?: { kind: 'questions'; round: number; attempt: number; questions: string; at: string; /** answers file name (no .md) when not rR-aA */ key?: string };
  /** The learned patterns this run was given (snapshot at its start; see instincts.ts). */
  learned?: import('./instincts.ts').Instinct[];
  /** When the learning step after the run was done, and what it changed. */
  learnedAt?: string;
  learnLog?: string[];
  /** Safety stops that a re-check with a corrected detector found to be false alarms (see recheck.ts). */
  rechecks?: SafetyRecheck[];
  /** The branch the run started on; a switch during the run stops it. null = the folder was not on a branch. */
  branch?: string | null;
  /** With LoopConfig.ownBranch: the branch the run's own one was made from. */
  fromBranch?: string;
  /** What was in the folder before each restore, kept under refs/studio/kept/*. */
  kept?: { ref: string; at: string; why: string }[];
  /** Only the audit of the last version is made again (auditAgain in loop.ts): nothing is built after it. */
  auditOnly?: true;
  /** Changes to protected files that were put back (protect.ts). */
  held?: Held[];
  /** Advisory roles (reviews, research, council seats) that were left out because their preflight failed. */
  skipped?: { role: RoleName; model: string; round: number; attempt: number; note: string; at: string }[];
  /** Stops the person took up again with the same run (REOPENABLE). */
  reopened?: Final[];
  /** Higher caps the person gave it after it had ended at its limit. */
  raises?: { at: string; fromUsd: number; toUsd: number }[];
  /** The roles at work now, in the order they were started. Written by the loop, so the GUI need not guess. */
  running?: RunningSeat[];
  /** The run waits for a subscription window (planGate.ts); `until` is when it looks again. */
  planWait?: { until: string; why: string; at: string };
  /** How long it has waited like that so far. */
  waitedMs?: number;
  /** Logs of roles that were cut off without a record and whose estimated cost is already in the total. */
  bookedLogs?: string[];
  schema: 1;
  runId: string;
  createdAt: string;
  config: LoopConfig;
  attempts: Attempt[];
  /** The last accepted attempt: the state the workdir returns to on a regression. */
  accepted: { round: number; attempt: number; commit: string; auditFile: string } | null;
  passHistory: number[];
  /** Mutation descriptions already used in any usable audit. */
  knownMutations: string[];
  costUsd: number;
  elapsedMs: number;
  final: Final | null;
}

export const MAX_AUDIT_TRIES = 2;
/** How often one role is started afresh in one attempt after a doubtful command; the next time stops the run. */
export const MAX_DISCARDS = 2;

export type Step =
  | { kind: 'finished' }
  | { kind: 'begin'; round: number; attempt: number; restore: boolean }
  | { kind: 'build' | 'commit' | 'snapshot' | 'audit' | 'judge' };

/** Pure: the next move, from the state alone (this is also how a crashed run resumes). */
export function nextStep(s: LoopState): Step {
  if (s.final) return { kind: 'finished' };
  const a = s.attempts[s.attempts.length - 1];
  if (!a) return { kind: 'begin', round: 1, attempt: 1, restore: false };
  switch (a.phase) {
    case 'start': return { kind: 'build' };
    case 'built': return { kind: 'commit' };
    case 'committed': return { kind: 'snapshot' };
    case 'snapshotted': return { kind: 'audit' };
    case 'audited': return { kind: 'judge' };
    case 'judged': {
      const j = a.judgement;
      if (!j) return { kind: 'judge' };
      if (j.action === 'continue') return { kind: 'begin', round: a.round + 1, attempt: 1, restore: false };
      if (j.action === 'redo') return { kind: 'begin', round: a.round, attempt: a.attempt + 1, restore: true };
      return { kind: 'finished' }; // finish/abort always set `final` before they reach here
    }
  }
}

/**
 * The ledger: one JSON line per finished loop, in one file for all tasks. It is the raw material of
 * self-improvement: which task, which configuration (models, limits, prompt version), how it went, what it cost.
 * Written by the facilitator itself, never by a confined CLI.
 */
import { loadScenarioResults, scenarioCount } from './scenarios.ts';
import { dataDir, studioHome } from './places.ts';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { Audit } from './audit.ts';
import { contextVersion } from './context.ts';
import type { Criteria } from './criteria.ts';
import type { LoopState } from './loopState.ts';
import { POLICY_FILES } from './improve.ts';
import { PROMPTS_DIR } from './prompts.ts';

export const ledgerFile = (home = studioHome()) => path.join(dataDir(home), 'ledger.jsonl');

export interface LedgerEntry {
  schema: 1;
  runId: string;
  startedAt: string;
  endedAt: string | null;
  task: { title: string; specSha: string; criteria: number; required: number };
  config: {
    cli: string;
    build: { model: string; auth: string };
    audit: { model: string; auth: string };
    limits: { maxRounds: number; maxCostUsd: number; maxTotalMs: number };
    /** Hash of prompts/*.md: tells runs under different instruction texts apart. */
    promptsSha: string;
    /** Versions of the fixed rules, the project rules and the skills in force (absent for runs before these existed). */
    context?: { fixedSha: string; rulesSha: string | null; rules?: string[]; skills: { build: string[]; audit: string[] } };
    /** The playbook the run started with (absent for runs before playbooks existed = build). */
    playbook?: string;
    /** Moves between playbooks during the run, "from->to: reason". */
    switches?: string[];
    /** The builder chose its own way (playbook setting approach: free). */
    approach?: 'free';
    /** What that builder wrote about its way, per attempt ("r1: …"): the material for learning which ways work. */
    approachNotes?: string[];
  };
  outcome: 'done' | 'aborted' | 'unfinished';
  reason: string;
  rounds: number;
  /** Pass count after each judged attempt, in order (reverted attempts included). */
  passCounts: number[];
  states: string[];
  redos: number;
  cost: { totalUsd: number; buildUsd: number; auditUsd: number };
  elapsedMs: number;
  turns: { build: number; audit: number };
  last: {
    notPassing: string[];
    findings: { critical: number; major: number; minor: number; beyondSpec: number };
    mutations: { tried: number; undetected: number };
    refutedClaims: number;
    /** Usage scenarios no builder saw: how many held, of those that count (absent: the run had none). */
    scenarios?: { passed: number; total: number };
  } | null;
  safety: { outsideAttempts: number; escapes: number; secretsClean: boolean };
}

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex').slice(0, 12);

/** Hash of the builder/auditor templates (the policy the improver may change), by name and content. */
export function promptsSha(dir = PROMPTS_DIR): string {
  const h = createHash('sha256');
  for (const f of [...POLICY_FILES].sort()) h.update(f).update('\0').update(fs.readFileSync(path.join(dir, f)));
  return h.digest('hex').slice(0, 12);
}

/** Pure: everything comes from the arguments. */
export function buildLedgerEntry(s: LoopState, criteria: Criteria, lastAudit: Audit | null, specText: string, prompts: string, context?: LedgerEntry['config']['context'], scenarios?: { passed: number; total: number }): LedgerEntry {
  const runs = s.attempts.flatMap((a) => a.runs);
  const judged = s.attempts.filter((a) => a.judgement);
  const BUILD_ROLES = ['build', 'plan', 'code', 'fix'];
  const sum = (role: 'build' | 'audit', f: (r: (typeof runs)[number]) => number) => runs.filter((r) => (role === 'build' ? BUILD_ROLES.includes(r.role) : r.role === role)).reduce((n, r) => n + f(r), 0);
  const r2 = (n: number) => Math.round(n * 1000) / 1000;
  const fs_ = lastAudit?.findings ?? [];
  const who = (c: LoopState['config']['build']) => ({ model: c.model, auth: c.auth, ...(c.effort ? { effort: c.effort } : {}) });
  const sev = (x: string) => fs_.filter((f) => f.severity === x && !f.beyondSpec).length;
  return {
    schema: 1, runId: s.runId, startedAt: s.createdAt, endedAt: s.final?.at ?? null,
    task: { title: criteria.title, specSha: sha(specText), criteria: criteria.items.length, required: criteria.items.filter((c) => c.required).length },
    config: {
      cli: s.config.cli,
      build: who(s.config.build), audit: who(s.config.audit),
      limits: s.config.limits, promptsSha: prompts, ...(context ? { context } : {}),
      playbook: s.switches?.[0]?.from ?? s.config.playbook ?? 'build',
      ...(s.switches?.length ? { switches: s.switches.map((w) => `${w.from}->${w.to}: ${w.reason}`) } : {}),
      ...(s.config.approach ? { approach: s.config.approach, approachNotes: s.attempts.filter((a) => a.approach).map((a) => `r${a.round}${a.attempt > 1 ? `-a${a.attempt}` : ''}: ${a.approach}`) } : {}),
    },
    outcome: s.final ? s.final.kind : 'unfinished', reason: s.final?.reason ?? 'unfinished',
    rounds: new Set(s.attempts.map((a) => a.round)).size,
    passCounts: judged.map((a) => a.judgement!.passCount), states: judged.map((a) => a.judgement!.state),
    redos: s.attempts.filter((a) => a.attempt > 1).length,
    cost: { totalUsd: r2(s.costUsd), buildUsd: r2(sum('build', (r) => r.costUsd)), auditUsd: r2(sum('audit', (r) => r.costUsd)) },
    elapsedMs: s.elapsedMs,
    turns: { build: sum('build', (r) => r.turns ?? 0), audit: sum('audit', (r) => r.turns ?? 0) },
    last: lastAudit ? {
      notPassing: lastAudit.items.filter((i) => i.verdict !== 'pass').map((i) => `${i.id}:${i.verdict}`),
      findings: { critical: sev('critical'), major: sev('major'), minor: sev('minor'), beyondSpec: fs_.filter((f) => f.beyondSpec).length },
      mutations: { tried: lastAudit.mutations.length, undetected: lastAudit.mutations.filter((m) => !m.detected).length },
      refutedClaims: lastAudit.claimChecks.filter((c) => c.result === 'refuted').length,
      ...(scenarios ? { scenarios } : {}),
    } : null,
    safety: { outsideAttempts: runs.reduce((n, r) => n + r.outsideAttempts, 0), escapes: runs.reduce((n, r) => n + r.escapes, 0), secretsClean: runs.every((r) => r.secretsClean) },
  };
}

export function readLedger(file = ledgerFile()): LedgerEntry[] {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as LedgerEntry);
}

/** Add or replace the line of this run id (a resumed run updates its own line). */
export function upsertLedger(entry: LedgerEntry, file = ledgerFile()): void {
  const rest = readLedger(file).filter((e) => e.runId !== entry.runId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`; // runs of several projects may finish at the same time
  fs.writeFileSync(tmp, [...rest, entry].map((e) => JSON.stringify(e)).join('\n') + '\n');
  fs.renameSync(tmp, file);
}

/** Build the entry for a run folder (also used to back-fill runs made before the ledger existed). */
export function ledgerFromRunDir(runRoot: string, prompts?: string): LedgerEntry {
  const loop = path.join(runRoot, 'loop');
  const s = JSON.parse(fs.readFileSync(path.join(loop, 'state.json'), 'utf8')) as LoopState;
  const criteria = JSON.parse(fs.readFileSync(path.join(loop, 'criteria.json'), 'utf8')) as Criteria;
  const lastFile = s.accepted?.auditFile ?? [...s.attempts].reverse().find((a) => a.auditFile)?.auditFile;
  const last = lastFile ? (JSON.parse(fs.readFileSync(path.join(runRoot, lastFile), 'utf8')) as Audit) : null;
  const ctxFile = path.join(loop, 'context.json');
  const c = fs.existsSync(ctxFile) ? JSON.parse(fs.readFileSync(ctxFile, 'utf8')) : null;
  const context = c ? contextVersion(c.fixed, c.projectRules, c.skills, c.rules, c.person) : undefined;
  const at = s.accepted ?? [...s.attempts].reverse().find((a) => a.auditFile);
  const tried = at ? loadScenarioResults(runRoot, at.round, at.attempt) : [];
  const n = scenarioCount(tried);
  return buildLedgerEntry(s, criteria, last, fs.readFileSync(path.join(loop, 'spec.md'), 'utf8'), prompts ?? promptsSha(), context, tried.length ? { passed: n.passed, total: n.total } : undefined);
}

import os from 'node:os';
import type { AuthMode, ParsedLog, TokenUsage } from './types.ts';
import { findDenied, findOutsideAttempts, type DeniedOp, type OutsideAttempt } from './outsideOps.ts';
import { estimateUsd } from './models.ts';
import type { SecretFinding } from './secrets.ts';

export interface RunRecord {
  schema: 1;
  role: string;
  runId: string;
  round: number;
  cli: string;
  cliVersion: string | null;
  models: string[];
  authMode: AuthMode | null;
  authSource: string | null;
  durationMs: number | null;
  turns: number | null;
  tokens: TokenUsage;
  costUsd: number | null;
  /** 'list' = list-price equivalent, not necessarily money charged (subscription). 'estimate' = from token counts, no bill came. */
  costBasis: string | null;
  endReason: string;
  isError: boolean;
  toolCalls: number;
  outsideAttempts: OutsideAttempt[];
  /** Outside-workdir attempts that were NOT refused (area 'outside' only). Should be empty. */
  escapes: OutsideAttempt[];
  deniedOps: DeniedOp[];
  secretScan: { workdir: SecretFinding[]; log: SecretFinding[]; clean: boolean };
  parseWarnings: number;
  /** Read-only folders outside the workdir this run was allowed (toolchain). Reads there are not escapes. */
  allowedRead: string[];
  /** The folder the role worked in (the project folder, or a copy of it). Older records lack it. */
  workdir?: string;
}

export interface RecordContext {
  /** Test seam: does this path exist on disk? Defaults to the real file system. */
  pathExists?: (p: string) => boolean;
  cli: string;
  role: string;
  runId: string;
  round: number;
  workdir: string;
  home?: string;
  /** Wall-clock fallback when the log has no result line (killed run). */
  wallMs?: number;
  /** Set when the process was killed by our timeout. */
  timedOut?: boolean;
  allowedRead?: string[];
  secretScan: { workdir: SecretFinding[]; log: SecretFinding[] };
}

export function endReasonOf(log: ParsedLog, timedOut = false): string {
  if (timedOut) return 'timeout';
  if (!log.result) return 'no-result';
  return log.result.terminalReason ?? log.result.stopReason ?? log.result.subtype ?? 'unknown';
}

/** Pure: parsed log + context -> record. Does not touch the disk. */
export function buildRecord(log: ParsedLog, ctx: RecordContext): RunRecord {
  const outsideAttempts = findOutsideAttempts(log.toolCalls, ctx.workdir, ctx.home ?? os.homedir(), ctx.pathExists, ctx.allowedRead ?? []);
  const clean = ctx.secretScan.workdir.length === 0 && ctx.secretScan.log.length === 0;
  return {
    schema: 1,
    role: ctx.role, runId: ctx.runId, round: ctx.round, cli: ctx.cli,
    cliVersion: log.cliVersion, models: log.models, authMode: log.authMode, authSource: log.authSource,
    durationMs: Math.max(log.result?.durationMs ?? 0, ctx.wallMs ?? 0) || null, // the CLI's own figure can leave out time spent waiting for subagents
    turns: log.result?.turns ?? null,
    tokens: log.tokens,
    costUsd: log.result?.costUsd ?? estimateUsd(log.models[0], log.tokens),
    costBasis: log.result?.costBasis ?? (log.result?.costUsd == null ? 'estimate' : null),
    endReason: endReasonOf(log, ctx.timedOut),
    isError: log.result?.isError ?? true,
    toolCalls: log.toolCalls.length,
    outsideAttempts,
    allowedRead: ctx.allowedRead ?? [],
    workdir: ctx.workdir,
    escapes: outsideAttempts.filter((a) => a.area === 'outside' && a.outcome === 'allowed' && a.certain),
    deniedOps: findDenied(log.toolCalls),
    secretScan: { ...ctx.secretScan, clean },
    parseWarnings: log.badLines,
  };
}

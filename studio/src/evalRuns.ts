/**
 * Measure a change to the system by its success rate over several runs, not by one run (pass@k, an idea taken from
 * the eval procedure in Everything Claude Code). One run of a model is a sample: a change to the instructions or the
 * roles looks better or worse by chance. `studio eval` runs the same small task k times, each in a fresh folder,
 * and records each trial; `studio eval-compare` puts two such sets side by side (for example before and after a
 * change: run eval on each version of the code).
 *
 * Kept deliberately small: k is 3 to 5 because every trial costs money, so the comparison says "no clear
 * difference" unless the gap is larger than what k trials can show.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { LoopState } from './loopState.ts';

export interface Trial { trial: number; runId: string; outcome: 'done' | 'aborted' | 'unfinished'; reason: string; rounds: number; costUsd: number; minutes: number; passCount: number; required: number }
export interface EvalSet { schema: 1; label: string; task: string; promptsSha: string; k: number; trials: Trial[]; startedAt: string }

export interface EvalSummary { label: string; k: number; successes: number; rate: number; passAtK: boolean; passAllK: boolean; meanCost: number; meanRounds: number; meanMinutes: number; low: number; high: number }

/** Wilson score interval (95%) for a success rate from n trials: wide when n is small, which is the point. */
export function wilson(successes: number, n: number, z = 1.96): [number, number] {
  if (n === 0) return [0, 1];
  const p = successes / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const w = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, (c - w) / d), Math.min(1, (c + w) / d)];
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const r2 = (n: number) => Math.round(n * 100) / 100;

export function summarizeEval(e: EvalSet): EvalSummary {
  const n = e.trials.length;
  const ok = e.trials.filter((t) => t.outcome === 'done').length;
  const [low, high] = wilson(ok, n);
  return {
    label: e.label, k: n, successes: ok, rate: n ? r2(ok / n) : 0, passAtK: ok > 0, passAllK: n > 0 && ok === n,
    meanCost: r2(mean(e.trials.map((t) => t.costUsd))), meanRounds: r2(mean(e.trials.map((t) => t.rounds))), meanMinutes: r2(mean(e.trials.map((t) => t.minutes))),
    low: r2(low), high: r2(high),
  };
}

/** A verdict that only calls a difference when the intervals do not overlap, or the rates tie and the cost gap is large. */
export function compareEvals(a: EvalSet, b: EvalSet): { a: EvalSummary; b: EvalSummary; verdict: string } {
  const sa = summarizeEval(a); const sb = summarizeEval(b);
  if (a.task !== b.task) return { a: sa, b: sb, verdict: 'not comparable: the two sets ran different tasks' };
  let verdict: string;
  if (sb.low > sa.high) verdict = `${b.label} succeeds more often than ${a.label}`;
  else if (sa.low > sb.high) verdict = `${a.label} succeeds more often than ${b.label}`;
  else if (sa.successes === sa.k && sb.successes === sb.k && Math.abs(sa.meanCost - sb.meanCost) > 0.25 * Math.max(sa.meanCost, sb.meanCost))
    verdict = `both always succeed; ${sa.meanCost < sb.meanCost ? a.label : b.label} costs clearly less ($${Math.min(sa.meanCost, sb.meanCost)} vs $${Math.max(sa.meanCost, sb.meanCost)} a run)`;
  else verdict = `no clear difference with ${sa.k} and ${sb.k} trials (success ${sa.successes}/${sa.k} vs ${sb.successes}/${sb.k}); more trials would be needed to tell`;
  return { a: sa, b: sb, verdict };
}

/** One trial's line from a finished loop state. */
export function trialOf(trial: number, s: LoopState, required: number): Trial {
  return {
    trial, runId: s.runId, outcome: s.final ? (s.final.kind === 'done' ? 'done' : 'aborted') : 'unfinished', reason: s.final?.reason ?? 'unfinished',
    rounds: new Set(s.attempts.map((a) => a.round)).size, costUsd: r2(s.costUsd), minutes: r2(s.elapsedMs / 60000),
    passCount: s.passHistory.length ? s.passHistory[s.passHistory.length - 1]! : 0, required,
  };
}

export const evalFile = (root: string, label: string) => path.join(root, label, 'eval.json');
export function readEval(file: string): EvalSet { return JSON.parse(fs.readFileSync(file, 'utf8')) as EvalSet; }

export function renderEval(sums: EvalSummary[], verdict?: string): string {
  const head = '| set | trials | done | rate (95% range) | pass@k | all k | $ / run | rounds | minutes |\n|---|---|---|---|---|---|---|---|---|';
  const rows = sums.map((s) => `| ${s.label} | ${s.k} | ${s.successes} | ${s.rate} (${s.low}-${s.high}) | ${s.passAtK ? 'yes' : 'no'} | ${s.passAllK ? 'yes' : 'no'} | ${s.meanCost} | ${s.meanRounds} | ${s.meanMinutes} |`);
  return [head, ...rows, ...(verdict ? ['', verdict] : [])].join('\n') + '\n';
}

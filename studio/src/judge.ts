/** Round-by-round decision. Pure: no I/O, no CLI. */
import type { Criteria } from './criteria.ts';
import type { Audit } from './audit.ts';

export interface Limits { maxRounds: number; maxCostUsd: number; maxTotalMs: number }
export const DEFAULT_LIMITS: Limits = { maxRounds: 3, maxCostUsd: 15, maxTotalMs: 3 * 2 * 45 * 60_000 };

export type JudgeState = 'done' | 'progress' | 'flat' | 'regression' | 'stalled' | 'limit';
/** What the loop does next. */
export type JudgeAction = 'finish' | 'continue' | 'redo' | 'abort';

export interface JudgeInput {
  criteria: Criteria;
  curr: Audit;
  /** The audit of the last ACCEPTED round, or null in round 1. */
  prev: Audit | null;
  /** Rounds completed including this one (a redo does not add a round). */
  round: number;
  costUsd: number;
  elapsedMs: number;
  limits: Limits;
  /** Pass counts of the accepted rounds before this one, oldest first. */
  passHistory: readonly number[];
  /** True when this round has already been redone once after a regression. */
  redoUsed: boolean;
}

export interface Judgement {
  state: JudgeState;
  action: JudgeAction;
  passCount: number;
  /** Ids that were pass before and are not now, because this round broke them. */
  dropped: string[];
  /** Ids that were pass before and are not now, but the defect was already there (earlier audit missed it). Not a regression. */
  reclassified: string[];
  /** Required ids that are not pass. */
  missingRequired: string[];
  reason: string;
}

export const passIds = (a: Audit): string[] => a.items.filter((i) => i.verdict === 'pass').map((i) => i.id);

export function limitHit(i: Pick<JudgeInput, 'round' | 'costUsd' | 'elapsedMs' | 'limits'>): string | null {
  if (i.costUsd >= i.limits.maxCostUsd) return `cost $${i.costUsd.toFixed(2)} reached the cap $${i.limits.maxCostUsd}`;
  if (i.elapsedMs >= i.limits.maxTotalMs) return `elapsed time reached the cap`;
  if (i.round >= i.limits.maxRounds) return `round ${i.round} reached the cap ${i.limits.maxRounds}`;
  return null;
}

/**
 * Order matters: regression > done > stalled > limit > progress/flat.
 * - A previously passing item that fails now only because the audit got sharper (`preexisting`, shown by running
 *   the same check on the previous version) is NOT a regression: the work is kept and the item goes back on the list.
 * - regression (a previously passing item dropped): redo the round once, then abort.
 *   If cost/time is already spent there is nothing to redo with, so that is `limit`.
 * - done needs every required item pass, no regression, and no critical/major finding inside the specification.
 *   `unverifiable` never counts as pass.
 * - stalled = the pass count did not rise for 2 rounds in a row (this one and the one before).
 * - limit = rounds, cost or time at (>=) the cap and not done.
 */
export function judge(i: JudgeInput): Judgement {
  const pass = new Set(passIds(i.curr));
  const passCount = pass.size;
  const lost = i.prev ? passIds(i.prev).filter((id) => !pass.has(id)) : [];
  const old = new Set(i.curr.items.filter((it) => it.preexisting === true).map((it) => it.id));
  const dropped = lost.filter((id) => !old.has(id));
  const reclassified = lost.filter((id) => old.has(id));
  const missingRequired = i.criteria.items.filter((c) => c.required && !pass.has(c.id)).map((c) => c.id);
  const out = (state: JudgeState, action: JudgeAction, reason: string): Judgement => ({ state, action, passCount, dropped, reclassified, missingRequired, reason });

  if (dropped.length) {
    const spent = i.costUsd >= i.limits.maxCostUsd || i.elapsedMs >= i.limits.maxTotalMs;
    if (spent) return out('limit', 'abort', `regression in ${dropped.join(', ')}, but ${limitHit({ ...i, round: 0 })}`);
    if (i.redoUsed) return out('regression', 'abort', `regression in ${dropped.join(', ')} again after the redo`);
    return out('regression', 'redo', `regression in ${dropped.join(', ')}; revert this round's changes and redo it once`);
  }
  // A critical or major finding inside the specification blocks `done` even when every required item passes
  // (an optional item such as the design check can carry it). Cost, time and rounds still stop the loop.
  const blocking = (a: Audit | null) => (a ? a.findings.filter((f) => f.severity !== 'minor' && !f.beyondSpec).length : Infinity);
  if (missingRequired.length === 0) {
    const n = blocking(i.curr);
    if (n === 0) return out('done', 'finish', 'every required item passes');
    const heavy = `every required item passes, but ${n} critical/major finding(s) remain`;
    const lim = limitHit(i);
    if (lim) return out('limit', 'abort', `${heavy}; ${lim}`);
    return n < blocking(i.prev) ? out('progress', 'continue', heavy) : out('flat', 'continue', `${heavy}, no fewer than before`);
  }

  // Items the earlier audit passed by mistake never really counted: compare against the corrected number.
  const prevCount = (i.passHistory.length ? i.passHistory[i.passHistory.length - 1]! : 0) - reclassified.length;
  const rose = passCount > prevCount;
  const prevRose = i.passHistory.length >= 1 && i.passHistory[i.passHistory.length - 1]! > (i.passHistory.length >= 2 ? i.passHistory[i.passHistory.length - 2]! : 0);
  if (!rose && i.passHistory.length >= 1 && !prevRose) return out('stalled', 'abort', 'the pass count did not rise for two rounds in a row');
  const lim = limitHit(i);
  if (lim) return out('limit', 'abort', lim);
  return rose ? out('progress', 'continue', `pass count ${prevCount} -> ${passCount}`) : out('flat', 'continue', `pass count stayed at ${passCount}; one more flat round stops the loop`);
}

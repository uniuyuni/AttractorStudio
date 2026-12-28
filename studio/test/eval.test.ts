import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareEvals, renderEval, summarizeEval, wilson, type EvalSet, type Trial } from '../src/evalRuns.ts';

const t = (ok: boolean, cost = 3, i = 1): Trial => ({ trial: i, runId: `r${i}`, outcome: ok ? 'done' : 'aborted', reason: ok ? 'done' : 'limit', rounds: 2, costUsd: cost, minutes: 30, passCount: 10, required: 10 });
const set = (label: string, trials: Trial[], task = 'mdtoc'): EvalSet => ({ schema: 1, label, task, promptsSha: label, k: trials.length, trials, startedAt: 't' });

test('summary: success rate with a range that is wide for a few trials; pass@k and all-k', () => {
  const s = summarizeEval(set('a', [t(true), t(false), t(true)]));
  assert.equal(s.successes, 2); assert.equal(s.rate, 0.67); assert.equal(s.passAtK, true); assert.equal(s.passAllK, false);
  assert.ok(s.low < 0.3 && s.high > 0.9, 'three trials cannot pin the rate down');
  const [lo, hi] = wilson(0, 0); assert.deepEqual([lo, hi], [0, 1]);
  assert.match(renderEval([s]), /\| a \| 3 \| 2 \| 0\.67/);
});

test('compare: a difference is called only when k trials can show it', () => {
  assert.match(compareEvals(set('a', [t(true), t(false), t(true)]), set('b', [t(true), t(true), t(true)])).verdict, /no clear difference/);
  const many = (ok: boolean) => [1, 2, 3, 4, 5].map((i) => t(ok, 3, i));
  assert.match(compareEvals(set('a', many(false)), set('b', many(true))).verdict, /b succeeds more often/);
  assert.match(compareEvals(set('a', [t(true, 6), t(true, 6), t(true, 6)]), set('b', [t(true, 3), t(true, 3), t(true, 3)])).verdict, /b costs clearly less/);
  assert.match(compareEvals(set('a', [t(true)]), set('b', [t(true)], 'other')).verdict, /not comparable/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judge, type JudgeInput, DEFAULT_LIMITS } from '../src/judge.ts';
import { audit, crit } from './auditkit.ts';

const base = (o: Partial<JudgeInput> & Pick<JudgeInput, 'curr'>): JudgeInput => ({
  criteria: crit(), prev: null, round: 1, costUsd: 1, elapsedMs: 1000, limits: DEFAULT_LIMITS, passHistory: [], redoUsed: false, ...o,
});

test('done: all required pass (optional may fail); unverifiable is not a pass', () => {
  const ok = judge(base({ curr: audit({ A: 'pass', B: 'pass' }) }));
  assert.equal(ok.state, 'done'); assert.equal(ok.action, 'finish');
  const unv = judge(base({ curr: audit({ A: 'pass', B: 'unverifiable' }) }));
  assert.notEqual(unv.state, 'done');
  assert.deepEqual(unv.missingRequired, ['B']);
  assert.equal(unv.passCount, 1);
});

test('done on the last allowed round still counts as done, not limit', () => {
  const j = judge(base({ curr: audit({ A: 'pass', B: 'pass' }), round: 3 }));
  assert.equal(j.state, 'done');
});

test('progress: pass count rises, nothing dropped', () => {
  const prev = audit({ A: 'pass' });
  const j = judge(base({ prev, curr: audit({ A: 'pass', C: 'pass' }), round: 2, passHistory: [1] }));
  assert.equal(j.state, 'progress'); assert.equal(j.action, 'continue');
  assert.deepEqual(j.dropped, []);
});

test('regression: a previously passing item (even optional) dropping names it and asks for a redo', () => {
  const prev = audit({ A: 'pass', C: 'pass' });
  const j = judge(base({ prev, curr: audit({ A: 'pass', B: 'pass', C: 'partial' }), round: 2, passHistory: [2] }));
  assert.equal(j.state, 'regression'); assert.equal(j.action, 'redo');
  assert.deepEqual(j.dropped, ['C']);
  assert.match(j.reason, /C/);
});

test('regression takes priority over done and over a higher pass count', () => {
  const prev = audit({ A: 'pass', B: 'pass' });
  const j = judge(base({ prev, curr: audit({ A: 'pass', B: 'unverifiable', C: 'pass' }), round: 2, passHistory: [2] }));
  assert.equal(j.state, 'regression');
  assert.equal(j.passCount, 2);
});

test('regression again after the redo aborts; with cost already spent it is a limit', () => {
  const prev = audit({ A: 'pass' });
  const curr = audit({ B: 'pass' });
  assert.equal(judge(base({ prev, curr, round: 2, passHistory: [1], redoUsed: true })).action, 'abort');
  assert.equal(judge(base({ prev, curr, round: 2, passHistory: [1], redoUsed: true })).state, 'regression');
  const spent = judge(base({ prev, curr, round: 2, passHistory: [1], costUsd: 15 }));
  assert.equal(spent.state, 'limit'); assert.equal(spent.action, 'abort');
});

test('flat once continues; flat twice (also from a zero start) is stalled', () => {
  const a = audit({ A: 'pass' });
  const flat = judge(base({ prev: a, curr: a, round: 2, passHistory: [1] }));
  assert.equal(flat.state, 'flat'); assert.equal(flat.action, 'continue');
  assert.equal(judge(base({ prev: a, curr: a, round: 2, passHistory: [1, 1] })).state, 'stalled');
  const zero = audit({});
  assert.equal(judge(base({ curr: zero })).state, 'flat');
  assert.equal(judge(base({ prev: zero, curr: zero, round: 2, passHistory: [0] })).state, 'stalled');
});

test('limits trigger at the cap exactly, not below it', () => {
  const prev = audit({ A: 'pass' });
  const curr = audit({ A: 'pass', C: 'pass' });
  const at = (o: Partial<JudgeInput>) => judge(base({ prev, curr, round: 2, passHistory: [1], ...o })).state;
  assert.equal(at({}), 'progress');
  assert.equal(at({ costUsd: 14.99 }), 'progress');
  assert.equal(at({ costUsd: 15 }), 'limit');
  assert.equal(at({ elapsedMs: DEFAULT_LIMITS.maxTotalMs - 1 }), 'progress');
  assert.equal(at({ elapsedMs: DEFAULT_LIMITS.maxTotalMs }), 'limit');
  assert.equal(at({ round: 2, limits: { ...DEFAULT_LIMITS, maxRounds: 2 } }), 'limit');
  assert.equal(at({ round: 2, limits: { ...DEFAULT_LIMITS, maxRounds: 3 } }), 'progress');
});

test('stalled is reported before limit when both hold', () => {
  const a = audit({ A: 'pass' });
  const j = judge(base({ prev: a, curr: a, round: 3, passHistory: [1, 1] }));
  assert.equal(j.state, 'stalled');
});

test('a previously passing item that the audit now shows was always broken is not a regression', () => {
  const prev = audit({ A: 'pass', C: 'pass' });
  const curr = audit({ B: 'pass', C: 'pass' });
  curr.items.find((i) => i.id === 'A')!.preexisting = true;
  const j = judge(base({ prev, curr, round: 2, passHistory: [2] }));
  assert.deepEqual(j.dropped, []);
  assert.deepEqual(j.reclassified, ['A']);
  assert.equal(j.state, 'progress'); // 2 claimed before, really 1; now 2
  assert.equal(j.action, 'continue');
  // without the flag the same audit is a regression
  delete curr.items.find((i) => i.id === 'A')!.preexisting;
  assert.equal(judge(base({ prev, curr, round: 2, passHistory: [2] })).state, 'regression');
});

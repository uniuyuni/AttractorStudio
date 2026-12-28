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

test('council triggers: flat, a heavy finding still open after a round, a reverted regression; the lead request is split off the order', async () => {
  const { councilTriggers, splitCouncilRequest, councilAllowed } = await import('../src/council.ts');
  const att = (o: any) => ({ round: 1, attempt: 1, phase: 'judged', baseCommit: null, buildCommit: null, snapshotDir: null, auditTries: 1, auditFile: null, auditProblems: [], reportFile: null, judgement: null, runs: [], ...o });
  const j = (state: string, passCount: number, dropped: string[] = []) => ({ state, action: 'continue', passCount, dropped, reclassified: [], missingRequired: [], reason: '' });
  const s: any = { attempts: [att({ round: 1, judgement: j('progress', 3) }), att({ round: 2, judgement: j('flat', 3) })], councils: [] };
  const cur: any = att({ round: 3, phase: 'start' });
  s.attempts.push(cur);
  const heavy: any = { items: [], claimChecks: [], mutations: [], findings: [{ severity: 'major', text: 'Markers inside inline code are honoured by --insert' }, { severity: 'minor', text: 'tmp dirs left behind' }],
    followUps: [{ finding: 'Markers inside inline code are honoured by --insert', status: 'open', evidence: 'e' }, { finding: 'tmp dirs left behind', status: 'open', evidence: 'e' }] };
  const t = councilTriggers(s, cur, heavy);
  assert.deepEqual(t.map((x: any) => x.kind), ['flat', 'persistent']);
  assert.doesNotMatch(t[1]!.detail, /tmp dirs/); // a minor finding that lingers is not "hard"
  const redo: any = att({ round: 2, attempt: 2, phase: 'start' });
  const s2: any = { attempts: [att({ round: 1, judgement: j('progress', 3) }), att({ round: 2, judgement: j('regression', 2, ['F3']) }), redo] };
  assert.deepEqual(councilTriggers(s2, redo, null).map((x: any) => x.kind), ['regression']);
  assert.deepEqual(splitCouncilRequest('do A\n\n## Council request\nX or Y?'), ['do A', 'X or Y?']);
  assert.deepEqual(splitCouncilRequest('do A'), ['do A', null]);
  assert.match(councilAllowed({ ...s, councils: [{ round: 3, attempt: 1 }] }, cur, 10)!, /already met/);
  assert.match(councilAllowed({ ...s, councils: [{ round: 1, attempt: 1 }, { round: 2, attempt: 1 }] }, cur, 10)!, /already held 2/);
  assert.match(councilAllowed(s, cur, 1)!, /budget/);
  assert.equal(councilAllowed(s, cur, 10), null);
});

test('a major finding inside the spec blocks done even when every required item passes; outside the spec it does not', () => {
  const heavy = { ...audit({ A: 'pass', B: 'pass' }), findings: [{ severity: 'major' as const, text: 'Japanese preset names show as boxes' }] };
  const j = judge(base({ curr: heavy }));
  assert.equal(j.state, 'progress'); assert.equal(j.action, 'continue'); assert.match(j.reason, /1 critical\/major/);
  assert.equal(judge(base({ prev: heavy, curr: heavy, round: 2, passHistory: [2] })).state, 'flat');
  assert.equal(judge(base({ curr: heavy, round: 3 })).state, 'limit');
  const outside = { ...heavy, findings: [{ severity: 'major' as const, text: 'x', beyondSpec: true }] };
  assert.equal(judge(base({ curr: outside })).state, 'done');
  const fewer = judge(base({ prev: { ...heavy, findings: [...heavy.findings, ...heavy.findings] }, curr: heavy, round: 2, passHistory: [2] }));
  assert.equal(fewer.state, 'progress');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderStatus } from '../src/handoff.ts';
import type { LoopState } from '../src/loopState.ts';
import { DEFAULT_LIMITS } from '../src/judge.ts';
import { audit, crit } from './auditkit.ts';

const base = (): LoopState => ({
  schema: 1, runId: 'r1', createdAt: 't',
  config: { workdir: '/w/proj', snapshotsRoot: '/s', limits: DEFAULT_LIMITS, roleTimeoutMs: 1, cli: 'claude', build: { model: 'mb', auth: 'apiKey' }, audit: { model: 'ma', auth: 'apiKey' } },
  attempts: [], accepted: null, passHistory: [], knownMutations: [], costUsd: 1.5, elapsedMs: 60000, final: null,
});
const input = (s: LoopState, a = null as ReturnType<typeof audit> | null) => ({ state: s, criteria: crit(), acceptedAudit: a, acceptedReport: a ? 'ran npm test: 3 passed' : null, changedFiles: ['lib/a.js'], runRoot: '/runs/r1', now: 'now' });

test('status before anything ran: says what happens next and how to resume', () => {
  const t = renderStatus(input(base()));
  assert.match(t, /途中/);
  assert.match(t, /studio loop --workdir \/w\/proj --id r1/);
  assert.match(t, /この仕組みを使わずに続ける/);
});

test('status mid-run: interrupted build is called out; open items and findings are listed heaviest first', () => {
  const s = base();
  const a = audit({ A: 'pass' });
  a.findings = [{ severity: 'minor', text: 'small' }, { severity: 'critical', text: 'data loss', itemId: 'B' }, { severity: 'minor', text: 'odd input', beyondSpec: true }];
  s.attempts = [
    { round: 1, attempt: 1, phase: 'judged', baseCommit: 'a', buildCommit: 'bbbbbbbbbbbb', snapshotDir: null, auditTries: 1, auditFile: 'f', auditProblems: [], reportFile: 'r', runs: [],
      judgement: { state: 'progress', action: 'continue', passCount: 1, dropped: [], reclassified: [], missingRequired: ['B'], reason: 'pass count 0 -> 1' } },
    { round: 2, attempt: 1, phase: 'start', baseCommit: 'c', buildCommit: null, snapshotDir: null, auditTries: 0, auditFile: null, auditProblems: [], reportFile: null, judgement: null, runs: [] },
  ];
  s.accepted = { round: 1, attempt: 1, commit: 'bbbbbbbbbbbb', auditFile: 'f' };
  const t = renderStatus(input(s, a));
  assert.match(t, /2 巡目/);
  assert.match(t, /途中の変更が残っている/);
  assert.match(t, /\*\*B\*\* （必須） fail/);
  assert.ok(t.indexOf('data loss') < t.indexOf('small'));
  assert.match(t, /仕様書に書かれていない点[\s\S]*odd input/);
  assert.match(t, /lib\/a\.js/);
  assert.match(t, /ran npm test: 3 passed/);
});

test('status after an abort says the work is not finished; after done it does not offer a resume', () => {
  const s = base(); s.final = { kind: 'aborted', reason: 'limit', detail: 'cost reached the cap', at: 't' };
  assert.match(renderStatus(input(s)), /途中で停止（limit）[\s\S]*終わっていません/);
  s.final = { kind: 'done', reason: 'done', detail: 'ok', at: 't' };
  const t = renderStatus(input(s));
  assert.match(t, /完了/);
  assert.doesNotMatch(t, /studio loop --workdir/);
});

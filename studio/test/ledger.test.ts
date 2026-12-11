import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildLedgerEntry, readLedger, upsertLedger } from '../src/ledger.ts';
import { loadRoles, parseRoles } from '../src/roles.ts';
import type { LoopState } from '../src/loopState.ts';
import { DEFAULT_LIMITS } from '../src/judge.ts';
import { audit, crit } from './auditkit.ts';

const run = (role: 'build' | 'audit', cost: number) => ({
  role, round: 1, attempt: 1, recordPath: 'x', durationMs: 1000, turns: 5, tokens: { input: 1, output: 1, cacheRead: 0, cacheCreation: 0 },
  costUsd: cost, costBasis: 'api', endReason: 'completed', outsideAttempts: 2, escapes: 0, secretsClean: true,
});
const state = (): LoopState => ({
  schema: 1, runId: 'r1', createdAt: '2026-01-01T00:00:00Z',
  config: { workdir: '/w', snapshotsRoot: '/s', limits: DEFAULT_LIMITS, roleTimeoutMs: 1, cli: 'claude', build: { model: 'mb', auth: 'apiKey' }, audit: { model: 'ma', auth: 'apiKey' } },
  attempts: [{
    round: 1, attempt: 1, phase: 'judged', baseCommit: 'a', buildCommit: 'b', snapshotDir: null, auditTries: 1, auditFile: 'f', auditProblems: [], reportFile: null,
    judgement: { state: 'done', action: 'finish', passCount: 2, dropped: [], reclassified: [], missingRequired: [], reason: 'ok' },
    runs: [run('build', 0.5), run('audit', 0.25)],
  }],
  accepted: null, passHistory: [2], knownMutations: [], costUsd: 0.75, elapsedMs: 2000, final: { kind: 'done', reason: 'done', detail: 'ok', at: '2026-01-01T00:10:00Z' },
});

test('ledger entry: configuration, trajectory, cost split and last-audit counts', () => {
  const a = audit({ A: 'pass', B: 'pass' });
  a.findings = [{ severity: 'major', text: 'x' }, { severity: 'minor', text: 'y', beyondSpec: true }];
  const e = buildLedgerEntry(state(), crit(), a, 'SPEC', 'p123');
  assert.equal(e.outcome, 'done');
  assert.deepEqual(e.config.build, { model: 'mb', auth: 'apiKey' });
  assert.equal(e.config.promptsSha, 'p123');
  assert.deepEqual(e.passCounts, [2]);
  assert.deepEqual(e.cost, { totalUsd: 0.75, buildUsd: 0.5, auditUsd: 0.25 });
  assert.deepEqual(e.last!.findings, { critical: 0, major: 1, minor: 0, beyondSpec: 1 });
  assert.deepEqual(e.last!.notPassing, ['C:fail']);
  assert.deepEqual(e.last!.mutations, { tried: 3, undetected: 1 });
  assert.deepEqual(e.safety, { outsideAttempts: 4, escapes: 0, secretsClean: true });
});

test('upsertLedger: one line per run id; a second write of the same run replaces its line', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-')), 'l.jsonl');
  const e = buildLedgerEntry(state(), crit(), null, 'SPEC', 'p');
  upsertLedger(e, file); upsertLedger({ ...e, runId: 'r2' }, file); upsertLedger({ ...e, reason: 'changed' }, file);
  const all = readLedger(file);
  assert.deepEqual(all.map((x) => x.runId).sort(), ['r1', 'r2']);
  assert.equal(all.find((x) => x.runId === 'r1')!.reason, 'changed');
});

test('roles: the shipped defaults load; a bad file is rejected', () => {
  const r = loadRoles();
  assert.ok(r.build.model && r.audit.model && r.preflight.model);
  assert.throws(() => parseRoles({ schema: 1, build: { cli: 'claude', model: 'm', auth: 'nope' }, audit: {}, preflight: {} }));
});

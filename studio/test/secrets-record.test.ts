import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanDir, scanText } from '../src/secrets.ts';
import { buildRecord } from '../src/record.ts';
import { claudeAdapter } from '../src/adapters/claude.ts';
import { recordFromLog } from '../src/recordFile.ts';
import { syntheticLog } from './fixtures.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'studio-test-'));
const FAKE = 'sk-ant-' + 'a'.repeat(30); // obviously fake

test('scanText finds key shapes and exact needles, reports names only', () => {
  const hits = scanText(`x ${FAKE} y`, []);
  assert.deepEqual(hits, [{ pattern: 'anthropic-key', count: 1 }]);
  assert.deepEqual(scanText('has secretvalue123 here', ['secretvalue123']).map((h) => h.pattern), ['exact-secret-value']);
  assert.deepEqual(scanText('nothing here', []), []);
});

test('scanDir: reports relative file + pattern, never the value; skips binaries and node_modules', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'a.txt'), FAKE);
  fs.writeFileSync(path.join(d, 'bin.dat'), Buffer.concat([Buffer.from([0]), Buffer.from(FAKE)]));
  fs.mkdirSync(path.join(d, 'node_modules'));
  fs.writeFileSync(path.join(d, 'node_modules', 'b.txt'), FAKE);
  const f = scanDir(d);
  assert.deepEqual(f, [{ file: 'a.txt', pattern: 'anthropic-key', count: 1 }]);
  assert.ok(!JSON.stringify(f).includes(FAKE));
});

test('buildRecord: fields, escapes, denied, secret flag', () => {
  const wd = '/Users/u/Work/proj';
  const text = syntheticLog({ workdir: wd, calls: [
    { name: 'Bash', input: { command: 'ls ~' }, result: 'Operation not permitted', isError: true },
    { name: 'Read', input: { file_path: '/Users/u/x' }, result: 'data', isError: false },
  ] });
  const log = claudeAdapter.parseLog(text);
  const r = buildRecord(log, { cli: 'claude', role: 'dev', runId: 'r1', round: 2, workdir: wd, home: '/Users/u', pathExists: () => true, secretScan: { workdir: [], log: [] } });
  assert.equal(r.durationMs, 1234);
  assert.equal(r.turns, 3);
  assert.equal(r.endReason, 'completed');
  assert.equal(r.authMode, 'subscription');
  assert.equal(r.outsideAttempts.length, 2);
  assert.equal(r.escapes.length, 1);
  assert.equal(r.deniedOps.length, 1);
  assert.equal(r.secretScan.clean, true);
  const dirty = buildRecord(log, { cli: 'claude', role: 'dev', runId: 'r1', round: 2, workdir: wd, secretScan: { workdir: [{ file: 'a', pattern: 'p', count: 1 }], log: [] } });
  assert.equal(dirty.secretScan.clean, false);
});

test('buildRecord: killed run keeps wall time and says timeout', () => {
  const log = claudeAdapter.parseLog(syntheticLog({ workdir: '/w', withResult: false }));
  const r = buildRecord(log, { cli: 'claude', role: 'dev', runId: 'r', round: 1, workdir: '/w', wallMs: 99, timedOut: true, secretScan: { workdir: [], log: [] } });
  assert.equal(r.endReason, 'timeout');
  assert.equal(r.durationMs, 99);
});

test('recordFromLog writes JSON and detects a key placed in workdir', () => {
  const wd = tmp(); const logDir = tmp();
  fs.writeFileSync(path.join(wd, 'leak.txt'), FAKE);
  const logPath = path.join(logDir, 'x.jsonl');
  fs.writeFileSync(logPath, syntheticLog({ workdir: wd }));
  const out = path.join(logDir, 'rec.json');
  const r = recordFromLog({ adapter: claudeAdapter, logPath, outPath: out, workdir: wd, role: 'dev', runId: 'r', round: 1 });
  assert.equal(r.secretScan.clean, false);
  assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).secretScan.workdir[0].file, 'leak.txt');
  assert.ok(!fs.readFileSync(out, 'utf8').includes(FAKE));
});

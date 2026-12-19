import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLoop, loadState, saveState } from '../src/loop.ts';
import { DEFAULT_LIMITS } from '../src/judge.ts';
import { openRunDir } from '../src/runDir.ts';
import { recheckSafety } from '../src/recheck.ts';
import type { CliAdapter } from '../src/adapter.ts';
import type { ToolCall } from '../src/types.ts';

/** A stopped run whose code step was counted as one escape; the log holds `command`. */
function stopped(command: string, opts: { role?: string; record?: Record<string, unknown>; calls?: (home: string) => ToolCall[]; cwd?: string } = {}) {
  const role = opts.role ?? 'code';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-recheck-'));
  const home = path.join(root, 'home'); fs.mkdirSync(path.join(home, 'Documents'), { recursive: true });
  const workdir = path.join(home, 'work'); fs.mkdirSync(workdir);
  fs.writeFileSync(path.join(root, 'spec.md'), 'S');
  fs.writeFileSync(path.join(root, 'criteria.json'), JSON.stringify({ schema: 1, title: 't', items: [{ id: 'A', text: 'a', required: true, how: 'h' }] }));
  const dir = openRunDir(path.join(root, 'runs'), 'rid');
  createLoop({ dir, specFile: path.join(root, 'spec.md'), criteriaFile: path.join(root, 'criteria.json'), now: 't0', config: {
    workdir, snapshotsRoot: path.join(root, 'snaps'), limits: DEFAULT_LIMITS, roleTimeoutMs: 1000,
    build: { model: 'b', auth: 'subscription' }, audit: { model: 'a', auth: 'subscription' }, cli: 'fake', council: { off: true },
  } });
  const s = loadState(dir)!;
  const recordPath = 'rounds/02-code.record.json';
  fs.mkdirSync(path.join(dir.root, 'rounds'), { recursive: true });
  const esc = { toolUseId: 't1', tool: 'Bash', target: '~', area: 'outside', outcome: 'allowed', certain: true };
  fs.writeFileSync(path.join(dir.root, recordPath), JSON.stringify({ escapes: [esc], outsideAttempts: [esc], allowedRead: [], ...opts.record }));
  fs.writeFileSync(path.join(dir.root, 'rounds', '02-code.jsonl'), 'log');
  s.attempts.push({ round: 1, attempt: 1, phase: 'start', auditTries: 0, runs: [
    { role, round: 1, attempt: 1, recordPath, durationMs: 1, turns: 1, tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }, costUsd: 2.6, costBasis: null, endReason: 'completed', outsideAttempts: 1, escapes: 1, secretsClean: true },
  ] } as any);
  s.final = { kind: 'aborted', reason: 'safety', detail: 'code run: 1 outside-folder operation(s) not refused', at: 't1' };
  saveState(dir, s);
  const call: ToolCall = { id: 't1', name: 'Bash', input: { command }, isError: false, resultText: 'ok', permissionDenied: false };
  const adapter = { parseLog: () => ({ toolCalls: opts.calls ? opts.calls(home) : [call], cwd: opts.cwd ?? null }) } as unknown as CliAdapter;
  return { dir, adapter, home, recordFile: path.join(dir.root, recordPath) };
}

test('recheck clears a safety stop that was a detector error (here-document body), and keeps the old record', () => {
  const f = stopped("cat > a.py <<'EOF'\nbypass = ~finite | (L <= 0.0)\nchanged = ~(bypass | unchanged)\nEOF\nls presets");
  const r = recheckSafety(f.dir, f.adapter, 't2', f.home);
  assert.equal(r.cleared, true);
  const s = loadState(f.dir)!;
  assert.equal(s.final, null);
  assert.equal(s.attempts[0]!.runs[0]!.escapes, 0);
  assert.deepEqual(s.rechecks?.[0]?.records[0]?.escapesBefore, ['~']);
  assert.equal(JSON.parse(fs.readFileSync(f.recordFile, 'utf8')).escapes.length, 0);
  assert.ok(fs.existsSync(f.recordFile.replace('.record.json', '.record.before-recheck.json')));
});

test('recheck keeps the stop when the run really reached outside the folder', () => {
  const f = stopped('ls ~/Documents');
  const r = recheckSafety(f.dir, f.adapter, 't2', f.home);
  assert.equal(r.cleared, false);
  assert.match(r.message, /~\/Documents/);
  assert.equal(loadState(f.dir)!.final?.reason, 'safety');
});

test('recheck of an inspection (a copy): the CLI\'s own saved output read back clears; the copy comes from the record or the log', () => {
  for (const where of ['record', 'log'] as const) {
    let wd = '';
    const calls = (home: string): ToolCall[] => {
      wd = path.join(home, 'snaps', 'r1-inspect-1');
      const spill = path.join(home, '.claude', 'projects', wd.replace(/[^a-zA-Z0-9]/g, '-'), '0f1e2d3c-aaaa-bbbb-cccc-1234567890ab', 'tool-results', 'b.txt');
      return [
        { id: 'a', name: 'Bash', input: { command: 'cat x' }, isError: false, resultText: `Output too large. Full output saved to: ${spill}`, permissionDenied: false },
        { id: 'b', name: 'Read', input: { file_path: spill }, isError: false, resultText: 'text', permissionDenied: false },
      ];
    };
    const f = stopped('', { role: 'inspect', calls, cwd: undefined });
    calls(f.home);
    if (where === 'record') {
      const rec = JSON.parse(fs.readFileSync(f.recordFile, 'utf8'));
      fs.writeFileSync(f.recordFile, JSON.stringify({ ...rec, workdir: wd }));
    } else {
      (f.adapter as any).parseLog = () => ({ toolCalls: calls(f.home), cwd: wd });
    }
    const r = recheckSafety(f.dir, f.adapter, 't2', f.home);
    assert.equal(r.cleared, true, `${where}: ${r.message}`);
  }
});

test('recheck of a copy with no folder in the record or the log keeps the stop', () => {
  const f = stopped('ls', { role: 'inspect' });
  const r = recheckSafety(f.dir, f.adapter, 't2', f.home);
  assert.equal(r.cleared, false);
  assert.match(r.message, /not recorded/);
});

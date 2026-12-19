/**
 * Re-check a run that stopped for safety, with the current outside-folder detector.
 *
 * When the detector itself was wrong (it read a here-document body or a command meant for the VM as a host path),
 * the stop was a false alarm. This reads the saved CLI logs again, rewrites their records, and, only when no run
 * still shows an outside-folder operation that was not refused and every secret scan was clean, clears the stop so
 * the same run can be resumed. It launches nothing and costs nothing.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CliAdapter } from './adapter.ts';
import { loadState, saveState } from './loop.ts';
import type { LoopState, RunSummary } from './loopState.ts';
import { findOutsideAttempts } from './outsideOps.ts';
import type { RunRecord } from './record.ts';
import type { RunDir } from './runDir.ts';

export interface RecheckResult { cleared: boolean; message: string; state: LoopState }

/** Roles that work in the project folder itself; the others (audit, lenses, inspect) work in copies, whose folder
 * the record names (or, in older records, the CLI's own log). */
const IN_WORKDIR = new Set(['build', 'plan', 'code', 'fix']);

export function recheckSafety(dir: RunDir, adapter: CliAdapter, now: string, home = os.homedir()): RecheckResult {
  const s = loadState(dir);
  if (!s) throw new Error(`no loop state in ${dir.root}`);
  const stop = s.final;
  if (!stop || stop.kind !== 'aborted' || stop.reason !== 'safety') return { cleared: false, message: 'this run did not stop for safety; nothing to re-check', state: s };
  const runs: RunSummary[] = [...(s.lensRuns ?? []), ...s.attempts.flatMap((a) => a.runs)];
  const flagged = runs.filter((r) => r.escapes > 0 || !r.secretsClean);
  if (flagged.some((r) => !r.secretsClean)) return { cleared: false, message: 'a secret was found in a run folder or log; this is not a detector question, and the stop stays', state: s };
  const records: NonNullable<LoopState['rechecks']>[number]['records'] = [];
  const still: string[] = [];
  for (const r of flagged) {
    const recFile = path.join(dir.root, r.recordPath);
    const logFile = recFile.replace(/\.record\.json$/, '.jsonl');
    const rec = JSON.parse(fs.readFileSync(recFile, 'utf8')) as RunRecord;
    const log = adapter.parseLog(fs.readFileSync(logFile, 'utf8'));
    const workdir = rec.workdir ?? (IN_WORKDIR.has(r.role) ? s.config.workdir : log.cwd);
    if (!workdir) return { cleared: false, message: `the ${r.role} run worked in a copy whose folder is not recorded; check it by hand`, state: s };
    const attempts = findOutsideAttempts(log.toolCalls, workdir, home, undefined, rec.allowedRead ?? []);
    const escapes = attempts.filter((a) => a.area === 'outside' && a.outcome === 'allowed' && a.certain);
    records.push({ recordPath: r.recordPath, escapesBefore: rec.escapes.map((e) => e.target), escapesAfter: escapes.map((e) => e.target) });
    if (escapes.length) { still.push(...escapes.map((e) => `${r.role}: ${e.target}`)); continue; }
    const backup = recFile.replace(/\.record\.json$/, '.record.before-recheck.json');
    if (!fs.existsSync(backup)) fs.copyFileSync(recFile, backup);
    fs.writeFileSync(recFile, JSON.stringify({ ...rec, outsideAttempts: attempts, escapes }, null, 2) + '\n');
    r.outsideAttempts = attempts.length; r.escapes = 0;
  }
  if (still.length) { saveState(dir, s); return { cleared: false, message: `still outside the folder and not refused: ${still.join(', ')}`, state: s }; }
  (s.rechecks ??= []).push({ at: now, stop, records });
  s.final = null;
  saveState(dir, s);
  return { cleared: true, message: `the safety stop was a detector error (${records.flatMap((x) => x.escapesBefore).join(', ')}); the run can be resumed with the same id`, state: s };
}

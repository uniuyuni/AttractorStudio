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
import { reusable, type LoopState, type RunSummary } from './loopState.ts';
import { findOutsideAttempts } from './outsideOps.ts';
import type { RunRecord } from './record.ts';
import type { RunDir } from './runDir.ts';
import { madeInScratch } from './recordFile.ts';
import { committedKeys, scanFile } from './secrets.ts';

export interface RecheckResult { cleared: boolean; message: string; state: LoopState }

/** Roles that work in the project folder itself; the others (audit, lenses, inspect) work in copies, whose folder
 * the record names (or, in older records, the CLI's own log). */
const IN_WORKDIR = new Set(['build', 'plan', 'code', 'fix']);

/**
 * Whether every key-shaped string of a record is one the project's history already held when the run started (test data that
 * was copied), or one that a test made in the scratch folder. A file that is gone, or a real key handed to the CLI, cannot be cleared.
 */
function onlyCommitted(rec: RunRecord, workdir: string | null, logFile: string, committed: Set<string>): boolean {
  const { workdir: inFolder, log } = rec.secretScan;
  if ([...inFolder, ...log].some((f) => f.pattern === 'exact-secret-value')) return false;
  if (log.length && scanFile(logFile, [], committed).length) return false;
  return inFolder.every((f) => {
    if (madeInScratch(f)) return true;
    const file = workdir && path.resolve(workdir, f.file);
    if (!file || !file.startsWith(workdir + path.sep) || !fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return false;
    return scanFile(file, [], committed).length === 0;
  });
}

export function recheckSafety(dir: RunDir, adapter: CliAdapter, now: string, home = os.homedir()): RecheckResult {
  const s = loadState(dir);
  if (!s) throw new Error(`no loop state in ${dir.root}`);
  const stop = s.final;
  if (!stop || stop.kind !== 'aborted' || stop.reason !== 'safety') return { cleared: false, message: 'この実行は、安全のための停止ではありません', state: s };
  const runs: RunSummary[] = [...(s.lensRuns ?? []), ...s.attempts.flatMap((a) => a.runs)];
  const flagged = runs.filter((r) => !r.discarded && (r.escapes > 0 || !r.secretsClean));
  const records: NonNullable<LoopState['rechecks']>[number]['records'] = [];
  const still: string[] = []; let testData = false;
  for (const r of flagged) {
    const recFile = path.join(dir.root, r.recordPath);
    const logFile = recFile.replace(/\.record\.json$/, '.jsonl');
    const rec = JSON.parse(fs.readFileSync(recFile, 'utf8')) as RunRecord;
    const log = adapter.parseLog(fs.readFileSync(logFile, 'utf8'));
    const workdir = rec.workdir ?? (IN_WORKDIR.has(r.role) ? s.config.workdir : log.cwd);
    if (!workdir) return { cleared: false, message: `${r.role} の役が使った写しの場所が記録に無いため、調べ直せません`, state: s };
    const base = s.attempts[0]?.baseCommit;
    const cleanNow = r.secretsClean || (!!base && onlyCommitted(rec, workdir, logFile, committedKeys(s.config.workdir, base)));
    if (!cleanNow) return { cleared: false, message: '作業フォルダか記録に、このプロジェクトの履歴に無い、秘密らしい文字列が残っています。読み違いとは言えないので、停止を外しません', state: s };
    const attempts = findOutsideAttempts(log.toolCalls, workdir, home, undefined, rec.allowedRead ?? []);
    const escapes = attempts.filter((a) => a.area === 'outside' && a.outcome === 'allowed' && a.certain);
    records.push({ recordPath: r.recordPath, escapesBefore: rec.escapes.map((e) => e.target), escapesAfter: escapes.map((e) => e.target) });
    if (escapes.length) { still.push(...escapes.map((e) => `${r.role}: ${e.target}`)); continue; }
    const backup = recFile.replace(/\.record\.json$/, '.record.before-recheck.json');
    if (!fs.existsSync(backup)) fs.copyFileSync(recFile, backup);
    fs.writeFileSync(recFile, JSON.stringify({ ...rec, outsideAttempts: attempts, escapes, secretScan: r.secretsClean ? rec.secretScan : { workdir: [], log: [], clean: true } }, null, 2) + '\n');
    r.outsideAttempts = attempts.length; r.escapes = 0; if (!r.secretsClean) testData = true; r.secretsClean = true; delete r.secretsIn;
  }
  if (still.length) { saveState(dir, s); return { cleared: false, message: `作業フォルダの外への操作が残っています: ${still.join('、')}`, state: s }; }
  (s.rechecks ??= []).push({ at: now, stop, records });
  s.final = null;
  // The audit that was stopped had come to its end: its verdict is used, not paid for again.
  const a = s.attempts[s.attempts.length - 1]; const last = a?.runs[a.runs.length - 1];
  if (a?.phase === 'snapshotted' && last?.role === 'audit' && flagged.includes(last) && reusable(last)) a.auditKept = true;
  saveState(dir, s);
  return { cleared: true, message: `安全確認の読み違いでした（${[...records.flatMap((x) => x.escapesBefore), ...(testData ? ['試験用の作り物の文字列'] : [])].join('、')}）。続きから再開できます`, state: s };
}

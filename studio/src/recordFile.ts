import fs from 'node:fs';
import type { CliAdapter } from './adapter.ts';
import { buildRecord, type RunRecord } from './record.ts';
import { scanDir, scanFile } from './secrets.ts';

export interface RecordFileOptions {
  adapter: CliAdapter;
  logPath: string;
  outPath: string;
  workdir: string;
  role: string;
  runId: string;
  round: number;
  /** Exact secret values handed to the CLI; searched for, never written out. */
  secrets?: string[];
  wallMs?: number;
  timedOut?: boolean;
  /** Read-only folders the run was allowed besides its workdir. */
  allowedRead?: string[];
}

/** Read a log, scan workdir + log for keys, write the record JSON. */
export function recordFromLog(o: RecordFileOptions): RunRecord {
  const log = o.adapter.parseLog(fs.readFileSync(o.logPath, 'utf8'));
  const record = buildRecord(log, {
    cli: o.adapter.id, role: o.role, runId: o.runId, round: o.round, workdir: o.workdir,
    wallMs: o.wallMs, timedOut: o.timedOut, allowedRead: o.allowedRead,
    secretScan: { workdir: scanDir(o.workdir, o.secrets), log: scanFile(o.logPath, o.secrets) },
  });
  fs.writeFileSync(o.outPath, JSON.stringify(record, null, 2) + '\n');
  return record;
}

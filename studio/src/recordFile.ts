import fs from 'node:fs';
import path from 'node:path';
import { SCRATCH_DIR } from './adapters/claude.ts';
import type { CliAdapter } from './adapter.ts';
import { buildRecord, type RunRecord } from './record.ts';
import { knownKeys, scanDir, scanFile, type SecretFinding } from './secrets.ts';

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
  /** What the workdir held before the role started (a person's own folder may hold keys): only new ones count. */
  before?: SecretFinding[];
  /** Fingerprints of the keys the folder already held (secrets.ts knownKeys). */
  known?: Set<string>;
  /** Fingerprints of the keys in the project's own history (secrets.ts committedKeys): a copy of one is no finding. */
  committed?: Set<string>;
}

/** Findings that were not there before the role ran (a new file, or more of a pattern in the same file). */
export function newFindings(after: SecretFinding[], before: SecretFinding[] = []): SecretFinding[] {
  return after.filter((f) => !before.some((b) => b.file === f.file && b.pattern === f.pattern && b.count >= f.count));
}

/**
 * A key-shaped string in the scratch folder: programs that handle keys make such strings when they are tested, and that
 * folder is never committed or handed over. A real key that was given to the CLI (an exact value) counts there too.
 */
export const madeInScratch = (f: SecretFinding): boolean => f.pattern !== 'exact-secret-value' && f.file.startsWith(SCRATCH_DIR + path.sep);

/** Read a log, scan workdir + log for keys, write the record JSON. */
export function recordFromLog(o: RecordFileOptions): RunRecord {
  const log = o.adapter.parseLog(fs.readFileSync(o.logPath, 'utf8'));
  const scratch = path.join(o.workdir, SCRATCH_DIR);
  const known = new Set([...(o.known ?? []), ...(fs.lstatSync(scratch, { throwIfNoEntry: false })?.isDirectory() ? knownKeys(scratch) : [])]); // a test's output may show them
  const record = buildRecord(log, {
    cli: o.adapter.id, role: o.role, runId: o.runId, round: o.round, workdir: o.workdir,
    wallMs: o.wallMs, timedOut: o.timedOut, allowedRead: o.allowedRead,
    secretScan: { workdir: newFindings(scanDir(o.workdir, o.secrets, o.committed), o.before).filter((f) => !madeInScratch(f)), log: scanFile(o.logPath, o.secrets, known) },
  });
  fs.writeFileSync(o.outPath, JSON.stringify(record, null, 2) + '\n');
  return record;
}

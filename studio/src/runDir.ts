import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { cacheDir, homeOf } from './places.ts';
import { isWithin } from './pathScope.ts';

export interface RunDir {
  /** <runsRoot>/runs/<id> */
  root: string;
  id: string;
}

export function defaultRunsRoot(workdir: string): string {
  return path.join(path.dirname(workdir), `${path.basename(workdir)}-studio-runs`);
}

/** A cache folder of one project; by its records folder, so that no work folder gets folders of ours next to it. */
const cacheOf = (kind: string, runsRoot: string) => {
  const name = path.basename(runsRoot);
  // Records kept elsewhere: two of them may have the same name.
  const own = homeOf(runsRoot) === path.dirname(path.dirname(runsRoot)) ? name : `${name}-${createHash('sha256').update(path.resolve(runsRoot)).digest('hex').slice(0, 8)}`;
  return path.join(cacheDir(homeOf(runsRoot)), kind, own);
};
/** Where the throwaway copies for the roles go. */
export const snapshotsRootOf = (runsRoot: string): string => cacheOf('snapshots', runsRoot);
/** Build output fetched from the VM, for the next role. */
export const vmCacheDir = (runsRoot: string): string => cacheOf('vm', runsRoot);

export function newRunId(now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  return `${stamp}-${randomBytes(2).toString('hex')}`;
}

/** The records folder must be outside the workdir (or the CLI could read it). */
export function assertSeparate(workdir: string, runsRoot: string): void {
  if (isWithin(workdir, runsRoot) || isWithin(runsRoot, workdir)) {
    throw new Error(`records folder (${runsRoot}) and workdir (${workdir}) must not contain each other`);
  }
}

export function openRunDir(runsRoot: string, id: string): RunDir {
  const root = path.join(runsRoot, 'runs', id);
  fs.mkdirSync(root, { recursive: true });
  return { root, id };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Layout helpers: one place that knows every file name. */
export const layout = {
  criteria: (r: RunDir) => path.join(r.root, 'criteria.md'),
  /** What one role run needs for itself: its confinement settings, its preflight, its prompt. Shared with no other. */
  configDir: (r: RunDir, seat: number) => path.join(r.root, 'seats', pad(seat), 'config'),
  preflightDir: (r: RunDir, seat: number) => path.join(r.root, 'seats', pad(seat), 'preflight'),
  promptFile: (r: RunDir, seat: number) => path.join(r.root, 'seats', pad(seat), 'prompt.txt'),
  /** The tool sets whose smoke build passed in this run: the one thing all its roles share. */
  smokeFile: (r: RunDir) => path.join(r.root, 'toolkit-smoke-ok.json'),
  roundLog: (r: RunDir, round: number, role: string) => path.join(r.root, 'rounds', `${pad(round)}-${role}.jsonl`),
  roundErr: (r: RunDir, round: number, role: string) => path.join(r.root, 'rounds', `${pad(round)}-${role}.err`),
  roundRecord: (r: RunDir, round: number, role: string) => path.join(r.root, 'rounds', `${pad(round)}-${role}.record.json`),
};

/**
 * Take the next number for a role run. The folder made here holds it from the start, so roles that work at the same
 * time never get the same number, and the numbers follow the order in which they were started.
 */
export function takeSeat(r: RunDir): number {
  const read = (dir: string, re: RegExp) => { const d = path.join(r.root, dir); return fs.existsSync(d) ? fs.readdirSync(d).map((f) => Number(re.exec(f)?.[1] ?? 0)) : []; };
  fs.mkdirSync(path.join(r.root, 'seats'), { recursive: true });
  for (let n = Math.max(0, ...read('rounds', /^(\d+)-.*\.jsonl$/), ...read('seats', /^(\d+)$/)) + 1; ; n++) {
    try { fs.mkdirSync(path.join(r.root, 'seats', pad(n))); return n; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
  }
}

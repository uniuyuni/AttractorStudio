import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { isWithin } from './pathScope.ts';

export interface RunDir {
  /** <runsRoot>/runs/<id> */
  root: string;
  id: string;
}

export function defaultRunsRoot(workdir: string): string {
  return path.join(path.dirname(workdir), `${path.basename(workdir)}-studio-runs`);
}

/**
 * Where the throwaway copies for roles go: beside the records folder (so a work folder chosen anywhere gets no
 * sibling folders of ours next to it). For a records folder with another name, beside the work folder as before.
 */
export function snapshotsRootOf(runsRoot: string, workdir: string): string {
  return runsRoot.endsWith('-studio-runs') ? runsRoot.slice(0, -'-studio-runs'.length) + '-studio-snapshots' : path.join(path.dirname(workdir), `${path.basename(workdir)}-studio-snapshots`);
}

export function newRunId(now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  return `${stamp}-${randomBytes(2).toString('hex')}`;
}

/** The records folder must be a sibling of the workdir, never inside it (or the CLI could read it). */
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
  configDir: (r: RunDir) => path.join(r.root, 'config'),
  preflightDir: (r: RunDir) => path.join(r.root, 'preflight'),
  roundLog: (r: RunDir, round: number, role: string) => path.join(r.root, 'rounds', `${pad(round)}-${role}.jsonl`),
  roundErr: (r: RunDir, round: number, role: string) => path.join(r.root, 'rounds', `${pad(round)}-${role}.err`),
  roundRecord: (r: RunDir, round: number, role: string) => path.join(r.root, 'rounds', `${pad(round)}-${role}.record.json`),
};

export function nextRound(r: RunDir): number {
  const dir = path.join(r.root, 'rounds');
  if (!fs.existsSync(dir)) return 1;
  const nums = fs.readdirSync(dir).map((f) => /^(\d+)-.*\.jsonl$/.exec(f)?.[1]).filter(Boolean).map(Number);
  return (nums.length ? Math.max(...nums) : 0) + 1;
}

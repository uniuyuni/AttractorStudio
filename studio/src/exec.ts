import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { follow } from './family.ts';

export interface ProcessSpec {
  bin: string;
  args: string[];
  /** The complete environment; nothing is inherited. */
  env: Record<string, string>;
  cwd: string;
  timeoutMs: number;
  /** Wait between SIGTERM and SIGKILL on timeout (default 5000). */
  killGraceMs?: number;
  stdoutPath: string;
  stderrPath: string;
  /** A line of the studio's own, written to stdoutPath before the CLI starts. */
  header?: string;
  /** Takes down this one process group; the others go on. */
  signal?: AbortSignal;
}

export interface ProcessResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  startedAt: string;
  endedAt: string;
}

/** Process groups of the CLIs running now, so a stop request can take them down with the loop. */
const live = new Map<number, ReturnType<typeof follow>>();
let stopping = false;
/** True once the studio was asked to stop: from then on no CLI is started. */
export const isStopping = () => stopping;
/** Asked to stop: signal every running CLI's whole process group, and start no more. */
export function signalChildren(sig: NodeJS.Signals): number {
  stopping = true;
  for (const [pid, family] of live) {
    try { process.kill(-pid, sig); } catch { /* already gone */ }
    if (sig === 'SIGKILL') family.end(); // the studio may end before it hears that the CLI has
  }
  return live.size;
}

/** Swappable so tests never start a real CLI. */
export type Executor = (spec: ProcessSpec) => Promise<ProcessResult>;

export const runProcess: Executor = (spec) =>
  new Promise((resolve, reject) => {
    if (stopping) return reject(new Error('the studio was asked to stop'));
    if (spec.signal?.aborted) return reject(new Error('stopped together with the roles it was started with'));
    fs.mkdirSync(path.dirname(spec.stdoutPath), { recursive: true });
    const out = fs.openSync(spec.stdoutPath, 'w');
    const err = fs.openSync(spec.stderrPath, 'w');
    if (spec.header) fs.writeSync(out, spec.header + '\n');
    const startedAt = new Date().toISOString();
    // detached = the child leads its own process group, so a timeout can stop grandchildren too.
    const child = spawn(spec.bin, spec.args, { cwd: spec.cwd, env: spec.env, stdio: ['ignore', out, err], detached: true });
    const family = child.pid ? follow(child.pid) : null;
    if (family) live.set(child.pid!, family);
    let timedOut = false;
    const killGroup = (sig: NodeJS.Signals) => {
      try { process.kill(-child.pid!, sig); } catch { /* group already gone */ }
    };
    const takeDown = () => {
      killGroup('SIGTERM');
      setTimeout(() => killGroup('SIGKILL'), spec.killGraceMs ?? 5000).unref();
    };
    const timer = setTimeout(() => { timedOut = true; takeDown(); }, spec.timeoutMs);
    spec.signal?.addEventListener('abort', takeDown, { once: true });
    child.on('error', (e) => { clearTimeout(timer); fs.closeSync(out); fs.closeSync(err); reject(e); });
    child.on('close', (exitCode, signal) => {
      if (child.pid) live.delete(child.pid);
      clearTimeout(timer);
      spec.signal?.removeEventListener('abort', takeDown);
      killGroup('SIGKILL'); // what the role left running (a test that never ends) must not outlive it,
      family?.end(); // nor what had moved to a group of its own
      fs.closeSync(out); fs.closeSync(err);
      resolve({ exitCode, signal, timedOut, startedAt, endedAt: new Date().toISOString() });
    });
  });

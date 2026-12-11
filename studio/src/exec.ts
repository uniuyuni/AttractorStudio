import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface ProcessSpec {
  bin: string;
  args: string[];
  /** The complete environment; nothing is inherited. */
  env: Record<string, string>;
  cwd: string;
  timeoutMs: number;
  stdoutPath: string;
  stderrPath: string;
}

export interface ProcessResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  startedAt: string;
  endedAt: string;
}

/** Swappable so tests never start a real CLI. */
export type Executor = (spec: ProcessSpec) => Promise<ProcessResult>;

export const runProcess: Executor = (spec) =>
  new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(spec.stdoutPath), { recursive: true });
    const out = fs.openSync(spec.stdoutPath, 'w');
    const err = fs.openSync(spec.stderrPath, 'w');
    const startedAt = new Date().toISOString();
    const child = spawn(spec.bin, spec.args, { cwd: spec.cwd, env: spec.env, stdio: ['ignore', out, err] });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 5000).unref();
    }, spec.timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); fs.closeSync(out); fs.closeSync(err); reject(e); });
    child.on('close', (exitCode, signal) => {
      clearTimeout(timer);
      fs.closeSync(out); fs.closeSync(err);
      resolve({ exitCode, signal, timedOut, startedAt, endedAt: new Date().toISOString() });
    });
  });

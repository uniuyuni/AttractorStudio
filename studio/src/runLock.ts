/**
 * Who is working on a run right now. The loop itself keeps this note (whether the GUI or a terminal started it), so a
 * run is never shown as stopped while it works, and the same run is never worked on twice.
 */
import fs from 'node:fs';
import path from 'node:path';

export const LOCK_NAME = 'running.json';
const BEAT_MS = 10_000;
/** A process number can be given to another program later, so the note must also have been touched lately. */
const FRESH_MS = 45_000;

interface Lock { pid: number; startedAt: string; endedAt?: string }
export interface LockState { pid: number; live: boolean; /** When the note was last touched (ms). */ at: number }

export function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** Null when no loop with this note has worked on the run (one from before it existed). */
export function lockState(runRoot: string, now = Date.now()): LockState | null {
  const f = path.join(runRoot, LOCK_NAME);
  try {
    const at = fs.statSync(f).mtimeMs;
    const l = JSON.parse(fs.readFileSync(f, 'utf8')) as Lock;
    return { pid: l.pid, at, live: !l.endedAt && now - at < FRESH_MS && isAlive(l.pid) };
  } catch { return null; }
}

/** Take the run for this process; the returned function lets it go. Throws when another process works on it. */
export function holdRun(runRoot: string): () => void {
  const other = lockState(runRoot);
  if (other?.live && other.pid !== process.pid) throw new Error(`this run is already being worked on (process ${other.pid})`);
  const f = path.join(runRoot, LOCK_NAME);
  const note: Lock = { pid: process.pid, startedAt: new Date().toISOString() };
  const write = (l: Lock) => fs.writeFileSync(f, JSON.stringify(l) + '\n');
  write(note);
  const timer = setInterval(() => { const t = new Date(); try { fs.utimesSync(f, t, t); } catch { /* the run folder is gone */ } }, BEAT_MS);
  timer.unref();
  return () => { clearInterval(timer); write({ ...note, endedAt: new Date().toISOString() }); };
}

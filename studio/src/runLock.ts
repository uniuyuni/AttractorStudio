/**
 * Who is working on a run right now. The loop itself keeps this note (whether the GUI or a terminal started it), so a
 * run is never shown as stopped while it works, and the same run is never worked on twice.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const LOCK_NAME = 'running.json';
const BEAT_MS = 10_000;
/** A process number can be given to another program later, so the note must also have been touched lately. */
const FRESH_MS = 45_000;
/** The loop writes its note first of all; a start without one after this long has failed. */
const STARTING_MS = 60_000;

interface Lock { pid: number; startedAt: string; endedAt?: string }
export interface LockState { pid: number; live: boolean; /** When the note was last touched (ms). */ at: number; startedAt: string; endedAt?: string; /** At work, but too busy to touch the note (reading many files), or the Mac was asleep. */ quiet?: true }

export function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

/**
 * Is a process that was started (at `startedAt`, as `pid`) and keeps its note in `dir` at work? The note decides; the
 * process number covers only the moments before there is one, because it can belong to another program by now.
 */
export function atWork(dir: string, started: { pid: number; startedAt: string } | null, now = Date.now()): { pid: number; startedAt: string } | null {
  const lock = lockState(dir, now);
  if (lock?.live) return { pid: lock.pid, startedAt: lock.startedAt };
  if (!started || !isAlive(started.pid)) return null;
  const at = Date.parse(started.startedAt);
  return !lock || (at > lock.at && now - at < STARTING_MS) ? { pid: started.pid, startedAt: started.startedAt } : null;
}

/** Did the process with this number begin before `at` (ms)? Then it is the one that wrote a note at that time, not a later owner of the number. */
export function beganBefore(pid: number, at: number, now = Date.now()): boolean {
  try {
    const t = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(execFileSync('ps', ['-p', String(pid), '-o', 'etime='], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim());
    if (!t) return false;
    const [d, h, m, s] = t.slice(1).map((x) => Number(x ?? 0)) as [number, number, number, number];
    return now - (((d * 24 + h) * 60 + m) * 60 + s) * 1000 <= at + 2000; // whole seconds
  } catch { return false; }
}

/** Null when no loop with this note has worked on the run (one from before it existed). */
export function lockState(runRoot: string, now = Date.now()): LockState | null {
  const f = path.join(runRoot, LOCK_NAME);
  try {
    const at = fs.statSync(f).mtimeMs;
    const l = JSON.parse(fs.readFileSync(f, 'utf8')) as Lock;
    const fresh = now - at < FRESH_MS;
    const live = !l.endedAt && isAlive(l.pid) && (fresh || beganBefore(l.pid, Date.parse(l.startedAt), now));
    return { pid: l.pid, at, startedAt: l.startedAt, ...(l.endedAt ? { endedAt: l.endedAt } : {}), live, ...(live && !fresh ? { quiet: true as const } : {}) };
  } catch { return null; }
}

/**
 * One holder at a time on this Mac, across runs and studio processes (the test VM: two of them do not fit in memory).
 * Null while someone else holds it. A holder that died is recognised by its process or by a note nobody has touched.
 */
export function tryHold(file: string): (() => void) | null {
  const note = JSON.stringify({ pid: process.pid, id: randomUUID() });
  const read = () => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const old = read();
  if (old !== null) {
    let pid = 0; let at = 0;
    try { at = fs.statSync(file).mtimeMs; pid = (JSON.parse(old) as { pid: number }).pid; } catch { /* half written, or just let go */ }
    if (pid ? isAlive(pid) && (Date.now() - at < FRESH_MS || beganBefore(pid, at)) : Date.now() - at < FRESH_MS) return null;
    // A holder can let go and end between the read and here: what is there now may be the next one's, and stays.
    if (read() !== old) return null;
    // Moved aside, then looked at: if another process was faster, what was moved is its new note, and it goes back.
    const aside = `${file}.${randomUUID()}`;
    try { fs.renameSync(file, aside); } catch { return null; }
    const taken = fs.readFileSync(aside, 'utf8') !== old;
    if (taken) try { fs.linkSync(aside, file); } catch { /* held again already */ }
    fs.rmSync(aside, { force: true });
    if (taken) return null;
  }
  try { fs.writeFileSync(file, note, { flag: 'wx' }); } catch { return null; }
  const timer = setInterval(() => { const t = new Date(); try { fs.utimesSync(file, t, t); } catch { /* the cache was cleared */ } }, BEAT_MS);
  timer.unref();
  return () => { clearInterval(timer); if (read() === note) fs.rmSync(file, { force: true }); };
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

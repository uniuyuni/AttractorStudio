/**
 * Slow reading, away from the server's own thread: git, tart, and folders with thousands of files. The server answers one
 * request at a time, so a page that waits for one of these there would hold up every other page with it.
 * Each kind of work has a thread of its own, so what it remembers stays with it and two kinds go on side by side.
 */
import { isMainThread, parentPort, SHARE_ENV, Worker } from 'node:worker_threads';
import { branchWork } from './branchWork.ts';
import { gitCheck } from './gitOps.ts';
import { readingOnce } from './once.ts';
import { unmatched } from './protect.ts';
import { listSkills } from './skillLibrary.ts';
import { skillUse } from './skillUse.ts';
import { listTranscripts } from './transcripts.ts';
import { listVms } from './vmAdmin.ts';

const WORK = { branchWork, gitCheck, unmatched, listSkills, skillUse, listTranscripts, listVms };
type Work = typeof WORK;
type Kind = keyof Work;
interface Reply { id: number; out?: unknown; error?: string }

if (!isMainThread && parentPort) {
  const port = parentPort;
  port.on('message', (m: { id: number; kind: Kind; args: unknown[] }) => {
    let r: Reply;
    try { r = { id: m.id, out: readingOnce(() => (WORK[m.kind] as (...a: unknown[]) => unknown)(...m.args)) }; } catch (e) { r = { id: m.id, error: (e as Error).message }; }
    port.postMessage(r);
  });
}

const threads = new Map<Kind, { worker: Worker; open: Map<number, (r: Reply) => void> }>();
let count = 0;

function threadFor(kind: Kind) {
  const had = threads.get(kind);
  if (had) return had;
  const worker = new Worker(new URL(import.meta.url), { env: SHARE_ENV });
  const t = { worker, open: new Map<number, (r: Reply) => void>() };
  const settle = (r: Reply) => { t.open.get(r.id)?.(r); t.open.delete(r.id); if (!t.open.size) worker.unref(); };
  const gone = (why: string) => { if (threads.get(kind) === t) threads.delete(kind); for (const id of [...t.open.keys()]) settle({ id, error: why }); }; // the next call starts a new one
  worker.on('message', settle);
  worker.on('error', (e) => gone((e as Error).message));
  worker.on('exit', () => gone('読み込みが途中で終わりました'));
  threads.set(kind, t);
  return t;
}

export function aside<K extends Kind>(kind: K, ...args: Parameters<Work[K]>): Promise<ReturnType<Work[K]>> {
  const t = threadFor(kind);
  const id = ++count;
  const p = new Promise<ReturnType<Work[K]>>((resolve, reject) => {
    t.open.set(id, (r) => (r.error === undefined ? resolve(r.out as ReturnType<Work[K]>) : reject(new Error(r.error))));
    t.worker.ref();
    t.worker.postMessage({ id, kind, args });
  });
  p.catch(() => { /* the caller may have failed before it waits for this */ });
  return p;
}

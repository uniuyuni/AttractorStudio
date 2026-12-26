/**
 * What a role leaves in the scratch folder of its work folder (.studio-tmp) is nobody's: the studio clears it before the
 * next role, and when a run starts and ends. Only the caches of the tool sets stay (a build from nothing takes minutes).
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { SCRATCH_DIR } from './adapters/claude.ts';
import { isAlive } from './runLock.ts';
import { TOOLKITS } from './toolkits.ts';

/** The folders in the scratch folder that the tool sets name: their caches. */
const kept = () => new Set(Object.values(TOOLKITS).flatMap((k) => [...Object.values(k.env), k.note].flatMap((t) => [...t.matchAll(/\{S\}\/([\w.-]+)/g)].map((m) => m[1]!))));

const holding = (cache: string) => path.join(cache, 'scratch-old');

/**
 * Clears the scratch folder of `workdir`. What goes is first moved to `cache`, which no role can write: a program that
 * outlived its role cannot put a link in the way of the deletion, and the next role need not wait for it. Returns how many
 * entries went, and the deletion.
 */
export function clearScratch(workdir: string, cache: string): { moved: number; gone: Promise<void> } {
  const scratch = path.join(workdir, SCRATCH_DIR);
  if (!fs.lstatSync(scratch, { throwIfNoEntry: false })?.isDirectory()) return { moved: 0, gone: Promise.resolve() }; // none, or a link: not ours
  const keep = kept();
  const names = fs.readdirSync(scratch).filter((n) => !keep.has(n));
  if (!names.length) return { moved: 0, gone: Promise.resolve() };
  const to = path.join(holding(cache), `${process.pid}-${randomUUID()}`);
  fs.mkdirSync(to, { recursive: true });
  let moved = 0;
  // One that cannot be moved (another disk, a folder made read-only) stays where it is.
  for (const n of names) try { fs.renameSync(path.join(scratch, n), path.join(to, n)); moved++; } catch { /* stays */ }
  return { moved, gone: remove(to) };
}

/** Deletes what a studio that was cut off had moved but not deleted. */
export async function clearLeftovers(cache: string): Promise<void> {
  const dir = holding(cache);
  if (!fs.existsSync(dir)) return;
  for (const n of fs.readdirSync(dir)) if (!isAlive(Number.parseInt(n, 10))) await remove(path.join(dir, n));
}

async function remove(dir: string): Promise<void> {
  const rm = () => fs.promises.rm(dir, { recursive: true, force: true });
  try { await rm(); } catch {
    // Tests make folders read-only. chmod -R does not follow links.
    try { await promisify(execFile)('chmod', ['-R', 'u+rwx', dir]); await rm(); } catch { /* clearLeftovers tries again at a later start */ }
  }
}

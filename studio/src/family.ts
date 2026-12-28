/**
 * Every process a CLI started, however far down. A signal to the CLI's process group misses those that moved to a group of
 * their own (a CLI gives each shell one), and once their parent has ended nothing in the system links them to the CLI any
 * more. So they are noted while it runs; what is left of them when it ends is ended too.
 */
import { execFile, execFileSync } from 'node:child_process';

interface Row { pid: number; ppid: number; pgid: number; start: string }
const PS = ['-axo', 'pid=,ppid=,pgid=,lstart='];
const ENV = { PATH: '/bin:/usr/bin', LC_ALL: 'C' };
const FIRST_MS = 1000;
const EVERY_MS = 4000;

export const parsePs = (text: string): Row[] => text.split('\n').flatMap((l) => {
  const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S.*?)\s*$/.exec(l);
  return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), start: m[4]! }] : [];
});

/** Adds to `known` (process number → when it began) every process that descends from one in it, or shares its group. */
export function grow(known: Map<number, string>, rows: Row[], ownGroup: number | undefined): void {
  for (const [pid, start] of [...known]) if (!rows.some((r) => r.pid === pid && r.start === start)) known.delete(pid); // ended; its number may be someone else's by now
  for (let more = true; more;) {
    more = false;
    const groups = new Set(rows.filter((r) => known.has(r.pid) && r.pgid !== ownGroup).map((r) => r.pgid));
    for (const r of rows) if (!known.has(r.pid) && (known.has(r.ppid) || groups.has(r.pgid))) { known.set(r.pid, r.start); more = true; }
  }
}

/** Follows the processes under `root` (a child of this process that leads a group) until `end`. */
export function follow(root: number): { end: () => number } {
  const known = new Map<number, string>();
  let over = false;
  let timer: NodeJS.Timeout;
  const note = (text: string) => {
    const rows = parsePs(text);
    const me = rows.find((r) => r.pid === process.pid);
    const top = rows.find((r) => r.pid === root && r.ppid === process.pid);
    if (top) known.set(top.pid, top.start);
    grow(known, rows, me?.pgid);
  };
  const look = () => {
    execFile('ps', PS, { env: ENV, timeout: 10_000, maxBuffer: 16 * 1024 * 1024 }, (e, out) => {
      if (over) return;
      if (!e) note(out);
      timer = setTimeout(look, EVERY_MS); timer.unref();
    }).unref();
  };
  timer = setTimeout(look, FIRST_MS); timer.unref();
  return {
    /** Ends what is left; returns how many there were. */
    end: () => {
      over = true;
      clearTimeout(timer);
      let ended = 0;
      if (!known.size) return ended;
      try { note(execFileSync('ps', PS, { env: ENV, encoding: 'utf8', timeout: 10_000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })); } catch { return ended; } // without a fresh look a number could be someone else's
      for (const pid of known.keys()) try { process.kill(pid, 'SIGKILL'); ended++; } catch { /* has just ended */ }
      return ended;
    },
  };
}

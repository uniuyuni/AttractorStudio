/**
 * How a confined role gets something done in a throwaway virtual machine (vm.ts: macOS, android.ts: Android).
 *
 * The role stays in its OS sandbox. A helper in its work folder writes one of a few fixed requests to
 * `<workdir>/<dir>/requests/`; the broker, outside the sandbox, carries it out in the guest and writes the answer
 * back. Nothing in the sandbox settings is widened for this. The guests differ only in how they start, end and act.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { readPlain, realDir, writePlain } from './safeFs.ts';

/** Roles that get a guest: the ones that build or judge the app, one at a time (macOS allows two VMs). */
export const GUEST_ROLES = new Set(['build', 'plan', 'code', 'fix', 'audit']);

export interface HostResult { code: number; out: string }
/** Everything a broker does on this Mac; replaced by a fake in tests. */
export interface GuestHost {
  run(bin: string, args: string[], timeoutMs: number): Promise<HostResult>;
  /** Start a long-running process (the virtual machine itself); returns a function that ends it. */
  start(bin: string, args: string[], logFile: string): () => void;
  sleep(ms: number): Promise<void>;
}

export const realHost: GuestHost = {
  run(bin, args, timeoutMs) {
    return new Promise((resolve) => {
      const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      const add = (b: Buffer) => { if (out.length < 200_000) out += b.toString(); };
      p.stdout.on('data', add); p.stderr.on('data', add);
      const t = setTimeout(() => { p.kill('SIGKILL'); out += `\n[timed out after ${Math.round(timeoutMs / 1000)} s]`; }, timeoutMs);
      p.on('close', (code) => { clearTimeout(t); resolve({ code: code ?? 124, out }); });
      p.on('error', (e) => { clearTimeout(t); resolve({ code: 127, out: String(e) }); });
    });
  },
  start(bin, args, logFile) {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    const fd = fs.openSync(logFile, 'a');
    const p = spawn(bin, args, { stdio: ['ignore', fd, fd], detached: true });
    p.unref();
    return () => { try { process.kill(-p.pid!, 'SIGTERM'); } catch { /* already gone */ } };
  },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

export const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const NAME = /^[A-Za-z0-9._-]{1,64}$/;
export const int = (s: string | undefined, lo: number, hi: number): number => {
  if (s === undefined || !/^-?\d+$/.test(s)) throw new Error(`expected a whole number, got ${JSON.stringify(s)}`);
  const n = Number(s);
  if (n < lo || n > hi) throw new Error(`${n} is outside ${lo}..${hi}`);
  return n;
};
export const name = (s: string | undefined, what: string): string => {
  if (!s || !NAME.test(s)) throw new Error(`${what} must be 1-64 letters, digits, dot, dash or underscore`);
  return s;
};

/** The script the role calls: `<dir>/<command> ACTION [ARGS...]`. */
const helper = (what: string) => `#!/bin/bash
# Ask the host to do one thing in ${what}, and print the answer. Usage: ACTION [ARGS...]
set -u
d=$(cd "$(dirname "$0")" && pwd)
id="$(date +%s)-$$-$RANDOM"
mkdir -p "$d/requests" "$d/responses"
printf '%s\\0' "$@" >"$d/requests/.$id.tmp" && mv "$d/requests/.$id.tmp" "$d/requests/$id.req"
n=0
while [ "$n" -lt "\${STUDIO_VM_WAIT_STEPS:-1300}" ]; do
  if [ -f "$d/responses/$id.done" ]; then
    cat "$d/responses/$id.out"; code=$(cat "$d/responses/$id.done"); rm -f "$d/responses/$id.out" "$d/responses/$id.done"; exit "$code"
  fi
  sleep 0.5; n=$((n + 1))
done
echo "no answer from the host; ${what} may have been stopped" >&2
exit 3
`;

/** The longest request the helper may leave (a command line, not a file). */
const MAX_REQUEST = 1024 * 1024;

/** Brokers at work right now, so a studio that is asked to stop leaves no guest running. */
const running = new Set<Broker>();
export async function discardGuests(): Promise<void> { await Promise.all([...running].map((b) => b.discard())); }

export interface GuestKind { dir: string; command: string; what: string }

export abstract class Broker {
  protected readonly workdir: string;
  /** The broker's own log of every action (outside the workdir). */
  protected readonly logFile: string;
  protected readonly host: GuestHost;
  protected readonly token = Math.random().toString(36).slice(2, 10);
  private readonly kind: GuestKind;
  private readonly pollMs: number;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  /** The role has ended: nothing new is started for it. */
  protected stopping = false;
  private lastProblem = '';

  constructor(kind: GuestKind, o: { workdir: string; logFile: string; host?: GuestHost; pollMs?: number }) {
    this.kind = kind; this.workdir = o.workdir; this.logFile = o.logFile; this.host = o.host ?? realHost; this.pollMs = o.pollMs ?? 250;
  }

  /** Called once by start(). Must not throw: a failure is reported to every request instead. */
  protected abstract boot(): Promise<void>;
  /** The normal end: whatever is worth keeping is saved, then the guest is deleted. */
  protected abstract shutdown(): Promise<void>;
  /** Stop and delete the guest at once. */
  abstract discard(): Promise<void>;
  abstract handle(argv: string[]): Promise<HostResult>;

  protected log(line: string): void {
    fs.mkdirSync(path.dirname(this.logFile), { recursive: true });
    fs.appendFileSync(this.logFile, `${new Date().toISOString()} ${line}\n`);
  }

  async start(): Promise<void> {
    running.add(this);
    // An earlier role could have left a link here; only plain folders are used (see safeFs.ts).
    const dir = path.join(this.workdir, this.kind.dir);
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === false) fs.rmSync(dir, { force: true });
    for (const d of ['requests', 'responses', 'shots']) this.folder(d);
    writePlain(this.folder(), this.kind.command, helper(this.kind.what), 0o755);
    // One broker per folder: a newer one takes over, and an older one that sees this stops answering.
    writePlain(this.folder(), 'broker.pid', this.owner());
    // Requests written while the guest boots wait in the folder (the helper waits for its answer).
    await this.boot();
    this.timer = setInterval(() => { void this.poll(); }, this.pollMs);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    while (this.busy) await this.host.sleep(100);
    await this.shutdown();
    running.delete(this);
  }

  /** A folder of the exchange area. Throws when the role replaced it (or the area itself) with a link. */
  protected folder(sub?: string): string { return realDir(this.workdir, this.kind.dir, ...(sub ? [sub] : [])); }
  private owner(): string { return `${process.pid}-${this.token}`; }

  /** A picture fetched to `local` (in the records folder) goes into the work folder without following a link there. */
  protected keepShot(name: string, local: string): string | null {
    try { writePlain(this.folder('shots'), `${name}.png`, fs.readFileSync(local)); return null; } catch { return `the screenshot could not be saved: ${this.kind.dir}/shots must be a plain folder`; } finally { fs.rmSync(local, { force: true }); }
  }

  private async poll(): Promise<void> {
    if (this.busy) return;
    if (readPlain(path.join(this.workdir, this.kind.dir, 'broker.pid')) !== this.owner()) {
      this.log('another broker took over this folder; stopping this one');
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      void this.shutdown();
      return;
    }
    this.busy = true;
    try {
      const reqDir = this.folder('requests');
      const files = fs.readdirSync(reqDir).filter((f) => f.endsWith('.req')).sort();
      for (const f of files) {
        const id = f.slice(0, -4);
        const text = /^[0-9-]+$/.test(id) ? readPlain(path.join(reqDir, f), MAX_REQUEST) : null;
        fs.rmSync(path.join(reqDir, f), { force: true, recursive: true });
        if (text === null) { this.log('a request that is not a plain file was dropped'); continue; }
        const argv = text.split('\0').filter((s, i, all) => i < all.length - 1 || s !== '');
        const { code, out } = await this.handle(argv);
        this.log(`${JSON.stringify(argv).slice(0, 300)} -> exit ${code}`);
        const resDir = this.folder('responses');
        writePlain(resDir, `${id}.out`, out.endsWith('\n') || !out ? out : out + '\n');
        writePlain(resDir, `${id}.done`, String(code));
      }
    } catch (e) {
      const why = (e as Error).message;
      if (why !== this.lastProblem) this.log(`request not answered: ${why}`);
      this.lastProblem = why;
    } finally { this.busy = false; }
  }
}

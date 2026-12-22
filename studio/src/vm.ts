/**
 * GUI checks in a throwaway macOS VM (Tart, set up by scripts/vm-setup.sh and vm-prepare.sh).
 *
 * The role stays in its OS sandbox. It asks for one of a few fixed actions by writing a request file into
 * `<workdir>/.studio-vm/requests/` (the helper `.studio-vm/vm` does this); this broker, outside the
 * sandbox, carries it out in a fresh clone of a prepared VM and writes the answer back. The VM has no
 * network (its own firewall) and sees no host folder; only a copy of the workdir goes in, and only
 * screenshots come back. Nothing in the sandbox settings is widened for this.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readPlain, realDir, writePlain } from './safeFs.ts';

export const VM_DIR = '.studio-vm';
/** Roles that get a VM: the ones that build or judge the app, one at a time (macOS allows two VMs). */
export const VM_ROLES = new Set(['build', 'plan', 'code', 'fix', 'audit']);
const STUDIO_VM_HOME = path.join(os.homedir(), '.studio-vm');
export const TART_BIN = path.join(STUDIO_VM_HOME, 'tart-2.43.0/tart.app/Contents/MacOS/tart');
const SSH_KEY = path.join(STUDIO_VM_HOME, 'id_ed25519');

export interface HostResult { code: number; out: string }
/** Everything the broker does on the host; replaced by a fake in tests. */
export interface VmHost {
  run(bin: string, args: string[], timeoutMs: number): Promise<HostResult>;
  /** Start a long-running process (the VM itself); returns a function that ends it. */
  start(bin: string, args: string[], logFile: string): () => void;
  sleep(ms: number): Promise<void>;
}

export const realHost: VmHost = {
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
const KEY_NAME = /^[a-z0-9-]{1,24}$/;
const MODS = new Set(['cmd', 'alt', 'ctrl', 'shift', 'fn']);
const AS_USER = "echo admin | sudo -S -p '' launchctl asuser $(id -u) sudo -u $(whoami)";
const FIND_CC = 'CC=$(ls /opt/homebrew/Cellar/cliclick/*/bin/cliclick 2>/dev/null | head -1); [ -x "$CC" ] || CC=$(command -v cliclick);';
/** cliclick, run in the GUI session like the programs it operates. */
const cc = (args: string, done: string) => `${AS_USER} bash -lc ${q(`${FIND_CC} "$CC" ${args}`)} && echo ${q(done)}`;

const int = (s: string | undefined, lo: number, hi: number): number => {
  if (s === undefined || !/^-?\d+$/.test(s)) throw new Error(`expected a whole number, got ${JSON.stringify(s)}`);
  const n = Number(s);
  if (n < lo || n > hi) throw new Error(`${n} is outside ${lo}..${hi}`);
  return n;
};
const name = (s: string | undefined, what: string): string => {
  if (!s || !NAME.test(s)) throw new Error(`${what} must be 1-64 letters, digits, dot, dash or underscore`);
  return s;
};

/** What one request turns into: a command run in the VM, a copy, or a broker action. Pure, for tests. */
export type Plan =
  | { kind: 'ping' } | { kind: 'sync' } | { kind: 'reset' }
  | { kind: 'ssh'; cmd: string; timeoutMs: number }
  | { kind: 'shot'; name: string; full: boolean };

export function planRequest(argv: string[]): Plan {
  const [verb, ...a] = argv;
  switch (verb) {
    case 'ping': return { kind: 'ping' };
    case 'sync': return { kind: 'sync' };
    case 'reset': return { kind: 'reset' };
    case 'run': {
      let timeout = 120; let bg: string | null = null;
      while (a[0]?.startsWith('--')) {
        const opt = a.shift()!;
        if (opt === '--timeout') timeout = int(a.shift(), 1, 600);
        else if (opt === '--bg') bg = name(a.shift(), 'the --bg name');
        else throw new Error(`unknown option ${opt}`);
      }
      if (!a.length) throw new Error('run needs a command');
      const cmd = a.join(' ');
      // Programs go through the logged-in user's GUI session (launchctl asuser), not the SSH session,
      // so that windows can open. The VM is throwaway and its sudo password is the image default.
      if (bg) {
        // The launcher's own output goes to /dev/null: otherwise the sudo/launchctl chain keeps the
        // SSH session open for as long as the program runs, and the request waits out its timeout.
        const inner = `cd ~/work && nohup bash -lc ${q(cmd)} >~/logs/${bg}.log 2>&1 </dev/null & echo $! >~/logs/${bg}.pid`;
        return { kind: 'ssh', timeoutMs: 30_000, cmd: `mkdir -p ~/logs && { ${AS_USER} bash -lc ${q(inner)}; } </dev/null >/dev/null 2>&1; sleep 2 && echo "started ${bg} (pid $(cat ~/logs/${bg}.pid)); output: .studio-vm/vm log ${bg}" && tail -n 20 ~/logs/${bg}.log` };
      }
      const inner = `cd ~/work && perl -e 'alarm shift; exec @ARGV' ${timeout} bash -lc ${q(cmd)} 2>&1`;
      return { kind: 'ssh', timeoutMs: timeout * 1000 + 10_000, cmd: `${AS_USER} bash -lc ${q(inner)}; c=$?; [ $c = 142 ] && echo "[stopped after ${timeout} s]"; exit $c` };
    }
    case 'log': {
      const n = name(a[0], 'the log name'); const lines = a[1] ? int(a[1], 1, 2000) : 80;
      return { kind: 'ssh', timeoutMs: 15_000, cmd: `tail -n ${lines} ~/logs/${n}.log` };
    }
    case 'wait': {
      // One call that waits for a --bg program to end (instead of reading its log again and again).
      const n = name(a[0], 'the name'); const secs = a[1] ? int(a[1], 1, 600) : 600;
      return { kind: 'ssh', timeoutMs: secs * 1000 + 20_000, cmd: `p=$(cat ~/logs/${n}.pid 2>/dev/null) || { echo "no program named ${n}"; exit 1; }; i=0; while kill -0 "$p" 2>/dev/null && [ $i -lt ${secs} ]; do sleep 1; i=$((i+1)); done; if kill -0 "$p" 2>/dev/null; then echo "[${n} is still running after ${secs} s; wait again]"; else echo "[${n} has ended]"; fi; tail -n 40 ~/logs/${n}.log` };
    }
    case 'kill': {
      const n = name(a[0], 'the name');
      return { kind: 'ssh', timeoutMs: 15_000, cmd: `p=$(cat ~/logs/${n}.pid 2>/dev/null) && { pkill -TERM -P "$p"; kill "$p"; sleep 1; echo "stopped ${n}"; } || echo "no program named ${n}"` };
    }
    case 'shot': {
      if (a[1] !== undefined && a[1] !== 'full') throw new Error('shot NAME [full]');
      return { kind: 'shot', name: name(a[0] ?? `shot-${Date.now()}`, 'the screenshot name'), full: a[1] === 'full' };
    }
    case 'ui': {
      const app = a[0];
      if (app !== undefined && !/^[A-Za-z0-9 ._-]{1,64}$/.test(app)) throw new Error('app name: letters, digits, space, dot, dash, underscore');
      const target = app ? `process ${JSON.stringify(app)}` : 'first process whose frontmost is true';
      const script = [
        'tell application "System Events"',
        `  set p to ${target}`,
        '  set out to "app: " & (name of p) & linefeed',
        '  repeat with w in windows of p',
        '    set out to out & "window " & (name of w) & " at " & (item 1 of (position of w as list)) & "," & (item 2 of (position of w as list)) & " size " & (item 1 of (size of w as list)) & "x" & (item 2 of (size of w as list)) & linefeed',
        '    repeat with e in (entire contents of w)',
        '      try',
        '        set pos to position of e',
        '        set sz to size of e',
        '        set t to ""',
        '        try',
        '          set t to (name of e) as text',
        '        end try',
        '        if t is "missing value" or t is "" then',
        '          try',
        '            set t to (description of e) as text',
        '          end try',
        '        end if',
        '        set v to ""',
        '        try',
        '          set v to (value of e) as text',
        '        end try',
        '        set out to out & "  " & (role description of e) & " | " & t & " | " & v & " | " & (item 1 of pos) & "," & (item 2 of pos) & " " & (item 1 of sz) & "x" & (item 2 of sz) & linefeed',
        '      end try',
        '    end repeat',
        '  end repeat',
        '  return out',
        'end tell',
      ].join('\n');
      return { kind: 'ssh', timeoutMs: 60_000, cmd: `osascript -e ${q(script)} 2>&1 | head -n 400` };
    }
    case 'click': {
      const x = int(a[0], 0, 10000); const y = int(a[1], 0, 10000);
      const how = a[2] ?? 'single';
      const op = { single: 'c', double: 'dc', right: 'rc' }[how];
      if (!op) throw new Error('click kind must be single, double or right');
      return { kind: 'ssh', timeoutMs: 15_000, cmd: cc(`${op}:${x},${y}`, `clicked ${x},${y}`) };
    }
    case 'move': {
      const x = int(a[0], 0, 10000); const y = int(a[1], 0, 10000);
      return { kind: 'ssh', timeoutMs: 15_000, cmd: cc(`m:${x},${y}`, `moved ${x},${y}`) };
    }
    case 'drag': {
      const [x1, y1, x2, y2] = [0, 1, 2, 3].map((i) => int(a[i], 0, 10000));
      return { kind: 'ssh', timeoutMs: 15_000, cmd: cc(`dd:${x1},${y1} w:100 dm:${x2},${y2} w:100 du:${x2},${y2}`, `dragged ${x1},${y1} to ${x2},${y2}`) };
    }
    case 'type': {
      if (!a.length) throw new Error('type needs the text');
      const text = a.join(' ');
      if (text.length > 2000) throw new Error('text longer than 2000 characters');
      return { kind: 'ssh', timeoutMs: 30_000, cmd: cc(q('t:' + text), `typed ${text.length} characters`) };
    }
    case 'key': {
      const k = a[0];
      if (!k || !KEY_NAME.test(k)) throw new Error('key name like return, esc, tab, arrow-left, space, delete');
      const mods = (a[1] ?? '').split(',').filter(Boolean);
      for (const m of mods) if (!MODS.has(m)) throw new Error(`modifier ${m} is not one of ${[...MODS].join(', ')}`);
      const down = mods.length ? ` kd:${mods.join(',')}` : ''; const up = mods.length ? ` ku:${mods.join(',')}` : '';
      // cliclick's kp: knows named keys; a single letter or digit goes through t: while the modifiers are held.
      const press = k.length === 1 ? `t:${k}` : `kp:${k}`;
      return { kind: 'ssh', timeoutMs: 15_000, cmd: cc(`${down} ${press}${up}`.trim(), `pressed ${mods.length ? mods.join('+') + '+' : ''}${k}`) };
    }
    default:
      throw new Error(`unknown action ${JSON.stringify(verb)}; use one of: sync, run, log, wait, kill, shot, ui, click, move, drag, type, key, reset, ping`);
  }
}

export const HELPER = `#!/bin/bash
# Ask the host to do one thing in the macOS test VM, and print the answer. Usage: .studio-vm/vm ACTION [ARGS...]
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
echo "no answer from the VM host; the VM may have been stopped" >&2
exit 3
`;

export function vmNote(runtime?: string): string {
  return [
    '# GUI checks in a macOS virtual machine',
    'A throwaway macOS 15 virtual machine is available to run the app and look at it. It has no network, and it does not see this folder until you copy it in. Use the helper `.studio-vm/vm`; each call waits for its answer.',
    '- `.studio-vm/vm sync` copies this folder (without .git) to `~/work` in the VM. Run it again after each change you want to try there.',
    "- `.studio-vm/vm run 'COMMAND'` runs COMMAND in `~/work` in the VM and prints its output (limit 120 s; put `--timeout SECONDS`, at most 600, before the command for longer).",
    "- `.studio-vm/vm run --bg NAME 'COMMAND'` starts a program that keeps running, such as the app's window, and returns; `.studio-vm/vm log NAME` shows its output and `.studio-vm/vm kill NAME` stops it.",
    "- A command that can take longer than 10 minutes (a whole test suite, a first build) must use `--bg NAME`: a call that waits longer is cut off. End it with a marker, for example `.studio-vm/vm run --bg tests 'swift test; echo EXIT=$?'`, then `.studio-vm/vm wait tests` waits for it in one call (up to 600 s; call it again if it says still running) and prints the end of its output. Do not poll the log in a loop.",
    '- Build output (`.build`) is kept between the throwaway VMs of this project, so a build after the first one is incremental. `sync` leaves it in place.',
    '- `.studio-vm/vm shot NAME` takes a screenshot and saves it here as `.studio-vm/shots/NAME.png`; read that file to look at it. It is scaled to the screen size in points, so a pixel in it is a point for click and drag. Add `full` (`shot NAME full`) only when you must read fine detail such as small text; every picture you read stays in your conversation and makes each later step cost more.',
    '- `.studio-vm/vm ui [APP]` lists the controls in the windows of APP (default: the frontmost app) with position and size in points. Apps that draw their own widgets (Kivy, games, OpenGL views) show only their window here: find controls on a screenshot instead (in a default screenshot pixels are points; in a `full` one divide by 2).',
    '- The VM draws OpenGL in software (Apple Software Renderer, OpenGL 2.1): drawing is slower than on a real Mac and fine details may differ, so judge layout and behaviour here, not exact rendering.',
    '- `.studio-vm/vm click X Y [double|right]`, `move X Y`, `drag X1 Y1 X2 Y2`, `type TEXT`, `key NAME [cmd,shift,alt,ctrl]` (names as in cliclick: return, esc, tab, space, delete, arrow-left ...). Coordinates are screen points. These are real mouse and keyboard events and they do reach Kivy windows: drag has moved points on a Kivy curve in an earlier run. If a click seems to do nothing, take a screenshot, check the point against it, click the window once to focus it, and try again before you build any other way to send input.',
    '- `.studio-vm/vm reset` replaces the VM with a fresh copy.',
    `In the VM: ${runtime?.trim() || 'what `.studio-vm/vm run \'cat ~/STUDIO-VM.md\'` lists'}. Nothing can be installed there. Tests that need no window run here as usual.`,
    'Check what you change on screen: start the app in the VM, take screenshots, operate it, and read them. In your report, name the screenshots you looked at and what they showed.',
  ].join('\n');
}

export interface BrokerOptions {
  workdir: string;
  golden: string;
  /** Where the broker writes its own log of every action (outside the workdir). */
  logFile: string;
  host?: VmHost;
  tart?: string;
  pollMs?: number;
  /** Host folder that keeps the VM's build output between throwaway VMs (copied in after boot, back before delete). */
  cacheDir?: string;
}

/** Build output kept between VMs (SwiftPM). Never copied from the host's own work folder, which has host paths. */
export const CACHE_DIRS = ['.build'];
/** The longest request the helper may leave (a command line, not a file). */
const MAX_REQUEST = 1024 * 1024;

/** A command for a long run in ~/work (the studio's own runs, such as the baseline tests), with a hard time limit. */
export function longRunCmd(cmd: string, seconds: number): string {
  const inner = `cd ~/work && { perl -e 'alarm shift; exec @ARGV' ${seconds} bash -lc ${q(cmd)} 2>&1 | tail -c 30000; exit \${PIPESTATUS[0]}; }`;
  return `${AS_USER} bash -lc ${q(inner)}`;
}

/** Brokers with a VM right now, so a studio that is asked to stop leaves none running. */
const running = new Set<VmBroker>();
export async function discardVms(): Promise<void> { await Promise.all([...running].map((b) => b.discard())); }

export class VmBroker {
  private readonly o: Required<Omit<BrokerOptions, 'host' | 'tart' | 'pollMs' | 'cacheDir'>> & { host: VmHost; tart: string; pollMs: number; cacheDir?: string };
  private readonly dir: string;
  private vm: string | null = null;
  private ip: string | null = null;
  private stopVm: (() => void) | null = null;
  private bootError: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private seq = 0;
  private lastProblem = '';
  private deleting: Promise<void> = Promise.resolve();
  private readonly token = Math.random().toString(36).slice(2, 10);

  constructor(o: BrokerOptions) {
    this.o = { ...o, host: o.host ?? realHost, tart: o.tart ?? TART_BIN, pollMs: o.pollMs ?? 250 };
    this.dir = path.join(o.workdir, VM_DIR);
  }

  private log(line: string): void {
    fs.mkdirSync(path.dirname(this.o.logFile), { recursive: true });
    fs.appendFileSync(this.o.logFile, `${new Date().toISOString()} ${line}\n`);
  }

  private sshArgs(): string[] {
    return ['-i', SSH_KEY, '-o', 'UserKnownHostsFile=/dev/null', '-o', 'StrictHostKeyChecking=no', '-o', 'LogLevel=ERROR', '-o', 'ConnectTimeout=5', '-o', 'BatchMode=yes'];
  }

  private ssh(cmd: string, timeoutMs: number): Promise<HostResult> {
    return this.o.host.run('ssh', [...this.sshArgs(), `admin@${this.ip}`, cmd], timeoutMs);
  }

  /** Clone, boot, wait for SSH. Never throws: a failure is reported to every request instead. */
  async boot(): Promise<void> {
    const h = this.o.host;
    this.vm = `tmp-studio-${Date.now().toString(36)}-${(this.seq++).toString(36)}`;
    this.ip = null;
    const c = await h.run(this.o.tart, ['clone', this.o.golden, this.vm], 300_000);
    if (c.code !== 0) { this.bootError = `could not copy the VM ${this.o.golden}: ${c.out.trim()}`; this.log('boot failed: ' + this.bootError); this.vm = null; return; }
    fs.mkdirSync(path.dirname(this.o.logFile), { recursive: true });
    this.stopVm = h.start(this.o.tart, ['run', '--no-graphics', this.vm], this.o.logFile);
    for (let i = 0; i < 90 && !this.ip; i++) {
      const r = await h.run(this.o.tart, ['ip', this.vm], 10_000);
      if (r.code === 0 && /^\d+\.\d+\.\d+\.\d+$/.test(r.out.trim())) this.ip = r.out.trim(); else await h.sleep(2000);
    }
    let up = false;
    for (let i = 0; this.ip && i < 60 && !up; i++) {
      up = (await this.ssh('mkdir -p ~/work ~/shots ~/logs && echo up', 10_000)).out.includes('up');
      if (!up) await h.sleep(2000);
    }
    if (!up) { this.bootError = 'the VM did not answer over SSH'; this.log('boot failed: ' + this.bootError); return; }
    // Its firewall is what keeps it off the network, and it comes up a little after SSH does: wait until it is on.
    let walled = false;
    for (let i = 0; i < 30 && !walled; i++) {
      walled = (await this.ssh("echo admin | sudo -S -p '' pfctl -s info 2>/dev/null", 10_000)).out.includes('Status: Enabled');
      if (!walled) await h.sleep(2000);
    }
    if (!walled) { this.bootError = "the VM's firewall did not come up, so it is not used"; this.log('boot failed: ' + this.bootError); return; }
    this.bootError = null;
    this.log(`VM ${this.vm} up at ${this.ip}`);
    await this.cache('in');
  }

  /** Build output between throwaway VMs: 'in' after boot, 'out' before delete. A failure only costs a cold build. */
  private async cache(dir: 'in' | 'out'): Promise<void> {
    const c = this.o.cacheDir;
    if (!c || !this.ip) return;
    for (const d of CACHE_DIRS) {
      const host = path.join(c, d);
      if (dir === 'in' && !fs.existsSync(host)) continue;
      if (dir === 'out') fs.mkdirSync(host, { recursive: true });
      const [from, to] = dir === 'in' ? [host + '/', `admin@${this.ip}:work/${d}/`] : [`admin@${this.ip}:work/${d}/`, host + '/'];
      if (dir === 'in') await this.ssh(`mkdir -p ~/work/${d}`, 15_000);
      const r = await this.o.host.run('rsync', ['-a', '--delete', '-e', ['ssh', ...this.sshArgs()].join(' '), from, to], 900_000);
      this.log(`build cache ${dir} (${d}): exit ${r.code}`);
    }
  }

  /** The studio's own long command in ~/work (after a sync), up to `seconds`. */
  async runLong(cmd: string, seconds: number): Promise<HostResult> {
    if (this.bootError || !this.ip) return { code: 1, out: `no VM: ${this.bootError ?? 'not started'}` };
    const s = await this.handle(['sync']);
    if (s.code !== 0) return s;
    return this.ssh(longRunCmd(cmd, seconds), seconds * 1000 + 60_000);
  }

  async shutdown(): Promise<void> {
    if (this.vm) await this.cache('out');
    await this.discard();
  }

  /** Stop and delete the VM at once, without saving its build output. */
  async discard(): Promise<void> {
    const vm = this.vm;
    if (vm) {
      this.vm = null; this.ip = null;
      this.deleting = (async () => {
        await this.o.host.run(this.o.tart, ['stop', vm], 60_000);
        this.stopVm?.(); this.stopVm = null;
        await this.o.host.run(this.o.tart, ['delete', vm], 60_000);
        this.log(`VM ${vm} stopped and deleted`);
      })();
    }
    await this.deleting;
  }

  async start(): Promise<void> {
    running.add(this);
    // An earlier role could have left a link here; only plain folders are used (see safeFs.ts).
    if (fs.lstatSync(this.dir, { throwIfNoEntry: false })?.isDirectory() === false) fs.rmSync(this.dir, { force: true });
    for (const d of ['requests', 'responses', 'shots']) this.folder(d);
    writePlain(this.folder(), 'vm', HELPER, 0o755);
    // One broker per folder: a newer one takes over, and an older one that sees this stops answering.
    writePlain(this.folder(), 'broker.pid', String(process.pid) + '-' + this.token);
    // Requests written while the VM boots wait in the folder (the helper waits for its answer).
    await this.boot();
    this.timer = setInterval(() => { void this.poll(); }, this.o.pollMs);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    while (this.busy) await this.o.host.sleep(100);
    await this.shutdown();
    running.delete(this);
  }

  /** A folder of the exchange area. Throws when the role replaced it (or the area itself) with a link. */
  private folder(sub?: string): string { return realDir(this.o.workdir, VM_DIR, ...(sub ? [sub] : [])); }
  private stillOwner(): boolean { return readPlain(path.join(this.dir, 'broker.pid')) === String(process.pid) + '-' + this.token; }

  private async poll(): Promise<void> {
    if (this.busy) return;
    if (!this.stillOwner()) {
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

  async handle(argv: string[]): Promise<HostResult> {
    let plan: Plan;
    try { plan = planRequest(argv); } catch (e) { return { code: 2, out: `refused: ${(e as Error).message}` }; }
    if (plan.kind === 'reset') { await this.shutdown(); await this.boot(); return this.bootError ? { code: 1, out: this.bootError } : { code: 0, out: 'fresh VM ready; run sync again' }; }
    if (this.bootError || !this.ip) return { code: 1, out: `no VM: ${this.bootError ?? 'not started'}` };
    switch (plan.kind) {
      case 'ping': return { code: 0, out: 'ok' };
      case 'sync': {
        const r = await this.o.host.run('rsync', ['-a', '--delete', '--exclude', '.git', '--exclude', VM_DIR, '--exclude', '.studio-tmp', ...CACHE_DIRS.flatMap((d) => ['--exclude', d]), '-e', ['ssh', ...this.sshArgs()].join(' '), this.o.workdir + '/', `admin@${this.ip}:work/`], 300_000);
        return r.code === 0 ? { code: 0, out: 'copied this folder to ~/work in the VM' } : r;
      }
      case 'ssh': return this.ssh(plan.cmd, plan.timeoutMs);
      case 'shot': {
        const remote = `shots/${plan.name}.png`;
        // Screen size in points from AppKit (JavaScript for Automation, no Apple Events, so no permission prompt).
        const points = `osascript -l JavaScript -e 'ObjC.import("AppKit"); var f = $.NSScreen.mainScreen.frame; "0 0 " + f.size.width + " " + f.size.height'`;
        // By default the picture is scaled to the screen's size in points: a quarter of the pixels to read back (every
        // screenshot stays in the role's conversation), and a pixel is then a point for click/drag. `full` keeps all.
        const scale = plan.full ? '' : ` && set -- $P && sips -z "$4" "$3" ~/${remote} >/dev/null`;
        const r = await this.ssh(`screencapture -x ~/${remote} && P=$(${AS_USER} ${points})${scale} && sips -g pixelWidth -g pixelHeight ~/${remote} | tail -2 | tr -s ' ' && echo "$P"`, 30_000);
        if (r.code !== 0) return r;
        // First to the records folder, then into the work folder: scp itself would follow a link the role put there.
        const local = path.join(path.dirname(this.o.logFile), `shot-${this.token}.png`);
        const cp = await this.o.host.run('scp', [...this.sshArgs(), `admin@${this.ip}:${remote}`, local], 60_000);
        if (cp.code !== 0) return cp;
        try { writePlain(this.folder('shots'), `${plan.name}.png`, fs.readFileSync(local)); } catch { return { code: 1, out: `the screenshot could not be saved: ${VM_DIR}/shots must be a plain folder` }; } finally { fs.rmSync(local, { force: true }); }
        const nums = r.out.match(/\d+/g) ?? [];
        const [pw, ph, , , w, hgt] = nums;
        const same = pw === w && ph === hgt ? ', 1 pixel = 1 point' : '';
        return { code: 0, out: `saved ${VM_DIR}/shots/${plan.name}.png (${pw}x${ph} pixels; screen ${w}x${hgt} points${same})` };
      }
    }
  }
}

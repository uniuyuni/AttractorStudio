/**
 * The project's tests, run by the studio on this Mac for a role whose own sandbox cannot run them (they watch folders,
 * use the clock closely, talk to system services). Without it a role could only ask the person to run them.
 *
 * Only the person's own test command runs, never one the role names. It is confined like an app under test
 * (appProfile in screenApp.ts): no network, nothing of the person's files, writing only to the work folder and to a
 * home folder made for this one run. Before the first run a probe shows that these walls stand.
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { SCRATCH_DIR } from './adapters/claude.ts';
import { pathWithNode } from './bins.ts';
import { Broker, q, type HostResult } from './broker.ts';
import { runProcess, type Executor } from './exec.ts';
import { cacheDir, studioHome } from './places.ts';
import { appProfile } from './screenApp.ts';
import { writePlain } from './safeFs.ts';
import { makePrivateDirs, resolveToolkits } from './toolkits.ts';

export const TESTS_DIR = '.studio-tests';
const HOUR = 3_600_000;
/** How long one request waits: less than the longest a role's shell call may take. */
const WAIT_MS = 540_000;
const TAIL = 6000;

/** SwiftPM starts a sandbox of its own, which cannot start inside this one, and keeps its caches in the home folder. */
export function testCommand(cmd: string, workdir: string): string {
  if (/--disable-sandbox\b/.test(cmd)) return cmd;
  const s = path.join(workdir, SCRATCH_DIR, 'swiftpm');
  return cmd.replace(/\bswift (test|build|run)\b/g, (m) => `${m} --disable-sandbox --cache-path ${q(`${s}/cache`)} --config-path ${q(`${s}/config`)} --security-path ${q(`${s}/security`)}`);
}

/** The same for a script that calls swift itself: a stand-in for it, first in PATH. */
export function swiftStandIn(workdir: string): string {
  const s = path.join(workdir, SCRATCH_DIR, 'swiftpm');
  return `#!/bin/bash\ncase "$1" in\n  build|test|run|package) v="$1"; shift\n    case " $* " in *" --disable-sandbox "*) exec /usr/bin/swift "$v" "$@";; esac\n    exec /usr/bin/swift "$v" --disable-sandbox --cache-path ${q(`${s}/cache`)} --config-path ${q(`${s}/config`)} --security-path ${q(`${s}/security`)} "$@";;\nesac\nexec /usr/bin/swift "$@"\n`;
}

/** Lines of a test log that name a failure, for a log whose end shows only the count. */
export function failureLines(log: string, max = 60): string[] {
  const hit = log.split('\n').filter((l) => /(✘|✖|\bnot ok\b|\bFAILED\b|\bFAIL:|error:|: failed\b| failed after )/.test(l) && !/couldn't create cache file/.test(l)).map((l) => l.trim().slice(0, 300));
  return [...new Set(hit)].slice(0, max);
}

/** Tries what must not work. Arguments: a file of the studio's records, and a port that does answer on this Mac. */
const PROBE = `if /bin/cat "$1" >/dev/null 2>&1; then echo "it could read a file outside the work folder"; fi
if ( : > "$1.probe" ) 2>/dev/null; then echo "it could write outside the work folder"; fi
if ( : < "/dev/tcp/127.0.0.1/$2" ) 2>/dev/null; then echo "it could reach the network"; fi
echo probed`;

export interface HostTestOptions {
  workdir: string; logFile: string; command: string; toolkits?: string[]; readable?: string[];
  pollMs?: number; waitMs?: number; exec?: Executor; platform?: string; home?: string;
}

export function hostTestsNote(command: string): string {
  const d = `${TESTS_DIR}/tests`;
  return [
    '# Running the tests outside this sandbox',
    `Some tests cannot work in this folder's sandbox. The studio runs the project's test command (\`${command}\`) for you in a wider confinement on this Mac: system services work there, and the home folder is an empty one made for the run. There is still no network, and nothing of the person's files.`,
    `- \`${d} run\` runs it on the files as they are now and waits up to 9 minutes: give that Bash call a timeout of 600000 ms. It prints the exit code, the failing lines and the end of the output; the whole output is in \`${TESTS_DIR}/last.txt\`. When it says that the tests are still running, call \`${d} wait\`.`,
    '- Do not build or test here while it runs: both use the same build folder.',
    '- It takes no options. For a single test while you work, use your own shell; use this for the result that counts, and for every test that fails here with a cause outside the code.',
    '- The clipboard is closed there too: it is the person\'s, and a test could read or replace what they copied. So a test that uses NSPasteboard, or another clipboard, fails there whatever the code does. Check in the test\'s code that this is the cause, and that it fails the same way on the starting version when it existed there. Then it is a limit of the place, not a fault: name those tests in your report, judge them by reading the code, and count the test run as passed when nothing else fails.',
    'This is where the tests are judged. A test that passes there is not broken, even if it fails in your shell. Name this run in your report. Never ask the person to run the tests.',
  ].join('\n');
}

export class HostTestBroker extends Broker {
  private readonly o: HostTestOptions;
  private readonly exec: Executor;
  private going: Promise<HostResult> | null = null;
  private readonly abort = new AbortController();
  private proved = false;

  constructor(o: HostTestOptions) {
    super({ dir: TESTS_DIR, command: 'tests', what: 'the test run of the studio' }, o);
    this.o = o; this.exec = o.exec ?? runProcess;
  }

  protected async boot(): Promise<void> { /* nothing runs before the first request */ }
  protected async shutdown(): Promise<void> { await this.discard(); }
  async discard(): Promise<void> { this.stopping = true; this.abort.abort(); await this.going?.catch(() => undefined); }

  async handle(argv: string[]): Promise<HostResult> {
    const verb = argv[0] ?? 'run';
    if (argv.length > 1 || !['run', 'wait', 'ping'].includes(verb)) return { code: 2, out: 'refused: use run, wait or ping, without options' };
    if (verb === 'ping') return { code: 0, out: 'ok' };
    if (verb === 'wait' && !this.going) return { code: 1, out: 'no test run is going; use run' };
    if (verb === 'run' && this.going) return { code: 1, out: 'a test run is still going; use wait' };
    this.going ??= this.runTests().catch((e: Error) => ({ code: 1, out: `the tests could not be run: ${e.message}` }));
    let t: NodeJS.Timeout;
    const r = await Promise.race([this.going, new Promise<null>((ok) => { t = setTimeout(() => ok(null), this.o.waitMs ?? WAIT_MS); })]);
    clearTimeout(t!);
    if (!r) return { code: 4, out: `the tests are still running; call ${TESTS_DIR}/tests wait` };
    this.going = null;
    return r;
  }

  /** One run to its end. Also used by the studio itself, for the starting version. */
  async runTests(timeoutMs = HOUR): Promise<HostResult> {
    if ((this.o.platform ?? process.platform) !== 'darwin') throw new Error('this confinement exists only on a Mac');
    const workdir = fs.realpathSync(this.workdir);
    const base = path.join(this.o.home ?? cacheDir(studioHome()), 'host-tests');
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    const stage = fs.realpathSync(fs.mkdtempSync(path.join(base, 'run-')));
    const home = path.join(stage, 'home'); const logs = path.join(stage, 'logs'); // the logs are outside what the tests can touch
    try {
      for (const d of ['Library/Preferences', 'Library/Application Support', 'Library/Caches', 'Documents', 'Desktop', 'Downloads', '.Trash', 'tmp']) fs.mkdirSync(path.join(home, d), { recursive: true });
      const kit = resolveToolkits(this.o.toolkits ?? [], workdir);
      makePrivateDirs(kit.privateDirs);
      const real = (p: string) => { try { return fs.realpathSync(p); } catch { return p; } };
      const profile = appProfile({ app: workdir, home, workdir, systemDirs: kit.writable.map(real), readable: (this.o.readable ?? []).map(real) });
      const bin = path.join(home, 'bin'); fs.mkdirSync(bin); fs.writeFileSync(path.join(bin, 'swift'), swiftStandIn(workdir), { mode: 0o755 });
      const env = { PATH: `${bin}:${pathWithNode()}`, LANG: 'en_US.UTF-8', USER: os.userInfo().username, LOGNAME: os.userInfo().username, HOME: home, CFFIXED_USER_HOME: home, TMPDIR: path.join(home, 'tmp'), ...kit.env };
      const run = async (script: string, args: string[], name: string, ms: number) => {
        const out = path.join(logs, name);
        const r = await this.exec({
          bin: '/usr/bin/sandbox-exec', args: ['-p', profile, '/bin/bash', '-c', `exec 2>&1\n${script}`, 'studio-tests', ...args], cwd: workdir, env, timeoutMs: ms,
          stdoutPath: out, stderrPath: `${out}.err`, signal: this.abort.signal,
        });
        return { ...r, text: fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '' };
      };
      if (!this.proved) {
        const mark = path.join(stage, 'outside.txt'); fs.writeFileSync(mark, 'x');
        const server = net.createServer((c) => c.destroy());
        await new Promise<void>((ok, bad) => { server.once('error', bad); server.listen(0, '127.0.0.1', () => ok()); });
        try {
          const r = await run(PROBE, [mark, String((server.address() as net.AddressInfo).port)], 'probe.txt', 30_000);
          if (r.text.trim() !== 'probed') throw new Error(`the confinement does not hold as it must, so nothing was run (${r.text.trim().slice(0, 300) || `exit ${r.exitCode}`})`);
        } finally { server.close(); }
        this.proved = true; this.log('the confinement holds: no outside read, no outside write, no network');
      }
      const t0 = Date.now();
      const r = await run(testCommand(this.o.command, workdir), [], 'tests.txt', timeoutMs);
      const failed = failureLines(r.text);
      const code = r.timedOut ? 124 : r.exitCode ?? 1;
      this.log(`tests: exit ${code} after ${Math.round((Date.now() - t0) / 1000)} s`);
      try { writePlain(this.folder(), 'last.txt', r.text.slice(-5_000_000)); } catch { /* the role put something in the way; the answer has the end of it */ }
      return { code, out: [
        `\`${this.o.command}\`: exit code ${code}${r.timedOut ? ` (stopped after ${Math.round(timeoutMs / 60_000)} min)` : ''}, ${Math.round((Date.now() - t0) / 1000)} s`,
        ...(code && failed.length ? ['', 'Lines that name a failure:', ...failed] : []), '', 'End of the output:', r.text.slice(-TAIL),
      ].join('\n') };
    } finally { fs.rmSync(stage, { recursive: true, force: true }); }
  }
}

/**
 * GUI checks on a virtual display of this Mac, without a VM: the app Agent Screen (MIT, installed by the person) makes
 * the display and sends clicks and keys straight to the app, so the person's screen, pointer and keyboard stay theirs.
 *
 * Agent Screen may see and operate every app, so no role ever talks to it. The role asks the broker for one of a few
 * fixed actions; the broker opens only the role's own build, confined (screenApp.ts), and never asks for the person's
 * pointer or windows. For apps made of standard controls: one that draws everything itself ignores such clicks.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Broker, int, name, type GuestHost, type HostResult } from './broker.ts';
import { cacheDir, studioHome } from './places.ts';
import { readPlain, writePlain } from './safeFs.ts';
import { confinementProblem, nativeTools, pidsOf, stageApp, type StagedApp } from './screenApp.ts';

export const SCREEN_DIR = '.studio-screen';
export const AGENT_SCREEN = '/Applications/Agent Screen.app/Contents/MacOS/AgentScreen';
const WIDTH = 1280; const HEIGHT = 800;

export interface Reply { text: string; image?: Buffer; isError: boolean }
/** One session of Agent Screen; replaced by a fake in tests. */
export interface ScreenSession { call(tool: string, args: Record<string, unknown>, timeoutMs?: number): Promise<Reply>; close(): Promise<void> }

/** Agent Screen's own program as an MCP server over stdin and stdout. It starts the menu bar app when needed. */
export async function connect(bin = AGENT_SCREEN): Promise<ScreenSession> {
  if (!fs.existsSync(bin)) throw new Error('Agent Screen is not installed on this Mac');
  // Only what it needs: a CLAUDE_CODE_SESSION_ID in the environment, say, would tie this session to another one.
  const env = Object.fromEntries(['HOME', 'USER', 'LOGNAME', 'PATH', 'TMPDIR', 'LANG'].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : [])));
  const p: ChildProcess = spawn(bin, ['mcp'], { stdio: ['pipe', 'pipe', 'ignore'], env });
  const waiting = new Map<number, { ok: (m: any) => void; bad: (e: Error) => void }>();
  let next = 1; let gone: Error | null = null; let rest = '';
  const end = (why: string) => { gone ??= new Error(why); for (const w of waiting.values()) w.bad(gone); waiting.clear(); };
  p.on('error', (e) => end(`Agent Screen could not be started: ${e.message}`)); p.on('close', () => end('Agent Screen ended the session'));
  p.stdin!.on('error', () => undefined);
  p.stdout!.setEncoding('utf8').on('data', (d: string) => {
    const lines = (rest + d).split('\n'); rest = lines.pop()!;
    for (const l of lines) { try { const m = JSON.parse(l); waiting.get(m.id)?.ok(m); } catch { /* not a message */ } }
  });
  const ask = (method: string, params: unknown, timeoutMs: number) => new Promise<any>((ok, bad) => {
    if (gone) return bad(gone);
    const id = next++;
    const t = setTimeout(() => { waiting.delete(id); bad(new Error(`Agent Screen did not answer within ${Math.round(timeoutMs / 1000)} s`)); }, timeoutMs);
    const done = <T>(f: (x: T) => void) => (x: T) => { clearTimeout(t); waiting.delete(id); f(x); };
    waiting.set(id, { ok: done(ok), bad: done(bad) });
    p.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const close = async () => {
    p.stdin!.end();
    // Not only asked to end but seen to end: the app is quit only when no session is left.
    for (const sig of ['SIGTERM', 'SIGKILL', null] as const) {
      if (p.pid === undefined || p.exitCode !== null || p.signalCode !== null) return;
      let t: NodeJS.Timeout;
      await Promise.race([new Promise((r) => p.once('exit', r)), new Promise((r) => { t = setTimeout(r, 4000); })]);
      clearTimeout(t!);
      if (sig && p.exitCode === null && p.signalCode === null) p.kill(sig);
    }
  };
  try {
    await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'attractor-studio', version: '1' } }, 40_000);
    p.stdin!.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  } catch (e) { await close(); throw e; }
  return {
    close,
    async call(tool, args, timeoutMs = 60_000) {
      const m = await ask('tools/call', { name: tool, arguments: args }, timeoutMs);
      if (m.error) return { text: String(m.error.message ?? 'error'), isError: true };
      const parts: { type: string; text?: string; data?: string }[] = m.result?.content ?? [];
      const image = parts.find((c) => c.type === 'image')?.data;
      return { text: parts.filter((c) => c.type === 'text').map((c) => c.text).join('\n'), isError: m.result?.isError === true, ...(image ? { image: Buffer.from(image, 'base64') } : {}) };
    },
  };
}

const ELEMENT = ['press', 'click', 'double_click', 'right_click', 'show_menu', 'focus', 'increment', 'decrement', 'scroll_into_view', 'read_text'];
const WITH_TEXT = ['set_value', 'insert_text'];
const CHORD = /^((cmd|ctrl|alt|shift)\+)*([A-Za-z0-9]|[A-Z][A-Za-z_]{1,15}|F\d{1,2}|[.,;'/\\[\]=`-])$/;

/** What one request turns into. Pure, for tests: only these reach Agent Screen, and none asks for the person's pointer. */
export type ScreenPlan =
  | { kind: 'ping' } | { kind: 'quit' } | { kind: 'windows' }
  | { kind: 'open'; rel: string; args: string[] }
  | { kind: 'shot'; name: string }
  | { kind: 'ui'; window: number | null; depth: number | null }
  | { kind: 'element'; args: { element: number; action: string; value?: string } }
  | { kind: 'input'; args: { action: string; [k: string]: unknown } };

export function planScreen(argv: string[]): ScreenPlan {
  const [verb, ...a] = argv;
  const at = (i: number) => [int(a[i], 0, WIDTH - 1), int(a[i + 1], 0, HEIGHT - 1)];
  const text = () => { const t = a.join(' '); if (!t) throw new Error('type needs the text'); if (t.length > 2000) throw new Error('text longer than 2000 characters'); return t; };
  switch (verb) {
    case 'ping': case 'quit': case 'windows': return { kind: verb };
    case 'open': {
      if (!a[0]) throw new Error('open needs the path of the built app');
      if (a.length > 40 || a.some((x) => x.length > 2000)) throw new Error('too many arguments');
      return { kind: 'open', rel: a[0], args: a.slice(1) };
    }
    case 'shot': return { kind: 'shot', name: name(a[0] ?? `shot-${Date.now()}`, 'the screenshot name') };
    case 'ui': return { kind: 'ui', window: a[0] === undefined || a[0] === 'front' ? null : int(a[0], 1, 2 ** 31), depth: a[1] === undefined ? null : int(a[1], 0, 50) };
    case 'act': {
      const element = int(a[0], 0, 100_000); const action = a[1] ?? 'press';
      if (WITH_TEXT.includes(action)) { const value = a.slice(2).join(' '); if (value.length > 20_000) throw new Error('text too long'); return { kind: 'element', args: { element, action, value } }; }
      if (!ELEMENT.includes(action) || a.length > 2) throw new Error(`act N ACTION: one of ${[...ELEMENT, ...WITH_TEXT].join(', ')}`);
      return { kind: 'element', args: { element, action } };
    }
    case 'click': {
      const action = ({ single: 'left_click', double: 'double_click', right: 'right_click' } as Record<string, string>)[a[2] ?? 'single'];
      if (!action) throw new Error('click kind must be single, double or right');
      return { kind: 'input', args: { action, coordinate: at(0) } };
    }
    case 'move': return { kind: 'input', args: { action: 'mouse_move', coordinate: at(0) } };
    case 'drag': return { kind: 'input', args: { action: 'left_click_drag', start_coordinate: at(0), coordinate: at(2) } };
    case 'scroll': {
      if (!['up', 'down', 'left', 'right'].includes(a[2] ?? '')) throw new Error('scroll X Y up|down|left|right [CLICKS]');
      return { kind: 'input', args: { action: 'scroll', coordinate: at(0), scroll_direction: a[2], scroll_amount: a[3] === undefined ? 3 : int(a[3], 1, 50) } };
    }
    case 'type': return { kind: 'input', args: { action: 'type', text: text() } };
    case 'key': {
      if (!a[0] || !CHORD.test(a[0])) throw new Error('key like Return, Escape, Tab, Down, cmd+n or cmd+shift+t');
      return { kind: 'input', args: { action: 'key', text: a[0] } };
    }
    default: throw new Error(`unknown action ${JSON.stringify(verb)}; use one of: open, quit, shot, ui, act, click, move, drag, scroll, type, key, windows, ping`);
  }
}

export function screenNote(): string {
  const d = `${SCREEN_DIR}/screen`;
  return [
    '# GUI checks on a virtual display',
    `You can run the app you build on a virtual display of this Mac (${WIDTH}x${HEIGHT}) and look at it. Use the helper \`${d}\`; each call waits for its answer. The first \`open\` can take a minute or two: give that Bash call a timeout of 300000 ms. Do not start the app's window yourself (this folder's sandbox cannot show one), and build and test here as usual.`,
    `- \`${d} open PATH [ARGUMENTS]\` opens the app built in this folder: an .app, or the program itself (for SwiftPM, \`.build/debug/NAME\`). It runs from a copy, with an empty home folder of its own, without network, clipboard, keychain or access to other apps; it can read and write this folder, so give it test data by a path here. Run \`open\` again after each build. \`${d} quit\` ends it.`,
    `- \`${d} ui [WINDOW|front] [DEPTH]\` lists the controls of a window as text, each with a number and the point to click. This is the cheapest way to see the state: prefer it to pictures for everything but the look. \`${d} windows\` lists the app's windows.`,
    `- \`${d} act N [ACTION] [TEXT]\` acts on control N of the last \`ui\`: ${ELEMENT.join(', ')} (default press), or set_value / insert_text with TEXT. It prints what changed. Pressing a menu title lists its items.`,
    `- \`${d} shot NAME\` saves a picture as \`${SCREEN_DIR}/shots/NAME.jpg\`; read that file to look at it. A pixel in it is a point for click and drag. Every picture you read stays in your conversation and makes each later step cost more.`,
    `- \`${d} click X Y [double|right]\`, \`move X Y\`, \`drag X1 Y1 X2 Y2\`, \`scroll X Y up|down|left|right [CLICKS]\`, \`type TEXT\`, \`key CHORD\` (Return, Escape, Tab, Down, cmd+n ...). They reach the app in the background: copy, paste and undo shortcuts, hover effects and some drags do not work this way. Then say in your report that it could not be checked here; that alone is not a bug of the app.`,
    '- There is no log of the app: let it write one into this folder when you need it.',
    'Check what you change on screen: open the app, operate it, look at it. In your report, name the screenshots you looked at and what they showed. If the display cannot be used (the screen is locked, a permission is missing), do not keep trying: go on with the rest and say in the report, with the message, that the app was not looked at.',
  ].join('\n');
}

/** Ends the app under test when the studio itself dies. Arguments: the studio's pid and the app's program. */
export const SCREEN_WATCH = 'studio=$1; exe=$2; while kill -0 "$studio" 2>/dev/null; do sleep 2; done; ps -axww -o pid=,comm= | while read -r p c; do [ "$c" = "$exe" ] && kill -9 "$p"; done';

export interface ScreenOptions {
  workdir: string; logFile: string; host?: GuestHost; pollMs?: number;
  connect?: () => Promise<ScreenSession>;
  /** Where the copies of the apps and the compiled helpers go. */
  home?: string; personHome?: string;
}

const LOCKED = /<key>CGSSessionScreenIsLocked<\/key>\s*<true\/>/;
const DAY_MS = 86_400_000;

export class ScreenBroker extends Broker {
  private readonly connect: () => Promise<ScreenSession>;
  private readonly home: string;
  private readonly personHome: string;
  private session: ScreenSession | null = null;
  private display = 0;
  private app: StagedApp | null = null;
  private stopWatch: (() => void) | null = null;
  private lastWindow = 0;

  constructor(o: ScreenOptions) {
    super({ dir: SCREEN_DIR, command: 'screen', what: 'the virtual display' }, o);
    this.connect = o.connect ?? (() => connect()); this.home = o.home ?? path.join(cacheDir(studioHome()), 'screen'); this.personHome = o.personHome ?? os.homedir();
  }

  /** Nothing yet: the display is made at the first `open`. */
  protected async boot(): Promise<void> { /* see handle() */ }
  protected async shutdown(): Promise<void> { await this.discard(); }

  async discard(): Promise<void> {
    this.stopping = true;
    await this.quitApp();
    const s = this.session; this.session = null;
    if (!s) return;
    // With no window left the display goes away by itself; with one it would wait for the person.
    const r = await s.call('end_display', { display_id: this.display }, 15_000).catch((e: Error) => ({ text: e.message }));
    this.log(`display ended: ${r.text.slice(0, 300)}`);
    await s.close();
    await this.quitAgentScreen();
  }

  /** The running Agent Screen: the menu bar app, and the sessions other roles have open. */
  private async agentScreen(): Promise<{ app: number[]; sessions: number }> {
    const r = await this.host.run('/bin/ps', ['-axww', '-o', 'pid=,args='], 10_000);
    const mine = r.out.split('\n').flatMap((l) => { const m = /^\s*(\d+)\s+(.*)$/.exec(l); return m && m[2]!.startsWith(AGENT_SCREEN) ? [{ pid: Number(m[1]), rest: m[2]!.slice(AGENT_SCREEN.length).trim() }] : []; });
    return { app: mine.filter((p) => !/^mcp\b/.test(p.rest)).map((p) => p.pid), sessions: mine.filter((p) => /^mcp\b/.test(p.rest)).length };
  }

  /** Its displays can outlive the session until the app itself ends. So the last role to leave ends the app, but only one that the studio started. */
  private async quitAgentScreen(): Promise<void> {
    const mark = path.join(this.home, 'agent-screen.pid');
    let { app, sessions } = await this.agentScreen();
    for (let i = 0; i < 10 && sessions; i++) { await this.host.sleep(500); ({ app, sessions } = await this.agentScreen()); }
    const pid = Number(readPlain(mark) ?? 0);
    if (!app.includes(pid)) { fs.rmSync(mark, { force: true }); this.log(app.length ? 'Agent Screen was open before; it stays open' : 'Agent Screen is not running any more'); return; }
    if (sessions) { this.log(`Agent Screen stays open: ${sessions} other session(s) use it`); return; }
    fs.rmSync(mark, { force: true });
    await this.host.run('/bin/kill', ['-TERM', String(pid)], 5000);
    this.log('Agent Screen, started for this, has been ended');
  }

  private async join(): Promise<ScreenSession> {
    const before = await this.agentScreen();
    const s = await this.connect();
    if (before.app.length || before.sessions) return s;
    for (let i = 0; i < 20; i++) {
      const pid = (await this.agentScreen()).app[0];
      if (pid) { writePlain(this.home, 'agent-screen.pid', String(pid)); break; }
      await this.host.sleep(250);
    }
    return s;
  }

  private async quitApp(): Promise<void> {
    const app = this.app;
    if (!app) return;
    this.app = null; this.lastWindow = 0;
    for (let i = 0; i < 20; i++) {
      const pids = await pidsOf(app.exe, this.host);
      if (!pids.length) break;
      await this.host.run('/bin/kill', [i < 6 ? '-TERM' : '-KILL', ...pids.map(String)], 5000);
      await this.host.sleep(500);
    }
    this.stopWatch?.(); this.stopWatch = null;
    fs.rmSync(app.dir, { recursive: true, force: true });
    for (const d of app.systemDirs) fs.rmSync(d, { recursive: true, force: true });
  }

  /** The stages of a studio that died. */
  private sweep(stages: string): void {
    if (!fs.existsSync(stages)) return;
    for (const d of fs.readdirSync(stages)) { const p = path.join(stages, d); if (Date.now() - fs.lstatSync(p).mtimeMs > DAY_MS) fs.rmSync(p, { recursive: true, force: true }); }
  }

  private async open(rel: string, args: string[]): Promise<HostResult> {
    if (LOCKED.test((await this.host.run('/usr/sbin/ioreg', ['-n', 'Root', '-d1', '-a'], 10_000)).out)) return { code: 1, out: "the Mac's screen is locked: nothing can be shown or clicked until the person unlocks it" };
    await this.quitApp();
    const tools = await nativeTools(this.home, this.host);
    const stages = path.join(this.home, 'apps'); this.sweep(stages);
    const app = await stageApp({ workdir: this.workdir, rel, stages, personHome: this.personHome, tools, host: this.host });
    this.app = app;
    try {
      this.session ??= await this.join();
      const d = await this.session.call('create_display', { title: 'studio の画面確認', width: WIDTH, height: HEIGHT }, 60_000);
      if (d.isError) throw new Error(d.text);
      this.display = (JSON.parse(d.text) as { display_id: number }).display_id;
      this.stopWatch = this.host.start('bash', ['-c', SCREEN_WATCH, 'studio-screen', String(process.pid), app.exe], this.logFile);
      // The confinement is looked at while the app starts, not only when its window is there.
      const start = { failed: false };
      const [unsafe, launched] = await Promise.all([
        this.guard(app, tools.confined, start),
        this.session.call('launch_app', { display_id: this.display, app: app.app, environment: app.env, ...(args.length ? { arguments: args } : {}) }, 120_000)
          .then((r) => { start.failed = r.isError; return r; }, (e) => { start.failed = true; throw e; }),
      ]);
      if (launched.isError && !(await pidsOf(app.exe, this.host)).length) throw new Error(launched.text);
      if (unsafe) throw new Error(unsafe);
      if (launched.isError) throw new Error(launched.text);
      const window = (JSON.parse(launched.text) as { window: { windowId: number; title: string } | null }).window ?? await this.lateWindow();
      if (!window) throw new Error('the app runs, but it showed no window within 90 s');
      this.lastWindow = window.windowId;
      return { code: 0, out: `opened: window ${window.windowId} ${JSON.stringify(window.title)}. See it with ui or shot.` };
    } catch (e) { await this.quitApp(); throw e; }
  }

  /** Why the starting app must not run, or null. It is ended here, at once, and not when its window has come up. */
  private async guard(app: StagedApp, confined: string, start: { failed: boolean }): Promise<string | null> {
    for (let i = 0; i < 300 && !start.failed && !(await pidsOf(app.exe, this.host)).length; i++) await this.host.sleep(200);
    let why: string | null = null;
    // The confinement begins a moment after the process appears.
    for (let i = 0; i < 10; i++) { why = await confinementProblem(app.exe, confined, app.profile, this.host); if (!why) break; await this.host.sleep(200); }
    if (!why) { this.log('macOS confirms that the app is confined'); return null; }
    const pids = await pidsOf(app.exe, this.host);
    if (pids.length) await this.host.run('/bin/kill', ['-KILL', ...pids.map(String)], 5000);
    return why;
  }

  private async windows(strays = false): Promise<{ windowId: number; title: string }[]> {
    const r = await this.session!.call('list_windows', { display_id: this.display, ...(strays ? { strays } : {}) });
    try { return r.isError ? [] : (JSON.parse(r.text) as { windows?: { windowId: number; title: string }[] }).windows ?? []; } catch { return []; }
  }

  /** A slow app's first window: it comes by itself for a while, and is fetched after that. */
  private async lateWindow(): Promise<{ windowId: number; title: string } | null> {
    for (let i = 0; i < 38; i++) {
      const w = (await this.windows())[0];
      if (w) return w;
      if (i > 15) { const s = (await this.windows(true))[0]; if (s) await this.session!.call('place_window', { display_id: this.display, window_id: s.windowId, timeout_seconds: 10 }); }
      await this.host.sleep(2000);
    }
    return null;
  }

  async handle(argv: string[]): Promise<HostResult> {
    let plan: ScreenPlan;
    try { plan = planScreen(argv); } catch (e) { return { code: 2, out: `refused: ${(e as Error).message}` }; }
    try {
      if (plan.kind === 'ping') return { code: 0, out: 'ok' };
      if (plan.kind === 'quit') { await this.quitApp(); return { code: 0, out: 'the app has ended' }; }
      if (plan.kind === 'open') return await this.open(plan.rel, plan.args);
      if (!this.app || !this.session) return { code: 1, out: 'no app is open; use open PATH first' };
      if (!(await pidsOf(this.app.exe, this.host)).length) { await this.quitApp(); return { code: 1, out: 'the app has ended by itself (it may have crashed); open it again' }; }
      const display_id = this.display;
      const answer = (r: Reply): HostResult => ({ code: r.isError ? 1 : 0, out: r.text });
      switch (plan.kind) {
        case 'windows': return answer(await this.session.call('list_windows', { display_id }));
        case 'ui': {
          const window_id = plan.window ?? (await this.windows())[0]?.windowId;
          if (!window_id) return { code: 1, out: 'the app has no window on the display' };
          this.lastWindow = window_id;
          return answer(await this.session.call('get_window_state', { display_id, window_id, image: false, ...(plan.depth === null ? {} : { max_depth: plan.depth }) }));
        }
        case 'element': return await this.settled(await this.session.call('act_on_element', { display_id, window_id: this.lastWindow, ...plan.args, result: 'changes' }));
        case 'input': return await this.settled(await this.session.call('computer', { display_id, ...plan.args, screenshot: false }));
        case 'shot': {
          const r = await this.session.call('computer', { display_id, action: 'screenshot' });
          if (r.isError || !r.image) return { code: 1, out: r.text || 'no picture came back' };
          try { writePlain(this.folder('shots'), `${plan.name}.jpg`, r.image); } catch { return { code: 1, out: `the screenshot could not be saved: ${SCREEN_DIR}/shots must be a plain folder` }; }
          return { code: 0, out: `saved ${SCREEN_DIR}/shots/${plan.name}.jpg (1 pixel = 1 point)` };
        }
      }
    } catch (e) {
      const why = (e as Error).message;
      if (/ended the session|did not answer|could not be started/.test(why)) { await this.quitApp(); await this.session?.close().catch(() => undefined); this.session = null; }
      return { code: 1, out: why };
    }
  }

  /** An action that would need the person's own pointer is taken back at once: it must neither run later nor ask them. */
  private async settled(r: Reply): Promise<HostResult> {
    if (!/input_pending/.test(r.text)) return { code: r.isError ? 1 : 0, out: r.text };
    await this.session!.call('input_queue', { display_id: this.display, action: 'done' });
    return { code: 1, out: "this action would need the person's own mouse, so it was not done; try act on the control, or say in your report that it could not be checked here" };
  }
}

/** A whole pass without a model on one built app: `studio screen-check --workdir COPY --target APP`. */
export async function checkScreen(broker: ScreenBroker, app: string, say: (line: string) => void): Promise<boolean> {
  const steps: [string, string[], RegExp][] = [
    ['アプリを閉じ込めて、仮想の画面で開く', ['open', app], /^opened/],
    ['画面の部品を読む', ['ui'], /\bat \(\d+,\d+\)/],
    ['画面を撮る', ['shot', 'first'], /^saved/],
    ['キーを送る', ['key', 'Escape'], /^Done/],
    ['ポインタを動かす', ['move', '640', '400'], /^Done/],
    ['開き直す', ['open', app], /^opened/],
    ['もう一度撮る', ['shot', 'second'], /^saved/],
    ['決まり以外の操作は断る', ['launch', '/System/Applications/Notes.app'], /^refused/],
    ['アプリを終わらせる', ['quit'], /has ended/],
  ];
  let ok = true;
  for (const [label, argv, want] of steps) {
    const t0 = Date.now();
    const r = await broker.handle(argv);
    const good = want.test(r.out);
    say(`${good ? '○' : '×'} ${label}（${((Date.now() - t0) / 1000).toFixed(1)} 秒）${good ? '' : `\n${r.out.slice(0, 1500)}`}`);
    ok &&= good;
    if (!good && argv[0] === 'open') break;
  }
  return ok;
}

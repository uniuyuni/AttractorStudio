/**
 * Screen checks of an Android app in a throwaway emulator (macOS cannot run one inside a macOS VM).
 *
 * The role asks for one of a few fixed actions (broker.ts). The emulator is itself a virtual machine: the app runs in
 * there and sees no file of this Mac. Each role gets a new, empty virtual device, made in a temporary folder and
 * deleted afterwards; the person's own virtual devices are never used, since they may hold accounts and data.
 *
 * Network: an emulator normally reaches the internet, and this Mac's own local services at 10.0.2.2. It is started
 * without Wi-Fi and with its other network cut off from everything (WALL), and before the first action a check from inside the device
 * proves that (see `walled`); without the proof the emulator is not used. The broker talks to it
 * through an adb server of its own, on its own port, so the person's adb and devices are left alone.
 */
import { cacheDir, studioHome } from './places.ts';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Broker, int, name, q, type GuestHost, type HostResult } from './broker.ts';
import { copyPlain } from './safeFs.ts';

export const ANDROID_DIR = '.studio-android';
const WIDTH = 720; const HEIGHT = 1600; const DENSITY = 320;
/**
 * No Wi-Fi at all, and the one network left has nothing behind it. Measured on Android 36.1: the emulator's own
 * restriction does not cover its Wi-Fi, which comes up about 30 s after the start and reaches the internet and this
 * Mac; airplane mode does not close it either.
 */
export const WALL = ['-feature', '-Wifi', '-feature', '-VirtioWifi', '-network-user-mode-options', 'restrict=y'];

/** The Android SDK of this Mac: where Android Studio puts it, unless the environment says otherwise. */
export function findSdk(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string | null {
  for (const d of [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, path.join(home, 'Library/Android/sdk')])
    if (d && fs.existsSync(path.join(d, 'platform-tools/adb'))) return fs.realpathSync(d);
  return null;
}

export interface SystemImage { api: string; tag: string; abi: string }
/** The newest installed system image for this Mac's processor; one without the Play Store where there is a choice. */
export function pickImage(sdk: string, arch: string = process.arch): SystemImage | null {
  const abi = arch === 'arm64' ? 'arm64-v8a' : 'x86_64';
  const dirs = (d: string) => (fs.existsSync(d) ? fs.readdirSync(d) : []);
  const root = path.join(sdk, 'system-images');
  const found: SystemImage[] = [];
  for (const api of dirs(root)) for (const tag of dirs(path.join(root, api)))
    // Phone images only: not watch, TV or car ones.
    if (/^android-\d+(\.\d+)?$/.test(api) && /^(default|google_apis)/.test(tag) && fs.existsSync(path.join(root, api, tag, abi, 'system.img'))) found.push({ api, tag, abi });
  const level = (i: SystemImage) => Number(i.api.slice('android-'.length));
  return found.sort((a, b) => level(b) - level(a) || a.tag.length - b.tag.length)[0] ?? null;
}

/** The two files that make a virtual device. */
export function deviceFiles(dir: string, i: SystemImage): Record<string, string> {
  const ini = (o: Record<string, string | number>) => Object.entries(o).map(([k, v]) => `${k}=${v}\n`).join('');
  return {
    'studio.ini': ini({ 'avd.ini.encoding': 'UTF-8', path: path.join(dir, 'studio.avd'), target: i.api }),
    'studio.avd/config.ini': ini({
      AvdId: 'studio', 'avd.ini.encoding': 'UTF-8', 'abi.type': i.abi, 'tag.id': i.tag, 'PlayStore.enabled': 'no',
      'image.sysdir.1': `system-images/${i.api}/${i.tag}/${i.abi}/`, 'hw.cpu.arch': i.abi === 'arm64-v8a' ? 'arm64' : 'x86_64', 'hw.cpu.ncore': 2,
      'hw.ramSize': 2048, 'disk.dataPartition.size': '4G', 'hw.lcd.width': WIDTH, 'hw.lcd.height': HEIGHT, 'hw.lcd.density': DENSITY,
      'hw.keyboard': 'yes', 'hw.mainKeys': 'no', 'hw.gpu.enabled': 'yes', 'hw.gpu.mode': 'auto', 'hw.camera.back': 'none', 'hw.camera.front': 'none', 'hw.audioInput': 'no', 'hw.gps': 'no',
    }),
  };
}

const PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
const CLASS = /^\.?[A-Za-z_][A-Za-z0-9_.$]*$/;
const KEYS: Record<string, string> = {
  back: 'BACK', home: 'HOME', recents: 'APP_SWITCH', enter: 'ENTER', tab: 'TAB', delete: 'DEL', escape: 'ESCAPE', space: 'SPACE',
  up: 'DPAD_UP', down: 'DPAD_DOWN', left: 'DPAD_LEFT', right: 'DPAD_RIGHT',
};
const pkg = (s: string | undefined): string => { if (!s || s.length > 200 || !PACKAGE.test(s)) throw new Error('expected a package name such as com.example.app'); return s; };
const cls = (s: string | undefined, what: string): string => { if (!s || s.length > 200 || !CLASS.test(s)) throw new Error(`${what} must be a class name such as .MainActivity`); return s; };

/** What one request turns into. `shell` runs in the device's own shell. Pure, for tests. */
export type AndroidPlan =
  | { kind: 'ping' } | { kind: 'reset' } | { kind: 'ui' }
  | { kind: 'install'; apk: string }
  | { kind: 'shot'; name: string }
  | { kind: 'shell'; cmd: string; timeoutMs: number };

export function planAndroid(argv: string[]): AndroidPlan {
  const [verb, ...a] = argv;
  const shell = (cmd: string, timeoutMs = 20_000): AndroidPlan => ({ kind: 'shell', cmd, timeoutMs });
  const point = (i: number) => int(a[i], 0, 4000);
  switch (verb) {
    case 'ping': return { kind: 'ping' };
    case 'reset': return { kind: 'reset' };
    case 'ui': return { kind: 'ui' };
    case 'install': if (!a[0]?.endsWith('.apk')) throw new Error('install needs the path of an .apk file in this folder'); return { kind: 'install', apk: a[0] };
    case 'shot': return { kind: 'shot', name: name(a[0] ?? `shot-${Date.now()}`, 'the screenshot name') };
    case 'start': {
      const p = pkg(a[0]);
      if (a[1]) return shell(`am start -W -n ${q(`${p}/${cls(a[1], 'the activity')}`)}`, 60_000);
      return shell(`a=$(cmd package resolve-activity --brief -c android.intent.category.LAUNCHER ${p} | tail -n 1); case "$a" in */*) am start -W -n "$a";; *) echo "no app named ${p} with a launcher screen is installed"; exit 1;; esac`, 60_000);
    }
    case 'stop': return shell(`am force-stop ${pkg(a[0])} && echo stopped`);
    case 'clear': return shell(`pm clear ${pkg(a[0])}`);
    case 'uninstall': return shell(`pm uninstall ${pkg(a[0])}`, 60_000);
    case 'log': {
      const p = pkg(a[0]); const lines = a[1] ? int(a[1], 1, 2000) : 80;
      return shell(`p=$(pidof -s ${p}); if [ -n "$p" ]; then logcat -d -t ${lines} --pid="$p"; else echo "${p} is not running"; fi; echo "--- crashes in this device"; logcat -b crash -d -t 80`);
    }
    case 'test': {
      const p = pkg(a[0]); const runner = cls(a[1] ?? 'androidx.test.runner.AndroidJUnitRunner', 'the test runner');
      return shell(`am instrument -w ${q(`${p}/${runner}`)}`, 540_000);
    }
    case 'tap': { const [x, y] = [point(0), point(1)]; return shell(`input tap ${x} ${y} && echo "tapped ${x},${y}"`); }
    case 'hold': { const [x, y] = [point(0), point(1)]; return shell(`input swipe ${x} ${y} ${x} ${y} 800 && echo "held ${x},${y}"`); }
    case 'swipe': {
      const [x1, y1, x2, y2] = [point(0), point(1), point(2), point(3)]; const ms = a[4] ? int(a[4], 50, 5000) : 300;
      return shell(`input swipe ${x1} ${y1} ${x2} ${y2} ${ms} && echo "swiped ${x1},${y1} to ${x2},${y2}"`);
    }
    case 'type': {
      const text = a.join(' ');
      if (!text || text.length > 500) throw new Error('type needs a text of at most 500 characters');
      // Android's `input text` knows only the characters of a US keyboard, and reads %s as a space.
      if (!/^[\x20-\x7e]+$/.test(text)) throw new Error('only ASCII text can be typed into the device; use test data in the app for other scripts');
      if (text.includes('%s')) throw new Error('"%s" cannot be typed: the device reads it as a space');
      return shell(`input text ${q(text.replaceAll(' ', '%s'))} && echo "typed ${text.length} characters"`);
    }
    case 'key': {
      const k = KEYS[a[0] ?? ''];
      if (!k) throw new Error(`key must be one of ${Object.keys(KEYS).join(', ')}`);
      return shell(`input keyevent KEYCODE_${k} && echo "pressed ${a[0]}"`);
    }
    case 'rotate': {
      if (a[0] !== 'portrait' && a[0] !== 'landscape') throw new Error('rotate portrait|landscape');
      return shell(`settings put system accelerometer_rotation 0 && settings put system user_rotation ${a[0] === 'landscape' ? 1 : 0} && sleep 1 && echo ${a[0]}`);
    }
    case 'dark': {
      if (a[0] !== 'on' && a[0] !== 'off') throw new Error('dark on|off');
      return shell(`cmd uimode night ${a[0] === 'on' ? 'yes' : 'no'}`);
    }
    default:
      throw new Error(`unknown action ${JSON.stringify(verb)}; use one of: install, start, stop, clear, uninstall, shot, ui, tap, hold, swipe, type, key, rotate, dark, log, test, reset, ping`);
  }
}

const unescape = (s: string) => s.replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n))).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
/** The device's screen description (uiautomator XML) as one short line for each part that says or does something. */
export function uiLines(xml: string, max = 300): string {
  const out: string[] = [];
  for (const [, attrs] of xml.matchAll(/<node\s([^>]*)>/g)) {
    const at: Record<string, string> = {};
    for (const m of attrs!.matchAll(/([\w-]+)="([^"]*)"/g)) at[m[1]!] = unescape(m[2]!).replace(/\s+/g, ' ');
    const says = [at.text, at['content-desc'], at['resource-id']?.replace(/^.*:id\//, '#')].filter(Boolean);
    const does = ['clickable', 'long-clickable', 'scrollable', 'checkable', 'checked', 'selected', 'focused', 'password'].filter((k) => at[k] === 'true');
    if (at.enabled === 'false') does.push('disabled');
    const b = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(at.bounds ?? '');
    if (!b || (!says.length && !does.length)) continue;
    const [x1, y1, x2, y2] = b.slice(1).map(Number) as [number, number, number, number];
    out.push(`${(at.class ?? '').replace(/^.*\./, '')} | ${says.join(' | ')} | center ${Math.round((x1 + x2) / 2)},${Math.round((y1 + y2) / 2)} size ${x2 - x1}x${y2 - y1}${does.length ? ' | ' + does.join(', ') : ''}`);
  }
  return out.length > max ? [...out.slice(0, max), `... ${out.length - max} more`].join('\n') : out.join('\n') || 'nothing on the screen describes itself; look at a screenshot';
}

export function androidNote(): string {
  const d = `${ANDROID_DIR}/device`;
  return [
    '# Screen checks in an Android emulator',
    `A throwaway Android phone (an emulator, ${WIDTH}x${HEIGHT} pixels) is available to run the app and look at it. It has no network at all, and nothing of this folder is in it until you install an app. Use the helper \`${d}\`; each call waits for its answer. The first call starts the phone and can take a few minutes: give that Bash call a timeout of 600000 ms.`,
    `- \`${d} install PATH.apk\` installs an app (or replaces it) from an .apk in this folder, for example \`.studio-vm/out/app-debug.apk\` after building it in the macOS virtual machine and fetching it. All permissions the app asks for at run time are left for you to answer on its screen.`,
    `- \`${d} start PACKAGE [ACTIVITY]\` opens it, \`stop PACKAGE\` ends it, \`clear PACKAGE\` erases its data, \`uninstall PACKAGE\` removes it.`,
    `- \`${d} shot NAME\` saves a screenshot as \`${ANDROID_DIR}/shots/NAME.png\`; read that file to look at it. A pixel in it is a point for tap and swipe. Every picture you read stays in your conversation and makes each later step cost more.`,
    `- \`${d} ui\` lists the parts of the screen with their text and the point to tap: cheaper than a picture for finding things. Apps that draw everything themselves show little there.`,
    `- \`${d} tap X Y\`, \`hold X Y\`, \`swipe X1 Y1 X2 Y2 [MS]\`, \`type TEXT\` (ASCII only, into the focused field), \`key ${Object.keys(KEYS).join('|')}\`, \`rotate portrait|landscape\`, \`dark on|off\`.`,
    `- \`${d} log PACKAGE [LINES]\` shows the app's log and the crashes in the device. Look at it after every start and whenever the screen is not what you expect.`,
    `- \`${d} test TEST_PACKAGE [RUNNER]\` runs instrumented tests that you built (\`assembleDebugAndroidTest\`) and installed, both the app and its test .apk. Gradle's own \`connectedAndroidTest\` cannot reach the phone.`,
    `- \`${d} reset\` replaces the phone with a new, empty one.`,
    'Check what you change on screen: install the app, open it, operate it, and look at screenshots. In your report, name the screenshots you looked at and what they showed. If the phone does not start, say so in the report with the message; do not try to start an emulator yourself.',
  ].join('\n');
}

export interface AndroidOptions { workdir: string; logFile: string; host?: GuestHost; pollMs?: number; sdk?: string | null; /** Where the temporary devices live. */ home?: string }

/** A free pair of ports for the emulator (its console, and adb one above), away from the ones adb looks at by itself. */
async function freePort(): Promise<number> {
  const free = (port: number) => new Promise<boolean>((done) => { const s = net.createServer(); s.once('error', () => done(false)); s.listen(port, '127.0.0.1', () => s.close(() => done(true))); });
  const first = 5602 + 2 * Math.floor(Math.random() * 40);
  for (let i = 0; i < 40; i++) { const p = 5602 + ((first - 5602 + 2 * i) % 80); if (await free(p) && await free(p + 1) && await free(p + 10_000)) return p; }
  throw new Error('no free port for the emulator');
}

const answers = (port: number) => new Promise<boolean>((done) => { const s = net.connect(port, '127.0.0.1', () => { s.destroy(); done(true); }); s.once('error', () => done(false)); });

/** The emulator's crash reporters outlive it. Ends those whose environment names our device's folder ($1), no others. */
const REAP = `ps -axEww -o pid= -o command= | grep -F -- "$1" | grep 'crashpad_handle[r]' | while read -r p _; do kill "$p" 2>/dev/null; done`;

export class AndroidBroker extends Broker {
  private readonly sdk: string | null;
  private readonly home: string;
  private dir: string | null = null;
  private port = 0;
  private stopEmulator: (() => void) | null = null;
  private bootError: string | null = null;
  private closed = false;

  constructor(o: AndroidOptions) {
    super({ dir: ANDROID_DIR, command: 'device', what: 'the Android test phone' }, o);
    this.sdk = o.sdk !== undefined ? o.sdk : findSdk();
    this.home = o.home ?? path.join(cacheDir(studioHome()), 'android');
  }

  /** Nothing yet: the phone starts at the first request, since many roles never need it. */
  protected async boot(): Promise<void> { /* see ready() */ }
  protected async shutdown(): Promise<void> { await this.discard(); }

  private adb(args: string[], timeoutMs = 20_000): Promise<HostResult> {
    // An adb server of our own that looks for no device by itself: it only knows the one it is told to connect to.
    return this.host.run('env', ['ADB_LOCAL_TRANSPORT_MAX_PORT=5553', 'ADB_MDNS_AUTO_CONNECT=0', path.join(this.sdk!, 'platform-tools/adb'), '-P', String(this.port + 10_000), ...args], timeoutMs);
  }
  private get serial(): string { return `127.0.0.1:${this.port + 1}`; }
  private device(args: string[], timeoutMs?: number): Promise<HostResult> { return this.adb(['-s', this.serial, ...args], timeoutMs); }
  private shell(cmd: string, timeoutMs?: number): Promise<HostResult> { return this.device(['shell', cmd], timeoutMs); }

  private async until(tries: number, ok: () => Promise<boolean>): Promise<boolean> {
    for (let i = 0; i < tries && !this.closed; i++) { if (await ok()) return true; await this.host.sleep(2000); }
    return false;
  }

  /** Starts the phone when there is none. Returns why it cannot be used, or null. */
  private async ready(): Promise<string | null> {
    if (this.closed) return 'the studio is stopping';
    if (this.dir || this.bootError) return this.bootError;
    const t0 = Date.now();
    try { await this.startPhone(); } catch (e) { this.bootError = (e as Error).message; }
    this.log(this.bootError ? `phone not usable: ${this.bootError}` : `phone ready on port ${this.port} after ${Math.round((Date.now() - t0) / 1000)} s`);
    if (this.bootError) await this.remove();
    return this.bootError;
  }

  private async startPhone(): Promise<void> {
    if (!this.sdk) throw new Error('no Android SDK on this Mac (Android Studio installs it into ~/Library/Android/sdk)');
    const emulator = path.join(this.sdk, 'emulator/emulator');
    if (!fs.existsSync(emulator)) throw new Error('the Android SDK has no emulator; install "Android Emulator" in the SDK Manager of Android Studio');
    const image = pickImage(this.sdk);
    if (!image) throw new Error("the Android SDK has no phone system image for this Mac's processor; install one in the SDK Manager of Android Studio");
    this.port = await freePort();
    fs.mkdirSync(this.home, { recursive: true });
    const dir = this.dir = fs.mkdtempSync(path.join(this.home, 'tmp-'));
    fs.mkdirSync(path.join(dir, 'studio.avd'));
    for (const [f, text] of Object.entries(deviceFiles(dir, image))) fs.writeFileSync(path.join(dir, f), text);
    // The small shell around the emulator ends it, and deletes the device, also when the studio itself dies.
    const watch = 'studio=$1; dir=$2; shift 2; "$@" & e=$!; while kill -0 "$studio" 2>/dev/null && kill -0 "$e" 2>/dev/null; do sleep 2; done; kill "$e" 2>/dev/null; kill -0 "$studio" 2>/dev/null || { "$ADB" -P "$ADB_PORT" kill-server; sleep 3; set -- "$dir"; ' + REAP + '; rm -rf "$dir"; }';
    this.stopEmulator = this.host.start('env', [`ANDROID_AVD_HOME=${dir}`, `ANDROID_SDK_ROOT=${this.sdk}`, `ANDROID_HOME=${this.sdk}`,
      `ADB=${path.join(this.sdk, 'platform-tools/adb')}`, `ADB_PORT=${this.port + 10_000}`, `ANDROID_ADB_SERVER_PORT=${this.port + 10_000}`, 'bash', '-c', watch, 'studio-phone', String(process.pid), dir,
      // Drawn in software: slower than the Mac's graphics, but it needs nothing from the Mac's screen.
      emulator, '-avd', 'studio', '-port', String(this.port), '-no-window', '-no-audio', '-no-boot-anim', '-no-snapshot', '-gpu', 'swiftshader_indirect', ...WALL], this.logFile);
    this.log(`starting ${image.api} ${image.tag} on port ${this.port}`);
    let tries = 0;
    const up = await this.until(150, async () => {
      // Its console answers within seconds; when it does not, the emulator has ended, and waiting on is pointless.
      if (++tries === 20 && !(await answers(this.port))) throw new Error(`the emulator ended right after its start; see ${path.basename(this.logFile)} in the run's records`);
      await this.adb(['connect', this.serial]);
      return (await this.shell('getprop sys.boot_completed', 10_000)).out.trim() === '1';
    });
    if (!up) throw new Error(`the phone did not finish starting in time; see ${path.basename(this.logFile)} in the run's records`);
    await this.walled();
    await this.shell('svc power stayon true; wm dismiss-keyguard; for s in window_animation_scale transition_animation_scale animator_duration_scale; do settings put global $s 0; done');
  }

  /**
   * Proof, from inside the phone, that it cannot reach this Mac or anything beyond. The same knock must first arrive
   * through adb's own tunnel (so the check itself works). The phone's networks come up only some time after its start,
   * and until then everything looks closed: so everything is switched on, the knocks go on for about a minute, and
   * they count only once the phone has a route.
   */
  private async walled(): Promise<void> {
    let hits = 0;
    const server = net.createServer((s) => { hits++; s.on('error', () => undefined); s.end('hello\n'); });
    await new Promise<void>((ok, bad) => { server.once('error', bad); server.listen(0, '127.0.0.1', ok); });
    const port = (server.address() as net.AddressInfo).port;
    const opens = async (to: string, p: number) => {
      const before = hits;
      const r = await this.shell(`toybox nc -w 4 ${to} ${p} </dev/null && echo OPEN`, 15_000);
      await this.host.sleep(300);
      return { arrived: hits > before, open: r.out.includes('OPEN') };
    };
    try {
      await this.device(['reverse', 'tcp:47123', `tcp:${port}`]);
      const control = await opens('127.0.0.1', 47123);
      if (!control.arrived || !control.open) throw new Error("the check of the phone's isolation does not work here, so the phone is not used");
      await this.device(['reverse', '--remove-all']);
      await this.shell('svc wifi enable; svc data enable');
      let route = false;
      for (let i = 0; (i < 12 || !route) && i < 30 && !this.closed; i++) {
        const t0 = Date.now();
        const [mac, beyond] = await Promise.all([opens('10.0.2.2', port), opens('1.1.1.1', 443)]); // each waits 4 s when closed
        if (mac.arrived || mac.open) throw new Error("the phone can reach this Mac's network, so it is not used");
        if (beyond.open) throw new Error('the phone can reach the internet, so it is not used');
        route = (await this.shell('ip route get 10.0.2.2')).out.includes(' dev ');
        await this.host.sleep(Math.max(0, 5500 - (Date.now() - t0))); // twelve rounds are about a minute, however quick the answers
      }
      if (!route) {
        this.log(`no route in the phone:\n${(await this.shell('ip -4 addr; ip rule; ip route show table all')).out.slice(0, 4000)}`);
        throw new Error("the phone's network never came up, so its isolation could not be checked");
      }
      this.log("isolation checked: this Mac was reached through adb, and neither it nor the internet over the phone's network");
    } finally { server.close(); }
  }

  private async remove(): Promise<void> {
    const dir = this.dir;
    if (!dir) return;
    this.dir = null;
    this.stopEmulator?.(); this.stopEmulator = null;
    await this.adb(['kill-server'], 10_000);
    await this.host.sleep(1000);
    await this.host.run('bash', ['-c', REAP, 'studio-phone', dir], 10_000);
    for (let i = 0; i < 10 && fs.existsSync(dir); i++) {
      await this.host.sleep(1000); // the emulator may still be writing
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* again */ }
    }
    this.log(fs.existsSync(dir) ? `the phone's folder could not be deleted: ${dir}` : 'phone stopped and deleted');
  }

  async discard(): Promise<void> { this.closed = true; await this.remove(); }

  async handle(argv: string[]): Promise<HostResult> {
    let plan: AndroidPlan;
    try { plan = planAndroid(argv); } catch (e) { return { code: 2, out: `refused: ${(e as Error).message}` }; }
    if (plan.kind === 'reset') { await this.remove(); this.bootError = null; }
    const why = await this.ready();
    if (why) return { code: 1, out: `no phone: ${why}` };
    const staged = path.join(path.dirname(this.logFile), `android-${this.token}`);
    switch (plan.kind) {
      case 'ping': return { code: 0, out: 'ok' };
      case 'reset': return { code: 0, out: 'new empty phone ready; install the app again' };
      case 'shell': return this.shell(plan.cmd, plan.timeoutMs);
      case 'install': {
        // Copied to the records folder first: adb would follow a link the role put there.
        const file = `${staged}.apk`;
        if (!copyPlain(this.workdir, plan.apk, file)) return { code: 1, out: `${plan.apk} is not a plain file inside this folder` };
        try { return await this.device(['install', '-r', '-t', file], 300_000); } finally { fs.rmSync(file, { force: true }); }
      }
      case 'ui': {
        const r = await this.shell('rm -f /data/local/tmp/ui.xml; uiautomator dump /data/local/tmp/ui.xml >/dev/null && cat /data/local/tmp/ui.xml', 40_000);
        return r.out.includes('<hierarchy') ? { code: 0, out: uiLines(r.out) } : { code: 1, out: `the screen could not be described (it may be moving; try again or take a screenshot): ${r.out.slice(0, 500)}` };
      }
      case 'shot': {
        const remote = '/data/local/tmp/studio-shot.png';
        const r = await this.shell(`screencap -p ${remote}`, 30_000);
        if (r.code !== 0) return r;
        const cp = await this.device(['pull', remote, `${staged}.png`], 60_000);
        if (cp.code !== 0) return cp;
        const lost = this.keepShot(plan.name, `${staged}.png`);
        return lost ? { code: 1, out: lost } : { code: 0, out: `saved ${ANDROID_DIR}/shots/${plan.name}.png (1 pixel = 1 point for tap)` };
      }
    }
  }
}

/** A whole pass without a model, on the phone's own Settings app: `studio android-check`. */
export async function checkAndroid(broker: AndroidBroker, say: (line: string) => void): Promise<boolean> {
  const steps: [string, string[], RegExp][] = [
    ['エミュレータの起動と、外と通信できないことの確認', ['ping'], /^ok/],
    ['アプリを開く（設定アプリ）', ['start', 'com.android.settings'], /Status: ok/],
    ['画面の部品を読む', ['ui'], /center \d+,\d+/],
    ['画面を撮る', ['shot', 'settings'], /^saved/],
    ['スワイプ', ['swipe', '360', '1200', '360', '500'], /^swiped/],
    ['横向きにする', ['rotate', 'landscape'], /landscape/],
    ['横向きの画面を撮る', ['shot', 'landscape'], /^saved/],
    ['ログを読む', ['log', 'com.android.settings', '5'], /--- crashes/],
    ['決まり以外の操作は断る', ['shell', 'id'], /^refused/],
  ];
  let ok = true;
  for (const [label, argv, want] of steps) {
    const t0 = Date.now();
    const r = await broker.handle(argv);
    const good = want.test(r.out);
    say(`${good ? '○' : '×'} ${label}（${((Date.now() - t0) / 1000).toFixed(1)} 秒）${good ? '' : `\n${r.out.slice(0, 1500)}`}`);
    ok &&= good;
    if (!good && argv[0] === 'ping') break;
  }
  return ok;
}

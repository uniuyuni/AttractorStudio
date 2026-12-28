/**
 * An app under test, made ready to be shown on this Mac without a VM: a copy of the role's build, with an identity of
 * its own, a home folder of its own, and confined from its first instruction on.
 *
 * The role's files are never opened by the studio itself, which is not confined: the copy, its plist and its signature
 * are made by a script in sandbox-exec that can write only to the stage. What could start code outside the sandbox
 * (a script as the app, helper services, a binary that refuses inserted libraries) is refused before the start, and
 * after it macOS is asked about the running process (native/confined.c).
 */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GuestHost } from './broker.ts';
import { seatbelt } from './skillScan.ts';
import { makePrivateDirs, privateSystemDirs } from './toolkits.ts';

const NATIVE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'native');

export interface StagedApp { dir: string; app: string; exe: string; home: string; profile: string; /** Its private folders in the system's temp and cache folders. */ systemDirs: string[]; env: Record<string, string> }

const s = (p: string) => JSON.stringify(p);

/**
 * What the app may do: draw, compute, read the system, and use its own home, the work folder and its own copy.
 * Not: the network, the person's files, other apps (opening, scripting, their clipboard, keys and clicks), the
 * keychain. The permission service (tccd) stays open: without it Agent Screen never gets the app's window. So a macOS
 * permission prompt of the app can appear on the person's screen, under the name of the copy.
 */
export function appProfile(o: { app: string; home: string; workdir: string; systemDirs?: string[]; /** More folders it may read, not write. */ readable?: string[] }): string {
  const mine = [o.home, o.workdir, ...(o.systemDirs ?? [])];
  const own = mine.map((p) => `(subpath ${s(p)})`).join(' ');
  // The folders above an allowed one can be passed through, not listed.
  const above = [...new Set([o.app, ...(o.readable ?? []), ...mine].flatMap((p) => { const out: string[] = []; for (let d = path.dirname(p); d !== '/'; d = path.dirname(d)) out.push(d); return out; }))];
  const closed = '(subpath "/Users") (subpath "/Volumes") (subpath "/private/var/folders")';
  return ['(version 1)', '(allow default)', '(deny network*)',
    `(deny file-read* ${closed})`, `(allow file-read* ${own} ${[o.app, ...(o.readable ?? [])].map((p) => `(subpath ${s(p)})`).join(' ')})`, `(allow file-read-metadata ${above.map((d) => `(literal ${s(d)})`).join(' ')})`,
    '(deny file-write*)', `(allow file-write* ${own} (literal "/dev/null") (literal "/dev/dtracehelper") (literal "/dev/tty"))`,
    '(deny lsopen)', '(deny appleevent-send)', '(deny job-creation)', '(deny hid-control)', '(deny device-camera)', '(deny device-microphone)',
    '(deny signal)', '(allow signal (target same-sandbox))',
    '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc") (global-name "com.apple.pasteboard.1"))',
  ].join('\n') + '\n';
}

/** Why this file cannot be the app's program, or null. Only the parts that decide whether confine.c is loaded first. */
export function programProblem(b: Buffer): string | null {
  const no = 'it is not a Mac program (a script cannot be confined from the start; build the app itself)';
  if (b.length < 32) return no;
  const magic = b.readUInt32BE(0);
  if (magic === 0xcafebabe) {
    const n = b.readUInt32BE(4);
    if (!n || n > 8 || b.length < 8 + 20 * n) return no;
    for (let i = 0; i < n; i++) {
      const at = b.readUInt32BE(8 + 20 * i + 8); const size = b.readUInt32BE(8 + 20 * i + 12);
      if (at < 8 || at + size > b.length) return no;
      const slice = b.subarray(at, at + size);
      if (slice.length < 4 || slice.readUInt32BE(0) === 0xcafebabe) return no;
      const why = programProblem(slice);
      if (why) return why;
    }
    return null;
  }
  if (magic !== 0xcffaedfe || b.readUInt32LE(12) !== 2) return no; // 64-bit, little endian, an executable
  let at = 32;
  for (let i = b.readUInt32LE(16); i > 0; i--) {
    if (at + 8 > b.length) return no;
    const cmd = b.readUInt32LE(at); const size = b.readUInt32LE(at + 4);
    if (size < 8 || at + size > b.length) return no;
    if (cmd === 0x19 && b.toString('latin1', at + 8, at + 24).replace(/\0+$/, '') === '__RESTRICT') return 'it refuses inserted libraries (a __RESTRICT segment), so it cannot be confined';
    if (cmd === 0x27) return 'it sets loader variables of its own (LC_DYLD_ENVIRONMENT), so it cannot be confined';
    at += size;
  }
  return null;
}

/** Arguments: the role's app or program, the stage folder, the new identifier. Runs confined; writes only to the stage. */
export const STAGE = `set -eu
src=$1; dir=$2; id=$3; app="$dir/Test.app"; plist="$app/Contents/Info.plist"
if [ -d "$src" ]; then
  /bin/cp -R "$src" "$app"
  [ -f "$plist" ] && [ ! -L "$plist" ] && [ ! -L "$app/Contents" ] || { echo "not an app: it has no Contents/Info.plist"; exit 3; }
  if [ -n "$(/usr/bin/find "$app" \\( -name XPCServices -o -name PlugIns -o -name LoginItems -o -name LaunchServices \\) -print | head -1)" ]; then echo "the app has helper services or plug-ins, which macOS would start outside the sandbox"; exit 3; fi
  for k in LSEnvironment CFBundleURLTypes CFBundleDocumentTypes UTExportedTypeDeclarations UTImportedTypeDeclarations NSServices; do /usr/bin/plutil -remove "$k" "$plist" >/dev/null 2>&1 || true; done
  /usr/bin/plutil -replace CFBundleIdentifier -string "$id" "$plist"
else
  exe=$(basename "$src"); /bin/mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
  /bin/cp "$src" "$app/Contents/MacOS/$exe"
  for f in "$(dirname "$src")"/*.dylib "$(dirname "$src")"/*.framework; do [ -e "$f" ] && /bin/cp -R "$f" "$app/Contents/MacOS/"; done
  for f in "$(dirname "$src")"/*.bundle; do [ -e "$f" ] && /bin/cp -R "$f" "$app/Contents/Resources/"; done
  /usr/bin/plutil -create xml1 "$plist"
  for kv in "CFBundleIdentifier=$id" "CFBundleExecutable=$exe" "CFBundleName=$exe" CFBundlePackageType=APPL NSPrincipalClass=NSApplication; do /usr/bin/plutil -insert "\${kv%%=*}" -string "\${kv#*=}" "$plist"; done
  /usr/bin/plutil -insert NSHighResolutionCapable -bool true "$plist"
fi
# A signature of our own: it drops the hardened runtime, under which macOS would ignore the inserted library.
/usr/bin/codesign --force --deep --sign - "$app"
/usr/bin/plutil -extract CFBundleExecutable raw -o "$dir/exe.txt" "$plist"
`;

/** Compiles the two small programs once per version of their source. Returns their paths. */
export async function nativeTools(cache: string, host: GuestHost): Promise<{ confine: string; confined: string }> {
  const key = createHash('sha256').update(fs.readFileSync(path.join(NATIVE, 'confine.c'))).update(fs.readFileSync(path.join(NATIVE, 'confined.c'))).digest('hex').slice(0, 12);
  const out = { confine: path.join(cache, `confine-${key}.dylib`), confined: path.join(cache, `confined-${key}`) };
  fs.mkdirSync(cache, { recursive: true, mode: 0o700 });
  for (const [to, src, flags] of [[out.confine, 'confine.c', ['-dynamiclib']], [out.confined, 'confined.c', []]] as const) {
    if (fs.existsSync(to)) continue;
    const part = `${to}.${randomUUID()}`;
    const r = await host.run('/usr/bin/clang', ['-O1', '-Wall', ...flags, '-o', part, path.join(NATIVE, src)], 120_000);
    if (r.code !== 0) throw new Error(`could not build ${src}: ${r.out.trim().slice(-400)}`);
    fs.renameSync(part, to);
  }
  return out;
}

/** Copies the role's build into a new stage folder. Throws, with a reason for the role, when it cannot be shown safely. */
export async function stageApp(o: { workdir: string; rel: string; stages: string; personHome: string; tools: { confine: string }; host: GuestHost }): Promise<StagedApp> {
  const workdir = fs.realpathSync(o.workdir);
  let src: string;
  try { src = fs.realpathSync(path.resolve(workdir, o.rel)); } catch { throw new Error(`${o.rel} does not exist`); }
  if (!src.startsWith(workdir + path.sep)) throw new Error(`${o.rel} is not inside this folder`);
  fs.mkdirSync(o.stages, { recursive: true, mode: 0o700 });
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(o.stages), 'app-'));
  try {
    const home = path.join(dir, 'home');
    for (const d of ['Library/Preferences', 'Library/Application Support', 'Library/Caches', 'Documents', 'Desktop', 'Downloads', 'tmp']) fs.mkdirSync(path.join(home, d), { recursive: true });
    const id = `studio.screen.${path.basename(dir).slice(4).toLowerCase()}`;
    const r = await o.host.run('/usr/bin/sandbox-exec', ['-p', seatbelt(fs.realpathSync(o.personHome), dir, [workdir]), '/usr/bin/env', '-i', 'PATH=/usr/bin:/bin', `HOME=${home}`, `TMPDIR=${path.join(home, 'tmp')}`, '/bin/bash', '-c', STAGE, 'stage', src, dir, id], 300_000);
    if (r.code !== 0) throw new Error(`the app could not be prepared: ${r.out.trim().slice(-600)}`);
    const name = fs.readFileSync(path.join(dir, 'exe.txt'), 'utf8').trim();
    if (!name || name !== path.basename(name) || name.startsWith('.')) throw new Error('its Info.plist names no plain program');
    const app = path.join(dir, 'Test.app'); const exe = path.join(app, 'Contents', 'MacOS', name);
    const st = fs.lstatSync(exe, { throwIfNoEntry: false });
    if (!st?.isFile() || fs.realpathSync(exe) !== exe) throw new Error('its program is a link or missing');
    const why = programProblem(fs.readFileSync(exe));
    if (why) throw new Error(`${name}: ${why}`);
    const sys = privateSystemDirs(dir);
    makePrivateDirs(sys?.dirs ?? []);
    const systemDirs = (sys?.dirs ?? []).map((d) => fs.realpathSync(d));
    const profile = path.join(dir, 'app.sb');
    fs.writeFileSync(profile, appProfile({ app, home, workdir, systemDirs }));
    return { dir, app, exe, home, profile, systemDirs, env: { ...(sys ? { DIRHELPER_USER_DIR_SUFFIX: sys.suffix } : {}), HOME: home, CFFIXED_USER_HOME: home, TMPDIR: path.join(home, 'tmp'), DYLD_INSERT_LIBRARIES: o.tools.confine, STUDIO_CONFINE: profile } };
  } catch (e) { fs.rmSync(dir, { recursive: true, force: true }); throw e; }
}

/** The process ids whose program is this staged one. */
export async function pidsOf(exe: string, host: GuestHost): Promise<number[]> {
  const r = await host.run('/bin/ps', ['-axww', '-o', 'pid=,comm='], 10_000);
  return r.out.split('\n').flatMap((l) => { const m = /^\s*(\d+)\s+(.*)$/.exec(l); return m && m[2] === exe ? [Number(m[1])] : []; });
}

/** Null when macOS itself says that every running copy is confined; otherwise the reason. `secret` is a file of the person's side. */
export async function confinementProblem(exe: string, confined: string, secret: string, host: GuestHost): Promise<string | null> {
  const pids = await pidsOf(exe, host);
  if (!pids.length) return 'the app is not running (it ended right after its start)';
  for (const pid of pids) {
    const r = await host.run(confined, [String(pid), secret], 10_000);
    if (r.code !== 0 || r.out.trim() !== 'confined') return `the app is not confined as it must be (${r.out.trim() || `exit ${r.code}`})`;
  }
  return null;
}

/**
 * Tool sets ("道具の組"): the few extra places a build tool needs inside the confinement, opened per project.
 *
 * The three walls stay whatever set is chosen: the home folder is not readable, nothing outside the work folder
 * that lasts can be written, and the network reaches only the hosts a set names (package registries). A set adds
 *  - write (and read) access to named spots in the per-user system temp and cache folders (macOS /var/folders/..),
 *    never the whole folder, so other apps' scratch files stay out of reach;
 *  - environment variables that point a tool's caches into the work folder's scratch area;
 *  - registry hosts the network may reach;
 *  - a smoke check: a tiny project the preflight builds inside the confinement, so "the tool starts" is not
 *    mistaken for "the tool can build" (QuadFinder: `swift --version` worked, `swift build` did not).
 * Nothing is opened unless the project names a set. Paths that do not exist on this machine are simply unused.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { SCRATCH_DIR } from './adapters/claude.ts';

export interface Toolkit {
  name: string;
  /** Shown to the person before a run starts (Japanese). */
  label: string;
  /** Spots in the per-user temp folder (T) and cache folder (C) the tool writes to and cannot be told to move. */
  systemTemp: string[];
  systemCache: string[];
  /**
   * The system's own temp and cache folders become private ones for the work folder (`T/studio-…`, `C/studio-…`).
   * Programs that ask macOS for the temp folder (Foundation: FileManager.temporaryDirectory) ignore TMPDIR, so tests
   * that write there failed in the confinement. macOS appends DIRHELPER_USER_DIR_SUFFIX to both folders.
   */
  privateSystemDirs?: boolean;
  /** Environment for the role; `{W}` is the work folder, `{S}` its scratch folder. */
  env: Record<string, string>;
  /** Registry hosts (exact, or `*.host`). Never a general host such as github.com. */
  domains: string[];
  /** Told to the role, in English like the rest of the environment notes. */
  note: string;
  /** Absent when nothing of the tool runs inside the confinement. */
  smoke?: { files: Record<string, string>; command: string; expect: string };
  /** Not yet seen working on the person's Mac. */
  untested?: boolean;
  /** Environment read from this machine at launch (outside the confinement), e.g. which Xcode the person uses. */
  hostEnv?: () => Record<string, string>;
}

/**
 * The developer folder the person's own terminal uses (`xcode-select -p`). Inside the confinement xcrun can end up on
 * the Command Line Tools, which lack Swift Testing (QuadFinder: "no such module 'Testing'"); naming the folder keeps
 * the role on the same toolchain as the person. Only a folder outside the home folder, which the role can read.
 */
export function xcodeDeveloperDir(): Record<string, string> {
  if (process.platform !== 'darwin') return {};
  try {
    const dir = execFileSync('xcode-select', ['-p'], { encoding: 'utf8', timeout: 5000 }).trim();
    if (!dir || dir.startsWith('/Users/') || !fs.existsSync(dir)) return {};
    return { DEVELOPER_DIR: dir };
  } catch { return {}; }
}

const SWIFT_FLAGS = '--disable-sandbox --cache-path {S}/swiftpm/cache --config-path {S}/swiftpm/config --security-path {S}/swiftpm/security';

export const TOOLKITS: Record<string, Toolkit> = {
  swift: {
    name: 'swift',
    label: 'Swift（SwiftPM と Command Line Tools）',
    // xcrun keeps its lookup cache in T and ignores TMPDIR; Foundation's NSTemporaryDirectory users write TemporaryItems.
    systemTemp: ['xcrun_db', 'TemporaryItems'],
    systemCache: ['com.apple.DeveloperTools'],
    privateSystemDirs: true,
    env: { CLANG_MODULE_CACHE_PATH: '{S}/clang-module-cache', SWIFTPM_MODULECACHE_OVERRIDE: '{S}/clang-module-cache' },
    domains: [],
    note:
      'Swift is set up for this work. Run SwiftPM with these options every time, so its caches stay in the scratch folder and its own nested sandbox (which cannot start here) is off: ' +
      `\`swift build ${SWIFT_FLAGS}\` (the same options for \`swift test\` and \`swift run\`; the scratch folder is the one TMPDIR names). ` +
      'There is no network: packages that are not already in the project cannot be fetched. Tests that write to the system temp folder (FileManager.temporaryDirectory) get a private one here. If a build or a test fails with "Operation not permitted" on a path outside the current directory, say so in your report with the path, instead of working around it.',
    hostEnv: xcodeDeveloperDir,
    // Build, run, and test with both XCTest and Swift Testing: "it builds" alone missed "no such module 'Testing'".
    smoke: {
      files: {
        'Package.swift': '// swift-tools-version:5.9\nimport PackageDescription\nlet package = Package(name: "Smoke", targets: [\n' +
          '  .target(name: "SmokeLib"),\n  .executableTarget(name: "Smoke", dependencies: ["SmokeLib"]),\n' +
          '  .testTarget(name: "SmokeTests", dependencies: ["SmokeLib"]),\n])\n',
        'Sources/SmokeLib/Lib.swift': 'public func word() -> String { "ok" }\n',
        'Sources/Smoke/main.swift': 'import SmokeLib\nprint("toolkit-" + word())\n',
        'Tests/SmokeTests/XCTests.swift': 'import XCTest\nimport SmokeLib\nfinal class SmokeXCTests: XCTestCase { func testWord() { XCTAssertEqual(word(), "ok") } }\n',
        'Tests/SmokeTests/SwiftTests.swift': 'import Testing\nimport SmokeLib\n@Test func wordIsOk() { #expect(word() == "ok") }\n',
      },
      command: `swift run ${SWIFT_FLAGS} Smoke && swift test ${SWIFT_FLAGS} && echo toolkit-""tests-ok`,
      expect: 'toolkit-tests-ok',
    },
  },
  // Gradle cannot run in the confinement: it needs this Mac's loopback, and the sandbox can only open that as a whole,
  // with every local service on it. So the app is built in the macOS VM and shown in an emulator (android.ts).
  android: {
    name: 'android',
    label: 'Android（ビルドは VM の中、画面は使い捨てのエミュレータ）',
    systemTemp: [],
    systemCache: [],
    env: {},
    domains: [],
    note:
      'This is an Android project. Gradle does not work in this folder (the sandbox refuses the local connections it needs); build and test in the macOS virtual machine: ' +
      "`.studio-vm/vm sync`, then `.studio-vm/vm run --bg build './gradlew --no-daemon assembleDebug; echo EXIT=$?'` and `.studio-vm/vm wait build` (the same for `testDebugUnitTest`). " +
      'Then `.studio-vm/vm get app/build/outputs/apk/debug/app-debug.apk` brings the app here for the phone. ' +
      'Gradle is offline there and has only the libraries that were put in before. Adding a library, or changing a version, needs the person: ask first (in the questions section of your report) instead of adding it. ' +
      'If the build misses a library, a platform or a build tool, say in your report which one.',
    untested: true,
  },
};

export function kit(name: string): Toolkit {
  const k = TOOLKITS[name];
  if (!k) throw new Error(`unknown tool set: ${name} (known: ${Object.keys(TOOLKITS).join(', ')})`);
  return k;
}

export function toolkitNames(list: string[] | undefined): string[] {
  const out: string[] = [];
  for (const n of list ?? []) {
    kit(n);
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

/** The per-user temp (T) and cache (C) folders, only where they are the macOS per-user ones. */
export function systemDirs(tmp = os.tmpdir()): { temp: string; cache: string } | null {
  const t = tmp.replace(/\/+$/, '');
  if (!/^(\/private)?\/var\/folders\/[^/]+\/[^/]+\/T$/.test(t)) return null;
  return { temp: t, cache: path.join(path.dirname(t), 'C') };
}

export interface ToolkitGrant {
  names: string[];
  /** Read+write places outside the work folder. */
  writable: string[];
  env: Record<string, string>;
  domains: string[];
  /** Folders inside the work folder to create before launch. */
  scratchDirs: string[];
  /** Private folders in the system's temp and cache folders, to create before launch. */
  privateDirs: string[];
  notes: string[];
}

const fill = (s: string, workdir: string) => s.replaceAll('{S}', path.join(workdir, SCRATCH_DIR)).replaceAll('{W}', workdir);

const PRIVATE = /^studio-[0-9a-f]{16}$/;
/** The private temp and cache folders for one work folder, and the suffix that makes macOS hand them out. */
export function privateSystemDirs(workdir: string, dirs = systemDirs()): { suffix: string; dirs: string[] } | null {
  if (!dirs) return null;
  const suffix = `studio-${createHash('sha256').update(workdir).digest('hex').slice(0, 16)}`;
  return { suffix, dirs: [path.join(dirs.temp, suffix), path.join(dirs.cache, suffix)] };
}
const OLD_MS = 3 * 86_400_000;

/** Makes the private folders, and removes those of work folders not used for three days. */
export function makePrivateDirs(dirs: string[]): void {
  for (const d of dirs) {
    fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    const now = new Date(); fs.utimesSync(d, now, now);
    const parent = path.dirname(d);
    for (const f of fs.readdirSync(parent)) {
      const old = path.join(parent, f);
      if (PRIVATE.test(f) && Date.now() - (fs.lstatSync(old, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > OLD_MS) fs.rmSync(old, { recursive: true, force: true });
    }
  }
}

/** Pure apart from the default temp folder lookup. */
export function resolveToolkits(names: string[], workdir: string, dirs = systemDirs(), host = true): ToolkitGrant {
  const g: ToolkitGrant = { names, writable: [], env: {}, domains: [], scratchDirs: [], privateDirs: [], notes: [] };
  for (const n of toolkitNames(names)) {
    const k = kit(n);
    if (dirs) {
      for (const p of k.systemTemp) g.writable.push(path.join(dirs.temp, p));
      for (const p of k.systemCache) g.writable.push(path.join(dirs.cache, p));
      if (k.privateSystemDirs && !g.privateDirs.length) {
        const own = privateSystemDirs(workdir, dirs)!;
        g.privateDirs.push(...own.dirs);
        g.writable.push(...own.dirs);
        g.env.DIRHELPER_USER_DIR_SUFFIX = own.suffix;
      }
    }
    for (const [key, v] of Object.entries(k.env)) {
      g.env[key] = fill(v, workdir);
      for (const m of v.matchAll(/\{S\}\/([\w.-]+)/g)) g.scratchDirs.push(path.join(workdir, SCRATCH_DIR, m[1] ?? ''));
    }
    if (host && k.hostEnv) Object.assign(g.env, k.hostEnv());
    for (const d of k.domains) if (!g.domains.includes(d)) g.domains.push(d);
    g.notes.push(fill(k.note, workdir));
  }
  return g;
}

/** What the person sees before approving a run. */
export function describeToolkits(names: string[]): string[] {
  return toolkitNames(names).map((n) => {
    const k = kit(n);
    const opened = [...k.systemTemp.map((p) => `一時フォルダの ${p}`), ...k.systemCache.map((p) => `キャッシュの ${p}`), ...(k.privateSystemDirs ? ['作業フォルダ専用の一時フォルダとキャッシュ'] : [])];
    return `${k.label}: ${opened.length ? `書き込み ${opened.join('、')}` : 'システムのフォルダは開けない'}` +
      `${k.domains.length ? `、ネット ${k.domains.join('、')}` : '、ネットは閉じたまま'}${k.untested ? '（実機未確認）' : ''}`;
  });
}

export function smokeCommand(name: string, workdir: string): string {
  return fill(kit(name).smoke!.command, workdir);
}

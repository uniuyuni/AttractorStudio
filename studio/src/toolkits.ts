/**
 * Tool sets ("道具の組"): the few extra places a build tool needs inside the confinement, opened per project.
 *
 * The three walls stay whatever set is chosen: the home folder is not readable, nothing outside the work folder
 * that lasts can be written, and the network reaches only the hosts a set names (package registries). A set adds
 *  - write (and read) access to named spots in the per-user system temp and cache folders (macOS /var/folders/..),
 *    never the whole folder, so other apps' scratch files stay out of reach;
 *  - reading (never writing) the folder of an SDK the tool cannot work without;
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
import { SCRATCH_DIR } from './adapters/claude.ts';
import { findSdk } from './android.ts';

export interface Toolkit {
  name: string;
  /** Shown to the person before a run starts (Japanese). */
  label: string;
  /** Spots in the per-user temp folder (T) and cache folder (C) the tool writes to and cannot be told to move. */
  systemTemp: string[];
  systemCache: string[];
  /** Environment for the role; `{W}` is the work folder, `{S}` its scratch folder. */
  env: Record<string, string>;
  /** Registry hosts (exact, or `*.host`). Never a general host such as github.com. */
  domains: string[];
  /** Told to the role, in English like the rest of the environment notes. */
  note: string;
  smoke: { files: Record<string, string>; command: string; expect: string };
  /** Not yet seen working on the person's Mac. */
  untested?: boolean;
  /** Environment read from this machine at launch (outside the confinement), e.g. which Xcode the person uses. */
  hostEnv?: () => Record<string, string>;
  /** Folders of this machine the tool must read (an SDK), and how the person is told. */
  reads?: { label: string; dirs: () => string[] };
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

/** Where Gradle finds the SDK and a Java: the person's JAVA_HOME, else the one inside Android Studio. */
function androidEnv(): Record<string, string> {
  const sdk = findSdk();
  const java = [process.env.JAVA_HOME, '/Applications/Android Studio.app/Contents/jbr/Contents/Home'].find((d) => d && !d.startsWith('/Users/') && fs.existsSync(path.join(d, 'bin/java')));
  return { ...(sdk ? { ANDROID_HOME: sdk } : {}), ...(java ? { JAVA_HOME: java } : {}) };
}

/**
 * Gradle talks to its own parts over this machine's loopback; a sandbox that refuses that stops every build with an
 * obscure message. This tiny program needs the same, so the preflight says it plainly before any money is spent.
 */
const LOOPBACK_JAVA = `import java.net.*;
public class Smoke {
  public static void main(String[] a) throws Exception {
    try (ServerSocket s = new ServerSocket(0, 1, InetAddress.getLoopbackAddress()); Socket c = new Socket(s.getInetAddress(), s.getLocalPort())) { s.accept().close(); }
    String sdk = System.getenv("ANDROID_HOME");
    String[] platforms = sdk == null ? null : new java.io.File(sdk, "platforms").list();
    if (platforms == null || platforms.length == 0) { System.out.println("no readable Android SDK with a platform (ANDROID_HOME=" + sdk + ")"); System.exit(1); }
    System.out.println("toolkit-" + "ok");
  }
}
`;

const SWIFT_FLAGS = '--disable-sandbox --cache-path {S}/swiftpm/cache --config-path {S}/swiftpm/config --security-path {S}/swiftpm/security';

export const TOOLKITS: Record<string, Toolkit> = {
  swift: {
    name: 'swift',
    label: 'Swift（SwiftPM と Command Line Tools）',
    // xcrun keeps its lookup cache in T and ignores TMPDIR; Foundation's NSTemporaryDirectory users write TemporaryItems.
    systemTemp: ['xcrun_db', 'TemporaryItems'],
    systemCache: ['com.apple.DeveloperTools'],
    env: { CLANG_MODULE_CACHE_PATH: '{S}/clang-module-cache', SWIFTPM_MODULECACHE_OVERRIDE: '{S}/clang-module-cache' },
    domains: [],
    note:
      'Swift is set up for this work. Run SwiftPM with these options every time, so its caches stay in the scratch folder and its own nested sandbox (which cannot start here) is off: ' +
      `\`swift build ${SWIFT_FLAGS}\` (the same options for \`swift test\` and \`swift run\`; the scratch folder is the one TMPDIR names). ` +
      'There is no network: packages that are not already in the project cannot be fetched. If a build fails with "Operation not permitted" on a path outside the current directory, say so in your report with the path, instead of working around it.',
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
  android: {
    name: 'android',
    label: 'Android（Gradle と JDK、ライブラリの取得、使い捨てのエミュレータ）',
    systemTemp: [],
    systemCache: [],
    env: {
      GRADLE_USER_HOME: '{S}/gradle-home',
      ANDROID_USER_HOME: '{S}/android-home',
      GRADLE_OPTS: '-Dorg.gradle.daemon=false -Djava.io.tmpdir={S}',
      JAVA_TOOL_OPTIONS: '-Djava.io.tmpdir={S}',
    },
    domains: ['dl.google.com', 'maven.google.com', 'repo.maven.apache.org', 'repo1.maven.org', 'plugins.gradle.org', 'services.gradle.org', 'downloads.gradle.org'],
    note:
      'Android builds are set up for this work: Gradle keeps its files in the scratch folder and runs without a daemon. ' +
      'The network reaches only the Google and Maven package registries and the Gradle distribution site, for fetching libraries the project already declares. ' +
      'Adding a new library changes what the project depends on: ask the person first (in the questions section of your report) instead of adding it. ' +
      'The Android SDK is readable but not writable: a missing platform or build tool cannot be installed; say in your report which one is missing. ' +
      'Run the JVM unit tests with Gradle (for example `./gradlew testDebugUnitTest`); instrumented tests and the screen need the phone, if one is described in these instructions.',
    hostEnv: androidEnv,
    reads: { label: 'Android SDK', dirs: () => { const sdk = findSdk(); return sdk ? [sdk] : []; } },
    smoke: {
      files: { 'Smoke.java': LOOPBACK_JAVA },
      command: '"${JAVA_HOME:+$JAVA_HOME/bin/}java" Smoke.java',
      expect: 'toolkit-ok',
    },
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
  /** Read-only places outside the work folder. */
  readable: string[];
  env: Record<string, string>;
  domains: string[];
  /** Folders inside the work folder to create before launch. */
  scratchDirs: string[];
  notes: string[];
}

const fill = (s: string, workdir: string) => s.replaceAll('{S}', path.join(workdir, SCRATCH_DIR)).replaceAll('{W}', workdir);

/** Pure apart from the default temp folder lookup. */
export function resolveToolkits(names: string[], workdir: string, dirs = systemDirs(), host = true): ToolkitGrant {
  const g: ToolkitGrant = { names, writable: [], readable: [], env: {}, domains: [], scratchDirs: [], notes: [] };
  for (const n of toolkitNames(names)) {
    const k = kit(n);
    if (dirs) {
      for (const p of k.systemTemp) g.writable.push(path.join(dirs.temp, p));
      for (const p of k.systemCache) g.writable.push(path.join(dirs.cache, p));
    }
    for (const [key, v] of Object.entries(k.env)) {
      g.env[key] = fill(v, workdir);
      for (const m of v.matchAll(/\{S\}\/([\w.-]+)/g)) g.scratchDirs.push(path.join(workdir, SCRATCH_DIR, m[1] ?? ''));
    }
    if (host && k.hostEnv) Object.assign(g.env, k.hostEnv());
    if (host && k.reads) g.readable.push(...k.reads.dirs());
    for (const d of k.domains) if (!g.domains.includes(d)) g.domains.push(d);
    g.notes.push(fill(k.note, workdir));
  }
  return g;
}

/** What the person sees before approving a run. */
export function describeToolkits(names: string[]): string[] {
  return toolkitNames(names).map((n) => {
    const k = kit(n);
    const opened = [...k.systemTemp.map((p) => `一時フォルダの ${p}`), ...k.systemCache.map((p) => `キャッシュの ${p}`)];
    return `${k.label}: ${opened.length ? `書き込み ${opened.join('、')}` : 'システムのフォルダは開けない'}${k.reads ? `、読み取りだけ ${k.reads.label}` : ''}` +
      `${k.domains.length ? `、ネット ${k.domains.join('、')}` : '、ネットは閉じたまま'}${k.untested ? '（実機未確認）' : ''}`;
  });
}

export function smokeCommand(name: string, workdir: string): string {
  return fill(kit(name).smoke.command, workdir);
}

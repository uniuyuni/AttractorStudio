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
import os from 'node:os';
import path from 'node:path';
import { SCRATCH_DIR } from './adapters/claude.ts';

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
}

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
    smoke: {
      files: {
        'Package.swift': '// swift-tools-version:5.9\nimport PackageDescription\nlet package = Package(name: "Smoke", targets: [.executableTarget(name: "Smoke")])\n',
        'Sources/Smoke/main.swift': 'print("toolkit-" + "ok")\n',
      },
      command: `swift run ${SWIFT_FLAGS}`,
      expect: 'toolkit-ok',
    },
  },
  android: {
    name: 'android',
    label: 'Android（Gradle と JDK、ライブラリの取得あり）',
    systemTemp: [],
    systemCache: [],
    env: {
      GRADLE_USER_HOME: '{S}/gradle-home',
      GRADLE_OPTS: '-Dorg.gradle.daemon=false -Djava.io.tmpdir={S}',
      JAVA_TOOL_OPTIONS: '-Djava.io.tmpdir={S}',
    },
    domains: ['dl.google.com', 'maven.google.com', 'repo.maven.apache.org', 'repo1.maven.org', 'plugins.gradle.org', 'services.gradle.org', 'downloads.gradle.org'],
    note:
      'Android builds are set up for this work: Gradle keeps its files in the scratch folder and runs without a daemon. ' +
      'The network reaches only the Google and Maven package registries and the Gradle distribution site, for fetching libraries the project already declares. ' +
      'Adding a new library changes what the project depends on: ask the person first (in the questions section of your report) instead of adding it. ' +
      'There is no emulator here; run the JVM unit tests (for example `./gradlew testDebugUnitTest`), not instrumented tests.',
    smoke: {
      files: {},
      command: 'java -version 2>&1 && echo toolkit-""ok',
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
  env: Record<string, string>;
  domains: string[];
  /** Folders inside the work folder to create before launch. */
  scratchDirs: string[];
  notes: string[];
}

const fill = (s: string, workdir: string) => s.replaceAll('{S}', path.join(workdir, SCRATCH_DIR)).replaceAll('{W}', workdir);

/** Pure apart from the default temp folder lookup. */
export function resolveToolkits(names: string[], workdir: string, dirs = systemDirs()): ToolkitGrant {
  const g: ToolkitGrant = { names, writable: [], env: {}, domains: [], scratchDirs: [], notes: [] };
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
    return `${k.label}: ${opened.length ? `書き込み ${opened.join('、')}` : 'システムのフォルダは開けない'}` +
      `${k.domains.length ? `、ネット ${k.domains.join('、')}` : '、ネットは閉じたまま'}${k.untested ? '（実機未確認）' : ''}`;
  });
}

export function smokeCommand(name: string, workdir: string): string {
  return fill(kit(name).smoke.command, workdir);
}

/**
 * The thing the person can open: after a run, the studio runs the project's own build command (e.g. scripts/build_app.sh)
 * on a fresh copy of the accepted version and says where the result is. No role takes part and it costs no tokens.
 * The command comes from the person's settings, but the script behind it may have been changed by a role, so it runs in the
 * same confinement as the project's tests (hostTests.ts). Nothing is installed anywhere.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Executor } from './exec.ts';
import { runGit } from './gitOps.ts';
import { HostTestBroker } from './hostTests.ts';
import type { LoopState } from './loopState.ts';
import { cacheDir, studioHome } from './places.ts';

export interface Product {
  at: string; commit: string; command: string; ok: boolean;
  /** The app, or the folder it was built in when no .app came out. Null when the build failed. */
  path: string | null;
  isApp: boolean;
  version: string | null;
  /** The end of what the command said. */
  log: string;
}

export const productFile = (runRoot: string) => path.join(runRoot, 'loop', 'product.json');
export function readProduct(runRoot: string): Product | null {
  try {
    const p = JSON.parse(fs.readFileSync(productFile(runRoot), 'utf8')) as Product;
    return p.path && !fs.existsSync(p.path) ? null : p; // the cache was cleared: as if never built
  } catch { return null; }
}

/** The version a run ended with: the last one the auditor judged and that was kept. */
export const buildable = (s: LoopState | null): string | null => (s?.final && s.final.reason !== 'safety' ? s.accepted?.commit ?? null : null);

/** The newest app bundle in the folder; not the ones inside another, nor those of the build's own scratch folders. */
export function findApp(dir: string, depth = 4): string | null {
  let best: { file: string; at: number } | null = null;
  const look = (d: string, left: number) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules') continue;
      const f = path.join(d, e.name);
      if (e.name.endsWith('.app')) { const at = fs.statSync(f).mtimeMs; if (!best || at > best.at) best = { file: f, at }; } else if (left > 0) look(f, left - 1);
    }
  };
  look(dir, depth);
  return (best as { file: string } | null)?.file ?? null;
}

export function appVersion(app: string): string | null {
  const plist = path.join(app, 'Contents', 'Info.plist');
  const read = (key: string): string | null => {
    try {
      const xml = fs.readFileSync(plist, 'utf8');
      const m = new RegExp(`<key>${key}</key>\\s*<string>([^<]{1,60})</string>`).exec(xml);
      return m ? m[1]! : execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim() || null;
    } catch { return null; }
  };
  const v = read('CFBundleShortVersionString'); const b = read('CFBundleVersion');
  return v ? (b && b !== v ? `${v}（ビルド ${b}）` : v) : null;
}

export interface ProductOptions { command: string; now: string; log: (l: string) => void; toolkits?: string[]; readable?: string[]; exec?: Executor; platform?: string; home?: string }

export async function buildProduct(runRoot: string, s: LoopState, o: ProductOptions): Promise<Product> {
  const commit = buildable(s);
  if (!commit) throw new Error('this run has no accepted version to build');
  const home = o.home ?? cacheDir(studioHome());
  const dir = path.join(home, 'products', path.basename(path.dirname(path.dirname(runRoot))), s.runId);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
  runGit(path.dirname(dir), ['clone', '-q', '--no-hardlinks', '--no-checkout', '--', s.config.workdir, dir]);
  runGit(dir, ['checkout', '-q', '--detach', commit]);
  runGit(dir, ['remote', 'remove', 'origin']);
  o.log(`building ${commit.slice(0, 8)}: ${o.command}`);
  const broker = new HostTestBroker({ workdir: dir, logFile: path.join(runRoot, 'vm', 'product.log'), command: o.command, toolkits: o.toolkits, readable: o.readable, ...(o.exec ? { exec: o.exec } : {}), ...(o.platform ? { platform: o.platform } : {}), home });
  let r: { code: number; out: string };
  try { r = await broker.runTests(); } catch (e) { r = { code: 1, out: (e as Error).message }; } finally { await broker.discard(); }
  const app = r.code === 0 ? findApp(dir) : null;
  const p: Product = { at: o.now, commit, command: o.command, ok: r.code === 0, path: r.code === 0 ? app ?? dir : null, isApp: !!app, version: app ? appVersion(app) : null, log: r.out.slice(-6000) };
  fs.writeFileSync(productFile(runRoot), JSON.stringify(p, null, 2) + '\n');
  o.log(p.ok ? `built: ${p.path}${p.version ? ` ${p.version}` : ''}` : `the build failed (exit ${r.code})`);
  return p;
}

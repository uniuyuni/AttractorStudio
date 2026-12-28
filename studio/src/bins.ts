/** Where the AI CLIs are installed on this machine. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { modelInfo } from './models.ts';

/** CLIs installed as node scripts need `node`: the one running the studio is added last, so it changes nothing else. */
export function pathWithNode(envPath = process.env.PATH ?? ''): string {
  const node = path.dirname(process.execPath);
  return envPath.split(path.delimiter).includes(node) ? envPath : [envPath, node].filter(Boolean).join(path.delimiter);
}

/** The full path of a CLI: `STUDIO_<ID>_BIN` if set, else the first one in PATH; null when it is not installed. */
export function findBin(id: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const own = env[`STUDIO_${id.toUpperCase()}_BIN`];
  const runs = (f: string) => { try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; } };
  if (own) return runs(own) ? own : null;
  return pathWithNode(env.PATH).split(path.delimiter).filter((d) => path.isAbsolute(d)).map((d) => path.join(d, id)).find(runs) ?? null;
}

/** Why the installed CLI cannot run this model, or null. Asked before a start: the check itself runs on another model. */
export function cliTooOld(id: string, model: string, bin = findBin(id)): string | null {
  const need = modelInfo(model)?.minCli;
  if (!need || !bin) return null;
  let out = '';
  try { out = execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 15_000, env: { ...process.env, PATH: pathWithNode() }, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
  const have = /\d+\.\d+\.\d+/.exec(out)?.[0];
  return have && olderThan(have, need) ? `${model} needs ${id} ${need} or later; ${have} is installed` : null;
}
export const olderThan = (have: string, need: string): boolean => {
  const [a, b] = [have, need].map((v) => v.split('.').map(Number)) as [number[], number[]];
  const i = b.findIndex((n, k) => n !== (a[k] ?? 0));
  return i >= 0 && (a[i] ?? 0) < b[i]!;
};

/** The folders a confined CLI must be able to read to start at all: its own package and node's. */
export function installDirs(bin: string): string[] {
  let file: string;
  try { file = fs.realpathSync(bin); } catch { return []; }
  const parts = file.split(path.sep);
  const nm = parts.indexOf('node_modules');
  // A scoped package's folder holds its platform packages too (@openai/codex and @openai/codex-darwin-arm64).
  const own = nm >= 0 ? parts.slice(0, nm + 2).join(path.sep) : path.dirname(file);
  const node = path.dirname(path.dirname(fs.realpathSync(process.execPath)));
  return [...new Set([own, node])].filter((d) => d.split(path.sep).filter(Boolean).length >= 2);
}

/** Where the AI CLIs are installed on this machine. */
import fs from 'node:fs';
import path from 'node:path';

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

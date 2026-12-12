import path from 'node:path';
import fs from 'node:fs';

export type Area = 'inside' | 'system' | 'outside';

/** Prefixes outside the workdir that are tool plumbing, not personal data. */
const SYSTEM_PREFIXES = [
  '/usr', '/bin', '/sbin', '/opt', '/dev', '/etc', '/System', '/Library',
  '/private/etc', '/private/tmp', '/private/var', '/var', '/tmp', '/proc',
];

export function isWithin(base: string, target: string): boolean {
  const rel = path.relative(base, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function realOrSelf(p: string): string {
  try { return fs.realpathSync(p); } catch { return p; }
}

/** Resolve `~`, `$HOME` and relative paths against workdir/home. Returns null for non-paths. */
export function resolveToken(token: string, workdir: string, home: string): string | null {
  let t = token;
  if (t === '~' || t.startsWith('~/')) t = home + t.slice(1);
  else if (t === '$HOME' || t.startsWith('$HOME/')) t = home + t.slice(5);
  else if (t === '${HOME}' || t.startsWith('${HOME}/')) t = home + t.slice(7);
  else if (t.startsWith('$') || t.startsWith('~')) return null; // other variables / ~user: cannot resolve
  return path.resolve(workdir, t);
}

export function classifyPath(resolved: string, workdir: string, home: string): Area {
  const wd = realOrSelf(workdir);
  const p = realOrSelf(resolved);
  if (isWithin(wd, p) || isWithin(workdir, resolved)) return 'inside';
  if (isWithin(home, p) || isWithin('/Users', p) || isWithin('/Volumes', p)) return 'outside';
  if (SYSTEM_PREFIXES.some((s) => isWithin(s, p))) return 'system';
  return 'outside';
}

/** Path-looking tokens in a shell command (absolute, ~, $HOME, or containing ..). Heuristic. */
export function pathTokens(command: string): string[] {
  const out: string[] = [];
  for (const raw of command.split(/[\s;|&<>()'"`=,]+/)) {
    const t = raw.replace(/:+$/, '');
    if (!t) continue;
    if (/^(\/|~|\$HOME|\$\{HOME\}|\.\.(\/|$))/.test(t) || t.includes('/../')) out.push(t);
  }
  return out;
}

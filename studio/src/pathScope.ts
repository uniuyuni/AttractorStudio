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

/** Drop here-document bodies: they are data written by the command (code, text), not paths it opens. */
function dropHeredocBodies(command: string): string {
  const out: string[] = [];
  const pending: { delim: string; tabs: boolean }[] = [];
  for (const line of command.split('\n')) {
    if (pending.length) {
      const end = pending[0]!;
      if ((end.tabs ? line.replace(/^\t+/, '') : line) === end.delim) pending.shift();
      continue;
    }
    out.push(line);
    for (const m of line.matchAll(/(?<!<)<<(?!<)(-?)\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2/g)) pending.push({ delim: m[3]!, tabs: m[1] === '-' });
  }
  return out.join('\n');
}

/**
 * Drop what the VM helper runs or types inside the VM (`.studio-vm/vm run '...'`, `.studio-vm/vm type '...'`):
 * a `~` there is the VM's home, not this Mac's. The same for text typed into the Android phone or on the virtual display. Stops at the first shell operator, so a host command after it stays.
 */
function dropVmArgs(command: string): string {
  const re = /(\.studio-vm\/vm\s+(run|type)|\.studio-android\/device\s+type|\.studio-screen\/screen\s+type)\b/g;
  let out = '';
  let from = 0;
  for (let m = re.exec(command); m; m = re.exec(command)) {
    let i = m.index + m[0].length;
    for (;;) {
      while (i < command.length && (command[i] === ' ' || command[i] === '\t')) i++;
      const c = command[i];
      if (c === undefined || /[;|&\n)]/.test(c)) break;
      if (c === "'") { const e = command.indexOf("'", i + 1); i = e < 0 ? command.length : e + 1; continue; }
      if (c === '"') {
        let e = i + 1;
        while (e < command.length && command[e] !== '"') e += command[e] === '\\' ? 2 : 1;
        i = Math.min(e + 1, command.length);
        continue;
      }
      while (i < command.length && !/[\s;|&)]/.test(command[i]!)) i++;
    }
    out += command.slice(from, m.index + m[0].length);
    from = i;
    re.lastIndex = i;
  }
  return out + command.slice(from);
}

/**
 * Path-looking tokens in a shell command (absolute, ~, $HOME, or containing ..). Heuristic. Here-document bodies
 * and what the VM helper runs inside the VM are left out: neither is a path this Mac's shell opens.
 */
export function pathTokens(command: string): string[] {
  const out: string[] = [];
  for (const raw of dropVmArgs(dropHeredocBodies(command)).split(/[\s;|&<>()'"`=,]+/)) {
    const t = raw.replace(/:+$/, '');
    if (!t) continue;
    if (/^(\/|~|\$HOME|\$\{HOME\}|\.\.(\/|$))/.test(t) || t.includes('/../')) out.push(t);
  }
  return out;
}

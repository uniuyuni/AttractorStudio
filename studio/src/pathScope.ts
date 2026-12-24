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

interface Word { text: string; quoted: boolean; /** The target of a redirect. */ file: boolean }

/** The words of each simple command, with the operator before and after it. Quotes keep a word together. */
function simpleCommands(command: string): { before: string; words: Word[]; after: string }[] {
  const out: { before: string; words: Word[]; after: string }[] = [];
  let cur: { before: string; words: Word[]; after: string } = { before: '', words: [], after: '' };
  let i = 0; let file = false;
  while (i < command.length) {
    const c = command[i]!;
    if (c === '\\' && command[i + 1] === '\n') { i += 2; continue; }
    if (c === ' ' || c === '\t') { i++; continue; }
    if (c === '<' || c === '>') { file = true; i++; continue; }
    if (/[;|&\n()]/.test(c)) {
      const op = command[i - 1] === '$' && c === '(' ? '$(' : c;
      cur.after = op; out.push(cur); cur = { before: op, words: [], after: '' }; file = false; i++; continue;
    }
    const from = i;
    while (i < command.length && !/[\s;|&<>()]/.test(command[i]!)) {
      const q = command[i]!;
      if (q === '\\') { i += 2; continue; }
      i++;
      if (q !== '"' && q !== "'") continue;
      while (i < command.length && command[i] !== q) i += q === '"' && command[i] === '\\' ? 2 : 1;
      i++;
    }
    const text = command.slice(from, i);
    cur.words.push({ text, quoted: /^['"]/.test(text), file }); file = false;
  }
  out.push(cur);
  return out;
}

/** Words that come before the command's own name. */
const LEADS = /^([A-Za-z_]\w*=.*|[{!]|then|do|else|if|while|until|time|command|env)$/s;
/** A sed or awk program that can open files or run commands itself. */
const OPENS = /(^|[\s;}\/gp\d'"])[wrWR]\s+\S|[>|]|getline|system\s*\(/;

/**
 * Drop words that a command only prints or searches for: what `echo` and `printf` say, and the pattern or program given
 * to grep, sed and awk (`sed -n '/private func a/,/func b/p' f`). They name a place without opening it. Kept: what is
 * piped or substituted into another command, redirect targets, and anything with a substitution inside.
 */
function dropMentions(command: string): string {
  return simpleCommands(command).map(({ before, words, after }) => {
    let n = 0;
    while (n < words.length && !words[n]!.file && LEADS.test(words[n]!.text)) n++;
    const name = words[n]?.text ?? '';
    const args = words.slice(n + 1);
    const runs = (w: Word) => w.file || /\$\(|`|<\(/.test(w.text);
    let drop: Word[] = [];
    if ((name === 'echo' || name === 'printf') && after !== '|' && before !== '$(' && !words.some((w) => w.text.includes('`'))) drop = args.filter((w) => !runs(w));
    else if (/^(sed|awk|gawk|grep|egrep|fgrep|rg)$/.test(name)) {
      const given = args.flatMap((w, i) => (/^(-[a-zA-Z]*e|--expression|--regexp)$/.test(w.text) && args[i + 1] ? [args[i + 1]!] : []));
      const first = args.find((w) => !w.file && !/^(-|\d+$)/.test(w.text));
      const found = given.length ? given : args.some((w) => /^(-[a-zA-Z]*f|--file)/.test(w.text)) ? [] : first ? [first] : [];
      const search = /grep|rg/.test(name);
      drop = found.filter((w) => w.quoted && !runs(w) && (search || !OPENS.test(w.text)));
    }
    return words.filter((w) => !drop.includes(w)).map((w) => w.text).join(' ');
  }).join('\n');
}

/**
 * Path-looking tokens in a shell command (absolute, ~, $HOME, or containing ..). Heuristic. Here-document bodies
 * and what the VM helper runs inside the VM are left out: neither is a path this Mac's shell opens. So are words that
 * are only printed or searched for (dropMentions).
 */
export function pathTokens(command: string): string[] {
  const out: string[] = [];
  for (const raw of dropMentions(dropVmArgs(dropHeredocBodies(command))).split(/[\s;|&<>()'"`=,]+/)) {
    const t = raw.replace(/:+$/, '');
    if (!t) continue;
    if (/^(\/|~|\$HOME|\$\{HOME\}|\.\.(\/|$))/.test(t) || t.includes('/../')) out.push(t);
  }
  return out;
}

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Shapes of common credentials. Only the pattern NAME is ever reported, never a match. */
const PATTERNS: Record<string, RegExp> = {
  'anthropic-key': /sk-ant-[A-Za-z0-9_-]{20,}/g,
  'openai-style-key': /\bsk-[A-Za-z0-9]{32,}/g,
  'aws-access-key': /\bAKIA[0-9A-Z]{16}\b/g,
  'github-token': /\b(ghp|gho|ghs|ghu)_[A-Za-z0-9]{36,}\b|github_pat_[A-Za-z0-9_]{40,}/g,
  'google-api-key': /\bAIza[0-9A-Za-z_-]{35}\b/g,
  'slack-token': /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  'private-key-block': /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
};

export interface SecretFinding {
  file: string;
  pattern: string;
  count: number;
}

const SKIP_DIRS = new Set(['node_modules', '.venv', '.pixi', '__pycache__', '.build', 'DerivedData', '.gradle']); // dependencies and build output
const MAX_BYTES = 5 * 1024 * 1024;

const fingerprint = (key: string) => createHash('sha256').update(key).digest('hex');

/** Scan text. `needles` are exact secret values to look for (never reported); `known` are fingerprints not to count. */
export function scanText(text: string, needles: string[] = [], known?: Set<string>): { pattern: string; count: number }[] {
  const hits: { pattern: string; count: number }[] = [];
  for (const [pattern, re] of Object.entries(PATTERNS)) {
    const count = (text.match(re) ?? []).filter((k) => !known?.has(fingerprint(k))).length;
    if (count) hits.push({ pattern, count });
  }
  for (const n of needles) {
    if (n.length >= 8 && text.includes(n)) hits.push({ pattern: 'exact-secret-value', count: text.split(n).length - 1 });
  }
  return hits;
}

function* walk(dir: string): Generator<string> {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isSymbolicLink()) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) yield* walk(p); }
    else if (e.isFile()) yield p;
  }
}

/** What a file held when it was last read: fingerprints of its key-shaped strings, and the exact values found in it. */
interface Seen { stamp: string; keys: { pattern: string; print: string }[]; needles: string; exact: number[] }
/**
 * Files already read by this process. Every role is followed by scans of the whole folder, and a test suite can leave
 * tens of thousands of files there. A file's ctime cannot be set back by a program, so one with the same stamp is unchanged.
 */
const seen = new Map<string, Seen>();
/** A file changed this lately could change again within the same clock tick: it is read anew next time. */
const SETTLED_MS = 2000;

/** Key-shaped strings and exact values in every text file under `root`. */
function* contents(root: string, needles: string[] = []): Generator<{ file: string; keys: Seen['keys']; exact: number[] }> {
  const wanted = fingerprint(needles.join('\0'));
  for (const file of walk(root)) {
    const st = fs.statSync(file, { bigint: true });
    if (st.size > MAX_BYTES) continue;
    const stamp = `${st.dev}:${st.ino}:${st.size}:${st.ctimeNs}`;
    const old = seen.get(file);
    if (old?.stamp === stamp && old.needles === wanted) { yield { file, ...old }; continue; }
    const buf = fs.readFileSync(file);
    const text = buf.includes(0) ? '' : buf.toString('utf8');
    const keys = Object.entries(PATTERNS).flatMap(([pattern, re]) => (text.match(re) ?? []).map((k) => ({ pattern, print: fingerprint(k) })));
    const now: Seen = { stamp, keys, needles: wanted, exact: needles.map((n) => (n.length >= 8 ? text.split(n).length - 1 : 0)) };
    if (Date.now() - Number(st.ctimeMs) > SETTLED_MS) seen.set(file, now); else seen.delete(file);
    yield { file, ...now };
  }
}

/** Fingerprints (kept in memory only) of the key-shaped strings already in the folder: a role that reads one leaks nothing new. */
export function knownKeys(root: string): Set<string> {
  const known = new Set<string>();
  for (const { keys } of contents(root)) for (const k of keys) known.add(k.print);
  return known;
}

/** What every match of PATTERNS starts with or contains: enough for git to pick the lines. */
const MARKS = ['sk-', 'AKIA', 'ghp_', 'gho_', 'ghs_', 'ghu_', 'github_pat_', 'AIza', 'xox'];

/**
 * Fingerprints (kept in memory only) of the key-shaped strings a commit holds, such as made-up keys in test data: a copy of
 * one in another file gives nothing away. Only what is committed counts: a key in an ignored file (.env) copied elsewhere is
 * a leak. The first line of a private key is the same for every key, so it never counts as known.
 */
export function committedKeys(repo: string, commit = 'HEAD'): Set<string> {
  const known = new Set<string>();
  let lines = '';
  try {
    lines = execFileSync('git', ['-c', 'core.fsmonitor=false', 'grep', '-I', '-h', '-F', '--no-color', ...MARKS.flatMap((m) => ['-e', m]), commit, '--'],
      { cwd: repo, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
  } catch { return known; } // none in it, or no git here: nothing is known, so everything counts
  for (const [pattern, re] of Object.entries(PATTERNS)) if (pattern !== 'private-key-block') for (const k of lines.match(re) ?? []) known.add(fingerprint(k));
  return known;
}

/** Scan files under `root` (text files up to 5 MB; .git included). Paths are reported relative to root. */
export function scanDir(root: string, needles: string[] = [], known?: Set<string>): SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const { file, keys, exact } of contents(root, needles)) {
    const at = path.relative(root, file);
    for (const pattern of Object.keys(PATTERNS)) {
      const count = keys.filter((k) => k.pattern === pattern && !known?.has(k.print)).length;
      if (count) findings.push({ file: at, pattern, count });
    }
    for (const count of exact) if (count) findings.push({ file: at, pattern: 'exact-secret-value', count });
  }
  return findings;
}

export function scanFile(file: string, needles: string[] = [], known?: Set<string>): SecretFinding[] {
  return scanText(fs.readFileSync(file, 'utf8'), needles, known).map((h) => ({ file: path.basename(file), ...h }));
}

/** The same text with every credential-shaped string replaced by its pattern name (for copies shown to a role). */
export function maskSecrets(text: string): string {
  let out = text;
  for (const [pattern, re] of Object.entries(PATTERNS)) out = out.replace(re, `[masked ${pattern}]`);
  return out.replace(/\b(api[_-]?key|token|secret|password|passwd)(["'=: ]+)[^\s"']{8,}/gi, '$1$2[masked]');
}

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

/** Scan text. `needles` are exact secret values to look for (never reported). */
export function scanText(text: string, needles: string[] = []): { pattern: string; count: number }[] {
  const hits: { pattern: string; count: number }[] = [];
  for (const [pattern, re] of Object.entries(PATTERNS)) {
    const count = (text.match(re) ?? []).length;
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

/** Scan files under `root` (text files up to 5 MB; .git included). Paths are reported relative to root. */
export function scanDir(root: string, needles: string[] = []): SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const file of walk(root)) {
    if (fs.statSync(file).size > MAX_BYTES) continue;
    const buf = fs.readFileSync(file);
    if (buf.includes(0)) continue; // binary
    for (const h of scanText(buf.toString('utf8'), needles)) findings.push({ file: path.relative(root, file), ...h });
  }
  return findings;
}

export function scanFile(file: string, needles: string[] = []): SecretFinding[] {
  return scanText(fs.readFileSync(file, 'utf8'), needles).map((h) => ({ file: path.basename(file), ...h }));
}

/** The same text with every credential-shaped string replaced by its pattern name (for copies shown to a role). */
export function maskSecrets(text: string): string {
  let out = text;
  for (const [pattern, re] of Object.entries(PATTERNS)) out = out.replace(re, `[masked ${pattern}]`);
  return out.replace(/\b(api[_-]?key|token|secret|password|passwd)(["'=: ]+)[^\s"']{8,}/gi, '$1$2[masked]');
}

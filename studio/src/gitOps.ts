/** git around the workdir. Run by the facilitator itself, never inside the confinement. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// No global/system config: no signing hooks, no user templates, no surprises from the user's setup.
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
const IDENT = ['-c', 'user.name=studio', '-c', 'user.email=studio@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];

function git(cwd: string, args: string[], input?: Buffer): Buffer {
  return execFileSync('git', [...IDENT, ...args], { cwd, env: GIT_ENV, input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
}
const text = (cwd: string, args: string[]) => git(cwd, args).toString('utf8').trim();

/** Files the CLI itself drops into the workdir; never part of the deliverable. */
const EXCLUDES = ['.claude/', 'audit.json', 'STATUS.md', 'STUDIO-STATUS.md', '.studio-tmp/', '.studio-vm/'];

/** Make `dir` the root of its own repository (even if it sits inside another one). */
export function ensureRepo(dir: string): void {
  if (!fs.existsSync(path.join(dir, '.git'))) git(dir, ['init', '-q', '-b', 'main']);
  const exclude = path.join(dir, '.git', 'info', 'exclude');
  fs.mkdirSync(path.dirname(exclude), { recursive: true });
  const have = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
  const missing = EXCLUDES.filter((e) => !have.split('\n').includes(e));
  if (missing.length) fs.appendFileSync(exclude, (have && !have.endsWith('\n') ? '\n' : '') + missing.join('\n') + '\n');
}

/** Commit everything (also when nothing changed, so every step has its own commit). Returns the hash. */
export function commitAll(dir: string, message: string): string {
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '--allow-empty', '-m', message]);
  return text(dir, ['rev-parse', 'HEAD']);
}

/** Put the working tree back to exactly `commit` (tracked changes and untracked files; ignored files stay). */
export function restoreTo(dir: string, commit: string): void {
  git(dir, ['reset', '-q', '--hard', commit]);
  git(dir, ['clean', '-q', '-fd']);
}

/** Files that differ between `from` and the current work tree (tracked changes and new files). */
export function changedSince(dir: string, from: string): string[] {
  const tracked = text(dir, ['diff', '--name-only', from]).split('\n');
  const fresh = text(dir, ['ls-files', '--others', '--exclude-standard']).split('\n');
  return [...new Set([...tracked, ...fresh].filter(Boolean))].sort();
}

export function isClean(dir: string): boolean {
  return text(dir, ['status', '--porcelain']) === '';
}

export function headOf(dir: string): string {
  return text(dir, ['rev-parse', 'HEAD']);
}

/** Write the files of `commit` (no .git) into `dest`, which must not exist yet or be empty. */
export function exportSnapshot(dir: string, commit: string, dest: string): void {
  if (fs.existsSync(dest) && fs.readdirSync(dest).length) throw new Error(`snapshot folder is not empty: ${dest}`);
  fs.mkdirSync(dest, { recursive: true });
  const tar = git(dir, ['archive', '--format=tar', commit]);
  execFileSync('tar', ['-x', '-C', dest], { input: tar, stdio: ['pipe', 'ignore', 'pipe'] });
}

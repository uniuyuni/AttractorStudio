/** git around the workdir. Run by the facilitator itself, never inside the confinement. */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// No global/system config: no signing hooks, no user templates, no surprises from the user's setup.
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
const IDENT = ['-c', 'user.name=studio', '-c', 'user.email=studio@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];

/**
 * The person's own ignore file (core.excludesFile in their global config) still counts in a folder they work in, so files
 * they never commit (editor folders, local notes) do not end up in the studio's commits. Only that one setting is read.
 */
let excludes: string[] | null = null;
function userExcludes(): string[] {
  if (excludes) return excludes;
  excludes = [];
  try {
    let f = execFileSync('git', ['config', '--global', '--get', 'core.excludesFile'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (f.startsWith('~/')) f = path.join(os.homedir(), f.slice(2));
    if (f && fs.existsSync(f)) excludes = ['-c', `core.excludesFile=${f}`];
  } catch { /* none set */ }
  return excludes;
}

function git(cwd: string, args: string[], input?: Buffer): Buffer {
  return execFileSync('git', [...IDENT, ...userExcludes(), ...args], { cwd, env: GIT_ENV, input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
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

/**
 * Before putting the tree back to `commit`: if the folder holds anything the studio did not commit itself (changes, new
 * files, or a HEAD that is not one of `known`), keep it under refs/studio/kept/<name> without moving any branch, so a
 * restore never loses work. Get it back with `git checkout refs/studio/kept/<name> -- .` or `git log <ref>`.
 */
export function keepBeforeRestore(dir: string, commit: string, known: string[], name: string): string | null {
  const head = headOf(dir);
  if (isClean(dir) && (head === commit || known.includes(head))) return null;
  git(dir, ['add', '-A']);
  const tree = text(dir, ['write-tree']);
  const kept = text(dir, ['commit-tree', tree, '-p', head, '-m', `studio: kept before restoring to ${commit.slice(0, 8)}`]);
  const ref = `refs/studio/kept/${name}`;
  git(dir, ['update-ref', ref, kept]);
  return ref;
}

/** The branch HEAD is on, or null when it is on none (detached). */
export function branchOf(dir: string): string | null {
  try { return text(dir, ['symbolic-ref', '-q', '--short', 'HEAD']) || null; } catch { return null; }
}

export interface GitCheck {
  /** The folder is the top of its own repository. */
  repo: boolean;
  /** The repository the folder sits in, when it is not its top (the studio would make a nested one). */
  outerTop: string | null;
  branch: string | null;
  head: string | null;
  operation: string | null;
  changed: string[];
  untracked: string[];
  secretLike: string[];
  upstream: string | null;
  behind: number | null;
  ahead: number | null;
  /** Reasons not to start at all. */
  blocking: string[];
  /** What the person must see and accept before starting. */
  confirm: string[];
  /** What is good to know (no acceptance needed). */
  info: string[];
  /** Changes whenever what the person accepted changes. */
  fingerprint: string;
}

const OPERATIONS: [string, string][] = [['MERGE_HEAD', 'マージ'], ['rebase-merge', 'rebase'], ['rebase-apply', 'rebase か am'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert'], ['BISECT_LOG', 'bisect']];
const SECRET_NAME = /(^|\/)(\.env(\..*)?|.*\.(pem|key|p12|pfx|keystore|jks)|id_(rsa|ed25519|ecdsa)(\.pub)?|.*credentials.*|.*secret.*|\.npmrc|\.netrc)$/i;

/**
 * Reads, never changes, the git state of a folder the person already works in, before the studio commits there:
 * things that make a start unsafe (an operation half done, no branch, a nested repository) and things to accept first.
 */
export function gitCheck(dir: string): GitCheck {
  const t = (args: string[]) => { try { return text(dir, args); } catch { return null; } };
  const real = fs.realpathSync(dir);
  const top = t(['rev-parse', '--show-toplevel']);
  const repo = !!top && fs.realpathSync(top) === real;
  const c: GitCheck = { repo, outerTop: top && !repo ? top : null, branch: null, head: null, operation: null, changed: [], untracked: [], secretLike: [], upstream: null, behind: null, ahead: null, blocking: [], confirm: [], info: [], fingerprint: '' };
  if (c.outerTop) c.blocking.push(`このフォルダは別のリポジトリ（${c.outerTop}）の中にあります。リポジトリの一番上のフォルダを指定してください（このままでは中に別のリポジトリを作ることになります）。`);
  if (!repo) {
    if (!c.outerTop) c.confirm.push('git のリポジトリではありません。始めると、このフォルダに git のリポジトリを作り（git init）、今の中身を最初のコミットにします。');
  } else {
    c.head = t(['rev-parse', 'HEAD']);
    c.branch = branchOf(dir);
    const gitDir = t(['rev-parse', '--absolute-git-dir']);
    if (gitDir) for (const [f, ja] of OPERATIONS) if (fs.existsSync(path.join(gitDir, f))) { c.operation = ja; break; }
    if (c.operation) c.blocking.push(`${c.operation}の途中です。終えるか取りやめてから始めてください。`);
    if (c.head && !c.branch) c.blocking.push('どのブランチにもいない状態（detached HEAD）です。studio のコミットがどのブランチにも残らないので、ブランチに切り替えてから始めてください。');
    for (const line of git(dir, ['-c', 'core.quotePath=false', 'status', '--porcelain=v1', '--untracked-files=all']).toString('utf8').split('\n').filter(Boolean)) { // not trimmed: the first column can be a space
      const name = line.slice(3).replace(/^"|"$/g, '');
      (line.startsWith('??') ? c.untracked : c.changed).push(name);
    }
    c.secretLike = c.untracked.filter((f) => SECRET_NAME.test(f));
    if (c.changed.length || c.untracked.length) c.confirm.push(`未コミットの変更 ${c.changed.length} 件と、まだ追加していないファイル ${c.untracked.length} 件があります。始めると、studio の最初のコミット（「studio: before round 1」）にまとめて入ります。分けておきたいときは、先に自分でコミットしてください。`);
    if (c.secretLike.length) c.confirm.push(`秘密らしいファイル（${c.secretLike.slice(0, 5).join('、')}${c.secretLike.length > 5 ? ' ほか' : ''}）が無視の設定（.gitignore）に入っていません。始めるとコミットに入ります（studio は push しません）。`);
    if (!c.head) c.info.push('まだコミットがありません。始めると今の中身が最初のコミットになります。');
    c.upstream = t(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
    if (c.upstream) {
      const lr = t(['rev-list', '--left-right', '--count', 'HEAD...@{u}']);
      if (lr) { const [a, b] = lr.split(/\s+/).map(Number); c.ahead = a ?? 0; c.behind = b ?? 0; }
      if (c.behind) c.confirm.push(`最後に取得した情報では、${c.upstream} より ${c.behind} 件遅れています（studio は取得も push もしません）。新しい状態で始めたいときは、先に pull してください。`);
    }
    if (c.branch) c.info.push(`studio のコミットは、今のブランチ「${c.branch}」に積まれます（新しいブランチは作りません。push もしません）。`);
  }
  c.fingerprint = createHash('sha1').update(JSON.stringify([c.repo, c.head, c.branch, c.changed, c.untracked, c.behind])).digest('hex').slice(0, 16);
  return c;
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

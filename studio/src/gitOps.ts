/** git around the workdir. Run by the facilitator itself, never inside the confinement. */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// No global/system config: no signing hooks, no user templates, no surprises from the user's setup.
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
const IDENT = ['-c', 'user.name=studio', '-c', 'user.email=studio@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];

/**
 * The person's own ignore file (core.excludesFile in their global config) still counts in a folder they work in, so files
 * they never commit (editor folders, local notes) do not end up in the studio's commits. So does Git LFS when they have it
 * set up: without its filters, large files would go into the history whole. Only these two settings are read.
 */
let excludes: string[] | null = null;
function userSettings(): string[] {
  if (excludes) return excludes;
  excludes = [];
  try {
    let f = execFileSync('git', ['config', '--global', '--get', 'core.excludesFile'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (f.startsWith('~/')) f = path.join(os.homedir(), f.slice(2));
    if (f && fs.existsSync(f)) excludes.push('-c', `core.excludesFile=${f}`);
  } catch { /* none set */ }
  try {
    if (execFileSync('git', ['config', '--global', '--get', 'filter.lfs.clean'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).includes('git-lfs')) {
      excludes.push('-c', 'filter.lfs.clean=git-lfs clean -- %f', '-c', 'filter.lfs.smudge=git-lfs smudge -- %f', '-c', 'filter.lfs.process=git-lfs filter-process', '-c', 'filter.lfs.required=true');
    }
  } catch { /* no LFS */ }
  return excludes;
}

/** git as the studio runs it: none of the person's settings, no hooks. */
export const runGit = (cwd: string, args: string[]): Buffer => git(cwd, args);
function git(cwd: string, args: string[], input?: Buffer, env: Record<string, string> = {}): Buffer {
  return execFileSync('git', [...IDENT, ...userSettings(), ...args], { cwd, env: { ...GIT_ENV, ...env }, input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
}
const text = (cwd: string, args: string[]) => git(cwd, args).toString('utf8').trim();

/** Files the CLI and the tests drop into the workdir; never part of the deliverable. */
const EXCLUDES = ['.claude/', 'audit.json', 'STATUS.md', 'STUDIO-STATUS.md', '.studio-tmp/', '.studio-vm/', '.studio-android/', '.studio-screen/', '.studio-tests/', '__pycache__/', '.pytest_cache/', '.DS_Store'];

/** Make `dir` the root of its own repository (even if it sits inside another one). */
export function ensureRepo(dir: string): void {
  if (!fs.existsSync(path.join(dir, '.git'))) git(dir, ['init', '-q', '-b', 'main']);
  excludeScratch(dir);
}

/** Our own files never count as the person's changes. Also for a run that is resumed: a newer studio may drop other ones than the one that started it. */
export function excludeScratch(dir: string): void {
  if (!fs.lstatSync(path.join(dir, '.git'), { throwIfNoEntry: false })?.isDirectory()) return;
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
 * Before putting the tree back to `commit`: keep everything that is there now (later commits, changes, new files) under
 * refs/studio/kept/<name> without moving any branch. A person may have edited the folder while a role worked, and those
 * edits are then part of the studio's own commit, so nothing is left out. Null when there is nothing to lose.
 * Get it back with `git checkout refs/studio/kept/<name> -- .` or `git log <ref>`.
 */
export function keepBeforeRestore(dir: string, commit: string, name: string): string | null {
  const head = headOf(dir);
  if (isClean(dir) && head === commit) return null;
  git(dir, ['add', '-A']);
  const tree = text(dir, ['write-tree']);
  const kept = text(dir, ['commit-tree', tree, '-p', head, '-m', `studio: kept before restoring to ${commit.slice(0, 8)}`]);
  const ref = `refs/studio/kept/${name}`;
  git(dir, ['update-ref', ref, kept]);
  return ref;
}

/** The folder as it is now, new files included, as a commit on no branch: a point to go back to. */
export function savePoint(dir: string): { head: string; tree: string } {
  git(dir, ['add', '-A']);
  const head = headOf(dir);
  return { head, tree: text(dir, ['commit-tree', text(dir, ['write-tree']), '-p', head, '-m', 'studio: before a role']) };
}

/** Back to a save point: its files in the folder, the branch where it was. */
export function restorePoint(dir: string, p: { head: string; tree: string }): void {
  restoreTo(dir, p.tree);
  git(dir, ['reset', '-q', '--soft', p.head]);
}

/** The files as they are now, new ones included, as a git tree. The folder's own index stays as it is. */
export function workTree(dir: string): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-index-'));
  try {
    const index = path.resolve(dir, text(dir, ['rev-parse', '--git-path', 'index']));
    const env = { GIT_INDEX_FILE: path.join(tmp, 'index') };
    if (fs.existsSync(index)) fs.copyFileSync(index, env.GIT_INDEX_FILE);
    git(dir, ['add', '-A'], undefined, env);
    return git(dir, ['write-tree'], undefined, env).toString('utf8').trim();
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

/** The branch HEAD is on, or null when it is on none (detached). */
export function branchOf(dir: string): string | null {
  try { return text(dir, ['symbolic-ref', '-q', '--short', 'HEAD']) || null; } catch { return null; }
}

/** A new branch at the current version, with what is uncommitted carried along. Throws when the name is taken. */
export function startBranch(dir: string, name: string): void {
  git(dir, ['checkout', '-q', '-b', name]);
}

export interface ChangeSize { files: number; added: number; removed: number }
/** How much a range of commits (`a..b`, or `a...b` for b since it left a) changes. Binary files count as files only. */
export function changeSize(dir: string, range: string): ChangeSize {
  const rows = text(dir, ['diff', '--numstat', range, '--']).split('\n').filter(Boolean).map((l) => l.split('\t'));
  const sum = (k: number) => rows.reduce((n, r) => n + (Number(r[k]) || 0), 0);
  return { files: rows.length, added: sum(0), removed: sum(1) };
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
 * `ownBranch`: a run that changes files makes its own branch, so the texts say where the commits go.
 * `copy`: such a run works in a copy of the last commit (workCopy.ts), so nothing is committed here.
 */
export function gitCheck(dir: string, ownBranch = false, copy = false): GitCheck {
  const t = (args: string[]) => { try { return text(dir, args); } catch { return null; } };
  const real = fs.realpathSync(dir);
  const top = t(['rev-parse', '--show-toplevel']);
  const repo = !!top && fs.realpathSync(top) === real;
  const c: GitCheck = { repo, outerTop: top && !repo ? top : null, branch: null, head: null, operation: null, changed: [], untracked: [], secretLike: [], upstream: null, behind: null, ahead: null, blocking: [], confirm: [], info: [], fingerprint: '' };
  if (c.outerTop) c.blocking.push(`このフォルダは別のリポジトリ（${c.outerTop}）の中にあります。リポジトリの一番上のフォルダを指定してください（このままでは中に別のリポジトリを作ることになります）。`);
  if (!repo) {
    if (copy && !c.outerTop) c.blocking.push('git のリポジトリではないので、写しを作れません。先に git init と最初のコミットをするか、「写しで作業する」のチェックを外してください。');
    else if (!c.outerTop) c.confirm.push('git のリポジトリではありません。始めると、このフォルダに git のリポジトリを作り（git init）、今の中身を最初のコミットにします。');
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
    if (copy && !c.head) c.blocking.push('まだコミットがないので、写しを作れません。今の中身をコミットするか、「写しで作業する」のチェックを外してください。');
    if (copy && (c.changed.length || c.untracked.length)) c.confirm.push(`未コミットの変更 ${c.changed.length} 件と、まだ追加していないファイル ${c.untracked.length} 件があります。写しは最後のコミットから作るので、これらは写しに入りません。入れたいときは、先に自分でコミットしてください。`);
    else if (c.changed.length || c.untracked.length) c.confirm.push(`未コミットの変更 ${c.changed.length} 件と、まだ追加していないファイル ${c.untracked.length} 件があります。コードを変える実行を始めると、${ownBranch ? '専用のブランチの' : 'studio の'}最初のコミット（「studio: before round 1」）にまとめて入ります${ownBranch ? '。元のブランチに戻ると、作業フォルダからは見えなくなります' : ''}（点検と全体レビューはコミットせず、最後のコミットの版を見ます）。分けておきたいときは、先に自分でコミットしてください。`);
    if (c.secretLike.length && !copy) c.confirm.push(`秘密らしいファイル（${c.secretLike.slice(0, 5).join('、')}${c.secretLike.length > 5 ? ' ほか' : ''}）が無視の設定（.gitignore）に入っていません。始めるとコミットに入ります（studio は push しません）。`);
    if (!c.head && !copy) c.info.push('まだコミットがありません。始めると今の中身が最初のコミットになります。');
    c.upstream = t(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
    if (c.upstream) {
      const lr = t(['rev-list', '--left-right', '--count', 'HEAD...@{u}']);
      if (lr) { const [a, b] = lr.split(/\s+/).map(Number); c.ahead = a ?? 0; c.behind = b ?? 0; }
      if (c.behind) c.confirm.push(`最後に取得した情報では、${c.upstream} より ${c.behind} 件遅れています（studio は取得も push もしません）。新しい状態で始めたいときは、先に pull してください。`);
    }
    if (c.branch && copy) c.info.push(`コードを変える実行は、「${c.branch}」の最後のコミットの写しを作り、その中の専用のブランチ（studio/<実行の名前>）で作業します。このフォルダには、実行のあとで「取り込む」を押すまで何も入りません。git が無視しているファイル（入れた部品やビルドの出力）は写しに入りません。`);
    else if (c.branch) c.info.push(ownBranch ? `コードを変える実行は、今のブランチ「${c.branch}」から専用のブランチ（studio/<実行の名前>）を作り、そこにコミットします（「${c.branch}」には積みません。push もしません）。`
      : `studio のコミットは、今のブランチ「${c.branch}」に積まれます（新しいブランチは作りません。push もしません）。`);
  }
  c.fingerprint = createHash('sha1').update(JSON.stringify([c.repo, c.head, c.branch, c.changed, c.untracked, c.behind, ...(ownBranch ? ['own'] : []), ...(copy ? ['copy'] : [])])).digest('hex').slice(0, 16);
  return c;
}

/** Files that differ between `from` and the current work tree (tracked changes and new files). */
export function changedSince(dir: string, from: string): string[] {
  const names = (args: string[]) => git(dir, args).toString('utf8').split('\0'); // -z: names as they are, not quoted
  const tracked = names(['diff', '--name-only', '-z', from]);
  const fresh = names(['ls-files', '--others', '--exclude-standard', '-z']);
  return [...new Set([...tracked, ...fresh].filter(Boolean))].sort();
}

export function isClean(dir: string): boolean {
  return text(dir, ['status', '--porcelain']) === '';
}

/** Whether `commit` is part of the current version's history. */
export function contains(dir: string, commit: string): boolean {
  try { git(dir, ['merge-base', '--is-ancestor', commit, 'HEAD']); return true; } catch { return false; }
}

export function headOf(dir: string): string {
  return text(dir, ['rev-parse', 'HEAD']);
}

/** Write the files of `commit` (no .git) into `dest`, which must not exist yet or be empty. */
export function exportSnapshot(dir: string, commit: string, dest: string): void {
  if (fs.existsSync(dest) && fs.readdirSync(dest).length) throw new Error(`snapshot folder is not empty: ${dest}`);
  fs.mkdirSync(dest, { recursive: true });
  // An index of its own, not `git archive`: that leaves out what the project marks `export-ignore`, often its tests.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-index-'));
  const env = { GIT_INDEX_FILE: path.join(tmp, 'index') };
  try {
    git(dir, ['read-tree', commit], undefined, env);
    git(dir, ['checkout-index', '-a', '-q', `--prefix=${fs.realpathSync(dest)}/`], undefined, env);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

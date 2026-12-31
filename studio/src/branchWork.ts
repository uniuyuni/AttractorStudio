/**
 * What becomes of a run's branch once the run is over: taken into the person's branch, and sent to their remote.
 * Only ever done because the person pressed the button for it. Nothing is deleted, nothing is forced.
 */
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { once } from './once.ts';
import { branchOf, changeSize, isClean, runGit, type ChangeSize } from './gitOps.ts';

export interface PushTarget {
  branch: string; head: string;
  remote: string; url: string; remoteBranch: string;
  /** The remote has no such branch yet, as far as was last fetched. */
  isNew: boolean;
  /** Commits it would send, and commits there that are not here (as last fetched). */
  ahead: number; behind: number;
  subjects: string[];
  /** A pre-push hook is set up: the studio runs no hooks, so this push belongs in the person's terminal. */
  hook: boolean;
}

export interface BranchWork {
  name: string; head: string;
  /** The branch to take it into; null when there is no other. */
  from: string | null;
  fromHead: string | null;
  /** Where the folder is now. */
  current: string | null;
  clean: boolean;
  /** Commits on the run's branch that `from` does not have, and the other way round. */
  commits: number; behind: number;
  size: ChangeSize;
  pushes: PushTarget[];
  /** The run worked in a copy (workCopy.ts) and its branch is not in the person's folder yet: how that folder is now. */
  origin?: Origin;
}

/** The folder a copy was made of, as far as taking the copy's work in goes. */
export interface Origin {
  dir: string; copy: string; branch: string;
  /** False: the folder or its branch is gone. */
  there: boolean;
  current: string | null; clean: boolean;
  /** Commits its branch got since the copy was made. */
  behind: number;
}

export function originNow(copy: string, of: { dir: string; branch: string; head: string }): Origin {
  const gone: Origin = { dir: of.dir, copy, branch: of.branch, there: false, current: null, clean: true, behind: 0 };
  try {
    const head = fs.existsSync(path.join(of.dir, '.git')) ? refHead(of.dir, `refs/heads/${of.branch}`) : null;
    if (!head) return gone;
    return { ...gone, there: true, current: branchOf(of.dir), clean: isClean(of.dir), behind: Number(git(of.dir, ['rev-list', '--count', `${of.head}..${head}`])) };
  } catch { return gone; }
}

/** As the person's own git: their settings (sign-in helper, address rewrites) count here, unlike in the studio's own commits. */
const own = (dir: string, args: string[]): string | null => once(JSON.stringify([dir, ...args]), () => {
  try { return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; }
});
const git = (dir: string, args: string[]) => runGit(dir, args).toString('utf8').trim();
const refHead = (dir: string, ref: string): string | null => once(JSON.stringify([dir, 'head', ref]), () => { try { return git(dir, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]); } catch { return null; } });
/** An address without a name or token someone put into it. */
export const plainUrl = (s: string) => s.replace(/(\w+:\/\/)[^/@\s]+@/g, '$1');

/** main or master, whichever the repository has. */
export const mainBranch = (dir: string): string | null => ['main', 'master'].find((b) => refHead(dir, `refs/heads/${b}`)) ?? null;

export function pushTarget(dir: string, branch: string): PushTarget | null {
  const head = refHead(dir, `refs/heads/${branch}`);
  if (!head) return null;
  const remotes = (own(dir, ['remote']) ?? '').split('\n').filter(Boolean);
  const set = own(dir, ['config', '--get', `branch.${branch}.remote`]);
  const follows = !!set && remotes.includes(set);
  const remote = follows ? set : remotes.includes('origin') ? 'origin' : remotes.length === 1 ? remotes[0]! : null;
  const url = remote && own(dir, ['remote', 'get-url', '--push', remote]);
  if (!remote || !url) return null;
  const remoteBranch = (follows && own(dir, ['config', '--get', `branch.${branch}.merge`])?.replace(/^refs\/heads\//, '')) || branch;
  const there = refHead(dir, `refs/remotes/${remote}/${remoteBranch}`);
  const range = there ? [`${there}..${head}`] : [head, '--not', `--remotes=${remote}`];
  const hook = own(dir, ['rev-parse', '--git-path', 'hooks/pre-push']);
  return {
    branch, head, remote, url: plainUrl(url), remoteBranch, isNew: !there,
    ahead: Number(git(dir, ['rev-list', '--count', ...range])), behind: there ? Number(git(dir, ['rev-list', '--count', `${head}..${there}`])) : 0,
    subjects: git(dir, ['log', '--format=%s', '-n', '10', ...range]).split('\n').filter(Boolean),
    hook: !!hook && fs.existsSync(path.resolve(dir, hook)),
  };
}

/** The branch as it is now; null when it is gone. */
export function branchWork(dir: string, name: string, from: string | null, of?: { dir: string; branch: string; head: string }): BranchWork | null {
  try {
    const head = refHead(dir, `refs/heads/${name}`);
    if (!head) return null;
    const into = from && from !== name ? from : null;
    const fromHead = into ? refHead(dir, `refs/heads/${into}`) : null;
    const [behind, commits] = fromHead ? git(dir, ['rev-list', '--left-right', '--count', `${fromHead}...${head}`]).split(/\s+/).map(Number) : [0, 0];
    return {
      name, head, from: fromHead ? into : null, fromHead, current: branchOf(dir), clean: isClean(dir), commits: commits!, behind: behind!,
      size: fromHead ? changeSize(dir, `${fromHead}...${head}`) : { files: 0, added: 0, removed: 0 },
      pushes: [fromHead ? into! : null, name].flatMap((b) => { const t = b && pushTarget(dir, b); return t && (t.ahead || t.isNew) ? [t] : []; }),
      ...(of ? { origin: originNow(dir, of) } : {}),
    };
  } catch { return null; }
}

/** Puts the folder on the branch the run came from. An ignored file that the other branch tracks is never overwritten: git refuses instead. */
export function goBack(dir: string, b: BranchWork): void {
  if (!b.from) throw new Error('戻る先のブランチが見つかりません');
  if (!b.clean) throw new Error('作業フォルダに未コミットの変更があります。コミットするか、元に戻してからもう一度押してください');
  if (b.current !== b.name && b.current !== b.from) throw new Error(`作業フォルダは、いま別のブランチ（${b.current ?? 'なし'}）にいます。「${b.name}」か「${b.from}」に切り替えてからもう一度押してください`);
  if (b.current !== b.from) git(dir, ['checkout', '-q', '--no-overwrite-ignore', b.from, '--']);
}

export interface Taken {
  into: string; name: string;
  /** The run's branch as it was taken in. */
  head: string;
  before: string; after: string; how: 'forward' | 'merge' | 'squash';
}

/** Takes the run's branch into `from`, which the folder is then on. When the two do not fit together, everything is as before. */
export function takeIn(dir: string, b: BranchWork, o: { squash?: boolean; message: string }): Taken {
  if (!b.from || !b.commits) throw new Error('取り込むコミットがありません');
  goBack(dir, b);
  const before = git(dir, ['rev-parse', 'HEAD']);
  const how = o.squash ? 'squash' : b.behind ? 'merge' : 'forward';
  // A commit on the person's branch carries their name when git knows it.
  const who = (['name', 'email'] as const).flatMap((k) => { const v = own(dir, ['config', '--get', `user.${k}`]); return v ? ['-c', `user.${k}=${v}`] : []; });
  try {
    if (how === 'squash') {
      git(dir, ['merge', '-q', '--squash', '--no-overwrite-ignore', b.head]);
      git(dir, [...who, 'commit', '-q', '-m', o.message]);
    } else git(dir, [...who, 'merge', '-q', ...(how === 'forward' ? ['--ff-only'] : ['--no-ff', '-m', o.message]), '--no-overwrite-ignore', b.head]);
  } catch (e) {
    const clash = git(dir, ['diff', '--name-only', '--diff-filter=U']).split('\n').filter(Boolean);
    git(dir, ['reset', '-q', '--hard', before]); // the folder was clean before
    if (b.current && b.current !== b.from) git(dir, ['checkout', '-q', '--no-overwrite-ignore', b.current, '--']);
    if (clash.length) throw new Error(`「${b.from}」の変更とぶつかるため、取り込まずに元へ戻しました。ぶつかったファイル: ${clash.slice(0, 5).join('、')}${clash.length > 5 ? ' ほか' : ''}`);
    throw new Error(`取り込めなかったので、元へ戻しました: ${String((e as { stderr?: Buffer }).stderr ?? (e as Error).message).trim().split('\n').pop()}`);
  }
  return { into: b.from, name: b.name, head: b.head, before, after: git(dir, ['rev-parse', 'HEAD']), how };
}

/** Sends exactly the commit the person was shown. Never forced, no tags, no hooks. Resolves to git's own answer. */
export function push(dir: string, t: PushTarget): Promise<string> {
  if (t.hook) return Promise.reject(new Error(`push の前に動く設定（pre-push フック）があるので、ここからは送れません。ターミナルで git push ${t.remote} ${t.branch}:${t.remoteBranch} を実行してください`));
  const args = ['-c', 'core.hooksPath=/dev/null', 'push', '--no-follow-tags', '--recurse-submodules=no', t.remote, `${t.head}:refs/heads/${t.remoteBranch}`];
  return new Promise((resolve, reject) => {
    const child = execFile('git', args, { cwd: dir, timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } }, (err, out, said) => {
      const text = plainUrl(`${said}\n${out}`).trim();
      if (!err) return resolve(text);
      const why = err.killed ? '2分待っても終わりませんでした（サインインの確認を待っているのかもしれません）。'
        : /non-fast-forward|fetch first/.test(text) ? 'リモートに、手元に無いコミットがあります。先に git pull で取り込んでください。'
          : /could not read Username|Permission denied|Authentication failed|terminal prompts disabled/i.test(text) ? 'リモートにサインインできませんでした。ターミナルで一度 git push が通ることを確かめてください。' : '';
      reject(new Error(`push できませんでした。${why}\ngit の答え: ${text.slice(-600)}`));
    });
    child.stdin?.end();
  });
}

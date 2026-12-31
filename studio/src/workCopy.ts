/**
 * A run that works in a copy of the person's folder, not in the folder itself: the folder stays as it is while the
 * roles work, and takes the result in only when the person says so (serve.ts, with branchWork.ts).
 *
 * The copy is a clone of the last commit of the branch the folder is on, with no way back to the folder (no remote).
 * It is not a cache: until its branch was taken in, it is the only place the run's commits are.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { branchWork, takeIn, type BranchWork, type Taken } from './branchWork.ts';
import { branchOf, headOf, isClean, runGit } from './gitOps.ts';
import { homeOf } from './places.ts';

/** The folder a run's copy was made of, and where that folder was then. */
export interface CopyOf { dir: string; branch: string; head: string }

/** `<home>/copies/<project>/<run id>`: beside the records, never inside a folder that is cleared. */
export function copyDirFor(runsRoot: string, runId: string): string {
  const name = path.basename(runsRoot);
  const own = homeOf(runsRoot) === path.dirname(path.dirname(runsRoot)) ? name : `${name}-${createHash('sha256').update(path.resolve(runsRoot)).digest('hex').slice(0, 8)}`;
  return path.join(homeOf(runsRoot), 'copies', own, runId);
}

/** Why no copy of `source` can be made now; null when one can. Reads only. */
export function copyProblem(source: string): string | null {
  if (!fs.lstatSync(path.join(source, '.git'), { throwIfNoEntry: false })) return '写しで作業するには、このフォルダが git のリポジトリの一番上である必要があります。先に git init と最初のコミットをしてください';
  try { headOf(source); } catch { return '写しで作業するには、コミットが1つ以上要ります。先に今の中身をコミットしてください'; }
  if (!branchOf(source)) return 'どのブランチにもいない状態（detached HEAD）では、写しを作れません。ブランチに切り替えてください';
  return null;
}

/** Clones the last commit of `source`'s branch into `dest` (new or empty). Changes nothing in `source`. */
export function makeCopy(source: string, dest: string): { of: CopyOf; left: number } {
  const bad = copyProblem(source);
  if (bad) throw new Error(bad);
  const of: CopyOf = { dir: source, branch: branchOf(source)!, head: headOf(source) };
  if (fs.existsSync(dest) && fs.readdirSync(dest).length) throw new Error(`写しを置く場所が空ではありません: ${dest}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
  fs.rmSync(dest, { recursive: true, force: true }); // empty (checked): git clone wants to make it
  try {
    runGit(path.dirname(dest), ['clone', '-q', '--no-local', '--no-hardlinks', '--single-branch', '--branch', of.branch, '--', source, dest]);
    runGit(dest, ['remote', 'remove', 'origin']);
    if (headOf(dest) !== of.head) throw new Error('the copy is not at the commit the folder was on');
  } catch (e) {
    fs.rmSync(dest, { recursive: true, force: true }); // never half a copy
    throw new Error(`写しを作れませんでした: ${String((e as { stderr?: Buffer }).stderr ?? (e as Error).message).trim().split('\n').pop()}`);
  }
  const left = isClean(source) ? 0 : runGit(source, ['status', '--porcelain']).toString('utf8').split('\n').filter(Boolean).length;
  return { of, left };
}

/**
 * Brings the run's branch from the copy into the folder's repository, as a branch of the same name. The folder's own
 * branches and files stay as they are; an existing branch of that name only moves forward.
 */
export function bringBranch(copy: string, of: CopyOf, branch: string): void {
  if (!fs.existsSync(path.join(of.dir, '.git'))) throw new Error(`元のフォルダが見つからないか、git のリポジトリではなくなっています: ${of.dir}`);
  if (branchOf(of.dir) === branch) throw new Error(`元のフォルダが、いま「${branch}」にいます。別のブランチに切り替えてからもう一度押してください`);
  try { runGit(of.dir, ['fetch', '-q', '--no-tags', '--no-recurse-submodules', '--', copy, `refs/heads/${branch}:refs/heads/${branch}`]); } catch (e) {
    throw new Error(`写しの変更を元のフォルダへ運べませんでした: ${String((e as { stderr?: Buffer }).stderr ?? (e as Error).message).trim().split('\n').pop()}`);
  }
}

/**
 * The person's folder takes in what a run made in its copy: the branch `shown` (as the person saw it in the copy) comes
 * over, then the folder's own branch takes it in as it would a branch of its own (branchWork.ts). When the two do not
 * fit together, the folder is as before, with the run's branch beside its own.
 */
export function takeFromCopy(copy: string, of: CopyOf, shown: BranchWork, o: { squash?: boolean; message: string }): Taken {
  if (!shown.commits) throw new Error('取り込むコミットがありません');
  if (fs.existsSync(path.join(of.dir, '.git')) && !isClean(of.dir)) throw new Error('元のフォルダに未コミットの変更があります。コミットするか、元に戻してからもう一度押してください');
  bringBranch(copy, of, shown.name);
  const there = branchWork(of.dir, shown.name, of.branch);
  if (!there?.from) throw new Error(`元のフォルダに、取り込む先のブランチ「${of.branch}」が見つかりません`);
  if (there.head !== shown.head) throw new Error('表示した後に写しのブランチが変わりました。画面を新しくして、もう一度確かめてください');
  if (!there.commits) throw new Error(`この変更は、もう「${of.branch}」に入っています`);
  return takeIn(of.dir, there, o);
}

/**
 * Where a run works, decided when the CLI starts it: a run that goes on is in the copy it began in; a new one makes its
 * copy (`inCopy`) or joins the copy of an earlier run (`sameAs`, the groups of a fix chain); else the folder itself.
 * `fresh`: the copy was made now, and is the caller's to remove if the run never begins.
 */
export function runFolder(o: {
  folder: string; runsRoot: string; runId: string; inCopy: boolean;
  begun?: { workdir: string; copyOf?: CopyOf };
  sameAs?: { id: string; config?: { workdir: string; copyOf?: CopyOf } };
}): { workdir: string; copyOf?: CopyOf; fresh: string | null; left: number } {
  if (o.begun) return { workdir: o.begun.copyOf ? o.begun.workdir : o.folder, fresh: null, left: 0 };
  if (o.sameAs) {
    const first = o.sameAs.config;
    if (!first?.copyOf || fs.realpathSync(first.workdir) !== fs.realpathSync(o.folder)) throw new Error(`the run ${o.sameAs.id} did not work in this copy`);
    return { workdir: o.folder, copyOf: first.copyOf, fresh: null, left: 0 };
  }
  if (!o.inCopy) return { workdir: o.folder, fresh: null, left: 0 };
  const dest = copyDirFor(o.runsRoot, o.runId);
  const made = makeCopy(o.folder, dest);
  const workdir = fs.realpathSync(dest);
  return { workdir, copyOf: made.of, fresh: workdir, left: made.left };
}

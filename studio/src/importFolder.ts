/**
 * Bringing an existing folder into the studio: the person names a folder on this Mac, the studio copies it to
 * <root>/<name> and registers it as a project for existing code (no spec of its own; inspect, fix, refactor...).
 * The original is only read, never changed, and the copy has no link back to it:
 *   - a git repository is cloned with its history, then its remote is removed (a role's push has nowhere to go);
 *     what is not committed in the original is not copied, and the person is told so;
 *   - any other folder is copied without the usual caches and build output, then committed once.
 * Runs by the studio itself (the person's choice of folder is the permission); no role reads the original.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { commitAll, ensureRepo } from './gitOps.ts';
import { checkOptions, chooseWorkdir, inputsDir, NAME_RE, projectFile, runsRootFor, type Project, type ProjectOptions } from './projects.ts';

const run = promisify(execFile);
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
const git = (cwd: string, args: string[]) => run('git', args, { cwd, env: GIT_ENV, maxBuffer: 64 * 1024 * 1024 });

/** Caches and build output that are not copied from a folder without git (they are rebuilt). */
export const SKIP_DIRS = ['node_modules', '.build', '.venv', 'venv', '.pixi', 'DerivedData', '__pycache__', '.gradle', '.tox', '.mypy_cache', '.pytest_cache', '.next', '.cache', '.studio-tmp', '.studio-vm', '.studio-screen', '.studio-tests', '.studio-android'];
export const MAX_IMPORT_BYTES = 2 * 1024 ** 3;

export interface ImportInput { name: string; source: string; request?: string; options?: Partial<ProjectOptions>; /** Where the copy goes (new or empty); absent = <root>/<name>. */ folder?: string; title?: string; /** The person's conventions for this project. */ rules?: string; /** Work in the folder itself, no copy. */ inPlace?: boolean }
export interface ImportResult { project: Project; mode: 'git' | 'copy' | 'inPlace'; notes: string[] }
export interface ImportSource { path: string; git: boolean; uncommitted: number; bytes: number | null; tooBig: boolean }

/** The folder must exist, be a real folder, and not be the home folder, a whole volume, or the studio's own projects. */
export function checkSource(source: string, root: string, home = os.homedir()): string {
  if (typeof source !== 'string' || !path.isAbsolute(source)) throw new Error('フォルダは絶対パスで書いてください');
  let real: string;
  try { real = fs.realpathSync(source); } catch { throw new Error(`そのフォルダはありません: ${source}`); }
  if (!fs.statSync(real).isDirectory()) throw new Error(`フォルダではありません: ${source}`);
  const h = fs.realpathSync(home);
  if (real === h || !path.relative(real, h).startsWith('..') || real.split(path.sep).filter(Boolean).length < 3) throw new Error(`範囲が広すぎるフォルダです: ${real}`);
  const r = fs.realpathSync(root);
  if (real === r || !path.relative(r, real).startsWith('..') || !path.relative(real, r).startsWith('..')) throw new Error('studio のプロジェクトの中のフォルダは取り込めません');
  return real;
}

/** Size of what a plain copy would take, stopping early past the limit. */
function sizeOf(dir: string, limit: number): number {
  let total = 0;
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (total > limit) return;
      if (e.isDirectory()) { if (!SKIP_DIRS.includes(e.name)) walk(path.join(d, e.name)); } else if (e.isFile()) total += fs.statSync(path.join(d, e.name)).size;
    }
  };
  walk(dir);
  return total;
}

/** What the GUI shows before the person presses import. */
export async function describeSource(source: string, root: string): Promise<ImportSource> {
  const real = checkSource(source, root);
  const isGit = fs.existsSync(path.join(real, '.git'));
  let uncommitted = 0;
  if (isGit) uncommitted = (await git(real, ['status', '--porcelain'])).stdout.split('\n').filter(Boolean).length;
  const bytes = isGit ? null : sizeOf(real, MAX_IMPORT_BYTES);
  return { path: real, git: isGit, uncommitted, bytes, tooBig: bytes !== null && bytes > MAX_IMPORT_BYTES };
}

export async function importFolder(root: string, input: ImportInput, now = new Date().toISOString()): Promise<ImportResult> {
  if (typeof input.name !== 'string' || !NAME_RE.test(input.name)) throw new Error('名前は、英小文字・数字・ハイフンで40文字までにしてください');
  const options = checkOptions({ ...input.options, playbook: 'inspect' });
  const src = await describeSource(input.source, root);
  const title = input.title?.trim();
  const named = title && title !== input.name ? { title: title.slice(0, 60) } : {};
  const write = (project: Project, mode: string) => {
    fs.mkdirSync(inputsDir(project.runsRoot), { recursive: true });
    fs.writeFileSync(path.join(inputsDir(project.runsRoot), 'source.json'), JSON.stringify({ source: src.path, mode, importedAt: now }, null, 2) + '\n');
    const request = input.request?.trim() || '全体を読み、実際に起きる重要な不具合を根拠つきで探してください。コードは変えません。';
    fs.writeFileSync(path.join(inputsDir(project.runsRoot), 'request.md'), request + '\n');
    if (input.rules?.trim()) fs.writeFileSync(path.join(inputsDir(project.runsRoot), 'rules.md'), input.rules.trim() + '\n');
    fs.writeFileSync(projectFile(project.runsRoot), JSON.stringify(project, null, 2) + '\n');
  };
  if (input.inPlace) {
    // No copy and no change now: runs commit in this folder, after the git check the person sees before each start.
    const runsRoot = runsRootFor(root, input.name);
    if (fs.existsSync(runsRoot)) throw new Error(`同じ名前のプロジェクトがもうあります: ${runsRoot}`);
    const { workdir } = chooseWorkdir(root, input.name, src.path);
    const project: Project = { schema: 1, name: input.name, ...named, inPlace: true, createdAt: now, workdir, runsRoot, options };
    write(project, 'inPlace');
    return { project, mode: 'inPlace', notes: ['写さずに、このフォルダで直接作業します。実行の前に git の状態を確かめます。'] };
  }
  if (src.tooBig) throw new Error(`キャッシュを除いても ${MAX_IMPORT_BYTES / 1024 ** 3} GB を超えています。小さい範囲を選んでください`);
  const runsRoot = runsRootFor(root, input.name);
  if (fs.existsSync(runsRoot)) throw new Error(`同じ名前のプロジェクトがもうあります: ${runsRoot}`);
  const { workdir } = chooseWorkdir(root, input.name, input.folder, { emptyOnly: true });
  if (!path.relative(src.path, workdir).startsWith('..') || !path.relative(workdir, src.path).startsWith('..')) throw new Error('写しは、元のフォルダの中や、元のフォルダを含む場所には置けません');
  if (fs.existsSync(workdir)) fs.rmdirSync(workdir); // empty (checked): git clone and cp want to create it
  const notes: string[] = [];
  try {
    if (src.git) {
      await run('git', ['clone', '-q', '--no-local', '--no-hardlinks', '--', src.path, workdir], { env: GIT_ENV, maxBuffer: 64 * 1024 * 1024 });
      await git(workdir, ['remote', 'remove', 'origin']);
      if (src.uncommitted) notes.push(`元のフォルダの未コミットの変更 ${src.uncommitted} 件は写していません（最後のコミットの状態を写しました）`);
    } else {
      await fs.promises.cp(src.path, workdir, { recursive: true, verbatimSymlinks: true, filter: (f) => !SKIP_DIRS.includes(path.basename(f)) || f === src.path });
      ensureRepo(workdir);
      commitAll(workdir, `studio: imported from ${path.basename(src.path)}`);
      notes.push(`キャッシュやビルドの出力（${SKIP_DIRS.slice(0, 5).join(', ')} など）は写していません`);
    }
  } catch (e) {
    fs.rmSync(workdir, { recursive: true, force: true }); // a half copy is never left behind as if it were the project
    throw new Error(`フォルダを写せませんでした: ${(e as Error).message.split('\n')[0]}`);
  }
  ensureRepo(workdir);
  const project: Project = { schema: 1, name: input.name, ...named, createdAt: now, workdir, runsRoot, options };
  write(project, src.git ? 'git' : 'copy');
  return { project, mode: src.git ? 'git' : 'copy', notes };
}

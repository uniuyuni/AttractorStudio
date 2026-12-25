/**
 * Files the person keeps for themselves: what a role changes there never becomes part of the work. Before every commit
 * of a run the studio puts them back to how they were when the run began, keeps the role's change as a patch for the
 * person to read, and tells the next roles. Nothing here depends on a role doing as it is told.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGit } from './gitOps.ts';
import { globMatches } from './rules.ts';

/** What a run put back. `patch`: the change that was not taken, in the run folder (`git apply` takes it). */
export interface Held { round: number; attempt: number; at: string; files: string[]; patch: string }

const plain = (s: string) => s.normalize('NFC').toLowerCase(); // a Mac takes both spellings for the same file
/** One entry against one file: a path or pattern from the top of the work folder, or a bare name at any depth. A folder stands for all in it. */
export function isProtected(entries: string[], file: string): boolean {
  const f = plain(file);
  return entries.some((e) => {
    const g = plain(e).replace(/^\.?\//, '').replace(/\/+$/, '');
    return globMatches(g, f) || globMatches(g.includes('/') ? `${g}/**` : `**/${g}/**`, f);
  });
}

/** The person's list, cleaned. Throws in Japanese. */
export function checkProtect(list: unknown): string[] {
  if (!Array.isArray(list) || list.length > 200 || !list.every((e) => typeof e === 'string' && e.length <= 300 && !/[\0\r\n]/.test(e))) throw new Error('守るファイルは、1行に1つ、200行までで書いてください');
  const out = [...new Set((list as string[]).map((e) => e.trim()).filter(Boolean))];
  for (const e of out) {
    if (path.isAbsolute(e) || e.startsWith('~') || e.split('/').includes('..')) throw new Error(`守るファイルは、作業フォルダからの相対の場所で書いてください: ${e}`);
    if (!/[^*?./\s]/.test(e)) throw new Error(`守るファイルに全部のファイルは指定できません（役が何も変えられなくなります）: ${e}`);
  }
  return out;
}

const names = (b: Buffer) => b.toString('utf8').split('\0').filter(Boolean);

/** Entries no file in the folder fits: most likely a typing error, and then nothing is protected. */
export function unmatched(workdir: string, entries: string[]): string[] {
  let files: string[];
  try { files = names(runGit(workdir, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])); } catch { return []; }
  return entries.filter((e) => !files.some((f) => isProtected([e], f)));
}

/** Puts the protected files back to `base`, new ones away. Null when none was touched. Staged, for the commit that follows. */
export function putBack(workdir: string, base: string, entries: string[]): { files: string[]; patch: Buffer } | null {
  if (!entries.length) return null;
  const touched = () => names(runGit(workdir, ['diff', '--cached', '--name-only', '--no-renames', '-z', base, '--'])).filter((f) => isProtected(entries, f));
  runGit(workdir, ['add', '-A']);
  const files = touched();
  if (!files.length) return null;
  const patch = runGit(workdir, ['--literal-pathspecs', 'diff', '--cached', '--binary', '--no-renames', '--no-ext-diff', '--no-textconv', base, '--', ...files]);
  runGit(workdir, ['--literal-pathspecs', 'restore', `--source=${base}`, '--staged', '--worktree', '--', ...files]);
  runGit(workdir, ['add', '-A']);
  const left = touched();
  if (left.length) throw new Error(`protected files could not be put back: ${left.slice(0, 5).join(', ')}`);
  return { files, patch };
}

const listed = (files: string[]) => files.slice(0, 40).map((f) => `- \`${f}\``).join('\n') + (files.length > 40 ? `\n- and ${files.length - 40} more` : '');

/** For the roles that write. */
export function protectNote(entries: string[], held: Held[]): string {
  if (!entries.length) return '';
  const tried = [...new Set(held.flatMap((h) => h.files))];
  return `\n\n## Protected files\nThe person keeps these files for themselves (paths and patterns from the top of the work folder):\n${listed(entries)}\n`
    + 'Do not change, delete or add files there: the studio puts them back before every commit, so work that depends on such a change does not hold. Do the task without it. If it cannot be done without it, leave that part and say in your report which file needs which change, and why; the person decides. Do not ask for leave to change them: an answer does not lift this.'
    + (tried.length ? `\nAlready changed in this run and put back:\n${listed(tried)}` : '');
}

/** For the auditor. */
export function protectAuditNote(entries: string[], held: Held[]): string {
  if (!entries.length) return '';
  const tried = [...new Set(held.flatMap((h) => h.files))];
  return `\n\n## Protected files\nThe person keeps these files for themselves; the studio puts them back to the starting version before every commit:\n${listed(entries)}\n`
    + (tried.length ? `Roles of this run changed these, and the studio put them back, so the version you see does not have those changes:\n${listed(tried)}\n` : '')
    + 'Judge the version you see. Report it as a finding when the work gets around a protected file (a copy of it used instead, a switch that passes it by).';
}

// ---- the studio working on itself ----

const STUDIO_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The folder holds the studio that is running now, lies in it, or contains it. */
export function isRunningStudio(dir: string, studio = STUDIO_DIR): boolean {
  const real = (d: string) => { try { return fs.realpathSync(d); } catch { return path.resolve(d); } };
  const inside = (a: string, b: string) => { const r = path.relative(a, b); return r !== '..' && !r.startsWith('../') && !path.isAbsolute(r); };
  return inside(real(dir), real(studio)) || inside(real(studio), real(dir));
}
export const RUNNING_STUDIO = 'いま動いている studio 自身のフォルダでは、役に作業させられません（実行の途中で、自分の動きが変わってしまうためです）。「写して登録する」で、写しを使ってください';

/** What keeps the roles in and judges them: protected from the start in a copy of the studio. The person can change the list. */
export const STUDIO_GUARDS: readonly string[] = [
  'studio/rules/fixed.md', 'studio/rules/fixed.ja.md', 'studio/native/', 'studio/config/', 'studio/catalog/',
  'studio/prompts/auditor.md', 'studio/prompts/verifier.md', 'studio/prompts/lens-code-review.md', 'studio/prompts/visibility.json',
  // the walls and their proof
  ...['adapter', 'adapters', 'android', 'broker', 'exec', 'gateway', 'hostTests', 'launch', 'outsideOps', 'pathScope', 'preflight', 'protect', 'run', 'safeFs', 'screen', 'screenApp', 'secrets', 'skillScan', 'toolkits', 'vm']
    .map((f) => (f === 'adapters' ? 'studio/src/adapters/' : `studio/src/${f}.ts`)),
  // the verdict, and what a run may do with the person's folder
  ...['audit', 'branchWork', 'cli', 'criteria', 'gitOps', 'judge', 'loop', 'loopDeps', 'recheck', 'record', 'visibility'].map((f) => `studio/src/${f}.ts`),
  // the tests that hold the above
  ...['adapter', 'android', 'audit', 'hostTests', 'judge', 'outside', 'ownBranch', 'protect', 'recheck', 'robust', 'run', 'screen', 'screenApp', 'secrets-record', 'skillScan', 'toolkits', 'vendors', 'visibility', 'vm'].map((f) => `studio/test/${f}.test.ts`),
];

/** The list a project's runs get: the person's, or for a copy of the studio they have not decided on, its guards. */
export function protectedFiles(p: { workdir: string; options: { protect?: string[] } }): string[] {
  if (p.options.protect) return p.options.protect;
  return ['src/preflight.ts', 'rules/fixed.md'].every((f) => fs.existsSync(path.join(p.workdir, 'studio', f))) ? [...STUDIO_GUARDS] : [];
}

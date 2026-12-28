/**
 * What both ends of a cloud run share: how the work folder and the records travel. All of it goes through one private git
 * repository of the person's, with the sign-in their git already has:
 *   job/<id>    from the Mac: this studio, the project's records and settings, the work folder as a git bundle
 *   state/<id>  from the cloud, one commit that is replaced: the run's records, and the commits made there
 *   stop/<id>   from the Mac: stop
 * The cloud machine uses the same absolute paths as the Mac, so no record has to be rewritten on the way.
 */
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { branchOf, runGit, workTree } from './gitOps.ts';

export interface CloudJob {
  schema: 1;
  id: string;
  /** The studio's arguments, as they would be started here. */
  args: string[];
  home: string;
  studioDir: string;
  project: string;
  /** The folder whose note says that this is at work: a run, or the fixes of a review (relative to the project's records). */
  lock: string;
  /** Runs there were when it was sent; of these, only `runs` can change. */
  known: string[];
  runs: string[];
  workdir: string;
  /** The person's command that prepares the folder (npm ci). */
  setup?: string;
  /** The version of Claude Code. */
  claude: string;
  sent: WorkState;
  sentAt: string;
}

/** The work folder at one moment. */
export interface WorkState { branch: string; head: string | null; /** Its files, uncommitted ones too, as a git tree. */ tree: string; /** The same as a commit, to carry it. */ carrier: string; refs: Record<string, string> }

export interface CloudStatus {
  phase: 'running' | 'again' | 'ended';
  at: string;
  /** Folders (like CloudJob.lock) with a run at work in them. */
  live: string[];
  work?: WorkState;
  /** Why it could not start or go on. */
  problem?: string;
}

const RECORDS = 'projects';
export const META = '.cloud';
export const MAX_FILE = 90 * 1024 * 1024; // GitHub refuses files over 100 MB
const PART = 45 * 1024 * 1024;
/** Notes about processes, and what only this Mac's screen uses: never taken from the other side. */
const OWN = new Set(['running.json', 'gui.json', 'chain-gui.json', 'press.json', 'stop.json', 'product.gui.json', 'cloud', '.git']);

/** Asynchronous git with the person's own sign-in, for the exchange repository. */
export const gitAsync = (cwd: string, args: string[], env: Record<string, string> = {}, input?: string): Promise<string> => new Promise((resolve, reject) => {
  const c = execFile('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.quotePath=false', '-c', 'gc.auto=0', '-c', 'user.name=studio', '-c', 'user.email=studio@localhost', '-c', 'commit.gpgsign=false', ...args],
    { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env }, maxBuffer: 256 * 1024 * 1024 },
    (e, out, err) => (e ? reject(new Error((err || e.message).trim().split('\n').slice(-6).join('\n'))) : resolve(out.trim())));
  c.stdin!.on('error', () => undefined);
  c.stdin!.end(input ?? '');
});

/** Every file below `dir` that may travel, relative to `base`. Links are left out: they could point anywhere. */
export function filesBelow(dir: string, base: string, skip: (rel: string) => boolean = () => false): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const f = path.join(dir, e.name); const rel = path.relative(base, f);
    if (OWN.has(e.name) || skip(rel)) return [];
    return e.isDirectory() ? filesBelow(f, base, skip) : e.isFile() ? [rel] : [];
  });
}

/** The records the cloud may have changed: the job's own runs and any run it started. */
export function cloudRecords(job: CloudJob): string[] {
  const p = path.join(job.home, RECORDS, job.project);
  const runs = path.join(p, 'runs');
  const mine = fs.existsSync(runs) ? fs.readdirSync(runs).filter((id) => job.runs.includes(id) || !job.known.includes(id)) : [];
  const learned = path.join(p, 'project', 'instincts.json');
  const console_ = consoleOf(job);
  return [...mine.flatMap((id) => filesBelow(path.join(runs, id), job.home)).filter((f) => path.join(job.home, f) !== console_), ...(fs.existsSync(learned) ? [path.relative(job.home, learned)] : [])];
}
/** The log the follower on the Mac writes itself. */
export const consoleOf = (job: CloudJob) => path.join(job.home, RECORDS, job.project, job.lock.endsWith(path.join('loop', 'fix')) ? path.join(job.lock, 'chain.log') : path.join(job.lock, 'console.log'));
const mayReceive = (job: CloudJob, rel: string): boolean => {
  const base = path.join(RECORDS, job.project);
  if (rel === path.join(base, 'project', 'instincts.json')) return true;
  const parts = path.relative(path.join(base, 'runs'), rel).split(path.sep);
  return parts[0] !== '..' && parts.length > 1 && (job.runs.includes(parts[0]!) || !job.known.includes(parts[0]!)) && !parts.some((x) => OWN.has(x)) && path.join(job.home, rel) !== consoleOf(job);
};

/** Puts the records of a state commit into place. Only files that changed since `before`, and only where a run may write. */
export async function receiveRecords(git: string, job: CloudJob, commit: string, before: string | null): Promise<void> {
  const changed = before
    ? (await gitAsync(git, ['diff', '--raw', '--no-renames', '--no-abbrev', '--diff-filter=AM', '-z', before, commit])).split('\0').reduce<string[][]>((l, x, i) => { if (i % 2 === 0) l.push([x]); else l.at(-1)!.push(x); return l; }, []).filter((x) => x[1]).map(([m, f]) => [m!.split(' ')[1]!, f!])
    : (await gitAsync(git, ['ls-tree', '-r', '-z', commit])).split('\0').filter(Boolean).map((l) => [l.split(' ')[0]!, l.slice(l.indexOf('\t') + 1)]);
  const take = changed.filter(([mode, f]) => mode!.startsWith('100') && mayReceive(job, f!)).map(([, f]) => f!);
  if (!take.length) return;
  const tmp = fs.mkdtempSync(path.join(git, 'in-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(tmp, 'index') };
    await gitAsync(git, ['read-tree', commit], env);
    await gitAsync(git, [`--work-tree=${tmp}`, 'checkout-index', '-q', '-z', '--stdin', `--prefix=${tmp}/f/`], env, take.join('\0') + '\0');
    for (const f of take) {
      const to = path.join(job.home, f);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.renameSync(path.join(tmp, 'f', f), to); // whole files only: the page may be reading
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

export async function readMeta(git: string, commit: string, name: string): Promise<string | null> {
  try { return await gitAsync(git, ['cat-file', 'blob', `${commit}:${META}/${name}`]); } catch { return null; }
}

// ---- the work folder ----

const refsOf = (dir: string): Record<string, string> => Object.fromEntries(runGit(dir, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/']).toString('utf8').trim().split('\n').filter(Boolean).map((l) => l.split(' ') as [string, string]));

/** The folder as it is now. Leaves its branch, index and files alone. */
export function workState(dir: string): WorkState {
  const branch = branchOf(dir);
  if (!branch) throw new Error('作業フォルダが、どのブランチにもいない状態です。ブランチに切り替えてから始めてください');
  const refs = refsOf(dir);
  const head = refs[`refs/heads/${branch}`] ?? null;
  const tree = workTree(dir);
  const carrier = runGit(dir, ['commit-tree', tree, ...(head ? ['-p', head] : []), '-m', 'studio: the folder as it was']).toString('utf8').trim();
  return { branch, head, tree, carrier, refs };
}
const carry = (id: string, end: 'sent' | 'back') => `refs/studio/${end}/${id}`;

/** Writes the branches and the folder's files as a bundle, cut into parts GitHub takes. Commits in `had` stay out. */
export function packWork(dir: string, id: string, end: 'sent' | 'back', w: WorkState, outDir: string, had: string[] = []): string[] {
  const ref = carry(id, end); const whole = path.join(outDir, 'work.bundle');
  runGit(dir, ['update-ref', ref, w.carrier]);
  try {
    runGit(dir, ['bundle', 'create', '-q', whole, ref, '--branches', ...(end === 'back' ? ['--glob=refs/studio/kept/*'] : []), ...(had.length ? ['--not', ...had] : [])]);
  } finally { runGit(dir, ['update-ref', '-d', ref]); }
  const parts: string[] = []; const fd = fs.openSync(whole, 'r'); const buf = Buffer.alloc(PART);
  try { for (let n; (n = fs.readSync(fd, buf, 0, PART, null)) > 0;) { const f = path.join(outDir, `work.${String(parts.length).padStart(3, '0')}`); fs.writeFileSync(f, buf.subarray(0, n)); parts.push(f); } } finally { fs.closeSync(fd); }
  fs.rmSync(whole);
  return parts;
}
export function joinParts(parts: string[], file: string): void {
  fs.writeFileSync(file, '');
  for (const p of parts) fs.appendFileSync(file, fs.readFileSync(p));
}

/** Makes the work folder on the cloud machine, just as it was sent. */
export function unpackWork(dir: string, id: string, bundle: string, w: WorkState): void {
  fs.mkdirSync(dir, { recursive: true });
  runGit(dir, ['init', '-q', '-b', w.branch]);
  runGit(dir, ['fetch', '-q', '--update-head-ok', bundle, '+refs/heads/*:refs/heads/*', `+${carry(id, 'sent')}:${carry(id, 'sent')}`]);
  runGit(dir, ['read-tree', '--reset', '-u', w.carrier]);
  runGit(dir, w.head ? ['reset', '-q'] : ['read-tree', '--empty']);
}

/** Is the folder still as it was then? */
export const sameWork = (dir: string, w: WorkState): boolean => {
  try { const now = refsOf(dir); return branchOf(dir) === w.branch && (now[`refs/heads/${w.branch}`] ?? null) === w.head && workTree(dir) === w.tree; } catch { return false; }
};

/**
 * Brings the work folder from `from` to `to`. Every commit is fetched in any case (refs/studio/cloud/<id>/…); the folder
 * and the branches move only when nobody has changed them since. Returns why it did not, or null.
 */
export function takeWork(dir: string, id: string, bundle: string, from: WorkState, to: WorkState): string | null {
  runGit(dir, ['fetch', '-q', bundle, `+refs/heads/*:refs/studio/cloud/${id}/*`, '+refs/studio/kept/*:refs/studio/kept/*', `+${carry(id, 'back')}:${carry(id, 'back')}`]);
  if (sameWork(dir, to)) return null; // taken already
  if (!sameWork(dir, from)) return '作業フォルダが、クラウドに送ったあとに変わっています';
  const now = refsOf(dir);
  const moved = Object.entries(to.refs).filter(([r, sha]) => now[r] !== sha);
  const other = moved.find(([r]) => now[r] !== from.refs[r]);
  if (other) return `ブランチ「${other[0].replace('refs/heads/', '')}」が、クラウドに送ったあとに変わっています`;
  runGit(dir, ['read-tree', from.carrier]); // files that were not committed are known to git from here on, so they can be replaced
  runGit(dir, ['read-tree', '--reset', '-u', to.carrier]);
  for (const [r, sha] of moved) runGit(dir, ['update-ref', r, sha]);
  runGit(dir, ['symbolic-ref', 'HEAD', `refs/heads/${to.branch}`]);
  runGit(dir, to.head ? ['reset', '-q'] : ['read-tree', '--empty']);
  return null;
}
export const dropCarriers = (dir: string, id: string): void => {
  for (const r of runGit(dir, ['for-each-ref', '--format=%(refname)', `refs/studio/cloud/${id}/`, carry(id, 'back'), carry(id, 'sent')]).toString('utf8').split('\n').filter(Boolean)) runGit(dir, ['update-ref', '-d', r]);
};

export const claudeVersion = (bin: string, env: NodeJS.ProcessEnv): string | null => { try { return /\d+\.\d+\.\d+/.exec(execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 15_000, env, stdio: ['ignore', 'pipe', 'ignore'] }))?.[0] ?? null; } catch { return null; } };

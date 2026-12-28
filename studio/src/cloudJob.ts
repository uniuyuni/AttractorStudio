/**
 * The cloud machine's side of a cloud run (cloud/studio.yml): unpack what the Mac sent, run the studio on it just as the
 * Mac would, and keep the state branch up to date, so that nothing but the last seconds is lost whatever happens here.
 * A machine lives six hours at most; before that the run is stopped as if the person had, and a new machine goes on.
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { runGit } from './gitOps.ts';
import { lockState } from './runLock.ts';
import { claudeVersion, cloudRecords, gitAsync, joinParts, MAX_FILE, META, packWork, readMeta, receiveRecords, takeWork, unpackWork, workState, type CloudJob, type CloudStatus, type WorkState } from './cloudWork.ts';
import { findBin, pathWithNode } from './bins.ts';
import { ledgerFile } from './ledger.ts';
import type { Project } from './projects.ts';

export const TOKEN = 'CLAUDE_CODE_OAUTH_TOKEN';
/** The step's own time, below the 355 minutes of the job, leaving room for a role to be ended and everything to be saved. */
export const WORK_MS = 325 * 60_000;
const SYNC_MS = 30_000;
/** Without news the Mac takes the machine for lost, so there is some even when nothing changed. */
const BEAT_MS = 5 * 60_000;

export interface JobDeps {
  /** Starts the studio with these arguments; its output goes to `log`. */
  start: (args: string[], log: string) => { done: Promise<void>; stop: () => void };
  /** Asks for a second machine. */
  again: () => Promise<void>;
  syncMs?: number; workMs?: number;
  log: (l: string) => void;
}

const readJob = (from: string) => JSON.parse(fs.readFileSync(path.join(from, 'job', 'job.json'), 'utf8')) as CloudJob;
/** GitHub's token for this job, given to git for its own site only and through the environment: arguments can be seen. */
function signIn(): Record<string, string> {
  const t = process.env.GH_TOKEN;
  return t ? { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${t}`).toString('base64')}` } : {};
}
const branch = (kind: 'state' | 'stop', id: string) => `refs/heads/${kind}/${id}`;
const remoteHas = async (from: string, ref: string) => (await gitAsync(from, ['ls-remote', 'origin', ref], signIn())) !== '';

/** A folder outside this user's home needs the machine's owner once; the whole machine is ours. */
function ownFolder(dir: string): void {
  try { fs.mkdirSync(dir, { recursive: true }); fs.accessSync(dir, fs.constants.W_OK); } catch {
    execFileSync('sudo', ['mkdir', '-p', dir]);
    execFileSync('sudo', ['chown', String(process.getuid!()), dir]);
  }
}

export async function unpackJob(from: string): Promise<void> {
  const job = readJob(from); const at = path.join(from, 'job');
  ownFolder(job.home); ownFolder(job.workdir);
  execFileSync('tar', ['-xzf', path.join(at, 'records.tar.gz'), '-C', job.home]);
  const bundle = path.join(from, 'in.bundle');
  joinParts(fs.readdirSync(at).filter((f) => f.startsWith('work.')).sort().map((f) => path.join(at, f)), bundle);
  unpackWork(job.workdir, job.id, bundle, job.sent);
  // The Mac's own places are not here; the run is told so through the project, which the groups of a chain of fixes read.
  const pf = path.join(job.home, 'projects', job.project, 'project.json');
  const p = JSON.parse(fs.readFileSync(pf, 'utf8')) as Project;
  p.options.allowRead = []; delete p.options.place;
  fs.writeFileSync(pf, JSON.stringify(p, null, 2) + '\n');
  // A second machine: on top of that, what the first one had done.
  if (await remoteHas(from, branch('state', job.id))) {
    await gitAsync(from, ['fetch', '-q', '--depth=1', 'origin', `+${branch('state', job.id)}:refs/studio/state`], signIn());
    await receiveRecords(from, job, 'refs/studio/state', null);
    const s = JSON.parse((await readMeta(from, 'refs/studio/state', 'status.json'))!) as CloudStatus;
    if (s.work) {
      await fetchWork(from, 'refs/studio/state', bundle);
      const why = takeWork(job.workdir, job.id, bundle, job.sent, s.work);
      if (why) throw new Error(why);
    }
    const spent = await readMeta(from, 'refs/studio/state', 'ledger.jsonl');
    if (spent) { fs.mkdirSync(path.dirname(ledgerFile(job.home)), { recursive: true }); fs.writeFileSync(ledgerFile(job.home), spent + '\n'); }
  }
  fs.rmSync(bundle, { force: true });
}

/** The bundle of a state commit, as one file. */
export async function fetchWork(git: string, commit: string, file: string): Promise<void> {
  const names = (await gitAsync(git, ['ls-tree', '--name-only', commit, `${META}/`])).split('\n').filter((f) => /\/work\.\d+$/.test(f)).sort();
  const tmp = fs.mkdtempSync(path.join(path.dirname(file), 'parts-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(tmp, 'index') };
    await gitAsync(git, ['read-tree', commit], env);
    await gitAsync(git, [`--work-tree=${tmp}`, 'checkout-index', '-q', `--prefix=${tmp}/f/`, '--', ...names], env);
    joinParts(names.map((f) => path.join(tmp, 'f', f)), file);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

export function prepareJob(from: string): void {
  const job = readJob(from);
  if (!job.setup) return;
  const { GH_TOKEN: _g, [TOKEN]: _t, ...env } = process.env;
  execFileSync('bash', ['-c', job.setup], { cwd: job.workdir, env, stdio: 'inherit' });
}

/** The arguments for this machine: the studio is elsewhere, and the Mac's tool folders do not exist. */
export function argsHere(args: string[], job: CloudJob, studioDir: string, again: boolean): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--allow-read' || (again && a === '--audit-again')) { i++; continue; } // the second: asked for once, and under way
    if (again && a === '--new-settings') continue;
    out.push(a === job.studioDir || a.startsWith(job.studioDir + path.sep) ? studioDir + a.slice(job.studioDir.length) : a);
  }
  return out;
}

export async function runJob(from: string, deps: JobDeps): Promise<void> {
  const job = readJob(from); const id = job.id; const t0 = Date.now();
  const token = process.env[TOKEN] ?? '';
  const again = await remoteHas(from, branch('state', id));
  const out = path.join(from, 'out'); fs.mkdirSync(out, { recursive: true });
  const consoleFile = path.join(out, 'console.log'); fs.writeFileSync(consoleFile, again ? (await readMeta(from, 'refs/studio/state', 'console.log') ?? '') + '\n' : '');
  const records = path.join(job.home, 'projects', job.project);
  const locks = () => { const r = path.join(records, 'runs'); return (fs.existsSync(r) ? fs.readdirSync(r) : []).flatMap((x) => [path.join('runs', x), path.join('runs', x, 'loop', 'fix')]).filter((l) => lockState(path.join(records, l))?.live); };
  const index = { GIT_INDEX_FILE: path.join(out, 'index') };
  let pushed = ''; let pushedAt = 0; let packed = ''; let work: WorkState | undefined; let leaked = false;

  const sync = async (phase: CloudStatus['phase'], problem?: string): Promise<void> => {
    const last = phase !== 'running';
    const head = runGit(job.workdir, ['for-each-ref', '--format=%(objectname)', 'refs/heads/']).toString('utf8') + runGit(job.workdir, ['symbolic-ref', 'HEAD']).toString('utf8');
    if (last || head !== packed) {
      work = workState(job.workdir); packed = head;
      for (const f of fs.readdirSync(out)) if (f.startsWith('work.')) fs.rmSync(path.join(out, f));
      packWork(job.workdir, id, 'back', work, out, [...new Set([...Object.values(job.sent.refs), job.sent.carrier])]);
    }
    const files = cloudRecords(job).filter((f) => {
      const abs = path.join(job.home, f);
      if (fs.statSync(abs, { throwIfNoEntry: false }) === undefined || fs.statSync(abs).size > MAX_FILE) return false;
      if (token && fs.readFileSync(abs).includes(token)) { if (!leaked) deps.log(`kept back, it holds the sign-in: ${f}`); leaked = true; return false; }
      return true;
    });
    fs.rmSync(index.GIT_INDEX_FILE, { force: true });
    await gitAsync(from, [`--work-tree=${job.home}`, 'update-index', '--add', '-z', '--stdin'], index, files.map((f) => f + '\0').join(''));
    const meta = async (name: string, file: string) => { const sha = await gitAsync(from, ['hash-object', '-w', '--no-filters', file]); await gitAsync(from, ['update-index', '--add', '--cacheinfo', `100644,${sha},${META}/${name}`], index); };
    for (const f of fs.readdirSync(out)) if (/^work\.\d+$/.test(f) || f === 'console.log') await meta(f, path.join(out, f));
    if (fs.existsSync(ledgerFile(job.home))) await meta('ledger.jsonl', ledgerFile(job.home));
    const live = last ? [] : locks();
    const bare = `${await gitAsync(from, ['write-tree'], index)} ${live.join()}`;
    if (!last && bare === pushed && Date.now() - pushedAt < BEAT_MS) return;
    const status: CloudStatus = { phase, at: new Date().toISOString(), live, ...(work ? { work } : {}), ...(problem ? { problem } : {}) };
    fs.writeFileSync(path.join(out, 'status'), JSON.stringify(status) + '\n');
    await meta('status.json', path.join(out, 'status'));
    const commit = await gitAsync(from, ['commit-tree', await gitAsync(from, ['write-tree'], index), '-m', `studio: ${phase}`]);
    await gitAsync(from, ['push', '-q', '--force', 'origin', `${commit}:${branch('state', id)}`], signIn());
    pushed = bare; pushedAt = Date.now();
  };
  /** The last word must arrive: a network fault is tried again for a few minutes. */
  const surely = async (phase: CloudStatus['phase'], problem?: string) => {
    for (let n = 1; ; n++) try { return await sync(phase, problem); } catch (e) { if (n === 6) throw e; deps.log(`not saved yet: ${(e as Error).message}`); await new Promise((r) => setTimeout(r, Math.min(deps.syncMs ?? SYNC_MS, n * 10_000))); }
  };

  if (await remoteHas(from, branch('stop', id))) return surely('ended');
  if (!token) return surely('ended', `GitHub に ${TOKEN} が登録されていないため、始められませんでした`);
  if (!claudeVersion(findBin('claude') ?? 'claude', { ...process.env, PATH: pathWithNode() })) return surely('ended', 'クラウドの機械に Claude Code を入れられませんでした');

  const run = deps.start(argsHere(job.args, job, path.join(from, 'studio'), again), consoleFile);
  let over = false; let told: 'stop' | 'time' | null = null;
  const done = run.done.finally(() => { over = true; });
  const tell = (why: 'stop' | 'time') => { if (told) return; told = why; deps.log(why === 'stop' ? 'stopped by the person' : 'the time of this machine is up; the next one goes on'); run.stop(); };
  const cut = () => tell('stop');
  process.once('SIGTERM', cut); process.once('SIGINT', cut); // cancelled on GitHub's page
  try {
    while (!over) {
      await Promise.race([done.catch(() => undefined), new Promise((r) => setTimeout(r, deps.syncMs ?? SYNC_MS))]);
      if (over) break;
      try {
        if (!told && await remoteHas(from, branch('stop', id))) tell('stop');
        if (!told && Date.now() - t0 > (deps.workMs ?? WORK_MS)) tell('time');
        await sync('running');
      } catch (e) { deps.log(`not saved this time: ${(e as Error).message}`); }
    }
    await done;
  } finally { process.off('SIGTERM', cut); process.off('SIGINT', cut); }
  // Cast: TypeScript does not see that `tell` changes it.
  if ((told as string | null) !== 'time') return surely('ended');
  await surely('again');
  try { await deps.again(); } catch (e) { await surely('ended', `続きの機械を始められませんでした: ${(e as Error).message}`); }
}

const secretFree = (): NodeJS.ProcessEnv => { const { GH_TOKEN: _g, ...env } = process.env; return env; };
/** The real start and the real second machine. */
export const realJobDeps = (from: string): JobDeps => ({
  log: (l) => console.log(l),
  start(args, log) {
    const fd = fs.openSync(log, 'a');
    const job = readJob(from);
    const child = spawn(process.execPath, [path.join(from, 'studio', 'src', 'cli.ts'), ...args], { cwd: path.join(from, 'studio'), stdio: ['ignore', fd, fd], env: { ...secretFree(), STUDIO_HOME: job.home, STUDIO_IN_CLOUD: '1' } });
    fs.closeSync(fd);
    return { done: new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', () => resolve()); }), stop: () => { child.kill('SIGTERM'); } };
  },
  again: async () => { execFileSync('gh', ['workflow', 'run', 'studio.yml', '--ref', process.env.GITHUB_REF_NAME!], { cwd: from, stdio: 'inherit' }); },
});

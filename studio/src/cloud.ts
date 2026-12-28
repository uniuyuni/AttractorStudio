/**
 * A run in the cloud, seen from the Mac. A small process here (`studio cloud`) stands in for the run: it sends the job,
 * brings the records over as they grow, holds the run's note (so every page shows it as at work), and at the end takes the
 * commits into the work folder. The run itself does not need it: when the Mac sleeps or the process ends, the screen starts
 * another one that catches up.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { findBin, pathWithNode } from './bins.ts';
import { fetchWork } from './cloudJob.ts';
import { claudeVersion, dropCarriers, filesBelow, gitAsync, packWork, readMeta, receiveRecords, takeWork, workState, type CloudJob, type CloudStatus } from './cloudWork.ts';
import { ensureRepo, gitCheck } from './gitOps.ts';
import { ledgerFile, readLedger, upsertLedger } from './ledger.ts';
import { vendorOf } from './models.ts';
import { cacheDir, homeOf, settingsDir, writeJson } from './places.ts';
import { readProject, readState, type Project } from './projects.ts';
import { councilModels, rolesFor } from './roles.ts';
import { holdRun } from './runLock.ts';

const STUDIO_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
/** What the studio needs to run; no tests, no screen, nothing of the person's. */
const STUDIO_PARTS = ['src', 'prompts', 'catalog', 'config', 'guidance', 'rules', 'skills', 'trials', 'vendor', 'package.json'];
const WORKFLOW = '.github/workflows/studio.yml';
const POLL_MS = 15_000;
/** The cloud says something every five minutes; a new machine takes a few to start. */
const LOST_MS = 30 * 60_000;
const NOT_STARTED_MS = 8 * 60_000;

// ---- the exchange repository ----

const configFile = (home: string) => path.join(settingsDir(home), 'cloud.json');
export const cloudRepo = (home: string): string | null => { try { return (JSON.parse(fs.readFileSync(configFile(home), 'utf8')) as { repo: string }).repo || null; } catch { return null; } };
const GITHUB = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/;
/** The repository's page, or null (not on GitHub). */
export const repoPage = (repo: string | null): string | null => { const m = GITHUB.exec(repo ?? ''); return m ? `https://github.com/${m[1]}/${m[2]}` : null; };

/** Can anyone read it? Asked without any sign-in. */
function isPublic(page: string): boolean {
  try {
    execFileSync('git', ['-c', 'credential.helper=', 'ls-remote', '-q', page], { timeout: 30_000, stdio: 'ignore', env: { PATH: process.env.PATH, HOME: '/nonexistent', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true', ...(process.env.HTTPS_PROXY ? { HTTPS_PROXY: process.env.HTTPS_PROXY } : {}) } });
    return true;
  } catch { return false; }
}
function refusePublic(repo: string): void {
  const page = repoPage(repo);
  if (page && isPublic(page)) throw new Error('このリポジトリは公開されています。コードや実行の記録が誰にでも見えてしまうので、非公開（Private）のリポジトリを使ってください');
}

async function exchange(home: string, id: string, repo: string): Promise<string> {
  const dir = path.join(cacheDir(home), 'cloud', `${id}.git`);
  if (!fs.existsSync(path.join(dir, 'HEAD'))) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    await gitAsync(dir, ['init', '-q', '--bare']);
    await gitAsync(dir, ['remote', 'add', 'origin', repo]);
  }
  return dir;
}

/** The default branch holds the workflow (GitHub looks for it there to start a second machine). Whatever else is on it stays. */
async function putWorkflow(git: string): Promise<void> {
  const symref = await gitAsync(git, ['ls-remote', '--symref', 'origin', 'HEAD']);
  const branch = /^ref: refs\/heads\/(\S+)\s+HEAD/m.exec(symref)?.[1] ?? 'main';
  const has = /^[0-9a-f]{40,}\s+HEAD/m.test(symref);
  if (has) await gitAsync(git, ['fetch', '-q', '--depth=1', 'origin', `+refs/heads/${branch}:refs/studio/default`]);
  const blob = await gitAsync(git, ['hash-object', '-w', '--no-filters', path.join(STUDIO_DIR, 'cloud', 'studio.yml')]);
  const now = has ? await gitAsync(git, ['ls-tree', '--object-only', 'refs/studio/default', WORKFLOW]) : '';
  if (now === blob) return;
  const env = { GIT_INDEX_FILE: path.join(git, 'default-index') };
  await gitAsync(git, has ? ['read-tree', 'refs/studio/default'] : ['read-tree', '--empty'], env);
  await gitAsync(git, ['update-index', '--add', '--cacheinfo', `100644,${blob},${WORKFLOW}`], env);
  const commit = await gitAsync(git, ['commit-tree', await gitAsync(git, ['write-tree'], env), ...(has ? ['-p', 'refs/studio/default'] : []), '-m', 'studio: the workflow that runs a job']);
  await gitAsync(git, ['push', '-q', 'origin', `${commit}:refs/heads/${branch}`]);
}

const explainGit = (e: Error): Error => {
  const m = e.message;
  if (/workflow/.test(m) && /scope|permission/.test(m)) return new Error('GitHub へのサインインに、ワークフローを置く許可（workflow）がありません。リポジトリの URL を SSH の形（git@github.com:…）にするか、GitHub のトークンに workflow の許可を足してください');
  if (/Authentication failed|could not read Username|Permission denied|Repository not found|not found/i.test(m)) return new Error('リポジトリに入れませんでした。URL と、この Mac の git が GitHub にサインインできているかを確かめてください');
  return new Error(`GitHub とのやり取りに失敗しました: ${m}`);
};

/** The person's press: checks the repository and puts the workflow in it. An empty address switches the cloud off. */
export async function connectCloud(home: string, repo: unknown): Promise<string | null> {
  if (typeof repo !== 'string') throw new Error('リポジトリの URL を入れてください');
  const url = repo.trim();
  if (!url) { fs.rmSync(configFile(home), { force: true }); return null; }
  if (!repoPage(url)) throw new Error('GitHub のリポジトリの URL を入れてください（例: https://github.com/you/studio-cloud）');
  refusePublic(url);
  const git = await exchange(home, `connect-${randomBytes(4).toString('hex')}`, url);
  try { await putWorkflow(git); } catch (e) { throw explainGit(e as Error); } finally { fs.rmSync(git, { recursive: true, force: true }); }
  writeJson(configFile(home), { repo: url });
  return url;
}

// ---- can this project go there? ----

/** Why this project's runs cannot go to the cloud as it is set now. */
export function cloudProblems(p: Project): string[] {
  const home = homeOf(p.runsRoot); const o = p.options; const out: string[] = [];
  if (!cloudRepo(home)) out.push('クラウドで使う GitHub のリポジトリが、まだ決まっていません（「AI とモデル」の画面の「クラウド」で決めます）');
  const r = rolesFor(home, o.preset);
  const models = [o.buildModel || r.build.model, o.coderModel || r.coder?.model, o.auditModel || r.audit.model, o.auditModel || r.review?.model, ...councilModels(r.council)].filter((m): m is string => !!m);
  if (models.some((m) => vendorOf(m) !== 'anthropic' || r.billing[vendorOf(m)] !== 'subscription')) out.push('クラウドで使えるのは、いまは Claude のサブスクだけです。モデルの組み合わせを変えてください');
  if (o.toolkits.length || o.vm || o.screen || o.hostTests) out.push('Mac が要る設定（道具の組、VM、画面の確認、この Mac でのテスト）が入っています。クラウドの機械は Linux なので、まだ動かせません');
  if (fs.existsSync(path.join(p.workdir, '.gitmodules'))) out.push('git のサブモジュールを使うフォルダは、まだ送れません');
  const attrs = path.join(p.workdir, '.gitattributes');
  if (fs.existsSync(attrs) && /filter=lfs/.test(fs.readFileSync(attrs, 'utf8'))) out.push('Git LFS を使うフォルダは、まだ送れません');
  try { const s = gitCheck(p.workdir).secretLike; if (s.length) out.push(`秘密らしいファイル（${s.slice(0, 5).join('、')}）が .gitignore に入っていません。入れると送りません`); } catch { /* the folder's own check says so */ }
  return out;
}

// ---- one job ----

/** <run>/cloud/job.json: what was asked, and how far it is. Without `done` something is still to be fetched. */
export interface Follow { args: string[]; project: string; lock: string; job?: CloudJob; /** The last state commit taken over. */ seen?: string; printed?: number; at?: string; phase?: CloudStatus['phase']; problem?: string; done?: string }
const followFile = (lockDir: string) => path.join(lockDir, 'cloud', 'job.json');
export const readFollow = (lockDir: string): Follow | null => { try { return JSON.parse(fs.readFileSync(followFile(lockDir), 'utf8')) as Follow; } catch { return null; } };
const save = (lockDir: string, f: Follow) => { const to = followFile(lockDir); writeJson(to + '.tmp', f); fs.renameSync(to + '.tmp', to); };

/** Notes what is to run there; `studio cloud --run <lockDir>` does the rest. */
export function askCloud(runsRoot: string, lockDir: string, args: string[]): string[] {
  const had = readFollow(lockDir);
  if (had && !had.done) throw new Error('この実行には、クラウドからまだ取り込んでいない結果があります。先に取り込んでください');
  save(lockDir, { args, project: path.basename(runsRoot), lock: path.relative(runsRoot, lockDir) });
  return ['cloud', '--run', lockDir];
}
/** Jobs whose results are still to be fetched, by the folder that holds them. */
export function openFollows(runsRoot: string): string[] {
  const runs = path.join(runsRoot, 'runs');
  return (fs.existsSync(runs) ? fs.readdirSync(runs) : []).flatMap((id) => [path.join(runs, id), path.join(runs, id, 'loop', 'fix')]).filter((d) => { const f = readFollow(d); return !!f && !f.done; });
}

const runOf = (lock: string) => lock.split(path.sep)[1]!;
export interface CloudView { step: 'sending' | 'waiting' | 'running' | 'fetching' | 'stuck'; problem: string | null; page: string | null }
/** For the run's page; null for a run that has nothing to do with the cloud now. */
export function cloudView(runRoot: string): CloudView | null {
  const runsRoot = path.dirname(path.dirname(runRoot)); const id = path.basename(runRoot);
  for (const d of openFollows(runsRoot)) {
    const f = readFollow(d)!;
    if (runOf(f.lock) !== id && !(f.lock.endsWith(path.join('loop', 'fix')) && id.startsWith(`${runOf(f.lock)}-fix`))) continue;
    const page = repoPage(cloudRepo(homeOf(runsRoot)));
    return { step: f.problem ? 'stuck' : !f.job ? 'sending' : !f.phase ? 'waiting' : f.phase === 'ended' ? 'fetching' : 'running', problem: f.problem ?? null, page: page && `${page}/actions` };
  }
  const f = readFollow(runRoot);
  return f?.problem ? { step: 'stuck', problem: f.problem, page: null } : null;
}

/** Everything the run reads outside its work folder, relative to the studio's folder. */
function recordsToSend(home: string, project: string, runs: string[]): string[] {
  const p = path.join('projects', project); const abs = path.join(home, p);
  const top = ['project.json', 'project', 'dispatch'].flatMap((x) => { const f = path.join(abs, x); return !fs.existsSync(f) ? [] : fs.statSync(f).isDirectory() ? filesBelow(f, home) : [path.join(p, x)]; });
  const all = path.join(abs, 'runs');
  const mine = (fs.existsSync(all) ? fs.readdirSync(all) : []).flatMap((id) => (runs.includes(id) ? filesBelow(path.join(all, id), home) : [path.join(p, 'runs', id, 'loop', 'state.json')].filter((f) => fs.existsSync(path.join(home, f)))));
  const learned = path.join('data', 'instincts.json');
  return [...top, ...mine, ...filesBelow(settingsDir(home), home, (r) => r.endsWith('cloud.json')), ...(fs.existsSync(path.join(home, learned)) ? [learned] : [])];
}

export async function sendJob(lockDir: string, f: Follow, now = new Date()): Promise<CloudJob> {
  const runsRoot = lockDir.slice(0, -f.lock.length - 1); const home = homeOf(runsRoot);
  const p = readProject(runsRoot);
  if (!p) throw new Error('プロジェクトの設定が読めません');
  const bad = cloudProblems(p);
  if (bad.length) throw new Error(bad.join(' '));
  const claude = claudeVersion(findBin('claude') ?? 'claude', { ...process.env, PATH: pathWithNode() });
  if (!claude) throw new Error('この Mac の Claude Code の版が分かりませんでした');
  const repo = cloudRepo(home)!;
  refusePublic(repo);
  ensureRepo(p.workdir);
  const run = runOf(f.lock);
  const known = fs.readdirSync(path.join(runsRoot, 'runs'));
  // The fixes of a review work on runs of their own, named after it.
  const runs = known.filter((id) => id === run || (f.lock !== path.join('runs', run) && id.startsWith(`${run}-fix`)));
  const id = `${f.project}-${run}`.slice(0, 80) + `-${now.toISOString().replace(/\D/g, '').slice(2, 14)}-${randomBytes(2).toString('hex')}`;
  const sent = workState(p.workdir);
  const job: CloudJob = { schema: 1, id, args: f.args, home, studioDir: path.resolve(STUDIO_DIR), project: f.project, lock: f.lock, known, runs, workdir: p.workdir, ...(p.options.cloudSetup ? { setup: p.options.cloudSetup } : {}), claude, sent, sentAt: now.toISOString() };
  const git = await exchange(home, id, repo);
  const stage = fs.mkdtempSync(path.join(git, 'out-'));
  try {
    await putWorkflow(git);
    for (const part of STUDIO_PARTS) fs.cpSync(path.join(STUDIO_DIR, part), path.join(stage, 'studio', part), { recursive: true });
    fs.mkdirSync(path.join(stage, '.github', 'workflows'), { recursive: true });
    fs.copyFileSync(path.join(STUDIO_DIR, 'cloud', 'studio.yml'), path.join(stage, WORKFLOW));
    const at = path.join(stage, 'job'); fs.mkdirSync(at);
    const list = path.join(git, 'records.list'); fs.writeFileSync(list, recordsToSend(home, f.project, runs).join('\0'));
    execFileSync('tar', ['-czf', path.join(at, 'records.tar.gz'), '-C', home, '--null', '-T', list], { env: { ...process.env, COPYFILE_DISABLE: '1' }, stdio: ['ignore', 'ignore', 'pipe'] });
    packWork(p.workdir, id, 'sent', sent, at);
    fs.writeFileSync(path.join(at, 'job.json'), JSON.stringify(job, null, 2) + '\n');
    const env = { GIT_INDEX_FILE: path.join(git, 'job-index') };
    await gitAsync(git, [`--work-tree=${stage}`, '-c', 'core.excludesFile=/dev/null', '-c', 'core.autocrlf=false', 'add', '-A', '-f', '.'], { ...env, GIT_WORK_TREE: stage });
    const commit = await gitAsync(git, ['commit-tree', await gitAsync(git, ['write-tree'], env), '-m', `studio: ${id}`]);
    await gitAsync(git, ['push', '-q', 'origin', `${commit}:refs/heads/job/${id}`]);
  } catch (e) { fs.rmSync(git, { recursive: true, force: true }); throw explainGit(e as Error); } finally { fs.rmSync(stage, { recursive: true, force: true }); }
  return job;
}

export interface FollowDeps { /** The person has pressed stop (not merely: this process is told to end). */ stopping: () => boolean; log: (l: string) => void; pollMs?: number; now?: () => number }

/** Sends the job if that is still to be done, follows it, and takes the results. True = all is here. */
export async function followCloud(lockDir: string, d: FollowDeps): Promise<boolean> {
  const f = readFollow(lockDir);
  if (!f) throw new Error('no cloud/job.json in this run');
  if (f.done) return true;
  const runsRoot = lockDir.slice(0, -f.lock.length - 1); const home = homeOf(runsRoot);
  const now = d.now ?? Date.now;
  const held = new Map([[f.lock, holdRun(lockDir)]]);
  const letGo = (keep: string[]) => { for (const [k, go] of held) if (!keep.includes(k)) { go(); held.delete(k); } };
  const finish = (problem?: string): boolean => { if (problem) f.problem = problem; else delete f.problem; f.done = new Date(now()).toISOString(); save(lockDir, f); if (problem) d.log(`Error: ${problem}`); return !problem; };
  try {
    if (!f.job) {
      d.log('sending the run to the cloud');
      try { f.job = await sendJob(lockDir, f); } catch (e) { return finish((e as Error).message); }
      save(lockDir, f);
      d.log('sent; waiting for a machine');
    }
    const job = f.job; const repo = cloudRepo(home);
    if (!repo) { f.problem = 'クラウドのリポジトリの設定がなくなっています。設定し直すと、結果を取り込めます'; save(lockDir, f); return false; }
    const git = await exchange(home, job.id, repo);
    delete f.problem;
    const ref = 'refs/studio/state';
    let status: CloudStatus | null = null; let stopAsked = 0;
    const poll = async () => {
      if (await gitAsync(git, ['ls-remote', 'origin', `refs/heads/state/${job.id}`]) === '') return;
      await gitAsync(git, ['fetch', '-q', '--depth=1', 'origin', `+refs/heads/state/${job.id}:${ref}`]);
      const commit = await gitAsync(git, ['rev-parse', ref]);
      if (commit !== f.seen || !status) {
        const had = f.seen && await gitAsync(git, ['cat-file', '-e', `${f.seen}^{commit}`]).then(() => true, () => false);
        await receiveRecords(git, job, commit, had ? f.seen! : null);
        status = JSON.parse((await readMeta(git, commit, 'status.json'))!) as CloudStatus;
        const out = await readMeta(git, commit, 'console.log') ?? '';
        if (out.length > (f.printed ?? 0)) { d.log(out.slice(f.printed ?? 0).replace(/^\n/, '')); f.printed = out.length; }
        f.seen = commit; f.at = status.at; f.phase = status.phase; save(lockDir, f);
      }
      const live = [f.lock, ...status!.live];
      for (const l of live) if (!held.has(l) && fs.existsSync(path.join(runsRoot, l))) held.set(l, holdRun(path.join(runsRoot, l)));
      letGo(live);
    };
    let lost = '';
    for (;;) {
      let reached = false;
      try {
        await poll(); reached = true;
        if (d.stopping() && !stopAsked) {
          const empty = await gitAsync(git, ['commit-tree', await gitAsync(git, ['mktree']), '-m', 'studio: stop']);
          await gitAsync(git, ['push', '-q', '--force', 'origin', `${empty}:refs/heads/stop/${job.id}`]);
          stopAsked = now(); d.log('told the cloud to stop');
        }
      } catch (e) { d.log(`no connection just now: ${(e as Error).message.split('\n')[0]}`); }
      const s = status as CloudStatus | null; // set inside poll()
      if (s?.phase === 'ended') break;
      if (reached && now() - Date.parse(s?.at ?? job.sentAt) > LOST_MS) { lost = s ? 'クラウドの機械からの連絡が30分以上ありません。最後に届いた所まで取り込みました' : 'GitHub で機械が始まりませんでした。GitHub の Actions の画面で、無料枠の残りと、Actions が使える設定かを確かめてください'; break; }
      if (stopAsked && !s && now() - stopAsked > NOT_STARTED_MS) break;
      await new Promise((r) => setTimeout(r, d.pollMs ?? POLL_MS));
    }
    const s = status as CloudStatus | null;
    if (s?.work) {
      const bundle = path.join(git, 'back.bundle');
      await fetchWork(git, f.seen!, bundle);
      const why = takeWork(job.workdir, job.id, bundle, job.sent, s.work);
      if (why) { f.problem = `${why}。クラウドのコミットは refs/studio/cloud/${job.id}/ に取ってあります。フォルダを送ったときの状態に戻してから「もう一度取り込む」を押してください`; save(lockDir, f); d.log(`Error: ${f.problem}`); return false; }
      dropCarriers(job.workdir, job.id);
    }
    const spent = f.seen ? path.join(git, 'ledger.jsonl') : null;
    if (spent) { fs.writeFileSync(spent, await readMeta(git, f.seen!, 'ledger.jsonl') ?? ''); for (const e of readLedger(spent)) upsertLedger(e, ledgerFile(home)); }
    // Nothing of the job stays on GitHub. A lost machine must still find the word to stop.
    if (lost) await gitAsync(git, ['push', '-q', '--force', 'origin', `${await gitAsync(git, ['commit-tree', await gitAsync(git, ['mktree']), '-m', 'studio: stop'])}:refs/heads/stop/${job.id}`]).catch(() => undefined);
    for (const k of ['job', 'state', ...(lost ? [] : ['stop'])]) await gitAsync(git, ['push', '-q', 'origin', '--delete', `refs/heads/${k}/${job.id}`]).catch(() => undefined);
    fs.rmSync(git, { recursive: true, force: true });
    return finish(lost || s?.problem);
  } finally { letGo([]); }
}

/** What an unfinished run was set to that needs this Mac. */
export function needsMac(runRoot: string): boolean {
  const c = readState(runRoot)?.config;
  return !!c && (!!c.vm || !!c.screen || !!c.hostTests || !!c.toolkits?.length);
}

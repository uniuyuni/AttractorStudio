/**
 * The GUI: a local web page to watch runs, start, resume and stop them, and create projects.
 * Safety: it listens on 127.0.0.1 only, answers only to a Host of 127.0.0.1/localhost on its own port (so another site
 * cannot reach it through DNS rebinding), and every change needs the per-start token that only the served page knows
 * (sent in a custom header, which a page on another site cannot send without a CORS preflight that is never granted).
 * Runs are started detached, so they keep going when the page or this server is closed.
 */
import { cacheDir, ensureHome, projectsDir, workBase } from './places.ts';
import { describeToolkits, TOOLKITS } from './toolkits.ts';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  checkOptions, createBlank, createProject, setTitle, inputsDir, type Project, defaultOptions, updateOptions, fixArgs, guiFile, isAlive, workingOn, listProjects, loopArgs, nextRunId, readProject, readRunFile,
  readGui, readState, resumeArgs, roleEfforts, roleModels, laterRun, runBrief, runFiles, runningPid, tail, type GuiRun, type NewProject, type ProjectBrief, worksInCopy,
} from './projects.ts';
import { readLook, saveLook } from './look.ts';
import { attentionOf, payInfo } from './overview.ts';
import { modelCatalog } from './models.ts';
import { listPresets, rolesArgs, rolesFor } from './roles.ts';
import { proposalFile, requestFile, type TeamProposal } from './dispatchRun.ts';
import { loadCatalog } from './catalog.ts';
import { activityDetail, newestShot, runActivities, runActivity } from './activity.ts';
import { councilViews } from './councilView.ts';
import { recheckSafety } from './recheck.ts';
import { parseQuestions, renderAnswers, type Answer } from './questions.ts';
import { answersPath, type LoopContext } from './loop.ts';
import { claudeAdapter } from './adapters/claude.ts';
import { openRunDir } from './runDir.ts';
import { archiveProject, deleteArchive, deleteProject, listArchives, projectParts, restoreProject } from './archive.ts';
import { lockState } from './runLock.ts';
import { pressView, savePress } from './press.ts';
import { saveStop, situationOf } from './situation.ts';
import { chainAlive, chainFolder, chainGui, chainLog, chainOf, chainPid, chainView, folderProblem, groupFindings, newChain, nextIsNew, readChain, recallHead, saveChain } from './fixChain.ts';
import { askCloud, cloudProblems, cloudView, needsMac, openFollows, readFollow } from './cloud.ts';
import { chosenIn } from './fixFromInspection.ts';
import { gitCheck } from './gitOps.ts';
import { loadScenarios } from './scenarios.ts';
import { takeFromCopy, type CopyOf } from './workCopy.ts';
import { aside } from './aside.ts';
import { branchWork, goBack, mainBranch, push, takeIn, type BranchWork, type Taken } from './branchWork.ts';
import { readingOnce } from './once.ts';
import type { SkillUse } from './skillUse.ts';
import { explainRun, probeJa } from './explain.ts';
import { choose, macChooser, type Chooser } from './choose.ts';
import { protectedFiles } from './protect.ts';
import { buildable, readProduct } from './product.ts';
import { leftToCheck, runReport } from './report.ts';
import { raisable, REOPENABLE, type LoopState } from './loopState.ts';
import { builtOver, checkNextRun, isInspection, nextArgs, nextSteps, prepareNextRun, startable, takenFile } from './nextRun.ts';
import { playbook } from './catalog.ts';
import { REVIEWERS } from './review.ts';
import { askConsult, clearTalk, consultDir, consultGui, handOver, readTalk } from './consult.ts';
import { lookingUp } from './lookup.ts';
import { appendChat, chatDir, chatGui, MAX_MESSAGE, noteToRun, timeline } from './chat.ts';
import { approveDefinition, approveHistory, defineDir, defineDraft, givenDir } from './drafts.ts';
import { copyTranscripts, draftFile, historyDir, historyFile, sourceOf } from './transcripts.ts';
import { describeSource, importFolder } from './importFolder.ts';
import { setupApi } from './setupApi.ts';
import { listSkills } from './skillLibrary.ts';
import type { CliStatus } from './accounts.ts';
import type { Asker } from './usage.ts';
import { deleteLeftover, prepareCommand, RECIPES, vmLogFile } from './vmAdmin.ts';

/** A non-JSON answer (a screenshot). */
class Binary { data: Buffer; type: string; constructor(data: Buffer, type: string) { this.data = data; this.type = type; } }

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const STUDIO_DIR = path.join(HERE, '..');
const WEB_DIR = path.join(STUDIO_DIR, 'web');
const CLI = path.join(HERE, 'cli.ts');
const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Starts `studio <args>` detached, output appended to `logFile`; returns the process id. */
export type Spawner = (args: string[], logFile: string) => number;

export const realSpawner: Spawner = (args, logFile) => {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const fd = fs.openSync(logFile, 'a');
  const child = spawn(process.execPath, [...process.execArgv, CLI, ...args], { cwd: STUDIO_DIR, detached: true, stdio: ['ignore', fd, fd], env: process.env });
  fs.closeSync(fd);
  child.unref();
  if (!child.pid) throw new Error('the run could not be started');
  return child.pid;
};

export interface ServeOptions { root: string; port: number; token?: string; spawner?: Spawner; scriptSpawner?: ScriptSpawner; host?: string; /** Test seam. */ cliStatus?: () => Promise<CliStatus[]>; /** Test seam. */ askUsage?: Asker; /** Test seam. */ chooser?: Chooser }

/** Starts a script (not the studio CLI) detached, output appended to `logFile`; returns the process id. */
export type ScriptSpawner = (cmd: string, args: string[], env: Record<string, string>, logFile: string) => number;
export const realScriptSpawner: ScriptSpawner = (cmd, args, env, logFile) => {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const fd = fs.openSync(logFile, 'a');
  const child = spawn(cmd, args, { cwd: STUDIO_DIR, detached: true, stdio: ['ignore', fd, fd], env: { ...process.env, ...env } });
  fs.closeSync(fd);
  child.unref();
  if (!child.pid) throw new Error('the script could not be started');
  return child.pid;
};

/** The studio's own version (git HEAD of this checkout), to tell the person when a pull needs a restart. */
export function studioHead(): string | null {
  try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: STUDIO_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; }
}
const startedHead = studioHead();
/** How long a run's page waits for git and the logs before it is shown without them. */
const SOON_MS = 700;
let headAt = { at: 0, head: startedHead };

class HttpError extends Error { code: number; constructor(code: number, msg: string) { super(msg); this.code = code; } }
class BusyError extends HttpError {
  runId: string;
  constructor(runId: string) { super(409, `「${runId}」が動いています。終わるか止めるかしてから、もう一度試してください`); this.runId = runId; }
}

/** A toolchain folder worth offering as read-only: the environment the server itself runs from (e.g. a pixi env). */
export function suggestedAllowRead(execPath = process.execPath, home = os.homedir()): string[] {
  const env = path.dirname(path.dirname(execPath));
  const rel = path.relative(home, env);
  return rel && !rel.startsWith('..') && env.split(path.sep).filter(Boolean).length >= 4 ? [env] : [];
}

/**
 * The Node folder to offer when a project is written for Node and its roles would find none: the home folder is closed to
 * them, and that is where this Mac's Node is. Null when nothing is missing.
 */
export function missingNode(p: { workdir: string; options: { allowRead: string[] } }, o: { execPath?: string; home?: string; envPath?: string } = {}): string | null {
  const home = o.home ?? os.homedir();
  const dir = suggestedAllowRead(o.execPath, home)[0];
  if (!dir || p.options.allowRead.some((d) => dir === d || dir.startsWith(d + path.sep))) return null;
  const elsewhere = (o.envPath ?? process.env.PATH ?? '').split(path.delimiter).some((d) => path.isAbsolute(d) && !d.startsWith(home + path.sep) && fs.existsSync(path.join(d, 'node')));
  if (elsewhere) return null;
  let subs: fs.Dirent[];
  try { subs = fs.readdirSync(p.workdir, { withFileTypes: true }); } catch { return null; }
  const forNode = subs.some((e) => e.name === 'package.json' || (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules' && fs.existsSync(path.join(p.workdir, e.name, 'package.json'))));
  return forNode ? dir : null;
}

export function createServer(o: ServeOptions): { server: http.Server; token: string } {
  const token = o.token ?? randomBytes(16).toString('hex');
  const root = ensureHome(fs.realpathSync(o.root));
  const spawner = o.spawner ?? realSpawner;
  const allowedHosts = () => {
    const port = (server.address() as { port: number } | null)?.port ?? o.port;
    return [`127.0.0.1:${port}`, `localhost:${port}`];
  };

  const runningIn = (runsRoot: string) => {
    const dir = path.join(runsRoot, 'runs');
    return fs.existsSync(dir) ? fs.readdirSync(dir).find((id) => runBrief(path.join(dir, id)).status === 'running') ?? null : null;
  };
  /** Why the running run takes no note, or null when its roles read one. */
  const noNotesReason = (runsRoot: string, id: string) => {
    const state = readState(path.join(runsRoot, 'runs', id));
    // Without a state the kind of run is unknown, and a note to an inspection would reach nobody.
    if (!state) return `${id} は始まったばかりで、まだ言葉を受け取れません。少し待ってから、もう一度送ってください`;
    return isInspection(state.config.playbook) ? `${id} は点検・レビューの実行なので、途中の言葉を受け取る役がいません。「実行にも伝える」を外して送ってください` : null;
  };
  const runsRootOf = (name: unknown) => {
    if (typeof name !== 'string' || !SAFE.test(name)) throw new HttpError(400, 'プロジェクトの名前が正しくありません');
    const r = path.join(projectsDir(root), name);
    if (!fs.existsSync(r)) throw new HttpError(404, 'そのプロジェクトはありません');
    return r;
  };
  const runRootOf = (name: unknown, id: unknown) => {
    if (typeof id !== 'string' || !SAFE.test(id)) throw new HttpError(400, '実行の番号が正しくありません');
    const r = path.join(runsRootOf(name), 'runs', id);
    if (!fs.existsSync(r)) throw new HttpError(404, 'その実行はありません');
    return r;
  };
  /** The run that is being worked on in this project, or the inspection whose fixes are; null when nothing is. */
  const busy = (runsRoot: string): string | null => {
    const dir = path.join(runsRoot, 'runs');
    const ids = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    return ids.find((id) => runBrief(path.join(dir, id)).status === 'running') ?? ids.find((id) => chainAlive(path.join(dir, id))) ?? null;
  };
  const freeOrThrow = (runsRoot: string) => {
    const id = busy(runsRoot);
    if (id) throw new BusyError(id);
  };
  const dispatchGui = (runsRoot: string) => path.join(runsRoot, 'dispatch', 'gui.json');
  const dispatching = (runsRoot: string): GuiRun | null => {
    const f = dispatchGui(runsRoot);
    if (!fs.existsSync(f)) return null;
    const g = readGui(f);
    return g && isAlive(g.pid) ? g : null;
  };
  const readProposal = (runsRoot: string): TeamProposal | null => {
    try { return JSON.parse(fs.readFileSync(proposalFile(runsRoot), 'utf8')) as TeamProposal; } catch { return null; }
  };
  /** What to start: the studio itself, or its stand-in when this project's runs work in the cloud. `lockDir`: what will hold the note of being at work. */
  const placed = (lockDir: string, args: string[]): string[] => {
    const runsRoot = lockDir.slice(0, lockDir.lastIndexOf(`${path.sep}runs${path.sep}`));
    try {
      if (readFollow(lockDir) && openFollows(runsRoot).includes(lockDir)) throw new Error('クラウドの結果を、まだ取り込んでいません。先に「もう一度取り込む」を押してください');
      if (readProject(runsRoot)?.options.place !== 'cloud') { fs.rmSync(path.join(lockDir, 'cloud'), { recursive: true, force: true }); return args; }
      if (needsMac(lockDir)) throw new Error('この実行は、Mac の道具を使う設定で始めたので、クラウドでは続けられません。「動かす場所」を「この Mac」に戻すと、続けられます');
      return askCloud(runsRoot, lockDir, args);
    } catch (e) { throw new HttpError(409, (e as Error).message); }
  };
  /** Someone must fetch what the cloud has for us, also after this Mac was off. */
  const followAll = () => {
    for (const p of listProjects(root)) for (const d of openFollows(p.runsRoot)) {
      const f = readFollow(d)!;
      if (f.problem || lockState(d)?.live) continue;
      const chain = d.endsWith(path.join('loop', 'fix'));
      const reviewRoot = path.dirname(path.dirname(d));
      const log = chain ? chainLog(reviewRoot) : path.join(d, 'console.log'); const gui = chain ? chainGui(reviewRoot) : guiFile(d);
      const old = readGui(gui);
      if (old && isAlive(old.pid) && Date.now() - Date.parse(old.startedAt) < 60_000) continue; // just started
      const pid = spawner(['cloud', '--run', d], log);
      fs.writeFileSync(gui, JSON.stringify({ pid, startedAt: new Date().toISOString(), log, action: 'resume' } satisfies GuiRun, null, 2) + '\n');
    }
  };
  const launch = (runRoot: string, plain: string[], action: GuiRun['action']) => {
    const args = placed(runRoot, plain);
    fs.mkdirSync(runRoot, { recursive: true });
    const log = path.join(runRoot, 'console.log');
    const pid = spawner(args, log);
    const g: GuiRun = { pid, startedAt: new Date().toISOString(), log, action };
    fs.writeFileSync(guiFile(runRoot), JSON.stringify(g, null, 2) + '\n');
    return g;
  };

  /** A helper process the GUI started (chat, digest, define, preflight): one at a time, tracked by its gui.json. */
  const alive = (gui: string) => { const g = readGui(gui); return !!g && isAlive(g.pid); };
  const spawnTracked = (gui: string, args: string[], log: string, fresh = false): GuiRun => {
    if (alive(gui)) throw new HttpError(409, 'もう動いています');
    fs.mkdirSync(path.dirname(gui), { recursive: true });
    if (fresh) fs.rmSync(log, { force: true });
    const pid = spawner(args, log);
    const g: GuiRun = { pid, startedAt: new Date().toISOString(), log, action: 'start' };
    fs.writeFileSync(gui, JSON.stringify(g, null, 2) + '\n');
    return g;
  };
  const stopConsult = (): boolean => {
    if (!alive(consultGui(root))) return false;
    process.kill(readGui(consultGui(root))!.pid, 'SIGTERM');
    return true;
  };
  const messageText = (v: unknown): string => {
    const text = typeof v === 'string' ? v.trim() : '';
    if (!text || text.length > MAX_MESSAGE) throw new HttpError(400, `1〜${MAX_MESSAGE}文字で書いてください`);
    return text;
  };
  const defineGui = (runsRoot: string) => path.join(defineDir(runsRoot), 'gui.json');
  // A project in the person's own folder: before anything that may commit there, its git state must be safe, and what
  // needs accepting (uncommitted work, possible secrets, being behind) must have been accepted for exactly this state.
  const gitAckFile = (runsRoot: string) => path.join(inputsDir(runsRoot), 'git-ack.json');
  const inCopy = (p: Project) => worksInCopy(p.options);
  const noFolder = (p: Project) => new HttpError(409, `作業フォルダが見つかりません: ${p.workdir}`);
  const gitState = (p: Project) => { try { return gitCheck(p.workdir, p.options.ownBranch, inCopy(p)); } catch { throw noFolder(p); } };
  /**
   * The branch a finished run worked on, and the one to take it into: where the studio made it from (this run or an
   * earlier one of the project that made it), else main.
   */
  const workArgs = (runRoot: string): [string, string, string | null, CopyOf | undefined] | null => {
    const s = readState(runRoot);
    if (!s?.final || !s.branch || !s.attempts?.length) return null;
    const runs = path.dirname(runRoot);
    const from = s.fromBranch ?? fs.readdirSync(runs).map((id) => readState(path.join(runs, id))).find((x) => x?.fromBranch && x.branch === s.branch)?.fromBranch ?? mainBranch(s.config.workdir);
    // A run in a copy: its branch is in the copy until the person's folder took it in, and in that folder from then on.
    const of = s.config.copyOf;
    if (of) return fs.existsSync(takenFile(runRoot)) ? [of.dir, s.branch, of.branch, undefined] : [s.config.workdir, s.branch, from, of];
    return [s.config.workdir, s.branch, from, undefined];
  };
  const workView = (runRoot: string, w: BranchWork | null) => {
    if (!w) return null;
    let taken: Taken | null = null;
    try { taken = JSON.parse(fs.readFileSync(takenFile(runRoot), 'utf8')) as Taken; } catch { /* not taken in */ }
    // A squashed branch never looks merged to git: what was taken in is on record.
    return { ...w, taken: taken && taken.head === w.head ? { ...taken, undo: w.fromHead === taken.after } : null, checked: readState(runRoot)?.final?.kind === 'done' };
  };
  const workOf = (runRoot: string) => { const a = workArgs(runRoot); return a && workView(runRoot, branchWork(...a)); };
  /** The same for a page, without holding up the other pages while git answers. */
  const workSeen = async (runRoot: string) => { const a = workArgs(runRoot); return a && workView(runRoot, await aside('branchWork', ...a)); };
  const gitGate = (runsRoot: string) => {
    const p = readProject(runsRoot);
    if (p?.options.place === 'cloud') { const bad = cloudProblems(p); if (bad.length) throw new HttpError(409, bad.join(' ')); }
    if (!p?.inPlace) return;
    const c = gitState(p);
    if (c.blocking.length) throw new HttpError(409, `作業フォルダの git: ${c.blocking.join(' ')}`);
    if (!c.confirm.length) return;
    let ack: { fingerprint?: string } | null = null;
    try { ack = JSON.parse(fs.readFileSync(gitAckFile(runsRoot), 'utf8')); } catch { /* none */ }
    if (ack?.fingerprint !== c.fingerprint) throw new HttpError(409, '作業フォルダの git の状態を確かめてください（プロジェクトの画面の「作業フォルダの git」で「この状態で始めてよい」を押すと始められます）');
  };
  const productGui = (runRoot: string) => path.join(runRoot, 'product.gui.json');
  /** What can be opened from a finished run. `command` null = the project does not say how to build it. */
  const productView = (runRoot: string) => {
    const s = readState(runRoot);
    if (!buildable(s) || isInspection(s!.config.playbook)) return null;
    return { command: readProject(path.dirname(path.dirname(runRoot)))?.options.buildCmd ?? null, building: alive(productGui(runRoot)), built: readProduct(runRoot) };
  };
  const historyGui = (runsRoot: string) => path.join(historyDir(runsRoot), 'gui.json');
  const preflightGui = (runsRoot: string) => path.join(runsRoot, 'preflight', 'gui.json');
  /** Something of this project is at work: a run, or one of its helper roles. */
  const going = (runsRoot: string) => busy(runsRoot) !== null || [chatGui, defineGui, dispatchGui, historyGui, preflightGui].some((g) => alive(g(runsRoot)));
  const leave = async <T>(name: unknown, act: (name: string) => T | Promise<T>): Promise<T> => {
    const runsRoot = runsRootOf(name);
    if (going(runsRoot)) throw new HttpError(409, 'このプロジェクトでは、いま実行か役が動いています。終わるか止めるかしてから、もう一度試してください');
    try { return await act(path.basename(runsRoot)); } catch (e) { throw new HttpError(409, (e as Error).message); }
  };
  const vmJobsDir = () => path.join(cacheDir(root), 'vm-jobs');
  const projectVms = (): Record<string, string[]> => {
    const m: Record<string, string[]> = {};
    for (const pb of listProjects(root)) if (pb.project?.options.vm) (m[pb.project.options.vm] ??= []).push(pb.name);
    return m;
  };
  /** What the running role is doing, in its own words or from its last step. */
  const nowOf = (p: ProjectBrief): string | null => {
    const r = p.runs.find((x) => x.status === 'running');
    if (r?.active.length !== 1) return null; // several at once: their number says more than one of them would
    const root = path.join(p.runsRoot, 'runs', r.id);
    const a = runActivities(root, p.workdir, true, readState(root)?.running)[0]!.summary;
    return a.intent ?? a.now?.text ?? null;
  };
  const anyRunGoing = () => listProjects(root).some((pb) => pb.runs.some((r) => r.status === 'running'));
  const scriptSpawner = o.scriptSpawner ?? realScriptSpawner;

  /** A project's skills must still be approved, exactly as they are now, when a run starts. */
  /** The models and billing of one project, as flags. */
  const rolesOf = (runsRoot: string): string[] => { try { return rolesArgs(root, readProject(runsRoot)?.options.preset); } catch (e) { throw new HttpError(409, (e as Error).message); } };
  const payOf = (p: Project | null | undefined) => { let r; try { r = rolesFor(root, p?.options.preset); } catch { r = rolesFor(root); } return payInfo(r, p?.options); };
  /** An older run is not taken up over a later one. */
  const refuseOver = (later: string | null) => {
    if (later) throw new HttpError(409, `あとから別の実行（${later}）が同じ作業フォルダで動いたため、続けられません。新しい実行を始めてください`);
  };
  /** The same for a stopped or waiting run (nextRun.ts, builtOver). */
  const resumeGate = (runRoot: string, s: LoopState) => refuseOver(builtOver(runRoot, s));
  /** Before a start: the project's combination still exists, and its skills are still approved. */
  const startChain = (reviewRoot: string): GuiRun => {
    if (alive(chainGui(reviewRoot))) throw new HttpError(409, 'もう動いています');
    return spawnTracked(chainGui(reviewRoot), placed(path.dirname(chainLog(reviewRoot)), ['fix-chain', '--run', reviewRoot]), chainLog(reviewRoot));
  };
  /** Goes on with a stopped run; one of a chain of fixes goes on together with the groups after it. */
  const goOn = (runRoot: string, args: string[]) => {
    const c = chainOf(runRoot);
    return c ? startChain(c.reviewRoot) : launch(runRoot, args, 'resume');
  };
  /** Is this very run already going, or about to (its chain has just been started)? */
  const goingOn = (runRoot: string): boolean => {
    if (runBrief(runRoot).status === 'running') return true;
    const c = chainOf(runRoot);
    return !!c && chainAlive(c.reviewRoot) && busy(path.dirname(path.dirname(runRoot))) === path.basename(c.reviewRoot);
  };
  /** Does what the person pressed for on this run and keeps what came of it for the run's page (press.ts). */
  const pressed = <T>(runRoot: string, go: () => T): T => {
    const at = new Date().toISOString();
    try {
      if (workingOn(runRoot)) throw new HttpError(409, 'この実行は、いま後片付け（学びのまとめ）をしています。1〜2分で終わるので、そのあとでもう一度押してください');
      const out = go(); savePress(runRoot, { at }); return out;
    } catch (e) {
      if (e instanceof HttpError && e.code === 409) {
        savePress(runRoot, { at, refused: e.message, ...(e instanceof BusyError ? { other: e.runId } : {}) });
        console.log(`${new Date().toLocaleString('sv-SE')} refused: ${path.basename(runRoot)}: ${e.message}`);
      }
      throw e;
    }
  };
  /** The slow part of a run's page while it is being read, by run. A press on a project can change it, so it is then forgotten. */
  const slowOf = new Map<string, Promise<[Awaited<ReturnType<typeof workSeen>>, SkillUse, Awaited<ReturnType<typeof fixesOf>>]>>();
  /** The fixes of a finished inspection: the groups they would go in, or how far they are. */
  const fixesOf = async (runRoot: string) => {
    if (!fs.existsSync(path.join(runRoot, 'loop', 'fix-request.md'))) return null;
    const chain = chainView(runRoot);
    if (chain) {
      const workRun = chain.batches.filter((x) => x.status).at(-1)?.runId ?? chain.batches[0]!.runId; // all groups share one branch: the newest speaks for it
      return { chain, groups: null, workRun, work: chain.running ? null : await workSeen(path.join(path.dirname(runRoot), workRun)) };
    }
    try { const c = chosenIn(runRoot); return { chain: null, groups: groupFindings(c.chosen, c.verdicts).map((g) => g.map((f) => f.id)), work: null }; } catch { return null; }
  };
  const skillGate = (p: Project) => {
    rolesOf(p.runsRoot);
    const want = [...new Set([...(p.options.skills?.build ?? []), ...(p.options.skills?.audit ?? [])])];
    if (!want.length) return;
    const ok = new Set(listSkills(root).filter((s) => s.approved).map((s) => s.name));
    const bad = want.filter((n) => !ok.has(n));
    if (bad.length) throw new HttpError(409, `承認されていないか、承認の後に中身が変わったスキルがあります: ${bad.join('、')}（「スキル」の画面で確かめるか、プロジェクトの設定から外してください）`);
  };

  const api: Record<string, (q: URLSearchParams, body: any) => unknown | Promise<unknown>> = {
    ...setupApi({ root, alive, spawnTracked, scriptSpawner, runsRootOf, fail: (code, m) => new HttpError(code, m), ...(o.cliStatus ? { status: o.cliStatus } : {}), ...(o.askUsage ? { askUsage: o.askUsage } : {}) }),
    // Everything the sidebar and the overview show: how each project looks, what is running (role, model, what it is
    // doing), and what waits for the person.
    'GET /api/projects': () => {
      return {
        projects: listProjects(root).map((p) => {
          const look = readLook(p.runsRoot);
          const runs = p.runs.map((r) => ({ ...r, situation: situationOf(path.join(p.runsRoot, 'runs', r.id), r) }));
          const busy = (id?: string) => runs.some((r) => r.id === id && r.situation.tone === 'work'); // it goes on by itself: nothing for the person yet
          return {
            ...p, runs, look, attention: attentionOf(p, look).filter((a) => !busy(a.run)), pay: payOf(p.project), now: nowOf(p),
            define: alive(defineGui(p.runsRoot)) ? 'running' : fs.existsSync(path.join(defineDraft(p.runsRoot), 'spec.md')) ? 'ready' : null,
          };
        }),
      };
    },
    'POST /api/project-look': (_q, b) => {
      const runsRoot = runsRootOf(b?.project);
      try { return saveLook(runsRoot, { color: b?.color, icon: b?.icon, pinned: b?.pinned, seen: b?.seen }); } catch (e) { throw new HttpError(400, (e as Error).message); }
    },
    'GET /api/defaults': async () => {
      const roles = rolesFor(root);
      const skills = await aside('listSkills', root);
      const leads = (r: typeof roles) => ({ build: r.build.model, coder: r.coder?.model ?? null, audit: r.audit.model });
      return { workBase: workBase(root), models: modelCatalog().models.map((m) => ({ id: m.id, label: m.label, vendor: m.vendor, price: m.price })), pay: payInfo(roles), options: { ...defaultOptions(), allowRead: suggestedAllowRead(), requireCmds: ['node'] }, skills: skills.filter((s) => s.approved).map((s) => ({ name: s.name, description: s.description })), toolkits: Object.values(TOOLKITS).map((k) => ({ name: k.name, detail: describeToolkits([k.name])[0] })), roles: leads(roles), presets: listPresets(root).map((p) => ({ id: p.id, label: p.label, roles: leads(p.roles), pay: payInfo(p.roles) })) };
    },
    'GET /api/run': async (q) => {
      const runRoot = runRootOf(q.get('project'), q.get('id'));
      const slow = slowOf.get(runRoot) ?? Promise.all([workSeen(runRoot), aside('skillUse', runRoot), fixesOf(runRoot)]); // side by side with the rest
      slowOf.set(runRoot, slow);
      slow.catch(() => slowOf.delete(runRoot)); // told below, unless the rest fails first
      const g = readGui(guiFile(runRoot));
      const seen = {
        brief: runBrief(runRoot), situation: situationOf(runRoot), state: readState(runRoot), models: roleModels(readState(runRoot)), efforts: roleEfforts(readState(runRoot)), pay: payOf(readProject(runsRootOf(q.get('project')))), look: readLook(runsRootOf(q.get('project'))), files: runFiles(runRoot), project: readProject(runsRootOf(q.get('project'))),
        status: fs.existsSync(path.join(runRoot, 'STATUS.md')) ? fs.readFileSync(path.join(runRoot, 'STATUS.md'), 'utf8') : null,
        log: g ? tail(g.log) : null, stoppable: runningPid(runRoot) !== null,
        questions: (() => { const w = readState(runRoot)?.waiting; return w ? parseQuestions(w.questions) : null; })(),
        runIds: fs.readdirSync(path.dirname(runRoot)),
        report: runReport(runRoot, readState(runRoot)),
        scenarios: loadScenarios(runRoot), // for the person only: no role is ever given this answer
        chainOf: (() => { const c = chainOf(runRoot); return c ? { review: path.basename(c.reviewRoot), n: c.n, total: c.total } : null; })(),
        rules: (() => { try { return (JSON.parse(fs.readFileSync(path.join(runRoot, 'loop', 'context.json'), 'utf8')) as LoopContext).rules ?? []; } catch { return []; } })(),
        explain: explainRun(readState(runRoot), runBrief(runRoot).status, g ? tail(g.log, 60) : null, leftToCheck(runRoot, readState(runRoot))),
        product: productView(runRoot), press: pressView(runRoot), cloud: cloudView(runRoot),
      };
      // The page asks with `soon`: it shows what is known and comes back for the rest, which goes on meanwhile.
      const got = await (q.get('soon') ? Promise.race([slow, new Promise<null>((r) => { setTimeout(r, SOON_MS, null); })]) : slow);
      if (!got) return { ...seen, work: null, skills: { chosen: [], seats: [] }, fixes: null, pending: true };
      if (slowOf.get(runRoot) === slow) slowOf.delete(runRoot);
      const [work, skills, fixes] = got;
      return { ...seen, work, skills, fixes };
    },
    'GET /api/activity': (q) => {
      const runRoot = runRootOf(q.get('project'), q.get('id'));
      const s = readState(runRoot);
      const log = q.get('log');
      if (log) { // one role of the run, asked for by its stop in the row of roles
        const one = /^[\w.-]+$/.test(log) ? runActivity(runRoot, s?.config.workdir ?? null, runBrief(runRoot).status === 'running', 40, log, false) : null;
        if (!one?.log) throw new HttpError(404, 'この役の記録は残っていません');
        return { roles: [one] };
      }
      return { roles: runActivities(runRoot, s?.config.workdir ?? null, runBrief(runRoot).status === 'running', s?.running) };
    },
    'GET /api/activity-detail': (q) => {
      const runRoot = runRootOf(q.get('project'), q.get('id'));
      const d = activityDetail(runRoot, q.get('log') ?? '', q.get('ref') ?? '');
      if (!d) throw new HttpError(404, 'その記録は見つかりませんでした');
      return d;
    },
    'GET /api/council': (q) => {
      const runRoot = runRootOf(q.get('project'), q.get('id'));
      return { councils: councilViews(runRoot, readState(runRoot), runBrief(runRoot).status === 'running') };
    },
    'GET /api/shot': (q) => {
      const s = readState(runRootOf(q.get('project'), q.get('id')));
      const shot = newestShot(s?.config.workdir ?? null);
      if (!shot) throw new HttpError(404, 'まだ画面の写しがありません');
      return new Binary(fs.readFileSync(shot.file), /jpg$/i.test(shot.file) ? 'image/jpeg' : 'image/png');
    },
    'GET /api/file': (q) => {
      try { return { text: readRunFile(runRootOf(q.get('project'), q.get('id')), q.get('path') ?? '') }; } catch (e) { throw e instanceof HttpError ? e : new HttpError(400, (e as Error).message); }
    },
    'GET /api/team': (q) => {
      const runsRoot = runsRootOf(q.get('project'));
      const g = dispatching(runsRoot);
      const log = path.join(runsRoot, 'dispatch', 'console.log');
      return {
        proposal: readProposal(runsRoot), running: !!g, log: fs.existsSync(log) ? tail(log, 40) : null,
        request: fs.existsSync(requestFile(runsRoot)) ? fs.readFileSync(requestFile(runsRoot), 'utf8') : '',
        playbooks: loadCatalog().playbooks.map((p) => ({ id: p.id, name: p.name, status: p.status, summary: p.summary, builder: p.settings.builder ?? 'split', builderModel: p.settings.builderModel ?? 'build' })),
      };
    },
    'POST /api/dispatch': (_q, b) => {
      const runsRoot = runsRootOf(b?.project);
      const p = readProject(runsRoot);
      if (!p) throw new HttpError(400, 'このプロジェクトは、この画面で作ったものではないため、ここからは操作できません');
      if (busy(runsRoot) || dispatching(runsRoot)) throw new HttpError(409, 'このプロジェクトの実行か振り分け役が動いています。終わってから、もう一度試してください');
      const req = typeof b?.request === 'string' ? b.request.trim() : '';
      if (req.length > 20_000) throw new HttpError(400, '依頼が長すぎます（2万文字まで）');
      if (req) fs.writeFileSync(requestFile(runsRoot), req + '\n'); else fs.rmSync(requestFile(runsRoot), { force: true });
      fs.rmSync(proposalFile(runsRoot), { force: true });
      const cap = b?.maxCostUsd === undefined ? p.options.maxCostUsd : checkOptions({ ...p.options, maxCostUsd: b.maxCostUsd }).maxCostUsd;
      const args = ['dispatch', ...rolesOf(runsRoot), '--project', runsRoot, '--max-cost', String(cap), ...(req ? ['--request', requestFile(runsRoot)] : [])];
      const dir = path.join(runsRoot, 'dispatch');
      fs.mkdirSync(dir, { recursive: true });
      const log = path.join(dir, 'console.log');
      const pid = spawner(args, log);
      const g: GuiRun = { pid, startedAt: new Date().toISOString(), log, action: 'start' };
      fs.writeFileSync(dispatchGui(runsRoot), JSON.stringify(g, null, 2) + '\n');
      return g;
    },
    'POST /api/projects': (_q, b: NewProject) => {
      try { return createProject(root, b); } catch (e) { throw new HttpError(400, (e as Error).message); }
    },
    'POST /api/start': (_q, b) => {
      const runsRoot = runsRootOf(b?.project);
      const p = readProject(runsRoot);
      if (!p) throw new HttpError(400, 'コマンドで始めたプロジェクトです。新しい実行は始められませんが、途中の実行は再開できます');
      if (busy(runsRoot) || dispatching(runsRoot)) throw new HttpError(409, 'このプロジェクトの実行か振り分け役が動いています。終わってから、もう一度試してください');
      const cap = b?.maxCostUsd === undefined ? p.options.maxCostUsd : checkOptions({ ...p.options, maxCostUsd: b.maxCostUsd }).maxCostUsd;
      let choice;
      if (b?.useTeam === true) {
        const prop = readProposal(runsRoot);
        if (!prop?.team || prop.problems.length) throw new HttpError(409, '使える提案がありません。もう一度提案させるか、提案を使わずに始めてください');
        const now = fs.existsSync(requestFile(runsRoot)) ? fs.readFileSync(requestFile(runsRoot), 'utf8').trim() : null;
        if ((now || null) !== (prop.request || null)) throw new HttpError(409, '提案のあとに依頼が変わりました。もう一度提案させてください');
        choice = { team: prop.team, teamFile: proposalFile(runsRoot), requestFile: prop.request ? requestFile(runsRoot) : null };
      }
      gitGate(runsRoot);
      skillGate(p);
      let id: string;
      try { id = nextRunId(p, typeof b?.tag === 'string' && b.tag ? b.tag : choice?.team.playbook ?? p.options.playbook ?? 'build'); } catch (e) { throw new HttpError(400, (e as Error).message); }
      return { id, ...launch(path.join(runsRoot, 'runs', id), loopArgs(p, id, cap, choice), 'start') };
    },
    'POST /api/resume': (_q, b) => {
      const runRoot = runRootOf(b?.project, b?.id);
      const s = readState(runRoot);
      if (!s) throw new HttpError(400, '保存された状態がないため、再開できません');
      if (goingOn(runRoot)) return { already: true };
      return pressed(runRoot, () => {
        const raise = b?.maxCostUsd === undefined ? null : Number(b.maxCostUsd);
        if (raise !== null) {
          if (!raisable(s)) throw new HttpError(409, 'この実行は、上限を上げて続けることができません。新しい実行を始めてください');
          if (!(raise >= s.costUsd + 0.5 && raise <= 100)) throw new HttpError(400, `上限は、使った分（$${s.costUsd.toFixed(2)}）より0.5ドル以上大きく、100ドルまでにしてください`);
          refuseOver(laterRun(runRoot, s.final!.at) ?? builtOver(runRoot, s)); // the second: also an older run's branch taken in
        } else if (s.final && !REOPENABLE.has(s.final.reason)) throw new HttpError(409, 'この実行は終わっています。新しい実行を始めてください');
        freeOrThrow(path.dirname(path.dirname(runRoot)));
        const runsRoot = path.dirname(path.dirname(runRoot));
        if (raise === null) resumeGate(runRoot, s);
        gitGate(runsRoot);
        // The chain of fixes counts this run as over: with a higher cap it goes on by itself, the groups after it from the review.
        if (raise !== null) return launch(runRoot, [...resumeArgs(s.config.workdir, runsRoot, path.basename(runRoot)), '--max-cost', String(raise)], 'resume');
        return goOn(runRoot, resumeArgs(s.config.workdir, runsRoot, path.basename(runRoot), s.final?.reason === 'preflight-failed' ? readProject(runsRoot) : null));
      });
    },
    /** Only the audit of the last version, once more: what it could not check. The two presses with the amount are the go-ahead. */
    'POST /api/audit-again': (_q, b) => {
      const runRoot = runRootOf(b?.project, b?.id);
      const s = readState(runRoot);
      if (goingOn(runRoot)) return { already: true };
      return pressed(runRoot, () => {
        if (!leftToCheck(runRoot, s)) throw new HttpError(409, 'この実行には、確認だけやり直せる項目がありません');
        const usd = Number(b?.usd);
        if (!(usd >= 1 && usd <= 30)) throw new HttpError(400, '上限は1〜30ドルにしてください');
        const runsRoot = path.dirname(path.dirname(runRoot));
        freeOrThrow(runsRoot);
        refuseOver(laterRun(runRoot, s!.final!.at) ?? builtOver(runRoot, s!));
        return launch(runRoot, [...resumeArgs(s!.config.workdir, runsRoot, path.basename(runRoot)), '--audit-again', String(usd)], 'resume');
      });
    },
    'POST /api/product': (_q, b) => {
      const runRoot = runRootOf(b?.project, b?.id);
      const v = productView(runRoot);
      if (!v?.command) throw new HttpError(409, 'プロジェクトの設定に「アプリを作るコマンド」を書いてください');
      if (busy(path.dirname(path.dirname(runRoot)))) throw new HttpError(409, 'このプロジェクトの実行が動いています。終わってから、もう一度試してください');
      return spawnTracked(productGui(runRoot), ['product', '--run', runRoot, `--build-cmd=${v.command}`], path.join(runRoot, 'product.log'), true);
    },
    /** Shows the built app in the Finder. Only ever the recorded one. */
    'POST /api/product-show': (_q, b) => {
      const p = readProduct(runRootOf(b?.project, b?.id));
      if (!p?.path) throw new HttpError(404, 'アプリはまだ作られていません');
      if (process.platform !== 'darwin') throw new HttpError(409, 'Finder は Mac でだけ使えます');
      execFileSync('/usr/bin/open', ['-R', p.path], { timeout: 10_000 });
      return { ok: true };
    },
    'POST /api/answer': (_q, b) => {
      const runRoot = runRootOf(b?.project, b?.id);
      const s = readState(runRoot);
      if (goingOn(runRoot)) throw new HttpError(409, 'もう再開しています。前に渡した答えで進んでいるので、この答えは渡していません');
      const waiting = s?.waiting;
      if (!waiting) throw new HttpError(409, 'この実行は答えを待っていません');
      return pressed(runRoot, () => {
        freeOrThrow(path.dirname(path.dirname(runRoot)));
        resumeGate(runRoot, s); // before the answers are written
        gitGate(path.dirname(path.dirname(runRoot)));
        const answers = Array.isArray(b?.answers) ? (b.answers as Answer[]).filter((x) => x && typeof x.id === 'string') : [];
        const text = renderAnswers(parseQuestions(waiting.questions), answers.map((x) => ({
          id: x.id, ...(Number.isInteger(x.choice) ? { choice: x.choice } : {}), ...(typeof x.text === 'string' ? { text: x.text.slice(0, 4000) } : {}),
        })));
        const dir = openRunDir(path.dirname(path.dirname(runRoot)), path.basename(runRoot));
        const file = answersPath(dir, waiting.round, waiting.attempt, waiting.key);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
        // Answering is the go-ahead to continue this run within its cap.
        return goOn(runRoot, resumeArgs(s.config.workdir, path.dirname(path.dirname(runRoot)), path.basename(runRoot)));
      });
    },
    // The findings the person chose in a finished inspection, fixed in groups by quick-fix runs on the same work folder
    // (fixChain.ts). Asked again, it goes on with the groups that are left. The two-press start with its cap is the person's approval, like any start.
    'POST /api/fix': (_q, b) => {
      const runRoot = runRootOf(b?.project, b?.id);
      const runsRoot = path.dirname(path.dirname(runRoot));
      const p = readProject(runsRoot);
      if (!p) throw new HttpError(400, 'このプロジェクトは、この画面で作ったものではないため、ここからは操作できません');
      freeOrThrow(runsRoot);
      const id = path.basename(runRoot);
      const cap = checkOptions({ ...p.options, maxCostUsd: b?.maxCostUsd ?? p.options.maxCostUsd }).maxCostUsd;
      let chain = readChain(runRoot);
      if (chain) {
        recallHead(runRoot, chain);
        const at = chainView(runRoot)!;
        if (at.finished) throw new HttpError(409, '選んだ指摘の修正は、もう最後の組まで終わっています');
        chain.capUsd = Math.round((at.costUsd + cap) * 100) / 100; // the cap is for what is left
      } else {
        let c;
        try { c = chosenIn(runRoot); } catch (e) { throw new HttpError(409, (e as Error).message); }
        chain = newChain(id, c.baseCommit, groupFindings(c.chosen, c.verdicts).map((g) => g.map((f) => f.id)), cap);
        const there = chain.batches.find((x) => fs.existsSync(path.join(runsRoot, 'runs', x.runId)));
        if (there) throw new HttpError(409, `${there.runId} という実行がもうあります。そちらを開いて続けてください`);
      }
      // A group that was cut off has its own half-done work in the folder; a new one needs a folder it can start from.
      const bad = nextIsNew(runRoot, chain) ? folderProblem(chainFolder(runRoot, chain, p.workdir), chain, worksInCopy(p.options)) : null;
      if (bad) throw new HttpError(409, bad);
      gitGate(runsRoot);
      skillGate(p);
      saveChain(runRoot, chain);
      return { id: chain.batches[0]!.runId, groups: chain.batches.length, ...startChain(runRoot) };
    },
    // ---- the end of a run: why it stopped, and what could come next ----
    'GET /api/next-steps': (q) => {
      const runRoot = runRootOf(q.get('project'), q.get('id'));
      const p = readProject(path.dirname(path.dirname(runRoot)));
      return { steps: p ? nextSteps(runRoot, p) : [], playbooks: p ? startable(loadCatalog(), p).map((b) => ({ id: b.id, name: b.name, summary: b.summary, needsRequest: !!b.settings.needsRequest })) : [] };
    },
    'GET /api/playbooks': (q) => {
      const p = readProject(runsRootOf(q.get('project')));
      return { playbooks: p ? startable(loadCatalog(), p).map((b) => ({ id: b.id, name: b.name, summary: b.summary, needsRequest: !!b.settings.needsRequest, draft: b.settings.runner === 'draft' })) : [], reviewers: REVIEWERS.map((r) => ({ id: r.id, name: r.name, about: r.about })) };
    },
    // A next run (a candidate, the concierge's proposal or the person's own): the two-press start with its cap is the approval.
    'POST /api/next': (_q, b) => {
      const runsRoot = runsRootOf(b?.project);
      const p = readProject(runsRoot);
      if (!p) throw new HttpError(400, 'このプロジェクトは、この画面で作ったものではないため、ここからは操作できません');
      if (busy(runsRoot) || dispatching(runsRoot) || alive(defineGui(runsRoot))) throw new HttpError(409, 'このプロジェクトの実行が動いています。終わるか止めるかしてから、もう一度試してください');
      const chk = checkNextRun(b?.proposal, loadCatalog(), p);
      if (!chk.next) throw new HttpError(400, chk.problems.join('; '));
      const n = chk.next;
      if (playbook(loadCatalog(), n.playbook).settings.runner === 'draft') {
        fs.mkdirSync(defineDir(runsRoot), { recursive: true });
        const req = path.join(defineDir(runsRoot), 'request.md');
        fs.writeFileSync(req, `# ${n.title}\n\n${n.request}\n`);
        if (n.maxCostUsd > 5) throw new HttpError(400, '草案づくりの上限は5ドルまでです');
        const g = spawnTracked(defineGui(runsRoot), ['define', ...rolesOf(runsRoot), '--project', runsRoot, '--request', req, '--max-cost', String(n.maxCostUsd)], path.join(defineDir(runsRoot), 'console.log'));
        return { define: true, ...g };
      }
      gitGate(runsRoot);
      skillGate(p);
      const id = nextRunId(p, n.tag ?? n.playbook);
      const files = prepareNextRun(p, n, id);
      return { id, ...launch(path.join(runsRoot, 'runs', id), nextArgs(p, id, n, files), 'start') };
    },
    // ---- project settings, import, a project from a wish ----
    /** The files the roles may not change, and entries that fit no file now (most likely a typing error). */
    'GET /api/project-protect': async (q) => {
      const p = readProject(runsRootOf(q.get('project')));
      if (!p) throw new HttpError(404, 'このプロジェクトは、この画面で作ったものではありません');
      const list = protectedFiles(p);
      return { list, builtIn: !p.options.protect && list.length > 0, unmatched: await aside('unmatched', p.workdir, list) };
    },
    'POST /api/project-options': (_q, b) => {
      const runsRoot = runsRootOf(b?.project);
      if (busy(runsRoot)) throw new HttpError(409, '実行中は設定を変えられません。止まってから変えてください');
      try { return updateOptions(runsRoot, b?.options ?? {}); } catch (e) { throw new HttpError(400, (e as Error).message); }
    },
    'GET /api/project-node': (q) => { const p = readProject(runsRootOf(q.get('project'))); return { missing: p && missingNode(p) }; },
    /** The person's press opens this one folder, read only. */
    'POST /api/project-node': (_q, b) => {
      const runsRoot = runsRootOf(b?.project);
      if (busy(runsRoot)) throw new HttpError(409, '実行中は設定を変えられません。止まってから変えてください');
      const p = readProject(runsRoot); const dir = p && missingNode(p);
      if (!p || !dir) throw new HttpError(409, 'Node は、もう使えるようになっています');
      return updateOptions(runsRoot, { allowRead: [...p.options.allowRead, dir], requireCmds: [...new Set([...p.options.requireCmds, 'node'])] });
    },
    /** The Mac's own panel for a folder or a file: the person picks, and only the path comes back. */
    'POST /api/choose': async (_q, b) => {
      try { return (await choose(o.chooser ?? macChooser, b?.kind, b?.start, b?.message)) ?? { path: null }; } catch (e) { throw new HttpError(400, (e as Error).message); }
    },
    'GET /api/import-check': async (q) => {
      try { return await describeSource(q.get('source') ?? '', root); } catch (e) { throw new HttpError(400, (e as Error).message); }
    },
    'POST /api/import': async (_q, b) => {
      try { return await importFolder(root, { name: b?.name, source: b?.source, request: typeof b?.request === 'string' ? b.request : undefined, options: b?.options ?? {}, folder: typeof b?.folder === 'string' && b.folder.trim() ? b.folder.trim() : undefined, title: typeof b?.title === 'string' ? b.title : undefined, rules: typeof b?.rules === 'string' ? b.rules : undefined, inPlace: b?.inPlace === true }); } catch (e) { throw new HttpError(400, (e as Error).message); }
    },
    // One form for a new project: a name, an optional display name and work folder, and a wish, a specification, or both.
    // Specification and criteria -> a project that can be built now; a wish as well -> the interviewer refines them.
    // A wish alone, or a specification without criteria and a wish -> the interviewer drafts from what was given.
    'POST /api/projects-new': (_q, b) => {
      const wish = typeof b?.wish === 'string' ? b.wish.trim() : '';
      const spec = typeof b?.spec === 'string' ? b.spec.trim() : '';
      const critText = typeof b?.criteria === 'string' ? b.criteria.trim() : '';
      const folder = typeof b?.folder === 'string' && b.folder.trim() ? b.folder.trim() : undefined;
      const title = typeof b?.title === 'string' ? b.title : undefined;
      if (!wish && !spec) throw new HttpError(400, '要望か仕様のどちらかを書いてください');
      if (spec && !critText && !wish) throw new HttpError(400, '合格基準が無いときは要望も書いてください（聞き取り役が基準を作ります）');
      let criteria: unknown;
      if (critText) try { criteria = JSON.parse(critText); } catch { throw new HttpError(400, '合格基準が JSON として読めません'); }
      let p;
      try {
        if (spec && critText) p = createProject(root, { name: b?.name, title, folder, spec, criteria, rules: b?.rules, options: b?.options ?? {} });
        else {
          p = createBlank(root, b?.name, b?.options ?? {}, folder, title);
          if (spec) { fs.mkdirSync(givenDir(p.runsRoot), { recursive: true }); fs.writeFileSync(path.join(givenDir(p.runsRoot), 'spec.md'), spec + '\n'); }
          if (typeof b?.rules === 'string' && b.rules.trim()) fs.writeFileSync(path.join(inputsDir(p.runsRoot), 'rules.md'), b.rules.trim() + '\n');
        }
      } catch (e) { throw new HttpError(400, (e as Error).message); }
      // The talk that led to it goes on in the project's chat.
      if (b?.consulted === true) { stopConsult(); handOver(root, p.runsRoot); }
      return { project: p, define: !!wish };
    },
    // ---- talking a new project over, before it exists ----
    'GET /api/consult': () => {
      const thinking = alive(consultGui(root));
      return { entries: readTalk(root), thinking, looking: thinking ? lookingUp(consultDir(root)) : null };
    },
    'POST /api/consult': (_q, b) => {
      const text = messageText(b?.text);
      if (alive(consultGui(root))) throw new HttpError(409, '窓口役が前のメッセージに答えています');
      askConsult(root, text, b?.form, new Date().toISOString());
      return spawnTracked(consultGui(root), ['consult', '--root', root, ...rolesArgs(root)], path.join(consultDir(root), 'console.log'));
    },
    'POST /api/consult-stop': () => ({ stopped: stopConsult() }),
    'POST /api/consult-clear': () => { stopConsult(); clearTalk(root); return { ok: true }; },
    'GET /api/git-check': async (q) => {
      const runsRoot = runsRootOf(q.get('project'));
      const p = readProject(runsRoot);
      if (!p?.inPlace) return { inPlace: false };
      const check = await aside('gitCheck', p.workdir, p.options.ownBranch, inCopy(p)).catch(() => { throw noFolder(p); });
      let ack: { fingerprint?: string; at?: string } | null = null;
      try { ack = JSON.parse(fs.readFileSync(gitAckFile(runsRoot), 'utf8')); } catch { /* none */ }
      return { inPlace: true, workdir: p.workdir, ownBranch: p.options.ownBranch === true, workCopy: p.options.workCopy === true, cloud: p.options.place === 'cloud', check, accepted: !check.confirm.length || ack?.fingerprint === check.fingerprint };
    },
    'POST /api/git-ack': (_q, b) => {
      const runsRoot = runsRootOf(b?.project);
      const p = readProject(runsRoot);
      if (!p?.inPlace) throw new HttpError(400, 'このプロジェクトは、元のフォルダをそのまま使ってはいません');
      const c = gitState(p);
      if (c.blocking.length) throw new HttpError(409, c.blocking.join(' '));
      if (b?.fingerprint !== c.fingerprint) throw new HttpError(409, '確かめた後に作業フォルダの状態が変わりました。もう一度確かめてください');
      fs.writeFileSync(gitAckFile(runsRoot), JSON.stringify({ fingerprint: c.fingerprint, at: new Date().toISOString(), accepted: c.confirm }, null, 2) + '\n');
      return { ok: true };
    },
    // After a run: back to the person's branch, or that branch takes the work in. Nothing is deleted; pushing is a press of its own.
    'POST /api/run-branch': (_q, b) => {
      const runRoot = runRootOf(b?.project, b?.id);
      freeOrThrow(path.dirname(path.dirname(runRoot)));
      const w = workOf(runRoot);
      if (!w?.from) throw new HttpError(409, 'この実行のブランチか、取り込む先のブランチが見つかりません');
      if (b?.action !== 'back' && b?.action !== 'merge') throw new HttpError(400, '操作の指定が正しくありません');
      const s = readState(runRoot)!;
      const dir = s.config.workdir;
      try {
        if (b.action === 'back') { if (s.config.copyOf) throw new Error('写しで作業した実行には、戻すブランチがありません'); goBack(dir, w); return { ok: true }; }
        // What is taken in is what the person was shown, and an unchecked version only when they said so.
        if (b.head !== w.head || b.fromHead !== w.fromHead) throw new Error('表示した後にブランチが変わりました。画面を新しくして、もう一度確かめてください');
        if (w.taken) throw new Error('この変更は、もう取り込んであります');
        if (!w.checked && b.unchecked !== true) throw new Error('この実行は完了していません。まだ確かめていない変更が入ります');
        const ask = path.join(runRoot, 'loop', 'request.md');
        const line = fs.existsSync(ask) ? fs.readFileSync(ask, 'utf8').split('\n').find((l) => l.trim() && !l.startsWith('#'))?.trim().slice(0, 200) : '';
        const message = `studio: ${path.basename(runRoot)}${line ? `\n\n${line}` : ''}`;
        // From a copy: the branch comes over into the person's folder first (nothing of theirs moves), then as always.
        const taken = s.config.copyOf ? takeFromCopy(dir, s.config.copyOf, w, { squash: b.squash === true, message }) : takeIn(dir, w, { squash: b.squash === true, message });
        fs.writeFileSync(takenFile(runRoot), JSON.stringify({ ...taken, at: new Date().toISOString() }, null, 2) + '\n');
        return { ok: true };
      } catch (e) { throw new HttpError(409, (e as Error).message.trim()); }
    },
    // The one thing that leaves this machine: a plain push of the commit that was shown, to the place that was shown.
    'POST /api/run-push': async (_q, b) => {
      const runRoot = runRootOf(b?.project, b?.id);
      freeOrThrow(path.dirname(path.dirname(runRoot)));
      const t = workOf(runRoot)?.pushes.find((x) => x.branch === b?.branch);
      if (!t || t.head !== b?.head || t.remote !== b?.remote || t.url !== b?.url || t.remoteBranch !== b?.remoteBranch) throw new HttpError(409, '表示した後に、ブランチか送り先が変わりました。画面を新しくして、もう一度確かめてください');
      try { return { said: await push(workArgs(runRoot)![0], t) }; } catch (e) { throw new HttpError(409, (e as Error).message.trim()); }
    },
    'POST /api/project-title': (_q, b) => {
      try { return setTitle(runsRootOf(b?.project), b?.title); } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, (e as Error).message); }
    },
    // ---- taking a project out of the studio (its own folder is never touched) ----
    'GET /api/project-parts': async (q) => {
      const runsRoot = runsRootOf(q.get('project'));
      try { return { ...await projectParts(root, path.basename(runsRoot)), going: going(runsRoot) }; } catch (e) { throw new HttpError(409, (e as Error).message); }
    },
    'POST /api/project-delete': (_q, b) => leave(b?.project, (name) => ({ trash: deleteProject(root, name) })),
    'POST /api/project-archive': (_q, b) => leave(b?.project, (name) => archiveProject(root, name)),
    'GET /api/archives': () => ({ archives: listArchives(root) }),
    'POST /api/archive-restore': async (_q, b) => { try { return { project: await restoreProject(root, b?.id) }; } catch (e) { throw new HttpError(409, (e as Error).message); } },
    'POST /api/archive-delete': (_q, b) => { try { return { trash: deleteArchive(root, b?.id) }; } catch (e) { throw new HttpError(409, (e as Error).message); } },
    'GET /api/define': (q) => {
      const runsRoot = runsRootOf(q.get('project'));
      const d = defineDraft(runsRoot);
      const read = (f: string) => (fs.existsSync(path.join(d, f)) ? fs.readFileSync(path.join(d, f), 'utf8') : null);
      const log = path.join(defineDir(runsRoot), 'console.log');
      return { running: alive(defineGui(runsRoot)), spec: read('spec.md'), criteria: read('criteria.json'), questions: read('questions.json'), meta: read('meta.json'), log: fs.existsSync(log) ? tail(log, 30) : null };
    },
    'POST /api/define-approve': (_q, b) => {
      const runsRoot = runsRootOf(b?.project);
      freeOrThrow(runsRoot);
      let crit: unknown;
      try { crit = typeof b?.criteria === 'string' ? JSON.parse(b.criteria) : b?.criteria; } catch { throw new HttpError(400, '合格基準が JSON として読めません'); }
      try { approveDefinition(runsRoot, b?.spec, crit); } catch (e) { throw new HttpError(400, (e as Error).message); }
      appendChat(runsRoot, { at: new Date().toISOString(), from: 'studio', text: '仕様と合格基準を承認しました。次は「新規構築」で作れます。' });
      return { ok: true };
    },
    /** Stop a helper role of the project (they cost money too). It ends by itself after telling its CLI to stop. */
    'POST /api/helper-stop': (_q, b) => {
      const runsRoot = runsRootOf(b?.project);
      const files: Record<string, (r: string) => string> = { chat: chatGui, define: defineGui, dispatch: dispatchGui, history: historyGui, preflight: preflightGui };
      const gui = Object.hasOwn(files, String(b?.what)) ? files[String(b.what)]!(runsRoot) : null;
      if (!gui) throw new HttpError(400, 'その役は知りません');
      if (!alive(gui)) throw new HttpError(409, 'もう動いていません');
      const { pid } = readGui(gui)!;
      process.kill(pid, 'SIGTERM');
      return { stopped: pid };
    },
    // ---- the project chat ----
    'GET /api/chat': (q) => {
      const runsRoot = runsRootOf(q.get('project'));
      // Offered only for a run whose later roles take the note: no role of an inspection or a review reads one.
      const going = runningIn(runsRoot);
      const thinking = alive(chatGui(runsRoot));
      return { entries: timeline(runsRoot), thinking, looking: thinking ? lookingUp(chatDir(runsRoot)) : null, runningRun: going && !noNotesReason(runsRoot, going) ? going : null };
    },
    'POST /api/chat': (_q, b) => {
      const runsRoot = runsRootOf(b?.project);
      if (!readProject(runsRoot)) throw new HttpError(400, 'このプロジェクトは、この画面で作ったものではないため、ここからは操作できません');
      const text = messageText(b?.text);
      if (alive(chatGui(runsRoot))) throw new HttpError(409, '窓口役が前のメッセージに答えています');
      const at = new Date().toISOString();
      let toRun: string | undefined;
      if (b?.toRun === true) {
        const going = runningIn(runsRoot);
        if (!going) throw new HttpError(409, '動いている実行がありません');
        const reason = noNotesReason(runsRoot, going);
        if (reason) throw new HttpError(409, reason);
        noteToRun(path.join(runsRoot, 'runs', going), text, at);
        toRun = going;
      }
      appendChat(runsRoot, { at, from: 'person', text, ...(toRun ? { toRun } : {}) });
      if (b?.answer === false) return { ok: true };
      return spawnTracked(chatGui(runsRoot), ['chat', ...rolesOf(runsRoot), '--project', runsRoot], path.join(chatDir(runsRoot), 'console.log'));
    },
    // ---- earlier conversations (Claude Code, Codex) ----
    'GET /api/transcripts': async (q) => {
      const runsRoot = runsRootOf(q.get('project'));
      const source = sourceOf(runsRoot) ?? q.get('source') ?? '';
      if (!source || !path.isAbsolute(source)) return { source: null, items: [] };
      return { source, items: (await aside('listTranscripts', source)).map(({ file: _f, ...t }) => t) };
    },
    'POST /api/transcripts-import': (_q, b) => {
      const runsRoot = runsRootOf(b?.project);
      if (!readProject(runsRoot)) throw new HttpError(400, 'このプロジェクトは、この画面で作ったものではないため、ここからは操作できません');
      const source = sourceOf(runsRoot) ?? (typeof b?.source === 'string' ? b.source : '');
      if (!source || !path.isAbsolute(source)) throw new HttpError(400, 'どのフォルダについての会話かを書いてください');
      if (alive(historyGui(runsRoot))) throw new HttpError(409, '要約役がまだ動いています');
      const items = Array.isArray(b?.items) ? b.items.filter((x: any) => (x?.kind === 'claude' || x?.kind === 'codex') && typeof x.id === 'string') : [];
      let copied: string[];
      try { copied = copyTranscripts(runsRoot, source, items); } catch (e) { throw new HttpError(400, (e as Error).message); }
      return { copied: copied.length, ...spawnTracked(historyGui(runsRoot), ['digest', ...rolesOf(runsRoot), '--project', runsRoot], path.join(historyDir(runsRoot), 'console.log')) };
    },
    'GET /api/history': (q) => {
      const runsRoot = runsRootOf(q.get('project'));
      const read = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null);
      return { running: alive(historyGui(runsRoot)), draft: read(draftFile(runsRoot)), approved: read(historyFile(runsRoot)), meta: read(path.join(historyDir(runsRoot), 'meta.json')) };
    },
    'POST /api/history-approve': (_q, b) => {
      const runsRoot = runsRootOf(b?.project);
      try { approveHistory(runsRoot, b?.text); } catch (e) { throw new HttpError(400, (e as Error).message); }
      return { ok: true };
    },
    // ---- VMs ----
    'GET /api/vms': async () => {
      const list = aside('listVms', projectVms()).catch((e: Error) => ({ available: true, vms: [], error: e.message }));
      const jobs = Object.fromEntries(fs.existsSync(vmJobsDir()) ? fs.readdirSync(vmJobsDir()).filter((f) => f.endsWith('.json')).map((f) => [f.slice(0, -5), alive(path.join(vmJobsDir(), f))]) : []);
      const seen = { recipes: RECIPES, projects: listProjects(root).filter((p) => p.project).map((p) => p.name), jobs, anyRunGoing: anyRunGoing() };
      return { ...await list, ...seen };
    },
    'GET /api/vm-log': (q) => {
      const name = q.get('name') ?? '';
      if (!SAFE.test(name)) throw new HttpError(400, 'VM の名前が正しくありません');
      return { log: fs.existsSync(vmLogFile(name)) ? tail(vmLogFile(name), 80) : null, running: alive(path.join(vmJobsDir(), `${name}.json`)) };
    },
    'POST /api/vm-prepare': (_q, b) => {
      let c;
      const forProject = b?.project ? readProject(runsRootOf(b.project))?.workdir : undefined;
      try { c = prepareCommand(STUDIO_DIR, b?.name, b?.recipe, b?.reuse === true, forProject ? { projectDir: forProject } : {}); } catch (e) { throw new HttpError(400, (e as Error).message); }
      const gui = path.join(vmJobsDir(), `${b.name}.json`);
      if (alive(gui)) throw new HttpError(409, 'その VM は準備中です');
      fs.mkdirSync(vmJobsDir(), { recursive: true });
      const pid = scriptSpawner(c.cmd, c.args, c.env, path.join(vmJobsDir(), `${b.name}.console.log`));
      const g: GuiRun = { pid, startedAt: new Date().toISOString(), log: vmLogFile(b.name), action: 'start' };
      fs.writeFileSync(gui, JSON.stringify(g, null, 2) + '\n');
      return g;
    },
    'POST /api/vm-delete': (_q, b) => {
      try { deleteLeftover(b?.name, anyRunGoing(), projectVms()); } catch (e) { throw new HttpError(409, (e as Error).message); }
      return { deleted: b.name };
    },
    // ---- checks ----
    'POST /api/preflight': (_q, b) => {
      const runsRoot = runsRootOf(b?.project);
      const p = readProject(runsRoot);
      if (!p) throw new HttpError(400, 'このプロジェクトは、この画面で作ったものではないため、ここからは操作できません');
      if (busy(runsRoot) || alive(preflightGui(runsRoot))) throw new HttpError(409, 'このプロジェクトの実行か事前確認が動いています');
      const o = p.options;
      const args = ['preflight', '--all-roles', ...rolesOf(runsRoot), '--workdir', p.workdir, '--runs-root', path.join(runsRoot, 'preflight'), '--id', `pf-${Date.now().toString(36)}`,
        ...o.allowRead.flatMap((d) => ['--allow-read', d]), ...o.requireCmds.flatMap((c) => ['--require-cmd', c]), ...(o.toolkits ?? []).flatMap((t) => ['--toolkit', t])];
      return spawnTracked(preflightGui(runsRoot), args, path.join(runsRoot, 'preflight', 'console.log'), true);
    },
    'GET /api/preflight': (q) => {
      const runsRoot = runsRootOf(q.get('project'));
      const log = path.join(runsRoot, 'preflight', 'console.log');
      const text = fs.existsSync(log) ? tail(log, 40) : null;
      return { running: alive(preflightGui(runsRoot)), log: text, ok: text ? /PREFLIGHT OK/.test(text) && !alive(preflightGui(runsRoot)) : null, failed: (text ?? '').split('\n').filter((l) => l.startsWith('FAIL')).map((l) => { const id = l.split(/\s+/)[1] ?? ''; return { id, ja: probeJa(id) }; }) };
    },
    'GET /api/version': () => {
      if (Date.now() - headAt.at > 20_000) headAt = { at: Date.now(), head: studioHead() }; // every page asks
      const now = headAt.head;
      return { started: startedHead, now, changed: !!startedHead && !!now && now !== startedHead };
    },
    'POST /api/recheck': (_q, b) => {
      const runRoot = runRootOf(b?.project, b?.id);
      const s = readState(runRoot);
      if (!s) throw new HttpError(400, '保存された状態がありません');
      freeOrThrow(path.dirname(path.dirname(runRoot)));
      const r = recheckSafety(openRunDir(path.dirname(path.dirname(runRoot)), path.basename(runRoot)), claudeAdapter, new Date().toISOString());
      return { cleared: r.cleared, message: r.message };
    },
    /** Stops the chain of fixes: the group at work saves its state, and no further one starts. */
    'POST /api/fix-stop': (_q, b) => {
      const runRoot = runRootOf(b?.project, b?.id);
      if (!chainAlive(runRoot)) throw new HttpError(409, '修正は、もう動いていません');
      saveStop(runRoot, chainPid(runRoot)!);
      process.kill(chainPid(runRoot)!, 'SIGTERM');
      return { ok: true };
    },
    /** Once more, after the person has put right what kept the results of the cloud out. */
    'POST /api/cloud-take': (_q, b) => {
      const runRoot = runRootOf(b?.project, b?.id);
      const v = cloudView(runRoot); const runsRoot = path.dirname(path.dirname(runRoot));
      if (!v || v.step !== 'stuck' || !openFollows(runsRoot).length) throw new HttpError(409, '取り込むものは、もうありません');
      freeOrThrow(runsRoot);
      for (const d of openFollows(runsRoot)) { const f = readFollow(d)!; delete f.problem; fs.writeFileSync(path.join(d, 'cloud', 'job.json'), JSON.stringify(f, null, 2) + '\n'); }
      followAll();
      return { ok: true };
    },
    'POST /api/stop': (_q, b) => {
      const runRoot = runRootOf(b?.project, b?.id);
      const pid = runningPid(runRoot);
      if (pid === null) throw new HttpError(409, 'この実行は、もう動いていません');
      saveStop(runRoot, pid);
      process.kill(pid, 'SIGTERM'); // the loop stops its CLI too and saves its state; the same run can be resumed
      return { stopped: pid };
    },
  };

  // At once, and once a minute: the Mac may have slept, or the stand-in may have ended with it.
  const tend = () => { try { followAll(); } catch (e) { console.log(`cloud: ${(e as Error).message}`); } };
  const tending = setInterval(tend, 60_000);
  tending.unref();

  const server = http.createServer(async (req, res) => {
    const send = (code: number, body: unknown, type = 'application/json; charset=utf-8') => {
      res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
      res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    try {
      if (!allowedHosts().includes(req.headers.host ?? '')) throw new HttpError(403, 'wrong host');
      const url = new URL(req.url ?? '/', 'http://local');
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        const html = fs.readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8').replace('__STUDIO_TOKEN__', token);
        res.setHeader('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'");
        return send(200, html, 'text/html; charset=utf-8');
      }
      if (req.method === 'GET' && /^\/(app|icons|wait|panels|consult|create|setup|rules|watch|project|usage|archive|result|skilluse)\.js$|^\/style\.css$/.test(url.pathname)) {
        return send(200, fs.readFileSync(path.join(WEB_DIR, url.pathname.slice(1)), 'utf8'), url.pathname.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8');
      }
      const h = api[`${req.method} ${url.pathname}`];
      if (!h) throw new HttpError(404, '見つかりません');
      let body: unknown = null;
      if (req.method === 'POST') {
        if (req.headers['x-studio-token'] !== token) throw new HttpError(403, '画面が古くなっています。ページを読み込み直してください');
        const origin = req.headers.origin;
        if (origin && !allowedHosts().some((x) => origin === `http://${x}`)) throw new HttpError(403, 'wrong origin');
        const chunks: Buffer[] = []; let size = 0;
        for await (const c of req) { size += (c as Buffer).length; if (size > 1_000_000) throw new HttpError(413, '送る内容が大きすぎます'); chunks.push(c as Buffer); }
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new HttpError(400, '送られた内容を読めませんでした'); }
      }
      if ((body as { project?: unknown } | null)?.project) slowOf.clear();
      const out = await (req.method === 'GET' ? readingOnce(() => h(url.searchParams, body)) : h(url.searchParams, body));
      if (out instanceof Binary) return send(200, out.data, out.type);
      send(200, out);
    } catch (e) {
      send(e instanceof HttpError ? e.code : 500, { error: (e as Error).message });
    }
  });
  server.on('listening', tend);
  server.on('close', () => clearInterval(tending));
  return { server, token };
}

export function serve(o: ServeOptions): Promise<{ url: string; server: http.Server }> {
  const { server } = createServer(o);
  return new Promise((resolve) => server.listen(o.port, o.host ?? '127.0.0.1', () => {
    const port = (server.address() as { port: number }).port;
    resolve({ url: `http://127.0.0.1:${port}/`, server });
  }));
}

/**
 * The GUI: a local web page to watch runs, start, resume and stop them, and create projects.
 * Safety: it listens on 127.0.0.1 only, answers only to a Host of 127.0.0.1/localhost on its own port (so another site
 * cannot reach it through DNS rebinding), and every change needs the per-start token that only the served page knows
 * (sent in a custom header, which a page on another site cannot send without a CORS preflight that is never granted).
 * Runs are started detached, so they keep going when the page or this server is closed.
 */
import { describeToolkits, TOOLKITS } from './toolkits.ts';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  checkOptions, createBlank, createProject, setTitle, inputsDir, type Project, defaultOptions, updateOptions, fixArgs, guiFile, isAlive, listProjects, loopArgs, nextRunId, readProject, readRunFile,
  readState, resumeArgs, runBrief, runFiles, tail, type GuiRun, type NewProject,
} from './projects.ts';
import { rolesArgs, rolesFor } from './roles.ts';
import { proposalFile, requestFile, type TeamProposal } from './dispatchRun.ts';
import { loadCatalog } from './catalog.ts';
import { activityDetail, newestShot, runActivity } from './activity.ts';
import { councilViews } from './councilView.ts';
import { recheckSafety } from './recheck.ts';
import { parseQuestions, renderAnswers, type Answer } from './questions.ts';
import { answersPath } from './loop.ts';
import { claudeAdapter } from './adapters/claude.ts';
import { openRunDir } from './runDir.ts';
import { prepareFix } from './fixFromInspection.ts';
import { gitCheck, headOf, isClean } from './gitOps.ts';
import { explainRun, PROBE_JA } from './explain.ts';
import { checkNextRun, nextArgs, nextSteps, prepareNextRun, startable } from './nextRun.ts';
import { playbook } from './catalog.ts';
import { appendChat, chatDir, chatGui, MAX_MESSAGE, noteToRun, timeline } from './chat.ts';
import { approveDefinition, approveHistory, defineDir, defineDraft, givenDir } from './drafts.ts';
import { copyTranscripts, draftFile, historyDir, historyFile, listTranscripts, sourceOf } from './transcripts.ts';
import { describeSource, importFolder } from './importFolder.ts';
import { setupApi } from './setupApi.ts';
import { listSkills } from './skillLibrary.ts';
import type { CliStatus } from './accounts.ts';
import { deleteLeftover, listVms, prepareCommand, RECIPES, vmLogFile } from './vmAdmin.ts';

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

export interface ServeOptions { root: string; port: number; token?: string; spawner?: Spawner; scriptSpawner?: ScriptSpawner; host?: string; /** Test seam. */ cliStatus?: () => Promise<CliStatus[]> }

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

class HttpError extends Error { code: number; constructor(code: number, msg: string) { super(msg); this.code = code; } }

/** A toolchain folder worth offering as read-only: the environment the server itself runs from (e.g. a pixi env). */
export function suggestedAllowRead(execPath = process.execPath, home = os.homedir()): string[] {
  const env = path.dirname(path.dirname(execPath));
  const rel = path.relative(home, env);
  return rel && !rel.startsWith('..') && env.split(path.sep).filter(Boolean).length >= 4 ? [env] : [];
}

export function createServer(o: ServeOptions): { server: http.Server; token: string } {
  const token = o.token ?? randomBytes(16).toString('hex');
  const root = fs.realpathSync(o.root);
  const spawner = o.spawner ?? realSpawner;
  const allowedHosts = () => {
    const port = (server.address() as { port: number } | null)?.port ?? o.port;
    return [`127.0.0.1:${port}`, `localhost:${port}`];
  };

  const runsRootOf = (name: unknown) => {
    if (typeof name !== 'string' || !SAFE.test(name)) throw new HttpError(400, 'bad project name');
    const r = path.join(root, `${name}-studio-runs`);
    if (!fs.existsSync(r)) throw new HttpError(404, 'no such project');
    return r;
  };
  const runRootOf = (name: unknown, id: unknown) => {
    if (typeof id !== 'string' || !SAFE.test(id)) throw new HttpError(400, 'bad run id');
    const r = path.join(runsRootOf(name), 'runs', id);
    if (!fs.existsSync(r)) throw new HttpError(404, 'no such run');
    return r;
  };
  const busy = (runsRoot: string) => {
    const dir = path.join(runsRoot, 'runs');
    return fs.existsSync(dir) && fs.readdirSync(dir).some((id) => runBrief(path.join(dir, id)).status === 'running');
  };
  const dispatchGui = (runsRoot: string) => path.join(runsRoot, 'dispatch', 'gui.json');
  const dispatching = (runsRoot: string): GuiRun | null => {
    const f = dispatchGui(runsRoot);
    if (!fs.existsSync(f)) return null;
    const g = JSON.parse(fs.readFileSync(f, 'utf8')) as GuiRun;
    return isAlive(g.pid) ? g : null;
  };
  const readProposal = (runsRoot: string): TeamProposal | null =>
    fs.existsSync(proposalFile(runsRoot)) ? (JSON.parse(fs.readFileSync(proposalFile(runsRoot), 'utf8')) as TeamProposal) : null;
  const launch = (runRoot: string, args: string[], action: GuiRun['action']) => {
    fs.mkdirSync(runRoot, { recursive: true });
    const log = path.join(runRoot, 'console.log');
    const pid = spawner(args, log);
    const g: GuiRun = { pid, startedAt: new Date().toISOString(), log, action };
    fs.writeFileSync(guiFile(runRoot), JSON.stringify(g, null, 2) + '\n');
    return g;
  };

  /** A helper process the GUI started (chat, digest, define, preflight): one at a time, tracked by its gui.json. */
  const alive = (gui: string) => {
    if (!fs.existsSync(gui)) return false;
    try { return isAlive((JSON.parse(fs.readFileSync(gui, 'utf8')) as GuiRun).pid); } catch { return false; }
  };
  const spawnTracked = (gui: string, args: string[], log: string, fresh = false): GuiRun => {
    if (alive(gui)) throw new HttpError(409, 'that is already running');
    fs.mkdirSync(path.dirname(gui), { recursive: true });
    if (fresh) fs.rmSync(log, { force: true });
    const pid = spawner(args, log);
    const g: GuiRun = { pid, startedAt: new Date().toISOString(), log, action: 'start' };
    fs.writeFileSync(gui, JSON.stringify(g, null, 2) + '\n');
    return g;
  };
  const defineGui = (runsRoot: string) => path.join(defineDir(runsRoot), 'gui.json');
  // A project in the person's own folder: before anything that may commit there, its git state must be safe, and what
  // needs accepting (uncommitted work, possible secrets, being behind) must have been accepted for exactly this state.
  const gitAckFile = (runsRoot: string) => path.join(inputsDir(runsRoot), 'git-ack.json');
  const gitState = (p: Project) => { try { return gitCheck(p.workdir); } catch { throw new HttpError(409, `作業フォルダが見つかりません: ${p.workdir}`); } };
  const gitGate = (runsRoot: string) => {
    const p = readProject(runsRoot);
    if (!p?.inPlace) return;
    const c = gitState(p);
    if (c.blocking.length) throw new HttpError(409, `作業フォルダの git: ${c.blocking.join(' ')}`);
    if (!c.confirm.length) return;
    let ack: { fingerprint?: string } | null = null;
    try { ack = JSON.parse(fs.readFileSync(gitAckFile(runsRoot), 'utf8')); } catch { /* none */ }
    if (ack?.fingerprint !== c.fingerprint) throw new HttpError(409, '作業フォルダの git の状態を確かめてください（プロジェクトの画面の「作業フォルダの git」で「この状態で始めてよい」を押すと始められます）');
  };
  const historyGui = (runsRoot: string) => path.join(historyDir(runsRoot), 'gui.json');
  const preflightGui = (runsRoot: string) => path.join(runsRoot, 'preflight', 'gui.json');
  const vmJobsDir = () => path.join(root, '.vm-jobs');
  const projectVms = (): Record<string, string[]> => {
    const m: Record<string, string[]> = {};
    for (const pb of listProjects(root)) if (pb.project?.options.vm) (m[pb.project.options.vm] ??= []).push(pb.name);
    return m;
  };
  const anyRunGoing = () => listProjects(root).some((pb) => pb.runs.some((r) => r.status === 'running'));
  const scriptSpawner = o.scriptSpawner ?? realScriptSpawner;

  /** A project's skills must still be approved, exactly as they are now, when a run starts. */
  const skillGate = (p: Project) => {
    const want = [...new Set([...(p.options.skills?.build ?? []), ...(p.options.skills?.audit ?? [])])];
    if (!want.length) return;
    const ok = new Set(listSkills(root).filter((s) => s.approved).map((s) => s.name));
    const bad = want.filter((n) => !ok.has(n));
    if (bad.length) throw new HttpError(409, `承認されていないか、承認の後に中身が変わったスキルがあります: ${bad.join('、')}（「スキル」の画面で確かめるか、プロジェクトの設定から外してください）`);
  };

  const api: Record<string, (q: URLSearchParams, body: any) => unknown | Promise<unknown>> = {
    ...setupApi({ root, alive, spawnTracked, scriptSpawner, fail: (code, m) => new HttpError(code, m), ...(o.cliStatus ? { status: o.cliStatus } : {}) }),
    // Each project with what the sidebar marks: its newest run, and the definition draft being written or waiting for approval.
    'GET /api/projects': () => ({
      root,
      projects: listProjects(root).map((p) => ({ ...p, define: alive(defineGui(p.runsRoot)) ? 'running' : fs.existsSync(path.join(defineDraft(p.runsRoot), 'spec.md')) ? 'ready' : null })),
    }),
    'GET /api/defaults': () => {
      const roles = rolesFor(root);
      return { root, options: { ...defaultOptions(), allowRead: suggestedAllowRead(), requireCmds: ['node'] }, skills: listSkills(root).filter((s) => s.approved).map((s) => ({ name: s.name, description: s.description })), toolkits: Object.values(TOOLKITS).map((k) => ({ name: k.name, detail: describeToolkits([k.name])[0] })), roles: { build: roles.build.model, coder: roles.coder?.model ?? null, audit: roles.audit.model } };
    },
    'GET /api/run': (q) => {
      const runRoot = runRootOf(q.get('project'), q.get('id'));
      const g = fs.existsSync(guiFile(runRoot)) ? (JSON.parse(fs.readFileSync(guiFile(runRoot), 'utf8')) as GuiRun) : null;
      return {
        brief: runBrief(runRoot), state: readState(runRoot), files: runFiles(runRoot), project: readProject(runsRootOf(q.get('project'))),
        status: fs.existsSync(path.join(runRoot, 'STATUS.md')) ? fs.readFileSync(path.join(runRoot, 'STATUS.md'), 'utf8') : null,
        log: g ? tail(g.log) : null, stoppable: !!g && isAlive(g.pid),
        questions: (() => { const w = readState(runRoot)?.waiting; return w ? parseQuestions(w.questions) : null; })(),
        runIds: fs.readdirSync(path.dirname(runRoot)),
        explain: explainRun(readState(runRoot), runBrief(runRoot).status, g ? tail(g.log, 60) : null),
      };
    },
    'GET /api/activity': (q) => {
      const runRoot = runRootOf(q.get('project'), q.get('id'));
      const s = readState(runRoot);
      return runActivity(runRoot, s?.config.workdir ?? null, runBrief(runRoot).status === 'running');
    },
    'GET /api/activity-detail': (q) => {
      const runRoot = runRootOf(q.get('project'), q.get('id'));
      const d = activityDetail(runRoot, q.get('log') ?? '', q.get('ref') ?? '');
      if (!d) throw new HttpError(404, 'no such step in that log');
      return d;
    },
    'GET /api/council': (q) => {
      const runRoot = runRootOf(q.get('project'), q.get('id'));
      return { councils: councilViews(runRoot, readState(runRoot), runBrief(runRoot).status === 'running') };
    },
    'GET /api/shot': (q) => {
      const s = readState(runRootOf(q.get('project'), q.get('id')));
      const shot = newestShot(s?.config.workdir ?? null);
      if (!shot) throw new HttpError(404, 'no screenshot yet');
      return new Binary(fs.readFileSync(shot.file), 'image/png');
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
      if (!p) throw new HttpError(400, 'this folder was not created here');
      if (busy(runsRoot) || dispatching(runsRoot)) throw new HttpError(409, 'a run or a dispatcher of this project is already running');
      const req = typeof b?.request === 'string' ? b.request.trim() : '';
      if (req.length > 20_000) throw new HttpError(400, 'the request is too long');
      if (req) fs.writeFileSync(requestFile(runsRoot), req + '\n'); else fs.rmSync(requestFile(runsRoot), { force: true });
      fs.rmSync(proposalFile(runsRoot), { force: true });
      const cap = b?.maxCostUsd === undefined ? p.options.maxCostUsd : checkOptions({ ...p.options, maxCostUsd: b.maxCostUsd }).maxCostUsd;
      const args = ['dispatch', ...rolesArgs(root), '--project', runsRoot, '--max-cost', String(cap), ...(req ? ['--request', requestFile(runsRoot)] : [])];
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
      if (!p) throw new HttpError(400, 'this folder was not created here; resume its runs instead');
      if (busy(runsRoot) || dispatching(runsRoot)) throw new HttpError(409, 'a run or a dispatcher of this project is already running');
      const cap = b?.maxCostUsd === undefined ? p.options.maxCostUsd : checkOptions({ ...p.options, maxCostUsd: b.maxCostUsd }).maxCostUsd;
      let choice;
      if (b?.useTeam === true) {
        const prop = readProposal(runsRoot);
        if (!prop?.team || prop.problems.length) throw new HttpError(409, 'there is no usable team proposal; ask the dispatcher again or start without it');
        const now = fs.existsSync(requestFile(runsRoot)) ? fs.readFileSync(requestFile(runsRoot), 'utf8').trim() : null;
        if ((now || null) !== (prop.request || null)) throw new HttpError(409, 'the request changed after the proposal; ask the dispatcher again');
        choice = { team: prop.team, teamFile: proposalFile(runsRoot), requestFile: prop.request ? requestFile(runsRoot) : null };
      }
      gitGate(runsRoot);
      skillGate(p);
      const id = nextRunId(p);
      return { id, ...launch(path.join(runsRoot, 'runs', id), loopArgs(p, id, cap, choice), 'start') };
    },
    'POST /api/resume': (_q, b) => {
      const runRoot = runRootOf(b?.project, b?.id);
      const s = readState(runRoot);
      if (!s) throw new HttpError(400, 'this run has no saved state to resume');
      if (s.final) throw new HttpError(409, 'this run has finished; start a new one');
      if (busy(path.dirname(path.dirname(runRoot)))) throw new HttpError(409, 'a run of this project is already running');
      gitGate(path.dirname(path.dirname(runRoot)));
      return launch(runRoot, resumeArgs(s.config.workdir, path.dirname(path.dirname(runRoot)), path.basename(runRoot)), 'resume');
    },
    'POST /api/answer': (_q, b) => {
      const runRoot = runRootOf(b?.project, b?.id);
      const s = readState(runRoot);
      if (!s?.waiting) throw new HttpError(409, 'this run is not waiting for answers');
      if (busy(path.dirname(path.dirname(runRoot)))) throw new HttpError(409, 'a run of this project is already running');
      gitGate(path.dirname(path.dirname(runRoot)));
      const answers = Array.isArray(b?.answers) ? (b.answers as Answer[]).filter((x) => x && typeof x.id === 'string') : [];
      const text = renderAnswers(parseQuestions(s.waiting.questions), answers.map((x) => ({
        id: x.id, ...(Number.isInteger(x.choice) ? { choice: x.choice } : {}), ...(typeof x.text === 'string' ? { text: x.text.slice(0, 4000) } : {}),
      })));
      const dir = openRunDir(path.dirname(path.dirname(runRoot)), path.basename(runRoot));
      const file = answersPath(dir, s.waiting.round, s.waiting.attempt, s.waiting.key);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      // Answering is the go-ahead to continue this run within its cap.
      return launch(runRoot, resumeArgs(s.config.workdir, path.dirname(path.dirname(runRoot)), path.basename(runRoot)), 'resume');
    },
    // The findings the person chose in a finished inspection, fixed by a quick-fix run on the same work folder.
    // The two-press start with its cap is the person's approval, like any start.
    'POST /api/fix': (_q, b) => {
      const runRoot = runRootOf(b?.project, b?.id);
      const runsRoot = path.dirname(path.dirname(runRoot));
      const p = readProject(runsRoot);
      if (!p || p.options.playbook !== 'inspect') throw new HttpError(400, 'this is not an inspection project');
      if (busy(runsRoot)) throw new HttpError(409, 'a run of this project is already running');
      let plan;
      try { plan = prepareFix(runRoot); } catch (e) { throw new HttpError(409, (e as Error).message); }
      if (fs.existsSync(path.join(runsRoot, 'runs', plan.runId))) throw new HttpError(409, `the fix run ${plan.runId} already exists; open it to resume it`);
      // Fix what was inspected: the work folder must still be at that version, with nothing uncommitted.
      let head = '';
      try { head = headOf(p.workdir); } catch { /* no commit */ }
      if (head !== plan.baseCommit) throw new HttpError(409, `the work folder is no longer at the inspected version (${plan.baseCommit.slice(0, 8)}); fix it in a new inspection`);
      if (!isClean(p.workdir)) throw new HttpError(409, 'the work folder has uncommitted changes; commit or remove them first');
      gitGate(runsRoot);
      skillGate(p);
      const cap = checkOptions({ ...p.options, maxCostUsd: b?.maxCostUsd ?? p.options.maxCostUsd }).maxCostUsd;
      return { id: plan.runId, chosen: plan.chosen, ...launch(path.join(runsRoot, 'runs', plan.runId), fixArgs(p, plan, cap), 'start') };
    },
    // ---- the end of a run: why it stopped, and what could come next ----
    'GET /api/next-steps': (q) => {
      const runRoot = runRootOf(q.get('project'), q.get('id'));
      const p = readProject(path.dirname(path.dirname(runRoot)));
      return { steps: p ? nextSteps(runRoot, p) : [], playbooks: p ? startable(loadCatalog(), p).map((b) => ({ id: b.id, name: b.name, summary: b.summary, needsRequest: !!b.settings.needsRequest })) : [] };
    },
    'GET /api/playbooks': (q) => {
      const p = readProject(runsRootOf(q.get('project')));
      return { playbooks: p ? startable(loadCatalog(), p).map((b) => ({ id: b.id, name: b.name, summary: b.summary, needsRequest: !!b.settings.needsRequest, draft: b.settings.runner === 'draft' })) : [] };
    },
    // A next run (a candidate, the concierge's proposal or the person's own): the two-press start with its cap is the approval.
    'POST /api/next': (_q, b) => {
      const runsRoot = runsRootOf(b?.project);
      const p = readProject(runsRoot);
      if (!p) throw new HttpError(400, 'this folder was not created here');
      if (busy(runsRoot) || dispatching(runsRoot) || alive(defineGui(runsRoot))) throw new HttpError(409, 'a run of this project is already running');
      const chk = checkNextRun(b?.proposal, loadCatalog(), p);
      if (!chk.next) throw new HttpError(400, chk.problems.join('; '));
      const n = chk.next;
      if (playbook(loadCatalog(), n.playbook).settings.runner === 'draft') {
        fs.mkdirSync(defineDir(runsRoot), { recursive: true });
        const req = path.join(defineDir(runsRoot), 'request.md');
        fs.writeFileSync(req, `# ${n.title}\n\n${n.request}\n`);
        if (n.maxCostUsd > 5) throw new HttpError(400, 'a definition draft is capped at 5 dollars');
        const g = spawnTracked(defineGui(runsRoot), ['define', ...rolesArgs(root), '--project', runsRoot, '--request', req, '--max-cost', String(n.maxCostUsd)], path.join(defineDir(runsRoot), 'console.log'));
        return { define: true, ...g };
      }
      gitGate(runsRoot);
      skillGate(p);
      const id = nextRunId(p);
      const files = prepareNextRun(p, n, id);
      return { id, ...launch(path.join(runsRoot, 'runs', id), nextArgs(p, id, n, files), 'start') };
    },
    // ---- project settings, import, a project from a wish ----
    'POST /api/project-options': (_q, b) => {
      const runsRoot = runsRootOf(b?.project);
      if (busy(runsRoot)) throw new HttpError(409, 'a run of this project is going; change the settings when it has stopped');
      try { return updateOptions(runsRoot, b?.options ?? {}); } catch (e) { throw new HttpError(400, (e as Error).message); }
    },
    'GET /api/import-check': async (q) => {
      try { return await describeSource(q.get('source') ?? '', root); } catch (e) { throw new HttpError(400, (e as Error).message); }
    },
    'POST /api/import': async (_q, b) => {
      try { return await importFolder(root, { name: b?.name, source: b?.source, request: typeof b?.request === 'string' ? b.request : undefined, options: b?.options ?? {}, folder: typeof b?.folder === 'string' && b.folder.trim() ? b.folder.trim() : undefined, title: typeof b?.title === 'string' ? b.title : undefined, inPlace: b?.inPlace === true }); } catch (e) { throw new HttpError(400, (e as Error).message); }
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
      return { project: p, define: !!wish };
    },
    'GET /api/git-check': (q) => {
      const runsRoot = runsRootOf(q.get('project'));
      const p = readProject(runsRoot);
      if (!p?.inPlace) return { inPlace: false };
      const check = gitState(p);
      let ack: { fingerprint?: string; at?: string } | null = null;
      try { ack = JSON.parse(fs.readFileSync(gitAckFile(runsRoot), 'utf8')); } catch { /* none */ }
      return { inPlace: true, workdir: p.workdir, check, accepted: !check.confirm.length || ack?.fingerprint === check.fingerprint };
    },
    'POST /api/git-ack': (_q, b) => {
      const runsRoot = runsRootOf(b?.project);
      const p = readProject(runsRoot);
      if (!p?.inPlace) throw new HttpError(400, 'this project does not work in a folder of its own');
      const c = gitState(p);
      if (c.blocking.length) throw new HttpError(409, c.blocking.join(' '));
      if (b?.fingerprint !== c.fingerprint) throw new HttpError(409, '確かめた後に作業フォルダの状態が変わりました。もう一度確かめてください');
      fs.writeFileSync(gitAckFile(runsRoot), JSON.stringify({ fingerprint: c.fingerprint, at: new Date().toISOString(), accepted: c.confirm }, null, 2) + '\n');
      return { ok: true };
    },
    'POST /api/project-title': (_q, b) => {
      try { return setTitle(runsRootOf(b?.project), b?.title); } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, (e as Error).message); }
    },
    'GET /api/define': (q) => {
      const runsRoot = runsRootOf(q.get('project'));
      const d = defineDraft(runsRoot);
      const read = (f: string) => (fs.existsSync(path.join(d, f)) ? fs.readFileSync(path.join(d, f), 'utf8') : null);
      const log = path.join(defineDir(runsRoot), 'console.log');
      return { running: alive(defineGui(runsRoot)), spec: read('spec.md'), criteria: read('criteria.json'), questions: read('questions.json'), meta: read('meta.json'), log: fs.existsSync(log) ? tail(log, 30) : null };
    },
    'POST /api/define-approve': (_q, b) => {
      const runsRoot = runsRootOf(b?.project);
      if (busy(runsRoot)) throw new HttpError(409, 'a run of this project is going');
      let crit: unknown;
      try { crit = typeof b?.criteria === 'string' ? JSON.parse(b.criteria) : b?.criteria; } catch { throw new HttpError(400, 'the criteria are not valid JSON'); }
      try { approveDefinition(runsRoot, b?.spec, crit); } catch (e) { throw new HttpError(400, (e as Error).message); }
      appendChat(runsRoot, { at: new Date().toISOString(), from: 'studio', text: '仕様と合格基準を承認しました。次は「新規構築」で作れます。' });
      return { ok: true };
    },
    // ---- the project chat ----
    'GET /api/chat': (q) => {
      const runsRoot = runsRootOf(q.get('project'));
      const dir = path.join(runsRoot, 'runs');
      const going = fs.existsSync(dir) ? fs.readdirSync(dir).find((id) => runBrief(path.join(dir, id)).status === 'running') ?? null : null;
      return { entries: timeline(runsRoot), thinking: alive(chatGui(runsRoot)), runningRun: going };
    },
    'POST /api/chat': (_q, b) => {
      const runsRoot = runsRootOf(b?.project);
      if (!readProject(runsRoot)) throw new HttpError(400, 'this folder was not created here');
      const text = typeof b?.text === 'string' ? b.text.trim() : '';
      if (!text || text.length > MAX_MESSAGE) throw new HttpError(400, `write 1 to ${MAX_MESSAGE} characters`);
      if (alive(chatGui(runsRoot))) throw new HttpError(409, 'the concierge is still answering the last message');
      const at = new Date().toISOString();
      let toRun: string | undefined;
      if (b?.toRun === true) {
        const dir = path.join(runsRoot, 'runs');
        const going = fs.existsSync(dir) ? fs.readdirSync(dir).find((id) => runBrief(path.join(dir, id)).status === 'running') : undefined;
        if (!going) throw new HttpError(409, 'no run is going');
        noteToRun(path.join(dir, going), text, at);
        toRun = going;
      }
      appendChat(runsRoot, { at, from: 'person', text, ...(toRun ? { toRun } : {}) });
      if (b?.answer === false) return { ok: true };
      return spawnTracked(chatGui(runsRoot), ['chat', ...rolesArgs(root), '--project', runsRoot], path.join(chatDir(runsRoot), 'console.log'));
    },
    // ---- earlier conversations (Claude Code, Codex) ----
    'GET /api/transcripts': (q) => {
      const runsRoot = runsRootOf(q.get('project'));
      const source = sourceOf(runsRoot) ?? q.get('source') ?? '';
      if (!source || !path.isAbsolute(source)) return { source: null, items: [] };
      return { source, items: listTranscripts(source).map(({ file: _f, ...t }) => t) };
    },
    'POST /api/transcripts-import': (_q, b) => {
      const runsRoot = runsRootOf(b?.project);
      if (!readProject(runsRoot)) throw new HttpError(400, 'this folder was not created here');
      const source = sourceOf(runsRoot) ?? (typeof b?.source === 'string' ? b.source : '');
      if (!source || !path.isAbsolute(source)) throw new HttpError(400, 'which folder were these conversations about?');
      if (alive(historyGui(runsRoot))) throw new HttpError(409, 'the summarizer is still working');
      const items = Array.isArray(b?.items) ? b.items.filter((x: any) => (x?.kind === 'claude' || x?.kind === 'codex') && typeof x.id === 'string') : [];
      let copied: string[];
      try { copied = copyTranscripts(runsRoot, source, items); } catch (e) { throw new HttpError(400, (e as Error).message); }
      return { copied: copied.length, ...spawnTracked(historyGui(runsRoot), ['digest', ...rolesArgs(root), '--project', runsRoot], path.join(historyDir(runsRoot), 'console.log')) };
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
    'GET /api/vms': () => {
      const r = (() => { try { return listVms(projectVms()); } catch (e) { return { available: true, vms: [], error: (e as Error).message }; } })();
      const jobs = Object.fromEntries(fs.existsSync(vmJobsDir()) ? fs.readdirSync(vmJobsDir()).filter((f) => f.endsWith('.json')).map((f) => [f.slice(0, -5), alive(path.join(vmJobsDir(), f))]) : []);
      return { ...r, recipes: RECIPES, jobs, anyRunGoing: anyRunGoing() };
    },
    'GET /api/vm-log': (q) => {
      const name = q.get('name') ?? '';
      if (!SAFE.test(name)) throw new HttpError(400, 'bad VM name');
      return { log: fs.existsSync(vmLogFile(name)) ? tail(vmLogFile(name), 80) : null, running: alive(path.join(vmJobsDir(), `${name}.json`)) };
    },
    'POST /api/vm-prepare': (_q, b) => {
      let c;
      try { c = prepareCommand(STUDIO_DIR, b?.name, b?.recipe, b?.reuse === true); } catch (e) { throw new HttpError(400, (e as Error).message); }
      const gui = path.join(vmJobsDir(), `${b.name}.json`);
      if (alive(gui)) throw new HttpError(409, 'that VM is being prepared already');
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
      if (!p) throw new HttpError(400, 'this folder was not created here');
      if (busy(runsRoot) || alive(preflightGui(runsRoot))) throw new HttpError(409, 'a run or a preflight of this project is going');
      const o = p.options;
      const args = ['preflight', '--all-roles', ...rolesArgs(root), '--workdir', p.workdir, '--runs-root', path.join(runsRoot, 'preflight'), '--id', `pf-${Date.now().toString(36)}`,
        ...o.allowRead.flatMap((d) => ['--allow-read', d]), ...o.requireCmds.flatMap((c) => ['--require-cmd', c]), ...(o.toolkits ?? []).flatMap((t) => ['--toolkit', t])];
      return spawnTracked(preflightGui(runsRoot), args, path.join(runsRoot, 'preflight', 'console.log'), true);
    },
    'GET /api/preflight': (q) => {
      const runsRoot = runsRootOf(q.get('project'));
      const log = path.join(runsRoot, 'preflight', 'console.log');
      const text = fs.existsSync(log) ? tail(log, 40) : null;
      return { running: alive(preflightGui(runsRoot)), log: text, ok: text ? /PREFLIGHT OK/.test(text) && !alive(preflightGui(runsRoot)) : null, failed: (text ?? '').split('\n').filter((l) => l.startsWith('FAIL')).map((l) => { const id = l.split(/\s+/)[1] ?? ''; return { id, ja: PROBE_JA[id] ?? id }; }) };
    },
    'GET /api/version': () => {
      const now = studioHead();
      return { started: startedHead, now, changed: !!startedHead && !!now && now !== startedHead };
    },
    'POST /api/recheck': (_q, b) => {
      const runRoot = runRootOf(b?.project, b?.id);
      const s = readState(runRoot);
      if (!s) throw new HttpError(400, 'this run has no saved state');
      if (busy(path.dirname(path.dirname(runRoot)))) throw new HttpError(409, 'a run of this project is already running');
      const r = recheckSafety(openRunDir(path.dirname(path.dirname(runRoot)), path.basename(runRoot)), claudeAdapter, new Date().toISOString());
      return { cleared: r.cleared, message: r.message };
    },
    'POST /api/stop': (_q, b) => {
      const runRoot = runRootOf(b?.project, b?.id);
      const g = fs.existsSync(guiFile(runRoot)) ? (JSON.parse(fs.readFileSync(guiFile(runRoot), 'utf8')) as GuiRun) : null;
      if (!g || !isAlive(g.pid)) throw new HttpError(409, 'no running process that this screen started; a run started from a terminal is stopped there');
      process.kill(g.pid, 'SIGTERM'); // the loop stops its CLI too and saves its state; the same run can be resumed
      return { stopped: g.pid };
    },
  };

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
      if (req.method === 'GET' && /^\/(app\.js|panels\.js|setup\.js|style\.css)$/.test(url.pathname)) {
        return send(200, fs.readFileSync(path.join(WEB_DIR, url.pathname.slice(1)), 'utf8'), url.pathname.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8');
      }
      const h = api[`${req.method} ${url.pathname}`];
      if (!h) throw new HttpError(404, 'not found');
      let body: unknown = null;
      if (req.method === 'POST') {
        if (req.headers['x-studio-token'] !== token) throw new HttpError(403, 'missing or wrong token');
        const origin = req.headers.origin;
        if (origin && !allowedHosts().some((x) => origin === `http://${x}`)) throw new HttpError(403, 'wrong origin');
        const chunks: Buffer[] = []; let size = 0;
        for await (const c of req) { size += (c as Buffer).length; if (size > 1_000_000) throw new HttpError(413, 'too large'); chunks.push(c as Buffer); }
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new HttpError(400, 'body is not JSON'); }
      }
      const out = await h(url.searchParams, body);
      if (out instanceof Binary) return send(200, out.data, out.type);
      send(200, out);
    } catch (e) {
      send(e instanceof HttpError ? e.code : 500, { error: (e as Error).message });
    }
  });
  return { server, token };
}

export function serve(o: ServeOptions): Promise<{ url: string; server: http.Server }> {
  const { server } = createServer(o);
  return new Promise((resolve) => server.listen(o.port, o.host ?? '127.0.0.1', () => {
    const port = (server.address() as { port: number }).port;
    resolve({ url: `http://127.0.0.1:${port}/`, server });
  }));
}

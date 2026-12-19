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
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  checkOptions, createProject, defaultOptions, fixArgs, guiFile, isAlive, listProjects, loopArgs, nextRunId, readProject, readRunFile,
  readState, resumeArgs, runBrief, runFiles, tail, type GuiRun, type NewProject,
} from './projects.ts';
import { loadRoles } from './roles.ts';
import { proposalFile, requestFile, type TeamProposal } from './dispatchRun.ts';
import { loadCatalog } from './catalog.ts';
import { activityDetail, newestShot, runActivity } from './activity.ts';
import { councilViews } from './councilView.ts';
import { recheckSafety } from './recheck.ts';
import { parseQuestions, renderAnswers, type Answer } from './questions.ts';
import { answersPath } from './loop.ts';
import { getAdapter } from './adapters/index.ts';
import { openRunDir } from './runDir.ts';
import { prepareFix } from './fixFromInspection.ts';
import { headOf, isClean } from './gitOps.ts';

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

export interface ServeOptions { root: string; port: number; token?: string; spawner?: Spawner; host?: string }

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

  const api: Record<string, (q: URLSearchParams, body: any) => unknown> = {
    'GET /api/projects': () => ({ root, projects: listProjects(root) }),
    'GET /api/defaults': () => {
      const roles = loadRoles();
      return { root, options: { ...defaultOptions(), allowRead: suggestedAllowRead(), requireCmds: ['node'] }, toolkits: Object.values(TOOLKITS).map((k) => ({ name: k.name, detail: describeToolkits([k.name])[0] })), roles: { build: roles.build.model, coder: roles.coder?.model ?? null, audit: roles.audit.model } };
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
      const args = ['dispatch', '--project', runsRoot, '--max-cost', String(cap), ...(req ? ['--request', requestFile(runsRoot)] : [])];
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
      const id = nextRunId(p);
      return { id, ...launch(path.join(runsRoot, 'runs', id), loopArgs(p, id, cap, choice), 'start') };
    },
    'POST /api/resume': (_q, b) => {
      const runRoot = runRootOf(b?.project, b?.id);
      const s = readState(runRoot);
      if (!s) throw new HttpError(400, 'this run has no saved state to resume');
      if (s.final) throw new HttpError(409, 'this run has finished; start a new one');
      if (busy(path.dirname(path.dirname(runRoot)))) throw new HttpError(409, 'a run of this project is already running');
      return launch(runRoot, resumeArgs(s.config.workdir, path.dirname(path.dirname(runRoot)), path.basename(runRoot)), 'resume');
    },
    'POST /api/answer': (_q, b) => {
      const runRoot = runRootOf(b?.project, b?.id);
      const s = readState(runRoot);
      if (!s?.waiting) throw new HttpError(409, 'this run is not waiting for answers');
      if (busy(path.dirname(path.dirname(runRoot)))) throw new HttpError(409, 'a run of this project is already running');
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
      const cap = checkOptions({ ...p.options, maxCostUsd: b?.maxCostUsd ?? p.options.maxCostUsd }).maxCostUsd;
      return { id: plan.runId, chosen: plan.chosen, ...launch(path.join(runsRoot, 'runs', plan.runId), fixArgs(p, plan, cap), 'start') };
    },
    'POST /api/recheck': (_q, b) => {
      const runRoot = runRootOf(b?.project, b?.id);
      const s = readState(runRoot);
      if (!s) throw new HttpError(400, 'this run has no saved state');
      if (busy(path.dirname(path.dirname(runRoot)))) throw new HttpError(409, 'a run of this project is already running');
      const r = recheckSafety(openRunDir(path.dirname(path.dirname(runRoot)), path.basename(runRoot)), getAdapter(s.config.cli), new Date().toISOString());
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
      if (req.method === 'GET' && /^\/(app\.js|style\.css)$/.test(url.pathname)) {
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
      const out = h(url.searchParams, body);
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

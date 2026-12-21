/**
 * Projects for the GUI: a project is a work folder `<root>/<name>` plus its records folder `<root>/<name>-studio-runs`,
 * which holds `project.json` and the inputs (`project/spec.md`, `project/criteria.json`, optional `project/rules.md`).
 * Records folders without `project.json` (runs started from the command line) are listed too, for monitoring and resuming.
 * Everything here is plain file I/O; starting processes lives in serve.ts.
 */
import { TOOLKITS } from './toolkits.ts';
import { checkAnswerKey, type AnswerKey } from './inspect.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rolesArgs } from './roles.ts';
import { parseCriteria, type Criteria } from './criteria.ts';
import type { LoopState } from './loopState.ts';
import { defaultRunsRoot } from './runDir.ts';
import type { Team } from './dispatch.ts';

export interface ProjectOptions {
  /** Lead (plans) or the single builder. Empty = config/roles.json. */
  buildModel: string;
  /** Writes the code. Empty = config/roles.json. Ignored with singleBuilder. */
  coderModel: string;
  auditModel: string;
  singleBuilder: boolean;
  specReview: boolean;
  codeReview: boolean;
  /** Let a council meet when the work is stuck (default on). */
  council: boolean;
  maxCostUsd: number;
  maxRounds: number;
  /** Read-only toolchain folders (passed as --allow-read). */
  allowRead: string[];
  /** Commands the preflight must see working (passed as --require-cmd). */
  requireCmds: string[];
  /** Tool sets (passed as --toolkit): the few system spots and registry hosts a build tool needs. */
  toolkits: string[];
  /** 'inspect': look at an existing work folder and change nothing (project/request.md, optional project/expect.json). */
  playbook?: 'inspect';
  /** Prepared macOS VM for GUI checks (scripts/vm-prepare.sh); empty = none. */
  vm: string;
  /** What the VM holds, told to the roles (e.g. which Python and packages). */
  vmNote: string;
  /** The project's own test command (e.g. `swift test --no-parallel`): run once on the starting version in the VM. */
  testCmd?: string;
  /** Approved skills of the person's library (skillLibrary.ts) for the makers and for the auditor. */
  skills?: { build: string[]; audit: string[] };
}

export interface Project {
  schema: 1;
  /** Fixed key: names the records folder and the run ids. */
  name: string;
  /** The name shown in the screen; the person can change it any time. Absent = name. */
  title?: string;
  /** The work folder held files before the project: the person's own folder, used in place (a git check before runs). */
  inPlace?: boolean;
  createdAt: string; workdir: string; runsRoot: string; options: ProjectOptions;
}

export interface NewProject { name: string; spec: string; criteria: unknown; rules?: string; options: Partial<ProjectOptions>; /** Work folder anywhere (new or empty); absent = <root>/<name>. */ folder?: string; title?: string }

export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const RUNS_SUFFIX = '-studio-runs';
const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MODEL_RE = /^[A-Za-z0-9._:-]*$/;
const CMD_RE = /^[A-Za-z0-9._+-]+$/;

export const projectFile = (runsRoot: string) => path.join(runsRoot, 'project.json');
export const inputsDir = (runsRoot: string) => path.join(runsRoot, 'project');

export function defaultOptions(): ProjectOptions {
  return { buildModel: '', coderModel: '', auditModel: '', singleBuilder: false, specReview: false, codeReview: false, council: true, maxCostUsd: 6, maxRounds: 3, allowRead: [], requireCmds: [], toolkits: [], vm: '', vmNote: '' };
}

const SYSTEM_TOPS = ['System', 'Library', 'Applications', 'usr', 'bin', 'sbin', 'etc', 'private', 'var', 'opt', 'cores', 'dev', 'tmp'];
const HOME_KEEP = ['Library', '.claude', '.codex', '.agents', '.gemini', '.attractorstudio', '.ssh', '.config', '.studio-vm'];

/**
 * The work folder of a new project: <root>/<name> by default, or a folder the person chose anywhere. A folder that
 * already holds files is used in place (`existing`): the runs commit there, after a git check the person sees
 * (gitOps.gitCheck). Never the home folder or above it, a system folder, a hidden settings folder of the home, the
 * studio's records, or a folder another project already works in. `emptyOnly` is for a destination (an imported copy).
 */
export function chooseWorkdir(root: string, name: string, folder?: string, opts: { home?: string; emptyOnly?: boolean } = {}): { workdir: string; existing: boolean } {
  const home = opts.home ?? os.homedir();
  const realRoot = fs.realpathSync(root);
  if (!folder) {
    const w = path.join(realRoot, name);
    if (fs.existsSync(w)) throw new Error(`already exists: ${w}`);
    return { workdir: w, existing: false };
  }
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw new Error('the work folder must be an absolute path');
  const norm = path.resolve(folder);
  let parent: string;
  try { parent = fs.realpathSync(path.dirname(norm)); } catch { throw new Error(`the folder that should hold it does not exist: ${path.dirname(norm)}`); }
  const w = path.join(parent, path.basename(norm));
  const parts = w.split(path.sep).filter(Boolean);
  const h = fs.realpathSync(home);
  const inHome = !path.relative(h, w).startsWith('..');
  if (parts.length < 3 || w === h || !path.relative(w, h).startsWith('..') || (!inHome && SYSTEM_TOPS.includes(parts[0]!))) throw new Error(`not a place for a work folder: ${w}`);
  if (inHome && HOME_KEEP.includes(path.relative(h, w).split(path.sep)[0]!)) throw new Error(`not a place for a work folder: ${w}`);
  if (/-studio-(runs|snapshots)$/.test(w) || w.split(path.sep).some((s) => /-studio-(runs|snapshots)$/.test(s))) throw new Error('that is inside the studio\'s records');
  if (!fs.existsSync(w)) return { workdir: w, existing: false };
  if (!fs.statSync(w).isDirectory()) throw new Error(`not a folder: ${w}`);
  const real = fs.realpathSync(w);
  const other = listProjects(realRoot).find((p) => p.managed && fs.existsSync(p.workdir) && fs.realpathSync(p.workdir) === real);
  if (other) throw new Error(`another project (${other.name}) already works in ${w}`);
  const files = fs.readdirSync(w).filter((f) => f !== '.DS_Store');
  if (files.length && opts.emptyOnly) throw new Error(`the folder is not empty: ${w}`);
  return { workdir: real, existing: files.length > 0 };
}

/** Records always live under the projects root, whatever the work folder. */
export const runsRootFor = (root: string, name: string) => path.join(fs.realpathSync(root), `${name}${RUNS_SUFFIX}`);

/** The person renames a project: only the name shown changes (folders and run ids keep the fixed key). */
export function setTitle(runsRoot: string, title: string): Project {
  const p = readProject(runsRoot);
  if (!p) throw new Error('this folder was not created here');
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 60 || /[\n\r]/.test(title)) throw new Error('the name must be one line up to 60 characters');
  const { title: _old, ...rest } = p;
  const next: Project = title.trim() === p.name ? rest : { ...rest, title: title.trim() };
  fs.writeFileSync(projectFile(runsRoot), JSON.stringify(next, null, 2) + '\n');
  return next;
}

/** Checks the options a person typed; throws one Error listing every problem. */
export function checkOptions(o: Partial<ProjectOptions>): ProjectOptions {
  const d = { ...defaultOptions(), ...o };
  const errs: string[] = [];
  for (const k of ['buildModel', 'coderModel', 'auditModel'] as const) if (typeof d[k] !== 'string' || !MODEL_RE.test(d[k])) errs.push(`${k} is not a model name`);
  for (const k of ['singleBuilder', 'specReview', 'codeReview', 'council'] as const) d[k] = d[k] === true;
  d.maxCostUsd = Number(d.maxCostUsd); d.maxRounds = Number(d.maxRounds);
  if (!(d.maxCostUsd > 0 && d.maxCostUsd <= 100)) errs.push('the cost cap must be between 0 and 100 dollars');
  if (!(Number.isInteger(d.maxRounds) && d.maxRounds >= 1 && d.maxRounds <= 10)) errs.push('rounds must be a whole number from 1 to 10');
  if (!Array.isArray(d.allowRead) || !d.allowRead.every((p) => typeof p === 'string' && path.isAbsolute(p))) errs.push('read-only folders must be absolute paths');
  if (!Array.isArray(d.requireCmds) || !d.requireCmds.every((c) => typeof c === 'string' && CMD_RE.test(c))) errs.push('required commands must be bare command names');
  if (!Array.isArray(d.toolkits) || !d.toolkits.every((t) => typeof t === 'string' && t in TOOLKITS)) errs.push(`tool sets must be among: ${Object.keys(TOOLKITS).join(', ')}`);
  if (d.playbook !== undefined && d.playbook !== 'inspect') errs.push('the playbook option may only be inspect');
  if (typeof d.vm !== 'string' || !/^[A-Za-z0-9._-]{0,64}$/.test(d.vm)) errs.push('the VM name may use letters, digits, dot, dash and underscore');
  if (typeof d.vmNote !== 'string' || d.vmNote.length > 1000) errs.push('the VM note must be text up to 1000 characters');
  if (d.testCmd !== undefined && (typeof d.testCmd !== 'string' || d.testCmd.length > 300 || /[\n\r]/.test(d.testCmd))) errs.push('the test command must be one line up to 300 characters');
  if (d.testCmd === '') delete d.testCmd;
  const skillList = (l: unknown) => Array.isArray(l) && l.length <= 10 && l.every((n) => typeof n === 'string' && SKILL_NAME.test(n));
  if (d.skills !== undefined && !(skillList(d.skills?.build) && skillList(d.skills?.audit))) errs.push('skills must be lists of at most 10 skill names');
  else if (d.skills) { if (d.skills.build.length + d.skills.audit.length) d.skills = { build: [...d.skills.build], audit: [...d.skills.audit] }; else delete d.skills; }
  if (errs.length) throw new Error(errs.join('; '));
  return d;
}

/** Creates the work folder (empty) and the records folder with the inputs. Refuses to touch anything that exists. */
export function createProject(root: string, input: NewProject, now = new Date().toISOString()): Project {
  const errs: string[] = [];
  if (typeof input.name !== 'string' || !NAME_RE.test(input.name)) errs.push('name: lower-case letters, digits and hyphens, up to 40');
  if (typeof input.spec !== 'string' || !input.spec.trim()) errs.push('the specification is empty');
  let criteria: Criteria | null = null;
  try { criteria = parseCriteria(input.criteria); } catch (e) { errs.push((e as Error).message); }
  let options: ProjectOptions | null = null;
  try { options = checkOptions(input.options ?? {}); } catch (e) { errs.push((e as Error).message); }
  if (errs.length) throw new Error(errs.join('; '));
  const runsRoot = runsRootFor(root, input.name);
  if (fs.existsSync(runsRoot)) throw new Error(`already exists: ${runsRoot}`);
  const { workdir, existing } = chooseWorkdir(root, input.name, input.folder);
  fs.mkdirSync(workdir, { recursive: true });
  fs.mkdirSync(inputsDir(runsRoot), { recursive: true });
  fs.writeFileSync(path.join(inputsDir(runsRoot), 'spec.md'), input.spec.endsWith('\n') ? input.spec : input.spec + '\n');
  fs.writeFileSync(path.join(inputsDir(runsRoot), 'criteria.json'), JSON.stringify(criteria, null, 2) + '\n');
  if (input.rules?.trim()) fs.writeFileSync(path.join(inputsDir(runsRoot), 'rules.md'), input.rules.trim() + '\n');
  const p: Project = { schema: 1, name: input.name, ...(input.title?.trim() && input.title.trim() !== input.name ? { title: input.title.trim().slice(0, 60) } : {}), ...(existing ? { inPlace: true } : {}), createdAt: now, workdir, runsRoot, options: options! };
  fs.writeFileSync(projectFile(runsRoot), JSON.stringify(p, null, 2) + '\n');
  return p;
}

export interface AdoptInspection { name: string; request: string; expect?: unknown; options?: Partial<ProjectOptions>; update?: boolean }

/**
 * An inspection project for a work folder that already exists at <root>/<name> (made by a preparation script, such as
 * trials/quadfinder/prepare-a.sh). The folder is not touched; only the records folder beside it is created.
 */
export function adoptInspection(root: string, input: AdoptInspection, now = new Date().toISOString()): Project {
  const errs: string[] = [];
  if (typeof input.name !== 'string' || !NAME_RE.test(input.name)) errs.push('name: lower-case letters, digits and hyphens, up to 40');
  if (typeof input.request !== 'string' || !input.request.trim()) errs.push('the request (what to inspect) is empty');
  let key: AnswerKey | null = null;
  if (input.expect !== undefined) try { key = checkAnswerKey(input.expect); } catch (e) { errs.push((e as Error).message); }
  let options: ProjectOptions | null = null;
  try { options = checkOptions({ ...input.options, playbook: 'inspect' }); } catch (e) { errs.push((e as Error).message); }
  if (errs.length) throw new Error(errs.join('; '));
  const workdir = path.join(fs.realpathSync(root), input.name);
  if (!fs.existsSync(workdir) || !fs.statSync(workdir).isDirectory()) throw new Error(`no work folder to inspect: ${workdir}`);
  const runsRoot = defaultRunsRoot(workdir);
  const old = readProject(runsRoot);
  if (old && !input.update) throw new Error(`already a project: ${runsRoot}`);
  if (old && old.options.playbook !== 'inspect') throw new Error(`not an inspection project: ${runsRoot}`);
  // Refreshing changes only what the next run is asked, scored and set up with; runs already made keep their own copies.
  fs.mkdirSync(inputsDir(runsRoot), { recursive: true });
  fs.writeFileSync(path.join(inputsDir(runsRoot), 'request.md'), input.request.trim() + '\n');
  if (key) fs.writeFileSync(path.join(inputsDir(runsRoot), 'expect.json'), JSON.stringify(key, null, 2) + '\n');
  else fs.rmSync(path.join(inputsDir(runsRoot), 'expect.json'), { force: true });
  if (old) {
    // Options given now replace those of the same name; the rest stay as they were.
    const updated: Project = { ...old, options: checkOptions({ ...old.options, ...input.options, playbook: 'inspect' }) };
    fs.writeFileSync(projectFile(runsRoot), JSON.stringify(updated, null, 2) + '\n');
    return updated;
  }
  const p: Project = { schema: 1, name: input.name, createdAt: now, workdir, runsRoot, options: options! };
  fs.writeFileSync(projectFile(runsRoot), JSON.stringify(p, null, 2) + '\n');
  return p;
}

export function readProject(runsRoot: string): Project | null {
  const f = projectFile(runsRoot);
  return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as Project) : null;
}

/** What the GUI keeps next to a run it started (the process to stop, the log to show). */
export interface GuiRun { pid: number; startedAt: string; log: string; action: 'start' | 'resume' }
export const guiFile = (runRoot: string) => path.join(runRoot, 'gui.json');

export function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

export interface RunBrief {
  id: string;
  /** done / aborted:<reason> / running / stopped (unfinished and no live process) / new */
  status: string;
  costUsd: number;
  maxCostUsd: number | null;
  rounds: number;
  passHistory: number[];
  criteria: number | null;
  /** Newest activity in the run folder (ms since epoch). */
  lastActivity: number;
  /** The role whose log has no record yet: what is running (or was cut off). */
  activeRole: string | null;
}

function newestMtime(dir: string, depth = 2): number {
  if (!fs.existsSync(dir)) return 0;
  let m = fs.statSync(dir).mtimeMs;
  if (depth === 0) return m;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    m = Math.max(m, e.isDirectory() ? newestMtime(p, depth - 1) : fs.statSync(p).mtimeMs);
  }
  return m;
}

export function activeRole(runRoot: string): string | null {
  const rounds = path.join(runRoot, 'rounds');
  if (!fs.existsSync(rounds)) return null;
  const names = fs.readdirSync(rounds);
  const open = names.filter((n) => n.endsWith('.jsonl') && !names.includes(n.replace(/\.jsonl$/, '.record.json'))).sort();
  return open.length ? open[open.length - 1]!.replace(/\.jsonl$/, '').replace(/^\d+-/, '') : null;
}

export function readState(runRoot: string): LoopState | null {
  const f = path.join(runRoot, 'loop', 'state.json');
  try { return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as LoopState) : null; } catch { return null; }
}

export function runBrief(runRoot: string): RunBrief {
  const s = readState(runRoot);
  const gui = fs.existsSync(guiFile(runRoot)) ? (JSON.parse(fs.readFileSync(guiFile(runRoot), 'utf8')) as GuiRun) : null;
  const running = !!gui && isAlive(gui.pid);
  let criteria: number | null = null;
  try { criteria = (JSON.parse(fs.readFileSync(path.join(runRoot, 'loop', 'criteria.json'), 'utf8')) as Criteria).items.length; } catch { /* not started */ }
  const status = s?.final ? (s.final.kind === 'done' ? 'done' : `aborted:${s.final.reason}`) : running ? 'running' : s?.waiting ? 'waiting' : s ? 'stopped' : 'new';
  return {
    id: path.basename(runRoot), status, costUsd: s?.costUsd ?? 0, maxCostUsd: s?.config.limits.maxCostUsd ?? null,
    rounds: s ? new Set(s.attempts.map((a) => a.round)).size : 0, passHistory: s?.passHistory ?? [], criteria,
    lastActivity: newestMtime(runRoot), activeRole: s?.final ? null : activeRole(runRoot),
  };
}

export interface ProjectBrief { name: string; runsRoot: string; workdir: string; managed: boolean; project: Project | null; runs: RunBrief[]; request?: string }

/** Every records folder directly under `root`, newest run first inside each. */
export function listProjects(root: string): ProjectBrief[] {
  if (!fs.existsSync(root)) return [];
  const out: ProjectBrief[] = [];
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    if (!e.isDirectory() || !e.name.endsWith(RUNS_SUFFIX)) continue;
    const runsRoot = path.join(root, e.name);
    const name = e.name.slice(0, -RUNS_SUFFIX.length);
    const runsDir = path.join(runsRoot, 'runs');
    const runs = fs.existsSync(runsDir)
      ? fs.readdirSync(runsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => runBrief(path.join(runsDir, d.name)))
      : [];
    runs.sort((a, b) => b.lastActivity - a.lastActivity);
    const project = readProject(runsRoot);
    const req = path.join(inputsDir(runsRoot), 'request.md');
    const request = project?.options.playbook === 'inspect' && fs.existsSync(req) ? fs.readFileSync(req, 'utf8') : undefined;
    out.push({ name, runsRoot, workdir: project?.workdir ?? path.join(root, name), managed: !!project, project, runs, ...(request !== undefined ? { request } : {}) });
  }
  return out.sort((a, b) => (b.runs[0]?.lastActivity ?? 0) - (a.runs[0]?.lastActivity ?? 0));
}

/** A run id for a new start: `<name>-<n>`, one more than the highest so far. */
export function nextRunId(p: Project): string {
  const dir = path.join(p.runsRoot, 'runs');
  const nums = fs.existsSync(dir) ? fs.readdirSync(dir).map((n) => new RegExp(`^${p.name}-(\\d+)$`).exec(n)?.[1]).filter(Boolean).map(Number) : [];
  return `${p.name}-${(nums.length ? Math.max(...nums) : 0) + 1}`;
}

/** A dispatcher's team chosen for this run: it replaces the project's options for the run (not the toolchain or the VM). */
export interface TeamChoice { team: Team; teamFile: string; requestFile: string | null }

/** The project's skills, as flags for the loop. */
export function skillArgs(p: Project): string[] {
  const s = p.options.skills;
  return s ? ['--skills-root', path.dirname(p.runsRoot), ...s.build.flatMap((n) => ['--skill-build', n]), ...s.audit.flatMap((n) => ['--skill-audit', n])] : [];
}

/** An inspection: the request and the answer key live in the records folder, where no role can read them. */
function inspectArgs(p: Project, runId: string, maxCostUsd?: number): string[] {
  const o = p.options;
  const a = ['loop', '--playbook', 'inspect', '--workdir', p.workdir, '--runs-root', p.runsRoot, '--id', runId, ...rolesArgs(path.dirname(p.runsRoot)), ...skillArgs(p),
    '--request', path.join(inputsDir(p.runsRoot), 'request.md'), '--max-cost', String(maxCostUsd ?? o.maxCostUsd)];
  const key = path.join(inputsDir(p.runsRoot), 'expect.json');
  if (fs.existsSync(key)) a.push('--expect', key);
  if (o.buildModel) a.push('--build-model', o.buildModel);
  if (o.auditModel) a.push('--audit-model', o.auditModel);
  for (const d of o.allowRead) a.push('--allow-read', d);
  for (const c of o.requireCmds) a.push('--require-cmd', c);
  for (const t of o.toolkits ?? []) a.push('--toolkit', t);
  return a;
}

/** A quick fix of the findings an inspection run's person chose (see fixFromInspection.ts), on the same work folder. */
export function fixArgs(p: Project, plan: { runId: string; request: string; spec: string; criteria: string }, maxCostUsd: number): string[] {
  const o = p.options;
  const a = ['loop', '--playbook', 'quick-fix', '--workdir', p.workdir, '--runs-root', p.runsRoot, '--id', plan.runId, ...rolesArgs(path.dirname(p.runsRoot)), ...skillArgs(p),
    '--request', plan.request, '--spec', plan.spec, '--criteria', plan.criteria, '--max-cost', String(maxCostUsd), '--compare-base',
    '--code-review']; // a fix to existing code always gets an independent review (what the change makes grow, among others)
  if (o.coderModel) a.push('--coder-model', o.coderModel);
  if (o.auditModel) a.push('--audit-model', o.auditModel);
  for (const d of o.allowRead) a.push('--allow-read', d);
  for (const c of o.requireCmds) a.push('--require-cmd', c);
  for (const t of o.toolkits ?? []) a.push('--toolkit', t);
  if (o.vm) a.push('--vm', o.vm, ...(o.vmNote ? ['--vm-note', o.vmNote] : []));
  if (o.testCmd) a.push('--test-cmd', o.testCmd);
  return a;
}

/** Arguments for `studio loop` (no shell is involved; each value is one argument). */
export function loopArgs(p: Project, runId: string, maxCostUsd?: number, choice?: TeamChoice): string[] {
  if (p.options.playbook === 'inspect') return inspectArgs(p, runId, maxCostUsd);
  const t = choice?.team;
  const o: ProjectOptions = t
    ? { ...p.options, buildModel: t.models.build, coderModel: t.models.coder, auditModel: t.models.audit, singleBuilder: false, specReview: t.specReview, codeReview: t.codeReview, council: t.council, maxRounds: t.maxRounds }
    : p.options;
  const a = ['loop', '--workdir', p.workdir, '--runs-root', p.runsRoot, '--id', runId, ...rolesArgs(path.dirname(p.runsRoot)), ...skillArgs(p),
    '--spec', path.join(inputsDir(p.runsRoot), 'spec.md'), '--criteria', path.join(inputsDir(p.runsRoot), 'criteria.json'),
    '--max-cost', String(maxCostUsd ?? o.maxCostUsd), '--max-rounds', String(o.maxRounds)];
  const rules = path.join(inputsDir(p.runsRoot), 'rules.md');
  if (fs.existsSync(rules)) a.push('--rules', rules);
  if (o.buildModel) a.push('--build-model', o.buildModel);
  if (o.coderModel && !o.singleBuilder) a.push('--coder-model', o.coderModel);
  if (o.auditModel) a.push('--audit-model', o.auditModel);
  if (o.singleBuilder) a.push('--single-builder');
  if (o.specReview) a.push('--spec-review');
  if (o.codeReview) a.push('--code-review');
  if (o.council === false) a.push('--no-council');
  for (const d of o.allowRead) a.push('--allow-read', d);
  for (const c of o.requireCmds) a.push('--require-cmd', c);
  for (const t of o.toolkits ?? []) a.push('--toolkit', t);
  if (o.vm) a.push('--vm', o.vm, ...(o.vmNote ? ['--vm-note', o.vmNote] : []));
  if (choice) {
    a.push('--playbook', choice.team.playbook, '--team', choice.teamFile);
    if (choice.requestFile) a.push('--request', choice.requestFile);
  }
  return a;
}

/**
 * The person's change of a project's settings in the GUI. The kind of project (playbook) stays; the next run uses the
 * new settings, a run already going keeps its own.
 */
export function updateOptions(runsRoot: string, change: Partial<ProjectOptions>): Project {
  const p = readProject(runsRoot);
  if (!p) throw new Error('this folder was not created here');
  const { playbook: _ignored, ...rest } = change ?? {};
  const next: Project = { ...p, options: checkOptions({ ...p.options, ...rest, ...(p.options.playbook ? { playbook: p.options.playbook } : {}) }) };
  if (!next.options.playbook) delete next.options.playbook;
  fs.writeFileSync(projectFile(runsRoot), JSON.stringify(next, null, 2) + '\n');
  return next;
}

/** A project that starts from a wish only: an empty work folder, no specification yet (the interviewer drafts one). */
export function createBlank(root: string, name: string, options: Partial<ProjectOptions>, folder?: string, title?: string, now = new Date().toISOString()): Project {
  if (typeof name !== 'string' || !NAME_RE.test(name)) throw new Error('name: lower-case letters, digits and hyphens, up to 40');
  const opts = checkOptions(options ?? {});
  delete opts.playbook;
  const runsRoot = runsRootFor(root, name);
  if (fs.existsSync(runsRoot)) throw new Error(`already exists: ${runsRoot}`);
  const { workdir, existing } = chooseWorkdir(root, name, folder);
  fs.mkdirSync(workdir, { recursive: true });
  fs.mkdirSync(inputsDir(runsRoot), { recursive: true });
  const p: Project = { schema: 1, name, ...(title?.trim() && title.trim() !== name ? { title: title.trim().slice(0, 60) } : {}), ...(existing ? { inPlace: true } : {}), createdAt: now, workdir, runsRoot, options: opts };
  fs.writeFileSync(projectFile(runsRoot), JSON.stringify(p, null, 2) + '\n');
  return p;
}

/** Resuming needs only where the run is: everything else was saved when it started. */
export function resumeArgs(workdir: string, runsRoot: string, runId: string): string[] {
  return ['loop', '--workdir', workdir, '--runs-root', runsRoot, '--id', runId];
}

/** Files of a run the GUI may show: text only, inside the run folder, no hidden or log files. */
export function readRunFile(runRoot: string, rel: string): string {
  const norm = path.normalize(rel);
  if (path.isAbsolute(norm) || norm.startsWith('..') || norm.split(path.sep).some((s) => s.startsWith('.')) || !/\.(md|json|txt)$/.test(norm)) throw new Error('not a viewable file');
  const real = fs.realpathSync(path.join(runRoot, norm));
  if (path.relative(fs.realpathSync(runRoot), real).startsWith('..')) throw new Error('not a viewable file');
  const st = fs.statSync(real);
  if (!st.isFile() || st.size > 2_000_000) throw new Error('not a viewable file');
  return fs.readFileSync(real, 'utf8');
}

/** The run's readable reports, for the GUI's file list. */
export function runFiles(runRoot: string): string[] {
  const out: string[] = [];
  for (const f of ['STATUS.md', 'summary.md']) if (fs.existsSync(path.join(runRoot, f))) out.push(f);
  for (const sub of ['loop/councils', 'loop/reports', 'loop/audits', 'loop/code-reviews']) {
    const d = path.join(runRoot, sub);
    if (fs.existsSync(d)) for (const f of fs.readdirSync(d).sort()) if (/\.(md|json)$/.test(f)) out.push(`${sub}/${f}`);
  }
  for (const f of ['INSPECTION.md', 'inspection.json', 'fix-request.md', 'spec-review.md', 'request.md', 'team.json']) if (fs.existsSync(path.join(runRoot, 'loop', f))) out.push(`loop/${f}`);
  return out;
}

/** Last lines of a text file (the run's console log). */
export function tail(file: string, lines = 200): string {
  if (!fs.existsSync(file)) return '';
  const st = fs.statSync(file);
  const fd = fs.openSync(file, 'r');
  const len = Math.min(st.size, 256_000);
  const buf = Buffer.alloc(len);
  fs.readSync(fd, buf, 0, len, st.size - len);
  fs.closeSync(fd);
  return buf.toString('utf8').split('\n').slice(-lines).join('\n');
}

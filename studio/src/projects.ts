/**
 * Projects for the GUI: a project is a work folder anywhere plus its records folder `projects/<name>` in the studio folder,
 * which holds `project.json` and the inputs (`project/spec.md`, `project/criteria.json`, optional `project/rules.md`).
 * Records folders without `project.json` (runs started from the command line) are listed too, for monitoring and resuming.
 * Everything here is plain file I/O; starting processes lives in serve.ts.
 */
import { once } from './once.ts';
import { checkProtect, isRunningStudio, protectedFiles, RUNNING_STUDIO } from './protect.ts';
import { REVIEWERS } from './review.ts';
import { freeRulesFile, ownRulesDir, RULE_NAME, sharedRulesDir, type RuleChoice } from './rules.ts';
import { TOOLKITS } from './toolkits.ts';
import { checkAnswerKey, type AnswerKey } from './inspect.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { webCapable, type Effort } from './models.ts';
import { atWork, isAlive, LOCK_NAME, lockState } from './runLock.ts';
import { PRESET_ID, presetPath, rolesArgs } from './roles.ts';
import { parseCriteria, type Criteria } from './criteria.ts';
import type { LoopState } from './loopState.ts';
import { homeOf, projectsDir, workBase } from './places.ts';
import { maskSecrets } from './secrets.ts';
import type { Team } from './dispatch.ts';

export interface ProjectOptions {
  /** A saved combination of models and billing (roles.ts). Absent = the person's choice for all projects. The models below win over it. */
  preset?: string;
  /** Lead (plans) or the single builder. Empty = the combination's. */
  buildModel: string;
  /** Writes the code. Empty = the combination's. Ignored with singleBuilder. */
  coderModel: string;
  auditModel: string;
  singleBuilder: boolean;
  specReview: boolean;
  codeReview: boolean;
  /** Let a council meet when the work is stuck (default on). */
  council: boolean;
  /** false = nothing is learned from this project's runs (trials). Absent = yes. */
  learn?: false;
  maxCostUsd: number;
  maxRounds: number;
  /** Minutes one role may work before it is cut off. Absent = DEFAULT_ROLE_MIN. */
  roleMinutes?: number;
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
  /** Look at the app on a virtual display of this Mac (Agent Screen, screen.ts) instead of in the VM. For apps made of standard controls. */
  screen?: 'agent-screen';
  /** The project's own test command (e.g. `swift test --no-parallel`): run once on the starting version in the VM. */
  testCmd?: string;
  /** Where its runs work. Absent = on this Mac. */
  place?: 'cloud';
  /** In the cloud: the command that prepares the folder there before the run, with the network (npm ci). */
  cloudSetup?: string;
  /** The studio runs testCmd for the roles on this Mac, in a confinement of its own (hostTests.ts). */
  hostTests?: true;
  /** The project's own command that builds what the person can open (product.ts), e.g. scripts/build_app.sh. */
  buildCmd?: string;
  /** Files the roles may not change (protect.ts). Absent = none, or the studio's own guards in a copy of the studio. */
  protect?: string[];
  /** Each run that changes files works on a branch of its own. Absent = on the current branch. */
  ownBranch?: true;
  /** Each run that changes files works in a copy of the folder (workCopy.ts), which takes the result in when the person says so. Absent = in the folder itself. */
  workCopy?: true;
  /** Approved skills of the person's library (skillLibrary.ts) for the makers and for the auditor. */
  skills?: { build: string[]; audit: string[] };
  /** Rules (rules.ts) this project always or never uses; the others go by the files in the work folder. */
  rules?: Record<string, RuleChoice>;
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

export const DEFAULT_ROLE_MIN = 45;

export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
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
 * The work folder of a new project: under workBase by default, or a folder the person chose anywhere. A folder that
 * already holds files is used in place (`existing`): the runs commit there, after a git check the person sees
 * (gitOps.gitCheck). Never the home folder or above it, a system folder, a hidden settings folder of the home, the
 * studio's records, or a folder another project already works in. `emptyOnly` is for a destination (an imported copy).
 */
export function chooseWorkdir(root: string, name: string, folder?: string, opts: { home?: string; emptyOnly?: boolean } = {}): { workdir: string; existing: boolean } {
  const home = opts.home ?? os.homedir();
  const realRoot = fs.realpathSync(root);
  if (!folder) {
    const w = path.join(workBase(realRoot), name);
    if (fs.existsSync(w)) throw new Error(`もうあります: ${w}（そのフォルダを使うときは、作業フォルダに指定してください）`);
    return { workdir: w, existing: false };
  }
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw new Error('作業フォルダは絶対パスで書いてください');
  const norm = path.resolve(folder);
  let parent: string;
  try { parent = fs.realpathSync(path.dirname(norm)); } catch { throw new Error(`その場所がありません: ${path.dirname(norm)}`); }
  const w = path.join(parent, path.basename(norm));
  const parts = w.split(path.sep).filter(Boolean);
  const h = fs.realpathSync(home);
  const inHome = !path.relative(h, w).startsWith('..');
  if (parts.length < 3 || w === h || !path.relative(w, h).startsWith('..') || (!inHome && SYSTEM_TOPS.includes(parts[0]!))) throw new Error(`ここは作業フォルダにできません: ${w}`);
  if (inHome && HOME_KEEP.includes(path.relative(h, w).split(path.sep)[0]!)) throw new Error(`ここは作業フォルダにできません: ${w}`);
  if (/-studio-(runs|snapshots)$/.test(w) || w.split(path.sep).some((s) => /-studio-(runs|snapshots)$/.test(s))) throw new Error('studio の記録の中は、作業フォルダにできません');
  if (isRunningStudio(w)) throw new Error(RUNNING_STUDIO);
  if (!fs.existsSync(w)) return { workdir: w, existing: false };
  if (!fs.statSync(w).isDirectory()) throw new Error(`フォルダではありません: ${w}`);
  const real = fs.realpathSync(w);
  const other = listProjects(realRoot).find((p) => p.managed && fs.existsSync(p.workdir) && fs.realpathSync(p.workdir) === real);
  if (other) throw new Error(`別のプロジェクト（${other.name}）が使っているフォルダです: ${w}`);
  const files = fs.readdirSync(w).filter((f) => f !== '.DS_Store');
  if (files.length && opts.emptyOnly) throw new Error(`フォルダが空ではありません: ${w}`);
  return { workdir: real, existing: files.length > 0 };
}

/** Records always live in the studio folder, whatever the work folder. */
export function runsRootFor(root: string, name: string): string {
  const dir = projectsDir(fs.realpathSync(root));
  // Its records are being packed or unpacked right now (archive.ts).
  if (['archiving', 'restoring'].some((w) => fs.existsSync(path.join(dir, `.${w}-${name}`)))) throw new Error(`同じ名前のプロジェクトをアーカイブしているか、戻しているところです: ${name}`);
  return path.join(dir, name);
}

/** The person renames a project: only the name shown changes (folders and run ids keep the fixed key). */
export function setTitle(runsRoot: string, title: string): Project {
  const p = readProject(runsRoot);
  if (!p) throw new Error('このプロジェクトは、この画面で作ったものではないため、ここからは操作できません');
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 60 || /[\n\r]/.test(title)) throw new Error('表示名は1行で60文字までにしてください');
  const { title: _old, ...rest } = p;
  const next: Project = title.trim() === p.name ? rest : { ...rest, title: title.trim() };
  fs.writeFileSync(projectFile(runsRoot), JSON.stringify(next, null, 2) + '\n');
  return next;
}

/** Checks the options a person typed; throws one Error listing every problem. */
export function checkOptions(o: Partial<ProjectOptions>): ProjectOptions {
  const d = { ...defaultOptions(), ...o };
  const errs: string[] = [];
  for (const k of ['buildModel', 'coderModel', 'auditModel'] as const) if (typeof d[k] !== 'string' || !MODEL_RE.test(d[k])) errs.push(`モデルの名前が正しくありません: ${String(d[k])}`);
  if (!d.preset) delete d.preset; else if (typeof d.preset !== 'string' || !PRESET_ID.test(d.preset)) errs.push('モデルの組み合わせの選び方が正しくありません');
  for (const k of ['singleBuilder', 'specReview', 'codeReview', 'council'] as const) d[k] = d[k] === true;
  if (d.learn !== false) delete d.learn;
  if (d.ownBranch !== true) delete d.ownBranch;
  if (d.workCopy !== true) delete d.workCopy;
  if (d.screen !== 'agent-screen') delete d.screen;
  d.maxCostUsd = Number(d.maxCostUsd); d.maxRounds = Number(d.maxRounds);
  if (!(d.maxCostUsd > 0 && d.maxCostUsd <= 100)) errs.push('費用の上限は0より大きく100ドルまでにしてください');
  if (!(Number.isInteger(d.maxRounds) && d.maxRounds >= 1 && d.maxRounds <= 10)) errs.push('巡数の上限は1〜10にしてください');
  if (d.roleMinutes !== undefined) {
    d.roleMinutes = Number(d.roleMinutes);
    if (!(Number.isInteger(d.roleMinutes) && d.roleMinutes >= 15 && d.roleMinutes <= 240)) errs.push('役の持ち時間は15〜240分にしてください');
    if (d.roleMinutes === DEFAULT_ROLE_MIN) delete d.roleMinutes;
  }
  if (!Array.isArray(d.allowRead) || !d.allowRead.every((p) => typeof p === 'string' && path.isAbsolute(p))) errs.push('読み取り専用のフォルダは絶対パスで書いてください');
  if (!Array.isArray(d.requireCmds) || !d.requireCmds.every((c) => typeof c === 'string' && CMD_RE.test(c))) errs.push('確かめるコマンドは、名前だけを書いてください');
  if (!Array.isArray(d.toolkits) || !d.toolkits.every((t) => typeof t === 'string' && t in TOOLKITS)) errs.push(`道具の組は次から選んでください: ${Object.keys(TOOLKITS).join(', ')}`);
  if (d.playbook !== undefined && d.playbook !== 'inspect') errs.push('プロジェクトの種類が正しくありません');
  if (typeof d.vm !== 'string' || !/^[A-Za-z0-9._-]{0,64}$/.test(d.vm)) errs.push('VM の名前には、英数字と . - _ だけが使えます');
  if (Array.isArray(d.toolkits) && d.toolkits.includes('android') && !d.vm) errs.push('Android のビルドは VM の中で行います。VM の名前も入れてください（無ければ、左の一覧の「VM」から作れます）');
  if (typeof d.vmNote !== 'string' || d.vmNote.length > 1000) errs.push('VM の説明は1000文字までにしてください');
  if (d.testCmd !== undefined && (typeof d.testCmd !== 'string' || d.testCmd.length > 300 || /[\n\r]/.test(d.testCmd))) errs.push('テストのコマンドは1行で300文字までにしてください');
  if (d.testCmd === '') delete d.testCmd;
  if (d.buildCmd !== undefined && (typeof d.buildCmd !== 'string' || d.buildCmd.length > 300 || /[\n\r]/.test(d.buildCmd))) errs.push('アプリを作るコマンドは1行で300文字までにしてください');
  if (!d.buildCmd) delete d.buildCmd;
  if (d.place !== 'cloud') delete d.place;
  if (d.cloudSetup !== undefined && (typeof d.cloudSetup !== 'string' || d.cloudSetup.length > 300 || /[\n\r]/.test(d.cloudSetup))) errs.push('クラウドの準備のコマンドは1行で300文字までにしてください');
  if (!d.cloudSetup) delete d.cloudSetup;
  if (d.hostTests !== true) delete d.hostTests; else if (!d.testCmd) errs.push('studio にテストを流させるには、テストのコマンドも書いてください（例: swift test）');
  if (d.protect !== undefined) try { d.protect = checkProtect(d.protect); } catch (e) { errs.push((e as Error).message); }
  const skillList = (l: unknown) => Array.isArray(l) && l.length <= 10 && l.every((n) => typeof n === 'string' && SKILL_NAME.test(n));
  if (d.skills !== undefined && !(skillList(d.skills?.build) && skillList(d.skills?.audit))) errs.push('スキルの選び方が正しくありません（役ごとに10個まで）');
  else if (d.skills) { if (d.skills.build.length + d.skills.audit.length) d.skills = { build: [...d.skills.build], audit: [...d.skills.audit] }; else delete d.skills; }
  if (d.rules !== undefined && !(d.rules && typeof d.rules === 'object' && Object.entries(d.rules).every(([n, c]) => RULE_NAME.test(n) && (c === 'always' || c === 'never')))) errs.push('ルールの選び方が正しくありません');
  else if (d.rules && !Object.keys(d.rules).length) delete d.rules;
  if (errs.length) throw new Error(errs.join('; '));
  return d;
}

/** Creates the work folder (empty) and the records folder with the inputs. Refuses to touch anything that exists. */
export function createProject(root: string, input: NewProject, now = new Date().toISOString()): Project {
  const errs: string[] = [];
  if (typeof input.name !== 'string' || !NAME_RE.test(input.name)) errs.push('名前は、英小文字・数字・ハイフンで40文字までにしてください');
  if (typeof input.spec !== 'string' || !input.spec.trim()) errs.push('仕様が空です');
  let criteria: Criteria | null = null;
  try { criteria = parseCriteria(input.criteria); } catch (e) { errs.push((e as Error).message); }
  let options: ProjectOptions | null = null;
  try { options = checkOptions(input.options ?? {}); if (options.preset) presetPath(root, options.preset); } catch (e) { errs.push((e as Error).message); }
  if (errs.length) throw new Error(errs.join('; '));
  const runsRoot = runsRootFor(root, input.name);
  if (fs.existsSync(runsRoot)) throw new Error(`同じ名前のプロジェクトがもうあります: ${runsRoot}`);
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

export interface AdoptInspection { name: string; request: string; expect?: unknown; options?: Partial<ProjectOptions>; update?: boolean; /** Absent = where a new project's folder would be. */ workdir?: string }

/**
 * An inspection project for a work folder that already exists (made by a preparation script, such as
 * trials/quadfinder/prepare-a.sh). The folder is not touched; only the records folder is created.
 */
export function adoptInspection(root: string, input: AdoptInspection, now = new Date().toISOString()): Project {
  const errs: string[] = [];
  if (typeof input.name !== 'string' || !NAME_RE.test(input.name)) errs.push('名前は、英小文字・数字・ハイフンで40文字までにしてください');
  if (typeof input.request !== 'string' || !input.request.trim()) errs.push('点検する内容（依頼）が空です');
  let key: AnswerKey | null = null;
  if (input.expect !== undefined) try { key = checkAnswerKey(input.expect); } catch (e) { errs.push((e as Error).message); }
  let options: ProjectOptions | null = null;
  try { options = checkOptions({ ...input.options, playbook: 'inspect' }); } catch (e) { errs.push((e as Error).message); }
  if (errs.length) throw new Error(errs.join('; '));
  const workdir = input.workdir ? path.resolve(input.workdir) : path.join(workBase(fs.realpathSync(root)), input.name);
  if (!fs.existsSync(workdir) || !fs.statSync(workdir).isDirectory()) throw new Error(`点検する作業フォルダがありません: ${workdir}`);
  const runsRoot = runsRootFor(root, input.name);
  const old = readProject(runsRoot);
  if (old && !input.update) throw new Error(`もうプロジェクトになっています: ${runsRoot}`);
  if (old && old.options.playbook !== 'inspect') throw new Error(`点検のプロジェクトではありません: ${runsRoot}`);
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
  try { return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as Project) : null; } catch { return null; } // one broken file must not hide every project
}

/** What the GUI keeps next to a run it started (the process to stop, the log to show). */
export interface GuiRun { pid: number; startedAt: string; log: string; action: 'start' | 'resume' }
export const guiFile = (runRoot: string) => path.join(runRoot, 'gui.json');

export { isAlive };
export function readGui(file: string): GuiRun | null {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as GuiRun; } catch { return null; }
}
/** The process working on a run and when it began, or null. */
export const workingOn = (runRoot: string) => once(`working ${runRoot}`, () => atWork(runRoot, readGui(guiFile(runRoot))));
export const runningPid = (runRoot: string): number | null => workingOn(runRoot)?.pid ?? null;

export interface RunBrief {
  id: string;
  /** done / aborted:<reason> / running / stopped (unfinished and no live process) / new */
  status: string;
  costUsd: number;
  maxCostUsd: number | null;
  rounds: number;
  passHistory: number[];
  criteria: number | null;
  /** At work, but too busy to say so for a while (runLock.ts). */
  quiet: boolean;
  /** Newest activity in the run folder (ms since epoch). */
  lastActivity: number;
  /** The roles at work (or cut off), in the order they were started. */
  active: ActiveRole[];
  /** It waits for a subscription window. */
  wait: { until: string; why: string } | null;
}

/** A role at work: which model it runs on, since when, and when its log last grew. `checking` = its confinement is being checked, there is no log yet. */
export interface ActiveRole { role: string; seat: string; model: string | null; startedAt: number; lastAt: number; /** Its log in rounds/, without the ending. */ log: string; checking?: boolean }

type RoleSetting = { model: string; effort?: Effort };
/** The model and effort a role of this run is set to use (the model it really used is in its log and record). */
export function configuredRole(s: LoopState | null, role: string): RoleSetting | null {
  const c = s?.config;
  if (!c) return null;
  if (role === 'code' || role === 'fix') return c.coder ?? c.build ?? null;
  if (role === 'lens-code-review') return c.review ?? c.audit ?? null;
  if (role === 'audit' || role === 'verify' || role === 'learn' || role === 'lens-spec-review' || role === 'scenarios') return c.audit ?? null;
  if (role === 'council' || role === 'dissent' || role === 'chair') { const m = role === 'chair' ? s.councilNow?.chair : role === 'dissent' ? s.councilNow?.dissent : null; return m ? { model: m, ...(c.council?.effort ? { effort: c.council.effort } : {}) } : null; }
  if (role === 'research') return c.build ? webCapable(c.build) : null;
  return c.build ?? null;
}
export const configuredModel = (s: LoopState | null, role: string): string | null => configuredRole(s, role)?.model ?? null;

const STEPS_SHOWN = ['build', 'plan', 'code', 'lens-code-review', 'fix', 'audit', 'inspect', 'verify', ...REVIEWERS.map((r) => r.role)];
/** The models of the roles a round is made of, to show what comes next before it starts. */
export const roleModels = (s: LoopState | null): Record<string, string | null> => Object.fromEntries(STEPS_SHOWN.map((r) => [r, configuredModel(s, r)]));
/** The effort each of them was given; a role without one uses its model's default. */
export const roleEfforts = (s: LoopState | null): Record<string, Effort> => Object.fromEntries([...STEPS_SHOWN, 'council', 'dissent', 'chair', 'learn', 'lens-spec-review', 'scenarios'].flatMap((r) => {
  const e = r === 'council' ? s?.config?.council?.effort : configuredRole(s, r)?.effort;
  return e ? [[r, e]] : [];
}));

/** The model named at the start of a role's log: the studio's own header, or the first line of Claude Code. */
function modelInLog(file: string): string | null {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(64_000);
    for (const line of buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0)).split('\n')) {
      if (!line.includes('"model"')) continue;
      try { const e = JSON.parse(line); if ((e.type === 'studio.header' || e.subtype === 'init') && typeof e.model === 'string') return e.model; } catch { /* half written */ }
    }
  } finally { fs.closeSync(fd); }
  return null;
}

function newestMtime(dir: string, depth = 2): number {
  if (!fs.existsSync(dir)) return 0;
  let m = fs.statSync(dir).mtimeMs;
  if (depth === 0) return m;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === LOCK_NAME) continue; // touched all the time, whatever the run does
    const p = path.join(dir, e.name);
    m = Math.max(m, e.isDirectory() ? newestMtime(p, depth - 1) : fs.statSync(p).mtimeMs);
  }
  return m;
}

/** The roles the loop says are at work. */
export function activeRoles(runRoot: string, s: LoopState | null = null): ActiveRole[] {
  if (!s?.running) { const one = newestOpen(runRoot, s); return one ? [one] : []; }
  return s.running.map((r) => {
    const log = `${String(r.n).padStart(2, '0')}-${r.role}`;
    const file = path.join(runRoot, 'rounds', `${log}.jsonl`);
    const at = Date.parse(r.startedAt);
    if (!fs.existsSync(file)) return { role: r.role, seat: r.seat, model: r.model, startedAt: at, lastAt: at, log, checking: true };
    const st = fs.statSync(file);
    return { role: r.role, seat: r.seat, model: modelInLog(file) ?? r.model, startedAt: at, lastAt: st.mtimeMs, log };
  });
}
/** Runs from before the loop wrote that down, and helpers. Only the newest log counts: one left open by an earlier crash is not what runs after a resume. */
function newestOpen(runRoot: string, s: LoopState | null): ActiveRole | null {
  const rounds = path.join(runRoot, 'rounds');
  if (!fs.existsSync(rounds)) return null;
  const names = fs.readdirSync(rounds);
  const last = names.filter((n) => n.endsWith('.jsonl')).sort((a, b) => parseInt(a, 10) - parseInt(b, 10)).pop();
  if (!last || names.includes(last.replace(/\.jsonl$/, '.record.json'))) return null;
  const file = path.join(rounds, last);
  const st = fs.statSync(file);
  const role = last.replace(/\.jsonl$/, '').replace(/^\d+-/, '');
  return { role, seat: role, model: modelInLog(file) ?? configuredModel(s, role), startedAt: st.birthtimeMs || st.ctimeMs, lastAt: st.mtimeMs, log: last.replace(/\.jsonl$/, '') };
}

export function readState(runRoot: string): LoopState | null {
  const f = path.join(runRoot, 'loop', 'state.json');
  return once(f, () => { try { return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as LoopState) : null; } catch { return null; } });
}

export const runBrief = (runRoot: string): RunBrief => once(`brief ${runRoot}`, () => briefOf(runRoot));
function briefOf(runRoot: string): RunBrief {
  const s = readState(runRoot);
  const work = workingOn(runRoot);
  const running = work !== null;
  // A process that began after the run had ended is taking it up again; one from before is only finishing off.
  const over = s?.final && !(work && Date.parse(work.startedAt) > Date.parse(s.final.at)) ? s.final : null;
  let criteria: number | null = null;
  try { criteria = (JSON.parse(fs.readFileSync(path.join(runRoot, 'loop', 'criteria.json'), 'utf8')) as Criteria).items.length; } catch { /* not started */ }
  const status = over ? (over.kind === 'done' ? 'done' : `aborted:${over.reason}`) : running ? 'running' : s?.waiting ? 'waiting' : s || readGui(guiFile(runRoot)) ? 'stopped' : 'new'; // started from the GUI and gone without a state: it never got going
  const active = s?.final ? [] : activeRoles(runRoot, s);
  return {
    id: path.basename(runRoot), status, costUsd: s?.costUsd ?? 0, maxCostUsd: s?.config.limits.maxCostUsd ?? null,
    rounds: s ? new Set(s.attempts.map((a) => a.round)).size : 0, passHistory: s?.passHistory ?? [], criteria,
    lastActivity: newestMtime(runRoot), active, wait: running && s?.planWait ? s.planWait : null, quiet: running && !!lockState(runRoot)?.quiet,
  };
}

export interface ProjectBrief { name: string; runsRoot: string; workdir: string; managed: boolean; project: Project | null; runs: RunBrief[]; request?: string }

/** Started from the command line, so without project.json: the folder its newest run worked in. */
const workdirOf = (runsRoot: string, runs: RunBrief[]) => runs.map((r) => readState(path.join(runsRoot, 'runs', r.id))?.config.workdir).find(Boolean);

/** Every project of the studio folder `root`, newest run first inside each. */
export const listProjects = (root: string): ProjectBrief[] => once(`projects ${root}`, () => projectsIn(root));
function projectsIn(root: string): ProjectBrief[] {
  const dir = projectsDir(root);
  if (!fs.existsSync(dir)) return [];
  const out: ProjectBrief[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const runsRoot = path.join(dir, e.name);
    const name = e.name;
    const runsDir = path.join(runsRoot, 'runs');
    const runs = fs.existsSync(runsDir)
      ? fs.readdirSync(runsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => runBrief(path.join(runsDir, d.name)))
      : [];
    runs.sort((a, b) => b.lastActivity - a.lastActivity);
    const project = readProject(runsRoot);
    const req = path.join(inputsDir(runsRoot), 'request.md');
    const request = project?.options.playbook === 'inspect' && fs.existsSync(req) ? fs.readFileSync(req, 'utf8') : undefined;
    out.push({ name, runsRoot, workdir: project?.workdir ?? workdirOf(runsRoot, runs) ?? path.join(workBase(root), name), managed: !!project, project, runs, ...(request !== undefined ? { request } : {}) });
  }
  return out.sort((a, b) => (b.runs[0]?.lastActivity ?? 0) - (a.runs[0]?.lastActivity ?? 0));
}

/** The part of a run's name the person may choose: it also names folders and a git branch. */
export const RUN_TAG = /^(?!.*\.lock$)(?=.{1,40}$)[A-Za-z0-9]+([._-][A-Za-z0-9]+)*$/;
export const RUN_TAG_HELP = '実行の名前には、英数字と、その間の . - _ だけが使えます（40文字まで）';

/**
 * A run id for a new start: `<project>-<tag>`, the tag being the playbook's id or the person's own word. Only when that
 * name is taken does it get a number, from 2. The Mac's disk ignores case, so names that differ only in case are the same.
 */
export function nextRunId(p: Project, tag: string): string {
  if (!RUN_TAG.test(tag)) throw new Error(RUN_TAG_HELP);
  const dir = path.join(p.runsRoot, 'runs');
  const have = new Set((fs.existsSync(dir) ? fs.readdirSync(dir) : []).map((n) => n.toLowerCase()));
  // `<run>-fix`, `<run>-fix-2`... are kept for the fixes of that run's findings (fixChain.ts).
  const wanted = `${p.name}-${tag}`;
  const of = /^(.+)-fix(-\d+)?$/.exec(wanted.toLowerCase());
  const base = of && have.has(of[1]!) ? `${wanted}-other` : wanted;
  let id = base;
  for (let n = 2; have.has(id.toLowerCase()); n++) id = `${base}-${n}`;
  return id;
}

/** A dispatcher's team chosen for this run: it replaces the project's options for the run (not the toolchain or the VM). */
export interface TeamChoice { team: Team; teamFile: string; requestFile: string | null }

/** The project's skills, as flags for the loop. */
export function skillArgs(p: Project): string[] {
  const s = p.options.skills;
  return s ? ['--skills-root', homeOf(p.runsRoot), ...s.build.flatMap((n) => ['--skill-build', n]), ...s.audit.flatMap((n) => ['--skill-audit', n])] : [];
}

/** The person's rules (see rules.ts). Which of them a run gets is decided when it starts, from its work folder. */
export function ruleArgs(p: Project): string[] {
  const free = freeRulesFile(p.runsRoot);
  return ['--rules-shared', sharedRulesDir(homeOf(p.runsRoot)), '--rules-own', ownRulesDir(p.runsRoot),
    ...Object.entries(p.options.rules ?? {}).flatMap(([n, c]) => ['--rule-choice', `${n}=${c}`]), ...(fs.existsSync(free) ? ['--rules', free] : []), ...protectArgs(p), ...buildArgs(p)];
}

/** An inspection: the request and the answer key live in the records folder, where no role can read them. */
/** Where the roles look at the app. */
export const guestArgs = (o: ProjectOptions): string[] => [...(o.vm ? ['--vm', o.vm, ...(o.vmNote ? ['--vm-note', o.vmNote] : [])] : []), ...(o.screen ? ['--screen', o.screen] : []), ...hostTestArgs(o)];

function inspectArgs(p: Project, runId: string, maxCostUsd?: number): string[] {
  const o = p.options;
  const a = ['loop', '--playbook', 'inspect', '--workdir', p.workdir, '--runs-root', p.runsRoot, '--id', runId, ...rolesArgs(homeOf(p.runsRoot), p.options.preset), ...skillArgs(p),
    '--request', path.join(inputsDir(p.runsRoot), 'request.md'), '--max-cost', String(maxCostUsd ?? o.maxCostUsd)];
  const key = path.join(inputsDir(p.runsRoot), 'expect.json');
  if (fs.existsSync(key)) a.push('--expect', key);
  if (o.buildModel) a.push('--build-model', o.buildModel);
  if (o.auditModel) a.push('--audit-model', o.auditModel);
  a.push(...toolArgs(o));
  return a;
}

/** A quick fix of the findings an inspection run's person chose (see fixFromInspection.ts), on the same work folder. */
export function fixArgs(p: Project, plan: { runId: string; request: string; spec: string; criteria: string }, maxCostUsd: number): string[] {
  const o = p.options;
  const a = ['loop', '--playbook', 'quick-fix', '--workdir', p.workdir, '--runs-root', p.runsRoot, '--id', plan.runId, ...rolesArgs(homeOf(p.runsRoot), p.options.preset), ...skillArgs(p),
    '--request', plan.request, '--spec', plan.spec, '--criteria', plan.criteria, '--max-cost', String(maxCostUsd), '--compare-base',
    '--code-review']; // a fix to existing code always gets an independent review (what the change makes grow, among others)
  a.push(...ruleArgs(p));
  if (o.coderModel) a.push('--coder-model', o.coderModel);
  if (o.auditModel) a.push('--audit-model', o.auditModel);
  a.push(...toolArgs(o));
  a.push(...guestArgs(o));
  if (o.testCmd && !o.hostTests) a.push('--test-cmd', o.testCmd);
  a.push(...branchArgs(o));
  return a;
}

/** Arguments for `studio loop` (no shell is involved; each value is one argument). */
export function loopArgs(p: Project, runId: string, maxCostUsd?: number, choice?: TeamChoice): string[] {
  if (p.options.playbook === 'inspect') return inspectArgs(p, runId, maxCostUsd);
  const t = choice?.team;
  const o: ProjectOptions = t
    ? { ...p.options, buildModel: t.models.build, coderModel: t.models.coder, auditModel: t.models.audit, singleBuilder: false, specReview: t.specReview, codeReview: t.codeReview, council: t.council, maxRounds: t.maxRounds }
    : p.options;
  const a = ['loop', '--workdir', p.workdir, '--runs-root', p.runsRoot, '--id', runId, ...rolesArgs(homeOf(p.runsRoot), p.options.preset), ...skillArgs(p),
    '--spec', path.join(inputsDir(p.runsRoot), 'spec.md'), '--criteria', path.join(inputsDir(p.runsRoot), 'criteria.json'),
    '--max-cost', String(maxCostUsd ?? o.maxCostUsd), '--max-rounds', String(o.maxRounds)];
  a.push(...ruleArgs(p));
  a.push(...modelArgs(o));
  if (o.singleBuilder) a.push('--single-builder');
  if (o.specReview) a.push('--spec-review');
  if (o.codeReview) a.push('--code-review');
  if (o.council === false) a.push('--no-council');
  a.push(...toolArgs(o));
  a.push(...guestArgs(o));
  a.push(...branchArgs(o));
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
  if (!p) throw new Error('このプロジェクトは、この画面で作ったものではないため、ここからは操作できません');
  const { playbook: _ignored, ...rest } = change ?? {};
  const next: Project = { ...p, options: checkOptions({ ...p.options, ...rest, ...(p.options.playbook ? { playbook: p.options.playbook } : {}) }) };
  if (!next.options.playbook) delete next.options.playbook;
  if (next.options.preset) presetPath(homeOf(runsRoot), next.options.preset);
  fs.writeFileSync(projectFile(runsRoot), JSON.stringify(next, null, 2) + '\n');
  return next;
}

/** A project that starts from a wish only: an empty work folder, no specification yet (the interviewer drafts one). */
export function createBlank(root: string, name: string, options: Partial<ProjectOptions>, folder?: string, title?: string, now = new Date().toISOString()): Project {
  if (typeof name !== 'string' || !NAME_RE.test(name)) throw new Error('名前は、英小文字・数字・ハイフンで40文字までにしてください');
  const opts = checkOptions(options ?? {});
  delete opts.playbook;
  if (opts.preset) presetPath(root, opts.preset);
  const runsRoot = runsRootFor(root, name);
  if (fs.existsSync(runsRoot)) throw new Error(`同じ名前のプロジェクトがもうあります: ${runsRoot}`);
  const { workdir, existing } = chooseWorkdir(root, name, folder);
  fs.mkdirSync(workdir, { recursive: true });
  fs.mkdirSync(inputsDir(runsRoot), { recursive: true });
  const p: Project = { schema: 1, name, ...(title?.trim() && title.trim() !== name ? { title: title.trim().slice(0, 60) } : {}), ...(existing ? { inPlace: true } : {}), createdAt: now, workdir, runsRoot, options: opts };
  fs.writeFileSync(projectFile(runsRoot), JSON.stringify(p, null, 2) + '\n');
  return p;
}

/**
 * Resuming needs only where the run is: everything else was saved when it started. A run that stopped before the work
 * (a failed preflight) also gets the project's settings as they are now, because changing them is how it gets unstuck.
 */
/** Another run of the project that has changed the work folder since `at`: an older run must not go on over it. */
export function laterRun(runRoot: string, at: string, counts: (s: LoopState) => boolean = () => true): string | null {
  const dir = path.dirname(runRoot);
  for (const e of fs.readdirSync(dir)) {
    if (e === path.basename(runRoot)) continue;
    const s = readState(path.join(dir, e));
    if (s && s.createdAt > at && s.attempts?.some((a) => a.runs.length) && counts(s)) return e;
  }
  return null;
}
export function resumeArgs(workdir: string, runsRoot: string, runId: string, settings: Project | null = null): string[] {
  const p = readProject(runsRoot);
  const a = ['loop', '--workdir', workdir, '--runs-root', runsRoot, '--id', runId, ...(p ? [...timeArgs(p.options.roleMinutes ?? DEFAULT_ROLE_MIN), ...hostTestArgs(p.options), ...protectArgs(p), ...buildArgs(p), '--tools-now', ...(settings ? [] : placeArgs(p.options))] : [])];
  return settings ? [...a, '--new-settings', ...rolesArgs(homeOf(runsRoot), settings.options.preset), ...modelArgs(settings.options), ...toolArgs({ ...settings.options, roleMinutes: undefined })] : a;
}
/** Where a run that changes files commits: a copy of the folder (which has a branch of its own), a branch of its own, or the current branch. The cloud has its own copy. */
export const worksInCopy = (o: ProjectOptions): boolean => o.workCopy === true && o.place !== 'cloud';
export const branchArgs = (o: ProjectOptions): string[] => (worksInCopy(o) ? ['--in-copy'] : o.ownBranch ? ['--own-branch'] : []);
/** `=`: a command may begin with a dash. */
const buildArgs = (p: Project): string[] => (p.options.buildCmd ? [`--build-cmd=${p.options.buildCmd}`] : []);
/** One empty entry = none: a resumed run takes the list as it is now, also when it was emptied. */
const protectArgs = (p: Project): string[] => { const l = protectedFiles(p); return (l.length ? l : ['']).map((e) => `--protect=${e}`); };
/** Also for a run that is resumed: the person may have switched it on because the run got stuck without it. */
const hostTestArgs = (o: ProjectOptions): string[] => (o.hostTests && o.testCmd ? ['--host-tests', '--test-cmd', o.testCmd] : []);
const modelArgs = (o: ProjectOptions): string[] => [
  ...(o.buildModel ? ['--build-model', o.buildModel] : []), ...(o.coderModel && !o.singleBuilder ? ['--coder-model', o.coderModel] : []), ...(o.auditModel ? ['--audit-model', o.auditModel] : []),
];
/** What the roles find on this Mac: folders to read, commands that must run, tool sets. */
const placeArgs = (o: ProjectOptions): string[] => [...o.allowRead.flatMap((d) => ['--allow-read', d]), ...o.requireCmds.flatMap((c) => ['--require-cmd', c]), ...(o.toolkits ?? []).flatMap((t) => ['--toolkit', t])];
/** The time for one role, and for the whole run in step with it (six of them, as in DEFAULT_LIMITS). */
const timeArgs = (min: number): string[] => ['--timeout-min', String(min), '--total-min', String(min * 6)];
const toolArgs = (o: ProjectOptions): string[] => [
  ...(o.roleMinutes ? timeArgs(o.roleMinutes) : []),
  ...placeArgs(o), ...(o.learn === false ? ['--no-learn'] : []),
];

/** Files of a run the GUI may show: text only, inside the run folder, no hidden or log files. */
export function readRunFile(runRoot: string, rel: string): string {
  const norm = path.normalize(rel);
  if (path.isAbsolute(norm) || norm.startsWith('..') || norm.split(path.sep).some((s) => s.startsWith('.')) || !/\.(md|json|txt)$/.test(norm)) throw new Error('ここでは開けないファイルです');
  const real = fs.realpathSync(path.join(runRoot, norm));
  if (path.relative(fs.realpathSync(runRoot), real).startsWith('..')) throw new Error('ここでは開けないファイルです');
  const st = fs.statSync(real);
  if (!st.isFile() || st.size > 2_000_000) throw new Error('ここでは開けないファイルです');
  return fs.readFileSync(real, 'utf8');
}

/** The run's readable reports, for the GUI's file list. */
export function runFiles(runRoot: string): string[] {
  const out: string[] = [];
  for (const f of ['STATUS.md', 'summary.md']) if (fs.existsSync(path.join(runRoot, f))) out.push(f);
  for (const sub of ['loop/councils', 'loop/reports', 'loop/audits', 'loop/code-reviews', 'loop/protected']) {
    const d = path.join(runRoot, sub);
    if (fs.existsSync(d)) for (const f of fs.readdirSync(d).sort()) if (/\.(md|json|txt)$/.test(f)) out.push(`${sub}/${f}`);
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
  return maskSecrets(buf.toString('utf8').split('\n').slice(-lines).join('\n'));
}

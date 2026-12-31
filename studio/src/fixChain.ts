/**
 * Many chosen findings, fixed in small groups one after another: each group is a quick-fix run of its own (built,
 * reviewed and audited), and starts from what the group before it left. A failure then costs one group, not all.
 *
 *   <review>/loop/fix/chain.json   the groups in order, the cap for all of them together, and why it stopped
 *   <review>-fix, -fix-2, -fix-3…  the runs
 *
 * `studio fix-chain --run <review>` works through the file. It can be started again at any time: a finished group is
 * passed over, one that was cut off is resumed. With the own-branch option, all groups share the first one's branch.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Audit } from './audit.ts';
import { FIX_SUFFIX, fixDir, prepareFix } from './fixFromInspection.ts';
import { branchOf, changedSince, contains, headOf, isClean } from './gitOps.ts';
import type { Finding, Severity, Verdict } from './inspect.ts';
import { REOPENABLE, type LoopState } from './loopState.ts';
import { builtOver } from './nextRun.ts';
import { fixArgs, guiFile, readGui, readProject, readState, resumeArgs, runBrief, worksInCopy, type GuiRun, type Project } from './projects.ts';
import { atWork, holdRun } from './runLock.ts';

/** Findings in one group: few enough for one builder to do each properly and for the auditor to redo each. */
export const FIX_BATCH = 5;
/** Below this, a further group is not started: it could not get through its audit. */
export const MIN_BATCH_USD = 1;

const RANK: Record<Severity, number> = { critical: 0, major: 1, minor: 2, unknown: 3 };
const fileOf = (f: Finding) => f.where.replace(/`/g, '').split(/[:\s,、（(]/)[0]!;

/**
 * Worst first. Findings in the same file go together, so that two groups do not rework the same code; the rest of a
 * group is filled with others of the same severity.
 */
export function groupFindings(findings: readonly Finding[], verdicts: readonly Verdict[] = [], size = FIX_BATCH): Finding[][] {
  const rank = (f: Finding) => { const v = verdicts.find((x) => x.id === f.id)?.severity; return RANK[v && v !== 'unknown' ? v : f.severity]; };
  let left = [...findings].sort((a, b) => rank(a) - rank(b));
  const out: Finding[][] = [];
  while (left.length) {
    const head = left[0]!;
    const near = (f: Finding) => fileOf(f) !== '' && fileOf(f) === fileOf(head);
    const group = [head, ...left.filter((f) => f !== head && near(f)), ...left.filter((f) => f !== head && !near(f) && rank(f) === rank(head))].slice(0, size);
    out.push(group);
    left = left.filter((f) => !group.includes(f));
  }
  return out;
}

export type ChainStop = 'cost' | 'waiting' | 'stopped' | 'not-started' | 'folder' | 'unchecked' | 'run';
export interface FixChain {
  schema: 1;
  /** For all groups together. */
  capUsd: number;
  baseCommit: string;
  batches: { runId: string; ids: string[] }[];
  /** The branch and commit the next new group stands on; after a stop, the last finished group's accepted or starting commit. */
  branch?: string | null;
  head?: string;
  stopped?: { why: ChainStop; text: string; runId?: string; at: string };
}

const chainFile = (reviewRoot: string) => path.join(fixDir(reviewRoot), 'chain.json');
export const chainGui = (reviewRoot: string) => path.join(fixDir(reviewRoot), 'chain-gui.json');
export const chainLog = (reviewRoot: string) => path.join(fixDir(reviewRoot), 'chain.log');
export const readChain = (reviewRoot: string): FixChain | null => (fs.existsSync(chainFile(reviewRoot)) ? JSON.parse(fs.readFileSync(chainFile(reviewRoot), 'utf8')) as FixChain : null);
export function saveChain(reviewRoot: string, c: FixChain): void {
  fs.mkdirSync(fixDir(reviewRoot), { recursive: true });
  fs.writeFileSync(chainFile(reviewRoot) + '.tmp', JSON.stringify(c, null, 2) + '\n');
  fs.renameSync(chainFile(reviewRoot) + '.tmp', chainFile(reviewRoot));
}
/** The process working through the groups; it keeps its own note in loop/fix, like a run does. */
export const chainPid = (reviewRoot: string): number | null => atWork(fixDir(reviewRoot), readGui(chainGui(reviewRoot)))?.pid ?? null;
export const chainAlive = (reviewRoot: string): boolean => chainPid(reviewRoot) !== null;

export function newChain(reviewId: string, baseCommit: string, groups: readonly (readonly string[])[], capUsd: number): FixChain {
  return { schema: 1, capUsd, baseCommit, batches: groups.map((ids, i) => ({ runId: `${reviewId}${FIX_SUFFIX}${i ? `-${i + 1}` : ''}`, ids: [...ids] })) };
}

/** The review a fix run belongs to, and its place there. Null for any other run. */
export function chainOf(runRoot: string): { reviewRoot: string; n: number; total: number } | null {
  const m = /^(.+)-fix(?:-\d+)?$/.exec(path.basename(runRoot));
  if (!m) return null;
  const reviewRoot = path.join(path.dirname(runRoot), m[1]!);
  const c = readChain(reviewRoot);
  const i = c?.batches.findIndex((b) => b.runId === path.basename(runRoot)) ?? -1;
  return c && i >= 0 ? { reviewRoot, n: i + 1, total: c.batches.length } : null;
}

const rootOf = (reviewRoot: string, runId: string) => path.join(path.dirname(reviewRoot), runId);
/** Over for good: nothing of it can be resumed. */
const over = (s: LoopState | null) => !!s?.final && !REOPENABLE.has(s.final.reason);
const spentOn = (reviewRoot: string, c: FixChain) => c.batches.reduce((n, b) => n + (readState(rootOf(reviewRoot, b.runId))?.costUsd ?? 0), 0);

/** Which of a group's findings its last accepted audit found fixed; null while the run is not over. */
function fixedIds(runRoot: string, ids: string[]): string[] | null {
  const s = readState(runRoot);
  if (!s?.final) return null;
  if (!s.accepted) return [];
  try {
    const audit = JSON.parse(fs.readFileSync(path.join(runRoot, s.accepted.auditFile), 'utf8')) as Audit;
    return ids.filter((id) => audit.items.some((i) => i.id === id && i.verdict === 'pass'));
  } catch { return []; }
}

export interface ChainView {
  running: boolean; capUsd: number; costUsd: number; finished: boolean; stopped: FixChain['stopped'] | null;
  batches: { runId: string; ids: string[]; status: string | null; costUsd: number; fixed: string[] | null }[];
}
export function chainView(reviewRoot: string): ChainView | null {
  const c = readChain(reviewRoot);
  if (!c) return null;
  const running = chainAlive(reviewRoot);
  const batches = c.batches.map((b) => {
    const root = rootOf(reviewRoot, b.runId);
    const brief = fs.existsSync(root) ? runBrief(root) : null;
    return { ...b, status: brief?.status ?? null, costUsd: brief?.costUsd ?? 0, fixed: fixedIds(root, b.ids) };
  });
  return { running, capUsd: c.capUsd, costUsd: batches.reduce((n, b) => n + b.costUsd, 0), finished: c.batches.every((b) => over(readState(rootOf(reviewRoot, b.runId)))), stopped: running ? null : c.stopped ?? null, batches };
}

/** The last commit of a finished group that a later one may stand on. Not HEAD: unaccepted work may still be taken back. */
const goodOf = (s: LoopState) => s.accepted?.commit ?? s.attempts[0]?.baseCommit;

/** A chain stopped before every finished group was recorded has no `head`: take it from that group's own saved state. */
export function recallHead(reviewRoot: string, c: FixChain): void {
  if (c.head) return;
  for (const b of c.batches) {
    const s = readState(rootOf(reviewRoot, b.runId));
    if (!s || !over(s) || s.branch === undefined) continue;
    const good = goodOf(s);
    if (good) { c.head = good; c.branch = s.branch; }
  }
}

/** Where the groups work: the first group's copy once it has one (workCopy.ts), else the project's folder. */
export function chainFolder(reviewRoot: string, c: FixChain, folder: string): string {
  const first = readState(rootOf(reviewRoot, c.batches[0]!.runId))?.config;
  return first?.copyOf ? first.workdir : folder;
}

/** Why the next group cannot start from the work folder as it is now; null when it can. `copy`: the first group works in a copy of the last commit. */
export function folderProblem(workdir: string, c: FixChain, copy = false): string | null {
  const first = !c.head;
  let head = '';
  try { head = headOf(workdir); } catch { /* no commit */ }
  if (first && head !== c.baseCommit) return `作業フォルダが、点検した版（${c.baseCommit.slice(0, 8)}）から変わっています。もう一度点検してから直してください`;
  if (!first && branchOf(workdir) !== c.branch) return `作業フォルダが、直しているブランチ「${c.branch ?? 'なし'}」にいません。切り替えてから続けてください`;
  if (!first && !contains(workdir, c.head!)) return `前の組の修正（${c.head!.slice(0, 8)}）が、作業フォルダの今の版に入っていません`;
  if (!(first && copy) && !isClean(workdir)) return '作業フォルダに未コミットの変更があります。コミットするか、元に戻してから始めてください';
  return null;
}

/** True when the next thing to do is a new group, not the rest of one that was cut off. */
export function nextIsNew(reviewRoot: string, c: FixChain): boolean {
  const b = c.batches.find((x) => !over(readState(rootOf(reviewRoot, x.runId))));
  return !!b && !readState(rootOf(reviewRoot, b.runId));
}

export interface ChainDeps {
  /** Starts `studio <args>` for this run and resolves when it has ended. */
  start: (runRoot: string, args: string[]) => Promise<void>;
  stopping: () => boolean;
  now: () => string;
  log: (line: string) => void;
}

/** Works through the groups until all are over or something needs the person. True = all are over. */
export async function runChain(reviewRoot: string, deps: ChainDeps): Promise<boolean> {
  const c = readChain(reviewRoot);
  if (!c) throw new Error('no loop/fix/chain.json in this run');
  const letGo = holdRun(fixDir(reviewRoot)); // one process works through the groups
  try { return await workThrough(reviewRoot, c, deps); } finally { letGo(); }
}

async function workThrough(reviewRoot: string, c: FixChain, deps: ChainDeps): Promise<boolean> {
  const runsRoot = path.dirname(path.dirname(reviewRoot));
  delete c.stopped; recallHead(reviewRoot, c); saveChain(reviewRoot, c);
  const stop = (why: ChainStop, text: string, runId?: string): false => {
    c.stopped = { why, text, ...(runId ? { runId } : {}), at: deps.now() }; saveChain(reviewRoot, c);
    deps.log(`STOPPED (${why}): ${text}`);
    return false;
  };
  for (const [i, b] of c.batches.entries()) {
    const runRoot = rootOf(reviewRoot, b.runId);
    const label = `${i + 1}組目`;
    let s = readState(runRoot);
    if (!over(s)) {
      if (deps.stopping()) return stop('stopped', '止めました');
      const p = readProject(runsRoot);
      if (!p) return stop('not-started', 'プロジェクトの設定が読めません');
      let args: string[];
      if (s) {
        const later = builtOver(runRoot, s);
        if (later) return stop('run', `あとから別の実行（${later}）が同じ作業フォルダで動いたため、${label}は続けられません。残りの指摘を直すには、点検をもう一度実行して、その結果から選んでください`, b.runId);
        args = resumeArgs(s.config.workdir, runsRoot, b.runId, s.final?.reason === 'preflight-failed' ? p : null);
      } else {
        const left = c.capUsd - spentOn(reviewRoot, c);
        if (left < MIN_BATCH_USD) return stop('cost', `全体の上限 $${c.capUsd} に届いたので、${label}からは始めていません`);
        const wd = chainFolder(reviewRoot, c, p.workdir);
        const bad = folderProblem(wd, c, worksInCopy(p.options));
        if (bad) return stop('folder', bad);
        // Only the first group makes the branch (and the copy, when the project works in copies); the others go on in it.
        const own: Project = i ? { ...p, workdir: wd, options: { ...p.options, ownBranch: undefined, workCopy: undefined } } : p;
        args = fixArgs(own, prepareFix(reviewRoot, { n: i + 1, runId: b.runId, ids: b.ids }), Math.round(left * 100) / 100);
        if (i && wd !== p.workdir) args.push('--same-copy', c.batches[0]!.runId);
      }
      deps.log(`group ${i + 1}/${c.batches.length} (${b.ids.join(', ')}): ${s ? 'resuming' : 'starting'} ${b.runId}`);
      await deps.start(runRoot, args);
      s = readState(runRoot);
      if (!s) return stop('not-started', `${label}を始められませんでした。その実行の「進行役のログ」に理由があります`, b.runId);
      if (s.waiting && !s.final) return stop('waiting', `${label}に質問があります。答えると、残りの組まで続きます`, b.runId);
      if (!s.final) return stop('stopped', `${label}の途中で止まりました`, b.runId);
      const good = goodOf(s);
      // A group that is over is passed by next time, also after a stop here: the next one must know it is not the first.
      const wd = chainFolder(reviewRoot, c, p.workdir);
      if (over(s) && good) { c.branch = branchOf(wd); c.head = good; }
      if (!over(s) || s.final.reason === 'safety') return stop('run', `${label}が止まりました。その実行の画面に理由と次の操作があります`, b.runId);
      deps.log(`group ${i + 1}/${c.batches.length}: ${s.final.kind} (${s.final.reason})`);
      // Work that no audit has accepted must not become the ground the next group is compared with.
      if (s.final.kind !== 'done' && good && changedSince(wd, good).length) return stop('unchecked', `${label}が、監査の済んでいない変更を残して終わりました。中身を確かめてから続けてください`, b.runId);
      c.branch = branchOf(wd); c.head = headOf(wd); saveChain(reviewRoot, c);
    }
  }
  deps.log('all groups are over');
  return true;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** The real start: the studio itself as a child, tracked like a run started from the screen. */
export function childStart(onChild: (pid: number | null) => void): ChainDeps['start'] {
  return (runRoot, args) => new Promise((resolve, reject) => {
    fs.mkdirSync(runRoot, { recursive: true });
    const log = path.join(runRoot, 'console.log');
    const fd = fs.openSync(log, 'a');
    const child = spawn(process.execPath, [...process.execArgv, path.join(HERE, 'cli.ts'), ...args], { cwd: path.dirname(HERE), stdio: ['ignore', fd, fd], env: process.env });
    fs.closeSync(fd);
    child.on('error', reject);
    child.on('exit', () => { onChild(null); resolve(); });
    if (!child.pid) return;
    onChild(child.pid);
    const g: GuiRun = { pid: child.pid, startedAt: new Date().toISOString(), log, action: 'start' };
    fs.writeFileSync(guiFile(runRoot), JSON.stringify(g, null, 2) + '\n');
  });
}

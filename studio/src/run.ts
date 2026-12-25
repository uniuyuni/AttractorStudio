import fs from 'node:fs';
import path from 'node:path';
import type { CliAdapter } from './adapter.ts';
import type { Executor } from './exec.ts';
import { cliTooOld } from './bins.ts';
import { launchOnce } from './launch.ts';
import { modelInfo, type Effort } from './models.ts';
import { runPreflight, type PreflightResult } from './preflight.ts';
import type { RunRecord } from './record.ts';
import { recordFromLog } from './recordFile.ts';
import { committedKeys, knownKeys, scanDir } from './secrets.ts';
import { assertSeparate, defaultRunsRoot, layout, newRunId, openRunDir, takeSeat, type RunDir } from './runDir.ts';
import { resolveToolkits } from './toolkits.ts';
import type { AuthMode } from './types.ts';

export interface SetupOptions {
  adapter: CliAdapter;
  auth: AuthMode;
  workdir: string;
  runsRoot?: string;
  runId?: string;
  /** The number taken for this role run (takeSeat); one is taken when absent. */
  seat?: number;
  exec: Executor;
  keyReader?: (service: string) => string;
  /** Read-only folders outside the workdir (toolchain); empty by default. */
  extraReadable?: string[];
  /** Commands the preflight must see working inside the confinement. */
  requireCmds?: string[];
  /** The web profile (external researcher): web search and fetch on, no shell, nothing outside its folder. */
  web?: boolean;
  /** Tool sets (toolkits.ts): the few extra places and hosts a build tool needs. None by default. */
  toolkits?: string[];
  /** Test seams, see LaunchOptions. */
  upstream?: string;
  bin?: string;
}

export interface Prepared {
  workdir: string;
  dir: RunDir;
}

/** Resolve the workdir, check the records folder is separate, create runs/<id>/. */
export function prepare(o: Pick<SetupOptions, 'workdir' | 'runsRoot' | 'runId'>): Prepared {
  if (!fs.existsSync(o.workdir) || !fs.statSync(o.workdir).isDirectory()) throw new Error(`workdir not found: ${o.workdir}`);
  const workdir = fs.realpathSync(o.workdir);
  const runsRoot = path.resolve(o.runsRoot ?? defaultRunsRoot(workdir));
  assertSeparate(workdir, fs.existsSync(runsRoot) ? fs.realpathSync(runsRoot) : runsRoot);
  return { workdir, dir: openRunDir(runsRoot, o.runId ?? newRunId()) };
}

export const PREFLIGHT_BUDGET_USD = 0.5;
export const PREFLIGHT_TIMEOUT_MS = 300_000;
/** A tool set's smoke build takes about a minute alone, several when the machine is busy. */
export const PREFLIGHT_TOOLKIT_TIMEOUT_MS = 900_000;

export async function preflightOnly(o: SetupOptions & { model?: string }): Promise<{ prepared: Prepared; seat: number; result: PreflightResult }> {
  const prepared = prepare(o);
  const seat = o.seat ?? takeSeat(prepared.dir);
  const result = await runPreflight({
    adapter: o.adapter, auth: o.auth, workdir: prepared.workdir, dir: layout.preflightDir(prepared.dir, seat), smokeFile: layout.smokeFile(prepared.dir),
    model: o.model ?? o.adapter.preflightModel, budgetUsd: PREFLIGHT_BUDGET_USD, timeoutMs: o.toolkits?.length && !o.web ? PREFLIGHT_TOOLKIT_TIMEOUT_MS : PREFLIGHT_TIMEOUT_MS,
    exec: o.exec, keyReader: o.keyReader, extraReadable: o.extraReadable, requireCmds: o.requireCmds, ...(o.web ? { web: true } : {}),
    ...(o.toolkits?.length && !o.web ? { toolkits: o.toolkits } : {}), ...(o.upstream ? { upstream: o.upstream } : {}), ...(o.bin ? { bin: o.bin } : {}),
  });
  return { prepared, seat, result };
}

export interface RunOptions extends SetupOptions {
  role: string;
  promptFile: string;
  model: string;
  effort?: Effort;
  budgetUsd?: number;
  timeoutMs: number;
  criteriaFile?: string;
  /** The project's repository and the version before any role worked on it: key-shaped test data in it is no leak. */
  history?: { repo: string; commit: string };
  preflightModel?: string;
}

export type RunOutcome =
  | { status: 'preflight-failed'; dir: RunDir; preflight: PreflightResult }
  | { status: 'done'; dir: RunDir; round: number; preflight: PreflightResult; record: RunRecord; recordPath: string; reportText: string };

/** Preflight with the production settings; launch only if every probe passed. */
export async function runRole(o: RunOptions): Promise<RunOutcome> {
  if (o.auth === 'apiKey' && o.budgetUsd === undefined) throw new Error('apiKey runs require a budget (--budget)');
  const old = cliTooOld(o.adapter.id, o.model, o.bin);
  // A model whose price is unknown has no spend cap, on a subscription either.
  const unpriced = modelInfo(o.model) ? null : `no price is known for "${o.model}"; without one its cost cannot be capped`;
  if (old || unpriced) {
    const note = (unpriced ?? old)!;
    const probe = { id: unpriced ? 'model-price' : 'cli-version', label: 'this model can be run here', expect: 'allow' as const, outcome: 'error' as const, verdict: 'fail' as const, note };
    return { status: 'preflight-failed', dir: prepare(o).dir, preflight: { ok: false, probes: [probe], costUsd: 0, logPath: '', note } };
  }
  const raw = fs.readFileSync(o.promptFile, 'utf8');
  const { prepared, seat: round, result: preflight } = await preflightOnly({ ...o, model: o.preflightModel });
  const { workdir, dir } = prepared;
  if (!preflight.ok) return { status: 'preflight-failed', dir, preflight };
  const grant = resolveToolkits(o.web ? [] : o.toolkits ?? [], workdir);
  const prompt = grant.notes.length ? `${raw.trimEnd()}\n\n# Tools set up for this work\n\n${grant.notes.join('\n\n')}\n` : raw;

  if (o.criteriaFile && !fs.existsSync(layout.criteria(dir))) fs.copyFileSync(o.criteriaFile, layout.criteria(dir));
  const logPath = layout.roundLog(dir, round, o.role);
  const committed = o.history ? committedKeys(o.history.repo, o.history.commit) : new Set<string>();
  const before = scanDir(workdir, [], committed); const known = new Set([...knownKeys(workdir), ...committed]); // keys already in the folder (the person's own) are not this role's doing
  const run = await launchOnce({
    adapter: o.adapter, auth: o.auth, workdir, prompt, model: o.model, ...(o.effort ? { effort: o.effort } : {}), budgetUsd: o.budgetUsd, timeoutMs: o.timeoutMs,
    configDir: layout.configDir(dir, round), logPath, errPath: layout.roundErr(dir, round, o.role), exec: o.exec, keyReader: o.keyReader, extraReadable: o.web ? [] : o.extraReadable, ...(o.web ? { web: true } : {}),
    ...(grant.names.length ? { toolkits: grant.names } : {}), ...(o.upstream ? { upstream: o.upstream } : {}), ...(o.bin ? { bin: o.bin } : {}),
  });
  const recordPath = layout.roundRecord(dir, round, o.role);
  const record = recordFromLog({
    adapter: o.adapter, logPath, outPath: recordPath, workdir, role: o.role, runId: dir.id, round,
    allowedRead: [...(o.extraReadable ?? []), ...grant.writable], secrets: run.secrets, before, known, committed, wallMs: Date.parse(run.proc.endedAt) - Date.parse(run.proc.startedAt), timedOut: run.proc.timedOut,
  });
  return { status: 'done', dir, round, preflight, record, recordPath, reportText: run.log.result?.finalText ?? '' };
}

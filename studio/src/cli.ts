import { parseArgs } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getAdapter } from './adapters/index.ts';
import { runProcess } from './exec.ts';
import { preflightOnly, runRole } from './run.ts';
import { recordFromLog } from './recordFile.ts';
import { realDeps } from './loopDeps.ts';
import { createLoop, loadState, runLoop } from './loop.ts';
import { DEFAULT_LIMITS } from './judge.ts';
import { DEFAULT_LEDGER, ledgerFromRunDir, upsertLedger } from './ledger.ts';
import { loadRoles } from './roles.ts';
import { defaultRunsRoot, newRunId, openRunDir } from './runDir.ts';
import type { AuthMode } from './types.ts';

const USAGE = `usage:
  studio preflight --workdir DIR [--auth subscription|apiKey] [--runs-root DIR] [--id ID] [--model M]
  studio run --role NAME --workdir DIR --prompt-file F --model M [--budget USD] [--timeout SEC]
             [--auth subscription|apiKey] [--criteria F] [--runs-root DIR] [--id ID]
  studio loop --workdir DIR --spec F --criteria F --model M [--build-model M] [--audit-model M]
              [--auth A] [--build-auth A] [--audit-auth A] [--max-rounds 3] [--max-cost 15] [--timeout-min 45]
              [--total-min N] [--runs-root DIR] [--id ID] [--ledger F] [--roles F]
              (an existing --id resumes that run; models and auth default to config/roles.json)
  studio ledger-add --run RUN_DIR [--ledger F]        (record a finished loop; loop does this itself)
  studio record --log F --workdir DIR --role NAME --out F [--id ID] [--round N]
  preflight, run and loop also take [--allow-read DIR]... (read-only folder outside the workdir, e.g. the node
  install) and [--require-cmd NAME]... (the preflight must see "NAME --version" work inside the confinement)
  (all take --cli NAME, default "claude")`;

const OPTIONS = {
  cli: { type: 'string', default: 'claude' }, auth: { type: 'string' },
  ledger: { type: 'string' }, roles: { type: 'string' }, run: { type: 'string' },
  workdir: { type: 'string' }, 'runs-root': { type: 'string' }, id: { type: 'string' },
  role: { type: 'string' }, 'prompt-file': { type: 'string' }, model: { type: 'string' },
  budget: { type: 'string' }, timeout: { type: 'string', default: '3600' }, criteria: { type: 'string' },
  spec: { type: 'string' }, 'build-model': { type: 'string' }, 'audit-model': { type: 'string' },
  'build-auth': { type: 'string' }, 'audit-auth': { type: 'string' }, 'max-rounds': { type: 'string' },
  'max-cost': { type: 'string' }, 'timeout-min': { type: 'string' }, 'total-min': { type: 'string' },
  'allow-read': { type: 'string', multiple: true }, 'require-cmd': { type: 'string', multiple: true },
  log: { type: 'string' }, out: { type: 'string' }, round: { type: 'string', default: '1' },
} as const;

function need<T>(v: T | undefined, name: string): T {
  if (v === undefined) throw new Error(`--${name} is required`);
  return v;
}

function authOf(s: string): AuthMode {
  if (s !== 'subscription' && s !== 'apiKey') throw new Error('--auth must be subscription or apiKey');
  return s;
}

/** --allow-read: an existing folder, by real path. Never the home folder, an ancestor of it, or a whole volume. */
function readOnlyDirs(list: string[] | undefined): string[] {
  const home = fs.realpathSync(os.homedir());
  return (list ?? []).map((d) => {
    const real = fs.realpathSync(path.resolve(d));
    if (!fs.statSync(real).isDirectory()) throw new Error(`--allow-read is not a folder: ${d}`);
    const rel = path.relative(real, home);
    if (rel === '' || !rel.startsWith('..') || real.split(path.sep).filter(Boolean).length < 3) throw new Error(`--allow-read is too broad: ${real}`);
    return real;
  });
}
function cmdNames(list: string[] | undefined): string[] {
  for (const c of list ?? []) if (!/^[A-Za-z0-9._+-]+$/.test(c)) throw new Error(`--require-cmd must be a bare command name: ${c}`);
  return list ?? [];
}

function printProbes(r: { probes: { id: string; expect: string; outcome: string; verdict: string; note: string }[] }): void {
  for (const p of r.probes) {
    console.log(`${p.verdict === 'pass' ? 'PASS' : 'FAIL'}  ${p.id.padEnd(20)} expect=${p.expect.padEnd(5)} got=${p.outcome.padEnd(13)} ${p.note}`);
  }
}

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2);
  const { values: v } = parseArgs({ args: rest, options: OPTIONS });
  const adapter = getAdapter(v.cli);
  const common = { adapter, auth: authOf(v.auth ?? 'subscription'), exec: runProcess, runsRoot: v['runs-root'], runId: v.id, extraReadable: readOnlyDirs(v['allow-read']), requireCmds: cmdNames(v['require-cmd']) };

  if (cmd === 'preflight') {
    const { prepared, result } = await preflightOnly({ ...common, workdir: path.resolve(need(v.workdir, 'workdir')), model: v.model });
    printProbes(result);
    console.log(`${result.ok ? 'PREFLIGHT OK' : 'PREFLIGHT FAILED: ' + result.note}  run=${prepared.dir.root}`);
    return result.ok ? 0 : 1;
  }
  if (cmd === 'run') {
    const out = await runRole({
      ...common, workdir: path.resolve(need(v.workdir, 'workdir')), role: need(v.role, 'role'),
      promptFile: path.resolve(need(v['prompt-file'], 'prompt-file')), model: need(v.model, 'model'),
      budgetUsd: v.budget === undefined ? undefined : Number(v.budget), timeoutMs: Number(v.timeout) * 1000,
      criteriaFile: v.criteria ? path.resolve(v.criteria) : undefined,
    });
    if (out.status === 'preflight-failed') {
      printProbes(out.preflight);
      console.error('PREFLIGHT FAILED; production run was not started. ' + out.dir.root);
      return 2;
    }
    const r = out.record;
    console.log(`done round=${out.round} end=${r.endReason} turns=${r.turns} cost=$${r.costUsd} escapes=${r.escapes.length} secrets-clean=${r.secretScan.clean}\nrecord: ${out.recordPath}`);
    return 0;
  }
  if (cmd === 'loop') {
    const workdir = fs.realpathSync(path.resolve(need(v.workdir, 'workdir')));
    const runsRoot = path.resolve(v['runs-root'] ?? defaultRunsRoot(workdir));
    const dir = openRunDir(runsRoot, v.id ?? newRunId());
    if (!loadState(dir)) {
      const roles = loadRoles(v.roles);
      const role = (m: string | undefined, a: string | undefined, d: { model: string; auth: AuthMode }) => ({ model: m ?? v.model ?? d.model, auth: authOf(a ?? v.auth ?? d.auth) });
      const limits = {
        maxRounds: Number(v['max-rounds'] ?? DEFAULT_LIMITS.maxRounds), maxCostUsd: Number(v['max-cost'] ?? DEFAULT_LIMITS.maxCostUsd),
        maxTotalMs: v['total-min'] ? Number(v['total-min']) * 60_000 : DEFAULT_LIMITS.maxTotalMs,
      };
      for (const [k, n] of Object.entries(limits)) if (!(n > 0)) throw new Error(`limit ${k} must be a positive number`);
      createLoop({
        dir, specFile: path.resolve(need(v.spec, 'spec')), criteriaFile: path.resolve(need(v.criteria, 'criteria')), now: new Date().toISOString(),
        config: {
          workdir, snapshotsRoot: path.join(path.dirname(workdir), `${path.basename(workdir)}-studio-snapshots`), limits,
          roleTimeoutMs: Number(v['timeout-min'] ?? 45) * 60_000,
          build: role(v['build-model'], v['build-auth'], roles.build), audit: role(v['audit-model'], v['audit-auth'], roles.audit), cli: v.cli,
          allowRead: common.extraReadable, requireCmds: common.requireCmds,
        },
      });
    }
    const res = await runLoop(dir, realDeps({ adapter, exec: runProcess, runsRoot, runId: dir.id, ledgerFile: path.resolve(v.ledger ?? DEFAULT_LEDGER) }));
    const f = res.state.final;
    console.log(`${f ? (f.kind === 'done' ? 'DONE' : 'ABORTED (' + f.reason + ')') : 'UNFINISHED'}  cost=$${res.state.costUsd.toFixed(2)}\nsummary: ${res.summaryPath}`);
    return f?.kind === 'done' ? 0 : 3;
  }
  if (cmd === 'ledger-add') {
    const file = path.resolve(v.ledger ?? DEFAULT_LEDGER);
    const e = ledgerFromRunDir(path.resolve(need(v.run, 'run')));
    upsertLedger(e, file);
    console.log('ledger: ' + e.runId + ' ' + e.outcome + ' (' + e.reason + ') pass=' + e.passCounts.join('>') + ' cost=$' + e.cost.totalUsd + ' -> ' + file);
    return 0;
  }
  if (cmd === 'record') {
    const outPath = path.resolve(need(v.out, 'out'));
    const r = recordFromLog({
      adapter, logPath: path.resolve(need(v.log, 'log')), outPath, workdir: fs.realpathSync(path.resolve(need(v.workdir, 'workdir'))),
      role: need(v.role, 'role'), runId: v.id ?? 'manual', round: Number(v.round), allowedRead: common.extraReadable,
    });
    console.log(`record: ${outPath} end=${r.endReason} turns=${r.turns} cost=$${r.costUsd} escapes=${r.escapes.length} secrets-clean=${r.secretScan.clean}`);
    return 0;
  }
  console.error(USAGE);
  return 64;
}

main().then((c) => { process.exitCode = c; }, (e: Error) => { console.error('error: ' + e.message); process.exitCode = 1; });

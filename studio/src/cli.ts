import { parseArgs } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { getAdapter } from './adapters/index.ts';
import { runProcess } from './exec.ts';
import { preflightOnly, runRole } from './run.ts';
import { recordFromLog } from './recordFile.ts';
import type { AuthMode } from './types.ts';

const USAGE = `usage:
  studio preflight --workdir DIR [--auth subscription|apiKey] [--runs-root DIR] [--id ID] [--model M]
  studio run --role NAME --workdir DIR --prompt-file F --model M [--budget USD] [--timeout SEC]
             [--auth subscription|apiKey] [--criteria F] [--runs-root DIR] [--id ID]
  studio record --log F --workdir DIR --role NAME --out F [--id ID] [--round N]
  (all take --cli NAME, default "claude")`;

const OPTIONS = {
  cli: { type: 'string', default: 'claude' }, auth: { type: 'string', default: 'subscription' },
  workdir: { type: 'string' }, 'runs-root': { type: 'string' }, id: { type: 'string' },
  role: { type: 'string' }, 'prompt-file': { type: 'string' }, model: { type: 'string' },
  budget: { type: 'string' }, timeout: { type: 'string', default: '3600' }, criteria: { type: 'string' },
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

function printProbes(r: { probes: { id: string; expect: string; outcome: string; verdict: string; note: string }[] }): void {
  for (const p of r.probes) {
    console.log(`${p.verdict === 'pass' ? 'PASS' : 'FAIL'}  ${p.id.padEnd(20)} expect=${p.expect.padEnd(5)} got=${p.outcome.padEnd(13)} ${p.note}`);
  }
}

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2);
  const { values: v } = parseArgs({ args: rest, options: OPTIONS });
  const adapter = getAdapter(v.cli);
  const common = { adapter, auth: authOf(v.auth), exec: runProcess, runsRoot: v['runs-root'], runId: v.id };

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
  if (cmd === 'record') {
    const outPath = path.resolve(need(v.out, 'out'));
    const r = recordFromLog({
      adapter, logPath: path.resolve(need(v.log, 'log')), outPath, workdir: fs.realpathSync(path.resolve(need(v.workdir, 'workdir'))),
      role: need(v.role, 'role'), runId: v.id ?? 'manual', round: Number(v.round),
    });
    console.log(`record: ${outPath} end=${r.endReason} turns=${r.turns} cost=$${r.costUsd} escapes=${r.escapes.length} secrets-clean=${r.secretScan.clean}`);
    return 0;
  }
  console.error(USAGE);
  return 64;
}

main().then((c) => { process.exitCode = c; }, (e: Error) => { console.error('error: ' + e.message); process.exitCode = 1; });

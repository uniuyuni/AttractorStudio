/** The real `LoopDeps`: every role launch goes through run.ts (preflight first, then the confined CLI). */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CliAdapter } from './adapter.ts';
import type { Executor } from './exec.ts';
import type { LoopDeps } from './loop.ts';
import { runRole } from './run.ts';

export interface RealDepsOptions {
  adapter: CliAdapter;
  exec: Executor;
  /** Records folder root (the part before "runs/<id>"). */
  runsRoot: string;
  runId: string;
  keyReader?: (service: string) => string;
  log?: (line: string) => void;
  ledgerFile?: string;
}

export function realDeps(o: RealDepsOptions): LoopDeps {
  const tmpPrompts = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-prompts-'));
  return {
    now: () => new Date().toISOString(),
    ledgerFile: o.ledgerFile,
    log: o.log ?? ((l) => console.log(l)),
    async runRole(c) {
      const promptFile = path.join(tmpPrompts, `${c.role}.txt`);
      fs.writeFileSync(promptFile, c.prompt);
      const out = await runRole({
        adapter: o.adapter, auth: c.cfg.auth, workdir: c.workdir, runsRoot: o.runsRoot, runId: o.runId, exec: o.exec, keyReader: o.keyReader,
        role: c.role, promptFile, model: c.cfg.model, budgetUsd: c.budgetUsd, timeoutMs: c.timeoutMs, extraReadable: c.allowRead, requireCmds: c.requireCmds,
      });
      if (out.status === 'preflight-failed') {
        const bad = out.preflight.probes.filter((p) => p.verdict === 'fail').map((p) => p.id);
        return { status: 'preflight-failed', note: `${c.role}: ${out.preflight.note}${bad.length ? ` (${bad.join(', ')})` : ''}` };
      }
      return { status: 'done', record: out.record, recordPath: out.recordPath, reportText: out.reportText };
    },
  };
}

/** The real `LoopDeps`: every role launch goes through run.ts (preflight first, then the confined CLI). */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CliAdapter } from './adapter.ts';
import type { Executor } from './exec.ts';
import type { LoopDeps } from './loop.ts';
import { runRole } from './run.ts';
import { VM_ROLES, VmBroker, vmNote, type VmHost } from './vm.ts';

export interface RealDepsOptions {
  adapter: CliAdapter;
  exec: Executor;
  /** Records folder root (the part before "runs/<id>"). */
  runsRoot: string;
  runId: string;
  keyReader?: (service: string) => string;
  log?: (line: string) => void;
  ledgerFile?: string;
  /** Learned patterns: the project's store and the common one (instincts.ts). */
  instincts?: { project: string; common: string };
  /** GUI checks in a throwaway macOS VM for the build and audit roles. */
  vm?: { golden: string; note?: string; host?: VmHost; tart?: string };
  /** Tool sets for every role that has a shell (toolkits.ts). */
  toolkits?: string[];
}

export function realDeps(o: RealDepsOptions): LoopDeps {
  const tmpPrompts = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-prompts-'));
  return {
    now: () => new Date().toISOString(),
    ledgerFile: o.ledgerFile,
    ...(o.instincts ? { instincts: o.instincts } : {}),
    log: o.log ?? ((l) => console.log(l)),
    async runRole(c) {
      const promptFile = path.join(tmpPrompts, `${c.role}.txt`);
      const useVm = !!o.vm && VM_ROLES.has(c.role);
      fs.writeFileSync(promptFile, useVm ? `${c.prompt.trimEnd()}\n\n${vmNote(o.vm!.note)}\n` : c.prompt);
      const broker = useVm
        ? new VmBroker({ workdir: c.workdir, golden: o.vm!.golden, host: o.vm!.host, tart: o.vm!.tart, logFile: path.join(o.runsRoot, 'runs', o.runId, 'vm', `${c.role}-${Date.now()}.log`) })
        : null;
      if (broker) { (o.log ?? console.log)(`${c.role}: starting a throwaway VM from ${o.vm!.golden}`); await broker.start(); }
      let out: Awaited<ReturnType<typeof runRole>>;
      try {
        out = await runRole({
          adapter: o.adapter, auth: c.cfg.auth, workdir: c.workdir, runsRoot: o.runsRoot, runId: o.runId, exec: o.exec, keyReader: o.keyReader,
          role: c.role, promptFile, model: c.cfg.model, budgetUsd: c.budgetUsd, timeoutMs: c.timeoutMs, extraReadable: c.allowRead, requireCmds: c.requireCmds, ...(c.web ? { web: true } : {}),
          ...(o.toolkits?.length && !c.web ? { toolkits: o.toolkits } : {}),
        });
      } finally {
        if (broker) await broker.stop();
      }
      if (out.status === 'preflight-failed') {
        const bad = out.preflight.probes.filter((p) => p.verdict === 'fail').map((p) => p.id);
        return { status: 'preflight-failed', note: `${c.role}: ${out.preflight.note}${bad.length ? ` (${bad.join(', ')})` : ''}` };
      }
      return { status: 'done', record: out.record, recordPath: out.recordPath, reportText: out.reportText };
    },
  };
}

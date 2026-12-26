/** The real `LoopDeps`: every role launch goes through run.ts (preflight first, then the confined CLI). */
import { cacheDir, homeOf, studioHome } from './places.ts';
import { vmCacheDir } from './runDir.ts';
import fs from 'node:fs';
import path from 'node:path';
import type { CliAdapter } from './adapter.ts';
import { claudeAdapter } from './adapters/claude.ts';
import { adapterFor } from './adapters/index.ts';
import { isStopping, type Executor } from './exec.ts';
import type { LoopDeps } from './loop.ts';
import { roleGuidance } from './guidance.ts';
import { estimateUsd } from './models.ts';
import { planHit, planLow } from './planGate.ts';
import { runRole } from './run.ts';
import { clearScratch } from './scratch.ts';
import { layout, openRunDir, takeSeat } from './runDir.ts';
import type { Asker } from './usage.ts';
import { AndroidBroker, androidNote } from './android.ts';
import { GUEST_ROLES, type GuestHost } from './broker.ts';
import { VmBroker, vmNote } from './vm.ts';
import { ScreenBroker, screenNote } from './screen.ts';
import { HostTestBroker, hostTestsNote } from './hostTests.ts';

/** The studio's one run of the starting version's tests (a whole suite with a cold build). */
export const BASELINE_TEST_SECONDS = 3600;

export interface RealDepsOptions {
  /** Force one CLI for every role; absent = each role's own, from its model and billing. */
  adapter?: CliAdapter;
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
  vm?: { golden: string; note?: string; host?: GuestHost; tart?: string };
  /** Look at the app on a virtual display of this Mac instead of in the VM. */
  screen?: boolean;
  /** Run this test command for the roles on this Mac (hostTests.ts). */
  hostTests?: { command: string; readable?: string[] };
  /** Tool sets for every role that has a shell (toolkits.ts). */
  toolkits?: string[];
  /** Hold roles back while little is left of the subscription (planGate.ts); `ask` is a test seam. */
  plan?: { ask?: Asker };
}

/** One test VM at a time on this Mac, whatever project or studio folder asks for it. */
const vmLock = () => path.join(cacheDir(studioHome()), 'vm.lock');

export function realDeps(o: RealDepsOptions): LoopDeps {
  /** Roles at work in each folder; those that read at the same time share its scratch folder. */
  const atWork = new Map<string, number>();
  const base: LoopDeps = {
    now: () => new Date().toISOString(),
    ledgerFile: o.ledgerFile,
    ...(o.instincts ? { instincts: o.instincts } : {}),
    log: o.log ?? ((l) => console.log(l)),
    stopping: isStopping,
    ...(o.plan ? { planLow: (cfg) => planLow(cfg, homeOf(o.runsRoot), o.plan!.ask) } : {}),
    estimateUsd: (logPath) => { const l = claudeAdapter.parseLog(fs.readFileSync(logPath, 'utf8')); return l.result?.costUsd ?? estimateUsd(l.models[0], l.tokens) ?? 0; },
    async runRole(c) {
      const dir = openRunDir(o.runsRoot, o.runId);
      const seat = c.seat ?? takeSeat(dir);
      const promptFile = layout.promptFile(dir, seat);
      const exec: Executor = (spec) => o.exec(c.signal ? { ...spec, signal: c.signal } : spec);
      const hit = (logPath: string) => { const h = c.cfg.auth === 'subscription' && fs.existsSync(logPath) ? planHit(fs.readFileSync(logPath, 'utf8'), c.cfg.model) : null; return h ? { planHit: h } : {}; };
      const usePhone = !!o.toolkits?.includes('android') && GUEST_ROLES.has(c.role) && !c.web;
      const useScreen = !!o.screen && GUEST_ROLES.has(c.role) && !c.web;
      const useVm = !!o.vm && GUEST_ROLES.has(c.role) && (!useScreen || usePhone); // an Android app is built in the VM
      const useTests = !!o.hostTests && GUEST_ROLES.has(c.role) && !c.web;
      const notes = [roleGuidance(c.cfg.model, homeOf(o.runsRoot)), ...(useVm ? [vmNote(o.vm!.note)] : []), ...(usePhone ? [androidNote()] : []), ...(useScreen ? [screenNote()] : []), ...(useTests ? [hostTestsNote(o.hostTests!.command)] : [])].filter(Boolean);
      fs.writeFileSync(promptFile, `${[c.prompt.trimEnd(), ...notes].join('\n\n')}\n`);
      const broker = useVm
        ? new VmBroker({ workdir: c.workdir, golden: o.vm!.golden, host: o.vm!.host, tart: o.vm!.tart, cacheDir: vmCacheDir(o.runsRoot), lockFile: vmLock(), logFile: path.join(o.runsRoot, 'runs', o.runId, 'vm', `${c.role}-${Date.now()}.log`) })
        : null;
      const phone = usePhone ? new AndroidBroker({ workdir: c.workdir, logFile: path.join(o.runsRoot, 'runs', o.runId, 'vm', `${c.role}-android-${Date.now()}.log`) }) : null;
      if (broker) { if (c.signal?.aborted) throw new Error('stopped before it started'); await broker.start(); } // the VM starts at the role's first request
      const screen = useScreen ? new ScreenBroker({ workdir: c.workdir, logFile: path.join(o.runsRoot, 'runs', o.runId, 'vm', `${c.role}-screen-${Date.now()}.log`) }) : null;
      if (screen) await screen.start(); // makes the display when the role first opens the app
      if (phone) await phone.start(); // starts the emulator at the role's first request
      const tests = useTests ? new HostTestBroker({ workdir: c.workdir, command: o.hostTests!.command, readable: o.hostTests!.readable, toolkits: o.toolkits, logFile: path.join(o.runsRoot, 'runs', o.runId, 'vm', `${c.role}-tests-${Date.now()}.log`) }) : null;
      if (tests) await tests.start(); // runs nothing before the role asks
      let out: Awaited<ReturnType<typeof runRole>>;
      try {
        out = await runRole({
          adapter: o.adapter ?? adapterFor(c.cfg.model), auth: c.cfg.auth, workdir: c.workdir, runsRoot: o.runsRoot, runId: o.runId, seat, exec, keyReader: o.keyReader,
          role: c.role, promptFile, model: c.cfg.model, ...(c.cfg.effort ? { effort: c.cfg.effort } : {}), budgetUsd: c.budgetUsd, timeoutMs: c.timeoutMs, extraReadable: c.allowRead, requireCmds: c.requireCmds, ...(c.history ? { history: c.history } : {}), ...(c.web ? { web: true } : {}),
          ...(o.toolkits?.length && !c.web ? { toolkits: o.toolkits } : {}),
        });
      } finally {
        await Promise.all([broker?.stop(), phone?.stop(), screen?.stop(), tests?.stop()]);
      }
      if (out.status === 'preflight-failed') {
        const bad = out.preflight.probes.filter((p) => p.verdict === 'fail').map((p) => p.id);
        return { status: 'preflight-failed', note: `${c.role}: ${out.preflight.note}${bad.length ? ` (${bad.join(', ')})` : ''}`, costUsd: out.preflight.costUsd ?? 0, ...hit(out.preflight.logPath) };
      }
      return { status: 'done', record: out.record, recordPath: out.recordPath, reportText: out.reportText, preflightUsd: out.preflight.costUsd ?? 0, ...(out.record.isError ? hit(layout.roundLog(dir, out.round, c.role)) : {}) };
    },
    // The starting version's tests, once, in the same place where the roles' tests are judged: never outside a confinement.
    ...(o.hostTests ? { async baselineTests(workdir: string) {
      const t0 = Date.now();
      const broker = new HostTestBroker({ workdir, command: o.hostTests!.command, readable: o.hostTests!.readable, toolkits: o.toolkits, logFile: path.join(o.runsRoot, 'runs', o.runId, 'vm', `baseline-tests-${t0}.log`) });
      await broker.start();
      try { const r = await broker.runTests(BASELINE_TEST_SECONDS * 1000).catch((e: Error) => ({ code: 1, out: `the tests could not be run: ${e.message}` })); return { code: r.code, out: r.out, ms: Date.now() - t0 }; } finally { await broker.stop(); }
    } } : o.vm ? { async baselineTests(workdir: string, cmd: string) {
      const t0 = Date.now();
      const broker = new VmBroker({ workdir, golden: o.vm!.golden, host: o.vm!.host, tart: o.vm!.tart, cacheDir: vmCacheDir(o.runsRoot), lockFile: vmLock(), waitMs: BASELINE_TEST_SECONDS * 1000, logFile: path.join(o.runsRoot, 'runs', o.runId, 'vm', `baseline-tests-${t0}.log`) });
      await broker.start();
      try { const r = await broker.runLong(cmd, BASELINE_TEST_SECONDS); return { code: r.code, out: r.out, ms: Date.now() - t0 }; } finally { await broker.stop(); }
    } } : {}),
  };
  return {
    ...base,
    async runRole(c) {
      const n = atWork.get(c.workdir) ?? 0;
      if (!n) { // what the roles before it left has been checked and booked by now
        const { moved } = clearScratch(c.workdir, cacheDir(homeOf(o.runsRoot)));
        if (moved) base.log(`  cleared the scratch folder (${moved} entries)`);
      }
      atWork.set(c.workdir, n + 1);
      try { return await base.runRole(c); } finally { atWork.set(c.workdir, atWork.get(c.workdir)! - 1); }
    },
  };
}

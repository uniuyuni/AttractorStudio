import fs from 'node:fs';
import path from 'node:path';
import { effortFor, type Effort } from './models.ts';
import type { CliAdapter } from './adapter.ts';
import { makeScratch, scratchName } from './adapters/claude.ts';
import { buildChildEnv, readKeychain } from './auth.ts';
import { findBin, installDirs, pathWithNode } from './bins.ts';
import { startGateway, type Gateway } from './gateway.ts';
import type { LogHeader, LogMeter } from './logFormat.ts';
import type { Executor, ProcessResult } from './exec.ts';
import { makePrivateDirs, resolveToolkits } from './toolkits.ts';
import type { AuthMode, ConfinementSpec, ParsedLog } from './types.ts';

export interface LaunchOptions {
  adapter: CliAdapter;
  auth: AuthMode;
  workdir: string;
  prompt: string;
  model: string;
  effort?: Effort;
  budgetUsd?: number;
  timeoutMs: number;
  /** Folder (outside workdir) for generated config files. */
  configDir: string;
  logPath: string;
  errPath: string;
  exec: Executor;
  keyReader?: (service: string) => string;
  /** Read-only folders outside the workdir (toolchain). */
  extraReadable?: string[];
  /** The web profile (external researcher): web on, shell off. */
  web?: boolean;
  /** Tool sets (toolkits.ts) this project uses; none by default. Ignored for the web profile. */
  toolkits?: string[];
  /** Extra environment for the CLI only (the preflight's stand-in secret); hidden from shell commands. */
  extraEnv?: Record<string, string>;
  /** Test seams: a mock vendor behind the gateway, and the CLI's program. */
  upstream?: string;
  bin?: string;
}

/** What the CLI gets instead of the real key when the gateway holds it. */
const PLACEHOLDER_KEY = 'studio-gateway';

export interface LaunchResult {
  proc: ProcessResult;
  logText: string;
  log: ParsedLog;
  /** Secret values that were given to the CLI; callers scan outputs for them. Never print. */
  secrets: string[];
}

interface ConfinementOptions { extraReadable?: string[]; web?: boolean; toolkits?: string[]; auth?: AuthMode; gateway?: { url: string; port: number }; installDirs?: string[] }

/** Write the confinement files (read-only, outside workdir). Returns the primary settings path. */
export function writeConfinement(adapter: CliAdapter, workdir: string, configDir: string, o: ConfinementOptions = {}): { settingsPath: string; env: Record<string, string>; spec: ConfinementSpec } {
  const { extraReadable = [], web = false, toolkits = [], auth = 'subscription' } = o;
  const g = resolveToolkits(web ? [] : toolkits, workdir);
  for (const d of g.scratchDirs) fs.mkdirSync(d, { recursive: true });
  makePrivateDirs(g.privateDirs);
  const blocked = adapter.toolkitProblem?.(g.domains);
  if (blocked) throw new Error(blocked);
  const spec: ConfinementSpec = {
    workdir, extraWritable: g.writable, extraReadable, env: g.env, configDir, auth, installDirs: o.installDirs ?? [],
    ...(web ? { web } : {}), ...(g.domains.length ? { domains: g.domains } : {}), ...(o.gateway ? { gateway: o.gateway } : {}),
  };
  const c = adapter.buildConfinement(spec);
  fs.mkdirSync(configDir, { recursive: true });
  for (const d of adapter.privateDirs?.(configDir, auth) ?? []) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  let first = '';
  for (const [name, content] of Object.entries(c.files)) {
    const file = path.join(configDir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.rmSync(file, { force: true });
    fs.writeFileSync(file, content, { mode: 0o444 });
    first ||= file;
  }
  return { settingsPath: first, env: c.env, spec };
}

export async function launchOnce(o: LaunchOptions): Promise<LaunchResult> {
  const a = o.adapter;
  let gateway: Gateway | null = null;
  let key: string | null = null;
  const foreign = a.authSource !== undefined;
  const bin = o.bin ?? findBin(a.id) ?? a.id;
  if (a.gateway && o.auth === 'apiKey') {
    if (o.budgetUsd === undefined) throw new Error(`${a.id} with an API key needs a cost cap`);
    key = (o.keyReader ?? readKeychain)(a.keychainService);
    gateway = await startGateway({ vendor: a.gateway, model: o.model, key, capUsd: o.budgetUsd, ...(o.upstream ? { upstream: o.upstream } : {}) });
  }
  try {
    const conf = writeConfinement(a, o.workdir, o.configDir, {
      extraReadable: o.extraReadable, web: o.web, toolkits: o.toolkits, auth: o.auth, ...(gateway ? { gateway: { url: gateway.url, port: gateway.port } } : {}), ...(foreign ? { installDirs: installDirs(bin) } : {}),
    });
    if (conf.env.TMPDIR?.startsWith(o.workdir) || conf.env.TMPDIR === scratchName(o.workdir)) makeScratch(o.workdir);
    const effort = effortFor(o.model, o.effort);
    const cmd = a.buildCommand({ workdir: o.workdir, prompt: o.prompt, model: o.model, ...(effort ? { effort } : {}), budgetUsd: o.budgetUsd, settingsPath: conf.settingsPath, spec: conf.spec, bin, ...(o.web ? { web: true } : {}) });
    // With a gateway only the gateway holds the key; the CLI gets a word that opens nothing.
    const child = buildChildEnv(a, o.auth, { ...conf.env, ...cmd.env, ...o.extraEnv }, process.env, gateway ? () => PLACEHOLDER_KEY : o.keyReader);
    child.env.PATH = pathWithNode(child.env.PATH);
    const header: LogHeader | null = foreign
      ? { type: 'studio.header', cli: a.id, model: o.model, auth: o.auth, authSource: a.authSource!(o.auth), cwd: o.workdir, ...(o.budgetUsd !== undefined ? { budgetUsd: o.budgetUsd } : {}) }
      : null;
    const proc = await o.exec({ bin: cmd.bin, args: cmd.args, env: child.env, cwd: cmd.cwd, timeoutMs: o.timeoutMs, stdoutPath: o.logPath, stderrPath: o.errPath, ...(header ? { header: JSON.stringify(header) } : {}) });
    if (gateway) {
      const meter: LogMeter = { type: 'studio.meter', ...gateway.spent() };
      fs.appendFileSync(o.logPath, '\n' + JSON.stringify(meter) + '\n');
    }
    const logText = fs.existsSync(o.logPath) ? fs.readFileSync(o.logPath, 'utf8') : '';
    return { proc, logText, log: a.parseLog(logText), secrets: key ? [key] : child.secrets };
  } finally {
    await gateway?.close();
  }
}

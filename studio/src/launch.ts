import fs from 'node:fs';
import path from 'node:path';
import type { CliAdapter } from './adapter.ts';
import { buildChildEnv } from './auth.ts';
import type { Executor, ProcessResult } from './exec.ts';
import { resolveToolkits } from './toolkits.ts';
import type { AuthMode, ParsedLog } from './types.ts';

export interface LaunchOptions {
  adapter: CliAdapter;
  auth: AuthMode;
  workdir: string;
  prompt: string;
  model: string;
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
}

export interface LaunchResult {
  proc: ProcessResult;
  logText: string;
  log: ParsedLog;
  /** Secret values that were given to the CLI; callers scan outputs for them. Never print. */
  secrets: string[];
}

/** Write the confinement files (read-only, outside workdir). Returns the primary settings path. */
export function writeConfinement(adapter: CliAdapter, workdir: string, configDir: string, extraReadable: string[] = [], web = false, toolkits: string[] = []): { settingsPath: string; env: Record<string, string> } {
  const g = resolveToolkits(web ? [] : toolkits, workdir);
  for (const d of g.scratchDirs) fs.mkdirSync(d, { recursive: true });
  const c = adapter.buildConfinement({ workdir, extraWritable: g.writable, extraReadable, env: g.env, ...(web ? { web } : {}), ...(g.domains.length ? { domains: g.domains } : {}) });
  fs.mkdirSync(configDir, { recursive: true });
  let first = '';
  for (const [name, content] of Object.entries(c.files)) {
    const file = path.join(configDir, name);
    fs.rmSync(file, { force: true });
    fs.writeFileSync(file, content, { mode: 0o444 });
    first ||= file;
  }
  return { settingsPath: first, env: c.env };
}

export async function launchOnce(o: LaunchOptions): Promise<LaunchResult> {
  const conf = writeConfinement(o.adapter, o.workdir, o.configDir, o.extraReadable, o.web, o.toolkits);
  if (conf.env.TMPDIR?.startsWith(o.workdir)) fs.mkdirSync(conf.env.TMPDIR, { recursive: true }); // the role's scratch folder
  const cmd = o.adapter.buildCommand({ workdir: o.workdir, prompt: o.prompt, model: o.model, budgetUsd: o.budgetUsd, settingsPath: conf.settingsPath, ...(o.web ? { web: true } : {}) });
  const { env, secrets } = buildChildEnv(o.adapter, o.auth, { ...conf.env, ...cmd.env, ...o.extraEnv }, process.env, o.keyReader);
  const proc = await o.exec({ bin: cmd.bin, args: cmd.args, env, cwd: cmd.cwd, timeoutMs: o.timeoutMs, stdoutPath: o.logPath, stderrPath: o.errPath });
  const logText = fs.existsSync(o.logPath) ? fs.readFileSync(o.logPath, 'utf8') : '';
  return { proc, logText, log: o.adapter.parseLog(logText), secrets };
}

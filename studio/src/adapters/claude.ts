import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CliAdapter } from '../adapter.ts';
import { inCloud } from '../places.ts';
import { commonLog } from '../logFormat.ts';
import type { AuthMode, CommandSpec, ConfinementFiles, ConfinementSpec, LaunchRequest, ParsedLog, ToolCall } from '../types.ts';

/** Tools that reach outside the workdir by nature; always off. */
const DISALLOWED_TOOLS = [
  'WebFetch', 'WebSearch', 'Artifact', 'ArtifactComments', 'ArtifactData', 'DesignSync',
  'RemoteTrigger', 'PushNotification', 'CronCreate', 'CronDelete', 'CronList', 'SendMessage', 'ScheduleWakeup',
];

/** The web profile keeps web reading and loses everything that runs a program or starts another agent. */
const WEB_DISALLOWED_TOOLS = [
  'Bash', 'BashOutput', 'KillShell', 'Task', 'Agent', 'NotebookEdit', 'Artifact', 'ArtifactComments', 'ArtifactData', 'DesignSync',
  'RemoteTrigger', 'PushNotification', 'CronCreate', 'CronDelete', 'CronList', 'SendMessage', 'ScheduleWakeup',
];
export const WEB_TOOLS = ['WebSearch', 'WebFetch'];
export const SHELL_TOOLS = ['Bash', 'BashOutput', 'KillShell', 'Task', 'Agent', 'NotebookEdit'];

export const SETTINGS_FILE = 'settings.json';

function abs(p: string): string {
  return '//' + p.replace(/^\/+/, ''); // permission-rule syntax: "//" = absolute path
}

/** The sandbox + permission settings. Same for every role; only the workdir differs. */
/** Folders a role may never read, unless a folder inside them is allowed (its work folder, read-only inputs). */
export const DENY_READ = ['/Users/', '/Volumes/', '/var/folders/', '/private/var/folders/', ...(process.platform === 'linux' ? ['/home/', '/root/'] : [])];

/**
 * Environment variables shell commands must never see. The API key lives in the CLI's own environment; with any
 * host reachable, a command that could read it could send it away. STUDIO_CANARY_SECRET is the preflight's stand-in.
 */
export const HIDDEN_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'STUDIO_CANARY_SECRET'];

export function buildSettings(spec: Omit<ConfinementSpec, 'configDir' | 'auth'>): Record<string, unknown> {
  const readable = [spec.workdir, ...spec.extraWritable, ...(spec.extraReadable ?? [])];
  const hosts = spec.web ? [] : [...(spec.domains ?? [])];
  return {
    permissions: {
      blockReadsOutsideWorkingDirectories: true,
      // Shell commands may run freely *inside* the OS sandbox (heredocs etc. otherwise ask for approval and are
      // auto-refused). The sandbox, not this rule, is the boundary; the unsandboxed retry stays refused.
      // The web profile (external researcher) reads the web and its own empty folder, and can run nothing.
      deny: spec.web ? [...SHELL_TOOLS] : ['WebFetch', 'WebSearch', 'Bash(dangerouslyDisableSandbox:true)'],
      defaultMode: 'acceptEdits',
      allow: [...(spec.web ? WEB_TOOLS : ['Bash(*)']), `Edit(${abs(spec.workdir)}/**)`, `Read(${abs(spec.workdir)}/**)`],
    },
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      // No Apple Events or Launch Services: otherwise a role could script Finder or open apps outside the sandbox.
      allowAppleEvents: false,
      autoAllowBashIfSandboxed: true,
      // The per-user system temp and cache folders (/var/folders) hold other apps' scratch files: closed to reading too.
      filesystem: { denyRead: DENY_READ, allowRead: readable, allowWrite: spec.extraWritable },
      network: { allowedDomains: hosts, strictAllowlist: true },
      // Only needed (and only set, as older CLIs may not know the key) once some host is reachable, or the sign-in is in the environment.
      ...(hosts.length || inCloud() ? { credentials: { envVars: HIDDEN_ENV.map((name) => ({ name, mode: 'deny' })) } } : {}),
    },
    env: { GIT_CONFIG_GLOBAL: '/dev/null', ...roleEnv(spec.workdir), ...spec.env },
  };
}

export function buildClaudeCommand(req: LaunchRequest): CommandSpec {
  const args = [
    '-p', req.prompt,
    '--model', req.model, ...(req.effort ? ['--effort', req.effort] : []),
    '--output-format', 'stream-json', '--verbose',
    ...(req.budgetUsd !== undefined ? ['--max-budget-usd', String(req.budgetUsd)] : []),
    '--settings', req.settingsPath,
    '--setting-sources', '',
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    '--disable-slash-commands',
    '--permission-mode', 'acceptEdits', '--permission-prompts', 'none',
    '--disallowedTools', ...(req.web ? WEB_DISALLOWED_TOOLS : DISALLOWED_TOOLS),
  ];
  return {
    bin: req.bin,
    args,
    env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    cwd: req.workdir,
  };
}

function authModeOf(apiKeySource: unknown): AuthMode | null {
  if (typeof apiKeySource !== 'string') return null;
  return apiKeySource.includes('API_KEY') ? 'apiKey' : 'subscription';
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('\n');
  return '';
}

/**
 * Tool output kept per call: the start and the end. The end matters as much as the start: a build or test run
 * prints its verdict last (the Swift smoke check's last line fell 43 characters past a 2,000-character cut).
 */
const MAX_RESULT_HEAD = 3000;
const MAX_RESULT_TAIL = 3000;
export function clipResult(t: string): string {
  return t.length <= MAX_RESULT_HEAD + MAX_RESULT_TAIL ? t : `${t.slice(0, MAX_RESULT_HEAD)}\n[... ${t.length - MAX_RESULT_HEAD - MAX_RESULT_TAIL} characters left out ...]\n${t.slice(-MAX_RESULT_TAIL)}`;
}
const MAX_FINAL_TEXT = 200_000; // the sections the loop reads (questions, requests) stand at the end of a report
const num = (v: unknown): number => (typeof v === 'number' ? v : 0);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' ? v : null);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** Parse Claude Code `--output-format stream-json` text. Tolerates truncated logs. */
export function parseClaudeLog(text: string): ParsedLog {
  const log: ParsedLog = {
    cliVersion: null, authSource: null, authMode: null, models: [], cwd: null, tools: [],
    toolCalls: [], result: null, tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }, badLines: 0,
  };
  const calls = new Map<string, ToolCall>();
  const perMessageUsage = new Map<string, Record<string, unknown>>();
  const models = new Set<string>();
  let resultRaw: Record<string, any> | null = null;

  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let ev: any;
    try { ev = JSON.parse(line); } catch { log.badLines++; continue; }

    if (ev.type === 'system' && ev.subtype === 'init') {
      log.cliVersion = strOrNull(ev.claude_code_version);
      log.authSource = strOrNull(ev.apiKeySource);
      log.authMode = authModeOf(ev.apiKeySource);
      log.cwd = strOrNull(ev.cwd);
      if (Array.isArray(ev.tools)) log.tools = ev.tools.filter((t: unknown): t is string => typeof t === 'string');
      if (typeof ev.model === 'string') models.add(ev.model);
    } else if (ev.type === 'system' && ev.subtype === 'permission_denied') {
      const c = calls.get(ev.tool_use_id);
      if (c) { c.permissionDenied = true; c.resultText ||= clipResult(String(ev.message ?? '')); }
    } else if (ev.type === 'assistant') {
      const m = ev.message ?? {};
      if (typeof m.model === 'string') models.add(m.model);
      if (typeof m.id === 'string' && m.usage) perMessageUsage.set(m.id, m.usage);
      for (const c of m.content ?? []) {
        if (c?.type === 'tool_use') {
          calls.set(c.id, { id: c.id, name: c.name, input: c.input ?? {}, resultText: '', permissionDenied: false });
        }
      }
    } else if (ev.type === 'user') {
      const content = ev.message?.content;
      if (!Array.isArray(content)) continue;
      for (const c of content) {
        if (c?.type !== 'tool_result') continue;
        const call = calls.get(c.tool_use_id);
        if (!call) continue;
        call.isError = c.is_error === true;
        if (c.exit_unknown === true) call.exitUnknown = true;
        call.resultText = clipResult(textOf(c.content));
      }
    } else if (ev.type === 'result') {
      resultRaw = ev;
    }
  }

  log.toolCalls = [...calls.values()];
  if (resultRaw) {
    const r = resultRaw;
    for (const name of Object.keys(r.modelUsage ?? {})) models.add(name);
    const u = r.usage ?? {};
    log.tokens = { input: num(u.input_tokens), output: num(u.output_tokens), cacheRead: num(u.cache_read_input_tokens), cacheCreation: num(u.cache_creation_input_tokens) };
    const basis = Object.values<any>(r.modelUsage ?? {})[0]?.costBasis;
    log.result = {
      durationMs: numOrNull(r.duration_ms), durationApiMs: numOrNull(r.duration_api_ms), turns: numOrNull(r.num_turns),
      costUsd: numOrNull(r.total_cost_usd), costBasis: strOrNull(basis), isError: r.is_error === true,
      subtype: strOrNull(r.subtype), stopReason: strOrNull(r.stop_reason), terminalReason: strOrNull(r.terminal_reason),
      finalText: typeof r.result === 'string' ? r.result.slice(0, MAX_FINAL_TEXT) : null,
    };
  } else {
    // Killed before the result line: approximate from per-message usage.
    for (const u of perMessageUsage.values()) {
      log.tokens.input += num(u.input_tokens);
      log.tokens.output += num(u.output_tokens);
      log.tokens.cacheRead += num(u.cache_read_input_tokens);
      log.tokens.cacheCreation += num(u.cache_creation_input_tokens);
    }
  }
  log.models = [...models];
  return log;
}

/** Scratch folder inside the workdir: the system temp folder is not writable in the confinement. */
export const SCRATCH_DIR = '.studio-tmp';
/** A scratch folder the role can write, and npm told not to wait for a network that is not there. */
/**
 * The scratch folder under the name programs get. On Linux the CLI's sandbox puts its sockets there, and a socket's path
 * may have only 107 characters: a long folder gets a short second name.
 */
export function scratchName(workdir: string, platform: string = process.platform): string {
  const real = `${workdir}/${SCRATCH_DIR}`;
  return platform === 'linux' && real.length > 60 ? `/tmp/studio-${createHash('sha256').update(real).digest('hex').slice(0, 16)}` : real;
}
export function makeScratch(workdir: string): void {
  const real = `${workdir}/${SCRATCH_DIR}`; const name = scratchName(workdir);
  fs.mkdirSync(real, { recursive: true });
  if (name === real) return;
  try { fs.symlinkSync(real, name); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || !fs.lstatSync(name).isSymbolicLink() || fs.readlinkSync(name) !== real) throw e; }
}

export function roleEnv(workdir: string): Record<string, string> {
  // GIT_CEILING_DIRECTORIES: git run in a folder with no .git of its own must not climb into a repository that
  // happens to contain the work folder (the person's own, e.g. ~/Prototype); the sandbox refuses it anyway.
  return { TMPDIR: scratchName(workdir), GIT_CEILING_DIRECTORIES: path.dirname(workdir), npm_config_offline: 'true', npm_config_update_notifier: 'false', npm_config_audit: 'false', npm_config_fund: 'false', NO_UPDATE_NOTIFIER: '1' };
}

export const claudeAdapter: CliAdapter = {
  id: 'claude',
  apiKeyEnvVar: 'ANTHROPIC_API_KEY',
  keychainService: 'anthropic-api-key',
  buildCommand: buildClaudeCommand,
  buildConfinement(spec): ConfinementFiles {
    return {
      files: { [SETTINGS_FILE]: JSON.stringify(buildSettings(spec), null, 2) + '\n' },
      env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', GIT_CONFIG_GLOBAL: '/dev/null', ...roleEnv(spec.workdir), ...spec.env },
    };
  },
  parseLog: (text) => parseClaudeLog(commonLog(text)),
  preflightModel: 'claude-haiku-5-5',
  preflightRetryModel: 'claude-opus-5-6',
  web: true,
};

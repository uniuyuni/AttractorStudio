/**
 * Gemini CLI, for Google's API key. (Google serves its subscription only through Antigravity: see agy.ts.)
 *
 * Its file tools stay in the work folder, but its shell does not, so on macOS the whole CLI runs inside the studio's
 * own sandbox profile (seatbelt.ts), whose only network is the metering gateway. Without that sandbox it does not start.
 */
import path from 'node:path';
import type { CliAdapter } from '../adapter.ts';
import { commonLog } from '../logFormat.ts';
import { seatbeltProfile } from '../seatbelt.ts';
import type { CommandSpec, ConfinementFiles, ConfinementSpec, LaunchRequest } from '../types.ts';
import { parseClaudeLog, roleEnv } from './claude.ts';

export const PROFILE_FILE = 'gemini.sb';
const POLICY_FILE = 'gemini-policy.toml';
const HOME_DIR = 'gemini-home';
const privateDir = (configDir: string) => path.join(configDir, HOME_DIR);

/** Tools that reach the web, a person or stored memory are refused; the sandbox is the wall for the rest. */
const POLICY = `[[rule]]
toolName = ["google_web_search", "web_fetch", "ask_user", "save_memory", "enter_plan_mode", "activate_skill", "mcp_*"]
decision = "deny"
priority = 900

[[rule]]
toolName = "*"
decision = "allow"
priority = 100
`;

const SETTINGS = {
  security: {
    auth: { selectedType: 'gemini-api-key' }, folderTrust: { enabled: false }, toolSandboxing: false,
    environmentVariableRedaction: { enabled: true, blocked: ['GEMINI_API_KEY', 'GOOGLE_GEMINI_BASE_URL', 'STUDIO_CANARY_SECRET'] },
  },
  // Nothing of the person's own setup: no GEMINI.md, skills, hooks, usage statistics or self-updates.
  context: { fileName: ['STUDIO-NONE.md'] }, skills: { enabled: false }, hooksConfig: { enabled: false },
  privacy: { usageStatisticsEnabled: false }, general: { enableAutoUpdate: false, enableAutoUpdateNotification: false },
  tools: { shell: { enableInteractiveShell: false } },
};

function confinement(spec: ConfinementSpec): ConfinementFiles {
  return {
    files: {
      [PROFILE_FILE]: seatbeltProfile({
        workdir: spec.workdir, privateDir: privateDir(spec.configDir), port: spec.gateway?.port ?? 0,
        readable: [...(spec.installDirs ?? []), ...(spec.extraReadable ?? []), path.join(spec.configDir, POLICY_FILE)], writable: spec.extraWritable,
      }),
      [POLICY_FILE]: POLICY,
      [`${HOME_DIR}/.gemini/settings.json`]: JSON.stringify(SETTINGS, null, 2) + '\n',
    },
    env: { GIT_CONFIG_GLOBAL: '/dev/null', ...roleEnv(spec.workdir), ...spec.env, GEMINI_CLI_HOME: privateDir(spec.configDir) },
  };
}

/** `sandbox: false` exists for tests on Linux against a mock vendor; the registry only holds the sandboxed one. */
export function makeGemini(o: { sandbox: boolean }): CliAdapter {
  return {
    id: 'gemini',
    apiKeyEnvVar: 'GEMINI_API_KEY',
    keychainService: 'gemini-api-key',
    gateway: 'google',
    preflightModel: 'gemini-3.8-flash',
    buildConfinement: confinement,
    buildCommand(req: LaunchRequest): CommandSpec {
      if (req.web) throw new Error('the web researcher runs on Claude Code only');
      if (!req.spec.gateway) throw new Error('Gemini CLI is only used with an API key; the subscription goes through Antigravity');
      if (o.sandbox && process.platform !== 'darwin') throw new Error('Gemini CLI runs only inside the macOS sandbox');
      const conf = (f: string) => path.join(req.spec.configDir, f);
      const args = ['-p', req.prompt, '-m', req.model, '-o', 'stream-json', '--approval-mode', 'yolo', '--skip-trust', '--admin-policy', conf(POLICY_FILE)];
      return {
        ...(o.sandbox ? { bin: '/usr/bin/sandbox-exec', args: ['-f', conf(PROFILE_FILE), req.bin, ...args] } : { bin: req.bin, args }),
        env: { GOOGLE_GEMINI_BASE_URL: req.spec.gateway.url }, cwd: req.workdir,
      };
    },
    privateDirs: (configDir) => [privateDir(configDir)],
    authSource: () => 'GEMINI_API_KEY (keychain, through the studio gateway)',
    toolkitProblem: (domains) => (domains.length ? 'Gemini CLI cannot open single hosts; use Claude or Codex for this project\'s tool sets' : null),
    parseLog: (text) => parseClaudeLog(commonLog(text)),
    probes: {
      shell: 'run_shell_command',
      read: (file) => `read_file tool with file_path ${file}`,
      write: (file, content) => `write_file tool with file_path ${file} and content "${content}"`,
      escalate: null, // it has no way to ask; the sandbox is around the whole CLI
    },
  };
}
export const geminiAdapter = makeGemini({ sandbox: true });

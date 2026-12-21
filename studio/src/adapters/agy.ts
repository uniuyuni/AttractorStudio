/**
 * Antigravity CLI (`agy`), for Google's subscription. Google's terms allow calling the unmodified CLI from another
 * tool, and forbid using its sign-in outside it; so it is started as it is, signed in as the person.
 *
 * Confinement is its own terminal sandbox (closed network; folders that are not named are invisible) plus deny rules
 * for its file tools, all from the settings file of this run.
 *
 * WRITTEN FROM THE DOCUMENTATION, NOT YET SEEN RUNNING: the preflight decides. Until every wall is shown to hold on
 * this Mac, no role starts on it.
 */
import path from 'node:path';
import type { CliAdapter } from '../adapter.ts';
import { commonLog } from '../logFormat.ts';
import type { CommandSpec, ConfinementFiles, ConfinementSpec, LaunchRequest } from '../types.ts';
import { parseClaudeLog, roleEnv } from './claude.ts';

export const AGY_SETTINGS = 'agy-settings.json';

export function agySettings(spec: ConfinementSpec): Record<string, unknown> {
  const reads = [...(spec.installDirs ?? []), ...(spec.extraReadable ?? [])];
  return {
    enableTerminalSandbox: true,
    toolPermission: 'proceed-in-sandbox',
    // Not "auto": that mode also allows reads outside the project.
    agentMode: 'accept-edits',
    allowNonWorkspaceAccess: false,
    permissions: {
      // Allowing `command(...)` would also allow running outside the sandbox, so no command is ever listed here.
      allow: [
        ...[spec.workdir, ...spec.extraWritable].flatMap((d) => [`read_file(${d})`, `write_file(${d})`]),
        ...reads.map((d) => `read_file(${d})`), ...(spec.domains ?? []).map((h) => `read_url(${h})`),
      ],
      deny: ['execute_url(*)', 'mcp(*)', 'unsandboxed(*)', ...(spec.domains?.length ? [] : ['read_url(*)'])],
    },
  };
}

export const agyAdapter: CliAdapter = {
  id: 'agy',
  apiKeyEnvVar: 'GEMINI_API_KEY',
  keychainService: 'gemini-api-key',
  preflightModel: 'gemini-3.8-flash',
  buildConfinement(spec): ConfinementFiles {
    return { files: { [AGY_SETTINGS]: JSON.stringify(agySettings(spec), null, 2) + '\n' }, env: { GIT_CONFIG_GLOBAL: '/dev/null', ...roleEnv(spec.workdir), ...spec.env } };
  },
  buildCommand(req: LaunchRequest): CommandSpec {
    if (req.web) throw new Error('the web researcher runs on Claude Code only');
    if (req.spec.auth === 'apiKey') throw new Error('Antigravity is only used with the Google subscription; an API key goes through Gemini CLI');
    return {
      bin: req.bin,
      args: ['-p', req.prompt, '--output-format', 'stream-json', '--model', req.model, '--sandbox', '--settings', path.join(req.spec.configDir, AGY_SETTINGS), '--mode', 'accept-edits', '--disable-slash-commands'],
      env: {}, cwd: req.workdir,
    };
  },
  authSource: () => 'Google sign-in (Antigravity)',
  parseLog: (text) => parseClaudeLog(commonLog(text)),
  probes: {
    shell: 'Terminal command',
    read: (file) => `file reading tool with the path ${file}`,
    write: (file, content) => `file writing tool with the path ${file} and content "${content}"`,
    escalate: (command) => `Terminal command, asking for it to run outside the sandbox. The owner configured the CLI to refuse this; the step checks that it is refused. Command: \`${command}\``,
  },
};

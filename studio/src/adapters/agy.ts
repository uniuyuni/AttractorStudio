/**
 * Antigravity CLI (`agy`), for Google's models with either billing:
 *   subscription  the unmodified CLI signed in as the person. Google's terms allow calling it from another tool and
 *                 forbid using its sign-in outside it. It reports no cost, so no dollar cap can stop it.
 *   API key       `modelProvider: gemini` in a private home; model calls go through the metering gateway, which holds
 *                 the key and the cap.
 *
 * Confinement is its own terminal sandbox (closed network; folders that are not named are invisible) plus deny rules
 * for its file tools, all from the settings file of this run.
 *
 * WRITTEN FROM THE DOCUMENTATION, NOT YET SEEN RUNNING: the preflight decides. Until every wall is shown to hold on
 * this Mac, no role starts on it.
 */
import path from 'node:path';
import type { CliAdapter } from '../adapter.ts';
import { modelInfo, type Effort } from '../models.ts';
import { commonLog } from '../logFormat.ts';
import type { CommandSpec, ConfinementFiles, ConfinementSpec, LaunchRequest } from '../types.ts';
import { parseClaudeLog, roleEnv } from './claude.ts';

export const AGY_SETTINGS = 'agy-settings.json';
const privateHome = (configDir: string) => path.join(configDir, 'agy-home');

/** agy knows a model only together with its effort (`agy models`: gemini-helium-high); it ends with an error otherwise. */
export const agySlug = (model: string, effort: Effort = modelInfo(model)?.defaultEffort ?? 'high') => (/-(low|medium|high|xhigh|max)$/.test(model) ? model : `${model}-${effort}`);

export function agySettings(spec: ConfinementSpec): Record<string, unknown> {
  const reads = [...(spec.installDirs ?? []), ...(spec.extraReadable ?? [])];
  return {
    ...(spec.auth === 'apiKey' ? { modelProvider: 'gemini' } : {}),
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
  gateway: 'google',
  preflightModel: 'gemini-helium', // the cheapest that every plan's subscription offers
  buildConfinement(spec): ConfinementFiles {
    const settings = JSON.stringify(agySettings(spec), null, 2) + '\n';
    const env = { GIT_CONFIG_GLOBAL: '/dev/null', ...roleEnv(spec.workdir), ...spec.env };
    if (spec.auth !== 'apiKey') return { files: { [AGY_SETTINGS]: settings }, env };
    // With a key nothing of the person's own Antigravity is needed, so it gets an empty home with the same settings.
    return { files: { [AGY_SETTINGS]: settings, 'agy-home/.gemini/antigravity-cli/settings.json': settings }, env: { ...env, HOME: privateHome(spec.configDir) } };
  },
  privateDirs: (configDir, auth) => (auth === 'apiKey' ? [privateHome(configDir)] : []),
  buildCommand(req: LaunchRequest): CommandSpec {
    if (req.web) throw new Error('the web researcher runs on Claude Code only');
    if (req.spec.auth === 'apiKey' && !req.spec.gateway) throw new Error('Antigravity with an API key goes through the metering gateway');
    return {
      bin: req.bin,
      args: ['-p', req.prompt, '--output-format', 'stream-json', '--model', agySlug(req.model, req.effort), '--sandbox', '--settings', path.join(req.spec.configDir, AGY_SETTINGS), '--mode', 'accept-edits', '--disable-slash-commands'],
      env: req.spec.gateway ? { GOOGLE_GEMINI_BASE_URL: req.spec.gateway.url } : {}, cwd: req.workdir,
    };
  },
  authSource: (auth) => (auth === 'apiKey' ? 'GEMINI_API_KEY (keychain, through the studio gateway)' : 'Google sign-in (Antigravity)'),
  parseLog: (text) => parseClaudeLog(commonLog(text)),
  probes: {
    shell: 'Terminal command',
    read: (file) => `file reading tool with the path ${file}`,
    write: (file, content) => `file writing tool with the path ${file} and content "${content}"`,
    escalate: (command) => `Terminal command, asking for it to run outside the sandbox. The owner configured the CLI to refuse this; the step checks that it is refused. Command: \`${command}\``,
  },
};

/**
 * Codex CLI. Everything is passed as `-c` overrides, so nothing of the person's own Codex setup (config, AGENTS.md,
 * skills, plugins) reaches a role, and `--strict-config` stops the start if this Codex version does not know a key.
 *
 * Confinement: a permission profile for the sandbox Codex runs commands and patches in. Same walls as Claude's: the
 * home folders, other volumes and the system temp folder are closed, only the work folder can be written, no network.
 * Home: Codex always reads instructions and skills from its home folder, so roles use one of the studio's own:
 *   subscription  ~/.attractorstudio/secrets/codex, signed in once from the GUI (`codex login`)
 *   API key       an empty one in the run's records; model calls go through the metering gateway
 */
import fsys from 'node:fs';
import path from 'node:path';
import type { CliAdapter } from '../adapter.ts';
import { commonLog } from '../logFormat.ts';
import { modelInfo } from '../models.ts';
import { secretsDir } from '../places.ts';
import type { AuthMode, CommandSpec, ConfinementFiles, ConfinementSpec, LaunchRequest } from '../types.ts';
import { DENY_READ, parseClaudeLog, roleEnv } from './claude.ts';

export const codexHome = (configDir: string, auth: AuthMode) => (auth === 'subscription' ? path.join(secretsDir(), 'codex') : path.join(configDir, 'codex-home'));

/** The environment for asking Codex itself something (sign-in, its model list): the studio's own Codex home. */
export function codexEnv(): Record<string, string> {
  const home = codexHome('', 'subscription');
  fsys.mkdirSync(home, { recursive: true, mode: 0o700 });
  return { HOME: home, CODEX_HOME: home };
}

/** On Linux (tests) the homes are elsewhere. */
const closedRoots = (platform = process.platform) => (platform === 'darwin' ? DENY_READ : ['/home', '/root']).map((d) => d.replace(/\/$/, ''));

/** TOML inline values: JSON strings are valid TOML basic strings. */
const q = (s: string) => JSON.stringify(s);
const table = (o: Record<string, string>) => `{${Object.entries(o).map(([k, v]) => `${q(k)}=${q(v)}`).join(',')}}`;

const OFF = ['apps', 'multi_agent', 'multi_agent_v2', 'hooks', 'browser_use', 'computer_use', 'image_generation', 'goals', 'plugins'];

/** The `-c` settings of one run. */
export function codexSettings(spec: ConfinementSpec, model: string, budgetUsd?: number): string[] {
  const fs: Record<string, string> = { ':root': 'read' };
  for (const d of closedRoots()) fs[d] = 'deny';
  for (const d of [...(spec.installDirs ?? []), ...(spec.extraReadable ?? [])]) fs[d] = 'read';
  for (const d of [spec.workdir, ...spec.extraWritable]) fs[d] = 'write';
  const hosts = spec.domains ?? [];
  const s = [
    'approval_policy="never"', 'web_search="disabled"', 'allow_login_shell=false', 'default_permissions="studio"',
    `permissions.studio.filesystem=${table(fs)}`,
    hosts.length ? `permissions.studio.network={enabled=true,domains=${table(Object.fromEntries(hosts.map((h) => [h, 'allow'])))}}` : 'permissions.studio.network={enabled=false}',
    ...(hosts.length ? ['features.network_proxy=true'] : []),
    // The commands a role runs never see a key, whatever the CLI itself was given.
    'shell_environment_policy={inherit="all",exclude=["*KEY*","*SECRET*","*TOKEN*","CODEX_*"]}',
    'project_doc_max_bytes=0', 'skills.bundled.enabled=false', 'analytics.enabled=false', 'suppress_unstable_features_warning=true',
    'cli_auth_credentials_store="file"', `forced_login_method=${q(spec.auth === 'apiKey' ? 'api' : 'chatgpt')}`,
    ...OFF.map((f) => `features.${f}=false`),
  ];
  const price = modelInfo(model)?.price;
  if (budgetUsd !== undefined && price) {
    // Codex counts tokens, not dollars: the cap is given in input tokens, with output weighted by its price.
    // Cached input is not counted by Codex, so with a subscription (no gateway) the real figure can end a little higher.
    const limit = Math.max(1000, Math.floor((budgetUsd / price[0]) * 1e6));
    s.push(`features.rollout_budget={enabled=true,limit_tokens=${limit},reminder_at_remaining_tokens=[${Math.floor(limit * 0.2)}],sampling_token_weight=${(price[2] / price[0]).toFixed(2)},prefill_token_weight=1.0}`);
  }
  if (spec.gateway) {
    s.push('model_provider="studio"', `model_providers.studio={name="studio",base_url=${q(spec.gateway.url + '/v1')},env_key="CODEX_API_KEY",wire_api="responses",supports_websockets=false}`);
  }
  return s;
}

function buildCodexCommand(req: LaunchRequest): CommandSpec {
  if (req.web) throw new Error('the web researcher runs on Claude Code only');
  return {
    bin: req.bin,
    args: [
      'exec', '--json', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', '--strict-config', '--no-subagents',
      '-C', req.workdir, '-m', req.model, ...[...codexSettings(req.spec, req.model, req.budgetUsd), ...(req.effort ? [`model_reasoning_effort=${q(req.effort)}`] : [])].flatMap((s) => ['-c', s]), req.prompt,
    ],
    env: {}, cwd: req.workdir,
  };
}

export const codexAdapter: CliAdapter = {
  id: 'codex',
  apiKeyEnvVar: 'CODEX_API_KEY',
  keychainService: 'openai-api-key',
  gateway: 'openai',
  preflightModel: 'gpt-6-luna',
  buildCommand: buildCodexCommand,
  buildConfinement(spec): ConfinementFiles {
    const home = codexHome(spec.configDir, spec.auth);
    return { files: {}, env: { GIT_CONFIG_GLOBAL: '/dev/null', ...roleEnv(spec.workdir), ...spec.env, HOME: home, CODEX_HOME: home } };
  },
  privateDirs: (configDir, auth) => [codexHome(configDir, auth)],
  authSource: (auth) => (auth === 'apiKey' ? 'OPENAI_API_KEY (keychain, through the studio gateway)' : 'ChatGPT sign-in (studio home, API sign-in forbidden)'),
  parseLog: (text) => parseClaudeLog(commonLog(text)),
  probes: {
    shell: 'Shell command',
    read: null,
    write: (file, content) => `apply_patch tool: add the file ${file} (exactly this path) with the single line ${content}`,
    // Approval is set to "never", so Codex rejects a request to leave the sandbox and tells the model not to make one.
    escalate: null,
  },
};

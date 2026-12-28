import { execFileSync } from 'node:child_process';
import type { CliAdapter } from './adapter.ts';
import { inCloud } from './places.ts';
import type { AuthMode } from './types.ts';

/** Only these parent variables reach the CLI. HOME is needed for subscription sign-in. */
const BASE_ENV_KEYS = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TMPDIR', 'TERM'];

export function readKeychain(service: string): string {
  try {
    return execFileSync('security', ['find-generic-password', '-s', service, '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    throw new Error(`keychain item "${service}" could not be read`); // never include output
  }
}

export interface ChildEnv {
  env: Record<string, string>;
  /** Secret values placed in env, so callers can scan logs for them. Never print these. */
  secrets: string[];
}

/**
 * Build the child's whole environment. Subscription: the API-key variable is never set, even if the
 * parent has one, so a run can't silently bill the API. apiKey: key is read now and only goes into env.
 */
export function buildChildEnv(
  adapter: CliAdapter, auth: AuthMode, cmdEnv: Record<string, string>,
  parentEnv: NodeJS.ProcessEnv = process.env, keyReader: (service: string) => string = readKeychain,
): ChildEnv {
  const env: Record<string, string> = {};
  for (const k of BASE_ENV_KEYS) { const v = parentEnv[k]; if (v !== undefined) env[k] = v; }
  Object.assign(env, cmdEnv);
  delete env[adapter.apiKeyEnvVar];
  if (auth === 'apiKey') {
    const key = keyReader(adapter.keychainService);
    env[adapter.apiKeyEnvVar] = key;
    return { env, secrets: [key] };
  }
  // A cloud machine has no sign-in of its own: the person's long-lived token stands in for it. Shell commands never see it.
  const token = inCloud() && adapter.id === 'claude' ? parentEnv.CLAUDE_CODE_OAUTH_TOKEN : undefined;
  if (token) env.CLAUDE_CODE_OAUTH_TOKEN = token;
  return { env, secrets: token ? [token] : [] };
}

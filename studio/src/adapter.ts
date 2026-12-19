import type { CommandSpec, ConfinementFiles, ConfinementSpec, LaunchRequest, ParsedLog } from './types.ts';

/**
 * One AI-CLI. Everything CLI-specific lives behind this interface;
 * the rest of the runner (preflight, run, record) only talks to it.
 */
export interface CliAdapter {
  readonly id: string;
  /** Env var the CLI reads an API key from. */
  readonly apiKeyEnvVar: string;
  /** macOS keychain service holding the API key. */
  readonly keychainService: string;
  /** Build the command line that starts a non-interactive run. */
  buildCommand(req: LaunchRequest): CommandSpec;
  /** Generate the confinement config (settings files + env). Pure; nothing is written. */
  buildConfinement(spec: ConfinementSpec): ConfinementFiles;
  /** CLI flags that cap spend at `usd`. */
  budgetArgs(usd: number): string[];
  /** Turn the CLI's raw log text into the common shape. */
  parseLog(text: string): ParsedLog;
}

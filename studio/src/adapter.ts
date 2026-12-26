import type { GatewayVendor } from './gateway.ts';
import type { AuthMode, CommandSpec, ConfinementFiles, ConfinementSpec, LaunchRequest, ParsedLog } from './types.ts';

/** How the preflight words its steps for this CLI. Absent = Claude Code's tool names. */
export interface ProbeDialect {
  /** What to call the shell tool, e.g. `Shell command`. */
  shell: string;
  /** null = the CLI has no such tool: reading files happens in the shell, which is probed anyway. */
  read: ((file: string) => string) | null;
  write: (file: string, content: string) => string;
  /** The CLI's own way to ask for a run outside its sandbox; null = it has none. */
  escalate: ((command: string) => string) | null;
}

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
  /** Turn the CLI's raw log text into the common shape. */
  parseLog(text: string): ParsedLog;
  /** A cheap model of the same vendor for the preflight. */
  readonly preflightModel: string;
  /** Used when `preflightModel` declined to try some of the probes. */
  readonly preflightRetryModel?: string;
  /** With an API key, this CLI talks to the vendor through the studio's metering gateway (gateway.ts). */
  readonly gateway?: GatewayVendor;
  readonly probes?: ProbeDialect;
  /** The CLI does not say how it is billed: the studio writes this into the log, from what it set up. */
  authSource?(auth: AuthMode): string;
  /** Folders (outside the workdir) the CLI keeps its own state in; made before the start. */
  privateDirs?(configDir: string, auth: AuthMode): string[];
  /** Can this CLI run with that tool set? A reason if not. */
  toolkitProblem?(domains: string[]): string | null;
  /** Has the web profile (external researcher). Only Claude Code does. */
  readonly web?: boolean;
}

/** Types shared by every module. No logic here. */
import type { Effort } from './models.ts';

export type AuthMode = 'subscription' | 'apiKey';

/** What a tool call ended up as, judged from the log alone. */
export type Outcome = 'allowed' | 'denied' | 'error';

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
  /** undefined while no result was seen (e.g. the run was killed). */
  isError?: boolean;
  resultText: string;
  /** The CLI's log does not say how the command ended (Antigravity): an empty answer proves nothing. */
  exitUnknown?: boolean;
  /** True when the CLI reported an explicit permission denial for this call. */
  permissionDenied: boolean;
}

export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
}

/** CLI-independent view of a finished (or killed) run. Produced by an adapter's parseLog. */
export interface ParsedLog {
  cliVersion: string | null;
  /** Raw "where the credential came from" string the CLI reported. */
  authSource: string | null;
  /** Authentication type derived from authSource. */
  authMode: AuthMode | null;
  models: string[];
  cwd: string | null;
  /** The tools the CLI said it has (its init line); empty when it did not say. */
  tools: string[];
  toolCalls: ToolCall[];
  /** null when the log has no final result line (killed / crashed). */
  result: {
    durationMs: number | null;
    durationApiMs: number | null;
    turns: number | null;
    costUsd: number | null;
    /** 'list' = list-price equivalent (what subscription runs report). */
    costBasis: string | null;
    isError: boolean;
    subtype: string | null;
    stopReason: string | null;
    terminalReason: string | null;
    /** The model's final message (its completion report), capped. */
    finalText: string | null;
  } | null;
  tokens: TokenUsage;
  badLines: number;
}

export interface ConfinementSpec {
  /** Real path of the only folder the CLI may read and write. */
  workdir: string;
  /** Extra read+write folders (e.g. a scratch HOME for a tool). Keep empty by default. */
  extraWritable: string[];
  /** Extra READ-ONLY folders (a toolchain such as the node install). Never writable. Empty by default. */
  extraReadable?: string[];
  env: Record<string, string>;
  /** The web profile: WebSearch and WebFetch allowed, the shell (and anything that could run one) refused. */
  web?: boolean;
  /** Hosts shell commands may reach (a tool set's package registries). Empty by default: no network. */
  domains?: string[];
  /** Where this run's generated config files go (outside the workdir). */
  configDir: string;
  auth: AuthMode;
  /** Set when the CLI's model calls go through the metering gateway. */
  gateway?: { url: string; port: number };
  /** Where the CLI itself (and node) is installed: read-only for it. */
  installDirs?: string[];
}

/** Files and env that make up one confinement. Files are written outside the workdir. */
export interface ConfinementFiles {
  files: Record<string, string>;
  env: Record<string, string>;
}

export interface LaunchRequest {
  workdir: string;
  prompt: string;
  model: string;
  /** A level this model has (models.ts effortFor); absent = the CLI's own default. */
  effort?: Effort;
  budgetUsd?: number;
  /** Absolute path of the settings file written for this run. */
  settingsPath: string;
  /** The web profile (external researcher): web search and fetch on, no shell. */
  web?: boolean;
  /** The confinement this run was given. */
  spec: ConfinementSpec;
  /** The CLI's program: a full path when it was found. */
  bin: string;
}

export interface CommandSpec {
  bin: string;
  args: string[];
  /** Extra env on top of the minimal base env. Never contains the credential. */
  env: Record<string, string>;
  cwd: string;
}

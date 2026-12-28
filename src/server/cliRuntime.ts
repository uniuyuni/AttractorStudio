import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export type CliId = 'codex' | 'claude' | 'antigravity' | 'opencode';
export type CliPermissionMode = 'read-only' | 'workspace-write';

export interface CliStatus {
  id: CliId;
  name: string;
  command: string;
  installed: boolean;
  executablePath: string | null;
  version: string | null;
  status: 'ready' | 'missing' | 'error';
  message: string;
  canExecute: boolean;
  executionNote: string;
}

interface CliDefinition {
  id: CliId;
  name: string;
  command: string;
  versionArgs: string[];
  buildArgs: (prompt: string, permissionMode: CliPermissionMode) => string[];
  canExecute: boolean;
  executionNote: string;
}

const CLI_DEFINITIONS: CliDefinition[] = [
  {
    id: 'codex',
    name: 'Codex CLI',
    command: 'codex',
    versionArgs: ['--version'],
    buildArgs: (prompt, permissionMode) => ['exec', '--json', '--sandbox', permissionMode, '--skip-git-repo-check', prompt],
    canExecute: true,
    executionNote: 'Codex exec の read-only sandbox で起動します。',
  },
  {
    id: 'claude',
    name: 'Claude Code',
    command: 'claude',
    versionArgs: ['--version'],
    buildArgs: (prompt, permissionMode) => ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', permissionMode === 'workspace-write' ? 'acceptEdits' : 'plan', prompt],
    canExecute: true,
    executionNote: 'Claude Code の plan permission mode で起動します。',
  },
  {
    id: 'antigravity',
    name: 'Antigravity CLI',
    command: 'agy',
    versionArgs: ['--version'],
    buildArgs: (prompt, permissionMode) => ['-p', prompt, '--output-format', 'stream-json', '--mode', permissionMode === 'workspace-write' ? 'accept-edits' : 'plan'],
    canExecute: true,
    executionNote: 'agy -p + stream-json。既定は --mode plan、編集を許可する場合のみ accept-edits を指定します。',
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    command: 'opencode',
    versionArgs: ['--version'],
    buildArgs: (prompt) => ['run', '--format', 'json', prompt],
    canExecute: false,
    executionNote: '検出のみ対応。非対話実行時の権限・承認動作を追加検証中です。',
  },
];

const MAX_PROMPT_LENGTH = 20_000;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
const PROBE_TIMEOUT_MS = 5_000;

function pathCandidates(command: string): string[] {
  const extensions = process.platform === 'win32'
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';')
    : [''];
  const entries = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  return entries.flatMap((entry) => extensions.map((extension) => path.join(entry, command + extension)));
}

function findExecutable(command: string): string | null {
  for (const candidate of pathCandidates(command)) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return fs.realpathSync(candidate);
    } catch {
      // Continue through PATH.
    }
  }
  return null;
}

function runProbe(executable: string, args: string[]): Promise<{ output: string; code: number | null; error?: string }> {
  return new Promise((resolve) => {
    let output = '';
    let settled = false;
    let child: ChildProcess;
    const finish = (result: { output: string; code: number | null; error?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child?.kill('SIGKILL');
      finish({ output, code: null, error: 'version probe timed out' });
    }, PROBE_TIMEOUT_MS);
    try {
      child = spawn(executable, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout?.on('data', (chunk: Buffer) => { output += chunk.toString('utf8'); });
      child.stderr?.on('data', (chunk: Buffer) => { output += chunk.toString('utf8'); });
      child.on('error', (error) => finish({ output, code: null, error: error.message }));
      child.on('close', (code) => finish({ output, code }));
    } catch (error) {
      finish({ output, code: null, error: error instanceof Error ? error.message : String(error) });
    }
  });
}

export async function detectInstalledClis(): Promise<CliStatus[]> {
  return Promise.all(CLI_DEFINITIONS.map(async (definition): Promise<CliStatus> => {
    const executablePath = findExecutable(definition.command);
    if (!executablePath) {
      return {
        id: definition.id,
        name: definition.name,
        command: definition.command,
        installed: false,
        executablePath: null,
        version: null,
        status: 'missing',
        message: 'PATH 上に実行ファイルが見つかりません。',
        canExecute: definition.canExecute,
        executionNote: definition.executionNote,
      };
    }

    const probe = await runProbe(executablePath, definition.versionArgs);
    const version = probe.output.trim().split(/\r?\n/)[0]?.slice(0, 160) || null;
    return {
      id: definition.id,
      name: definition.name,
      command: definition.command,
      installed: probe.code === 0,
      executablePath,
      version,
      status: probe.code === 0 ? 'ready' : 'error',
      message: probe.code === 0
        ? '実行ファイルを検出しました。認証状態は実行時にCLI自身が判定します。'
        : probe.error || `バージョン確認に失敗しました (exit ${String(probe.code)}).`,
      canExecute: definition.canExecute,
      executionNote: definition.executionNote,
    };
  }));
}

export function buildCliInvocation(cliId: string, prompt: string, permissionMode: CliPermissionMode = 'read-only'): { executable: string; args: string[] } {
  const definition = CLI_DEFINITIONS.find((item) => item.id === cliId);
  if (!definition) throw new Error('未対応のCLIが指定されました。');
  if (!definition.canExecute) throw new Error(`${definition.name} の実行アダプターは現在準備中です。検出のみ利用できます。`);
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('実行する指示を入力してください。');
  if (prompt.length > MAX_PROMPT_LENGTH) throw new Error(`指示は最大 ${MAX_PROMPT_LENGTH.toLocaleString()} 文字です。`);

  const executable = findExecutable(definition.command);
  if (!executable) throw new Error(`${definition.name} がPATH上に見つかりません。`);

  return { executable, args: definition.buildArgs(prompt, permissionMode) };
}

export function validateWorkingDirectory(cwd: unknown): string {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) {
    throw new Error('作業フォルダには絶対パスを指定してください。');
  }
  const resolved = fs.realpathSync(cwd);
  if (!fs.statSync(resolved).isDirectory()) throw new Error('作業フォルダがディレクトリではありません。');
  return resolved;
}

function killProcessTree(child: ChildProcess): NodeJS.Timeout | null {
  if (!child.pid) return null;
  if (process.platform !== 'win32') {
    try {
      process.kill(-child.pid, 'SIGTERM');
      const forceTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* process group already exited */ }
        }
      }, 1_500);
      forceTimer.unref();
      return forceTimer;
    } catch {
      // Fall back to killing the direct child.
    }
  }
  child.kill('SIGTERM');
  const forceTimer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }, 1_500);
  forceTimer.unref();
  return forceTimer;
}
export function streamCliExecution(
  cliId: string,
  cwd: string,
  prompt: string,
  permissionMode: CliPermissionMode,
  onEvent: (event: string, payload: Record<string, unknown>) => void,
  onClose: () => void,
): { cancel: () => void } {
  const invocation = buildCliInvocation(cliId, prompt, permissionMode);
  const workingDirectory = validateWorkingDirectory(cwd);
  let totalOutputBytes = 0;
  let finished = false;
  let forceKillTimer: NodeJS.Timeout | null = null;
  let timedOut = false;
  let cancelled = false;
  let child: ChildProcess;

  const finish = (code: number | null, signal: NodeJS.Signals | null, error?: string) => {
    if (finished) return;
    finished = true;
    clearTimeout(timeout);
    if (forceKillTimer) clearTimeout(forceKillTimer);
    onEvent('complete', {
      exitCode: code,
      signal,
      timedOut,
      cancelled,
      error: error || null,
      success: code === 0 && !timedOut && !cancelled && !error,
    });
    onClose();
  };

  const timeout = setTimeout(() => {
    timedOut = true;
    forceKillTimer = killProcessTree(child);
  }, DEFAULT_TIMEOUT_MS);

  onEvent('started', { executable: invocation.executable, args: invocation.args, cwd: workingDirectory, permissionMode });

  try {
    child = spawn(invocation.executable, invocation.args, {
      cwd: workingDirectory,
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
      shell: false,
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    finish(null, null, error instanceof Error ? error.message : String(error));
    return { cancel: () => undefined };
  }

  const forward = (stream: 'stdout' | 'stderr', chunk: Buffer) => {
    totalOutputBytes += chunk.byteLength;
    if (totalOutputBytes > MAX_OUTPUT_BYTES) {
      onEvent('error', { message: '出力が2MBを超えたため、安全のためプロセスを停止します。' });
      forceKillTimer = killProcessTree(child);
      return;
    }
    onEvent(stream, { chunk: chunk.toString('utf8') });
  };
  child.stdout?.on('data', (chunk: Buffer) => forward('stdout', chunk));
  child.stderr?.on('data', (chunk: Buffer) => forward('stderr', chunk));
  child.on('error', (error) => finish(null, null, error.message));
  child.on('close', (code, signal) => finish(code, signal));

  return {
    cancel: () => {
      if (finished || cancelled) return;
      cancelled = true;
      forceKillTimer = killProcessTree(child);
    },
  };
}

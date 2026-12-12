import { useEffect, useRef, useState } from 'react';
import { Activity, AlertCircle, CheckCircle2, CircleHelp, Loader2, Play, RefreshCw, Square, Terminal } from 'lucide-react';

type CliId = 'codex' | 'claude' | 'antigravity' | 'opencode';

interface CliStatus {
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

interface CliRunnerViewProps {
  defaultCwd: string;
}

export function CliRunnerView({ defaultCwd }: CliRunnerViewProps) {
  const [statuses, setStatuses] = useState<CliStatus[]>([]);
  const [selectedCli, setSelectedCli] = useState<CliId>('antigravity');
  const [cwd, setCwd] = useState(defaultCwd);
  const [prompt, setPrompt] = useState('');
  const [allowWorkspaceEdits, setAllowWorkspaceEdits] = useState(false);
  const [output, setOutput] = useState('');
  const [invocation, setInvocation] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    if (defaultCwd) setCwd(defaultCwd);
  }, [defaultCwd]);

  async function refreshStatuses() {
    setIsLoading(true);
    setError(null);
    try {
      const response = await fetch('/api/cli/status');
      const payload = await response.json() as { clis?: CliStatus[]; error?: string };
      if (!response.ok) throw new Error(payload.error || `CLI検出に失敗しました (HTTP ${response.status})`);
      setStatuses(payload.clis || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  }

  useEffect(() => {
    void refreshStatuses();
  }, []);

  async function runTask() {
    setError(null);
    setResult(null);
    setOutput('');
    setInvocation(null);
    setIsRunning(true);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const response = await fetch('/api/cli/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cliId: selectedCli, cwd, prompt, permissionMode: allowWorkspaceEdits ? 'workspace-write' : 'read-only' }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(payload.error || `CLI実行に失敗しました (HTTP ${response.status})`);
      }
      if (!response.body) throw new Error('実行結果のストリームを取得できませんでした。');

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let completed = false;

      const handleFrame = (frame: string) => {
        let event = 'message';
        const dataLines: string[] = [];
        for (const line of frame.split(/\r?\n/)) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        }
        if (!dataLines.length) return;
        let data: Record<string, unknown> = {};
        try { data = JSON.parse(dataLines.join('\n')) as Record<string, unknown>; } catch { return; }

        if (event === 'started') {
          const args = Array.isArray(data.args) ? data.args.map(String) : [];
          setInvocation(JSON.stringify([String(data.executable || ''), ...args], null, 2));
        } else if (event === 'stdout' || event === 'stderr') {
          const chunk = typeof data.chunk === 'string' ? data.chunk : '';
          setOutput((current) => (current + (event === 'stderr' ? `[stderr] ${chunk}` : chunk)).slice(-120_000));
        } else if (event === 'error') {
          setError(typeof data.message === 'string' ? data.message : 'CLI実行中にエラーが発生しました。');
        } else if (event === 'complete') {
          completed = true;
          const code = data.exitCode === null ? '不明' : String(data.exitCode);
          setResult(data.success === true
            ? '正常終了'
            : data.cancelled === true
              ? 'キャンセル'
              : data.timedOut === true
                ? 'タイムアウト'
                : `終了コード: ${code}`);
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() || '';
        for (const frame of frames) handleFrame(frame);
      }
      buffer += decoder.decode();
      if (buffer.trim()) handleFrame(buffer);
      if (!completed && !controller.signal.aborted) setResult('接続が終了しました。');
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        setResult('キャンセル要求を送信しました。');
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setIsRunning(false);
      abortRef.current = null;
    }
  }

  const selected = statuses.find((item) => item.id === selectedCli);
  const runnable = Boolean(selected?.installed && selected.canExecute);

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-6">
        <div className="flex flex-wrap items-start justify-between gap-3 mb-5">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Terminal className="w-5 h-5 text-sky-500" />
              ローカル AI CLI
            </h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              このPCにインストール済みのCLIを検出し、対応済みのものを直接実行します。APIキーはAttractorStudioに登録しません。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void refreshStatuses()}
            disabled={isLoading || isRunning}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            {isLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            再検出
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {statuses.map((cli) => (
            <button
              key={cli.id}
              type="button"
              onClick={() => setSelectedCli(cli.id)}
              className={`rounded-lg border p-3 text-left transition-colors ${
                selectedCli === cli.id
                  ? 'border-sky-500 bg-sky-500/5'
                  : 'border-slate-200 dark:border-slate-800 hover:border-slate-400 dark:hover:border-slate-600'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-sm text-slate-900 dark:text-slate-100">{cli.name}</span>
                <span className={`text-[11px] rounded-full px-2 py-0.5 ${
                  cli.status === 'ready'
                    ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                    : cli.status === 'missing'
                      ? 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                      : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                }`}>
                  {cli.status === 'ready' ? '検出済み' : cli.status === 'missing' ? '未検出' : '確認エラー'}
                </span>
              </div>
              <div className="mt-1 text-xs font-mono text-slate-500 dark:text-slate-400">
                {cli.version || cli.command}
              </div>
              <div className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                {cli.canExecute ? '実行対応' : '検出のみ（実行準備中）'}
              </div>
            </button>
          ))}
          {statuses.length === 0 && !isLoading && (
            <div className="col-span-full py-5 text-sm text-slate-500 dark:text-slate-400">
              CLI情報がありません。「再検出」を押してください。
            </div>
          )}
        </div>

        {selected && (
          <div className="mt-4 rounded-lg bg-slate-50 dark:bg-slate-900/60 p-3 text-xs text-slate-600 dark:text-slate-400 break-all">
            <div>{selected.message}</div>
            {selected.executablePath && <div className="mt-1 font-mono">{selected.executablePath}</div>}
            <div className="mt-1">
              {selected.canExecute
                ? selected.id === 'codex'
                  ? allowWorkspaceEdits ? 'Codex exec: workspace-write sandbox' : 'Codex exec: read-only sandbox'
                  : selected.id === 'claude'
                  ? allowWorkspaceEdits ? 'Claude Code: acceptEdits permission mode' : 'Claude Code: plan permission mode'
                  : allowWorkspaceEdits ? 'Antigravity: --mode accept-edits' : 'Antigravity: --mode plan'
                : selected.executionNote}
            </div>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-6 space-y-4">
        <div>
          <h3 className="font-semibold text-slate-900 dark:text-slate-100">タスク実行</h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Codex、Claude Code、Antigravity CLI に対応。初期状態は読み取り専用です。Antigravity CLI は plan mode、編集を許可すると accept-edits mode で起動します。OpenCode は検出のみです。
          </p>
        </div>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-700 dark:text-slate-300">作業フォルダ（絶対パス）</span>
          <span className="block text-[11px] text-slate-500 dark:text-slate-400">CLIはローカルサーバーから起動するため、ブラウザのフォルダ選択ではなくOS上の絶対パスを指定します。</span>
          <input
            value={cwd}
            onChange={(event) => setCwd(event.target.value)}
            placeholder="/Users/you/Projects/example"
            spellCheck={false}
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-3 py-2.5 text-sm font-mono text-slate-900 dark:text-slate-100"
          />
        </label>

        <label className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
          <input
            type="checkbox"
            checked={allowWorkspaceEdits}
            onChange={(event) => setAllowWorkspaceEdits(event.target.checked)}
            className="mt-0.5"
            disabled={isRunning || !selected?.canExecute}
          />
          <span className="min-w-0">
            <span className="block text-sm font-medium text-slate-800 dark:text-slate-200">CLIの編集権限を有効にする</span>
            <span className="mt-1 block text-xs text-slate-600 dark:text-slate-400">
              オフなら Codex は read-only、Claude Code は plan mode、Antigravity CLI は --mode plan。オンにすると Codex は workspace-write、Claude Code は acceptEdits、Antigravity CLI は --mode accept-edits で起動し、ファイル変更・削除が可能になります。Claude Codeの追加ディレクトリ等、実際のアクセス範囲は各CLIの設定にも従います。必要なときだけ有効にしてください。
            </span>
          </span>
        </label>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-700 dark:text-slate-300">実行する指示</span>
          <textarea
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            rows={5}
            maxLength={20_000}
            placeholder="例：このプロジェクトの構成を読み取り、問題点と改善案を箇条書きで報告してください。ファイルは変更しないでください。"
            className="w-full resize-y rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-3 py-2.5 text-sm text-slate-900 dark:text-slate-100"
          />
        </label>

        <div className="flex flex-wrap items-center gap-3">
          {!isRunning ? (
            <button
              type="button"
              onClick={() => void runTask()}
              disabled={!runnable || !cwd.trim() || !prompt.trim()}
              className="inline-flex items-center gap-2 rounded-lg bg-sky-600 hover:bg-sky-500 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-40"
            >
              <Play className="w-4 h-4" />
              CLIで実行
            </button>
          ) : (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              className="inline-flex items-center gap-2 rounded-lg bg-rose-600 hover:bg-rose-500 px-4 py-2.5 text-sm font-medium text-white"
            >
              <Square className="w-3.5 h-3.5" />
              停止
            </button>
          )}
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {isRunning ? <><Activity className="inline w-3.5 h-3.5 mr-1 animate-pulse" />実行中 · 最大15分</> : '実行は選択したCLI自身の認証・設定を使用します。'}
          </span>
        </div>

        {error && (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-600 dark:text-rose-300 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}
        {result && (
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 text-sm text-slate-700 dark:text-slate-300 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-500" />
            {result}
          </div>
        )}
        {invocation && (
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-3 py-2 bg-slate-100 dark:bg-slate-900 text-xs text-slate-600 dark:text-slate-400">
              実行されたコマンド引数（shellを介さない引数配列）
            </div>
            <pre className="overflow-auto whitespace-pre-wrap break-all p-3 text-[11px] font-mono text-slate-600 dark:text-slate-300">{invocation}</pre>
          </div>
        )}
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="px-3 py-2 bg-slate-100 dark:bg-slate-900 flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
            <Terminal className="w-3.5 h-3.5" />
            標準出力 / 標準エラー
          </div>
          <pre className="min-h-40 max-h-[520px] overflow-auto whitespace-pre-wrap break-words p-3 text-xs font-mono text-slate-800 dark:text-slate-200">{output || '実行結果はここに表示されます。'}</pre>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400 flex items-start gap-2">
          <CircleHelp className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          CLIの認証情報やグローバル設定は変更しません。OpenCode は権限動作の検証が終わるまで実行ボタンを有効にしません。Antigravity CLI の headless 実行は保存済み認証情報を使用します。編集許可は選択した作業フォルダ内に限定する意図ですが、各CLI自身の権限設定も適用されます。
        </p>
      </section>
    </div>
  );
}

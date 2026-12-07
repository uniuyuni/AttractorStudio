import { useState } from 'react';
import {
  FolderOpen,
  GitBranch,
  HardDrive,
  Loader2,
  Play,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
  FolderPlus,
  Copy,
  Check,
  ExternalLink,
} from 'lucide-react';
import type { BlueprintFile, OrchestrationResult, ProjectProfile, ProjectSourceType } from '../types.ts';
import { DiffViewer } from './DiffViewer.tsx';

interface StudioViewProps {
  sourceType: ProjectSourceType;
  onChangeSourceType: (type: ProjectSourceType) => void;
  managedProjectName: string;
  onChangeManagedProjectName: (val: string) => void;
  githubInput: string;
  onChangeGithubInput: (val: string) => void;
  serverPathInput: string;
  onChangeServerPathInput: (val: string) => void;
  localFolderName: string | null;
  fsSupported: boolean;
  isInIframe: boolean;
  onInspectLocalFolder: () => Promise<void>;
  onInspectProject: () => Promise<void>;
  isInspecting: boolean;
  inspectError: string | null;
  projectProfile: ProjectProfile | null;
  goal: string;
  onChangeGoal: (val: string) => void;
  onOrchestrate: () => Promise<void>;
  isOrchestrating: boolean;
  orchestrateError: string | null;
  orchestrationResult: OrchestrationResult | null;
  selectedFile: BlueprintFile | null;
  onUpdateFileContent: (path: string, content: string) => void;
  onDeploy: () => Promise<void>;
  isDeploying: boolean;
  hasPendingChanges: boolean;
  syncCommand: string;
}

const SAMPLE_GOALS = [
  '汎用タスクを最小構成から始め、実行ログを分析して自動で自己改善する仕組みを作りたい',
  '調査・仕様整理・ドキュメント統合をサブエージェントへ分離して最短でまとめたい',
  'コードやスクリプトの作成・テスト・修正を失敗の少ない手順へ自動最適化したい',
];

export function StudioView({
  sourceType,
  onChangeSourceType,
  managedProjectName,
  onChangeManagedProjectName,
  githubInput,
  onChangeGithubInput,
  serverPathInput,
  onChangeServerPathInput,
  localFolderName,
  fsSupported,
  isInIframe,
  onInspectLocalFolder,
  onInspectProject,
  isInspecting,
  inspectError,
  projectProfile,
  goal,
  onChangeGoal,
  onOrchestrate,
  isOrchestrating,
  orchestrateError,
  orchestrationResult,
  selectedFile,
  onUpdateFileContent,
  onDeploy,
  isDeploying,
  hasPendingChanges,
  syncCommand,
}: StudioViewProps) {
  const [previewMode, setPreviewMode] = useState<'edit' | 'diff'>('edit');
  const [copiedCmd, setCopiedCmd] = useState(false);

  async function handleCopySyncCommand() {
    try {
      await navigator.clipboard.writeText(syncCommand);
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 2500);
    } catch {
      // ignore clipboard fallback error
    }
  }

  return (
    <div className="space-y-8">
      {/* Step 1: Project Source & Analyze First */}
      <section className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#111827] p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 mb-5">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              01. 対象プロジェクトの指定と準備
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              空のプロジェクトからそのまま始めることも、既存の GitHub リポジトリやローカルフォルダを事前解析してから始めることもできます。
            </p>
          </div>
          {projectProfile && (
            <div className="flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>
                準備完了 · {projectProfile.keyFiles.length === 0 ? '空プロジェクト' : `${projectProfile.keyFiles.length} ファイル検出`}
              </span>
            </div>
          )}
        </div>

        {isInIframe && (
          <div className="mb-5 p-3.5 rounded-lg border border-sky-500/30 bg-sky-500/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-slate-700 dark:text-slate-200 leading-relaxed">
              プレビュー枠内ではブラウザ制限によりローカルフォルダ選択が開けません。手元の空フォルダへ直接読み書きする場合は別タブで開いてください。
            </div>
            <a
              href={typeof window !== 'undefined' ? window.location.href : '#'}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1.5"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              別タブで開いてフォルダ選択を有効にする
            </a>
          </div>
        )}

        {/* Source selector */}
        <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 mb-4">
          <button
            type="button"
            onClick={() => onChangeSourceType('managed')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
              sourceType === 'managed'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <FolderPlus className="w-3.5 h-3.5" />
            新規・空プロジェクト
          </button>
          <button
            type="button"
            onClick={() => onChangeSourceType('github')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
              sourceType === 'github'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <GitBranch className="w-3.5 h-3.5" />
            GitHub リポジトリ
          </button>
          <button
            type="button"
            onClick={() => onChangeSourceType('local_folder')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
              sourceType === 'local_folder'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <FolderOpen className="w-3.5 h-3.5" />
            ローカル直接接続（別タブ用）
          </button>
          <button
            type="button"
            onClick={() => onChangeSourceType('server_path')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
              sourceType === 'server_path'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <HardDrive className="w-3.5 h-3.5" />
            サーバーパス指定
          </button>
        </div>

        {/* Source input controls */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          {sourceType === 'managed' && (
            <>
              <input
                type="text"
                value={managedProjectName}
                onChange={(e) => onChangeManagedProjectName(e.target.value)}
                placeholder="プロジェクト名（例: my-claude-project）"
                className="flex-1 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 text-sm font-mono text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500/40"
              />
              <button
                type="button"
                onClick={onInspectProject}
                disabled={isInspecting || !managedProjectName.trim()}
                className="px-4 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-2"
              >
                {isInspecting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                空プロジェクトを作成・読込
              </button>
            </>
          )}

          {sourceType === 'github' && (
            <>
              <input
                type="text"
                value={githubInput}
                onChange={(e) => onChangeGithubInput(e.target.value)}
                placeholder="例: owner/repo または https://github.com/owner/repo"
                className="flex-1 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500/40"
              />
              <button
                type="button"
                onClick={onInspectProject}
                disabled={isInspecting || !githubInput.trim()}
                className="px-4 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-2"
              >
                {isInspecting ? <Loader2 className="w-4 h-4 animate-spin" /> : <GitBranch className="w-4 h-4" />}
                リポジトリを解析
              </button>
            </>
          )}

          {sourceType === 'local_folder' && (
            <>
              <div className="flex-1 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 text-sm text-slate-700 dark:text-slate-300 flex items-center justify-between gap-3">
                <span className="truncate">
                  {localFolderName
                    ? `接続中: ${localFolderName}`
                    : isInIframe
                      ? 'プレビュー内（iframe）ではブラウザ制限によりフォルダピッカーが起動できません'
                      : '手元のプロジェクトフォルダを選択して直接読み書きします'}
                </span>
              </div>
              {isInIframe ? (
                <a
                  href={typeof window !== 'undefined' ? window.location.href : '#'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-4 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-2"
                >
                  <ExternalLink className="w-4 h-4" />
                  別タブで開いて接続
                </a>
              ) : (
                <button
                  type="button"
                  onClick={onInspectLocalFolder}
                  disabled={isInspecting || !fsSupported}
                  className="px-4 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-2"
                >
                  {isInspecting ? <Loader2 className="w-4 h-4 animate-spin" /> : <FolderOpen className="w-4 h-4" />}
                  フォルダを選択して解析
                </button>
              )}
            </>
          )}

          {sourceType === 'server_path' && (
            <>
              <input
                type="text"
                value={serverPathInput}
                onChange={(e) => onChangeServerPathInput(e.target.value)}
                placeholder="このアプリを自分のPC上で起動している場合のフォルダパス"
                className="flex-1 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 text-sm font-mono text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500/40"
              />
              <button
                type="button"
                onClick={onInspectProject}
                disabled={isInspecting || !serverPathInput.trim()}
                className="px-4 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-2"
              >
                {isInspecting ? <Loader2 className="w-4 h-4 animate-spin" /> : <HardDrive className="w-4 h-4" />}
                パスを解析
              </button>
            </>
          )}
        </div>

        {inspectError && (
          <div className="mt-4 p-3.5 rounded-lg border border-rose-500/30 bg-rose-500/10 text-sm text-rose-700 dark:text-rose-300 flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>{inspectError}</div>
          </div>
        )}

        {/* Analysis Profile Result */}
        {projectProfile && (
          <div className="mt-6 pt-5 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="font-medium text-slate-900 dark:text-slate-100">{projectProfile.label}</span>
                <span aria-hidden="true">·</span>
                <span>{projectProfile.primaryStack.join(' / ')}</span>
              </div>
              <p className="text-sm leading-relaxed text-slate-700 dark:text-slate-300">
                {projectProfile.analysisSummary}
              </p>
              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400 font-mono">
                <span>CLAUDE.md: {projectProfile.existingClaudeSetup.hasClaudeMd ? 'あり' : '未配置'}</span>
                <span aria-hidden="true">·</span>
                <span>Hooks: {projectProfile.existingClaudeSetup.hasSettings ? 'あり' : '未配置'}</span>
                <span aria-hidden="true">·</span>
                <span>MCP: {projectProfile.existingClaudeSetup.hasMcp ? 'あり' : '未配置'}</span>
                <span aria-hidden="true">·</span>
                <span>Agents: {projectProfile.existingClaudeSetup.existingAgents.length}</span>
              </div>
            </div>
            <div className="lg:col-span-5">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-2">
                セットアップ計画のポイント
              </div>
              <ul className="space-y-1.5 text-sm text-slate-700 dark:text-slate-300">
                {projectProfile.improvementOpportunities.map((item, idx) => (
                  <li key={idx} className="flex items-start gap-2">
                    <span className="font-mono text-xs text-sky-600 dark:text-sky-400 mt-0.5 tabular-nums">
                      0{idx + 1}.
                    </span>
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </section>

      {/* Step 2: Goal Input & Minimal Optimal Orchestration */}
      <section className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#111827] p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 mb-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              02. 目標の入力と最小最適構成の自動設計
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              達成したい目的を指示すると、オーケストレーターがパターン記憶庫と照合し、過剰な設定を省いた最小構成を組み立てます。
            </p>
          </div>
        </div>

        <div className="space-y-3">
          <textarea
            rows={3}
            value={goal}
            onChange={(e) => onChangeGoal(e.target.value)}
            placeholder="例: 空のプロジェクトから始めて、目標を渡すだけで最小手順で実装・テスト・自己改善まで回る構成にしたい"
            className="w-full px-4 py-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500/40"
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-slate-500 dark:text-slate-400">入力例:</span>
              {SAMPLE_GOALS.map((sample, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => onChangeGoal(sample)}
                  className="text-xs text-slate-600 dark:text-slate-400 hover:text-sky-600 dark:hover:text-sky-400 underline underline-offset-4 transition-colors text-left"
                >
                  サンプル {idx + 1}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={onOrchestrate}
                disabled={isOrchestrating || !goal.trim()}
                className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 flex items-center gap-2"
              >
                {isOrchestrating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                最適構成を設計
              </button>
              {hasPendingChanges && (
                <button
                  type="button"
                  onClick={onDeploy}
                  disabled={isDeploying}
                  className="px-4 py-2 rounded-lg border border-emerald-600/40 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0"
                >
                  {isDeploying ? '配置中...' : '履歴を保存して自動配置'}
                </button>
              )}
            </div>
          </div>
        </div>

        {orchestrateError && (
          <div className="mt-4 p-3.5 rounded-lg border border-rose-500/30 bg-rose-500/10 text-sm text-rose-700 dark:text-rose-300 flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>{orchestrateError}</div>
          </div>
        )}

        {orchestrationResult && (
          <div className="mt-5 pt-5 border-t border-slate-200 dark:border-slate-800 space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span className="text-sky-600 dark:text-sky-400 font-medium">
                照合パターン: {orchestrationResult.matchedPatternName}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">推定最短手数: {orchestrationResult.estimatedSteps} ステップ</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">生成/更新: {orchestrationResult.files.length} ファイル</span>
            </div>
            <p className="text-sm text-slate-700 dark:text-slate-300">{orchestrationResult.rationale}</p>
          </div>
        )}

        {/* 1-command automatic sync to user's empty local PC directory */}
        <div className="mt-5 pt-5 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-0.5">
            <div className="text-xs font-medium text-slate-900 dark:text-slate-100">
              手元のPCの空フォルダへ同じ構成を1コマンドで自動配置（ZIP不要・履歴スナップショット付き）
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              クラウド環境から手元PCへ直接書き込む代わりに、対象の空フォルダで一度実行するだけで全フォルダ・全ファイルが自動展開されます。
            </p>
          </div>
          <button
            type="button"
            onClick={handleCopySyncCommand}
            className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5"
          >
            {copiedCmd ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedCmd ? 'コマンドをコピーしました' : 'ローカル自動配置コマンドをコピー'}
          </button>
        </div>
      </section>

      {/* Step 3: File Inspector & Editor */}
      {selectedFile && (
        <section className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#111827] overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4 border-b border-slate-200 dark:border-slate-800">
            <div className="min-w-0">
              <div className="flex items-center gap-2.5">
                <span className="font-mono text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {selectedFile.path}
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  · {selectedFile.status === 'added' ? '新規作成' : selectedFile.status === 'modified' ? '更新あり' : '配置済み'}
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">{selectedFile.summary}</p>
            </div>
            <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shrink-0">
              <button
                type="button"
                onClick={() => setPreviewMode('edit')}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  previewMode === 'edit'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                コード編集
              </button>
              <button
                type="button"
                onClick={() => setPreviewMode('diff')}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  previewMode === 'diff'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                変更差分 (Diff)
              </button>
            </div>
          </div>

          {previewMode === 'edit' ? (
            <textarea
              value={selectedFile.content}
              onChange={(e) => onUpdateFileContent(selectedFile.path, e.target.value)}
              spellCheck={false}
              className="w-full h-[420px] p-5 bg-slate-50 dark:bg-[#0B1120] text-slate-800 dark:text-slate-200 font-mono text-xs leading-6 focus:outline-none resize-y"
            />
          ) : (
            <div className="p-4 bg-slate-50 dark:bg-[#0B1120]">
              <DiffViewer
                filePath={selectedFile.path}
                beforeContent={selectedFile.previousContent ?? ''}
                afterContent={selectedFile.content}
              />
            </div>
          )}
        </section>
      )}
    </div>
  );
}

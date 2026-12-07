import { useEffect, useState } from 'react';
import { History, RotateCcw, Loader2 } from 'lucide-react';
import type { RevisionSnapshot } from '../types.ts';
import { DiffViewer } from './DiffViewer.tsx';

interface HistoryViewProps {
  revisions: RevisionSnapshot[];
  onRollback: (snapshot: RevisionSnapshot) => Promise<void>;
  isRollingBack: boolean;
}

function formatTriggerLabel(trigger: RevisionSnapshot['trigger']): string {
  switch (trigger) {
    case 'initial_setup':
      return '初期自動配置';
    case 'goal_update':
      return '目標セットアップ';
    case 'self_improve':
      return '自己改善適用';
    case 'rollback':
      return 'ロールバック実行';
    case 'manual_edit':
      return '手動編集反映';
    case 'agent_run':
      return 'Gemini 代行実行';
  }
}

export function HistoryView({ revisions, onRollback, isRollingBack }: HistoryViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(revisions[0]?.revisionId ?? null);

  useEffect(() => {
    if (revisions.length > 0 && (!selectedId || !revisions.some((r) => r.revisionId === selectedId))) {
      setSelectedId(revisions[0].revisionId);
    }
  }, [revisions, selectedId]);

  const activeRevision = revisions.find((r) => r.revisionId === selectedId) ?? revisions[0] ?? null;

  return (
    <div className="space-y-6">
      <section className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#111827] p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              更新履歴とロールバック（.claude/history/）
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              すべての自動配置・自己改善適用前に保存されたスナップショットです。変更前後の差分を確認してワンクリックで元に戻せます。
            </p>
          </div>
          <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
            記録世代数: {revisions.length}
          </div>
        </div>

        {revisions.length === 0 ? (
          <div className="py-12 px-6 border border-dashed border-slate-300 dark:border-slate-800 rounded-lg text-center space-y-2">
            <History className="w-7 h-7 text-slate-400 mx-auto" />
            <div className="text-sm font-medium text-slate-800 dark:text-slate-200">
              まだ更新履歴スナップショットはありません
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              「対象へ自動配置」または自己改善ラボの「改善を自動適用」を実行すると、変更前のファイル状態が自動的にここへ記録されます。
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Timeline list */}
            <div className="lg:col-span-4 border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-200 dark:divide-slate-800 max-h-[540px] overflow-auto">
              {revisions.map((rev) => {
                const isSelected = rev.revisionId === activeRevision?.revisionId;
                return (
                  <button
                    key={rev.revisionId}
                    type="button"
                    onClick={() => setSelectedId(rev.revisionId)}
                    className={`w-full text-left p-3.5 transition-colors ${
                      isSelected
                        ? 'bg-sky-500/10'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-900/50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span
                        className={`font-medium ${
                          rev.trigger === 'rollback'
                            ? 'text-amber-600 dark:text-amber-400'
                            : rev.trigger === 'self_improve'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-sky-600 dark:text-sky-400'
                        }`}
                      >
                        {formatTriggerLabel(rev.trigger)}
                      </span>
                      <span className="font-mono text-slate-400 tabular-nums">
                        {new Date(rev.timestamp).toLocaleTimeString('ja-JP', { hour12: false })}
                      </span>
                    </div>
                    <div className="mt-1 text-sm font-medium text-slate-900 dark:text-slate-100 line-clamp-2">
                      {rev.summary}
                    </div>
                    <div className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 font-mono truncate">
                      {rev.targetLabel} · {rev.changedPaths.length} ファイル
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Diff & Rollback action */}
            <div className="lg:col-span-8 space-y-4">
              {activeRevision && (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-4 p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120]">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 text-xs font-mono text-slate-500 dark:text-slate-400">
                        <span>{activeRevision.revisionId}</span>
                        <span aria-hidden="true">·</span>
                        <span>{new Date(activeRevision.timestamp).toLocaleString('ja-JP')}</span>
                      </div>
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                        {activeRevision.summary}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onRollback(activeRevision)}
                      disabled={isRollingBack || activeRevision.changedPaths.length === 0}
                      className="px-4 py-2 rounded-lg border border-amber-600/40 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5"
                    >
                      {isRollingBack ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <RotateCcw className="w-3.5 h-3.5" />
                      )}
                      この世代の変更前へロールバック
                    </button>
                  </div>

                  {activeRevision.changedPaths.length === 0 ? (
                    <div className="p-6 text-center text-sm text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-800 rounded-lg">
                      この配置では既存ファイルとの差分はありませんでした。
                    </div>
                  ) : (
                    <div className="space-y-4 max-h-[460px] overflow-auto pr-1">
                      {activeRevision.changedPaths.map((filePath) => (
                        <DiffViewer
                          key={filePath}
                          filePath={filePath}
                          beforeContent={activeRevision.beforeFiles[filePath] ?? ''}
                          afterContent={activeRevision.afterFiles[filePath] ?? ''}
                        />
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

import { computeLineDiff, summarizeDiffStats } from '../utils/diff.ts';

interface DiffViewerProps {
  filePath: string;
  beforeContent: string;
  afterContent: string;
}

export function DiffViewer({ filePath, beforeContent, afterContent }: DiffViewerProps) {
  const diff = computeLineDiff(beforeContent, afterContent);
  const stats = summarizeDiffStats(diff);

  return (
    <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden bg-white dark:bg-[#0D1424]">
      <div className="flex items-center justify-between gap-4 px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60">
        <span className="font-mono text-xs text-slate-700 dark:text-slate-300 truncate">{filePath}</span>
        <div className="flex items-center gap-3 text-xs font-mono tabular-nums shrink-0">
          <span className="text-emerald-600 dark:text-emerald-400">+{stats.added}</span>
          <span className="text-slate-400" aria-hidden="true">·</span>
          <span className="text-rose-600 dark:text-rose-400">-{stats.removed}</span>
        </div>
      </div>
      <div className="max-h-96 overflow-auto font-mono text-xs leading-5">
        {diff.map((line, index) => {
          const rowClass =
            line.type === 'add'
              ? 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
              : line.type === 'remove'
                ? 'bg-rose-500/10 text-rose-800 dark:text-rose-300'
                : 'text-slate-600 dark:text-slate-400';

          const marker = line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' ';

          return (
            <div key={`${index}-${line.oldLine}-${line.newLine}`} className={`flex px-3 py-0.5 ${rowClass}`}>
              <span className="w-9 shrink-0 select-none text-right pr-2 text-slate-400 dark:text-slate-600 tabular-nums">
                {line.oldLine ?? ''}
              </span>
              <span className="w-9 shrink-0 select-none text-right pr-2 text-slate-400 dark:text-slate-600 tabular-nums">
                {line.newLine ?? ''}
              </span>
              <span className="w-4 shrink-0 select-none font-semibold">{marker}</span>
              <span className="whitespace-pre-wrap break-all flex-1">{line.text || ' '}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

import { useMemo, useState } from 'react';
import { Plus, RotateCcw, Search, Trash2 } from 'lucide-react';
import type { PatternEntry } from '../types.ts';

interface PatternsViewProps {
  patterns: PatternEntry[];
  onAddPattern: (pattern: PatternEntry) => void;
  onDeletePattern: (id: string) => void;
  onResetPatterns: () => void;
}

const DOMAIN_TABS = [
  { id: 'all', label: 'すべて' },
  { id: 'general', label: '汎用' },
  { id: 'codebase-improvement', label: '既存改善' },
  { id: 'research', label: '調査' },
  { id: 'automation', label: '自動化' },
];

export function PatternsView({
  patterns,
  onAddPattern,
  onDeletePattern,
  onResetPatterns,
}: PatternsViewProps) {
  const [search, setSearch] = useState('');
  const [domainFilter, setDomainFilter] = useState('all');
  const [showAddForm, setShowAddForm] = useState(false);

  const [newName, setNewName] = useState('');
  const [newDomain, setNewDomain] = useState('general');
  const [newTriggers, setNewTriggers] = useState('');
  const [newAgents, setNewAgents] = useState('orchestrator, analyzer');
  const [newSkills, setNewSkills] = useState('auto-setup, self-improve');
  const [newSteps, setNewSteps] = useState(5);
  const [newStrategy, setNewStrategy] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return patterns.filter((p) => {
      if (domainFilter !== 'all' && p.domain !== domainFilter) return false;
      if (!q) return true;
      const hay = [p.id, p.name, p.domain, p.strategySummary, ...p.triggers].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }, [patterns, search, domainFilter]);

  function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim() || !newStrategy.trim()) return;
    const slug =
      newName
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || `pattern-${Date.now()}`;

    onAddPattern({
      id: slug,
      name: newName.trim(),
      domain: newDomain,
      triggers: newTriggers
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      recommendedAgents: newAgents
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      recommendedSkills: newSkills
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      minimalSteps: Math.max(1, Number(newSteps) || 4),
      successCount: 1,
      avgSteps: Math.max(1, Number(newSteps) || 4),
      lastUpdated: new Date().toISOString().slice(0, 10),
      strategySummary: newStrategy.trim(),
    });

    setNewName('');
    setNewTriggers('');
    setNewStrategy('');
    setShowAddForm(false);
  }

  return (
    <div className="space-y-6">
      <section className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#111827] p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 mb-5">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              パターン記憶庫（.claude/patterns/patterns.json）
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              MCP サーバー <code className="font-mono text-xs">pattern-memory</code> が検索・更新する学習済みパターンの一覧です。変更は即座に構成ファイルへ反映されます。
            </p>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onResetPatterns}
              className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors whitespace-nowrap flex items-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              初期パターンに戻す
            </button>
            <button
              type="button"
              onClick={() => setShowAddForm((v) => !v)}
              className="px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium transition-colors whitespace-nowrap flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              パターンを手動追加
            </button>
          </div>
        </div>

        {/* Search & Domain Filter */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 mb-5">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="キーワード・トリガー・ドメインで検索..."
              className="w-full pl-9 pr-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500/40"
            />
          </div>

          <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            {DOMAIN_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setDomainFilter(tab.id)}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  domainFilter === tab.id
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Add Pattern Form */}
        {showAddForm && (
          <form
            onSubmit={handleCreate}
            className="mb-6 p-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] space-y-4"
          >
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">パターン名</label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="例: API統合・型検証ループ"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">ドメイン</label>
                <select
                  value={newDomain}
                  onChange={(e) => setNewDomain(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100"
                >
                  <option value="general">general（汎用）</option>
                  <option value="codebase-improvement">codebase-improvement（既存改善）</option>
                  <option value="research">research（調査）</option>
                  <option value="automation">automation（自動化）</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">目標最短ステップ数</label>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={newSteps}
                  onChange={(e) => setNewSteps(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">トリガー（カンマ区切り）</label>
                <input
                  type="text"
                  value={newTriggers}
                  onChange={(e) => setNewTriggers(e.target.value)}
                  placeholder="API, スキーマ, 検証"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">推奨エージェント</label>
                <input
                  type="text"
                  value={newAgents}
                  onChange={(e) => setNewAgents(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-sm font-mono text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">推奨スキル</label>
                <input
                  type="text"
                  value={newSkills}
                  onChange={(e) => setNewSkills(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-sm font-mono text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">最短収束戦略</label>
              <textarea
                rows={2}
                required
                value={newStrategy}
                onChange={(e) => setNewStrategy(e.target.value)}
                placeholder="このパターンがどのように最小手数でゴールに到達するかを記述"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                className="px-3.5 py-2 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900"
              >
                キャンセル
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium"
              >
                記憶庫へ登録
              </button>
            </div>
          </form>
        )}

        {/* Table */}
        <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-xs text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-4 font-medium">パターン名 / 戦略</th>
                <th className="py-2.5 px-4 font-medium">構成要素</th>
                <th className="py-2.5 px-4 font-medium text-right">最短手数</th>
                <th className="py-2.5 px-4 font-medium text-right">平均手数</th>
                <th className="py-2.5 px-4 font-medium text-right">成功回数</th>
                <th className="py-2.5 px-4 font-medium text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 px-4 text-center text-slate-500 dark:text-slate-400">
                    条件に一致する学習パターンはありません。
                  </td>
                </tr>
              ) : (
                filtered.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50 dark:hover:bg-slate-900/40 transition-colors">
                    <td className="py-3 px-4 align-top max-w-md">
                      <div className="font-medium text-slate-900 dark:text-slate-100">{p.name}</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-1.5">
                        <span className="font-mono">{p.id}</span>
                        <span aria-hidden="true">·</span>
                        <span>{p.domain}</span>
                        <span aria-hidden="true">·</span>
                        <span>更新 {p.lastUpdated}</span>
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-400 mt-1.5 leading-relaxed">
                        {p.strategySummary}
                      </p>
                    </td>
                    <td className="py-3 px-4 align-top text-xs font-mono text-slate-600 dark:text-slate-300 space-y-1">
                      <div>Agents: {p.recommendedAgents.join(', ')}</div>
                      <div>Skills: {p.recommendedSkills.join(', ')}</div>
                    </td>
                    <td className="py-3 px-4 align-top text-right font-mono tabular-nums text-emerald-600 dark:text-emerald-400 font-medium">
                      {p.minimalSteps}
                    </td>
                    <td className="py-3 px-4 align-top text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {p.avgSteps.toFixed(1)}
                    </td>
                    <td className="py-3 px-4 align-top text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {p.successCount}
                    </td>
                    <td className="py-3 px-4 align-top text-right">
                      <button
                        type="button"
                        onClick={() => onDeletePattern(p.id)}
                        aria-label={`${p.name}を削除`}
                        className="p-1.5 rounded-md text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

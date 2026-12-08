import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Cpu,
  Eye,
  FileEdit,
  FileText,
  FolderSearch,
  HelpCircle,
  Loader2,
  MessageCircle,
  MessageSquare,
  Pause,
  Play,
  Radio,
  Rocket,
  ShieldAlert,
  Square,
  Terminal,
  Users,
  Wrench,
} from 'lucide-react';
import type {
  ActionLogEntry,
  ActiveAgentNode,
  AgentFormationState,
  AgentPhase,
  BlueprintFile,
  ControlDirective,
  ImprovementReport,
  NarrativeLogItem,
  PendingAgentQuestion,
} from '../types.ts';
import { ACTION_LOG_PRESETS } from '../templates/starterKit.ts';
import { DiffViewer } from './DiffViewer.tsx';

interface ImproveViewProps {
  goal: string;
  logs: ActionLogEntry[];
  onChangeLogs: (logs: ActionLogEntry[]) => void;
  onAnalyzeLogs: () => Promise<void>;
  isAnalyzing: boolean;
  analyzeError: string | null;
  report: ImprovementReport | null;
  currentFiles: BlueprintFile[];
  onApplyImprovements: () => Promise<void>;
  isApplying: boolean;
  projectHasLogs: boolean;
  onLoadProjectLogs: () => void;
  livePolling: boolean;
  onToggleLivePolling: (enabled: boolean) => void;
  directive: ControlDirective;
  onUpdateDirective: (next: ControlDirective) => Promise<void>;
  isSavingDirective: boolean;
  targetLabel: string;
  isLocalConnected: boolean;
  isAgentRunning: boolean;
  agentCurrentThought: string | null;
  agentSummary: string | null;
  agentRunError: string | null;
  narrativeLogs: NarrativeLogItem[];
  pendingQuestion: PendingAgentQuestion | null;
  agentFormation: AgentFormationState | null;
  onChangeAgentFormation: (next: AgentFormationState | null) => void;
  handoffContent: string | null;
  onAnswerQuestion: (answer: string) => void;
  onRunGeminiAgent: (taskGoal: string, maxSteps: number) => Promise<void>;
  onStopGeminiAgent: () => void;
}

const FORMATION_PRESETS: Record<
  'meeting' | 'implementing' | 'reviewing',
  AgentFormationState
> = {
  meeting: {
    phase: 'meeting',
    phaseLabel: 'グループ会議フェーズ（多角検討中）',
    orchestratorNote:
      '要件と既存構造の整合性を揃えるため、3名の専門エージェントを招集し設計方針を議論しています。',
    agents: [
      {
        id: 'orchestrator',
        name: '司令塔',
        role: 'オーケストレーター',
        status: 'active',
        currentTask: '会議ファシリテーション・合意形成',
        speech: 'まずディレクトリ構成と状態管理の方針を固め、合意後に実装担当へ絞ります。',
      },
      {
        id: 'architect',
        name: '設計担当',
        role: 'アーキテクト',
        status: 'speaking',
        currentTask: 'モジュール分割・型境界の提案',
        speech: '状態型を src/types.ts に切り出し、UI とデータ取得を疎結合にする案を推します。',
      },
      {
        id: 'builder',
        name: '実装担当',
        role: 'ビルダー',
        status: 'speaking',
        currentTask: '変更ファイル数と手戻りリスク評価',
        speech: '既存フックと競合しないよう、まずは最小2ファイルの作成から着手するのが安全です。',
      },
      {
        id: 'reviewer',
        name: 'レビュー担当',
        role: '検証・品質担当',
        status: 'speaking',
        currentTask: 'エッジケースとテスト観点の抽出',
        speech: '空データ時とエラー時のフォールバック表示も最初の実装に組み込むべきです。',
      },
    ],
  },
  implementing: {
    phase: 'implementing',
    phaseLabel: '少数実装フェーズ（会議合意後の集中編集）',
    orchestratorNote:
      'グループ会議で方針が確定したため、議論メンバーを待機へ戻し実装担当のみに縮小しました。',
    agents: [
      {
        id: 'orchestrator',
        name: '司令塔',
        role: 'オーケストレーター',
        status: 'active',
        currentTask: '進捗監視・次アクション判定',
      },
      {
        id: 'builder',
        name: '実装担当',
        role: 'ビルダー',
        status: 'working',
        currentTask: 'src/utils/parser.ts の実装および型整合性の反映',
      },
      {
        id: 'architect',
        name: '設計担当',
        role: 'アーキテクト',
        status: 'standby',
        currentTask: '設計合意済み・待機中',
      },
      {
        id: 'reviewer',
        name: 'レビュー担当',
        role: '検証・品質担当',
        status: 'standby',
        currentTask: '実装完了後にレビュー再招集',
      },
    ],
  },
  reviewing: {
    phase: 'reviewing',
    phaseLabel: 'レビュー・検証フェーズ',
    orchestratorNote:
      '主要ファイルの編集が完了したため、実装担当を待機にしてレビュー担当のみを稼働させています。',
    agents: [
      {
        id: 'orchestrator',
        name: '司令塔',
        role: 'オーケストレーター',
        status: 'active',
        currentTask: '完了条件の最終判定',
      },
      {
        id: 'reviewer',
        name: 'レビュー担当',
        role: '検証・品質担当',
        status: 'working',
        currentTask: '変更差分の整合性チェックと起動条件の確認',
      },
      {
        id: 'builder',
        name: '実装担当',
        role: 'ビルダー',
        status: 'standby',
        currentTask: '実装完了・修正要請待ち',
      },
      {
        id: 'architect',
        name: '設計担当',
        role: 'アーキテクト',
        status: 'standby',
        currentTask: '設計完了・待機中',
      },
    ],
  },
};

const LIVE_DEMO_SEQUENCE: Array<{
  log: ActionLogEntry;
  formation: AgentFormationState;
}> = [
  {
    log: {
      timestamp: '2026-12-07T01:00:01Z',
      event: 'PostToolUse',
      tool: 'Read',
      target: 'package.json',
      status: 'ok',
      durationMs: 32,
      kind: 'action',
      overview: 'プロジェクトの依存関係とスクリプトを確認し、構成方針を検討します。',
    },
    formation: {
      phase: 'planning',
      phaseLabel: '初期把握・編成設計',
      orchestratorNote: 'まずプロジェクト構成を確認し、複数視点での議論が必要か判定しています。',
      agents: [
        {
          id: 'orchestrator',
          name: '司令塔',
          role: 'オーケストレーター',
          status: 'working',
          currentTask: 'package.json を確認し作業編成を計画',
        },
        {
          id: 'architect',
          name: '設計担当',
          role: 'アーキテクト',
          status: 'standby',
          currentTask: '招集判定待ち',
        },
        {
          id: 'builder',
          name: '実装担当',
          role: 'ビルダー',
          status: 'standby',
          currentTask: '方針確定後に稼働',
        },
      ],
    },
  },
  {
    log: {
      timestamp: '2026-12-07T01:00:04Z',
      event: 'SubagentStop',
      tool: 'GroupMeeting',
      target: 'design-council',
      status: 'ok',
      durationMs: 420,
      kind: 'meeting',
      overview: '司令塔・設計・実装・レビューの4名でグループ会議を開き、最小実装ルートを合意しました。',
      detail:
        '司令塔: パーサー修正と型定義の順番を決めよう\n設計担当: 入力バリデーションを分離して再利用性を保つべき\n実装担当: src/utils/parser.ts 1箇所に絞れば安全に直せる\nレビュー担当: 正常系と境界値の確認までセットで検証しよう',
    },
    formation: FORMATION_PRESETS.meeting,
  },
  {
    log: {
      timestamp: '2026-12-07T01:00:08Z',
      event: 'PostToolUse',
      tool: 'Edit',
      target: 'src/utils/parser.ts',
      status: 'ok',
      durationMs: 140,
      kind: 'action',
      overview: '会議の合意に基づき、実装担当のみで src/utils/parser.ts を更新しました。',
      beforeSnippet: 'export function parseConfig(raw: string) {\n  return JSON.parse(raw);\n}',
      afterSnippet:
        'export function parseConfig(raw: string) {\n  if (!raw.trim()) return {};\n  return JSON.parse(raw);\n}',
    },
    formation: FORMATION_PRESETS.implementing,
  },
  {
    log: {
      timestamp: '2026-12-07T01:00:12Z',
      event: 'PostToolUse',
      tool: 'Read',
      target: 'src/utils/parser.ts',
      status: 'ok',
      durationMs: 45,
      kind: 'action',
      overview: 'レビュー担当が更新後のファイルを検証し、空文字入力時の安全性を確認しました。',
    },
    formation: FORMATION_PRESETS.reviewing,
  },
  {
    log: {
      timestamp: '2026-12-07T01:00:15Z',
      event: 'Stop',
      tool: 'Stop',
      target: 'goal-converged',
      status: 'ok',
      durationMs: 18,
      kind: 'action',
      overview: '全工程が収束し、チーム編成を待機状態へ戻しました。',
    },
    formation: {
      phase: 'completed',
      phaseLabel: '完了・待機',
      orchestratorNote: '目標を完了したため、全エージェントを待機状態へ戻しました。',
      agents: [
        {
          id: 'orchestrator',
          name: '司令塔',
          role: 'オーケストレーター',
          status: 'standby',
          currentTask: '完了報告済み',
        },
        {
          id: 'builder',
          name: '実装担当',
          role: 'ビルダー',
          status: 'standby',
          currentTask: '編集完了',
        },
        {
          id: 'reviewer',
          name: 'レビュー担当',
          role: '検証・品質担当',
          status: 'standby',
          currentTask: '最終確認済み',
        },
      ],
    },
  },
];

function getHumanStepMeta(entry: ActionLogEntry): {
  title: string;
  badgeText: string;
  tone: 'ok' | 'error' | 'guard' | 'steer' | 'meeting';
} {
  if (entry.kind === 'meeting' || entry.tool === 'GroupMeeting') {
    return {
      title: 'グループ会議・合意形成',
      badgeText: '会議',
      tone: 'meeting',
    };
  }
  if (entry.kind === 'ask_user' || entry.tool === 'AskUser') {
    return {
      title: 'ユーザー確認・対話',
      badgeText: '質問',
      tone: 'steer',
    };
  }
  if (entry.kind === 'loop_guard' || entry.tool === 'LoopGuard') {
    return {
      title: '自動軌道修正（ループ検知）',
      badgeText: '修正介入',
      tone: 'guard',
    };
  }
  if (entry.kind === 'user_steer' || entry.tool === 'UserDirective') {
    return {
      title: entry.status === 'blocked' ? 'ユーザーにより一時中断' : '新しい方向性を反映',
      badgeText: entry.status === 'blocked' ? '一時中断' : '指示反映',
      tone: 'steer',
    };
  }
  if (entry.event === 'Stop') {
    return { title: 'セッション区切り完了', badgeText: '完了', tone: 'ok' };
  }
  if (entry.event === 'SubagentStop') {
    return { title: `${entry.tool} 完了`, badgeText: '完了', tone: 'ok' };
  }

  let title = entry.tool;
  if (entry.tool === 'Bash') title = 'コマンド実行';
  else if (entry.tool === 'Edit' || entry.tool === 'MultiEdit') title = 'ファイル編集';
  else if (entry.tool === 'Write') title = 'ファイル作成・更新';
  else if (entry.tool === 'Delete') title = 'ファイル削除';
  else if (entry.tool === 'Read') title = 'ファイル読込';
  else if (entry.tool === 'Glob' || entry.tool === 'Grep') title = 'コード探索';

  if (entry.status === 'error') {
    return { title: `${title}（失敗）`, badgeText: '手戻り', tone: 'error' };
  }
  if (entry.status === 'blocked') {
    return { title: `${title}（停止）`, badgeText: '停止', tone: 'steer' };
  }
  return { title, badgeText: '正常', tone: 'ok' };
}

function renderStepIcon(entry: ActionLogEntry) {
  if (entry.kind === 'meeting' || entry.tool === 'GroupMeeting') {
    return <Users className="w-4 h-4 text-indigo-500 dark:text-indigo-400 shrink-0" />;
  }
  if (entry.kind === 'ask_user' || entry.tool === 'AskUser') {
    return <HelpCircle className="w-4 h-4 text-amber-500 shrink-0" />;
  }
  if (entry.kind === 'loop_guard' || entry.tool === 'LoopGuard') {
    return <ShieldAlert className="w-4 h-4 text-sky-500 shrink-0" />;
  }
  if (entry.kind === 'user_steer' || entry.tool === 'UserDirective') {
    return <Compass className="w-4 h-4 text-amber-500 shrink-0" />;
  }
  if (entry.tool === 'Bash') return <Terminal className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />;
  if (entry.tool === 'Edit' || entry.tool === 'Write' || entry.tool === 'MultiEdit' || entry.tool === 'Delete') {
    return <FileEdit className="w-4 h-4 text-sky-500 dark:text-sky-400 shrink-0" />;
  }
  if (entry.tool === 'Glob' || entry.tool === 'Grep' || entry.tool === 'Read') {
    return <FolderSearch className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />;
  }
  return <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />;
}

function getAgentIcon(agent: ActiveAgentNode) {
  const idOrRole = `${agent.id} ${agent.name} ${agent.role}`.toLowerCase();
  if (idOrRole.includes('orchestr') || idOrRole.includes('司令')) {
    return <Compass className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />;
  }
  if (idOrRole.includes('review') || idOrRole.includes('検証') || idOrRole.includes('レビュー')) {
    return <Eye className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />;
  }
  if (idOrRole.includes('build') || idOrRole.includes('実装') || idOrRole.includes('edit')) {
    return <FileEdit className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />;
  }
  return <Cpu className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />;
}

function getAgentStatusLabel(status: ActiveAgentNode['status']): string {
  switch (status) {
    case 'speaking':
      return '会議で発言中';
    case 'working':
      return '作業実行中';
    case 'active':
      return '稼働中';
    case 'standby':
    default:
      return '待機中';
  }
}

function getPhaseToneClass(phase: AgentPhase): string {
  switch (phase) {
    case 'meeting':
      return 'text-indigo-600 dark:text-indigo-400';
    case 'implementing':
      return 'text-sky-600 dark:text-sky-400';
    case 'reviewing':
      return 'text-emerald-600 dark:text-emerald-400';
    case 'completed':
      return 'text-emerald-600 dark:text-emerald-400';
    case 'planning':
    default:
      return 'text-amber-600 dark:text-amber-400';
  }
}

export function ImproveView({
  goal,
  logs,
  onChangeLogs,
  onAnalyzeLogs,
  isAnalyzing,
  analyzeError,
  report,
  currentFiles,
  onApplyImprovements,
  isApplying,
  projectHasLogs,
  onLoadProjectLogs,
  livePolling,
  onToggleLivePolling,
  directive,
  onUpdateDirective,
  isSavingDirective,
  targetLabel,
  isLocalConnected,
  isAgentRunning,
  agentCurrentThought,
  agentSummary,
  agentRunError,
  narrativeLogs,
  pendingQuestion,
  agentFormation,
  onChangeAgentFormation,
  handoffContent,
  onAnswerQuestion,
  onRunGeminiAgent,
  onStopGeminiAgent,
}: ImproveViewProps) {
  const [selectedStepIdx, setSelectedStepIdx] = useState<number | null>(null);
  const [showRawLogs, setShowRawLogs] = useState(false);
  const [showHandoff, setShowHandoff] = useState(false);
  const [rawJsonlText, setRawJsonlText] = useState<string>(() =>
    logs.map((entry) => JSON.stringify(entry)).join('\n')
  );
  const [parseError, setParseError] = useState<string | null>(null);

  // Gemini Autonomous Runner input (0 = 完成まで一気に実行)
  const [taskInput, setTaskInput] = useState(goal || '');
  const [maxSteps, setMaxSteps] = useState(0);
  const [questionAnswer, setQuestionAnswer] = useState('');

  // Human-in-the-loop steering input
  const [steerInput, setSteerInput] = useState(directive.instruction || '');

  // Live playback simulation state
  const [isPlayingDemo, setIsPlayingDemo] = useState(false);
  const demoIndexRef = useRef(0);
  const logsRef = useRef(logs);
  logsRef.current = logs;
  const narrativeListRef = useRef<HTMLDivElement | null>(null);
  const stepListRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setRawJsonlText(logs.map((entry) => JSON.stringify(entry)).join('\n'));
  }, [logs]);

  // Auto-scroll ONLY inside inner log & step containers (never move outer page)
  useEffect(() => {
    const el = narrativeListRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [narrativeLogs.length]);

  useEffect(() => {
    const el = stepListRef.current;
    if (el && (selectedStepIdx === null || selectedStepIdx >= logs.length - 1)) {
      el.scrollTop = el.scrollHeight;
    }
  }, [logs.length, selectedStepIdx]);

  useEffect(() => {
    if (!isPlayingDemo || directive.state === 'paused') return;
    const timer = setInterval(() => {
      const idx = demoIndexRef.current;
      if (idx >= LIVE_DEMO_SEQUENCE.length) {
        setIsPlayingDemo(false);
        return;
      }
      const frame = LIVE_DEMO_SEQUENCE[idx];
      const nextStep: ActionLogEntry = {
        ...frame.log,
        timestamp: new Date().toISOString(),
      };
      onChangeLogs([...logsRef.current, nextStep]);
      onChangeAgentFormation(frame.formation);
      setSelectedStepIdx(logsRef.current.length);
      demoIndexRef.current = idx + 1;
    }, 1100);
    return () => clearInterval(timer);
  }, [isPlayingDemo, directive.state, onChangeLogs, onChangeAgentFormation]);

  const metrics = useMemo(() => {
    const total = logs.length;
    const errors = logs.filter((l) => l.status === 'error').length;
    const interventions = logs.filter((l) => l.kind === 'loop_guard' || l.kind === 'user_steer').length;
    const ok = logs.filter((l) => l.status === 'ok' && l.kind !== 'user_steer').length;
    return { total, errors, interventions, ok };
  }, [logs]);

  const latestEntry = logs[logs.length - 1] ?? null;
  const latestMeta = latestEntry ? getHumanStepMeta(latestEntry) : null;
  const selectedEntry = selectedStepIdx !== null ? logs[selectedStepIdx] ?? latestEntry : latestEntry;

  const activeFormation = agentFormation;
  const orchestratorAgent = activeFormation?.agents.find(
    (a) => a.id === 'orchestrator' || a.name.includes('司令') || a.role.includes('オーケスト')
  );
  const specialistAgents = useMemo(
    () =>
      (activeFormation?.agents ?? []).filter(
        (a) => a !== orchestratorAgent
      ),
    [activeFormation, orchestratorAgent]
  );
  const workingSpecialists = specialistAgents.filter((a) => a.status !== 'standby');
  const standbySpecialists = specialistAgents.filter((a) => a.status === 'standby');

  function syncJsonl(text: string) {
    setRawJsonlText(text);
    const lines = text
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    try {
      const parsed = lines.map((line) => JSON.parse(line) as ActionLogEntry);
      setParseError(null);
      onChangeLogs(parsed);
    } catch {
      setParseError('JSONL の構文エラーがあります（1行につき1つのJSONオブジェクト）。');
    }
  }

  function startDemoPlayback() {
    demoIndexRef.current = 0;
    onChangeLogs([]);
    onChangeAgentFormation(null);
    setSelectedStepIdx(null);
    if (directive.state === 'paused') {
      void onUpdateDirective({
        state: 'running',
        instruction: '',
        consumed: true,
        updatedAt: new Date().toISOString(),
      });
    }
    setIsPlayingDemo(true);
  }

  async function handlePauseToggle() {
    const nextState = directive.state === 'paused' ? 'running' : 'paused';
    await onUpdateDirective({
      state: nextState,
      instruction: steerInput.trim(),
      consumed: nextState === 'paused' ? false : true,
      updatedAt: new Date().toISOString(),
    });
    if (nextState === 'paused') {
      onChangeLogs([
        ...logs,
        {
          timestamp: new Date().toISOString(),
          event: 'PreToolUse',
          tool: 'UserDirective',
          target: steerInput.trim() || '一時中断（ユーザー指示待ち）',
          status: 'blocked',
          durationMs: 0,
          kind: 'user_steer',
          overview: 'ユーザー操作により実行を一時中断しました。',
          note: 'ブラウザから実行を一時中断しました',
        },
      ]);
    }
  }

  async function handleSendDirection(e: React.FormEvent) {
    e.preventDefault();
    if (!steerInput.trim()) return;
    await onUpdateDirective({
      state: 'running',
      instruction: steerInput.trim(),
      consumed: false,
      updatedAt: new Date().toISOString(),
    });
    onChangeLogs([
      ...logs,
      {
        timestamp: new Date().toISOString(),
        event: 'PreToolUse',
        tool: 'UserDirective',
        target: steerInput.trim(),
        status: 'ok',
        durationMs: 0,
        kind: 'user_steer',
        overview: `新しい方向性を反映して再開: ${steerInput.trim()}`,
        note: '新しい方向性を指示して再開しました',
      },
    ]);
    setSteerInput('');
  }

  return (
    <div className="space-y-6">
      {/* Legacy hosted Gemini API experiment; distinct from native CLI execution. */}
      <section className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#111827] p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              Gemini API 実験機能（CLI実行とは別）
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              これはインストール済み Gemini CLI や Claude Code を呼び出す機能ではありません。GEMINI_API_KEY を使う旧式のAPIエージェント実験で、対象ファイルを直接変更する可能性があります。通常のCLI実行は「AI CLI」タブを使用してください。
            </p>
          </div>
          <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
            実行先: {targetLabel}
          </div>
        </div>

        <div className="flex flex-col md:flex-row gap-3">
          <input
            type="text"
            value={taskInput}
            onChange={(e) => setTaskInput(e.target.value)}
            disabled={isAgentRunning}
            placeholder="進めたい作業内容（例: プロトタイプのトップページと状態管理ファイルを作成し、README に起動手順を書いて）"
            className="flex-1 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500/40 disabled:opacity-60"
          />

          <select
            value={maxSteps}
            onChange={(e) => setMaxSteps(Number(e.target.value))}
            disabled={isAgentRunning}
            aria-label="実行モード"
            className="px-3 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] text-xs font-mono text-slate-700 dark:text-slate-200 focus:outline-none disabled:opacity-60"
          >
            <option value={0}>完成まで一気に実行</option>
            <option value={15}>最大 15 ステップ</option>
            <option value={30}>最大 30 ステップ</option>
          </select>

          {isAgentRunning ? (
            <button
              type="button"
              onClick={onStopGeminiAgent}
              className="px-4 py-2.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-2"
            >
              <Square className="w-3.5 h-3.5" />
              実行を停止
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onRunGeminiAgent(taskInput, maxSteps)}
              disabled={!taskInput.trim()}
              className="px-4 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-2"
            >
              <Rocket className="w-4 h-4" />
              Gemini API実験を実行
            </button>
          )}
        </div>

        {!isLocalConnected && (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            現在は管理ワークスペースに対して実行されます。手元PCのフォルダを直接編集したい場合は、別タブの「構成スタジオ」→「ローカル直接接続」でフォルダを選択してから実行してください。
          </p>
        )}

        {/* Interactive AI Question / Confirmation Dialog Window */}
        {pendingQuestion && (
          <div className="p-5 rounded-xl border border-amber-500/50 bg-amber-500/10 space-y-4">
            <div className="flex items-start gap-3">
              <HelpCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="text-xs font-semibold text-amber-700 dark:text-amber-300">
                  AI から確認・質問があります（回答するまで待機中）
                </div>
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  {pendingQuestion.question}
                </div>
                {pendingQuestion.thought && (
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    判断背景: {pendingQuestion.thought}
                  </p>
                )}
              </div>
            </div>

            {pendingQuestion.options.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {pendingQuestion.options.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => {
                      setQuestionAnswer('');
                      onAnswerQuestion(opt);
                    }}
                    className="px-3 py-1.5 rounded-lg border border-amber-500/40 bg-white dark:bg-slate-900 hover:border-sky-500 text-xs font-medium text-slate-800 dark:text-slate-200 transition-colors"
                  >
                    {opt}
                  </button>
                ))}
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!questionAnswer.trim()) return;
                const val = questionAnswer.trim();
                setQuestionAnswer('');
                onAnswerQuestion(val);
              }}
              className="flex flex-col sm:flex-row gap-2.5"
            >
              <input
                type="text"
                value={questionAnswer}
                onChange={(e) => setQuestionAnswer(e.target.value)}
                placeholder="自由記述で回答または指示を入力..."
                className="flex-1 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500/40"
              />
              <button
                type="submit"
                disabled={!questionAnswer.trim()}
                className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0"
              >
                回答して続行
              </button>
            </form>
          </div>
        )}

        {isAgentRunning && agentCurrentThought && !pendingQuestion && (
          <div className="px-4 py-3 rounded-lg border border-sky-500/30 bg-sky-500/10 text-xs text-sky-700 dark:text-sky-300 flex items-center gap-2.5">
            <Loader2 className="w-4 h-4 animate-spin shrink-0" />
            <span>{agentCurrentThought}</span>
          </div>
        )}

        {agentSummary && !isAgentRunning && (
          <div className="px-4 py-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-300 flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{agentSummary}</span>
          </div>
        )}

        {agentRunError && (
          <div className="px-4 py-3 rounded-lg border border-rose-500/30 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{agentRunError}</span>
          </div>
        )}

        {handoffContent && (
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] px-4 py-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-300">
                <FileText className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                引き継ぎログ保存済み（<span className="font-mono">.claude/HANDOFF.md</span> · 次回実行時に自動読込してトークンを節約）
              </span>
              <div className="flex items-center gap-3">
                {!isAgentRunning && (
                  <button
                    type="button"
                    onClick={() =>
                      setTaskInput('前回の引き継ぎログ (.claude/HANDOFF.md) の続きから残りの作業と仕上げを進めて')
                    }
                    className="text-sky-600 dark:text-sky-400 hover:underline underline-offset-4 font-medium"
                  >
                    続きから再開をセット
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowHandoff((v) => !v)}
                  className="text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 flex items-center gap-1"
                >
                  {showHandoff ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  {showHandoff ? '閉じる' : '内容を見る'}
                </button>
              </div>
            </div>
            {showHandoff && (
              <pre className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] font-mono text-[11px] leading-5 text-slate-700 dark:text-slate-300 whitespace-pre-wrap max-h-56 overflow-y-auto">
                {handoffContent}
              </pre>
            )}
          </div>
        )}
      </section>

      {/* 1. Dynamic Agent Formation Diagram + Live Control */}
      <section className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#111827] p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              動的エージェント構成図（いま誰が何をしているか）
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              司令塔の判断に応じて、グループ会議への召集から少数の実装・レビュー担当への縮小まで、現在の役割構成をリアルタイムに表示します。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => onToggleLivePolling(!livePolling)}
              className={`px-3.5 py-2 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap flex items-center gap-2 ${
                livePolling
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Radio className="w-3.5 h-3.5" />
              {livePolling ? 'フォルダ自動監視中 (1.5s)' : 'フォルダ自動監視を開始'}
            </button>
            <button
              type="button"
              onClick={startDemoPlayback}
              className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap flex items-center gap-1.5"
            >
              <Play className="w-3.5 h-3.5" />
              編成変化シミュレーション再生
            </button>
          </div>
        </div>

        {/* Pause & Steer Panel */}
        <form
          onSubmit={handleSendDirection}
          className={`p-4 rounded-lg border transition-colors ${
            directive.state === 'paused'
              ? 'border-amber-500/40 bg-amber-500/10'
              : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120]'
          }`}
        >
          <div className="flex flex-col lg:flex-row lg:items-center gap-3">
            <button
              type="button"
              onClick={handlePauseToggle}
              disabled={isSavingDirective}
              className={`px-4 py-2.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-2 ${
                directive.state === 'paused'
                  ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                  : 'bg-amber-600 hover:bg-amber-500 text-white'
              }`}
            >
              {directive.state === 'paused' ? (
                <>
                  <Play className="w-3.5 h-3.5" />
                  実行を再開する
                </>
              ) : (
                <>
                  <Pause className="w-3.5 h-3.5" />
                  一時中断する
                </>
              )}
            </button>

            <input
              type="text"
              value={steerInput}
              onChange={(e) => setSteerInput(e.target.value)}
              placeholder="中断中または実行中に伝える方向性（例: グループ会議は切り上げて、先に型定義ファイルだけ作成して）"
              className="flex-1 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500/40"
            />

            <button
              type="submit"
              disabled={isSavingDirective || !steerInput.trim()}
              className="px-4 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5"
            >
              <Compass className="w-3.5 h-3.5" />
              方向性を指示して反映
            </button>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
            <span>
              状態:{' '}
              <strong
                className={
                  directive.state === 'paused'
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-emerald-600 dark:text-emerald-400'
                }
              >
                {directive.state === 'paused'
                  ? '一時中断中（次回ツール実行を待機中）'
                  : '稼働中（LoopGuard が重複反復を自動監視中）'}
              </strong>
            </span>
            <span className="font-mono text-[11px]">制御先: .claude/control/directive.json</span>
          </div>
        </form>

        {/* Live Formation Canvas (Separated from Logs) */}
        <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] space-y-5">
          {/* Formation Header Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-slate-200 dark:border-slate-800">
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-mono text-slate-400">現在の編成フェーズ</span>
                <span aria-hidden="true">·</span>
                <span
                  className={`font-semibold ${
                    activeFormation ? getPhaseToneClass(activeFormation.phase) : 'text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {activeFormation ? activeFormation.phaseLabel : '初期3役割ベースライン（待機中）'}
                </span>
                {activeFormation && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      稼働 {activeFormation.agents.filter((a) => a.status !== 'standby').length} / 全体{' '}
                      {activeFormation.agents.length} 名
                    </span>
                  </>
                )}
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {activeFormation
                  ? activeFormation.orchestratorNote
                  : '自律実行またはシミュレーション再生を開始すると、タスクに応じたエージェント編成（会議召集・少数実装・レビュー）が動的に切り替わります。'}
              </p>
            </div>

            {!isAgentRunning && (
              <div className="flex flex-wrap items-center gap-3 text-xs shrink-0">
                <span className="text-slate-400">構成例:</span>
                <button
                  type="button"
                  onClick={() => onChangeAgentFormation(FORMATION_PRESETS.meeting)}
                  className="text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 underline underline-offset-4 transition-colors"
                >
                  グループ会議
                </button>
                <button
                  type="button"
                  onClick={() => onChangeAgentFormation(FORMATION_PRESETS.implementing)}
                  className="text-slate-600 dark:text-slate-300 hover:text-sky-600 dark:hover:text-sky-400 underline underline-offset-4 transition-colors"
                >
                  少数実装
                </button>
                <button
                  type="button"
                  onClick={() => onChangeAgentFormation(FORMATION_PRESETS.reviewing)}
                  className="text-slate-600 dark:text-slate-300 hover:text-emerald-600 dark:hover:text-emerald-400 underline underline-offset-4 transition-colors"
                >
                  レビュー
                </button>
              </div>
            )}
          </div>

          {activeFormation ? (
            <div className="space-y-4">
              {/* Top Tier: Orchestrator + Passive Guardrail */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="md:col-span-2 p-4 rounded-lg border border-sky-500/40 bg-white dark:bg-[#111827] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Compass className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                      <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {orchestratorAgent?.name || '司令塔'}
                      </span>
                      <span className="text-xs font-mono text-slate-400">
                        {orchestratorAgent?.role || 'オーケストレーター'}
                      </span>
                    </div>
                    <span className="text-xs font-mono text-sky-600 dark:text-sky-400 font-medium">
                      {orchestratorAgent ? getAgentStatusLabel(orchestratorAgent.status) : '統括中'}
                    </span>
                  </div>
                  <div className="text-xs text-slate-700 dark:text-slate-300">
                    {orchestratorAgent?.currentTask || activeFormation.orchestratorNote}
                  </div>
                  {orchestratorAgent?.speech && (
                    <div className="p-2.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] text-xs text-slate-700 dark:text-slate-300 flex items-start gap-2">
                      <MessageCircle className="w-3.5 h-3.5 text-sky-500 shrink-0 mt-0.5" />
                      <span>{orchestratorAgent.speech}</span>
                    </div>
                  )}
                </div>

                <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ShieldAlert className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />
                      <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Hooks 記録 ＆ 防護
                      </span>
                    </div>
                    <span className="text-xs font-mono text-emerald-600 dark:text-emerald-400">常時監視</span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    実行内容を自動で記録し、同一操作の反復ループを検知すると構成・方針の切り替えを促します。
                  </p>
                </div>
              </div>

              {/* Active Specialist Tier: Group Meeting Council OR Focused Minimal Team */}
              {activeFormation.phase === 'meeting' ? (
                <div className="p-4 rounded-lg border border-indigo-500/40 bg-indigo-500/5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5">
                      <Users className="w-4 h-4" />
                      グループ会議スペース（複数エージェントが方針を議論中）
                    </span>
                    <span className="font-mono text-indigo-600 dark:text-indigo-400 tabular-nums">
                      参加 {workingSpecialists.length} 名 · 合意後に実装担当へ縮小
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    {workingSpecialists.map((agent) => (
                      <div
                        key={agent.id}
                        className="p-3.5 rounded-lg border border-indigo-500/30 bg-white dark:bg-[#111827] space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            {getAgentIcon(agent)}
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                                {agent.name}
                              </div>
                              <div className="text-[11px] font-mono text-slate-400 truncate">{agent.role}</div>
                            </div>
                          </div>
                          <span className="text-[11px] font-mono text-indigo-600 dark:text-indigo-400 shrink-0">
                            {getAgentStatusLabel(agent.status)}
                          </span>
                        </div>

                        <div className="text-xs text-slate-600 dark:text-slate-400">{agent.currentTask}</div>

                        {agent.speech && (
                          <div className="p-2.5 rounded-md border border-indigo-500/20 bg-indigo-500/5 text-xs text-slate-800 dark:text-slate-200 leading-relaxed flex items-start gap-2">
                            <MessageCircle className="w-3.5 h-3.5 text-indigo-500 shrink-0 mt-0.5" />
                            <span>「{agent.speech}」</span>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      稼働中の実務エージェント（必要最小限に絞り込み済み）
                    </span>
                    <span className="font-mono text-slate-400 tabular-nums">
                      稼働 {workingSpecialists.length} 名
                    </span>
                  </div>

                  {workingSpecialists.length > 0 ? (
                    <div
                      className={`grid grid-cols-1 ${
                        workingSpecialists.length >= 2 ? 'md:grid-cols-2' : ''
                      } gap-3`}
                    >
                      {workingSpecialists.map((agent) => (
                        <div
                          key={agent.id}
                          className="p-4 rounded-lg border border-sky-500/40 bg-white dark:bg-[#111827] space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              {getAgentIcon(agent)}
                              <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                                {agent.name}
                              </span>
                              <span className="text-xs font-mono text-slate-400">{agent.role}</span>
                            </div>
                            <span
                              className={`text-xs font-mono font-medium shrink-0 ${
                                agent.status === 'working'
                                  ? 'text-sky-600 dark:text-sky-400'
                                  : 'text-emerald-600 dark:text-emerald-400'
                              }`}
                            >
                              {getAgentStatusLabel(agent.status)}
                            </span>
                          </div>
                          <div className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                            {agent.currentTask}
                          </div>
                          {agent.speech && (
                            <div className="p-2.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] text-xs text-slate-600 dark:text-slate-400">
                              {agent.speech}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] text-xs text-slate-500 dark:text-slate-400">
                      現在は専門エージェントは待機状態にあり、司令塔のみが次判断・完了状態を管理しています。
                    </div>
                  )}
                </div>
              )}

              {/* Standby / Dissolved Specialists Row */}
              {standbySpecialists.length > 0 && (
                <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800/80">
                  <div className="text-[11px] font-mono text-slate-400 mb-2">
                    解散・待機中のエージェント（役割完了または招集待ち）
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {standbySpecialists.map((agent) => (
                      <div
                        key={agent.id}
                        className="px-3 py-2 rounded-lg border border-slate-200/80 dark:border-slate-800 bg-white/60 dark:bg-[#111827]/60 flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400"
                      >
                        <span className="truncate">
                          <strong className="font-medium text-slate-700 dark:text-slate-300">
                            {agent.name}
                          </strong>{' '}
                          · {agent.currentTask}
                        </span>
                        <span className="font-mono text-[11px] shrink-0">待機</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* Default Baseline Architecture before Run */
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                    <Compass className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                    1. 司令塔（オーケストレーター）
                  </span>
                  <span className="font-mono text-slate-400">待機中</span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  作業の複雑さを判定し、必要ならグループ会議を招集し、合意後は最小人員へ縮小します。
                </p>
              </div>
              <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                    <ShieldAlert className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    2. Hooks 行動記録係
                  </span>
                  <span className="font-mono text-slate-400">常時待機</span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  すべてのファイル変更や読込をゼロコストで記録し、同じ操作の反復を検知・回避します。
                </p>
              </div>
              <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                    <Activity className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                    3. 分析係（最短ルート学習）
                  </span>
                  <span className="font-mono text-slate-400">待機中</span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  完了ログから無駄な手戻りを抽出し、次回から使える最短スキルと記憶を更新します。
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Visual 3-Column Digest */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120]">
            <div className="text-xs text-slate-500 dark:text-slate-400">いま起きていること</div>
            <div className="mt-1.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
              {latestMeta ? latestMeta.title : '待機中（まだイベントはありません）'}
            </div>
            <div className="mt-1 text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
              {latestEntry ? latestEntry.target : 'シミュレーション再生または自律実行を開始'}
            </div>
          </div>

          <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120]">
            <div className="text-xs text-slate-500 dark:text-slate-400">ステップ内訳（リアルタイム）</div>
            <div className="mt-1.5 flex items-baseline gap-3 font-mono tabular-nums">
              <span className="text-lg font-semibold text-slate-900 dark:text-slate-100">計 {metrics.total}</span>
              <span className="text-xs text-emerald-600 dark:text-emerald-400">正常 {metrics.ok}</span>
              <span className="text-xs text-rose-600 dark:text-rose-400">失敗 {metrics.errors}</span>
              <span className="text-xs text-sky-600 dark:text-sky-400">介入 {metrics.interventions}</span>
            </div>
            <div className="mt-2 h-1.5 w-full rounded bg-slate-200 dark:bg-slate-800 overflow-hidden flex">
              {metrics.total > 0 && (
                <>
                  <div
                    style={{ width: `${(metrics.ok / metrics.total) * 100}%` }}
                    className="bg-emerald-500 transition-all"
                  />
                  <div
                    style={{ width: `${(metrics.errors / metrics.total) * 100}%` }}
                    className="bg-rose-500 transition-all"
                  />
                  <div
                    style={{ width: `${(metrics.interventions / metrics.total) * 100}%` }}
                    className="bg-sky-500 transition-all"
                  />
                </>
              )}
            </div>
          </div>

          <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120]">
            <div className="text-xs text-slate-500 dark:text-slate-400">最短パスへの改善余地</div>
            {report ? (
              <>
                <div className="mt-1.5 flex items-baseline gap-2 font-mono tabular-nums">
                  <span className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                    {report.totalSteps} → {report.estimatedMinimalSteps} 歩
                  </span>
                  <span className="text-xs text-emerald-600 dark:text-emerald-400">
                    ({Math.round((report.wastedSteps / Math.max(1, report.totalSteps)) * 100)}% 圧縮可能)
                  </span>
                </div>
                <div className="mt-1 text-xs text-slate-600 dark:text-slate-400 truncate">
                  {report.patternPatch.pattern.name}
                </div>
              </>
            ) : (
              <>
                <div className="mt-1.5 text-sm font-medium text-slate-700 dark:text-slate-300">
                  {metrics.errors > 0
                    ? `${metrics.errors} 件の手戻りを短縮できます`
                    : '軌道分析を実行すると最短ルートを算出します'}
                </div>
                <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  下の「分析係で最短ルートを生成」で改善差分を表示
                </div>
              </>
            )}
          </div>
        </div>
      </section>

      {/* 2. Separated Logs & Step Diff Inspector */}
      <section className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#111827] p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              実行ログ ＆ 変更差分（時系列記録）
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              上の構成図とは別に、エージェントが実際に行った思考報告・グループ会議の発言内容・ファイル変更差分を時系列で確認できます。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {projectHasLogs && (
              <button
                type="button"
                onClick={onLoadProjectLogs}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                対象フォルダの履歴を読込
              </button>
            )}
            {ACTION_LOG_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  setIsPlayingDemo(false);
                  onChangeLogs(preset.logs);
                  setSelectedStepIdx(null);
                }}
                className="text-xs text-slate-600 dark:text-slate-400 hover:text-sky-600 dark:hover:text-sky-400 underline underline-offset-4 transition-colors"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        {/* Live Narrative Activity Report (plain-language feed to judge Pause/Steer) */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span className="flex items-center gap-1.5">
              <MessageSquare className="w-3.5 h-3.5" />
              リアルタイム実況報告（一時中断・方向修正の判断ログ）
            </span>
            <span className="font-mono tabular-nums text-[11px]">
              {narrativeLogs.length > 0 ? `${narrativeLogs.length} 件` : `${logs.length} ステップ記録`}
            </span>
          </div>
          <div
            ref={narrativeListRef}
            className="max-h-48 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] divide-y divide-slate-200/70 dark:divide-slate-800/70 text-xs"
          >
            {narrativeLogs.length > 0 ? (
              narrativeLogs.map((item) => (
                <div key={item.id} className="px-3.5 py-2 flex items-start gap-3">
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0 pt-0.5">
                    {new Date(item.timestamp).toLocaleTimeString('ja-JP', { hour12: false })}
                  </span>
                  <span
                    className={`leading-relaxed whitespace-pre-wrap ${
                      item.phase === 'error'
                        ? 'text-rose-600 dark:text-rose-400'
                        : item.phase === 'meeting'
                          ? 'text-indigo-600 dark:text-indigo-400 font-medium'
                          : item.phase === 'guard'
                            ? 'text-sky-600 dark:text-sky-400 font-medium'
                            : item.phase === 'question' || item.phase === 'steer'
                              ? 'text-amber-600 dark:text-amber-400 font-medium'
                              : item.phase === 'finish'
                                ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                                : item.phase === 'plan'
                                  ? 'text-slate-900 dark:text-slate-100'
                                  : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {item.message}
                  </span>
                </div>
              ))
            ) : logs.length > 0 ? (
              logs.map((entry, idx) => {
                const meta = getHumanStepMeta(entry);
                const text = entry.overview || entry.note || `${meta.title}: ${entry.target}`;
                return (
                  <div key={`${idx}-${entry.timestamp}`} className="px-3.5 py-2 flex items-start gap-3">
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0 pt-0.5">
                      {new Date(entry.timestamp).toLocaleTimeString('ja-JP', { hour12: false })}
                    </span>
                    <span className="text-slate-700 dark:text-slate-300 leading-relaxed">
                      Step {String(idx + 1).padStart(2, '0')} — {text}（{entry.target}）
                    </span>
                  </div>
                );
              })
            ) : (
              <div className="px-3.5 py-4 text-center text-slate-500 dark:text-slate-400">
                実行が始まると、AIがこれから行う作業と結果を逐一文章で報告します。
              </div>
            )}
          </div>
        </div>

        {/* Chronological Step List + Detail & Diff Inspector */}
        {logs.length === 0 ? (
          <div className="p-8 rounded-lg border border-dashed border-slate-300 dark:border-slate-800 text-center text-sm text-slate-500 dark:text-slate-400">
            ステップ履歴はまだありません。「Gemini API実験」または「編成変化シミュレーション再生」を実行してください。
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Step List */}
            <div
              ref={stepListRef}
              className="lg:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] divide-y divide-slate-200/80 dark:divide-slate-800/80 max-h-[440px] overflow-y-auto"
            >
              {logs.map((entry, idx) => {
                const meta = getHumanStepMeta(entry);
                const isSelected = (selectedStepIdx ?? logs.length - 1) === idx;
                const cardOverview = entry.overview || entry.note || meta.title;

                return (
                  <button
                    key={`${idx}-${entry.timestamp}`}
                    type="button"
                    onClick={() => setSelectedStepIdx(idx)}
                    className={`w-full text-left px-3.5 py-3 transition-colors ${
                      isSelected
                        ? 'bg-sky-500/10'
                        : 'hover:bg-white dark:hover:bg-[#111827]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="flex items-center gap-1.5 font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                        {renderStepIcon(entry)}
                        Step {String(idx + 1).padStart(2, '0')}
                      </span>
                      <span
                        className={
                          meta.tone === 'error'
                            ? 'text-rose-600 dark:text-rose-400 font-medium'
                            : meta.tone === 'meeting'
                              ? 'text-indigo-600 dark:text-indigo-400 font-medium'
                              : meta.tone === 'guard'
                                ? 'text-sky-600 dark:text-sky-400 font-medium'
                                : meta.tone === 'steer'
                                  ? 'text-amber-600 dark:text-amber-400 font-medium'
                                  : 'text-emerald-600 dark:text-emerald-400'
                        }
                      >
                        {meta.badgeText}
                      </span>
                    </div>
                    <div className="mt-1 text-xs font-medium text-slate-900 dark:text-slate-100 line-clamp-2 leading-snug">
                      {cardOverview}
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-2 font-mono text-[11px] text-slate-400">
                      <span className="truncate">{entry.target}</span>
                      <span className="tabular-nums shrink-0">{entry.durationMs}ms</span>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Step Detail & Diff Inspector */}
            <div className="lg:col-span-7">
              {selectedEntry && (
                <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] space-y-3 text-xs h-full">
                  <div className="flex flex-wrap items-center justify-between gap-3 pb-2.5 border-b border-slate-200 dark:border-slate-800">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      {renderStepIcon(selectedEntry)}
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        Step {String((selectedStepIdx ?? logs.length - 1) + 1).padStart(2, '0')} ·{' '}
                        {getHumanStepMeta(selectedEntry).title}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-slate-600 dark:text-slate-300 truncate">
                        {selectedEntry.target}
                      </span>
                    </div>
                    <span className="font-mono text-slate-400 tabular-nums shrink-0">
                      {selectedEntry.durationMs}ms ·{' '}
                      {new Date(selectedEntry.timestamp).toLocaleTimeString('ja-JP', { hour12: false })}
                    </span>
                  </div>

                  {(selectedEntry.overview || selectedEntry.note) && (
                    <div className="space-y-1">
                      {selectedEntry.overview && (
                        <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                          {selectedEntry.overview}
                        </div>
                      )}
                      {selectedEntry.note && (
                        <div className="text-slate-600 dark:text-slate-400 leading-relaxed">
                          {selectedEntry.note}
                        </div>
                      )}
                    </div>
                  )}

                  {selectedEntry.detail && (
                    <pre className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] font-mono text-[11px] leading-5 text-slate-700 dark:text-slate-300 whitespace-pre-wrap max-h-60 overflow-auto">
                      {selectedEntry.detail}
                    </pre>
                  )}

                  {(selectedEntry.beforeSnippet !== undefined || selectedEntry.afterSnippet !== undefined) && (
                    <DiffViewer
                      filePath={selectedEntry.target}
                      beforeContent={selectedEntry.beforeSnippet ?? ''}
                      afterContent={selectedEntry.afterSnippet ?? ''}
                    />
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Action Bar: Analyze & Collapsible Raw JSONL */}
        <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setShowRawLogs((v) => !v)}
            className="text-xs text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 flex items-center gap-1 transition-colors"
          >
            {showRawLogs ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            詳細ログ（JSONL）を{showRawLogs ? '隠す' : '編集・表示'}
          </button>

          <button
            type="button"
            onClick={onAnalyzeLogs}
            disabled={isAnalyzing || Boolean(parseError) || logs.length === 0}
            className="px-4 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-sm font-medium transition-colors whitespace-nowrap flex items-center gap-2"
          >
            {isAnalyzing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Activity className="w-4 h-4" />}
            分析係で最短ルートを生成
          </button>
        </div>

        {showRawLogs && (
          <div className="space-y-2 pt-2">
            <textarea
              rows={8}
              value={rawJsonlText}
              onChange={(e) => syncJsonl(e.target.value)}
              spellCheck={false}
              className="w-full p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] font-mono text-xs leading-5 text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-sky-500/40"
            />
            {parseError && <p className="text-xs text-rose-600 dark:text-rose-400">{parseError}</p>}
          </div>
        )}

        {analyzeError && (
          <div className="p-3.5 rounded-lg border border-rose-500/30 bg-rose-500/10 text-sm text-rose-700 dark:text-rose-300 flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>{analyzeError}</div>
          </div>
        )}
      </section>

      {/* 3. Visual Before -> After Self-Improvement Report */}
      {report && (
        <section className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#111827] p-6 space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                どう改善されるか（Before → After 比較）
              </h3>
              <p className="text-sm text-slate-600 dark:text-slate-400">{report.summary}</p>
            </div>
            <button
              type="button"
              onClick={onApplyImprovements}
              disabled={isApplying}
              className="px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 flex items-center gap-2"
            >
              {isApplying ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wrench className="w-4 h-4" />}
              スナップショット保存して改善を自動適用
            </button>
          </div>

          {/* Visual Before / After Comparison Bar */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-500 dark:text-slate-400">改善前の実績パス</span>
                <span className="font-mono tabular-nums text-rose-600 dark:text-rose-400 font-medium">
                  {report.totalSteps} ステップ（うち手戻り {report.wastedSteps} 歩）
                </span>
              </div>
              <div className="h-3 w-full rounded bg-slate-200 dark:bg-slate-800 overflow-hidden flex">
                <div
                  style={{
                    width: `${((report.totalSteps - report.wastedSteps) / Math.max(1, report.totalSteps)) * 100}%`,
                  }}
                  className="bg-slate-500"
                />
                <div
                  style={{ width: `${(report.wastedSteps / Math.max(1, report.totalSteps)) * 100}%` }}
                  className="bg-rose-500"
                />
              </div>
              <div className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300">
                {report.bottlenecks.map((b, i) => (
                  <div key={i} className="flex items-start gap-2">
                    <span className="font-mono text-rose-600 dark:text-rose-400 shrink-0 tabular-nums">
                      Step {b.stepIndex}:
                    </span>
                    <span>{b.issue}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="p-4 rounded-lg border border-emerald-500/30 bg-emerald-500/5 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="text-emerald-700 dark:text-emerald-300 font-medium">学習後の最短パス</span>
                <span className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400 font-medium">
                  {report.estimatedMinimalSteps} ステップに収束
                </span>
              </div>
              <div className="h-3 w-full rounded bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  style={{
                    width: `${(report.estimatedMinimalSteps / Math.max(1, report.totalSteps)) * 100}%`,
                  }}
                  className="h-full bg-emerald-500"
                />
              </div>
              <div className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300">
                {report.bottlenecks.map((b, i) => (
                  <div key={i} className="flex items-start gap-2">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />
                    <span>{b.fix}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Learned Pattern Update */}
          <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] text-sm space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span className="font-mono text-sky-600 dark:text-sky-400 font-medium">
                {report.patternPatch.action === 'create' ? '新規パターン登録' : '既存パターン更新'} ·{' '}
                {report.patternPatch.pattern.id}
              </span>
              <span aria-hidden="true">·</span>
              <span className="text-slate-900 dark:text-slate-100 font-medium">
                {report.patternPatch.pattern.name}
              </span>
            </div>
            <p className="text-slate-700 dark:text-slate-300">{report.patternPatch.pattern.strategySummary}</p>
          </div>

          {/* File Diffs */}
          {report.filePatches.length > 0 && (
            <div className="space-y-4">
              <h4 className="text-xs font-medium text-slate-500 dark:text-slate-400">
                自動更新されるスキル / ルール差分
              </h4>
              {report.filePatches.map((patch) => {
                const existing = currentFiles.find((f) => f.path === patch.path)?.content ?? '';
                return (
                  <div key={patch.path} className="space-y-2">
                    <p className="text-xs text-slate-600 dark:text-slate-400">{patch.reason}</p>
                    <DiffViewer filePath={patch.path} beforeContent={existing} afterContent={patch.content} />
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

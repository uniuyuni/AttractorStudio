import { useEffect, useMemo, useRef, useState } from 'react';
import {
  FileCode2,
  FolderGit2,
  History,
  Layers,
  Loader2,
  Moon,
  Sun,
  UploadCloud,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import type {
  ActionLogEntry,
  AgentFormationState,
  AgentStepDecision,
  AgentStepHistoryItem,
  BlueprintFile,
  ControlDirective,
  ImprovementReport,
  NarrativeLogItem,
  OrchestrationResult,
  PatternEntry,
  PendingAgentQuestion,
  ProjectProfile,
  ProjectSourceType,
  RevisionSnapshot,
  WorkspaceView,
} from './types.ts';
import {
  ACTION_LOG_PRESETS,
  INITIAL_PATTERNS,
  buildStarterBlueprintFiles,
} from './templates/starterKit.ts';
import {
  appendActionLogToLocalDirectory,
  buildLocalSyncCommand,
  deleteProjectFileInLocalDirectory,
  deployFilesToLocalDirectory,
  isFileSystemAccessSupported,
  isRunningInIframe,
  listProjectFilesInLocalDirectory,
  pickLocalDirectory,
  readLiveProjectState,
  readProjectFileFromLocalDirectory,
  rollbackLocalDirectory,
  saveRevisionSnapshotToLocalDirectory,
  scanLocalDirectory,
  searchProjectTextInLocalDirectory,
  writeControlDirectiveToLocalDirectory,
  writeProjectFileToLocalDirectory,
  type LocalDirHandle,
} from './utils/projectAdapters.ts';
import { StudioView } from './components/StudioView.tsx';
import { ImproveView } from './components/ImproveView.tsx';
import { PatternsView } from './components/PatternsView.tsx';
import { HistoryView } from './components/HistoryView.tsx';
import { CliRunnerView } from './components/CliRunnerView.tsx';


declare const __BUILD_INFO__: {
  branch: string;
  commit: string;
  buildId: string;
  builtAt: string;
  platform: string;
};

async function safeParseJsonResponse<T>(res: Response, fallbackError: string): Promise<T> {
  const rawText = await res.text();
  const trimmed = rawText.trim();
  if (!trimmed) {
    if (!res.ok) {
      throw new Error(`${fallbackError} (HTTP ${res.status})`);
    }
    return {} as T;
  }
  if (trimmed.startsWith('<') || trimmed.toLowerCase().startsWith('<!doctype')) {
    throw new Error(
      `サーバー応答が一時的に中断されました (HTTP ${res.status}: タイムアウトまたはリクエストサイズ超過の可能性があります)。これまでの進捗は .claude/HANDOFF.md に記録されるため、次回そこから再開できます。`
    );
  }
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    throw new Error(`${fallbackError} (応答解析エラー: HTTP ${res.status})`);
  }
}

function buildHandoffMarkdown(params: {
  initialGoal: string;
  statusLabel: string;
  midRunChanges: string[];
  history: AgentStepHistoryItem[];
  beforeFiles: Record<string, string | null>;
  afterFiles: Record<string, string>;
  lastNote: string;
}): string {
  const changedEntries = Object.keys(params.beforeFiles).map((filePath) => {
    const prev = params.beforeFiles[filePath];
    const next = params.afterFiles[filePath];
    if (prev === null) return `- 新規作成: \`${filePath}\``;
    if (next === '') return `- 削除: \`${filePath}\``;
    return `- 更新: \`${filePath}\``;
  });

  const historyLines =
    params.history.length > 0
      ? params.history
          .slice(-40)
          .map(
            (h) =>
              `- Step ${String(h.step).padStart(2, '0')} [${h.action}] \`${h.target}\` (${h.status}): ${h.resultSummary}`
          )
      : ['- (実行ステップなし)'];

  const changeLines =
    params.midRunChanges.length > 0
      ? params.midRunChanges.map((c) => `- ${c}`)
      : ['- (途中の方向変更・追加対話なし)'];

  return `# 作業引き継ぎログ (HANDOFF)

- 更新日時: ${new Date().toISOString()}
- ステータス: ${params.statusLabel}

## 最初の指示
${params.initialGoal}

## 途中の変更点・対話・合意事項
${changeLines.join('\n')}

## ステップごとの実行履歴
${historyLines.join('\n')}

## 変更・作成されたファイル
${changedEntries.length > 0 ? changedEntries.join('\n') : '- (変更なし)'}

## 次回再開時の足掛かり
- 最終状況: ${params.lastNote || '上記のステップ履歴を参照'}
- 再開ガイド: すでに完了済みの手順・変更ファイルは再読込や再探索を行わず、この引き継ぎメモを前提に未着手・続きの部分から直接再開してください。
`;
}

export default function App() {
  const [darkMode, setDarkMode] = useState(true);
  const [activeView, setActiveView] = useState<WorkspaceView>('studio');

  // Target Project State (auto-select local_folder in standalone tab; managed empty project inside iframe)
  const [sourceType, setSourceType] = useState<ProjectSourceType>(() =>
    !isRunningInIframe() && isFileSystemAccessSupported() ? 'local_folder' : 'managed'
  );
  const [managedProjectName, setManagedProjectName] = useState('my-claude-project');
  const [githubInput, setGithubInput] = useState('');
  const [serverPathInput, setServerPathInput] = useState('');
  const [localDirHandle, setLocalDirHandle] = useState<LocalDirHandle | null>(null);
  const [projectProfile, setProjectProfile] = useState<ProjectProfile | null>(null);
  const [isInspecting, setIsInspecting] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);

  // Core Pattern Store & Blueprint Files
  const [patterns, setPatterns] = useState<PatternEntry[]>(INITIAL_PATTERNS);
  const [files, setFiles] = useState<BlueprintFile[]>(() => buildStarterBlueprintFiles(INITIAL_PATTERNS));
  const [selectedFilePath, setSelectedFilePath] = useState<string>('CLAUDE.md');

  // Orchestration State
  const [goal, setGoal] = useState('');
  const [isOrchestrating, setIsOrchestrating] = useState(false);
  const [orchestrateError, setOrchestrateError] = useState<string | null>(null);
  const [orchestrationResult, setOrchestrationResult] = useState<OrchestrationResult | null>(null);

  // Self-Improvement & Live Monitoring State
  const [logs, setLogs] = useState<ActionLogEntry[]>(ACTION_LOG_PRESETS[0].logs);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [improvementReport, setImprovementReport] = useState<ImprovementReport | null>(null);
  const [isApplyingImprovements, setIsApplyingImprovements] = useState(false);
  const [livePolling, setLivePolling] = useState(false);
  const [directive, setDirective] = useState<ControlDirective>({
    state: 'running',
    instruction: '',
    consumed: true,
    updatedAt: new Date().toISOString(),
  });
  const [isSavingDirective, setIsSavingDirective] = useState(false);

  // Legacy hosted Gemini API experiment state (separate from native CLI execution).
  const [isAgentRunning, setIsAgentRunning] = useState(false);
  const [agentCurrentThought, setAgentCurrentThought] = useState<string | null>(null);
  const [agentSummary, setAgentSummary] = useState<string | null>(null);
  const [agentRunError, setAgentRunError] = useState<string | null>(null);
  const [narrativeLogs, setNarrativeLogs] = useState<NarrativeLogItem[]>([]);
  const [pendingQuestion, setPendingQuestion] = useState<PendingAgentQuestion | null>(null);
  const [agentFormation, setAgentFormation] = useState<AgentFormationState | null>(null);
  const [handoffContent, setHandoffContent] = useState<string | null>(null);
  const questionResolverRef = useRef<((answer: string) => void) | null>(null);
  const agentAbortRef = useRef(false);
  const directiveRef = useRef(directive);
  directiveRef.current = directive;

  // Deployment & Revision History State
  const [revisions, setRevisions] = useState<RevisionSnapshot[]>([]);
  const [isDeploying, setIsDeploying] = useState(false);
  const [isRollingBack, setIsRollingBack] = useState(false);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [darkMode]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  const selectedFile = useMemo(
    () => files.find((f) => f.path === selectedFilePath) ?? files[0] ?? null,
    [files, selectedFilePath]
  );

  const hasPendingChanges = useMemo(
    () => files.some((f) => f.status === 'added' || f.status === 'modified'),
    [files]
  );

  const syncCommand = useMemo(
    () =>
      buildLocalSyncCommand(
        files,
        goal.trim() ? `目標セットアップ: ${goal.slice(0, 50)}` : '初期3役割スターター構成'
      ),
    [files, goal]
  );

  useEffect(() => {
    // Initialize default empty managed workspace on first load
    void (async () => {
      try {
        const res = await fetch('/api/project/inspect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sourceType: 'managed', target: 'my-claude-project' }),
        });
        const data = await safeParseJsonResponse<{
          profile?: ProjectProfile;
          history?: RevisionSnapshot[];
        }>(res, '初期プロジェクト解析に失敗しました。');
        if (res.ok && data.profile) {
          setProjectProfile(data.profile);
          if (data.profile.keyFiles.length > 0) {
            applyProfileToFiles(data.profile);
          }
          if (data.history && data.history.length > 0) {
            setRevisions(data.history);
          }
        }
      } catch {
        // non-blocking initial setup
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const projectHasLogs = Boolean(projectProfile?.existingFilesContent?.['.claude/logs/actions.jsonl']);

  useEffect(() => {
    if (!livePolling || isAgentRunning) return;
    let cancelled = false;

    async function pollOnce() {
      try {
        if (sourceType === 'local_folder' && localDirHandle) {
          const live = await readLiveProjectState(localDirHandle);
          if (cancelled) return;
          if (live.logs.length > 0) setLogs(live.logs);
          if (live.patterns && live.patterns.length > 0) syncPatternsIntoBlueprint(live.patterns);
          if (live.directive) setDirective(live.directive);
        } else {
          const effectiveSource = sourceType === 'local_folder' ? 'managed' : sourceType;
          const params = new URLSearchParams({
            workspaceId: projectProfile?.id || 'my-claude-project',
            sourceType: effectiveSource,
          });
          if (effectiveSource === 'server_path' && serverPathInput) {
            params.set('customPath', serverPathInput);
          }
          const res = await fetch(`/api/project/live?${params.toString()}`);
          if (!res.ok || cancelled) return;
          const live = (await res.json()) as {
            logs?: ActionLogEntry[];
            patterns?: PatternEntry[] | null;
            directive?: ControlDirective | null;
          };
          if (cancelled) return;
          if (live.logs && live.logs.length > 0) setLogs(live.logs);
          if (live.patterns && live.patterns.length > 0) syncPatternsIntoBlueprint(live.patterns);
          if (live.directive) setDirective(live.directive);
        }
      } catch {
        // transient polling error ignored
      }
    }

    void pollOnce();
    const timer = setInterval(() => {
      void pollOnce();
    }, 1500);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [livePolling, isAgentRunning, sourceType, localDirHandle, projectProfile?.id, serverPathInput]);

  async function handleUpdateDirective(nextDirective: ControlDirective) {
    setIsSavingDirective(true);
    setDirective(nextDirective);

    // Keep blueprint file .claude/control/directive.json synced too
    const nextJson = JSON.stringify(nextDirective, null, 2);
    setFiles((prev) =>
      prev.map((f) =>
        f.path === '.claude/control/directive.json'
          ? { ...f, previousContent: f.previousContent ?? f.content, content: nextJson, status: 'modified' }
          : f
      )
    );

    try {
      if (sourceType === 'local_folder' && localDirHandle) {
        await writeControlDirectiveToLocalDirectory(localDirHandle, nextDirective);
      } else {
        const effectiveSource = sourceType === 'local_folder' ? 'managed' : sourceType;
        const res = await fetch('/api/project/directive', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            workspaceId: projectProfile?.id || 'my-claude-project',
            sourceType: effectiveSource,
            customPath: serverPathInput || undefined,
            directive: nextDirective,
          }),
        });
        if (!res.ok) {
          const data = await safeParseJsonResponse<{ error?: string }>(res, '制御指示の保存に失敗しました。');
          throw new Error(data.error || '制御指示の保存に失敗しました。');
        }
      }
      setToast({
        type: 'success',
        message:
          nextDirective.state === 'paused'
            ? '一時中断を指示しました（Claude Code の次回ツール実行で停止します）。'
            : nextDirective.instruction
              ? '新しい方向性を .claude/control/directive.json へ反映しました。'
              : '実行を再開しました。',
      });
    } catch (err) {
      setToast({
        type: 'error',
        message: err instanceof Error ? err.message : '制御指示の保存に失敗しました。',
      });
    } finally {
      setIsSavingDirective(false);
    }
  }

  async function callWorkspaceTool(payload: {
    action: 'list_files' | 'read_file' | 'search_text' | 'write_file' | 'delete_file' | 'append_log' | 'save_snapshot';
    filePath?: string;
    query?: string;
    content?: string;
    logEntry?: ActionLogEntry;
    snapshot?: RevisionSnapshot;
  }) {
    const effectiveSource = sourceType === 'local_folder' ? 'managed' : sourceType;
    const res = await fetch('/api/project/tool', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspaceId: projectProfile?.id || managedProjectName.trim() || 'my-claude-project',
        sourceType: effectiveSource,
        customPath: serverPathInput || undefined,
        ...payload,
      }),
    });
    const data = await safeParseJsonResponse<Record<string, unknown> & { error?: string }>(
      res,
      'ワークスペース操作に失敗しました。'
    );
    if (!res.ok) {
      throw new Error(data.error || 'ワークスペース操作に失敗しました。');
    }
    return data;
  }

  function appendNarrative(item: Omit<NarrativeLogItem, 'id' | 'timestamp'>) {
    setNarrativeLogs((prev) => [
      ...prev,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: new Date().toISOString(),
        ...item,
      },
    ]);
  }

  async function persistAgentLogEntry(uiEntry: ActionLogEntry) {
    setLogs((prev) => [...prev, uiEntry]);
    const diskEntry: ActionLogEntry = {
      timestamp: uiEntry.timestamp,
      event: uiEntry.event,
      tool: uiEntry.tool,
      target: uiEntry.target,
      status: uiEntry.status,
      durationMs: uiEntry.durationMs,
      kind: uiEntry.kind,
      note: uiEntry.note,
      overview: uiEntry.overview,
    };
    if (sourceType === 'local_folder' && localDirHandle) {
      await appendActionLogToLocalDirectory(localDirHandle, diskEntry);
    } else {
      await callWorkspaceTool({ action: 'append_log', logEntry: diskEntry });
    }
  }

  function handleStopGeminiAgent() {
    agentAbortRef.current = true;
    if (questionResolverRef.current) {
      questionResolverRef.current('');
      questionResolverRef.current = null;
      setPendingQuestion(null);
    }
    setAgentCurrentThought('停止リクエストを受け付けました（現在の処理が終わり次第安全に停止します）');
    appendNarrative({
      phase: 'steer',
      message: 'ユーザー操作により停止リクエストを受け付けました。安全に処理を終了します。',
    });
  }

  function handleAnswerAgentQuestion(answer: string) {
    if (!questionResolverRef.current) return;
    const resolve = questionResolverRef.current;
    questionResolverRef.current = null;
    setPendingQuestion(null);
    resolve(answer.trim());
  }

  async function handleRunGeminiAgent(taskGoal: string, maxSteps: number) {
    const trimmedGoal = taskGoal.trim();
    if (!trimmedGoal || isAgentRunning) return;

    agentAbortRef.current = false;
    setIsAgentRunning(true);
    setAgentRunError(null);
    setAgentSummary(null);
    setPendingQuestion(null);
    setAgentFormation({
      phase: 'planning',
      phaseLabel: '司令塔が初期構成を判断中',
      orchestratorNote: '対象プロジェクトの構成を読み取り、最適なエージェント編成を決定しています。',
      agents: [
        {
          id: 'orchestrator',
          name: '司令塔',
          role: '全体統括・編成判断',
          status: 'active',
          currentTask: 'プロジェクト構成とゴールを解析中',
        },
      ],
    });
    setAgentCurrentThought('対象プロジェクトのファイル構成を確認しています...');
    setLogs([]);
    setNarrativeLogs([]);
    appendNarrative({
      phase: 'plan',
      message: `タスク開始: 「${trimmedGoal}」— 対象フォルダのファイル一覧を確認しています。`,
    });

    if (directiveRef.current.state === 'paused') {
      await handleUpdateDirective({
        state: 'running',
        instruction: '',
        consumed: true,
        updatedAt: new Date().toISOString(),
      });
    }

    const beforeFiles: Record<string, string | null> = {};
    const afterFiles: Record<string, string> = {};
    const readFilesCache: Record<string, string> = {};
    const agentHistory: AgentStepHistoryItem[] = [];
    const midRunChanges: string[] = [];
    let recentSignatures: string[] = [];
    let consecutiveErrors = 0;
    let guardHitsWithoutWrite = 0;
    let pendingSteeringNote: string | undefined;
    let runStatusLabel = '実行中';
    let lastOutcomeNote = '';
    let existingHandoff = '';
    const effectiveLimit = maxSteps <= 0 ? 60 : maxSteps;

    const claudeMdContent =
      files.find((f) => f.path === 'CLAUDE.md')?.content ||
      projectProfile?.existingFilesContent?.['CLAUDE.md'] ||
      '';

    try {
      let availableFiles: string[] = [];
      if (sourceType === 'local_folder' && localDirHandle) {
        availableFiles = await listProjectFilesInLocalDirectory(localDirHandle);
        if (availableFiles.includes('.claude/HANDOFF.md')) {
          existingHandoff = (await readProjectFileFromLocalDirectory(localDirHandle, '.claude/HANDOFF.md')) || '';
        }
      } else {
        const listed = await callWorkspaceTool({ action: 'list_files' });
        availableFiles = (listed.files as string[]) || [];
        if (availableFiles.includes('.claude/HANDOFF.md')) {
          try {
            const hRes = await callWorkspaceTool({ action: 'read_file', filePath: '.claude/HANDOFF.md' });
            existingHandoff = (hRes.content as string) || '';
          } catch {
            // optional handoff read
          }
        }
      }
      if (existingHandoff) {
        setHandoffContent(existingHandoff);
        appendNarrative({
          phase: 'plan',
          message: '前回の引き継ぎログ (.claude/HANDOFF.md) を読み込み、完了済み作業の再調査を省略して開始します。',
        });
      }
      appendNarrative({
        phase: 'result',
        message: `対象フォルダ内のファイル ${availableFiles.length} 件を把握しました。実装計画を立てています。`,
      });

      for (let step = 1; step <= effectiveLimit; step++) {
        // Pause & Steer check between steps
        while (directiveRef.current.state === 'paused' && !agentAbortRef.current) {
          setAgentCurrentThought('一時中断中 — 「実行を再開する」または新しい方向性指示を待っています');
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        if (agentAbortRef.current) {
          runStatusLabel = 'ユーザー停止（再開可能）';
          lastOutcomeNote = 'ユーザー操作により途中停止しました。';
          setAgentSummary('ユーザー操作により実行を停止しました。ここまでの変更と引き継ぎログを保存しました。');
          break;
        }

        if (!directiveRef.current.consumed && directiveRef.current.instruction.trim()) {
          pendingSteeringNote = directiveRef.current.instruction.trim();
          midRunChanges.push(`Step ${step} [方向性指示]: ${pendingSteeringNote}`);
          appendNarrative({
            phase: 'steer',
            step,
            message: `方向性指示を反映します: 「${pendingSteeringNote}」`,
          });
          await handleUpdateDirective({
            state: 'running',
            instruction: '',
            consumed: true,
            updatedAt: new Date().toISOString(),
          });
        }

        const budgetText = maxSteps <= 0 ? `Step ${step}` : `Step ${step}/${maxSteps}`;
        setAgentCurrentThought(`${budgetText}: 次のアクションを判断しています...`);
        const stepStart = performance.now();

        const recentCacheEntries = Object.entries(readFilesCache)
          .slice(-8)
          .map(([k, v]) => [k, v.slice(0, 6000)] as const);

        const res = await fetch('/api/agent/step', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            taskGoal: trimmedGoal,
            projectLabel:
              sourceType === 'local_folder' && localDirHandle
                ? localDirHandle.name
                : projectProfile?.label || managedProjectName || 'my-claude-project',
            claudeMd: claudeMdContent,
            patterns,
            availableFiles,
            history: agentHistory.slice(-14),
            readFilesCache: Object.fromEntries(recentCacheEntries),
            alreadyReadPaths: Object.keys(readFilesCache),
            handoffContext: existingHandoff || undefined,
            steeringNote: pendingSteeringNote,
            stepIndex: step,
            maxSteps,
          }),
        });
        pendingSteeringNote = undefined;

        const decision = await safeParseJsonResponse<AgentStepDecision & { error?: string }>(
          res,
          'Gemini エージェントのステップ計画に失敗しました。'
        );
        if (res.status === 422) {
          const rejectMsg = decision.error || 'write_file のファイル内容が空だったため再試行します。';
          consecutiveErrors += 1;
          appendNarrative({ phase: 'error', step, message: rejectMsg });
          agentHistory.push({
            step,
            action: 'write_file',
            target: decision.path || 'unknown',
            status: 'error',
            resultSummary: rejectMsg,
          });
          if (consecutiveErrors >= 3) {
            throw new Error(rejectMsg);
          }
          pendingSteeringNote = `${rejectMsg} 必ず省略なしの完全なコードを content に含めて write_file をやり直してください。`;
          continue;
        }
        if (!res.ok || !decision.action) {
          throw new Error(decision.error || 'Gemini エージェントのステップ計画に失敗しました。');
        }

        const target = decision.path || decision.query || 'project';
        const stepOverview = decision.overview || decision.summary || decision.thought;
        setAgentCurrentThought(decision.thought || stepOverview);
        if (decision.formation) {
          setAgentFormation(decision.formation);
        }

        // Handle group_meeting action (council discussion before narrowing to minimal builders)
        if (decision.action === 'group_meeting') {
          const durationMs = Math.round(performance.now() - stepStart);
          const speeches = (decision.formation?.agents || [])
            .filter((a) => a.speech)
            .map((a) => `${a.name}: 「${a.speech}」`)
            .join('\n');
          midRunChanges.push(`Step ${step} [グループ会議合意]: ${decision.summary}`);
          appendNarrative({
            phase: 'meeting',
            step,
            message: `グループ会議を実施しました: ${decision.summary}`,
          });
          agentHistory.push({
            step,
            action: 'group_meeting',
            target: 'team-council',
            status: 'ok',
            resultSummary: `会議合意: ${decision.summary}`,
          });
          await persistAgentLogEntry({
            timestamp: new Date().toISOString(),
            event: 'SubagentStop',
            tool: 'Council',
            target: decision.formation?.phaseLabel || 'グループ会議',
            status: 'ok',
            durationMs,
            kind: 'meeting',
            overview: stepOverview,
            note: decision.summary,
            detail: `${decision.thought}\n\n${speeches || decision.summary}`,
          });
          pendingSteeringNote = `グループ会議の合意事項「${decision.summary}」に基づき、ここからは少数実装フェーズへ縮小して具体的な read_file または write_file を開始してください。`;
          continue;
        }

        // AI review checkpoint: this records model inspection, not independent test execution.
        if (decision.action === 'review') {
          const durationMs = Math.round(performance.now() - stepStart);
          const report = (decision.reviewReport || decision.summary || '').trim();
          const reviewPassed = decision.reviewPassed === true;
          if (!report || !reviewPassed) {
            agentHistory.push({
              step,
              action: 'review',
              target: 'acceptance-criteria-review',
              status: 'error',
              resultSummary: (report || 'レビュー報告が空です。').slice(0, 1200),
            });
            appendNarrative({
              phase: 'guard',
              step,
              target: '受け入れ条件レビュー',
              message: 'レビュー不合格。未達・未検証項目を解消するまで完了できません。',
            });
            pendingSteeringNote = 'reviewPassed が true ではありません。未達項目を修正し、未検証項目は実行可能な検証を行ってください。検証手段がない場合は、その制約とユーザー判断が必要な点を ask_user で確認してください。すべての必須条件が満たされた場合のみ reviewPassed=true で再レビューしてください。';
            continue;
          }
          agentHistory.push({
            step,
            action: 'review',
            target: 'acceptance-criteria-review',
            status: 'ok',
            resultSummary: report.slice(0, 1200),
          });
          appendNarrative({
            phase: 'result',
            step,
            target: '受け入れ条件レビュー',
            message: 'AIレビュー報告を記録しました。実行していないテストや動作確認は未検証として扱います。',
          });
          await persistAgentLogEntry({
            timestamp: new Date().toISOString(),
            event: 'PostToolUse',
            tool: 'AIReview',
            target: 'acceptance-criteria-review',
            status: 'ok',
            durationMs,
            kind: 'action',
            overview: stepOverview,
            note: decision.summary,
            detail: report,
          });
          pendingSteeringNote = 'レビュー報告を踏まえ、未達項目は修正してください。未検証項目は実行可能な検証手段がある場合のみ実行し、なければ未検証と明記してください。レビュー後に変更した場合は再度 review を実行してください。未達または重要な未検証が残る場合は完了宣言せず、制約をユーザーに説明してください。';
          continue;
        }

        // Handle interactive user question (ask_user)
        if (decision.action === 'ask_user') {
          const qText = decision.question || decision.summary || '方針の確認が必要です。';
          const qOptions = Array.isArray(decision.options) ? decision.options.filter(Boolean) : [];
          appendNarrative({
            phase: 'question',
            step,
            message: `判断に迷う点があるため質問しています: ${qText}`,
          });
          setAgentCurrentThought(`ユーザーへの確認待ち: ${qText}`);
          setPendingQuestion({
            thought: decision.thought,
            question: qText,
            options: qOptions,
          });

          const answer = await new Promise<string>((resolve) => {
            questionResolverRef.current = resolve;
          });

          if (agentAbortRef.current) {
            runStatusLabel = '質問待機中に停止（再開可能）';
            lastOutcomeNote = `質問「${qText}」の待機中に停止しました。`;
            setAgentSummary('質問の待機中に停止が指示されたため、ここまでの状態で完了しました。');
            break;
          }

          const durationMs = Math.round(performance.now() - stepStart);
          const answerSummary = answer || '任せる（標準方針で続行）';
          midRunChanges.push(`Step ${step} [質問と回答]: 「${qText}」→「${answerSummary}」`);
          appendNarrative({
            phase: 'answer',
            step,
            message: `ユーザーの回答「${answerSummary}」を受け取り、作業を再開します。`,
          });

          agentHistory.push({
            step,
            action: 'ask_user',
            target: qText.slice(0, 60),
            status: 'ok',
            resultSummary: `ユーザー回答: ${answerSummary}`,
          });
          await persistAgentLogEntry({
            timestamp: new Date().toISOString(),
            event: 'PostToolUse',
            tool: 'AskUser',
            target: qText.slice(0, 80),
            status: 'ok',
            durationMs,
            kind: 'ask_user',
            overview: stepOverview,
            note: `回答: ${answerSummary}`,
            detail: `【AIの質問】\n${qText}\n\n【判断理由】\n${decision.thought}\n\n【あなたの回答】\n${answerSummary}`,
          });
          pendingSteeringNote = `前の質問「${qText}」に対するユーザーの回答: ${answerSummary}`;
          recentSignatures = [];
          guardHitsWithoutWrite = 0;
          continue;
        }

        if (decision.action === 'finish') {
          const lastWriteStep = agentHistory.reduce(
            (last, item, index) => item.action === 'write_file' || item.action === 'delete_file' ? index : last,
            -1
          );
          const lastReviewStep = agentHistory.reduce(
            (last, item, index) => item.action === 'review' && item.status === 'ok' ? index : last,
            -1
          );
          if (lastReviewStep < 0 || lastWriteStep > lastReviewStep) {
            appendNarrative({
              phase: 'guard',
              step,
              message: '完了宣言を保留しました。変更後の受け入れ条件レビューがまだ記録されていません。',
            });
            agentHistory.push({
              step,
              action: 'finish',
              target: 'completion-gate',
              status: 'blocked',
              resultSummary: '変更後レビューがないため完了を拒否',
            });
            pendingSteeringNote = 'finish は拒否されました。必ず review アクションを実行し、受け入れ条件ごとの達成/未達/未検証と根拠を reviewReport に記載してください。';
            continue;
          }
          const durationMs = Math.round(performance.now() - stepStart);
          runStatusLabel = '完了';
          lastOutcomeNote = decision.summary || '目標を達成して完了しました。';
          setAgentFormation((prev) => ({
            phase: 'completed',
            phaseLabel: 'タスク完了・待機編成',
            orchestratorNote: decision.summary || '目標を達成して最小状態へ収束しました。',
            agents:
              prev?.agents.map((a) => ({ ...a, status: 'standby' as const })) || [],
          }));
          appendNarrative({
            phase: 'finish',
            step,
            message: `タスク完了: ${decision.summary}`,
          });
          await persistAgentLogEntry({
            timestamp: new Date().toISOString(),
            event: 'Stop',
            tool: 'Stop',
            target: trimmedGoal.slice(0, 48),
            status: 'ok',
            durationMs,
            kind: 'action',
            overview: stepOverview,
            note: decision.summary,
            detail: `${decision.thought}\n\n${decision.summary}`,
          });
          setAgentSummary(decision.summary || 'タスクを完了しました。');
          break;
        }

        // Prevent redundant duplicate read_file / list_files before executing
        const signature = `${decision.action}:${target}`;
        if (
          (decision.action === 'read_file' && decision.path && decision.path in readFilesCache && recentSignatures.includes(signature)) ||
          (decision.action === 'list_files' && agentHistory.some((h) => h.action === 'list_files'))
        ) {
          recentSignatures.push(signature);
          const skipMsg =
            decision.action === 'list_files'
              ? 'ファイル一覧はすでに最新を共有済みのためスキップし、即座に実装(write_file)または未読ファイルの読込へ進みます。'
              : `${target} はすでに読み込み済みのため再読込をスキップし、実装(write_file)へ進みます。`;
          appendNarrative({ phase: 'guard', step, target, message: skipMsg });
          agentHistory.push({
            step,
            action: decision.action,
            target,
            status: 'blocked',
            resultSummary: '重複操作をスキップ',
          });
          pendingSteeringNote = `${target} の再取得は不要です。次は必ず未読ファイルを読むか、write_file でファイルを新規作成・更新してください。`;
          if (recentSignatures.slice(-3).length === 3 && recentSignatures.slice(-3).every((s) => s === signature)) {
            recentSignatures = [];
            guardHitsWithoutWrite += 1;
            if (guardHitsWithoutWrite >= 2) {
              setPendingQuestion({
                thought: '同じ参照処理が繰り返されたため、次の作業方針を確認します。',
                question: '調査が重複しました。次にどのファイルを作成または更新して進めましょうか？',
                options: ['必要なファイルをすぐ新規作成して進める', 'この状態でいったん完了にする'],
              });
              const fallbackAnswer = await new Promise<string>((resolve) => {
                questionResolverRef.current = resolve;
              });
              if (agentAbortRef.current || fallbackAnswer.includes('完了')) {
                setAgentSummary('ユーザー確認により区切り完了としました。');
                break;
              }
              pendingSteeringNote = `ユーザー指示: ${fallbackAnswer}`;
              guardHitsWithoutWrite = 0;
            }
          }
          continue;
        }

        recentSignatures.push(signature);

        // Log intention BEFORE executing the action so user can judge whether to Pause
        appendNarrative({
          phase: 'plan',
          step,
          target,
          message: `Step ${String(step).padStart(2, '0')} 実行予定: ${stepOverview} — ${decision.thought}`,
        });

        let stepStatus: 'ok' | 'error' = 'ok';
        let resultSummary = decision.summary || '';
        let detailText = decision.thought || '';
        let beforeSnippet: string | undefined;
        let afterSnippet: string | undefined;

        const mappedTool =
          decision.action === 'list_files'
            ? 'Glob'
            : decision.action === 'read_file'
              ? 'Read'
              : decision.action === 'search_text'
                ? 'Grep'
                : decision.action === 'write_file'
                  ? 'Write'
                  : 'Delete';

        try {
          if (decision.action === 'list_files') {
            if (sourceType === 'local_folder' && localDirHandle) {
              availableFiles = await listProjectFilesInLocalDirectory(localDirHandle);
            } else {
              const listed = await callWorkspaceTool({ action: 'list_files' });
              availableFiles = (listed.files as string[]) || [];
            }
            resultSummary = `${availableFiles.length} 件のファイル一覧を取得`;
            detailText = `${decision.thought}\n\n取得ファイル（先頭30件）:\n${availableFiles.slice(0, 30).join('\n')}`;
          } else if (decision.action === 'read_file' && decision.path) {
            let content: string | null = null;
            if (sourceType === 'local_folder' && localDirHandle) {
              content = await readProjectFileFromLocalDirectory(localDirHandle, decision.path);
            } else {
              const readRes = await callWorkspaceTool({ action: 'read_file', filePath: decision.path });
              content = (readRes.content as string) ?? null;
            }
            if (content === null) {
              throw new Error(`ファイルが見つかりません: ${decision.path}`);
            }
            readFilesCache[decision.path] = content;
            const lineCount = content.split('\n').length;
            resultSummary = `${lineCount} 行を読み込み`;
            detailText = `${decision.thought}\n\n読込結果: ${decision.path} (${lineCount} 行 / ${content.length} 文字)\n---\n${content.slice(0, 1200)}${content.length > 1200 ? '\n...(以下省略)' : ''}`;
          } else if (decision.action === 'search_text' && decision.query) {
            let matches: Array<{ path: string; line: number; text: string }> = [];
            if (sourceType === 'local_folder' && localDirHandle) {
              matches = await searchProjectTextInLocalDirectory(localDirHandle, decision.query);
            } else {
              const sRes = await callWorkspaceTool({ action: 'search_text', query: decision.query });
              matches = (sRes.matches as Array<{ path: string; line: number; text: string }>) || [];
            }
            resultSummary =
              matches.length > 0
                ? `${matches.length} 件一致 (${matches.slice(0, 3).map((m) => `${m.path}:${m.line}`).join(', ')})`
                : '一致なし';
            detailText =
              matches.length > 0
                ? `${decision.thought}\n\n検索ヒット:\n${matches.map((m) => `${m.path}:${m.line} | ${m.text}`).join('\n')}`
                : `${decision.thought}\n\n「${decision.query}」に一致する行はありませんでした。`;
          } else if (decision.action === 'write_file' && decision.path) {
            const newContent = decision.content;
            if (typeof newContent !== 'string' || (newContent.trim().length === 0 && !decision.path.endsWith('.gitkeep'))) {
              pendingSteeringNote = `直前の write_file (${decision.path}) は content が空だったため拒否されました。必ず省略なしの完全なファイル全文を content に出力してください。`;
              throw new Error(`write_file (${decision.path}) の内容が空だったため 0KB 書き込みを防止しました。`);
            }
            let prev: string | null = null;
            let bytesWritten = new TextEncoder().encode(newContent).length;
            if (sourceType === 'local_folder' && localDirHandle) {
              const wr = await writeProjectFileToLocalDirectory(localDirHandle, decision.path, newContent);
              prev = wr.previousContent;
              bytesWritten = wr.bytesWritten;
            } else {
              const wr = await callWorkspaceTool({
                action: 'write_file',
                filePath: decision.path,
                content: newContent,
              });
              prev = (wr.previousContent as string | null) ?? null;
              if (typeof wr.bytesWritten === 'number') {
                bytesWritten = wr.bytesWritten;
              }
            }
            if (!(decision.path in beforeFiles)) {
              beforeFiles[decision.path] = prev;
            }
            afterFiles[decision.path] = newContent;
            readFilesCache[decision.path] = newContent;
            if (!availableFiles.includes(decision.path)) {
              availableFiles = [...availableFiles, decision.path].sort();
            }
            beforeSnippet = prev ?? '';
            afterSnippet = newContent;
            guardHitsWithoutWrite = 0;
            const lineCount = newContent.split('\n').length;
            resultSummary =
              prev === null
                ? `新規作成 (${lineCount} 行 / ${bytesWritten.toLocaleString()} bytes)`
                : `更新 (${lineCount} 行 / ${bytesWritten.toLocaleString()} bytes)`;
            detailText = `${decision.thought}\n\n${decision.summary}`;
          } else if (decision.action === 'delete_file' && decision.path) {
            let prev: string | null = null;
            if (sourceType === 'local_folder' && localDirHandle) {
              const del = await deleteProjectFileInLocalDirectory(localDirHandle, decision.path);
              prev = del.previousContent;
            } else {
              const del = await callWorkspaceTool({ action: 'delete_file', filePath: decision.path });
              prev = (del.previousContent as string | null) ?? null;
            }
            if (!(decision.path in beforeFiles)) {
              beforeFiles[decision.path] = prev;
            }
            afterFiles[decision.path] = '';
            delete readFilesCache[decision.path];
            availableFiles = availableFiles.filter((f) => f !== decision.path);
            beforeSnippet = prev ?? '';
            afterSnippet = '';
            guardHitsWithoutWrite = 0;
            resultSummary = 'ファイルを削除';
            detailText = `${decision.thought}\n\n削除対象: ${decision.path}`;
          } else {
            throw new Error(`必要なパラメータが不足しています (${decision.action})`);
          }
          consecutiveErrors = 0;
        } catch (toolErr) {
          stepStatus = 'error';
          consecutiveErrors += 1;
          resultSummary = toolErr instanceof Error ? toolErr.message : '操作エラー';
          detailText = `${decision.thought}\n\nエラー詳細: ${resultSummary}`;
        }

        const durationMs = Math.round(performance.now() - stepStart);
        agentHistory.push({
          step,
          action: decision.action,
          target,
          status: stepStatus,
          resultSummary,
        });

        appendNarrative({
          phase: stepStatus === 'error' ? 'error' : 'result',
          step,
          target,
          message:
            stepStatus === 'error'
              ? `Step ${String(step).padStart(2, '0')} エラー: ${target} の処理で失敗（${resultSummary}）`
              : `Step ${String(step).padStart(2, '0')} 完了: ${resultSummary}`,
        });

        await persistAgentLogEntry({
          timestamp: new Date().toISOString(),
          event: 'PostToolUse',
          tool: mappedTool,
          target,
          status: stepStatus,
          durationMs,
          kind: 'action',
          overview: stepOverview,
          note: stepStatus === 'error' ? resultSummary : decision.thought,
          detail: detailText,
          beforeSnippet,
          afterSnippet,
        });

        // In-flight LoopGuard check (resets recentSignatures after intervening!)
        const last3 = recentSignatures.slice(-3);
        const repeated3 = last3.length === 3 && last3.every((s) => s === last3[0]);
        if (consecutiveErrors >= 2 || repeated3) {
          const guardNote =
            consecutiveErrors >= 2
              ? '連続エラーを検知したため、別アプローチへ切り替えました（同じパスへの失敗試行を停止）'
              : '同じ操作の3連続反復を検知したため、重複操作を中断して次のファイル作成(write_file)へ切り替えました';
          appendNarrative({
            phase: 'guard',
            step,
            target: `${mappedTool}: ${target}`,
            message: `LoopGuard が介入しました: ${guardNote}`,
          });
          await persistAgentLogEntry({
            timestamp: new Date().toISOString(),
            event: 'PostToolUse',
            tool: 'LoopGuard',
            target: `${mappedTool}: ${target}`,
            status: 'blocked',
            durationMs: 0,
            kind: 'loop_guard',
            overview: '堂々巡りを検知して別ルートへ自動修正',
            note: guardNote,
            detail: guardNote,
          });
          pendingSteeringNote = `${guardNote}。${signature} は以後使用禁止です。必ず別のアプローチまたは write_file を選んでください。`;
          consecutiveErrors = 0;
          recentSignatures = [];
          guardHitsWithoutWrite += 1;
        }

        if (step === effectiveLimit) {
          runStatusLabel = 'ステップ上限到達（再開可能）';
          const limitMsg =
            maxSteps <= 0
              ? `安全上限（${effectiveLimit} ステップ）に到達したため一時区切りとしました。続きがあれば再度実行できます。`
              : `指定したステップ上限（${maxSteps}）に到達しました。続きは再度実行するか「完成まで一気に実行」をお選びください。`;
          lastOutcomeNote = limitMsg;
          setAgentSummary(limitMsg);
          appendNarrative({ phase: 'finish', step, message: limitMsg });
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gemini 自律実行中にエラーが発生しました。';
      runStatusLabel = 'エラー停止（引き継ぎログから再開可能）';
      lastOutcomeNote = msg;
      setAgentRunError(msg);
      appendNarrative({ phase: 'error', message: `実行エラー: ${msg}` });
    } finally {
      const handoffMd = buildHandoffMarkdown({
        initialGoal: trimmedGoal,
        statusLabel: runStatusLabel,
        midRunChanges,
        history: agentHistory,
        beforeFiles,
        afterFiles,
        lastNote: lastOutcomeNote || (agentHistory[agentHistory.length - 1]?.resultSummary ?? ''),
      });
      try {
        if (sourceType === 'local_folder' && localDirHandle) {
          await writeProjectFileToLocalDirectory(localDirHandle, '.claude/HANDOFF.md', handoffMd);
        } else {
          await callWorkspaceTool({
            action: 'write_file',
            filePath: '.claude/HANDOFF.md',
            content: handoffMd,
          });
        }
        setHandoffContent(handoffMd);
      } catch {
        // handoff save best-effort
      }

      const changedPaths = Object.keys(beforeFiles);
      if (changedPaths.length > 0) {
        const revId = `rev-${new Date().toISOString().replace(/[:.]/g, '-')}`;
        const snapshot: RevisionSnapshot = {
          revisionId: revId,
          timestamp: new Date().toISOString(),
          trigger: 'agent_run',
          summary: `Gemini 代行実行: ${trimmedGoal.slice(0, 50)}`,
          targetLabel:
            sourceType === 'local_folder' && localDirHandle
              ? localDirHandle.name
              : projectProfile?.label || managedProjectName || 'my-claude-project',
          changedPaths,
          beforeFiles,
          afterFiles,
        };
        try {
          if (sourceType === 'local_folder' && localDirHandle) {
            await saveRevisionSnapshotToLocalDirectory(localDirHandle, snapshot);
          } else {
            await callWorkspaceTool({ action: 'save_snapshot', snapshot });
          }
          setRevisions((prev) => [snapshot, ...prev]);
          setToast({
            type: 'success',
            message: `Gemini 代行実行で ${changedPaths.length} ファイルを更新し、ロールバック用履歴 ${revId} と引き継ぎログ (.claude/HANDOFF.md) を保存しました。`,
          });
        } catch {
          // snapshot save best-effort
        }
      }
      setPendingQuestion(null);
      questionResolverRef.current = null;
      setIsAgentRunning(false);
      setAgentCurrentThought(null);
    }
  }

  function syncPatternsIntoBlueprint(nextPatterns: PatternEntry[]) {
    setPatterns(nextPatterns);
    const jsonContent = JSON.stringify(nextPatterns, null, 2);
    setFiles((prev) =>
      prev.map((f) =>
        f.path === '.claude/patterns/patterns.json'
          ? {
              ...f,
              previousContent: f.previousContent ?? f.content,
              content: jsonContent,
              status: f.content === jsonContent ? f.status : 'modified',
            }
          : f
      )
    );
  }

  function applyProfileToFiles(profile: ProjectProfile) {
    let activePatterns = patterns;
    const existingPatternsRaw = profile.existingFilesContent['.claude/patterns/patterns.json'];
    if (existingPatternsRaw) {
      try {
        const parsed = JSON.parse(existingPatternsRaw) as PatternEntry[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          activePatterns = parsed;
          setPatterns(parsed);
        }
      } catch {
        // fallback to current patterns
      }
    }

    const baseFiles = buildStarterBlueprintFiles(
      activePatterns,
      profile.label,
      profile.existingFilesContent['CLAUDE.md']
    );

    const merged = baseFiles.map((bf) => {
      const existing = profile.existingFilesContent[bf.path];
      if (existing !== undefined) {
        return {
          ...bf,
          previousContent: existing,
          status: existing === bf.content ? ('unchanged' as const) : ('modified' as const),
        };
      }
      return { ...bf, previousContent: '' };
    });

    // Preserve any other existing .claude agents/skills already in the target project
    for (const [extPath, extContent] of Object.entries(profile.existingFilesContent)) {
      if (
        (extPath.startsWith('.claude/agents/') || extPath.startsWith('.claude/skills/')) &&
        !merged.some((m) => m.path === extPath)
      ) {
        merged.push({
          path: extPath,
          category: extPath.includes('/agents/') ? 'agent' : 'skill',
          content: extContent,
          previousContent: extContent,
          status: 'existing',
          summary: '対象プロジェクトに既存の設定ファイル',
        });
      }
    }

    setFiles(merged);
    if (profile.existingFilesContent['.claude/HANDOFF.md']) {
      setHandoffContent(profile.existingFilesContent['.claude/HANDOFF.md']);
    }
    if (profile.existingFilesContent['.claude/logs/actions.jsonl']) {
      const parsedLogs = profile.existingFilesContent['.claude/logs/actions.jsonl']
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .flatMap((line) => {
          try {
            return [JSON.parse(line) as ActionLogEntry];
          } catch {
            return [];
          }
        });
      if (parsedLogs.length > 0) setLogs(parsedLogs);
    }
  }

  async function handleInspectLocalFolder() {
    setInspectError(null);
    setIsInspecting(true);
    try {
      const handle = await pickLocalDirectory();
      setLocalDirHandle(handle);
      const scanned = await scanLocalDirectory(handle);

      const res = await fetch('/api/project/inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceType: 'local_folder',
          target: handle.name,
          scannedData: scanned,
        }),
      });
      const data = await safeParseJsonResponse<{ profile?: ProjectProfile; error?: string }>(
        res,
        'ローカルフォルダの解析に失敗しました。'
      );
      if (!res.ok || !data.profile) {
        throw new Error(data.error || 'ローカルフォルダの解析に失敗しました。');
      }

      setProjectProfile(data.profile);
      applyProfileToFiles(data.profile);

      // Load existing .claude/history manifests if present in local directory
      const existingHistoryEntries: RevisionSnapshot[] = [];
      for (const [k, v] of Object.entries(scanned.existingFilesContent)) {
        if (k.startsWith('.claude/history/') && k.endsWith('/manifest.json')) {
          try {
            existingHistoryEntries.push(JSON.parse(v) as RevisionSnapshot);
          } catch {
            // ignore
          }
        }
      }
      if (existingHistoryEntries.length > 0) {
        setRevisions(existingHistoryEntries.sort((a, b) => b.timestamp.localeCompare(a.timestamp)));
      }

      setToast({ type: 'success', message: `ローカルフォルダ「${handle.name}」の事前解析が完了しました。` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'フォルダ選択がキャンセルされたか権限がありません。';
      const friendly = msg.includes('Cross origin') || msg.includes('SecurityError') || msg.includes('showDirectoryPicker')
        ? `${msg}（プレビューのiframe制限によりフォルダピッカーが開けない場合は「GitHub リポジトリ」または「サーバーパス指定」をご利用ください）`
        : msg;
      setInspectError(friendly);
    } finally {
      setIsInspecting(false);
    }
  }

  async function handleInspectProject() {
    setInspectError(null);
    setIsInspecting(true);
    try {
      const target =
        sourceType === 'github'
          ? githubInput
          : sourceType === 'server_path'
            ? serverPathInput
            : managedProjectName.trim() || 'my-claude-project';

      const res = await fetch('/api/project/inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceType, target }),
      });
      const data = await safeParseJsonResponse<{
        profile?: ProjectProfile;
        history?: RevisionSnapshot[];
        error?: string;
      }>(res, 'プロジェクト解析に失敗しました。');
      if (!res.ok || !data.profile) {
        throw new Error(data.error || 'プロジェクト解析に失敗しました。');
      }
      setProjectProfile(data.profile);
      applyProfileToFiles(data.profile);
      if (data.history && data.history.length > 0) {
        setRevisions(data.history);
      }
      setToast({ type: 'success', message: `「${data.profile.label}」の初期解析が完了しました。` });
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : '解析エラーが発生しました。');
    } finally {
      setIsInspecting(false);
    }
  }

  async function handleOrchestrate() {
    if (!goal.trim()) return;
    setOrchestrateError(null);
    setIsOrchestrating(true);
    try {
      const res = await fetch('/api/orchestrate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          goal,
          projectProfile,
          patterns,
          currentFiles: files,
        }),
      });
      const data = await safeParseJsonResponse<OrchestrationResult & { error?: string }>(
        res,
        '最適構成の設計に失敗しました。'
      );
      if (!res.ok || !data.files) {
        throw new Error(data.error || '最適構成の設計に失敗しました。');
      }

      setOrchestrationResult(data);
      setFiles((prev) => {
        const nextMap = new Map<string, BlueprintFile>();
        for (const f of prev) nextMap.set(f.path, f);

        for (const gen of data.files) {
          const existing = nextMap.get(gen.path);
          if (existing) {
            nextMap.set(gen.path, {
              ...existing,
              previousContent: existing.previousContent ?? existing.content,
              content: gen.content,
              summary: gen.summary || existing.summary,
              status: existing.content === gen.content ? existing.status : 'modified',
            });
          } else {
            nextMap.set(gen.path, {
              path: gen.path,
              category: gen.category,
              content: gen.content,
              previousContent: '',
              status: 'added',
              summary: gen.summary,
            });
          }
        }
        return Array.from(nextMap.values());
      });

      if (data.files[0]) {
        setSelectedFilePath(data.files[0].path);
      }
      setToast({
        type: 'success',
        message: `パターン「${data.matchedPatternName}」をもとに最小構成を設計しました。「対象へ自動配置」で書き込めます。`,
      });
    } catch (err) {
      setOrchestrateError(err instanceof Error ? err.message : '構成生成に失敗しました。');
    } finally {
      setIsOrchestrating(false);
    }
  }

  async function deployFiles(
    targetFiles: BlueprintFile[],
    trigger: RevisionSnapshot['trigger'],
    summary: string
  ) {
    setIsDeploying(true);
    try {
      let snapshot: RevisionSnapshot;

      if (sourceType === 'local_folder' && localDirHandle) {
        snapshot = await deployFilesToLocalDirectory(localDirHandle, targetFiles, trigger, summary);
      } else {
        const effectiveSource = sourceType === 'local_folder' ? 'managed' : sourceType;
        const res = await fetch('/api/project/deploy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            workspaceId: projectProfile?.id || 'managed-sandbox',
            sourceType: effectiveSource,
            customPath: serverPathInput || undefined,
            files: targetFiles,
            trigger,
            summary,
            targetLabel: projectProfile?.label || '管理ワークスペース',
          }),
        });
        const data = await safeParseJsonResponse<{
          snapshot?: RevisionSnapshot;
          deployedPath?: string;
          error?: string;
        }>(res, '自動配置に失敗しました。');
        if (!res.ok || !data.snapshot) {
          throw new Error(data.error || '自動配置に失敗しました。');
        }
        snapshot = data.snapshot;
      }

      setRevisions((prev) => [snapshot, ...prev]);
      setFiles((prev) =>
        prev.map((f) => ({
          ...f,
          previousContent: f.content,
          status: 'unchanged',
        }))
      );
      setToast({
        type: 'success',
        message: `履歴 ${snapshot.revisionId} を保存し、${targetFiles.length} ファイルを自動配置しました。`,
      });
    } catch (err) {
      setToast({
        type: 'error',
        message: err instanceof Error ? err.message : '自動配置中にエラーが発生しました。',
      });
    } finally {
      setIsDeploying(false);
    }
  }

  async function handleAnalyzeLogs() {
    setAnalyzeError(null);
    setIsAnalyzing(true);
    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          goal,
          logs,
          patterns,
          currentFiles: files,
        }),
      });
      const data = await safeParseJsonResponse<ImprovementReport & { error?: string }>(
        res,
        '行動ログの解析に失敗しました。'
      );
      if (!res.ok || !data.patternPatch) {
        throw new Error(data.error || '行動ログの解析に失敗しました。');
      }
      setImprovementReport(data);
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : '行動ログの解析に失敗しました。');
    } finally {
      setIsAnalyzing(false);
    }
  }

  async function handleApplyImprovements() {
    if (!improvementReport) return;
    setIsApplyingImprovements(true);
    try {
      const incoming = improvementReport.patternPatch.pattern;
      const nextPatterns = [...patterns];
      const existingIdx = nextPatterns.findIndex((p) => p.id === incoming.id);
      if (existingIdx >= 0) {
        nextPatterns[existingIdx] = incoming;
      } else {
        nextPatterns.unshift(incoming);
      }

      const patternsJsonStr = JSON.stringify(nextPatterns, null, 2);
      const updatedFiles = files.map((f) => {
        if (f.path === '.claude/patterns/patterns.json') {
          return { ...f, previousContent: f.content, content: patternsJsonStr, status: 'modified' as const };
        }
        const patch = improvementReport.filePatches.find((p) => p.path === f.path);
        if (patch) {
          return { ...f, previousContent: f.content, content: patch.content, status: 'modified' as const };
        }
        return f;
      });

      for (const patch of improvementReport.filePatches) {
        if (!updatedFiles.some((f) => f.path === patch.path)) {
          updatedFiles.push({
            path: patch.path,
            category: patch.path.includes('SKILL.md') ? 'skill' : 'claude_md',
            content: patch.content,
            previousContent: '',
            status: 'added',
            summary: patch.reason,
          });
        }
      }

      setPatterns(nextPatterns);
      setFiles(updatedFiles);

      await deployFiles(
        updatedFiles,
        'self_improve',
        `自己改善パッチ適用: ${improvementReport.summary.slice(0, 60)}`
      );
      setActiveView('history');
    } finally {
      setIsApplyingImprovements(false);
    }
  }

  async function handleRollback(snapshot: RevisionSnapshot) {
    setIsRollingBack(true);
    try {
      let rollbackRecord: RevisionSnapshot;

      if (sourceType === 'local_folder' && localDirHandle) {
        rollbackRecord = await rollbackLocalDirectory(localDirHandle, snapshot);
      } else {
        const effectiveSource = sourceType === 'local_folder' ? 'managed' : sourceType;
        const res = await fetch('/api/project/rollback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            workspaceId: projectProfile?.id || 'managed-sandbox',
            sourceType: effectiveSource,
            customPath: serverPathInput || undefined,
            snapshot,
          }),
        });
        const data = await safeParseJsonResponse<{ rollbackRecord?: RevisionSnapshot; error?: string }>(
          res,
          'ロールバックに失敗しました。'
        );
        if (!res.ok || !data.rollbackRecord) {
          throw new Error(data.error || 'ロールバックに失敗しました。');
        }
        rollbackRecord = data.rollbackRecord;
      }

      // Restore client blueprintFiles state to match snapshot.beforeFiles
      setFiles((prev) => {
        const next: BlueprintFile[] = [];
        for (const f of prev) {
          if (snapshot.changedPaths.includes(f.path)) {
            const reverted = snapshot.beforeFiles[f.path];
            if (reverted === null || reverted === undefined) {
              continue; // file did not exist prior to this revision
            }
            next.push({
              ...f,
              previousContent: reverted,
              content: reverted,
              status: 'unchanged',
            });
          } else {
            next.push(f);
          }
        }
        return next;
      });

      const revertedPatternsFile = snapshot.beforeFiles['.claude/patterns/patterns.json'];
      if (revertedPatternsFile) {
        try {
          const parsed = JSON.parse(revertedPatternsFile) as PatternEntry[];
          if (Array.isArray(parsed)) setPatterns(parsed);
        } catch {
          // ignore
        }
      }

      setRevisions((prev) => [rollbackRecord, ...prev]);
      setToast({
        type: 'success',
        message: `世代 ${snapshot.revisionId} の変更前状態へロールバックしました。`,
      });
    } catch (err) {
      setToast({
        type: 'error',
        message: err instanceof Error ? err.message : 'ロールバック処理に失敗しました。',
      });
    } finally {
      setIsRollingBack(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 dark:bg-[#0B1120] dark:text-slate-100">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#0B1120]/95 backdrop-blur-sm">
        <div className="max-w-[1440px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <div className="flex items-center gap-3 min-w-0 shrink-0">
            <a
              href="#top"
              onClick={(e) => {
                e.preventDefault();
                setActiveView('studio');
              }}
              className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 font-display whitespace-nowrap"
            >
              Attractor Studio
            </a>
            <div
              title={`Platform: ${__BUILD_INFO__.platform}\nBranch: ${__BUILD_INFO__.branch}\nCommit: ${__BUILD_INFO__.commit}\nBuild ID: ${__BUILD_INFO__.buildId}\nBuilt at: ${__BUILD_INFO__.builtAt}`}
              className="hidden sm:flex flex-col gap-0.5 border-l border-slate-200 dark:border-slate-700 pl-3 text-[10px] leading-tight font-mono text-slate-500 dark:text-slate-400 min-w-0"
            >
              <span className="max-w-44 truncate">
                {__BUILD_INFO__.branch} · {__BUILD_INFO__.commit.slice(0, 7)}
              </span>
              <span>
                {new Date(__BUILD_INFO__.builtAt).toLocaleString('ja-JP', {
                  timeZone: 'Asia/Tokyo',
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                  hour12: false,
                })} JST
              </span>
            </div>
          </div>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
            {(
              [
                { id: 'studio', label: '構成スタジオ' },
                { id: 'improve', label: 'ライブ監視・改善' },
                { id: 'patterns', label: 'パターン記憶庫' },
                { id: 'history', label: '更新履歴' },
                { id: 'clis', label: 'AI CLI' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveView(item.id)}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                  activeView === item.id
                    ? 'border-sky-500 text-slate-900 dark:text-slate-100'
                    : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() =>
                deployFiles(
                  files,
                  goal.trim() ? 'goal_update' : 'initial_setup',
                  goal.trim() ? `目標セットアップ自動配置: ${goal.slice(0, 50)}` : '初期3役割スターター構成の自動配置'
                )
              }
              disabled={isDeploying}
              className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 flex items-center gap-2"
            >
              {isDeploying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UploadCloud className="w-3.5 h-3.5" />}
              対象へ自動配置
            </button>
          </div>
        </div>
      </header>

      {/* Mobile View Switcher */}
      <div className="md:hidden border-b border-slate-200 dark:border-slate-800 px-4 py-2 flex items-center gap-2 overflow-x-auto bg-white dark:bg-[#111827]">
        {(
          [
            { id: 'studio', label: '構成スタジオ' },
            { id: 'improve', label: 'ライブ監視・改善' },
            { id: 'patterns', label: 'パターン記憶庫' },
            { id: 'history', label: '更新履歴' },
                { id: 'clis', label: 'AI CLI' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setActiveView(item.id)}
            className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 ${
              activeView === item.id
                ? 'bg-sky-600 text-white'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Toast Notification */}
      {toast && (
        <div className="max-w-[1440px] w-full mx-auto px-6 pt-4">
          <div
            className={`px-4 py-3 rounded-lg border text-sm flex items-center justify-between gap-3 ${
              toast.type === 'success'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
            }`}
          >
            <div className="flex items-center gap-2.5">
              {toast.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{toast.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="text-xs underline opacity-80 hover:opacity-100 shrink-0"
            >
              閉じる
            </button>
          </div>
        </div>
      )}

      {/* Workspace Body: Sidebar + Main Content */}
      <div className="flex-1 max-w-[1440px] w-full mx-auto px-6 py-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Sidebar */}
        <aside className="lg:col-span-3 border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#111827] overflow-hidden">
          <div className="px-4 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <FolderGit2 className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
              <span className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                {projectProfile ? projectProfile.label : '未接続（標準テンプレート）'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              aria-label="テーマ切替"
              className="p-1.5 rounded-md text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>

          <div className="p-3">
            <div className="px-2 py-1 text-xs font-medium text-slate-500 dark:text-slate-400 flex items-center justify-between">
              <span>自動配置ファイル構成</span>
              <span className="font-mono tabular-nums">{files.length}</span>
            </div>
            <ul className="mt-1 space-y-0.5 max-h-[380px] overflow-auto">
              {files.map((file) => {
                const isSelected = file.path === selectedFile?.path && activeView === 'studio';
                return (
                  <li key={file.path}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedFilePath(file.path);
                        setActiveView('studio');
                      }}
                      className={`w-full text-left px-2.5 py-2 rounded-lg text-xs transition-colors flex items-center justify-between gap-2 ${
                        isSelected
                          ? 'bg-sky-500/10 text-sky-700 dark:text-sky-300 font-medium'
                          : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/60'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <FileCode2 className="w-3.5 h-3.5 shrink-0 opacity-70" />
                        <span className="font-mono truncate">{file.path}</span>
                      </span>
                      <span
                        className={`text-[11px] shrink-0 ${
                          file.status === 'added'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : file.status === 'modified'
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-slate-400'
                        }`}
                      >
                        {file.status === 'added' ? '新規' : file.status === 'modified' ? '更新' : '済'}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          {/* 3-Role Baseline Architecture Summary */}
          <div className="px-4 py-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5 text-xs">
            <div className="font-medium text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
              初期3役割ベースライン
            </div>
            <div className="space-y-1.5 text-slate-600 dark:text-slate-400 leading-relaxed">
              <div>1. オーケストレーター: 目標とパターン照合から最小構成を設計</div>
              <div>2. Hooks行動記録係: ゼロコストで JSONL へ自動記録</div>
              <div>3. 分析係: 無駄手数を削り記憶庫とスキルを自己改善</div>
            </div>
            <button
              type="button"
              onClick={() => setActiveView('history')}
              className="w-full mt-1 pt-2 border-t border-slate-200 dark:border-slate-800 text-left text-slate-600 dark:text-slate-400 hover:text-sky-600 dark:hover:text-sky-400 flex items-center justify-between transition-colors"
            >
              <span className="flex items-center gap-1.5">
                <History className="w-3.5 h-3.5" />
                スナップショット履歴
              </span>
              <span className="font-mono tabular-nums">{revisions.length} 世代</span>
            </button>
          </div>
        </aside>

        {/* Main Viewport */}
        <main className="lg:col-span-9 min-w-0">
          {activeView === 'studio' && (
            <StudioView
              sourceType={sourceType}
              onChangeSourceType={setSourceType}
              managedProjectName={managedProjectName}
              onChangeManagedProjectName={setManagedProjectName}
              githubInput={githubInput}
              onChangeGithubInput={setGithubInput}
              serverPathInput={serverPathInput}
              onChangeServerPathInput={setServerPathInput}
              localFolderName={localDirHandle?.name ?? null}
              fsSupported={isFileSystemAccessSupported()}
              isInIframe={isRunningInIframe()}
              onInspectLocalFolder={handleInspectLocalFolder}
              onInspectProject={handleInspectProject}
              isInspecting={isInspecting}
              inspectError={inspectError}
              projectProfile={projectProfile}
              goal={goal}
              onChangeGoal={setGoal}
              onOrchestrate={handleOrchestrate}
              isOrchestrating={isOrchestrating}
              orchestrateError={orchestrateError}
              orchestrationResult={orchestrationResult}
              selectedFile={selectedFile}
              onUpdateFileContent={(filePath, content) =>
                setFiles((prev) =>
                  prev.map((f) =>
                    f.path === filePath
                      ? {
                          ...f,
                          previousContent: f.previousContent ?? f.content,
                          content,
                          status: 'modified',
                        }
                      : f
                  )
                )
              }
              onDeploy={() =>
                deployFiles(
                  files,
                  goal.trim() ? 'goal_update' : 'initial_setup',
                  goal.trim() ? `目標セットアップ自動配置: ${goal.slice(0, 50)}` : '初期3役割スターター構成の自動配置'
                )
              }
              isDeploying={isDeploying}
              hasPendingChanges={hasPendingChanges}
              syncCommand={syncCommand}
            />
          )}

          {activeView === 'improve' && (
            <ImproveView
              goal={goal}
              logs={logs}
              onChangeLogs={setLogs}
              onAnalyzeLogs={handleAnalyzeLogs}
              isAnalyzing={isAnalyzing}
              analyzeError={analyzeError}
              report={improvementReport}
              currentFiles={files}
              onApplyImprovements={handleApplyImprovements}
              isApplying={isApplyingImprovements}
              projectHasLogs={projectHasLogs}
              onLoadProjectLogs={() => {
                const raw = projectProfile?.existingFilesContent?.['.claude/logs/actions.jsonl'];
                if (!raw) return;
                const parsed = raw
                  .split('\n')
                  .map((l) => l.trim())
                  .filter(Boolean)
                  .flatMap((line) => {
                    try {
                      return [JSON.parse(line) as ActionLogEntry];
                    } catch {
                      return [];
                    }
                  });
                if (parsed.length > 0) {
                  setLogs(parsed);
                  setToast({ type: 'success', message: `${parsed.length} 件のプロジェクトログを読み込みました。` });
                }
              }}
              livePolling={livePolling}
              onToggleLivePolling={setLivePolling}
              directive={directive}
              onUpdateDirective={handleUpdateDirective}
              isSavingDirective={isSavingDirective}
              targetLabel={
                sourceType === 'local_folder' && localDirHandle
                  ? `ローカル: ${localDirHandle.name}`
                  : projectProfile?.label || managedProjectName || '管理ワークスペース'
              }
              isLocalConnected={Boolean(sourceType === 'local_folder' && localDirHandle)}
              isAgentRunning={isAgentRunning}
              agentCurrentThought={agentCurrentThought}
              agentSummary={agentSummary}
              agentRunError={agentRunError}
              narrativeLogs={narrativeLogs}
              pendingQuestion={pendingQuestion}
              agentFormation={agentFormation}
              onChangeAgentFormation={setAgentFormation}
              handoffContent={handoffContent}
              onAnswerQuestion={handleAnswerAgentQuestion}
              onRunGeminiAgent={handleRunGeminiAgent}
              onStopGeminiAgent={handleStopGeminiAgent}
            />
          )}

          {activeView === 'patterns' && (
            <PatternsView
              patterns={patterns}
              onAddPattern={(p) => {
                syncPatternsIntoBlueprint([p, ...patterns]);
                setToast({ type: 'success', message: `パターン「${p.name}」を記憶庫に追加しました。` });
              }}
              onDeletePattern={(id) => {
                syncPatternsIntoBlueprint(patterns.filter((p) => p.id !== id));
                setToast({ type: 'success', message: `パターン ${id} を削除しました。` });
              }}
              onResetPatterns={() => {
                syncPatternsIntoBlueprint(INITIAL_PATTERNS);
                setToast({ type: 'success', message: 'パターン記憶庫を初期テンプレートへリセットしました。' });
              }}
            />
          )}

          {activeView === 'history' && (
            <HistoryView
              revisions={revisions}
              onRollback={handleRollback}
              isRollingBack={isRollingBack}
            />
          )}

          {activeView === 'clis' && (
            <CliRunnerView defaultCwd={sourceType === 'server_path' ? serverPathInput : ''} />
          )}
        </main>
      </div>
    </div>
  );
}

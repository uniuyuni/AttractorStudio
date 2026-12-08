export type WorkspaceView = 'studio' | 'improve' | 'patterns' | 'history' | 'clis';

export type ProjectSourceType = 'managed' | 'local_folder' | 'github' | 'server_path';

export type BlueprintFileCategory =
  | 'claude_md'
  | 'agent'
  | 'skill'
  | 'hook'
  | 'mcp'
  | 'pattern'
  | 'log';

export type BlueprintFileStatus = 'added' | 'modified' | 'unchanged' | 'existing';

export interface BlueprintFile {
  path: string;
  category: BlueprintFileCategory;
  content: string;
  previousContent?: string | null;
  status: BlueprintFileStatus;
  summary: string;
}

export interface PatternEntry {
  id: string;
  name: string;
  domain: string;
  triggers: string[];
  recommendedAgents: string[];
  recommendedSkills: string[];
  minimalSteps: number;
  successCount: number;
  avgSteps: number;
  lastUpdated: string;
  strategySummary: string;
}

export interface ActionLogEntry {
  timestamp: string;
  event: 'PreToolUse' | 'PostToolUse' | 'Stop' | 'SubagentStop';
  tool: string;
  target: string;
  status: 'ok' | 'error' | 'blocked';
  durationMs: number;
  note?: string;
  overview?: string;
  detail?: string;
  beforeSnippet?: string;
  afterSnippet?: string;
  kind?: 'action' | 'loop_guard' | 'user_steer' | 'ask_user' | 'meeting';
}

export interface ControlDirective {
  state: 'running' | 'paused';
  instruction: string;
  consumed: boolean;
  updatedAt: string;
}

export interface ExistingClaudeSetup {
  hasClaudeMd: boolean;
  hasSettings: boolean;
  hasMcp: boolean;
  existingAgents: string[];
  existingSkills: string[];
}

export interface ProjectProfile {
  id: string;
  sourceType: ProjectSourceType;
  label: string;
  location: string;
  primaryStack: string[];
  keyFiles: string[];
  existingClaudeSetup: ExistingClaudeSetup;
  existingFilesContent: Record<string, string>;
  analysisSummary: string;
  improvementOpportunities: string[];
  analyzedAt: string;
}

export interface OrchestrationResult {
  matchedPatternId: string | null;
  matchedPatternName: string;
  rationale: string;
  estimatedSteps: number;
  files: Array<{
    path: string;
    category: BlueprintFileCategory;
    content: string;
    summary: string;
  }>;
}

export interface ImprovementBottleneck {
  stepIndex: number;
  tool: string;
  issue: string;
  fix: string;
}

export interface ImprovementReport {
  totalSteps: number;
  wastedSteps: number;
  estimatedMinimalSteps: number;
  summary: string;
  bottlenecks: ImprovementBottleneck[];
  patternPatch: {
    action: 'update' | 'create';
    pattern: PatternEntry;
  };
  filePatches: Array<{
    path: string;
    reason: string;
    content: string;
  }>;
}

export interface RevisionSnapshot {
  revisionId: string;
  timestamp: string;
  trigger: 'initial_setup' | 'goal_update' | 'self_improve' | 'rollback' | 'manual_edit' | 'agent_run';
  summary: string;
  targetLabel: string;
  changedPaths: string[];
  beforeFiles: Record<string, string | null>;
  afterFiles: Record<string, string>;
}

export type AgentPhase = 'planning' | 'meeting' | 'implementing' | 'reviewing' | 'completed';

export interface ActiveAgentNode {
  id: string;
  name: string;
  role: string;
  status: 'active' | 'speaking' | 'working' | 'standby';
  currentTask: string;
  speech?: string;
}

export interface AgentFormationState {
  phase: AgentPhase;
  phaseLabel: string;
  orchestratorNote: string;
  agents: ActiveAgentNode[];
}

export type AgentActionType =
  | 'group_meeting'
  | 'list_files'
  | 'read_file'
  | 'search_text'
  | 'write_file'
  | 'delete_file'
  | 'ask_user'
  | 'review'
  | 'finish';

export interface AgentStepDecision {
  thought: string;
  overview: string;
  action: AgentActionType;
  path?: string;
  query?: string;
  content?: string;
  question?: string;
  options?: string[];
  formation: AgentFormationState;
  summary: string;
  reviewReport?: string;
  reviewPassed?: boolean;
}

export interface AgentStepHistoryItem {
  step: number;
  action: AgentActionType;
  target: string;
  status: 'ok' | 'error' | 'blocked';
  resultSummary: string;
}

export interface PendingAgentQuestion {
  thought: string;
  question: string;
  options: string[];
}

export interface NarrativeLogItem {
  id: string;
  timestamp: string;
  step?: number;
  phase: 'plan' | 'result' | 'question' | 'answer' | 'guard' | 'steer' | 'finish' | 'error' | 'meeting';
  message: string;
  target?: string;
}




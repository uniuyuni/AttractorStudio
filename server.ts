import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { GoogleGenAI, Type } from '@google/genai';
import { detectInstalledClis, streamCliExecution, validateWorkingDirectory } from './src/server/cliRuntime.ts';
import { createServer as createViteServer } from 'vite';
import type {
  ActionLogEntry,
  AgentStepDecision,
  AgentStepHistoryItem,
  BlueprintFile,
  ControlDirective,
  ImprovementReport,
  OrchestrationResult,
  PatternEntry,
  ProjectProfile,
  RevisionSnapshot,
} from './src/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';

function isLoopbackCliRequest(req: express.Request): boolean {
  const remote = req.socket.remoteAddress || '';
  const isLoopbackAddress = remote === '::1' || remote === '127.0.0.1' ||
    remote.startsWith('127.') || remote.startsWith('::ffff:127.');
  if (!isLoopbackAddress) return false;

  const isLocalHost = (value: string) => {
    try {
      const hostname = new URL(value.includes('://') ? value : `http://${value}`).hostname;
      return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1';
    } catch {
      return false;
    }
  };

  const origin = req.get('origin');
  const host = req.get('host') || '';
  return isLocalHost(host) && (!origin || isLocalHost(origin));
}
const WORKSPACE_ROOT = path.resolve('/tmp/attractor-workspaces');

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY が設定されていません。Settings > Secrets パネルで API キーを確認してください。');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isRetryableGeminiError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number })?.status;
  return (
    err instanceof SyntaxError ||
    status === 503 ||
    status === 429 ||
    status === 500 ||
    raw.includes('503') ||
    raw.includes('UNAVAILABLE') ||
    raw.includes('high demand') ||
    raw.includes('RESOURCE_EXHAUSTED') ||
    raw.includes('ECONNRESET') ||
    raw.includes('ETIMEDOUT') ||
    raw.includes('Unterminated string') ||
    raw.includes('JSON')
  );
}

function formatGeminiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('503') || raw.includes('UNAVAILABLE') || raw.includes('high demand')) {
    return {
      status: 503,
      message: '現在 AI モデルへのアクセスが集中しており一時的に利用できません（503）。数秒おいてから再試行してください。',
    };
  }
  if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED')) {
    return {
      status: 429,
      message: 'API のリクエスト上限に達しました（429）。少し時間を置いて再試行するか、Settings > Secrets パネルのキー設定をご確認ください。',
    };
  }
  if (raw.includes('API_KEY_INVALID') || raw.includes('PERMISSION_DENIED') || raw.includes('403')) {
    return {
      status: 403,
      message: 'Gemini API キーが無効または権限がありません。Settings > Secrets パネルで API キーをご確認ください。',
    };
  }
  return {
    status: 500,
    message: raw || 'AI 生成処理中に予期しないエラーが発生しました。',
  };
}

async function generateStructuredJson<T>(contents: string, responseSchema: Record<string, unknown>): Promise<T> {
  const ai = getAiClient();
  const modelPlan = [
    { model: 'gemini-4-hydrogen', delayMs: 0 },
    { model: 'gemini-4-hydrogen', delayMs: 800 },
    { model: 'gemini-4-hydrogen', delayMs: 1800 },
    { model: 'gemini-3.1-flash-lite', delayMs: 500 },
    { model: 'gemini-3.1-flash-lite', delayMs: 1400 },
  ];

  let lastErr: unknown;
  for (const step of modelPlan) {
    if (step.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, step.delayMs));
    }
    try {
      const response = await ai.models.generateContent({
        model: step.model,
        contents,
        config: {
          temperature: 0.4,
          maxOutputTokens: 8192,
          responseMimeType: 'application/json',
          responseSchema,
        },
      });
      return JSON.parse((response.text || '{}').trim()) as T;
    } catch (err) {
      lastErr = err;
      if (!isRetryableGeminiError(err)) {
        throw err;
      }
    }
  }
  throw lastErr;
}

function safeResolveWithin(baseDir: string, relPath: string): string {
  const cleanRel = relPath.replace(/^\/+/, '');
  const resolvedBase = fs.realpathSync(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, cleanRel);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error(`不正な相対パスが指定されました: ${relPath}`);
  }

  let existingAncestor = resolvedTarget;
  while (!fs.existsSync(existingAncestor)) {
    const parent = path.dirname(existingAncestor);
    if (parent === existingAncestor) break;
    existingAncestor = parent;
  }
  const realAncestor = fs.realpathSync(existingAncestor);
  if (realAncestor !== resolvedBase && !realAncestor.startsWith(resolvedBase + path.sep)) {
    throw new Error(`シンボリックリンク経由でワークスペース外へアクセスできません: ${relPath}`);
  }
  if (fs.existsSync(resolvedTarget) && fs.lstatSync(resolvedTarget).isSymbolicLink()) {
    throw new Error(`シンボリックリンクへの直接操作は許可されていません: ${relPath}`);
  }
  return resolvedTarget;
}

function writeFileAtomically(targetPath: string, content: string): number {
  const directory = path.dirname(targetPath);
  fs.mkdirSync(directory, { recursive: true });
  const existingStat = fs.existsSync(targetPath) ? fs.lstatSync(targetPath) : null;
  if (existingStat?.isSymbolicLink()) {
    throw new Error(`シンボリックリンクへの書き込みは許可されていません: ${targetPath}`);
  }
  const mode = existingStat?.mode ? existingStat.mode & 0o777 : 0o644;
  const tempPath = path.join(directory, `.${path.basename(targetPath)}.${process.pid}.${randomUUID()}.tmp`);
  let descriptor: number | null = null;

  try {
    descriptor = fs.openSync(tempPath, 'wx', mode);
    fs.writeFileSync(descriptor, content, 'utf8');
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = null;
    fs.renameSync(tempPath, targetPath);

    const expectedBytes = Buffer.byteLength(content, 'utf8');
    const actualBytes = fs.statSync(targetPath).size;
    if (actualBytes !== expectedBytes) {
      throw new Error(`原子的書き込み後のサイズ検証に失敗しました (expected=${expectedBytes}, actual=${actualBytes}): ${targetPath}`);
    }
    return actualBytes;
  } catch (error) {
    if (descriptor !== null) {
      try { fs.closeSync(descriptor); } catch { /* best-effort close */ }
    }
    try { if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath); } catch { /* best-effort cleanup */ }
    throw error;
  }
}

function parseGitHubRepo(input: string): { owner: string; repo: string } {
  const trimmed = input.trim().replace(/\.git$/, '').replace(/\/+$/, '');
  const urlMatch = trimmed.match(/github\.com\/([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)/);
  if (urlMatch) {
    return { owner: urlMatch[1], repo: urlMatch[2] };
  }
  const shortMatch = trimmed.match(/^([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)$/);
  if (shortMatch) {
    return { owner: shortMatch[1], repo: shortMatch[2] };
  }
  throw new Error('GitHub リポジトリは "owner/repo" または "https://github.com/owner/repo" 形式で指定してください。');
}

function sanitizeWorkspaceId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 80) || 'default-workspace';
}

function resolveWorkspaceDir(workspaceId: string, sourceType: string, customPath?: string): string {
  if (sourceType === 'server_path' && customPath) {
    const resolved = path.resolve(customPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(
        `サーバー上にフォルダが見つかりません (${customPath})。このアプリがクラウド環境で動作している場合、手元PCのローカルパスには直接アクセスできません。「新規・空プロジェクト」から開始し、生成後の自動配置コマンドを手元のフォルダで実行してください。`
      );
    }
    return resolved;
  }
  const safeId = sanitizeWorkspaceId(workspaceId);
  const dir = path.join(WORKSPACE_ROOT, safeId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function scanDirectoryOnDisk(rootDir: string): {
  keyFiles: string[];
  existingFilesContent: Record<string, string>;
} {
  const ignored = new Set(['node_modules', '.git', 'dist', 'build', '.next', '__pycache__', '.venv']);
  const interesting = new Set([
    'package.json',
    'tsconfig.json',
    'pyproject.toml',
    'Cargo.toml',
    'go.mod',
    'README.md',
    'CLAUDE.md',
    '.mcp.json',
  ]);
  const keyFiles: string[] = [];
  const existingFilesContent: Record<string, string> = {};

  function walk(dir: string, prefix: string, depth: number) {
    if (depth > 4 || keyFiles.length >= 160) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (ignored.has(entry.name) || rel === '.claude/history') continue;
        walk(path.join(dir, entry.name), rel, depth + 1);
      } else {
        keyFiles.push(rel);
        const isClaudeConfig = rel.startsWith('.claude/') && !rel.startsWith('.claude/history/');
        if (interesting.has(rel) || isClaudeConfig || rel.startsWith('mcp-pattern-server/')) {
          try {
            const abs = path.join(dir, entry.name);
            const stat = fs.statSync(abs);
            if (stat.size <= 120_000) {
              existingFilesContent[rel] = fs.readFileSync(abs, 'utf8');
            }
          } catch {
            // ignore unreadable file
          }
        }
      }
      if (keyFiles.length >= 160) break;
    }
  }

  walk(rootDir, '', 0);
  return { keyFiles: keyFiles.sort(), existingFilesContent };
}

async function fetchGitHubProject(repoInput: string): Promise<{
  workspaceId: string;
  label: string;
  location: string;
  keyFiles: string[];
  existingFilesContent: Record<string, string>;
}> {
  const { owner, repo } = parseGitHubRepo(repoInput);
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Attractor-Studio',
  };

  const repoRes = await fetch(`https://api.github.com/repos/${owner}/${repo}`, { headers });
  if (!repoRes.ok) {
    if (repoRes.status === 404) {
      throw new Error(`GitHub リポジトリ ${owner}/${repo} が見つかりませんでした（公開リポジトリのみ解析できます）。`);
    }
    throw new Error(`GitHub API エラー (${repoRes.status}): リポジトリ情報の取得に失敗しました。`);
  }
  const repoJson = (await repoRes.json()) as { default_branch?: string; description?: string; html_url?: string };
  const branch = repoJson.default_branch || 'main';

  const treeRes = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
    { headers }
  );
  let keyFiles: string[] = [];
  if (treeRes.ok) {
    const treeJson = (await treeRes.json()) as { tree?: Array<{ path: string; type: string }> };
    keyFiles = (treeJson.tree || [])
      .filter((item) => item.type === 'blob')
      .map((item) => item.path)
      .slice(0, 180);
  }

  const candidatePaths = [
    'package.json',
    'tsconfig.json',
    'pyproject.toml',
    'Cargo.toml',
    'go.mod',
    'README.md',
    'CLAUDE.md',
    '.mcp.json',
    '.claude/settings.json',
    '.claude/patterns/patterns.json',
    ...keyFiles.filter((p) => p.startsWith('.claude/agents/') || p.startsWith('.claude/skills/')).slice(0, 12),
  ];

  const uniqueCandidates = Array.from(new Set(candidatePaths)).filter(
    (p) => keyFiles.length === 0 || keyFiles.includes(p)
  );

  const existingFilesContent: Record<string, string> = {};
  await Promise.all(
    uniqueCandidates.map(async (filePath) => {
      try {
        const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(branch)}/${filePath}`;
        const rawRes = await fetch(rawUrl, { headers: { 'User-Agent': 'Attractor-Studio' } });
        if (rawRes.ok) {
          const text = await rawRes.text();
          if (text.length <= 120_000) {
            existingFilesContent[filePath] = text;
          }
        }
      } catch {
        // skip individual file fetch error
      }
    })
  );

  const workspaceId = `gh-${owner}__${repo}`;
  const wsDir = resolveWorkspaceDir(workspaceId, 'github');
  for (const [relPath, content] of Object.entries(existingFilesContent)) {
    const target = safeResolveWithin(wsDir, relPath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    writeFileAtomically(target, content);
  }

  return {
    workspaceId,
    label: `${owner}/${repo}`,
    location: repoJson.html_url || `https://github.com/${owner}/${repo}`,
    keyFiles,
    existingFilesContent,
  };
}

function extractExistingClaudeSetup(keyFiles: string[], existingFilesContent: Record<string, string>) {
  const allPaths = new Set([...keyFiles, ...Object.keys(existingFilesContent)]);
  const existingAgents = Array.from(allPaths).filter((p) => p.startsWith('.claude/agents/') && p.endsWith('.md'));
  const existingSkills = Array.from(allPaths).filter((p) => p.startsWith('.claude/skills/') && p.endsWith('SKILL.md'));
  return {
    hasClaudeMd: allPaths.has('CLAUDE.md'),
    hasSettings: allPaths.has('.claude/settings.json'),
    hasMcp: allPaths.has('.mcp.json'),
    existingAgents,
    existingSkills,
  };
}

function readDiskHistory(rootDir: string): RevisionSnapshot[] {
  const historyDir = path.join(rootDir, '.claude', 'history');
  if (!fs.existsSync(historyDir)) return [];
  const snapshots: RevisionSnapshot[] = [];
  for (const entry of fs.readdirSync(historyDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifestPath = path.join(historyDir, entry.name, 'manifest.json');
    if (fs.existsSync(manifestPath)) {
      try {
        snapshots.push(JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as RevisionSnapshot);
      } catch {
        // ignore invalid manifest
      }
    }
  }
  return snapshots.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}

async function createApp() {
  fs.mkdirSync(WORKSPACE_ROOT, { recursive: true });

  const app = express();
  app.use(express.json({ limit: '16mb' }));

  // 1. Inspect project (GitHub repo, local server path, managed workspace, or browser-scanned files)
  app.post('/api/project/inspect', async (req, res) => {
    try {
      const { sourceType, target, scannedData } = req.body as {
        sourceType: 'managed' | 'local_folder' | 'github' | 'server_path';
        target: string;
        scannedData?: {
          label: string;
          keyFiles: string[];
          existingFilesContent: Record<string, string>;
        };
      };

      let workspaceId = 'managed-sandbox';
      let label = '管理ワークスペース（サンドボックス）';
      let location = '/tmp/attractor-workspaces/managed-sandbox';
      let keyFiles: string[] = [];
      let existingFilesContent: Record<string, string> = {};

      if (sourceType === 'github') {
        const gh = await fetchGitHubProject(target);
        workspaceId = gh.workspaceId;
        label = gh.label;
        location = gh.location;
        keyFiles = gh.keyFiles;
        existingFilesContent = gh.existingFilesContent;
      } else if (sourceType === 'server_path') {
        const resolved = resolveWorkspaceDir('custom', 'server_path', target);
        workspaceId = `path-${sanitizeWorkspaceId(resolved)}`;
        label = path.basename(resolved) || resolved;
        location = resolved;
        const scanned = scanDirectoryOnDisk(resolved);
        keyFiles = scanned.keyFiles;
        existingFilesContent = scanned.existingFilesContent;
      } else if (sourceType === 'local_folder' && scannedData) {
        workspaceId = `local-${sanitizeWorkspaceId(scannedData.label)}`;
        label = scannedData.label;
        location = `ローカルフォルダ: ${scannedData.label}`;
        keyFiles = scannedData.keyFiles || [];
        existingFilesContent = scannedData.existingFilesContent || {};
      } else {
        const wsDir = resolveWorkspaceDir(target || 'managed-sandbox', 'managed');
        workspaceId = sanitizeWorkspaceId(target || 'managed-sandbox');
        label = target || '管理ワークスペース（サンドボックス）';
        location = wsDir;
        const scanned = scanDirectoryOnDisk(wsDir);
        keyFiles = scanned.keyFiles;
        existingFilesContent = scanned.existingFilesContent;
      }

      const existingClaudeSetup = extractExistingClaudeSetup(keyFiles, existingFilesContent);

      let primaryStack = ['空のプロジェクト（未構築）'];
      let analysisSummary =
        '空のプロジェクトとして初期化しました。初期3役割（オーケストレーター・Hooks行動記録・分析係）と MCP パターン記憶庫をベースに、目標に応じて最小構成を自動拡張します。';
      let improvementOpportunities = [
        '初期3役割（オーケストレーター / Hooks記録 / 分析係）の自動配置',
        'パターン記憶庫 MCP (pattern-memory) と初期 patterns.json の構築',
        '目標の指示に応じた最小限の SKILL.md / サブエージェント追加',
      ];

      if (keyFiles.length > 0 || Object.keys(existingFilesContent).length > 0) {
        const manifestExcerpt = Object.entries(existingFilesContent)
          .map(([k, v]) => `--- ${k} ---\n${v.slice(0, 2200)}`)
          .join('\n\n')
          .slice(0, 12000);

        const prompt = `あなたはシニアシステムアーキテクトです。以下の対象プロジェクトを初期解析し、技術スタック・既存構成の特徴・Claude Code 自律運用を導入/改善する上での具体的な改善余地を日本語で簡潔に抽出してください。

プロジェクト名: ${label}
取得元種別: ${sourceType}
ファイル一覧(一部):
${keyFiles.slice(0, 90).join('\n') || '(まだ空のプロジェクト)'}

既存Claude設定:
${JSON.stringify(existingClaudeSetup)}

主要ファイル抜粋:
${manifestExcerpt || '(主要マニフェスト未検出)'}`;

        const parsed = await generateStructuredJson<{
          primaryStack?: string[];
          analysisSummary?: string;
          improvementOpportunities?: string[];
        }>(prompt, {
          type: Type.OBJECT,
          properties: {
            primaryStack: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: '検出された主な言語・フレームワーク・ツール',
            },
            analysisSummary: {
              type: Type.STRING,
              description: '既存プロジェクトの特徴と構造の簡潔な要約（2〜3文）',
            },
            improvementOpportunities: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'Claude Code導入または既存設定改善のポイント（3〜5項目）',
            },
          },
          required: ['primaryStack', 'analysisSummary', 'improvementOpportunities'],
        });

        if (parsed.primaryStack?.length) primaryStack = parsed.primaryStack;
        if (parsed.analysisSummary) analysisSummary = parsed.analysisSummary;
        if (parsed.improvementOpportunities?.length) improvementOpportunities = parsed.improvementOpportunities;
      }

      const profile: ProjectProfile = {
        id: workspaceId,
        sourceType,
        label,
        location,
        primaryStack,
        keyFiles,
        existingClaudeSetup,
        existingFilesContent,
        analysisSummary,
        improvementOpportunities,
        analyzedAt: new Date().toISOString(),
      };

      const diskHistory =
        sourceType === 'server_path' || sourceType === 'github' || sourceType === 'managed'
          ? readDiskHistory(
              sourceType === 'server_path'
                ? location
                : resolveWorkspaceDir(workspaceId, sourceType)
            )
          : [];

      res.json({ profile, history: diskHistory });
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 2. Orchestrate: Goal + ProjectProfile + PatternStore -> minimal optimal Claude Code files
  app.post('/api/orchestrate', async (req, res) => {
    try {
      const { goal, projectProfile, patterns, currentFiles } = req.body as {
        goal: string;
        projectProfile: ProjectProfile | null;
        patterns: PatternEntry[];
        currentFiles: BlueprintFile[];
      };

      if (!goal || !goal.trim()) {
        res.status(400).json({ error: '目標（ゴール）を入力してください。' });
        return;
      }

      const ai = getAiClient();

      const existingClaudeSummary = projectProfile
        ? Object.entries(projectProfile.existingFilesContent)
            .filter(([p]) => p === 'CLAUDE.md' || p.startsWith('.claude/') || p === '.mcp.json')
            .map(([p, c]) => `=== 既存 ${p} ===\n${c.slice(0, 1800)}`)
            .join('\n\n')
        : '';

      const prompt = `あなたは Claude Code のオーケストレーター（司令塔）です。
「最小・最短・最適（最小作用と学習済みパターンマッチ）」の原則に従い、以下の目標とプロジェクト解析結果から最適な Claude Code 構成ファイル群を設計してください。

## 厳守すべき仕様と原則
1. 初期3役割を必ず維持する:
   - オーケストレーター: `.claude/agents/orchestrator.md`
   - 行動記録係: Hooks (`.claude/settings.json` + `.claude/hooks/record-action.mjs`) によるゼロトークン JSONL 自動記録
   - 分析係: `.claude/agents/analyzer.md`
2. 学習パターンは `.claude/patterns/patterns.json` と `.mcp.json`（`pattern-memory` MCP サーバー）で管理する。
3. 既存の `CLAUDE.md` がある場合は内容を壊さず尊重・統合し、足りないルールだけを追記する。
4. タスクに応じた専門スキル（`.claude/skills/<name>/SKILL.md`）または専門サブエージェント（`.claude/agents/<name>.md`）は、目標達成に本当に必要な最小限（1〜2個）だけを追加する。過剰に増やさない。
5. Claude Code 公式フロントマター形式を守る:
   - `SKILL.md`: `---\\nname: ...\\ndescription: ...\\nallowed-tools: [...]\\n---`
   - `.claude/agents/*.md`: `---\\nname: ...\\ndescription: ...\\ntools: ...\\nmodel: sonnet\\n---`

## ユーザー目標
${goal}

## 対象プロジェクト解析プロファイル
${projectProfile ? JSON.stringify({
  label: projectProfile.label,
  primaryStack: projectProfile.primaryStack,
  analysisSummary: projectProfile.analysisSummary,
  improvementOpportunities: projectProfile.improvementOpportunities,
  keyFilesSample: projectProfile.keyFiles.slice(0, 40),
}, null, 2) : '汎用新規プロジェクト（未指定）'}

${existingClaudeSummary ? `## 既存の Claude 設定内容\n${existingClaudeSummary}` : ''}

## 学習済みパターン記憶庫 (patterns.json)
${JSON.stringify(patterns, null, 2)}

## 現在の構成ファイル一覧（参考）
${currentFiles.map((f) => `- ${f.path}: ${f.summary}`).join('\n')}

必要な新規・更新ファイルを `files` 配列として返してください（最低でも `CLAUDE.md` と、今回の目標に特化した `SKILL.md` や必要な `.claude/agents/*.md` を含めること）。`;

      const result = await generateStructuredJson<OrchestrationResult>(prompt, {
        type: Type.OBJECT,
        properties: {
          matchedPatternId: { type: Type.STRING, description: '最も適合したパターンID（新規なら empty または minimal-baseline）' },
          matchedPatternName: { type: Type.STRING, description: '適合したパターン名' },
          rationale: { type: Type.STRING, description: 'なぜこの最小構成を選んだかの説明（2〜3文、日本語）' },
          estimatedSteps: { type: Type.INTEGER, description: '目標達成までの推定最短ステップ数' },
          files: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                path: { type: Type.STRING, description: 'プロジェクトルートからの相対パス（例: CLAUDE.md, .claude/skills/task-runner/SKILL.md）' },
                category: {
                  type: Type.STRING,
                  description: 'claude_md | agent | skill | hook | mcp | pattern | log のいずれか',
                },
                content: { type: Type.STRING, description: 'ファイル全文' },
                summary: { type: Type.STRING, description: 'このファイルの役割（1行日本語）' },
              },
              required: ['path', 'category', 'content', 'summary'],
            },
          },
        },
        required: ['matchedPatternId', 'matchedPatternName', 'rationale', 'estimatedSteps', 'files'],
      });
      res.json(result);
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 3. Analyze action logs -> bottleneck detection & self-improvement patches
  app.post('/api/analyze', async (req, res) => {
    try {
      const { goal, logs, patterns, currentFiles } = req.body as {
        goal: string;
        logs: ActionLogEntry[];
        patterns: PatternEntry[];
        currentFiles: BlueprintFile[];
      };

      if (!logs || logs.length === 0) {
        res.status(400).json({ error: '解析する行動ログ（JSONL）が空です。' });
        return;
      }

      const ai = getAiClient();

      const skillFiles = currentFiles
        .filter((f) => f.path === 'CLAUDE.md' || f.path.endsWith('SKILL.md'))
        .map((f) => `=== ${f.path} ===\n${f.content}`)
        .join('\n\n')
        .slice(0, 9000);

      const prompt = `あなたは Claude Code の分析係（Analyzer サブエージェント）です。
Hooks が記録した JSONL 行動ログを解析し、「無駄な手戻り・エラー・重複探索」を削って、次回の実行を最小・最短にする自己改善パッチを生成してください。

## 目標コンテキスト
${goal || '汎用タスクの最小ステップ実行'}

## 行動ログ (.claude/logs/actions.jsonl)
${JSON.stringify(logs, null, 2)}

## 現在のパターン記憶庫 (patterns.json)
${JSON.stringify(patterns, null, 2)}

## 現在のルール・スキル定義
${skillFiles}

## 出力要件
- `totalSteps`: ログ総数
- `wastedSteps`: エラーや重複探索など削減できたはずのステップ数
- `estimatedMinimalSteps`: 最適化後の推定最短ステップ数
- `bottlenecks`: 具体的なボトルネック箇所と改善策
- `patternPatch`: 既存パターンの更新(`update`)または新規パターン登録(`create`)
- `filePatches`: 該当する `SKILL.md` または `CLAUDE.md` の具体的な改善済み全文（最大2ファイル）`;

      const report = await generateStructuredJson<ImprovementReport>(prompt, {
        type: Type.OBJECT,
        properties: {
          totalSteps: { type: Type.INTEGER },
          wastedSteps: { type: Type.INTEGER },
          estimatedMinimalSteps: { type: Type.INTEGER },
          summary: { type: Type.STRING },
          bottlenecks: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                stepIndex: { type: Type.INTEGER },
                tool: { type: Type.STRING },
                issue: { type: Type.STRING },
                fix: { type: Type.STRING },
              },
              required: ['stepIndex', 'tool', 'issue', 'fix'],
            },
          },
          patternPatch: {
            type: Type.OBJECT,
            properties: {
              action: { type: Type.STRING, description: 'update または create' },
              pattern: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  name: { type: Type.STRING },
                  domain: { type: Type.STRING },
                  triggers: { type: Type.ARRAY, items: { type: Type.STRING } },
                  recommendedAgents: { type: Type.ARRAY, items: { type: Type.STRING } },
                  recommendedSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
                  minimalSteps: { type: Type.INTEGER },
                  successCount: { type: Type.INTEGER },
                  avgSteps: { type: Type.NUMBER },
                  lastUpdated: { type: Type.STRING },
                  strategySummary: { type: Type.STRING },
                },
                required: [
                  'id',
                  'name',
                  'domain',
                  'triggers',
                  'recommendedAgents',
                  'recommendedSkills',
                  'minimalSteps',
                  'successCount',
                  'avgSteps',
                  'lastUpdated',
                  'strategySummary',
                ],
              },
            },
            required: ['action', 'pattern'],
          },
          filePatches: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                path: { type: Type.STRING },
                reason: { type: Type.STRING },
                content: { type: Type.STRING },
              },
              required: ['path', 'reason', 'content'],
            },
          },
        },
        required: ['totalSteps', 'wastedSteps', 'estimatedMinimalSteps', 'summary', 'bottlenecks', 'patternPatch', 'filePatches'],
      });
      res.json(report);
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 4. Deploy files to server workspace / local server path with mandatory history snapshot
  app.post('/api/project/deploy', (req, res) => {
    try {
      const { workspaceId, sourceType, customPath, files, trigger, summary, targetLabel } = req.body as {
        workspaceId: string;
        sourceType: 'managed' | 'github' | 'server_path';
        customPath?: string;
        files: BlueprintFile[];
        trigger: RevisionSnapshot['trigger'];
        summary: string;
        targetLabel: string;
      };

      if (!Array.isArray(files)) throw new Error('配置ファイル一覧が不正です。');
      const seenPaths = new Set<string>();
      const validatedFiles = files.map((file) => {
        if (!file || typeof file.path !== 'string' || typeof file.content !== 'string') {
          throw new Error('ファイルパスまたは内容が不正です。');
        }
        const cleanPath = file.path.replace(/\\/g, '/').trim();
        if (!cleanPath || cleanPath.startsWith('/') || cleanPath.split('/').some((part) => !part || part === '.' || part === '..')) {
          throw new Error(`不正な相対ファイルパスです: ${file.path}`);
        }
        if (cleanPath === '.git' || cleanPath.startsWith('.git/') || cleanPath.startsWith('.claude/history/')) {
          throw new Error(`保護された管理ディレクトリには配置できません: ${cleanPath}`);
        }
        if (file.content.trim().length === 0 && !cleanPath.endsWith('.gitkeep')) {
          throw new Error(`空のファイル内容 (0KB) は配置できません: ${cleanPath}`);
        }
        if (seenPaths.has(cleanPath)) throw new Error(`同じファイルが複数回指定されています: ${cleanPath}`);
        seenPaths.add(cleanPath);
        return { ...file, path: cleanPath };
      });

      const targetDir = resolveWorkspaceDir(workspaceId || 'managed-sandbox', sourceType || 'managed', customPath);
      const revisionId = `rev-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      const beforeFiles: Record<string, string | null> = {};
      const afterFiles: Record<string, string> = {};
      const changedPaths: string[] = [];

      for (const file of validatedFiles) {
        const absPath = safeResolveWithin(targetDir, file.path);
        const existing = fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : null;
        if (existing !== file.content) {
          beforeFiles[file.path] = existing;
          afterFiles[file.path] = file.content;
          changedPaths.push(file.path);
        }
      }

      const snapshot: RevisionSnapshot = {
        revisionId,
        timestamp: new Date().toISOString(),
        trigger,
        summary,
        targetLabel: targetLabel || path.basename(targetDir),
        changedPaths,
        beforeFiles,
        afterFiles,
      };

      const historyManifestPath = safeResolveWithin(targetDir, `.claude/history/${revisionId}/manifest.json`);
      fs.mkdirSync(path.dirname(historyManifestPath), { recursive: true });
      writeFileAtomically(historyManifestPath, JSON.stringify(snapshot, null, 2) + '\n');

      for (const file of validatedFiles) {
        const absPath = safeResolveWithin(targetDir, file.path);
        fs.mkdirSync(path.dirname(absPath), { recursive: true });
        writeFileAtomically(absPath, file.content);
      }

      res.json({ snapshot, deployedPath: targetDir });
    } catch (error) {
      const message = error instanceof Error ? error.message : '自動配置に失敗しました。';
      res.status(500).json({ error: message });
    }
  });

  // 5. Rollback to a specific revision snapshot on disk
  app.post('/api/project/rollback', (req, res) => {
    try {
      const { workspaceId, sourceType, customPath, snapshot } = req.body as {
        workspaceId: string;
        sourceType: 'managed' | 'github' | 'server_path';
        customPath?: string;
        snapshot: RevisionSnapshot;
      };

      const targetDir = resolveWorkspaceDir(workspaceId || 'managed-sandbox', sourceType || 'managed', customPath);
      const rollbackId = `rev-${new Date().toISOString().replace(/[:.]/g, '-')}-rollback`;
      const preRollbackBefore: Record<string, string | null> = {};
      const restoredAfter: Record<string, string> = {};

      for (const relPath of snapshot.changedPaths) {
        const absPath = safeResolveWithin(targetDir, relPath);
        preRollbackBefore[relPath] = fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : null;

        const revertVal = snapshot.beforeFiles[relPath];
        if (revertVal === null || revertVal === undefined) {
          if (fs.existsSync(absPath)) fs.unlinkSync(absPath);
        } else {
          fs.mkdirSync(path.dirname(absPath), { recursive: true });
          writeFileAtomically(absPath, revertVal);
          restoredAfter[relPath] = revertVal;
        }
      }

      const rollbackRecord: RevisionSnapshot = {
        revisionId: rollbackId,
        timestamp: new Date().toISOString(),
        trigger: 'rollback',
        summary: `世代 ${snapshot.revisionId} の変更前状態へロールバック`,
        targetLabel: snapshot.targetLabel,
        changedPaths: [...snapshot.changedPaths],
        beforeFiles: preRollbackBefore,
        afterFiles: restoredAfter,
      };

      const historyManifestPath = safeResolveWithin(targetDir, `.claude/history/${rollbackId}/manifest.json`);
      fs.mkdirSync(path.dirname(historyManifestPath), { recursive: true });
      writeFileAtomically(historyManifestPath, JSON.stringify(rollbackRecord, null, 2) + '\n');

      res.json({ rollbackRecord });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'ロールバック処理に失敗しました。';
      res.status(500).json({ error: message });
    }
  });

  // 6. Save pause / steer directive to .claude/control/directive.json
  app.post('/api/project/directive', (req, res) => {
    try {
      const { workspaceId, sourceType, customPath, directive } = req.body as {
        workspaceId: string;
        sourceType: 'managed' | 'github' | 'server_path';
        customPath?: string;
        directive: ControlDirective;
      };

      const targetDir = resolveWorkspaceDir(workspaceId || 'managed-sandbox', sourceType || 'managed', customPath);
      const controlPath = safeResolveWithin(targetDir, '.claude/control/directive.json');
      fs.mkdirSync(path.dirname(controlPath), { recursive: true });
      writeFileAtomically(controlPath, JSON.stringify(directive, null, 2) + '\n');

      res.json({ ok: true, directive });
    } catch (error) {
      const message = error instanceof Error ? error.message : '制御指示の保存に失敗しました。';
      res.status(500).json({ error: message });
    }
  });

  // 7. Read live logs, patterns, and control directive from disk workspace
  app.get('/api/project/live', (req, res) => {
    try {
      const workspaceId = String(req.query.workspaceId || 'managed-sandbox');
      const sourceType = String(req.query.sourceType || 'managed');
      const customPath = req.query.customPath ? String(req.query.customPath) : undefined;

      const targetDir = resolveWorkspaceDir(workspaceId, sourceType, customPath);
      const logPath = safeResolveWithin(targetDir, '.claude/logs/actions.jsonl');
      const patternsPath = safeResolveWithin(targetDir, '.claude/patterns/patterns.json');
      const controlPath = safeResolveWithin(targetDir, '.claude/control/directive.json');

      const logs: ActionLogEntry[] = fs.existsSync(logPath)
        ? fs
            .readFileSync(logPath, 'utf8')
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean)
            .flatMap((line) => {
              try {
                return [JSON.parse(line) as ActionLogEntry];
              } catch {
                return [];
              }
            })
        : [];

      let patterns: PatternEntry[] | null = null;
      if (fs.existsSync(patternsPath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(patternsPath, 'utf8')) as PatternEntry[];
          if (Array.isArray(parsed)) patterns = parsed;
        } catch {
          // ignore
        }
      }

      let directive: ControlDirective | null = null;
      if (fs.existsSync(controlPath)) {
        try {
          directive = JSON.parse(fs.readFileSync(controlPath, 'utf8')) as ControlDirective;
        } catch {
          // ignore
        }
      }

      res.json({ logs, patterns, directive });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'ライブ状態の取得に失敗しました。';
      res.status(500).json({ error: message });
    }
  });

  // 8. Legacy hosted Gemini API agent step (not a native CLI adapter).
  app.post('/api/agent/step', async (req, res) => {
    try {
      const {
        taskGoal,
        projectLabel,
        claudeMd,
        patterns,
        availableFiles,
        history,
        readFilesCache,
        alreadyReadPaths: clientReadPaths,
        handoffContext,
        steeringNote,
        stepIndex,
        maxSteps,
      } = req.body as {
        taskGoal: string;
        projectLabel: string;
        claudeMd?: string;
        patterns: PatternEntry[];
        availableFiles: string[];
        history: AgentStepHistoryItem[];
        readFilesCache: Record<string, string>;
        alreadyReadPaths?: string[];
        handoffContext?: string;
        steeringNote?: string;
        stepIndex: number;
        maxSteps: number;
      };

      if (!taskGoal || !taskGoal.trim()) {
        res.status(400).json({ error: '進めるタスク内容を入力してください。' });
        return;
      }

      const cachedContext = Object.entries(readFilesCache || {})
        .slice(-8)
        .map(([p, c]) => `=== ${p} ===\n${c.slice(0, 6000)}`)
        .join('\n\n');

      const alreadyReadPaths = Array.from(
        new Set([...(clientReadPaths || []), ...Object.keys(readFilesCache || {})])
      );
      const meetingAlreadyHeld = (history || []).some((h) => h.action === 'group_meeting');
      const hasWriteYet = (history || []).some((h) => h.action === 'write_file' || h.action === 'delete_file');
      const stepBudgetLabel = maxSteps <= 0 ? `現在 Step ${stepIndex}（完成まで継続モード）` : `現在 Step ${stepIndex} / 最大 ${maxSteps}`;

      const prompt = `あなたは「オーケストレーター（司令塔）」兼「自律実行エンジン」として対象プロジェクトを前進させます。
現在の状況に応じて **最適なエージェント編成（formation）** を動的に組み替えながら、タスクを前進させる **次の1アクション** を決定してください。

## 要求の保持と完了条件（最重要）
- taskGoal に含まれる要求・機能・制約・成果物を勝手に削除、簡略化、別物への置換をしてはいけません。実装量が多い場合は段階化し、未実装項目を明示してください。
- 最初に taskGoal から具体的な受け入れ条件（Acceptance Criteria）を抽出し、実装中は各条件の状態を追跡してください。曖昧な条件は `ask_user` で確認してください。
- ファイルを書いたこと、画面が表示されたこと、モデル自身が完成したと思ったことは、要求達成の証拠ではありません。
- すべての変更後に必ず `action: "review"` を実行してください。レビューでは各受け入れ条件について「達成 / 未達 / 未検証」を判定し、根拠となるファイル・関数・箇所を `reviewReport` に記録してください。
- `reviewPassed` は boolean で必ず返してください。すべての必須条件が根拠付きで達成され、重要な未検証がない場合だけ true。それ以外は false とし、未達・未検証の理由を reviewReport に列挙してください。
- 実際に実行していない build / lint / test / ブラウザ操作を実施済みと書いてはいけません。実行手段がない場合は「未検証」と明記してください。
- review 後にファイルを変更した場合は、必ず再レビューしてください。未達または未検証の項目が残る場合、完了と宣言せず、修正・追加確認またはユーザーへの相談を行ってください。
- formation と group_meeting は単一モデル呼び出しが生成する役割表現・視点整理です。独立した複数エージェントが実際に並列実行されたかのように説明してはいけません。

## 動的な作業フェーズ
- 複数観点が有用なら `group_meeting` で論点を整理できます。ただしこれは独立エージェント会議ではありません。
- 実装後は `phase: "reviewing"` に切り替え、必ず `review` アクションを実行してください。
- ${meetingAlreadyHeld ? '**視点整理は完了済みです。実装・レビューへ進んでください。**' : '単純タスクなら視点整理を省略して構いません。'}

## 無駄・重複ループの厳禁ルール
1. `availableFiles` にはすでに最新のファイル一覧が渡されています。**原則 `list_files` は使わず**、いきなり必要なファイルの `read_file` または `write_file` に進んでください。
2. すでに読み込み済みのファイル（`${alreadyReadPaths.join(', ') || 'なし'}`）に対して **二度と `read_file` を呼ばないでください**。
3. 同じ `action` と同じ `path/query` を連続で実行しないでください。
4. ${!hasWriteYet && (history || []).length >= 2 ? '**すでに調査は十分行いました。このステップでは必ず `write_file` で具体的なコード実装・ファイル作成へ進んでください（仕様確認が必要なら `ask_user`）。**' : '必要な既存ファイル（未読のもの）を読んだら、速やかに `write_file` で実装を進めてください。'}
5. `write_file` を使う場合は省略や `...` なしの **完全かつ空でないファイル全文** を必ず `content` に出力してください（`content` が空の `write_file` は禁止です）。1ファイルが大きくなりすぎる場合は適切なモジュールに分割してください。
6. 仕様が曖昧で選択が必要な場合は `ask_user` を使ってユーザーに質問してください。${maxSteps > 0 ? '\n7. 残りステップが少なくなったら区切りの良い状態まで書き終えて `finish` を返してください。' : '\n7. 完成まで継続モードのため、必要なファイルがすべて揃うまで着実に前進し、完了したら `finish` を返してください。'}

## プロジェクト名
${projectLabel || '対象プロジェクト'}

## タスク目標
${taskGoal}

        ${handoffContext ? '## 前回からの引き継ぎログ (.claude/HANDOFF.md) — 完了済み事項の再調査を省き、この続きから再開すること\n' + handoffContext.slice(0, 4000) + '\n' : ''}
        ${steeringNote ? '## ユーザー / LoopGuard からの緊急指示・回答（最優先で従うこと）\n' + steeringNote + '\n' : ''}

## プロジェクトの CLAUDE.md / ルール抜粋
${(claudeMd || '標準構成').slice(0, 3000)}

## 学習済みパターン (patterns.json)
${JSON.stringify((patterns || []).slice(0, 5), null, 2)}

## 現在のファイル一覧 (${availableFiles.length}件)
${availableFiles.slice(0, 140).join('\n') || '(空のプロジェクト)'}

## これまでの実行履歴 (${stepBudgetLabel})
        ${history.length > 0 ? history.map((h) => 'Step ' + h.step + ': [' + h.action + '] ' + h.target + ' -> ' + h.status + ' (' + h.resultSummary + ')').join('\n') : '(まだ開始直後)'}

## すでに読み込み済みのファイル内容（再読込禁止）
        ${cachedContext || '(まだ読み込みなし)'}`;

      const decision = await generateStructuredJson<AgentStepDecision>(prompt, {
        type: Type.OBJECT,
        properties: {
          action: {
            type: Type.STRING,
            enum: ['group_meeting', 'list_files', 'read_file', 'search_text', 'write_file', 'delete_file', 'ask_user', 'review', 'finish'],
            description: '次の1アクション',
          },
          overview: {
            type: Type.STRING,
            description: 'ステップ一覧・構成カード用の簡潔な見出し（15〜35文字）',
          },
          thought: {
            type: Type.STRING,
            description: 'この操作を選んだ理由の逐一報告文（1文、挨拶不要）',
          },
          summary: {
            type: Type.STRING,
            description: 'このステップの概要または会議の結論・完了報告（1〜2文）',
          },
          formation: {
            type: Type.OBJECT,
            properties: {
              phase: {
                type: Type.STRING,
                enum: ['planning', 'meeting', 'implementing', 'reviewing', 'completed'],
              },
              phaseLabel: {
                type: Type.STRING,
                description: '現在のフェーズ見出し（例: グループ会議中 / 少数実装フェーズ / レビュー・検証中）',
              },
              orchestratorNote: {
                type: Type.STRING,
                description: 'なぜ今この人数・編成にしているかという司令塔の判断理由（1文）',
              },
              agents: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    id: { type: Type.STRING },
                    name: { type: Type.STRING, description: '表示名（例: 司令塔, 設計担当, 実装担当, レビュー担当）' },
                    role: { type: Type.STRING, description: '役割の短い説明' },
                    status: { type: Type.STRING, enum: ['active', 'speaking', 'working', 'standby'] },
                    currentTask: { type: Type.STRING, description: '今このエージェントが行っている具体作業（15〜35文字）' },
                    speech: { type: Type.STRING, description: '会議中(meeting)の場合の発言内容（1文）' },
                  },
                  required: ['id', 'name', 'role', 'status', 'currentTask'],
                },
              },
            },
            required: ['phase', 'phaseLabel', 'orchestratorNote', 'agents'],
          },
          path: {
            type: Type.STRING,
            description: '対象ファイルの相対パス（read_file, write_file, delete_file のとき指定）',
          },
          query: {
            type: Type.STRING,
            description: '検索キーワード（search_text のとき指定）',
          },
          question: {
            type: Type.STRING,
            description: 'ユーザーへの端的な技術質問（ask_user のときのみ1文）',
          },
          options: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: '質問に対する短い選択肢（ask_user のとき2〜4個）',
          },
          content: {
            type: Type.STRING,
            description: '書き込むファイル全文（write_file のときのみ指定）',
          },
          reviewReport: {
            type: Type.STRING,
            description: 'review アクション専用。受け入れ条件ごとの達成/未達/未検証、根拠のファイル・関数・箇所、実際に実行した検証と未実施検証を明記する。',
          },
          reviewPassed: {
            type: Type.BOOLEAN,
            description: 'すべての必須受け入れ条件に根拠があり、未達・重要な未検証がない場合のみ true。自己申告のフラグであり外部テスト結果ではない。',
          },
        },
        required: ['action', 'overview', 'thought', 'summary', 'formation'],
      });

      // Auto-repair if Gemini chose write_file without non-empty content (prevents 0KB files)
      if (decision.action === 'write_file') {
        if (!decision.path || !decision.path.trim()) {
          res.status(422).json({ error: 'write_file の対象パス (path) が空でした。' });
          return;
        }
        if (typeof decision.content !== 'string' || decision.content.trim().length === 0) {
          const repairPrompt = `あなたは先ほど `${decision.path}` に対して `write_file` を選択しましたが、`content` が空でした。
タスク目標「${taskGoal}」および方針「${decision.thought || decision.summary}」に基づき、`${decision.path}` に書き込む完全なファイル全文（コードやHTML/CSS等すべて、省略なし）だけを `content` に出力してください。

参考（読み込み済みファイル）:
${cachedContext || '(なし)'}`;

          const repaired = await generateStructuredJson<{ content: string }>(repairPrompt, {
            type: Type.OBJECT,
            properties: {
              content: {
                type: Type.STRING,
                description: `${decision.path} の完全なファイル内容（空文字不可）`,
              },
            },
            required: ['content'],
          });

          if (!repaired.content || repaired.content.trim().length === 0) {
            res.status(422).json({
              error: `write_file (${decision.path}) の内容が生成できなかったため、0KB ファイルの作成を防止しました。`,
            });
            return;
          }
          decision.content = repaired.content;
        }
      }

      const sanitized: AgentStepDecision = {
        ...decision,
        overview: (decision.overview || '').trim().slice(0, 100),
        thought: (decision.thought || '').trim().slice(0, 240),
        summary: (decision.summary || '').trim().slice(0, 320),
        question: decision.question ? decision.question.trim().slice(0, 260) : undefined,
        options: Array.isArray(decision.options)
          ? decision.options.map((o) => String(o).trim().slice(0, 80)).filter(Boolean).slice(0, 4)
          : undefined,
        formation: {
          phase: decision.formation?.phase || 'implementing',
          phaseLabel: (decision.formation?.phaseLabel || '自律実行中').trim().slice(0, 60),
          orchestratorNote: (decision.formation?.orchestratorNote || decision.thought || '').trim().slice(0, 180),
          agents: Array.isArray(decision.formation?.agents)
            ? decision.formation.agents.slice(0, 5).map((a) => ({
                id: String(a.id || 'agent').slice(0, 30),
                name: String(a.name || 'エージェント').slice(0, 30),
                role: String(a.role || '').slice(0, 60),
                status: a.status || 'working',
                currentTask: String(a.currentTask || '').slice(0, 80),
                speech: a.speech ? String(a.speech).slice(0, 160) : undefined,
              }))
            : [],
        },
      };

      res.json(sanitized);
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 9. Execute safe file tool operation on server-side workspace (managed / server_path)
  app.post('/api/project/tool', (req, res) => {
    try {
      const { workspaceId, sourceType, customPath, action, filePath, query, content, logEntry, snapshot } = req.body as {
        workspaceId: string;
        sourceType: 'managed' | 'github' | 'server_path';
        customPath?: string;
        action: 'list_files' | 'read_file' | 'search_text' | 'write_file' | 'delete_file' | 'append_log' | 'save_snapshot';
        filePath?: string;
        query?: string;
        content?: string;
        logEntry?: ActionLogEntry;
        snapshot?: RevisionSnapshot;
      };

      const targetDir = resolveWorkspaceDir(workspaceId || 'managed-sandbox', sourceType || 'managed', customPath);

      if (action === 'save_snapshot' && snapshot) {
        const manifestPath = safeResolveWithin(targetDir, `.claude/history/${sanitizeWorkspaceId(snapshot.revisionId)}/manifest.json`);
        fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
        writeFileAtomically(manifestPath, JSON.stringify(snapshot, null, 2) + '\n');
        res.json({ ok: true });
        return;
      }

      if (action === 'append_log' && logEntry) {
        const logPath = safeResolveWithin(targetDir, '.claude/logs/actions.jsonl');
        fs.mkdirSync(path.dirname(logPath), { recursive: true });
        fs.appendFileSync(logPath, JSON.stringify(logEntry) + '\n', 'utf8');
        res.json({ ok: true });
        return;
      }

      if (action === 'list_files') {
        const scanned = scanDirectoryOnDisk(targetDir);
        res.json({ files: scanned.keyFiles });
        return;
      }

      if (action === 'search_text') {
        const q = (query || '').trim().toLowerCase();
        if (!q) {
          res.status(400).json({ error: '検索キーワードが空です。' });
          return;
        }
        const scanned = scanDirectoryOnDisk(targetDir);
        const matches: Array<{ path: string; line: number; text: string }> = [];
        for (const rel of scanned.keyFiles) {
          if (rel.startsWith('.claude/history/')) continue;
          try {
            const abs = safeResolveWithin(targetDir, rel);
            const stat = fs.statSync(abs);
            if (stat.size > 100_000) continue;
            const lines = fs.readFileSync(abs, 'utf8').split('\n');
            for (let i = 0; i < lines.length; i++) {
              if (lines[i].toLowerCase().includes(q)) {
                matches.push({ path: rel, line: i + 1, text: lines[i].trim().slice(0, 140) });
                if (matches.length >= 25) break;
              }
            }
          } catch {
            // skip unreadable
          }
          if (matches.length >= 25) break;
        }
        res.json({ matches });
        return;
      }

      if (!filePath || !filePath.trim()) {
        res.status(400).json({ error: '対象ファイルパスが指定されていません。' });
        return;
      }

      const cleanRel = filePath.replace(/^\/+/, '');
      if (cleanRel.startsWith('.git/') || cleanRel === '.git' || cleanRel.startsWith('.claude/history/')) {
        res.status(403).json({ error: '保護された管理ディレクトリは変更できません。' });
        return;
      }

      const absTarget = safeResolveWithin(targetDir, cleanRel);

      if (action === 'read_file') {
        if (!fs.existsSync(absTarget) || !fs.statSync(absTarget).isFile()) {
          res.status(404).json({ error: `ファイルが見つかりません: ${cleanRel}` });
          return;
        }
        const text = fs.readFileSync(absTarget, 'utf8');
        res.json({ content: text.slice(0, 80_000), previousContent: text });
        return;
      }

      if (action === 'write_file') {
        if (typeof content !== 'string' || (content.trim().length === 0 && !cleanRel.endsWith('.gitkeep'))) {
          res.status(400).json({ error: `空のファイル内容 (0KB) は書き込めません: ${cleanRel}` });
          return;
        }
        const prev = fs.existsSync(absTarget) ? fs.readFileSync(absTarget, 'utf8') : null;
        fs.mkdirSync(path.dirname(absTarget), { recursive: true });
        writeFileAtomically(absTarget, content);
        const bytesWritten = fs.statSync(absTarget).size;
        if (content.length > 0 && bytesWritten === 0) {
          throw new Error(`ディスク書き込み後のサイズ検証に失敗しました (0 bytes): ${cleanRel}`);
        }
        res.json({ ok: true, previousContent: prev, bytesWritten });
        return;
      }

      if (action === 'delete_file') {
        const prev = fs.existsSync(absTarget) ? fs.readFileSync(absTarget, 'utf8') : null;
        if (fs.existsSync(absTarget)) fs.unlinkSync(absTarget);
        res.json({ ok: true, previousContent: prev });
        return;
      }

      res.status(400).json({ error: '未対応のツール操作です。' });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'ワークスペース操作に失敗しました。';
      res.status(500).json({ error: message });
    }
  });

  // Local-only CLI discovery. Authentication is deliberately left to each installed CLI.
  app.get('/api/cli/status', async (req, res) => {
    if (!isLoopbackCliRequest(req)) {
      res.status(403).json({ error: 'CLI実行機能はローカルPCからのみ利用できます。' });
      return;
    }
    try {
      res.json({ clis: await detectInstalledClis() });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'CLI検出に失敗しました。' });
    }
  });

  // Execute one non-interactive task through a registered adapter. No shell is involved.
  app.post('/api/cli/run', (req, res) => {
    if (!isLoopbackCliRequest(req)) {
      res.status(403).json({ error: 'CLI実行機能はローカルPCからのみ利用できます。' });
      return;
    }

    let cwd: string;
    try {
      cwd = validateWorkingDirectory(req.body?.cwd);
      if (typeof req.body?.prompt !== 'string' || !req.body.prompt.trim()) {
        throw new Error('実行する指示を入力してください。');
      }
      if (typeof req.body?.cliId !== 'string') {
        throw new Error('使用するCLIを選択してください。');
      }
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : '入力内容を確認してください。' });
      return;
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const send = (event: string, payload: Record<string, unknown>) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    let execution: { cancel: () => void } | null = null;
    res.on('close', () => {
      if (!res.writableEnded) execution?.cancel();
    });

    try {
      send('started', { cliId: req.body.cliId, cwd });
      execution = streamCliExecution(
        req.body.cliId,
        cwd,
        req.body.prompt,
        (event, payload) => send(event, payload),
        () => { if (!res.writableEnded) res.end(); },
      );
    } catch (error) {
      send('error', { message: error instanceof Error ? error.message : 'CLIの起動に失敗しました。' });
      res.end();
    }
  });

  // Ensure /api/* routes always return JSON even on unknown routes or body-parser/express errors
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: '指定された API エンドポイントが見つかりません。' });
  });

  app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.path.startsWith('/api')) {
      const status = (err as { status?: number; statusCode?: number })?.status ||
        (err as { statusCode?: number })?.statusCode ||
        500;
      const msg = err instanceof Error ? err.message : 'API リクエストの処理に失敗しました。';
      res.status(status).json({ error: msg });
      return;
    }
    next(err);
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, HOST, () => {
    console.log(`Attractor Studio server listening on http://${HOST}:${PORT}`);
  });
}

createApp();

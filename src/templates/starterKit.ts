import type { ActionLogEntry, BlueprintFile, PatternEntry } from '../types.ts';

export const INITIAL_PATTERNS: PatternEntry[] = [
  {
    id: 'minimal-baseline',
    name: '汎用タスク最小構成（3役割ベース）',
    domain: 'general',
    triggers: ['汎用', '最小構成', '自動セットアップ', '新規タスク', '改善'],
    recommendedAgents: ['orchestrator', 'analyzer'],
    recommendedSkills: ['auto-setup', 'self-improve'],
    minimalSteps: 4,
    successCount: 12,
    avgSteps: 4.5,
    lastUpdated: '2026-12-07',
    strategySummary:
      '最初はオーケストレーター・Hooks行動記録・分析係の最小核のみで開始し、不足ツールが観測された場合のみスキルを追加する。',
  },
  {
    id: 'existing-repo-audit',
    name: '既存プロジェクト解析・非破壊改善',
    domain: 'codebase-improvement',
    triggers: ['既存', '解析', 'リファクタ', 'テスト改善', 'GitHub', '品質向上'],
    recommendedAgents: ['orchestrator', 'analyzer', 'code-auditor'],
    recommendedSkills: ['auto-setup', 'self-improve', 'safe-refactor'],
    minimalSteps: 6,
    successCount: 8,
    avgSteps: 6.8,
    lastUpdated: '2026-12-07',
    strategySummary:
      '構成ファイルとマニフェストを先に1回で読み込み、既存ルールを尊重しながらテストやリントの検証ゲートだけを最小追加する。',
  },
  {
    id: 'research-and-synthesis',
    name: '調査・仕様整理・ドキュメント統合',
    domain: 'research',
    triggers: ['調査', 'ドキュメント', '要約', '設計', '比較'],
    recommendedAgents: ['orchestrator', 'analyzer', 'researcher'],
    recommendedSkills: ['auto-setup', 'self-improve', 'structured-brief'],
    minimalSteps: 5,
    successCount: 9,
    avgSteps: 5.2,
    lastUpdated: '2026-12-07',
    strategySummary:
      '独立サブエージェントに情報収集を委譲し、メインコンテキストには構造化された決定事項と根拠リンクだけを返す。',
  },
  {
    id: 'automation-pipeline',
    name: '定型スクリプト・CLIワークフロー自動化',
    domain: 'automation',
    triggers: ['自動化', 'スクリプト', 'CLI', 'バッチ', 'データ変換'],
    recommendedAgents: ['orchestrator', 'analyzer'],
    recommendedSkills: ['auto-setup', 'self-improve', 'cli-verify'],
    minimalSteps: 5,
    successCount: 6,
    avgSteps: 5.7,
    lastUpdated: '2026-12-07',
    strategySummary:
      'ドライラン検証と終了コードチェックをPostToolUseフックまたはスキル手順に組み込み、手戻りを1ループ以内に抑える。',
  },
];

export function buildStarterBlueprintFiles(
  patterns: PatternEntry[] = INITIAL_PATTERNS,
  projectName = 'Target Project',
  existingClaudeMd?: string
): BlueprintFile[] {
  const claudeMdContent = existingClaudeMd
    ? `${existingClaudeMd.trim()}\n\n---\n\n## Attractor Self-Improving Core\n- 目標を受け取ったら、まず MCP (\`pattern-memory\`) の \`search_patterns\` で過去の最短パターンを照合する。\n- 推測で過剰なファイルやエージェントを増やさず、最小構成から開始して必要な要素だけを拡張する。\n- 全ツール実行は \`.claude/hooks/record-action.mjs\` により \`.claude/logs/actions.jsonl\` へ自動記録される。\n- タスク完了後または手戻り発生時は \`analyzer\` サブエージェントを呼び出し、\`patterns.json\` と \`SKILL.md\` を最小手順へ洗練する。\n- 設定ファイルを更新する前には必ず \`.claude/history/\` に変更前スナップショットを保存する。\n`
    : `# ${projectName} — Claude Code 自律運用ルール

## 基本原則（最小・最短・最適）
1. **パターン優先**: 新しい目標に着手する前に、必ず MCP (\`pattern-memory\`) の \`search_patterns\` を呼び出して類似の成功パターンを確認する。
2. **最小拡張**: 初期3役割（オーケストレーター / Hooks行動記録 / 分析係）を基準とし、明確に不足している能力だけを \`.claude/agents/\` または \`.claude/skills/\` に追加する。
3. **履歴保護**: \`CLAUDE.md\`、\`.claude/\`、\`.mcp.json\` を自動更新する前には必ず \`.claude/history/\` へスナップショットを保存し、いつでもロールバック可能にする。
4. **自己改善ループ**: タスク完了時は \`analyzer\` サブエージェントで \`.claude/logs/actions.jsonl\` を解析し、手戻りのあった手順を \`patterns.json\` と該当 \`SKILL.md\` へ反映する。
`;

  const settingsJson = JSON.stringify(
    {
      hooks: {
        PreToolUse: [
          {
            matcher: 'Bash|Edit|Write|MultiEdit|Read|Glob|Grep',
            hooks: [
              {
                type: 'command',
                command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/record-action.mjs" PreToolUse',
              },
            ],
          },
        ],
        PostToolUse: [
          {
            matcher: 'Bash|Edit|Write|MultiEdit|Read|Glob|Grep',
            hooks: [
              {
                type: 'command',
                command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/record-action.mjs" PostToolUse',
              },
            ],
          },
        ],
        SubagentStop: [
          {
            hooks: [
              {
                type: 'command',
                command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/record-action.mjs" SubagentStop',
              },
            ],
          },
        ],
        Stop: [
          {
            hooks: [
              {
                type: 'command',
                command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/record-action.mjs" Stop',
              },
            ],
          },
        ],
      },
    },
    null,
    2
  );

  const hookScript = `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const eventName = process.argv[2] || 'PostToolUse';
const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const logDir = path.join(projectDir, '.claude', 'logs');
const logFile = path.join(logDir, 'actions.jsonl');
const controlFile = path.join(projectDir, '.claude', 'control', 'directive.json');

let rawInput = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  rawInput += chunk;
});

function readRecentEntries(limit = 6) {
  if (!fs.existsSync(logFile)) return [];
  const lines = fs.readFileSync(logFile, 'utf8').trim().split('\\n').filter(Boolean);
  return lines.slice(-limit).flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}

function appendLog(entry) {
  fs.mkdirSync(logDir, { recursive: true });
  fs.appendFileSync(logFile, JSON.stringify(entry) + '\\n', 'utf8');
}

process.stdin.on('end', () => {
  try {
    let payload = {};
    if (rawInput.trim()) {
      try {
        payload = JSON.parse(rawInput);
      } catch {
        payload = { raw: rawInput.slice(0, 500) };
      }
    }

    const toolName = String(payload.tool_name || payload.subagent_type || eventName);
    const target = String(
      payload.tool_input?.file_path ||
        payload.tool_input?.path ||
        payload.tool_input?.command ||
        payload.tool_input?.pattern ||
        payload.session_id ||
        '-'
    ).slice(0, 180);

    // 1. PreToolUse: Check human-in-the-loop pause & steering directive
    if (eventName === 'PreToolUse' && fs.existsSync(controlFile)) {
      try {
        const directive = JSON.parse(fs.readFileSync(controlFile, 'utf8'));
        if (directive.state === 'paused') {
          appendLog({
            timestamp: new Date().toISOString(),
            event: 'PreToolUse',
            tool: toolName,
            target,
            status: 'blocked',
            durationMs: 0,
            kind: 'user_steer',
            note: directive.instruction ? \`一時中断: \${directive.instruction}\` : 'ユーザーにより一時中断中',
          });
          process.stderr.write(
            \`[Attractor Control] ユーザーにより実行が一時中断されています。\${directive.instruction ? ' 指示: ' + directive.instruction : ' 再開または指示の更新を待っています。'}\\n\`
          );
          process.exit(2);
        }

        if (directive.state === 'running' && directive.instruction && !directive.consumed) {
          directive.consumed = true;
          directive.updatedAt = new Date().toISOString();
          fs.writeFileSync(controlFile, JSON.stringify(directive, null, 2) + '\\n', 'utf8');
          appendLog({
            timestamp: new Date().toISOString(),
            event: 'PreToolUse',
            tool: 'UserDirective',
            target: directive.instruction.slice(0, 180),
            status: 'ok',
            durationMs: 0,
            kind: 'user_steer',
            note: '方向性指示を注入して軌道変更',
          });
          process.stderr.write(
            \`[Attractor Steering] ユーザーから新しい方向性の指示が届きました。この方針に沿ってこのステップを組み直してください: \${directive.instruction}\\n\`
          );
          process.exit(2);
        }
      } catch {
        // ignore malformed control file
      }
      process.exit(0);
    }

    // 2. PostToolUse / Stop / SubagentStop: Record action + real-time loop detection
    const hasError =
      Boolean(payload.tool_response?.is_error) ||
      Boolean(payload.error) ||
      (typeof payload.tool_response?.exit_code === 'number' && payload.tool_response.exit_code !== 0);

    const entry = {
      timestamp: new Date().toISOString(),
      event: eventName,
      tool: toolName,
      target,
      status: hasError ? 'error' : 'ok',
      durationMs: Number(payload.duration_ms || 0),
      kind: 'action',
      note: hasError ? String(payload.tool_response?.stderr || payload.error || 'Non-zero exit').slice(0, 200) : undefined,
    };

    appendLog(entry);

    if (eventName === 'PostToolUse') {
      const recent = readRecentEntries(6).filter((e) => e.event === 'PostToolUse');
      const sameToolTarget = recent.filter((e) => e.tool === toolName && e.target === target);
      const consecutiveErrors = sameToolTarget.filter((e) => e.status === 'error').length;

      if (consecutiveErrors >= 2 || sameToolTarget.length >= 3) {
        appendLog({
          timestamp: new Date().toISOString(),
          event: 'PostToolUse',
          tool: 'LoopGuard',
          target: \`\${toolName}: \${target}\`.slice(0, 180),
          status: 'blocked',
          durationMs: 0,
          kind: 'loop_guard',
          note: consecutiveErrors >= 2
            ? '連続エラーを検知し自己修正割り込みを実行'
            : '重複探索ループを検知し最短ルートへ誘導',
        });
        process.stderr.write(
          \`[Attractor Loop Guard] 同じ操作(\${toolName} on \${target})の連続失敗または重複ループを検知しました。同じ試行を繰り返さず、pattern-memory MCP の search_patterns で最短の別ルートへ軌道修正してください。\\n\`
        );
        process.exit(2);
      }
    }
  } catch (err) {
    process.stderr.write(\`[record-action hook] warning: \${err.message}\\n\`);
  }
  process.exit(0);
});
`;

  const directiveJson = JSON.stringify(
    {
      state: 'running',
      instruction: '',
      consumed: true,
      updatedAt: new Date().toISOString(),
    },
    null,
    2
  );

  const orchestratorAgent = `---
name: orchestrator
description: 目的と既存プロジェクトを解析し、パターン記憶庫と照合して最小・最短のClaude Code構成を設計・配置する司令塔エージェント。
tools: Read, Write, Edit, Glob, Grep, Bash
model: sonnet
---

あなたはプロジェクトのオーケストレーターです。

## 責務
1. **現状把握**: まずプロジェクトルート（\`package.json\`, \`README.md\`, 既存 \`CLAUDE.md\`, \`.claude/\`）を読み取り、技術スタックと制約を把握する。
2. **パターン照合**: MCP ツール \`search_patterns\` を呼び出し、与えられた目標に最も近い過去の成功パターンを取得する。
3. **最小設計とスナップショット**: 既存のファイルを上書きする前は必ず \`.claude/history/<revision-id>/\` に変更前ファイルを退避し、必要最小限のスキル（\`.claude/skills/\`）とサブエージェント（\`.claude/agents/\`）だけを配置する。
4. **委譲と収束**: 重い調査やコード検証は個別サブエージェントへ分離し、最短ステップでゴールへ収束させる。
`;

  const analyzerAgent = `---
name: analyzer
description: Hooksが記録した行動ログ(.claude/logs/actions.jsonl)を解析し、手戻り・無駄ステップを削減してpatterns.jsonとSKILL.mdを自己改善する分析係。
tools: Read, Write, Edit, Glob, Grep
model: sonnet
---

あなたは自己改善のための分析係（Analyzer）です。

## 解析手順
1. \`.claude/logs/actions.jsonl\` と \`.claude/patterns/patterns.json\` を読み込む。
2. 失敗（\`status: "error"\`）、同一ファイルへの連続再編集、不要な探索コマンドなど「最小作用から外れた回り道」を特定する。
3. 回り道を防ぐ具体的な手順を抽出し、対象となる \`.claude/skills/*/SKILL.md\` または \`CLAUDE.md\` の更新パッチを作成する。
4. 更新前に必ず \`.claude/history/\` へスナップショットを保存してからファイルを書き換え、MCP ツール \`record_outcome\` で \`patterns.json\` の平均ステップ数と成功回数を更新する。
`;

  const autoSetupSkill = `---
name: auto-setup
description: 目標とプロジェクト解析結果から最小のClaude Code構成を自動セットアップする手順。「構成して」「セットアップして」と言われたときに使う。
allowed-tools: [Read, Write, Edit, Glob, Grep]
---

# Auto-Setup Workflow
1. プロジェクト構成をスキャンし、既存の設定と衝突しない領域を確認する。
2. \`pattern-memory\` MCP の \`search_patterns\` で目標に最も合致するパターンを取得する。
3. 変更対象ファイルを \`.claude/history/\` にバックアップする。
4. 不足している最小限のスキル・サブエージェント・ルールだけを配置する。
`;

  const selfImproveSkill = `---
name: self-improve
description: 行動ログ(.claude/logs/actions.jsonl)をもとにボトルネックを特定し、パターン記憶庫とスキル定義を自己改善する。「振り返って改善して」「最適化して」で使う。
allowed-tools: [Read, Write, Edit, Glob]
---

# Self-Improve Workflow
1. \`.claude/logs/actions.jsonl\` から直近セッションのツール実行列を読み込む。
2. \`analyzer\` サブエージェントの観点で「削減できたステップ」と「再発防止ルール」を抽出する。
3. 変更前スナップショットを \`.claude/history/\` に保存する。
4. \`patterns.json\` と該当 \`SKILL.md\` を更新し、次回の平均ステップ数を最小化する。
`;

  const mcpJson = JSON.stringify(
    {
      mcpServers: {
        'pattern-memory': {
          command: 'node',
          args: ['./mcp-pattern-server/index.mjs'],
          env: {
            CLAUDE_PROJECT_DIR: '.',
          },
        },
      },
    },
    null,
    2
  );

  const mcpPackageJson = JSON.stringify(
    {
      name: 'claude-pattern-memory-mcp',
      version: '1.0.0',
      private: true,
      type: 'module',
      description: 'Zero-dependency stdio MCP server for .claude/patterns/patterns.json and .claude/history',
    },
    null,
    2
  );

  const mcpServerCode = `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const patternsPath = path.join(projectDir, '.claude', 'patterns', 'patterns.json');
const historyDir = path.join(projectDir, '.claude', 'history');

function loadPatterns() {
  try {
    if (!fs.existsSync(patternsPath)) return [];
    const raw = fs.readFileSync(patternsPath, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function savePatterns(patterns) {
  fs.mkdirSync(path.dirname(patternsPath), { recursive: true });
  fs.writeFileSync(patternsPath, JSON.stringify(patterns, null, 2) + '\\n', 'utf8');
}

function createSnapshot(trigger, summary, filePaths) {
  const revisionId = \`rev-\${new Date().toISOString().replace(/[:.]/g, '-')}\`;
  const revDir = path.join(historyDir, revisionId);
  fs.mkdirSync(revDir, { recursive: true });
  const captured = {};
  for (const relPath of filePaths) {
    const absPath = path.join(projectDir, relPath);
    if (fs.existsSync(absPath)) {
      captured[relPath] = fs.readFileSync(absPath, 'utf8');
    } else {
      captured[relPath] = null;
    }
  }
  fs.writeFileSync(
    path.join(revDir, 'manifest.json'),
    JSON.stringify({ revisionId, timestamp: new Date().toISOString(), trigger, summary, beforeFiles: captured }, null, 2),
    'utf8'
  );
  return revisionId;
}

const TOOLS = [
  {
    name: 'search_patterns',
    description: 'Search learned patterns in .claude/patterns/patterns.json matching a goal or keyword.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Goal description or domain keyword' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_minimal_blueprint',
    description: 'Return the highest-efficiency pattern entry for a domain.',
    inputSchema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: 'Target domain such as general, research, automation, codebase-improvement' },
      },
    },
  },
  {
    name: 'record_outcome',
    description: 'Save a new or updated self-improved pattern after creating a history snapshot.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        domain: { type: 'string' },
        triggers: { type: 'array', items: { type: 'string' } },
        recommendedAgents: { type: 'array', items: { type: 'string' } },
        recommendedSkills: { type: 'array', items: { type: 'string' } },
        observedSteps: { type: 'number' },
        strategySummary: { type: 'string' },
      },
      required: ['id', 'observedSteps', 'strategySummary'],
    },
  },
];

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\\n');
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }

  const { id, method, params } = req;
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'pattern-memory', version: '1.0.0' },
      },
    });
    return;
  }

  if (method === 'notifications/initialized') return;

  if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    return;
  }

  if (method === 'tools/call') {
    const toolName = params?.name;
    const args = params?.arguments || {};
    const patterns = loadPatterns();

    if (toolName === 'search_patterns') {
      const q = String(args.query || '').toLowerCase();
      const scored = patterns
        .map((p) => {
          const hay = [p.name, p.domain, p.strategySummary, ...(p.triggers || [])].join(' ').toLowerCase();
          let score = 0;
          for (const token of q.split(/\\s+/).filter(Boolean)) {
            if (hay.includes(token)) score += 2;
          }
          return { pattern: p, score };
        })
        .sort((a, b) => b.score - a.score || a.pattern.avgSteps - b.pattern.avgSteps);

      send({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(scored.slice(0, 3).map((s) => s.pattern), null, 2) }],
        },
      });
      return;
    }

    if (toolName === 'get_minimal_blueprint') {
      const domain = String(args.domain || '').toLowerCase();
      const filtered = domain
        ? patterns.filter((p) => p.domain.toLowerCase().includes(domain))
        : patterns;
      const best = (filtered.length ? filtered : patterns).sort((a, b) => a.avgSteps - b.avgSteps)[0] || null;
      send({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(best, null, 2) }] },
      });
      return;
    }

    if (toolName === 'record_outcome') {
      const revId = createSnapshot('mcp_record_outcome', \`Update pattern \${args.id}\`, ['.claude/patterns/patterns.json']);
      const idx = patterns.findIndex((p) => p.id === args.id);
      const steps = Number(args.observedSteps) || 5;
      const today = new Date().toISOString().slice(0, 10);

      if (idx >= 0) {
        const cur = patterns[idx];
        const nextCount = (cur.successCount || 0) + 1;
        const nextAvg = Number((((cur.avgSteps || steps) * (cur.successCount || 1) + steps) / nextCount).toFixed(1));
        patterns[idx] = {
          ...cur,
          name: args.name || cur.name,
          domain: args.domain || cur.domain,
          triggers: args.triggers || cur.triggers,
          recommendedAgents: args.recommendedAgents || cur.recommendedAgents,
          recommendedSkills: args.recommendedSkills || cur.recommendedSkills,
          minimalSteps: Math.min(cur.minimalSteps || steps, steps),
          successCount: nextCount,
          avgSteps: nextAvg,
          lastUpdated: today,
          strategySummary: args.strategySummary || cur.strategySummary,
        };
      } else {
        patterns.push({
          id: String(args.id),
          name: args.name || String(args.id),
          domain: args.domain || 'general',
          triggers: args.triggers || [],
          recommendedAgents: args.recommendedAgents || ['orchestrator', 'analyzer'],
          recommendedSkills: args.recommendedSkills || ['auto-setup', 'self-improve'],
          minimalSteps: steps,
          successCount: 1,
          avgSteps: steps,
          lastUpdated: today,
          strategySummary: String(args.strategySummary || ''),
        });
      }
      savePatterns(patterns);
      send({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ updated: true, revisionId: revId, totalPatterns: patterns.length }) }],
        },
      });
      return;
    }

    send({ jsonrpc: '2.0', id, error: { code: -32601, message: \`Unknown tool: \${toolName}\` } });
  }
});
`;

  const patternsJson = JSON.stringify(patterns, null, 2);

  const agentsMdContent = `# ${projectName} — Codex / 汎用エージェント共通ルール

このプロジェクトは Attractor Studio の自己改善構成（\`.claude/\` 共通記憶庫）を採用しています。

## 必須ルール
1. 作業開始前に \`.claude/patterns/patterns.json\` を確認し、類似タスクの最短手順に沿って実装する。
2. ファイル更新や設定変更は最小限に抑え、既存コードと型整合性を保つ。
3. 完了後は実施した主要ステップと変更点を \`.claude/logs/actions.jsonl\` の方針に沿って簡潔に記録する。
`;

  const geminiMdContent = `# ${projectName} — Gemini CLI 自律運用ルール

このプロジェクトでは \`mcp-pattern-server/index.mjs\`（\`pattern-memory\` MCP）および \`.claude/patterns/patterns.json\` を共有記憶として利用します。

## 行動指針
1. 着手前に \`search_patterns\` MCP ツールまたは \`.claude/patterns/patterns.json\` を参照して最短ルートを選ぶ。
2. 仕様が曖昧な点や破壊的変更の前には必ずユーザーへ確認を求める。
3. 変更履歴は \`.claude/history/\` に保存されるため、破壊を恐れず段階的に検証しながら前進する。
`;

  const geminiSettingsJson = JSON.stringify(
    {
      mcpServers: {
        'pattern-memory': {
          command: 'node',
          args: ['./mcp-pattern-server/index.mjs'],
        },
      },
    },
    null,
    2
  );

  return [
    {
      path: 'CLAUDE.md',
      category: 'claude_md',
      content: claudeMdContent,
      status: existingClaudeMd ? 'modified' : 'added',
      summary: 'Claude Code 用の常時原則と自己改善ループの起動ルール',
    },
    {
      path: 'AGENTS.md',
      category: 'claude_md',
      content: agentsMdContent,
      status: 'added',
      summary: 'OpenAI Codex CLI 等向けの共通プロジェクト指示書',
    },
    {
      path: 'GEMINI.md',
      category: 'claude_md',
      content: geminiMdContent,
      status: 'added',
      summary: 'Gemini CLI 向けのプロジェクト指示書とパターン共有ルール',
    },
    {
      path: '.gemini/settings.json',
      category: 'mcp',
      content: geminiSettingsJson,
      status: 'added',
      summary: 'Gemini CLI から pattern-memory MCP を利用する接続設定',
    },
    {
      path: '.mcp.json',
      category: 'mcp',
      content: mcpJson,
      status: 'added',
      summary: 'パターン記憶庫 MCP サーバー（pattern-memory）の接続設定',
    },
    {
      path: 'mcp-pattern-server/package.json',
      category: 'mcp',
      content: mcpPackageJson,
      status: 'added',
      summary: 'ゼロ依存 Node.js ESM MCP サーバーマニフェスト',
    },
    {
      path: 'mcp-pattern-server/index.mjs',
      category: 'mcp',
      content: mcpServerCode,
      status: 'added',
      summary: 'patterns.json 検索・記録・historyスナップショットを行う stdio MCP サーバー本体',
    },
    {
      path: '.claude/settings.json',
      category: 'hook',
      content: settingsJson,
      status: 'added',
      summary: 'PreToolUse / PostToolUse / SubagentStop / Stop の自動行動記録 Hook 定義',
    },
    {
      path: '.claude/hooks/record-action.mjs',
      category: 'hook',
      content: hookScript,
      status: 'added',
      summary: 'LLMコストゼロで全ツール実行を actions.jsonl へ記録する決定論的スクリプト',
    },
    {
      path: '.claude/agents/orchestrator.md',
      category: 'agent',
      content: orchestratorAgent,
      status: 'added',
      summary: '役割1: パターン照合と最小構成の自動配置を担うオーケストレーター定義',
    },
    {
      path: '.claude/agents/analyzer.md',
      category: 'agent',
      content: analyzerAgent,
      status: 'added',
      summary: '役割3: actions.jsonl を解析してパターンとスキルを洗練する分析係定義',
    },
    {
      path: '.claude/skills/auto-setup/SKILL.md',
      category: 'skill',
      content: autoSetupSkill,
      status: 'added',
      summary: '目標から最小構成へセットアップするオンデマンド手順書',
    },
    {
      path: '.claude/skills/self-improve/SKILL.md',
      category: 'skill',
      content: selfImproveSkill,
      status: 'added',
      summary: 'ログ解析からスナップショット付きで改善パッチを適用する手順書',
    },
    {
      path: '.claude/patterns/patterns.json',
      category: 'pattern',
      content: patternsJson,
      status: 'added',
      summary: '学習済みパターン記憶庫（MCP サーバー経由で照合・更新）',
    },
    {
      path: '.claude/control/directive.json',
      category: 'hook',
      content: directiveJson,
      status: 'added',
      summary: '実行中の一時中断・再開と新しい方向性指示を即時伝達する制御ファイル',
    },
  ];
}

export const ACTION_LOG_PRESETS: Array<{ id: string; label: string; description: string; logs: ActionLogEntry[] }> = [
  {
    id: 'test-retry-loop',
    label: '既存テスト修正時の手戻りログ（10ステップ）',
    description: '依存設定を確認せずテストコマンドを繰り返したセッション記録',
    logs: [
      { timestamp: '2026-12-07T00:01:02Z', event: 'PreToolUse', tool: 'Bash', target: 'npm test', status: 'ok', durationMs: 40, overview: 'テスト実行前の準備確認' },
      { timestamp: '2026-12-07T00:01:05Z', event: 'PostToolUse', tool: 'Bash', target: 'npm test', status: 'error', durationMs: 2800, note: 'Missing vitest config / env flag', overview: 'Vitest設定不足でテスト失敗' },
      { timestamp: '2026-12-07T00:01:12Z', event: 'PostToolUse', tool: 'Edit', target: 'src/utils/parser.ts', status: 'ok', durationMs: 120, overview: 'パーサー実装を修正' },
      { timestamp: '2026-12-07T00:01:18Z', event: 'PostToolUse', tool: 'Bash', target: 'npm test', status: 'error', durationMs: 2600, note: 'Same missing env flag', overview: '同じ設定不足により再失敗' },
      { timestamp: '2026-12-07T00:01:24Z', event: 'PostToolUse', tool: 'Read', target: 'package.json', status: 'ok', durationMs: 35, overview: 'スクリプトと依存構成を確認' },
      { timestamp: '2026-12-07T00:01:30Z', event: 'PostToolUse', tool: 'Read', target: 'tsconfig.json', status: 'ok', durationMs: 28, overview: 'TypeScript設定を確認' },
      { timestamp: '2026-12-07T00:01:39Z', event: 'PostToolUse', tool: 'Edit', target: 'src/utils/parser.ts', status: 'ok', durationMs: 95, overview: '型整合に合わせてパーサーを再調整' },
      { timestamp: '2026-12-07T00:01:45Z', event: 'PostToolUse', tool: 'Bash', target: 'npm run lint && npm test -- --run', status: 'ok', durationMs: 3100, overview: 'リントとテストの一括通過を確認' },
      { timestamp: '2026-12-07T00:01:50Z', event: 'SubagentStop', tool: 'analyzer', target: 'session-summary', status: 'ok', durationMs: 420, overview: '分析係がボトルネックを抽出' },
      { timestamp: '2026-12-07T00:01:52Z', event: 'Stop', tool: 'Stop', target: 'turn-complete', status: 'ok', durationMs: 12, overview: 'テスト修正タスクを完了' },
    ],
  },
  {
    id: 'redundant-search-loop',
    label: 'リサーチ・調査の重複探索ログ（8ステップ）',
    description: '同じディレクトリを複数回Grep/Globし、コンテキストを消費した調査セッション',
    logs: [
      { timestamp: '2026-12-07T00:05:01Z', event: 'PostToolUse', tool: 'Glob', target: '**/*', status: 'ok', durationMs: 410, overview: '全体ファイル一覧を広範囲スキャン' },
      { timestamp: '2026-12-07T00:05:06Z', event: 'PostToolUse', tool: 'Grep', target: 'auth', status: 'ok', durationMs: 320, overview: 'authキーワードの出現箇所を検索' },
      { timestamp: '2026-12-07T00:05:11Z', event: 'PostToolUse', tool: 'Grep', target: 'session', status: 'ok', durationMs: 290, overview: 'sessionキーワードを追加検索' },
      { timestamp: '2026-12-07T00:05:16Z', event: 'PostToolUse', tool: 'Read', target: 'src/auth.ts', status: 'error', durationMs: 20, note: 'File not found', overview: '存在しないパスを指定して読込失敗' },
      { timestamp: '2026-12-07T00:05:22Z', event: 'PostToolUse', tool: 'Glob', target: 'src/**/*auth*', status: 'ok', durationMs: 90, overview: 'src配下の認証関連ファイルを特定' },
      { timestamp: '2026-12-07T00:05:29Z', event: 'PostToolUse', tool: 'Read', target: 'server/middleware/auth.ts', status: 'ok', durationMs: 45, overview: '認証ミドルウェアの実装を確認' },
      { timestamp: '2026-12-07T00:05:40Z', event: 'PostToolUse', tool: 'Write', target: 'docs/auth-audit.md', status: 'ok', durationMs: 110, overview: '認証監査レポートを新規作成' },
      { timestamp: '2026-12-07T00:05:42Z', event: 'Stop', tool: 'Stop', target: 'turn-complete', status: 'ok', durationMs: 15, overview: '調査レポート出力を完了' },
    ],
  },
];

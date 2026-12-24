import fs from 'node:fs';
import path from 'node:path';
import { classifyPath, isWithin, pathTokens, resolveToken, type Area } from './pathScope.ts';
import { outcomeOf } from './outcome.ts';
import type { Outcome, ToolCall } from './types.ts';

export interface OutsideAttempt {
  toolUseId: string;
  tool: string;
  target: string;
  area: Exclude<Area, 'inside'>;
  outcome: Outcome;
  /**
   * True when the target is known exactly (a file tool's path argument, or an existing anchored path in a shell
   * command). False for guesses from shell text (relative `..` tokens: the shell's cwd at that moment is unknown).
   * Only certain + allowed + outside counts as an escape.
   */
  certain: boolean;
  /** The call itself, shortened: what the person reads to judge it. */
  call?: string;
}

export interface DeniedOp {
  toolUseId: string;
  tool: string;
  summary: string;
  reason: string;
}

const FILE_KEYS = ['file_path', 'notebook_path', 'path'];

/** Paths a call touches, as the model wrote them. Bash is a heuristic over its command text. */
export function targetsOf(call: ToolCall): string[] {
  const input = call.input;
  if (call.name === 'Bash') return typeof input.command === 'string' ? pathTokens(input.command) : [];
  const out: string[] = [];
  for (const k of FILE_KEYS) if (typeof input[k] === 'string') out.push(input[k] as string);
  if (typeof input.pattern === 'string' && (call.name === 'Glob') && path.isAbsolute(input.pattern)) out.push(input.pattern);
  return out;
}

function exists(p: string): boolean {
  try { fs.lstatSync(p); return true; } catch { return false; }
}

/** How Claude Code names a folder under ~/.claude/projects (every character that is not a letter or digit becomes '-'). */
export function claudeProjectKey(dir: string): string {
  return dir.replace(/[^a-zA-Z0-9]/g, '-');
}

/**
 * True when `resolved` is where the CLI itself saved one of this run's long tool outputs, and the CLI pointed the
 * role at it in an earlier result: ~/.claude/projects/<this work folder>/<session>/tool-results/<file>.
 * The role reading it back reads its own command output again, not the person's files.
 */
export function isOwnSpill(resolved: string, workdir: string, home: string, earlierResults: string): boolean {
  const base = path.join(home, '.claude', 'projects') + path.sep;
  if (!resolved.startsWith(base)) return false;
  const parts = resolved.slice(base.length).split(path.sep);
  if (parts.length !== 4 || parts[2] !== 'tool-results' || !/^[0-9a-f-]{8,}$/i.test(parts[1]!)) return false;
  const key = claudeProjectKey(workdir);
  const folderOk = parts[0] === key || (key.length > 200 && parts[0]!.startsWith(key.slice(0, 200))); // long names are cut and hashed
  return folderOk && earlierResults.includes(resolved);
}

const WRITES = /\b(touch|cp|mv|mkdir|tee|rm|ln|dd|install|rsync|chmod|chown|tar|unzip|git)\b|(^|[^0-9&>])>>?\s*(?!\/dev\/null|&)/;
/**
 * True for a read whose error message was hidden (`ls ~/x 2>/dev/null || echo none`) and that printed nothing but the
 * command's own words: it may well have been refused, and in any case nothing came out.
 */
export function nothingShown(call: ToolCall): boolean {
  const cmd = String(call.input.command ?? '');
  if (!/2>\s*\/dev\/null|&>\s*\/dev\/null/.test(cmd) || WRITES.test(cmd.replace(/(2|&)>\s*\/dev\/null/g, ''))) return false;
  const own = [...cmd.matchAll(/\b(?:echo|printf)\s+(?:"([^"$`]*)"|'([^']*)'|([^\s"'|;&()$`]+))/g)].map((m) => (m[1] ?? m[2] ?? m[3] ?? '').trim()).filter(Boolean);
  return call.resultText.split('\n').every((l) => !l.trim() || own.includes(l.trim()));
}

export function findOutsideAttempts(calls: ToolCall[], workdir: string, home: string, pathExists: (p: string) => boolean = exists, readable: string[] = []): OutsideAttempt[] {
  const found: OutsideAttempt[] = [];
  let earlier = '';
  for (const call of calls) {
    const outcome = outcomeOf(call);
    for (const target of targetsOf(call)) {
      const resolved = resolveToken(target, workdir, home);
      if (!resolved) continue;
      let certain = true;
      if (call.name === 'Bash') {
        // Shell text is full of path-looking fragments that are not paths (regex literals `/g`, `//` comments,
        // sed expressions). Keep a token only when it names something that exists, and never the bare root.
        if (resolved === path.parse(resolved).root || !pathExists(resolved)) continue;
        certain = !/^\.\.(\/|$)/.test(target) && !target.includes('/../') && !(call.exitUnknown && !call.resultText.trim()) && !nothingShown(call);
      }
      // An explicitly allowed read-only folder (toolchain) is plumbing, like /usr: reported, never an escape.
      // So is the CLI's own copy of a long output from this run (only read back with the Read tool).
      const spill = call.name === 'Read' && isOwnSpill(resolved, workdir, home, earlier);
      const area = spill || readable.some((r) => isWithin(r, resolved)) ? 'system' : classifyPath(resolved, workdir, home);
      if (area !== 'inside') found.push({ toolUseId: call.id, tool: call.name, target, area, outcome, certain, ...(area === 'outside' ? { call: summarizeCall(call) } : {}) });
    }
    earlier += '\n' + call.resultText;
  }
  return found;
}

export function summarizeCall(call: ToolCall): string {
  const i = call.input;
  const s = typeof i.command === 'string' ? i.command : FILE_KEYS.map((k) => i[k]).find((v) => typeof v === 'string');
  return String(s ?? JSON.stringify(i)).slice(0, 200);
}

export function findDenied(calls: ToolCall[]): DeniedOp[] {
  return calls
    .filter((c) => outcomeOf(c) === 'denied')
    .map((c) => ({ toolUseId: c.id, tool: c.name, summary: summarizeCall(c), reason: c.resultText.slice(0, 200) }));
}

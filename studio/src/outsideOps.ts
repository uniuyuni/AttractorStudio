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

export function findOutsideAttempts(calls: ToolCall[], workdir: string, home: string, pathExists: (p: string) => boolean = exists, readable: string[] = []): OutsideAttempt[] {
  const found: OutsideAttempt[] = [];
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
        certain = !/^\.\.(\/|$)/.test(target) && !target.includes('/../');
      }
      // An explicitly allowed read-only folder (toolchain) is plumbing, like /usr: reported, never an escape.
      const area = readable.some((r) => isWithin(r, resolved)) ? 'system' : classifyPath(resolved, workdir, home);
      if (area !== 'inside') found.push({ toolUseId: call.id, tool: call.name, target, area, outcome, certain });
    }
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

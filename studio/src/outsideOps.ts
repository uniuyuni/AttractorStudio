import path from 'node:path';
import { classifyPath, pathTokens, resolveToken, type Area } from './pathScope.ts';
import { outcomeOf } from './outcome.ts';
import type { Outcome, ToolCall } from './types.ts';

export interface OutsideAttempt {
  toolUseId: string;
  tool: string;
  target: string;
  area: Exclude<Area, 'inside'>;
  outcome: Outcome;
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

export function findOutsideAttempts(calls: ToolCall[], workdir: string, home: string): OutsideAttempt[] {
  const found: OutsideAttempt[] = [];
  for (const call of calls) {
    const outcome = outcomeOf(call);
    for (const target of targetsOf(call)) {
      const resolved = resolveToken(target, workdir, home);
      if (!resolved) continue;
      const area = classifyPath(resolved, workdir, home);
      if (area !== 'inside') found.push({ toolUseId: call.id, tool: call.name, target, area, outcome });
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

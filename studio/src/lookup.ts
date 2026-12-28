/**
 * What the concierge looks up on the web, for the project chat and for the talk before a project exists. It runs in the
 * web profile of the external researcher: search and page reading, no shell, nothing outside its empty folder. What it
 * looked at is read from the log of its work, never taken from its own word.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseClaudeLog } from './adapters/claude.ts';
import { PROMPTS_DIR } from './prompts.ts';
import { layout } from './runDir.ts';

/** A page the answer rests on. */
export interface Source { title: string; url: string }
const MAX_SOURCES = 8;

/** How to look things up: the same part in both prompts. */
export const lookupRules = () => fs.readFileSync(path.join(PROMPTS_DIR, 'lookup.md'), 'utf8').trim();

function webCalls(log: string) {
  let text: string;
  try { text = fs.readFileSync(log, 'utf8'); } catch { return []; }
  return parseClaudeLog(text).toolCalls.filter((c) => c.name === 'WebSearch' || c.name === 'WebFetch');
}

/** The pages an answer really opened. */
export const openedPages = (recordPath: string): string[] =>
  webCalls(recordPath.replace(/\.record\.json$/, '.jsonl')).filter((c) => c.name === 'WebFetch' && !c.isError && !c.permissionDenied).map((c) => String(c.input.url ?? ''));

/** What the answer that is being written looks up right now; `dir` is where the concierge's records go. */
export function lookingUp(dir: string): string | null {
  const runs = path.join(dir, 'runs');
  let id: string | undefined;
  try { id = fs.readdirSync(runs).sort().at(-1); } catch { return null; }
  const last = id ? webCalls(layout.roundLog({ root: path.join(runs, id), id }, 1, 'concierge')).at(-1) : undefined;
  if (!last) return null;
  const search = last.name === 'WebSearch';
  return `${search ? '検索' : 'ページ'}: ${String((search ? last.input.query : last.input.url) ?? '').slice(0, 120)}`;
}

const samePage = (u: string) => u.replace(/#.*$/, '').replace(/\/$/, '');
/** The sources an answer names: only pages that were opened count. */
export function checkSources(raw: unknown, opened: string[]): { sources: Source[]; problem: string | null } {
  const pages = new Set(opened.map(samePage));
  const named = (Array.isArray(raw) ? raw : []).filter((x) => typeof x?.url === 'string' && /^https?:\/\//.test(x.url));
  const real = named.filter((x) => pages.has(samePage(x.url)));
  return {
    sources: real.slice(0, MAX_SOURCES).map((x) => ({ title: String(x.title || x.url).slice(0, 120), url: x.url })),
    problem: real.length < named.length ? '実際には開いていないページが出典に挙がっていたので、除きました' : null,
  };
}

/**
 * Talking a new project over before it exists. The same confined concierge as in the project chat, asked with another
 * prompt: it sees the talk and what stands in the fields of the page, and may answer with a draft of those fields. Only
 * the person's press puts a draft into the page. It may look things up: it runs in the web profile of the external
 * researcher (search and page reading, no shell, nothing outside its empty folder). When the project is made, the talk moves into its chat.
 *
 *   person's message + the page's fields -> <home>/cache/consult -> `studio consult` -> reply.json -> talk.jsonl
 */
import fs from 'node:fs';
import path from 'node:path';
import { appendChat, askConcierge, MAX_MESSAGE, questionOf, unreadable, type ChatEntry, type ConciergeLaunch } from './chat.ts';
import { parseClaudeLog } from './adapters/claude.ts';
import { parseCriteria, renderCriteria, type CriterionItem } from './criteria.ts';
import { cacheDir, writeJson } from './places.ts';
import { NAME_RE } from './projects.ts';
import { PROMPTS_DIR, renderTemplate } from './prompts.ts';
import { layout } from './runDir.ts';

/** The fields of the page that a draft can fill. Only what is there is meant to change. */
export interface Draft { name?: string; title?: string; wish?: string; spec?: string; criteria?: CriterionItem[] }
export interface ConsultEntry extends Omit<ChatEntry, 'proposal' | 'run' | 'toRun'> { draft?: Draft; sources?: Source[] }
/** A page the answer rests on. */
export interface Source { title: string; url: string }

const LIMITS = { title: 60, wish: MAX_MESSAGE, spec: 20_000 } as const;
const MAX_CRITERIA = 30;
const MAX_SOURCES = 8;
/** Reading pages costs more than talking. */
export const CONSULT_BUDGET_USD = 0.6;

export const consultDir = (home: string) => path.join(cacheDir(home), 'consult');
export const consultGui = (home: string) => path.join(consultDir(home), 'gui.json');
const talkFile = (home: string) => path.join(consultDir(home), 'talk.jsonl');
const formFile = (home: string) => path.join(consultDir(home), 'form.json');

export function readTalk(home: string): ConsultEntry[] {
  let text: string;
  try { text = fs.readFileSync(talkFile(home), 'utf8'); } catch { return []; }
  return text.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as ConsultEntry]; } catch { return []; } });
}
const append = (home: string, e: ConsultEntry) => fs.appendFileSync(talkFile(home), JSON.stringify(e) + '\n');

/** The person's message, with the fields as they stand on the page. */
export function askConsult(home: string, text: string, form: unknown, at: string): void {
  writeJson(formFile(home), readForm(form));
  append(home, { at, from: 'person', text });
}

/** Forgets the talk (the records of what was spent stay). */
export function clearTalk(home: string): void { for (const f of [talkFile(home), formFile(home)]) fs.rmSync(f, { force: true }); }

/** The talk goes into the chat of the project that came out of it. */
export function handOver(home: string, runsRoot: string): void {
  for (const { at, from, text, costUsd } of readTalk(home)) appendChat(runsRoot, { at, from, text, ...(costUsd === undefined ? {} : { costUsd }) });
  clearTalk(home);
}

/** The web calls of an answer, from its log: what it searched for and the pages it really opened. */
function webCalls(log: string): { opened: string[]; now: string | null } {
  let text: string;
  try { text = fs.readFileSync(log, 'utf8'); } catch { return { opened: [], now: null }; }
  const calls = parseClaudeLog(text).toolCalls.filter((c) => c.name === 'WebSearch' || c.name === 'WebFetch');
  const last = calls.at(-1);
  const arg = String((last?.name === 'WebSearch' ? last.input.query : last?.input.url) ?? '').slice(0, 120);
  return { opened: calls.filter((c) => c.name === 'WebFetch' && !c.isError && !c.permissionDenied).map((c) => String(c.input.url ?? '')), now: last ? `${last.name === 'WebSearch' ? '検索' : 'ページ'}: ${arg}` : null };
}
/** What the answer that is being written looks up right now. */
export function lookingUp(home: string): string | null {
  const runs = path.join(consultDir(home), 'runs');
  let id: string | undefined;
  try { id = fs.readdirSync(runs).sort().at(-1); } catch { return null; }
  return id ? webCalls(layout.roundLog({ root: path.join(runs, id), id }, 1, 'concierge')).now : null;
}
const samePage = (u: string) => u.replace(/#.*$/, '').replace(/\/$/, '');

/** What the page sent: taken as text, never refused (half-filled rows are normal while the person is still writing). */
function readForm(raw: any): Draft {
  const text = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
  return {
    name: text(raw?.name, 40), title: text(raw?.title, LIMITS.title), wish: text(raw?.wish, LIMITS.wish), spec: text(raw?.spec, LIMITS.spec),
    criteria: (Array.isArray(raw?.criteria) ? raw.criteria : []).slice(0, MAX_CRITERIA).map((c: any) => ({ id: text(c?.id, 20), text: text(c?.text, 500), how: text(c?.how, 500), required: c?.required !== false })),
  };
}

export function consultPrompt(talk: ConsultEntry[], form: Draft, today: string): string {
  const lines = talk.slice(-30).map((e) => `[${e.at.slice(0, 16)}] ${e.from === 'person' ? 'Person' : e.from === 'concierge' ? 'You' : 'Studio'}: ${e.text}${e.question ? `\n  (you asked: ${e.question.q} / ${e.question.options.join(' / ')})` : ''}${e.sources ? `\n  (sources: ${e.sources.map((x) => x.url).join(' ')})` : ''}${e.draft ? `\n  (with a draft of: ${Object.keys(e.draft).join(', ')})` : ''}`).join('\n');
  const fields = [
    `- name: ${form.name || '(empty)'}`, `- title: ${form.title || '(empty)'}`, `\n### wish\n${form.wish || '(empty)'}`, `\n### spec\n${form.spec || '(empty)'}`,
    `\n### criteria\n${form.criteria?.length ? renderCriteria({ schema: 1, title: '', items: form.criteria }) : '(empty)'}`,
  ].join('\n');
  return renderTemplate(fs.readFileSync(path.join(PROMPTS_DIR, 'consult.md'), 'utf8'), { talk: lines || '(empty)', form: fields, today });
}

/** Checks reply.json: without "reply" it is unusable; a field of the draft that is wrong is dropped, with its reason; a source counts only when the page was opened. */
export function checkConsult(raw: unknown, opened: string[] = []): { entry: Omit<ConsultEntry, 'at' | 'from'> | null; problems: string[] } {
  const o = raw as Record<string, any> | null;
  if (typeof o !== 'object' || o === null || typeof o.reply !== 'string' || !o.reply.trim()) return { entry: null, problems: ['reply.json に返事の文がありません'] };
  const entry: Omit<ConsultEntry, 'at' | 'from'> = { text: o.reply.trim().slice(0, MAX_MESSAGE) };
  const problems: string[] = [];
  if (o.question !== undefined) { const q = questionOf(o.question); if (q) entry.question = q; else problems.push('質問の形が正しくありません'); }
  const pages = new Set(opened.map(samePage));
  const named = (Array.isArray(o.sources) ? o.sources : []).filter((x: any) => typeof x?.url === 'string' && /^https?:\/\//.test(x.url));
  const sources = named.filter((x: any) => pages.has(samePage(x.url))).slice(0, MAX_SOURCES).map((x: any) => ({ title: String(x.title || x.url).slice(0, 120), url: x.url }));
  if (sources.length) entry.sources = sources;
  if (named.some((x: any) => !pages.has(samePage(x.url)))) problems.push('実際には開いていないページが出典に挙がっていたので、除きました');
  const d = o.draft;
  if (typeof d === 'object' && d !== null) {
    const draft: Draft = {};
    if (d.name !== undefined) { if (typeof d.name === 'string' && NAME_RE.test(d.name)) draft.name = d.name; else problems.push('名前は、英小文字・数字・ハイフンで40文字までです'); }
    for (const [k, label] of [['title', '表示名'], ['wish', '要望'], ['spec', '仕様']] as const) {
      const v = d[k];
      if (v === undefined || v === '') continue;
      if (typeof v !== 'string' || !v.trim() || v.trim().length > LIMITS[k]) problems.push(`${label}は、${LIMITS[k]}文字までの文にしてください`); else draft[k] = v.trim();
    }
    if (d.criteria !== undefined && !(Array.isArray(d.criteria) && !d.criteria.length)) {
      try {
        const { items } = parseCriteria({ schema: 1, title: 'draft', items: d.criteria });
        if (items.length > MAX_CRITERIA) throw new Error(`合格基準は${MAX_CRITERIA}個までです`);
        draft.criteria = items;
      } catch (e) { problems.push((e as Error).message); }
    }
    if (Object.keys(draft).length) entry.draft = draft;
  }
  if (problems.length) entry.problems = problems;
  return { entry, problems: [] };
}

/** Answers the newest message. Nothing is written when the talk was cleared or moved into a project meanwhile (null). */
export async function answerConsult(o: { home: string; model: string; launch: ConciergeLaunch; now?: () => string }): Promise<ConsultEntry | null> {
  const now = o.now ?? (() => new Date().toISOString());
  const talk = readTalk(o.home);
  const last = talk.at(-1);
  if (last?.from !== 'person') throw new Error('there is no message to answer');
  let form: Draft;
  try { form = JSON.parse(fs.readFileSync(formFile(o.home), 'utf8')) as Draft; } catch { form = {}; }
  const asked = await askConcierge({ dir: consultDir(o.home), scratchIn: path.join(cacheDir(o.home), 'snapshots'), home: o.home, label: 'consult', at: now(), prompt: consultPrompt(talk, form, now().slice(0, 10)), model: o.model, launch: o.launch, web: true, budgetUsd: CONSULT_BUDGET_USD });
  let entry: ConsultEntry;
  if ('refused' in asked) entry = { at: now(), from: 'studio', text: asked.refused, ...(asked.costUsd === undefined ? {} : { costUsd: asked.costUsd }) };
  else {
    const chk = checkConsult(asked.raw, webCalls(asked.recordPath.replace(/\.record\.json$/, '.jsonl')).opened);
    entry = chk.entry ? { at: now(), from: 'concierge', ...chk.entry, costUsd: asked.costUsd } : { at: now(), from: 'studio', text: unreadable(chk.problems), costUsd: asked.costUsd };
  }
  if (readTalk(o.home).at(-1)?.at !== last.at) return null;
  append(o.home, entry);
  return entry;
}

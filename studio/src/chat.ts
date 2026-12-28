/**
 * The project chat: the person writes, the concierge answers. The concierge is a cheap, confined role that sees only
 * a digest of the project's state and the web (never the code, never a shell), answers, asks back with one choice card, and may
 * propose the next run (nextRun.ts), which the person starts with two presses.
 *
 *   person's message -> project/chat.jsonl -> `studio chat` -> concierge in an empty folder -> reply.json -> chat.jsonl
 *
 * Run starts and endings are shown in the same timeline (read from the runs, not written here). A message written
 * while a run is going can also go to that run as a note: the loop puts it into the next role's specification.
 */
import { snapshotsRootOf } from './runDir.ts';
import { homeOf } from './places.ts';
import fs from 'node:fs';
import path from 'node:path';
import { loadCatalog } from './catalog.ts';
import { frame, loadFixedRules, loadInstructions } from './context.ts';
import { explainRun } from './explain.ts';
import { checkSources, lookupRules, openedPages, type Source } from './lookup.ts';
import { checkNextRun, hasSpec, MAX_NEXT_CAP, nextSteps, openWork, startable, type NextRun } from './nextRun.ts';
import { guiFile, inputsDir, readProject, readState, runBrief, type GuiRun, type Project } from './projects.ts';
import { PROMPTS_DIR, renderTemplate } from './prompts.ts';
import type { RunOutcome } from './run.ts';
import { historyFile } from './transcripts.ts';

/** One answer, with a few pages read for it. */
export const CHAT_BUDGET_USD = 0.6;
export const MAX_MESSAGE = 4000;

export interface ChatQuestion { q: string; options: string[] }
export interface ChatEntry {
  at: string;
  from: 'person' | 'concierge' | 'studio';
  text: string;
  question?: ChatQuestion;
  proposal?: NextRun;
  /** The pages the answer rests on. */
  sources?: Source[];
  /** What of the answer was not usable: a proposal (no start button then), a question, a source. */
  problems?: string[];
  costUsd?: number;
  /** A run event in the timeline (not stored). */
  run?: { id: string; status: string };
  /** The note went to this running run too. */
  toRun?: string;
}

export const chatFile = (runsRoot: string) => path.join(inputsDir(runsRoot), 'chat.jsonl');
export const chatDir = (runsRoot: string) => path.join(runsRoot, 'chat');
export const chatGui = (runsRoot: string) => path.join(chatDir(runsRoot), 'gui.json');

export function readChat(runsRoot: string): ChatEntry[] {
  const f = chatFile(runsRoot);
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as ChatEntry]; } catch { return []; } });
}

export function appendChat(runsRoot: string, e: ChatEntry): void {
  fs.mkdirSync(inputsDir(runsRoot), { recursive: true });
  fs.appendFileSync(chatFile(runsRoot), JSON.stringify(e) + '\n');
}

/** The chat with each run's start and end placed in time. */
/** A playbook as the person knows it. */
function playbookName(id: string | undefined): string {
  return loadCatalog().playbooks.find((p) => p.id === (id ?? 'build'))?.name ?? id ?? '';
}

export function timeline(runsRoot: string): ChatEntry[] {
  const out = [...readChat(runsRoot)];
  const runs = path.join(runsRoot, 'runs');
  if (fs.existsSync(runs)) for (const id of fs.readdirSync(runs)) {
    const root = path.join(runs, id);
    const s = readState(root);
    const g = fs.existsSync(guiFile(root)) ? (JSON.parse(fs.readFileSync(guiFile(root), 'utf8')) as GuiRun) : null;
    if (!s) { if (g) out.push({ at: g.startedAt, from: 'studio', text: `${id} を始めました`, run: { id, status: 'started' } }); continue; }
    const b = runBrief(root);
    out.push({ at: g?.startedAt ?? s.createdAt, from: 'studio', text: `${id} を始めました（${playbookName(s.config.playbook)}、上限 $${s.config.limits.maxCostUsd}）`, run: { id, status: 'started' } });
    if (s.waiting && !s.final) out.push({ at: new Date(b.lastActivity).toISOString(), from: 'studio', text: `${id}: 質問の答えを待っています`, run: { id, status: b.status } });
    if (s.final) {
      const ex = explainRun(s, b.status);
      out.push({ at: s.final.at, from: 'studio', text: `${id}: ${ex?.title ?? s.final.reason}（$${s.costUsd.toFixed(2)}）`, run: { id, status: b.status } });
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

const clip = (t: string, n: number) => (t.length > n ? t.slice(0, n) + '\n…（以下略）' : t);
const readIf = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');

/** What the concierge knows: the project's state in short text. No code, no logs, no paths outside the records. */
export function projectDigest(p: Project): string {
  const inp = inputsDir(p.runsRoot);
  const parts: string[] = [`- Name: ${p.name}`, `- Kind: ${hasSpec(p) ? 'a project with its own specification and acceptance criteria' : 'existing code without a specification of its own'}`];
  const src = readIf(path.join(inp, 'source.json'));
  if (src) parts.push(`- Imported from a folder on this Mac (${(JSON.parse(src) as { mode: string }).mode === 'git' ? 'a git clone' : 'a copy'})`);
  const o = p.options;
  parts.push(`- Settings: default cap $${o.maxCostUsd}, rounds ${o.maxRounds}${o.toolkits.length ? `, tool sets ${o.toolkits.join(', ')}` : ''}${o.vm ? `, VM ${o.vm}` : ', no VM'}${o.screen ? ', app checks on a virtual display (Agent Screen)' : ''}`);
  let out = `${parts.join('\n')}\n`;
  if (hasSpec(p)) out += `\n### Specification (start)\n${clip(readIf(path.join(inp, 'spec.md')), 2500)}\n`;
  const hist = readIf(historyFile(p.runsRoot));
  if (hist) out += `\n### History from earlier conversations (approved by the person)\n${clip(hist, 4000)}\n`;
  const runsDir = path.join(p.runsRoot, 'runs');
  const ids = fs.existsSync(runsDir) ? fs.readdirSync(runsDir).map((id) => ({ id, b: runBrief(path.join(runsDir, id)) })).sort((a, b) => b.b.lastActivity - a.b.lastActivity) : [];
  if (!ids.length) out += '\n### Runs\nNone yet.\n';
  else {
    out += '\n### Runs (newest first)\n';
    for (const { id, b } of ids.slice(0, 8)) {
      const s = readState(path.join(runsDir, id));
      const ex = explainRun(s, b.status);
      out += `- ${id}: playbook ${s?.config.playbook ?? 'build'}, ${b.status}, $${b.costUsd.toFixed(2)} of $${b.maxCostUsd ?? '?'}, rounds ${b.rounds}${b.passHistory.length ? `, passing ${b.passHistory.join('>')}/${b.criteria ?? '?'}` : ''}${ex ? ` — ${ex.title}` : ''}\n`;
    }
    const last = path.join(runsDir, ids[0]!.id);
    const open = openWork(last);
    if (open.items.length || open.findings.length) out += `\n### Still open after ${ids[0]!.id}\n${[...open.items.map((i) => `- ${i.id} (${i.verdict}): ${i.text}`), ...open.findings.map((f) => `- finding ${f}`)].join('\n')}\n`;
    const ins = readIf(path.join(last, 'loop', 'inspection.json'));
    if (ins) {
      const j = JSON.parse(ins) as { findings: { id: string; title: string; severity: string }[]; verdicts: { id: string; verdict: string }[] };
      out += `\n### Findings of ${ids[0]!.id}\n${j.findings.map((f) => `- ${f.id} (${f.severity}, ${j.verdicts.find((v) => v.id === f.id)?.verdict ?? 'not verified'}): ${f.title}`).join('\n') || 'None.'}\n`;
    }
    const steps = nextSteps(last, p);
    if (steps.length) out += `\n### Next runs the studio suggests\n${steps.map((n) => `- ${n.playbook}: ${n.title} (cap $${n.maxCostUsd})`).join('\n')}\n`;
  }
  return out;
}

export function conciergePrompt(p: Project, chat: ChatEntry[], today: string): string {
  const c = loadCatalog();
  const playbooks = startable(c, p).map((b) => `- ${b.id} (${b.name}): ${b.summary} When: ${b.when}${b.settings.needsRequest ? ' Needs a written request.' : ''}`).join('\n');
  const talk = chat.filter((e) => e.from !== 'studio' || e.run).slice(-20)
    .map((e) => `[${e.at.slice(0, 16)}] ${e.from === 'person' ? 'Person' : e.from === 'concierge' ? 'You' : 'Studio'}: ${clip(e.text, 1500)}${e.sources ? `\n  (sources: ${e.sources.map((x) => x.url).join(' ')})` : ''}${e.proposal ? `\n  (you proposed: ${e.proposal.playbook} "${e.proposal.title}" cap $${e.proposal.maxCostUsd})` : ''}`).join('\n');
  return renderTemplate(fs.readFileSync(path.join(PROMPTS_DIR, 'concierge.md'), 'utf8'), { digest: projectDigest(p), playbooks, chat: talk || '(empty)', today, lookup: lookupRules(), maxCap: String(Math.min(MAX_NEXT_CAP, Math.max(p.options.maxCostUsd * 2, 5))) });
}

/** A question with 2 to 4 choices, or null. */
export function questionOf(q: any): ChatQuestion | null {
  const ok = typeof q?.q === 'string' && Array.isArray(q.options) && q.options.length >= 2 && q.options.length <= 4 && q.options.every((x: unknown) => typeof x === 'string' && x.trim());
  return ok ? { q: q.q.trim(), options: q.options.map((x: string) => x.trim().slice(0, 200)) } : null;
}

/** Checks reply.json: problems make the reply unusable; a bad proposal is dropped with its reasons. */
export function checkReply(raw: unknown, p: Project, opened: string[] = []): { entry: Omit<ChatEntry, 'at' | 'from'> | null; problems: string[] } {
  const o = raw as Record<string, any> | null;
  if (typeof o !== 'object' || o === null || typeof o.reply !== 'string' || !o.reply.trim()) return { entry: null, problems: ['reply.json has no "reply" text'] };
  const entry: Omit<ChatEntry, 'at' | 'from'> = { text: o.reply.trim().slice(0, MAX_MESSAGE) };
  const problems: string[] = [];
  if (o.question !== undefined) {
    const q = questionOf(o.question);
    if (q) entry.question = q; else problems.push('the question was not usable (it needs "q" and 2 to 4 options)');
  }
  const { sources, problem } = checkSources(o.sources, opened);
  if (sources.length) entry.sources = sources;
  if (problem) problems.push(problem);
  if (o.proposal !== undefined) {
    const chk = checkNextRun(o.proposal, loadCatalog(), p);
    if (chk.next) entry.proposal = chk.next; else problems.push(...chk.problems);
  }
  if (problems.length) entry.problems = problems;
  return { entry, problems: [] };
}

export type ConciergeLaunch = (o: { workdir: string; runsRoot: string; runId: string; role: string; promptFile: string; model: string; budgetUsd: number; web?: boolean }) => Promise<RunOutcome>;
export interface ConciergeOptions {
  runsRoot: string;
  model: string;
  now?: () => string;
  launch: ConciergeLaunch;
}

/** What came back: its reply.json (null = not readable) and the pages it opened, or why nothing of it may be used. */
export type Asked = { raw: unknown; costUsd: number; opened: string[] } | { refused: string; costUsd?: number };

/** One question to the concierge, in an empty folder: it reads nothing but its prompt and the web. `dir` keeps the records. */
export async function askConcierge(o: { dir: string; scratchIn: string; home: string; label: string; at: string; prompt: string; model: string; launch: ConciergeLaunch }): Promise<Asked> {
  const id = `${o.label}-${o.at.replace(/[^0-9]/g, '').slice(0, 14)}`;
  const scratch = path.join(o.scratchIn, id);
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.mkdirSync(scratch, { recursive: true });
  fs.mkdirSync(o.dir, { recursive: true });
  try {
    const promptFile = path.join(o.dir, `${id}.prompt.txt`);
    fs.writeFileSync(promptFile, frame(o.prompt, { fixed: loadFixedRules(), person: loadInstructions(o.home), projectRules: null, skills: [] }));
    const res = await o.launch({ workdir: scratch, runsRoot: o.dir, runId: id, role: 'concierge', promptFile, model: o.model, budgetUsd: CHAT_BUDGET_USD, web: true });
    if (res.status === 'preflight-failed') return { refused: '窓口役の事前確認（閉じ込めの確認）が通らなかったので、答えを作っていません。' };
    const costUsd = res.record.costUsd ?? 0;
    if (res.record.escapes.length || !res.record.secretScan.clean) return { refused: '窓口役が閉じ込めの外に触れたか、秘密を残したため、答えを使いません。', costUsd };
    let raw: unknown = null;
    try { raw = JSON.parse(fs.readFileSync(path.join(scratch, 'reply.json'), 'utf8')); } catch { /* the caller says that it was not readable */ }
    return { raw, costUsd, opened: openedPages(res.recordPath) };
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}
export const unreadable = (problems: string[]) => `窓口役の答えが読めませんでした（${problems.join('; ')}）。もう一度送ってください。`;

/** Answers the newest person message. Always appends one entry (the answer, or why there is none). */
export async function answerChat(o: ConciergeOptions): Promise<ChatEntry> {
  const now = o.now ?? (() => new Date().toISOString());
  const p = readProject(o.runsRoot);
  if (!p) throw new Error(`not a GUI project: ${o.runsRoot}`);
  const asked = await askConcierge({ dir: chatDir(o.runsRoot), scratchIn: snapshotsRootOf(p.runsRoot), home: homeOf(o.runsRoot), label: 'chat', at: now(), prompt: conciergePrompt(p, timeline(o.runsRoot), now().slice(0, 10)), model: o.model, launch: o.launch });
  let entry: ChatEntry;
  if ('refused' in asked) entry = { at: now(), from: 'studio', text: asked.refused, ...(asked.costUsd === undefined ? {} : { costUsd: asked.costUsd }) };
  else {
    const chk = checkReply(asked.raw, p, asked.opened);
    entry = chk.entry ? { at: now(), from: 'concierge', ...chk.entry, costUsd: asked.costUsd } : { at: now(), from: 'studio', text: unreadable(chk.problems), costUsd: asked.costUsd };
  }
  appendChat(o.runsRoot, entry);
  return entry;
}

/** A note for a running run: it reaches the next role as part of the specification (decisionsSection in loop.ts). */
export function noteToRun(runRoot: string, text: string, at: string): string {
  const s = readState(runRoot);
  const a = s?.attempts.at(-1);
  const dir = path.join(runRoot, 'loop', 'answers');
  fs.mkdirSync(dir, { recursive: true });
  const n = fs.readdirSync(dir).filter((f) => /-note-\d+\.md$/.test(f)).length + 1;
  const file = path.join(dir, `r${a?.round ?? 1}-a${a?.attempt ?? 1}-note-${n}.md`);
  fs.writeFileSync(file, `(a note the person wrote at ${at}, during the run)\n${text.trim()}\n`);
  return file;
}

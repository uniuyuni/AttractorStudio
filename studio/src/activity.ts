/**
 * What the role that is running right now is doing, read from its stream-json log while it is being written:
 * the files it reads and writes, the commands it runs, short pieces of what it says, and the errors it meets.
 * For the GUI only; nothing here decides anything.
 */
import fs from 'node:fs';
import path from 'node:path';
import { commonLog } from './logFormat.ts';
import { maskSecrets } from './secrets.ts';
import { saidLines } from './skillUse.ts';

export interface ActivityItem {
  kind: 'say' | 'read' | 'write' | 'run' | 'vm' | 'search' | 'agent' | 'other' | 'error' | 'done';
  text: string;
  /** Inside a sub-agent (the role asked a helper). */
  sub?: boolean;
  /** What the step was about, for the summary: a file, a command kind, a query. */
  group?: Group;
  target?: string;
  /** The role's own to-do list, when this step rewrote it. */
  todos?: Todo[];
  /** An error that was the sandbox refusing a step (expected), not a failure. */
  refused?: boolean;
  /** A test run that reported failures. */
  failed?: boolean;
  /** The role's own "いま: …" line (what it is about to do and why), when this message had one. */
  status?: string;
  /** An error line that belongs to a test run (shown in the detail list; the summary puts it on the test block). */
  ofTest?: boolean;
  /** The tool call this line is about: the GUI fetches its whole input and output on a click (activityDetail). */
  ref?: string;
  /** A tool call that has not come back yet. */
  pending?: boolean;
  /** Skills the message says it follows (its `スキル:` lines). */
  skills?: string[];
  /** The whole of a message that `text` cut short. */
  full?: string;
}

/** The plain-language kinds of work the summary groups steps into. */
export type Group = 'look' | 'edit' | 'test' | 'cmd' | 'screen' | 'web' | 'helper' | 'trouble' | 'plan' | 'think' | 'done' | 'skill';
export interface Todo { text: string; state: 'done' | 'now' | 'todo' }

/** One block of the summary: consecutive steps of the same kind, folded into one. */
export interface Step { group: Group; count: number; targets: string[]; first: string; sub: boolean; failed?: boolean; /** Every error in it was the sandbox refusing (expected). */ refusedOnly?: boolean }

export interface ActivitySummary {
  /** The latest thing the role is doing, as one short line (from its tool calls). */
  now: { group: Group; text: string } | null;
  /** What the role said it is doing and why (its latest `いま:` line), unless that is stale. */
  intent: string | null;
  /** The tool call it is waiting for right now, as the list shows it. */
  waiting: string | null;
  /** The role's latest own words, shortened. */
  said: string | null;
  /** The role's own to-do list, as it last wrote it. */
  todos: Todo[];
  /** Folded steps, oldest first (only the newest few). */
  steps: Step[];
  /** How many steps of each kind so far (for the share bar). */
  mix: Partial<Record<Group, number>>;
  /** Files the role wrote, with how often. */
  files: { file: string; times: number }[];
  /** Errors, and of them the ones the sandbox refused (expected; not a failure of the role). */
  errors: number;
  refused: number;
}

export interface Activity {
  /** The role's log, e.g. "03-code"; null when no role has written anything yet. */
  log: string | null;
  role: string | null;
  running: boolean;
  startedAt: number | null;
  lastAt: number | null;
  items: ActivityItem[];
  summary: ActivitySummary;
  /** The newest screenshot of the app in the VM, if the role took one. */
  shot: { name: string; at: number } | null;
}

const cut = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1) + '…' : t);
const oneLine = (t: string) => t.replace(/\s+/g, ' ').trim();
/** Never show anything shaped like a key, even on a local screen. */
const mask = (t: string) => maskSecrets(t.replace(/sk-ant-[A-Za-z0-9_-]{6,}/g, 'sk-ant-…')); // a key cut short by the line length counts too

function rel(p: unknown, workdir: string | null): string {
  const s = String(p ?? '');
  if (workdir && s.startsWith(workdir + '/')) return s.slice(workdir.length + 1);
  return s;
}

const base = (p: string) => p.split('/').pop() || p;
const host = (u: string) => { try { return new URL(u).host; } catch { return cut(u, 40); } };

/** What a shell command is for, in a word: tests, a build, a look at files, git, or something else. */
export function commandKind(cmd: string): { group: Group; label: string } {
  // What only prepares the real command says nothing about it: `mkdir -p x && swift test` is a test run.
  const c = cmd.replace(/\n/g, ' ; ').replace(/^(\s*((cd|mkdir|export|set|rm|touch)\b[^;&|]*|[A-Za-z_]\w*=[^\s;&|]*\s*)(&&|;)\s*)+(?=\S)/, '').replace(/^([A-Za-z_]\w*=[^\s;&|]*\s+)+(?=\S)/, '').trim();
  if (/(^|\s|\/)(pytest|jest|vitest|mocha)\b|node\s+(--[\w-]+\s+)*--test|\b(npm|pnpm|yarn|pixi)\s+(run\s+)?test\b|\bnpm\s+t\b|\bcargo test\b|\bgo test\b|\bswift test\b|-m\s+(pytest|unittest)/.test(c)) return { group: 'test', label: 'テスト' };
  if (/^(ls|cat|head|tail|wc|find|tree|file|stat|du|pwd|grep|rg|sed -n|awk)\b/.test(c)) return { group: 'look', label: 'ファイルを見る' };
  if (/^git\s+(\w+)/.test(c)) return { group: 'cmd', label: 'git ' + /^git\s+(\w+)/.exec(c)![1] };
  if (/\b(tsc|make|cargo build|npm run build|pyinstaller|xcodebuild|gradlew|swift build)\b/.test(c)) return { group: 'cmd', label: 'ビルド' };
  if (/\b(pip|npm|pnpm|brew|pixi)\s+(install|add)\b/.test(c)) return { group: 'cmd', label: 'インストール' };
  if (/^(python3?|node|pixi run python|swift run)\b/.test(c)) return { group: 'cmd', label: 'プログラムを実行' };
  return { group: 'cmd', label: cut(c.split(/\s+/)[0] ?? 'コマンド', 20) };
}

function describeTool(name: string, input: Record<string, any>, workdir: string | null): ActivityItem {
  switch (name) {
    case 'Read': {
      const skill = /\/runs\/[^/]+\/skills\/([a-z0-9-]+)\/(.+)$/.exec(String(input.file_path ?? ''));
      if (skill) return { kind: 'read', text: `スキルを読む ${skill[1]}（${skill[2]}）`, group: 'look', target: `スキル ${skill[1]}` };
      return { kind: 'read', text: `読む ${rel(input.file_path, workdir)}`, group: 'look', target: base(rel(input.file_path, workdir)) };
    }
    case 'Write': return { kind: 'write', text: `書く ${rel(input.file_path, workdir)}`, group: 'edit', target: rel(input.file_path, workdir) };
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return { kind: 'write', text: `直す ${rel(input.file_path ?? input.notebook_path, workdir)}`, group: 'edit', target: rel(input.file_path ?? input.notebook_path, workdir) };
    case 'Glob': return { kind: 'search', text: `探す ${input.pattern ?? ''}`, group: 'look', target: String(input.pattern ?? '') };
    case 'WebSearch': return { kind: 'search', text: `ウェブ検索 ${String(input.query ?? '').slice(0, 200)}`, group: 'web', target: cut(oneLine(String(input.query ?? '')), 40) };
    case 'WebFetch': return { kind: 'read', text: `ページを読む ${String(input.url ?? '').slice(0, 200)}`, group: 'web', target: host(String(input.url ?? '')) };
    case 'Grep': return { kind: 'search', text: `検索 ${input.pattern ?? ''}${input.path ? ' (' + rel(input.path, workdir) + ')' : ''}`, group: 'look', target: cut(String(input.pattern ?? ''), 30) };
    case 'Task': case 'Agent': return { kind: 'agent', text: `手伝いを頼む: ${oneLine(String(input.description ?? input.prompt ?? ''))}`, group: 'helper', target: cut(oneLine(String(input.description ?? '')), 40) };
    case 'TodoWrite': {
      const raw = Array.isArray(input.todos) ? input.todos : [];
      const todos: Todo[] = raw.map((t: any) => ({ text: cut(oneLine(String(t.content ?? t.activeForm ?? '')), 120), state: t.status === 'completed' ? 'done' : t.status === 'in_progress' ? 'now' : 'todo' }));
      const now = todos.find((t) => t.state === 'now');
      return { kind: 'other', text: `やることの整理（${todos.length}件${now ? '、いま: ' + now.text : ''}）`, group: 'plan', todos };
    }
    case 'Bash': {
      const cmd = oneLine(String(input.command ?? ''));
      const vm = /(^|\s|\/)\.studio-vm\/vm\s+(\w+)(.*)$/.exec(cmd);
      if (vm) {
        const VERB: Record<string, string> = { sync: 'VM に写す', get: 'VM からファイルを取り出す', run: 'VM で実行', log: 'VM のアプリのログを見る', kill: 'VM のアプリを止める', shot: 'VM の画面を撮影', ui: 'VM の窓と部品を調べる', click: 'VM でクリック', move: 'VM でポインタを動かす', drag: 'VM でドラッグ', type: 'VM で文字入力', key: 'VM でキー入力', reset: 'VM を作り直す', ping: 'VM の確認' };
        return { kind: 'vm', text: `${VERB[vm[2]!] ?? 'VM: ' + vm[2]}${vm[3]!.trim() ? ' ' + cut(vm[3]!.trim(), 120) : ''}`, group: 'screen', target: VERB[vm[2]!] ?? vm[2]! };
      }
      if (/(^|\s|\/)\.studio-tests\/tests\b/.test(cmd)) return { kind: 'run', text: /\bwait\b/.test(cmd) ? 'studio のテストの結果を待つ' : 'studio にテストを流してもらう', group: 'test' };
      const screen = /(^|\s|\/)\.studio-screen\/screen\s+(\w+)(.*)$/.exec(cmd);
      if (screen) {
        const VERB: Record<string, string> = { open: 'アプリを仮想の画面で開く', quit: 'アプリを終わらせる', shot: '仮想の画面を撮影', ui: 'アプリの部品を調べる', windows: 'アプリの窓を調べる', act: 'アプリの部品を操作', click: '仮想の画面でクリック', move: '仮想の画面でポインタを動かす', drag: '仮想の画面でドラッグ', scroll: '仮想の画面でスクロール', type: '仮想の画面で文字入力', key: '仮想の画面でキー入力', ping: '仮想の画面の確認' };
        const what = VERB[screen[2]!] ?? '仮想の画面: ' + screen[2];
        return { kind: 'vm', text: `${what}${screen[3]!.trim() ? ' ' + cut(screen[3]!.trim(), 120) : ''}`, group: 'screen', target: what };
      }
      const phone = /(^|\s|\/)\.studio-android\/device\s+(\w+)(.*)$/.exec(cmd);
      if (phone) {
        const VERB: Record<string, string> = { install: 'スマホにアプリを入れる', start: 'スマホでアプリを開く', stop: 'スマホのアプリを止める', clear: 'アプリのデータを消す', uninstall: 'スマホからアプリを消す', shot: 'スマホの画面を撮影', ui: 'スマホの画面の部品を調べる', tap: 'スマホでタップ', hold: 'スマホで長押し', swipe: 'スマホでスワイプ', type: 'スマホで文字入力', key: 'スマホのキーを押す', rotate: 'スマホの向きを変える', dark: 'スマホのダーク表示を切り替える', log: 'スマホのアプリのログを見る', test: 'スマホでテスト', reset: 'スマホを作り直す', ping: 'スマホの確認' };
        const what = VERB[phone[2]!] ?? 'スマホ: ' + phone[2];
        return { kind: 'vm', text: `${what}${phone[3]!.trim() ? ' ' + cut(phone[3]!.trim(), 120) : ''}`, group: 'screen', target: what };
      }
      const c = commandKind(String(input.command ?? '').trim());
      return { kind: 'run', text: `$ ${cut(cmd, 200)}`, group: c.group, ...(c.group === 'test' ? {} : { target: c.label }) };
    }
    default: return { kind: 'other', text: name };
  }
}

/** Reads one stream-json log (possibly still being written) into display items. */
export function parseActivity(text: string, workdir: string | null, max = 40): ActivityItem[] {
  const items: ActivityItem[] = [];
  const byId = new Map<string, ActivityItem>();
  const cmdById = new Map<string, string>();
  for (const raw of commonLog(text).split('\n')) {
    if (!raw.trim()) continue;
    let e: any;
    try { e = JSON.parse(raw); } catch { continue; } // the last line may be half written
    const sub = !!e.parent_tool_use_id;
    if (e.type === 'assistant') {
      for (const c of e.message?.content ?? []) {
        if (c.type === 'text' && String(c.text ?? '').trim()) {
          const st = statusLine(String(c.text));
          const said = oneLine(c.text);
          const skills = saidLines(String(c.text)).map((l) => l.name).filter((n) => n !== 'なし');
          items.push({ kind: 'say', text: cut(said, 300), sub, group: 'think', ...(st ? { status: st } : {}), ...(skills.length ? { skills } : {}), ...(said.length > 300 ? { full: cut(String(c.text).trim(), 8000) } : {}) });
        }
        else if (c.type === 'tool_use') {
          const it: ActivityItem = { ...describeTool(String(c.name), c.input ?? {}, workdir), sub, ...(c.id ? { ref: String(c.id), pending: true } : {}) };
          const skill = c.name === 'Read' ? /\/([a-z0-9][a-z0-9-]*)\/SKILL\.md$/.exec(String(c.input?.file_path ?? ''))?.[1] : null;
          if (skill) Object.assign(it, { group: 'skill', target: skill, text: `スキルを読む ${skill}` });
          if (c.id) { byId.set(String(c.id), it); if (c.name === 'Bash') cmdById.set(String(c.id), String(c.input?.command ?? '')); }
          items.push(it);
        }
      }
    } else if (e.type === 'user') {
      for (const c of e.message?.content ?? []) {
        if (c.type !== 'tool_result') continue;
        const body = Array.isArray(c.content) ? c.content.map((x: any) => x.text ?? '').join(' ') : String(c.content ?? '');
        const from = byId.get(String(c.tool_use_id ?? ''));
        delete from?.pending;
        if (from?.group === 'test') { // a test run: show its tally on the test block instead of a separate error
          const t = testTally(body);
          if (t) from.target = t.text;
          if (c.is_error || (t && t.failed)) from.failed = true;
          if (c.is_error && !t) from.target = '失敗';
          if (c.is_error) items.push({ kind: 'error', text: cut(oneLine(body), 200), sub, group: 'trouble', ofTest: true, ref: String(c.tool_use_id ?? '') });
          continue;
        }
        if (c.is_error) {
          // A search that found nothing (grep exits 1) answered its question: not a stumble.
          if (from && NOTHING_FOUND(cmdById.get(String(c.tool_use_id ?? '')) ?? '', body)) { from.target = '見つからず'; continue; }
          const unapproved = UNAPPROVED.test(body);
          const refused = unapproved || REFUSED.test(body);
          const lastLine = body.trim().split('\n').filter((l: string) => l.trim() && !/^exit code \d+$/i.test(l.trim())).pop() ?? '';
          const tried = from ? cut(oneLine(from.target ?? from.text), 30) : '';
          const target = unapproved ? '承認が要る形のため実行されず（害なし）' : refused ? 'フォルダ外は拒否（想定どおり）' : `${tried ? tried + ' → ' : ''}${cut(oneLine(lastLine), 40)}`;
          items.push({ kind: 'error', text: cut(oneLine(body), 200), sub, group: 'trouble', refused, target, ref: String(c.tool_use_id ?? '') });
        }
      }
    } else if (e.type === 'result') {
      items.push({ kind: 'done', group: 'done', text: `この役は終わりました（${e.subtype ?? ''}${typeof e.total_cost_usd === 'number' ? '、$' + e.total_cost_usd.toFixed(2) : ''}）` });
    }
  }
  return items.slice(-max).map((i) => ({ ...i, text: mask(i.text), ...(i.full ? { full: mask(i.full) } : {}), ...(i.target ? { target: mask(i.target) } : {}), ...(i.todos ? { todos: i.todos.map((t) => ({ ...t, text: mask(t.text) })) } : {}) }));
}

/** The role's `いま: …` line (see PROGRESS_NOTE in context.ts), if a message has one. */
export function statusLine(text: string): string | null {
  for (const l of text.split('\n')) {
    const m = /^\s*[*_>-]*\s*(?:いま|今)\s*[:：]\s*(.+?)\s*[*_]*\s*$/.exec(l);
    if (m && m[1]!.trim()) return cut(m[1]!.trim(), 80);
  }
  return null;
}

/** "41 passed, 1 failed" (pytest), "# pass 41 / # fail 1" (node), "Tests: 1 failed, 41 passed" (jest/vitest) → a short Japanese tally. */
export function testTally(out: string): { text: string; failed: boolean } | null {
  const num = (re: RegExp) => { const m = re.exec(out); return m ? Number(m[1]) : null; };
  const pass = num(/#\s*pass\s+(\d+)/) ?? num(/(\d+)\s+pass(?:ed|ing)?\b/i);
  const fail = num(/#\s*fail\s+(\d+)/) ?? num(/(\d+)\s+fail(?:ed|ing|ures?)?\b/i);
  if (pass === null && fail === null) return null;
  return { text: `${pass ?? 0}件合格${fail ? `・${fail}件失敗` : ''}`, failed: !!fail };
}

/** The sandbox said no: expected for anything outside the work folder, so shown apart from real failures. */
const REFUSED = /operation not permitted|permission denied|denied by|not allowed|sandbox/i;
/** The CLI turned a command down before running it (it would need a person's approval): nothing ran. */
const UNAPPROVED = /requires approval|need(?:s)? approval|haven't granted|was not approved|permission for this tool use was denied/i;
/** grep/rg finding nothing exits 1 with no error text; that is an answer, not a failure. */
function NOTHING_FOUND(cmd: string, body: string): boolean {
  if (!/\b(grep|egrep|fgrep|rg)\b/.test(cmd)) return false;
  const lines = body.trim().split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.some((l) => /^exit code 1$/i.test(l))) return false;
  return !lines.some((l) => /error|fatal|failed|no such file|not found|cannot|invalid|usage:/i.test(l));
}

/** After this many steps without a new `いま:` line, the old one is not shown as current. */
const STALE_INTENT = 25;

const NOW_TEXT: Record<Group, string> = {
  look: 'ファイルを読んで調べています', edit: 'コードを書いています', test: 'テストを走らせています', cmd: 'コマンドを実行しています',
  screen: 'VM でアプリの画面を確かめています', web: 'ウェブで調べています', helper: '手伝い役に任せています', trouble: 'つまずきに対処しています',
  plan: 'やることを整理しています', think: '考えをまとめています', done: '終わりました', skill: 'スキルの手順を読んでいます',
};

/**
 * Folds the steps of one role into what a person can take in at a glance: what it is doing now,
 * its own to-do list, the last thing it said, and its work as a short row of blocks (reading, writing, testing...).
 */
export function summarizeActivity(items: ActivityItem[], maxSteps = 14): ActivitySummary {
  const out: ActivitySummary = { now: null, intent: null, waiting: null, said: null, todos: [], steps: [], mix: {}, files: [], errors: 0, refused: 0 };
  const files = new Map<string, number>();
  let sinceIntent = 0;
  for (const it of items) {
    if (it.ofTest) continue;
    sinceIntent++;
    if (it.status && !it.sub) { out.intent = it.status; sinceIntent = 0; }
    const g: Group = it.sub && it.group !== 'trouble' ? 'helper' : it.group ?? 'cmd';
    // A skill stands once in the flow, where it was first read or named.
    const fresh = (g === 'skill' ? [it.target!] : it.skills ?? []).filter((n) => !out.steps.some((st) => st.group === 'skill' && st.targets.includes(n)));
    if (fresh.length) out.steps.push({ group: 'skill', count: 1, targets: [...new Set(fresh)], first: it.text, sub: false });
    if (g === 'skill') { out.mix[g] = (out.mix[g] ?? 0) + 1; continue; }
    if (it.todos) out.todos = it.todos;
    if (it.kind === 'say' && !it.sub && !(it.status && it.text.replace(/^\s*(いま|今)\s*[:：]/, '').trim().length <= it.status.length + 2)) out.said = cut(it.text, 160);
    if (g === 'trouble') { out.errors++; if (it.refused) out.refused++; }
    if (g === 'edit' && it.target) files.set(it.target, (files.get(it.target) ?? 0) + 1);
    if (g === 'think' || g === 'plan') continue; // words and to-do lists are shown on their own
    out.mix[g] = (out.mix[g] ?? 0) + 1;
    const last = out.steps[out.steps.length - 1];
    if (last && last.group === g) {
      last.count++;
      if (g === 'test') { last.targets = it.target ? [it.target] : last.targets; last.failed = !!it.failed; } // the latest result counts
      else if (it.target && !last.targets.includes(it.target)) last.targets.push(it.target);
      if (g === 'trouble') last.refusedOnly = !!last.refusedOnly && !!it.refused;
    } else out.steps.push({ group: g, count: 1, targets: it.target ? [it.target] : [], first: it.text, sub: !!it.sub, ...(it.failed ? { failed: true } : {}), ...(g === 'trouble' ? { refusedOnly: !!it.refused } : {}) });
  }
  if (sinceIntent > STALE_INTENT) out.intent = null; // the role moved on without saying so; the tool-call line is better
  for (const st of out.steps) st.targets = st.targets.slice(0, 4);
  out.steps = out.steps.slice(-maxSteps);
  out.files = [...files].map(([file, times]) => ({ file, times })).sort((a, b) => b.times - a.times).slice(0, 10);
  const last = items.filter((i) => !i.ofTest).pop();
  if (last) {
    out.waiting = items.slice(-10).filter((i) => i.pending).pop()?.text ?? null;
    const g: Group = last.sub && last.group !== 'trouble' ? 'helper' : last.group ?? 'cmd';
    const todo = out.todos.find((t) => t.state === 'now');
    const what = g === 'think' && todo ? todo.text : last.target && g !== 'trouble' ? last.target : '';
    out.now = { group: g, text: NOW_TEXT[g] + (what ? `（${what}）` : '') };
  }
  return out;
}

/** What each role at work is doing (`seats`: the loop's own list, see RunningSeat); with none at work, the role that worked last. */
export function runActivities(runRoot: string, workdir: string | null, running: boolean, seats: { n: number; role: string }[] = []): Activity[] {
  const open = running ? seats.map((r) => `${String(r.n).padStart(2, '0')}-${r.role}`).filter((b) => fs.existsSync(path.join(runRoot, 'rounds', `${b}.jsonl`))) : [];
  return open.length ? open.map((b, i) => runActivity(runRoot, workdir, running, 40, b, i === 0)) : [runActivity(runRoot, workdir, running)];
}

/** One role log of a run (`only`; default the newest, the open one if any), and the newest VM screenshot of its work folder. */
export function runActivity(runRoot: string, workdir: string | null, running: boolean, max = 40, only?: string, withShot = true): Activity {
  const out: Activity = { log: null, role: null, running: false, startedAt: null, lastAt: null, items: [], summary: summarizeActivity([]), shot: null };
  const rounds = path.join(runRoot, 'rounds');
  if (fs.existsSync(rounds)) {
    const names = fs.readdirSync(rounds);
    const logs = names.filter((n) => (only ? n === `${only}.jsonl` : n.endsWith('.jsonl'))).map((n) => ({ n, st: fs.statSync(path.join(rounds, n)) })).sort((a, b) => a.st.mtimeMs - b.st.mtimeMs);
    const last = logs[logs.length - 1];
    if (last) {
      const base = last.n.replace(/\.jsonl$/, '');
      out.log = base;
      out.role = base.replace(/^\d+-/, '');
      out.running = running && !names.includes(base + '.record.json');
      out.startedAt = last.st.birthtimeMs || last.st.ctimeMs;
      out.lastAt = last.st.mtimeMs;
      const f = path.join(rounds, last.n);
      const size = last.st.size;
      const fd = fs.openSync(f, 'r');
      try {
        const from = Math.max(0, size - 400_000); // the tail is enough
        const buf = Buffer.alloc(size - from);
        fs.readSync(fd, buf, 0, buf.length, from);
        const all = parseActivity(buf.toString('utf8'), workdir, 2000);
        out.summary = summarizeActivity(all);
        out.items = all.slice(-max);
      } finally { fs.closeSync(fd); }
    }
  }
  const shot = withShot ? newestShot(workdir) : null;
  if (shot) out.shot = { name: path.basename(shot.file), at: shot.at };
  return out;
}

/** One tool call of a role's log in full, for the GUI's click on a line: what was asked and what came back (keys masked). */
export function activityDetail(runRoot: string, log: string, ref: string): { tool: string; input: string; output: string } | null {
  if (!/^[\w.-]+$/.test(log) || !/^[\w-]+$/.test(ref)) return null;
  const f = path.join(runRoot, 'rounds', log + '.jsonl');
  if (!fs.existsSync(f)) return null;
  let tool = '', input = '', output = '', found = false;
  for (const raw of commonLog(fs.readFileSync(f, 'utf8')).split('\n')) {
    if (!raw.includes(ref)) continue;
    let e: any;
    try { e = JSON.parse(raw); } catch { continue; }
    for (const c of e.message?.content ?? []) {
      if (c.type === 'tool_use' && c.id === ref) {
        found = true; tool = String(c.name);
        input = typeof c.input?.command === 'string' ? c.input.command : JSON.stringify(c.input ?? {}, null, 2);
      } else if (c.type === 'tool_result' && c.tool_use_id === ref) {
        output = Array.isArray(c.content) ? c.content.map((x: any) => x.text ?? '').join('\n') : String(c.content ?? '');
      }
    }
  }
  if (!found) return null;
  const clip = (t: string) => (t.length > 20_000 ? t.slice(0, 10_000) + '\n…（中略）…\n' + t.slice(-10_000) : t);
  return { tool, input: mask(clip(input)), output: mask(clip(output)) };
}

export function newestShot(workdir: string | null): { file: string; at: number } | null {
  if (!workdir) return null;
  const files = ['.studio-vm', '.studio-android', '.studio-screen'].map((d) => path.join(workdir, d, 'shots')).filter((d) => fs.existsSync(d)).flatMap((d) => fs.readdirSync(d).map((n) => path.join(d, n)));
  let best: { file: string; at: number } | null = null;
  for (const file of files) {
    if (!/\.(png|jpg)$/i.test(file)) continue;
    const st = fs.lstatSync(file);
    if (!st.isFile()) continue; // a link could show a picture from outside the work folder
    const at = st.mtimeMs;
    if (!best || at > best.at) best = { file, at };
  }
  return best;
}

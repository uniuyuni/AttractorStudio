/**
 * What the role that is running right now is doing, read from its stream-json log while it is being written:
 * the files it reads and writes, the commands it runs, short pieces of what it says, and the errors it meets.
 * For the GUI only; nothing here decides anything.
 */
import fs from 'node:fs';
import path from 'node:path';

export interface ActivityItem {
  kind: 'say' | 'read' | 'write' | 'run' | 'vm' | 'search' | 'agent' | 'other' | 'error' | 'done';
  text: string;
  /** Inside a sub-agent (the role asked a helper). */
  sub?: boolean;
}

export interface Activity {
  /** The role's log, e.g. "03-code"; null when no role has written anything yet. */
  log: string | null;
  role: string | null;
  running: boolean;
  startedAt: number | null;
  lastAt: number | null;
  items: ActivityItem[];
  /** The newest screenshot of the app in the VM, if the role took one. */
  shot: { name: string; at: number } | null;
}

const cut = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1) + '…' : t);
const oneLine = (t: string) => t.replace(/\s+/g, ' ').trim();
/** Never show anything shaped like a key, even on a local screen. */
const mask = (t: string) => t.replace(/sk-ant-[A-Za-z0-9_-]{6,}/g, 'sk-ant-…').replace(/(api[_-]?key|token|secret)(["'=: ]+)[^\s"']{8,}/gi, '$1$2…');

function rel(p: unknown, workdir: string | null): string {
  const s = String(p ?? '');
  if (workdir && s.startsWith(workdir + '/')) return s.slice(workdir.length + 1);
  return s;
}

function describeTool(name: string, input: Record<string, any>, workdir: string | null): ActivityItem {
  switch (name) {
    case 'Read': return { kind: 'read', text: `読む ${rel(input.file_path, workdir)}` };
    case 'Write': return { kind: 'write', text: `書く ${rel(input.file_path, workdir)}` };
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return { kind: 'write', text: `直す ${rel(input.file_path ?? input.notebook_path, workdir)}` };
    case 'Glob': return { kind: 'search', text: `探す ${input.pattern ?? ''}` };
    case 'WebSearch': return { kind: 'search', text: `ウェブ検索 ${String(input.query ?? '').slice(0, 200)}` };
    case 'WebFetch': return { kind: 'read', text: `ページを読む ${String(input.url ?? '').slice(0, 200)}` };
    case 'Grep': return { kind: 'search', text: `検索 ${input.pattern ?? ''}${input.path ? ' (' + rel(input.path, workdir) + ')' : ''}` };
    case 'Task': case 'Agent': return { kind: 'agent', text: `手伝いを頼む: ${oneLine(String(input.description ?? input.prompt ?? ''))}` };
    case 'TodoWrite': {
      const todos = Array.isArray(input.todos) ? input.todos : [];
      const now = todos.find((t: any) => t.status === 'in_progress');
      return { kind: 'other', text: `やることの整理（${todos.length}件${now ? '、いま: ' + oneLine(String(now.content ?? now.activeForm ?? '')) : ''}）` };
    }
    case 'Bash': {
      const cmd = oneLine(String(input.command ?? ''));
      const vm = /(^|\s|\/)\.studio-vm\/vm\s+(\w+)(.*)$/.exec(cmd);
      if (vm) {
        const VERB: Record<string, string> = { sync: 'VM に写す', run: 'VM で実行', log: 'VM のアプリのログを見る', kill: 'VM のアプリを止める', shot: 'VM の画面を撮影', ui: 'VM の窓と部品を調べる', click: 'VM でクリック', move: 'VM でポインタを動かす', drag: 'VM でドラッグ', type: 'VM で文字入力', key: 'VM でキー入力', reset: 'VM を作り直す', ping: 'VM の確認' };
        return { kind: 'vm', text: `${VERB[vm[2]!] ?? 'VM: ' + vm[2]}${vm[3]!.trim() ? ' ' + cut(vm[3]!.trim(), 120) : ''}` };
      }
      return { kind: 'run', text: `$ ${cut(cmd, 200)}` };
    }
    default: return { kind: 'other', text: name };
  }
}

/** Reads one stream-json log (possibly still being written) into display items. */
export function parseActivity(text: string, workdir: string | null, max = 40): ActivityItem[] {
  const items: ActivityItem[] = [];
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    let e: any;
    try { e = JSON.parse(raw); } catch { continue; } // the last line may be half written
    const sub = !!e.parent_tool_use_id;
    if (e.type === 'assistant') {
      for (const c of e.message?.content ?? []) {
        if (c.type === 'text' && String(c.text ?? '').trim()) items.push({ kind: 'say', text: cut(oneLine(c.text), 300), sub });
        else if (c.type === 'tool_use') items.push({ ...describeTool(String(c.name), c.input ?? {}, workdir), sub });
      }
    } else if (e.type === 'user') {
      for (const c of e.message?.content ?? []) {
        if (c.type === 'tool_result' && c.is_error) {
          const body = Array.isArray(c.content) ? c.content.map((x: any) => x.text ?? '').join(' ') : String(c.content ?? '');
          items.push({ kind: 'error', text: cut(oneLine(body), 200), sub });
        }
      }
    } else if (e.type === 'result') {
      items.push({ kind: 'done', text: `この役は終わりました（${e.subtype ?? ''}${typeof e.total_cost_usd === 'number' ? '、$' + e.total_cost_usd.toFixed(2) : ''}）` });
    }
  }
  return items.slice(-max).map((i) => ({ ...i, text: mask(i.text) }));
}

/** The newest role log of a run (the open one if any), and the newest VM screenshot of its work folder. */
export function runActivity(runRoot: string, workdir: string | null, running: boolean, max = 40): Activity {
  const out: Activity = { log: null, role: null, running: false, startedAt: null, lastAt: null, items: [], shot: null };
  const rounds = path.join(runRoot, 'rounds');
  if (fs.existsSync(rounds)) {
    const names = fs.readdirSync(rounds);
    const logs = names.filter((n) => n.endsWith('.jsonl')).map((n) => ({ n, st: fs.statSync(path.join(rounds, n)) })).sort((a, b) => a.st.mtimeMs - b.st.mtimeMs);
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
        out.items = parseActivity(buf.toString('utf8'), workdir, max);
      } finally { fs.closeSync(fd); }
    }
  }
  const shot = newestShot(workdir);
  if (shot) out.shot = { name: path.basename(shot.file), at: shot.at };
  return out;
}

export function newestShot(workdir: string | null): { file: string; at: number } | null {
  if (!workdir) return null;
  const dir = path.join(workdir, '.studio-vm', 'shots');
  if (!fs.existsSync(dir)) return null;
  let best: { file: string; at: number } | null = null;
  for (const n of fs.readdirSync(dir)) {
    if (!/\.png$/i.test(n)) continue;
    const file = path.join(dir, n);
    const at = fs.statSync(file).mtimeMs;
    if (!best || at > best.at) best = { file, at };
  }
  return best;
}

/**
 * Earlier conversations about a project, from Claude Code and Codex on this Mac, turned into the project's history:
 *
 *   the person picks sessions -> the studio copies only the message text (no tool calls, no tool output), masks
 *   secrets -> history/raw/ -> a confined summarizer (prompts/digester.md) writes a draft -> the person edits and
 *   approves it -> project/history.md, which the concierge and the next runs' requests can use.
 *
 * Where they are: Claude Code keeps ~/.claude/projects/<folder with every non-alphanumeric as "-">/<session>.jsonl;
 * Codex keeps ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl with the working folder in its first line.
 * Only the studio reads them (read-only); no role ever sees these folders or a session the person did not pick.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeProjectKey } from './outsideOps.ts';
import { inputsDir } from './projects.ts';
import { maskSecrets } from './secrets.ts';

export type TranscriptKind = 'claude' | 'codex';
export interface TranscriptInfo { kind: TranscriptKind; id: string; title: string; bytes: number; modified: string; file: string }

export const historyFile = (runsRoot: string) => path.join(inputsDir(runsRoot), 'history.md');
export const historyDir = (runsRoot: string) => path.join(runsRoot, 'history');
export const draftFile = (runsRoot: string) => path.join(historyDir(runsRoot), 'draft.md');
export const MAX_SESSION_TEXT = 300_000;
export const MAX_SELECTED = 12;

function head(file: string, bytes: number): string {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(Math.min(bytes, fs.fstatSync(fd).size));
    fs.readSync(fd, buf, 0, buf.length, 0);
    return buf.toString('utf8');
  } finally { fs.closeSync(fd); }
}
const lines = (t: string) => t.split('\n').flatMap((l) => { try { return l.trim() ? [JSON.parse(l) as any] : []; } catch { return []; } });

/** Text a person or assistant wrote, from one log line (null = not a message, or only tool traffic). */
export function messageOf(kind: TranscriptKind, o: any): { who: 'person' | 'assistant'; text: string } | null {
  if (kind === 'claude') {
    if ((o?.type !== 'user' && o?.type !== 'assistant') || o.isMeta) return null;
    const c = o.message?.content;
    const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((x: any) => x?.type === 'text' && typeof x.text === 'string').map((x: any) => x.text).join('\n') : '';
    const clean = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').replace(/<(command-[a-z]+|local-command-[a-z]+)>[\s\S]*?<\/\1>/g, '').trim();
    return clean ? { who: o.type === 'user' ? 'person' : 'assistant', text: clean } : null;
  }
  const p = o?.type === 'response_item' ? o.payload : null;
  if (p?.type !== 'message' || (p.role !== 'user' && p.role !== 'assistant')) return null;
  const text = (Array.isArray(p.content) ? p.content : []).filter((x: any) => typeof x?.text === 'string').map((x: any) => x.text).join('\n').trim();
  if (!text || /^<(environment_context|user_instructions|permissions)/.test(text)) return null;
  return { who: p.role === 'user' ? 'person' : 'assistant', text };
}

function titleOf(kind: TranscriptKind, file: string): string {
  for (const o of lines(head(file, 256_000))) {
    const m = messageOf(kind, o);
    if (m?.who === 'person') return maskSecrets(m.text.replace(/\s+/g, ' ')).slice(0, 100);
  }
  return '(題なし)';
}

/** What is known of a session that has not changed since: there can be thousands, and only the newest one grows. */
const titles = new Map<string, { bytes: number; title: string }>();
const folders = new Map<string, unknown>(); // Codex: the working folder in a session's first line, which never changes

function info(kind: TranscriptKind, file: string): TranscriptInfo {
  const st = fs.statSync(file);
  let had = titles.get(file);
  if (had?.bytes !== st.size) titles.set(file, had = { bytes: st.size, title: titleOf(kind, file) });
  return { kind, id: path.basename(file, '.jsonl'), title: had.title, bytes: st.size, modified: st.mtime.toISOString(), file };
}

/** Sessions about `source` (the folder the project was imported from), newest first. */
export function listTranscripts(source: string, home = os.homedir()): TranscriptInfo[] {
  const out: TranscriptInfo[] = [];
  const real = (() => { try { return fs.realpathSync(source); } catch { return source; } })();
  const cdir = path.join(home, '.claude', 'projects');
  for (const key of new Set([claudeProjectKey(source), claudeProjectKey(real)])) {
    const d = path.join(cdir, key);
    if (fs.existsSync(d)) for (const f of fs.readdirSync(d)) if (f.endsWith('.jsonl')) out.push(info('claude', path.join(d, f)));
  }
  const xdir = path.join(home, '.codex', 'sessions');
  const walk = (d: string, depth: number) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory() && depth < 3) walk(f, depth + 1);
      else if (e.isFile() && /^rollout-.*\.jsonl$/.test(e.name)) {
        let cwd = folders.get(f);
        if (cwd === undefined) { // not there yet while the session is being started: asked again next time
          cwd = lines(head(f, 32_000).split('\n')[0] ?? '')[0]?.payload?.cwd;
          if (cwd !== undefined) folders.set(f, cwd);
        }
        if (typeof cwd === 'string' && [source, real].some((s) => cwd === s || cwd.startsWith(s + path.sep))) out.push(info('codex', f));
      }
    }
  };
  walk(xdir, 0);
  return out.sort((a, b) => b.modified.localeCompare(a.modified));
}

/** One session as plain text: who said what, secrets masked, clipped. */
export function sessionText(t: TranscriptInfo): string {
  const parts: string[] = [];
  let size = 0;
  for (const o of lines(fs.readFileSync(t.file, 'utf8'))) {
    const m = messageOf(t.kind, o);
    if (!m) continue;
    const when = typeof o.timestamp === 'string' ? ` ${o.timestamp.slice(0, 16)}` : '';
    const block = `### ${m.who === 'person' ? 'Person' : 'Assistant'}${when}\n${maskSecrets(m.text)}\n`;
    size += block.length;
    if (size > MAX_SESSION_TEXT) { parts.push('\n…（ここから先は長いため省略）\n'); break; }
    parts.push(block);
  }
  return `# ${t.kind === 'claude' ? 'Claude Code' : 'Codex'} session ${t.id}\n${t.title}\n\n${parts.join('\n')}`;
}

/** Copies the chosen sessions (by id, looked up again here: the GUI never sends a path) into history/raw/. */
export function copyTranscripts(runsRoot: string, source: string, chosen: { kind: TranscriptKind; id: string }[], home = os.homedir()): string[] {
  if (!chosen.length || chosen.length > MAX_SELECTED) throw new Error(`会話を1〜${MAX_SELECTED}件選んでください`);
  const all = listTranscripts(source, home);
  const raw = path.join(historyDir(runsRoot), 'raw');
  fs.rmSync(raw, { recursive: true, force: true });
  fs.mkdirSync(raw, { recursive: true });
  return chosen.map((c) => {
    const t = all.find((x) => x.kind === c.kind && x.id === c.id);
    if (!t) throw new Error(`その会話は見つかりませんでした: ${c.kind} ${c.id}`);
    const out = path.join(raw, `${t.kind}-${t.id.replace(/[^A-Za-z0-9._-]/g, '_')}.md`);
    fs.writeFileSync(out, sessionText(t));
    return out;
  });
}

/** The project's source folder, from project/source.json (imported projects only). */
export function sourceOf(runsRoot: string): string | null {
  const f = path.join(inputsDir(runsRoot), 'source.json');
  try { return (JSON.parse(fs.readFileSync(f, 'utf8')) as { source: string }).source; } catch { return null; }
}

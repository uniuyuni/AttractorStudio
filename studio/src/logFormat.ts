/**
 * One log form for every CLI. Codex, Gemini CLI and Antigravity write their own JSON lines; this turns them into the
 * stream-json lines Claude Code writes, with its tool names (Bash, Read, Write, Edit, ...). So the record, the
 * outside-folder check, the preflight and the live view each exist once. The files on disk keep the CLI's own lines.
 *
 * The studio adds two lines of its own: `studio.header` before the CLI starts (which CLI, model and billing; the
 * foreign CLIs do not say) and `studio.meter` after it (what the gateway counted, for API billing).
 */
import { costUsd, modelInfo } from './models.ts';
import type { AuthMode } from './types.ts';

export interface LogHeader { type: 'studio.header'; cli: string; model: string; auth: AuthMode; authSource: string; cwd: string; tools?: string[]; budgetUsd?: number }
export interface LogMeter { type: 'studio.meter'; usd: number; calls: number; capped: boolean }

type Json = Record<string, any>;
/** A patch Codex refused: its log says neither the path nor the reason. */
export const REFUSED_PATCH = '(refused patch)';

const assistant = (content: Json[]): Json => ({ type: 'assistant', message: { content } });
const toolUse = (id: string, name: string, input: Json) => assistant([{ type: 'tool_use', id, name, input }]);
const toolResult = (id: string, content: string, isError: boolean): Json => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] } });
const say = (text: string) => assistant([{ type: 'text', text }]);
const str = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : JSON.stringify(v));
const num = (v: unknown): number => (typeof v === 'number' ? v : 0);

/** `/bin/zsh -lc 'cd x && ls'` -> `cd x && ls`: Codex logs the shell it started, not only the command it was given. */
export function unwrapShell(cmd: string): string {
  const m = /^\S*\/(?:ba|z)?sh\s+-l?c\s+([\s\S]+)$/.exec(cmd.trim());
  if (!m) return cmd;
  let out = ''; let quote = '';
  const s = m[1]!;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote === "'") { if (c === "'") quote = ''; else out += c; }
    else if (c === '\\' && i + 1 < s.length && (!quote || '"\\$`\n'.includes(s[i + 1]!))) out += s[++i];
    else if (quote === '"') { if (c === '"') quote = ''; else out += c; }
    else if (c === "'" || c === '"') quote = c;
    else if (/\s/.test(c)) return cmd; // more than one word: not the plain form, show it as logged
    else out += c;
  }
  return quote ? cmd : out;
}

/** Tool names of Gemini CLI and Antigravity, and where each keeps its path or command. */
const TOOL_NAMES: Record<string, string> = {
  run_shell_command: 'Bash', run_command: 'Bash', command: 'Bash',
  read_file: 'Read', view_file: 'Read', read_many_files: 'Read',
  write_file: 'Write', write_to_file: 'Write', create_file: 'Write',
  replace: 'Edit', replace_file_content: 'Edit', multi_replace_file_content: 'Edit', edit_file: 'Edit',
  glob: 'Glob', find_by_name: 'Glob', grep_search: 'Grep', search_file_content: 'Grep', list_directory: 'Glob', list_dir: 'Glob',
  write_todos: 'TodoWrite', google_web_search: 'WebSearch', search_web: 'WebSearch', web_fetch: 'WebFetch', read_url_content: 'WebFetch',
};
const FAILED_TEXT = /operation not permitted|permission denied|command not found|could not resolve host|couldn't connect|no such file or directory|execution error|denied by|^(fatal|error):/im;
const first = (p: Json, keys: string[]): string | undefined => keys.map((k) => p[k]).find((v): v is string => typeof v === 'string');

function commonTool(name: string, p: Json): { name: string; input: Json } {
  const n = TOOL_NAMES[name] ?? name;
  if (n === 'Bash') return { name: n, input: { ...p, command: first(p, ['command', 'CommandLine', 'command_line', 'cmd']) ?? '' } };
  if (n === 'TodoWrite') return { name: n, input: { todos: (Array.isArray(p.todos) ? p.todos : []).map((t: Json) => ({ content: t.description ?? t.content ?? '', status: t.status })) } };
  const file = first(p, ['file_path', 'absolute_path', 'AbsolutePath', 'TargetFile', 'target_file', 'path', 'dir_path', 'DirectoryPath', 'SearchPath', 'SearchDirectory']);
  if (n === 'Glob' || n === 'Grep') return { name: n, input: { ...p, pattern: first(p, ['pattern', 'Pattern', 'Query', 'query']) ?? file ?? '', ...(file ? { path: file } : {}) } };
  // An unknown tool keeps its name; a path it was given is still put where the outside-folder check looks.
  return { name: n, input: { ...p, ...(file ? { file_path: file } : {}) } };
}

/** Turns a log of any CLI into Claude Code's lines. A Claude log comes back unchanged. Tolerates a cut start or end. */
export function commonLog(text: string): string {
  if (!/^\s*\{"(type":"(studio\.header|thread\.|turn\.|item\.|init"|message"|tool_use"|tool_result"|studio\.meter)|event":)/m.test(text)) return text;
  const out: Json[] = [];
  let header: LogHeader | null = null; let meter: LogMeter | null = null;
  let final: Json | null = null; let bad = '';
  let lastText = ''; let streamed = ''; let calls = 0; let lastError = '';
  const open = new Set<string>();
  const flush = () => { if (streamed.trim()) { lastText = streamed; out.push(say(streamed)); } streamed = ''; };
  const use = (id: string, name: string, input: Json) => { if (open.has(id)) return; flush(); open.add(id); calls++; out.push(toolUse(id, name, input)); };
  const result = (id: string, body: string, isError: boolean) => { out.push(toolResult(id, body, isError)); };
  /** Gemini and Antigravity log a shell command's text but not its exit code: a last line that is an error message tells. */
  const shellIds = new Set<string>();
  const textResult = (id: string, body: string, isError: boolean) => {
    if (!shellIds.has(id) || isError) return result(id, body, isError);
    const r = toolResult(id, body, FAILED_TEXT.test(body.trim().split('\n').slice(-2).join('\n')));
    r.message.content[0].exit_unknown = true;
    out.push(r);
  };
  const end = (o: { ok: boolean; reason: string; text?: string; ms?: number | null; usage?: { input: number; cached: number; output: number } | null }) => { flush(); final = o; };

  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let e: any;
    try { e = JSON.parse(line); } catch { bad += line + '\n'; continue; }
    if (e.type === 'studio.header') {
      header = e;
      out.push({ type: 'system', subtype: 'init', cwd: e.cwd, model: e.model, apiKeySource: e.authSource, claude_code_version: e.cli, tools: e.tools ?? [] });
    } else if (e.type === 'studio.meter') meter = e;

    // ---- Codex: thread / turn / item events ----
    else if (e.type === 'item.started' || e.type === 'item.updated' || e.type === 'item.completed') {
      const it = e.item ?? {}; const id = `x${it.id ?? out.length}`; const done = e.type === 'item.completed';
      if (it.type === 'command_execution') {
        use(id, 'Bash', { command: unwrapShell(str(it.command)) });
        if (done) result(id, `${it.exit_code ? `Exit code ${it.exit_code}\n` : ''}${str(it.aggregated_output)}`, it.exit_code !== 0);
      } else if (it.type === 'file_change' && done) {
        (it.changes ?? []).forEach((c: Json, i: number) => {
          use(`${id}-${i}`, c.kind === 'add' ? 'Write' : 'Edit', { file_path: str(c.path), kind: c.kind });
          result(`${id}-${i}`, it.status === 'completed' ? 'done' : 'the change was not made', it.status !== 'completed');
        });
      } else if (it.type === 'tool_call' && done) {
        const patch = it.tool === 'apply_patch';
        use(id, patch ? 'Write' : str(it.tool), patch ? { file_path: REFUSED_PATCH } : {});
        result(id, patch ? 'patch refused: not allowed outside the work folder' : 'refused or stopped', true);
      } else if (it.type === 'todo_list') {
        const seen = `${id}-${out.length}`;
        use(seen, 'TodoWrite', { todos: (it.items ?? []).map((t: Json) => ({ content: t.text, status: t.completed ? 'completed' : 'pending' })) });
        result(seen, '', false);
      } else if (it.type === 'web_search' && done) { use(id, 'WebSearch', { query: str(it.query) }); result(id, '', false); }
      else if (it.type === 'mcp_tool_call' && done) { use(id, `mcp__${str(it.server)}__${str(it.tool)}`, it.arguments ?? {}); result(id, str(it.result ?? it.error), !!it.error); }
      else if (it.type === 'agent_message' && done) { lastText = str(it.text); out.push(say(lastText)); }
      else if (it.type === 'error' && done) lastError = str(it.message);
    } else if (e.type === 'turn.completed') {
      const u = e.usage ?? {}; const cached = num(u.cached_input_tokens);
      end({ ok: true, reason: 'completed', usage: { input: num(u.input_tokens) - cached, cached, output: num(u.output_tokens) } });
    } else if (e.type === 'turn.failed') end({ ok: false, reason: str(e.error?.message) || lastError || 'failed' });
    else if (e.type === 'thread.started' || e.type === 'turn.started') continue;
    else if (e.type === 'error' && typeof e.message === 'string') lastError = e.message;

    // ---- Gemini CLI ----
    else if (e.type === 'message') { if (e.role === 'assistant') streamed += str(e.content); }
    else if (e.type === 'tool_use' && e.tool_name) { const t = commonTool(e.tool_name, e.parameters ?? {}); if (t.name === 'Bash') shellIds.add(`g${e.tool_id}`); use(`g${e.tool_id}`, t.name, t.input); }
    else if (e.type === 'tool_result' && e.tool_id) textResult(`g${e.tool_id}`, str(e.output) || str(e.error?.message ?? e.error), e.status !== 'success');
    else if (e.type === 'result' && e.stats) {
      const s = e.stats; const cached = num(s.cached);
      end({ ok: e.status === 'success', reason: e.status === 'success' ? 'completed' : str(e.error?.message ?? e.status), ms: s.duration_ms ?? null, usage: { input: num(s.input_tokens) - cached, cached, output: num(s.output_tokens) } });
    } else if (e.type === 'init' && e.session_id) continue;

    // ---- Antigravity ----
    else if (e.event === 'step_update') {
      const s = e.step_update ?? {}; const t = s.tool_info;
      if (typeof s.text_delta === 'string') streamed += s.text_delta;
      if (t?.name ?? s.tool_name) {
        const id = `a${s.step_index}`; const c = commonTool(t?.name ?? s.tool_name, t?.parameters ?? {});
        const failed = t?.error !== undefined && t.error !== null;
        const ended = failed || t?.output !== undefined || /done|complete|success|error|fail|cancel|den(y|ied)|reject/i.test(str(s.state));
        if (c.name === 'Bash') shellIds.add(id);
        if (t?.parameters || ended) use(id, c.name, c.input);
        if (ended && open.has(id)) textResult(id, [str(t?.output), str(t?.error?.message ?? t?.error)].filter(Boolean).join('\n'), failed || /error|fail|cancel|den(y|ied)|reject/i.test(str(s.state)));
      }
    } else if (e.event === 'result') {
      const r = e.result ?? {}; const u = r.usage ?? {}; const ok = /success/i.test(str(r.status)); const cached = num(u.cached_input_tokens ?? u.cache_read_tokens ?? u.cached_tokens);
      end({ ok, reason: ok ? 'completed' : str(r.error?.message ?? r.error ?? r.status), text: str(r.response), ms: num(r.duration_seconds) * 1000 || null, usage: { input: Math.max(0, num(u.input_tokens) - cached), cached, output: num(u.output_tokens) } });
    } else if (e.event) continue;
    else out.push(e); // already in the common form
  }
  flush();
  if (final ?? meter) {
    // A meter with no final line: the CLI was killed, but what it spent is known.
    const f = (final ?? { ok: false, reason: 'stopped before it finished' }) as { ok: boolean; reason: string; text?: string; ms?: number | null; usage?: { input: number; cached: number; output: number } | null };
    const h = header as LogHeader | null; const m = meter as LogMeter | null;
    const price = h ? modelInfo(h.model)?.price : undefined;
    // A stopped Codex turn reports no usage. With no gateway count either, its whole cap is booked: never too little.
    const cost = m ? m.usd : f.usage && price ? costUsd(price, f.usage) : !f.ok && calls && h?.budgetUsd ? h.budgetUsd : null;
    out.push({
      type: 'result', subtype: f.ok ? 'success' : 'error', is_error: !f.ok, result: f.text || lastText, num_turns: calls + 1, duration_ms: f.ms ?? null,
      total_cost_usd: cost, terminal_reason: f.reason, usage: f.usage ? { input_tokens: f.usage.input, output_tokens: f.usage.output, cache_read_input_tokens: f.usage.cached } : {},
      modelUsage: h ? { [h.model]: { costBasis: h.auth === 'apiKey' ? 'metered' : 'list' } } : {},
    });
  }
  return out.map((o) => JSON.stringify(o)).join('\n') + '\n' + bad;
}

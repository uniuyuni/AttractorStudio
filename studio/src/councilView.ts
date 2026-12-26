/**
 * The council as the person sees it: one column per member (first answer, answer after reading the others, whether
 * they changed their mind), the dissenter's objections and the chair. Read from the run's state and the role logs, so it works while the council
 * is still meeting. For the GUI only; nothing here decides anything.
 */
import fs from 'node:fs';
import path from 'node:path';
import { commonLog } from './logFormat.ts';
import type { LoopState } from './loopState.ts';
import type { Trigger } from './council.ts';

export type StepState = 'done' | 'now' | 'todo' | 'failed';
export interface CouncilAnswer { state: StepState; gist: string | null; changed?: boolean | null; why?: string | null }
export interface CouncilView {
  round: number; question: string; triggers: Trigger[]; live: boolean; costUsd: number | null;
  members: { model: string; first: CouncilAnswer; final: CouncilAnswer }[];
  /** null in councils held before there was a dissenter. */
  dissent: { model: string; answer: CouncilAnswer } | null;
  chair: { model: string; answer: CouncilAnswer };
}

/** The council's role logs in rounds/, in the order they ran. */
export function councilLogs(runRoot: string): string[] {
  const rounds = path.join(runRoot, 'rounds');
  return fs.existsSync(rounds) ? fs.readdirSync(rounds).filter((n) => /^\d+-(council|dissent|chair)\.jsonl$/.test(n)).sort((a, b) => parseInt(a, 10) - parseInt(b, 10)) : [];
}

const cut = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1) + '…' : t);

/** The `要点:` and `考えを変えた:` lines the council prompts ask for; a first sentence when they are missing. */
export function gistOf(text: string): { gist: string | null; changed: boolean | null; why: string | null } {
  const line = (re: RegExp) => { for (const l of text.split('\n')) { const m = re.exec(l.replace(/^[\s*_>#-]+/, '')); if (m) return m[1]!.replace(/[*_]+\s*$/, '').trim(); } return null; };
  const point = line(/^要点\s*[:：]\s*(.+)$/);
  const ch = line(/^考えを変えた\s*[:：]\s*(.+)$/);
  const changed = ch === null ? null : /^(はい|yes)/i.test(ch);
  const why = ch ? ch.replace(/^(はい|いいえ|yes|no)[\s、,。:：—–-]*/i, '').trim() || null : null;
  const first = text.split('\n').map((l) => l.replace(/^[\s*_>#\d.-]+/, '').trim()).find((l) => l.length > 8) ?? null;
  return { gist: cut(point ?? first ?? '', 140) || null, changed, why: why ? cut(why, 100) : null };
}

/** The final message of a finished role log (stream-json `result`), or null while it is still running. */
function resultText(file: string): string | null {
  let out: string | null = null;
  for (const raw of commonLog(fs.readFileSync(file, 'utf8')).split('\n')) {
    if (!raw.includes('"result"')) continue;
    try { const e = JSON.parse(raw); if (e.type === 'result') out = typeof e.result === 'string' ? e.result : ''; } catch { /* half written */ }
  }
  return out;
}

/** Every council of the run, oldest first; the one meeting now (if any) last and marked live. */
export function councilViews(runRoot: string, s: LoopState | null, running: boolean): CouncilView[] {
  if (!s) return [];
  const meetings = [...(s.councils ?? []).map((c) => ({ ...c, live: false })), ...(s.councilNow ? [{ ...s.councilNow, costUsd: null as number | null, live: true }] : [])];
  if (!meetings.length) return [];
  const rounds = path.join(runRoot, 'rounds');
  const logs = councilLogs(runRoot);
  let i = 0;
  /** The log of one seat of a council: named in the records since roles can work side by side; the last try counts. */
  const seatLog = (m: { round: number; attempt: number; live: boolean }, seat: string): string | undefined => {
    const now = m.live ? s.running?.find((r) => r.seat === seat) : undefined;
    if (now) return `${String(now.n).padStart(2, '0')}-${now.role}.jsonl`;
    const run = s.attempts?.find((a) => a.round === m.round && a.attempt === m.attempt)?.runs.filter((r) => r.seat === seat).pop();
    return run && path.basename(run.recordPath).replace(/\.record\.json$/, '.jsonl');
  };
  return meetings.map((m) => {
    const k = m.members.length;
    const parts = [...m.members.map((_, j) => `m${j + 1}-first`), ...m.members.map((_, j) => `m${j + 1}-final`), ...(m.dissent ? ['dissent'] : []), 'chair'].map((p) => `council/${p}`);
    const named = m.firstLog === undefined && ((m.live && s.running !== undefined) || parts.some((p) => seatLog(m, p)));
    const from = m.firstLog ?? i;
    const size = 2 * k + (m.dissent ? 2 : 1);
    const mine = logs.slice(from, from + size); i = from + size;
    const answer = (n: number): CouncilAnswer => {
      const f = named ? seatLog(m, parts[n]!) : mine[n]; // older runs: by position
      if (!f) return { state: 'todo', gist: null };
      if (!fs.existsSync(path.join(rounds, f))) return { state: m.live && running ? 'now' : 'failed', gist: null }; // its preflight
      const text = resultText(path.join(rounds, f));
      if (text === null) return { state: m.live && running ? 'now' : 'failed', gist: null };
      return { state: 'done', ...gistOf(text) };
    };
    // A log that exists but has no result yet is the one running; the next one has not started.
    return {
      round: m.round, question: m.question, triggers: m.triggers, live: m.live, costUsd: m.costUsd,
      members: m.members.map((model, j) => ({ model, first: answer(j), final: answer(k + j) })),
      dissent: m.dissent ? { model: m.dissent, answer: answer(2 * k) } : null,
      chair: { model: m.chair, answer: answer(size - 1) },
    };
  });
}

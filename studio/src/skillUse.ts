/**
 * Which skills each role of a run was given, and which of them it used. Read from the run's own files: the prompt says
 * what was given; the log says what was used, by a file of the skill being opened or run, or by the role's own `スキル:` line
 * (SKILL_NOTE in context.ts). For the GUI only; nothing here decides anything.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { LoopContext } from './loop.ts';
import { commonLog } from './logFormat.ts';
import { maskSecrets } from './secrets.ts';

export interface GivenSkill {
  name: string;
  /** The role opened a file of the skill, or ran one. Always false for a short skill: its whole text is in the prompt. */
  read: boolean;
  /** The whole text was in the prompt, so there is no file to open. */
  inline: boolean;
  /** The role's own words for why it uses it; null when it did not say that it does. */
  said: string | null;
}
export interface SeatSkills { /** The role's log, e.g. "03-code". */ log: string; role: string; ended: boolean; skills: GivenSkill[]; /** Why none fitted, in the role's words. */ none: string | null }
export interface SkillUse { /** What the person switched on for this run. */ chosen: string[]; seats: SeatSkills[] }

/** The skills a prompt gives; `file` is where a larger one is to be read (see skillsForRun in skillLibrary.ts). */
export function skillsInPrompt(prompt: string): { name: string; file: string | null }[] {
  const head = prompt.split('\n# Environment\n')[0]!; // the task under it may quote anything
  return head.split(/^(?=# Skill: )/m).flatMap((part) => {
    const m = /^# Skill: ([a-z0-9][a-z0-9-]*) \(a procedure to use where it fits\)$/m.exec(part);
    return m && part.startsWith('# Skill: ') ? [{ name: m[1]!, file: /^When this fits your work, read `(.+\/SKILL\.md)` first/m.exec(part)?.[1] ?? null }] : [];
  });
}

/** The role's `スキル: <name> — <why>` lines; the name `なし` when none fitted. */
export function saidLines(text: string): { name: string; why: string }[] {
  return text.split('\n').flatMap((l) => {
    const m = /^\s*[*_>-]*\s*スキル\s*[:：]\s*[`*_]*([a-z0-9][a-z0-9-]*|なし)[`*_]*\s*(?:[—–:：-]+\s*)?(.*?)\s*[*_]*$/.exec(l);
    return m ? [{ name: m[1]!, why: maskSecrets(m[2]!).slice(0, 200) }] : [];
  });
}

export function usedSkills(given: { name: string; file: string | null }[], log: string): { skills: GivenSkill[]; none: string | null } {
  const skills: GivenSkill[] = given.map((g) => ({ name: g.name, read: false, inline: !g.file, said: null }));
  const opened = new Map<string, GivenSkill[]>(); // by tool call, until it is known that the call worked
  let none: string | null = null;
  for (const raw of commonLog(log).split('\n')) {
    let e: any;
    try { e = JSON.parse(raw); } catch { continue; } // the last line may be half written
    for (const c of Array.isArray(e?.message?.content) ? e.message.content : []) {
      if (e.type === 'assistant' && c.type === 'text') {
        for (const l of saidLines(String(c.text ?? ''))) {
          const s = skills.find((x) => x.name === l.name);
          if (s) s.said ??= l.why; else if (l.name === 'なし') none = l.why;
        }
      } else if (e.type === 'assistant' && c.type === 'tool_use') {
        const at = c.name === 'Read' ? String(c.input?.file_path ?? '') : c.name === 'Bash' ? String(c.input?.command ?? '') : '';
        const hit = skills.filter((_, i) => given[i]!.file && at.includes(path.dirname(given[i]!.file!) + '/'));
        if (hit.length) opened.set(String(c.id), hit);
      } else if (e.type === 'user' && c.type === 'tool_result' && !c.is_error) for (const s of opened.get(String(c.tool_use_id)) ?? []) s.read = true;
    }
  }
  return { skills, none: skills.some((s) => s.read || s.said !== null) ? null : none };
}

/** A log is read again only after it grew: the page asks every few seconds. */
const seen = new Map<string, { size: number; use: ReturnType<typeof usedSkills> }>();

export function skillUse(runRoot: string): SkillUse {
  const rounds = path.join(runRoot, 'rounds');
  const names = fs.existsSync(rounds) ? fs.readdirSync(rounds) : [];
  const seats = names.filter((n) => /^\d+-.+\.jsonl$/.test(n)).sort((a, b) => parseInt(a, 10) - parseInt(b, 10)).flatMap((n): SeatSkills[] => {
    const log = n.replace(/\.jsonl$/, '');
    const promptFile = path.join(runRoot, 'seats', log.split('-')[0]!, 'prompt.txt');
    const file = path.join(rounds, n);
    try {
      const { size } = fs.statSync(file);
      let had = seen.get(file);
      if (had?.size !== size) {
        const given = fs.existsSync(promptFile) ? skillsInPrompt(fs.readFileSync(promptFile, 'utf8')) : [];
        seen.set(file, had = { size, use: given.length ? usedSkills(given, fs.readFileSync(file, 'utf8')) : { skills: [], none: null } });
      }
      return had!.use.skills.length ? [{ log, role: log.replace(/^\d+-/, ''), ended: names.includes(`${log}.record.json`), ...had!.use }] : [];
    } catch { return []; } // being written or cleaned up right now
  });
  let chosen: string[] = [];
  try {
    const c = JSON.parse(fs.readFileSync(path.join(runRoot, 'loop', 'context.json'), 'utf8')) as LoopContext;
    chosen = [...new Set([...c.skills.build, ...c.skills.audit].map((s) => s.name))];
  } catch { /* a run from before this file */ }
  return { chosen, seats };
}

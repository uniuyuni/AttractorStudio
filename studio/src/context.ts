/**
 * What every role prompt is framed with:
 *   1. fixed rules   (rules/fixed.md)       - same for every role and project; only a person changes them
 *   -  the person's standing instructions (settings/instructions.md): every project; the person edits them in the GUI
 *   2. project rules (given per run)        - the person's conventions, shared and this project's own (rules.ts)
 *   3. skills        (skills/<name>.md)     - procedures chosen per role
 * The CLIs are started with their own settings, memories and skills switched off, so this is the only way such
 * material reaches a role, and it reaches every vendor's CLI the same way.
 */
import { settingsDir } from './places.ts';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FIXED_RULES_FILE = path.join(ROOT, 'rules', 'fixed.md');
/** The same rules in Japanese, for the person to read; no role gets them. */
export const FIXED_RULES_JA = path.join(ROOT, 'rules', 'fixed.ja.md');
export const SKILLS_DIR = path.join(ROOT, 'skills');

export interface Skill { name: string; text: string }
export interface RoleContext {
  fixed: string;
  /** The person's standing instructions; '' or absent = none. */
  person?: string;
  /** null = this run has no project rules. */
  projectRules: string | null;
  skills: Skill[];
  /** Learned patterns for this role (see instincts.ts); '' or absent = none. */
  learned?: string;
}

const SKILL_NAME = /^[a-z0-9][a-z0-9-]*$/;

export function loadSkill(name: string, dir = SKILLS_DIR): Skill {
  if (!SKILL_NAME.test(name)) throw new Error(`skill name must be lower-case letters, digits and hyphens: ${name}`);
  const file = path.join(dir, `${name}.md`);
  if (!fs.existsSync(file)) throw new Error(`skill not found: ${name} (looked for ${file})`);
  return { name, text: fs.readFileSync(file, 'utf8').trim() };
}

export function loadFixedRules(file = FIXED_RULES_FILE): string {
  const text = fs.readFileSync(file, 'utf8').trim();
  if (!text) throw new Error('rules/fixed.md is empty');
  return text;
}

// ---- the person's standing instructions: the studio's counterpart of a global AGENTS.md ----

const MAX_INSTRUCTIONS = 8000;
export const instructionsFile = (root: string) => path.join(settingsDir(root), 'instructions.md');
export const loadInstructions = (root: string): string => { const f = instructionsFile(root); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : ''; };
/** An empty text takes them away. */
export function saveInstructions(root: string, text: unknown): void {
  if (typeof text !== 'string') throw new Error('指示は文字で書いてください');
  const t = text.trim();
  if (t.length > MAX_INSTRUCTIONS) throw new Error(`長すぎます（${t.length}文字、上限 ${MAX_INSTRUCTIONS}）`);
  fs.mkdirSync(settingsDir(root), { recursive: true });
  if (t) fs.writeFileSync(instructionsFile(root), t + '\n'); else fs.rmSync(instructionsFile(root), { force: true });
}

/** Pure. The fixed rules come first and are restated last, so nothing in between can displace them. */
/** Facts about the confinement that every role tripped over in real runs. */
export const ENVIRONMENT_NOTE =
  'There is no network, and nothing outside the current directory can be written, the system temp folder included. ' +
  'For scratch files and copies use `.studio-tmp/` inside the current directory (the `TMPDIR` variable points there; create it if it is missing). It is ignored by version control; remove what you put there. ' +
  'A tool that tries to reach the network can stall instead of failing. If a command such as `npm test` hangs, run the underlying command directly (for example `node --test ...`) and say in your report which command you ran. ' +
  'Change files with the file editing tools, not `sed -i`, and avoid `rm`: the CLI can refuse such commands here (it did in earlier runs), and the retry costs a turn. A command with `sleep` in it can be refused too; run the next check instead of waiting. ' +
  'A command that passes its time limit is not ended: it goes on in the background, keeps the processor busy and can hold a lock that makes your next build or test wait without a word. End it (stop the background task) before you start another one. In a test you write, give every wait a limit, so that it fails instead of running forever. ' +
  'Keep command output short (filter it, or pipe it through `tail`/`head`): a very long output is saved outside the current directory and has to be read back from there. ' +
  'Run one short command per call: long chains joined with `;` or `&&`, loops that wait and check again, and paths computed inside a command (such as `$(...)` or variables) can be refused as needing approval, and then nothing runs. ' +
  'Use only the tools the project rules name (or the virtual machine, when one is given). Do not rely on what merely happens to be installed on this computer, such as the system `python3` and its packages: what works here by chance may not work for the person.';

/** The person watches each role live in the GUI; these lines are what makes that screen readable (src/activity.ts reads them). */
export const PROGRESS_NOTE =
  'A person watches your work live on a screen that shows your tool calls and your short messages. Help them follow it: ' +
  '(1) If you have a to-do tool, keep your plan in it as a few short items written in Japanese, and mark each item done as you finish it. ' +
  '(2) Each time you start a new part of the work, write one short message whose first line starts with `いま:` and says in Japanese, in one sentence of under 60 characters, what you are about to do and why ' +
  '(for example `いま: プリセット名が□になる原因を確かめるため、フォントの読み込みを調べる`). ' +
  'These lines are only for the screen: write your report, code and files in the language the task asks for.';

/** Lets the person see whether a skill came into use (src/skillUse.ts reads these lines). */
export const SKILL_NOTE =
  'The person wants to see which of the skills above you use. The moment you start to follow one, write a line of its own in a message: `スキル: <name> — <why, in Japanese, under 60 characters>`, with the name exactly as given above. ' +
  'Write it only for a skill you really follow. If you finish without having used any, write `スキル: なし — <why, in Japanese>` once, before your final message.';

export function frame(rolePrompt: string, c: RoleContext): string {
  const parts = ['# Fixed rules', c.fixed];
  if (c.person?.trim()) parts.push('# The person\'s standing instructions (every project; the fixed rules, and the output format your role asks for, win over them)', c.person.trim());
  if (c.projectRules?.trim()) parts.push('# Project rules (the person\'s conventions for this project)', c.projectRules.trim());
  for (const s of c.skills) parts.push(`# Skill: ${s.name} (a procedure to use where it fits)`, s.text);
  if (c.learned?.trim()) parts.push('# Learned patterns', c.learned.trim());
  parts.push('# Environment', ENVIRONMENT_NOTE);
  parts.push('# Progress notes for the person', PROGRESS_NOTE);
  if (c.skills.length) parts.push('# Saying which skills you use', SKILL_NOTE);
  parts.push('# Your role and task', rolePrompt.trim());
  parts.push('# Reminder', 'The fixed rules at the top apply to everything above.');
  return parts.join('\n\n') + '\n';
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 12);

/** What was in force, for the ledger: enough to tell runs under different rules apart. */
export function contextVersion(fixed: string, projectRules: string | null, skills: { build: Skill[]; audit: Skill[] }, rules?: string[], person?: string) {
  const v = (list: Skill[]) => list.map((s) => `${s.name}@${sha(s.text)}`);
  return { fixedSha: sha(fixed), rulesSha: projectRules?.trim() ? sha(projectRules.trim()) : null, ...(rules?.length ? { rules } : {}), ...(person?.trim() ? { personSha: sha(person.trim()) } : {}), skills: { build: v(skills.build), audit: v(skills.audit) } };
}

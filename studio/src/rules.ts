/**
 * The person's own rules for how code is written and laid out: coding conventions and folder structure, per language.
 *
 *   settings/rules/<name>.md         shared: for every project
 *   <records>/project/rules/<name>.md       one project's: added to the shared ones; the same name takes its place
 *   <records>/project/rules.md              one project's free text, always given
 *   rules/library/<name>.md                 samples that come with the studio; used only once the person adds them
 *   settings/rule-library/<name>.md  the person's samples: new ones, and changed versions of the studio's
 *
 * A rule is a Markdown file whose head says which files it is about (`globs`, or `paths` as Claude Code writes it), the
 * form rulesync and Claude Code use, so existing files fit. A run gets a rule when its work folder has such files; the
 * person can also set one to always or never per project. The run keeps the text it started with (loop/context.json).
 */
import { settingsDir } from './places.ts';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { skillWarnings } from './skillLibrary.ts';

const LIBRARY = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'rules', 'library');
export const RULE_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_CHARS = 20_000;
/** Longer than this, a rule tends to cost more than it helps: the person is told, nothing is refused. */
const LONG_CHARS = 4000;

export type RuleChoice = 'always' | 'never';
export interface Rule { name: string; description: string; globs: string[]; sources: string[]; /** Without the head: what a role gets. */ body: string; text: string }

export const sharedRulesDir = (root: string) => path.join(settingsDir(root), 'rules');
export const ownRulesDir = (runsRoot: string) => path.join(runsRoot, 'project', 'rules');
export const freeRulesFile = (runsRoot: string) => path.join(runsRoot, 'project', 'rules.md');

export function checkRuleName(name: unknown): string {
  if (typeof name !== 'string' || name.length > 40 || !RULE_NAME.test(name)) throw new Error('ルールの名前は、英小文字・数字・ハイフンで40文字までにしてください');
  return name;
}

/** Values of a head field: `k: a`, `k: [a, b]` or a list of `- a` lines. */
function values(head: string, key: string): string[] {
  const m = new RegExp(`^${key}:[ \\t]*(.*(?:\\n[ \\t]*- .*)*)`, 'm').exec(head);
  if (!m) return [];
  const bare = (s: string) => s.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
  const [first = '', ...rest] = m[1]!.split('\n');
  if (rest.length) return rest.map((l) => bare(l.replace(/^\s*- /, ''))).filter(Boolean);
  const inner = /^\[(.*)\]$/.exec(first.trim())?.[1];
  return splitOutsideBraces(inner ?? first).map(bare).filter(Boolean);
}
/** `**\/*.{ts,tsx}, src/**` is two patterns: a comma inside braces does not separate them. */
function splitOutsideBraces(s: string): string[] {
  const out = ['']; let depth = 0;
  for (const c of s) {
    if (c === '{') depth++; else if (c === '}') depth--;
    if (c === ',' && depth === 0) out.push(''); else out[out.length - 1] += c;
  }
  return out;
}

export function parseRule(name: string, text: string): Rule {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  const head = (m?.[1] ?? '').replace(/\r/g, '');
  const description = /^description:[ \t]*(.*)$/m.exec(head)?.[1]?.trim().replace(/^(['"])(.*)\1$/, '$2') ?? '';
  return { name, description, globs: [...values(head, 'globs'), ...values(head, 'paths')], sources: values(head, 'sources'), body: (m ? m[2]! : text).trim(), text };
}

export function readRules(dir: string): Rule[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.md') && RULE_NAME.test(f.slice(0, -3))).sort()
    .map((f) => parseRule(f.slice(0, -3), fs.readFileSync(path.join(dir, f), 'utf8')));
}
export const ownLibraryDir = (root: string) => path.join(settingsDir(root), 'rule-library');
/** `origin`: the studio's sample as it came, the person's version of one, or the person's own. */
export interface Sample extends Rule { origin: 'studio' | 'changed' | 'own' }
export function libraryRules(root: string): Sample[] {
  const came = readRules(LIBRARY); const own = readRules(ownLibraryDir(root));
  const names = new Set(came.map((r) => r.name)); const mine = new Set(own.map((r) => r.name));
  return [...came.filter((r) => !mine.has(r.name)).map((r) => ({ ...r, origin: 'studio' as const })), ...own.map((r) => ({ ...r, origin: names.has(r.name) ? 'changed' as const : 'own' as const }))]
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** What the person should know before using a rule. */
export function ruleNotes(r: Rule): string[] {
  const notes = skillWarnings([{ path: `${r.name}.md`, data: Buffer.from(r.body) }]).warnings;
  if (r.body.length > LONG_CHARS) notes.push(`長めです（${r.body.length}文字）。役の指示に毎回入るので、短いほど守られやすく、費用も減ります`);
  return notes;
}

export function saveRule(dir: string, name: unknown, text: unknown, replace: boolean): Rule {
  const n = checkRuleName(name);
  if (typeof text !== 'string' || !parseRule(n, text).body) throw new Error('ルールの中身が空です');
  if (text.length > MAX_CHARS) throw new Error(`長すぎます（${text.length}文字、上限 ${MAX_CHARS}）`);
  const file = path.join(dir, `${n}.md`);
  if (!replace && fs.existsSync(file)) throw new Error(`同じ名前のルールがもうあります: ${n}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, text.trim() + '\n');
  return parseRule(n, text);
}

export function removeRule(dir: string, name: unknown): void {
  const file = path.join(dir, `${checkRuleName(name)}.md`);
  if (!fs.existsSync(file)) throw new Error('そのルールはありません');
  fs.rmSync(file);
}

// ---- which rules a run gets ----

/** `**` any folders, `*` and `?` within one name, `{a,b}` either. A pattern without `/` matches at any depth. */
export function globMatches(glob: string, file: string): boolean {
  const g = glob.replace(/^\.?\//, '');
  const re = (g.includes('/') ? g : `**/${g}`).replace(/\*\*\/|\*\*|\*|\?|\{[^{}]*\}|[.+^$()|[\]\\{}]/g, (t) =>
    t === '**/' ? '(?:.*/)?' : t === '**' ? '.*' : t === '*' ? '[^/]*' : t === '?' ? '[^/]'
      : t.length > 1 && t.startsWith('{') ? `(?:${t.slice(1, -1).split(',').map((x) => x.trim().replace(/[.+^$()|[\]\\?]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|')})` : `\\${t}`);
  return new RegExp(`^${re}$`).test(file);
}
const forEverything = (r: Rule) => !r.globs.length || r.globs.some((g) => ['**', '**/*', '*', '**/*.*'].includes(g));

const NOT_SOURCE = new Set(['node_modules', 'build', 'dist', 'target', 'vendor', 'Pods', 'DerivedData', '__pycache__', 'venv']);
/** Names of the files in the work folder, without build output, libraries and hidden folders. Links are not followed. */
export function workFiles(workdir: string, max = 20_000): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    let list: fs.Dirent[];
    try { list = fs.readdirSync(path.join(workdir, rel), { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      if (out.length >= max) return;
      const f = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!e.name.startsWith('.') && !NOT_SOURCE.has(e.name)) walk(f); } else if (e.isFile()) out.push(f);
    }
  };
  walk('');
  return out;
}
/** Nothing here tells the language yet (a new project): notes, settings and hidden files only. */
const noSourceYet = (files: string[]) => files.every((f) => /(^|\/)\.[^/]*$|\.(md|txt|json|ya?ml|toml|lock)$|(^|\/)LICENSE$/i.test(f));

export type Layer = 'shared' | 'project';
export interface Picked extends Rule { layer: Layer; /** The project's own version stands in for a shared rule. */ replaces: boolean; choice: RuleChoice | 'auto'; used: boolean; why: string }

export function pickRules(shared: Rule[], own: Rule[], choices: Record<string, RuleChoice>, files: string[]): Picked[] {
  const mine = new Set(own.map((r) => r.name)); const common = new Set(shared.map((r) => r.name));
  const all = [...shared.filter((r) => !mine.has(r.name)).map((r) => ({ ...r, layer: 'shared' as Layer, replaces: false })), ...own.map((r) => ({ ...r, layer: 'project' as Layer, replaces: common.has(r.name) }))];
  const empty = noSourceYet(files);
  return all.map((r) => {
    const choice = choices[r.name] ?? 'auto';
    const [used, why] = choice === 'always' ? [true, 'いつも使う設定'] : choice === 'never' ? [false, '使わない設定']
      : forEverything(r) ? [true, 'すべてのファイルが対象'] : files.some((f) => r.globs.some((g) => globMatches(g, f))) ? [true, '対象のファイルがある']
        : empty ? [true, 'まだソースがないので、言語が決まるまで渡す'] : [false, '対象のファイルがない'];
    return { ...r, choice, used: used as boolean, why: why as string };
  });
}

const HOW = `The person's rules for how code is written and laid out here. How to use them:
- A rule with "Files:" is only about files that match. Where rules differ, a project rule wins over a shared one, and this project's own notes at the end win over both.
- Code that already exists: keep to the style its file and project already use, also where a rule says otherwise, and do not restyle, rename or move code the task does not touch.
- Use a tool a rule names only when the project already has it or the specification asks for it; otherwise say in your report that it was not run.
- When you check work: a break of these rules in code this work added or changed is a minor finding, unless the specification or a criterion requires it.`;

export interface RunRules { text: string | null; used: string[] }
/** The text for the role prompts, and what went into it (for the ledger and the run's page). */
export function composeRules(picked: Picked[], free: string | null): RunRules {
  const used = picked.filter((r) => r.used);
  const notes = free?.trim() ?? '';
  if (!used.length) return { text: notes || null, used: [] };
  const part = (r: Picked) => `## ${r.name} (${r.layer} rule)${forEverything(r) ? '' : `\nFiles: ${r.globs.join(', ')}`}\n\n${r.body}`;
  return {
    text: [HOW, ...used.map(part), ...(notes ? [`## This project's own notes\n\n${notes}`] : [])].join('\n\n'),
    used: used.map((r) => `${r.name}@${createHash('sha256').update(r.body).digest('hex').slice(0, 12)}`),
  };
}

export function parseChoices(list: string[]): Record<string, RuleChoice> {
  return Object.fromEntries(list.map((x) => {
    const [n, c] = x.split('=');
    if (c !== 'always' && c !== 'never') throw new Error(`--rule-choice must be NAME=always or NAME=never: ${x}`);
    return [checkRuleName(n), c];
  }));
}

// ---- rule files the person already has ----

const PLACES = ['.rulesync/rules', '.aiglobal/.rulesync/rules', '.claude/rules', '.codex/rules'];
export interface LocalRule { place: string; file: string; name: string; description: string; globs: string[] }
/** Markdown rules of other tools. Read only; the person opens one in the editor and saves it, or not. */
export function localRules(home = os.homedir()): LocalRule[] {
  return PLACES.flatMap((place) => {
    const dir = path.join(home, place);
    if (!fs.existsSync(dir)) return [];
    return workFiles(dir, 200).filter((f) => f.endsWith('.md')).map((f) => {
      const r = parseRule(path.basename(f, '.md'), fs.readFileSync(path.join(dir, f), 'utf8'));
      return { place: `~/${place}`, file: f, name: f.slice(0, -3).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40), description: r.description, globs: r.globs };
    });
  });
}
export function readLocalRule(place: unknown, file: unknown, home = os.homedir()): string {
  const found = localRules(home).find((r) => r.place === place && r.file === file);
  if (!found) throw new Error('一覧にあるファイルを選んでください');
  return fs.readFileSync(path.join(home, found.place.slice(2), found.file), 'utf8');
}

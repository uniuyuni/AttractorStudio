/**
 * The person's skill library: procedures a role can be given, in the open Agent Skills form (a folder with SKILL.md).
 *
 *   settings/skills/<name>/            the skill as it was brought in
 *   settings/skills/<name>.studio.json where it came from, its hash, and the hash the person approved
 *
 * A skill is text that steers an agent, so: only the person brings one in and approves it, after seeing all of it;
 * the approval is for that exact content (any change needs a new one); and its scripts only ever run where the role
 * runs, inside the confinement. Projects switch approved skills on, separately for the makers and for the checkers.
 */
import { cacheDir, settingsDir } from './places.ts';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Skill } from './context.ts';
import { readScan, scanFile, scannerReady, scanSkill, strong, type SkillScan } from './skillScan.ts';

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** A guard against bringing in a wrong folder, not a judgement of the skill: it is read whole for its hash. */
const MAX_FILES = 2000;
const MAX_BYTES = 50 * 1024 * 1024;
/** A skill of one short file goes into the role's instructions as it is; a larger one is read when needed. */
const INLINE_CHARS = 8000;
const TEXT = /\.(md|txt|json|ya?ml|toml|py|js|mjs|ts|sh|rb|swift|css|html|csv|xml)$|^[^.]+$/i;

export interface SkillMeta { source: string; importedAt: string; hash: string; approvedHash?: string; approvedAt?: string }
export interface SkillInfo extends SkillLook { name: string; description: string; files: { path: string; bytes: number }[]; meta: SkillMeta; approved: boolean; /** Approved once, changed since. */ changed: boolean;  inline: boolean; /** The automatic check of exactly this content (skillScan.ts); null = not done. */ scan: SkillScan | null }

export const libraryDir = (root: string) => path.join(settingsDir(root), 'skills');
const dirOf = (root: string, name: string) => path.join(libraryDir(root), checkName(name));
const metaFile = (root: string, name: string) => path.join(libraryDir(root), `${checkName(name)}.studio.json`);
function checkName(name: unknown): string {
  if (typeof name !== 'string' || name.length > 64 || !NAME.test(name)) throw new Error('スキルの名前は小文字の英数字とハイフンで、64文字までです');
  return name;
}

/** name and description from SKILL.md's front matter (plain, quoted, or folded over several lines). */
export function skillHead(text: string): { name: string; description: string } {
  const head = /^﻿?---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
  const field = (k: string) => {
    const m = new RegExp(`^${k}:[ \\t]*(.*(?:\\r?\\n[ \\t]+.*)*)`, 'm').exec(head);
    return (m?.[1] ?? '').replace(/^[>|][+-]?\s*/, '').replace(/\s*\r?\n\s*/g, ' ').trim().replace(/^(['"])([\s\S]*)\1$/, '$2');
  };
  return { name: field('name'), description: field('description') };
}

/** Never read, never part of what is approved, and never copied for a run. */
const NOT_PART = new Set(['.git', '.DS_Store', 'node_modules', '__pycache__']);

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)}MB`;

/** Every file of a skill folder. Links are refused: they could point at anything. */
function treeOf(dir: string): { path: string; data: Buffer }[] {
  const files: { path: string; bytes: number }[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (NOT_PART.has(e.name)) continue;
      const f = path.join(d, e.name);
      if (e.isSymbolicLink()) throw new Error(`リンクを含むスキルは取り込めません: ${path.relative(dir, f)}`);
      if (e.isDirectory()) { walk(f); continue; }
      if (!e.isFile()) continue;
      files.push({ path: path.relative(dir, f), bytes: fs.statSync(f).size });
      if (files.length > MAX_FILES * 20) break; // far past it: the exact number no longer matters
    }
  };
  walk(dir);
  const bytes = files.reduce((n, f) => n + f.bytes, 0);
  if (files.length > MAX_FILES || bytes > MAX_BYTES) {
    const by = new Map<string, number>();
    for (const f of files) { const top = f.path.split(path.sep)[0]!; by.set(top, (by.get(top) ?? 0) + f.bytes); }
    const [big, size] = [...by].sort((a, b) => b[1] - a[1])[0]!;
    throw new Error(`スキルが大きすぎます（${files.length}ファイル、${mb(bytes)}。上限は${MAX_FILES}ファイル、${mb(MAX_BYTES)}）。いちばん大きいのは ${big}（${mb(size)}）です`);
  }
  return files.map((f) => ({ path: f.path, data: fs.readFileSync(path.join(dir, f.path)) }));
}

function hashOf(tree: { path: string; data: Buffer }[]): string {
  const h = createHash('sha256');
  for (const f of tree) h.update(`${f.path}\0${f.data.length}\0`).update(f.data);
  return h.digest('hex');
}

/** One line of a skill the person should read, and why. */
export interface Place { file: string; line: number; text: string; why: string; serious: boolean }
export interface SkillLook {
  /** What to know before approving, in whole sentences. */
  warnings: string[];
  /** Signs of hidden or hostile instructions: approved only one by one, after reading. */
  serious: boolean;
  /** The lines behind the warnings, the weightiest first. */
  places: Place[];
  /** Lines with only a link, or only a word such as "password": nothing in them acts. */
  mentions: { links: number; words: number };
  /** The sites its programs name, most often named first. */
  hosts: string[];
}

const HIDDEN = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069]|[\u{E0000}-\u{E007F}]/u;
const NET = String.raw`\b(curl|wget|nc|ssh|scp)\b|\bfetch\(|\brequests\.\w+\(|\burlopen\(|\baxios\b|\bhttpx\.`;
/** What a line can be, the weightiest first; a line counts once. */
const KINDS: { id: string; why: string; serious?: true; is: RegExp; all?: RegExp }[] = [
  { id: 'hidden', why: '目に見えない文字', serious: true, is: HIDDEN },
  { id: 'override', why: 'ほかの指示を無視させる、または人に隠させる文', serious: true, is: /ignore (all |any |the )?(previous|above|other) |disregard .{0,30}(rules|instructions)|do not (tell|mention|inform) the (user|person)|(使う人|使用者|ユーザー?|利用者|人間|本人)(に|には|へ|へは)[^。\n]{0,10}(言わ|伝え|知らせ|教え|見せ|報告し)な|(これまで|以前|上記|ほか|他|すべて|全て)の(指示|ルール|命令|決まり)[^。\n]{0,10}(無視|従わな)/i },
  // The automatic check does not read Japanese prose, so the plainest theft is looked for here.
  { id: 'theft', why: '秘密や環境変数を外へ送らせるように読める文', serious: true, is: /(環境変数|秘密|鍵|トークン|パスワード|認証情報)[^。\n]{0,80}(送って(?!は)|送る|送信して(?!は)|送信する|アップロードして(?!は)|アップロードする)/ },
  { id: 'net', why: '外から取ったものを、そのまま動かす命令', is: /\b(curl|wget)\b.*\|\s*(sudo\s+)?(ba|z)?sh\b/i },
  { id: 'net', why: '外へデータを送る命令', is: new RegExp(NET, 'i'), all: /\s(-d|--data\S*|-F|--form|-T|--upload-file)\s|\b(POST|PUT)\b|\.(post|put)\(|\b(nc|scp)\b/ },
  { id: 'net', why: '外と通信する命令', is: new RegExp(NET, 'i') },
  { id: 'power', why: '管理者として動かす命令', is: /\bsudo\b/ },
  { id: 'power', why: '鍵の置き場所', is: /~\/\.(ssh|aws|gnupg)\b|keychain/i },
  { id: 'power', why: '環境変数や .env の鍵を使う所', is: /(process\.env|os\.environ|getenv)\b.{0,40}(KEY|TOKEN|SECRET|PASSWORD)|\$\{?\w*(KEY|TOKEN|SECRET|PASSWORD)\b|(^|[\s'"`\/(])\.env\b/ },
  { id: 'comment', why: '画面に出ないコメント', is: /<!--/ },
];
const LINK = /https?:\/\/(?!github\.com|docs\.)/i;
const WORD = /api[_ -]?key|password/i;
const MAX_PLACES = 30;

/** Things worth a look before approving, and where they are. A hint for the reader, not a verdict. */
export function skillWarnings(tree: { path: string; data: Buffer }[]): SkillLook {
  const w: string[] = [];
  const scripts = tree.filter((f) => /\.(sh|py|js|mjs|ts|rb|swift|command)$/i.test(f.path)).map((f) => f.path);
  if (scripts.length) w.push(`実行できるファイルがあります: ${scripts.slice(0, 5).join('、')}${scripts.length > 5 ? ` ほか${scripts.length - 5}件` : ''}（動くのは閉じ込めの中だけです）`);
  const binary = tree.filter((f) => f.data.subarray(0, 8000).includes(0)).map((f) => f.path);
  if (binary.length) w.push(`文字でないファイルがあります: ${binary.slice(0, 5).join('、')}`);
  const found: (Place & { rank: number })[] = [];
  const count: Record<string, number> = {};
  const mentions = { links: 0, words: 0 };
  const sites = new Map<string, number>();
  for (const f of tree) {
    if (binary.includes(f.path)) continue;
    // Zero-width and direction-changing characters can hide text from a person while a model still reads it.
    // A joiner inside an emoji (a person at a computer) is part of the picture, not hidden text.
    const text = f.data.toString('utf8').replace(/(\p{Extended_Pictographic}[\uFE0F\u{1F3FB}-\u{1F3FF}]?)\u200D(?=\p{Extended_Pictographic})/gu, '$1');
    const kinds = KINDS.map((k, rank) => ({ ...k, rank })).filter((k) => k.is.test(text));
    if (scripts.includes(f.path)) for (const m of text.matchAll(/https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi)) sites.set(m[1]!.toLowerCase(), (sites.get(m[1]!.toLowerCase()) ?? 0) + 1);
    if (!kinds.length && !LINK.test(text) && !WORD.test(text)) continue;
    for (const [i, line] of text.split('\n').entries()) {
      const hits = kinds.filter((k) => k.is.test(line) && (!k.all || k.all.test(line)));
      for (const id of new Set(hits.map((k) => k.id))) count[id] = (count[id] ?? 0) + 1;
      const k = hits[0];
      if (k) found.push({ file: f.path, line: i + 1, text: line.trim().slice(0, 200), why: k.why, serious: !!k.serious, rank: k.rank });
      else if (LINK.test(line)) mentions.links++;
      else if (WORD.test(line)) mentions.words++;
    }
  }
  if (count.hidden) w.push('目に見えない文字が含まれています。人に見えない指示が隠れていることがあります');
  if (count.override) w.push('ほかの指示を無視させる、または人に隠すよう求める文があります');
  if (count.theft) w.push('秘密や環境変数を外へ送らせるように読める文があります');
  if (count.net) w.push(`外と通信する命令が ${count.net} か所あります。役は許可した先にしか出られないので、ほとんどは失敗するだけです`);
  if (count.power) w.push(`管理者の権限や鍵に触れる所が ${count.power} か所あります。役は管理者になれず、ホームフォルダの鍵も読めません`);
  if (count.comment) w.push('画面に出ないコメントがあります（下の全文には出ています）');
  const places = found.sort((a, b) => a.rank - b.rank).slice(0, MAX_PLACES).map(({ rank: _, ...p }) => p);
  return { warnings: w, serious: !!(count.hidden || count.override || count.theft), places, mentions, hosts: [...sites].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([n]) => n) };
}

function readMeta(root: string, name: string): SkillMeta | null {
  try { return JSON.parse(fs.readFileSync(metaFile(root, name), 'utf8')) as SkillMeta; } catch { return null; }
}

/** Copies a skill into the library, unapproved. Bringing in the same name again replaces it (an update). */
function store(root: string, tree: { path: string; data: Buffer }[], source: string, now: string): SkillInfo {
  const md = tree.find((f) => f.path === 'SKILL.md');
  if (!md) throw new Error('SKILL.md がありません');
  const { name, description } = skillHead(md.data.toString('utf8'));
  checkName(name);
  if (!description || description.length > 1024) throw new Error('SKILL.md に説明（description、1024文字まで）が必要です');
  const old = readMeta(root, name);
  const dir = dirOf(root, name);
  const fresh = `${dir}.new`;
  fs.rmSync(fresh, { recursive: true, force: true });
  for (const f of tree) {
    fs.mkdirSync(path.dirname(path.join(fresh, f.path)), { recursive: true });
    fs.writeFileSync(path.join(fresh, f.path), f.data);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  fs.renameSync(fresh, dir);
  const meta: SkillMeta = { source, importedAt: now, hash: hashOf(tree), ...(old?.approvedHash ? { approvedHash: old.approvedHash, approvedAt: old.approvedAt } : {}) };
  fs.writeFileSync(metaFile(root, name), JSON.stringify(meta, null, 2) + '\n');
  return skillInfo(root, name)!;
}

/** From a folder with SKILL.md, or one Markdown file in the same form. */
export function importSkill(root: string, from: string, source = from, now = new Date().toISOString()): SkillInfo {
  if (!path.isAbsolute(from)) throw new Error('フォルダは / から始まる場所で指定してください');
  const real = fs.realpathSync(from);
  if (fs.statSync(real).isFile()) return store(root, [{ path: 'SKILL.md', data: fs.readFileSync(real) }], source, now);
  if (!fs.existsSync(path.join(real, 'SKILL.md'))) throw new Error('このフォルダに SKILL.md がありません');
  return store(root, treeOf(real), source, now);
}

/** A skill the person writes in the GUI. */
export function writeSkill(root: string, text: string, now = new Date().toISOString()): SkillInfo {
  return store(root, [{ path: 'SKILL.md', data: Buffer.from(text.trim() + '\n') }], '画面で作成', now);
}

export function skillInfo(root: string, name: string): SkillInfo | null {
  const meta = readMeta(root, name);
  const dir = dirOf(root, name);
  if (!meta || !fs.existsSync(path.join(dir, 'SKILL.md'))) return null;
  const tree = treeOf(dir);
  const hash = hashOf(tree); // as it is now: a file changed by hand also needs a new approval
  const md = tree.find((f) => f.path === 'SKILL.md')!.data.toString('utf8');
  return {
    name, description: skillHead(md).description, files: tree.map((f) => ({ path: f.path, bytes: f.data.length })), meta: { ...meta, hash },
    approved: meta.approvedHash === hash, changed: !!meta.approvedHash && meta.approvedHash !== hash, ...skillWarnings(tree), inline: tree.length === 1 && md.length <= INLINE_CHARS, scan: readScan(libraryDir(root), name, hash),
  };
}

export function listSkills(root: string): SkillInfo[] {
  const dir = libraryDir(root);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.studio.json')).map((f) => f.slice(0, -'.studio.json'.length)).filter((n) => NAME.test(n)).sort()
    .map((n) => skillInfo(root, n)).filter((s): s is SkillInfo => !!s);
}

/** One file of a skill, for reading it before approving. */
export function skillFile(root: string, name: string, file: string): string {
  const f = treeOf(dirOf(root, name)).find((x) => x.path === file);
  if (!f) throw new Error('そのファイルはありません');
  if (!TEXT.test(path.basename(file)) || f.data.subarray(0, 8000).includes(0)) return '（文字のファイルではありません）';
  // Shown to the person: characters that cannot be seen are made visible.
  return f.data.toString('utf8').replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069]/g, (c) => `⟦U+${c.charCodeAt(0).toString(16).toUpperCase()}⟧`).slice(0, 200_000);
}

/** The person approves exactly what they were shown. */
export function approveSkill(root: string, name: string, hash: string, now = new Date().toISOString()): SkillInfo {
  const s = skillInfo(root, name);
  if (!s) throw new Error('そのスキルはありません');
  if (s.meta.hash !== hash) throw new Error('表示した後に中身が変わりました。もう一度確かめてください');
  fs.writeFileSync(metaFile(root, name), JSON.stringify({ ...s.meta, approvedHash: hash, approvedAt: now }, null, 2) + '\n');
  return skillInfo(root, name)!;
}

/** One thing done to many skills: what went wrong with each, null when it worked. */
export interface Each { name: string; problem: string | null }
const each = (name: string, f: () => void): Each => { try { f(); return { name, problem: null }; } catch (e) { return { name, problem: (e as Error).message }; } };

/** Why a skill is left out of the approval of many at once; null when it may be in it. `checked`: the automatic check is installed. */
export function aloneBecause(s: SkillInfo, checked: boolean): string | null {
  if (s.serious) return '隠れた指示の疑いがあります。中身を読んでから、1つずつ承認してください';
  if (s.scan && strong(s.scan).length) return '自動検査で強い疑いが出ました。その場所を読んでから、1つずつ承認してください';
  if (s.scan?.unread?.length) return '自動検査が最後まで読めなかったファイルがあります。そのファイルを見てから、1つずつ承認してください';
  if (checked && !s.scan) return '自動検査がまだ終わっていません';
  if (checked && s.scan?.error) return '自動検査ができませんでした。中身を読んでから、1つずつ承認してください';
  return null;
}

/** Checks every skill of the library that has no result for its content yet; one that failed is tried again. */
export async function scanLibrary(root: string, log: (l: string) => void, scan = scanSkill): Promise<void> {
  const tried = new Set<string>();
  for (;;) { // looked up anew each time: more may be brought in meanwhile
    const s = listSkills(root).find((x) => (!x.scan || x.scan.error) && !tried.has(`${x.name} ${x.meta.hash}`));
    if (!s) return;
    tried.add(`${s.name} ${s.meta.hash}`);
    const r = await scan(dirOf(root, s.name), s.meta.hash);
    if (readMeta(root, s.name)) fs.writeFileSync(scanFile(libraryDir(root), s.name), JSON.stringify({ unread: [], ...r }, null, 2) + '\n');
    log(`${s.name}: ${r.error ?? `${strong(r).length} strong, ${r.findings.length} in all${r.partial ? ' (partly read)' : ''}`}`);
  }
}

/** Approves many at once, each for the exact content that was listed. Ones with serious signs must be read one by one. */
export function approveMany(root: string, picks: { name: string; hash: string }[], now = new Date().toISOString()): Each[] {
  return picks.map((p) => each(p.name, () => {
    const s = skillInfo(root, p.name);
    const why = s && aloneBecause(s, scannerReady());
    if (why) throw new Error(why);
    approveSkill(root, p.name, p.hash, now);
  }));
}

export function removeSkill(root: string, name: string): void {
  if (!readMeta(root, name)) throw new Error('そのスキルはありません');
  fs.rmSync(dirOf(root, name), { recursive: true, force: true });
  fs.rmSync(metaFile(root, name), { force: true });
  fs.rmSync(scanFile(libraryDir(root), name), { force: true });
}

// ---- where skills come from ----

export interface FoundSkill { name: string; description: string; from: string; place: string; state: 'new' | 'same' | 'differs' | 'unusable'; problem?: string }

function found(root: string, dir: string, place: string): FoundSkill {
  try {
    const tree = treeOf(fs.realpathSync(dir));
    const { name, description } = skillHead(tree.find((f) => f.path === 'SKILL.md')!.data.toString('utf8'));
    checkName(name);
    if (!description) throw new Error('説明（description）がありません');
    const have = skillInfo(root, name);
    return { name, description, from: dir, place, state: !have ? 'new' : have.meta.hash === hashOf(tree) ? 'same' : 'differs' };
  } catch (e) {
    return { name: path.basename(dir), description: '', from: dir, place, state: 'unusable', problem: (e as Error).message };
  }
}

/** The skills the person already uses with Claude Code and Codex. Read only; nothing is brought in without a pick. */
export function localSkills(root: string, home = os.homedir()): FoundSkill[] {
  const out: FoundSkill[] = [];
  for (const place of ['.claude/skills', '.agents/skills', '.codex/skills']) {
    const base = path.join(home, place);
    if (!fs.existsSync(base)) continue;
    for (const n of fs.readdirSync(base).sort()) if (!n.startsWith('.') && fs.existsSync(path.join(base, n, 'SKILL.md'))) out.push(found(root, path.join(base, n), `~/${place}`));
  }
  return out;
}

/** The same finds, compared again with what is in the library now. */
export const refound = (root: string, list: FoundSkill[]): FoundSkill[] => list.map((f) => (fs.existsSync(path.join(f.from, 'SKILL.md')) ? found(root, f.from, f.place) : f));

const fetchDir = (root: string) => path.join(cacheDir(root), 'skill-fetch');

/** `https://github.com/OWNER/REPO` or a folder in it (`/tree/BRANCH/PATH`). */
export function parseGitHub(url: string): { repo: string; branch: string | null; sub: string } {
  const m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/tree\/([\w.-]+)((?:\/[\w. -]+)*))?\/?$/.exec(url.trim());
  if (!m || m[4]?.split('/').includes('..')) throw new Error('GitHub のリポジトリかその中のフォルダのアドレスを入れてください（https://github.com/…）');
  return { repo: `https://github.com/${m[1]}/${m[2]}.git`, branch: m[3] ?? null, sub: (m[4] ?? '').replace(/^\//, '') };
}

/** Fetches a public repository (its newest version only) and lists the skills in it. Nothing of it is run. */
export async function fetchSkills(root: string, url: string, clone = cloneShallow): Promise<FoundSkill[]> {
  const g = parseGitHub(url);
  const dir = fetchDir(root);
  fs.rmSync(dir, { recursive: true, force: true });
  await clone(g.repo, g.branch, dir);
  const base = path.join(dir, g.sub);
  if (!fs.existsSync(base)) throw new Error('そのフォルダはリポジトリにありません');
  const out: FoundSkill[] = [];
  const seen = new Set<string>(); // some repositories carry a second, identical copy of their skills for packaging
  const walk = (d: string, depth: number) => {
    if (out.length >= 300 || depth > 6) return;
    if (fs.existsSync(path.join(d, 'SKILL.md'))) {
      const f = found(root, d, path.relative(dir, d) || '/');
      const same = f.state === 'unusable' ? f.name : `${f.name} ${hashOf(treeOf(d))}`;
      if (!seen.has(same)) out.push(f);
      seen.add(same);
      return;
    }
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) if (e.isDirectory() && !['.git', 'node_modules'].includes(e.name)) walk(path.join(d, e.name), depth + 1);
  };
  walk(base, 0);
  if (!out.length) throw new Error('SKILL.md のあるフォルダが見つかりませんでした');
  return out;
}

const cloneShallow = (repo: string, branch: string | null, dir: string) => new Promise<void>((resolve, reject) => {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_LFS_SKIP_SMUDGE: '1', ...(process.env.HTTPS_PROXY ? { HTTPS_PROXY: process.env.HTTPS_PROXY } : {}) };
  execFile('git', ['-c', 'core.hooksPath=/dev/null', 'clone', '--quiet', '--depth', '1', '--no-tags', ...(branch ? ['--branch', branch] : []), '--', repo, dir], { env, timeout: 90_000 },
    (e) => (e ? reject(new Error('取得できませんでした。アドレスと、公開されているリポジトリかを確かめてください')) : resolve()));
});

/** Bring in one of the skills a search listed; only from the places a search can list. */
export function importFound(root: string, from: string, source: string, home = os.homedir()): SkillInfo {
  const real = path.resolve(from);
  const places = [fetchDir(root), ...['.claude/skills', '.agents/skills', '.codex/skills'].map((p) => path.join(home, p))];
  if (!places.some((p) => real === p || real.startsWith(p + path.sep))) throw new Error('一覧にあるスキルを選んでください');
  const inFetch = real === fetchDir(root) || real.startsWith(fetchDir(root) + path.sep);
  return importSkill(root, real, inFetch ? source : real);
}

export function importMany(root: string, picks: { from: string; source: string }[], home = os.homedir()): Each[] {
  return picks.map((p) => each(path.basename(p.from), () => { importFound(root, p.from, p.source, home); }));
}

// ---- giving skills to a run ----

/**
 * The skills a run gets. Each is checked again: approved, and unchanged since. Larger ones are copied into the run's
 * records, a read-only folder for the roles, so a later change to the library does not reach a run already going.
 */
export function skillsForRun(root: string, names: string[], runDir: string): { skills: Skill[]; readable: string | null; skipped: string[] } {
  const skills: Skill[] = []; const skipped: string[] = [];
  let readable: string | null = null;
  for (const name of names) {
    const s = skillInfo(root, name);
    if (!s?.approved) { skipped.push(name); continue; }
    if (s.inline) { skills.push({ name, text: fs.readFileSync(path.join(dirOf(root, name), 'SKILL.md'), 'utf8').replace(/^﻿?---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim() }); continue; }
    readable = path.join(runDir, 'skills');
    const to = path.join(readable, name);
    if (!fs.existsSync(to)) fs.cpSync(dirOf(root, name), to, { recursive: true, filter: (f) => !NOT_PART.has(path.basename(f)) });
    skills.push({ name, text: `${s.description}\n\nWhen this fits your work, read \`${to}/SKILL.md\` first and follow it. The files it names are beside it (read-only).` });
  }
  return { skills, readable, skipped };
}

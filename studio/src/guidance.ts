/**
 * Short notes on how to work well with each vendor's agent, taken from the vendor's own pages (guidance/<vendor>.md).
 * The part "For the role" goes into the instructions of every role that runs on that vendor's model; the part 要点 is
 * for the person. `studio guidance-refresh` reads the pages again and drafts an update; only a person's approval in
 * the GUI puts it to use (kept in settings/guidance, so the repository's own notes stay as they are).
 */
import { settingsDir } from './places.ts';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VENDORS, vendorOf, type Vendor } from './models.ts';

const BUILTIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'guidance');
export const REFRESH_BUDGET_USD = 1;
const MAX_ROLE = 1500;

/** The vendors' own sites: a note may cite nothing else. */
export const OFFICIAL: Record<Vendor, string[]> = {
  anthropic: ['code.claude.com', 'claude.com', 'claude.dev', 'platform.claude.com', 'www.anthropic.com', 'anthropic.com'],
  openai: ['learn.chatgpt.com', 'developers.openai.com', 'platform.openai.com', 'help.openai.com', 'openai.com'],
  google: ['antigravity.google', 'ai.google.dev', 'cloud.google.com', 'firebase.google.com', 'blog.google'],
};

export interface Guidance { vendor: string; checked: string; sources: string[]; person: string; role: string }

export function parseGuidance(text: string): Guidance {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text.trim() + '\n');
  const head = m?.[1] ?? ''; const body = m?.[2] ?? '';
  const field = (k: string) => new RegExp(`^${k}:\\s*(.+)$`, 'm').exec(head)?.[1]?.trim() ?? '';
  const part = (title: string) => new RegExp(`^## ${title}\\s*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm').exec(body)?.[1]?.trim() ?? '';
  return { vendor: field('vendor'), checked: field('checked'), sources: [...head.matchAll(/^\s+-\s+(\S+)$/gm)].map((x) => x[1]!), person: part('要点'), role: part('For the role') };
}

/** Why a note cannot be used; empty = fine. */
export function guidanceProblems(g: Guidance, vendor: Vendor): string[] {
  const p: string[] = [];
  if (g.vendor !== vendor) p.push(`vendor は ${vendor} でなければなりません`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(g.checked)) p.push('checked に日付がありません');
  if (!g.sources.length || g.sources.length > 8) p.push('出典は1〜8件にしてください');
  for (const s of g.sources) if (!OFFICIAL[vendor].some((h) => s.startsWith(`https://${h}/`))) p.push(`公式のページではない出典があります: ${s}`);
  if (!g.person) p.push('「要点」がありません');
  if (!g.role) p.push('「For the role」がありません');
  if (g.role.length > MAX_ROLE) p.push(`「For the role」が長すぎます（${g.role.length}文字、上限 ${MAX_ROLE}）`);
  return p;
}

export const guidanceDir = (root: string) => path.join(settingsDir(root), 'guidance');
const approvedFile = (root: string, v: Vendor) => path.join(guidanceDir(root), `${v}.md`);
export const draftFileOf = (root: string, v: Vendor) => path.join(guidanceDir(root), `${v}.draft.md`);

/** The note in use: the one the person approved, else the repository's. */
export function guidanceText(vendor: Vendor, root?: string): string {
  const own = root ? approvedFile(root, vendor) : null;
  const builtin = path.join(BUILTIN, `${vendor}.md`);
  if (!own || !fs.existsSync(own)) return fs.readFileSync(builtin, 'utf8');
  // A newer note that came with the repository replaces an older approved one.
  const a = fs.readFileSync(own, 'utf8'); const b = fs.readFileSync(builtin, 'utf8');
  return parseGuidance(b).checked > parseGuidance(a).checked ? b : a;
}

/** Added to the instructions of a role that runs on `model`. */
export function roleGuidance(model: string, root?: string): string {
  const g = parseGuidance(guidanceText(vendorOf(model), root));
  return g.role ? `# Working notes for this model's agent (from its vendor's own guidance)\n\n${g.role}` : '';
}

export interface GuidanceView { vendor: Vendor; text: string; checked: string; sources: string[]; person: string; role: string; draft: { text: string; summary: string; problems: string[] } | null }
export function guidanceViews(root: string): GuidanceView[] {
  return VENDORS.map((vendor) => {
    const text = guidanceText(vendor, root);
    const g = parseGuidance(text);
    const f = draftFileOf(root, vendor);
    const d = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
    const sum = f.replace(/\.md$/, '.summary.txt');
    return {
      vendor, text, checked: g.checked, sources: g.sources, person: g.person, role: g.role,
      draft: d === null ? null : { text: d, summary: fs.existsSync(sum) ? fs.readFileSync(sum, 'utf8') : '', problems: guidanceProblems(parseGuidance(d), vendor) },
    };
  });
}

export function saveDraft(root: string, vendor: Vendor, text: string, summary: string): string[] {
  fs.mkdirSync(guidanceDir(root), { recursive: true });
  fs.writeFileSync(draftFileOf(root, vendor), text.trim() + '\n');
  fs.writeFileSync(draftFileOf(root, vendor).replace(/\.md$/, '.summary.txt'), summary.trim() + '\n');
  return guidanceProblems(parseGuidance(text), vendor);
}

/** The person's decision on a draft, after reading (and maybe editing) it. */
export function decideDraft(root: string, vendor: Vendor, accept: boolean, text?: string): void {
  const f = draftFileOf(root, vendor);
  if (!fs.existsSync(f)) throw new Error('下書きがありません');
  if (accept) {
    const t = text ?? fs.readFileSync(f, 'utf8');
    const bad = guidanceProblems(parseGuidance(t), vendor);
    if (bad.length) throw new Error(bad.join(' / '));
    fs.writeFileSync(approvedFile(root, vendor), t.trim() + '\n');
  }
  for (const x of [f, f.replace(/\.md$/, '.summary.txt')]) fs.rmSync(x, { force: true });
}

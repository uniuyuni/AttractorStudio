/** criteria.json: what "finished" means. Plain data + a validator; no I/O besides readCriteria. */
import fs from 'node:fs';

export interface CriterionItem {
  id: string;
  text: string;
  required: boolean;
  /** How an auditor can check it (one line). */
  how: string;
}

export interface Criteria {
  schema: 1;
  title: string;
  items: CriterionItem[];
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/** Returns the criteria, or throws one Error listing every problem. */
export function parseCriteria(raw: unknown): Criteria {
  const errs: string[] = [];
  const o = raw as Record<string, unknown> | null;
  if (typeof o !== 'object' || o === null || Array.isArray(o)) throw new Error('合格基準の形が正しくありません');
  if (o.schema !== 1) errs.push('schema は 1 にしてください');
  if (!isStr(o.title)) errs.push('title（題）が空です');
  const items: CriterionItem[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(o.items) || o.items.length === 0) errs.push('合格基準の項目がありません');
  else o.items.forEach((it: Record<string, unknown>, i) => {
    const at = `${i + 1}番目の項目`;
    if (typeof it !== 'object' || it === null) { errs.push(`${at} の形が正しくありません`); return; }
    if (!isStr(it.id) || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(it.id)) errs.push(`${at} の ID は F1 や Q2 のように書いてください`);
    else if (seen.has(it.id)) errs.push(`${at} の ID「${it.id}」が重なっています`);
    else seen.add(it.id);
    if (!isStr(it.text)) errs.push(`${at} の内容が空です`);
    if (typeof it.required !== 'boolean') errs.push(`${at} の必須（required）は true か false にしてください`);
    if (!isStr(it.how)) errs.push(`${at} の確かめ方が空です`);
    items.push({ id: String(it.id), text: String(it.text), required: it.required === true, how: String(it.how) });
  });
  if (errs.length) throw new Error('合格基準に直すところがあります:\n- ' + errs.join('\n- '));
  return { schema: 1, title: o.title as string, items };
}

export function readCriteria(file: string): Criteria {
  let raw: unknown;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`criteria file ${file}: ${(e as Error).message}`); }
  return parseCriteria(raw);
}

/** Markdown list used inside prompts. */
export function renderCriteria(c: Criteria): string {
  return c.items.map((i) => `- **${i.id}** (${i.required ? 'required' : 'optional'}): ${i.text}\n  - how to check: ${i.how}`).join('\n');
}

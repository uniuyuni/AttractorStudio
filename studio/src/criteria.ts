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
  if (typeof o !== 'object' || o === null || Array.isArray(o)) throw new Error('criteria: top level must be an object');
  if (o.schema !== 1) errs.push('schema must be 1');
  if (!isStr(o.title)) errs.push('title must be a non-empty string');
  const items: CriterionItem[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(o.items) || o.items.length === 0) errs.push('items must be a non-empty array');
  else o.items.forEach((it: Record<string, unknown>, i) => {
    const at = `items[${i}]`;
    if (typeof it !== 'object' || it === null) { errs.push(`${at} must be an object`); return; }
    if (!isStr(it.id) || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(it.id)) errs.push(`${at}.id must look like F1 / Q2`);
    else if (seen.has(it.id)) errs.push(`${at}.id "${it.id}" is duplicated`);
    else seen.add(it.id);
    if (!isStr(it.text)) errs.push(`${at}.text must be a non-empty string`);
    if (typeof it.required !== 'boolean') errs.push(`${at}.required must be true or false`);
    if (!isStr(it.how)) errs.push(`${at}.how must be a non-empty string`);
    items.push({ id: String(it.id), text: String(it.text), required: it.required === true, how: String(it.how) });
  });
  if (errs.length) throw new Error('criteria.json is invalid:\n- ' + errs.join('\n- '));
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

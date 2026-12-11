/** Prompt templates live in prompts/*.md; `{{name}}` is replaced in one pass (inserted text is never re-expanded). */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Audit } from './audit.ts';
import { MIN_NEW_MUTATIONS } from './audit.ts';
import type { Criteria } from './criteria.ts';
import { renderCriteria } from './criteria.ts';
import { passIds } from './judge.ts';

export const PROMPTS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'prompts');
export type TemplateName = 'builder-first' | 'builder-next' | 'auditor';

/** Throws if the template uses a variable that was not given, or if a given variable is unused. */
export function renderTemplate(template: string, vars: Record<string, string>): string {
  const used = new Set<string>();
  const out = template.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => {
    if (!(name in vars)) throw new Error(`prompt template needs variable "${name}"`);
    used.add(name);
    return vars[name]!;
  });
  const extra = Object.keys(vars).filter((k) => !used.has(k));
  if (extra.length) throw new Error(`prompt variable(s) not used by the template: ${extra.join(', ')}`);
  return out;
}

export function loadTemplate(name: TemplateName, dir = PROMPTS_DIR): string {
  return fs.readFileSync(path.join(dir, `${name}.md`), 'utf8');
}

export const AUDIT_SCHEMA_TEXT = `{
  "schema": 1,
  "items": [ { "id": "F1", "verdict": "pass|partial|fail|unverifiable", "evidence": "what you ran/read and saw" } ],
  "findings": [ { "severity": "critical|major|minor", "text": "...", "itemId": "F3 (optional)" } ],
  "claimChecks": [ { "claim": "the builder's statement", "result": "confirmed|refuted|unverifiable", "evidence": "..." } ],
  "mutations": [ { "description": "one specific line", "detected": true, "known": false } ]
}`;

export interface RoundPromptInput {
  spec: string;
  criteria: Criteria;
  round: number;
  prevAudit: Audit | null;
  /** Builder report of the round being audited (auditor only). */
  report?: string;
  /** Names of items that dropped in the attempt that was reverted. */
  regressed?: string[];
  usedMutations?: string[];
  templatesDir?: string;
}

export function builderPrompt(i: RoundPromptInput): string {
  const dir = i.templatesDir;
  const crit = renderCriteria(i.criteria);
  if (!i.prevAudit) return renderTemplate(loadTemplate('builder-first', dir), { spec: i.spec, criteria: crit });
  const redo = i.regressed?.length
    ? `\n## This is a REDO\nYour previous attempt at this round was reverted because it broke items that had passed: ${i.regressed.join(', ')}. Start again from the restored files and do not touch what those items depend on.\n`
    : '';
  return renderTemplate(loadTemplate('builder-next', dir), {
    spec: i.spec, criteria: crit, previousRound: String(i.round - 1),
    previousAudit: '```json\n' + JSON.stringify(i.prevAudit, null, 2) + '\n```',
    passingIds: passIds(i.prevAudit).join(', ') || '(none)', redoNote: redo,
  });
}

export function auditorPrompt(i: RoundPromptInput): string {
  const used = i.usedMutations?.length ? i.usedMutations.map((m) => `   - ${m}`).join('\n') : '   (none yet)';
  return renderTemplate(loadTemplate('auditor', i.templatesDir), {
    round: String(i.round), spec: i.spec, criteria: renderCriteria(i.criteria), report: i.report?.trim() || '(the builder wrote no report)',
    previousMutations: used, minNewMutations: String(MIN_NEW_MUTATIONS), auditSchema: AUDIT_SCHEMA_TEXT,
  });
}

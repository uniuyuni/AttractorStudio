/** Prompt templates live in prompts/*.md; `{{name}}` is replaced in one pass (inserted text is never re-expanded). */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Audit } from './audit.ts';
import { MAX_NEW_MUTATIONS_FIRST, MAX_NEW_MUTATIONS_LATER, MIN_NEW_MUTATIONS } from './audit.ts';
import type { Criteria } from './criteria.ts';
import { renderCriteria } from './criteria.ts';
import { passIds } from './judge.ts';
import { SCENARIO_SCHEMA_LINE } from './scenarios.ts';

export const PROMPTS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'prompts');
export type TemplateName = 'builder-first' | 'builder-next' | 'builder-auto-first' | 'builder-auto-next' | 'auditor';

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

/** Folder inside the auditor's snapshot that holds the previous accepted version. */
export const PREV_DIR = '.prev';
export const BASE_DIR = '.base';

export const AUDIT_SCHEMA_TEXT = `{
  "schema": 1,
  "items": [ { "id": "F1", "verdict": "pass|partial|fail|unverifiable", "evidence": "what you ran/read and saw", "preexisting": false } ],
  "findings": [ { "severity": "critical|major|minor", "text": "...", "itemId": "F3 (optional)", "beyondSpec": false } ],
  "followUps": [ { "finding": "a finding of the previous audit", "status": "fixed|open", "evidence": "..." } ],
  "claimChecks": [ { "claim": "the builder's statement", "result": "confirmed|refuted|unverifiable", "evidence": "..." } ],
  "mutations": [ { "description": "one specific line", "detected": true, "known": false } ],
  "forPerson": { "summary": "日本語で2〜3文", "items": [ { "id": "F1", "text": "日本語で1文" } ], "fixed": ["..."], "left": ["..."], "unchecked": ["..."] }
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
  /** Files that differ from the previous accepted version (auditor, round 2 and later). */
  changedFiles?: string[];
  /** True when the snapshot holds the version the run started from in `.base/` (a fix of an existing project). */
  hasBase?: boolean;
  /** The studio's check of the playbook's file rule (nextRun.ts guardNote), for criterion G1. */
  guardNote?: string;
  /** The builder decides how to work (playbook setting approach: free). */
  free?: boolean;
  /** The auditor's part on the usage scenarios (scenarios.ts scenariosSection); empty or absent when the run has none. */
  scenarios?: string;
  templatesDir?: string;
}

export function builderPrompt(i: RoundPromptInput): string {
  const dir = i.templatesDir;
  const crit = renderCriteria(i.criteria);
  if (!i.prevAudit) return renderTemplate(loadTemplate(i.free ? 'builder-auto-first' : 'builder-first', dir), { spec: i.spec, criteria: crit });
  const redo = i.regressed?.length
    ? `\n## This is a REDO\nYour previous attempt at this round was reverted because it broke items that had passed: ${i.regressed.join(', ')}. Start again from the restored files and do not touch what those items depend on.\n`
    : '';
  return renderTemplate(loadTemplate(i.free ? 'builder-auto-next' : 'builder-next', dir), {
    spec: i.spec, criteria: crit, previousRound: String(i.round - 1),
    previousAudit: '```json\n' + JSON.stringify(i.prevAudit, null, 2) + '\n```',
    passingIds: passIds(i.prevAudit).join(', ') || '(none)', redoNote: redo,
  });
}

export function auditorPrompt(i: RoundPromptInput): string {
  const used = i.usedMutations?.length ? i.usedMutations.map((m) => `   - ${m}`).join('\n') : '   (none yet)';
  const prevPass = i.prevAudit ? passIds(i.prevAudit) : [];
  const previous = i.prevAudit
    ? `The previous accepted version of the deliverable is in \`${PREV_DIR}/\` (reference only: never edit it, and leave it out of your working copies). ` +
      `Items that passed in the previous audit: ${prevPass.join(', ') || '(none)'}.\n` +
      `For EACH of those items that you are not going to pass now, run the very same check that fails against \`${PREV_DIR}/\` too, and add "preexisting" to that item: ` +
      `true if it fails there as well (the defect was already present and the earlier audit missed it), false if it works there and fails now (this round broke it). ` +
      `Say in the evidence what you ran on both versions. Omit "preexisting" for every other item.`
    : 'This is the first audit: there is no previous version. Omit "preexisting" everywhere.';
  const base = i.hasBase
    ? `\n\nThe version this run started from, before any change made in this run, is in \`${BASE_DIR}/\` (reference only: never edit it, and leave it out of your working copies). ` +
      'Use it for every item that compares with the starting (inspected) version: reproduce a problem there, and run the same tests there and here.'
    : '';
  const prevFindings = (i.prevAudit?.findings ?? []).filter((f) => !f.beyondSpec);
  const followUps = prevFindings.length
    ? 'Before anything else, re-check every finding of the previous audit below on the current version and record each in "followUps" (fixed/open, with what you ran). ' +
      'A finding that is still open goes into "findings" again, word for word where possible, so it can be tracked across rounds.\n' +
      prevFindings.map((f) => `- [${f.severity}${f.itemId ? ' ' + f.itemId : ''}] ${f.text}`).join('\n')
    : 'There are no earlier findings to re-check. Use an empty "followUps" array.';
  // Later rounds: every item is still checked once, but the expensive digging goes where something could have changed.
  const changed = i.changedFiles?.length ? i.changedFiles.map((f) => `\`${f}\``).join(', ') : null;
  const focus = i.prevAudit
    ? 'This is a follow-up audit, so do not repeat the whole exploration of the first one. ' +
      'For EVERY criterion run the check named in its `how` once on the current version: that is what catches a regression, and it is not optional. ' +
      'Spend the deeper probing (edge cases, reading code, extra experiments) only on: items that did not pass last time, the earlier findings listed above, ' +
      `and behaviour that the changed files can affect. ${changed ? `Files that differ from the previous accepted version: ${changed}.` : 'Find the changed files with a diff against the previous version.'} ` +
      'An item that passed last time, passes its named check now and is not touched by those files keeps `pass` with that check as evidence.'
    : 'This is the first audit: cover every criterion thoroughly.';
  const missed = (i.prevAudit?.mutations ?? []).filter((m) => !m.detected);
  const survivors = missed.length
    ? `First re-run these mutations that the tests missed in the previous audit (mark each \`known: true\`): ${missed.map((m) => m.description).join(' | ')}. Do not re-run earlier mutations that were detected.`
    : '';
  return renderTemplate(loadTemplate('auditor', i.templatesDir), {
    previous: previous + base + (i.guardNote ?? '') + (i.scenarios ?? ''), followUps, focus, survivors, maxNewMutations: String(i.prevAudit ? MAX_NEW_MUTATIONS_LATER : MAX_NEW_MUTATIONS_FIRST),
    round: String(i.round), spec: i.spec, criteria: renderCriteria(i.criteria), report: i.report?.trim() || '(the builder wrote no report)',
    previousMutations: used, minNewMutations: String(MIN_NEW_MUTATIONS), auditSchema: i.scenarios ? AUDIT_SCHEMA_TEXT.replace(/\n\}$/, `,\n${SCENARIO_SCHEMA_LINE.replace(/,$/, '')}\n}`) : AUDIT_SCHEMA_TEXT,
  });
}

/** What each role's prompt says, in Japanese, for the person to read. `current` is false once the prompt changed after its summary was written. */
export function promptSummary(file: string): { points: string[]; current: boolean } | null {
  const all = JSON.parse(fs.readFileSync(path.join(PROMPTS_DIR, 'summary.ja.json'), 'utf8')) as Record<string, { sha: string; points: string[] }>;
  const s = all[file];
  return s ? { points: s.points, current: s.sha === createHash('sha256').update(fs.readFileSync(path.join(PROMPTS_DIR, file))).digest('hex').slice(0, 12) } : null;
}

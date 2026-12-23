/**
 * The "inspect" playbook: look at an existing project for real problems, without changing it.
 *
 *   inspector (fresh copy, reads and runs, changes nothing) -> findings with evidence
 *   verifier  (another fresh copy, sees only the findings)  -> confirmed / not reproduced / not a problem
 *   score     (only when an answer key was given; no role ever sees it) -> found, missed, false alarms
 *   the person picks, on question cards, which confirmed findings to fix -> loop/fix-request.md for a quick fix
 *
 * The pure parts (parsing, scoring, the cards) are here; the run itself is driven from runLoop (loop.ts).
 */
import path from 'node:path';
import type { RoleName } from './loopState.ts';

export type Severity = 'critical' | 'major' | 'minor' | 'unknown';
export interface Finding {
  id: string;
  /** One line, in Japanese for the person (older reports: English). */
  title: string;
  severity: Severity; where: string; what: string; evidence: string; confidence: string;
  /** The `説明` field: two or three plain Japanese sentences for the person who decides whether to fix it. */
  plain: string;
  /** What the obvious fix makes happen more often or at once, and at what size that could hurt (older reports: absent). */
  cost?: string;
  /** Which reviewers found it (a whole-project review, review.ts). */
  by?: RoleName[];
}
export type VerdictKind = 'confirmed' | 'not-reproduced' | 'not-a-problem';
export interface Verdict { id: string; verdict: VerdictKind; severity?: Severity; note: string; /** An earlier finding that is the same problem. */ sameAs?: string }

/** Known problems in the inspected code, kept by the person or the orchestrator: never shown to a role. */
export interface ExpectItem { id: string; summary: string; files: string[]; keywords: string[] }
export interface AnswerKey { schema: 1; items: ExpectItem[] }

export interface InspectionScore {
  expected: number;
  /** Known problems a finding matched (by file and keyword). */
  found: { expect: string; finding: string; confirmed: boolean }[];
  missed: string[];
  findings: number;
  confirmed: number;
  /** Findings the verifier did not reproduce or found harmless. */
  falseAlarms: number;
  /** Findings without a verdict (the verifier skipped them or its answer was unreadable). */
  unchecked: number;
}

const SEVERITIES: Severity[] = ['critical', 'major', 'minor'];
/** Severity as the person reads it on the screen. */
export const SEVERITY_JA: Record<Severity, string> = { critical: '重大', major: '中', minor: '軽微', unknown: '不明' };
const sev = (s: string | undefined): Severity => { const v = String(s ?? '').trim().toLowerCase(); return (SEVERITIES as string[]).includes(v) ? (v as Severity) : 'unknown'; };

/** The `## Findings` section of the inspector's report (prompts/inspector.md). */
export function parseFindings(report: string): Finding[] {
  const m = /^##\s*Findings\s*$([\s\S]*?)(?=^##\s(?!#)|(?![\s\S]))/im.exec(report);
  if (!m) return [];
  const out: Finding[] = [];
  const parts = m[1]!.split(/^###\s+/m).slice(1);
  for (const p of parts) {
    const head = /^(F\d+)[.:)]?\s*(.*)$/.exec(p.split('\n')[0]!.trim());
    if (!head) continue;
    const field = (name: string) => {
      const label = (n: string) => `^\\s*[-*]\\s*\\**(?:${n})(?::\\**|\\**\\s*:)`;
      const f = new RegExp(`${label(name)}\\s*([\\s\\S]*?)(?=${label('Severity|Where|What happens|Evidence|Confidence|Cost of fixing|説明')}|(?![\\s\\S]))`, 'im').exec(p);
      return f ? f[1]!.trim() : '';
    };
    out.push({ id: head[1]!, title: head[2]!.trim(), severity: sev(field('Severity')), where: field('Where'), what: field('What happens'), evidence: field('Evidence'), confidence: field('Confidence').toLowerCase(), plain: field('説明'), ...(field('Cost of fixing') ? { cost: field('Cost of fixing') } : {}) });
  }
  return out;
}

/** The findings as the verifier sees them: the claims and their evidence, not the inspector's other notes. */
export function renderFindings(fs: Finding[]): string {
  return fs.map((f) => `### ${f.id}. ${f.title}\n- Severity (reviewer's): ${f.severity}\n- Where: ${f.where}\n- What happens: ${f.what}\n- Evidence given: ${f.evidence}${f.cost ? `\n- Cost of fixing (inspector's guess): ${f.cost}` : ''}`).join('\n\n');
}

/** The findings another verifier run checks, one line each. */
export const othersSection = (fs: Finding[]): string => (fs.length ? `\n## Findings someone else checks\nDo not judge these; they are here only so that you can name one in "sameAs".\n${fs.map((f) => `- ${f.id}. ${f.title} (${f.where})`).join('\n')}\n` : '');

const num = (id: string) => Number(id.slice(1));

/** The verifier's JSON block. Unknown ids and bad verdicts are dropped (reported as problems). `all`: every finding it may name as the same problem. */
export function parseVerdicts(text: string, ids: string[], all: string[] = ids): { verdicts: Verdict[]; problems: string[] } {
  const problems: string[] = [];
  const block = /```(?:json)?\s*\n([\s\S]*?)```/.exec(text)?.[1] ?? text;
  let raw: any;
  try { raw = JSON.parse(block.trim()); } catch (e) { return { verdicts: [], problems: [`the verifier's answer is not valid JSON: ${(e as Error).message}`] }; }
  const out: Verdict[] = [];
  for (const v of Array.isArray(raw?.verdicts) ? raw.verdicts : []) {
    if (!ids.includes(v?.id)) { problems.push(`verdict for an unknown finding ${String(v?.id)}`); continue; }
    if (!['confirmed', 'not-reproduced', 'not-a-problem'].includes(v.verdict)) { problems.push(`${v.id}: unknown verdict ${String(v.verdict)}`); continue; }
    if (out.some((x) => x.id === v.id)) { problems.push(`${v.id}: judged twice; the first verdict counts`); continue; }
    out.push({ id: v.id, verdict: v.verdict, ...(v.severity ? { severity: sev(v.severity) } : {}), note: String(v.note ?? '').trim(), ...(all.includes(v.sameAs) && num(v.sameAs) < num(v.id) ? { sameAs: String(v.sameAs) } : {}) });
  }
  for (const id of ids) if (!out.some((v) => v.id === id)) problems.push(`${id}: no verdict`);
  return { verdicts: out, problems };
}

/**
 * Findings the verifier called the same problem become one: the earlier (worse) one stays and names everyone who found
 * it. Only when both got the same verdict; otherwise both stay for the person to see.
 */
export function foldDuplicates(findings: Finding[], verdicts: Verdict[]): { findings: Finding[]; verdicts: Verdict[]; merged: { id: string; into: string }[] } {
  const v = new Map(verdicts.map((x) => [x.id, x]));
  const merged: { id: string; into: string }[] = [];
  const kept = new Map(findings.map((f) => [f.id, { ...f }]));
  for (const f of findings) {
    const mine = v.get(f.id);
    let into = mine?.sameAs;
    while (into && !kept.has(into)) into = merged.find((m) => m.id === into)?.into; // the same as one that was itself folded
    if (!mine || !into || v.get(into)?.verdict !== mine.verdict) continue;
    const root = kept.get(into)!;
    if (root.by || f.by) root.by = [...new Set([...(root.by ?? []), ...(f.by ?? [])])];
    kept.delete(f.id); merged.push({ id: f.id, into });
  }
  return { findings: [...kept.values()], verdicts: verdicts.filter((x) => kept.has(x.id)), merged };
}

export function checkAnswerKey(raw: unknown): AnswerKey {
  const k = raw as AnswerKey;
  const errs: string[] = [];
  if (k?.schema !== 1) errs.push('schema must be 1');
  if (!Array.isArray(k?.items) || !k.items.length) errs.push('items must be a non-empty list');
  else for (const [i, it] of k.items.entries()) {
    if (typeof it?.id !== 'string' || !it.id.trim()) errs.push(`items[${i}].id is required`);
    if (!Array.isArray(it?.files) || !it.files.length) errs.push(`items[${i}].files must name at least one file`);
    if (!Array.isArray(it?.keywords) || !it.keywords.length) errs.push(`items[${i}].keywords must name at least one word`);
  }
  if (errs.length) throw new Error('answer key: ' + errs.join('; '));
  return k;
}

/**
 * A finding matches a known problem when it points at one of its files and uses one of its words. Mechanical on
 * purpose: the score must not depend on another model's reading. Each finding counts for at most one problem.
 */
export function scoreFindings(findings: Finding[], verdicts: Verdict[], key: AnswerKey): InspectionScore {
  const v = (id: string) => verdicts.find((x) => x.id === id);
  const used = new Set<string>();
  const found: InspectionScore['found'] = [];
  for (const it of key.items) {
    const files = it.files.map((f) => path.basename(f).toLowerCase());
    const words = it.keywords.map((w) => w.toLowerCase());
    const hit = findings.find((f) => {
      if (used.has(f.id)) return false;
      const text = `${f.title}\n${f.where}\n${f.what}\n${f.evidence}`.toLowerCase();
      return files.some((b) => text.includes(b)) && words.some((w) => text.includes(w));
    });
    if (hit) { used.add(hit.id); found.push({ expect: it.id, finding: hit.id, confirmed: v(hit.id)?.verdict === 'confirmed' }); }
  }
  return {
    expected: key.items.length, found, missed: key.items.filter((it) => !found.some((f) => f.expect === it.id)).map((it) => it.id),
    findings: findings.length, confirmed: verdicts.filter((x) => x.verdict === 'confirmed').length,
    falseAlarms: verdicts.filter((x) => x.verdict !== 'confirmed').length, unchecked: findings.filter((f) => !v(f.id)).length,
  };
}

/** One question card per confirmed finding: fix it, leave it, or decide later. */
export function fixQuestions(findings: Finding[], verdicts: Verdict[], roleJa: (r: RoleName) => string = (r) => r): string {
  const rows = findings.filter((f) => verdicts.find((v) => v.id === f.id)?.verdict === 'confirmed');
  return rows.map((f, i) => {
    const v = verdicts.find((x) => x.id === f.id)!;
    const s = v.severity && v.severity !== 'unknown' ? v.severity : f.severity;
    const about = f.plain || `${f.where}${f.what ? `: ${f.what}` : ''}`;
    return `### Q${i + 1}. ${f.id}（${SEVERITY_JA[s]}）${f.title}\n${about}\n場所: ${f.where}${f.by ? `\n見つけた役: ${f.by.map(roleJa).join('、')}` : ''}\n確認役: ${v.note || '再現できた'}\n` +
      `- [x] 直す: 次の小さな修正で直す\n- [ ] 直さない: 意図どおりか、直す価値が低い\n- [ ] あとで判断する: 今回は直さず、一覧に残す`;
  }).join('\n\n');
}

/** The findings the person chose to fix, as the request for a quick-fix run. Empty when none was chosen. */
export function chosenFindings(findings: Finding[], answersMd: string): Finding[] {
  return findings.filter((f) => {
    const m = new RegExp(`^- Q\\d+\\. ${f.id}（[^\\n]*\\n\\s*Answer: ([^\\n]*)`, 'm').exec(answersMd);
    return m ? /^直す/.test(m[1]!.trim()) : false;
  });
}

export function fixRequest(findings: Finding[], verdicts: Verdict[], answersMd: string): string {
  const chosen = chosenFindings(findings, answersMd);
  if (!chosen.length) return '';
  return '# Fix these confirmed findings\n\nAn inspection found these problems and the person chose to fix them. Reproduce each one first, then make the smallest change that fixes it, and add a test that fails before the fix and passes after it. Before changing, work out what your fix makes happen more often or at once, and test it at a realistic size past the obvious limits, not only at the size in the example. Do not change anything else.\n\n' +
    chosen.map((f) => `${renderFindings([f])}\n- Verifier: ${verdicts.find((v) => v.id === f.id)?.note ?? ''}`).join('\n\n') + '\n';
}

/** The person-facing summary of one inspection (Japanese, like the GUI). */
export function renderInspection(findings: Finding[], verdicts: Verdict[], score: InspectionScore | null, problems: string[], o: { title?: string; roleJa?: (r: RoleName) => string } = {}): string {
  const V: Record<VerdictKind, string> = { confirmed: '再現した', 'not-reproduced': '再現しなかった', 'not-a-problem': '問題ではない' };
  const lines = [`# ${o.title ?? '点検の結果'}`, ''];
  if (!findings.length) lines.push('問題は見つかりませんでした。');
  else {
    lines.push('| 指摘 | 重さ | 場所 | 確認役の判定 | メモ |', '|---|---|---|---|---|');
    for (const f of findings) {
      const v = verdicts.find((x) => x.id === f.id);
      const title = (f.title + (f.plain ? `<br>${f.plain}` : '') + (f.by ? `<br>見つけた役: ${f.by.map(o.roleJa ?? ((r) => r)).join('、')}` : '')).replace(/\|/g, '/').replace(/\n/g, ' ');
      lines.push(`| ${f.id} ${title} | ${SEVERITY_JA[v?.severity && v.severity !== 'unknown' ? v.severity : f.severity]} | ${f.where.replace(/\|/g, '/')} | ${v ? V[v.verdict] : '未確認'} | ${(v?.note ?? '').replace(/\|/g, '/').replace(/\n/g, ' ')} |`);
    }
  }
  if (score) {
    lines.push('', '## 正解との照合', '', `既知の問題 ${score.expected} 件のうち ${score.found.length} 件を見つけた（うち確認役も再現 ${score.found.filter((f) => f.confirmed).length} 件）。`,
      `指摘 ${score.findings} 件のうち、再現 ${score.confirmed} 件、誤り（再現せず・問題でない）${score.falseAlarms} 件、未確認 ${score.unchecked} 件。`);
    if (score.found.length) lines.push(...score.found.map((f) => `- ${f.expect} ← ${f.finding}${f.confirmed ? '' : '（確認役は再現せず）'}`));
    if (score.missed.length) lines.push(`- 見逃し: ${score.missed.join(', ')}`);
  }
  if (problems.length) lines.push('', '## 注意', '', ...problems.map((p) => `- ${p}`));
  return lines.join('\n') + '\n';
}

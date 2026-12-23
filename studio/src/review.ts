/**
 * The "review" playbook: a whole-project review by several reviewers, each with one subject. The subjects and their
 * procedures come from Anthropic's PR Review Toolkit (vendor/pr-review-toolkit, unchanged); prompts/whole-review.md says
 * how to use a procedure written for a diff on a whole project, and asks for the same findings as the inspect playbook.
 *
 *   reviewers (one after another, each in its own fresh copy) -> findings, numbered together, worst first
 *   verifier  (in batches, each in a fresh copy)              -> verdicts, and which findings are the same problem
 *   then as in the inspect playbook: the person picks which confirmed findings to fix
 *
 * The toolkit's sixth agent, code-simplifier, changes code, so it is not a reviewer here.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Finding } from './inspect.ts';
import { skillBody, VENDOR_DIR } from './lens.ts';
import type { RoleName } from './loopState.ts';
import { PROMPTS_DIR, renderTemplate } from './prompts.ts';

export type ReviewerId = 'code' | 'errors' | 'tests' | 'types' | 'comments';
export interface Reviewer { id: ReviewerId; role: RoleName; /** Shown to the person. */ name: string; about: string; agent: string; focus: string }

export const REVIEWERS: readonly Reviewer[] = [
  { id: 'code', role: 'review-code', name: 'コード全般', about: 'バグと、プロジェクトの決まりへの違反', agent: 'code-reviewer', focus: 'bugs, and breaches of the project\'s own rules' },
  { id: 'errors', role: 'review-errors', name: 'エラー処理', about: '黙って握りつぶされる失敗、分かりにくいエラー表示', agent: 'silent-failure-hunter', focus: 'failures that are hidden, and how errors are handled and shown' },
  { id: 'tests', role: 'review-tests', name: 'テスト', about: '大事な動きのうち、テストが無い所と、壊れても気づけないテスト', agent: 'pr-test-analyzer', focus: 'important behaviour the tests do not cover, and tests that would not notice a break' },
  { id: 'types', role: 'review-types', name: '型の設計', about: 'ありえない状態を作れてしまう型', agent: 'type-design-analyzer', focus: 'the design of the data types, and wrong states they allow' },
  { id: 'comments', role: 'review-comments', name: 'コメント', about: '実際のコードと食い違うコメントや説明', agent: 'comment-analyzer', focus: 'comments and documentation that do not match the code' },
];

/** The chosen reviewers in their fixed order; none named = all. Throws on an unknown name. */
export function reviewersOf(ids: readonly string[] | undefined): Reviewer[] {
  const bad = (ids ?? []).filter((i) => !REVIEWERS.some((r) => r.id === i));
  if (bad.length) throw new Error(`unknown reviewer: ${bad.join(', ')} (one of ${REVIEWERS.map((r) => r.id).join(', ')})`);
  return ids?.length ? REVIEWERS.filter((r) => ids.includes(r.id)) : [...REVIEWERS];
}

export function reviewerPrompt(r: Reviewer, scope: string): string {
  const procedure = skillBody(fs.readFileSync(path.join(VENDOR_DIR, 'pr-review-toolkit', 'agents', `${r.agent}.md`), 'utf8'));
  return renderTemplate(fs.readFileSync(path.join(PROMPTS_DIR, 'whole-review.md'), 'utf8'), { focus: r.focus, scope: scope.trim(), procedure });
}

/** Part of the cost cap kept for the verifier while the reviewers work. */
export const VERIFY_SHARE = 0.35;
/**
 * What the next reviewer may spend. Subjects differ in size, so one may take up to one and a half times its even share
 * of what is left for the reviewers. The verifier's part is kept, except for a little when nothing else is left.
 */
export function reviewerCap(maxCostUsd: number, remainingUsd: number, left: number): number {
  const forReviewers = Math.max(remainingUsd - maxCostUsd * VERIFY_SHARE, remainingUsd * 0.1);
  return left > 1 ? (1.5 * forReviewers) / left : forReviewers;
}

/** What a reviewer says it did not get to, on one line; null when it read everything. */
export function notCovered(report: string): string | null {
  const m = /^##\s*Not covered\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/im.exec(report);
  const text = (m?.[1] ?? '').split('\n').map((l) => l.replace(/^\s*-\s*/, '').trim()).filter(Boolean).join('、');
  return text && !/^(none|なし)[.。]?$/i.test(text) ? text.slice(0, 400) : null;
}

const ORDER = { critical: 0, major: 1, minor: 2, unknown: 3 } as const;
/** All reviewers' findings as one list, worst first, numbered anew (every reviewer starts at F1), each with who found it. */
export function joinFindings(parts: { role: RoleName; findings: Finding[] }[]): Finding[] {
  return parts.flatMap((p) => p.findings.map((f) => ({ ...f, by: [p.role] })))
    .sort((a, b) => ORDER[a.severity] - ORDER[b.severity]).map((f, i) => ({ ...f, id: `F${i + 1}` }));
}

/** Findings one verifier run checks: few enough to reproduce each one properly. */
export const VERIFY_BATCH = 10;
export const batches = <T>(xs: T[], size = VERIFY_BATCH): T[][] => Array.from({ length: Math.ceil(xs.length / size) }, (_, i) => xs.slice(i * size, (i + 1) * size));

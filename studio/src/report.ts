/**
 * The result of a run for the person: how it ended, what the audit found item by item, what is left, what nobody could
 * check. All from the run's own records; the plain Japanese words are the auditor's (`forPerson` in audit.json).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Audit, Verdict } from './audit.ts';
import type { Criteria } from './criteria.ts';
import { changeSize, type ChangeSize } from './gitOps.ts';
import { isInspection } from './nextRun.ts';
import type { LoopState, RunSummary } from './loopState.ts';
import { loadScenarioResults, loadScenarios, scenarioCount, type ScenarioVerdict } from './scenarios.ts';
import { roleJa } from './explain.ts';

/** The criteria that come with the studio, for the screen. */
const ITEM_JA: Record<string, string> = {
  'The request is done': '依頼したことが済んでいる',
  'Every test that passed on the starting version still passes': '前に通っていたテストが、今も通る',
  'Every test that passed on the inspected version still passes': '前に通っていたテストが、今も通る',
  'Nothing outside the request changed in behaviour': '依頼の外の動きを変えていない',
  'Nothing outside these fixes changed in behaviour': '修正の外の動きを変えていない',
  'The change causes no new problem at a realistic size or when work runs at the same time': '大きなデータや同時の実行で、新しい問題が無い',
  'The fixes cause no new problem at a realistic size or when work runs at the same time': '大きなデータや同時の実行で、新しい問題が無い',
  'The behaviours the request names are covered by tests that fail when they break': '依頼した動きを、壊れたら落ちるテストが守っている',
  'The new tests catch real breakage': '新しいテストが、本当の不具合に気づく',
  "The playbook's file rule holds": '変えてはいけないファイルを変えていない',
  'The code the request names is easier to read or change, as the request asks': '依頼したコードが、読みやすく直しやすくなった',
  'Behaviour is unchanged': '動きは変わっていない',
  'The files and modules are arranged as the request asks': 'ファイルの置き方が、依頼のとおりになった',
};
const itemJa = (t: string) => ITEM_JA[t] ?? t.replace(/^Fixed: /, '直った: ');

export interface RunReport {
  /** Of the audited version. False = the last change came after it and nobody has judged that one. */
  upToDate: boolean;
  passed: number; total: number;
  summary: string | null;
  items: { id: string; text: string; required: boolean; verdict: Verdict; note: string | null; evidence: string }[];
  fixed: string[];
  left: string[];
  unchecked: string[];
  /** Steps that did not come to their end, and were not made again. */
  gaps: string[];
  /** How the builder went about it, round by round, in its own words (the おまかせ playbook only). */
  approach?: string[];
  /** The usage scenarios no builder saw, tried in the audit this report is about (absent: the run had none). */
  scenarios?: { passed: number; total: number; rows: { title: string; result: ScenarioVerdict; note: string | null }[] };
  /** False = an audit from before `forPerson`: `left`, `fixed` and `evidence` are in the auditor's own words (English). */
  plain: boolean;
  change: (ChangeSize & { commit: string }) | null;
  costUsd: number; rounds: number; minutes: number;
  auditFile: string;
  /** Serious findings inside the request. */
  blocking: number;
}

const SEV_JA = { critical: '重大', major: '重要', minor: '軽微' };
const cutShort = (r: RunSummary) => (r.endReason === 'timeout' ? '時間切れ' : /budget/.test(r.endReason) ? '費用切れ' : r.failed || r.endReason === 'no-result' ? '途中で終了' : null);

function scenariosOf(runRoot: string, at: { round: number; attempt: number }): Pick<RunReport, 'scenarios'> {
  const list = loadScenarios(runRoot);
  const res = loadScenarioResults(runRoot, at.round, at.attempt);
  if (!list.length || !res.length) return {};
  const n = scenarioCount(res);
  return { scenarios: { passed: n.passed, total: n.total, rows: list.map((sc) => { const r = res.find((x) => x.id === sc.id); return { title: sc.title, result: r?.result ?? 'unverifiable', note: r?.note ?? null }; }) } };
}

function gapsOf(s: LoopState): string[] {
  return s.attempts.flatMap((a) => a.runs.flatMap((r, i) => {
    const why = r.discarded ? null : cutShort(r);
    return why && !a.runs.slice(i + 1).some((x) => x.role === r.role && !x.discarded && !cutShort(x)) ? [`${a.round}巡目の${roleJa(r.role)}（${why}）`] : [];
  }));
}

/**
 * A run that did not end as done although nothing was found wrong: what is left are required items the auditor could not
 * check. Null when anything else is open, too.
 */
export function leftToCheck(runRoot: string, s: LoopState | null): { text: string; why: string }[] | null {
  const last = s?.attempts?.[s.attempts.length - 1];
  if (!s?.final || !['limit', 'stalled'].includes(s.final.reason) || !s.accepted || !last?.auditFile || last.buildCommit !== s.accepted.commit || last.auditFile !== s.accepted.auditFile) return null;
  const r = runReport(runRoot, s);
  if (!r || r.blocking) return null;
  const open = r.items.filter((i) => i.required && i.verdict !== 'pass');
  return open.length && open.every((i) => i.verdict === 'unverifiable') ? open.map((i) => ({ text: i.text, why: i.note ?? i.evidence })) : null;
}

/** Null while there is nothing to report: no audit yet, or a run that only looks (its findings are its report). */
export function runReport(runRoot: string, s: LoopState | null): RunReport | null {
  if (!s?.final || !s.accepted || isInspection(s.config.playbook)) return null;
  try {
    const audit = JSON.parse(fs.readFileSync(path.join(runRoot, s.accepted.auditFile), 'utf8')) as Audit;
    const criteria = JSON.parse(fs.readFileSync(path.join(runRoot, 'loop', 'criteria.json'), 'utf8')) as Criteria;
    const p = audit.forPerson;
    const last = s.attempts[s.attempts.length - 1]!;
    const items = criteria.items.map((c) => {
      const i = audit.items.find((x) => x.id === c.id);
      return { id: c.id, text: itemJa(c.text), required: c.required, verdict: i?.verdict ?? 'unverifiable' as const, note: p?.items.find((x) => x.id === c.id)?.text ?? null, evidence: i?.evidence ?? '' };
    });
    let change: RunReport['change'] = null;
    try { change = { ...changeSize(s.config.workdir, `${s.config.baseline ?? s.attempts[0]!.baseCommit}..${s.accepted.commit}`), commit: s.accepted.commit }; } catch { /* the folder has gone */ }
    return {
      upToDate: (last.round === s.accepted.round && last.attempt === s.accepted.attempt) || !last.runs.some((r) => ['build', 'code', 'fix'].includes(r.role) && !r.discarded) || !!last.auditFile,
      passed: items.filter((i) => i.required && i.verdict === 'pass').length, total: items.filter((i) => i.required).length,
      summary: p?.summary ?? null, items,
      fixed: p?.fixed ?? (audit.followUps ?? []).filter((f) => f.status === 'fixed').map((f) => f.finding),
      left: p?.left ?? audit.findings.map((f) => `［${SEV_JA[f.severity]}］${f.text}`),
      unchecked: p?.unchecked ?? items.filter((i) => i.verdict === 'unverifiable').map((i) => i.text),
      gaps: gapsOf(s), ...scenariosOf(runRoot, s.accepted), ...(s.config.approach ? { approach: s.attempts.filter((a) => a.approach && a.round <= s.accepted!.round).map((a) => `${a.round}巡目${a.attempt > 1 ? '（やり直し）' : ''}: ${a.approach}`) } : {}), plain: !!p, change, costUsd: s.costUsd, rounds: s.accepted.round, minutes: Math.round(s.elapsedMs / 60_000), auditFile: s.accepted.auditFile,
      blocking: audit.findings.filter((f) => f.severity !== 'minor' && !f.beyondSpec).length,
    };
  } catch { return null; }
}

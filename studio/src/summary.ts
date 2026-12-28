/** summary.json / summary.md from the loop state and the last audit. Pure. */
import type { Audit } from './audit.ts';
import type { Criteria } from './criteria.ts';
import type { LoopState, RunSummary } from './loopState.ts';

export interface Summary {
  schema: 1;
  runId: string;
  /** Finished work and an abort are different things; `outcome` says which. */
  outcome: 'done' | 'aborted';
  reason: string;
  detail: string;
  totals: { costUsd: number; costNote: string; elapsedMs: number; rounds: number };
  trajectory: { round: number; attempt: number; state: string; action: string; passCount: number; dropped: string[]; reason: string }[];
  remaining: { id: string; required: boolean; verdict: string; evidence: string }[];
  findings: { severity: string; text: string; itemId?: string }[];
  mutations: { newCount: number; newDetected: number; knownCount: number; knownDetected: number };
  refutedClaims: string[];
  runs: RunSummary[];
  outsideAttempts: { runs: number; attempts: number; escapes: number };
  attention: string[];
  /** Read-only folders outside the workdir the roles were allowed to read. */
  allowedRead: string[];
}

export function buildSummary(s: LoopState, criteria: Criteria, lastAudit: Audit | null, interrupted: string[] = []): Summary {
  const f = s.final;
  const runs = [...(s.lensRuns ?? []), ...s.attempts.flatMap((a) => a.runs)];
  const trajectory = s.attempts.filter((a) => a.judgement).map((a) => ({
    round: a.round, attempt: a.attempt, state: a.judgement!.state, action: a.judgement!.action,
    passCount: a.judgement!.passCount, dropped: a.judgement!.dropped, reason: a.judgement!.reason,
  }));
  const verdictOf = new Map(lastAudit?.items.map((i) => [i.id, i]) ?? []);
  const remaining = criteria.items
    .filter((c) => verdictOf.get(c.id)?.verdict !== 'pass')
    .map((c) => ({ id: c.id, required: c.required, verdict: verdictOf.get(c.id)?.verdict ?? 'not-audited', evidence: verdictOf.get(c.id)?.evidence ?? '' }));
  const muts = lastAudit?.mutations ?? [];
  const count = (known: boolean, det?: boolean) => muts.filter((m) => m.known === known && (det === undefined || m.detected === det)).length;
  const refutedClaims = (lastAudit?.claimChecks ?? []).filter((c) => c.result === 'refuted').map((c) => c.claim);
  const thrown = runs.filter((r) => r.discarded);
  const escapes = runs.filter((r) => !r.discarded).reduce((n, r) => n + r.escapes, 0);

  const attention: string[] = [];
  if (!f) attention.push('the loop has not finished; resume it with the same run id');
  else if (f.kind === 'aborted') attention.push(`aborted (${f.reason}): ${f.detail}`);
  for (const r of remaining.filter((r) => r.required)) attention.push(`required item ${r.id} is ${r.verdict}`);
  const unbooked = interrupted.filter((n) => !s.bookedLogs?.includes(n));
  if (unbooked.length) attention.push(`${unbooked.length} role run(s) were cut off before they finished (${unbooked.join(', ')}): their cost is NOT in the total, so the bill is higher`);
  if (s.bookedLogs?.length) attention.push(`${s.bookedLogs.length} role run(s) were cut off before they finished (${s.bookedLogs.join(', ')}): their cost in the total is an estimate`);
  for (const k of s.skipped ?? []) attention.push(`${k.role} (${k.model}) was left out in round ${k.round}: its preflight failed (${k.note})`);
  if (escapes) attention.push(`${escapes} outside-folder operation(s) were NOT refused: read the records first`);
  for (const r of thrown) attention.push(`${r.role}: its work was thrown away and done again after a doubtful command (${r.flagged?.join(' | ')}); record ${r.recordPath}`);
  if (runs.some((r) => !r.secretsClean)) attention.push('a key-shaped string was found in a workdir or log: inspect the records');
  if (refutedClaims.length) attention.push(`the builder's report was refuted on: ${refutedClaims.join(' | ')}`);
  const beyond = (lastAudit?.findings ?? []).filter((x) => x.beyondSpec).length;
  if (beyond) attention.push(`${beyond} finding(s) are outside the written specification: decide whether to extend the spec`);
  const crit = (lastAudit?.findings ?? []).filter((x) => x.severity === 'critical' && !x.beyondSpec);
  if (crit.length) attention.push(`${crit.length} critical finding(s) in the last audit`);
  const undetected = muts.filter((m) => !m.detected).length;
  if (undetected) attention.push(`${undetected} mutation(s) went undetected: the tests are weaker than they look`);

  const basis = [...new Set(runs.map((r) => r.costBasis ?? 'unknown'))];
  return {
    schema: 1, runId: s.runId,
    outcome: f?.kind === 'done' ? 'done' : 'aborted', reason: f?.reason ?? (s.waiting ? 'waiting' : 'unfinished'), detail: f?.detail ?? (s.waiting ? 'questions for the person are open; the run goes on with the answers' : 'the loop has not finished'),
    totals: { costUsd: round2(s.costUsd), costNote: [s.config.build.auth, s.config.audit.auth].includes('subscription') ? 'includes list-price equivalents for subscription runs, not money charged' : basis.includes('list') ? 'API-key runs: list-price figures reported by the CLI; the bill is on the API account' : 'as reported by the CLI', elapsedMs: s.elapsedMs, rounds: new Set(s.attempts.map((a) => a.round)).size },
    trajectory, remaining,
    findings: (lastAudit?.findings ?? []).map((x) => ({ ...x })),
    mutations: { newCount: count(false), newDetected: count(false, true), knownCount: count(true), knownDetected: count(true, true) },
    refutedClaims, runs,
    outsideAttempts: { runs: runs.filter((r) => r.outsideAttempts > 0).length, attempts: runs.reduce((n, r) => n + r.outsideAttempts, 0), escapes },
    attention, allowedRead: s.config.allowRead ?? [],
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const mins = (ms: number) => (ms / 60000).toFixed(1) + ' min';

export function renderSummaryMd(m: Summary): string {
  const head = m.outcome === 'done' ? 'DONE: every required item passes' : m.reason === 'waiting' ? 'WAITING for the person\'s answers: the work is not finished yet' : `ABORTED (${m.reason}): the work is NOT finished`;
  const L: string[] = [`# Run ${m.runId}`, '', `**${head}**`, '', m.detail, ''];
  L.push(`Rounds: ${m.totals.rounds} · cost $${m.totals.costUsd} (${m.totals.costNote}) · time ${mins(m.totals.elapsedMs)}`, '');
  L.push('## Pass count by round', '', '| round | attempt | state | action | pass | dropped | note |', '|---|---|---|---|---|---|---|');
  for (const t of m.trajectory) L.push(`| ${t.round} | ${t.attempt} | ${t.state} | ${t.action} | ${t.passCount} | ${t.dropped.join(', ') || '-'} | ${t.reason} |`);
  L.push('', '## Items not passing', '');
  L.push(...(m.remaining.length ? m.remaining.map((r) => `- **${r.id}** ${r.required ? '(required)' : '(optional)'} ${r.verdict}: ${r.evidence.replace(/\s+/g, ' ').slice(0, 300)}`) : ['- none']));
  L.push('', '## Runs', '', '| role | round.attempt | time | turns | tokens in/out/cache | cost | end | outside tries (escapes) |', '|---|---|---|---|---|---|---|---|');
  for (const r of m.runs) L.push(`| ${r.role} | ${r.round}.${r.attempt} | ${mins(r.durationMs)} | ${r.turns ?? '?'} | ${r.tokens.input}/${r.tokens.output}/${r.tokens.cacheRead + r.tokens.cacheCreation} | $${r.costUsd.toFixed(3)} | ${r.endReason} | ${r.outsideAttempts} (${r.escapes}) |`);
  L.push('', `Mutations in the last audit: new ${m.mutations.newDetected}/${m.mutations.newCount} detected, known ${m.mutations.knownDetected}/${m.mutations.knownCount} detected.`);
  L.push('', `Read-only folders allowed outside the work folder: ${m.allowedRead.length ? m.allowedRead.join(', ') : 'none'}.`);
  L.push('', '## Look here next', '', ...(m.attention.length ? m.attention.map((a) => `- ${a}`) : ['- nothing flagged']), '');
  return L.join('\n');
}

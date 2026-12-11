/** Test helpers: build criteria and audits without writing JSON by hand. */
import { parseCriteria, type Criteria } from '../src/criteria.ts';
import type { Audit, Verdict } from '../src/audit.ts';

export const crit = (): Criteria => parseCriteria({
  schema: 1, title: 't',
  items: [
    { id: 'A', text: 'a', required: true, how: 'run a' },
    { id: 'B', text: 'b', required: true, how: 'run b' },
    { id: 'C', text: 'c', required: false, how: 'run c' },
  ],
});

let n = 0;
/** Verdicts default to 'fail'. Mutations are always 3 fresh, distinct ones. */
export function audit(v: Partial<Record<'A' | 'B' | 'C', Verdict>>, mutationPrefix = 'm'): Audit {
  n++;
  return {
    schema: 1,
    items: (['A', 'B', 'C'] as const).map((id) => ({ id, verdict: v[id] ?? 'fail', evidence: `ran ${id}` })),
    findings: [{ severity: 'minor', text: 'x' }],
    claimChecks: [{ claim: 'tests pass', result: 'confirmed', evidence: 'ran them' }],
    mutations: [1, 2, 3].map((k) => ({ description: `${mutationPrefix}${n}-${k}`, detected: k !== 3, known: false })),
  };
}

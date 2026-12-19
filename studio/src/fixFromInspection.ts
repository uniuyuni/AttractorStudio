/**
 * From an inspection to a fix: the findings the person chose ("直す") become a quick-fix run on the same work folder.
 *
 *   inspection run (done) -> loop/fix/{request.md, spec.md, criteria.json} -> `loop --playbook quick-fix` as <id>-fix
 *
 * The spec says "fix exactly these, keep everything else"; the criteria have one required item per chosen finding plus
 * "the tests that passed still pass" and "nothing else changed", so the auditor judges the fix against what was chosen.
 * Pure file work; starting the process is serve.ts's job.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Criteria } from './criteria.ts';
import { chosenFindings, fixRequest, type Finding, type Verdict } from './inspect.ts';
import type { LoopState } from './loopState.ts';

export const FIX_SUFFIX = '-fix';
export const fixDir = (runRoot: string) => path.join(runRoot, 'loop', 'fix');

export const FIX_SPEC = `# Fix confirmed findings in an existing project

The project in the work folder already works and has its own documents (README, docs/, STATUS and the like). Those documents say how it should behave, and they stay the reference.

An inspection found the problems listed in the request, a second reviewer reproduced each of them on its own copy, and the person chose to fix these ones.

## What to do
- Fix exactly the findings in the request. For each one, first reproduce it, then make the smallest change that removes it.
- Add a test for each fix that fails on the inspected version and passes after the fix. When a test is not possible here, say why in the report and show other evidence.
- Keep everything else as it is: no refactoring, renaming, reformatting or new features beyond what a fix needs.
- Where a finding and the project's own documents disagree, follow the documents and say so in the report.
- The project's tests that passed on the inspected version must still pass. If some tests cannot run in this environment, say which, and compare with the inspected version rather than guessing.
- Write each new test the way the project's other tests are written, even when this environment cannot run it (for example, tests that write to the system temp folder are refused here). Then also show the fix with a small reproduction of your own under \`.studio-tmp/\` (not part of the project), run it on the inspected version and on yours, and say in the report which tests you could not run.
`;

export function fixCriteria(chosen: Finding[]): Criteria {
  return {
    schema: 1,
    title: 'Fix the chosen findings',
    items: [
      ...chosen.map((f) => ({
        id: f.id, required: true,
        text: `Fixed: ${f.title} (${f.where})`,
        how: 'Reproduce the finding on the inspected version (.base) from its evidence, then show it no longer happens now; a new test covers it and fails on the inspected version.',
      })),
      { id: 'T1', required: true, text: 'Every test that passed on the inspected version still passes', how: 'Run the project\'s own test command on the inspected version (.base) and on the current one, and compare.' },
      { id: 'S1', required: true, text: 'Nothing outside these fixes changed in behaviour', how: 'Read the whole diff against the inspected version; every change must serve one of the findings or its test.' },
    ],
  };
}

export interface FixPlan { runId: string; request: string; spec: string; criteria: string; chosen: string[]; baseCommit: string }

/**
 * Writes loop/fix/ for a finished inspection and returns where things are. Throws a person-readable reason when the
 * inspection is not finished, nothing was chosen, or its base commit is unknown.
 */
export function prepareFix(runRoot: string): FixPlan {
  const state = JSON.parse(fs.readFileSync(path.join(runRoot, 'loop', 'state.json'), 'utf8')) as LoopState;
  if (state.config.playbook !== 'inspect') throw new Error('this run is not an inspection');
  if (state.final?.kind !== 'done') throw new Error('the inspection has not finished; choose the findings to fix first');
  const base = state.attempts[0]?.baseCommit;
  if (!base) throw new Error('the inspection does not record which version it looked at');
  const ins = JSON.parse(fs.readFileSync(path.join(runRoot, 'loop', 'inspection.json'), 'utf8')) as { findings: Finding[]; verdicts: Verdict[] };
  const ansFile = path.join(runRoot, 'loop', 'answers', 'r1-a1-fix.md');
  const answers = fs.existsSync(ansFile) ? fs.readFileSync(ansFile, 'utf8') : '';
  const findings = ins.findings.map((f) => ({ ...f, plain: f.plain ?? '' }));
  const chosen = chosenFindings(findings, answers);
  if (!chosen.length) throw new Error('no finding was chosen to fix');
  const request = fixRequest(findings, ins.verdicts, answers);
  const dir = fixDir(runRoot);
  fs.mkdirSync(dir, { recursive: true });
  const out = { request: path.join(dir, 'request.md'), spec: path.join(dir, 'spec.md'), criteria: path.join(dir, 'criteria.json') };
  fs.writeFileSync(out.request, request);
  fs.writeFileSync(out.spec, FIX_SPEC);
  fs.writeFileSync(out.criteria, JSON.stringify(fixCriteria(chosen), null, 2) + '\n');
  return { runId: path.basename(runRoot) + FIX_SUFFIX, ...out, chosen: chosen.map((f) => f.id), baseCommit: base };
}

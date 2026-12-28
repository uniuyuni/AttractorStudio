/**
 * From an inspection to a fix: the findings the person chose ("直す") become a quick-fix run on the same work folder.
 *
 *   inspection run (done) -> loop/fix/{request.md, spec.md, criteria.json} -> `loop --playbook quick-fix` as <id>-fix
 *
 * Many findings go in groups, one run after another (fixChain.ts): the files of the later ones are in loop/fix/2, 3...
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
import { isInspection } from './nextRun.ts';

export const FIX_SUFFIX = '-fix';
export const fixDir = (runRoot: string) => path.join(runRoot, 'loop', 'fix');

export const FIX_SPEC = `# Fix confirmed findings in an existing project

The project in the work folder already works and has its own documents (README, docs/, STATUS and the like). Those documents say how it should behave, and they stay the reference.

An inspection found the problems listed in the request, a second reviewer reproduced each of them on its own copy, and the person chose to fix these ones.

## What to do
- Fix exactly the findings in the request. For each one, first reproduce it, then make the smallest change that removes it.
- Add a test for each fix that fails on the inspected version and passes after the fix. When a test is not possible here, say why in the report and show other evidence.
- A fix must not cause a new problem. Before changing, write down what the fix makes happen more often or at once: processes started, calls, threads or tasks, file reads, memory, waiting on something. Test at a realistic size past the obvious limits, never only at the size in the finding's example: if the finding names two repositories, also try thirty; if work runs in parallel, try more at once than the machine has CPU cores (\`sysctl -n hw.ncpu\` or \`nproc\`), with a slow stand-in for slow tools, and check that other work (loading a folder, the screen) still goes on meanwhile.
- If the project is an app with a screen and a VM or phone is given, start the app there once after your fixes and open the screens they touch with realistic data (for example a folder holding many repositories). A screen that does not finish loading is a failure, whatever the tests say.
- Keep everything else as it is: no refactoring, renaming, reformatting or new features beyond what a fix needs.
- Where a finding and the project's own documents disagree, follow the documents and say so in the report.
- The project's tests that passed on the inspected version must still pass. If some tests cannot run in this environment, say which, and compare with the inspected version rather than guessing.
- Write each new test the way the project's other tests are written, even when this environment cannot run it (for example, tests that write to the system temp folder are refused here). Then also show the fix with a small reproduction of your own under \`.studio-tmp/\` (not part of the project), run it on the inspected version and on yours, and say in the report which tests you could not run.
`;

/** For the groups after the first: the folder already holds the fixes of the groups before. */
const LATER = `
## This is one of several runs
Other findings of the same inspection are fixed in runs of their own, one after another. "The inspected version" here is the version this run started from, which already holds the earlier runs' fixes.
- Line numbers in the findings may have moved.
- Do not fix findings that are not in the request, and do not undo what the earlier runs changed.
- If a finding no longer happens on the version this run started from, an earlier fix may have removed it: show that it is gone, make sure a test covers it, and say so in the report.
`;
const LATER_HOW = ' If it already does not happen in .base because an earlier run fixed it, that passes when it is shown and a test covers it.';

export function fixCriteria(chosen: Finding[], later = false): Criteria {
  return {
    schema: 1,
    title: 'Fix the chosen findings',
    items: [
      ...chosen.map((f) => ({
        id: f.id, required: true,
        text: `Fixed: ${f.title} (${f.where})`,
        how: 'Reproduce the finding on the inspected version (.base) from its evidence, then show it no longer happens now; a new test covers it and fails on the inspected version.' + (later ? LATER_HOW : ''),
      })),
      { id: 'T1', required: true, text: 'Every test that passed on the inspected version still passes', how: 'Run the project\'s own test command on the inspected version (.base) and on the current one, and compare.' },
      { id: 'S1', required: true, text: 'Nothing outside these fixes changed in behaviour', how: 'Read the whole diff against the inspected version; every change must serve one of the findings or its test.' },
      {
        id: 'R1', required: true, text: 'The fixes cause no new problem at a realistic size or when work runs at the same time',
        how: 'From the diff, list what now happens more often or at once (processes started, calls, threads or tasks, file reads, memory, waiting). Try each at a realistic size well past the example in the finding (for example 30 items where it names 2; more parallel work than the machine has CPU cores, with a slow stand-in for slow tools), on the inspected version (.base) and now, and check that other work still proceeds meanwhile. If the app has a screen and a VM is given, start the app in the VM and open the screens the fixes touch with realistic data; a screen that does not finish loading, or an app that stops answering, fails this item.',
      },
    ],
  };
}

export interface FixPlan { runId: string; request: string; spec: string; criteria: string; chosen: string[]; baseCommit: string }

/** One group of a chain: its place, its run and its findings. */
export interface FixGroup { n: number; runId: string; ids: string[] }

/** The chosen findings of a finished inspection. */
export function chosenIn(runRoot: string): { chosen: Finding[]; verdicts: Verdict[]; baseCommit: string } {
  const r = readChosen(runRoot);
  return { chosen: r.chosen, verdicts: r.verdicts, baseCommit: r.base };
}

/**
 * Writes loop/fix/ for a finished inspection (all chosen findings, or one group) and returns where things are. Throws a person-readable reason when the
 * inspection is not finished, nothing was chosen, or its base commit is unknown.
 */
export function prepareFix(runRoot: string, group?: FixGroup): FixPlan {
  const { chosen: all, findings, verdicts, answers, base } = readChosen(runRoot);
  const chosen = group ? all.filter((f) => group.ids.includes(f.id)) : all;
  if (!chosen.length) throw new Error('直す指摘が選ばれていません');
  const later = !!group && group.n > 1;
  const dir = later ? path.join(fixDir(runRoot), String(group.n)) : fixDir(runRoot);
  fs.mkdirSync(dir, { recursive: true });
  const out = { request: path.join(dir, 'request.md'), spec: path.join(dir, 'spec.md'), criteria: path.join(dir, 'criteria.json') };
  fs.writeFileSync(out.request, fixRequest(findings.filter((f) => chosen.includes(f)), verdicts, answers));
  fs.writeFileSync(out.spec, FIX_SPEC + (later ? LATER : ''));
  fs.writeFileSync(out.criteria, JSON.stringify(fixCriteria(chosen, later), null, 2) + '\n');
  return { runId: group?.runId ?? path.basename(runRoot) + FIX_SUFFIX, ...out, chosen: chosen.map((f) => f.id), baseCommit: base };
}

function readChosen(runRoot: string): { chosen: Finding[]; findings: Finding[]; verdicts: Verdict[]; answers: string; base: string } {
  const state = JSON.parse(fs.readFileSync(path.join(runRoot, 'loop', 'state.json'), 'utf8')) as LoopState;
  if (!isInspection(state.config.playbook)) throw new Error('この実行は点検ではありません');
  if (state.final?.kind !== 'done') throw new Error('点検がまだ終わっていません。先に、直す指摘を選んでください');
  const base = state.attempts[0]?.baseCommit;
  if (!base) throw new Error('どの版を点検したかの記録がありません');
  const ins = JSON.parse(fs.readFileSync(path.join(runRoot, 'loop', 'inspection.json'), 'utf8')) as { findings: Finding[]; verdicts: Verdict[] };
  const ansFile = path.join(runRoot, 'loop', 'answers', 'r1-a1-fix.md');
  const answers = fs.existsSync(ansFile) ? fs.readFileSync(ansFile, 'utf8') : '';
  const findings = ins.findings.map((f) => ({ ...f, plain: f.plain ?? '' }));
  const chosen = chosenFindings(findings, answers);
  if (!chosen.length) throw new Error('直す指摘が選ばれていません');
  return { chosen, findings, verdicts: ins.verdicts, answers, base };
}

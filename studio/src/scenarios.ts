/**
 * Usage scenarios that no builder sees: before the work begins, a role that reads only the specification and the
 * criteria writes a few concrete situations ("someone does this, and that happens"). They stay in the run folder,
 * which no role can read; only the auditor is given them (visibility.ts: `scenarios`), and tries each on the
 * finished work. A deliverable made to fit the visible criteria and nothing else shows here.
 *
 * The auditor's results are kept beside the audit, not in it: the audit goes back to the builders, the scenarios
 * and what became of each do not. What a builder learns is the finding the auditor writes in its own words.
 */
import fs from 'node:fs';
import path from 'node:path';

export interface Scenario { id: string; title: string; steps: string; expect: string }
export const SCENARIO_RESULTS = ['pass', 'fail', 'unverifiable', 'beyond-spec', 'flawed'] as const;
export type ScenarioVerdict = (typeof SCENARIO_RESULTS)[number];
export interface ScenarioResult { id: string; result: ScenarioVerdict; evidence: string; /** Japanese, for the person. */ note?: string }

export const MIN_SCENARIOS = 3;
export const MAX_SCENARIOS = 8;
export const SCENARIO_BUDGET_USD = 1;
const MAX_TEXT = 1200;

export const scenariosPath = (runRoot: string) => path.join(runRoot, 'loop', 'scenarios.json');
export const scenarioResultsPath = (runRoot: string, round: number, attempt: number) => path.join(runRoot, 'loop', 'scenarios', `r${round}-a${attempt}.json`);

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * The scenarios in what the writer handed back (a JSON object or list, alone or in a ``` block), numbered S1.. here.
 * Throws with every problem: too few, a part missing, far too long.
 */
export function parseScenarios(text: string): Scenario[] {
  const blocks = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)].map((m) => m[1]!);
  let raw: unknown;
  for (const b of [...blocks.reverse(), text]) { try { raw = JSON.parse(b); break; } catch { /* the next candidate */ } }
  const list = Array.isArray(raw) ? raw : (raw as { scenarios?: unknown } | undefined)?.scenarios;
  if (!Array.isArray(list)) throw new Error('scenarios: no JSON list of scenarios was found');
  const errs: string[] = [];
  const out: Scenario[] = [];
  for (const [i, x] of (list as Record<string, unknown>[]).slice(0, MAX_SCENARIOS).entries()) {
    const sc = { id: `S${i + 1}`, title: str(x?.title), steps: str(x?.steps), expect: str(x?.expect) };
    for (const k of ['title', 'steps', 'expect'] as const) {
      if (!sc[k]) errs.push(`scenario ${i + 1}: ${k} is empty`);
      else if (sc[k].length > MAX_TEXT) errs.push(`scenario ${i + 1}: ${k} is longer than ${MAX_TEXT} characters`);
    }
    out.push(sc);
  }
  if (out.length < MIN_SCENARIOS) errs.push(`needs at least ${MIN_SCENARIOS} scenarios, got ${out.length}`);
  if (errs.length) throw new Error('scenarios: ' + errs.join('; '));
  return out;
}

/** The run's scenarios; none when it has none (never asked for, or the writer was left out). */
export function loadScenarios(runRoot: string): Scenario[] {
  try { const v = JSON.parse(fs.readFileSync(scenariosPath(runRoot), 'utf8')) as Scenario[]; return Array.isArray(v) ? v : []; } catch { return []; }
}

export function loadScenarioResults(runRoot: string, round: number, attempt: number): ScenarioResult[] {
  try { return JSON.parse(fs.readFileSync(scenarioResultsPath(runRoot, round, attempt), 'utf8')) as ScenarioResult[]; } catch { return []; }
}

/**
 * What the auditor wrote about the scenarios, read leniently (a slip here must not cost a whole audit): one result
 * per scenario of the run, `unverifiable` for one it left out or answered in no usable way.
 */
export function scenarioResults(rawAudit: unknown, scenarios: Scenario[]): ScenarioResult[] {
  const given = (rawAudit as { scenarios?: unknown } | null)?.scenarios;
  const rows = Array.isArray(given) ? given as Record<string, unknown>[] : [];
  return scenarios.map((sc) => {
    const r = rows.find((x) => str(x?.id).toUpperCase() === sc.id);
    const result = (SCENARIO_RESULTS as readonly string[]).includes(str(r?.result)) ? str(r?.result) as ScenarioVerdict : 'unverifiable';
    const note = str(r?.note);
    return { id: sc.id, result, evidence: str(r?.evidence) || '(the auditor wrote nothing about this scenario)', ...(note ? { note } : {}) };
  });
}

/** How many held, of those that count: one outside the specification or one that is itself wrong is not the work's failure. */
export function scenarioCount(results: ScenarioResult[]): { passed: number; total: number; beyond: number; flawed: number } {
  const beyond = results.filter((r) => r.result === 'beyond-spec').length;
  const flawed = results.filter((r) => r.result === 'flawed').length;
  return { passed: results.filter((r) => r.result === 'pass').length, total: results.length - beyond - flawed, beyond, flawed };
}

/** The auditor's part on the scenarios. `before`: what became of each in the previous accepted audit. */
export function scenariosSection(scenarios: Scenario[], before: ScenarioResult[] = []): string {
  if (!scenarios.length) return '';
  const was = (id: string) => { const r = before.find((x) => x.id === id); return r ? ` (previous audit: ${r.result})` : ''; };
  return '\n\n## Usage scenarios (the builders have never seen these)\n'
    + 'Written before the work began, from the specification and the criteria alone. No builder was given them, and none may learn them from you. '
    + 'Try every one on the current version, as a person using the product would, after you have judged the criteria. They do not replace any criterion.\n'
    + scenarios.map((sc) => `### ${sc.id}. ${sc.title}${was(sc.id)}\n- Do: ${sc.steps}\n- Expected: ${sc.expect}`).join('\n') + '\n\n'
    + 'Record each in the top-level "scenarios" array of audit.json:\n'
    + '- `pass`: it went as expected. `fail`: it did not, and the specification says it should. `unverifiable`: you could not try it here.\n'
    + '- `beyond-spec`: what it expects is not stated in the specification. That never counts against the work; add a finding with `"beyondSpec": true` only when the person should decide about it.\n'
    + '- `flawed`: the scenario itself contradicts the specification or cannot happen. Say why in the evidence; the person decides.\n'
    + 'A scenario that fails is a finding too, with the severity it deserves and the criterion it belongs to when there is one. '
    + 'Word that finding, and everything in "forPerson", as what a person using the product saw happen: never quote a scenario, never name its id, never say that a hidden scenario exists. '
    + 'The findings go back to the builders; the "scenarios" array does not.'
    + (before.length ? ' One that passed in the previous audit is a regression check now: run it once.' : '');
}

/** The line added to the audit's schema text when the run has scenarios. */
export const SCENARIO_SCHEMA_LINE = '  "scenarios": [ { "id": "S1", "result": "pass|fail|unverifiable|beyond-spec|flawed", "evidence": "what you did and saw", "note": "日本語で1文" } ],';

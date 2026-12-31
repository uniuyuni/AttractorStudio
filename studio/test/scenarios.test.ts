/** Usage scenarios that no builder sees: written from the specification alone, given to the auditor alone. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadCatalog, playbook } from '../src/catalog.ts';
import { DEFAULT_LIMITS } from '../src/judge.ts';
import { ledgerFromRunDir } from '../src/ledger.ts';
import { createLoop, runLoop, type LoopDeps, type RoleCall } from '../src/loop.ts';
import { auditorPrompt, promptSummary } from '../src/prompts.ts';
import { runReport } from '../src/report.ts';
import { openRunDir } from '../src/runDir.ts';
import { loadScenarioResults, loadScenarios, parseScenarios, scenarioCount, scenarioResults, scenariosPath, scenariosSection } from '../src/scenarios.ts';
import { FORBIDDEN, loadVisibility, parseVisibility, STEPS, USABLE } from '../src/visibility.ts';
import { audit } from './auditkit.ts';

const CRIT = { schema: 1 as const, title: 't', items: [
  { id: 'A', text: 'a', required: true, how: 'h' }, { id: 'B', text: 'b', required: true, how: 'h' }, { id: 'C', text: 'c', required: false, how: 'h' },
] };
const three = [1, 2, 3].map((n) => ({ title: `SECRET-TITLE-${n}`, steps: `SECRET-STEPS-${n}`, expect: `SECRET-EXPECT-${n}` }));
const answer = (list: unknown) => 'Here they are.\n```json\n' + JSON.stringify({ scenarios: list }) + '\n```\n';

test('what the writer hands back: a JSON list, numbered here; too few or a missing part is refused, more than eight are cut', () => {
  const got = parseScenarios(answer(three));
  assert.deepEqual(got.map((x) => [x.id, x.title]), [['S1', 'SECRET-TITLE-1'], ['S2', 'SECRET-TITLE-2'], ['S3', 'SECRET-TITLE-3']]);
  assert.deepEqual(parseScenarios(JSON.stringify(got)), got, 'the stored list of another run reads the same');
  assert.throws(() => parseScenarios(answer(three.slice(0, 2))), /at least 3/);
  assert.throws(() => parseScenarios(answer([...three, { title: 't', steps: '', expect: 'e' }])), /scenario 4: steps is empty/);
  assert.throws(() => parseScenarios(answer([{ ...three[0], expect: 'x'.repeat(1300) }, ...three])), /longer than/);
  assert.throws(() => parseScenarios('I could not think of any.'), /no JSON list/);
  assert.equal(parseScenarios(answer(Array.from({ length: 11 }, () => three[0]))).length, 8);
});

test('what the auditor wrote about them is read leniently: one result per scenario, and only some count', () => {
  const list = parseScenarios(answer([...three, ...three]));
  const res = scenarioResults({ scenarios: [{ id: 's1', result: 'pass', evidence: 'ran it', note: '通りました' }, { id: 'S2', result: 'fail', evidence: 'e' }, { id: 'S3', result: 'beyond-spec', evidence: 'e' },
    { id: 'S4', result: 'flawed', evidence: 'e' }, { id: 'S5', result: 'maybe', evidence: 'e' }, { id: 'S99', result: 'pass', evidence: 'e' }] }, list);
  assert.deepEqual(res.map((r) => r.result), ['pass', 'fail', 'beyond-spec', 'flawed', 'unverifiable', 'unverifiable']);
  assert.equal(res[0]!.note, '通りました'); assert.match(res[5]!.evidence, /wrote nothing/);
  assert.deepEqual(scenarioCount(res), { passed: 1, total: 4, beyond: 1, flawed: 1 });
  assert.deepEqual(scenarioResults({}, list).map((r) => r.result), Array(6).fill('unverifiable'));
  assert.deepEqual(scenarioResults(null, []), []);
});

test('fixed in code: the auditor may be given the scenarios; no step that builds, reviews or advises ever can', () => {
  const table = loadVisibility();
  assert.ok(table.steps.audit.includes('scenarios'));
  for (const step of STEPS) {
    if (step === 'audit') { assert.ok(USABLE.audit.includes('scenarios') && !FORBIDDEN.audit.includes('scenarios')); continue; }
    assert.ok(FORBIDDEN[step].includes('scenarios') && !USABLE[step].includes('scenarios'), step);
    assert.throws(() => parseVisibility({ schema: 1, steps: { ...table.steps, [step]: [...table.steps[step], 'scenarios'] } }), new RegExp(`steps\\.${step}: "scenarios" may never be shown to this step`), step);
  }
  // A table without it (a run that began before this, or a person who took it out) is still a table: the auditor gets none.
  assert.ok(!parseVisibility({ schema: 1, steps: { ...table.steps, audit: table.steps.audit.filter((x) => x !== 'scenarios') } }).steps.audit.includes('scenarios'));
});

test('the catalog: the scenario writer works in an empty folder without network, on the auditor\'s model; おまかせ has it', () => {
  const c = loadCatalog(); const r = c.roles.find((x) => x.id === 'scenario-writer')!;
  assert.deepEqual([r.status, r.permissions, r.model, r.runsAs, r.sees], ['active', { files: 'scratch', network: 'none', vm: false }, 'audit', ['scenarios'], null]);
  assert.equal(promptSummary('scenario-writer.md')?.current, true);
  assert.deepEqual([playbook(c, 'auto').settings.scenarios, playbook(c, 'build').settings.scenarios], [true, undefined]);
});

test('the auditor\'s prompt: the scenarios and the place for their results only when the run has them', () => {
  const list = parseScenarios(answer(three));
  const base = { spec: 'SPEC', criteria: CRIT, round: 1, prevAudit: null, report: 'r' };
  const without = auditorPrompt(base);
  assert.equal(auditorPrompt({ ...base, scenarios: scenariosSection([]) }), without);
  const withThem = auditorPrompt({ ...base, scenarios: scenariosSection(list) });
  for (const t of ['## Usage scenarios (the builders have never seen these)', '### S2. SECRET-TITLE-2', '- Do: SECRET-STEPS-3', '- Expected: SECRET-EXPECT-1', '"scenarios": [ { "id": "S1"', 'never quote a scenario', '`beyond-spec`', '`flawed`'])
    assert.ok(withThem.includes(t) && !without.includes(t), t);
  assert.match(scenariosSection(list, [{ id: 'S2', result: 'pass', evidence: 'e' }]), /### S2\. SECRET-TITLE-2 \(previous audit: pass\)[\s\S]*regression check/);
});

interface Fx { root: string; workdir: string; dir: ReturnType<typeof openRunDir>; calls: RoleCall[]; deps: LoopDeps; seen: string[][] }
function setup(o: { scenarios?: boolean; writer?: string; audits: object[] }): Fx {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-scen-'));
  const workdir = path.join(root, 'work'); fs.mkdirSync(workdir);
  const dir = openRunDir(path.join(root, 'projects', 'work'), 'rid');
  fs.writeFileSync(path.join(root, 'spec.md'), 'SPEC BODY'); fs.writeFileSync(path.join(root, 'criteria.json'), JSON.stringify(CRIT));
  createLoop({ dir, specFile: path.join(root, 'spec.md'), criteriaFile: path.join(root, 'criteria.json'), now: 't0',
    config: { workdir, snapshotsRoot: path.join(root, 'snaps'), limits: DEFAULT_LIMITS, roleTimeoutMs: 1000, build: { model: 'b', auth: 'subscription' }, audit: { model: 'a', auth: 'subscription' }, cli: 'fake',
      council: { off: true }, selfCheck: false, ...(o.scenarios === false ? {} : { scenarios: true }) } });
  const calls: RoleCall[] = []; const seen: string[][] = []; let n = 0; let audits = 0;
  const deps: LoopDeps = {
    now: () => 'tN', log: () => {},
    async runRole(c) {
      calls.push(c); n++;
      const rec: any = { schema: 1, role: c.role, runId: 'rid', round: n, cli: 'fake', cliVersion: null, models: [], authMode: 'subscription', authSource: null, durationMs: 1000, turns: 3,
        tokens: { input: 1, output: 2, cacheRead: 3, cacheCreation: 4 }, costUsd: 0.25, costBasis: 'list', endReason: 'completed', isError: false, toolCalls: 1, outsideAttempts: [], escapes: [], deniedOps: [],
        secretScan: { workdir: [], log: [], clean: true }, parseWarnings: 0, allowedRead: [] };
      const done = (reportText: string) => ({ status: 'done' as const, record: rec, recordPath: `/rec/${n}.json`, reportText });
      if (c.role === 'scenarios') { seen.push(fs.readdirSync(c.workdir).sort()); return done(o.writer ?? answer(three)); }
      if (c.role === 'build') { fs.writeFileSync(path.join(c.workdir, `built-${n}.txt`), 'x'); return done('### Done\nall'); }
      fs.writeFileSync(path.join(c.workdir, 'audit.json'), JSON.stringify(o.audits[audits++]));
      return done('');
    },
  };
  return { root, workdir, dir, calls, deps, seen };
}
const everything = (dir: string): string => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === '.git' ? [] : e.isDirectory() ? [everything(path.join(dir, e.name))] : [fs.readFileSync(path.join(dir, e.name), 'utf8')])).join('\n');

test('a run: written once from the specification alone, tried by the auditor in every round, and never in anything a builder gets', async () => {
  const f = setup({ audits: [
    { ...audit({ A: 'pass' }), scenarios: [{ id: 'S1', result: 'pass', evidence: 'ran', note: '通りました' }, { id: 'S2', result: 'fail', evidence: 'crashed' }, { id: 'S3', result: 'beyond-spec', evidence: 'not stated' }] },
    { ...audit({ A: 'pass', B: 'pass' }), scenarios: [{ id: 'S1', result: 'pass', evidence: 'ran' }, { id: 'S2', result: 'pass', evidence: 'ran' }, { id: 'S3', result: 'beyond-spec', evidence: 'not stated' }] },
  ] });
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  assert.deepEqual(f.calls.map((c) => c.role), ['scenarios', 'build', 'audit', 'build', 'audit']);
  const [writer, b1, a1, b2, a2] = f.calls as [RoleCall, RoleCall, RoleCall, RoleCall, RoleCall];
  // The writer: an empty folder with the specification and the criteria, outside the work folder.
  assert.deepEqual(f.seen, [['criteria.json', 'spec.md']]);
  assert.ok(path.relative(f.workdir, writer.workdir).startsWith('..'));
  assert.match(writer.prompt, /You write USAGE SCENARIOS/); assert.match(writer.prompt, /Write 5 to 8 scenarios/);
  assert.equal(writer.cfg.model, 'a', 'on the auditor\'s model, not a builder\'s');
  assert.deepEqual(loadScenarios(f.dir.root).map((x) => x.id), ['S1', 'S2', 'S3']);
  // The auditor has them, the second time with what became of each.
  assert.match(a1.prompt, /### S1\. SECRET-TITLE-1\n- Do: SECRET-STEPS-1/);
  assert.match(a2.prompt, /### S2\. SECRET-TITLE-2 \(previous audit: fail\)/);
  // No builder: not in its prompts, not in the audit it is given back, not in the work folder.
  for (const b of [b1, b2]) assert.doesNotMatch(b.prompt, /SECRET-|S1\.|"scenarios"|Usage scenarios/);
  assert.match(b2.prompt, /Previous audit/);
  assert.doesNotMatch(everything(f.workdir), /SECRET-/);
  for (const a of state.attempts) assert.equal(JSON.parse(fs.readFileSync(path.join(f.dir.root, a.auditFile!), 'utf8')).scenarios, undefined, 'the stored audit goes back to the builders');
  // The results: beside the audits, counted for the person and the ledger.
  assert.deepEqual(loadScenarioResults(f.dir.root, 1, 1).map((r) => r.result), ['pass', 'fail', 'beyond-spec']);
  const rep = runReport(f.dir.root, state)!.scenarios!;
  assert.deepEqual([rep.passed, rep.total, rep.rows.map((r) => r.result), rep.rows[0]!.title], [2, 2, ['pass', 'pass', 'beyond-spec'], 'SECRET-TITLE-1']);
  assert.deepEqual(ledgerFromRunDir(f.dir.root).last?.scenarios, { passed: 2, total: 2 });
  // A second start of the same run does not write them again.
  await runLoop(f.dir, f.deps);
  assert.equal(f.calls.filter((c) => c.role === 'scenarios').length, 1);
});

test('a writer that hands back nothing usable is left out: the run goes on the criteria alone; a run that did not ask has no writer', async () => {
  const f = setup({ writer: 'Sorry, no.', audits: [audit({ A: 'pass', B: 'pass' })] });
  const { state } = await runLoop(f.dir, f.deps);
  assert.equal(state.final?.kind, 'done');
  assert.deepEqual(f.calls.map((c) => c.role), ['scenarios', 'build', 'audit']);
  assert.deepEqual(JSON.parse(fs.readFileSync(scenariosPath(f.dir.root), 'utf8')), []);
  assert.doesNotMatch(f.calls[2]!.prompt, /Usage scenarios|"scenarios"/);
  assert.equal(runReport(f.dir.root, state)!.scenarios, undefined);
  assert.equal(ledgerFromRunDir(f.dir.root).last?.scenarios, undefined);
  const g = setup({ scenarios: false, audits: [audit({ A: 'pass', B: 'pass' })] });
  await runLoop(g.dir, g.deps);
  assert.deepEqual(g.calls.map((c) => c.role), ['build', 'audit']);
  assert.ok(!fs.existsSync(scenariosPath(g.dir.root)));
});

test('scenarios given from another run are used as they are: no writer', async () => {
  const f = setup({ audits: [{ ...audit({ A: 'pass', B: 'pass' }), scenarios: [{ id: 'S1', result: 'pass', evidence: 'e' }] }] });
  fs.writeFileSync(scenariosPath(f.dir.root), JSON.stringify(parseScenarios(answer(three))));
  const { state } = await runLoop(f.dir, f.deps);
  assert.deepEqual(f.calls.map((c) => c.role), ['build', 'audit']);
  assert.match(f.calls[1]!.prompt, /SECRET-EXPECT-3/);
  assert.deepEqual(runReport(f.dir.root, state)!.scenarios!.rows.map((r) => r.result), ['pass', 'unverifiable', 'unverifiable']);
});

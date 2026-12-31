/** The おまかせ playbook: the goal, the criteria and the audit as ever; the way there is the one builder's. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkCatalog, loadCatalog, playbook } from '../src/catalog.ts';
import { DEFAULT_LIMITS } from '../src/judge.ts';
import { buildLedgerEntry } from '../src/ledger.ts';
import { approachOf, createLoop, runLoop, type LoopDeps, type RoleCall } from '../src/loop.ts';
import { auditorPrompt, builderPrompt, promptSummary } from '../src/prompts.ts';
import { runReport } from '../src/report.ts';
import { openRunDir } from '../src/runDir.ts';
import { audit } from './auditkit.ts';

const CRIT = { schema: 1 as const, title: 't', items: [
  { id: 'A', text: 'a', required: true, how: 'h' }, { id: 'B', text: 'b', required: true, how: 'h' }, { id: 'C', text: 'c', required: false, how: 'h' },
] };

test('the playbook: one builder on the lead\'s model, the auditor and the scenario writer; the dispatcher is told not to pick it', () => {
  const c = loadCatalog(); const pb = playbook(c, 'auto');
  assert.deepEqual([pb.status, pb.roles, pb.settings.builder, pb.settings.builderModel, pb.settings.approach, pb.settings.council, pb.switches], ['active', ['builder', 'auditor', 'scenario-writer'], 'single', 'build', 'free', false, []]);
  assert.match(pb.when, /Only when the person asks for it/);
  for (const f of ['builder-auto-first.md', 'builder-auto-next.md']) assert.equal(promptSummary(f)?.current, true, f);
  const split = { ...pb, id: 'x', settings: { ...pb.settings, builder: 'split' as const } };
  assert.throws(() => checkCatalog({ roles: c.roles, playbooks: [...c.playbooks, split] }), /approach can only be free, with a single builder/);
});

test('the prompts: the way is the builder\'s, the usual way is reference only; what is checked stays as in every playbook', () => {
  const first = builderPrompt({ spec: 'SPEC', criteria: CRIT, round: 1, prevAudit: null, free: true });
  const usual = builderPrompt({ spec: 'SPEC', criteria: CRIT, round: 1, prevAudit: null });
  assert.match(first, /How you get there is your decision/); assert.match(first, /For reference only/); assert.match(first, /### Approach/);
  assert.doesNotMatch(usual, /### Approach|your decision/);
  // The same specification, criteria, report headings, self-check and rules on reuse and on questions.
  for (const same of ['SPEC', 'An independent auditor will judge every item below', 'Reuse before you write', 'Keep `COMPONENTS.md`', '### Self-check', '### Not verified', '## Questions for the person', 'you have no network and no access outside it'])
    assert.ok(first.includes(same) && usual.includes(same), same);
  const prev = audit({ A: 'pass' });
  const next = builderPrompt({ spec: 'SPEC', criteria: CRIT, round: 2, prevAudit: prev, free: true });
  for (const kept of ['Previous audit', 'Do NOT break any item that passed', 'must end up either fixed or explicitly explained', '"beyondSpec": true', 'add or strengthen a test', '### Approach']) assert.ok(next.includes(kept), kept);
  assert.doesNotMatch(next, /Keep every change as small as possible/);
  // The auditor's task does not know the playbook.
  assert.equal(auditorPrompt({ spec: 'SPEC', criteria: CRIT, round: 1, prevAudit: null, report: 'r' }), auditorPrompt({ spec: 'SPEC', criteria: CRIT, round: 1, prevAudit: null, report: 'r', free: true }));
});

test('the approach of a report: the last such section, cut when long, none when empty', () => {
  assert.equal(approachOf('### Approach\n計画は書かなかった。\n小さいので。\n### Done\nx'), '計画は書かなかった。\n小さいので。');
  assert.equal(approachOf('## Approach\n\n### Done\nx'), null);
  assert.equal(approachOf('### Done\nx'), null);
  assert.equal(approachOf('### Approach\nold\n### Done\nx\n### Approach\nnew'), 'new');
  assert.equal(approachOf('### Approach\n' + 'あ'.repeat(3000))!.length, 1502);
});

test('a run: the builder gets the free prompt in every round, its approach is kept for the person and the ledger, the audit is as ever', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-auto-'));
  const workdir = path.join(root, 'work'); fs.mkdirSync(workdir);
  const dir = openRunDir(path.join(root, 'projects', 'work'), 'rid');
  fs.writeFileSync(path.join(root, 'spec.md'), 'SPEC BODY'); fs.writeFileSync(path.join(root, 'criteria.json'), JSON.stringify(CRIT));
  const make = (approach: boolean) => createLoop({
    dir: approach ? dir : openRunDir(path.join(root, 'projects', 'work'), 'usual'), specFile: path.join(root, 'spec.md'), criteriaFile: path.join(root, 'criteria.json'), now: 't0',
    config: { workdir, snapshotsRoot: path.join(root, 'snaps'), limits: DEFAULT_LIMITS, roleTimeoutMs: 1000, build: { model: 'b', auth: 'subscription' }, audit: { model: 'a', auth: 'subscription' }, cli: 'fake',
      council: { off: true }, selfCheck: false, playbook: approach ? 'auto' : 'build', ...(approach ? { approach: 'free' as const } : {}) },
  });
  make(true);
  const calls: RoleCall[] = []; const steps = [{ A: 'pass' as const }, { A: 'pass' as const, B: 'pass' as const }]; let n = 0; let audits = 0;
  const deps: LoopDeps = {
    now: () => 'tN', log: () => {},
    async runRole(c) {
      calls.push(c); n++;
      const rec: any = { schema: 1, role: c.role, runId: 'rid', round: n, cli: 'fake', cliVersion: null, models: [], authMode: 'subscription', authSource: null, durationMs: 1000, turns: 3,
        tokens: { input: 1, output: 2, cacheRead: 3, cacheCreation: 4 }, costUsd: 0.5, costBasis: 'list', endReason: 'completed', isError: false, toolCalls: 1, outsideAttempts: [], escapes: [], deniedOps: [],
        secretScan: { workdir: [], log: [], clean: true }, parseWarnings: 0, allowedRead: [] };
      if (c.role === 'build') {
        fs.writeFileSync(path.join(c.workdir, `built-${n}.txt`), 'x');
        return { status: 'done', record: rec, recordPath: `/rec/${n}.json`, reportText: n === 1 ? '### Approach\n計画は書かず、テストから作った。\n### Done\nall' : '### Done\nfixed B' };
      }
      fs.writeFileSync(path.join(c.workdir, 'audit.json'), JSON.stringify(audit(steps[audits++]!)));
      return { status: 'done', record: rec, recordPath: `/rec/${n}.json`, reportText: '' };
    },
  };
  const { state } = await runLoop(dir, deps);
  assert.equal(state.final?.kind, 'done');
  assert.deepEqual(calls.map((c) => c.role), ['build', 'audit', 'build', 'audit']);
  const [b1, a1, b2] = calls as [RoleCall, RoleCall, RoleCall];
  assert.match(b1.prompt, /How you get there is your decision/); assert.match(b2.prompt, /change the way instead of patching around it/);
  assert.doesNotMatch(a1.prompt, /your decision|For reference only/);
  assert.match(a1.prompt, /計画は書かず/, 'the report as the builder wrote it is the auditor\'s, like every report');
  assert.deepEqual(state.attempts.map((a) => a.approach), ['計画は書かず、テストから作った。', undefined]);
  assert.deepEqual(runReport(dir.root, state)!.approach, ['1巡目: 計画は書かず、テストから作った。']);
  const e = buildLedgerEntry(state, CRIT as any, null, 'SPEC', 'p');
  assert.deepEqual([e.config.playbook, e.config.approach, e.config.approachNotes], ['auto', 'free', ['r1: 計画は書かず、テストから作った。']]);
  // A run of another playbook: none of it.
  make(false);
  const usual = await runLoop(openRunDir(path.join(root, 'projects', 'work'), 'usual'), { ...deps, runRole: async (c) => { if (c.role === 'build') assert.doesNotMatch(c.prompt, /your decision/); steps.push({ A: 'pass', B: 'pass' }); return deps.runRole(c); } });
  assert.equal(usual.state.attempts[0]!.approach, undefined);
  assert.equal(buildLedgerEntry(usual.state, CRIT as any, null, 'SPEC', 'p').config.approach, undefined);
  assert.equal(runReport(path.join(root, 'projects', 'work', 'runs', 'usual'), usual.state)?.approach, undefined);
});

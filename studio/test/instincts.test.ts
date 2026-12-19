import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applicable, applySignals, learnedSection, parseLearnerOutput, skillCandidates, type Instinct, type InstinctFile } from '../src/instincts.ts';

const inst = (o: Partial<Instinct>): Instinct => ({
  id: 'L001', scope: 'project', roles: ['code'], when: 'a Kivy window must be dragged in the VM', do: 'use .studio-vm/vm drag', confidence: 0.5,
  status: 'active', uses: 0, helped: 0, hurt: 0, evidence: [], createdAt: 't', updatedAt: 't', ...o,
});

test('only active, confident patterns for the role are given; project ones first', () => {
  const all = [inst({ id: 'L1', confidence: 0.3 }), inst({ id: 'L2', scope: 'common', confidence: 0.8 }), inst({ id: 'L3', confidence: 0.6 }), inst({ id: 'L4', roles: ['audit'], confidence: 0.9 }), inst({ id: 'L5', status: 'retired', confidence: 0.9 })];
  assert.deepEqual(applicable(all, 'code').map((i) => i.id), ['L3', 'L2']);
  assert.match(learnedSection(applicable(all, 'code')), /When a Kivy window must be dragged in the VM: use \.studio-vm\/vm drag\. \(L3, confidence 0\.6\)/);
  assert.equal(learnedSection([]), '');
});

test('the learner gives signals; the code moves confidences, starts new ones low, retires the wrong ones', () => {
  const stores: { project: InstinctFile; common: InstinctFile } = { project: { schema: 1, instincts: [inst({ id: 'L001', confidence: 0.5 }), inst({ id: 'L002', confidence: 0.3 })] }, common: { schema: 1, instincts: [inst({ id: 'L003', scope: 'common', confidence: 0.3 })] } };
  const raw = JSON.stringify({
    new: [{ scope: 'common', roles: ['code', 'bogus'], when: 'sed -i is refused', do: 'edit with the Edit tool', evidence: 'run.json refusedCommands' }, { scope: 'x' }],
    seenAgain: [{ id: 'L002', evidence: 'reports/r1-a1-code.md' }, { id: 'L999', evidence: 'x' }],
    effects: [{ id: 'L001', effect: 'helped', evidence: 'code report used drag' }, { id: 'L003', effect: 'hurt', evidence: 'not given' }],
    contradicted: [{ id: 'L003', evidence: 'audit shows the opposite' }],
  });
  const { out, problems } = parseLearnerOutput(raw, new Set(['L001', 'L002', 'L003']), new Set(['L001']));
  assert.equal(out.new.length, 1); assert.deepEqual(out.new[0]!.roles, ['code']);
  assert.deepEqual(out.effects.map((e) => e.id), ['L001']); // L003 was not given to this run
  assert.ok(problems.some((p) => /L999/.test(p)) && problems.some((p) => /new\[1\]/.test(p)));
  const log = applySignals(stores, out, 'run-1', 't2');
  const by = (id: string) => [...stores.project.instincts, ...stores.common.instincts].find((i) => i.id === id)!;
  assert.equal(by('L001').confidence, 0.6); assert.equal(by('L001').uses, 1); assert.equal(by('L001').helped, 1);
  assert.equal(by('L002').confidence, 0.5);
  assert.equal(by('L003').confidence, 0.1); assert.equal(by('L003').status, 'retired');
  const fresh = stores.common.instincts.find((i) => i.when === 'sed -i is refused')!;
  assert.equal(fresh.confidence, 0.3); assert.equal(fresh.id, 'L004');
  assert.ok(log.some((l) => /retired/.test(l)));
  assert.deepEqual(parseLearnerOutput('not json', new Set(), new Set()).problems, ['learn.json is not valid JSON']);
});

test('a pattern is offered as a skill only after several helpful uses at high confidence', () => {
  assert.deepEqual(skillCandidates([inst({ confidence: 0.9, uses: 3, helped: 2 }), inst({ id: 'L2', confidence: 0.9, uses: 2, helped: 2 }), inst({ id: 'L3', confidence: 0.9, uses: 3, helped: 3, offeredAsSkill: true })]).map((i) => i.id), ['L001']);
});

import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applicable, applySignals, learnedSection, loadInstincts, parseLearnerOutput, saveInstincts, skillCandidates, type Instinct, type InstinctFile } from '../src/instincts.ts';
import { tryHold } from '../src/runLock.ts';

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

test('two runs that learn at the same time keep each other\'s changes in the common store', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'instincts-'));
  const common = path.join(dir, 'instincts.json');
  saveInstincts(common, { schema: 1, instincts: [inst({ id: 'L001', scope: 'common', confidence: 0.5 })] });
  // Both load before either saves: their learner roles take minutes.
  const runs = ['p', 'q'].map((n) => ({ n, stores: { project: loadInstincts(path.join(dir, n, 'instincts.json')), common: loadInstincts(common) } }));
  for (const { n, stores } of runs) {
    applySignals(stores, { new: [{ scope: 'common', roles: ['code'], when: n, do: n, evidence: 'e' }], seenAgain: [{ id: 'L001', evidence: n }], effects: [], contradicted: [] }, n, 't');
    saveInstincts(path.join(dir, n, 'instincts.json'), stores.project);
    saveInstincts(common, stores.common);
  }
  const all = loadInstincts(common).instincts;
  assert.deepEqual(all.map((i) => i.when), ['a Kivy window must be dragged in the VM', 'p', 'q']);
  assert.equal(new Set(all.map((i) => i.id)).size, 3);
  assert.equal(all[0]!.confidence, 0.9); // both "seen again"
  assert.ok(!fs.existsSync(`${common}.lock`), 'the lock is let go');
});

test('a lock that was let go while it was being looked at is not taken from whoever holds it next', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hold-')), 'x.lock');
  const note = () => JSON.stringify({ pid: process.pid, id: 'next holder' });
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, id: 'first holder' }));
  // Between reading the note and looking at its age, the first holder lets go and another one takes the lock.
  mock.method(fs, 'statSync', () => { fs.writeFileSync(file, note()); throw Object.assign(new Error('gone'), { code: 'ENOENT' }); }, { times: 1 });
  assert.equal(tryHold(file), null);
  assert.equal(fs.readFileSync(file, 'utf8'), note());
});

/** A folder with both stores written, the project's and the common one. */
function stored(project: Instinct[], common: Instinct[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'instincts-'));
  const files = { project: path.join(dir, 'p', 'instincts.json'), common: path.join(dir, 'instincts.json') };
  saveInstincts(files.project, { schema: 1, instincts: project });
  saveInstincts(files.common, { schema: 1, instincts: common });
  return { dir, files, load: () => ({ project: loadInstincts(files.project), common: loadInstincts(files.common) }) };
}
const seen = (id: string) => ({ new: [], seenAgain: [{ id, evidence: 'e' }], effects: [], contradicted: [] });

test('the common store stays locked from applying the signals until it is saved', () => {
  const { files, load } = stored([], [inst({ scope: 'common' })]);
  const stores = load();
  applySignals(stores, seen('L001'), 'r', 't');
  assert.equal(tryHold(`${files.common}.lock`), null);
  saveInstincts(files.common, stores.common);
  const release = tryHold(`${files.common}.lock`);
  assert.equal(typeof release, 'function');
  release!();
});

test('a pattern removed from the file while the learner worked stays out', () => {
  const { files, load } = stored([], [inst({ scope: 'common' })]);
  const stores = load();
  saveInstincts(files.common, { schema: 1, instincts: [] });
  const signals = { ...seen('L001'), contradicted: [{ id: 'L001', evidence: 'e' }], effects: [{ id: 'L001', effect: 'helped' as const, evidence: 'e' }] };
  assert.deepEqual(applySignals(stores, signals, 'r', 't'), []);
  saveInstincts(files.common, stores.common);
  assert.deepEqual(loadInstincts(files.common).instincts, []);
});

test('a signal goes to the pattern the learner saw, not to one added meanwhile under the same id in the other store', () => {
  const { files, load } = stored([inst({ confidence: 0.5 })], []);
  const stores = load();
  saveInstincts(files.common, { schema: 1, instincts: [inst({ scope: 'common', confidence: 0.5, when: 'other' })] });
  applySignals(stores, seen('L001'), 'r', 't');
  saveInstincts(files.project, stores.project);
  saveInstincts(files.common, stores.common);
  assert.equal(loadInstincts(files.project).instincts[0]!.confidence, 0.7);
  assert.equal(loadInstincts(files.common).instincts[0]!.confidence, 0.5);
});

test('when applying fails, the common store is not left locked', () => {
  const { files, load } = stored([], []);
  const stores = load();
  fs.writeFileSync(files.common, 'not json');
  assert.throws(() => applySignals(stores, seen('L001'), 'r', 't'), SyntaxError);
  assert.equal(fs.existsSync(`${files.common}.lock`), false);
});

test('when saving the project store fails, the common store is not left locked', () => {
  const { dir, files, load } = stored([], []);
  const stores = load();
  applySignals(stores, seen('L001'), 'r', 't');
  const blocked = path.join(dir, 'a-file');
  fs.writeFileSync(blocked, '');
  assert.throws(() => saveInstincts(path.join(blocked, 'instincts.json'), stores.project));
  assert.equal(fs.existsSync(`${files.common}.lock`), false);
});

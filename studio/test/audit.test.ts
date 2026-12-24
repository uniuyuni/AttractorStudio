import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAudit } from '../src/audit.ts';
import { parseCriteria, renderCriteria } from '../src/criteria.ts';
import { auditorPrompt, builderPrompt, renderTemplate } from '../src/prompts.ts';
import { audit, crit } from './auditkit.ts';

const good = () => audit({ A: 'pass', B: 'partial' });

test('criteria: accepts a valid file, lists every problem of a bad one', () => {
  assert.equal(crit().items.length, 3);
  assert.throws(() => parseCriteria({ schema: 1, title: 'x', items: [{ id: 'A', text: '', required: 'yes', how: '' }, { id: 'A', text: 't', required: true, how: 'h' }] }),
    (e: Error) => /内容が空/.test(e.message) && /required/.test(e.message) && /確かめ方が空/.test(e.message) && /重なっています/.test(e.message));
  assert.throws(() => parseCriteria({ schema: 2, title: '', items: [] }), /schema/);
  assert.match(renderCriteria(crit()), /\*\*A\*\* \(required\)/);
});

test('checkAudit: a complete audit is usable', () => {
  const r = checkAudit(good(), crit());
  assert.equal(r.ok, true);
  assert.equal(r.audit?.items.length, 3);
});

test('checkAudit: missing id, empty evidence, bad verdict, duplicate and unknown id are all reported', () => {
  const a: any = good();
  a.items = a.items.filter((i: any) => i.id !== 'C');
  a.items[0].evidence = '   ';
  a.items[1].verdict = 'maybe';
  a.items.push({ id: 'A', verdict: 'pass', evidence: 'again' }, { id: 'Z', verdict: 'pass', evidence: 'x' });
  const r = checkAudit(a, crit());
  assert.equal(r.ok, false);
  const p = r.problems.join('\n');
  for (const w of ['C is missing', 'evidence is empty', 'verdict must be', 'A appears 2', 'unknown criterion id Z']) assert.match(p, new RegExp(w));
});

test('checkAudit: not an object / wrong schema / wrong section types', () => {
  assert.equal(checkAudit('x', crit()).ok, false);
  assert.equal(checkAudit(null, crit()).ok, false);
  const a: any = good(); a.schema = 2; a.findings = 'none'; a.claimChecks = [{ claim: 'c', result: 'confirmed', evidence: '' }];
  const p = checkAudit(a, crit()).problems.join('\n');
  assert.match(p, /schema/); assert.match(p, /findings must be an array/); assert.match(p, /claimChecks\[0\]/);
});

test('checkAudit: fewer than 3 new mutations, or a repeated one marked new, is rejected', () => {
  const few: any = good(); few.mutations = few.mutations.slice(0, 2);
  assert.match(checkAudit(few, crit()).problems.join(), /at least 3 new/);
  const a: any = good();
  const old = a.mutations[0].description;
  assert.match(checkAudit(a, crit(), [old]).problems.join(), /repeats an earlier mutation/);
  a.mutations[0].known = true; // honest about it, but now only 2 are new
  assert.match(checkAudit(a, crit(), [old]).problems.join(), /at least 3 new/);
  a.mutations.push({ description: 'a fourth one', detected: true, known: false });
  assert.equal(checkAudit(a, crit(), [old]).ok, true);
});

test('prompts: templates fill, unknown/unused variables are errors, inserted text is not re-expanded', () => {
  assert.equal(renderTemplate('a {{x}} b', { x: '{{y}}' }), 'a {{y}} b');
  assert.throws(() => renderTemplate('{{x}}', {}), /needs variable "x"/);
  assert.throws(() => renderTemplate('x', { y: '1' }), /not used/);
});

test('prompts: first-round builder has spec+criteria; later round has the audit and the three rules', () => {
  const first = builderPrompt({ spec: 'SPEC-TEXT', criteria: crit(), round: 1, prevAudit: null });
  assert.match(first, /SPEC-TEXT/); assert.match(first, /\*\*B\*\*/); assert.match(first, /Not verified/);
  const next = builderPrompt({ spec: 'S', criteria: crit(), round: 2, prevAudit: good() });
  assert.match(next, /Do NOT break any item that passed/); assert.match(next, /as small as possible/); assert.match(next, /not to fix a finding/);
  assert.match(next, /passed in the last audit.*: A\b/);
  assert.doesNotMatch(next, /REDO/);
  const redo = builderPrompt({ spec: 'S', criteria: crit(), round: 2, prevAudit: good(), regressed: ['A', 'C'] });
  assert.match(redo, /REDO[\s\S]*A, C/);
});

test('prompts: auditor prompt distrusts the report, lists used mutations and demands 3 new', () => {
  const p = auditorPrompt({ spec: 'S', criteria: crit(), round: 2, prevAudit: null, report: 'ALL GOOD', usedMutations: ['flip the sort order'] });
  assert.match(p, /CLAIM, not evidence/); assert.match(p, /ALL GOOD/); assert.match(p, /flip the sort order/);
  assert.match(p, /at least 3 and at most 8/); assert.match(p, /first audit: cover every criterion/); assert.match(p, /audit\.json/); assert.match(p, /"verdict": "pass\|partial\|fail\|unverifiable"/);
  assert.match(auditorPrompt({ spec: 'S', criteria: crit(), round: 1, prevAudit: null }), /\(none yet\)/);
  // a follow-up audit: every item still gets its named check, digging goes to what changed, survivors are re-run, fewer new mutations
  const prev = audit({ A: 'pass' });
  const later = auditorPrompt({ spec: 'S', criteria: crit(), round: 2, prevAudit: prev, changedFiles: ['src/x.js'] });
  assert.match(later, /For EVERY criterion run the check named in its `how` once/);
  assert.match(later, /`src\/x\.js`/);
  assert.match(later, /at least 3 and at most 5/);
  assert.ok(later.includes(prev.mutations.find((m) => !m.detected)!.description));
  assert.doesNotMatch(later, /\{\{/);
});

test('the mdtoc trial criteria file is valid and every item is required', async () => {
  const { readCriteria } = await import('../src/criteria.ts');
  const c = readCriteria(new URL('../trials/mdtoc/criteria.json', import.meta.url).pathname);
  assert.deepEqual(c.items.map((i) => i.id), ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'Q1', 'Q2', 'P1']);
  assert.ok(c.items.every((i) => i.required));
});

test('checkAudit keeps "preexisting": true and drops anything else', async () => {
  const { audit, crit } = await import('./auditkit.ts');
  const raw: any = audit({ A: 'pass' });
  raw.items[1].preexisting = true; raw.items[2].preexisting = 'yes';
  const r = checkAudit(raw, crit());
  assert.equal(r.ok, true);
  assert.equal(r.audit!.items[1]!.preexisting, true);
  assert.equal('preexisting' in r.audit!.items[2]!, false);
});

test('audit: beyondSpec and followUps are kept; a malformed followUp makes the audit unusable; the prompt lists earlier findings', async () => {
  const { audit, crit } = await import('./auditkit.ts');
  const raw: any = audit({ A: 'pass' });
  raw.findings = [{ severity: 'minor', text: 'odd with html blocks', beyondSpec: true }, { severity: 'major', text: 'insert breaks', itemId: 'B' }];
  raw.followUps = [{ finding: 'old one', status: 'fixed', evidence: 'ran it' }];
  const ok = checkAudit(raw, crit());
  assert.equal(ok.ok, true);
  assert.equal(ok.audit!.findings[0]!.beyondSpec, true);
  assert.equal(ok.audit!.followUps!.length, 1);
  raw.followUps = [{ finding: 'old one', status: 'maybe', evidence: 'x' }];
  assert.equal(checkAudit(raw, crit()).ok, false);
  const p = auditorPrompt({ spec: 'S', criteria: crit(), round: 2, prevAudit: ok.audit!, report: 'r' });
  assert.match(p, /\[major B\] insert breaks/);
  assert.doesNotMatch(p, /odd with html blocks/); // beyond-spec findings are not re-litigated
  assert.match(p, /\.prev\//);
});

test('the words for the person are kept when usable; a slip in them never costs the audit', () => {
  const a = audit({ A: 'pass', B: 'pass' });
  const good = { summary: '直りました。', items: [{ id: 'A', text: '見ました。' }, { id: 'B' }], fixed: 'x', left: ['遅い', 3], unchecked: [] };
  assert.deepEqual(checkAudit({ ...a, forPerson: good }, crit()).audit!.forPerson, { summary: '直りました。', items: [{ id: 'A', text: '見ました。' }], fixed: [], left: ['遅い'], unchecked: [] });
  for (const bad of ['text', null, { items: [] }]) { const r = checkAudit({ ...a, forPerson: bad }, crit()); assert.ok(r.ok && !r.audit!.forPerson); }
  assert.match(auditorPrompt({ spec: 'S', criteria: crit(), round: 1, prevAudit: null }), /"forPerson"/);
});

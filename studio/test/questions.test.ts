import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuestions, renderAnswers } from '../src/questions.ts';
import { personQuestions } from '../src/loop.ts';

const PLAN = `## Design
x
## Questions for the person
### Q1. Which colour space is the reference for "out of gamut"?
It decides when saturation is pulled back.
- [x] sRGB: matches most screens
- [ ] Display P3 — wider, needs a profile
### Q2. Which preset opens first?
- [ ] Neutral
- [x] Deep: shows the effect at once
## Council request
none of this`;

test('the lead\'s questions: the section is found up to the next ## heading, options and the provisional choice are read', () => {
  const md = personQuestions(PLAN)!;
  assert.doesNotMatch(md, /Council/);
  const qs = parseQuestions(md);
  assert.equal(qs.length, 2);
  assert.equal(qs[0]!.id, 'Q1'); assert.match(qs[0]!.text, /colour space/); assert.match(qs[0]!.detail, /saturation/);
  assert.deepEqual(qs[0]!.options.map((o) => [o.label, o.note, o.chosen]), [['sRGB', 'matches most screens', true], ['Display P3', 'wider, needs a profile', false]]);
  assert.equal(qs[1]!.options.findIndex((o) => o.chosen), 1);
  assert.equal(personQuestions('## Design\nx\n## Questions for the person\nNone.\n'), null);
  assert.equal(personQuestions('## Design\nx'), null);
});

test('answers: a pick, a pick with a note, own words, and silence (keeps the lead\'s choice)', () => {
  const qs = parseQuestions(personQuestions(PLAN)!);
  const t = renderAnswers(qs, [{ id: 'Q1', choice: 1, text: 'my monitor is P3' }]);
  assert.match(t, /Q1\..*\n  Answer: Display P3 \(wider, needs a profile\)\n  The person adds: my monitor is P3/);
  assert.match(t, /Q2\..*\n  Answer: no answer; keep the lead's choice: Deep/);
  assert.match(renderAnswers(qs, [{ id: 'Q2', text: 'Neutral, but rename it' }]), /Q2\..*\n  Answer: Neutral, but rename it/);
});

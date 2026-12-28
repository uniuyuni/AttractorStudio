import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadVisibility, parseVisibility, sees } from '../src/visibility.ts';
import { PROMPTS_DIR } from '../src/prompts.ts';

const shipped = () => JSON.parse(fs.readFileSync(path.join(PROMPTS_DIR, 'visibility.json'), 'utf8'));

test('the shipped table is valid and keeps today\'s behaviour', () => {
  const v = loadVisibility();
  assert.ok(sees(v, 'audit', 'builderReport') && sees(v, 'audit', 'changedFiles'));
  assert.ok(sees(v, 'fix', 'coderReport') && sees(v, 'code', 'task'));
  assert.ok(!sees(v, 'review', 'workOrder'));
});

test('the table cannot break independence, drop what a step needs, or name unknown things', () => {
  const bad = (edit: (t: any) => void, why: RegExp) => { const t = shipped(); edit(t); assert.throws(() => parseVisibility(t), why); };
  bad((t) => t.steps.review.push('workOrder'), /never be shown/);
  bad((t) => t.steps.audit.push('review'), /never be shown/);
  bad((t) => { t.steps.audit = t.steps.audit.filter((x: string) => x !== 'prevFindings'); }, /"prevFindings" is required/);
  bad((t) => { t.steps.code = ['workOrder']; }, /needs both "spec" and "criteria"/);
  bad((t) => t.steps.plan.push('telepathy'), /unknown item/);
  bad((t) => t.steps.review.push('builderReport'), /never be shown/);
  bad((t) => t.steps.council.push('workOrder'), /not something this step can be given/);
  bad((t) => { delete t.steps.chair; }, /steps.chair must be a list/);
});

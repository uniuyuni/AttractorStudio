import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { EGM_STAGED, planLens, skillBody, stageLens, VENDOR_DIR } from '../src/lens.ts';

test('vendored procedures are present with their licences and a source note', () => {
  for (const f of ['README.md', 'ponytail/LICENSE', 'ponytail/skills/ponytail-review/SKILL.md', 'egm/LICENSE', 'egm/skills/egm-review/SKILL.md', 'egm/docs/claude.md', 'egm/resources/execution_instructions.md', 'egm/agents/comprehension.md']) {
    assert.ok(fs.existsSync(path.join(VENDOR_DIR, f)), f);
  }
  assert.match(fs.readFileSync(path.join(VENDOR_DIR, 'ponytail/LICENSE'), 'utf8'), /MIT License/);
  assert.match(fs.readFileSync(path.join(VENDOR_DIR, 'egm/LICENSE'), 'utf8'), /Apache License/);
});

test('code-review lens: fixed rules, the vendored procedure as a skill, no extra folders', () => {
  const p = planLens('code-review');
  assert.equal(p.role, 'lens-code-review');
  assert.deepEqual(p.extraReadable, []);
  assert.ok(p.prompt.indexOf('# Fixed rules') < p.prompt.indexOf('Skill: ponytail-review'));
  assert.match(p.prompt, /Must fix/);            // the procedure's own output format is in the prompt
  assert.doesNotMatch(p.prompt, /^name: ponytail-review/m); // front matter stripped
  assert.match(p.prompt, /code-review-report\.md/);
  assert.doesNotMatch(p.prompt, /\{\{/);
});

test('spec-review lens: answers the procedure\'s questions up front and stages the procedure inside the workdir', () => {
  const wd = fs.mkdtempSync(path.join(os.tmpdir(), 'lens-'));
  const p = planLens('spec-review', { target: 'spec.md', context: ['criteria.json'], workdir: wd });
  assert.deepEqual(p.extraReadable, []); // subagents read only inside the workdir, so nothing outside is needed
  assert.equal(p.stage.length, 1);
  assert.equal(p.stage[0]!.to, path.join(wd, EGM_STAGED));
  stageLens(p);
  assert.ok(fs.existsSync(path.join(wd, EGM_STAGED, 'agents', 'zoom_out.md')));
  assert.ok(p.prompt.includes(path.join(wd, EGM_STAGED)));
  assert.match(p.prompt, /`TargetFile`: `spec\.md`/);
  assert.match(p.prompt, /`criteria\.json`/);
  assert.match(p.prompt, /`Step`: `feature_spec`/);
  assert.match(p.prompt, /does not count/);
  assert.doesNotMatch(p.prompt, /\{\{/);
});

test('skillBody strips only the front matter', () => {
  assert.equal(skillBody('---\nname: x\n---\n\nBody\n---\nmore\n'), 'Body\n---\nmore');
  assert.equal(skillBody('No front matter'), 'No front matter');
});

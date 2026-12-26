import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { checkCatalog, escalation, loadCatalog, playbook, renderCatalog, type Catalog } from '../src/catalog.ts';
import { allowedModels, checkTeam, dispatchPrompt, estimateUsd, workFolderSummary } from '../src/dispatch.ts';
import { dispatchTeam, proposalFile, requestFile, type TeamProposal } from '../src/dispatchRun.ts';
import { createProject, loopArgs } from '../src/projects.ts';
import { loadRoles } from '../src/roles.ts';
import { saveInstructions } from '../src/context.ts';
import { serve, type Spawner } from '../src/serve.ts';

const CRIT = { schema: 1, title: 't', items: [{ id: 'F1', text: 'prints hello', required: true, how: 'run it' }] };
const clone = (c: Catalog): Catalog => JSON.parse(JSON.stringify(c));
const roles = loadRoles();
const models = allowedModels(roles);
const OPUS = roles.build.model;
const SONNET = roles.coder!.model;
const team = (o: Record<string, unknown> = {}) => ({
  schema: 1, playbook: 'build', models: { build: OPUS, coder: SONNET, audit: OPUS },
  specReview: false, codeReview: false, council: true, maxRounds: 3, reasons: '新規の仕様なので新規構築', ...o,
});

test('the shipped catalog loads; every loop step has an active role; quick-fix escalates to build', () => {
  const c = loadCatalog();
  assert.ok(c.roles.length >= 16);
  for (const id of ['build', 'quick-fix']) assert.equal(playbook(c, id).status, 'active');
  for (const id of ['define', 'diagnose', 'refactor', 'add-tests', 'restructure']) assert.equal(playbook(c, id).status, 'active');
  assert.throws(() => playbook(c, 'research'), /planned/);
  assert.throws(() => playbook(c, 'nope'), /no playbook/);
  const e = escalation(playbook(c, 'quick-fix'));
  assert.equal(e?.to, 'build'); assert.equal(e?.decidedBy, 'auto'); assert.ok((e?.changedFilesOver ?? 0) > 0);
  assert.equal(escalation(playbook(c, 'build')), null);
  const text = renderCatalog(c);
  assert.match(text, /quick-fix/); assert.match(text, /planned/);
});

test('catalog checks: web access only in its own folder and only as the research run; no planned role in an active playbook; the spec stays with the person', () => {
  const c = loadCatalog();
  assert.equal(c.roles.find((r) => r.id === 'web-researcher')!.status, 'active');
  const web = clone(c); web.roles.find((r) => r.id === 'web-researcher')!.runsAs = ['code'];
  assert.throws(() => checkCatalog(web), /web/);
  const webWork = clone(c); webWork.roles.find((r) => r.id === 'web-researcher')!.permissions.files = 'workdir';
  assert.throws(() => checkCatalog(webWork), /own empty folder/);
  const planned = clone(c); playbook(planned, 'quick-fix').roles.push('prober');
  assert.throws(() => checkCatalog(planned), /prober/);
  const noAudit = clone(c); const q = playbook(noAudit, 'quick-fix'); q.roles = q.roles.filter((r) => r !== 'auditor');
  assert.throws(() => checkCatalog(noAudit), /auditor/);
  const autoDefine = clone(c); playbook(autoDefine, 'build').switches.find((s) => s.to === 'define')!.decidedBy = 'auto';
  assert.throws(() => checkCatalog(autoDefine), /decided by a person/);
  const missing = clone(c); missing.roles = missing.roles.filter((r) => r.id !== 'auditor');
  assert.throws(() => checkCatalog(missing));
  const dup = clone(c); dup.roles.push({ ...dup.roles[0]! });
  assert.throws(() => checkCatalog(dup), /duplicate|twice|unique/i);
});

test('a team proposal is checked against the catalog and the configured models', () => {
  const c = loadCatalog();
  const ok = checkTeam(team(), c, models, false);
  assert.deepEqual(ok.problems, []); assert.equal(ok.team?.playbook, 'build');
  assert.match(checkTeam(team({ playbook: 'define' }), c, models, true).problems.join(), /draft/);
  assert.match(checkTeam(team({ playbook: 'research' }), c, models, false).problems.join(), /planned/);
  assert.match(checkTeam(team({ playbook: 'quick-fix' }), c, models, false).problems.join(), /request/);
  assert.deepEqual(checkTeam(team({ playbook: 'quick-fix' }), c, models, true).problems, []);
  assert.match(checkTeam(team({ models: { build: 'gpt-x', coder: SONNET, audit: OPUS } }), c, models, false).problems.join(), /models.build/);
  assert.match(checkTeam(team({ maxRounds: 0 }), c, models, false).problems.join(), /maxRounds/);
  assert.match(checkTeam(team({ council: 'yes' }), c, models, false).problems.join(), /council/);
  assert.match(checkTeam(team({ reasons: ' ' }), c, models, false).problems.join(), /reasons/);
  assert.match(checkTeam(null, c, models, false).problems.join(), /object/);
  // a weaker auditor than the builder is the person's call: a warning, not a block
  const weak = checkTeam(team({ models: { build: OPUS, coder: SONNET, audit: SONNET } }), c, models, false);
  assert.deepEqual(weak.problems, []); assert.equal(weak.warnings.length, 1);
  assert.equal(checkTeam(team({ reasons: 'x'.repeat(5000) }), c, models, false).team!.reasons.length, 2000);
});

test('cost estimate: a quick fix with the coder model is cheaper than a split build with reviews', () => {
  const c = loadCatalog();
  const quick = estimateUsd(team({ playbook: 'quick-fix', council: false, maxRounds: 2 }) as any, c);
  const full = estimateUsd(team({ specReview: true, codeReview: true }) as any, c);
  assert.ok(quick.typical < full.typical);
  assert.ok(full.worst > full.typical);
  assert.ok(quick.worst > quick.typical); // it may move on to a full build (with a council) after round 1
});

test('the dispatcher prompt carries the catalog, the request, the history and the cap, and no template holes', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'disp-work-'));
  fs.mkdirSync(path.join(work, 'src')); fs.writeFileSync(path.join(work, 'src', 'a.js'), '');
  fs.mkdirSync(path.join(work, 'node_modules', 'x'), { recursive: true }); fs.writeFileSync(path.join(work, 'node_modules', 'x', 'i.js'), '');
  fs.writeFileSync(path.join(work, '.env'), 'SECRET=1');
  const w = workFolderSummary(work);
  assert.deepEqual(w, { workFiles: 1, workSample: ['src/a.js'] });
  const p = dispatchPrompt({ catalog: loadCatalog(), project: { name: 'hello', spec: 'Print hello.', criteria: 3, ...w }, request: 'Rename --out.', history: [], capUsd: 4, models });
  for (const s of ['quick-fix', 'Rename --out.', 'Print hello.', '3 items', 'src/a.js', OPUS]) assert.ok(p.includes(s), s);
  assert.doesNotMatch(p, /\{\{/);
  assert.match(dispatchPrompt({ catalog: loadCatalog(), project: { name: 'h', spec: 's', criteria: 1, workFiles: 0, workSample: [] }, request: null, history: [], capUsd: 4, models }), /\(none: build what the specification asks\)/);
});

function project() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'disp-')));
  const p = createProject(root, { name: 'hello', spec: 'Print hello.', criteria: CRIT, options: { maxCostUsd: 4 } });
  return { root, p };
}

test('dispatchTeam: runs one confined role in an empty folder, checks its team.json and saves the proposal', async () => {
  const { root, p } = project();
  fs.writeFileSync(path.join(p.workdir, 'main.js'), 'console.log(1)');
  fs.writeFileSync(requestFile(p.runsRoot), 'Print hello twice.\n');
  const calls: any[] = [];
  const run = (write: unknown, extra: { escapes?: string[] } = {}) => dispatchTeam({
    runsRoot: p.runsRoot, roles, requestFile: requestFile(p.runsRoot), capUsd: 3, ledgerFile: path.join(root, 'none.jsonl'), now: () => '2026-12-18T10:00:00.000Z',
    async launch(o) {
      calls.push(o);
      assert.deepEqual(fs.readdirSync(o.workdir), []); // nothing of the project is in its folder
      assert.ok(path.relative(p.workdir, o.workdir).startsWith('..'));
      const prompt = fs.readFileSync(o.promptFile, 'utf8');
      assert.match(prompt, /Print hello twice\./); assert.match(prompt, /main\.js/);
      if (write !== undefined) fs.writeFileSync(path.join(o.workdir, 'team.json'), typeof write === 'string' ? write : JSON.stringify(write));
      const recordPath = path.join(o.runsRoot, 'r.json');
      return { status: 'done', recordPath, reportText: 'ok', record: { costUsd: 0.12, escapes: extra.escapes ?? [], secretScan: { clean: true } } } as any;
    },
  });
  const good = await run(team({ playbook: 'quick-fix', council: false, maxRounds: 2 }));
  assert.equal(good.ok, true, good.problems.join());
  assert.equal(calls[0].role, 'dispatch'); assert.ok(calls[0].budgetUsd <= 0.6);
  const prop = JSON.parse(fs.readFileSync(proposalFile(p.runsRoot), 'utf8')) as TeamProposal;
  assert.equal(prop.team?.playbook, 'quick-fix'); assert.equal(prop.request, 'Print hello twice.'); assert.equal(prop.costUsd, 0.12);
  assert.ok(prop.estimate && prop.estimate.typical > 0);

  assert.match((await run('not json')).problems.join(), /JSON/);
  assert.match((await run(undefined)).problems.join(), /not written/);
  assert.match((await run(team(), { escapes: ['/Users/x'] })).problems.join(), /confinement/);
  const after = JSON.parse(fs.readFileSync(proposalFile(p.runsRoot), 'utf8')) as TeamProposal;
  assert.equal(after.team, null); // a broken run never leaves a usable proposal behind
});

test('loopArgs with a team: its models, reviews, council, rounds, playbook and request go to the loop', () => {
  const { p } = project();
  const t = checkTeam(team({ playbook: 'quick-fix', council: false, codeReview: true, maxRounds: 2 }), loadCatalog(), models, true).team!;
  const a = loopArgs(p, 'hello-1', 3, { team: t, teamFile: '/x/team.json', requestFile: '/x/request.md' });
  const val = (f: string) => a[a.indexOf(f) + 1];
  assert.equal(val('--playbook'), 'quick-fix'); assert.equal(val('--team'), '/x/team.json'); assert.equal(val('--request'), '/x/request.md');
  assert.equal(val('--build-model'), OPUS); assert.equal(val('--coder-model'), SONNET); assert.equal(val('--max-rounds'), '2');
  assert.ok(a.includes('--code-review')); assert.ok(a.includes('--no-council')); assert.ok(!a.includes('--single-builder'));
  const plain = loopArgs(p, 'hello-2', 3);
  assert.ok(!plain.includes('--playbook') && !plain.includes('--request'));
});

test('GUI: the dispatcher is started once, its proposal is shown, and a run uses it only when the request is unchanged', async () => {
  const calls: { args: string[]; log: string }[] = [];
  const spawner: Spawner = (args, log) => {
    calls.push({ args, log });
    const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: 'ignore' });
    c.unref(); return c.pid!;
  };
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'serve-disp-')));
  const { url, server } = await serve({ root, port: 0, token: 'T0K', spawner });
  const call = async (method: string, p: string, body?: unknown) => {
    const res = await fetch(url + p.replace(/^\//, ''), { method, headers: { 'content-type': 'application/json', 'x-studio-token': 'T0K' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { code: res.status, data: await res.json().catch(() => null) as any };
  };
  const pids: number[] = [];
  try {
    assert.equal((await call('POST', '/api/projects', { name: 'hello', spec: 'Print hello.', criteria: CRIT, options: { maxCostUsd: 4 } })).code, 200);
    const runsRoot = path.join(root, 'projects', 'hello');
    let t = await call('GET', '/api/team?project=hello');
    assert.equal(t.data.proposal, null); assert.equal(t.data.running, false);
    assert.ok(t.data.playbooks.some((x: any) => x.id === 'quick-fix' && x.status === 'active'));
    // without a proposal, useTeam is refused
    assert.equal((await call('POST', '/api/start', { project: 'hello', useTeam: true })).code, 409);

    const d = await call('POST', '/api/dispatch', { project: 'hello', request: 'Print hello twice.', maxCostUsd: 2 });
    assert.equal(d.code, 200, JSON.stringify(d.data)); pids.push(d.data.pid);
    assert.deepEqual(calls[0]!.args, ['dispatch', '--project', runsRoot, '--max-cost', '2', '--request', requestFile(runsRoot)]);
    assert.equal(fs.readFileSync(requestFile(runsRoot), 'utf8'), 'Print hello twice.\n');
    t = await call('GET', '/api/team?project=hello');
    assert.equal(t.data.running, true); assert.equal(t.data.request.trim(), 'Print hello twice.');
    // one at a time, and no run while the dispatcher works
    assert.equal((await call('POST', '/api/dispatch', { project: 'hello', request: 'x' })).code, 409);
    assert.equal((await call('POST', '/api/start', { project: 'hello' })).code, 409);
    process.kill(d.data.pid, 'SIGKILL'); pids.pop();
    await new Promise((r) => setTimeout(r, 200));

    // the dispatcher's proposal (written here by hand) is used for the run
    const t0 = checkTeam(team({ playbook: 'quick-fix', council: false, maxRounds: 2 }), loadCatalog(), models, true).team!;
    const prop: TeamProposal = { schema: 1, proposedAt: 'now', team: t0, problems: [], warnings: [], estimate: { typical: 1, worst: 1 }, request: 'Print hello twice.', costUsd: 0.1, recordPath: null };
    fs.writeFileSync(proposalFile(runsRoot), JSON.stringify(prop));
    // the request changed after the proposal: refused
    fs.writeFileSync(requestFile(runsRoot), 'Something else.\n');
    assert.match((await call('POST', '/api/start', { project: 'hello', useTeam: true })).data.error, /依頼が変わりました/);
    fs.writeFileSync(requestFile(runsRoot), 'Print hello twice.\n');
    const st = await call('POST', '/api/start', { project: 'hello', useTeam: true, maxCostUsd: 3 });
    assert.equal(st.code, 200, JSON.stringify(st.data)); pids.push(st.data.pid);
    const a = calls[1]!.args;
    assert.equal(a[a.indexOf('--playbook') + 1], 'quick-fix');
    assert.equal(a[a.indexOf('--request') + 1], requestFile(runsRoot));
    assert.equal(a[a.indexOf('--max-cost') + 1], '3');
    // a proposal with problems is never used
    fs.writeFileSync(proposalFile(runsRoot), JSON.stringify({ ...prop, team: null, problems: ['bad'] }));
    process.kill(st.data.pid, 'SIGKILL'); pids.pop();
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await call('POST', '/api/start', { project: 'hello', useTeam: true })).code, 409);
  } finally {
    for (const pid of pids) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
    server.close();
  }
});

test('dispatchTeam: the dispatcher gets the person\'s standing instructions', async () => {
  const { root, p } = project();
  saveInstructions(root, '費用は控えめに');
  let prompt = '';
  await dispatchTeam({
    runsRoot: p.runsRoot, roles, requestFile: null, capUsd: 3, ledgerFile: path.join(root, 'none.jsonl'),
    async launch(o) { prompt = fs.readFileSync(o.promptFile, 'utf8'); return { status: 'preflight-failed' } as any; },
  });
  assert.match(prompt, /費用は控えめに/);
});

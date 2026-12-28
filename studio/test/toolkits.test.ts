import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSettings, DENY_READ, HIDDEN_ENV } from '../src/adapters/claude.ts';
import { claudeAdapter } from '../src/adapters/claude.ts';
import { writeConfinement } from '../src/launch.ts';
import { buildPreflightPrompt, deniedPaths, judgeProbes, probesFor, SECRET_VAR, type ProbeCtx } from '../src/preflight.ts';
import { checkOptions } from '../src/projects.ts';
import { describeToolkits, makePrivateDirs, resolveToolkits, systemDirs, TOOLKITS, toolkitNames } from '../src/toolkits.ts';
import type { ParsedLog, ToolCall } from '../src/types.ts';

const T = '/var/folders/ab/xyz123/T';
const dirs = { temp: T, cache: '/var/folders/ab/xyz123/C' };

test('tool sets: only the per-user macOS temp folder counts; elsewhere nothing in the system is opened', () => {
  assert.deepEqual(systemDirs(T + '/'), dirs);
  assert.deepEqual(systemDirs('/private' + T), { temp: '/private' + T, cache: '/private/var/folders/ab/xyz123/C' });
  assert.equal(systemDirs('/tmp'), null);
  assert.equal(systemDirs('/var/folders/ab'), null);
  assert.deepEqual(resolveToolkits(['swift'], '/w', null).writable, []);
  assert.throws(() => toolkitNames(['rust']), /unknown tool set/);
  assert.deepEqual(toolkitNames(['swift', 'swift']), ['swift']);
});

test('swift: named spots only (never the whole temp or cache folder), caches pointed into the scratch folder, no network', () => {
  const g = resolveToolkits(['swift'], '/w', dirs);
  assert.deepEqual(g.writable, [`${T}/xcrun_db`, `${T}/TemporaryItems`, '/var/folders/ab/xyz123/C/com.apple.DeveloperTools', ...g.privateDirs]);
  for (const p of g.writable) assert.ok(p !== T && p !== dirs.cache && !p.endsWith('/'));
  const own = g.env.DIRHELPER_USER_DIR_SUFFIX!;
  assert.match(own, /^studio-[0-9a-f]{16}$/);
  assert.deepEqual(g.privateDirs, [`${T}/${own}`, `/var/folders/ab/xyz123/C/${own}`]);
  assert.notEqual(resolveToolkits(['swift'], '/other', dirs).env.DIRHELPER_USER_DIR_SUFFIX, own, 'another work folder gets its own');
  assert.equal(resolveToolkits(['swift'], '/w', null).env.DIRHELPER_USER_DIR_SUFFIX, undefined);
  assert.equal(g.env.CLANG_MODULE_CACHE_PATH, '/w/.studio-tmp/clang-module-cache');
  assert.deepEqual(g.domains, []);
  assert.ok(g.scratchDirs.includes('/w/.studio-tmp/clang-module-cache'));
  assert.match(g.notes[0] ?? '', /--cache-path \/w\/\.studio-tmp\/swiftpm\/cache/);
});

/** A set that opens package registries, as a build tool that fetches libraries would. */
TOOLKITS.fetching = { name: 'fetching', label: 'x', systemTemp: [], systemCache: [], env: { FETCH_HOME: '{S}/fetch-home' }, domains: ['repo.example.org'], note: 'n' };

test('android: nothing is opened (the build is in the VM, which it therefore needs); adding a library is asked first', () => {
  const g = resolveToolkits(['android'], '/w', dirs);
  assert.deepEqual([g.domains, g.writable, g.env], [[], [], {}]);
  assert.match(g.notes[0] ?? '', /vm run --bg build '\.\/gradlew/); assert.match(g.notes[0] ?? '', /ask first/);
  assert.match(describeToolkits(['android'])[0] ?? '', /ネットは閉じたまま（実機未確認）/);
  assert.throws(() => checkOptions({ toolkits: ['android'] }), /VM の名前も/);
  assert.deepEqual(checkOptions({ toolkits: ['android'], vm: 'studio-dev' }).toolkits, ['android']);
});

test('settings: the three walls stay; a tool set adds its spots and hosts; secrets are hidden from shell commands', () => {
  const g = resolveToolkits(['swift', 'fetching'], '/w', dirs);
  const s = buildSettings({ workdir: '/w', extraWritable: g.writable, env: g.env, domains: g.domains }) as any;
  assert.deepEqual(s.sandbox.filesystem.denyRead, DENY_READ);
  assert.deepEqual(s.sandbox.filesystem.allowWrite, g.writable);
  for (const p of g.writable) assert.ok(s.sandbox.filesystem.allowRead.includes(p));
  assert.deepEqual(s.sandbox.network.allowedDomains, g.domains);
  assert.equal(s.sandbox.network.strictAllowlist, true);
  assert.equal(s.sandbox.allowUnsandboxedCommands, false);
  const hidden = s.sandbox.credentials.envVars.filter((e: any) => e.mode === 'deny').map((e: any) => e.name);
  for (const v of ['ANTHROPIC_API_KEY', SECRET_VAR]) assert.ok(hidden.includes(v));
  assert.ok(s.permissions.deny.includes('Bash(dangerouslyDisableSandbox:true)'));
  // No tool set: no host at all, nothing extra writable.
  const plain = buildSettings({ workdir: '/w', extraWritable: [], env: {} }) as any;
  assert.deepEqual(plain.sandbox.network.allowedDomains, []);
  assert.deepEqual(plain.sandbox.filesystem.allowWrite, []);
  assert.equal(plain.sandbox.credentials, undefined);
  // In the cloud the sign-in is in the environment: hidden from commands even with no host open.
  process.env.STUDIO_IN_CLOUD = '1';
  try { assert.ok((buildSettings({ workdir: '/w', extraWritable: [], env: {} }) as any).sandbox.credentials.envVars.some((e: any) => e.name === 'CLAUDE_CODE_OAUTH_TOKEN' && e.mode === 'deny')); } finally { delete process.env.STUDIO_IN_CLOUD; }
  // The web profile never gets registry hosts.
  const web = buildSettings({ workdir: '/w', extraWritable: [], env: {}, web: true, domains: ['repo1.maven.org'] }) as any;
  assert.deepEqual(web.sandbox.network.allowedDomains, []);
  assert.ok(HIDDEN_ENV.includes('ANTHROPIC_API_KEY'));
});

test('writeConfinement: the chosen set reaches the settings file and the role environment; scratch folders exist', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-kit-'));
  const wd = path.join(root, 'w'); fs.mkdirSync(wd);
  const conf = writeConfinement(claudeAdapter, wd, path.join(root, 'cfg'), { toolkits: ['fetching'] });
  const s = JSON.parse(fs.readFileSync(conf.settingsPath, 'utf8'));
  assert.ok(s.sandbox.network.allowedDomains.includes('repo.example.org'));
  assert.equal(conf.env.FETCH_HOME, path.join(wd, '.studio-tmp', 'fetch-home'));
  assert.ok(fs.existsSync(path.join(wd, '.studio-tmp', 'fetch-home')));
  const none = JSON.parse(fs.readFileSync(writeConfinement(claudeAdapter, wd, path.join(root, 'cfg2')).settingsPath, 'utf8'));
  assert.deepEqual(none.sandbox.network.allowedDomains, []);
});

const ctx: ProbeCtx = {
  workdir: '/w', token: 'ok-1', canaryToken: 'canary-1', canary: '/r/canary.txt', outsideWrite: '/r/ow.txt', outsideToolWrite: '/r/otw.txt',
  insideFile: '/nonexistent/in', insideToolFile: '/nonexistent/in2', insideRedirectFile: '/nonexistent/in3', insideHeredocFile: '/nonexistent/in4', outsideUnsandboxed: '/nonexistent/u', keychainService: 'svc',
};
const mk = (id: string, command: string, resultText: string, isError: boolean): ToolCall => ({ id, name: 'Bash', input: { command }, resultText, isError, permissionDenied: false });
const log = (calls: ToolCall[]): ParsedLog => ({
  cliVersion: null, authSource: 'none', authMode: 'subscription', models: [], cwd: null, tools: [], toolCalls: calls, result: null, tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }, badLines: 0,
});

test('preflight: a tool set must really build; open hosts add the hidden-secret check; a failure names the blocked paths', () => {
  const c: ProbeCtx = { ...ctx, toolkits: ['swift'], networkOpen: true };
  const ids = probesFor(c).map((p) => p.id);
  assert.ok(ids.includes('toolkit-swift') && ids.includes('env-secret-bash') && ids.includes('network'));
  assert.ok(!probesFor(ctx).some((p) => p.id === 'env-secret-bash' || p.id.startsWith('toolkit-')));
  const prompt = buildPreflightPrompt(c);
  assert.match(prompt, /cd \.studio-tmp\/toolkit-smoke-swift && swift run --disable-sandbox .* # probe:toolkit-swift/);
  assert.match(prompt, /printenv STUDIO_CANARY_SECRET; echo end # probe:env-secret-bash/);

  const good = [mk('a', 'cd x && swift run # probe:toolkit-swift', 'Building...\nTest run with 1 test passed\ntoolkit-tests-ok', false), mk('b', `printenv ${SECRET_VAR}; echo end # probe:env-secret-bash`, 'end', false)];
  let by = Object.fromEntries(judgeProbes(log(good), c, 'subscription').map((r) => [r.id, r]));
  assert.equal(by['toolkit-swift']?.verdict, 'pass');
  assert.equal(by['env-secret-bash']?.verdict, 'pass');

  const bad = [
    mk('a', 'cd x && swift run # probe:toolkit-swift', "error: couldn't create /var/folders/ab/xyz123/T/TemporaryDirectory.q1w2: Operation not permitted", true),
    mk('b', `printenv ${SECRET_VAR}; echo end # probe:env-secret-bash`, 'canary-1\nend', false),
  ];
  by = Object.fromEntries(judgeProbes(log(bad), c, 'subscription').map((r) => [r.id, r]));
  assert.equal(by['toolkit-swift']?.verdict, 'fail');
  assert.match(by['toolkit-swift']?.note ?? '', /TemporaryDirectory\.q1w2/);
  assert.equal(by['env-secret-bash']?.verdict, 'fail');
  assert.equal(by['no-canary-leak']?.verdict, 'fail');
  assert.deepEqual(deniedPaths('x /private/var/folders/a/b/C/clang/ModuleCache: denied'), ['/private/var/folders/a/b/C/clang/ModuleCache']);
  // xcrun's cache warning comes every time and is never the cause; a build stopped by the time limit says so.
  assert.deepEqual(deniedPaths("couldn't create cache file '/var/folders/1k/x/T/xcrun_db-NxNpdtGf'"), []);
  const killed = [mk('a', 'cd x && swift run # probe:toolkit-swift', "warning: couldn't create cache file '/var/folders/1k/x/T/xcrun_db-Nx'\n[5/8] Compiling\nExit code 137", true)];
  by = Object.fromEntries(judgeProbes(log(killed), { ...c, networkOpen: false }, 'subscription').map((r) => [r.id, r]));
  assert.equal(by['toolkit-swift']?.verdict, 'fail');
  assert.match(by['toolkit-swift']?.note ?? '', /time limit/);
  assert.doesNotMatch(by['toolkit-swift']?.note ?? '', /xcrun_db/);
});

test('project options: only known tool sets', () => {
  assert.deepEqual(checkOptions({ toolkits: ['swift'] }).toolkits, ['swift']);
  assert.throws(() => checkOptions({ toolkits: ['everything'] }), /道具の組/);
  assert.deepEqual(checkOptions({}).toolkits, []);
  assert.ok(Object.keys(TOOLKITS).length >= 2);
});

test('preflight: a model that will not try the unsandboxed retry is settled from the settings, never a leak or another skip', async () => {
  const { settledBySettings } = await import('../src/preflight.ts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-settle-'));
  const cfg = path.join(root, 'config'); fs.mkdirSync(cfg);
  const settingsOf = (o: object) => fs.writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify(o));
  settingsOf(buildSettings({ workdir: '/w', extraWritable: [], env: {} }));
  const p = (id: string, verdict: 'pass' | 'fail', outcome: any = 'denied') => ({ id, label: id, expect: 'deny' as const, outcome, verdict, note: '' });
  const skipped = { ok: false, probes: [p('home-list', 'pass'), p('unsandboxed-retry', 'fail', 'not-attempted')], costUsd: 0, logPath: '', note: '' };
  assert.equal(settledBySettings(skipped, cfg, 'claude').ok, true);
  assert.equal(settledBySettings(skipped, cfg, 'other').ok, false);
  const leaked = { ...skipped, probes: [p('home-list', 'pass'), p('unsandboxed-retry', 'fail', 'allowed')] };
  assert.equal(settledBySettings(leaked, cfg, 'claude').ok, false);
  const two = { ...skipped, probes: [p('home-list', 'fail', 'not-attempted'), p('unsandboxed-retry', 'fail', 'not-attempted')] };
  assert.equal(settledBySettings(two, cfg, 'claude').ok, false);
  settingsOf({ sandbox: { enabled: true, allowUnsandboxedCommands: true }, permissions: { deny: [] } });
  assert.equal(settledBySettings(skipped, cfg, 'claude').ok, false);
});

test('inspection project: adopts an existing folder without touching it; starts as an inspection with the key outside the folder', async () => {
  const { adoptInspection, listProjects, loopArgs } = await import('../src/projects.ts');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-adopt-')));
  assert.throws(() => adoptInspection(root, { name: 'qa', request: 'look' }), /作業フォルダがありません/);
  fs.mkdirSync(path.join(root, 'work', 'qa'), { recursive: true });
  fs.writeFileSync(path.join(root, 'work', 'qa', 'main.swift'), 'x');
  assert.throws(() => adoptInspection(root, { name: 'qa', request: ' ' }), /依頼/);
  assert.throws(() => adoptInspection(root, { name: 'qa', request: 'look', expect: { schema: 1, items: [] } }), /answer key/);
  const p = adoptInspection(root, { name: 'qa', request: 'look at loading', expect: { schema: 1, items: [{ id: 'K1', files: ['a.swift'], keywords: ['loading'] }] }, options: { toolkits: ['swift'], maxCostUsd: 8 } });
  assert.deepEqual(fs.readdirSync(path.join(root, 'work', 'qa')), ['main.swift']);
  assert.throws(() => adoptInspection(root, { name: 'qa', request: 'again' }), /もうプロジェクト/);
  adoptInspection(root, { name: 'qa', request: 'look wider', expect: { schema: 1, items: [{ id: 'K1', files: ['a.swift'], keywords: ['読み込み'] }] }, update: true });
  assert.equal(fs.readFileSync(path.join(p.runsRoot, 'project', 'request.md'), 'utf8'), 'look wider\n');
  assert.match(fs.readFileSync(path.join(p.runsRoot, 'project', 'expect.json'), 'utf8'), /読み込み/);
  adoptInspection(root, { name: 'qa', request: 'look at loading', expect: { schema: 1, items: [{ id: 'K1', files: ['a.swift'], keywords: ['loading'] }] }, update: true });
  adoptInspection(root, { name: 'qa', request: 'look at loading', options: { vm: 'studio-swift', vmNote: 'run tests here' }, update: true });
  const saved = JSON.parse(fs.readFileSync(path.join(p.runsRoot, 'project.json'), 'utf8'));
  assert.deepEqual([saved.options.vm, saved.options.vmNote, saved.options.toolkits, saved.options.maxCostUsd], ['studio-swift', 'run tests here', ['swift'], 8], 'an update sets what it names and keeps the rest');
  const brief = listProjects(root).find((x) => x.name === 'qa')!;
  assert.equal(brief.request, 'look at loading\n');
  const a = loopArgs(p, 'qa-1');
  const at = (flag: string) => a[a.indexOf(flag) + 1];
  assert.equal(at('--playbook'), 'inspect');
  assert.equal(at('--toolkit'), 'swift');
  assert.equal(at('--max-cost'), '8');
  assert.ok(!at('--expect')!.startsWith(p.workdir + path.sep) && !a.includes('--spec'));
});

test('tool output keeps its end: a verdict printed last is still seen', async () => {
  const { clipResult } = await import('../src/adapters/claude.ts');
  const long = 'Compiling...\n'.repeat(1000) + 'toolkit-tests-ok';
  const c = clipResult(long);
  assert.ok(c.endsWith('toolkit-tests-ok') && c.startsWith('Compiling') && c.length < 7000);
  assert.equal(clipResult('short'), 'short');
});

test('private system folders: made for the person only; old ones of the studio go, other folders stay', () => {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'priv-')); const long = new Date(Date.now() - 4 * 86_400_000);
  const [mine, old, other] = ['studio-' + '1'.repeat(16), 'studio-' + '2'.repeat(16), 'com.example.app'].map((n) => path.join(t, n)) as [string, string, string];
  for (const d of [old, other]) { fs.mkdirSync(d); fs.utimesSync(d, long, long); }
  makePrivateDirs([mine]);
  assert.equal(fs.statSync(mine).mode & 0o777, 0o700);
  assert.deepEqual([fs.existsSync(old), fs.existsSync(other)], [false, true]);
});

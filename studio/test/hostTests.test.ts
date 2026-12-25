import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ProcessSpec } from '../src/exec.ts';
import { excludeScratch } from '../src/gitOps.ts';
import { failureLines, HostTestBroker, hostTestsNote, testCommand, TESTS_DIR, type HostTestOptions } from '../src/hostTests.ts';
import { checkOptions, resumeArgs } from '../src/projects.ts';
import { appProfile } from '../src/screenApp.ts';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'host-tests-')));
/** Stands in for sandbox-exec: answers the probe, then "runs" the tests. */
function broker(answer: (s: ProcessSpec) => { out: string; code?: number; ms?: number }, over: Partial<HostTestOptions> = {}, probe = 'probed\n') {
  const workdir = tmp(); const home = tmp(); const seen: ProcessSpec[] = [];
  const b = new HostTestBroker({
    workdir, home, logFile: path.join(tmp(), 'log.txt'), command: 'swift test', platform: 'darwin', pollMs: 20, ...over,
    exec: async (s) => {
      seen.push(s);
      const a = s.stdoutPath.endsWith('probe.txt') ? { out: probe } : answer(s);
      if ('ms' in a && a.ms) await new Promise((r) => setTimeout(r, a.ms));
      fs.mkdirSync(path.dirname(s.stdoutPath), { recursive: true }); fs.writeFileSync(s.stdoutPath, a.out);
      return { exitCode: ('code' in a ? a.code : 0) ?? 0, signal: null, timedOut: false, startedAt: '', endedAt: '' };
    },
  });
  return { b, workdir, home, seen };
}

test('the person\'s command runs confined, with a home of its own and none of the studio\'s environment', async () => {
  process.env.STUDIO_TEST_SECRET = 'do not pass on';
  const { b, workdir, home, seen } = broker(() => ({ out: '✘ Test a() failed after 1 second\nTest run with 2 tests failed\n', code: 1 }));
  const r = await b.handle(['run']);
  delete process.env.STUDIO_TEST_SECRET;
  assert.equal(r.code, 1);
  assert.match(r.out, /exit code 1[\s\S]*Lines that name a failure:\n+✘ Test a\(\)[\s\S]*Test run with 2 tests/);
  assert.equal(fs.readFileSync(path.join(workdir, TESTS_DIR, 'last.txt'), 'utf8').split('\n')[0], '✘ Test a() failed after 1 second');
  const s = seen[1]!;
  assert.equal(s.bin, '/usr/bin/sandbox-exec'); assert.equal(s.cwd, workdir);
  assert.match(s.args[1]!, /\(deny network\*\)/); assert.match(s.args.join(' '), /swift test --disable-sandbox/);
  assert.ok(!('STUDIO_TEST_SECRET' in s.env!)); assert.ok(s.env!.HOME!.startsWith(home) && s.env!.CFFIXED_USER_HOME === s.env!.HOME);
  assert.deepEqual(fs.readdirSync(path.join(home, 'host-tests')), [], 'the made-up home is gone afterwards');
  await b.handle(['run']);
  assert.equal(seen.filter((x) => x.stdoutPath.endsWith('probe.txt')).length, 1, 'the walls are tried once per broker');
});

test('walls that do not hold, options, and other commands: nothing runs', async () => {
  const bad = broker(() => ({ out: 'ran' }), {}, 'it could reach the network\nprobed\n');
  const r = await bad.b.handle(['run']);
  assert.equal(r.code, 1); assert.match(r.out, /does not hold.*reach the network/s); assert.equal(bad.seen.length, 1);
  const { b, seen } = broker(() => ({ out: 'ran' }));
  for (const a of [['run', '--filter', 'x'], ['bash'], ['run; ls']]) assert.equal((await b.handle(a)).code, 2);
  assert.equal((await b.handle(['wait'])).code, 1); assert.equal(seen.length, 0);
  assert.match((await broker(() => ({ out: '' }), { platform: 'linux' }).b.handle(['run'])).out, /only on a Mac/);
});

test('a long run: the role is told to wait, and gets the result of the same run', async () => {
  const { b, seen } = broker(() => ({ out: 'all passed\n', ms: 150 }), { waitMs: 60 });
  assert.equal((await b.handle(['run'])).code, 4);
  assert.equal((await b.handle(['run'])).code, 1, 'no second run beside it');
  let r = await b.handle(['wait']); while (r.code === 4) r = await b.handle(['wait']);
  assert.equal(r.code, 0); assert.match(r.out, /all passed/); assert.equal(seen.length, 2);
});

test('the helper in the work folder reaches the broker', async () => {
  const { b, workdir } = broker(() => ({ out: 'fine\n' }));
  await b.start();
  try { assert.match((await promisify(execFile)(path.join(workdir, TESTS_DIR, 'tests'), ['run'])).stdout, /exit code 0[\s\S]*fine/); } finally { await b.stop(); }
});

test('the SwiftPM options, failing lines, and the probe script as a shell sees them', () => {
  assert.equal(testCommand('npm test', '/w'), 'npm test');
  assert.equal(testCommand('swift test --disable-sandbox', '/w'), 'swift test --disable-sandbox');
  assert.match(testCommand('swift build && swift test --no-parallel', "/w/it's"), /swift build --disable-sandbox .* && swift test --disable-sandbox .* --no-parallel$/);
  execFileSync('bash', ['-n', '-c', testCommand('swift test', "/w/it's")]);
  assert.deepEqual(failureLines('ok 1\nnot ok 2 - x\n✔ y failed login is refused\nswift: error: couldn\'t create cache file \'/x/T/xcrun_db-1\' (errno=Operation not permitted)\nnot ok 2 - x\n'), ['not ok 2 - x']);
  assert.match(hostTestsNote('swift test'), /clipboard is closed/);
  const p = appProfile({ app: '/Users/me/p', home: '/h', workdir: '/Users/me/p', readable: ['/Users/me/tools'] });
  assert.match(p, /allow file-read\* .*\(subpath "\/Users\/me\/tools"\)/); assert.doesNotMatch(p, /allow file-write\* .*tools/);
});

test('the setting: needs a command, and a resumed run takes it', () => {
  assert.throws(() => checkOptions({ hostTests: true }), /テストのコマンド/);
  const options = checkOptions({ hostTests: true, testCmd: 'swift test' });
  const root = tmp();
  fs.writeFileSync(path.join(root, 'project.json'), JSON.stringify({ schema: 1, name: 'x', createdAt: '', workdir: '/w', runsRoot: root, options }));
  assert.deepEqual(resumeArgs('/w', root, 'r').slice(-5), ['--host-tests', '--test-cmd', 'swift test', '--protect=', '--tools-now']);
});

test('the studio\'s own folders do not count as the person\'s changes, also in a repository an older studio set up', () => {
  const dir = tmp();
  excludeScratch(dir); assert.deepEqual(fs.readdirSync(dir), [], 'no repository is made');
  execFileSync('git', ['init', '-q', dir]);
  fs.writeFileSync(path.join(dir, '.git', 'info', 'exclude'), '.studio-tmp/');
  fs.mkdirSync(path.join(dir, TESTS_DIR)); fs.writeFileSync(path.join(dir, TESTS_DIR, 'tests'), 'x');
  excludeScratch(dir); excludeScratch(dir);
  assert.equal(execFileSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8' }), '');
  assert.equal(fs.readFileSync(path.join(dir, '.git', 'info', 'exclude'), 'utf8').split('\n').filter((l) => l === '.studio-tests/').length, 1);
});

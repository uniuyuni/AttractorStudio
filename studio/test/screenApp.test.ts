import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { GuestHost } from '../src/broker.ts';
import { appProfile, confinementProblem, programProblem, STAGE, stageApp } from '../src/screenApp.ts';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'screen-app-')));

/** A minimal 64-bit program with one load command. */
function macho(cmd = 0x19, segment = '__TEXT', type = 2): Buffer {
  const b = Buffer.alloc(32 + 72);
  b.writeUInt32BE(0xcffaedfe, 0); b.writeUInt32LE(type, 12); b.writeUInt32LE(1, 16);
  b.writeUInt32LE(cmd, 32); b.writeUInt32LE(72, 36); b.write(segment, 40, 'latin1');
  return b;
}
function fat(...slices: Buffer[]): Buffer {
  const head = Buffer.alloc(8 + 20 * slices.length); head.writeUInt32BE(0xcafebabe, 0); head.writeUInt32BE(slices.length, 4);
  let at = head.length;
  slices.forEach((x, i) => { head.writeUInt32BE(at, 8 + 20 * i + 8); head.writeUInt32BE(x.length, 8 + 20 * i + 12); at += x.length; });
  return Buffer.concat([head, ...slices]);
}

test('programs that would run before or without the confinement are refused', () => {
  assert.equal(programProblem(macho()), null);
  assert.equal(programProblem(fat(macho(), macho())), null);
  assert.match(programProblem(Buffer.from('#!/bin/bash\necho hello, this is a script\n'))!, /not a Mac program/);
  assert.match(programProblem(macho(0x19, '__RESTRICT'))!, /refuses inserted libraries/);
  assert.match(programProblem(fat(macho(), macho(0x19, '__RESTRICT')))!, /refuses inserted libraries/, 'in any of its parts');
  assert.match(programProblem(macho(0x27))!, /loader variables/);
  assert.match(programProblem(macho(0x19, '__TEXT', 6))!, /not a Mac program/, 'a library is not a program');
  for (const cut of [0, 10, 40]) assert.ok(programProblem(macho().subarray(0, cut)));
  assert.ok(programProblem(fat(fat(macho()))));
});

test('the profile closes the network, the home folder, other apps and prompts; it opens three folders', () => {
  const p = appProfile({ app: '/Users/me/.attractorstudio/cache/screen/app-1/Test.app', home: '/Users/me/.attractorstudio/cache/screen/app-1/home', workdir: '/Users/me/Projects/x' });
  for (const line of ['(deny network*)', '(deny lsopen)', '(deny appleevent-send)', '(deny hid-control)', '(deny file-write*)']) assert.ok(p.includes(line), line);
  assert.ok(!p.includes('tccd'), 'without the permission service Agent Screen gets no window');
  assert.match(p, /deny file-read\* \(subpath "\/Users"\)/);
  assert.match(p, /allow file-write\* \(subpath "[^"]+home"\) \(subpath "\/Users\/me\/Projects\/x"\)/);
  assert.ok(!/allow file-(read|write)\* [^\n]*\(subpath "\/Users\/me"\)/.test(p));
  assert.equal((p.match(/\(/g) ?? []).length, (p.match(/\)/g) ?? []).length);
});

/** Stands in for sandbox-exec: does what the script would, so the checks after it can be tested here. */
const stagingHost = (exe: string, put: (macos: string) => void): GuestHost => ({
  async run(_bin, args) {
    const dir = args.at(-2)!; const macos = path.join(dir, 'Test.app', 'Contents', 'MacOS');
    fs.mkdirSync(macos, { recursive: true }); put(macos); fs.writeFileSync(path.join(dir, 'exe.txt'), exe + '\n');
    return { code: 0, out: '' };
  }, start: () => () => undefined, sleep: async () => undefined,
});

test('stageApp: only something inside the work folder, only a plain program, and nothing is left behind after a refusal', async () => {
  const workdir = tmp(); const stages = path.join(tmp(), 'stages'); const outside = tmp();
  fs.writeFileSync(path.join(workdir, 'App'), 'x'); fs.symlinkSync(outside, path.join(workdir, 'link'));
  const go = (rel: string, exe = 'App', put = (d: string) => fs.writeFileSync(path.join(d, 'App'), macho())) => stageApp({ workdir, rel, stages, personHome: outside, tools: { confine: '/c.dylib' }, host: stagingHost(exe, put) });
  await assert.rejects(go('link'), /not inside/); await assert.rejects(go('../x'), /does not exist|not inside/); await assert.rejects(go('missing'), /does not exist/);
  await assert.rejects(go('App', '../../../x'), /no plain program/);
  await assert.rejects(go('App', 'App', (d) => fs.symlinkSync('/bin/ls', path.join(d, 'App'))), /link or missing/);
  await assert.rejects(go('App', 'App', (d) => fs.writeFileSync(path.join(d, 'App'), '#!/bin/sh\n' + 'x'.repeat(50))), /not a Mac program/);
  assert.deepEqual(fs.readdirSync(stages), []);
  const a = await go('App');
  assert.equal(a.env.DYLD_INSERT_LIBRARIES, '/c.dylib'); assert.equal(a.env.CFFIXED_USER_HOME, a.home); assert.ok(a.home.startsWith(a.dir));
  assert.equal(fs.readFileSync(a.env.STUDIO_CONFINE!, 'utf8'), appProfile({ app: a.app, home: a.home, workdir }));
});

test('confinementProblem: asks macOS about every running copy; no answer counts as not confined', async () => {
  const host = (ps: string, say: (pid: string) => { code: number; out: string }): GuestHost => ({ run: async (bin, args) => (bin === '/bin/ps' ? { code: 0, out: ps } : say(args[0]!)), start: () => () => undefined, sleep: async () => undefined });
  const ps = '  10 /s/Test.app/Contents/MacOS/A\n  11 /other\n 12 /s/Test.app/Contents/MacOS/A\n';
  const exe = '/s/Test.app/Contents/MacOS/A';
  assert.equal(await confinementProblem(exe, 'c', '/f', host(ps, () => ({ code: 0, out: 'confined\n' }))), null);
  assert.match((await confinementProblem(exe, 'c', '/f', host(ps, (p) => (p === '12' ? { code: 1, out: 'allowed: lsopen' } : { code: 0, out: 'confined' }))))!, /allowed: lsopen/);
  assert.match((await confinementProblem(exe, 'c', '/f', host(ps, () => ({ code: 0, out: '' }))))!, /not confined/);
  assert.match((await confinementProblem(exe, 'c', '/f', host('', () => ({ code: 0, out: 'confined' }))))!, /not running/);
});

test('the stage script parses as shell', () => { execFileSync('bash', ['-n', '-c', STAGE]); });

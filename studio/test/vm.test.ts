import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { q, type GuestHost } from '../src/broker.ts';
import { tryHold } from '../src/runLock.ts';
import { planRequest, VmBroker, VM_DIR, vmNote, WATCH } from '../src/vm.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vm-test-'));

test('planRequest: only the fixed actions, with checked arguments', () => {
  assert.equal(planRequest(['sync']).kind, 'sync');
  const run = planRequest(['run', '--timeout', '30', 'python3 app.py --selftest out']);
  assert.ok(run.kind === 'ssh' && run.cmd.includes("30 bash -lc") && run.cmd.includes('launchctl asuser'));
  const bg = planRequest(['run', '--bg', 'app', "python3 'a b.py'"]);
  assert.ok(bg.kind === 'ssh' && bg.cmd.includes('~/logs/app.log') && bg.cmd.includes('</dev/null'));
  const click = planRequest(['click', '120', '45', 'double']);
  assert.ok(click.kind === 'ssh' && click.cmd.includes('dc:120,45'));
  const key = planRequest(['key', 's', 'cmd,shift']);
  assert.ok(key.kind === 'ssh' && key.cmd.includes('kd:cmd,shift t:s ku:cmd,shift'));
  assert.deepEqual(planRequest(['shot', 'after-open']), { kind: 'shot', name: 'after-open', full: false });
  assert.deepEqual(planRequest(['shot', 'detail', 'full']), { kind: 'shot', name: 'detail', full: true });
  for (const bad of [['shot', '../x'], ['shot', 'x', 'big'], ['click', '1'], ['click', '1', '2', 'triple'], ['key', 'return', 'meta'], ['run', '--timeout', '9999', 'x'],
    ['get'], ['get', '../x'], ['get', 'a/../../x'], ['get', '/etc/passwd'], ['get', 'a b'], ['get', 'a/$(id)'], ['get', '-r'], ['run', '--bg', 'a/b', 'x'], ['log', '../../etc/passwd'], ['ui', 'x"; do shell script "rm'], ['rm', '-rf', '/'], ['run']]) {
    assert.throws(() => planRequest(bad), Error, JSON.stringify(bad));
  }
});

test('planRequest: every command parses as shell, and quoting gives the text back unchanged', () => {
  for (const a of [['run', 'python3 app.py'], ['run', '--bg', 'app', "python3 'a b.py'"], ['type', "it's; rm -rf ~ $(x) `y`"], ['key', 'return'], ['ui', 'Python'], ['kill', 'app']]) {
    const p = planRequest(a);
    assert.ok(p.kind === 'ssh');
    execFileSync('bash', ['-n', '-c', p.cmd]);
  }
  const text = "it's; rm -rf ~ $(x) `y` \\ \"z\"";
  assert.equal(execFileSync('bash', ['-c', `printf %s ${q(text)}`]).toString(), text);
  assert.equal(execFileSync('bash', ['-c', `bash -c ${q(`printf %s ${q(text)}`)}`]).toString(), text);
});

/** A fake host: tart and ssh succeed, and every call is recorded. */
function fakeHost(calls: string[][]): GuestHost {
  return {
    async run(bin, args) {
      calls.push([bin, ...args]);
      if (args[0] === 'ip') return { code: 0, out: '192.168.64.9\n' };
      if (bin === 'ssh') {
        const cmd = args[args.length - 1]!;
        if (cmd.includes('echo up')) return { code: 0, out: 'up\n' };
        if (cmd.includes('pfctl -s info')) return { code: 0, out: 'Status: Enabled for 0 days\n' };
        if (cmd.includes('screencapture')) return { code: 0, out: ' pixelWidth: 2048\n pixelHeight: 1536\n0, 0, 1024, 768\n' };
        return { code: 0, out: 'ran\n' };
      }
      if (bin === 'scp') { fs.writeFileSync(args[args.length - 1]!, 'png'); return { code: 0, out: '' }; }
      return { code: 0, out: '' };
    },
    start(bin, args, logFile) { assert.ok(fs.existsSync(path.dirname(logFile)), 'the log folder exists before the VM starts'); calls.push(['start', bin, ...args]); return () => calls.push(['killed']); },
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
  };
}

test('VmBroker: the helper in the workdir gets answers; screenshots land in the workdir; the VM is deleted at the end', async () => {
  const wd = tmp(); const calls: string[][] = [];
  const broker = new VmBroker({ workdir: wd, golden: 'gold', logFile: path.join(tmp(), 'runs', 'r1', 'vm', 'plan-1.log'), host: fakeHost(calls), tart: 'tart', pollMs: 20 });
  await broker.start();
  const helper = path.join(wd, VM_DIR, 'vm');
  const sh = (...a: string[]) => new Promise<{ code: number; out: string }>((resolve) => {
    import('node:child_process').then(({ execFile }) => execFile('bash', [helper, ...a], (err, stdout) => resolve({ code: err ? (err as { code?: number }).code ?? 1 : 0, out: stdout })));
  });
  assert.equal(calls.length, 0, 'no VM until the role asks for something');
  assert.equal((await sh('rm', '-rf', '/')).code, 2); assert.equal(calls.length, 0, 'nor for a request that is refused');
  assert.deepEqual(await sh('ping'), { code: 0, out: 'ok\n' });
  const shot = await sh('shot', 'first');
  assert.equal(shot.code, 0);
  assert.match(shot.out, /\.studio-vm\/shots\/first\.png \(2048x1536 pixels; screen 1024x768 points\)/);
  assert.ok(fs.existsSync(path.join(wd, VM_DIR, 'shots', 'first.png')));
  assert.ok(calls.some((c) => c.join(' ').includes('screencapture') && c.join(' ').includes('sips -z')), 'a default screenshot is scaled to points');
  assert.deepEqual(await sh('get', 'app/build/a.apk'), { code: 0, out: 'saved .studio-vm/out/a.apk\n' });
  assert.equal(fs.readFileSync(path.join(wd, VM_DIR, 'out', 'a.apk'), 'utf8'), 'png');
  const refused = await sh('rm', '-rf', '/');
  assert.equal(refused.code, 2);
  assert.match(refused.out, /refused: unknown action/);
  const sync = await sh('sync');
  assert.equal(sync.code, 0);
  const rsync = calls.find((c) => c[0] === 'rsync')!;
  assert.ok(rsync.includes('.git') && rsync.includes(wd + '/') && rsync.at(-1) === 'admin@192.168.64.9:work/');
  await broker.stop();
  const tart = calls.filter((c) => c[0] === 'tart').map((c) => c[1]);
  assert.deepEqual([tart[0], tart.at(-2), tart.at(-1)], ['clone', 'stop', 'delete']);
  assert.ok(calls.some((c) => c[0] === 'start' && c.some((a) => a.includes('--no-graphics'))));
  assert.deepEqual(fs.readdirSync(path.join(wd, VM_DIR, 'requests')), []);
});

test('VmBroker: when the VM cannot be copied, every request says so instead of hanging', async () => {
  const wd = tmp(); const calls: string[][] = [];
  const host = fakeHost(calls);
  const broken: GuestHost = { ...host, async run(bin, args, t) { return args[0] === 'clone' ? { code: 1, out: 'no such VM' } : host.run(bin, args, t); } };
  const broker = new VmBroker({ workdir: wd, golden: 'missing', logFile: path.join(tmp(), 'vm.log'), host: broken, tart: 'tart', pollMs: 20 });
  await broker.start();
  const r = await broker.handle(['ping']);
  assert.equal(r.code, 1);
  assert.match(r.out, /no VM: could not copy the VM missing: no such VM/);
  await broker.handle(['sync']);
  assert.equal(calls.filter((c) => c[1] === 'run' || c[0] === 'start').length, 0);
  await broker.stop();
});

test('VmBroker: a VM that does not come up is deleted at once, not kept in memory until the role ends', async () => {
  const calls: string[][] = []; const base = fakeHost(calls);
  const host: GuestHost = { ...base, run: async (bin, args, ms) => (bin === 'ssh' && args.at(-1)!.includes('pfctl') ? { code: 0, out: 'Status: Disabled' } : base.run(bin, args, ms)) };
  const b = new VmBroker({ workdir: tmp(), golden: 'gold', logFile: path.join(tmp(), 'vm.log'), host, tart: 'tart', pollMs: 10 });
  await b.start();
  assert.match((await b.handle(['sync'])).out, /firewall did not come up/);
  assert.equal(calls.filter((c) => c[1] === 'delete').length, 1);
  assert.match((await b.handle(['sync'])).out, /firewall did not come up/, 'and it is not tried again for every request');
  assert.equal(calls.filter((c) => c[1] === 'clone').length, 1);
  await b.stop();
});

test('vmNote names the helper, the coordinates and what is in the VM', () => {
  const n = vmNote('Python 3.11 with kivy');
  assert.match(n, /\.studio-vm\/vm sync/);
  assert.match(n, /Coordinates are screen points/); assert.match(n, /a pixel in it is a point/);
  assert.match(n, /In the VM: Python 3\.11 with kivy\./);
  assert.ok(execFileSync('bash', ['-n', '-c', 'true']).length === 0);
});

test('VmBroker: a second broker on the same folder takes over; the first stops answering and deletes its VM', async () => {
  const wd = tmp(); const c1: string[][] = []; const c2: string[][] = [];
  const b1 = new VmBroker({ workdir: wd, golden: 'gold', logFile: path.join(tmp(), 'a.log'), host: fakeHost(c1), tart: 'tart', pollMs: 10 });
  await b1.start(); await b1.handle(['ping']);
  const b2 = new VmBroker({ workdir: wd, golden: 'gold', logFile: path.join(tmp(), 'b.log'), host: fakeHost(c2), tart: 'tart', pollMs: 10 });
  await b2.start();
  await new Promise((r) => setTimeout(r, 80));
  assert.ok(c1.some((c) => c[0] === 'tart' && c[1] === 'delete'), 'first broker deleted its VM');
  await b2.stop(); await b1.stop();
});

test('VmBroker: a lost first connection is tried again, and a VM that has not quite ended is deleted a little later', async () => {
  const calls: string[][] = []; const base = fakeHost(calls); let drops = 2; let busy = 2;
  const host: GuestHost = { ...base, run: async (bin, args, ms) => {
    const r = await base.run(bin, args, ms);
    if (bin === 'ssh' && args.at(-1)!.includes('cliclick') && drops-- > 0) return { code: 255, out: 'Connection timed out during banner exchange' };
    if (args[0] === 'delete' && busy-- > 0) return { code: 2, out: 'VM is running' };
    return r;
  } };
  const logFile = path.join(tmp(), 'vm.log');
  const b = new VmBroker({ workdir: tmp(), golden: 'gold', logFile, host, tart: 'tart', pollMs: 10 });
  await b.start();
  assert.equal((await b.handle(['click', '10', '10'])).code, 0);
  await b.stop();
  assert.equal(calls.filter((c) => c[1] === 'delete').length, 3);
  assert.match(fs.readFileSync(logFile, 'utf8'), /stopped and deleted/);
});

test('the shell around the VM stops and deletes it when the studio dies', () => {
  const dir = tmp(); const tart = path.join(dir, 'tart'); const log = path.join(dir, 'log');
  fs.writeFileSync(tart, `#!/bin/bash\necho "$*" >>'${log}'\n[ "$1" = run ] && exec sleep 30\nexit 0\n`, { mode: 0o755 });
  const dead = execFileSync('bash', ['-c', 'echo $$']).toString().trim();
  execFileSync('bash', ['-c', WATCH, 'studio-vm', dead, tart, 'tmp-studio-x'], { timeout: 15_000 });
  const did = fs.readFileSync(log, 'utf8').trim().split('\n').filter((l) => !l.startsWith('run'));
  assert.deepEqual(did, ['stop --timeout 2 tmp-studio-x', 'delete tmp-studio-x']);
});

test("the VM's firewall lets the VM talk to itself before anything is blocked", () => {
  const rules = /<<PF\n([\s\S]*?)\nPF\n/.exec(fs.readFileSync(new URL('../scripts/vm-firewall.sh', import.meta.url), 'utf8'))![1]!.split('\n');
  assert.deepEqual(rules.slice(0, 2), ['pass quick on lo0 all', 'block drop out all']);
  for (const f of ['vm-setup.sh', 'vm-prepare.sh']) assert.match(fs.readFileSync(new URL(`../scripts/${f}`, import.meta.url), 'utf8'), /vm-firewall\.sh/);
});

test('one VM at a time: a second role waits for the first to end, and is told so when that takes too long', async () => {
  const lockFile = path.join(tmp(), 'cache', 'vm.lock'); const c1: string[][] = []; const c2: string[][] = [];
  const make = (calls: string[][], waitMs: number) => new VmBroker({ workdir: tmp(), golden: 'gold', logFile: path.join(tmp(), 'vm.log'), host: fakeHost(calls), tart: 'tart', pollMs: 10, lockFile, waitMs });
  const a = make(c1, 0); const b = make(c2, 0); const patient = make(c2, 5000);
  for (const x of [a, b, patient]) await x.start();
  assert.equal((await a.handle(['ping'])).code, 0);
  assert.match((await b.handle(['ping'])).out, /another role is using the test VM/);
  assert.equal(c2.length, 0, 'no second VM was made');
  const waiting = patient.handle(['ping']);
  await a.stop();
  assert.equal((await waiting).code, 0);
  await patient.stop();
  assert.equal((await b.handle(['ping'])).code, 0, 'a refusal is not kept'); await b.stop();
  assert.equal(fs.existsSync(lockFile), false);
  assert.ok(c1.length);
});

test('the note of a holder that died does not keep the others out', () => {
  const f = path.join(tmp(), 'vm.lock');
  fs.writeFileSync(f, JSON.stringify({ pid: 2 ** 30, id: 'x' }));
  const go = tryHold(f); assert.ok(go); assert.equal(tryHold(f), null); go();
  fs.writeFileSync(f, JSON.stringify({ pid: process.pid, id: 'x' })); const long = new Date(Date.now() - 60_000); fs.utimesSync(f, long, long);
  const again = tryHold(f); assert.ok(again, 'its process number was given to another program'); again();
  assert.deepEqual(fs.readdirSync(path.dirname(f)), []);
});

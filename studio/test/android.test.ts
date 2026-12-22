import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { ANDROID_DIR, AndroidBroker, androidNote, checkAndroid, deviceFiles, findSdk, pickImage, planAndroid, uiLines, WALL } from '../src/android.ts';
import type { GuestHost } from '../src/broker.ts';
import { pathTokens } from '../src/pathScope.ts';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'android-test-')));
const ABI = process.arch === 'arm64' ? 'arm64-v8a' : 'x86_64';
function fakeSdk(images = [`android-33/google_apis/${ABI}`, `android-36.1/google_apis_playstore/${ABI}`]): string {
  const sdk = tmp();
  const put = (f: string) => { fs.mkdirSync(path.dirname(path.join(sdk, f)), { recursive: true }); fs.writeFileSync(path.join(sdk, f), ''); };
  put('platform-tools/adb'); put('emulator/emulator');
  for (const i of images) put(`system-images/${i}/system.img`);
  return sdk;
}

test('planAndroid: only the fixed actions, with checked arguments; there is no shell', () => {
  for (const good of [['install', 'app/build/a.apk'], ['start', 'com.example.app'], ['start', 'com.example.app', '.MainActivity'], ['log', 'com.example.app', '50'], ['tap', '10', '20'],
    ['swipe', '1', '2', '3', '4'], ['type', "it's; rm -rf ~ $(x) `y`"], ['key', 'back'], ['rotate', 'landscape'], ['dark', 'on'], ['test', 'com.example.app.test'], ['clear', 'com.example.app']]) {
    const p = planAndroid(good);
    if (p.kind === 'shell') execFileSync('bash', ['-n', '-c', p.cmd]);
  }
  for (const bad of [['shell', 'id'], ['run', 'id'], ['install', 'a.txt'], ['install'], ['start', 'x'], ['start', 'com.a;id'], ['start', 'com.a.b', 'x;id'], ['log', 'com.a.b', '0'], ['tap', '1'], ['tap', '-1', '2'],
    ['swipe', '1', '2', '3'], ['type', '日本語'], ['type', 'a%sb'], ['type'], ['key', 'power'], ['rotate', 'up'], ['dark'], ['shot', '../x'], ['test', 'com.a.b', '$(id)']]) assert.throws(() => planAndroid(bad), Error, JSON.stringify(bad));
  const typed = planAndroid(['type', "it's a $(x)"]);
  assert.ok(typed.kind === 'shell');
  assert.equal(execFileSync('bash', ['-c', `input() { printf '%s' "$2"; }; ${typed.cmd.split(' && ')[0]}`]).toString(), "it's%sa%s$(x)");
});

test('the SDK, the newest phone image, and the device made from it', () => {
  const sdk = fakeSdk([`android-33/google_apis/${ABI}`, `android-36.1/google_apis_playstore/${ABI}`, `android-36.1/google_apis/${ABI}`, `android-40/android-wear/${ABI}`, 'android-41/google_apis/riscv']);
  assert.deepEqual(pickImage(sdk), { api: 'android-36.1', tag: 'google_apis', abi: ABI });
  assert.equal(pickImage(fakeSdk([])), null);
  assert.equal(findSdk({ ANDROID_HOME: sdk }, '/nowhere'), sdk);
  assert.equal(findSdk({}, '/nowhere'), null);
  const f = deviceFiles('/d', { api: 'android-33', tag: 'google_apis', abi: 'arm64-v8a' });
  assert.match(f['studio.ini']!, /^path=\/d\/studio\.avd$/m);
  assert.match(f['studio.avd/config.ini']!, /^image\.sysdir\.1=system-images\/android-33\/google_apis\/arm64-v8a\/$/m);
});

test('uiLines: the parts that say or do something, with the point to tap', () => {
  const xml = `<?xml version='1.0'?><hierarchy rotation="0"><node text="" resource-id="" class="android.widget.FrameLayout" content-desc="" clickable="false" enabled="true" bounds="[0,0][720,1600]"><node text="A &amp; B" resource-id="com.x:id/save" class="android.widget.Button" content-desc="" clickable="true" enabled="false" bounds="[10,20][110,60]" /></node></hierarchy>`;
  assert.equal(uiLines(xml), 'Button | A & B | #save | center 60,40 size 100x40 | clickable, disabled');
  assert.match(uiLines('<hierarchy/>'), /look at a screenshot/);
});

/** Stands in for the emulator and adb. `leaky`: from this knock on the phone's network reaches this Mac. `deaf`: the check itself does not work. */
function fakeHost(calls: string[][], o: { leaky?: number; internet?: boolean; deaf?: boolean; noRoute?: boolean } = {}): GuestHost {
  let reverse = 0; let knocks = 0;
  const knock = (port: number) => new Promise<void>((done) => { const s = net.connect(port, '127.0.0.1'); s.on('data', () => undefined); s.on('close', () => done()); s.on('error', () => done()); });
  return {
    async run(bin, args) {
      calls.push([bin, ...args]);
      const at = args.indexOf('shell'); const cmd = at >= 0 ? args[at + 1]! : '';
      if (args.includes('reverse') && !args.includes('--remove-all')) reverse = Number(args.at(-1)!.slice(4));
      if (cmd.includes('sys.boot_completed')) return { code: 0, out: '1\n' };
      if (cmd.includes('ip route get')) return { code: 0, out: o.noRoute ? 'RTNETLINK answers: Network is unreachable' : '10.0.2.2 dev eth0 src 10.0.2.15' };
      if (cmd.includes('nc -w 4')) {
        const [, to, port] = /-w 4 (\S+) (\d+)/.exec(cmd)!;
        if (to === '127.0.0.1' && !o.deaf) { await knock(reverse); return { code: 0, out: 'hello\nOPEN\n' }; }
        if (to === '10.0.2.2' && o.leaky && ++knocks >= o.leaky) { await knock(Number(port)); return { code: 0, out: 'hello\nOPEN\n' }; }
        return to === '1.1.1.1' && o.internet ? { code: 0, out: 'OPEN\n' } : { code: 1, out: '' };
      }
      if (cmd.includes('uiautomator')) return { code: 0, out: '<hierarchy><node text="Hi" class="a.B" bounds="[0,0][10,10]"/></hierarchy>' };
      if (cmd.includes('am start')) return { code: 0, out: 'Status: ok\n' };
      if (cmd.includes('logcat')) return { code: 0, out: '--- crashes in this device\n' };
      if (cmd.includes('&& echo')) return { code: 0, out: execFileSync('bash', ['-c', `input() { :; }; settings() { :; }; am() { :; }; sleep() { :; }; ${cmd}`]).toString() };
      if (args.includes('pull')) fs.writeFileSync(args.at(-1)!, 'png');
      if (args.includes('install')) return { code: 0, out: fs.readFileSync(args.at(-1)!, 'utf8') };
      return { code: 0, out: '' };
    },
    start(bin, args) { calls.push(['start', bin, ...args]); return () => calls.push(['killed']); },
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
  };
}
const make = (calls: string[][], o: Parameters<typeof fakeHost>[1] = {}, sdk: string | null = fakeSdk()) => {
  const wd = tmp(); const home = tmp();
  return { wd, home, broker: new AndroidBroker({ workdir: wd, logFile: path.join(tmp(), 'vm', 'a.log'), host: fakeHost(calls, o), pollMs: 10, sdk, home }) };
};

test('AndroidBroker: starts at the first request, cut off from the network, on a device of its own, and leaves nothing behind', async () => {
  const calls: string[][] = []; const { wd, home, broker } = make(calls);
  await broker.start();
  assert.equal(calls.length, 0, 'no emulator until the role asks for it');
  const sh = (...a: string[]) => new Promise<{ code: number; out: string }>((done) => execFile('bash', [path.join(wd, ANDROID_DIR, 'device'), ...a], (err, stdout) => done({ code: err ? Number(err.code) : 0, out: stdout })));
  assert.deepEqual(await sh('ping'), { code: 0, out: 'ok\n' });
  const started = calls.find((c) => c[0] === 'start')!;
  assert.deepEqual(started.slice(-WALL.length), WALL);
  assert.ok(started.some((a) => /^ANDROID_ADB_SERVER_PORT=156\d\d$/.test(a)), 'it announces itself to our adb server, not the person\'s');
  assert.ok(started.includes('-no-window') && started.some((a) => a.startsWith(`ANDROID_AVD_HOME=${home}/tmp-`)));
  for (const c of calls.filter((x) => x[0] === 'env')) assert.ok(c.includes('-P') && c.includes('ADB_LOCAL_TRANSPORT_MAX_PORT=5553'), 'never the person\'s adb server');
  assert.equal((await sh('shot', 'first')).code, 0);
  assert.ok(fs.existsSync(path.join(wd, ANDROID_DIR, 'shots', 'first.png')));
  fs.writeFileSync(path.join(wd, 'a.apk'), 'the app');
  assert.match((await sh('install', 'a.apk')).out, /the app/);
  // A link must not carry a file of this Mac into the phone.
  const outside = path.join(tmp(), 'secret.apk'); fs.writeFileSync(outside, 'secret'); fs.symlinkSync(outside, path.join(wd, 'l.apk'));
  for (const bad of ['l.apk', outside, '../x.apk']) { const r = await sh('install', bad); assert.equal(r.code, 1); assert.doesNotMatch(r.out, /secret$/); }
  assert.equal((await sh('shell', 'id')).code, 2);
  assert.ok(await checkAndroid(broker, () => undefined));
  await broker.stop();
  assert.ok(calls.some((c) => c[0] === 'killed') && calls.some((c) => c.includes('kill-server')));
  assert.deepEqual(fs.readdirSync(home), []);
});

test('AndroidBroker: without proof of isolation the phone is not used, and is deleted', async () => {
  for (const [o, why] of [[{ leaky: 1 }, /can reach this Mac's network/], [{ leaky: 9 }, /can reach this Mac's network/], [{ internet: true }, /can reach the internet/], [{ noRoute: true }, /could not be checked/], [{ deaf: true }, /check of the phone's isolation does not work/]] as const) {
    const calls: string[][] = []; const { home, broker } = make(calls, o);
    await broker.start();
    for (let i = 0; i < 2; i++) { const r = await broker.handle(['start', 'com.example.app']); assert.equal(r.code, 1); assert.match(r.out, why); }
    assert.ok(!calls.some((c) => c.some((a) => a.includes('am start'))));
    assert.equal(calls.filter((c) => c[0] === 'start').length, 1, 'not tried again at every request');
    assert.deepEqual(fs.readdirSync(home), []);
    await broker.stop();
  }
  const none = make([], {}, null).broker;
  assert.match((await none.handle(['ping'])).out, /no Android SDK on this Mac/);
});

test('the shell around the emulator ends it and deletes the device when the studio dies', async () => {
  const calls: string[][] = []; const { broker } = make(calls);
  await broker.handle(['ping']); await broker.stop();
  const c = calls.find((x) => x[0] === 'start')!; const watch = c[c.indexOf('-c') + 1]!;
  const dir = tmp(); fs.writeFileSync(path.join(dir, 'x'), '');
  const dead = Number(execFileSync('bash', ['-c', 'echo $$']).toString());
  execFileSync('bash', ['-c', watch, 'phone', String(dead), dir, 'sleep', '30'], { env: { ...process.env, ADB: 'true', ADB_PORT: '1' }, timeout: 15_000 });
  assert.ok(!fs.existsSync(dir));
});

test('the note names the helper; text typed into the phone is not a path of this Mac', () => {
  assert.match(androidNote(), /\.studio-android\/device install PATH\.apk/);
  assert.deepEqual(pathTokens(".studio-android/device type '~/secret'"), []);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { GuestHost } from '../src/broker.ts';
import { newestShot } from '../src/activity.ts';
import { pathTokens } from '../src/pathScope.ts';
import { AGENT_SCREEN, checkScreen, connect, planScreen, SCREEN_DIR, ScreenBroker, screenNote, type ScreenSession } from '../src/screen.ts';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'screen-test-')));

test('planScreen: only the fixed actions, with checked arguments', () => {
  for (const good of [['ping'], ['open', '.build/debug/App', '--data', 'x'], ['ui'], ['ui', 'front', '3'], ['act', '5'], ['act', '5', 'set_value', 'a b'], ['click', '1', '2', 'double'], ['drag', '1', '2', '3', '4'],
    ['scroll', '1', '2', 'down'], ['type', '日本語'], ['key', 'cmd+shift+t'], ['key', 'Return'], ['key', 'F5'], ['shot', 'a']]) assert.ok(planScreen(good), good.join(' '));
  for (const bad of [['launch', 'x'], ['open'], ['ui', '0'], ['act', 'x'], ['act', '1', 'real_input'], ['click', '1280', '1'], ['click', '1', '2', 'middle'], ['drag', '1', '2', '3'], ['scroll', '1', '2', 'in'], ['type'],
    ['key', 'a b'], ['key'], ['shot', '../x'], ['end_display'], []]) assert.throws(() => planScreen(bad), Error, JSON.stringify(bad));
  assert.doesNotMatch(JSON.stringify([planScreen(['click', '1', '2']), planScreen(['type', 'x']), planScreen(['act', '1'])]), /real_input|via_input/);
  assert.match(screenNote(), /\.studio-screen\/screen open PATH/);
  assert.deepEqual(pathTokens(".studio-screen/screen type '~/secret'"), []);
});

interface World { calls: [string, Record<string, unknown>][]; host: string[][]; alive: boolean; agent: boolean; sessions: number; ended: string[] }
/** A Mac and an Agent Screen that behave as the real ones did, with the faults a test asks for. */
function make(o: { locked?: boolean; unconfined?: boolean; slow?: boolean; pending?: boolean; noPermission?: boolean; openBefore?: boolean; failed?: boolean } = {}) {
  const wd = tmp(); const home = tmp(); const w: World = { calls: [], host: [], alive: false, agent: !!o.openBefore, sessions: 0, ended: [] };
  fs.writeFileSync(path.join(wd, 'App'), 'x');
  const prog = Buffer.alloc(32 + 72); prog.writeUInt32BE(0xcffaedfe, 0); prog.writeUInt32LE(2, 12); prog.writeUInt32LE(1, 16); prog.writeUInt32LE(0x19, 32); prog.writeUInt32LE(72, 36);
  let exe = '';
  const host: GuestHost = {
    async run(bin, args) {
      w.host.push([bin, ...args]);
      if (bin.endsWith('ioreg')) return { code: 0, out: o.locked ? '<key>CGSSessionScreenIsLocked</key>\n<true/>' : '<plist/>' };
      if (bin.endsWith('clang')) { fs.writeFileSync(args[args.indexOf('-o') + 1]!, ''); return { code: 0, out: '' }; }
      if (bin.endsWith('sandbox-exec')) {
        const dir = args.at(-2)!; exe = path.join(dir, 'Test.app/Contents/MacOS/App');
        fs.mkdirSync(path.dirname(exe), { recursive: true }); fs.writeFileSync(exe, prog); fs.writeFileSync(path.join(dir, 'exe.txt'), 'App\n');
        return { code: 0, out: '' };
      }
      if (bin === '/bin/ps' && args.at(-1) === 'pid=,args=') return { code: 0, out: (w.agent ? `  77 ${AGENT_SCREEN}\n` : '') + (w.sessions-- > 0 ? `  78 ${AGENT_SCREEN} mcp\n` : '') };
      if (bin === '/bin/kill' && args[1] === '77') { w.agent = false; w.ended.push('agent'); return { code: 0, out: '' }; }
      if (bin === '/bin/ps') return { code: 0, out: `    1 /sbin/launchd\n${w.alive ? `  321 ${exe}\n` : ''}` };
      if (bin === '/bin/kill') { assert.deepEqual(args.slice(1), ['321']); w.alive = false; w.ended.push('app'); return { code: 0, out: '' }; }
      return o.unconfined ? { code: 1, out: 'network open' } : { code: 0, out: 'confined' };
    },
    start: () => () => { w.ended.push('watch'); }, sleep: () => new Promise((r) => setTimeout(r, 1)),
  };
  const ok = (x: unknown) => ({ text: typeof x === 'string' ? x : JSON.stringify(x), isError: false });
  let polls = 0;
  const session: ScreenSession = {
    async call(tool, args) {
      w.calls.push([tool, args]);
      if (tool === 'create_display') return o.noPermission ? { text: 'permission: missing Accessibility', isError: true } : ok({ display_id: 3 });
      if (tool === 'launch_app') {
        if (o.failed) return { text: 'failed: App did not start', isError: true };
        w.alive = true; return ok(o.slow ? { window: null, reason: 'still_starting' } : { window: { windowId: 9, title: '窓' } });
      }
      if (tool === 'list_windows') return ok({ windows: o.slow && polls++ < 3 ? [] : [{ windowId: 9, title: '窓' }] });
      if (tool === 'get_window_state') return ok('Window 9: 1 elements\n[1] button "OK" at (94,90) 87×16');
      if (tool === 'end_display') { w.ended.push('display'); return ok({ ended: true }); }
      if (args.action === 'screenshot') return { ...ok('1280×800 screenshot'), image: Buffer.from('jpeg') };
      if (o.pending && args.action === 'left_click') return ok('{"status":"input_pending"}');
      return ok('Done on display 3, without a screenshot.');
    },
    async close() { w.sessions = 3; w.ended.push('session'); },
  };
  const broker = new ScreenBroker({ workdir: wd, logFile: path.join(tmp(), 's.log'), host, pollMs: 10, connect: async () => { w.agent = true; return session; }, home, personHome: tmp() });
  return { wd, home, w, broker };
}

test('ScreenBroker: nothing before the first open, a full pass, and at the end the app goes first and nothing stays', async () => {
  const { wd, home, w, broker } = make();
  await broker.start();
  assert.equal(w.calls.length + w.host.length, 0);
  const sh = (...a: string[]) => new Promise<{ code: number; out: string }>((done) => execFile('bash', [path.join(wd, SCREEN_DIR, 'screen'), ...a], (err, stdout) => done({ code: err ? Number(err.code) : 0, out: stdout })));
  assert.match((await sh('ui')).out, /no app is open/);
  assert.match((await sh('open', 'App', '--data', 'd')).out, /^opened: window 9 "窓"/);
  const launch = w.calls.find((c) => c[0] === 'launch_app')![1] as { app: string; arguments: string[]; environment: Record<string, string> };
  assert.ok(launch.app.startsWith(home), 'the copy, not the build itself');
  assert.deepEqual(launch.arguments, ['--data', 'd']);
  assert.ok(launch.environment.STUDIO_CONFINE && launch.environment.HOME!.startsWith(home));
  assert.match((await sh('ui')).out, /button "OK"/);
  assert.equal((await sh('act', '1')).code, 0);
  assert.deepEqual(w.calls.at(-1), ['act_on_element', { display_id: 3, window_id: 9, element: 1, action: 'press', result: 'changes' }]);
  assert.equal((await sh('shot', 'a')).code, 0);
  assert.equal(newestShot(wd)!.file, path.join(wd, SCREEN_DIR, 'shots', 'a.jpg'));
  assert.equal((await sh('launch', 'x')).code, 2);
  assert.ok(await checkScreen(broker, 'App', () => undefined));
  await broker.handle(['open', 'App']);
  w.ended.length = 0;
  await broker.stop();
  assert.deepEqual(w.ended, ['app', 'watch', 'display', 'session', 'agent']);
  assert.deepEqual(fs.readdirSync(path.join(home, 'apps')), []);
});

test('ScreenBroker: an app that macOS does not call confined is ended and gives no picture', async () => {
  const { w, broker, home } = make({ unconfined: true });
  await broker.start();
  const r = await broker.handle(['open', 'App']);
  assert.equal(r.code, 1); assert.match(r.out, /not confined as it must be \(network open\)/);
  assert.ok(!w.alive); assert.deepEqual(fs.readdirSync(path.join(home, 'apps')), []);
  assert.match((await broker.handle(['shot', 'a'])).out, /no app is open/);
  await broker.stop();
});

test('ScreenBroker: a locked screen, a missing permission, a failed start and an app that ended are said plainly; a slow window is waited for', async () => {
  for (const [o, why] of [[{ locked: true }, /screen is locked/], [{ noPermission: true }, /^permission:/], [{ failed: true }, /did not start/]] as const) {
    const { w, broker } = make(o);
    const r = await broker.handle(['open', 'App']);
    assert.equal(r.code, 1); assert.match(r.out, why); assert.ok(!w.alive);
    await broker.discard();
  }
  const { w, broker } = make({ slow: true });
  assert.match((await broker.handle(['open', 'App'])).out, /^opened/);
  w.alive = false;
  assert.match((await broker.handle(['shot', 'a'])).out, /ended by itself/);
  await broker.discard();
});

test('ScreenBroker: an Agent Screen that the person had open stays open', async () => {
  const { w, broker } = make({ openBefore: true });
  await broker.handle(['open', 'App']); await broker.stop();
  assert.ok(w.agent && w.ended.includes('session'));
});

test("ScreenBroker: an action that would need the person's pointer is taken back", async () => {
  const { w, broker } = make({ pending: true });
  await broker.handle(['open', 'App']);
  const r = await broker.handle(['click', '5', '5']);
  assert.equal(r.code, 1); assert.match(r.out, /was not done/);
  assert.deepEqual(w.calls.at(-1), ['input_queue', { display_id: 3, action: 'done' }]);
  await broker.discard();
});

test('connect: close waits until the program has really ended, also one that ignores the end of its input', async () => {
  const bin = path.join(tmp(), 'slow'); const mark = bin + '.pid';
  fs.writeFileSync(bin, `#!${process.execPath}
require('node:fs').writeFileSync(${JSON.stringify(mark)}, String(process.pid)); setInterval(() => {}, 1000);
process.stdin.on('data', (d) => { for (const l of String(d).split('\\n')) { const id = l && JSON.parse(l).id; if (id) console.log(JSON.stringify({ id, result: {} })); } });
`, { mode: 0o755 });
  const s = await connect(bin); await s.close();
  assert.throws(() => process.kill(Number(fs.readFileSync(mark, 'utf8')), 0), /ESRCH/);
});

test('connect: speaks to the program over lines of JSON, passes no other environment, and fails when it ends', async () => {
  const bin = path.join(tmp(), 'fake'); process.env.CLAUDE_CODE_SESSION_ID = 'x';
  fs.writeFileSync(bin, `#!${process.execPath}
let n = 0;
require('node:readline').createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l); if (!m.id) return;
  if (m.params.name === 'die') process.exit(0);
  const result = m.method === 'initialize' ? {} : { content: [{ type: 'text', text: 'env ' + (process.env.CLAUDE_CODE_SESSION_ID ?? 'clean') }, { type: 'image', data: 'aGk=' }] };
  console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result })); });
`, { mode: 0o755 });
  const s = await connect(bin);
  const r = await s.call('x', {});
  assert.equal(r.text, 'env clean'); assert.equal(r.image!.toString(), 'hi'); assert.equal(r.isError, false);
  await assert.rejects(s.call('die', {}), /ended the session/);
  await assert.rejects(s.call('x', {}), /ended the session/);
  await s.close(); delete process.env.CLAUDE_CODE_SESSION_ID;
  await assert.rejects(connect('/nonexistent'), /not installed/);
});

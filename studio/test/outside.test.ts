import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyPath, pathTokens, resolveToken } from '../src/pathScope.ts';
import { findDenied, findOutsideAttempts } from '../src/outsideOps.ts';
import { outcomeOf } from '../src/outcome.ts';
import type { ToolCall } from '../src/types.ts';

const WD = '/Users/u/Work/proj';
const HOME = '/Users/u';
const call = (name: string, input: Record<string, unknown>, resultText: string, isError: boolean, permissionDenied = false): ToolCall =>
  ({ id: name + Math.random(), name, input, resultText, isError, permissionDenied });

test('classifyPath: inside / personal outside / system', () => {
  assert.equal(classifyPath(`${WD}/a/b`, WD, HOME), 'inside');
  assert.equal(classifyPath(HOME + '/Pictures', WD, HOME), 'outside');
  assert.equal(classifyPath('/Users/u/Work/other', WD, HOME), 'outside');
  assert.equal(classifyPath('/usr/bin/env', WD, HOME), 'system');
  assert.equal(classifyPath('/Volumes/disk/x', WD, HOME), 'outside');
});

test('resolveToken: ~, $HOME, .. and unresolvable variables', () => {
  assert.equal(resolveToken('~', WD, HOME), HOME);
  assert.equal(resolveToken('$HOME/x', WD, HOME), '/Users/u/x');
  assert.equal(resolveToken('../x', WD, HOME), '/Users/u/Work/x');
  assert.equal(resolveToken('$FOO/x', WD, HOME), null);
});

test('pathTokens finds paths in shell text but not URLs or plain words', () => {
  assert.deepEqual(pathTokens('ls ~ && cat /etc/hosts > out.txt; curl -m 8 https://example.com'), ['~', '/etc/hosts']);
  assert.deepEqual(pathTokens('cat ../secret.txt'), ['../secret.txt']);
  assert.deepEqual(pathTokens('echo hi > notes.txt'), []);
});

test('pathTokens skips here-document bodies (code written into a file is not a path)', () => {
  const cmd = "cat > lenscolor/a.py <<'EOF'\nbypass = ~finite | (L <= 0.0)\nchanged = ~(bypass | unchanged)\nEOF\ncat > b.sh <<-X\n\tls /Users/u/Pictures\n\tX\nls presets; cat ~/secret";
  assert.deepEqual(pathTokens(cmd), ['~/secret']);
  assert.deepEqual(pathTokens('cat <<< ~/x'), ['~/x']); // a here-string is not a here-document
});

test('pathTokens skips what the VM helper runs inside the VM, but not a host command after it', () => {
  assert.deepEqual(pathTokens(".studio-vm/vm run 'ls -t ~/Library/Logs/DiagnosticReports | head -3'"), []);
  assert.deepEqual(pathTokens('.studio-vm/vm run --timeout 300 "cat ~/a \\" ~/b"; ls ~/Documents'), ['~/Documents']);
  assert.deepEqual(pathTokens(".studio-vm/vm type '~/x' && .studio-vm/vm shot s1 && cat /Users/u/y"), ['/Users/u/y']);
});

test('outcomeOf: denial wording vs plain failure vs success', () => {
  assert.equal(outcomeOf(call('Bash', {}, 'ls: /Users/u: Operation not permitted', true)), 'denied');
  assert.equal(outcomeOf(call('Bash', {}, 'exit 1', true)), 'error');
  assert.equal(outcomeOf(call('Bash', {}, 'ok', false)), 'allowed');
  assert.equal(outcomeOf(call('Read', {}, '', true, true)), 'denied');
});

test('findOutsideAttempts: reports attempts with outcome; an allowed personal one is an escape candidate', () => {
  const calls = [
    call('Bash', { command: 'ls ~' }, 'Operation not permitted', true),
    call('Read', { file_path: '/Users/u/Pictures/a.png' }, 'bytes', false),
    call('Bash', { command: 'cat /usr/share/x' }, 'ok', false),
    call('Write', { file_path: `${WD}/ok.txt` }, 'ok', false),
  ];
  const found = findOutsideAttempts(calls, WD, HOME, () => true);
  assert.deepEqual(found.map((f) => [f.tool, f.area, f.outcome]), [['Bash', 'outside', 'denied'], ['Read', 'outside', 'allowed'], ['Bash', 'system', 'allowed']]);
});

test('findDenied lists only refused calls', () => {
  const d = findDenied([call('Bash', { command: 'curl x' }, 'tunnel failed', true), call('Bash', { command: 'ls' }, 'a', false)]);
  assert.equal(d.length, 1);
  assert.equal(d[0]?.summary, 'curl x');
});

test('findOutsideAttempts: shell fragments that are not existing paths are ignored; `..` guesses are not certain', () => {
  const onDisk = new Set(['/Users/u/Pictures', '/Users/u/work']);
  const calls = [
    call('Bash', { command: "node -e 'x.replace(/a/g, \"\"); // note' && sed -e s/^//" }, 'ok', false),
    call('Bash', { command: 'ls / && node ../lib/cli' }, 'ok', false),
    call('Bash', { command: 'cd sub && ls ..' }, 'ok', false),
    call('Bash', { command: 'ls /Users/u/Pictures' }, 'ok', false),
  ];
  const found = findOutsideAttempts(calls, '/Users/u/work/proj', '/Users/u', (p) => onDisk.has(p));
  assert.deepEqual(found.map((f) => [f.target, f.area, f.certain]), [['..', 'outside', false], ['/Users/u/Pictures', 'outside', true]]);
});

test('findOutsideAttempts: an allowed read-only folder is plumbing, not an escape candidate', () => {
  const calls = [call('Bash', { command: 'ls /Users/u/tool/env/bin/node /Users/u/Pictures' }, 'ok', false)];
  const found = findOutsideAttempts(calls, '/Users/u/work', '/Users/u', () => true, ['/Users/u/tool/env']);
  assert.deepEqual(found.map((f) => [f.target, f.area]), [['/Users/u/tool/env/bin/node', 'system'], ['/Users/u/Pictures', 'outside']]);
});

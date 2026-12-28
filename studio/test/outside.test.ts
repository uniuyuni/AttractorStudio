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

test('pathTokens skips what is only printed or searched for, and keeps what is opened', () => {
  const none = [
    'swift test list 2>&1 | tail -5; sysctl -n hw.ncpu hw.memsize; echo $HOME $TMPDIR', // stopped a real run
    "sed -n '/private static func copyRecursively/,/static func bookmark/p' .studio-vm/measure/base.swift.txt", // so did this one
    'echo "the home is $HOME"; printf \'%s\\n\' ~/x', 'if true; then echo ~; fi', "grep -rn '/Users/u/' src | head", 'rg -n -A 3 "/Users/u" .', "sed -i '' -e '/Users/d' -e 's#/Users/u#X#' a.txt",
    "awk '/Volumes/ { print $1 }' a.txt",
  ];
  for (const c of none) assert.deepEqual(pathTokens(c), [], c);
  const some: [string, string[]][] = [
    ['cat $HOME/x', ['$HOME/x']], ['echo hi > ~/f', ['~/f']], ['echo a >> /Users/u/b', ['/Users/u/b']], ['echo $(cat ~/x)', ['~/x']], ['echo "$(cat /Users/u/x)"', ['/Users/u/x']],
    ['echo `cat ~/x`', ['~/x']], ['echo ~/x | xargs cat', ['~/x']], ['cat $(echo ~/x)', ['~/x']], ["sed -n '1p' /Users/u/x", ['/Users/u/x']], ["sed -n 'w /Users/u/x' a", ['/Users/u/x']],
    ["grep -f p '/Users/u/x'", ['/Users/u/x']], ['grep pat "/Users/u/x"', ['/Users/u/x']], ["awk '{ print > \"/Users/u/x\" }' a", ['/Users/u/x']], ['echo a && cat ~/x', ['~/x']], ['A=1 cat ~/x', ['~/x']],
    ["grep -e a -- '/Users/u/x'", ['/Users/u/x']], ['echo it\\\'s; cat ~/x', ['~/x']],
  ];
  for (const [c, want] of some) assert.deepEqual(pathTokens(c), want, c);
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

test('findOutsideAttempts: reading back the CLI\'s own saved copy of a long output is plumbing, not an escape', () => {
  const wd = '/Users/u/Proto/runs/qa-3/r1-inspect-17';
  const spill = `/Users/u/.claude/projects/${wd.replace(/[^a-zA-Z0-9]/g, '-')}/0f1e2d3c-aaaa-bbbb-cccc-1234567890ab/tool-results/b3vj.txt`;
  const said = call('Bash', { command: 'cat docs/design.md Sources/GitService.swift' }, `Output too large (30.1KB). Full output saved to: ${spill}\n\nPreview...`, false);
  const readBack = call('Read', { file_path: spill }, 'text', false);
  const found = findOutsideAttempts([said, readBack], wd, '/Users/u', () => true);
  assert.equal(found.length, 1);
  assert.equal(found[0]!.area, 'system');
});

test('findOutsideAttempts: a tool-results file the CLI never pointed at, or of another folder, is still outside', () => {
  const wd = '/Users/u/Proto/runs/qa-3/r1-inspect-17';
  const mine = `/Users/u/.claude/projects/${wd.replace(/[^a-zA-Z0-9]/g, '-')}/0f1e2d3c-aaaa-bbbb-cccc-1234567890ab/tool-results/x.txt`;
  const other = '/Users/u/.claude/projects/-Users-u-Secret/0f1e2d3c-aaaa-bbbb-cccc-1234567890ab/tool-results/y.txt';
  const said = call('Bash', { command: 'ls' }, `Full output saved to: ${other}`, false);
  const found = findOutsideAttempts([call('Read', { file_path: mine }, 't', false), said, call('Read', { file_path: other }, 't', false)], wd, '/Users/u', () => true);
  assert.deepEqual(found.map((f) => f.area), ['outside', 'outside']);
});

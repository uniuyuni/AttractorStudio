import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildCliInvocation, streamCliExecution, validateWorkingDirectory } from './cliRuntime.ts';

const originalPath = process.env.PATH;
let tempRoot: string | null = null;

function installFakeCodex(scriptBody: string): { executable: string; cwd: string } {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'attractor-cli-test-'));
  const binDir = path.join(tempRoot, 'bin');
  const cwd = path.join(tempRoot, 'workspace');
  fs.mkdirSync(binDir);
  fs.mkdirSync(cwd);
  const executable = path.join(binDir, 'codex');
  fs.writeFileSync(executable, `#!/bin/sh\n${scriptBody}\n`, 'utf8');
  fs.chmodSync(executable, 0o755);
  process.env.PATH = `${binDir}${path.delimiter}${originalPath || ''}`;
  return { executable, cwd };
}

afterEach(() => {
  process.env.PATH = originalPath;
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
  tempRoot = null;
});

test('rejects unknown adapters and empty prompts', () => {
  assert.throws(() => buildCliInvocation('unknown', 'hello'), /未対応/);
  assert.throws(() => buildCliInvocation('codex', '  '), /指示を入力/);
});

test('keeps the prompt as one argument and validates absolute workspaces', () => {
  const fake = installFakeCodex('echo fake-codex');
  const prompt = 'inspect this; do not run shell commands';
  const invocation = buildCliInvocation('codex', prompt);
  assert.equal(invocation.executable, fs.realpathSync(fake.executable));
  assert.equal(invocation.args.at(-1), prompt);
  assert.equal(validateWorkingDirectory(fake.cwd), fs.realpathSync(fake.cwd));
  assert.throws(() => validateWorkingDirectory('relative/path'), /絶対パス/);
});

test('maps explicit workspace-write permission to each CLI native mode', () => {
  const fake = installFakeCodex('echo fake-cli');
  const fakeAgy = path.join(path.dirname(fake.executable), 'agy');
  fs.writeFileSync(fakeAgy, '#!/bin/sh\\necho fake-agy\\n', 'utf8');
  fs.chmodSync(fakeAgy, 0o755);
  const fakeClaude = path.join(path.dirname(fake.executable), 'claude');
  fs.writeFileSync(fakeClaude, '#!/bin/sh\\necho fake-claude\\n', 'utf8');
  fs.chmodSync(fakeClaude, 0o755);

  const codex = buildCliInvocation('codex', 'make a change', 'workspace-write');
  assert.ok(codex.args.includes('workspace-write'));
  assert.ok(!codex.args.includes('--yolo'));

  const claude = buildCliInvocation('claude', 'make a change', 'workspace-write');
  assert.ok(claude.args.includes('acceptEdits'));
  assert.ok(!claude.args.includes('bypassPermissions'));

  const agyReadOnly = buildCliInvocation('antigravity', 'inspect safely');
  assert.equal(agyReadOnly.executable, fs.realpathSync(fakeAgy));
  assert.deepEqual(agyReadOnly.args, ['-p', 'inspect safely', '--output-format', 'stream-json', '--mode', 'plan']);
  const agyWrite = buildCliInvocation('antigravity', 'make a change', 'workspace-write');
  assert.ok(agyWrite.args.includes('accept-edits'));
  assert.throws(() => buildCliInvocation('opencode', 'test'), /準備中/);
});

test('streams stdout/stderr and reports the actual exit code', async () => {
  installFakeCodex("printf 'out-line\\n'; printf 'err-line\\n' >&2; exit 7");
  const events: Array<{ event: string; payload: Record<string, unknown> }> = [];
  const completed = new Promise<void>((resolve) => {
    streamCliExecution(
      'codex',
      tempRoot ? path.join(tempRoot, 'workspace') : '',
      'test prompt',
      'read-only',
      (event, payload) => events.push({ event, payload }),
      resolve,
    );
  });
  await completed;
  assert.ok(events.some((item) => item.event === 'stdout' && String(item.payload.chunk).includes('out-line')));
  assert.ok(events.some((item) => item.event === 'stderr' && String(item.payload.chunk).includes('err-line')));
  const result = events.find((item) => item.event === 'complete');
  assert.equal(result?.payload.exitCode, 7);
  assert.equal(result?.payload.success, false);
});

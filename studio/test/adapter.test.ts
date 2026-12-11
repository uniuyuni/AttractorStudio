import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSettings, buildClaudeCommand, claudeAdapter, parseClaudeLog } from '../src/adapters/claude.ts';
import { syntheticLog } from './fixtures.ts';

const WD = '/Users/someone/Work/proj';

test('settings: only the workdir is readable/writable, /Users and /Volumes denied, no network', () => {
  const s: any = buildSettings({ workdir: WD, extraWritable: [], env: {} });
  assert.deepEqual(s.sandbox.filesystem.denyRead, ['/Users/', '/Volumes/']);
  assert.deepEqual(s.sandbox.filesystem.allowRead, [WD]);
  assert.deepEqual(s.sandbox.filesystem.allowWrite, []);
  assert.deepEqual(s.sandbox.network, { allowedDomains: [], strictAllowlist: true });
  assert.equal(s.sandbox.failIfUnavailable, true);
  assert.equal(s.sandbox.allowUnsandboxedCommands, false);
  assert.equal(s.permissions.blockReadsOutsideWorkingDirectories, true);
  assert.deepEqual(s.permissions.allow, ['Bash(*)', `Edit(//Users/someone/Work/proj/**)`, `Read(//Users/someone/Work/proj/**)`]);
  // Bash(*) is only safe because the OS sandbox stays on and the unsandboxed retry is refused twice over.
  assert.ok(s.permissions.deny.includes('Bash(dangerouslyDisableSandbox:true)'));
  assert.equal(s.sandbox.enabled, true);
});

test('command: isolation flags are present and the budget flag is optional', () => {
  const base = { workdir: WD, prompt: 'hi', model: 'm', settingsPath: '/cfg/settings.json' };
  const c = buildClaudeCommand({ ...base, budgetUsd: 2.5 });
  const a = c.args;
  const at = (flag: string) => a[a.indexOf(flag) + 1];
  assert.equal(c.bin, 'claude');
  assert.equal(c.cwd, WD);
  assert.equal(at('--setting-sources'), '');
  assert.equal(at('--settings'), '/cfg/settings.json');
  assert.equal(at('--max-budget-usd'), '2.5');
  assert.equal(at('--permission-prompts'), 'none');
  assert.ok(a.includes('--strict-mcp-config') && a.includes('--disable-slash-commands'));
  assert.equal(c.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1');
  assert.ok(!buildClaudeCommand(base).args.includes('--max-budget-usd'));
  assert.deepEqual(claudeAdapter.budgetArgs(1), ['--max-budget-usd', '1']);
});

test('confinement files are generated, not written', () => {
  const c = claudeAdapter.buildConfinement({ workdir: WD, extraWritable: [], env: {} });
  assert.deepEqual(Object.keys(c.files), ['settings.json']);
  assert.doesNotThrow(() => JSON.parse(c.files['settings.json']!));
});

test('parseLog: tokens, cost, turns, end reason, models, auth', () => {
  const log = parseClaudeLog(syntheticLog({ workdir: WD, apiKeySource: 'ANTHROPIC_API_KEY', calls: [{ name: 'Bash', input: { command: 'ls' }, result: 'x', isError: false }] }));
  assert.equal(log.authMode, 'apiKey');
  assert.deepEqual(log.tokens, { input: 10, output: 20, cacheRead: 30, cacheCreation: 40 });
  assert.equal(log.result?.costUsd, 0.5);
  assert.equal(log.result?.turns, 3);
  assert.equal(log.result?.terminalReason, 'completed');
  assert.equal(log.result?.costBasis, 'list');
  assert.equal(log.result?.finalText, 'final report text');
  assert.deepEqual(log.models, ['model-a']);
  assert.equal(log.toolCalls[0]?.isError, false);
});

test('parseLog: subscription auth, truncated log and junk lines', () => {
  const text = syntheticLog({ workdir: WD, withResult: false, calls: [{ name: 'Bash', input: {}, result: 'x', isError: false }] }) + 'not json\n';
  const log = parseClaudeLog(text);
  assert.equal(log.authMode, 'subscription');
  assert.equal(log.result, null);
  assert.equal(log.badLines, 1);
  assert.deepEqual(log.tokens, { input: 1, output: 2, cacheRead: 3, cacheCreation: 4 });
});

test('buildSettings: extraReadable is readable but never writable', () => {
  const s: any = buildSettings({ workdir: WD, extraWritable: [], extraReadable: ['/Users/u/tool/env'], env: {} });
  assert.ok(s.sandbox.filesystem.allowRead.includes('/Users/u/tool/env'));
  assert.deepEqual(s.sandbox.filesystem.allowWrite, []);
  assert.ok(!JSON.stringify(s.permissions.allow).includes('/Users/u/tool/env'));
});

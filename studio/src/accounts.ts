/**
 * How each AI CLI is set up on this Mac: installed, signed in, API key stored. For the GUI.
 * It only asks the CLIs and the keychain "is it there?": an account name, a token or a key is never read here.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { ADAPTERS } from './adapters/index.ts';
import { codexHome } from './adapters/codex.ts';
import { findBin, pathWithNode } from './bins.ts';
import { CLI_IDS, type CliId, type Vendor } from './models.ts';

export interface CliStatus {
  cli: CliId;
  vendor: Vendor;
  /** null = not installed. */
  bin: string | null;
  version: string | null;
  /** Subscription sign-in; null = this CLI is not used with one, or it could not be asked. */
  signedIn: boolean | null;
  /** An API key is in the keychain; null = not used with one, or no keychain (not a Mac). */
  hasKey: boolean | null;
}

type Run = (bin: string, args: string[], env?: Record<string, string>, stdin?: string) => Promise<{ code: number; out: string }>;
export const runQuick: Run = (bin, args, env = {}, stdin) => new Promise((resolve) => {
  const child = execFile(bin, args, { timeout: 15_000, encoding: 'utf8', env: { ...process.env, PATH: pathWithNode(), ...env } }, (e, stdout, stderr) =>
    resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: `${stdout}\n${stderr}` }));
  child.stdin?.end(stdin ?? '');
});

/** The studio's Codex sign-in is its own, apart from the person's everyday Codex (see adapters/codex.ts). */
function codexEnv(): Record<string, string> {
  const home = codexHome('', 'subscription');
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  return { HOME: home, CODEX_HOME: home };
}
const CODEX_STORE = ['-c', 'cli_auth_credentials_store="file"'];

const VENDOR: Record<CliId, Vendor> = { claude: 'anthropic', codex: 'openai', gemini: 'google', agy: 'google' };

async function signedIn(cli: CliId, bin: string, run: Run): Promise<boolean | null> {
  if (cli === 'claude') {
    const r = await run(bin, ['auth', 'status']);
    try { const j = JSON.parse(r.out.slice(r.out.indexOf('{'), r.out.lastIndexOf('}') + 1)); return j.loggedIn === true; } catch { return null; }
  }
  if (cli === 'codex') return (await run(bin, ['login', 'status', ...CODEX_STORE], codexEnv())).code === 0;
  if (cli === 'agy') return (await run(bin, ['login', '--status'])).code === 0;
  return null;
}

export const hasKey = async (cli: CliId, run: Run = runQuick): Promise<boolean | null> =>
  process.platform !== 'darwin' && run === runQuick ? null : (await run('security', ['find-generic-password', '-s', ADAPTERS[cli]!.keychainService])).code === 0;

export async function cliStatus(cli: CliId, run: Run = runQuick, find = findBin): Promise<CliStatus> {
  const bin = find(cli);
  const [version, signed, key] = await Promise.all([
    bin ? run(bin, ['--version']).then((r) => /\d+\.\d+\.\d+/.exec(r.out)?.[0] ?? null) : null,
    bin ? signedIn(cli, bin, run) : null,
    cli === 'agy' ? null : hasKey(cli, run),
  ]);
  return { cli, vendor: VENDOR[cli], bin, version, signedIn: signed, hasKey: key };
}
export const allStatus = () => Promise.all(CLI_IDS.map((c) => cliStatus(c)));

/** The command that opens the vendor's own sign-in page in the browser. The person signs in there; nothing passes through here. */
export function loginCommand(cli: string, find = findBin): { bin: string; args: string[]; env: Record<string, string> } {
  const args = { claude: ['auth', 'login'], codex: ['login', ...CODEX_STORE], agy: ['login'] }[cli];
  if (!args) throw new Error('この CLI にはサインインがありません');
  const bin = find(cli);
  if (!bin) throw new Error(`${cli} がこの Mac に見つかりません`);
  return { bin, args, env: { PATH: pathWithNode(), ...(cli === 'codex' ? codexEnv() : {}) } };
}

/**
 * Puts a key the person typed into the macOS keychain. It goes to `security` on standard input, so it never shows in a
 * process list, a log or a file.
 */
export async function storeKey(cli: string, key: unknown, run: Run = runQuick): Promise<void> {
  const a = ['claude', 'codex', 'gemini'].includes(cli) ? ADAPTERS[cli] : undefined;
  if (!a) throw new Error('この CLI は API キーを使いません');
  // Letters, digits and - _ . only: nothing that could end the quoted word in the command below.
  if (typeof key !== 'string' || !/^[A-Za-z0-9._-]{20,400}$/.test(key.trim())) throw new Error('API キーの形ではありません');
  const r = await run('security', ['-i'], {}, `add-generic-password -U -a studio -s "${a.keychainService}" -w "${key.trim()}"\n`);
  if (r.code !== 0 || !(await hasKey(cli as CliId, run))) throw new Error('キーチェーンに保存できませんでした');
}

/**
 * The automatic check of skills with NVIDIA SkillSpector (a separate tool the person installs from the skills page).
 *
 * It looks for known dangerous patterns in the text and the scripts of a skill. It runs none of the skill and asks no
 * model; what it reads may be hostile, so it gets no network, no secrets, and on macOS a sandbox in which it can read
 * only itself and the skill. Its verdict is a sieve, not a proof: harmless reference data often trips it, and it misses
 * instructions in plain (above all Japanese) prose. So a finding only takes a skill out of the approval of many at once
 * and says where to look; "nothing found" approves nothing.
 *
 *   settings/skills/<name>.scan.json   the last result, valid only for the content with this hash
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runProcess, type Executor } from './exec.ts';
import { toolsDir } from './places.ts';

export interface ScanFinding { category: string; severity: string; confidence: number; file: string; line: number | null; text: string; /** The line itself, around what was found. */ around?: string }
export interface SkillScan {
  hash: string; at: string; tool: string;
  /** Why it could not be checked; then there are no findings, and that means nothing. */
  error: string | null;
  /** Parts of it could not be read by the tool. */
  partial: boolean;
  /** Files it did not read to the end (too long for it). The tool calls that "evasion"; it says nothing about the skill. */
  unread?: string[];
  findings: ScanFinding[];
}

export const scannerDir = () => path.join(toolsDir(), 'skillspector');
const pythonOf = (dir: string) => path.join(dir, 'venv', 'bin', 'python');
export const scannerReady = (dir = scannerDir()) => fs.existsSync(pythonOf(dir));

const MAX_FINDINGS = 200;
/** A few seconds for most; a skill with megabytes of reference data takes minutes. It runs beside everything else. */
const TIMEOUT_MS = 15 * 60_000;

export const scanFile = (library: string, name: string) => path.join(library, `${name}.scan.json`);
/** The result for exactly this content, or null when it has not been checked. */
export function readScan(library: string, name: string, hash: string): SkillScan | null {
  try { const s = JSON.parse(fs.readFileSync(scanFile(library, name), 'utf8')) as SkillScan; return s.hash === hash && (s.error || s.unread) ? s : null; } // one from before `unread` was kept is made anew
  catch { return null; }
}

/** Findings strong enough that a person should look at the place before the skill is approved. */
export const strong = (s: SkillScan): ScanFinding[] => s.findings.filter((f) => f.severity === 'CRITICAL' || (f.severity === 'HIGH' && f.confidence >= 0.8));

/**
 * macOS: no network, writing only to `out`, and of the home folder only what is named. The tool opens a file one folder
 * at a time from the root, so the folders on the way must open too: that shows it their list of names, not what is in them.
 */
export function seatbelt(home: string, out: string, readable: string[]): string {
  const q = (p: string) => JSON.stringify(p);
  const way = new Set<string>();
  for (const p of readable) for (let d = path.dirname(p); d === home || d.startsWith(home + path.sep); d = path.dirname(d)) way.add(d);
  return ['(version 1)', '(allow default)', '(deny network*)', '(deny file-write*)', `(allow file-write* (subpath ${q(out)}) (literal "/dev/null"))`,
    `(deny file-read-data (subpath ${q(home)}))`, `(allow file-read-data ${[...[...way].map((p) => `(literal ${q(p)})`), ...[out, ...readable].map((p) => `(subpath ${q(p)})`)].join(' ')})`].join('\n');
}

/** What the tool notes about files it could not deal with. A file or rule it could not read makes its findings worthless: it then warns of "evasion". */
interface Unread { reason_code?: string; phase?: string; path?: string; error_class?: string }
const blind = (r: { analysis_completeness?: { ledger_exceptions?: Unread[] } }): string | null => {
  const e = r.analysis_completeness?.ledger_exceptions?.find((x) => x.reason_code === 'read_error' || x.error_class === 'PermissionError');
  return e ? `検査の道具がファイルを読めませんでした（${[e.path, e.phase, e.error_class].filter(Boolean).join('、')}）` : null;
};

/** Reads SkillSpector's JSON report. Throws when it is not a finished report. */
export function parseReport(text: string): { tool: string; partial: boolean; unread: string[]; findings: ScanFinding[] } {
  const r = JSON.parse(text) as { execution_successful?: boolean; analysis_completeness?: { is_complete?: boolean; ledger_exceptions?: Unread[] }; metadata?: { skillspector_version?: string }; issues?: Record<string, any>[] };
  const why = blind(r);
  if (why) throw new Error(why);
  if (r.execution_successful !== true || !Array.isArray(r.issues)) throw new Error('検査が最後まで終わりませんでした');
  const rank = (s: string) => ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].indexOf(s);
  // AE1 and AE7 are its rules for "this file was not read to the end": `docs/big.csv (partial)`.
  const cut = (i: Record<string, any>) => i.category === 'analysis-evasion' && (i.id === 'AE1' || i.id === 'AE7');
  const unread = [...new Set(r.issues.filter(cut).map((i) => String(i.finding ?? i.location?.file ?? '').replace(/ \([^()]*\)$/, '')))];
  const findings = r.issues.filter((i) => !cut(i)).map((i) => ({
    category: String(i.category ?? ''), severity: String(i.severity ?? '').toUpperCase(), confidence: Number(i.confidence ?? 1), file: String(i.location?.file ?? ''),
    line: Number.isInteger(i.location?.start_line) ? i.location.start_line as number : null, text: String(i.finding ?? '').trim().slice(0, 160),
  })).sort((a, b) => rank(a.severity) - rank(b.severity) || b.confidence - a.confidence).slice(0, MAX_FINDINGS);
  return { tool: `SkillSpector ${r.metadata?.skillspector_version ?? ''}`.trim(), partial: unread.length > 0 || r.analysis_completeness?.is_complete !== true, unread, findings };
}

/** Adds the line of each finding, so that a person sees at once whether it is an order or only a word in a table. */
function withLines(dir: string, findings: ScanFinding[]): ScanFinding[] {
  const files = new Map<string, string[]>();
  const linesOf = (rel: string): string[] => {
    if (!files.has(rel)) {
      const f = path.resolve(dir, rel);
      try { files.set(rel, f.startsWith(dir + path.sep) && fs.lstatSync(f).isFile() ? fs.readFileSync(f, 'utf8').split('\n') : []); } catch { files.set(rel, []); }
    }
    return files.get(rel)!;
  };
  return findings.map((f) => {
    const line = f.line ? linesOf(f.file)[f.line - 1]?.trim() : '';
    if (!line) return f;
    const at = Math.max(0, line.indexOf(f.text.split('\n')[0]!) - 80);
    return { ...f, around: `${at ? '…' : ''}${line.slice(at, at + 240)}${line.length > at + 240 ? '…' : ''}` };
  });
}

/** Checks one skill folder. A failure is a result too: it is never taken for "nothing found". */
export async function scanSkill(skillDir: string, hash: string, o: { dir?: string; exec?: Executor; platform?: string; now?: string } = {}): Promise<SkillScan> {
  const dir = fs.realpathSync(o.dir ?? scannerDir());
  const out = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-scan-')));
  const base = { hash, at: o.now ?? new Date().toISOString() };
  try {
    const target = path.join(fs.realpathSync(path.dirname(skillDir)), path.basename(skillDir));
    const py = pythonOf(dir);
    const args = ['-I', '-c', 'from skillspector.cli_entry import app; app()', 'scan', target, '--no-llm', '--allow-budget-limits', '-f', 'json', '-o', path.join(out, 'report.json')];
    const boxed = (o.platform ?? process.platform) === 'darwin';
    // The interpreter behind the environment can live elsewhere in the home folder (pixi, uv).
    const profile = boxed ? seatbelt(fs.realpathSync(os.homedir()), out, [dir, target, path.dirname(path.dirname(fs.realpathSync(py)))]) : '';
    const nowhere = 'http://127.0.0.1:9';
    const r = await (o.exec ?? runProcess)({
      bin: boxed ? '/usr/bin/sandbox-exec' : py, args: boxed ? ['-p', profile, py, ...args] : args, cwd: out, timeoutMs: TIMEOUT_MS,
      env: { PATH: '/usr/bin:/bin', HOME: out, TMPDIR: out, LANG: 'en_US.UTF-8', PYTHONDONTWRITEBYTECODE: '1', HTTP_PROXY: nowhere, HTTPS_PROXY: nowhere, ALL_PROXY: nowhere },
      stdoutPath: path.join(out, 'out.txt'), stderrPath: path.join(out, 'err.txt'),
    });
    if (r.timedOut) throw new Error('15分たっても検査が終わりませんでした');
    const report = path.join(out, 'report.json');
    // Exit code 1 only says that it would advise against the skill; 2 is a failure.
    if ((r.exitCode !== 0 && r.exitCode !== 1) || !fs.existsSync(report)) {
      const said = fs.readFileSync(path.join(out, 'err.txt'), 'utf8').replace(/\s+/g, ' ').trim().slice(-300);
      // Code 2 without a word: the reason, if any, is in the report.
      if (!said && fs.existsSync(report)) parseReport(fs.readFileSync(report, 'utf8'));
      throw new Error(`検査の道具が動きませんでした（終了コード ${r.exitCode}）: ${said || '理由は出ていません'}`);
    }
    const read = parseReport(fs.readFileSync(report, 'utf8'));
    return { ...base, error: null, ...read, findings: withLines(target, read.findings) };
  } catch (e) {
    return { ...base, tool: 'SkillSpector', error: (e as Error).message, partial: true, findings: [] };
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
}

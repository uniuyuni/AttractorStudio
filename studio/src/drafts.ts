/**
 * Roles that write a draft for the person instead of changing a project: the interviewer (define: a specification and
 * acceptance criteria from a wish) and the summarizer (a project's history from earlier conversations).
 * Each works confined in an empty scratch folder holding only what it is given; the person edits and approves the
 * draft in the GUI, and only the approval writes into the project.
 */
import fs from 'node:fs';
import path from 'node:path';
import { frame, loadFixedRules } from './context.ts';
import { parseCriteria } from './criteria.ts';
import { projectDigest } from './chat.ts';
import { inputsDir, readProject, type Project } from './projects.ts';
import { PROMPTS_DIR, renderTemplate } from './prompts.ts';
import type { RunOutcome } from './run.ts';
import { snapshotsRootOf } from './runDir.ts';
import { draftFile, historyDir, historyFile } from './transcripts.ts';

export type Launch = (o: { workdir: string; runsRoot: string; runId: string; role: string; promptFile: string; model: string; budgetUsd: number; web?: boolean }) => Promise<RunOutcome>;
export interface DraftResult { ok: boolean; problems: string[]; costUsd: number }

export const DIGEST_BUDGET_USD = 1;
export const defineDir = (runsRoot: string) => path.join(runsRoot, 'define');
export const defineDraft = (runsRoot: string) => path.join(defineDir(runsRoot), 'draft');

async function scratchRole(p: Project, kind: string, records: string, prompt: string, inputs: Record<string, string>, model: string, budgetUsd: number, launch: Launch, now: string):
  Promise<{ dir: string; problem: string | null; costUsd: number }> {
  const stamp = now.replace(/[^0-9]/g, '').slice(0, 14);
  const dir = path.join(snapshotsRootOf(p.runsRoot, p.workdir), `${kind}-${stamp}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(inputs)) { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); }
  fs.mkdirSync(records, { recursive: true });
  const promptFile = path.join(records, `${stamp}.prompt.txt`);
  fs.writeFileSync(promptFile, frame(prompt, { fixed: loadFixedRules(), projectRules: null, skills: [] }));
  const res = await launch({ workdir: dir, runsRoot: records, runId: `${kind}-${stamp}`, role: kind, promptFile, model, budgetUsd });
  if (res.status === 'preflight-failed') return { dir, problem: 'the preflight failed; the role was not started', costUsd: 0 };
  const costUsd = res.record.costUsd ?? 0;
  if (res.record.escapes.length || !res.record.secretScan.clean) return { dir, problem: 'the role broke the confinement or left a secret behind; its draft is not used', costUsd };
  return { dir, problem: null, costUsd };
}

const readIf = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null);
function writeMeta(dir: string, r: DraftResult & { at: string }) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(r, null, 2) + '\n'); }

/** The summarizer: history/raw/*.md -> history/draft.md. */
export async function digestHistory(runsRoot: string, model: string, launch: Launch, now = new Date().toISOString()): Promise<DraftResult> {
  const p = readProject(runsRoot);
  if (!p) throw new Error(`not a GUI project: ${runsRoot}`);
  const raw = path.join(historyDir(runsRoot), 'raw');
  const files = fs.existsSync(raw) ? fs.readdirSync(raw).filter((f) => f.endsWith('.md')) : [];
  if (!files.length) throw new Error('no conversations were copied; choose some first');
  const inputs = Object.fromEntries(files.map((f) => [`transcripts/${f}`, fs.readFileSync(path.join(raw, f), 'utf8')]));
  const r = await scratchRole(p, 'digest', path.join(historyDir(runsRoot), 'records'), fs.readFileSync(path.join(PROMPTS_DIR, 'digester.md'), 'utf8'), inputs, model, DIGEST_BUDGET_USD, launch, now);
  const problems = r.problem ? [r.problem] : [];
  const text = r.problem ? null : readIf(path.join(r.dir, 'history-draft.md'));
  if (!r.problem && !text?.trim()) problems.push('history-draft.md was not written');
  if (text?.trim()) fs.writeFileSync(draftFile(runsRoot), text);
  fs.rmSync(r.dir, { recursive: true, force: true });
  const out = { ok: !problems.length, problems, costUsd: r.costUsd };
  writeMeta(historyDir(runsRoot), { ...out, at: now });
  return out;
}

/** The person's approval of the history (as they edited it). */
export function approveHistory(runsRoot: string, text: string): string {
  if (typeof text !== 'string' || !text.trim() || text.length > 30_000) throw new Error('the history must be text up to 30000 characters');
  fs.writeFileSync(historyFile(runsRoot), text.trim() + '\n');
  return historyFile(runsRoot);
}

/** A specification the person gave when the project was made without criteria: the interviewer starts from it. */
export const givenDir = (runsRoot: string) => path.join(defineDir(runsRoot), 'given');

/** What the interviewer starts from: the project's own specification and criteria, or the one the person gave, in full. */
export function currentDefinition(runsRoot: string): string {
  for (const dir of [inputsDir(runsRoot), givenDir(runsRoot)]) {
    const spec = readIf(path.join(dir, 'spec.md'));
    if (!spec?.trim()) continue;
    const crit = readIf(path.join(dir, 'criteria.json'));
    return `The person already wrote this. Keep what they wrote and their wording; fill what is missing, make vague parts testable, and mark your additions \`（追加）\`. Do not start over.\n\n### spec.md\n${spec.trim()}\n${crit?.trim() ? `\n### criteria.json\n${crit.trim()}\n` : '\n(No acceptance criteria yet: write them.)\n'}`;
  }
  return 'None: start from the wish.';
}

/** The interviewer: a wish -> define/draft/{spec.md, criteria.json, questions.json}. */
export async function draftDefinition(runsRoot: string, requestFile: string, capUsd: number, model: string, launch: Launch, now = new Date().toISOString()): Promise<DraftResult> {
  const p = readProject(runsRoot);
  if (!p) throw new Error(`not a GUI project: ${runsRoot}`);
  const request = fs.readFileSync(requestFile, 'utf8');
  const prompt = renderTemplate(fs.readFileSync(path.join(PROMPTS_DIR, 'interviewer.md'), 'utf8'), { request: request.trim(), context: projectDigest(p), current: currentDefinition(runsRoot) });
  const r = await scratchRole(p, 'define', path.join(defineDir(runsRoot), 'records'), prompt, {}, model, capUsd, launch, now);
  const problems = r.problem ? [r.problem] : [];
  const out = defineDraft(runsRoot);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  if (!r.problem) {
    const spec = readIf(path.join(r.dir, 'spec.md'));
    const crit = readIf(path.join(r.dir, 'criteria.json'));
    const qs = readIf(path.join(r.dir, 'questions.json'));
    if (!spec?.trim()) problems.push('spec.md was not written'); else fs.writeFileSync(path.join(out, 'spec.md'), spec);
    if (!crit) problems.push('criteria.json was not written');
    else try { fs.writeFileSync(path.join(out, 'criteria.json'), JSON.stringify(parseCriteria(JSON.parse(crit)), null, 2) + '\n'); } catch (e) { problems.push(`criteria.json: ${(e as Error).message}`); fs.writeFileSync(path.join(out, 'criteria.json'), crit); }
    if (qs) fs.writeFileSync(path.join(out, 'questions.json'), qs);
  }
  fs.writeFileSync(path.join(out, 'request.md'), request);
  fs.rmSync(r.dir, { recursive: true, force: true });
  const res = { ok: !problems.length, problems, costUsd: r.costUsd };
  writeMeta(out, { ...res, at: now });
  return res;
}

/** The person's approval of the specification and criteria (as they edited them): they become the project's own. */
export function approveDefinition(runsRoot: string, spec: string, criteria: unknown): void {
  if (typeof spec !== 'string' || !spec.trim()) throw new Error('the specification is empty');
  const c = parseCriteria(criteria);
  const dir = inputsDir(runsRoot);
  for (const f of ['spec.md', 'criteria.json']) if (fs.existsSync(path.join(dir, f))) fs.copyFileSync(path.join(dir, f), path.join(dir, `${f}.before-define`));
  fs.writeFileSync(path.join(dir, 'spec.md'), spec.endsWith('\n') ? spec : spec + '\n');
  fs.writeFileSync(path.join(dir, 'criteria.json'), JSON.stringify(c, null, 2) + '\n');
  // The draft is done with: keep it beside, so the screen stops offering it.
  const d = defineDraft(runsRoot);
  if (fs.existsSync(d)) fs.renameSync(d, path.join(defineDir(runsRoot), `approved-${new Date().toISOString().replace(/[:.]/g, '-')}`));
  fs.rmSync(givenDir(runsRoot), { recursive: true, force: true });
}

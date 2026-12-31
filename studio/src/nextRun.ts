/**
 * The next run of a project: what to run (a playbook), what it is asked (a written request) and its cost cap.
 * Three places propose one, and all go through the same checks and the same start:
 *   - the end of a run ("続きの候補", nextSteps below),
 *   - the project chat's concierge (chat.ts),
 *   - the person, by editing a proposal in the GUI.
 * The person starts it with two presses in the GUI (that is the approval of its cap); nothing here starts a process.
 *
 * Playbooks for an existing project (catalog settings.existing) bring their own specification and criteria from
 * catalog/specs/ when the project has none, and a file rule (settings.guard) that the studio checks before every audit.
 */
import { homeOf } from './places.ts';
import { REOPENABLE, type LoopState } from './loopState.ts';
import fs from 'node:fs';
import path from 'node:path';
import { rolesArgs } from './roles.ts';
import { execFileSync } from 'node:child_process';
import { runGit } from './gitOps.ts';
import { CATALOG_DIR, loadCatalog, playbook as activePlaybook, type Catalog, type Playbook } from './catalog.ts';
import { branchArgs, guestArgs, inputsDir, laterRun, readState, ruleArgs, RUN_TAG, RUN_TAG_HELP, skillArgs, type Project } from './projects.ts';
import { REVIEWERS, reviewersOf } from './review.ts';
import type { Audit } from './audit.ts';
import type { Criteria } from './criteria.ts';

export interface NextRun {
  playbook: string;
  /** Short Japanese title shown on the card. */
  title: string;
  /** What the run is asked: given to the roles as the request. */
  request: string;
  maxCostUsd: number;
  /** Why this is suggested (shown on the card, not given to the roles). */
  why?: string;
  /** The run it follows on from. */
  from?: string;
  /** A whole-project review: which reviewers (review.ts); absent = all. */
  reviewers?: string[];
  /** The person's word for the run's name (projects.nextRunId); absent = the playbook's id. */
  tag?: string;
}

export const MAX_NEXT_CAP = 30;
export const SPECS_DIR = path.join(CATALOG_DIR, 'specs');
const INSPECTIONS = ['inspect', 'review', 'diagnose'];
export const isInspection = (playbook: string | undefined) => !!playbook && INSPECTIONS.includes(playbook);

/** Where the screen records that a run's branch was taken into another one (branchWork.ts, Taken, with `at`). */
export const takenFile = (runRoot: string) => path.join(runRoot, 'loop', 'taken-in.json');

/** A run whose branch was taken into `s.branch` since `s` was created, however old that run is, and is still there. */
function takenSince(runRoot: string, s: LoopState): string | null {
  const dir = path.dirname(runRoot);
  const taken = fs.readdirSync(dir).flatMap((run) => {
    try {
      const t = JSON.parse(fs.readFileSync(takenFile(path.join(dir, run)), 'utf8')) as { into: string; at: string; after: string };
      return t.into === s.branch && t.at > s.createdAt ? [{ run, after: t.after }] : [];
    } catch { return []; /* not taken in: there is no record */ }
  });
  if (!taken.length) return null;
  // Undoing a merge in the terminal leaves its record behind, so git is asked: one call for all of them, because the
  // screen waits meanwhile. A commit it cannot tell about counts as still there, so that nothing is reset away.
  let gone = new Set<string>();
  try {
    gone = new Set(runGit(s.config.workdir, ['rev-list', '--ignore-missing', ...taken.map((t) => t.after), `^refs/heads/${s.branch}`]).toString('utf8').split('\n'));
  } catch { /* no answer from git: all count as still there */ }
  return taken.find((t) => !gone.has(t.after))?.run ?? null;
}

/**
 * Another run whose changes came after this one, over which this one must not be taken up: a regression would reset
 * past that run's commits. Since the run was created, because a stopped run records no time of stopping. Inspections
 * change nothing, on either side. A run on another branch (own-branch option) counts only once its branch was taken
 * into this one: until then a reset here leaves its commits there.
 */
export function builtOver(runRoot: string, s: LoopState): string | null {
  if (isInspection(s.config.playbook) || !s.attempts?.length) return null;
  return laterRun(runRoot, s.createdAt, (o) => !isInspection(o.config?.playbook) && !(s.branch && o.branch && s.branch !== o.branch))
    ?? takenSince(runRoot, s);
}

export const hasSpec = (p: Project) => fs.existsSync(path.join(inputsDir(p.runsRoot), 'spec.md'));

/** The playbooks a person can start on this project now. */
export function startable(c: Catalog, p: Project): Playbook[] {
  return c.playbooks.filter((b) => b.status === 'active' && (b.id !== 'build' || hasSpec(p)) && (b.settings.existing || b.settings.runner === 'draft' || hasSpec(p)));
}

/** Checks a proposed next run (from the concierge, a candidate or the person's edit). */
export function checkNextRun(raw: unknown, c: Catalog, p: Project): { next: NextRun | null; problems: string[] } {
  const o = raw as Record<string, unknown> | null;
  const problems: string[] = [];
  if (typeof o !== 'object' || o === null) return { next: null, problems: ['提案の形が正しくありません'] };
  const pb = startable(c, p).find((b) => b.id === o.playbook);
  if (!pb) problems.push(`進め方「${String(o.playbook)}」は、このプロジェクトでは始められません（選べるもの: ${startable(c, p).map((b) => b.name).join('、')}）`);
  if (typeof o.title !== 'string' || !o.title.trim() || o.title.length > 80) problems.push('題は1〜80文字で書いてください');
  if (typeof o.request !== 'string' || o.request.length > 20_000) problems.push('依頼は2万文字までにしてください');
  else if (pb?.settings.needsRequest && !o.request.trim()) problems.push(`「${pb.name}」には依頼の文が要ります`);
  const cap = Number(o.maxCostUsd);
  if (!(cap > 0 && cap <= MAX_NEXT_CAP)) problems.push(`費用の上限は0より大きく${MAX_NEXT_CAP}ドルまでにしてください`);
  if (o.why !== undefined && typeof o.why !== 'string') problems.push('理由は文で書いてください');
  if (o.from !== undefined && (typeof o.from !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(o.from))) problems.push('もとにする実行の番号が正しくありません');
  if (o.tag !== undefined && !(typeof o.tag === 'string' && RUN_TAG.test(o.tag))) problems.push(RUN_TAG_HELP);
  const reviewers = pb?.id === 'review' ? o.reviewers : undefined;
  if (reviewers !== undefined && !(Array.isArray(reviewers) && reviewers.length && reviewers.every((r) => REVIEWERS.some((x) => x.id === r)))) problems.push('レビューする役を1つ以上選んでください');
  if (problems.length) return { next: null, problems };
  return {
    next: {
      playbook: pb!.id, title: (o.title as string).trim(), request: (o.request as string).trim(), maxCostUsd: Math.round(cap * 100) / 100,
      ...(typeof o.why === 'string' && o.why.trim() ? { why: o.why.trim() } : {}), ...(typeof o.from === 'string' ? { from: o.from } : {}),
      ...(typeof o.tag === 'string' ? { tag: o.tag } : {}),
      ...(reviewers !== undefined ? { reviewers: reviewersOf(reviewers as string[]).map((r) => r.id) } : {}),
    },
    problems,
  };
}

export interface NextFiles { request: string; spec?: string; criteria?: string }
export const nextDir = (p: Project, runId: string) => path.join(p.runsRoot, 'next', runId);

/** Writes the run's inputs into the records folder (no role can read it) and returns where they are. */
export function prepareNextRun(p: Project, n: NextRun, runId: string, c: Catalog = loadCatalog()): NextFiles {
  const pb = activePlaybook(c, n.playbook);
  const dir = nextDir(p, runId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'next.json'), JSON.stringify(n, null, 2) + '\n');
  const request = path.join(dir, 'request.md');
  fs.writeFileSync(request, `# ${n.title}\n\n${n.request}\n`);
  if (isInspection(pb.id) || pb.settings.runner === 'draft') return { request };
  const own = { spec: path.join(inputsDir(p.runsRoot), 'spec.md'), criteria: path.join(inputsDir(p.runsRoot), 'criteria.json') };
  if (pb.id === 'build' || pb.id === 'auto' || (pb.id === 'quick-fix' && hasSpec(p))) return { request, ...own };
  // A playbook for existing code: its own spec and criteria, with the project's specification as reference when there is one.
  const spec = path.join(dir, 'spec.md');
  const criteria = path.join(dir, 'criteria.json');
  const ref = hasSpec(p) ? `\n\n## The project's own specification (reference)\n\n${fs.readFileSync(own.spec, 'utf8')}` : '';
  fs.writeFileSync(spec, fs.readFileSync(path.join(SPECS_DIR, `${pb.id}.md`), 'utf8') + ref);
  fs.copyFileSync(path.join(SPECS_DIR, `${pb.id}.criteria.json`), criteria);
  return { request, spec, criteria };
}

/** Arguments for `studio loop` for a next run (no shell is involved; each value is one argument). */
export function nextArgs(p: Project, runId: string, n: NextRun, f: NextFiles, c: Catalog = loadCatalog()): string[] {
  const pb = activePlaybook(c, n.playbook);
  const o = p.options;
  const a = ['loop', '--playbook', pb.id, '--workdir', p.workdir, '--runs-root', p.runsRoot, '--id', runId, ...rolesArgs(homeOf(p.runsRoot), p.options.preset), ...skillArgs(p),
    '--request', f.request, '--max-cost', String(n.maxCostUsd)];
  if (f.spec) a.push('--spec', f.spec);
  if (f.criteria) a.push('--criteria', f.criteria);
  if (pb.settings.existing && !isInspection(pb.id)) a.push('--compare-base');
  for (const r of pb.id === 'review' ? n.reviewers ?? [] : []) a.push('--reviewer', r);
  if (pb.id === 'build') {
    a.push('--max-rounds', String(o.maxRounds));
    if (o.singleBuilder) a.push('--single-builder');
    if (o.specReview) a.push('--spec-review');
    if (o.codeReview) a.push('--code-review');
    if (o.council === false) a.push('--no-council');
  }
  a.push(...ruleArgs(p));
  if (o.buildModel) a.push('--build-model', o.buildModel);
  if (o.coderModel && !o.singleBuilder) a.push('--coder-model', o.coderModel);
  if (o.auditModel) a.push('--audit-model', o.auditModel);
  for (const d of o.allowRead) a.push('--allow-read', d);
  for (const cmd of o.requireCmds) a.push('--require-cmd', cmd);
  for (const t of o.toolkits ?? []) a.push('--toolkit', t);
  a.push(...guestArgs(o));
  if (o.learn === false) a.push('--no-learn');
  if (!isInspection(pb.id)) a.push(...branchArgs(o));
  if (o.testCmd && !o.hostTests && pb.settings.existing && !isInspection(pb.id)) a.push('--test-cmd', o.testCmd);
  return a;
}

// ---- the file rule of a playbook ----

/** A test, test fixture or test helper, by the usual conventions of common languages. */
export function isTestPath(f: string): boolean {
  return /(^|\/)(tests?|__tests__|specs?|Tests|[A-Za-z0-9_]+Tests|testdata|fixtures?)\//.test(f)
    || /\.(test|spec)\.[A-Za-z0-9]+$/.test(f) || /(Tests?|_test|Spec)\.(swift|go|kt|java|py|rb|cs)$/.test(f) || /(^|\/)test_[^/]+\.py$/.test(f);
}

export interface Change { status: string; path: string; from?: string }

/** Files changed since `from`, with git's status letter (A, M, D, R...), untracked files as A. */
export function changesSince(dir: string, from: string): Change[] {
  const git = (args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const out: Change[] = [];
  // -z: without it git quotes and escapes a name that is not plain ASCII, and the file rule no longer knows it as a test.
  const fields = git(['diff', '--name-status', '-M', '-z', from]).split('\0');
  for (let i = 0; fields[i]; ) {
    const st = fields[i++]!;
    const a = fields[i++]!;
    out.push(st.startsWith('R') || st.startsWith('C') ? { status: st[0]!, path: fields[i++]!, from: a } : { status: st[0]!, path: a });
  }
  for (const f of git(['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean)) out.push({ status: 'A', path: f });
  return out;
}

/** The changes that break a playbook's file rule. */
export function guardViolations(guard: 'tests-only' | 'tests-unchanged', changes: Change[]): Change[] {
  if (guard === 'tests-only') return changes.filter((c) => !isTestPath(c.path) && !(c.from && isTestPath(c.from)));
  return changes.filter((c) => c.status !== 'A' && (isTestPath(c.path) || (!!c.from && isTestPath(c.from))));
}

const GUARD_RULE = {
  'tests-only': 'Only test files (tests, fixtures, test helpers) may change. Every other file must stay exactly as it was.',
  'tests-unchanged': 'Existing test files must not change, so they still prove the behaviour is the same. New test files are allowed. In a restructure, only import lines or paths of a moved file may change in a test.',
};

/** The studio's file check, for the auditor (criterion G1). */
export function guardNote(guard: 'tests-only' | 'tests-unchanged', bad: Change[]): string {
  const list = bad.length ? bad.map((c) => `- ${c.status} \`${c.from ? `${c.from} -> ` : ''}${c.path}\``).join('\n') : '- none';
  return `\n\n## The studio's file check (criterion G1)\nRule of this playbook: ${GUARD_RULE[guard]}\nFiles the studio found that break the rule (computed from git against the starting version):\n${list}\n` +
    'G1 passes only when this list is empty, or when you read each listed change and it is one the rule allows (say which, in the evidence).';
}

// ---- "続きの候補": what to do after a run ----

function readJson<T>(f: string): T | null { try { return JSON.parse(fs.readFileSync(f, 'utf8')) as T; } catch { return null; } }

/** What is still open after a run: required items that do not pass, and serious findings inside the specification. */
export function openWork(runRoot: string): { items: { id: string; text: string; verdict: string }[]; findings: string[] } {
  const s = readState(runRoot);
  const crit = readJson<Criteria>(path.join(runRoot, 'loop', 'criteria.json'));
  const last = [...(s?.attempts ?? [])].reverse().find((a) => a.auditFile);
  const audit = last?.auditFile ? readJson<Audit>(path.join(runRoot, last.auditFile)) : null;
  if (!audit || !crit) return { items: [], findings: [] };
  const items = audit.items.filter((i) => i.verdict !== 'pass' && crit.items.find((c) => c.id === i.id)?.required)
    .map((i) => ({ id: i.id, text: crit.items.find((c) => c.id === i.id)?.text ?? '', verdict: i.verdict }));
  const findings = audit.findings.filter((f) => !f.beyondSpec && (f.severity === 'critical' || f.severity === 'major')).map((f) => `[${f.severity}${f.itemId ? ' ' + f.itemId : ''}] ${f.text}`);
  return { items, findings };
}

const capFrom = (cost: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.ceil(cost)));

/** Candidates for the next run after a run ends. The person picks one (or none) and starts it with its cap. */
export function nextSteps(runRoot: string, p: Project, c: Catalog = loadCatalog()): NextRun[] {
  const s = readState(runRoot);
  if (!s?.final) return [];
  const id = path.basename(runRoot);
  const can = new Set(startable(c, p).map((b) => b.id));
  const out: NextRun[] = [];
  const pb = s.config.playbook ?? 'build';
  const reason = s.final.reason;
  if (reason === 'safety' || (reason && REOPENABLE.has(reason))) return out; // the environment comes first: see the explanation
  if (!isInspection(pb)) {
    const open = openWork(runRoot);
    if ((open.items.length || open.findings.length) && can.has('quick-fix')) {
      const lines = [
        ...open.items.map((i) => `- ${i.id}（${i.verdict}）: ${i.text}`),
        ...open.findings.map((f) => `- 指摘 ${f}`),
      ];
      out.push({
        playbook: 'quick-fix', from: id, maxCostUsd: capFrom(s.costUsd * 0.6, 3, 10),
        title: `${id} の残りを直す（${open.items.length + open.findings.filter((f) => !open.items.some((i) => f.includes(` ${i.id}]`))).length}件）`,
        request: `直前の実行 ${id} の監査で、次の点がまだ通っていません。これだけを最小の変更で直してください。ほかは変えないでください。\n\n${lines.join('\n')}`,
        why: '監査で通らなかった必須の項目と、仕様の範囲の重い指摘が残っています。',
      });
    }
    if (reason === 'done' && can.has('inspect')) {
      out.push({
        playbook: 'inspect', from: id, maxCostUsd: 4, title: `${id} の結果を点検する`,
        request: '直前の実行で作った・変えた部分を中心に、実際に起きる不具合を根拠つきで探してください。コードは変えません。',
        why: '監査は合格基準を確かめます。点検は基準の外の不具合を探します。',
      });
    }
    if (reason === 'done' && can.has('add-tests')) {
      out.push({
        playbook: 'add-tests', from: id, maxCostUsd: 3, title: `${id} で変えた部分のテストを足す`,
        request: '直前の実行で変えた部分のうち、テストがない振る舞いにテストを足してください。テスト以外のファイルは変えません。',
        why: '次の変更で壊れたときに気づけるようにします。',
      });
    }
  }
  if ((reason === 'stalled' || reason === 'regression' || (reason === 'limit' && s.passHistory.length > 1 && s.passHistory.at(-1)! <= s.passHistory.at(-2)!)) && can.has('diagnose')) {
    out.push({
      playbook: 'diagnose', from: id, maxCostUsd: 3, title: `${id} が進まなかった原因を調べる`,
      request: `直前の実行 ${id} は「${s.final.detail}」で止まりました。同じ点で何度も止まる原因を、再現して、環境・仕様・設計・実装のどれかに分けてください。コードは変えません。`,
      why: '同じところで止まるときは、直す前に原因を分けると無駄な巡回を減らせます。',
    });
  }
  return out;
}

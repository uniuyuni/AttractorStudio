/**
 * Learned patterns ("instincts"): small, single lessons from finished runs, each with a confidence that the code,
 * not a model, moves up and down as evidence comes in. Idea taken from continuous-learning-v2 in Everything Claude
 * Code (affaan-m/everything-claude-code, MIT); nothing is copied from it.
 *
 * - After a run, a confined LEARNER reads the run's records and the current patterns. It may propose at most 3 new
 *   patterns, report that a known pattern was seen again, and say for each pattern that was given to this run whether
 *   it helped, hurt or showed nothing. It only gives signals; the numbers below decide.
 * - A pattern at or above APPLY_AT is given to the roles it names, inside their instructions ("Learned patterns").
 * - Two stores: the project's own (`<runs root>/project/instincts.json`) and the common one (data/instincts.json of the studio folder).
 * - A pattern that stays high over several uses is offered to the person as a skill; it never becomes one by itself.
 */
import { dataDir, homeOf } from './places.ts';
import { tryHold } from './runLock.ts';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const commonInstinctsFile = (runsRoot: string) => path.join(dataDir(homeOf(runsRoot)), 'instincts.json');
export const projectInstinctsFile = (runsRoot: string) => path.join(runsRoot, 'project', 'instincts.json');

export const START = 0.3;
export const APPLY_AT = 0.5;
export const RETIRE_BELOW = 0.2;
export const MAX = 0.9;
export const SKILL_AT = 0.8;
export const SKILL_MIN_USES = 3;
export const MAX_NEW = 3;
/** How much one signal moves the confidence. */
export const STEP = { seenAgain: 0.2, helped: 0.1, hurt: -0.2, contradicted: -0.2 } as const;

/** Run names a pattern can be given to. */
export const LEARN_ROLES = ['plan', 'code', 'fix', 'build', 'audit', 'research'] as const;
export type LearnRole = (typeof LEARN_ROLES)[number];

export interface Instinct {
  id: string;
  scope: 'project' | 'common';
  roles: LearnRole[];
  /** The situation, in one line. */
  when: string;
  /** What to do then, in one line. */
  do: string;
  confidence: number;
  status: 'active' | 'retired';
  /** Runs that were given it, and of those the ones where it helped / hurt. */
  uses: number;
  helped: number;
  hurt: number;
  evidence: { run: string; note: string }[];
  createdAt: string;
  updatedAt: string;
  /** Set once it has been offered to the person as a skill. */
  offeredAsSkill?: boolean;
}

export interface InstinctFile { schema: 1; instincts: Instinct[] }

export interface LearnerOutput {
  new: { scope: 'project' | 'common'; roles: LearnRole[]; when: string; do: string; evidence: string }[];
  seenAgain: { id: string; evidence: string }[];
  /** Only for patterns that were given to this run. */
  effects: { id: string; effect: 'helped' | 'hurt' | 'no-signal'; evidence: string }[];
  contradicted: { id: string; evidence: string }[];
}

/** Where each loaded store came from, so that it can be read again before it is changed. */
const loadedFrom = new WeakMap<InstinctFile, string>();
/** Locks this process holds, by store file: taken by applySignals, let go when that store has been saved. */
const held = new Map<string, () => void>();
/** Below the 45 s after which a run that cannot touch its own note looks stopped (runLock.ts): the wait blocks. */
const LOCK_WAIT_MS = 30_000;

function readStore(file: string): InstinctFile {
  if (!fs.existsSync(file)) return { schema: 1, instincts: [] };
  const f = JSON.parse(fs.readFileSync(file, 'utf8')) as InstinctFile;
  return { schema: 1, instincts: Array.isArray(f.instincts) ? f.instincts : [] };
}

export function loadInstincts(file: string): InstinctFile {
  const f = readStore(file);
  loadedFrom.set(f, file);
  return f;
}

/** Waits (blocking: the holder only reads and writes two small files) until no other run is changing the store. */
function lockStore(file: string): void {
  if (held.has(file)) return;
  const until = Date.now() + LOCK_WAIT_MS;
  let release = tryHold(`${file}.lock`);
  while (!release) {
    if (Date.now() > until) throw new Error(`another run kept ${file} locked`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    release = tryHold(`${file}.lock`);
  }
  held.set(file, release);
}

function unlockStore(file: string): void {
  held.get(file)?.();
  held.delete(file);
}

function unlockAll(): void {
  for (const file of [...held.keys()]) unlockStore(file);
}

export function saveInstincts(file: string, f: InstinctFile): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(f, null, 2) + '\n');
    fs.renameSync(tmp, file);
  } catch (e) {
    // The project store is saved first: when that fails, nobody goes on to save (and unlock) the common one.
    unlockAll();
    throw e;
  }
  unlockStore(file);
}

/** The patterns given to a role: active, confident enough, and naming that role. Project ones first. */
export function applicable(all: Instinct[], role: string): Instinct[] {
  return all
    .filter((i) => i.status === 'active' && i.confidence >= APPLY_AT && (i.roles as string[]).includes(role))
    .sort((a, b) => (a.scope === b.scope ? b.confidence - a.confidence : a.scope === 'project' ? -1 : 1));
}

/** The section put into a role's instructions, or '' when nothing applies. */
export function learnedSection(list: Instinct[]): string {
  if (!list.length) return '';
  const lines = list.map((i) => `- When ${i.when.replace(/\.$/, '')}: ${i.do.replace(/\.$/, '')}. (${i.id}, confidence ${i.confidence.toFixed(1)})`);
  return `Lessons from earlier runs. Follow them where they fit; if one is wrong for this work, do not follow it and say so in your report with its id.\n${lines.join('\n')}`;
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const clamp = (n: number) => Math.round(Math.min(MAX, Math.max(0, n)) * 100) / 100;

/** Check the learner's JSON. Unknown ids and malformed entries are dropped and listed, never guessed. */
export function parseLearnerOutput(text: string, known: Set<string>, given: Set<string>): { out: LearnerOutput; problems: string[] } {
  const problems: string[] = [];
  let o: any;
  try { o = JSON.parse(text); } catch { return { out: { new: [], seenAgain: [], effects: [], contradicted: [] }, problems: ['learn.json is not valid JSON'] }; }
  const list = (k: string) => (Array.isArray(o?.[k]) ? (o[k] as any[]) : []);
  const roles = (r: unknown) => (Array.isArray(r) ? r.filter((x): x is LearnRole => (LEARN_ROLES as readonly string[]).includes(x)) : []);
  const fresh = list('new').filter((n, i) => {
    const ok = (n?.scope === 'project' || n?.scope === 'common') && roles(n?.roles).length > 0 && isStr(n?.when) && isStr(n?.do) && isStr(n?.evidence);
    if (!ok) problems.push(`new[${i}] needs scope, roles, when, do and evidence`);
    return ok;
  }).slice(0, MAX_NEW).map((n) => ({ scope: n.scope, roles: roles(n.roles), when: String(n.when).slice(0, 200), do: String(n.do).slice(0, 300), evidence: String(n.evidence).slice(0, 400) }));
  if (list('new').length > MAX_NEW) problems.push(`only the first ${MAX_NEW} new patterns are kept`);
  const ref = (k: string, pool: Set<string>) => list(k).filter((e) => {
    const ok = isStr(e?.id) && pool.has(e.id) && isStr(e?.evidence);
    if (!ok) problems.push(`${k}: ${JSON.stringify(e?.id)} is not a pattern it may judge, or has no evidence`);
    return ok;
  });
  const effects = ref('effects', given).filter((e) => {
    const ok = ['helped', 'hurt', 'no-signal'].includes(e.effect);
    if (!ok) problems.push(`effects: ${e.id} has no valid effect`);
    return ok;
  }).map((e) => ({ id: e.id, effect: e.effect, evidence: String(e.evidence).slice(0, 400) }));
  return {
    out: {
      new: fresh,
      seenAgain: ref('seenAgain', known).map((e) => ({ id: e.id, evidence: String(e.evidence).slice(0, 400) })),
      effects, contradicted: ref('contradicted', known).map((e) => ({ id: e.id, evidence: String(e.evidence).slice(0, 400) })),
    },
    problems,
  };
}

/**
 * Apply the learner's signals to both stores. The caller saves, at once and the project store first. Stores that were
 * loaded from files are read again here: other runs may have saved while this one's learner was working. The common
 * store stays locked until it is saved. Returns one line per change.
 */
export function applySignals(stores: { project: InstinctFile; common: InstinctFile }, o: LearnerOutput, run: string, now: string): string[] {
  try {
    return applyLocked(stores, o, run, now);
  } catch (e) {
    unlockAll();
    throw e;
  }
}

function applyLocked(stores: { project: InstinctFile; common: InstinctFile }, o: LearnerOutput, run: string, now: string): string[] {
  const log: string[] = [];
  // A signal is about the pattern the learner saw: one added meanwhile under the same id in the other store is not it.
  const seenIn = new Map((['project', 'common'] as const).flatMap((k) => stores[k].instincts.map((i) => [i.id, k] as const)));
  const commonFile = loadedFrom.get(stores.common);
  if (commonFile) lockStore(commonFile);
  for (const s of [stores.project, stores.common]) {
    const file = loadedFrom.get(s);
    if (file) s.instincts = readStore(file).instincts;
  }
  const all = [...stores.project.instincts, ...stores.common.instincts];
  const byId = new Map(all.map((i) => [i.id, i]));
  for (const k of ['project', 'common'] as const) for (const i of stores[k].instincts) if (seenIn.get(i.id) === k) byId.set(i.id, i);
  const move = (i: Instinct, d: number, why: string, note: string) => {
    const before = i.confidence;
    i.confidence = clamp(i.confidence + d);
    i.evidence = [...i.evidence, { run, note: `${why}: ${note}` }].slice(-10);
    i.updatedAt = now;
    if (i.confidence < RETIRE_BELOW && i.status === 'active') { i.status = 'retired'; log.push(`${i.id} retired (${before} -> ${i.confidence}, ${why})`); }
    else log.push(`${i.id} ${before} -> ${i.confidence} (${why})`);
  };
  const there = <T extends { id: string }>(list: T[]) => list.filter((e) => byId.has(e.id)); // one taken out of the file by hand meanwhile stays out
  for (const e of there(o.effects)) {
    const i = byId.get(e.id)!;
    i.uses++;
    if (e.effect === 'helped') { i.helped++; move(i, STEP.helped, 'helped', e.evidence); }
    else if (e.effect === 'hurt') { i.hurt++; move(i, STEP.hurt, 'hurt', e.evidence); }
    else { i.updatedAt = now; log.push(`${i.id} used, no signal`); }
  }
  for (const e of there(o.seenAgain)) move(byId.get(e.id)!, STEP.seenAgain, 'seen again', e.evidence);
  for (const e of there(o.contradicted)) move(byId.get(e.id)!, STEP.contradicted, 'contradicted', e.evidence);
  let n = all.length;
  for (const x of o.new) {
    const store = x.scope === 'project' ? stores.project : stores.common;
    let id: string;
    do { id = `L${String(++n).padStart(3, '0')}`; } while (byId.has(id));
    const i: Instinct = { id, scope: x.scope, roles: x.roles, when: x.when, do: x.do, confidence: START, status: 'active', uses: 0, helped: 0, hurt: 0, evidence: [{ run, note: x.evidence }], createdAt: now, updatedAt: now };
    store.instincts.push(i); byId.set(id, i);
    log.push(`${id} new (${x.scope}, ${x.roles.join('/')}): when ${x.when} -> ${x.do}`);
  }
  return log;
}

/** Patterns that have earned an offer to become a skill (the person decides). */
export function skillCandidates(all: Instinct[]): Instinct[] {
  return all.filter((i) => i.status === 'active' && !i.offeredAsSkill && i.confidence >= SKILL_AT && i.uses >= SKILL_MIN_USES && i.helped > i.hurt);
}

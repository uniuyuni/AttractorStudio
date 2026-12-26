/**
 * The one-time move from where the studio kept things before (among prototypes, in its own repository, in ~/.studio-vm)
 * to its folder (places.ts). `studio serve` does it before anything else.
 *  - copies everything beside its place, compares every file with the original, and only then puts it in place;
 *  - never starts while something of the studio runs, and never deletes or changes what was there (a note is added);
 *  - cut off half way, it starts again from the originals, or, once compared, goes on putting in place.
 * The projects' own folders stay where they are.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cacheDir, dataDir, ensureHome, ensureSecrets, guidanceWork, projectsDir, settingsDir, writeJson } from './places.ts';
import { isAlive } from './runLock.ts';

export interface OldPlaces { /** Projects, records and settings. */ projects: string; vmLogs: string; /** The studio's repository. */ data: string; vm: string }
export function oldPlaces(user = os.homedir()): OldPlaces {
  const proto = path.join(user, 'Prototype', 'AttractorStudio');
  return { projects: path.join(proto, 'projects'), vmLogs: path.join(proto, 'vm-logs'), data: path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data'), vm: path.join(user, '.studio-vm') };
}

interface Item { from: string; to: string }
const RUNS = '-studio-runs'; const SNAPS = '-studio-snapshots';
const list = (dir: string): string[] => { try { return fs.readdirSync(dir).sort(); } catch { return []; } };

/** Pure listing: what goes where. */
export function planOfMove(old: OldPlaces, home: string): Item[] {
  const out: Item[] = [];
  const add = (from: string, to: string) => { if (fs.existsSync(from)) out.push({ from, to }); };
  const s = settingsDir(home); const p = old.projects;
  for (const d of ['skills', 'rules', 'rule-library']) add(path.join(p, d), path.join(s, d));
  add(path.join(p, 'studio-presets'), path.join(s, 'presets'));
  add(path.join(p, 'studio-instructions.md'), path.join(s, 'instructions.md'));
  for (const f of ['roles', 'plan', 'balance']) add(path.join(p, `studio-${f}.json`), path.join(s, `${f}.json`));
  for (const f of list(path.join(p, 'guidance'))) if (/\.(md|summary\.txt)$/.test(f)) add(path.join(p, 'guidance', f), path.join(s, 'guidance', f));
  add(path.join(p, 'guidance', 'records'), path.join(guidanceWork(home), 'records'));
  for (const n of list(p)) {
    if (n.endsWith(RUNS)) {
      const name = n.slice(0, -RUNS.length);
      for (const e of list(path.join(p, n))) add(path.join(p, n, e), e === 'vm-cache' ? path.join(cacheDir(home), 'vm', name) : path.join(projectsDir(home), name, e));
    } else if (n.endsWith(SNAPS)) add(path.join(p, n), path.join(cacheDir(home), 'snapshots', n.slice(0, -SNAPS.length)));
  }
  add(path.join(p, '.ai-check'), path.join(cacheDir(home), 'checks'));
  add(old.vmLogs, path.join(cacheDir(home), 'vm-logs'));
  for (const f of ['ledger.jsonl', 'instincts.json']) add(path.join(old.data, f), path.join(dataDir(home), f));
  add(path.join(old.vm, 'tart-2.43.0'), path.join(home, 'tools', 'tart-2.43.0'));
  add(path.join(old.vm, 'known_hosts'), path.join(home, 'tools', 'known_hosts'));
  for (const f of ['id_ed25519', 'id_ed25519.pub']) add(path.join(old.vm, f), path.join(home, 'secrets', 'vm', f));
  return out;
}

/** Files of ours that hold paths and are read again: the paths into moved folders are changed with them. */
const HOLDS_PATHS = /^(project|state|chain)\.json$|gui\.json$/;
function rewriter(old: OldPlaces, home: string): (text: string) => string {
  const pairs: [string, string][] = [];
  const roots = new Set([old.projects, fs.existsSync(old.projects) ? fs.realpathSync(old.projects) : old.projects]);
  for (const n of list(old.projects)) for (const r of roots) {
    const name = n.replace(/-studio-(runs|snapshots)$/, '');
    if (n.endsWith(RUNS)) pairs.push([path.join(r, n, 'vm-cache'), path.join(cacheDir(home), 'vm', name)], [path.join(r, n), path.join(projectsDir(home), name)]);
    // Also when no copy was ever made there: state files name the folder all the same.
    if (n.endsWith(RUNS)) pairs.push([path.join(r, name + SNAPS), path.join(cacheDir(home), 'snapshots', name)]);
  }
  for (const r of roots) pairs.push([path.join(r, '.ai-check'), path.join(cacheDir(home), 'checks')]);
  const inJson = (s: string) => JSON.stringify(s).slice(1, -1);
  return (text) => pairs.reduce((t, [a, b]) => t.split(`${inJson(a)}/`).join(`${inJson(b)}/`).split(`${inJson(a)}"`).join(`${inJson(b)}"`), text);
}

/** Every file and link under `at` (itself, when it is a file), relative. */
function walk(at: string, rel = ''): string[] {
  const st = fs.lstatSync(path.join(at, rel));
  if (!st.isDirectory()) return st.isFile() || st.isSymbolicLink() ? [rel] : [];
  return fs.readdirSync(path.join(at, rel)).sort().flatMap((n) => walk(at, path.join(rel, n)));
}
const same = (a: string, b: string, change: ((t: string) => string) | null): boolean => {
  const x = fs.lstatSync(a); const y = fs.lstatSync(b);
  if (x.isSymbolicLink()) return y.isSymbolicLink() && fs.readlinkSync(a) === fs.readlinkSync(b);
  if (!y.isFile() || (x.mode & 0o777) !== (y.mode & 0o777)) return false;
  if (change) return change(fs.readFileSync(a, 'utf8')) === fs.readFileSync(b, 'utf8');
  return x.size === y.size && hash(a) === hash(b);
};
function hash(file: string): string {
  const h = createHash('sha256'); const buf = Buffer.allocUnsafe(1 << 20); const fd = fs.openSync(file, 'r');
  try { for (let n: number; (n = fs.readSync(fd, buf)) > 0;) h.update(buf.subarray(0, n)); } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

/** A process number in an old note may belong to something else by now. */
function isStudio(pid: number): boolean {
  if (!isAlive(pid)) return false;
  try { return /cli\.ts|vm-(prepare|setup)\.sh/.test(execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' })); } catch { return false; }
}
/** The notes of studio processes that still run, in the old records. */
export function stillRunning(old: OldPlaces, check = isStudio): string[] {
  const notes: string[] = [];
  const look = (dir: string, depth: number, any: boolean) => {
    let es: fs.Dirent[]; try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth > 0 && e.name !== 'vm-cache' && e.name !== 'rounds') look(f, depth - 1, any); }
      else if (e.name === 'running.json' || e.name.endsWith('gui.json') || (any && e.name.endsWith('.json'))) {
        try { const pid = JSON.parse(fs.readFileSync(f, 'utf8')).pid; if (Number.isInteger(pid) && check(pid)) notes.push(path.relative(old.projects, f)); } catch { /* not a note */ }
      }
    }
  };
  for (const n of list(old.projects)) if (n.endsWith(RUNS) || n.startsWith('.') || n === 'guidance') look(path.join(old.projects, n), 4, n === '.vm-jobs');
  return notes;
}

/** What lay loose in the studio folder itself: only renamed. */
function tidyHome(home: string): void {
  const s = settingsDir(home); const c = cacheDir(home);
  for (const [a, b] of [['models.json', path.join(s, 'models.json')], ['model-ignored.json', path.join(s, 'models-ignored.json')], ['model-check.json', path.join(c, 'model-check.json')],
    ['models.draft.json', path.join(c, 'models.draft.json')], ['usage.json', path.join(c, 'usage.json')], ['codex', path.join(home, 'secrets', 'codex')], ['skillspector', path.join(home, 'tools', 'skillspector')]] as const) {
    const from = path.join(home, a);
    if (fs.existsSync(from) && !fs.existsSync(b)) { fs.mkdirSync(path.dirname(b), { recursive: true, mode: 0o700 }); fs.renameSync(from, b); }
  }
}

const doneFile = (home: string) => path.join(home, 'moved.json');
export const moveNeeded = (home: string, old = oldPlaces()): boolean => !fs.existsSync(doneFile(home)) && planOfMove(old, home).length > 0;

export interface Moved { files: number; bytes: number; projects: string[] }
/** Moves, or throws with a reason for the person; then nothing has been put in place, or it goes on at the next start. */
export function moveHome(home: string, old = oldPlaces(), log: (l: string) => void = () => {}, running = stillRunning(old)): Moved {
  if (running.length) throw new Error(`studio の実行がまだ動いているので、引っ越しできません。終わってから、もう一度起動してください（${running.slice(0, 3).join('、')}）`);
  const items = planOfMove(old, home);
  const stage = path.join(home, '.moving'); const ready = path.join(stage, 'compared.json');
  const staged = (i: Item) => path.join(stage, path.relative(home, i.to));
  let sum: Moved;
  if (fs.existsSync(ready)) sum = JSON.parse(fs.readFileSync(ready, 'utf8')) as Moved;
  else {
    const taken = items.filter((i) => fs.existsSync(i.to));
    if (taken.length) throw new Error(`引っ越し先に、もう同じ名前のものがあります。どちらを残すか決めてから、もう一度起動してください: ${taken.slice(0, 5).map((i) => i.to).join('、')}`);
    fs.rmSync(stage, { recursive: true, force: true });
    const change = rewriter(old, home);
    const changes = (i: Item, rel: string) => (i.from.startsWith(old.projects) && HOLDS_PATHS.test(path.basename(rel || i.from)) && !/(^|\/)(vm|snapshots)\//.test(path.relative(cacheDir(home), i.to)) ? change : null);
    log('写しています…');
    for (const i of items) {
      fs.mkdirSync(path.dirname(staged(i)), { recursive: true, mode: 0o700 });
      fs.cpSync(i.from, staged(i), { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, mode: fs.constants.COPYFILE_FICLONE });
      for (const rel of walk(i.from)) {
        const c = changes(i, rel); if (!c) continue;
        const f = path.join(staged(i), rel); const st = fs.statSync(f);
        fs.writeFileSync(f, c(fs.readFileSync(f, 'utf8'))); fs.utimesSync(f, st.atime, st.mtime);
      }
    }
    log('元と照合しています…');
    sum = { files: 0, bytes: 0, projects: list(old.projects).filter((n) => n.endsWith(RUNS)).map((n) => n.slice(0, -RUNS.length)) };
    for (const i of items) {
      const a = walk(i.from); const b = walk(staged(i));
      if (a.join('\0') !== b.join('\0')) throw new Error(`写したものの数が元と合いません: ${i.from}`);
      for (const rel of a) {
        if (!same(path.join(i.from, rel), path.join(staged(i), rel), changes(i, rel))) throw new Error(`写したものが元と合いません: ${path.join(i.from, rel)}`);
        sum.files++; sum.bytes += fs.lstatSync(path.join(i.from, rel)).size;
      }
    }
    writeJson(ready, sum);
  }
  ensureHome(home);
  if (items.some((i) => i.to.startsWith(path.join(home, 'secrets')))) fs.chmodSync(path.join(stage, 'secrets'), 0o700);
  for (const i of items) if (fs.existsSync(staged(i))) { fs.mkdirSync(path.dirname(i.to), { recursive: true, mode: 0o700 }); fs.renameSync(staged(i), i.to); }
  tidyHome(home);
  const at = new Date().toISOString();
  writeJson(doneFile(home), { at, from: old, ...sum });
  fs.rmSync(stage, { recursive: true, force: true });
  try { fs.writeFileSync(path.join(old.projects, '引っ越し済み.txt'), `${at}\nこのフォルダの設定と実行の記録は ${home} に写しました。studio はもうここを読みません。\n名前に -studio-runs や -studio-snapshots が付くフォルダは、新しい場所で確かめたあとなら消せます。\nそれ以外の名前のフォルダは、プロジェクトの本体です。消さないでください。\n`); } catch { /* the old place is only read otherwise */ }
  return sum;
}

/** Start-up of the GUI on the usual folder. */
export function moveIfNeeded(home: string, log: (l: string) => void, old = oldPlaces()): Moved | null {
  if (!moveNeeded(home, old)) { ensureHome(home); ensureSecrets(home); tidyHome(home); return null; }
  log(`保存場所を ${home} に引っ越します。元の場所は消しません。`);
  const m = moveHome(home, old, log);
  ensureSecrets(home);
  log(`引っ越しが終わりました: ${m.files} ファイル（${Math.round(m.bytes / 1024 ** 2)} MB）を写し、すべて元と一致しました。プロジェクト: ${m.projects.join('、') || 'なし'}`);
  return m;
}

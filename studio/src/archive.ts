/**
 * Taking a project out of the studio. The person's own folder (its work folder) is never touched; what goes is what
 * the studio keeps for the project: its records folder (settings, inputs, runs, chat) and its two cache folders.
 *
 *  - delete: all of it goes to the Trash, in one dated folder, so it can be put back by hand;
 *  - archive: the records go into one compressed file in `archives/`, the caches (they are made again) are deleted;
 *  - restore: the file becomes the project again.
 *
 * What was learned over all projects, and the ledger, stay. The project first gets a hidden name: from then on nothing
 * can start in it, and a studio that dies half way leaves something `tidyArchives` can finish or take back.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { projectsDir, writeJson } from './places.ts';
import { listProjects, readProject, type ProjectBrief } from './projects.ts';
import { snapshotsRootOf, vmCacheDir } from './runDir.ts';

const run = promisify(execFile);
/** No `._` files beside the real ones, and file names in any language. */
const tar = (args: string[]) => run('tar', args, { env: { ...process.env, COPYFILE_DISABLE: '1', ...(process.platform === 'darwin' ? { LC_ALL: 'en_US.UTF-8' } : {}) }, maxBuffer: 10_000_000 });

export const archivesDir = (home: string) => path.join(home, 'archives');
export const trashDir = (home: string) => (process.platform === 'darwin' ? path.join(os.homedir(), '.Trash') : path.join(home, 'trash'));

export interface ArchiveInfo { /** The file's name without its ending; also what the screen sends back. */ id: string; name: string; title?: string; workdir: string; archivedAt: string; runs: number; bytes: number; originalBytes: number; sha256: string }

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const packed = (home: string, id: string) => path.join(archivesDir(home), `${id}.tar.gz`);
const note = (home: string, id: string) => path.join(archivesDir(home), `${id}.json`);
const hidden = (home: string, name: string, what: 'archiving' | 'done' | 'restoring') => path.join(projectsDir(home), `.${what}-${name}`);
const stamp = (now: Date) => { const p = (n: number) => String(n).padStart(2, '0'); return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`; };

/** Everything under a folder: relative path -> what it is. Files by size, and by content when `hash` is set. */
async function listing(dir: string, hash = false): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (rel: string): Promise<void> => {
    for (const e of await fs.promises.readdir(path.join(dir, rel), { withFileTypes: true })) {
      const r = path.join(rel, e.name); const f = path.join(dir, r);
      if (e.isDirectory()) { out.set(r, 'folder'); await walk(r); }
      else if (e.isSymbolicLink()) out.set(r, `link ${await fs.promises.readlink(f)}`);
      else if (e.isFile()) out.set(r, `file ${(await fs.promises.lstat(f)).size}${hash ? ` ${await sha(f)}` : ''}`);
      // Sockets and pipes of ended programs mean nothing later.
    }
  };
  await walk('');
  return out;
}
async function sha(file: string): Promise<string> { const h = createHash('sha256'); await pipeline(fs.createReadStream(file), h); return h.digest('hex'); }
const bytesOf = async (dir: string): Promise<number> => (fs.existsSync(dir) ? [...(await listing(dir)).values()].reduce((n, v) => n + (v.startsWith('file ') ? Number(v.split(' ')[1]) : 0), 0) : 0);

function brief(home: string, name: string): ProjectBrief {
  const b = listProjects(home).find((p) => p.name === name);
  if (!b) throw new Error('そのプロジェクトはありません');
  // Records and work folder apart from each other is the rule everywhere; here it is what keeps the person's work safe.
  const real = (d: string) => { try { return fs.realpathSync(d); } catch { return path.resolve(d); } };
  const work = real(b.workdir);
  for (const d of [b.runsRoot, snapshotsRootOf(b.runsRoot), vmCacheDir(b.runsRoot)].map(real)) if (work === d || work.startsWith(d + path.sep) || d.startsWith(work + path.sep)) throw new Error(`作業フォルダと studio の記録が重なっているので、ここからは片付けられません: ${work}`);
  if (fs.lstatSync(b.runsRoot).isSymbolicLink()) throw new Error('記録のフォルダがリンクになっているので、ここからは片付けられません');
  return b;
}

export interface Parts { workdir: string; workdirExists: boolean; runs: number; records: number; caches: number }
/** What would go, for the person to read before deciding. */
export async function projectParts(home: string, name: string): Promise<Parts> {
  const b = brief(home, name);
  const [records, snaps, vm] = await Promise.all([bytesOf(b.runsRoot), bytesOf(snapshotsRootOf(b.runsRoot)), bytesOf(vmCacheDir(b.runsRoot))]);
  return { workdir: b.workdir, workdirExists: fs.existsSync(b.workdir), runs: b.runs.length, records, caches: snaps + vm };
}

/** Moves what the studio keeps for the project to the Trash; returns the folder there. */
export function deleteProject(home: string, name: string, now = new Date(), trash = trashDir(home)): string {
  const b = brief(home, name);
  return toTrash(trash, `AttractorStudio-${name}-${stamp(now)}`, [[b.runsRoot, 'records'], [snapshotsRootOf(b.runsRoot), 'snapshots'], [vmCacheDir(b.runsRoot), 'vm']]);
}

function toTrash(trash: string, name: string, items: [from: string, as: string][]): string {
  let to = path.join(trash, name);
  for (let i = 2; fs.existsSync(to); i++) to = path.join(trash, `${name}-${i}`);
  const moved: [string, string][] = [];
  try {
    fs.mkdirSync(to, { recursive: true, mode: 0o700 });
    for (const [from, as] of items) if (fs.existsSync(from)) { fs.renameSync(from, path.join(to, as)); moved.push([from, path.join(to, as)]); }
  } catch (e) {
    for (const [from, at] of moved) fs.renameSync(at, from);
    try { fs.rmdirSync(to); } catch { /* not made */ }
    throw new Error(`ごみ箱へ移せませんでした。何も変えていません（${(e as Error).message}）`);
  }
  return to;
}

/** Packs the records, unpacks them again to compare every file, and only then removes the originals and the caches. */
export async function archiveProject(home: string, name: string, now = new Date()): Promise<ArchiveInfo> {
  const b = brief(home, name);
  const id = `${name}-${stamp(now)}`;
  const file = packed(home, id); const part = `${file}.part`;
  if (fs.existsSync(file)) throw new Error('同じ名前のアーカイブがもうあります。少し待ってから、もう一度試してください');
  fs.mkdirSync(archivesDir(home), { recursive: true, mode: 0o700 });
  const away = hidden(home, name, 'archiving'); const check = `${part}.check`;
  fs.renameSync(b.runsRoot, away);
  let info: ArchiveInfo;
  try {
    await tar(['-czf', part, '-C', away, '.']);
    fs.chmodSync(part, 0o600);
    fs.mkdirSync(check, { mode: 0o700 });
    await tar(['-xzf', part, '-C', check]);
    const [was, is] = await Promise.all([listing(away, true), listing(check, true)]);
    const bad = [...was].filter(([k, v]) => is.get(k) !== v).map(([k]) => k);
    if (bad.length) throw new Error(`圧縮したものが元と違います（${bad.slice(0, 3).join('、')}）`);
    const title = b.project?.title;
    info = { id, name, ...(title ? { title } : {}), workdir: b.workdir, archivedAt: now.toISOString(), runs: b.runs.length, bytes: fs.statSync(part).size, sha256: await sha(part),
      originalBytes: [...was.values()].reduce((n, v) => n + (v.startsWith('file ') ? Number(v.split(' ')[1]) : 0), 0) };
    writeJson(note(home, id), info);
    fs.renameSync(part, file);
  } catch (e) {
    fs.renameSync(away, b.runsRoot);
    fs.rmSync(note(home, id), { force: true }); fs.rmSync(part, { force: true });
    throw new Error(`アーカイブできませんでした。プロジェクトは元のままです（${(e as Error).message.slice(0, 500)}）`);
  } finally { await fs.promises.rm(check, { recursive: true, force: true }); }
  // From here on the archive counts: what is left is only cleared away.
  const done = hidden(home, name, 'done');
  await fs.promises.rm(done, { recursive: true, force: true });
  fs.renameSync(away, done);
  for (const d of [done, snapshotsRootOf(b.runsRoot), vmCacheDir(b.runsRoot)]) await fs.promises.rm(d, { recursive: true, force: true });
  return info;
}

export function listArchives(home: string): ArchiveInfo[] {
  const dir = archivesDir(home);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).flatMap((f) => {
    try { const i = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as ArchiveInfo; return i.id === f.slice(0, -5) && fs.existsSync(packed(home, i.id)) ? [i] : []; } catch { return []; }
  }).sort((a, b) => b.archivedAt.localeCompare(a.archivedAt));
}
function archiveOf(home: string, id: unknown): ArchiveInfo {
  const i = typeof id === 'string' && ID.test(id) ? listArchives(home).find((x) => x.id === id) : undefined;
  if (!i) throw new Error('そのアーカイブはありません');
  return i;
}

/** The archive becomes the project again, under its old name; the file is no longer needed then. */
export async function restoreProject(home: string, id: unknown): Promise<string> {
  const i = archiveOf(home, id);
  const to = path.join(projectsDir(home), i.name);
  if (fs.existsSync(to)) throw new Error(`同じ名前のプロジェクトがあるので、戻せません: ${i.name}`);
  const real = (d: string) => { try { return fs.realpathSync(d); } catch { return path.resolve(d); } };
  const other = listProjects(home).find((p) => p.managed && real(p.workdir) === real(i.workdir));
  if (other) throw new Error(`作業フォルダを別のプロジェクト（${other.name}）が使っているので、戻せません: ${i.workdir}`);
  const file = packed(home, i.id);
  if (await sha(file) !== i.sha256) throw new Error(`アーカイブのファイルが、作ったときと違います。壊れているかもしれないので、戻しません: ${file}`);
  const tmp = hidden(home, i.name, 'restoring');
  await fs.promises.rm(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
  try {
    await tar(['-xzf', file, '-C', tmp]);
    if (fs.existsSync(path.join(tmp, 'project.json')) && !readProject(tmp)) throw new Error('プロジェクトの設定が読めません');
    if (fs.existsSync(to)) throw new Error('同じ名前のプロジェクトができました');
    fs.renameSync(tmp, to);
  } catch (e) { await fs.promises.rm(tmp, { recursive: true, force: true }); throw new Error(`戻せませんでした。アーカイブはそのままです（${(e as Error).message.slice(0, 500)}）`); }
  fs.rmSync(file, { force: true }); fs.rmSync(note(home, i.id), { force: true });
  return i.name;
}

export function deleteArchive(home: string, id: unknown, now = new Date(), trash = trashDir(home)): string {
  const i = archiveOf(home, id);
  return toTrash(trash, `AttractorStudio-archive-${i.name}-${stamp(now)}`, [[packed(home, i.id), `${i.id}.tar.gz`], [note(home, i.id), `${i.id}.json`]]);
}

/** After a studio that died half way: an unfinished archive is taken back, a finished one is cleared away. At start only. */
export function tidyArchives(home: string): void {
  const dir = projectsDir(home);
  for (const n of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const m = /^\.(archiving|done|restoring)-(.+)$/.exec(n);
    if (!m) continue;
    const at = path.join(dir, n); const live = path.join(dir, m[2]!);
    if (m[1] === 'archiving') { if (!fs.existsSync(live)) fs.renameSync(at, live); } else fs.rmSync(at, { recursive: true, force: true });
  }
  const arch = archivesDir(home);
  for (const n of fs.existsSync(arch) ? fs.readdirSync(arch) : []) if (/\.part(\.check)?$/.test(n)) fs.rmSync(path.join(arch, n), { recursive: true, force: true });
}
